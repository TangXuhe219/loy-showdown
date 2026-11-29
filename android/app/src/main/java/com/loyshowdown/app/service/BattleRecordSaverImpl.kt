package com.loyshowdown.app.service

import android.util.Log
import com.google.gson.JsonObject
import com.loyshowdown.core.data.analytics.TrackEvents
import com.loyshowdown.core.data.repository.BattleHistoryRepository
import com.loyshowdown.core.data.repository.BattleUploadRepository
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.feature.battleui.contract.BattleRecordData
import com.loyshowdown.feature.battleui.contract.BattleRecordSaverContract
import java.time.Instant
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 对局记录保存契约实现（P0a 预拆边界收口，2026-08-26）。
 *
 * 将原 [FloatingBattleSession.finish] 中的 BattleHistoryRepository / BattleUploadRepository
 * 依赖收归 app 壳，使识别管线仅依赖 [BattleRecordSaverContract] 契约。
 *
 * 职责：
 * 1. 将 [BattleRecordData] 映射为 [BattleHistoryRepository.BattleRecord] 并保存；
 * 2. best-effort 调用上传（失败不阻断）。
 *
 * ✅ 符合 L1-012（跨模块边界经契约收敛）
 */
@Singleton
class BattleRecordSaverImpl @Inject constructor(
    private val historyRepository: BattleHistoryRepository,
    private val battleUploadRepository: BattleUploadRepository?,
    /** ADR-048 F-4：运营埋点（`battle_end` 为北极星核心动作 B）。 */
    private val eventTrackRepository: EventTrackRepository,
) : BattleRecordSaverContract {

    companion object {
        private const val TAG = "BattleRecordSaver"
    }

    override suspend fun saveAndUpload(record: BattleRecordData) {
        // 映射 contract 数据 → core:data BattleRecord
        val battleRecord = BattleHistoryRepository.BattleRecord(
            id = record.id,
            myTeamName = record.myTeamName,
            enemyTeamName = record.enemyTeamName,
            result = record.result,
            matchType = record.matchType,
            totalTurns = record.totalTurns,
            endedAt = record.endedAt,
            // ADR-293：游戏对局 id（统一记录与云端精确 join；未知 = null 不猜）
            battleId = record.battleId,
            turns = record.turns,
            // ADR-297：决策侧快照（调用方保证已过 check；此处只透传，不二次校验）
            decisionSnapshots = record.decisionSnapshots,
            myRandomSlots = record.myRandomSlots, // 已是 contract.RandomSlotRecord，类型兼容
            enemyHasRandom = record.enemyHasRandom,
            // ADR-302 D8：协议源随机位透传（统计 spec 顶层 random_slots；视觉链字段不参与）。
            myRandomSlotsStatsJson = record.myRandomSlotsStatsJson,
            // ADR-302 D12：协议源 stats 名单透传（buildSpecOrNames 名字兜底构成最小 spec）。
            myPetNames = record.myPetNames,
            // P1-13：悬浮助手链路 = 引擎驱动对局（assistant_sim 语义）→ assistantGuided=1；
            // isAiOpponent=0（对齐参考端 assistant_sim 落库实现传 0），aiDifficulty/aiSource null
            assistantGuided = true,
            // P1-5：结束原因透传（悬浮助手链路当前未采集 → null 落库「未知」，契约默认值兼容）
            endReason = record.endReason,
        )
        try {
            historyRepository.save(battleRecord)
            Log.i(TAG, "对局已写入历史: result=${record.result}, 回合=${record.totalTurns}")
            // ADR-048 F-4：对局结束埋点（**核心动作 B**，北极星口径）。
            // 本契约实现是**悬浮助手链路**的对局结算点（见类头注释：仅服务助手链路，
            // 并非全局结算入口）；本地 AI 与在线两条路径各自在 ViewModel 内埋点。
            // `record.result` 取值域 win|loss|draw，与既有跨端契约同源（字典已对齐）。
            eventTrackRepository.trackEvent(
                TrackEvents.BATTLE_END,
                JsonObject().apply {
                    addProperty("match_type", record.matchType)
                    addProperty("result", record.result)
                    addProperty("total_turns", record.totalTurns)
                },
            )
        } catch (e: Exception) {
            Log.e(TAG, "对局历史写入失败: ${e.message}")
        }
        // A5：脱敏统计静默上传（best-effort；登录后生效，失败不阻断）。
        // ADR-220 AD-3 / B18：观战局**不上传**（上传者未参战，混入会污染胜率/阵容/时长统计）；
        // 本机历史已保存，此处只掐统计通道，并留痕说明原因（不静默）。
        if (record.skipUpload) {
            Log.i(TAG, "观战局：跳过统计上传（ADR-220 AD-3）；本机历史已保存")
            return
        }
        battleUploadRepository?.uploadBestEffort(battleRecord)
    }
}
