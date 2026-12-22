package dev.rostfrei.client

import android.Manifest
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.os.Bundle
import android.view.View
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewFeature
import java.util.concurrent.Executor

class MainActivity : TauriActivity() {
  companion object {
    /** Muss zu den <activity-alias>-Einträgen im Manifest passen. */
    private val ICONS = listOf("rost", "wald", "ozean", "lavendel", "kirsche", "gold", "nacht", "hell")
    private const val PREFS = "rostfrei_icon"
    private const val PENDING = "pending"
  }

  /** Zuletzt von Android bestätigter WebView-Proxy ("" = direkt, null = offen). */
  @Volatile private var proxyApplied: String? = null

  /** Antwort auf die Mikrofonfrage: 0 = offen, 1 = erlaubt, 2 = verweigert */
  private var microphone = 0
  private val microphoneQuestion =
    registerForActivityResult(ActivityResultContracts.RequestPermission()) { microphone = if (it) 1 else 2 }

  override fun onCreate(savedInstanceState: Bundle?) {
    VoiceAudio.setUp(this)
    Notices.setUp(this)
    // Helle Symbole in den Systemleisten, passend zum dunklen Rahmen.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
    if (savedInstanceState == null) Notices.opened(intent)

    // Systemleisten, Kamera-Aussparung und Bildschirmtastatur als Innenabstand:
    // Die Oberfläche bleibt vollständig sichtbar und das Eingabefeld rutscht mit
    // der Tastatur nach oben – unabhängig davon, was die WebView selbst kann.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val area = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      view.setPadding(area.left, area.top, area.right, area.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    // „Annehmen“ in der Mitteilung zu einem Anruf
    if (VoiceAudio.isAccept(intent)) VoiceAudio.press(VoiceAudio.ACCEPT)
    Notices.opened(intent)
  }

  override fun onStop() {
    super.onStop()
    // Erst im Hintergrund umschalten: Wechselt der Starter-Eintrag, während die
    // App sichtbar ist, schließen manche Android-Versionen sie sofort.
    applyPendingIcon()
  }

  /** Per JNI aus Rust (src-tauri/src/app_icon.rs): App-Icon vormerken. */
  fun setLauncherIcon(id: String): Boolean {
    if (id !in ICONS) return false
    getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(PENDING, id).apply()
    return true
  }

  /** Per JNI aus Rust: Verknüpfung mit eigenem Bild auf dem Startbildschirm anlegen. */
  fun pinShortcut(png: ByteArray, label: String): Boolean {
    if (!ShortcutManagerCompat.isRequestPinShortcutSupported(this)) return false
    val source = BitmapFactory.decodeByteArray(png, 0, png.size) ?: return false
    // Adaptives Icon: sichtbar sind die mittleren 72 von 108 dp.
    val size = 432
    val inset = size / 6f
    val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
    Canvas(bitmap).drawBitmap(
      source, null, RectF(inset, inset, size - inset, size - inset),
      Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG),
    )
    val intent = Intent(this, MainActivity::class.java).setAction(Intent.ACTION_MAIN)
    val shortcut = ShortcutInfoCompat.Builder(this, "eigenes-icon-${System.currentTimeMillis()}")
      .setShortLabel(label)
      .setIcon(IconCompat.createWithAdaptiveBitmap(bitmap))
      .setIntent(intent)
      .build()
    return ShortcutManagerCompat.requestPinShortcut(this, shortcut, null)
  }

  /**
   * Per JNI aus Rust (src-tauri/src/network.rs): Proxy für alle WebViews der App,
   * z. B. "socks5://127.0.0.1:9050" für Tor; leer = direkt. Die Loginseite läuft
   * im Hauptfenster und geht damit ebenfalls über den Proxy. Ohne Rückfall auf
   * direkte Verbindungen. Wirksam erst, wenn webViewProxy() die Regel liefert.
   */
  fun setWebViewProxy(rule: String): Boolean {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) return false
    val executor = Executor { it.run() }
    proxyApplied = null
    return try {
      val controller = ProxyController.getInstance()
      if (rule.isEmpty()) {
        controller.clearProxyOverride(executor) { proxyApplied = "" }
      } else {
        val config = ProxyConfig.Builder().addProxyRule(rule).build()
        controller.setProxyOverride(config, executor) { proxyApplied = rule }
      }
      true
    } catch (e: Exception) {
      android.util.Log.w("Rostfrei", "WebView-Proxy konnte nicht gesetzt werden", e)
      false
    }
  }

  /** Per JNI: der zuletzt wirksam gewordene Proxy, siehe setWebViewProxy(). */
  fun webViewProxy(): String? = proxyApplied

  /**
   * Per JNI aus Rust (src-tauri/src/background.rs): Vordergrunddienst für
   * Hintergrundverbindung oder Anruf. Die Texte kommen übersetzt aus dem
   * Rust-Kern, eine Zeile je Text.
   */
  fun setBackground(kind: Int, camera: Boolean, since: Long, texts: String): Boolean =
    BackgroundService.update(this, kind, camera, since, texts.split('\n').toTypedArray())

  /** Per JNI (src-tauri/src/voice_android.rs): fragt nach dem Mikrofon, falls nötig. */
  fun askMicrophone(): Int {
    val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
    if (granted == PackageManager.PERMISSION_GRANTED) return 1
    microphone = 0
    return try {
      microphoneQuestion.launch(Manifest.permission.RECORD_AUDIO)
      0
    } catch (e: Exception) {
      android.util.Log.w("Rostfrei", "Mikrofonfrage nicht möglich", e)
      2
    }
  }

  /** Per JNI: Antwort auf askMicrophone(). */
  fun microphoneAnswer(): Int = microphone

  // Per JNI (src-tauri/src/files.rs): Dateien im Ordner „Downloads“; `null` = fehlgeschlagen
  fun createDownload(name: String): String? = attempt { Downloads.create(this, name) }

  fun finishDownload(address: String): String? = attempt { Downloads.finish(this, address) }

  fun discardDownload(address: String): String? = attempt { Downloads.discard(this, address); "" }

  fun openDownload(address: String): String? = attempt { Downloads.open(this, address); "" }

  private fun attempt(step: () -> String?): String? =
    try {
      step()
    } catch (e: Exception) {
      android.util.Log.w("Rostfrei", "Download-Schritt fehlgeschlagen", e)
      null
    }

  /** Per JNI: Über diese Klasse laufen Mikrofon und Lautsprecher. */
  fun voiceAudio(): Class<*> = VoiceAudio::class.java

  /** Per JNI (src-tauri/src/notify/android.rs): Mitteilungen zu Nachrichten. */
  fun notices(): Class<*> = Notices::class.java

  private fun applyPendingIcon() {
    val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
    val wanted = prefs.getString(PENDING, null) ?: return
    prefs.edit().remove(PENDING).apply()
    val base = MainActivity::class.java.`package`?.name ?: return
    fun alias(id: String) = ComponentName(this, "$base.Icon${id.replaceFirstChar { it.uppercase() }}")
    try {
      // Zuerst den neuen Eintrag aktivieren, damit immer einer vorhanden ist.
      packageManager.setComponentEnabledSetting(
        alias(wanted), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP,
      )
      for (id in ICONS) {
        if (id == wanted) continue
        packageManager.setComponentEnabledSetting(
          alias(id), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP,
        )
      }
    } catch (e: Exception) {
      android.util.Log.w("Rostfrei", "App-Icon konnte nicht gewechselt werden", e)
    }
  }
}
