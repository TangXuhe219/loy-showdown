package com.loyshowdown.app.data

import android.content.Context

/**
 * VPN 授权状态缓存（2026-11-08 实机事故修复）。
 *
 * ## 为什么不能每次都用 `VpnService.prepare()` 查
 *
 * 用户报障：「没有接管 VPN，但是应用一开启原本的 Tailscale 就断了」。
 * 排查定位：`FloatingAssistantGate.readAssistantGate`（`onResume` 每次刷新）与
 * `FloatingBallControllerImpl.isVpnConsentGranted` 都拿 `VpnService.prepare(context) == null`
 * 当"是否已授权"的判据。`prepare()` 的语义是**准备建立一条新 VPN**，不是只读查询——
 * 在部分厂商 ROM（实测 HyperOS）上，任何应用调用它都会让系统把**当前活跃 VPN 收掉**。
 * 于是：打开 App ⇒ 门控刷新 ⇒ prepare() ⇒ Tailscale 被踢，而我们自己的 VPN 并没有起。
 *
 * ## 口径
 *
 * - 只有**用户显式开启/授权**的流程才允许调 `VpnService.prepare()`，并在结果确定时写本缓存；
 * - 门控/状态展示一律读缓存（默认 false = 未授权，引导用户去开启，不会误判为可用）；
 * - 采集真正 `establish()` 失败（返回 null / 抛 SecurityException）⇒ 视为授权已失效，
 *   清缓存，下次开启重新走系统授权（L1-019：不假装授权还在）。
 */
object VpnConsentStore {

    private const val PREFS = "loy_vpn_consent"
    private const val KEY_GRANTED = "granted"

    fun isGranted(context: Context): Boolean =
        context.applicationContext
            .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getBoolean(KEY_GRANTED, false)

    fun setGranted(context: Context, granted: Boolean) {
        context.applicationContext
            .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_GRANTED, granted)
            .apply()
    }
}
