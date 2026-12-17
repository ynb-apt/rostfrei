package dev.rostfrei.client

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
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  companion object {
    /** Muss zu den <activity-alias>-Einträgen im Manifest passen. */
    private val ICONS = listOf("rost", "wald", "ozean", "lavendel", "kirsche", "gold", "nacht", "hell")
    private const val PREFS = "rostfrei_icon"
    private const val PENDING = "pending"
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // Helle Symbole in den Systemleisten, passend zum dunklen Rahmen.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)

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
