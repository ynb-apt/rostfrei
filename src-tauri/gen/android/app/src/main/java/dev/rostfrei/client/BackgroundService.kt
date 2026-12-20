package dev.rostfrei.client

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat

/**
 * Hält Rostfrei im Hintergrund verbunden – ohne Google-Push.
 *
 * Die Verbindung zu Discord läuft im Rust-Kern desselben Prozesses. Dieser
 * Vordergrunddienst sorgt nur dafür, dass Android den Prozess nicht einfriert
 * oder beendet, und zeigt die dafür vorgeschriebene dauerhafte Mitteilung.
 * Die Wakelock lässt den Prozessor nicht einschlafen, damit die Verbindung ihre
 * Lebenszeichen rechtzeitig schickt; sie gilt nur, solange der Dienst läuft.
 *
 * Gestartet und beendet von MainActivity.setBackgroundConnection() (aufgerufen
 * aus src-tauri/src/background.rs). Wischt man Rostfrei aus den letzten Apps
 * weg, endet auch der Dienst (stopWithTask im Manifest).
 */
class BackgroundService : Service() {
  companion object {
    const val EXTRA_CHANNEL = "channel"
    const val EXTRA_TITLE = "title"
    const val EXTRA_TEXT = "text"
    private const val CHANNEL_ID = "rostfrei_background"
    private const val NOTIFICATION_ID = 7301
    private const val WAKE_LOCK_TAG = "Rostfrei:Hintergrundverbindung"
  }

  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val channelName = intent?.getStringExtra(EXTRA_CHANNEL) ?: getString(R.string.app_name)
    val title = intent?.getStringExtra(EXTRA_TITLE) ?: getString(R.string.app_name)
    val text = intent?.getStringExtra(EXTRA_TEXT) ?: ""

    val manager = getSystemService(NotificationManager::class.java)
    // Niedrigste Stufe: kein Ton, kein Symbol in der Statusleiste
    manager.createNotificationChannel(
      NotificationChannel(CHANNEL_ID, channelName, NotificationManager.IMPORTANCE_MIN).apply {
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
    val notification = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_rostfrei)
      .setContentTitle(title)
      .setContentText(text)
      .setContentIntent(open)
      .setOngoing(true)
      .setShowWhen(false)
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .build()

    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (e: Exception) {
      // z. B. Start aus dem Hintergrund verweigert: dann eben ohne Dienst
      android.util.Log.w("Rostfrei", "Hintergrunddienst nicht gestartet", e)
      stopSelf()
      return START_NOT_STICKY
    }

    if (wakeLock == null) {
      val power = getSystemService(PowerManager::class.java)
      wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG).apply {
        setReferenceCounted(false)
        acquire()
      }
    }
    // Ohne den laufenden Rust-Kern hätte ein neu gestarteter Dienst nichts zu tun
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
    super.onDestroy()
  }
}
