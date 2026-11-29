package com.loyshowdown.app.service

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Process
import com.loyshowdown.app.MainActivity

/**
 * 进程重启（B 方案「立即重启生效」）。
 *
 * 为什么不用更简单的写法：
 * - `finish()` + `startActivity()`：时序不稳，系统可能忽略同一进程内的重启请求。
 * - `System.exit(0)`：不重建 Application / Hilt 容器，`ensureSeedDb` 不会再跑，
 *   热更库不会被采用——等于没重启。
 * - ProcessPhoenix（三方库）：为单个动作引入依赖不划算，且它同样依赖 AlarmManager 兜底。
 *
 * 做法：交给系统闹钟 100ms 后拉起新实例（跨进程调度，不受当前进程退出影响），
 * 随即自杀。新进程启动 → Application 重建 → Hilt 重建 → ensureSeedDb 采用
 * `seed_hotfix/seed_rust.db` → 新数据生效。
 */
object AppRestarter {

    /** 重启延时：留出时间让闹钟落定，再杀进程。 */
    private const val RESTART_DELAY_MS = 100L

    fun restart(context: Context) {
        val intent = Intent(context, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        }
        val pending = PendingIntent.getActivity(
            context,
            0,
            intent,
            PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val alarm = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        alarm.set(AlarmManager.RTC, System.currentTimeMillis() + RESTART_DELAY_MS, pending)
        Process.killProcess(Process.myPid())
    }
}
