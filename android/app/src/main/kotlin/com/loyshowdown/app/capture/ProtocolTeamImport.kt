package com.loyshowdown.app.capture

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * 本局「阵容代入」标签（展示层单点）。
 *
 * 为什么独立于 [ProtocolCaptureProbe.state]：代入发生在**主窗**（引擎启动 / 首发放行），
 * 探针 state 由采集服务每拍整体重建；混进去会被下一拍覆盖，或需在所有 publish 点透传。
 * 这里只存一个展示字符串，写入方 = MainActivity，读取方 = 战斗浮窗。
 *
 * 语义：`<队名>（<来源>）`，来源 ∈ `自动匹配` / `自动匹配(歧义)` / `已保存出战队伍`；
 * 空串 = 本局未代入（引擎用协议名单裸跑）。
 */
object ProtocolTeamImport {
    private val _label = MutableStateFlow("")

    /** 展示标签（空 = 未代入）。 */
    val label: StateFlow<String> = _label.asStateFlow()

    fun publish(teamName: String, source: String) {
        if (teamName.isBlank()) {
            _label.value = ""
            return
        }
        _label.value = if (source.isBlank()) teamName else "$teamName（$source）"
    }

    /**
     * 直接写一条**原因说明**（无可用队伍时用）：如「未代入：本机队伍库为空」。
     *
     * 为什么要明说而不是留空：用户看到「阵容没代入」时无法区分「匹配失败」「读取失败」
     * 「本机压根没有队伍」三种情况（2026-10-24 实机：Android 队伍库 0 支，问题在数据源）。
     */
    fun publishNote(note: String) {
        _label.value = note.trim()
    }

    fun clear() {
        _label.value = ""
    }
}
