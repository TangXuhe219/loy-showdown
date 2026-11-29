package com.loyshowdown.core.data

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 对战流程守卫（全局单例）—— 标记当前是否有在线对战会话在进行。
 *
 * 用途（对齐 Flutter `battleFlowActiveProvider`）：神秘人挑战弹窗守卫——
 * 玩家正处于对战中时不弹挑战窗（避免打断战斗操作）。
 *
 * 由 [com.loyshowdown.app.viewmodel.OnlineBattleViewModel] 在会话开始/结束处
 * 置位/复位。
 *
 * ✅ 符合 L1-014（全局状态提升）
 */
@Singleton
class BattleFlowState @Inject constructor() {

    private val _active = MutableStateFlow(false)
    val active: StateFlow<Boolean> = _active.asStateFlow()

    fun setActive(value: Boolean) {
        _active.value = value
    }
}
