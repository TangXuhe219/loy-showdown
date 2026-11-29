package com.loyshowdown.app.ui.components

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.provider.Settings
import com.loyshowdown.core.ui.util.UsageAccess
import com.loyshowdown.feature.battleui.contract.FloatingBallController

/**
 * 悬浮助手权限门（2026-10-26 · 对齐 Windows AssistantPreflightSection 的分层口径）。
 *
 * 分层（按功能深度，不是一次性全要）：
 * - 基础能力：内测资格 + 悬浮窗（悬浮球/面板可见）
 * - 协议真值（深度 1）：VPN 采集授权（回合/血量/技能/军师；首次开开关时系统确认）
 * - 视觉增强（深度 2）：无障碍截屏（头像/形态补全；API 30+）
 * - 自动化（深度 3 · 可选）：使用情况访问（前台应用自动检测；未开启走窗口事件兜底）
 *
 * 实际实现效果：
 * - [ready] 只要求「基础 + 视觉增强」通过 ⇒ 入口卡显示「权限已就绪」并变成 VPN 开关；
 * - VPN 授权不提前索要，用户点开关时才走「本应用确认窗 → 系统授权窗」；
 * - 无障碍未开启时仅视觉补全不可用，协议真值链路不受影响（与产品口径一致）。
 */
data class AssistantGate(
    val capabilityAllowed: Boolean,
    val overlayGranted: Boolean,
    val accessibilitySupported: Boolean,
    val accessibilityGranted: Boolean,
    val usageAccessGranted: Boolean,
    val vpnConsentGranted: Boolean,
) {
    /** 无障碍在本机可用（API < 30 视为不需要，不阻塞协议能力）。 */
    val accessibilitySatisfied: Boolean
        get() = !accessibilitySupported || accessibilityGranted

    val requiredPassed: Int
        get() = (if (capabilityAllowed) 1 else 0) +
            (if (overlayGranted) 1 else 0) +
            (if (accessibilitySatisfied) 1 else 0)

    val requiredTotal: Int get() = 3

    val missingRequired: Int get() = requiredTotal - requiredPassed

    /** 权限已就绪：入口卡转为 VPN 开关。 */
    val ready: Boolean get() = missingRequired == 0
}

/**
 * 读取当前权限门状态（UI 只消费结果，查询集中在单点实现）。
 *
 * 注意：`UsageAccess.isGranted` 会查近 60s 事件流，只在页面恢复 / 打开预检面板时调用，
 * 不要放进高频重组路径。
 */
fun readAssistantGate(
    context: Context,
    capabilityAllowed: Boolean,
    controller: FloatingBallController,
): AssistantGate {
    val a11ySupported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
    return AssistantGate(
        capabilityAllowed = capabilityAllowed,
        overlayGranted = Settings.canDrawOverlays(context),
        accessibilitySupported = a11ySupported,
        accessibilityGranted = a11ySupported && controller.isAccessibilityCaptureAvailable(),
        usageAccessGranted = UsageAccess.isGranted(context),
        // 2026-11-08 实机事故：这里原来拿 `VpnService.prepare(context) == null` 当授权判据。
        // `prepare()` 的语义是「准备建立新 VPN」，不是只读查询——实测 HyperOS 上任何应用
        // 调用它都会把**当前活跃 VPN（Tailscale）收掉**，于是「打开 App 就断了 Tailscale，
        // 我们自己却没起 VPN」。门控在 onResume / 卡片刷新时高频调用 ⇒ 必须读缓存。
        vpnConsentGranted = com.loyshowdown.app.data.VpnConsentStore.isGranted(context),
    )
}

/** 跳转系统「显示在其他应用上层」设置页（悬浮窗权限）。 */
fun openOverlayPermissionSettings(context: Context) {
    context.startActivity(
        Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:${context.packageName}"),
        ),
    )
}

/** 跳转系统「使用情况访问」设置页（前台应用自动检测）。 */
fun openUsageAccessSettings(context: Context) {
    context.startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
}

/**
 * 打开内测申请页（复用 Web SPA 的 `/app/beta`，同账号）。
 *
 * URL 单一真相源 = [com.loyshowdown.core.data.constants.ServerConfig.BETA_APPLY_PAGE]
 * （B1 2026-10-27 收敛；此前此处与 ShowdownHubScreen 各硬编码一份，曾漂移出无效链接）。
 * 失败静默仅限「本机无浏览器」类场景；正常路径不会失败。
 */
fun openBetaApplyPage(context: Context) {
    runCatching {
        context.startActivity(
            Intent(Intent.ACTION_VIEW, Uri.parse(com.loyshowdown.core.data.constants.ServerConfig.BETA_APPLY_PAGE)),
        )
    }
}
