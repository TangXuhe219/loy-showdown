package com.loyshowdown.app.overlay

/**
 * 前台应用信号（ADR-183 实机补丁）：无障碍窗口事件 → 目标游戏是否在前台。
 *
 * 为什么存在：`UsageStatsManager` 查询在本机型会**假阴性**（对局中判成「非游戏前台」），
 * 曾导致战斗浮窗被抑制到 2~3 回合后才出现（2026-10-23 实机日志：
 * `showBattleOverlay: 非游戏前台，仅缓存状态不显示窗口` 连续 33 秒）。无障碍服务的
 * `TYPE_WINDOW_STATE_CHANGED` 事件带包名，是系统级权威信号，且服务本就常驻（零新权限）。
 *
 * 语义（**fail-open**，与既有「无法判定时放行」口径一致）：
 * - 有信号且新鲜（≤ [STALE_MS]）⇒ 以其为准（是/否目标包）；
 * - 无信号或过期 ⇒ 返回 `null`（= 不知道）。调用方**不得**把 `null` 当「离开游戏」，
 *   否则又会退回「假阴性抑制浮窗」的老坑。
 *
 * 隐私：只保存**包名**与时间戳，不保存任何界面内容。
 */
object ForegroundSignal {

    /** 信号新鲜期：超过此时长视为未知（用户可能停留在一个页面很久没有任何窗口切换）。 */
    private const val STALE_MS = 60_000L

    @Volatile private var lastPackage: String? = null
    @Volatile private var lastAtMs: Long = 0L

    /** 无障碍窗口事件入口（仅由 [AccessibilityCaptureService] 调用）。 */
    fun onWindowPackage(pkg: String) {
        lastPackage = pkg
        lastAtMs = System.currentTimeMillis()
    }

    /**
     * 目标包是否在前台。
     *
     * @return `true`/`false` = 权威判定；`null` = 无新鲜信号（调用方 fail-open）。
     */
    fun isTargetForeground(targetPackage: String): Boolean? {
        if (targetPackage.isBlank()) return null
        val pkg = lastPackage ?: return null
        if (System.currentTimeMillis() - lastAtMs > STALE_MS) return null
        return pkg == targetPackage
    }

    /** 调试/日志用：最近一次窗口包名（无 = 空串）。 */
    fun lastWindowPackage(): String = lastPackage.orEmpty()
}
