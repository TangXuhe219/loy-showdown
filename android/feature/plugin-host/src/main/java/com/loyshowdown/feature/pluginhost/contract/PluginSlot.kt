package com.loyshowdown.feature.pluginhost.contract

/**
 * 插件扩展点（Slot）契约（ADR-006 §3.3.2 UI 扩展点体系）。
 *
 * 宿主在预定义位置（Slot）注入插件 UI 元素（卡片/Tab/按钮/区块），插件只提供
 * 配置元数据（Slot 注入，宿主渲染），不接管宿主渲染。
 *
 * P0 精简集（ADR-006 §3.3.3 v1 实现范围建议）——工具 Tab 功能卡片为主入口：
 * - `tools_card`：ToolsHub 功能卡片区（插件生态核心入口，宿主已就位的卡片区）。
 * - `tools_search`：ToolsHub 搜索区（预留扩展）。
 * - `home_tools_list`：HomePage「工具与助手」列表（第三方工具入口，最大遗漏）。
 * - `settings_section`：SettingsPage Section 栏（自定义设置项）。
 * - `bottomnav_item`：BottomNav 第 5 Tab（高侵入，P1 再放开）。
 *
 * ✅ 符合 ADR-009 §5.1（feature 最小 API 表面）、ADR-006 §5.1 能力模型
 */
interface PluginSlot {

    companion object {
        // P0 精简 Slot 清单（ADR-006 §3.3.2 / §3.3.3）
        const val SLOT_TOOLS_CARD = "tools_card"
        const val SLOT_TOOLS_SEARCH = "tools_search"
        const val SLOT_HOME_TOOLS_LIST = "home_tools_list"
        const val SLOT_SETTINGS_SECTION = "settings_section"
        const val SLOT_BOTTOM_NAV = "bottomnav_item"

        /** 该插件声明的 Slot ID（清单字段 `manifest.json` 的 `ui:register` 对齐）。 */
        const val MANIFEST_FIELD_UI_REGISTER = "ui:register"
    }

    /** 插件声明的 Slot 注入点 ID（必须属于 P0/P1/P2 白名单）。 */
    val slotId: String
}

/**
 * 插件 Slot 注册表（宿主侧维护：插件激活时注册、卸载时注销）。
 *
 * 实现保留在 app 壳 / 宿主内部（ADR-009 §5.1：实现不跨模块）。
 */
interface PluginSlotRegistry {

    /** 注册插件到 Slot（configJson：Slot 卡片展示配置）。 */
    fun register(slotId: String, pluginId: String, configJson: String)

    /** 注销插件（卸载/禁用）。 */
    fun unregister(slotId: String, pluginId: String)

    /** 当前已注册的 Slot → 插件映射（Slot ID → 插件 ID 列表）。 */
    fun registeredSlots(): Map<String, List<String>>
}
