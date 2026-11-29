package com.loyshowdown.spectate.core.harvest

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.time.Duration
import java.time.LocalDateTime
import java.util.concurrent.TimeUnit

/**
 * 羁绊采集定时提醒（ADR-431 D5 · 第一批口径）。
 *
 * **只做提醒，不做无人值守**：到点发通知，用户点通知进 app、再点「开始采集」。
 * 原因：锁屏无法点按 + 视觉零权级（L1-020），自动导航到排行页的失败率不可控。
 *
 * 调度用 WorkManager（每日周期 + 首次延迟到指定时刻），不依赖精确闹钟权限。
 */
object HarvestScheduler {

    const val PREFS = "harvest_schedule"
    const val DEFAULT_HOUR = 9
    const val DEFAULT_MINUTE = 0

    private const val KEY_ENABLED = "enabled"
    private const val KEY_HOUR = "hour"
    private const val KEY_MINUTE = "minute"
    private const val WORK_NAME = "spectate_harvest_reminder"

    fun isEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, false)

    fun hour(context: Context): Int = prefs(context).getInt(KEY_HOUR, DEFAULT_HOUR)

    fun minute(context: Context): Int = prefs(context).getInt(KEY_MINUTE, DEFAULT_MINUTE)

    fun schedule(context: Context, hour: Int, minute: Int) {
        require(hour in 0..23) { "hour 必须在 0..23" }
        require(minute in 0..59) { "minute 必须在 0..59" }
        prefs(context).edit()
            .putBoolean(KEY_ENABLED, true)
            .putInt(KEY_HOUR, hour)
            .putInt(KEY_MINUTE, minute)
            .apply()

        val delayMs = initialDelayMillis(LocalDateTime.now(), hour, minute)
        val request = PeriodicWorkRequestBuilder<HarvestReminderWorker>(1, TimeUnit.DAYS)
            .setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            WORK_NAME,
            ExistingPeriodicWorkPolicy.UPDATE,
            request,
        )
        Log.i(TAG, "定时提醒已设置 ${"%02d:%02d".format(hour, minute)}（首次 ${delayMs / 60_000} 分钟后）")
    }

    fun cancel(context: Context) {
        prefs(context).edit().putBoolean(KEY_ENABLED, false).apply()
        WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
    }

    /** 下一次触发延迟；今天该时刻已过/正好是此刻 → 明天（纯函数，可单测）。 */
    fun initialDelayMillis(now: LocalDateTime, hour: Int, minute: Int): Long {
        var target = now.toLocalDate().atTime(hour, minute)
        if (!target.isAfter(now)) target = target.plusDays(1)
        return Duration.between(now, target).toMillis()
    }

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private const val TAG = "LoyHarvestSchedule"
}

/** 到点提醒：点通知进监控 app 的采集卡。 */
class HarvestReminderWorker(
    appContext: Context,
    params: WorkerParameters,
) : Worker(appContext, params) {

    override fun doWork(): Result {
        val ctx = applicationContext
        if (!HarvestScheduler.isEnabled(ctx)) return Result.success()
        val hour = HarvestScheduler.hour(ctx)
        val minute = HarvestScheduler.minute(ctx)
        postReminder(ctx, hour, minute)
        return Result.success()
    }

    private fun postReminder(ctx: Context, hour: Int, minute: Int) {
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ID,
                    "羁绊采集提醒",
                    NotificationManager.IMPORTANCE_DEFAULT,
                ),
            )
        }
        if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) {
            Log.w(TAG, "通知被系统关闭，提醒未送达")
            return
        }
        val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
        val pi = PendingIntent.getActivity(
            ctx,
            0,
            launch ?: Intent(),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setContentTitle("该采羁绊排行榜了")
            .setContentText("${"%02d:%02d".format(hour, minute)} 定时提醒 · 点此进入采集")
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        runCatching { nm.notify(NOTIFICATION_ID, notification) }
            .onFailure { Log.w(TAG, "提醒通知发送失败: ${it.javaClass.simpleName}") }
    }

    private companion object {
        const val TAG = "LoyHarvestReminder"
        const val CHANNEL_ID = "spectate_harvest_reminder"
        const val NOTIFICATION_ID = 0x5352
    }
}
