package dev.rostfrei.client

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONException

/**
 * Erinnerungen an gemerkte Nachrichten.
 *
 * Der Rust-Kern (src-tauri/src/saved.rs) übergibt bei jeder Änderung alle Erinnerungen.
 * Melden soll sie der Wecker von Android, damit sie auch kommen, wenn Rostfrei nicht läuft.
 */
object Reminders {
  private const val TAG = "Rostfrei"
  private const val CHANNEL = "rostfrei_reminders"
  private const val ID = 7305
  private const val STORE = "reminders"
  private const val LIST = "list"
  private const val NAME = "channel"
  private const val SHOWN = "shown"
  /** So viele verpasste Erinnerungen melden sich auf einmal; der Posteingang zeigt alle. */
  private const val AT_ONCE = 3

  private class Entry(val key: String, val at: Long, val title: String, val text: String) {
    /** Auf später verschoben zählt sie als neue Erinnerung. */
    val mark = "$at $key"
  }

  private fun store(context: Context) = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)

  private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

  private fun entries(context: Context): List<Entry> = try {
    val list = JSONArray(store(context).getString(LIST, null) ?: "[]")
    List(list.length()) { i -> list.getJSONObject(i).run { Entry(getString("key"), getLong("at"), getString("title"), getString("text")) } }
  } catch (e: JSONException) {
    Log.w(TAG, "Erinnerungen unlesbar", e)
    emptyList()
  }

  /** Neuer Stand: `list` ist `[{key, at, title, text}]`, `name` der Name des Mitteilungskanals. */
  @Synchronized fun set(context: Context, list: String, name: String) {
    store(context).edit().putString(LIST, list).putString(NAME, name).apply()
    // Erledigt oder verschoben: Die Mitteilung dazu verschwindet
    val now = System.currentTimeMillis()
    val due = entries(context).filter { it.at <= now }.map { it.key }
    val manager = manager(context)
    for (n in manager.activeNotifications) if (n.id == ID && n.tag !in due) manager.cancel(n.tag, n.id)
    update(context)
  }

  /** Zeigt, was fällig ist – jede Erinnerung einmal – und stellt den Wecker auf die nächste. */
  @Synchronized fun update(context: Context) {
    val now = System.currentTimeMillis()
    val (due, later) = entries(context).sortedBy { it.at }.partition { it.at <= now }
    val shown = store(context).getStringSet(SHOWN, null).orEmpty()
    due.filter { it.mark !in shown }.takeLast(AT_ONCE).forEach { show(context, it) }
    store(context).edit().putStringSet(SHOWN, due.map { it.mark }.toSet()).apply()
    wake(context, later.firstOrNull()?.at)
  }

  private fun wake(context: Context, at: Long?) {
    val receiver = Intent(context, ReminderReceiver::class.java)
    val alarm = PendingIntent.getBroadcast(context, 0, receiver, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    // Nach einem Neustart des Geräts kennt Android den Wecker nicht mehr. Nur dafür startet
    // Rostfrei dann von selbst, und nur solange eine Erinnerung offen ist.
    context.packageManager.setComponentEnabledSetting(
      ComponentName(context, ReminderReceiver::class.java),
      if (at == null) PackageManager.COMPONENT_ENABLED_STATE_DEFAULT else PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
      PackageManager.DONT_KILL_APP,
    )
    val alarms = context.getSystemService(AlarmManager::class.java)
    if (at == null) {
      alarms.cancel(alarm)
    } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarms.canScheduleExactAlarms()) {
      alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarm)
    } else {
      alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarm)
    }
  }

  @SuppressLint("MissingPermission")
  private fun show(context: Context, entry: Entry) {
    val manager = manager(context)
    val name = store(context).getString(NAME, null) ?: "Rostfrei"
    manager.createNotificationChannel(NotificationChannel(CHANNEL, name, NotificationManager.IMPORTANCE_HIGH))
    val notification = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_rostfrei)
      .setContentTitle(entry.title)
      .setContentText(entry.text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(entry.text))
      .setCategory(NotificationCompat.CATEGORY_REMINDER)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setDefaults(NotificationCompat.DEFAULT_ALL)
      .setWhen(entry.at)
      .setAutoCancel(true)
      .setContentIntent(Notices.open(context, entry.key))
      .build()
    try {
      manager.notify(entry.key, ID, notification)
    } catch (e: Exception) {
      Log.w(TAG, "Erinnerung nicht möglich", e)
    }
  }
}

/** Der Wecker klingelt, oder das Gerät hat neu gestartet. */
class ReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = Reminders.update(context)
}
