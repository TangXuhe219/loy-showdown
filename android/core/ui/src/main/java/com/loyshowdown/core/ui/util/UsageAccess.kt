package com.loyshowdown.core.ui.util

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.os.Process

/**
 * 「使用情况访问」特殊权限的真实状态判定（单点实现，ADR-181 P1 · CORR-UI-009）。
 *
 * 背景（2026-10-22 真机）：旧实现只捕获 `queryEvents` 的 `SecurityException`——
 * HyperOS/MIUI 未授权时**不抛异常、只返回空游标**，于是权限检测页恒绿、
 * 悬浮球前台门控误判（在游戏前台仍提示「请在游戏中使用」）。
 *
 * 现行判定 = **AppOps 放行 且 近 60s 事件流确有事**（双条件）：
 * - 部分 ROM 对 AppOps 返回默认放行 ⇒ 用事件流复核；
 * - 代价：完全静置 60s 的设备可能误报「未授权」——后果是「永不锁定/放行」，
 *   属于安全侧降级（不会把可用功能误关）。
 */
object UsageAccess {

    fun isGranted(context: Context): Boolean {
        return try {
            val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager
                ?: return false
            val mode = appOps.checkOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                context.packageName,
            )
            if (mode != AppOpsManager.MODE_ALLOWED) return false

            val manager = context.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
                ?: return false
            val end = System.currentTimeMillis()
            val events = manager.queryEvents(end - 60_000L, end) ?: return false
            val item = UsageEvents.Event()
            while (events.hasNextEvent()) {
                if (events.getNextEvent(item)) return true
            }
            false
        } catch (_: Exception) {
            false
        }
    }
}
