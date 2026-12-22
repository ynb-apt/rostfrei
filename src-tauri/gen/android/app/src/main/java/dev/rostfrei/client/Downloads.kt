package dev.rostfrei.client

import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File

/**
 * Downloads: Kotlin legt die Datei im Ordner „Downloads“ an, den Inhalt schreibt
 * der Rust-Kern (src-tauri/src/files.rs). Braucht keine Speicher-Berechtigung.
 */
object Downloads {
  /** Neue Datei → „Dateinummer Adresse“ */
  fun create(context: Context, name: String): String? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      // Bis Android 9: eigener Download-Ordner der App
      val dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: return null
      val base = File(name).nameWithoutExtension
      val end = File(name).extension.let { if (it.isEmpty()) "" else ".$it" }
      val file = generateSequence(0) { it + 1 }.map { File(dir, if (it == 0) name else "$base ($it)$end") }.first { !it.exists() }
      val mode = ParcelFileDescriptor.MODE_CREATE or ParcelFileDescriptor.MODE_WRITE_ONLY
      return "${ParcelFileDescriptor.open(file, mode).detachFd()} ${Uri.fromFile(file)}"
    }
    val values = ContentValues().apply {
      put(MediaStore.Downloads.DISPLAY_NAME, name)
      put(MediaStore.Downloads.MIME_TYPE, mimeOf(name))
      put(MediaStore.Downloads.IS_PENDING, 1)
    }
    val uri = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
    val file = context.contentResolver.openFileDescriptor(uri, "w") ?: return null
    return "${file.detachFd()} $uri"
  }

  /** Datei ist vollständig → endgültiger Name (Android vergibt bei Bedarf „name (1)“) */
  fun finish(context: Context, address: String): String {
    val uri = Uri.parse(address)
    if (uri.scheme != "content") return uri.lastPathSegment ?: address
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      context.contentResolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
    }
    return context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
      if (it.moveToFirst()) it.getString(0) else null
    } ?: address
  }

  /** Abgebrochen: Rest entfernen. */
  fun discard(context: Context, address: String) {
    val uri = Uri.parse(address)
    if (uri.scheme == "content") context.contentResolver.delete(uri, null, null) else uri.path?.let { File(it).delete() }
  }

  /** Datei öffnen; kennt keine App das Format, zeigt Android den Download-Ordner. */
  fun open(context: Context, address: String) {
    val uri = Uri.parse(address)
    val view = Intent(Intent.ACTION_VIEW)
      .setDataAndType(uri, mimeOf(uri.lastPathSegment.orEmpty()).takeIf { uri.scheme != "content" } ?: context.contentResolver.getType(uri))
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
      if (uri.scheme == "content") {
        context.startActivity(view)
        return
      }
    } catch (e: ActivityNotFoundException) {
      android.util.Log.i("Rostfrei", "Keine App für diese Datei")
    }
    context.startActivity(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  private fun mimeOf(name: String): String =
    MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
}
