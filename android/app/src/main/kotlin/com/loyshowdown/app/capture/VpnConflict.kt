package com.loyshowdown.app.capture

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities

/**
 * VPN 冲突检测（用户 2026-11-07 拍板：方案 B「开启前明确告知会断开当前 VPN」）。
 *
 * ## 为什么需要
 *
 * Android **同时只允许一个活跃 VPN**。用户可能正挂着 Tailscale / 加速器 / 公司 VPN，
 * 此时开启对局识别会**直接把它顶掉**——对方表现为"网突然断了"，而我们的界面什么也
 * 没说。用户原话：「抢 VPN 是不合理的」。
 *
 * ## 判定口径（保守，只用于"提醒"，不用于"禁止"）
 *
 * - 本应用采集已在运行 ⇒ 活动网络就是我们的 VPN ⇒ **不算冲突**；
 * - 采集未运行，且活动网络带 `TRANSPORT_VPN` ⇒ 有**其它** VPN 在跑 ⇒ 需要确认；
 * - 活动网络查不到（权限/系统限制）⇒ 按"无冲突"处理（不阻断正常流程，
 *   宁可漏一次提醒，也不让用户因为查不到网络而开不了功能）。
 *
 * 注意：Android 不提供"这个 VPN 属于哪个应用"的公开查询，所以这里只能判断
 * 「有 VPN」，不能判断「是不是我们自己的」——用「采集是否在运行」来区分，
 * 两者结合足以覆盖实际场景。
 */
object VpnConflict {

    /** 是否有**其它** VPN 正在运行（本应用采集未运行时的活动 VPN 即视为"其它"）。 */
    fun otherVpnActive(context: Context): Boolean {
        // 我们自己在跑 ⇒ 活动 VPN 就是我们，不存在冲突。
        if (ProtocolCaptureProbe.isServiceRunning(context)) return false
        return runCatching {
            val cm = context.getSystemService(ConnectivityManager::class.java) ?: return false
            val active = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(active) ?: return false
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
        }.getOrDefault(false)
    }
}
