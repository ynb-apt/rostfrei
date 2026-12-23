package dev.rostfrei.client

import android.app.Activity
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Log
import androidx.core.content.IntentCompat
import java.io.File
import java.io.IOException
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

/**
 * „Teilen“ aus anderen Apps: Text, Bilder und andere Dateien.
 *
 * Lesen darf Rostfrei eine geteilte Datei nur, solange die Activity lebt. Darum entsteht sofort
 * eine Kopie im Zwischenspeicher. Die Oberfläche holt sie über src-tauri/src/share.rs ab, sobald
 * ein Chat gewählt ist; gesendet wird erst dort und nur von Hand.
 */
object Shared {
  private const val FOLDER = "geteilt"
  /** Wie MAX_FILES in ui/js/store.js. Weitere nennt die Liste nur, damit die Oberfläche das melden kann. */
  private const val FILES_MAX = 10
  /** Größer nimmt Discord nichts an, auch nicht mit Nitro. */
  private const val SIZE_MAX = 1L shl 30

  private var waiting = ""

  /**
   * Aus onCreate und onNewIntent; `false`: Hier wurde nichts geteilt. `ready` läuft auf dem
   * UI-Thread, sobald alles kopiert ist.
   */
  fun received(activity: Activity, intent: Intent?, ready: () -> Unit): Boolean {
    val context = activity.applicationContext
    val uris = addresses(intent) ?: return false
    val text = intent?.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
    if (uris.isEmpty() && text.isBlank()) return false
    val type = intent?.type
    thread {
      val all = File(context.cacheDir, FOLDER)
      all.deleteRecursively()
      // Jedes Mal ein anderer Ordner: Räumt die Oberfläche noch das vorige Mal auf, trifft sie nichts Neues.
      val folder = File(all, "${System.nanoTime()}")
      folder.mkdirs()
      val files = JSONArray()
      uris.forEachIndexed { i, uri -> files.put(describe(context, uri, type, if (i < FILES_MAX) File(folder, "$i") else null)) }
      synchronized(this) { waiting = JSONObject().put("text", text).put("files", files).toString() }
      activity.runOnUiThread(ready)
    }
    return true
  }

  /** Beim Start: Reste vom letzten Mal löschen */
  fun cleanUp(context: Context) {
    val all = File(context.cacheDir, FOLDER)
    thread { all.deleteRecursively() }
  }

  /** { text, files: [{ name, mime, size, path }] } oder leer; `path` fehlt, wenn eine Datei nicht zu lesen war. */
  fun take(): String = synchronized(this) { waiting.also { waiting = "" } }

  /** `null`: Hier wurde nichts geteilt. */
  private fun addresses(intent: Intent?): List<Uri>? {
    if (intent == null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
    return try {
      when (intent.action) {
        Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
        Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
        else -> null
      }
    } catch (e: RuntimeException) {
      Log.w("Rostfrei", "Geteiltes ist nicht zu lesen", e)
      null
    }
  }

  private fun describe(context: Context, uri: Uri, type: String?, target: File?): JSONObject {
    var name = ""
    var size = 0L
    try {
      if (!foreign(context, uri)) throw IOException("eigene oder unbekannte Adresse")
      context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
        if (it.moveToFirst()) {
          name = it.getString(0).orEmpty()
          size = it.getLong(1)
        }
      }
    } catch (e: Exception) {
      Log.w("Rostfrei", "Keine Angaben zu einer geteilten Datei", e)
    }
    val mime = (attempt { context.contentResolver.getType(uri) } ?: type).orEmpty()
    val entry = JSONObject().put("name", name).put("mime", if ('*' in mime) "" else mime).put("size", size)
    if (target == null || size > SIZE_MAX || !foreign(context, uri)) return entry
    val copied = attempt { copy(context, uri, target) } ?: return entry
    return entry.put("size", copied).put("path", target.path)
  }

  private fun copy(context: Context, uri: Uri, target: File): Long {
    val source = context.contentResolver.openInputStream(uri) ?: throw IOException("leer")
    var total = 0L
    source.use { from ->
      target.outputStream().use { to ->
        val buffer = ByteArray(1 shl 16)
        while (true) {
          val n = from.read(buffer)
          if (n < 0) break
          total += n
          if (total > SIZE_MAX) throw IOException("zu groß")
          to.write(buffer, 0, n)
        }
      }
    }
    return total
  }

  /** Eine andere App soll Rostfrei nicht dazu bringen, Rostfreis eigene Dateien zu verschicken. */
  private fun foreign(context: Context, uri: Uri): Boolean =
    uri.scheme == ContentResolver.SCHEME_CONTENT && !uri.host.isNullOrEmpty() && uri.host?.startsWith(context.packageName) == false

  private fun <T> attempt(step: () -> T): T? =
    try {
      step()
    } catch (e: Exception) {
      Log.w("Rostfrei", "Geteilte Datei nicht lesbar", e)
      null
    }
}
