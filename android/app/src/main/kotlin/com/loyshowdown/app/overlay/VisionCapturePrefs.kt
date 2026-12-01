package com.loyshowdown.app.overlay

import android.content.Context
import android.content.SharedPreferences

/**
 * 「画面识别」总开关（ADR-437 的 Android 落地 · 2026-12-01）。
 *
 * 语义（与桌面 `assistant_mode.json` 的 `visionCaptureEnabled` **同名同义**，L1-012 契约同源）：
 * - `true`（缺省）= 读屏识别可用：无障碍截屏 / MediaProjection 投影按既有策略工作；
 * - `false` = **纯协议模式**：两条截屏后端一律拒绝受理（[AccessibilityCaptureService.takeScreenshot]
 *   与 [ScreenCaptureManager.captureScreenshot] 同口径闸），并主动释放已建立的 MediaProjection
 *   会话 ⇒ 系统的「屏幕正在被捕获」提示（各厂商表现不一：状态栏芯片 / 屏幕边框）随之消失。
 *   协议采集（VpnService）、账本、统计上报、对局记录完全不受影响。
 *
 * 为什么闸在截屏后端而不是调用点：截屏调用点有轮询 / 手动点球 / 首发取证 / 角标探测 /
 * 技能面板探针等多处，调用点闸不干净（漏一处就重新点亮系统提示）。两个后端是全部截屏链的
 * 唯一出口，收口在这两处即可（L1-016）。
 *
 * 存储：复用 `floating_overlay` prefs（与自动开局/军师档位同一份），键 [PREFS_KEY]。
 */
object VisionCapturePrefs {

    /** 持久化键（`floating_overlay` prefs）。 */
    const val PREFS_KEY = "floating_vision_capture_enabled"

    /** 缺省 = 开（与桌面 `visionCaptureEnabled` 缺省 true 一致）。 */
    const val DEFAULT = true

    private const val PREFS_NAME = "floating_overlay"

    private fun prefs(context: Context): SharedPreferences =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    /** 当前是否允许读屏（缺键/异常 ⇒ 开）。 */
    fun isEnabled(context: Context): Boolean = runCatching {
        prefs(context).getBoolean(PREFS_KEY, DEFAULT)
    }.getOrDefault(DEFAULT)

    /** 写开关（设置卡点选即时落盘；执行侧每次截屏现读，无需重启）。 */
    fun setEnabled(context: Context, enabled: Boolean) {
        runCatching {
            prefs(context).edit().putBoolean(PREFS_KEY, enabled).apply()
        }
    }
}
