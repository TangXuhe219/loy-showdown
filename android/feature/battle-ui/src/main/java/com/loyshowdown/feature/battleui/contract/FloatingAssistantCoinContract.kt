package com.loyshowdown.feature.battleui.contract

/**
 * 悬浮助手扣费契约（P0a 预拆边界收口，2026-08-26）。
 *
 * 将「浮窗助手洛奕币扣费」逻辑从 [com.loyshowdown.feature.battleui.LineupRecognitionViewModel]
 * 中的 `AuthRepository` / `SocialRepository` 直接依赖抽象为契约，
 * 使 feature:battle-ui 模块不反向依赖 core:data repository 层。
 *
 * app 壳实现侧：经 [com.loyshowdown.core.data.repository.AuthRepository] 获取 token，
 * 经 [com.loyshowdown.core.data.repository.SocialRepository.deductCoins] 执行扣费，
 * 经 [com.loyshowdown.core.common.CoinTip] 弹轻提示。
 */
interface FloatingAssistantCoinContract {

    /**
     * 浮窗助手扣费（洛奕币消耗，5 币/局）。
     *
     * @param referenceId 扣费唯一标识（如 "floating_{timestamp}"）。
     * @return 实际扣除的洛奕币数量（>0 = 成功；0 = 未登录/扣费失败，静默处理）。
     * @throws Exception 余额不足时抛出（message 含 "insufficient_balance"）。
     */
    suspend fun deductFloatingAssistant(referenceId: String): Int
}
