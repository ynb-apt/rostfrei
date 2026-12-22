package dev.rostfrei.client

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.util.UUID

/**
 * Mikrofon, Lautsprecher und Klingeln für Anrufe.
 *
 * Gemischt, kodiert und verschlüsselt wird im Rust-Kern (crates/rostfrei-voice).
 * Diese Klasse öffnet nur die Geräte und reicht Blöcke von 10 ms hin und her:
 * fill() holt Ton für den Lautsprecher, push() liefert das Mikrofon ab. Beide
 * und button() trägt src-tauri/src/voice_android.rs beim Start ein; von dort
 * werden auch alle anderen Funktionen aufgerufen.
 */
object VoiceAudio {
  private const val TAG = "Rostfrei"
  private const val RATE = 48_000
  /** 10 ms */
  private const val FRAMES = RATE / 100
  private const val FLOAT = 4

  /** Zustände von setMode() */
  const val IDLE = 0
  const val RINGING = 1
  const val CALL = 2

  /** Knöpfe in Mitteilungen, siehe button() */
  const val HANG_UP = 0
  const val MUTE = 1
  const val DECLINE = 2
  const val ACCEPT = 3

  private const val INCOMING_CHANNEL = "rostfrei_incoming"
  private const val INCOMING_ID = 7303

  private val main = Handler(Looper.getMainLooper())
  private lateinit var app: Context
  private val audio by lazy { app.getSystemService(AudioManager::class.java) }

  private var output: Worker? = null
  private var input: Worker? = null
  @Volatile private var mode = IDLE
  /** Gewünschter Ausgang: speaker, earpiece, wired, bluetooth; leer = automatisch */
  @Volatile private var wanted = ""
  private var focus: AudioFocusRequest? = null
  private var nearEar: PowerManager.WakeLock? = null

  @JvmStatic private external fun fill(out: FloatArray, count: Int)
  @JvmStatic private external fun push(data: FloatArray, count: Int)
  @JvmStatic private external fun button(kind: Int)

  fun setUp(context: Context) {
    app = context.applicationContext
    // Übrig, wenn die App während des Klingelns beendet wurde
    app.getSystemService(NotificationManager::class.java).cancel(INCOMING_ID)
  }

  private class Worker(name: String, private val body: Worker.() -> Unit) : Thread(name) {
    @Volatile var running = true

    override fun run() {
      Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
      try {
        body()
      } catch (e: Exception) {
        // Der Rust-Kern merkt, dass kein Ton mehr fließt, und öffnet das Gerät neu.
        Log.w(TAG, "$name abgebrochen", e)
      }
    }

    fun finish() {
      running = false
      if (currentThread() !== this) join(500)
    }
  }

  // ---------------------------------------------------------- Lautsprecher

  private fun attributes(kind: Int): AudioAttributes = AudioAttributes.Builder()
    .setUsage(
      when (kind) {
        CALL -> AudioAttributes.USAGE_VOICE_COMMUNICATION
        RINGING -> AudioAttributes.USAGE_NOTIFICATION_RINGTONE
        else -> AudioAttributes.USAGE_MEDIA
      },
    )
    .setContentType(if (kind == RINGING) AudioAttributes.CONTENT_TYPE_SONIFICATION else AudioAttributes.CONTENT_TYPE_SPEECH)
    .build()

  private fun openTrack(kind: Int): AudioTrack {
    val smallest = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_FLOAT)
    val track = AudioTrack.Builder()
      .setAudioAttributes(attributes(kind))
      .setAudioFormat(
        AudioFormat.Builder()
          .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
          .setSampleRate(RATE)
          .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
          .build(),
      )
      .setBufferSizeInBytes(maxOf(smallest, FRAMES * 2 * FLOAT * 4))
      .setTransferMode(AudioTrack.MODE_STREAM)
      .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
      .build()
    check(track.state == AudioTrack.STATE_INITIALIZED) { "AudioTrack" }
    return track
  }

  /** Öffnet den Lautsprecher; bei Fehlern kommt der Grund zurück. */
  @JvmStatic fun startOutput(device: String): String? {
    stopOutput()
    wanted = device
    main.post { route() }
    var kind = mode
    var track = try {
      openTrack(kind)
    } catch (e: Exception) {
      return e.message ?: "AudioTrack"
    }
    output = Worker("rostfrei-ton") {
      val block = FloatArray(FRAMES * 2)
      try {
        track.play()
        while (running) {
          if (kind != mode) {
            // Vom Klingeln zum Anruf: andere Tonart, anderer Lautstärkeregler
            kind = mode
            track.release()
            track = openTrack(kind)
            track.play()
          }
          fill(block, block.size)
          var at = 0
          while (running && at < block.size) {
            val n = track.write(block, at, block.size - at, AudioTrack.WRITE_BLOCKING)
            check(n >= 0) { "AudioTrack.write: $n" }
            at += n
          }
        }
      } finally {
        track.release()
      }
    }.also { it.start() }
    return null
  }

  @JvmStatic fun stopOutput() {
    output?.finish()
    output = null
  }

  // -------------------------------------------------------------- Mikrofon

  private fun granted(permission: String) =
    ContextCompat.checkSelfPermission(app, permission) == PackageManager.PERMISSION_GRANTED

  /** Öffnet das Mikrofon; bei Fehlern kommt der Grund zurück. */
  @SuppressLint("MissingPermission")
  @JvmStatic fun startInput(): String? {
    stopInput()
    if (!granted(Manifest.permission.RECORD_AUDIO)) return "RECORD_AUDIO"
    val smallest = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT)
    if (smallest <= 0) return "AudioRecord"
    val record = try {
      AudioRecord(
        MediaRecorder.AudioSource.VOICE_COMMUNICATION, RATE,
        AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT,
        maxOf(smallest, FRAMES * FLOAT * 8),
      )
    } catch (e: Exception) {
      return e.message ?: "AudioRecord"
    }
    try {
      check(record.state == AudioRecord.STATE_INITIALIZED) { "AudioRecord" }
      record.startRecording()
      check(record.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "AudioRecord" }
    } catch (e: Exception) {
      record.release()
      return e.message ?: "AudioRecord"
    }
    input = Worker("rostfrei-mikrofon") {
      val block = FloatArray(FRAMES)
      try {
        while (running) {
          val n = record.read(block, 0, block.size, AudioRecord.READ_BLOCKING)
          check(n >= 0) { "AudioRecord.read: $n" }
          if (n > 0) push(block, n)
        }
      } finally {
        record.release()
      }
    }.also { it.start() }
    return null
  }

  @JvmStatic fun stopInput() {
    input?.finish()
    input = null
  }

  // ------------------------------------------------------- Wohin mit dem Ton

  private fun kindOf(device: AudioDeviceInfo): String? = when (device.type) {
    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "speaker"
    AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "earpiece"
    AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
    AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE,
    -> "wired"
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_HEARING_AID, AudioDeviceInfo.TYPE_BLE_HEADSET -> "bluetooth"
    else -> null
  }

  private fun outputs(): Map<String, AudioDeviceInfo> {
    val all = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      audio.availableCommunicationDevices
    } else {
      audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).toList()
    }
    val found = LinkedHashMap<String, AudioDeviceInfo>()
    for (device in all) kindOf(device)?.let { found.putIfAbsent(it, device) }
    return found
  }

  /** Eine Zeile je Ausgang: Art, Tabulator, Name (nur bei Zubehör). */
  @JvmStatic fun devices(): String = outputs().entries.joinToString("\n") { (kind, device) ->
    val name = if (kind == "bluetooth" || kind == "wired") device.productName?.toString().orEmpty() else ""
    "$kind\t${name.replace('\n', ' ').replace('\t', ' ')}"
  }

  private val watcher = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) = route()
    override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) = route()
  }

  /** Lenkt den Ton im Anruf: gewählter Ausgang, sonst Kopfhörer vor Lautsprecher. */
  private fun route() {
    if (mode != CALL) return
    val found = outputs()
    val kind = wanted.takeIf { it in found }
      ?: listOf("bluetooth", "wired", "speaker", "earpiece").firstOrNull { it in found }
      ?: return
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        found[kind]?.let { if (audio.communicationDevice?.id != it.id) audio.setCommunicationDevice(it) }
      } else {
        routeOld(kind)
      }
    } catch (e: Exception) {
      Log.w(TAG, "Ausgang nicht umgeschaltet", e)
    }
    listenAtEar(kind == "earpiece")
  }

  @Suppress("DEPRECATION")
  private fun routeOld(kind: String) {
    val bluetooth = kind == "bluetooth"
    if (bluetooth != audio.isBluetoothScoOn) {
      if (bluetooth) audio.startBluetoothSco() else audio.stopBluetoothSco()
      audio.isBluetoothScoOn = bluetooth
    }
    audio.isSpeakerphoneOn = kind == "speaker"
  }

  /** An der Hörmuschel schaltet der Näherungssensor den Bildschirm aus. */
  @SuppressLint("WakelockTimeout")
  private fun listenAtEar(on: Boolean) {
    if (!on) {
      nearEar?.release()
      nearEar = null
      return
    }
    if (nearEar != null) return
    val power = app.getSystemService(PowerManager::class.java)
    if (!power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return
    nearEar = power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "Rostfrei:Ohr").apply {
      setReferenceCounted(false)
      acquire()
    }
  }

  // ------------------------------------------------------ Klingeln und Anruf

  /** IDLE, RINGING oder CALL. */
  @JvmStatic fun setMode(next: Int) {
    main.post {
      val before = mode
      if (before == next) return@post
      mode = next
      if (before == CALL) endCall()
      if (next == CALL) beginCall()
      vibrate(next == RINGING)
    }
  }

  private fun beginCall() {
    audio.mode = AudioManager.MODE_IN_COMMUNICATION
    focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
      .setAudioAttributes(attributes(CALL))
      .setOnAudioFocusChangeListener({}, main)
      .build()
      .also { audio.requestAudioFocus(it) }
    audio.registerAudioDeviceCallback(watcher, main)
    route()
  }

  private fun endCall() {
    audio.unregisterAudioDeviceCallback(watcher)
    listenAtEar(false)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audio.clearCommunicationDevice() else routeOld("")
    focus?.let { audio.abandonAudioFocusRequest(it) }
    focus = null
    audio.mode = AudioManager.MODE_NORMAL
  }

  @Suppress("DEPRECATION")
  private fun vibrate(on: Boolean) {
    val vibrator = app.getSystemService(Vibrator::class.java) ?: return
    if (on && audio.ringerMode != AudioManager.RINGER_MODE_SILENT) {
      vibrator.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 700, 1300), 0), attributes(RINGING))
    } else {
      vibrator.cancel()
    }
  }

  /** Mitteilung zu einem eingehenden Anruf; ohne Titel verschwindet sie. */
  @JvmStatic fun showIncoming(title: String, text: String, accept: String, decline: String) {
    val manager = app.getSystemService(NotificationManager::class.java)
    if (title.isEmpty()) {
      manager.cancel(INCOMING_ID)
      return
    }
    // Den Klingelton spielt der Rust-Kern, das Vibrieren steuert setMode().
    manager.createNotificationChannel(
      NotificationChannel(INCOMING_CHANNEL, text, NotificationManager.IMPORTANCE_HIGH).apply {
        setSound(null, null)
        enableVibration(false)
      },
    )
    // Annehmen öffnet die App: Das Mikrofon gibt es nur für sichtbare Apps.
    val open = Intent(app, MainActivity::class.java)
      .setAction(Intent.ACTION_MAIN)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val notification = NotificationCompat.Builder(app, INCOMING_CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_rostfrei)
      .setContentTitle(title)
      .setContentText(text)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setOngoing(true)
      .setAutoCancel(true)
      .setContentIntent(PendingIntent.getActivity(app, 10, open, flags))
      .addAction(0, decline, buttonIntent(DECLINE))
      .addAction(0, accept, PendingIntent.getActivity(app, 11, Intent(open).setAction(ACTION_ACCEPT).putExtra(EXTRA_PROOF, proof), flags))
      .build()
    try {
      manager.notify(INCOMING_ID, notification)
    } catch (e: Exception) {
      Log.w(TAG, "Mitteilung zum Anruf nicht möglich", e)
    }
  }

  private const val ACTION_ACCEPT = "dev.rostfrei.client.ACCEPT_CALL"
  private const val EXTRA_PROOF = "proof"
  /** Steht nur in unseren eigenen Mitteilungen: Sonst könnte jede App einen Anruf annehmen. */
  private val proof = UUID.randomUUID().toString()

  /** Wurde in der Mitteilung „Annehmen“ gedrückt? */
  fun isAccept(intent: Intent) = intent.action == ACTION_ACCEPT && intent.getStringExtra(EXTRA_PROOF) == proof

  /** Meldet einen Knopf an den Rust-Kern. Läuft der nicht (mehr), gibt es auch keinen Anruf. */
  fun press(kind: Int) {
    try {
      button(kind)
    } catch (e: UnsatisfiedLinkError) {
      Log.w(TAG, "Kein Anruf aktiv", e)
    }
  }

  fun buttonIntent(kind: Int): PendingIntent = PendingIntent.getBroadcast(
    app, kind,
    Intent(app, CallButtonReceiver::class.java).putExtra(CallButtonReceiver.EXTRA_KIND, kind),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
  )
}

/** Knöpfe in den Mitteilungen: auflegen, stumm schalten, ablehnen. */
class CallButtonReceiver : BroadcastReceiver() {
  companion object {
    const val EXTRA_KIND = "kind"
  }

  override fun onReceive(context: Context, intent: Intent) {
    val kind = intent.getIntExtra(EXTRA_KIND, -1)
    if (kind >= 0) VoiceAudio.press(kind)
  }
}
