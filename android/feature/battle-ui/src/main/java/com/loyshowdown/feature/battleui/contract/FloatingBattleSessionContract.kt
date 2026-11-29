package com.loyshowdown.feature.battleui.contract

import com.loyshowdown.core.common.RandomSlotRecord

/**
 * 悬浮助手对局会话状态机契约（ADR-007：实现保留在 app 壳，battle-ui 仅依赖契约）。
 *
 * 状态流转（场景驱动）：
 * IDLE ──starter_select──▶ STARTER_SELECT ──battle_*──▶ BATTLE ──battle_result──▶ RESULT ──▶ ENDED
 */
interface FloatingBattleSessionContract {

    /** 对局阶段。 */
    enum class Phase {
        /** 无对局。 */
        IDLE,
        /** 首发选择（确认首发）。 */
        STARTER_SELECT,
        /** 对局中（60级）。 */
        BATTLE,
        /** 结算界面（battle_result，判定胜负）。 */
        RESULT,
        /** 已结束（写历史完成）。 */
        ENDED,
    }

    /** 对局累积数据（结束写历史的数据源）。 */
    data class SessionData(
        /** 我方玩家名（首发识别）。 */
        val myPlayerName: String = "",
        /** 敌方玩家名（首发识别）。 */
        val enemyPlayerName: String = "",
        /**
         * 我方分数（G7 · 2026-09-04）：starter_select 首发界面解析（区域标定后生效；
         * 未标定 / 未识别 = 空串，不参与胜负判定）。展示与日志用，非引擎输入。
         */
        val myScore: String = "",
        /** 敌方分数（G7，同上）。 */
        val enemyScore: String = "",
        /** 我方队伍名。 */
        val myTeamName: String = "",
        /** 敌方队伍名。 */
        val enemyTeamName: String = "",
        /** 我方随机精灵配置。 */
        val myRandomSlots: List<RandomSlotRecord> = emptyList(),
        /** 敌方是否携带随机精灵。 */
        val enemyHasRandom: Boolean = false,
        /** 逐回合事件文本（第 i 个元素 = 第 i+1 回合）。 */
        val turns: List<List<String>> = emptyList(),
        /**
         * ADR-297：逐决策点快照（`decision_snapshot/v1` JSON 原文）。
         *
         * 与 [turns] 的分工：turns 记「发生了什么」，本字段记「当时有哪些选择、军师
         * 建议什么、我选了什么」。决策侧赛后不可重建，必须当场采集。
         */
        val decisionSnapshots: List<String> = emptyList(),
        /**
         * 当前回合号（镜像，2026-09-04 · G8 落地）。
         *
         * 引擎回合号为唯一真相（L1-018），本字段只是会话侧镜像（供写历史 / 复盘取数），
         * 由 [onTurnBoundary] 在引擎 turn 递增时写入，**不参与回合推进判定**。
         */
        val currentTurn: Int = 0,
        /** 对局开始时间（毫秒时间戳）。 */
        val startedAt: Long = 0,
        /** 对局结束时间（毫秒时间戳）。 */
        val endedAt: Long = 0,
        /**
         * 首发是否已按场上头像识别校准（ADR-032 S2b）。
         *
         * 引擎启动用临时首发 = starter_analysis 建议/预测值（预测 ≠ 实际）；
         * 进入战斗后的首个 battle 稳定帧按场上头像识别校准双方实际上场精灵
         * （每局一次），校准完成置 true 防重复。
         */
        val starterCalibrated: Boolean = false,
    )

    /** 当前阶段。 */
    var phase: Phase

    /** 对局累积数据。 */
    var data: SessionData

    /** 我方精灵映射（首发界面建立，供横幅四类句法解析反查精灵）。 */
    var myPets: List<BattleBannerParserContract.PetRef>

    /** 敌方精灵映射。 */
    var enemyPets: List<BattleBannerParserContract.PetRef>

    /** 战斗横幅事件流（按发生顺序累积，供悬浮窗展示）。 */
    var bannerEvents: List<BattleBannerParserContract.BattleEvent>

    /**
     * 是否已在对局中（STARTER_SELECT / BATTLE / RESULT）。
     *
     * 兼作**结算判据门禁**（2026-09-18）：结算唯一判据是 `battle_result_aux_1` 感叹号图标
     * 颜色匹配，可能被暖色动画误触发，识别调用方须把本值作为 FFI 入参 `in_battle` 传入，
     * 只在 true 时采信结算判定。
     */
    val inBattle: Boolean

    /** 场景驱动流转（每次识别完成后调用）。 */
    fun onSceneDetected(sceneType: String)

    /**
     * 结算胜负判定（§4.1：由 VM 传真实 winnerName）。
     *
     * @return 判定结果（"win" / "loss" / "unknown"；unknown = **未判定**，ADR-252 无平局第三态）
     */
    fun onResultScene(winnerName: String?): String

    /** 累积回合事件（本地规则引擎兜底数据源）。 */
    fun recordTurn(events: List<String>)

    /**
     * 累积一个决策点快照（ADR-297）。
     *
     * 入参必须是**已通过 `battleDecisionSnapshotCheckJson` 校验**（`ok=true`）的
     * `decision_snapshot/v1` JSON——校验失败的条目入库等于把不可追溯的数据写进历史。
     * 空白/超上限的调用应被忽略（实现侧兜底，不抛异常）。
     */
    fun recordDecisionSnapshot(json: String)

    /** 更新我方玩家名。 */
    fun updateMyPlayerName(name: String)

    /** 更新敌方玩家名。 */
    fun updateEnemyPlayerName(name: String)

    /** 更新我方分数（G7 · 首发界面解析，空串覆盖语义由实现侧防抖）。 */
    fun updateMyScore(score: String)

    /** 更新敌方分数（G7）。 */
    fun updateEnemyScore(score: String)

    /** 更新我方随机精灵配置。 */
    fun updateMyRandomSlots(slots: List<RandomSlotRecord>)

    /** 更新敌方随机标记。 */
    fun updateEnemyHasRandom(hasRandom: Boolean)

    /**
     * 标记首发已按场上头像识别校准（ADR-032 S2b，每局一次；防重复校准）。
     *
     * @return true = 本次调用完成校准（此前未校准）；false = 已校准过（幂等跳过）。
     */
    fun markStarterCalibrated(): Boolean

    /**
     * 回合边界回调（ADR-032 S3 · 契约先行，2026-09-04 G8 落地）。
     *
     * 语义：回合 = 引擎推进一回合（横幅语义推断驱动 syncBattleFromAuto 成功、turn +1）。
     * 由驱动方（MainActivity.tryAdvanceTurn）在引擎回合递增后调用，携带引擎 turn
     * （单一真相源，L1-018）。
     *
     * 落地效果：会话把引擎 turn 镜像到 [SessionData.currentTurn]（供写历史 / 复盘取数），
     * 并在 turn 递增时打结构化日志。**不参与回合推进判定**——推进唯一入口是引擎。
     */
    fun onTurnBoundary(turn: Int)

    /** 更新首发精灵映射。 */
    fun updateLineupPets(
        myPets: List<BattleBannerParserContract.PetRef>,
        enemyPets: List<BattleBannerParserContract.PetRef>,
    )

    /** 累积战斗横幅事件。 */
    fun recordBannerEvents(events: List<BattleBannerParserContract.BattleEvent>)

    /** 结束对局并写历史（写历史失败不抛异常）。
     *  ADR-252：缺省 = "unknown"（未判定），不再使用已废弃的 "draw"。 */
    suspend fun finish(result: String = "unknown")

    /** 重置会话（新对局 / 手动放弃当前对局）。 */
    fun reset()
}
