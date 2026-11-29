package com.loyshowdown.feature.tools.viewmodel

/**
 * 工具 Hub 搜索「返回还原」快照（ADR-382，2026-11-22 用户拍板）。
 *
 * 背景：工具页搜索 → 点结果卡进精灵 / 技能 / 术语详情 → 返回时 Compose 页面重建，
 * 条件与滚动位全丢。本对象保存**离开前的最后一次页面态**，供返回后一次性还原。
 *
 * 关键口径（与 Web `toolsSearchReturnState` / `speedLineReturnState` 一致）：
 * - **进程级、一次性**：不写 SharedPreferences / DataStore；刷新或杀进程不还原（用户已确认）。
 * - 只存条件词与列表位置（index/offset），不存数据对象。
 * - VM 初始化时 `peek` 条件词并重跑；UI 首帧 `peek` 滚动位并 `clear`。
 *
 * ✅ 符合 L2-015（纯数据对象，无 UI/IO 依赖）
 */
object ToolsSearchReturnState {

    data class Snapshot(
        val terms: List<String>,
        val loose: Boolean,
        /** 搜索结果网格首个可见 item 下标 */
        val scrollIndex: Int,
        /** 首个可见 item 的偏移（像素） */
        val scrollOffset: Int,
    )

    private var pending: Snapshot? = null

    /** 跳转前写入（后写覆盖先写） */
    fun save(terms: List<String>, loose: Boolean, scrollIndex: Int, scrollOffset: Int) {
        pending = Snapshot(
            terms = terms.toList(),
            loose = loose,
            scrollIndex = scrollIndex.coerceAtLeast(0),
            scrollOffset = scrollOffset.coerceAtLeast(0),
        )
    }

    /** 读取待还原快照（不消费） */
    fun peek(): Snapshot? = pending?.let { it.copy(terms = it.terms.toList()) }

    /** 消费快照（滚动位还原完成后调用，避免二次挂载重复还原） */
    fun clear() {
        pending = null
    }
}
