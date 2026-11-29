package com.loyshowdown.core.common.platform

/**
 * 平台能力声明（审计 #11 修复方向 1 · B5 2026-10-28，报告
 * `docs/reviews/审查意见_Android综合问题13项_20261027.md` §2.11）。
 *
 * 设置项不再用「某页不写该行」的方式做平台 / 构建分叉，而是声明所需能力，
 * 由设置页统一渲染器（`app` 层 SettingsRows 的 capability 守卫）在渲染前过滤。
 *
 * 能力语义 =「平台 / 构建是否提供该功能面」，**不是**「是否已授权」——
 * 权限行必须在未授权时仍然可见（否则用户无从授权）；授权态由各设置项运行时自查。
 * 运行时资格门禁（内测 entitlement、登录态、debug 门禁）与能力声明互补，不互相替代。
 */
enum class PlatformCapability {
    /** VPN 授权通道（`VpnService.prepare`）。消费者：设置「助手与权限」页本地识别服务开关。 */
    Vpn,

    /** 悬浮窗（`SYSTEM_ALERT_WINDOW`）。消费者：悬浮助手权限检查页（`floating_battle_test`）。 */
    Overlay,

    /** 无障碍截屏通道（自动识别）。消费者：悬浮助手权限检查页（`floating_battle_test`）。 */
    Accessibility,

    /** 使用情况访问（`UsageStatsManager`）。消费者：设置「助手与权限」页使用情况访问行（ForegroundSignal 前台信号）。 */
    UsageAccess,

    /** 系统通知（`POST_NOTIFICATIONS`）。消费者：设置「助手与权限」页通知权限行（权限提醒卡片 / 识别服务常驻）。 */
    Notification,

    /** 应用内检查更新（`ServerApi.checkUpdate`，APK 强更 + 数据热更）。消费者：设置一级页「检查更新」行。 */
    NativeUpdate,

    /** Beta 内测准入（entitlement）。消费者：设置「助手与权限」页无资格状态行（申请入口只在 Showdown 首页，CORR-UI-013）。 */
    BetaApply,
}

/** 平台能力表单一真相源：设置项声明能力，渲染器统一过滤（审计 §8「每项有消费者 / 平台声明」）。 */
object PlatformCapabilities {

    /**
     * 当前平台 / 构建声明支持的能力全集。
     * Android 全量；未来构建变体（如无 VPN 通道的渠道包）裁剪时只改此处。
     */
    val available: Set<PlatformCapability> = PlatformCapability.values().toSet()

    /** 渲染过滤：设置项声明的能力全部具备才渲染。 */
    fun supportsAll(required: Set<PlatformCapability>): Boolean = available.containsAll(required)
}
