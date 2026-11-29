package com.loyshowdown.feature.pluginhost.contract

/**
 * 插件宿主桥接契约（ADR-006 §3.5.2 Android PluginBridge + §3.5.1 核心 API）。
 *
 * 宿主暴露给插件的安全能力清单（Kotlin 契约，实现保留在 app 壳 / 宿主内部）：
 * - **数据层**：只读种子数据（公开游戏数据，非敏感非社交），JSON 字符串返回
 *   （对齐 §3.5.2 的 @JavascriptInterface 返回形态，便于未来 WebView 桥接复用）；
 * - **存储层**：插件私有 KV 存储（DataStore per-plugin，配额 5MB/插件，§3.5.1 storage）；
 * - **UI 层**：Toast / 模态弹窗（§3.5.2 ui）；
 * - **主题层**：当前主题令牌快照（§3.5.1 ui.getThemeTokens）；
 * - **浮窗交互**（Android 特有，§3.5.2）：悬浮窗权限请求/可见性。
 *
 * ✅ 符合 ADR-009 §5.1（feature 最小 API 表面）、ADR-006 §5 安全防线（能力模型）
 */
interface PluginHostApi {

    // ── 数据层（只读种子数据，JSON 字符串） ──

    /** 获取所有精灵摘要（JSON 数组）。 */
    fun getPets(): String

    /** 获取精灵详情（种族值/属性/特性/技能列表，JSON）。 */
    fun getPetDetail(pokedexNo: Int, formName: String): String

    /** 获取所有技能摘要（JSON 数组）。 */
    fun getSkills(): String

    /** 获取技能详情（JSON）。 */
    fun getSkillDetail(skillId: Int): String

    /** 获取属性克制关系（JSON）。 */
    fun getTypeChart(): String

    // ── 存储层（插件私有 KV，5MB/插件配额） ──

    /** 读取值（不存在返回 null）。 */
    fun storageGet(key: String): String?

    /** 写入值。 */
    fun storageSet(key: String, value: String)

    /** 删除值。 */
    fun storageRemove(key: String)

    /** 列出所有键。 */
    fun storageKeys(): List<String>

    // ── UI 层 ──

    /** 显示 Toast 提示（type: info / success / warning / error）。 */
    fun showToast(message: String, type: String)

    /** 显示模态弹窗（configJson：标题/内容/按钮配置）。 */
    fun showModal(configJson: String)

    // ── 主题层 ──

    /** 获取当前主题令牌快照（JSON）。 */
    fun getThemeTokens(): String

    // ── 浮窗交互（Android 特有） ──

    /** 请求悬浮窗权限（结果同步返回）。 */
    fun requestFloatingPermission(): Boolean

    /** 悬浮窗权限是否已授予。 */
    fun isFloatingPermissionGranted(): Boolean

    /** 设置悬浮对战浮层可见性。 */
    fun setFloatingOverlayVisibility(visible: Boolean)
}
