package com.loyshowdown.feature.battleui.contract

import com.loyshowdown.core.common.RandomSlotRecord

/**
 * 对局记录保存契约（P0a 预拆边界收口，2026-08-26）。
 *
 * 将 [com.loyshowdown.app.service.FloatingBattleSession] 中的
 * `BattleHistoryRepository` / `BattleUploadRepository` 直接依赖抽象为契约，
 * 使识别管线不反向依赖 core:data repository 层。
 *
 * app 壳实现侧：经 [com.loyshowdown.core.data.repository.BattleHistoryRepository] 保存记录，
 * 经 [com.loyshowdown.core.data.repository.BattleUploadRepository] 异步上传（best-effort）。
 */

/**
 * 对局记录数据（精简版，仅含悬浮助手写历史所需字段）。
 *
 * 与 [com.loyshowdown.core.data.repository.BattleHistoryRepository.BattleRecord] 语义一致，
 * 但独立于 core:data，作为 contract 包内的数据传输对象。
 */
data class BattleRecordData(
    val id: String,
    val myTeamName: String,
    val enemyTeamName: String,
    val result: String,
    val matchType: String,
    val totalTurns: Int,
    val endedAt: String,
    /**
     * ADR-293：游戏对局 id（0x132c `battleId`，十进制字符串；未知 = null）。
     *
     * 统一对局记录按它把本机记录与云端 `pvp_battle_records.battle_id` 精确合并；
     * 悬浮助手结算从协议探针取（`ProtocolCaptureProbe.lastSettleBattleId`）。
     */
    val battleId: String? = null,
    val turns: List<List<String>> = emptyList(),
    /**
     * ADR-297：逐决策点快照（`decision_snapshot/v1` JSON 原文）。
     *
     * 只装**通过校验**的条目（`battleDecisionSnapshotCheckJson` 的 `ok=true`）；
     * 校验失败的快照在这里出现等于把不可追溯的数据写进历史，禁止。
     */
    val decisionSnapshots: List<String> = emptyList(),
    val myRandomSlots: List<RandomSlotRecord> = emptyList(),
    val enemyHasRandom: Boolean = false,
    /**
     * ADR-302 D8：**协议源**随机位（stats spec 顶层 `random_slots` 契约 JSON 原文）。
     *
     * 数据源 = `0x1316` init slots（`ProtocolCaptureProbe.myRandomSlotsJson`），
     * 与视觉 [RandomSlotRecord]（L1-020 零权级）**严格分离**：本字段只服务统计链，
     * 悬浮助手结算从探针取；null = 本局无随机位 / 旧壳无 0x1316（如实缺省）。
     */
    val myRandomSlotsStatsJson: String? = null,
    /**
     * ADR-302 D12：**协议源**我方 stats 名单（settle roster → 全标签名「物种名（形态名）」，
     * 随机位排除）。黑号修复：悬浮助手 stats 上传此前缺 `my_team_spec_json` 被服务端
     * 白名单整条拒收——本名单经 `buildSpecOrNames` 名字兜底构成最小 spec（服务端二段
     * 解析直达精确 form_uid）。空 = 探针未拿到（旧壳/非协议局），调用方如实缺省。
     */
    val myPetNames: List<String> = emptyList(),
    /**
     * 结束原因（P1-5，契约同名同义：lives_depleted/forfeit/disconnect_timeout/disconnect/
     * all_pets_fainted/max_turns）。悬浮助手链路当前未采集（识别域专项另行处理）→ 默认 null
     * 落库为「未知」，不影响既有调用方。
     */
    val endReason: String? = null,
    /**
     * ADR-220 AD-3 / B18：**本局是否跳过统计上传**（观战局为 true）。
     *
     * 观战局上传者未参战 ⇒ 上传会把「非本人对局」混进胜率/阵容/时长统计（ADR-220 已坐实
     * 65 条 pvp 记录中 10 条为观战且 `realPvp=true` 闸无效）。本机历史仍保存（用户回看/
     * 诊断留存），只是不进入统计池。
     */
    val skipUpload: Boolean = false,
)

interface BattleRecordSaverContract {

    /**
     * 保存对局记录并 best-effort 上传。
     *
     * 实现侧负责：
     * 1. 将 [BattleRecordData] 映射为内部 [com.loyshowdown.core.data.repository.BattleHistoryRepository.BattleRecord]
     *    并调用 `historyRepository.save()`；
     * 2. best-effort 调用 `battleUploadRepository.uploadBestEffort()`（失败不阻断）。
     *
     * @param record 对局记录数据。
     */
    suspend fun saveAndUpload(record: BattleRecordData)
}
