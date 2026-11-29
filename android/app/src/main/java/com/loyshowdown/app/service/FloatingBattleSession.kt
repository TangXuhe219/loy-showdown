package com.loyshowdown.app.service

import android.util.Log
import com.loyshowdown.app.capture.BannerEvidenceRing
import com.loyshowdown.feature.battleui.contract.BattleBannerParserContract
import com.loyshowdown.feature.battleui.contract.BattleRecordData
import com.loyshowdown.feature.battleui.contract.BattleRecordSaverContract
import com.loyshowdown.feature.battleui.contract.FloatingBattleSessionContract
import com.loyshowdown.core.common.RandomSlotRecord
import com.loyshowdown.core.data.service.NameNormalizer
import java.time.Instant
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 悬浮助手对局会话状态机（P2b 骨架，2026-08-22；契约实现见 [FloatingBattleSessionContract]）。
 *
 * 职责：管理一场实战对局的生命周期（场景驱动流转）+ 累积对局数据 + 结束写历史。
 *
 * 状态流转（场景驱动，sceneType 来自 Rust scene_detector）：
 * ```
 * IDLE ──starter_select──▶ STARTER_SELECT ──battle_*──▶ BATTLE ──battle_result──▶ RESULT ──▶ ENDED
 * IDLE / ENDED ──battle_*──▶ BATTLE   （2026-08-30 修复：录制启动自动识别直接截到战斗帧时）
 * ```
 * - IDLE：无对局；识别到「确认首发」→ 开始对局（记录开始时间）；若先识别到 battle_*（游戏已在
 *   对局中，如录制启动自动识别晚于进入战斗）→ 直接进入 BATTLE，否则 inBattle 恒 false 无法结束对局
 * - STARTER_SELECT：首发选择；识别到「60级」→ 进入对局（记录双方阵容快照）
 * - BATTLE：对局中；识别到结算界面 → RESULT
 * - RESULT：结算判定（胜负靠胜利方名字匹配，见 [onResultScene]）；判定完成 → ENDED 写历史
 *
 * 结算判定（2026-08-22 用户确认；§4.1 2026-08-23 打通链路；2026-09-18 判据单条件化）：
 * - 游戏结算界面**无「胜负」字样**（独创语言体系），唯一区别是呈现胜利方名字；
 * - 结算界面的**唯一判据** = `battle_result_aux_1` 感叹号图标（颜色匹配，见
 *   `RegionConfigLoader.matchAux1Icon`）；旧判据 aux_2「我方战况」标题**不可靠**
 *   （游戏有时并不显示该元素），已退出判定；
 * - 图标是暖色图形，可能被暖色动画误触发，故只在**对局上下文内**采信（FFI 入参 `in_battle`，
 *   取 [FloatingBattleSessionContract.inBattle]）；
 * - 该判据**只能判定是否在结算界面**，不能判断胜负；
 * - 胜负 = 结算界面呈现的名字 与 首发记录的我方/敌方名 匹配；
 * - 链路：Rust scene_detector 判定结算界面（aux_1 图标标记 + 对局中门禁）→ VM
 *   从同一帧 region_texts 提取胜利方名字 → [onResultScene] 匹配 → [finish] 写真实胜负。
 *   首发双方名字（myPlayerName/enemyPlayerName）由首发界面玩家名区域识别填充（待接入）。
 *
 * 本地规则引擎兜底（用户补充）：对局中记录双方真实伤害数据，与本地 battle_core 规则对照，
 * 可推断对局是否结束（如一方 6 只全阵亡）——[recordTurn] 累积回合事件，兜底判定待接入。
 *
 * 写历史：ENDED 时经 [BattleHistoryRepository] 写入（matchType=floating_assistant），
 * 含随机精灵配置（myRandomSlots）与敌方随机标记（enemyHasRandom），供统计排除。
 *
 * ✅ 符合 L1-003（纯逻辑无 UI）、L2-004（核心流转可单测）、L2-015~018（Kotlin 编码）
 */
class FloatingBattleSession @Inject constructor(
    private val recordSaver: BattleRecordSaverContract,
) : FloatingBattleSessionContract {

    companion object {
        private const val TAG = "FloatingBattleSession"

        /**
         * 决策快照上限（ADR-297）：正常一局 30~60 个决策点，200 足够覆盖长局；
         * 超出即停采并留痕，避免异常循环把 SharedPreferences 撑爆（每条约 1~2KB）。
         */
        private const val MAX_DECISION_SNAPSHOTS = 200

        /** B56 兜底文案：两级名字源皆缺时的「我方」显示名（空串禁止上屏，L1-019）。 */
        const val FALLBACK_MY_TEAM_NAME = "我方队伍"

        /** B56 来源留痕（日志用，与 ADR-333 服务端 source 枚举同名的只有协议源）。 */
        private const val SOURCE_PROTOCOL = "protocol_0x0102_profile"
        private const val SOURCE_CARRIED = "starter_carried_ocr"
        private const val SOURCE_FALLBACK = "fallback_text"

        /**
         * B56（ADR-333 D1）：对局记录「我方」显示名解析结果（名 + 来源，供日志留痕）。
         */
        data class MyTeamNameResolution(val name: String, val source: String)

        /**
         * B56（ADR-333 D1）**纯函数**：我方名取值顺序 = 协议昵称 → 首发带入/OCR 名 → 兜底文案。
         *
         * 实际实现效果：
         * - 协议昵称（`0x0102` player.profile，经 `ProtocolCaptureProbe.ownNickname`）是
         *   唯一身份源（D1）——在场即胜出；空/缺失走下一级，不猜（L1-019）；
         * - 首发带入/OCR 名（[FloatingBattleSessionContract.SessionData.myPlayerName]，视觉源）
         *   仅作本机展示兜底（L1-020 零权级，只进本机显示，不进身份/统计口径）；
         * - 两级皆缺 ⇒ [FALLBACK_MY_TEAM_NAME]。
         *
         * 与 Windows（`bb5bfa5a1`）的差异（CORR-GOV-004 双向收敛，显式登记）：Windows 在
         * OCR 名非空时不读协议（协议仅回填空位）；Android 按 B56 拍板协议**恒优先**——
         * 协议名在场时比 OCR 更可信（D1 原文口径：OCR 仅限本机展示兜底与校准）。
         */
        fun resolveMyTeamName(protocolNickname: String?, carriedName: String): MyTeamNameResolution {
            val protocol = protocolNickname?.trim().orEmpty()
            if (protocol.isNotEmpty()) return MyTeamNameResolution(protocol, SOURCE_PROTOCOL)
            val carried = carriedName.trim()
            if (carried.isNotEmpty()) return MyTeamNameResolution(carried, SOURCE_CARRIED)
            return MyTeamNameResolution(FALLBACK_MY_TEAM_NAME, SOURCE_FALLBACK)
        }
    }

    /** 当前阶段。 */
    override var phase: FloatingBattleSessionContract.Phase = FloatingBattleSessionContract.Phase.IDLE

    /** 对局累积数据。 */
    override var data: FloatingBattleSessionContract.SessionData = FloatingBattleSessionContract.SessionData()

    /** 我方精灵映射（首发界面建立，供横幅四类句法解析反查精灵，§4.3）。 */
    override var myPets: List<BattleBannerParserContract.PetRef> = emptyList()

    /** 敌方精灵映射（首发界面建立，供横幅四类句法解析反查精灵，§4.3）。 */
    override var enemyPets: List<BattleBannerParserContract.PetRef> = emptyList()

    /** 战斗横幅事件流（§4.3，按发生顺序累积，供悬浮窗展示）。 */
    override var bannerEvents: List<BattleBannerParserContract.BattleEvent> = emptyList()

    /** 上一帧已记录的横幅原始文本快照（去重：同一横幅文本连续帧不重复累积，2026-08-28 修复）。 */
    private var lastBannerRaw: Set<String> = emptySet()

    /** 是否已在对局中（STARTER_SELECT / BATTLE / RESULT）。 */
    override val inBattle: Boolean
        get() = phase == FloatingBattleSessionContract.Phase.STARTER_SELECT ||
            phase == FloatingBattleSessionContract.Phase.BATTLE ||
            phase == FloatingBattleSessionContract.Phase.RESULT

    /**
     * 场景驱动流转（每次识别完成后调用）。
     *
     * [sceneType] Rust scene_detector 返回值（starter_select / battle_4skills /
     * battle_7skills / battle_result / unknown）。
     *
     * 实际实现效果（骨架阶段）：
     * - starter_select → 开始对局（IDLE→STARTER_SELECT；ENDED（上一局已结束）→ 重置新对局，记录 startedAt）
     * - battle_* → 进入对局（STARTER_SELECT→BATTLE）
     * - battle_result → 结算（BATTLE→RESULT，胜负判定见 [onResultScene]）
     * - 其余场景不流转（unknown 保持当前阶段）
     */
    override fun onSceneDetected(sceneType: String) {
        when (sceneType) {
            "starter_select" -> {
                // 新对局开始：IDLE（无对局）或 ENDED（上一局已写历史）→ 重置并开始新对局；
                // 若已在首发/对局中则不重置（避免中途误触"确认首发"打断对局）。
                if (phase != FloatingBattleSessionContract.Phase.STARTER_SELECT &&
                    phase != FloatingBattleSessionContract.Phase.BATTLE &&
                    phase != FloatingBattleSessionContract.Phase.RESULT
                ) {
                    phase = FloatingBattleSessionContract.Phase.STARTER_SELECT
                    data = FloatingBattleSessionContract.SessionData()
                    data = data.copy(startedAt = System.currentTimeMillis())
                    // 新对局清空上一局遗留的精灵映射与横幅事件流，待 VM 重新构建。
                    myPets = emptyList()
                    enemyPets = emptyList()
                    bannerEvents = emptyList()
                    lastBannerRaw = emptySet()
                    Log.i(TAG, "对局开始（首发选择）")
                }
            }
            "battle_4skills", "battle_7skills" -> {
                when (phase) {
                    // 首发 → 正式对局（原有行为）。
                    FloatingBattleSessionContract.Phase.STARTER_SELECT -> {
                        phase = FloatingBattleSessionContract.Phase.BATTLE
                        Log.i(TAG, "进入对局（首发 → BATTLE）")
                    }
                    // 本次修复（2026-08-30）：录制启动自动识别直接截到战斗帧、游戏已在对局中时，
                    // 因先见 battle_* 而非 starter_select，phase 会一直停在 IDLE，导致
                    // inBattle=false → 点悬浮球永远走「首发识别」而无法结束对局。
                    // 允许 IDLE / ENDED（新对局）也进 BATTLE；若为上一局结束后的新对局，重置累计数据。
                    FloatingBattleSessionContract.Phase.IDLE,
                    FloatingBattleSessionContract.Phase.ENDED,
                    -> {
                        val fromPhase = phase
                        data = FloatingBattleSessionContract.SessionData()
                        data = data.copy(startedAt = System.currentTimeMillis())
                        myPets = emptyList()
                        enemyPets = emptyList()
                        bannerEvents = emptyList()
                        lastBannerRaw = emptySet()
                        phase = FloatingBattleSessionContract.Phase.BATTLE
                        Log.i(TAG, "进入对局（$fromPhase → BATTLE，录制时已在对局中）")
                    }
                    // 已在对局中 / 结算中不打断（防战斗中途误触）。
                    else -> {}
                }
            }
            "battle_result" -> {
                if (phase == FloatingBattleSessionContract.Phase.BATTLE) {
                    phase = FloatingBattleSessionContract.Phase.RESULT
                    Log.i(TAG, "识别到结算界面，等待胜负判定")
                }
            }
        }
    }

    /**
     * 结算胜负判定（§4.1 已接入：由 VM 传真实 winnerName）。
     *
     * 用户确认：胜负只能通过名字匹配——结算界面呈现的名字 与 首发记录的
     * [FloatingBattleSessionContract.SessionData.myPlayerName] /
     * [FloatingBattleSessionContract.SessionData.enemyPlayerName] 匹配。
     * VM 识别到 battle_result 时从 region_texts 提取胜利方名字，调用本方法判定；
     * 随后需调用 [finish]（判定结果作为 result 参数）写入历史。
     *
     * @param winnerName 结算界面呈现的胜利方名字（null = 未识别到，判定失败）
     * @return 判定结果（"win" / "loss" / "unknown"；unknown = **未判定**，不是平局，ADR-252）
     */
    override fun onResultScene(winnerName: String?): String {
        // 2026-09-17 真机缺陷修复：结算帧与首发帧是**不同区域/字体**，同一玩家名可能一侧出简体、
        // 一侧出繁体（实测「無敵戰神DQ」结算帧识别为「無神DQ」），纯 `==` 精确比对会静默判失败。
        // 比对双方同时做繁→简折叠（[NameNormalizer]，单一真相源在 Rust Core），
        // 展示原文不写回（[data] 的 myPlayerName / enemyPlayerName 保持识别原样）。
        // ADR-252：判定失败 → "unknown"（未判定），不再造「平局」第三态。
        val winner = winnerName?.let { NameNormalizer.tradToSimp(it) }
        val result = when {
            winner == null -> "unknown"
            data.myPlayerName.isNotEmpty() &&
                winner == NameNormalizer.tradToSimp(data.myPlayerName) -> "win"
            data.enemyPlayerName.isNotEmpty() &&
                winner == NameNormalizer.tradToSimp(data.enemyPlayerName) -> "loss"
            else -> "unknown"
        }
        Log.i(TAG, "结算判定: winner=$winnerName, 我方=${data.myPlayerName}, 敌方=${data.enemyPlayerName} → $result")
        return result
    }

    /**
     * 累积回合事件（本地规则引擎兜底数据源）。
     *
     * 对局中每次识别到伤害/换人事件时追加；ENDED 写历史时作为 turns 落库。
     * 兜底判定（一方 6 只全阵亡推断结束）待接入。
     */
    override fun recordTurn(events: List<String>) {
        if (events.isEmpty()) return
        // 注意：events 是一回合的事件列表，须包成单元素追加（List<List<String>> + List<String>
        // 会推断为 List<Any> 破坏类型，故用 listOf(events) 保持嵌套结构）。
        data = data.copy(turns = data.turns + listOf(events))
    }

    /**
     * 累积一个决策点快照（ADR-297）。
     *
     * 调用方必须已通过 `battleDecisionSnapshotCheckJson` 校验（`ok=true`）——本方法不做
     * 二次校验，只兜空白与超上限（超限停采并留痕，不抛异常）。
     */
    override fun recordDecisionSnapshot(json: String) {
        if (json.isBlank()) return
        if (data.decisionSnapshots.size >= MAX_DECISION_SNAPSHOTS) {
            Log.w(TAG, "决策快照已达上限 $MAX_DECISION_SNAPSHOTS，停采（后续回合不再记录）")
            return
        }
        data = data.copy(decisionSnapshots = data.decisionSnapshots + json)
    }

    /** 更新我方玩家名（首发界面玩家名区域识别填充，§4.1 2026-08-23）。 */
    override fun updateMyPlayerName(name: String) {        data = data.copy(myPlayerName = name)
        Log.i(TAG, "更新我方玩家名: $name")
    }

    /** 更新敌方玩家名（首发界面玩家名区域识别填充，§4.1 2026-08-23）。 */
    override fun updateEnemyPlayerName(name: String) {
        data = data.copy(enemyPlayerName = name)
        Log.i(TAG, "更新敌方玩家名: $name")
    }

    /**
     * 更新我方分数（G7 · 2026-09-04）：首发界面分数区域解析。
     *
     * 实际实现效果：非空才覆盖（避免识别抖动把已解析分数清空）；
     * 分数不参与胜负判定（胜负仍以结算玩家名匹配为准，§4.1），仅展示与日志。
     */
    override fun updateMyScore(score: String) {
        if (score.isBlank()) return
        if (score == data.myScore) return
        data = data.copy(myScore = score)
        Log.i(TAG, "更新我方分数: $score")
    }

    /** 更新敌方分数（G7，语义同 [updateMyScore]）。 */
    override fun updateEnemyScore(score: String) {
        if (score.isBlank()) return
        if (score == data.enemyScore) return
        data = data.copy(enemyScore = score)
        Log.i(TAG, "更新敌方分数: $score")
    }

    /** 更新我方随机精灵配置（首发随机配置识别，待标定区域接入）。 */
    override fun updateMyRandomSlots(slots: List<RandomSlotRecord>) {
        data = data.copy(myRandomSlots = slots)
    }

    /** 更新敌方随机标记（技能界面星星/问号指示器识别，待标定区域接入）。 */
    override fun updateEnemyHasRandom(hasRandom: Boolean) {
        data = data.copy(enemyHasRandom = hasRandom)
    }

    /**
     * 标记首发已按场上头像识别校准（ADR-032 S2b，每局一次）。
     *
     * 实际实现效果：幂等——已校准时返回 false 不重复；新对局 [onSceneDetected]
     * 重置 SessionData 后 starterCalibrated 回到 false，可再次校准。
     */
    override fun markStarterCalibrated(): Boolean {
        if (data.starterCalibrated) return false
        data = data.copy(starterCalibrated = true)
        Log.i(TAG, "首发已按场上头像识别校准")
        return true
    }

    /**
     * 回合边界回调（2026-09-04 G8 落地：从「预留日志」升级为回合双态驱动）。
     *
     * 由 MainActivity.tryAdvanceTurn 在引擎 `syncBattleFromAuto` 成功后调用，
     * 携带引擎 turn（单一真相源，L1-018）。实际实现效果：
     * - 把引擎 turn 镜像到 [FloatingBattleSessionContract.SessionData.currentTurn]，
     *   供 finish 写历史 / 复盘取数（totalTurns 以 turns.size 为准，语义不变）；
     * - turn 递增时打结构化日志（turn 单调校验：跳号说明有推进缺口，提示排查）；
     * - **不参与回合推进判定**：推进唯一入口是 Rust 引擎。
     */
    override fun onTurnBoundary(turn: Int) {
        val prev = data.currentTurn
        if (turn > prev) {
            Log.i(
                TAG,
                "回合边界: turn $prev → $turn（累计 ${data.turns.size} 组事件）",
            )
        } else if (turn < prev) {
            Log.w(TAG, "回合边界: turn 回退 $prev → $turn（异常，仅镜像更新）")
        }
        data = data.copy(currentTurn = turn)
    }

    /**
     * 更新首发精灵映射（§4.3 首发界面建立「自定义精灵名 ↔ 精灵」）。
     *
     * 由 VM 在 starter_select 场景识别后调用，以当帧识别出的双方阵容构建
     * [BattleBannerParserContract.PetRef]（custom 名 displayName + 官方名 petName + formId）。
     * 横幅四类句法解析时凭此反查精灵名（本侧优先、对侧兜底）。
     */
    override fun updateLineupPets(
        myPets: List<BattleBannerParserContract.PetRef>,
        enemyPets: List<BattleBannerParserContract.PetRef>,
    ) {
        this.myPets = myPets
        this.enemyPets = enemyPets
        this.bannerEvents = emptyList()
        this.lastBannerRaw = emptySet()
        // ADR-211：换首发映射 = 新局边界，证据环随局清（跨局复用会把上一局横幅挂到新局行）。
        BannerEvidenceRing.reset()
        Log.i(TAG, "更新首发精灵映射: 我方=${myPets.size}, 敌方=${enemyPets.size}")
    }

    /**
     * 累积战斗横幅事件（§4.3 按发生顺序追加，供悬浮窗展示）。
     *
     * 每帧识别到 banner 文本时由 VM 解析并追加；跨场景累积到对局结束。
     * 去重（2026-08-28 修复）：横幅文本跨帧残留导致每帧重复记录相同事件（累计 40+ 条），
     * 现以事件 raw 文本快照判重——当帧所有事件的 raw 与上一帧完全相同时跳过。
     *
     * ADR-211：`UseSkill` 事件一律把**原文**喂给 [BannerEvidenceRing]（含未收录技能——
     * 解析名可能为 null，但原文就是未收录 id 的唯一名字来源）；去重不影响证据留存。
     */
    override fun recordBannerEvents(events: List<BattleBannerParserContract.BattleEvent>) {
        if (events.isEmpty()) return
        for (event in events) {
            if (event is BattleBannerParserContract.UseSkill) {
                BannerEvidenceRing.record(event.raw)
            }
        }
        val currentRaw = events.map { it.raw }.toSet()
        if (currentRaw == lastBannerRaw) {
            Log.d(TAG, "横幅事件与上一帧相同，跳过重复记录（${events.size} 条）")
            return
        }
        lastBannerRaw = currentRaw
        bannerEvents = bannerEvents + events
        Log.i(TAG, "记录横幅事件: ${events.size} 条（累计 ${bannerEvents.size}）")
    }

    /**
     * 结束对局并写历史（RESULT 判定完成 / 手动结束兜底）。
     *
     * 实际实现效果：
     * - 写 BattleRecord（matchType=floating_assistant），含随机精灵配置与敌方随机标记；
     * - 我方显示名 = 协议昵称 → 首发带入/OCR 名 → 「我方队伍」兜底（B56 / ADR-333 D1，
     *   解析单点在 [resolveMyTeamName]，来源留痕进日志）；
     * - result 由 [onResultScene] 判定结果传入（骨架阶段 / 手动结束 = "unknown" 未判定，ADR-252）；
     * - 写历史失败不抛异常（记录日志，对局数据不阻断悬浮助手使用）。
     */
    override suspend fun finish(result: String) {
        if (phase == FloatingBattleSessionContract.Phase.ENDED) return
        val endedAt = System.currentTimeMillis()
        data = data.copy(endedAt = endedAt)
        phase = FloatingBattleSessionContract.Phase.ENDED

        // B56 / ADR-333 D1：我方名 = 协议昵称（0x0102）→ 首发带入/OCR 名 → 「我方队伍」兜底，
        // 来源留痕进日志（不静默，L1-019）。协议快照几十~几百 KB，拉取走 IO 不占主线程（L2-017）。
        val myName = withContext(Dispatchers.IO) {
            resolveMyTeamName(
                protocolNickname = com.loyshowdown.app.capture.ProtocolCaptureProbe.ownNickname(),
                carriedName = data.myPlayerName,
            )
        }
        Log.i(TAG, "我方名解析: source=${myName.source}, name=${myName.name}")

        val record = BattleRecordData(
            id = java.util.UUID.randomUUID().toString(),
            myTeamName = myName.name,
            enemyTeamName = data.enemyTeamName.ifBlank { "敌方队伍" },
            result = result,
            matchType = "floating_assistant",
            totalTurns = data.turns.size,
            endedAt = Instant.ofEpochMilli(endedAt).toString(),
            // ADR-293：游戏对局 id（0x132c 结算帧；统一记录据此与云端精确合并）。
            // 探针未拿到（旧壳/非协议局）→ null，读侧不猜。
            battleId = com.loyshowdown.app.capture.ProtocolCaptureProbe.lastSettleBattleId(),
            turns = data.turns,
            // ADR-297：决策侧快照（逐决策点，赛后不可重建；仅装过校验的条目）
            decisionSnapshots = data.decisionSnapshots,
            myRandomSlots = data.myRandomSlots,
            enemyHasRandom = data.enemyHasRandom,
            // ADR-302 D8：统计链随机位 = **协议源**（0x1316，结算拍探针）；视觉 RandomSlotRecord
            // 零权级（L1-020）不进统计，此处只读探针快照（新局边界已清空，不串局）。
            myRandomSlotsStatsJson = com.loyshowdown.app.capture.ProtocolCaptureProbe.myRandomSlotsJson(),
            // ADR-302 D12：协议源 stats 名单（黑号修复——此前整条上传因缺 spec 被服务端拒收）。
            myPetNames = com.loyshowdown.app.capture.ProtocolCaptureProbe.myRosterNames(),
            // ADR-220 AD-3 / B18：观战局不上传统计（上传者未参战）。身份判定来自 Rust
            // `protocol_judge_identity`（每局一次），此处只消费不复算（L1-016）。
            skipUpload = com.loyshowdown.app.capture.ProtocolCaptureProbe.state.value.viewMode == "spectate",
        )
        try {
            recordSaver.saveAndUpload(record)
            Log.i(TAG, "对局已写入历史: result=$result, 回合=${data.turns.size}, 随机槽位=${data.myRandomSlots.size}")
        } catch (e: Exception) {
            Log.e(TAG, "对局历史写入失败: ${e.message}")
        }
    }

    /** 重置会话（新对局 / 手动放弃当前对局）。 */
    override fun reset() {
        phase = FloatingBattleSessionContract.Phase.IDLE
        data = FloatingBattleSessionContract.SessionData()
        myPets = emptyList()
        enemyPets = emptyList()
        bannerEvents = emptyList()
        lastBannerRaw = emptySet()
        Log.i(TAG, "会话已重置")
    }
}
