package com.loyshowdown.app.service

import android.app.Application
import android.util.Log
import com.google.gson.JsonObject
import com.loyshowdown.core.common.CoinTip
import com.loyshowdown.core.data.analytics.TrackEvents
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.feature.battleui.contract.FloatingAssistantCoinContract
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 悬浮助手扣费契约实现（P0a 预拆边界收口，2026-08-26）。
 *
 * 将原 [com.loyshowdown.feature.battleui.LineupRecognitionViewModel.deductFloatingAssistant]
 * 中的 AuthRepository / SocialRepository / CoinTip 依赖收归 app 壳，
 * 使 feature:battle-ui 仅依赖 [FloatingAssistantCoinContract] 契约。
 *
 * ✅ 符合 L1-012（跨模块边界经契约收敛）
 */
@Singleton
class FloatingAssistantCoinImpl @Inject constructor(
    private val authRepository: AuthRepository,
    private val socialRepository: SocialRepository,
    /** ADR-048 F-5：扣币结果埋点（余额不足 = 唯一付费点最重要的转化信号）。 */
    private val eventTrackRepository: EventTrackRepository,
    private val application: Application,
) : FloatingAssistantCoinContract {

    companion object {
        private const val TAG = "FloatingAssistantCoin"
    }

    override suspend fun deductFloatingAssistant(referenceId: String): Int {
        val token = authRepository.getAccessTokenValue()
            ?: return 0 // 未登录，静默跳过
        val resp = try {
            withContext(Dispatchers.IO) {
                socialRepository.deductCoins("floating_assistant", referenceId, token)
            }
        } catch (e: SocialRepository.SocialException) {
            // ADR-048 F-5：扣币制是唯一付费点，「余额不足」是最重要的转化信号——
            // 它标记「用户已认可价值、但被货币门槛拦住」的时刻。埋在这里而非 ViewModel：
            // 本类是扣费语义的唯一实现点，任何调用方（含未来新增入口）都不会漏采。
            if (e.message == "insufficient_balance") {
                val balance = e.errorBody?.get("balance")
                    ?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt
                eventTrackRepository.trackEvent(
                    TrackEvents.ASSISTANT_COIN_INSUFFICIENT,
                    JsonObject().apply { balance?.let { addProperty("balance", it) } },
                )
            }
            throw e // 保持既有语义：由 ViewModel 弹「洛奕币余额不足」轻提示
        }
        val deducted = resp.get("deducted")?.takeIf { !it.isJsonNull }?.asInt ?: 0
        if (deducted > 0) {
            CoinTip.spend(application, deducted)
        }
        return deducted
    }
}
