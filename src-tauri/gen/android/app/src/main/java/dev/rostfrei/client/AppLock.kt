package dev.rostfrei.client

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.os.SystemClock
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.webkit.WebView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import com.google.android.material.button.MaterialButton

/**
 * App-Sperre: Rostfrei zeigt seinen Inhalt erst nach Fingerabdruck, Gesicht oder PIN des Geräts.
 *
 * Die Einstellung liegt hier und nicht im Rust-Kern, weil sie schon gelten muss, bevor WebView und
 * Kern gestartet sind. Gesperrt ist nur die Anzeige: Verbindung, Mitteilungen und Anrufe laufen
 * weiter. Die WebView ist solange unsichtbar und angehalten wie im Hintergrund. Damit gilt auch die
 * Oberfläche als verdeckt – sie hält neue Nachrichten also nicht für gelesen.
 *
 * Aufrufe nur auf dem UI-Thread.
 */
class AppLock(private val activity: MainActivity) {
  companion object {
    private const val PREFS = "rostfrei_lock"
    /** Minuten im Hintergrund bis zur Sperre */
    private const val AFTER = "after"
    private const val TEXT = "unlock"
    private const val OFF = -1
    /** Ohne Bildschirmsperre gibt es nichts, womit man Rostfrei öffnen könnte. */
    private const val IMPOSSIBLE = -2
    /** So lange darf eine Dateiauswahl oder Kamera dauern, die Rostfrei selbst geöffnet hat. */
    private const val PICKING_MS = 120_000L
    private val RUST = Color.rgb(0xc2, 0x41, 0x0c)

    // Gilt für den Prozess: Er kann weiterlaufen, während Android die Activity neu anlegt.
    private var unlocked = false
    private var leftAt = 0L
  }

  private val prefs by lazy { activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }
  private val keyguard by lazy { activity.getSystemService(KeyguardManager::class.java) }
  private val after get() = prefs.getInt(AFTER, OFF)

  private var webView: WebView? = null
  private var cover: View? = null
  private var name: TextView? = null
  private var light = false
  /** Rostfrei hat selbst etwas geöffnet, aus dem man gleich zurückkommt. */
  private var picking = false

  private var answer: ((Boolean) -> Unit)? = null
  /** Von allein fragt Rostfrei nur einmal je Rückkehr; danach gibt es den Knopf. */
  private var askNow = true

  private val back = object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
      activity.moveTaskToBack(true)
    }
  }

  /** Android 10 und älter: Systemseite für Fingerabdruck oder PIN. Kommt vor onResume zurück. */
  private val confirmation =
    activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
      askNow = false
      finish(it.resultCode == Activity.RESULT_OK)
    }

  // ------------------------------------------------ Lebenslauf der Activity

  fun created() {
    hideInOverview()
    check()
  }

  fun started() = check()

  fun resumed() {
    // WryActivity.onResume() hat die WebView gerade geweckt.
    if (cover != null) webView?.onPause()
    if (answer != null) return
    check()
    leftAt = 0
    picking = false
    if (cover != null && askNow) unlock()
  }

  fun stopped() {
    if (activity.isChangingConfigurations) return
    leftAt = SystemClock.elapsedRealtime()
    askNow = true
  }

  /** Nach startActivityForResult(): Dateiauswahl oder Kamera ist offen. */
  fun opened() {
    picking = true
  }

  fun attach(web: WebView) {
    webView = web
    // requestFocus() nach dem Entsperren soll nicht den ersten Knopf der Oberfläche auswählen.
    web.settings.setNeedInitialFocus(false)
    if (cover == null) return
    veil(web)
    // „Zurück“ bekommt, wer sich zuletzt anmeldet – und das war gerade die WebView.
    back.remove()
    activity.onBackPressedDispatcher.addCallback(back)
  }

  /** Hinter der Sperre sieht man die Rahmenfarbe des Designs. */
  fun framed(light: Boolean) {
    this.light = light
    name?.setTextColor(textColor())
  }

  // ------------------------------------------------------------ Einstellung

  fun state(): Int = if (keyguard.isDeviceSecure) after else IMPOSSIBLE

  /** Wer die Sperre ändert, muss sie auch öffnen können. `done` läuft in jedem Fall. */
  fun change(minutes: Int, title: String, done: () -> Unit) {
    if (!keyguard.isDeviceSecure || answer != null) return done()
    ask(title) { ok ->
      if (ok) {
        prefs.edit().putInt(AFTER, minutes.coerceIn(OFF, 60)).apply()
        unlocked = true
        hideInOverview()
      }
      done()
    }
  }

  fun setText(unlock: String) {
    if (unlock != prefs.getString(TEXT, null)) prefs.edit().putString(TEXT, unlock).apply()
  }

  private fun text() = prefs.getString(TEXT, null) ?: "Rostfrei"

  // ---------------------------------------------------------------- Sperren

  private fun check() {
    if (answer != null) return
    if (after != OFF && keyguard.isDeviceSecure && (!unlocked || awayTooLong())) {
      unlocked = false
      show()
    } else {
      hide()
    }
  }

  private fun awayTooLong(): Boolean {
    if (leftAt == 0L) return false
    val limit = after * 60_000L
    return SystemClock.elapsedRealtime() - leftAt >= if (picking) maxOf(limit, PICKING_MS) else limit
  }

  private fun unlock() {
    askNow = false
    ask(text()) { ok ->
      if (ok) {
        unlocked = true
        leftAt = 0
        hide()
      }
    }
  }

  /** Nur unsichtbar genügt nicht: Kommt das Fenster zurück, hält sich die Seite sonst für sichtbar. */
  private fun veil(web: WebView) {
    web.visibility = View.INVISIBLE
    web.onPause()
  }

  private fun show() {
    if (cover != null) return
    webView?.let(::veil)
    // Nicht in den Inhaltsbereich: Den ersetzt die WebView, sobald sie fertig ist.
    cover = build().also { (activity.window.decorView as ViewGroup).addView(it, ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT)) }
    activity.onBackPressedDispatcher.addCallback(back)
  }

  private fun hide() {
    val view = cover ?: return
    (activity.window.decorView as ViewGroup).removeView(view)
    cover = null
    name = null
    back.remove()
    webView?.apply {
      onResume()
      visibility = View.VISIBLE
      requestFocus()
    }
  }

  private fun build(): View {
    fun dp(size: Int) = (size * activity.resources.displayMetrics.density).toInt()
    val icon = ImageView(activity).apply {
      setImageDrawable(activity.packageManager.getApplicationIcon(activity.applicationInfo))
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    name = TextView(activity).apply {
      text = "Rostfrei"
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
      setTextColor(textColor())
    }
    val button = MaterialButton(activity).apply {
      text = text()
      setTextColor(Color.WHITE)
      backgroundTintList = ColorStateList.valueOf(RUST)
      setOnClickListener { unlock() }
    }
    return LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      isClickable = true
      addView(icon, LinearLayout.LayoutParams(dp(76), dp(76)))
      addView(name, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { setMargins(0, dp(16), 0, dp(28)) })
      addView(button, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
    }
  }

  private fun textColor() = if (light) Color.rgb(0x1f, 0x1a, 0x17) else Color.rgb(0xee, 0xe8, 0xe3)

  /** App-Übersicht: kein Bild vom Inhalt. Vor Android 13 verhindert das auch Bildschirmfotos. */
  private fun hideInOverview() {
    val on = after != OFF
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      activity.setRecentsScreenshotEnabled(!on)
    } else if (on) {
      activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    } else {
      activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
  }

  // ----------------------------------------------------------------- Fragen

  private fun ask(title: String, done: (Boolean) -> Unit) {
    if (answer != null) return
    answer = done
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) prompt(title) else confirm(title)
    } catch (e: RuntimeException) {
      Log.w("Rostfrei", "Entsperren über das System nicht möglich", e)
      finish(false)
    }
  }

  private fun finish(ok: Boolean) {
    val done = answer ?: return
    answer = null
    done(ok)
  }

  @RequiresApi(Build.VERSION_CODES.R)
  private fun prompt(title: String) {
    val callback = object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = finish(true)

      override fun onAuthenticationError(code: Int, message: CharSequence) = finish(false)
    }
    BiometricPrompt.Builder(activity)
      .setTitle(title)
      .setConfirmationRequired(false)
      .setAllowedAuthenticators(Authenticators.BIOMETRIC_WEAK or Authenticators.DEVICE_CREDENTIAL)
      .build()
      .authenticate(CancellationSignal(), activity.mainExecutor, callback)
  }

  /** Bietet auf älteren Geräten von allein auch den Fingerabdruck an. */
  @Suppress("DEPRECATION")
  private fun confirm(title: String) {
    val intent = keyguard.createConfirmDeviceCredentialIntent(title, null) ?: return finish(false)
    confirmation.launch(intent)
  }
}
