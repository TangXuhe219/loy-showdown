package com.loyshowdown.feature.battleui

import android.app.Application
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.api.DraftApi
import com.loyshowdown.core.data.api.DraftReportRequest
import com.loyshowdown.core.data.engine.OpponentValueNet
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.BattleHistoryRepository
import com.loyshowdown.core.data.repository.BattleTeamSpecBuilder
import com.loyshowdown.core.data.repository.BattleUploadRepository
import com.google.gson.JsonObject
import com.loyshowdown.core.data.analytics.TrackEvents
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.StructuredTurn
import com.loyshowdown.core.data.repository.TeamRepository
import com.loyshowdown.core.common.CoinTip
import com.loyshowdown.feature.battleui.motion.BattleMotionInput
import com.loyshowdown.feature.battleui.motion.MotionEventInput
import com.loyshowdown.feature.battleui.motion.MotionSide
import com.loyshowdown.feature.battleui.motion.SidePetLike
import com.loyshowdown.feature.battleui.motion.buildSideOfPet
import dagger.hilt.android.lifecycle.HiltViewModel
import java.security.MessageDigest
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import uniffi.loy_showdown_ffi.battleEnd
import uniffi.loy_showdown_ffi.battleStart
import uniffi.loy_showdown_ffi.battleStep
import uniffi.loy_showdown_ffi.choiceSkillDescriptions
import uniffi.loy_showdown_ffi.encodeStateFeatures
import uniffi.loy_showdown_ffi.exportExperienceRecords
import uniffi.loy_showdown_ffi.loadExperienceRecords
import uniffi.loy_showdown_ffi.mergeExperienceRecords

/**
 * 对战 ViewModel —— 驱动 Rust battle-core 真实对战全流程。
 *
 * 数据流（Rust 会话模式，符合 L1-013：前端不直接操作 DB / 引擎）：
 * 1. 我方队伍取自 TeamRepository（teams.db，真实种子数据配置）
 * 2. 敌方队伍由可用精灵池随机生成（难度决定 MCTS 算力档）
 * 3. 组装简化快照 JSON → `battleStart` 在 Rust 侧建立 BattleState 会话
 * 4. 玩家提交动作 JSON → `battleStep`（Rust 内 MCTS 决策 AI 动作 + execute_turn）
 * 5. 回合结果 JSON（状态快照 + 全量日志 + finished）解析回 UiState
 *
 * ✅ 符合 L1-003（UI 零业务逻辑）、L1-013（统一经 Rust Core 接口）
 * ✅ 符合 L2-017（非阻塞：FFI 调用放 Dispatchers.IO）
 */
@HiltViewModel
class BattleViewModel @Inject constructor(
    private val application: Application,
    /** ADR-048 F-4：运营埋点（`battle_end` 为北极星核心动作 B）。 */
    private val eventTrackRepository: EventTrackRepository,
    private val petRepository: PetRepository,
    private val teamRepository: TeamRepository,
    private val battleHistoryRepository: BattleHistoryRepository,
    private val battleUploadRepository: BattleUploadRepository,
    private val authRepository: AuthRepository,
    private val teamSpecBuilder: BattleTeamSpecBuilder,
    /** ADR-113 选秀对局会话存储（选秀页开局载荷一次性消费）。 */
    private val draftBattleSessionStore: DraftBattleSessionStore,
    /** ADR-113 选秀对局结果上报（POST /match/report-draft；draftToken 一次性不重试）。 */
    private val draftApi: DraftApi,
) : ViewModel() {

    /** 对战阶段 */
    enum class Phase {
        TEAM_SELECT,   // 选择我方队伍
        FIRST_PICK,    // 选择首发精灵
        BATTLING,      // 对战中（选技能/换人）
        RESULT,        // 结果
    }

    /** 战斗中的一只精灵（解析自 Rust 回合 JSON）。 */
    data class BattlePetUi(
        val instanceId: Int,
        val name: String,
        val types: List<String>,
        val hp: Int,
        val maxHp: Int,
        val energy: Int,
        val energyCap: Int,
        val fainted: Boolean,
        val skills: List<SkillUi>,
        /** 状态效果列表（中毒/灼烧/冻结/寄生/眩晕/麻痹）。 */
        val statusEffects: List<StatusEffectUi> = emptyList(),
        /** 增益减益列表。 */
        val statBuffs: List<StatBuffUi> = emptyList(),
        /** 特性名（Rust spec.trait_name，精灵卡特性小字）。 */
        val traitName: String? = null,
        /** 等级（Rust spec.level；2026-10-25 公式 v2 统一 60 = 真实 PVP 平衡口径）。 */
        val level: Int = 60,
        /** 六维（Rust pet.stats，六维对比/观察区）。 */
        val stats: PetStatsUi? = null,
        /**
         * 实战六维（ADR-294 AD-8：含特性条件加成 + buff；Rust `stats_effective`）。
         * 观察区优先展示它；旧引擎缺省 null → 回退 [stats]。
         */
        val statsEffective: PetStatsUi? = null,
        /** 特性增益（特性名 → 层数，Rust pet.trait_buffs）。 */
        val traitBuffs: Map<String, Int> = emptyMap(),
        /**
         * 特性增益展示文本（特性名 → 「物攻+100%」等规范写法，Rust pet.trait_buff_labels；
         * 未覆盖的键缺省 → chips 回退「名称×层数」）。
         */
        val traitBuffLabels: Map<String, String> = emptyMap(),
        /** 萌化层数（Rust pet.moe_stacks）。 */
        val moeStacks: Int = 0,
        /** 先制修正（Rust pet.priority_delta）。 */
        val priorityDelta: Int = 0,
        /** 命格类型（"type" / "leader"，Rust pet.bloodline_type）。 */
        val bloodlineType: String? = null,
        /** 命格属性元素（系别血脉才有值，Rust pet.bloodline_element）。 */
        val bloodlineElement: String? = null,
    )

    /** 六维属性（Rust state_to_json pet.stats）。 */
    data class PetStatsUi(
        val hp: Int,
        val attack: Int,
        val magicAttack: Int,
        val defense: Int,
        val magicDefense: Int,
        val speed: Int,
    )

    /** 状态效果 UI 表示。 */
    data class StatusEffectUi(
        /** 状态类型：poison / burn / freeze / parasite / stun / paralysis。 */
        val statusType: String,
        /** 层数。 */
        val stacks: Int,
    )

    /** 增益减益 UI 表示。 */
    data class StatBuffUi(
        /** 显示标签（如「攻击上升」「物防下降」「特性·蓄电」）。 */
        val label: String,
        /** 层数。 */
        val stacks: Int,
        /** 极性：buff / debuff / permanent / other。 */
        val kind: String,
        /**
         * 展示文本（「物攻+100%」等规范写法，2026-09-21 新增；Rust `display`）。
         * 引擎按每层 ±10%（属性）/ ±10（速度·威力）换算，客户端禁止自行换算（L1-018）。
         * 旧快照缺省 null → 回退「label + stacks」自组装。
         */
        val display: String? = null,
    )

    /** 技能（含能耗，用于按钮展示与动作索引）。 */
    data class SkillUi(
        val label: String,
        val power: Int,
        val type: String,
        val category: String,
        val energyCost: Int,
        /**
         * 有效能耗（ADR-294 / CORR-BATTLE-055：基础 + 持续性增能耗减益 + 覆写）。
         * 可负担性一律按它判定；旧引擎缺省 = energyCost。
         */
        val effectiveCost: Int = energyCost,
        /** 本回合是否可负担（引擎 `usable`；缺省 true = 旧数据按可用处理）。 */
        val usable: Boolean = true,
        /** 本回合槽位变形来源（复写/取念/借用；null = 未变形）。 */
        val morphFrom: String? = null,
        /** 是否为明暗分支选择技能（E8，Rust state_to_json skills[].is_choice_skill；
         *  ADR-371 语义升级 = 固有**或特性授予**任一命中，聚能+长久保存制法亦为 true）。 */
        val isChoiceSkill: Boolean = false,
        /** 明分支效果描述（ADR-371，快照 skills[].light_description；null = 无文案走通用兜底）。 */
        val choiceLightDescription: String? = null,
        /** 暗分支效果描述（ADR-371，快照 skills[].dark_description；null = 无文案走通用兜底）。 */
        val choiceDarkDescription: String? = null,
    )

    /**
     * 单条回合结构化事件（OP1-10/11 · 2026-09-16：回合事件横幅渐进揭示消费；
     * 展示文本在 VM 侧组装，UI 仅渲染。归属方追踪口径：携带 player_id 的事件直接判侧，
     * damage 事件依「同一技能攻击序列中前一条 skill_used 的 pet_id == attacker_id」
     * 追踪归属方（skill_used 恒先于其伤害事件发出）；追踪不到判中性。
     */
    data class TurnEventUi(
        val kind: String,
        /** 归属方：0=我方 / 1=敌方 / null=中性（横幅左色条：蓝/红/灰）。 */
        val side: Int?,
        val text: String,
        /** 阶段头行（phase_start，2026-10-30 回合动态分阶段呈现：完整战报渲染为分组小标题；
         * 横幅渐进揭示路径仍跳过 phase_start，不影响瞬时提示节奏）。 */
        val isPhaseHeader: Boolean = false,
    )

    /** 完整战报回合组（2026-10-30：结构化事件按回合分组，阶段头+事件行二级结构）。 */
    data class TurnGroupUi(val turn: Int, val rows: List<TurnEventUi>)

    /** 技能详情（OP1-12 技能长按详情：种子库 skills 表数据，VM 侧查询 UI 只渲染）。 */
    data class SkillDetailUi(
        val name: String,
        val type: String,
        val category: String,
        val power: Int,
        val cost: Int,
        val description: String,
        /** 明暗分支描述（选择技能才有，[明, 暗]）。 */
        val choiceDescriptions: List<String> = emptyList(),
    )

    /** 单方队伍状态。 */
    data class SideUi(
        val playerName: String,
        val lives: Int,
        val currentIdx: Int,
        val pets: List<BattlePetUi>,
        /** 共鸣魔法剩余可用次数。 */
        val resonanceUsesLeft: Int = 0,
        /** 共鸣魔法冷却剩余回合数。 */
        val resonanceCooldown: Int = 0,
        /** 共鸣魔法名（Rust side.resonance_magic_name；null = 未携带）。 */
        val resonanceMagicName: String? = null,
    )

    /** 强制换人暂停信息（Rust state_to_json 顶层 pending_switch，choice=null 表示等待玩家选择）。 */
    data class PendingSwitchUi(
        /** 需要选择精灵的一方索引（AI 对战玩家侧 = 0）。 */
        val sideIdx: Int,
        /** 可选精灵索引列表（存活且非当前出战，complete_switch 的 pet_index 取自此列表）。 */
        val aliveIndices: List<Int>,
        /** 是否为阵亡换人。 */
        val isFaint: Boolean,
    )

    /** 进化方向暂停信息（Rust state_to_json 顶层 pending_evolution_direction，choice=null 表示等待玩家选择）。 */
    data class PendingEvolutionUi(
        /** 需要选择进化方向的一方索引（AI 对战玩家侧 = 0）。 */
        val sideIdx: Int,
        /** 需要选择进化方向的精灵 ID。 */
        val petId: String,
        /** 进化方向名（形态名数组；Rust 未输出 directions 时为空，UI 用 pet_name+下标兜底）。 */
        val directions: List<String>,
    )

    /** 全量战场快照。 */
    data class BattleSnapshot(
        val turn: Int,
        val sides: List<SideUi>,
        val winner: Int?,
        val log: List<String>,
        val finished: Boolean,
        /** 当前天气（None = 无天气）。 */
        val weather: String? = null,
        /** 天气持续回合数。 */
        val weatherTurns: Int = 0,
        /** 强制换人暂停（choice=null 等待玩家选择；null = 无暂停）。 */
        val pendingSwitch: PendingSwitchUi? = null,
        /** 进化方向暂停（choice=null 等待玩家选择；null = 无暂停）。 */
        val pendingEvolution: PendingEvolutionUi? = null,
        /** 主场方索引（Rust state_to_json 顶层 home_side_idx，null = 无主场）。 */
        val homeSideIdx: Int? = null,
        /** 共鸣魔法后暂停标志（true = 引擎已执行回合，等待玩家确认共鸣）。 */
        val pauseAfterResonance: Boolean = false,
    ) {
        val my: SideUi? get() = sides.firstOrNull()
        val enemy: SideUi? get() = sides.getOrNull(1)
    }

    /** UI 状态。 */
    data class UiState(
        val phase: Phase = Phase.TEAM_SELECT,
        val savedTeams: List<Team> = emptyList(),
        val availablePets: List<PetForm> = emptyList(),
        val selectedTeam: Team? = null,
        val aiGrade: String = "Standard",
        /** 匹配页生成的 AI 队伍（formUid 列表，保证「匹配到的对手 = 实际对手」）。 */
        val aiTeamUids: List<String> = emptyList(),
        /** 是否为 AI 对战（匹配链路进入）：落库 matchType=pvp_ai + 服务端评分上报。 */
        val isAiMatch: Boolean = false,
        /**
         * AI 对局来源（P1-21，对齐参考端 ai_source v69 训练口径，仅 isAiMatch 时有值）：
         * explicit = 用户主动选 AI（turns 不上传不用于训练）；fallback = 66 单打匹配超时
         * 服务端回退（玩家以为在打真人，行为真实 → turns 正常上传）。
         */
        val aiSource: String? = null,
        /**
         * ADR-113 选秀局元数据（非选秀局 = null）：matchType 独立打标 draft_pve +
         * 结束走 /match/report-draft（draftToken 一次性），不再叠发 report-ai-local
         * （match_records 由 draft 通道单写，防双记——与 Web LocalAiBattlePage 同口径）。
         * lives 已在开局注入快照两侧，此处保留供记录/上报链对账。
         */
        val draftMeta: DraftMeta? = null,
        val snapshot: BattleSnapshot? = null,
        val loading: Boolean = false,
        val error: String? = null,
        /** 本局对战双方的原始队伍标签（结果页展示胜负用）。 */
        val myTeamName: String = "",
        val enemyTeamName: String = "",
        /** 本回合结构化事件（OP1-10/11：横幅渐进揭示 + 快进；每次提交动作后更新为本回合事件）。 */
        val turnEvents: List<TurnEventUi> = emptyList(),
        /**
         * 动效输入（RM-UI-006：本回合事件 + 判侧单点，`BattleMotionPlayer` 消费）。
         * 浮字口径已迁移为**计划驱动**（与 Web BattleFloatLayer 同源）：伤害/治疗读数由
         * 事件流产出、按横幅行号同刻播放——旧「HP 前后差分一次性全显」路径已退役。
         */
        val motionInput: BattleMotionInput? = null,
        /**
         * 共鸣确认后暂停（P1-4/BC-7，对齐参考端 resonancePause 语义）：引擎 2.1 共鸣生效后
         * 停在 SwitchPhase 等待玩家确认（愿力冲击替换/首领化已随快照可见），UI 据此展示
         * 暂停横幅并禁用操作；下一次「执行回合」提交（不带 pause 标志）自动复位。
         */
        val resonancePause: Boolean = false,
    )

    // ── P0-8 AI 军师建议五区块数据模型（2026-09-18 M2 2-1 起抽至顶层 AdviceModels.kt：
    // AdviceUi/MyRecommendationUi/AlternativeUi/MixedStrategyRowUi/EnemyPredictionUi/
    // PredictedActionUi/TendencyUi + parseAdvice——浮窗④与对战页共用同一解析器单源）──

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        loadData()
    }

    /** 初始化：可用精灵 + 已保存队伍。 */
    private fun loadData() {
        viewModelScope.launch {
            petRepository.initialize()
            teamRepository.initialize()
            _uiState.value = _uiState.value.copy(
                availablePets = petRepository.getAllPets(),
                savedTeams = teamRepository.loadAllTeams(),
            )
            // 从 AiBattleReady带参进入：数据就绪后补开局（跳过 TeamSelect）
            pendingTeamId?.let { id ->
                val team = _uiState.value.savedTeams.firstOrNull { it.id == id }
                if (team != null) {
                    pendingTeamId = null
                    startBattle(team, pendingAiGrade, pendingAiTeamUids)
                }
            }
            // ADR-113：选秀带参进入（数据就绪后按会话载荷开局；playerTeam 不在 savedTeams）。
            if (pendingDraftBattle != null) consumePendingDraft()
        }
    }

    /** 待开局队伍（AiBattleReady 带参导航时设置，loadData 完成后消费）。 */
    private var pendingTeamId: String? = null
    private var pendingAiGrade: String = "Standard"
    private var pendingAiTeamUids: List<String> = emptyList()

    /** 待开局选秀载荷（draft 路由带参进入时自会话存储消费，loadData 完成后开局）。 */
    private var pendingDraftBattle: PendingDraftBattle? = null

    /** 选秀开局防重入（旋转/重组重复触发带参开局时直接忽略；每 VM 实例只开局一次）。 */
    private var draftStarted = false

    /** 本局双方快照 JSON 缓存（AI 建议 search_best_actions_top_n 复用，与开局同源）。 */

    // ── P1-14/P1-19：对局 TeamSpec 快照（对齐参考端 battles.my_team_snapshot / opponent_team_snapshot）──
    // 开局时按参考端 TeamSpec(3 字段)+PetSpec(23 字段) 契约构建（IV 折算六维 / 血脉语义 /
    // ballType / 性格 / 技能池），落库 + report-ai-local 共用同一份（快照 = 引擎实际入参，禁止两套口径）。
    /** 我方 TeamSpec 快照 JSON（参考端 pet_spec.dart 契约；构建失败 null = 不落库不伪造）。 */
    private var myTeamSpecJson: String? = null
    /** 敌方 TeamSpec 快照 JSON（AI 队伍按生成时的真实数据构建）。 */
    private var enemyTeamSpecJson: String? = null

    companion object {
        /** ai_source：用户主动选 AI（turns 不上传不用于训练，对齐参考端 ADR-014）。 */
        const val AI_SOURCE_EXPLICIT = "explicit"
        /** ai_source：66 单打匹配超时服务端回退本地 AI（行为真实，turns 正常上传）。 */
        const val AI_SOURCE_FALLBACK = "fallback"
    }

    // ── ADR-027：逐回合 312 维特征采集（base64 f64 LE，对齐 Flutter buildStateFeatures / state_snapshot） ──
    /** 逐回合特征：[0]=开局基线（turn 0），[n]=第 n 回合终态。空串=该回合无特征（编码失败/会话已清）。 */
    private val turnFeatures = mutableListOf<String>()
    /** 最近一次已采集特征的回合号（turn 变化才采集，避免暂停-恢复同回合重复）。 */
    private var lastEncodedTurn = 0

    // ── P1-10：逐回合结构化数据采集（对齐 Flutter battle_turns：eventsJson + action0/1 +
    //      stateSnapshot(312 特征)；events 为 Rust 跨回合累计数组，按已见计数做增量切片取本回合） ──
    /** 已处理过的累计 events 条数（增量切片游标，新对局/清空会话时复位）。 */
    private var lastSeenEventsCount = 0
    /** 最近一次已采集结构化数据的回合号（turn 变化才采，暂停-恢复同回合不重复）。 */
    private var lastStructuredTurn = 0
    /** turn → 本回合结构化采集结果（回合内组装：events 增量 + 双方动作 JSON）。 */
    private val turnStructured = LinkedHashMap<Int, StructuredTurnAcc>()

    /** 单回合结构化采集缓存（[StructuredTurn] 的构建中间态）。 */
    private data class StructuredTurnAcc(
        val eventsJson: String,
        val action0Json: String?,
        val action1Json: String?,
    )

    /** 回合推进后采集特征（须在 FFI 会话存续、IO 线程调用；encodeStateFeatures 为 UniFFI 同步调用）。 */
    private fun captureTurnFeature(turn: Int) {
        if (turn <= lastEncodedTurn) return
        lastEncodedTurn = turn
        val feat = try { encodeStateFeatures(0u) } catch (_: Throwable) { "" }
        turnFeatures.add(if (feat.isEmpty()) "" else feat)
    }

    /**
     * P1-10：回合推进后采集结构化回合数据（与 [captureTurnFeature] 同触发时机/同 turn 防重；
     * 须在 FFI 会话存续、IO 线程调用）。事件数组为 Rust 累计（state.events 跨回合保留），
     * 用 [lastSeenEventsCount] 游标切出「本回合新增」事件作为该回合 eventsJson；
     * action0/action1 取响应顶层（Rust finish_json 导出本回合暂存动作，暂停恢复同回合不重复采）。
     */
    private fun captureStructuredTurn(turn: Int, resultJson: JSONObject) {
        if (turn <= lastStructuredTurn) return
        lastStructuredTurn = turn
        val events = resultJson.optJSONArray("events") ?: JSONArray()
        val total = events.length()
        val start = lastSeenEventsCount.coerceAtMost(total)
        lastSeenEventsCount = total
        if (start >= total) {
            // 本回合无新增事件（理论不发生：turn 推进必有事件）；留空数组仍占位
            turnStructured[turn] = StructuredTurnAcc("[]", null, null)
            return
        }
        val delta = JSONArray()
        for (i in start until total) delta.put(events.get(i))
        turnStructured[turn] = StructuredTurnAcc(
            eventsJson = delta.toString(),
            action0Json = resultJson.optString("action0").ifBlank { null },
            action1Json = resultJson.optString("action1").ifBlank { null },
        )
    }

    /** 对局开始/复位：清空回合采集缓存与游标（对齐 turnFeatures.clear）。 */
    private fun resetTurnArtifacts() {
        lastSeenEventsCount = 0
        lastStructuredTurn = 0
        turnStructured.clear()
    }

    /**
     * 组装逐回合 [StructuredTurn]（对齐 Flutter battle_turns 行序：turnNo 1..[totalTurns]；
     * 特征取 [turnFeatures] 同名次，与 Flutter stateSnapshot 语义一致；缺采回合跳过）。
     */
    private fun buildStructuredTurns(totalTurns: Int): List<StructuredTurn> {
        val out = ArrayList<StructuredTurn>()
        for (turn in 1..totalTurns) {
            val acc = turnStructured[turn] ?: continue
            out.add(
                StructuredTurn(
                    eventsJson = acc.eventsJson,
                    action0Json = acc.action0Json,
                    action1Json = acc.action1Json,
                    stateSnapshot = turnFeatures.getOrNull(turn)?.takeIf { it.isNotBlank() },
                )
            )
        }
        return out
    }

    /**
     * 从匹配页/首发确认带参开局：按 teamId 直接进入首发确认（跳过选队）。
     * @param aiTeamUids 匹配页生成的 AI 队伍 formUid 列表（空 = 本地随机生成兜底）。
     * @param aiSource AI 对局来源（P1-21：explicit=主动选 AI / fallback=66 超时回退；
     *        落库 ai_source + turns 上传排除口径，对齐参考端 ADR-014）。
     * @param isDraft ADR-113 选秀局（teamId 为占位标识；真实队伍/AI 配装/lives/draftToken
     *        经 [DraftBattleSessionStore] 会话载荷传入，playerTeam 不查 savedTeams）。
     */
    fun startWithTeamId(
        teamId: String?,
        aiGrade: String,
        aiTeamUids: List<String> = emptyList(),
        aiSource: String = AI_SOURCE_EXPLICIT,
        isDraft: Boolean = false,
    ) {
        if (teamId.isNullOrEmpty()) return
        if (isDraft) {
            // 防重入：旋转/重组会再次触发带参开局 LaunchedEffect，第二次起直接忽略。
            if (draftStarted || _uiState.value.phase != Phase.TEAM_SELECT) return
            draftStarted = true
            val payload = draftBattleSessionStore.consume()
            if (payload == null) {
                // 进程重建后会话丢失（Web sessionStorage 可跨刷新、Android 内存态不可，平台差异）。
                _uiState.value = _uiState.value.copy(
                    error = "选秀会话已失效，请重新进入选秀挑战开局",
                )
                return
            }
            pendingDraftBattle = payload
            pendingAiGrade = aiGrade
            if (_uiState.value.savedTeams.isEmpty()) loadData() else consumePendingDraft()
            return
        }
        val team = _uiState.value.savedTeams.firstOrNull { it.id == teamId }
        if (team != null) {
            // AI 匹配链路（带 teamId 参进入）恒为 AI 对战：matchType=pvp_ai + 服务端上报。
            startBattle(team, aiGrade, aiTeamUids, isAiMatch = true, aiSource = aiSource)
        } else {
            pendingTeamId = teamId
            pendingAiGrade = aiGrade
            pendingAiTeamUids = aiTeamUids
            if (_uiState.value.savedTeams.isEmpty()) loadData()
        }
    }

    /** 选秀开局（数据就绪路径）：消费待开局选秀载荷，进入带参开局。 */
    private fun consumePendingDraft() {
        val draft = pendingDraftBattle ?: return
        pendingDraftBattle = null
        startBattle(
            team = draft.playerTeam,
            aiGrade = pendingAiGrade,
            aiTeamUids = emptyList(),
            isAiMatch = true,
            aiSource = AI_SOURCE_EXPLICIT,
            draft = draft,
        )
    }

    /** 选择我方队伍并初始化 Rust 引擎（进入首发选择阶段）。 */
    fun startBattle(
        team: Team,
        aiGrade: String,
        aiTeamUids: List<String> = emptyList(),
        isAiMatch: Boolean = false,
        aiSource: String = AI_SOURCE_EXPLICIT,
        /** ADR-113 选秀局载荷（null = 既有链路；非空时敌方/AI 配装/lives 均取自载荷）。 */
        draft: PendingDraftBattle? = null,
    ) {
        Log.i("LoyShowdown", "[BattleViewModel.startBattle] 选择队伍: team=${team.name}, aiGrade=$aiGrade, isAiMatch=$isAiMatch, aiSource=$aiSource, draft=${draft != null}")
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                phase = Phase.FIRST_PICK,
                selectedTeam = team,
                aiGrade = aiGrade,
                aiTeamUids = aiTeamUids,
                isAiMatch = isAiMatch,
                aiSource = aiSource,
                draftMeta = draft?.meta,
                loading = true,
                error = null,
            )
            try {
                // P1-14：敌方池（匹配页 formUid 优先，空 = 随机兜底），随后引擎入参与
                // TeamSpec 快照在 core/data BattleTeamSpecBuilder 内同源构建（一套解析两份投影）。
                // ADR-113：选秀局敌方 = 会话载荷的 AI 三只（wiki 常见配装已物化进槽位）。
                val enemyPool = if (draft != null) {
                    withContext(Dispatchers.IO) { draft.enemyFormUids.mapNotNull { petRepository.getPetById(it) } }
                } else if (aiTeamUids.isNotEmpty()) {
                    withContext(Dispatchers.IO) { aiTeamUids.mapNotNull { petRepository.getPetById(it) } }
                } else {
                    _uiState.value.availablePets.filter { it.skillsAvailable() }.shuffled().take(3)
                }
                val opening = withContext(Dispatchers.IO) {
                    if (draft != null) {
                        // 选秀变体：敌方带配置槽位（六维折算/血脉语义/技能配置与我方同链）。
                        teamSpecBuilder.buildOpeningSnapshots(team, enemyPool, draft.enemySlots)
                    } else {
                        teamSpecBuilder.buildOpeningSnapshots(team, enemyPool)
                    }
                }
                // ADR-113：命格注入（L1-018：lives 取服务端 modeRules 下发值，透传不硬编码；
                // 引擎 SnapSide.lives serde default 缺省回落 PVP 默认 4，非选秀局零影响）。
                // 2026-10-15 用户拍板「AI 侧需要带共鸣魔法」：敌方侧按 coreId 确定性注入
                //（DraftBattleSupport.enemyResonanceMagicFor，与 Web aiMagicTypeForCore 同规则）。
                val mySnapshot = draft?.let {
                    DraftBattleSupport.injectEnemyResonanceMagic(
                        DraftBattleSupport.injectLivesIntoSnapshot(opening.snapJson, it.meta.lives),
                        DraftBattleSupport.enemyResonanceMagicFor(it.meta.coreId),
                    )
                } ?: opening.snapJson
                val enemyName = draft?.enemyName ?: opening.enemyName
                myTeamSpecJson = opening.mySpecJson
                enemyTeamSpecJson = opening.enemySpecJson
                Log.d("LoyShowdown", "[BattleViewModel.startBattle] 队伍快照组装完成, 敌方: $enemyName, spec=${myTeamSpecJson != null}/${enemyTeamSpecJson != null}")
                val initJson = withContext(Dispatchers.IO) {
                    // ADR-176：AI 对手价值网（每进程首次拷资产+挂载；失败回退纯 rollout
                    // 叶评估，不阻塞开局）。
                    OpponentValueNet.ensureLoaded(application)
                    val j = battleStart(mySnapshot, aiGrade)
                    // ADR-027：开局采集基线特征（turn 0 初始状态）。
                    turnFeatures.clear()
                    lastEncodedTurn = 0
                    // P1-10：新对局复位结构化回合采集游标与缓存。
                    resetTurnArtifacts()
                    val base = try { encodeStateFeatures(0u) } catch (_: Throwable) { "" }
                    turnFeatures.add(if (base.isEmpty()) "" else base)
                    j
                } ?: throw IllegalStateException("Rust 开局失败（快照无效或引擎异常）")
                Log.d("LoyShowdown", "[BattleViewModel.startBattle] Rust battleStart 返回成功")

                val snapshot = parseSnapshot(JSONObject(initJson))
                Log.i("LoyShowdown", "[BattleViewModel.startBattle] 开局完成: turn=${snapshot.turn}")
                _uiState.value = _uiState.value.copy(
                    snapshot = snapshot,
                    myTeamName = team.name.ifBlank { "我的队伍" },
                    enemyTeamName = enemyName,
                    loading = false,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[BattleViewModel.startBattle] 开局异常: $e")
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = "开局失败：${e.message}",
                    phase = Phase.TEAM_SELECT,
                )
            }
        }
    }

    /**
     * AI 难度改档（ADR-054 连带口径，用户 2026-09-21）：难度在**开局前**选定一次 ——
     * 位置 = 首发确认阶段（「选首发之前」），对战页**不再**提供改档入口；确定后随对局固定。
     *
     * 实现方式：改档 = 以新档位重跑 [startBattle]（此时引擎尚未推进任何回合、首发未提交，
     * 重开无副作用；同时复用既有的队伍/敌方池/来源参，避免半路改档留下状态漂移）。
     * 仅 AI 对战链路（[UiState.isAiMatch]）且处于 [Phase.FIRST_PICK] 时生效。
     */
    fun setAiGrade(grade: String) {
        val st = _uiState.value
        // ADR-113：选秀局难度在选秀页开局前一次性选定（含 lives/draftToken 的开局载荷
        // 不参与改档重开），此处直接忽略，防止误走无 draft 载荷的重开链路。
        if (st.draftMeta != null) return
        if (!st.isAiMatch || st.phase != Phase.FIRST_PICK || st.loading) return
        if (st.aiGrade == grade) return
        val team = st.selectedTeam ?: return
        Log.d("LoyShowdown", "[BattleViewModel.setAiGrade] 首发确认阶段改档 → $grade（引擎重开）")
        startBattle(team, grade, st.aiTeamUids, isAiMatch = true, aiSource = st.aiSource ?: AI_SOURCE_EXPLICIT)
    }

    /** 确认首发精灵 → 进入对战阶段。 */
    fun confirmStarter(petIndex: Int) {
        Log.d("LoyShowdown", "[BattleViewModel.confirmStarter] 首发精灵索引: $petIndex")
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(loading = true, error = null)
            try {
                // 提交首发确认动作给 Rust 引擎
                val resultJson = withContext(Dispatchers.IO) {
                    val r = battleStep("""{"type":"switch_pet","pet_index":$petIndex,"use_resonance":false}""")
                        ?: throw IllegalStateException("Rust 首发确认失败")
                    val rJson = JSONObject(r)
                    val rTurn = runCatching { rJson.optInt("turn", 0) }.getOrDefault(0)
                    // ADR-027：首发确认推进到第 1 回合 → 采集特征（turn 变化才编码，暂停-恢复同回合不重复）。
                    captureTurnFeature(rTurn)
                    // P1-10：回合推进 → 采集该回合结构化数据（events 增量 + action0/1，同 turn 防重）。
                    captureStructuredTurn(rTurn, rJson)
                    // P0-6 对手建模：首发确认后注入本地历史行为记录（仅 AI 对战链路）。
                    // 对齐 Flutter LocalAiBattleController.start 时序：selectStarter →
                    // onBattleStart（ExperienceDB.loadRecords 重建频率表）→ 首个回合起
                    // recordPlayerAction。Rust load_experience 会重建会话内 ExperienceDB，
                    // 首发 switch 在空库上的 1 条记录随之被丢弃 → 与 Flutter「首发不入库」一致。
                    if (_uiState.value.isAiMatch) {
                        // P1-16（BC-2）：分组加载 + 全局先验冷启动（对齐参考端 experience_db_provider）。
                        // 参考端 MVP 按段位候选加载（rankTier）；Android 账号模型无段位字段
                        // → 先按账号隔离（同账号 + 旧数据），段位分组登记债待账号段位字段落地。
                        val accountId = authRepository.localSession()?.player?.id
                        val historyJson = battleHistoryRepository.loadExperienceRecords(accountId = accountId)
                        loadExperienceRecords(historyJson)
                        // 全局先验：全量记录按 0.3 衰减并入（对齐参考端 mergeFrom(decayFactor: 0.3)，
                        // 段位/分组数据优先、全局模型兜底；与参考端同样允许分组数据 0.3 重叠）。
                        val globalJson = battleHistoryRepository.loadAllExperienceRecords()
                        if (!mergeExperienceRecords(globalJson, 0.3)) {
                            Log.w("LoyShowdown", "[BattleViewModel.confirmStarter] 全局经验先验合并失败（冷启动无先验，不阻塞对局）")
                        }
                    }
                    r
                }
                val result = JSONObject(resultJson)
                val snapshot = parseSnapshot(result)
                Log.i("LoyShowdown", "[BattleViewModel.confirmStarter] 首发确认完成: turn=${snapshot.turn}")
                _uiState.value = _uiState.value.copy(
                    snapshot = snapshot,
                    loading = false,
                    phase = Phase.BATTLING,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[BattleViewModel.confirmStarter] 首发确认异常: $e")
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = "首发确认失败：${e.message}",
                    phase = Phase.FIRST_PICK,
                )
            }
        }
    }

    /** 使用技能。 */
    fun useSkill(skillIndex: Int) {
        Log.d("LoyShowdown", "[BattleViewModel.useSkill] 使用技能: skillIndex=$skillIndex")
        submitAction(
            """{"type":"use_skill","skill_index":$skillIndex,"use_resonance":false}""",
        )
    }

    /** 切换到后备精灵。 */
    fun switchPet(petIndex: Int) {
        Log.d("LoyShowdown", "[BattleViewModel.switchPet] 切换精灵: petIndex=$petIndex")
        submitAction(
            """{"type":"switch_pet","pet_index":$petIndex,"use_resonance":false}""",
        )
    }

    /** 共鸣魔法（占位动作，引擎支持）。 */
    fun resonance() = submitAction("""{"type":"resonance_only"}""")

    /**
     * 技能明/暗分支描述（E8，对齐 Flutter SkillEffect.getChoiceDescription）。
     * 返回 [明分支描述, 暗分支描述]（各可能为空）；非选择技能返回空数组。
     * UniFFI 调用放 IO 线程（L2-017 非阻塞）。
     */
    suspend fun choiceDescriptions(skillName: String): List<String> = withContext(Dispatchers.IO) {
        runCatching { choiceSkillDescriptions(skillName) }.getOrDefault(emptyList())
    }

    /**
     * 两步式回合提交（对齐 Flutter LocalAiBattlePage 操作面板：先选技能/换人，
     * 再点「结束回合」提交）。[actionJson] 由 UI 层组装（含 use_resonance armed 标记）。
     */
    fun submitTurn(actionJson: String) = submitAction(actionJson)

    /**
     * 完成强制换人（Rust 暂停协议 2026-08-23 契约：pending_switch 且 choice=null 时引擎暂停
     * 等待玩家选择，普通动作（use_skill 等）不推进，需提交 complete_switch 继续回合）。
     * @param petIndex alive_indices 中的实际精灵索引（对齐 Flutter completePlayerSwitch(idx)）。
     */
    fun completeForcedSwitch(petIndex: Int) {
        Log.d("LoyShowdown", "[BattleViewModel.completeForcedSwitch] pet_index=$petIndex")
        submitAction("""{"type":"complete_switch","pet_index":$petIndex}""")
    }

    /**
     * 选择进化方向（Rust 暂停协议：pending_evolution_direction 且 choice=null 时等待玩家选择，
     * 提交 choose_evolution 继续回合）。
     * @param direction directions 下标（对齐 Flutter completePlayerEvolution(idx)）。
     */
    fun chooseEvolution(direction: Int) {
        Log.d("LoyShowdown", "[BattleViewModel.chooseEvolution] direction=$direction")
        submitAction("""{"type":"choose_evolution","direction":$direction}""")
    }

    /** 提交动作 → 执行一回合。 */
    private fun submitAction(actionJson: String) {
        // 上一动作仍在结算中时忽略新提交：防连点重复提交；暂停协议下普通动作不推进（UI 已禁用按钮，双保险）。
        if (_uiState.value.loading) return
        Log.d("LoyShowdown", "[BattleViewModel.submitAction] 提交动作: $actionJson")
        // 提交即清除共鸣暂停横幅（若本回合再次触发共鸣暂停会重新置位）。
        _uiState.value = _uiState.value.copy(resonancePause = false)
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(loading = true, error = null)
            try {
                val resultJson: String
                val newEvents: JSONArray
                withContext(Dispatchers.IO) {
                    val r = battleStep(actionJson) ?: throw IllegalStateException("Rust 回合执行失败")
                    val rJson = JSONObject(r)
                    val rTurn = runCatching { rJson.optInt("turn", 0) }.getOrDefault(0)
                    // OP1-10/11：先切出本回合新增事件（captureStructuredTurn 会推进同一位游标，顺序不可换）。
                    newEvents = sliceNewEvents(rJson)
                    // ADR-027：回合推进 → 采集该回合终态特征（turn 变化才编码，暂停-恢复同回合不重复）。
                    captureTurnFeature(rTurn)
                    // P1-10：回合推进 → 采集该回合结构化数据（events 增量 + action0/1，同 turn 防重）。
                    captureStructuredTurn(rTurn, rJson)
                    resultJson = r
                }

                val result = JSONObject(resultJson)
                val snapshot = parseSnapshot(result)
                val winner = snapshot.winner
                // OP1-10/11：本回合事件横幅行 + RM-UI-006 动效输入（事件 + 判侧单点）。
                val turnEvents = buildTurnEventUis(newEvents)
                val motionInput = buildMotionInput(newEvents, snapshot)
                // 共鸣确认后暂停（P1-4/BC-7，对齐参考端 resonancePause 语义 + Debug 域两步式）：
                // 引擎 2.1 共鸣生效后停在 SwitchPhase（本回合未结算，不采集/不落库），
                // 替换后的愿力冲击/首领化已随快照可见 → 置位横幅等待玩家「执行回合」恢复。
                if (!snapshot.finished && snapshot.pauseAfterResonance) {
                    Log.i("LoyShowdown", "[BattleViewModel.submitAction] 共鸣暂停: turn=${snapshot.turn}")
                    _uiState.value = _uiState.value.copy(
                        snapshot = snapshot,
                        turnEvents = turnEvents,
                        motionInput = motionInput,
                        loading = false,
                        phase = Phase.BATTLING,
                        resonancePause = true,
                    )
                    return@launch
                }
                Log.i("LoyShowdown", "[BattleViewModel.submitAction] 回合完成: turn=${snapshot.turn}, finished=${snapshot.finished}, winner=$winner")
                _uiState.value = _uiState.value.copy(
                    snapshot = snapshot,
                    turnEvents = turnEvents,
                    motionInput = motionInput,
                    loading = false,
                    phase = if (snapshot.finished) Phase.RESULT else Phase.BATTLING,
                )
                // 对局结束 → 保存本地历史记录（对齐 Flutter 本地 battles 表）
                if (snapshot.finished) {
                    saveBattleRecord(snapshot)
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[BattleViewModel.submitAction] 回合执行异常: $e")
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = "回合执行失败：${e.message}",
                )
            }
        }
    }

    /** 返回队伍选择（清空 Rust 会话）。 */
    fun backToTeamSelect() {
        viewModelScope.launch {
            withContext(Dispatchers.IO) { battleEnd() }
            _uiState.value = _uiState.value.copy(
                phase = Phase.TEAM_SELECT,
                snapshot = null,
                error = null,
            )
        }
    }

    /** 对局结束 → 保存本地历史记录（对齐 Flutter 本地 battles 表插入）。 */
    private suspend fun saveBattleRecord(snapshot: BattleSnapshot) {
        try {
            val state = _uiState.value
            // winner: 0=我方赢 / 1=敌方赢 / null=**未判定**（ADR-252：不是平局，不进统计池）
            val result = when (snapshot.winner) {
                0 -> "win"
                1 -> "loss"
                else -> "unknown"
            }
            // AI 对战（匹配链路）落库 matchType=pvp_ai（对齐 Flutter saveBattle）；66 单打本地对战 = local_sim。
            // ADR-113：选秀局独立打标 draft_pve（对局历史/筛选按模式区分，与 Web battleRecordStore 同口径；
            // 素材通道 uploaded_battles match_type=draft_pve，realPvp 统计零混入）。
            val matchType = when {
                state.draftMeta != null -> "draft_pve"
                state.isAiMatch -> "pvp_ai"
                else -> "local_sim"
            }
            val record = BattleHistoryRepository.BattleRecord(
                id = java.util.UUID.randomUUID().toString(),
                myTeamName = state.myTeamName.ifBlank { "我方队伍" },
                enemyTeamName = state.enemyTeamName.ifBlank { "敌方队伍" },
                result = result,
                matchType = matchType,
                totalTurns = snapshot.turn,
                endedAt = java.time.Instant.now().toString(),
                // P1-5：本地链路从引擎日志推断结束原因（Web inferEndReason 同关键词；在线服务端口径见 OnlineBattleViewModel）
                endReason = BattleHistoryRepository.inferEndReasonFromLog(snapshot.log),
                // Rust 全量日志（battle_log 累计增量）按回合标题切分为逐回合事件文本，
                // 对齐 Flutter battleTurns 每回合 events 数组的简化文本版。
                turns = splitLogByTurns(snapshot.log),
                // P1-10：逐回合结构化数据（eventsJson/action0/action1/stateSnapshot，对齐 Flutter battle_turns）
                structuredTurns = buildStructuredTurns(snapshot.turn),
                // ADR-027：双方精灵名（stats 上传 my_team_spec_json 喂 pet_usage_stats 用）
                myPetNames = snapshot.my?.pets?.mapNotNull { it.name } ?: emptyList(),
                enemyPetNames = snapshot.enemy?.pets?.mapNotNull { it.name } ?: emptyList(),
                // P1-13：AI 行为字段（对齐 Flutter local_ai_battle_page saveBattle 传值）
                isAiOpponent = state.isAiMatch,
                aiDifficulty = if (state.isAiMatch) gradeToAiDifficulty(state.aiGrade) else null,
                // P1-21：ai_source 按 fallback/explicit 落库（对齐参考端 v69 训练口径；
                // fallback = 66 匹配超时回退，玩家以为打真人 → 行为真实可用于训练）
                aiSource = if (state.isAiMatch) (state.aiSource ?: AI_SOURCE_EXPLICIT) else null,
                // AI 对战即便使用军师建议也不置 1（对齐参考端：assistantGuided 仅引擎/助手驱动对局置 1）
                assistantGuided = false,
                // P1-14：双方 TeamSpec 快照（开局与引擎入参同源构建；null = 构建失败不伪造）
                myTeamSnapshotJson = myTeamSpecJson,
                opponentTeamSnapshotJson = enemyTeamSpecJson,
            )
            battleHistoryRepository.save(record)
            Log.i("LoyShowdown", "[BattleViewModel] 对局记录已保存: ${record.resultLabel}, ${record.totalTurns}回合, matchType=$matchType")
            // ADR-048 F-4：对局结束埋点（**核心动作 B**，北极星口径）。
            // 记在历史落库成功之后——只有真正结算落库的对局才算「完成一局」。
            // `result` 取值域 win|loss|draw 与既有跨端契约同源（字典已对齐，勿改口径）。
            eventTrackRepository.trackEvent(
                TrackEvents.BATTLE_END,
                JsonObject().apply {
                    addProperty("match_type", matchType)
                    addProperty("result", result)
                    addProperty("total_turns", snapshot.turn)
                },
            )
            // P0-6 对手建模：对局结束导出本局玩家动作记录并落本地（仅 AI 对战链路）。
            // 对齐 Flutter _onBattleFinished → finish → onBattleEnd → saveRecords：
            // takeRecords 消费语义一次性导出；落库失败静默（下一局重新积累）。
            // 中途退出（未 finished）不落库 → 与 Flutter「仅完整对局采集」口径一致。
            if (state.isAiMatch) {
                val recordsJson = withContext(Dispatchers.IO) { exportExperienceRecords() }
                // P1-16：落库盖账号分组戳（段位字段落地后此处同步补 rank_tier）
                val accountId = authRepository.localSession()?.player?.id
                battleHistoryRepository.appendExperienceRecords(recordsJson, accountId)
            }
            // A5：脱敏统计静默上传（/analytics/upload，best-effort；登录后生效）。
            // ADR-027：附逐回合 312 维特征（state_snapshot）；在线/无特征对局传空列表。
            battleUploadRepository.uploadBestEffort(record, turnFeatures.toList())
            // ADR-113：选秀局走专用 /match/report-draft（draftToken 一次性 + 小额奖励），
            // 不再叠发 report-ai-local（match_records 由 draft 通道单写，防双记；
            // 与 Web LocalAiBattlePage 同口径）。
            // ADR-252：未判定局不上报评分（无胜负可计；进池即污染），仅已判定局上报。
            val decided = result == "win" || result == "loss"
            val draftMeta = state.draftMeta
            if (draftMeta != null) {
                if (snapshot.turn > 0 && decided) {
                    reportDraftMatch(result, snapshot.turn, draftMeta)
                }
            } else if (state.isAiMatch && decided) {
                // AI 对战：服务端评分上报（对齐 Flutter reportLocalAiBattle，fire-and-forget 静默）。
                reportAiLocal(result, snapshot.turn)
            }
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[BattleViewModel] 对局记录保存失败: $e")
        }
    }

    /** AI 难度（Free/Standard/Elite）→ 服务端上报难度档位（对齐 Flutter aiDifficultyForConfig 三档锚点）。 */
    private fun gradeToAiDifficulty(grade: String): String = when (grade) {
        "Free" -> "intermediate"
        "Elite" -> "master"
        else -> "expert"
    }

    /**
     * 上报本地 AI 对局结果到服务端（POST /match/report-ai-local，P1-9/P1-19 对齐 Flutter
     * `reportLocalAiBattle` + `battle_uid_generator`：8 字段全量 + 内容哈希幂等键）。
     *
     * 实际实现效果（2026-09-16 P1-19 升级）：
     * - **team_spec**：改用开局构建的双方 TeamSpec 快照（TeamSpec 3 + PetSpec 23 字段，
     *   与引擎入参同源、与落库 my_team_snapshot 同一份），对齐参考端上报深度；
     *   服务端 team_spec_pet_names 消费 pets[].name 不受影响（字段超集兼容）。
     *   快照缺失（构建失败）→ 跳过上报（不降级为名字级伪造，L1-019）。
     * - **幂等键** battle_uid = `local_{playerId}_{nowMs}_{md5前16}`，哈希输入对齐参考端
     *   battle_uid_generator：`我方快照|敌方快照|result|totalTurns`（落库字符串原样拼接）。
     * - **pack_family_id / pack_version**：ServerConfig 常量（参考端来自数据包 manifest，
     *   Android 种子库随包发布 → 同值常量，见 ServerConfig.PACK_* 注释）。
     * - **401 刷新重试一次**：AuthRepository.authedPost；仅已登录时上报；失败静默。
     */
    private suspend fun reportAiLocal(result: String, totalTurns: Int) {
        try {
            if (authRepository.getAccessTokenValue() == null) return

            val mySpec = myTeamSpecJson
            val enemySpec = enemyTeamSpecJson
            if (mySpec.isNullOrBlank() || enemySpec.isNullOrBlank()) {
                Log.w("LoyShowdown", "[BattleViewModel.reportAiLocal] TeamSpec 快照缺失，跳过上报（不降级伪造）")
                return
            }

            // 内容哈希幂等键（对齐参考端：对落库快照字符串拼接做 md5 前 16 位）
            val playerId = authRepository.localSession()?.player?.id ?: ""
            val nowMs = System.currentTimeMillis()
            val uid = "local_${playerId}_${nowMs}_${md5Hex16("$mySpec|$enemySpec|$result|$totalTurns")}"

            val body = com.google.gson.JsonObject().apply {
                addProperty("battle_uid", uid)
                addProperty("result", result)
                addProperty("total_turns", totalTurns)
                addProperty("ai_difficulty", gradeToAiDifficulty(_uiState.value.aiGrade))
                // ADR-054（用户 2026-09-21 拍板）：计分口径透传 ——
                // fallback = 人人匹配降级为 AI（对局真实）→ 计分（Glicko/胜负/洛奕币）；
                // explicit = 主动选择 AI 对战 → 不计分（服务端按 casual 落历史，不改动上述三项）。
                addProperty("ai_source", _uiState.value.aiSource ?: "explicit")
                addProperty("player_team_spec_json", mySpec)
                addProperty("opponent_team_spec_json", enemySpec)
                addProperty("pack_family_id", ServerConfig.PACK_FAMILY_ID)
                addProperty("pack_version", ServerConfig.PACK_VERSION)
            }
            Log.i("LoyShowdown", "[BattleViewModel.reportAiLocal] battle_uid=$uid")
            val respJson = withContext(Dispatchers.IO) {
                authRepository.authedPost("${ServerConfig.BASE_URL}/match/report-ai-local", body.toString())
            }
            Log.i("LoyShowdown", "[BattleViewModel.reportAiLocal] 上报成功")
            // 对局奖励轻提示（2026-08-25：胜 +15 / 败或平 +5，每日上限 60）：
            // 服务端在落库事务内发放并回传 coin_reward.awarded，>0 时弹「洛奕币 +N」。
            try {
                val awarded = (respJson.get("coin_reward") as? com.google.gson.JsonObject)
                    ?.get("awarded")?.takeIf { !it.isJsonNull }?.asInt ?: 0
                if (awarded > 0) CoinTip.earn(application, awarded)
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[BattleViewModel.reportAiLocal] 奖励解析失败: ${e.message}")
            }
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[BattleViewModel.reportAiLocal] 上报失败: ${e.message}")
        }
    }

    /** MD5 前 16 位 hex（对齐参考端 battle_uid_generator：md5 取前 16 位）。 */
    private fun md5Hex16(input: String): String {
        val digest = MessageDigest.getInstance("MD5").digest(input.toByteArray(Charsets.UTF_8))
        val sb = StringBuilder()
        for (i in 0 until 8) { // 前 8 字节 → 16 hex
            val b = digest[i].toInt() and 0xFF
            sb.append(Character.forDigit(b shr 4 and 0xF, 16)).append(Character.forDigit(b and 0xF, 16))
        }
        return sb.toString()
    }

    /**
     * ADR-113：选秀对局结果上报（POST /match/report-draft，fire-and-forget 静默）。
     *
     * 实际实现效果：
     * - **battle_uid** = `draft_{playerId}_{nowMs}_{md5前16}`（服务端契约要求 `draft_` 前缀），
     *   哈希输入与 [reportAiLocal] 同构（双方 TeamSpec 快照 + result + turns）；
     * - **draftToken 一次性**：上报无论成败均不重试（400 重放/校验失败静默丢弃，
     *   F9 错误上限语义的天然满足——单次调用即放弃）；
     * - **奖励**：响应 coin_reward.awarded > 0 弹「洛奕币 +N」（胜 8/负 2，服务端事务内发放）；
     * - spec JSON 为可选字段（构建失败 null 不伪造，L1-019）；未登录静默跳过。
     */
    private suspend fun reportDraftMatch(result: String, totalTurns: Int, meta: DraftMeta) {
        try {
            val token = authRepository.getAccessTokenValue() ?: return
            val playerId = authRepository.localSession()?.player?.id ?: ""
            val nowMs = System.currentTimeMillis()
            val uid = "draft_${playerId}_${nowMs}_" +
                md5Hex16("${myTeamSpecJson}|${enemyTeamSpecJson}|$result|$totalTurns")
            val body = DraftReportRequest(
                battleUid = uid,
                draftToken = meta.draftToken,
                coreId = meta.coreId,
                result = result,
                totalTurns = totalTurns,
                playerTeamSpecJson = myTeamSpecJson,
                opponentTeamSpecJson = enemyTeamSpecJson,
            )
            Log.i("LoyShowdown", "[BattleViewModel.reportDraftMatch] battle_uid=$uid, coreId=${meta.coreId}")
            val resp = withContext(Dispatchers.IO) {
                draftApi.reportDraftMatch(body, "Bearer $token")
            }
            if (!resp.isSuccessful) {
                // draftToken 一次性：400（重放/已消费）不重试，静默记日志即弃。
                Log.w("LoyShowdown", "[BattleViewModel.reportDraftMatch] 上报失败 code=${resp.code()}")
                return
            }
            Log.i("LoyShowdown", "[BattleViewModel.reportDraftMatch] 上报成功")
            try {
                val awarded = resp.body()?.coinReward?.awarded ?: 0
                if (awarded > 0) CoinTip.earn(application, awarded)
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[BattleViewModel.reportDraftMatch] 奖励解析失败: ${e.message}")
            }
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[BattleViewModel.reportDraftMatch] 上报异常: ${e.message}")
        }
    }

    /**
     * 将 Rust battle-core 的全量日志（FFI 层 battle_log 为跨回合累计增量，见
     * core/ffi/src/lib.rs step()）按回合标题切分为 List<List<String>>：
     * 第 i 个元素 = 第 i+1 回合的事件文本列表（对齐 Flutter battleTurns 的简化文本版）。
     *
     * 切分规则（实际实现效果）：
     * - 回合边界 = battle_engine.execute_pre_action 每回合首行日志「═══ 行动回合 N | 自然回合 M ═══」
     * - 纯阶段分隔行（═══ 2.x xxx ═══ 等）与空行丢弃，仅保留业务事件文本
     *
     * [TODO-回放] Rust 侧提供结构化 per-turn 事件流（kind+payload）后升级为事件对象落库。
     */
    private fun splitLogByTurns(log: List<String>): List<List<String>> {
        val turns = ArrayList<List<String>>()
        var current: MutableList<String>? = null
        for (line in log) {
            val trimmed = line.trim()
            if (trimmed.startsWith("═══ 行动回合")) {
                current = ArrayList()
                turns.add(current)
                continue
            }
            // 回合头出现前的日志（理论不存在）与纯分隔行直接丢弃
            if (current == null || trimmed.isEmpty() || trimmed.startsWith("═══")) continue
            current.add(trimmed)
        }
        return turns
    }

    // ── 快照组装已下沉 core/data BattleTeamSpecBuilder（P1-14 · L1-003/L2-004：
    //    业务逻辑脱离 UI 可测；VM 仅消费其 OpeningSnapshots 产物） ──

    /** 精灵是否至少有一个可学攻击技能（避免快照全是状态技）。 */
    private fun PetForm.skillsAvailable(): Boolean = true

    // ── 结果解析（Rust JSON → UiState 模型） ───────────────────────

    /**
     * 解析顶层 pending_switch（Rust state_to_json 新增字段，2026-08-23 契约同步）：
     * `{"side_idx":0,"alive_indices":[1,2],"is_faint":true,"choice":null}`。
     * - choice=null（或缺失）表示暂停中等待玩家选择（弹窗）；
     * - 字段整体缺失（Rust .so 尚未重建）返回 null 容错，不影响对局主流程。
     */
    private fun parsePendingSwitch(json: JSONObject): PendingSwitchUi? {
        val obj = json.optJSONObject("pending_switch") ?: return null
        // choice != null 表示该暂停已被处理（玩家已选/引擎自决），不再弹窗
        if (!obj.isNull("choice")) return null
        val alive = obj.optJSONArray("alive_indices")?.let { arr ->
            (0 until arr.length()).map { arr.optInt(it) }
        } ?: emptyList()
        return PendingSwitchUi(
            sideIdx = obj.optInt("side_idx", 0),
            aliveIndices = alive,
            isFaint = obj.optBoolean("is_faint", false),
        )
    }

    /**
     * 解析顶层 pending_evolution_direction（Rust state_to_json 新增字段）：
     * `{"side_idx":0,"pet_id":"xx","directions":["形态A","形态B"],"choice":null}`。
     * choice=null 表示暂停等待玩家选择；directions 缺失时为空列表（UI 用 pet_name+下标兜底）。
     */
    private fun parsePendingEvolution(json: JSONObject): PendingEvolutionUi? {
        val obj = json.optJSONObject("pending_evolution_direction") ?: return null
        if (!obj.isNull("choice")) return null
        val directions = obj.optJSONArray("directions")?.let { arr ->
            (0 until arr.length()).map { arr.optString(it) }
        } ?: emptyList()
        return PendingEvolutionUi(
            sideIdx = obj.optInt("side_idx", 0),
            petId = obj.optString("pet_id"),
            directions = directions,
        )
    }

    /**
     * OP1-10/11：切出「本回合新增」结构化事件（events 为 Rust 跨回合累计数组，
     * 用 [lastSeenEventsCount] 游标切片；**不推进游标** —— 游标归 [captureStructuredTurn] 所有，
     * 调用方须在调用 capture 之前取走切片）。
     */
    private fun sliceNewEvents(resultJson: JSONObject): JSONArray {
        val events = resultJson.optJSONArray("events") ?: return JSONArray()
        val total = events.length()
        val start = lastSeenEventsCount.coerceAtMost(total)
        if (start >= total) return JSONArray()
        val delta = JSONArray()
        for (i in start until total) delta.put(events.get(i))
        return delta
    }

    /** 状态类型 → 中文（横幅文本用；与参考端枚举映射同口径）。 */
    private val statusZh = mapOf(
        "poison" to "中毒", "burn" to "灼烧", "freeze" to "冻结",
        "parasite" to "寄生", "stun" to "眩晕", "paralysis" to "麻痹",
    )

    /**
     * OP1-10/11：本回合结构化事件 → 横幅展示行（VM 侧组装文本，UI 仅渲染）。
     * 归属方追踪：携带 player_id 的事件直接判侧并记录 pet_id→side；
     * damage 无 player_id，依「同一攻击序列中前一条 skill_used 的 pet_id == attacker_id」回溯判侧。
     * 横幅路径跳过 phase_start（瞬时提示不渲染阶段标题，参考端口径）。
     */
    private fun buildTurnEventUis(events: JSONArray): List<TurnEventUi> {
        if (events.length() == 0) return emptyList()
        val rows = ArrayList<TurnEventUi>(events.length())
        appendEventRows(events, rows, HashMap(), includePhaseHeader = false)
        return rows
    }

    /**
     * 完整战报（2026-10-30 回合动态分阶段呈现）：逐回合 [turnStructured] → 回合组列表。
     * petSide 归属映射跨回合共享（damage 判侧依赖前文 player_id 事件）；
     * phase_start 渲染为阶段头行（isPhaseHeader，UI 分组小标题）——引擎 1.5/1.7/1.9/
     * 2.1/2.3/2.4/2.5 各阶段边界事件由此完整呈现。
     */
    fun buildFullTurnLog(): List<TurnGroupUi> {
        if (turnStructured.isEmpty()) return emptyList()
        val groups = ArrayList<TurnGroupUi>(turnStructured.size)
        val petSide = HashMap<String, Int>()
        for (turn in turnStructured.keys.sorted()) {
            val acc = turnStructured[turn] ?: continue
            val events = try { JSONArray(acc.eventsJson) } catch (_: Throwable) { continue }
            val rows = ArrayList<TurnEventUi>(events.length())
            appendEventRows(events, rows, petSide, includePhaseHeader = true)
            groups.add(TurnGroupUi(turn = turn, rows = rows))
        }
        return groups
    }

    /**
     * 事件 → 展示行共享循环体（横幅与完整战报两条路径单源，2026-10-30 提取防分叉）。
     * [petSide] 由调用方持有（横幅每回合新建 / 完整战报跨回合共享）；
     * [includePhaseHeader] = true 时 phase_start 生成阶段头行，false 时跳过（横幅节奏）。
     */
    private fun appendEventRows(
        events: JSONArray,
        rows: MutableList<TurnEventUi>,
        petSide: MutableMap<String, Int>,
        includePhaseHeader: Boolean,
    ) {
        fun sideLabel(side: Int?) = when (side) {
            0 -> "我方" ; 1 -> "对方" ; else -> ""
        }
        for (i in 0 until events.length()) {
            val e = events.optJSONObject(i) ?: continue
            val kind = e.optString("kind")
            if (kind == "phase_start") {
                if (includePhaseHeader) {
                    val label = e.optString("phase_label").ifBlank { e.optString("phase_code") }
                    rows.add(TurnEventUi(kind = kind, side = null, text = label, isPhaseHeader = true))
                }
                continue
            }
            val playerId = if (e.has("player_id") && !e.isNull("player_id")) e.optInt("player_id") else null
            val petId = e.optString("pet_id").ifBlank { null }
            if (playerId != null) petId?.let { petSide[it] = playerId }
            // damage 判侧：attacker_id 回溯最近 player_id 事件
            val side: Int? = playerId
                ?: e.optString("attacker_id").ifBlank { null }?.let { petSide[it] }
            // 依归属方判受击方（damage 飘字定位用，此处仅文本展示）
            val text = when (kind) {
                "damage" -> buildString {
                    val skillName = e.optString("skill_name")
                    append(sideLabel(side).ifBlank { "" })
                    if (skillName.isNotBlank()) append("[$skillName] ")
                    append("造成 ${e.optInt("damage", 0)} 伤害")
                    if (e.optBoolean("crit")) append("（暴击！）")
                    val hits = e.optInt("hit_count", 1)
                    if (hits > 1) append("（连击x$hits）")
                }
                "faint" -> "${sideLabel(playerId ?: side)}精灵倒下了".trim()
                "revive" -> "精灵复活（HP ${e.optInt("hp_after", 0)}）"
                "switch" -> "${sideLabel(playerId)}换上了新精灵".trim()
                "resonance" -> "${sideLabel(playerId)}发动共鸣魔法（${resonanceTypeLabel(e.optString("resonance_type"))}）".trim()
                "leader_transform" -> "${sideLabel(playerId)}精灵首领化！".trim()
                "form_transform" -> "${sideLabel(playerId)}精灵形态转化".trim()
                "status_applied" ->
                    "精灵获得 ${statusZh[e.optString("status_type")] ?: e.optString("status_type")}×${e.optInt("stacks", 1)}"
                "status_tick" ->
                    "${statusZh[e.optString("status_type")] ?: e.optString("status_type")} 造成 ${e.optInt("damage", 0)} 伤害"
                "status_cleared" -> "精灵异常状态解除"
                "weather_changed" -> "天气：${e.optString("weather")}（${e.optInt("turns", 0)} 回合）"
                "mark_applied" -> "获得印记 ${e.optString("mark_type")}×${e.optInt("stacks", 1)}"
                "mark_consumed" -> "消耗印记 ${e.optString("mark_type")}×${e.optInt("stacks", 1)}"
                "stat_stage_changed" -> {
                    val delta = e.optInt("delta", 0)
                    "精灵 ${e.optString("stat_name")} ${if (delta >= 0) "+" else ""}$delta"
                }
                "trait_triggered" -> "特性「${e.optString("trait_name")}」触发"
                "skill_used" -> "${sideLabel(playerId)}使用「${e.optString("skill_name")}」".trim()
                else -> kind
            }
            rows.add(TurnEventUi(kind = kind, side = side, text = text))
        }
    }

    /**
     * RM-UI-006：组装动效输入（本回合事件展平 + 判侧单点）。
     *
     * 判侧走 `buildSideOfPet`（与 Web 同口径单点）：阵容快照登记两套 id 口径
     * （instance_id + `名字_槽位`），本地局 player_id 是 0/1（Int）→ 字符串键
     * "0"=我方 / "1"=对方；同名同槽跨侧冲突判不出 ⇒ 该条不出动作（不猜）。
     * 快照取**结算后**的新快照（换人后新宠已在列表中，`名字_槽位` 槽位与新事件对齐）。
     */
    private fun buildMotionInput(events: JSONArray, snapshot: BattleSnapshot): BattleMotionInput {
        val motionEvents = ArrayList<MotionEventInput>(events.length())
        for (i in 0 until events.length()) {
            val e = events.optJSONObject(i) ?: continue
            val fields = HashMap<String, Any?>(e.length() + 1)
            for (k in e.keys()) fields[k] = e.opt(k)
            motionEvents.add(MotionEventInput(kind = e.optString("kind"), fields = fields))
        }
        val sideOf = buildSideOfPet(
            myPets = snapshot.my?.pets.orEmpty().map { SidePetLike(id = it.instanceId.toString(), name = it.name) },
            oppPets = snapshot.enemy?.pets.orEmpty().map { SidePetLike(id = it.instanceId.toString(), name = it.name) },
            playerSides = mapOf("0" to MotionSide.MY, "1" to MotionSide.OPP),
        )
        return BattleMotionInput(events = motionEvents, sideOfPet = sideOf)
    }

    /**
     * OP1-12：技能长按详情（按名查种子库 skills 表；选择技能附明暗分支描述）。
     * UniFFI/DB 查询放 IO 线程（L2-017 非阻塞）。
     */
    suspend fun skillDetailByName(name: String): SkillDetailUi? = withContext(Dispatchers.IO) {
        val skill = runCatching { petRepository.findSkillByName(name) }.getOrNull() ?: return@withContext null
        // 明暗分支描述（非选择技能/查询失败 → 空列表，UI 不渲染分支区）
        val choices = runCatching { choiceSkillDescriptions(name) }.getOrDefault(emptyList())
        SkillDetailUi(
            name = skill.name,
            type = skill.type,
            category = skill.category,
            power = skill.power,
            cost = skill.cost,
            description = skill.description,
            choiceDescriptions = choices,
        )
    }

    /** 解析回合/状态 JSON。 */
    private fun parseSnapshot(json: JSONObject): BattleSnapshot {
        val sides = ArrayList<SideUi>(2)
        val sidesArr = json.optJSONArray("sides") ?: JSONArray()
        for (i in 0 until sidesArr.length()) {
            val sideJson = sidesArr.getJSONObject(i)
            val pets = ArrayList<BattlePetUi>()
            val petsArr = sideJson.optJSONArray("pets") ?: JSONArray()
            for (j in 0 until petsArr.length()) {
                val p = petsArr.getJSONObject(j)
                val skills = ArrayList<SkillUi>()
                val skillsArr = p.optJSONArray("skills") ?: JSONArray()
                for (k in 0 until skillsArr.length()) {
                    val sk = skillsArr.getJSONObject(k)
                    skills.add(
                        SkillUi(
                            label = sk.getString("name"),
                            power = sk.getInt("power"),
                            type = sk.optString("type", "normal"),
                            category = sk.optString("category", "physical"),
                            energyCost = sk.optInt("energy_cost", 0),
                            // ADR-294：可负担性按有效能耗（旧引擎缺 effective_cost → 回退基础值）
                            effectiveCost = sk.optInt("effective_cost", sk.optInt("energy_cost", 0)),
                            usable = sk.optBoolean("usable", true),
                            morphFrom = if (sk.has("morph_from") && !sk.isNull("morph_from")) {
                                sk.optString("morph_from").takeIf { it.isNotBlank() }
                            } else {
                                null
                            },
                            isChoiceSkill = sk.optBoolean("is_choice_skill", false),
                            // ADR-371：明/暗分支描述随快照下发（含特性授予文案，如长久
                            // 保存制法的聚能暗分支偷能——按名 FFI 查询拿不到授予文案）
                            choiceLightDescription = if (sk.has("light_description") && !sk.isNull("light_description")) {
                                sk.optString("light_description").takeIf { it.isNotBlank() }
                            } else {
                                null
                            },
                            choiceDarkDescription = if (sk.has("dark_description") && !sk.isNull("dark_description")) {
                                sk.optString("dark_description").takeIf { it.isNotBlank() }
                            } else {
                                null
                            },
                        )
                    )
                }
                // 解析状态效果
                val statusEffects = p.optJSONArray("status_effects")?.let { arr ->
                    (0 until arr.length()).map { idx ->
                        val se = arr.getJSONObject(idx)
                        StatusEffectUi(
                            statusType = se.getString("status_type"),
                            stacks = se.getInt("stacks"),
                        )
                    }
                } ?: emptyList()
                // 解析增益减益
                val statBuffs = p.optJSONArray("stat_buffs")?.let { arr ->
                    (0 until arr.length()).map { idx ->
                        val sb = arr.getJSONObject(idx)
                        StatBuffUi(
                            label = sb.getString("label"),
                            stacks = sb.getInt("stacks"),
                            kind = sb.getString("kind"),
                            display = sb.optString("display").takeIf { it.isNotEmpty() },
                        )
                    }
                } ?: emptyList()
                // 解析六维（Rust pet.stats）
                val stats = p.optJSONObject("stats")?.let { s ->
                    PetStatsUi(
                        hp = s.optInt("hp"),
                        attack = s.optInt("attack"),
                        magicAttack = s.optInt("magic_attack"),
                        defense = s.optInt("defense"),
                        magicDefense = s.optInt("magic_defense"),
                        speed = s.optInt("speed"),
                    )
                }
                // 实战六维（ADR-294 AD-8；含特性条件加成 + buff，旧引擎缺省 null）
                val statsEffective = p.optJSONObject("stats_effective")?.let { s ->
                    PetStatsUi(
                        hp = s.optInt("hp"),
                        attack = s.optInt("attack"),
                        magicAttack = s.optInt("magic_attack"),
                        defense = s.optInt("defense"),
                        magicDefense = s.optInt("magic_defense"),
                        speed = s.optInt("speed"),
                    )
                }
                // 解析特性增益（特性名 → 层数）
                val traitBuffs = p.optJSONObject("trait_buffs")?.let { tb ->
                    buildMap {
                        tb.keys().forEach { k -> put(k, tb.optInt(k)) }
                    }
                } ?: emptyMap()
                // 解析特性增益展示文本（特性名 → 「物攻+100%」；缺省键走原始写法）
                val traitBuffLabels = p.optJSONObject("trait_buff_labels")?.let { tl ->
                    buildMap {
                        tl.keys().forEach { k -> put(k, tl.optString(k)) }
                    }
                } ?: emptyMap()
                pets.add(
                    BattlePetUi(
                        instanceId = p.getInt("instance_id"),
                        name = p.getString("name"),
                        types = p.optJSONArray("types")?.let { arr ->
                            (0 until arr.length()).map { arr.getString(it) }
                        } ?: emptyList(),
                        hp = p.getInt("hp"),
                        maxHp = p.getInt("max_hp"),
                        energy = p.getInt("energy"),
                        energyCap = p.getInt("energy_cap"),
                        fainted = p.optBoolean("fainted", false),
                        skills = skills,
                        statusEffects = statusEffects,
                        statBuffs = statBuffs,
                        traitBuffLabels = traitBuffLabels,
                        traitName = p.optString("trait_name").takeIf { it.isNotBlank() && it != "null" },
                        level = p.optInt("level", 60),
                        stats = stats,
                        statsEffective = statsEffective,
                        traitBuffs = traitBuffs,
                        moeStacks = p.optInt("moe_stacks", 0),
                        priorityDelta = p.optInt("priority_delta", 0),
                        bloodlineType = p.optString("bloodline_type").takeIf { it.isNotBlank() && it != "null" },
                        bloodlineElement = p.optString("bloodline_element").takeIf { it.isNotBlank() && it != "null" },
                    )
                )
            }
            sides.add(
                SideUi(
                    playerName = sideJson.optString("player_name", "队伍"),
                    lives = sideJson.getInt("lives"),
                    currentIdx = sideJson.getInt("current_idx"),
                    pets = pets,
                    resonanceUsesLeft = sideJson.optInt("resonance_uses_left", 0),
                    resonanceCooldown = sideJson.optInt("resonance_cooldown", 0),
                    resonanceMagicName = sideJson.optString("resonance_magic_name")
                        .takeIf { it.isNotBlank() && it != "null" },
                )
            )
        }
        val winner = if (json.isNull("winner")) null else json.optInt("winner")
        val log = json.optJSONArray("log")?.let { arr ->
            (0 until arr.length()).map { arr.getString(it) }
        } ?: emptyList()
        return BattleSnapshot(
            turn = json.getInt("turn"),
            sides = sides,
            winner = winner,
            log = log,
            finished = json.optBoolean("finished", false),
            weather = json.optString("weather", null)?.takeIf { it != "null" && it.isNotEmpty() },
            weatherTurns = json.optInt("weather_turns", 0),
            pendingSwitch = parsePendingSwitch(json),
            pendingEvolution = parsePendingEvolution(json),
            homeSideIdx = if (json.isNull("home_side_idx")) null else json.optInt("home_side_idx", -1).takeIf { it >= 0 },
            pauseAfterResonance = json.optBoolean("pause_after_resonance", false),
        )
    }
}