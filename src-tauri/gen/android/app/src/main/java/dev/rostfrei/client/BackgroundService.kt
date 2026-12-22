package dev.rostfrei.client

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Hält Rostfrei im Hintergrund am Leben – ohne Google-Push.
 *
 * Zwei Anlässe: die Hintergrundverbindung (Einstellung, standardmäßig aus) und
 * laufende Anrufe. Verbindung und Anruf laufen im Rust-Kern desselben Prozesses.
 * Dieser Vordergrunddienst sorgt nur dafür, dass Android den Prozess nicht
 * einfriert oder beendet, und zeigt die dafür vorgeschriebene Mitteilung; im
 * Anruf erlaubt er außerdem, das Mikrofon bei ausgeschaltetem Bildschirm weiter
 * zu benutzen. Die Wakelock lässt den Prozessor nicht einschlafen, damit die
 * Verbindung ihre Lebenszeichen rechtzeitig schickt; sie gilt nur, solange der
 * Dienst läuft.
 *
 * Umgeschaltet von MainActivity.setBackground() (aufgerufen aus
 * src-tauri/src/background.rs). Wischt man Rostfrei aus den letzten Apps weg,
 * endet auch der Dienst (stopWithTask im Manifest).
 */
class BackgroundService : Service() {
  companion object {
    private const val TAG = "Rostfrei"
    const val OFF = 0
    const val CONNECTION = 1
    const val CALL = 2

    private const val EXTRA_KIND = "kind"
    private const val EXTRA_CAMERA = "camera"
    private const val EXTRA_SINCE = "since"
    private const val EXTRA_TEXTS = "texts"

    private const val CONNECTION_CHANNEL = "rostfrei_background"
    private const val CONNECTION_ID = 7301
    private const val CALL_CHANNEL = "rostfrei_call"
    private const val CALL_ID = 7302
    private const val WAKE_LOCK_TAG = "Rostfrei:Hintergrundverbindung"

    /** Der laufende Dienst lässt sich auch aus dem Hintergrund umstellen. */
    private var running: BackgroundService? = null

    /**
     * Schaltet auf OFF, CONNECTION oder CALL um. `texts`: Name des
     * Mitteilungskanals, Titel, Text, Stumm-Knopf, Auflegen-Knopf.
     */
    fun update(context: Context, kind: Int, camera: Boolean, since: Long, texts: Array<String>): Boolean {
      val intent = Intent(context, BackgroundService::class.java)
        .putExtra(EXTRA_KIND, kind)
        .putExtra(EXTRA_CAMERA, camera)
        .putExtra(EXTRA_SINCE, since)
        .putExtra(EXTRA_TEXTS, texts)
      val service = running
      return try {
        when {
          kind == OFF -> context.stopService(intent)
          service != null -> service.show(intent)
          else -> ContextCompat.startForegroundService(context, intent)
        }
        true
      } catch (e: Exception) {
        // Android 12+: Start aus dem Hintergrund ist nicht erlaubt
        Log.w(TAG, "Dienst nicht umgeschaltet", e)
        false
      }
    }
  }

  private var wakeLock: PowerManager.WakeLock? = null
  /** Zuletzt gezeigte Mitteilung und Diensttypen */
  private var shown: Pair<Int, Int>? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (!show(intent ?: Intent())) {
      stopSelf()
      return START_NOT_STICKY
    }
    running = this
    keepAwake()
    // Ohne den laufenden Rust-Kern hätte ein neu gestarteter Dienst nichts zu tun
    return START_NOT_STICKY
  }

  private fun granted(permission: String) =
    ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED

  @SuppressLint("InlinedApi")
  private fun types(call: Boolean, camera: Boolean): Int {
    if (!call) return ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
    var types = 0
    if (granted(Manifest.permission.RECORD_AUDIO)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    if (camera && granted(Manifest.permission.CAMERA)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
    // Nur zuhören
    return if (types == 0) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else types
  }

  /** Zeigt die Mitteilung und passt die Art des Dienstes an. */
  private fun show(intent: Intent): Boolean {
    val call = intent.getIntExtra(EXTRA_KIND, CONNECTION) == CALL
    val texts = intent.getStringArrayExtra(EXTRA_TEXTS) ?: emptyArray()
    val notification = notification(call, intent.getLongExtra(EXTRA_SINCE, 0), texts)
    val wanted = Pair(if (call) CALL_ID else CONNECTION_ID, types(call, intent.getBooleanExtra(EXTRA_CAMERA, false)))
    val manager = getSystemService(NotificationManager::class.java)
    if (shown == wanted) {
      manager.notify(wanted.first, notification)
      return true
    }
    try {
      ServiceCompat.startForeground(this, wanted.first, notification, wanted.second)
      shown = wanted
    } catch (e: Exception) {
      Log.w(TAG, "Dienst nicht gestartet oder umgestellt", e)
      // Läuft er schon (Android lässt den Wechsel im Hintergrund nicht immer zu),
      // bleibt er, wie er ist – nur die Mitteilung stimmt wieder.
      val before = shown ?: return showPlain(wanted.first, notification)
      manager.notify(before.first, notification)
    }
    return true
  }

  /** Ohne jede Mitteilung würde Android die ganze App beenden: dann ohne Mikrofon im Hintergrund. */
  @SuppressLint("InlinedApi")
  private fun showPlain(id: Int, notification: Notification): Boolean =
    try {
      ServiceCompat.startForeground(this, id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
      shown = Pair(id, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
      true
    } catch (e: Exception) {
      Log.w(TAG, "Dienst nicht gestartet", e)
      false
    }

  private fun notification(call: Boolean, since: Long, texts: Array<String>): Notification {
    fun text(i: Int) = texts.getOrNull(i) ?: ""
    val channel = if (call) CALL_CHANNEL else CONNECTION_CHANNEL
    // Verbindung: niedrigste Stufe, also kein Ton und kein Symbol in der Statusleiste
    val importance = if (call) NotificationManager.IMPORTANCE_LOW else NotificationManager.IMPORTANCE_MIN
    getSystemService(NotificationManager::class.java).createNotificationChannel(
      NotificationChannel(channel, text(0).ifEmpty { getString(R.string.app_name) }, importance).apply {
        setShowBadge(false)
      },
    )
    val open = PendingIntent.getActivity(
      this, 0,
      Intent(this, MainActivity::class.java)
        .setAction(Intent.ACTION_MAIN)
        .addCategory(Intent.CATEGORY_LAUNCHER)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val builder = NotificationCompat.Builder(this, channel)
      .setSmallIcon(R.drawable.ic_stat_rostfrei)
      .setContentTitle(text(1).ifEmpty { getString(R.string.app_name) })
      .setContentText(text(2))
      .setContentIntent(open)
      .setOngoing(true)
      .setSilent(true)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .setCategory(if (call) NotificationCompat.CATEGORY_CALL else NotificationCompat.CATEGORY_SERVICE)
      .setPriority(if (call) NotificationCompat.PRIORITY_LOW else NotificationCompat.PRIORITY_MIN)
    if (call) {
      builder
        .setShowWhen(since > 0).setWhen(since).setUsesChronometer(since > 0)
        .addAction(0, text(3), VoiceAudio.buttonIntent(VoiceAudio.MUTE))
        .addAction(0, text(4), VoiceAudio.buttonIntent(VoiceAudio.HANG_UP))
    } else {
      builder.setShowWhen(false)
    }
    return builder.build()
  }

  @SuppressLint("WakelockTimeout")
  private fun keepAwake() {
    if (wakeLock != null) return
    val power = getSystemService(PowerManager::class.java)
    wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG).apply {
      setReferenceCounted(false)
      acquire()
    }
  }

  override fun onDestroy() {
    running = null
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
    super.onDestroy()
  }
}
