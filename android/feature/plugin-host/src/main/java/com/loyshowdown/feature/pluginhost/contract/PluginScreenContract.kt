package com.loyshowdown.feature.pluginhost.contract

/**
 * 插件页面契约（ADR-009 §5.1：feature 只向 :app 壳暴露 Screen + ViewModel + 路由契约）。
 *
 * 插件宿主页面的最小可装配单元：插件实现本契约向宿主注册页面，
 * 宿主按 [route] 挂载进 NavHost / 按 [slotId] 注入 Slot 容器。
 *
 * 注意：本契约仅定义「插件页面形态」，不定义插件内部实现
 * （插件体为独立 WebView 沙箱，ADR-006 §3.4.2 / §5 安全防线）。
 */
interface PluginScreenContract {

    /** 插件页面路由（注册进宿主 NavHost，如 "plugin/{pluginId}"）。 */
    val route: String

    /** 插件 Slot 注入点（ADR-006 §3.3.2；全页面替换型插件可为空串）。 */
    val slotId: String

    /** 插件标题（Slot 卡片 / 页面标题展示）。 */
    val title: String

    /** 插件图标引用（资源名 / 远程 URL，可空）。 */
    val iconRef: String?
}
