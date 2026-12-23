package dev.rostfrei.client

import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Shader
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.graphics.drawable.IconCompat

/**
 * Mitteilungen zu Nachrichten: je Kanal eine, mit Antwortfeld.
 *
 * Aufgerufen aus src-tauri/src/notify/android.rs; dort landet über pressed()
 * auch, was jemand mit einer Mitteilung macht.
 */
object Notices {
  private const val TAG = "Rostfrei"
  private const val CHANNEL = "rostfrei_messages"
  /** Legt das Mitteilungs-Plugin bei jedem Start an; Rostfrei benutzt ihn nicht. */
  private const val PLUGIN_CHANNEL = "default"
  private const val ID = 7304

  const val ACTION_OPEN = "dev.rostfrei.client.OPEN_CHANNEL"
  const val EXTRA_KEY = "key"
  const val EXTRA_KIND = "kind"
  const val EXTRA_OFFLINE = "offline"
  const val REPLY = "reply"

  /** Arten für pressed(), siehe notify/android.rs */
  private const val OPEN = 0
  const val READ = 1
  const val ANSWER = 2

  private lateinit var app: Context
  /** Angetippt, bevor der Rust-Kern bereit war */
  private var waiting = ""

  @JvmStatic external fun pressed(key: String, kind: Int, text: String)

  fun setUp(context: Context) {
    app = context.applicationContext
  }

  private fun manager() = app.getSystemService(NotificationManager::class.java)

  /** Der Rust-Kern ist bereit: Aufräumen und sagen, welche Mitteilung die App geöffnet hat. */
  @JvmStatic fun ready(): String {
    manager().deleteNotificationChannel(PLUGIN_CHANNEL)
    return waiting.also { waiting = "" }
  }

  /** Wurde die App durch Antippen einer Mitteilung geöffnet? */
  fun opened(intent: Intent?) {
    if (intent?.action != ACTION_OPEN || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
    val key = intent.getStringExtra(EXTRA_KEY) ?: return
    try {
      pressed(key, OPEN, "")
    } catch (e: UnsatisfiedLinkError) {
      waiting = key
    }
  }

  // Eigene Adresse je Kanal: Sonst teilten sich alle Mitteilungen einen PendingIntent
  private fun address(key: String) = Uri.fromParts("rostfrei", key, null)

  /** Antippen öffnet Rostfrei und meldet `key` über opened(). */
  fun open(context: Context, key: String): PendingIntent {
    val intent = Intent(context, MainActivity::class.java).setAction(ACTION_OPEN).setData(address(key)).putExtra(EXTRA_KEY, key)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  private fun button(key: String, kind: Int, offline: String, mutable: Boolean): PendingIntent {
    val intent = Intent(app, NoticeReceiver::class.java).setData(address(key))
      .putExtra(EXTRA_KEY, key).putExtra(EXTRA_KIND, kind).putExtra(EXTRA_OFFLINE, offline)
    // Android trägt die Antwort in den Intent ein; dafür muss er veränderlich sein
    val flag = if (!mutable) PendingIntent.FLAG_IMMUTABLE else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
    return PendingIntent.getBroadcast(app, kind, intent, flag or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  private fun style(key: String): NotificationCompat.MessagingStyle? = manager().activeNotifications
    .firstOrNull { it.tag == key && it.id == ID }
    ?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it.notification) }

  /**
   * Zeigt eine Nachricht. `place`: Kanal oder Gruppe, leer in Direktnachrichten.
   * `labels`: Name des Mitteilungskanals, „Antworten“, „Als gelesen markieren“,
   * Hinweis, wenn Rostfrei nicht mehr läuft.
   */
  @JvmStatic fun show(key: String, place: String, author: String, text: String, picture: ByteArray?, labels: Array<String>) {
    val person = Person.Builder().setName(author).setKey(author)
    round(picture)?.let { person.setIcon(IconCompat.createWithBitmap(it)) }
    val style = style(key) ?: NotificationCompat.MessagingStyle(Person.Builder().setName("Rostfrei").build())
    style.isGroupConversation = place.isNotEmpty()
    style.conversationTitle = place.ifEmpty { null }
    style.addMessage(text, System.currentTimeMillis(), person.build())
    post(key, style, labels)
  }

  @SuppressLint("MissingPermission")
  private fun post(key: String, style: NotificationCompat.MessagingStyle, labels: Array<String>) {
    val manager = manager()
    manager.createNotificationChannel(NotificationChannel(CHANNEL, labels[0], NotificationManager.IMPORTANCE_HIGH))
    val reply = NotificationCompat.Action.Builder(0, labels[1], button(key, ANSWER, labels[3], true))
      .addRemoteInput(RemoteInput.Builder(REPLY).setLabel(labels[1]).build())
      .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
      .setShowsUserInterface(false)
      .setAllowGeneratedReplies(false)
    val read = NotificationCompat.Action.Builder(0, labels[2], button(key, READ, labels[3], false))
      .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
      .setShowsUserInterface(false)
    val notification = NotificationCompat.Builder(app, CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_rostfrei)
      .setStyle(style)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setDefaults(NotificationCompat.DEFAULT_ALL)
      .setAutoCancel(true)
      .setContentIntent(open(app, key))
      .addAction(reply.build())
      .addAction(read.build())
      .build()
    try {
      manager.notify(key, ID, notification)
    } catch (e: Exception) {
      Log.w(TAG, "Mitteilung nicht möglich", e)
    }
  }

  /** Neuer Stand aller Erinnerungen an gemerkte Nachrichten */
  @JvmStatic fun remind(list: String, name: String) = Reminders.set(app, list, name)

  @JvmStatic fun close(key: String) = manager().cancel(key, ID)

  @JvmStatic fun closeAll() {
    for (n in manager().activeNotifications) if (n.id == ID) manager().cancel(n.tag, n.id)
  }

  /** Knopf gedrückt, aber die App wurde inzwischen beendet: Antwort nicht verschlucken. */
  fun offline(key: String, text: String, hint: String) {
    val style = style(key)
    if (style == null || text.isEmpty()) {
      close(key)
      return
    }
    style.addMessage("$text\n⚠ $hint", System.currentTimeMillis(), null as Person?)
    val old = manager().activeNotifications.first { it.tag == key && it.id == ID }.notification
    val actions = (0 until NotificationCompat.getActionCount(old)).mapNotNull { NotificationCompat.getAction(old, it)?.title?.toString() }
    post(key, style, arrayOf(manager().getNotificationChannel(CHANNEL)?.name?.toString() ?: "Rostfrei", actions.getOrElse(0) { "" }, actions.getOrElse(1) { "" }, hint))
  }

  private fun round(png: ByteArray?): Bitmap? {
    val source = png?.let { BitmapFactory.decodeByteArray(it, 0, it.size) } ?: return null
    val size = minOf(source.width, source.height)
    val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP) }
    Canvas(bitmap).drawCircle(size / 2f, size / 2f, size / 2f, paint)
    return bitmap
  }
}

/** Antworten und „Als gelesen markieren“ aus einer Mitteilung. */
class NoticeReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val key = intent.getStringExtra(Notices.EXTRA_KEY) ?: return
    val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(Notices.REPLY)?.toString().orEmpty()
    try {
      Notices.pressed(key, intent.getIntExtra(Notices.EXTRA_KIND, Notices.READ), text)
    } catch (e: UnsatisfiedLinkError) {
      Notices.setUp(context)
      Notices.offline(key, text, intent.getStringExtra(Notices.EXTRA_OFFLINE).orEmpty())
    }
  }
}
