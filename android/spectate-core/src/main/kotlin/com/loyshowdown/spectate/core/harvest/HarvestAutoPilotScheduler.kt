package com.loyshowdown.spectate.core.harvest

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import java.time.LocalDateTime
import java.time.ZoneId

/**
 * 羁绊采集定时全自动 · 调度（ADR-432 D1/D2）。
 *
 * 每天 16:00（可改）用 AlarmManager `setExactAndAllowWhileIdle(RTC_WAKEUP)` 唤醒；
 * 只负责「到点叫醒」，实际流程在 [HarvestAutoPilotService]。
 * 接收器每触发一次就预约次日同一时刻（一次性闹钟）。
 */
object HarvestAutoPilotScheduler {

    private const val TAG = "LoyHarvestAlarm"
    const val PREFS = "harvest_autopilot"
    const val DEFAULT_HOUR = 16
    const val DEFAULT_MINUTE = 0

    private const val KEY_ENABLED = "enabled"
    private const val KEY_HOUR = "hour"
    private const val KEY_MINUTE = "minute"
    private const val KEY_LAST_TRIGGER = "last_trigger_at"
    private const val REQ_CODE = 0x5353

    fun isEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, false)

    fun hour(context: Context): Int = prefs(context).getInt(KEY_HOUR, DEFAULT_HOUR)

    fun minute(context: Context): Int = prefs(context).getInt(KEY_MINUTE, DEFAULT_MINUTE)

    fun lastTriggerAt(context: Context): Long = prefs(context).getLong(KEY_LAST_TRIGGER, 0L)

    fun enable(context: Context, hour: Int = hour(context), minute: Int = minute(context)) {
        require(hour in 0..23 && minute in 0..59)
        prefs(context).edit()
            .putBoolean(KEY_ENABLED, true)
            .putInt(KEY_HOUR, hour)
            .putInt(KEY_MINUTE, minute)
            .apply()
        scheduleNext(context, hour, minute)
    }

    fun disable(context: Context) {
        prefs(context).edit().putBoolean(KEY_ENABLED, false).apply()
        alarmManager(context).cancel(alarmIntent(context))
    }

    /** 预约下一次（次日或今天若未到点）。 */
    fun scheduleNext(context: Context, hour: Int = hour(context), minute: Int = minute(context)) {
        if (!isEnabled(context)) return
        val now = LocalDateTime.now()
        var target = now.toLocalDate().atTime(hour, minute)
        if (!target.isAfter(now)) target = target.plusDays(1)
        val triggerAt = target.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
        val am = alarmManager(context)
        val pi = alarmIntent(context)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !am.canScheduleExactAlarms()) {
                // 未授予精确闹钟：退化为非精确（±15 分钟），不阻断
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
                Log.w(TAG, "无精确闹钟权限，退化为非精确调度 target=$target")
            } else {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
                Log.i(TAG, "已预约自动采集 target=$target")
            }
        } catch (t: Throwable) {
            Log.w(TAG, "预约失败: ${t.javaClass.simpleName}")
        }
    }

    internal fun markTriggered(context: Context) {
        prefs(context).edit().putLong(KEY_LAST_TRIGGER, System.currentTimeMillis()).apply()
    }

    private fun alarmIntent(context: Context): PendingIntent {
        val intent = Intent(context, HarvestAlarmReceiver::class.java)
            .setAction(HarvestAlarmReceiver.ACTION_FIRE)
        return PendingIntent.getBroadcast(
            context,
            REQ_CODE,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun alarmManager(context: Context) =
        context.getSystemService(Context.ALARM_SERVICE) as AlarmManager

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}

/** 到点广播：记触发时间、预约次日、叫醒并启动自动流程。 */
class HarvestAlarmReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION_FIRE = "com.loyshowdown.spectate.harvest.AUTO_FIRE"
    }

    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != ACTION_FIRE) return
        HarvestAutoPilotScheduler.markTriggered(context)
        // 先预约次日，避免流程崩溃导致明天不再触发
        HarvestAutoPilotScheduler.scheduleNext(context)
        HarvestWakeActivity.start(context)
    }
}
