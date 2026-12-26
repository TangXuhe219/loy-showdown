package com.loyshowdown.feature.battleui

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.api.OnlineMatchApi
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TypeChartAnalyzer
import com.loyshowdown.core.data.model.online.LegalSkillChoice
import com.loyshowdown.core.data.model.online.OnlineBattleEvent
import com.loyshowdown.core.data.model.online.OnlineBattleState
import com.loyshowdown.core.data.model.online.OnlinePetRuntime
import com.loyshowdown.core.data.model.online.OnlineServerMessage
import com.loyshowdown.core.data.model.online.OnlineSideRuntime
import com.loyshowdown.feature.battleui.motion.BattleMotionInput
import com.loyshowdown.feature.battleui.motion.MotionEventInput
import com.loyshowdown.feature.battleui.motion.MotionSide
import com.loyshowdown.feature.battleui.motion.SidePetLike
import com.loyshowdown.feature.battleui.motion.buildSideOfPet
import com.loyshowdown.core.data.model.online.OnlineSkillRuntime
import com.loyshowdown.core.data.model.online.OnlineTeamSpecBuilder
import com.loyshowdown.core.data.model.online.PetPreview
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.BattleHistoryRepository
import com.loyshowdown.core.data.repository.BattleUploadRepository
import com.loyshowdown.core.data.repository.MatchReportQueueRepository
import com.google.gson.JsonObject
import com.loyshowdown.core.data.analytics.TrackEvents
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.ui.components.battle.BattleStatBuffUi
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.core.data.repository.StructuredTurn
import com.loyshowdown.core.data.repository.TeamRepository
import com.loyshowdown.core.data.BattleFlowState
import com.loyshowdown.feature.battleui.contract.OnlineBattleWsClientContract
import dagger.hilt.android.lifecycle.HiltViewModel
import java.time.Instant
import java.util.UUID
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import uniffi.loy_showdown_ffi.getFullTypeChart

/**
 * 联机对战会话 ViewModel —— 服务端权威镜像的瘦客户端会话状态机。
 *
 * 对齐 Flutter `battle_session_provider.dart`（状态机）：
 * `Idle → Matchmaking（入队+长轮询）→ WaitingForOpponent（首发确认）→ InBattle
 *  → Ended / Error`；断线 → `Reconnecting（30s 宽限）→ InBattle / Error`。
 *
 * 三种入口复用同一会话：
 * - [enterMatchmaking]：66 单打在线匹配（入队 → 长轮询 → 配对 → WS）；
 * - [attachRoom]：自建房间 / 神秘人挑战接受（已配对，直接 WS 绑定）；
 * - 本地 AI 回退：长轮询收 `ai_fallback` → 回调 [onAiFallback]，由宿主转本地链路。
 *
 * 对战数据全部来自服务端（`evt_*` 全量状态），客户端只渲染 + 提交行动（L1-003）。
 * 对局结束：本地落库（BattleHistoryRepository）+ POST /match/report 入持久化队列
 * （OP1-17，MatchReportQueueRepository：零信任仅 room_id、30s→6h 退避 ×10、401 中断）。
 *
 * ✅ 符合 L1-001~003（UI/数据解耦）、L1-005（状态收敛 VM）、L2-017（suspend 非阻塞）
 */
@HiltViewModel
class OnlineBattleViewModel @Inject constructor(
    private val onlineMatchApi: OnlineMatchApi,
    private val wsClient: OnlineBattleWsClientContract,
    private val teamSpecBuilder: OnlineTeamSpecBuilder,
    private val authRepository: AuthRepository,
    private val battleHistoryRepository: BattleHistoryRepository,
    private val battleUploadRepository: BattleUploadRepository,
    private val matchReportQueueRepository: MatchReportQueueRepository,
    private val teamRepository: TeamRepository,
    private val petRepository: PetRepository,
    private val socialRepository: SocialRepository,
    private val battleFlowState: BattleFlowState,
    /** 3v3 选秀征召交接（2026-10-15）：roomId 直连局的我方 3 只终配置（首发确认卡数据源）。 */
    private val pendingLiveDraftStore: PendingLiveDraftStore,
    /** ADR-048 F-4：运营埋点（`battle_end` 为北极星核心动作 B）。 */
    private val eventTrackRepository: EventTrackRepository,
) : ViewModel() {

    /**
     * 在线结算结果 → 取值域 win|loss|unknown（ADR-252：游戏无平局）。
     * winnerId 为空 = **未判定**（对局取消/异常），不是第三种结果，不进统计池。
     */
    private fun onlineResultLabel(r: OnlineBattleResult): String = when {
        r.winnerId.isEmpty() -> "unknown"
        r.winnerId == r.myPlayerId -> "win"
        else -> "loss"
    }

    /** 会话阶段（对齐 battle_session_state.dart 状态图）。 */
    enum class Phase {
        IDLE,             // 未开始
        MATCHMAKING,      // 已入队，长轮询等待配对
        READY,            // 已配对，首发确认（等待双方确认）
        BATTLING,         // 对战中（选技能/换人）
        RECONNECTING,     // 断线重连中（30s 宽限倒计时）
        ENDED,            // 对局结束（展示结果）
        AI_FALLBACK,      // 匹配超时回退本地 AI（宿主转本地链路）
        ERROR,            // 会话错误（可恢复：清除后回 IDLE）
    }

    // ── 战场 UI 模型（独立于本地 AI 对战，服务端全量状态投影） ──

    data class OnlineSkillUi(
        val id: String,
        val label: String,
        val power: Int,
        val type: String,
        val category: String,
        val energyCost: Int,
        /** 本回合是否可负担（ADR-294：引擎 usable；缺省 true = 旧服务端） */
        val usable: Boolean = true,
        /** 本回合槽位变形来源（复写/取念/借用；null = 未变形） */
        val morphFrom: String? = null,
    )

    data class OnlinePetUi(
        val instanceId: Int,
        val name: String,
        val types: List<String>,
        val hp: Int,
        val maxHp: Int,
        val energy: Int,
        val energyCap: Int,
        val fainted: Boolean,
        val skills: List<OnlineSkillUi>,
        val statusEffects: List<Pair<String, Int>> = emptyList(),
        /**
         * 增益减益（label / stacks / kind + 展示文本，对齐 BattlePetInfoCard.statBuffs 参数；
         * 展示文本为「物攻+100%」等规范写法，缺省 null → UI 回退「label×stacks」）。
         */
        val statBuffs: List<BattleStatBuffUi> = emptyList(),
        /** 特性增益（特性名 → 层数；2026-09-21 补 trait_buffs 下发后可展示）。 */
        val traitBuffs: Map<String, Int> = emptyMap(),
        /** 特性增益展示文本（特性名 → 「物攻+100%」；缺省空 → 回退「名称×层数」）。 */
        val traitBuffLabels: Map<String, String> = emptyMap(),
    )

    data class OnlineSideUi(
        val playerName: String,
        val lives: Int,
        val currentIdx: Int,
        val pets: List<OnlinePetUi>,
        val resonanceUsesLeft: Int = 0,
        val resonanceCooldown: Int = 0,
    )

    /** 强制换人暂停（evt_await_switch；alivePetIds 已映射为我方精灵索引）。 */
    data class OnlinePendingSwitchUi(
        val aliveIndices: List<Int>,
        val source: String,
    )

    /** 分支进化暂停（evt_await_evolution_direction）。 */
    data class OnlinePendingEvolutionUi(
        val petId: String,
        val directions: List<String>,
    )

    /** 全量战场快照。 */
    data class OnlineBattleSnapshot(
        val turn: Int,
        val sides: List<OnlineSideUi>,
        val weather: String,
        val weatherTurns: Int,
        val log: List<String>,
        val awaitingAction: Boolean,
        val legalSkillChoices: List<LegalSkillChoice>,
        val pendingSwitch: OnlinePendingSwitchUi? = null,
        val pendingEvolution: OnlinePendingEvolutionUi? = null,
    ) {
        val my: OnlineSideUi? get() = sides.firstOrNull()
        val enemy: OnlineSideUi? get() = sides.getOrNull(1)
    }

    /** 对局结果（结算页 + 落库）。 */
    data class OnlineBattleResult(
        val winnerId: String,
        val reason: String,
        val totalTurns: Int,
        val myPlayerId: String,
        val myTeamName: String,
        val enemyName: String,
        val matchType: String,     // pvp_human / pvp_room
        val roomId: String,
        /**
         * 落库记录 ID（服务端战报 record_id 回填；本地落库时为空串 → 自动生成 online_UUID）。
         * 2026-08-31（F1 对局点评接线补齐）：BattleRecord.id 消费，服务端点评用 recordId 关联战报。
         */
        val recordId: String = "",
    ) {
        val myResult: String
            get() = when (winnerId) {
                // ADR-252：空/未定 = 未判定（历史值 `draw` 一并折叠），不是平局。
                "", "draw", "unknown" -> "unknown"
                myPlayerId -> "win"
                else -> "loss"
            }
        val resultLabel: String
            get() = when (myResult) {
                "win" -> "胜利"
                "loss" -> "失败"
                else -> "未判定"
            }
    }

    /** 首发确认页宠物（ReadyPage 网格数据，服务端仅要求 id，展示用名称/属性/详情）。 */
    data class ReadyPetUi(
        val petFormId: String,
        val name: String,
        val types: List<String>,
        /** 形态显示名（PetForm.formName；空串 = 默认形态 → UI 不渲染形态行，CORR-RECOG-003）。 */
        val formName: String? = null,
        val fainted: Boolean = false,
        // ── OP1-2（2026-09-03）：首发详情卡（六维/性格/特性/携带技能/克制六桶），
        //    对齐 Flutter ReadyPage 中央详情卡；六维 = PetForm 种族值原样直显（参考端 PetSpec 口径，
        //    不在此页做 IV/性格数值展开）。 ──
        val hp: Int = 0,
        val attack: Int = 0,
        val magicAttack: Int = 0,
        val defense: Int = 0,
        val magicDefense: Int = 0,
        val speed: Int = 0,
        /** 性格中文全名（如「固执 物攻+ 魔攻-」），UI 解析 +/- 显示箭头与尾标。 */
        val nature: String? = null,
        /** 血脉名（中文；null/「无血脉」不渲染血脉徽章）。 */
        val bloodline: String? = null,
        /** 特性名（种族特性；null 时详情卡隐藏特性区）。 */
        val traitName: String? = null,
        /** 携带技能（TeamSlot 已配 4 槽技能；含 0 哨兵空位跳过）。 */
        val skills: List<ReadySkillUi> = emptyList(),
        /** 弱点/抵抗六桶（对齐 WeaknessSection；chart 装配期一次性计算）。 */
        val weakness: TypeChartAnalyzer.EffectivenessFull = TypeChartAnalyzer.EffectivenessFull(),
    )

    /** 详情卡技能展示模型（对应 SkillDisplayData：参考端由 PetSpec.skills 直转）。 */
    data class ReadySkillUi(
        val name: String,
        /** 属性英文枚举名（UI 用 TypeIcon + zhNames 映射中文）。 */
        val type: String,
        /** physical/magical/defense/status；UI 判 isAttack 显示威力格式。 */
        val category: String,
        val power: Int,
        /** 能耗（SkillSpec.cost；0=无能耗展示为「威力 ——」）。 */
        val cost: Int,
        val description: String = "",
    )

    // ── UI 状态 ──

    /** 共鸣魔法 kind 码（对齐参考端 armedResonance 三值；null = 未武装）。 */
    companion object {
        const val RESONANCE_EVOLUTION = "evolution"
        const val RESONANCE_WISH = "wish"
        const val RESONANCE_PHOTOSYNTHESIS_HEAL = "photosynthesisHeal"

        /** 共鸣魔法 kind → 中文名（横幅/背包行文案，与 Team.resonanceMagicItemId 注释一致）。 */
        val RESONANCE_KIND_ZH = mapOf(
            RESONANCE_PHOTOSYNTHESIS_HEAL to "光合治愈",
            RESONANCE_EVOLUTION to "进化之力",
            RESONANCE_WISH to "愿力强化",
        )

        /** 共鸣魔法 itemId → 中文名（对齐 OnlineTeamSpecBuilder 装载；null = 未携带）。 */
        private val resonanceMagicNames = mapOf(
            104001 to "光合治愈",
            104002 to "愿力强化",
            104007 to "进化之力",
        )

        /** itemId → kind 码（背包 sheet 装备过滤与 armed 设值）。 */
        private val resonanceMagicKindByItem = mapOf(
            104001 to RESONANCE_PHOTOSYNTHESIS_HEAL,
            104002 to RESONANCE_WISH,
            104007 to RESONANCE_EVOLUTION,
        )

        fun resonanceKindOfItemId(itemId: Int?): String? = itemId?.let { resonanceMagicKindByItem[it] }

        // ── 日志 / 轮询 / 重连常量（合并自原文件尾部重复 companion）──
        private const val TAG = "OnlineBattleVM"
        private const val POLL_INTERVAL_MS = 500L
        private const val RECONNECT_GRACE_SECS = 30
    }

    data class UiState(
        val phase: Phase = Phase.IDLE,
        val loading: Boolean = false,
        val errorMessage: String? = null,
        val roomId: String? = null,
        val playerId: String? = null,
        val matchType: String = "pvp_human",
        val myTeamName: String = "我的队伍",
        /** 我方玩家名（ReadyPage 顶栏玩家框；登录会话昵称兜底账号名）。 */
        val myPlayerName: String = "我",
        val readyPets: List<ReadyPetUi> = emptyList(),
        /** 我方装备共鸣魔法 kind（itemId 映射；null = 未携带/未知 → 背包 sheet 全列兜底）。 */
        val equippedResonanceKind: String? = null,
        val enemyName: String? = null,
        val enemyAvatarUrl: String? = null,
        val enemyTeam: List<PetPreview> = emptyList(),
        val enemyConfirmed: Boolean = false,
        val myConfirmed: Boolean = false,
        val snapshot: OnlineBattleSnapshot? = null,
        val result: OnlineBattleResult? = null,
        /** 动效输入（RM-UI-006：本回合事件 + 判侧单点，`BattleMotionPlayer` 消费）。 */
        val motionInput: BattleMotionInput? = null,
        val opponentDisconnected: Boolean = false,
        val opponentDisconnectedRemaining: Int = 0,
        /** 本局被点评阵容身份（对方精灵 ID 排序拼接；对局结束时由服务端权威状态计算，供点评提交）。 */
        val lastReviewedTeamIdentity: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /**
     * 本方断线重连宽限倒计时（独立 StateFlow：每秒更新只重组重连浮层，
     * 避免整页每秒重组——2026-08-31 性能优化，原为 UiState 字段）。
     */
    private val _reconnectRemaining = MutableStateFlow(0)
    val reconnectRemaining: StateFlow<Int> = _reconnectRemaining.asStateFlow()

    /** 本地 AI 回退回调（宿主在 AI 匹配链路中设置；回退时转本地对战页）。 */
    var onAiFallback: (() -> Unit)? = null

    /** 对局结束回调（宿主用于复位 Hub 状态等）。 */
    var onBattleEnded: ((OnlineBattleResult) -> Unit)? = null

    // 会话内部状态
    private var matchPollJob: Job? = null
    private var reconnectCountdownJob: Job? = null
    private var wsCollectJob: Job? = null
    private var battleLog: MutableList<String> = mutableListOf()
    private var currentTurn: Int = 0
    private var currentTeam: Team? = null
    private var myPlayerId: String = ""

    // ── ADR-027：在线对局逐回合数据采集（服务端下发 312 维特征 + 事件增量） ──
    /** 逐回合事件文本：[i] = 第 i+1 回合事件（服务端 events 为累计，客户端按长度切增量）。 */
    private val onlineTurnEvents = mutableListOf<MutableList<String>>()
    /** 逐回合特征：[0]=开局基线（turn 0），[n]=第 n 回合终态；空串=该回合无特征。 */
    private val onlineFeatures = mutableListOf<String>()
    /** 已消费的服务端累计事件数（计算每回合增量起点）。 */
    private var lastEventsCount = 0
    /** 己方侧索引（0/1）：服务端 state_features = [side0, side1]，按己方视角取值。 */
    private var onlineFeatureSide = 0

    // ── OP1-16（2026-09-03）：在线对局结构化落库（对齐 P1-10/P1-20 本地主链路 + Flutter
    //      battle_turns：每回合 eventsJson（平铺事件 JSON 数组）+ action0/1Json（事件反推）
    //      + stateSnapshot（312 特征））；与文本 turns 并存（文本作日志/上传 stats 兼容回退） ──
    /** 逐回合平铺事件 JSON（[i] = 第 i+1 回合：{kind, phase?, ...payload 字段}，BattleDetail 结构化渲染用）。 */
    private val onlineTurnEventJson = mutableListOf<String>()
    /** 逐回合我方动作 JSON（事件反推；参考端 extractActions → action0_json）。 */
    private val onlineTurnAction0 = mutableListOf<String?>()
    /** 逐回合对方动作 JSON（事件反推；参考端 extractActions → action1_json）。 */
    private val onlineTurnAction1 = mutableListOf<String?>()

    init {
        // 收集 WS 对战消息（连接建立后即开始，消息按当前会话处理）。
        wsCollectJob = viewModelScope.launch {
            wsClient.battleMessages.collect { msg -> handleServerMessage(msg) }
        }
        // 监听对战连接状态：断线 → Reconnecting；恢复 → 由 evt_reconnect 驱动回 BATTLING。
        viewModelScope.launch {
            wsClient.battleState.collect { state ->
                val cur = _uiState.value
                if (state == OnlineBattleWsClientContract.ConnectionState.DISCONNECTED &&
                    (cur.phase == Phase.BATTLING || cur.phase == Phase.RECONNECTING)
                ) {
                    onBattleDisconnected()
                }
            }
        }
    }

    // ════════════════════════════════════════════════════════════════
    // 入口
    // ════════════════════════════════════════════════════════════════

    /**
     * 统一入口（OnlineBattleScreen 单宿主页调用）：
     * - 带 roomId/playerId → 自建房间/挑战接受，直接 WS 绑定（attachRoom）；
     * - 仅 teamId → 66 单打在线匹配（enterMatchmaking）。
     *
     * @param teamId 出战队伍 ID（用于构建 TeamSpec 与本地记录队伍名）
     * @param roomId 非空 = 已配对（房间/挑战）；空 = 需入队匹配
     */
    fun startOnline(teamId: String?, roomId: String?, playerId: String?, matchType: String, enemyName: String?) {
        battleFlowState.setActive(true)
        viewModelScope.launch {
            var team: Team? = null
            if (teamId != null) {
                team = withContext(Dispatchers.IO) { teamRepository.loadTeam(teamId) }
            }
            if (teamId != null && team == null) {
                setError("队伍加载失败，请重新选择阵容")
                return@launch
            }
            val readyPets = team?.let { loadReadyPets(it) } ?: emptyList()
            // OP1-13：装备共鸣魔法 kind（背包 sheet 过滤/armed 展示；null 未携带 → 全列兜底）。
            val equippedKind = team?.resonanceMagicItemId?.let { resonanceKindOfItemId(it) }
            _uiState.value = _uiState.value.copy(
                readyPets = readyPets,
                equippedResonanceKind = equippedKind,
            )
            // OP1-1：首发页顶栏我方玩家名（会话昵称兜底账号名/“我”）。
            val myName = runCatching {
                authRepository.localSession()?.player?.nickname?.takeIf { it.isNotBlank() }
                    ?: authRepository.localSession()?.account?.username?.takeIf { it.isNotBlank() }
                    ?: "我"
            }.getOrNull() ?: "我"
            _uiState.value = _uiState.value.copy(myPlayerName = myName)
            if (roomId != null && playerId != null) {
                team?.let { currentTeam = it }
                // 3v3 选秀征召直连局（2026-10-15）：我方 3 只从征召交接桥取（首发确认
                // 卡数据源 + 队名）；非征召局（自建房等）走既有 team/readyPets 传入。
                val liveTeam = pendingLiveDraftStore.consume(roomId)
                if (liveTeam != null) {
                    currentTeam = liveTeam
                }
                val ready = if (readyPets.isNotEmpty()) {
                    readyPets
                } else {
                    liveTeam?.let { loadReadyPets(it) } ?: emptyList()
                }
                attachRoom(roomId, playerId, enemyName, matchType = matchType, readyPets = ready)
            } else {
                val t = team ?: run {
                    setError("请先选择一支出战阵容")
                    return@launch
                }
                enterMatchmaking(t)
            }
        }
    }

    /** 解析首发确认页宠物列表（TeamSlot → PetForm 名称/属性/详情）。 */
    private suspend fun loadReadyPets(team: Team): List<ReadyPetUi> = withContext(Dispatchers.IO) {
        // OP1-2：克制六桶一次性计算（chart = 18×18 关系矩阵，对齐 TypeChartViewModel 加载方式）。
        val chart = runCatching { TypeChartAnalyzer.parseChart(getFullTypeChart()) }.getOrNull()
        team.slots.mapNotNull { slot ->
            val formId = slot.petFormId ?: return@mapNotNull null
            val form = petRepository.getPetById(formId) ?: return@mapNotNull null
            val types = listOfNotNull(form.primaryType, form.secondaryType)
            // 携带技能（TeamSlot 技能槽 = Skill.id，0 哨兵空位跳过；缺查不到则跳过该项）。
            val readySkills = slot.skills
                .filter { it > 0 }
                .mapNotNull { sid -> petRepository.getSkillById(sid) }
                .map { s ->
                    ReadySkillUi(
                        name = s.name,
                        type = s.type,
                        category = s.category,
                        power = s.power,
                        cost = s.cost,
                        description = s.description,
                    )
                }
            ReadyPetUi(
                petFormId = form.id,
                name = form.petName,
                types = types,
                // 形态显示名（空串 = 默认形态 → null 不渲染形态行；CORR-RECOG-003）。
                formName = form.formName.takeIf { it.isNotBlank() },
                // ── OP1-2 详情（六维 = 种族值原样，参考端 PetSpec 口径） ──
                hp = form.hp,
                attack = form.attack,
                magicAttack = form.magicAttack,
                defense = form.defense,
                magicDefense = form.magicDefense,
                speed = form.speed,
                nature = slot.nature,
                bloodline = slot.bloodline?.takeIf { it.isNotBlank() && it != "无血脉" },
                traitName = form.traitName,
                skills = readySkills,
                weakness = chart?.let { TypeChartAnalyzer.effectivenessFull(it, types) }
                    ?: TypeChartAnalyzer.EffectivenessFull(),
            )
        }
    }

    /**
     * 66 单打在线匹配入口：入队 → 长轮询 → 配对后 WS 绑定 → 首发确认。
     *
     * @param allowAi 允许 AI 回退（66 单打恒 true）；@param aiOnly 纯 AI 不入在线队列
     */
    fun enterMatchmaking(team: Team, allowAi: Boolean = true, aiOnly: Boolean = false) {
        if (aiOnly) {
            onAiFallback?.invoke()
            return
        }
        val session = authRepository.localSession()
        val playerName = session?.player?.nickname?.takeIf { it.isNotBlank() }
            ?: session?.account?.username ?: "玩家"
        val accountId = session?.account?.id ?: ""
        val clientPlayerId = session?.player?.id?.takeIf { it.isNotBlank() } ?: accountId

        currentTeam = team
        _uiState.value = UiState(
            phase = Phase.MATCHMAKING,
            loading = true,
            matchType = "pvp_human",
            myTeamName = team.name.ifBlank { "我的队伍" },
        )
        viewModelScope.launch {
            try {
                val teamSpec = teamSpecBuilder.build(team)
                val body = JSONObject().apply {
                    put("player_name", playerName)
                    put("team", teamSpec)
                    put("pack_family_id", ServerConfig.PACK_FAMILY_ID)
                    put("allow_ai", allowAi)
                    put("ai_only", false)
                    if (clientPlayerId.isNotBlank()) put("client_player_id", clientPlayerId)
                }
                val token = authRepository.getAccessTokenValue() ?: throw IllegalStateException("未登录")
                val resp = onlineMatchApi.joinQueue(body.toString(), "Bearer $token")
                if (!resp.isSuccessful) {
                    throw IllegalStateException(httpError(resp.code(), resp.errorBody()?.string()))
                }
                val json = resp.body()?.let { JSONObject(it) } ?: throw IllegalStateException("空响应")
                when (json.optString("status")) {
                    "matched" -> onMatched(json)
                    "ai_fallback" -> onAiFallbackResult()
                    else -> startPollLoop()
                }
            } catch (e: Exception) {
                setError(e.message ?: "入队失败")
            }
        }
    }

    /** 自建房间 / 挑战接受入口：已配对，直接 WS 绑定（服务端补发 EvtOpponentJoined/EvtBattleStart）。 */
    fun attachRoom(
        roomId: String,
        playerId: String,
        enemyName: String? = null,
        enemyAvatarUrl: String? = null,
        matchType: String = "pvp_room",
        readyPets: List<ReadyPetUi> = emptyList(),
    ) {
        myPlayerId = playerId
        _uiState.value = UiState(
            phase = Phase.READY,
            roomId = roomId,
            playerId = playerId,
            matchType = matchType,
            myTeamName = currentTeam?.name?.ifBlank { "我的队伍" } ?: "我的队伍",
            readyPets = readyPets,
            enemyName = enemyName,
            enemyAvatarUrl = enemyAvatarUrl,
        )
        wsClient.connectBattle(roomId, playerId)
    }

    /** 取消匹配（离开队列 + 撤销挑战广播）。 */
    fun cancelMatchmaking() {
        matchPollJob?.cancel()
        val token = authRepository.getAccessTokenValue()
        if (token != null) {
            viewModelScope.launch {
                runCatching { onlineMatchApi.leaveQueue("Bearer $token") }
                reset()
            }
        } else {
            reset()
        }
    }

    fun reset() {
        matchPollJob?.cancel()
        reconnectCountdownJob?.cancel()
        wsClient.disconnectBattle()
        battleFlowState.setActive(false)
        currentTeam = null
        battleLog.clear()
        currentTurn = 0
        onlineTurnEvents.clear()
        onlineFeatures.clear()
        lastEventsCount = 0
        _uiState.value = UiState()
    }

    // ════════════════════════════════════════════════════════════════
    // 匹配长轮询
    // ════════════════════════════════════════════════════════════════

    private fun startPollLoop() {
        matchPollJob?.cancel()
        matchPollJob = viewModelScope.launch {
            var attempts = 0
            while (isActive && _uiState.value.phase == Phase.MATCHMAKING) {
                try {
                    val token = authRepository.getAccessTokenValue() ?: throw IllegalStateException("未登录")
                    val resp = onlineMatchApi.waitQueue("Bearer $token")
                    if (!resp.isSuccessful) throw IllegalStateException(httpError(resp.code(), resp.errorBody()?.string()))
                    val json = JSONObject(resp.body() ?: throw IllegalStateException("空响应"))
                    when (json.optString("status")) {
                        "matched" -> { onMatched(json); return@launch }
                        "ai_fallback" -> { onAiFallbackResult(); return@launch }
                        "queued", "unmatched" -> attempts = 0
                        else -> attempts++
                    }
                } catch (e: Exception) {
                    attempts++
                    Log.w(TAG, "[wait] 轮询失败(第 $attempts 次): ${e.message}")
                    if (attempts >= 5) {
                        setError("匹配服务暂时不可用，请稍后重试")
                        return@launch
                    }
                }
                delay(POLL_INTERVAL_MS)
            }
        }
    }

    private fun onMatched(json: JSONObject) {
        val roomId = json.optString("room_id").ifBlank { null }
        val playerId = json.optString("player_id").ifBlank { null }
        val opponentName = json.optString("opponent_name").ifBlank { null }
        if (roomId == null || playerId == null) {
            setError("配对结果缺少房间信息")
            return
        }
        myPlayerId = playerId
        _uiState.value = _uiState.value.copy(
            phase = Phase.READY,
            loading = false,
            roomId = roomId,
            playerId = playerId,
            enemyName = opponentName,
        )
        wsClient.connectBattle(roomId, playerId)
    }

    private fun onAiFallbackResult() {
        matchPollJob?.cancel()
        _uiState.value = _uiState.value.copy(phase = Phase.AI_FALLBACK, loading = false)
        onAiFallback?.invoke()
    }

    // ════════════════════════════════════════════════════════════════
    // 行动提交（WS 消息发送）
    // ════════════════════════════════════════════════════════════════

    /** 首发确认（starterPetId 可空 → 服务端回退第 0 只）。 */
    fun confirmStarter(starterPetId: String?) {
        _uiState.value = _uiState.value.copy(myConfirmed = true)
        send(JSONObject().apply {
            put("type", "req_confirm_starter")
            if (starterPetId != null) put("starter_pet_id", starterPetId)
        }.toString())
    }

    /** 选技能（skillChoice = 'light'/'dark' 用于 E8 明暗分支，可空）。 */
    fun chooseSkill(skillId: String, useResonance: Boolean = false, skillChoice: String? = null) {
        send(JSONObject().apply {
            put("type", "req_choose_skill")
            put("skill_id", skillId)
            put("use_resonance", useResonance)
            if (skillChoice != null) put("skill_choice", skillChoice)
        }.toString())
    }

    /** 主动换人。 */
    fun switchPet(targetPetId: String, useResonance: Boolean = false) {
        send(JSONObject().apply {
            put("type", "req_switch_pet")
            put("target_pet_id", targetPetId)
            put("use_resonance", useResonance)
        }.toString())
    }

    /** 强制换人暂停选择（evt_await_switch 后）。 */
    fun chooseSwitchPet(targetPetId: String) {
        send(JSONObject().apply {
            put("type", "req_choose_switch_pet")
            put("target_pet_id", targetPetId)
        }.toString())
    }

    /** 分支进化方向选择（evt_await_evolution_direction 后）。 */
    fun chooseEvolutionDirection(directionIndex: Int) {
        send(JSONObject().apply {
            put("type", "req_choose_evolution_direction")
            put("direction_index", directionIndex)
        }.toString())
    }

    /** 投降。 */
    fun forfeit() {
        send(JSONObject().apply {
            put("type", "req_forfeit")
        }.toString())
    }

    /** 手动立即重连（断线浮层按钮）。 */
    fun reconnectNow() {
        val cur = _uiState.value
        val roomId = cur.roomId ?: return
        val playerId = cur.playerId ?: return
        wsClient.connectBattle(roomId, playerId)
    }

    private fun send(json: String) {
        if (_uiState.value.phase == Phase.BATTLING || _uiState.value.phase == Phase.READY) {
            wsClient.sendBattleMessage(json)
        } else {
            Log.w(TAG, "非战斗阶段忽略发送: $json")
        }
    }

    // ════════════════════════════════════════════════════════════════
    // 服务端消息处理
    // ════════════════════════════════════════════════════════════════

    private fun handleServerMessage(msg: OnlineServerMessage) {
        when (msg) {
            is OnlineServerMessage.EvtOpponentJoined -> {
                _uiState.value = _uiState.value.copy(
                    enemyName = msg.opponentName,
                    enemyTeam = msg.enemyTeam,
                    enemyAvatarUrl = msg.opponentAvatarUrl,
                )
            }
            is OnlineServerMessage.EvtOpponentConfirmed -> {
                _uiState.value = _uiState.value.copy(enemyConfirmed = true)
            }
            is OnlineServerMessage.EvtBattleStart -> {
                applyState(msg.state)
                _uiState.value = _uiState.value.copy(phase = Phase.BATTLING, enemyConfirmed = true)
                // ADR-027：开局基线（turn 0 特征 + 空事件）；确定己方侧索引。
                onlineTurnEvents.clear()
                onlineFeatures.clear()
                lastEventsCount = 0
                onlineTurnEventJson.clear()
                onlineTurnAction0.clear()
                onlineTurnAction1.clear()
                onlineFeatureSide = msg.state.sides.indexOfFirst { it.playerId == myPlayerId }
                    .let { if (it < 0) 0 else it }
                onlineFeatures.add(msg.stateFeatures?.getOrNull(onlineFeatureSide) ?: "")
            }
            is OnlineServerMessage.EvtAwaitAction -> {
                val snap = _uiState.value.snapshot ?: return
                _uiState.value = _uiState.value.copy(
                    snapshot = snap.copy(
                        awaitingAction = true,
                        legalSkillChoices = msg.legalSkillChoices,
                        pendingSwitch = null,
                        pendingEvolution = null,
                    ),
                )
            }
            is OnlineServerMessage.EvtTurnResult -> {
                msg.events.forEach { battleLog.add(formatEvent(it)) }
                // ADR-027：逐回合事件增量（服务端 events 累计 → 按长度切本回合新增）+ 312 维特征。
                val newEvents = msg.events.drop(lastEventsCount)
                lastEventsCount = msg.events.size
                while (onlineTurnEvents.size < msg.turn) onlineTurnEvents.add(mutableListOf())
                onlineTurnEvents[msg.turn - 1].addAll(newEvents.map { formatEvent(it) })
                // OP1-16：结构化落库——本回合平铺事件 JSON（含 phase 与 payload 平铺字段，
                // 与本地 P1-10 eventsJson 同构）+ 事件反推双方动作（对齐参考端 extractActions）。
                while (onlineTurnEventJson.size < msg.turn) {
                    onlineTurnEventJson.add("[]")
                    onlineTurnAction0.add(null)
                    onlineTurnAction1.add(null)
                }
                onlineTurnEventJson[msg.turn - 1] = flattenEventsToJson(newEvents)
                val (myAction, oppAction) = inferActionsFromEvents(newEvents, msg.state, myPlayerId)
                onlineTurnAction0[msg.turn - 1] = myAction
                onlineTurnAction1[msg.turn - 1] = oppAction
                val feat = msg.stateFeatures?.getOrNull(onlineFeatureSide)
                while (onlineFeatures.size <= msg.turn) onlineFeatures.add("")
                if (!feat.isNullOrEmpty()) onlineFeatures[msg.turn] = feat
                // RM-UI-006：动效输入（本回合事件展平 + 服务端权威 state 判侧）。
                val motionInput = buildMotionInput(newEvents, msg.state)
                applyState(msg.state)
                val snap = _uiState.value.snapshot
                _uiState.value = _uiState.value.copy(
                    snapshot = snap?.copy(
                        turn = msg.turn,
                        log = battleLog.toList(),
                        awaitingAction = false,
                        legalSkillChoices = emptyList(),
                    ),
                    motionInput = motionInput,
                )
            }
            is OnlineServerMessage.EvtAwaitSwitch -> {
                val snap = _uiState.value.snapshot ?: return
                val aliveIndices = myPetIndices(msg.alivePetIds)
                _uiState.value = _uiState.value.copy(
                    snapshot = snap.copy(
                        pendingSwitch = OnlinePendingSwitchUi(aliveIndices, msg.source),
                        awaitingAction = false,
                    ),
                )
            }
            is OnlineServerMessage.EvtAwaitEvolutionDirection -> {
                val snap = _uiState.value.snapshot ?: return
                _uiState.value = _uiState.value.copy(
                    snapshot = snap.copy(
                        pendingEvolution = OnlinePendingEvolutionUi(msg.petId, msg.leaderFormNames),
                        awaitingAction = false,
                    ),
                )
            }
            is OnlineServerMessage.EvtBattleEnd -> {
                onBattleEnd(msg)
            }
            is OnlineServerMessage.EvtReconnect -> {
                reconnectCountdownJob?.cancel()
                applyState(msg.state)
                _reconnectRemaining.value = 0
                _uiState.value = _uiState.value.copy(
                    phase = Phase.BATTLING,
                    snapshot = _uiState.value.snapshot?.copy(
                        awaitingAction = msg.pendingYourAction,
                        legalSkillChoices = msg.legalSkillChoices,
                    ),
                )
            }
            is OnlineServerMessage.EvtOpponentDisconnected -> {
                _uiState.value = _uiState.value.copy(
                    opponentDisconnected = true,
                    opponentDisconnectedRemaining = msg.remainingSeconds,
                )
            }
            is OnlineServerMessage.EvtOpponentReconnected -> {
                _uiState.value = _uiState.value.copy(opponentDisconnected = false)
            }
            is OnlineServerMessage.EvtError -> {
                // 非致命错误（如 bad_json）仅提示；致命（room_unavailable 等）转 ERROR 态。
                if (msg.code == "room_unavailable" || msg.code == "reconnect_failed" ||
                    msg.code == "battle_init_failed" || msg.code == "missing_room_id"
                ) {
                    setError(msg.message.ifBlank { "对局发生错误" })
                } else {
                    Log.w(TAG, "[ws] 服务端错误: ${msg.code} ${msg.message}")
                }
            }
            else -> Unit // pong / room_created / room_joined / challenge 等当前会话无关
        }
    }

    /** 断线（网络/心跳超时）→ Reconnecting + 30s 宽限倒计时（倒计时写独立 StateFlow，避免整页每秒重组）。 */
    private fun onBattleDisconnected() {
        if (_uiState.value.phase != Phase.BATTLING && _uiState.value.phase != Phase.RECONNECTING) return
        if (_uiState.value.phase == Phase.RECONNECTING) return // 已在重连中
        _uiState.value = _uiState.value.copy(phase = Phase.RECONNECTING)
        _reconnectRemaining.value = RECONNECT_GRACE_SECS
        reconnectCountdownJob?.cancel()
        reconnectCountdownJob = viewModelScope.launch {
            var remaining = RECONNECT_GRACE_SECS
            while (remaining > 0) {
                delay(1_000)
                remaining--
                _reconnectRemaining.value = remaining
                if (_uiState.value.phase != Phase.RECONNECTING) return@launch
            }
            // 宽限超时：服务端已判我方负；客户端断开并提示。
            wsClient.disconnectBattle()
            setError("连接已断开，对局已判负")
        }
    }

    private fun onBattleEnd(msg: OnlineServerMessage.EvtBattleEnd) {
        reconnectCountdownJob?.cancel()
        wsClient.disconnectBattle()
        battleFlowState.setActive(false)
        val cur = _uiState.value
        // F1（2026-08-31 接线补齐）：本局被点评阵容身份 = 对方精灵 ID 排序拼接
        // （对齐 Flutter computeTeamIdentity）。数据源=服务端权威状态 msg.state；
        // 引擎初始化失败（state=null）时无法计算 → 降级 null，点评提交被拦截提示。
        val reviewedTeamIdentity = computeReviewedTeamIdentity(msg.state, myPlayerId)
        val result = OnlineBattleResult(
            winnerId = msg.winnerId,
            reason = msg.reason,
            totalTurns = currentTurn,
            myPlayerId = myPlayerId,
            myTeamName = cur.myTeamName,
            enemyName = cur.enemyName ?: "对手",
            matchType = cur.matchType,
            roomId = cur.roomId ?: "",
            // F1：本地落库记录 ID（「查看战报」跳 battle_detail 用；服务端点评按 room_id
            // 查 match_records，recordId 仅本地关联，无需服务端回填）。
            recordId = "online_${UUID.randomUUID()}",
        )
        _uiState.value = _uiState.value.copy(
            phase = Phase.ENDED,
            loading = false,
            result = result,
            snapshot = msg.state?.let { snapshotFromState(it) } ?: cur.snapshot,
            lastReviewedTeamIdentity = reviewedTeamIdentity,
        )
        // ADR-048 F-4：对局结束埋点（**核心动作 B**，北极星口径）。
        // 在线对局的权威结果在服务端，此处 `msg`（EvtBattleEnd）是本地能确认「本局已结束」的
        // 最早确定点——记在此处而非落库之后：在线落库/上报走队列，耗时不可控且可能失败，
        // 而「用户完成了一局」这一事实在服务端下发结算事件时即已成立。
        eventTrackRepository.trackEvent(
            TrackEvents.BATTLE_END,
            JsonObject().apply {
                addProperty("match_type", result.matchType)
                addProperty("result", onlineResultLabel(result))
                addProperty("total_turns", result.totalTurns)
            },
        )
        viewModelScope.launch {
            saveAndReport(result, msg.state)
        }
        onBattleEnded?.invoke(result)
    }

    /**
     * 计算本局被点评阵容身份（对齐 Flutter `computeTeamIdentity(TeamSpec)`）：
     * 对方全部精灵 ID 排序后用下划线拼接；state 缺失 / 对方无精灵时返回 null。
     */
    private fun computeReviewedTeamIdentity(
        state: OnlineBattleState?,
        myPlayerId: String,
    ): String? {
        val battleState = state ?: return null
        val enemySide = battleState.sides.firstOrNull { it.playerId != myPlayerId }
            ?: battleState.sides.firstOrNull { it.playerId.isNotBlank() }
            ?: return null
        val ids = enemySide.pets.map { it.id }.filter { it.isNotBlank() }.sorted()
        if (ids.isEmpty()) return null
        return ids.joinToString("_")
    }

    /** 本地落库 + 服务端零信任上报（失败不阻断，日志记录）。 */
    private suspend fun saveAndReport(result: OnlineBattleResult, endState: OnlineBattleState?) {
        // ADR-027：逐回合事件（在线按回合累积；无累积数据时回退全量日志单条）。
        val turns = if (onlineTurnEvents.isNotEmpty()) {
            onlineTurnEvents.map { it.toList() }
        } else if (battleLog.isEmpty()) {
            emptyList()
        } else {
            listOf(battleLog.toList())
        }
        // OP1-16：在线对局结构化回合落库（对齐本地主链路 P1-10 structuredTurns：
        // eventsJson（平铺事件）+ action0/1Json（事件反推）+ stateSnapshot（312 特征，
        // 索引 [turn] = 第 turn 回合终态；turn 0 为开局基线不入行））。文本 turns 保留
        // 作上传 stats/旧详情兼容回退，结构化数据供 BattleDetail 结构化渲染与 turns 上传。
        val structuredTurns = buildList {
            val total = maxOf(onlineTurnEvents.size, onlineTurnEventJson.size)
            for (i in 0 until total) {
                val eventsJson = onlineTurnEventJson.getOrNull(i).takeIf { !it.isNullOrBlank() && it != "[]" }
                    ?: onlineTurnEvents.getOrNull(i)?.let { evs ->
                        // 无结构化（旧/中断链路）回退文本数组 JSON（保持事件行可展示）。
                        evs.joinToString(",", "[", "]") { "\"${it.replace("\"", "\\\"")}\"" }
                    }
                if (eventsJson == null) continue
                add(
                    StructuredTurn(
                        eventsJson = eventsJson,
                        action0Json = onlineTurnAction0.getOrNull(i),
                        action1Json = onlineTurnAction1.getOrNull(i),
                        // stateSnapshot = 第 i+1 回合终态特征（onlineFeatures[0]=开局基线，不入行）。
                        stateSnapshot = onlineFeatures.getOrNull(i + 1)?.takeIf { it.isNotBlank() },
                    )
                )
            }
        }
        // 双方精灵名（F3 实战数据分区 + ADR-027 stats 上传）：优先服务端权威 state，
        // 缺省回退空列表（旧逻辑不落库精灵名，实战数据分区不可见）。
        val mySide = endState?.sides?.firstOrNull { it.playerId == myPlayerId }
            ?: endState?.sides?.firstOrNull()
        val enemySide = endState?.sides?.firstOrNull { it.playerId != myPlayerId }
        val record = BattleHistoryRepository.BattleRecord(
            id = result.recordId.ifBlank { "online_${UUID.randomUUID()}" },
            myTeamName = result.myTeamName,
            enemyTeamName = result.enemyName,
            result = result.myResult,
            matchType = result.matchType, // pvp_human / pvp_room
            totalTurns = result.totalTurns,
            endedAt = Instant.now().toString(),
            // P1-5：服务端权威结束原因（W35 判负拆分：forfeit/disconnect_timeout/disconnect/…）；
            // 空回退 all_pets_fainted（对齐 Web OnlineBattlePage `reason || 'all_pets_fainted'`）。
            endReason = result.reason.ifBlank { "all_pets_fainted" },
            turns = turns,
            structuredTurns = structuredTurns,
            myPetNames = mySide?.pets?.map { it.name }.orEmpty(),
            enemyPetNames = enemySide?.pets?.map { it.name }.orEmpty(),
        )
        battleHistoryRepository.save(record)
        // A5：脱敏统计静默上传（/analytics/upload，best-effort；battle_uid 复用落库 id 保幂等）。
        // ADR-027：附逐回合 312 维特征（服务端下发）；pvp_room 不在 turns 白名单由仓库过滤。
        battleUploadRepository.uploadBestEffort(record, onlineFeatures.toList())
        // 在线对局上报（OP1-17：改为持久化队列，对齐 Flutter match_report_queue_service——
        // 零信任仅 room_id，服务端按房间权威落库 + room_id 幂等重放；离线/失败保留队列退避重试）。
        if (result.roomId.isNotBlank()) {
            matchReportQueueRepository.enqueueAndFlush(result.roomId)
        }
    }

    // ════════════════════════════════════════════════════════════════
    // 对局点评（F1：点赞/评分/评论对方阵容 → POST /social/matches/{roomId}/reviews）
    // ════════════════════════════════════════════════════════════════

    /**
     * 提交对局后阵容点评（对齐 Flutter submitMatchReviewProvider）。
     *
     * 数据源：本局结束时由服务端权威状态计算的 [UiState.lastReviewedTeamIdentity]
     * （对方精灵 ID 排序拼接）+ 结果页 [OnlineBattleResult.roomId]。
     *
     * @param isLiked 是否点赞对方阵容
     * @param rating 评分 1-5（可空）
     * @param comment 文字评论（可空，≤200 字）
     * @param onResult 回调（success, message）——成功「点评已提交」；失败透传服务端错误
     */
    fun submitMatchReview(
        isLiked: Boolean,
        rating: Int?,
        comment: String?,
        onResult: (Boolean, String) -> Unit,
    ) {
        val state = _uiState.value
        val roomId = state.result?.roomId ?: state.roomId ?: ""
        val identity = state.lastReviewedTeamIdentity
        if (roomId.isBlank() || identity.isNullOrBlank()) {
            onResult(false, "对局记录尚未同步，请稍后重试")
            return
        }
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: run { onResult(false, "请先登录"); return@launch }
                socialRepository.submitMatchReview(roomId, identity, isLiked, rating, comment, token)
                onResult(true, "点评已提交")
            } catch (e: Exception) {
                Log.w(TAG, "[submitMatchReview] 提交失败: ${e.message}")
                onResult(false, e.message ?: "网络错误，请稍后重试")
            }
        }
    }

    // ════════════════════════════════════════════════════════════════
    // 状态投影（服务端 BattleState → UI 快照）
    // ════════════════════════════════════════════════════════════════

    private fun applyState(state: OnlineBattleState) {
        currentTurn = state.turn
        _uiState.value = _uiState.value.copy(snapshot = snapshotFromState(state))
    }

    private fun snapshotFromState(state: OnlineBattleState): OnlineBattleSnapshot {
        val sides = state.sides.map { side -> sideToUi(side) }
        return OnlineBattleSnapshot(
            turn = state.turn,
            sides = sides,
            weather = state.weather,
            weatherTurns = state.weatherTurns,
            log = battleLog.toList(),
            awaitingAction = state.phase == "waiting_actions" && state.winnerId == null,
            legalSkillChoices = emptyList(),
        )
    }

    private fun sideToUi(side: OnlineSideRuntime): OnlineSideUi {
        val currentIdx = side.pets.indexOfFirst { it.id == side.currentPetId }.coerceAtLeast(0)
        return OnlineSideUi(
            playerName = side.playerName,
            lives = side.lives,
            currentIdx = currentIdx,
            pets = side.pets.mapIndexed { i, p -> petToUi(p, i + 1) },
            resonanceUsesLeft = side.resonanceUsesLeft,
            resonanceCooldown = side.resonanceCooldown,
        )
    }

    private fun petToUi(p: OnlinePetRuntime, instanceId: Int): OnlinePetUi = OnlinePetUi(
        instanceId = instanceId,
        name = p.name,
        types = p.types,
        hp = p.hp,
        maxHp = p.maxHp,
        energy = p.energy,
        energyCap = p.energyCap,
        fainted = p.fainted,
        skills = p.skills.map { skillToUi(it) },
        statusEffects = p.statusEffects.map { it.statusType to it.stacks },
        statBuffs = p.statBuffs.map { BattleStatBuffUi(it.label, it.stacks, it.kind, it.display) },
        traitBuffs = p.traitBuffs,
        traitBuffLabels = p.traitBuffLabels,
    )

    private fun skillToUi(s: OnlineSkillRuntime): OnlineSkillUi = OnlineSkillUi(
        id = s.id,
        label = s.name,
        power = s.displayPower ?: s.power,
        type = s.type,
        category = s.category,
        energyCost = s.effectiveCost ?: s.cost,
        usable = s.usable,
        morphFrom = s.morphFrom,
    )

    /** evt_await_switch 的 alive_pet_ids → 我方宠物索引（对齐本地 PendingSwitchUi.aliveIndices 语义）。 */
    private fun myPetIndices(petIds: List<String>): List<Int> {
        val myPets = _uiState.value.snapshot?.my?.pets.orEmpty()
        return petIds.mapNotNull { id -> myPets.indexOfFirst { it.instanceId.toString() == id }.takeIf { it >= 0 } }
            .ifEmpty { myPets.indices.filter { !myPets[it].fainted } }
    }

    /** 结构化 BattleEvent → 日志文本（对齐本地 BattleEventLog 文本语义）。 */
    private fun formatEvent(e: OnlineBattleEvent): String {
        val p = e.payload
        return try {
            when (e.kind) {
                "phase_start" -> p.optString("label").ifBlank { "═══ 回合 ${e.phase ?: ""} ═══" }
                "skill_used" -> {
                    val from = p.optString("pet_name").ifBlank { p.optString("actor_name") }
                    val skill = p.optString("skill_name")
                    if (from.isNotBlank() && skill.isNotBlank()) "$from 使用了 $skill" else p.toString()
                }
                "damage" -> {
                    val target = p.optString("target_name")
                    val dmg = if (p.has("damage")) p.optInt("damage") else p.optInt("amount")
                    val crit = if (p.optBoolean("critical")) "（暴击）" else ""
                    "$target 受到 $dmg 点伤害$crit"
                }
                "faint" -> p.optString("pet_name").let { if (it.isNotBlank()) "$it 无法战斗了" else p.toString() }
                "revive" -> p.optString("pet_name").let { if (it.isNotBlank()) "$it 复活了" else p.toString() }
                "switch" -> {
                    val out = p.optString("out_name")
                    val inn = p.optString("in_name")
                    when {
                        out.isNotBlank() && inn.isNotBlank() -> "$out 换下了，$inn 换上了"
                        inn.isNotBlank() -> "$inn 换上了"
                        out.isNotBlank() -> "$out 换下了"
                        else -> p.toString()
                    }
                }
                "resonance" -> "触发了共鸣魔法（${resonanceTypeLabel(p.optString("resonance_type"))}）"
                "weather_changed" -> "天气变化：${p.optString("weather")}"
                "status_applied" -> p.optString("pet_name").let { if (it.isNotBlank()) "$it 获得了状态" else p.toString() }
                "status_cleared" -> p.optString("pet_name").let { if (it.isNotBlank()) "$it 状态被清除" else p.toString() }
                "stat_stage_changed" -> p.optString("pet_name").let { if (it.isNotBlank()) "$it 的能力等级变化" else p.toString() }
                "trait_triggered" -> p.optString("trait_name").let { if (it.isNotBlank()) "特性触发：${it}" else p.toString() }
                "mark_applied" -> "队伍印记已施加"
                "mark_consumed" -> "队伍印记已消耗"
                else -> p.optString("text").ifBlank { e.payload.toString() }
            }
        } catch (ex: Exception) {
            e.payload.toString()
        }
    }

    /**
     * OP1-16：把本回合服务端事件列表转成「平铺 JSON 数组」字符串（对齐本地 P1-10 eventsJson：
     * 每元素 {kind, phase?, ...payload 字段}，BattleDetail 结构化渲染 structuredEventText 直接消费）。
     * 服务端 wire 事件 payload 为嵌套对象，此处把 payload 键提升到顶层（Rust battle_event_to_json 同构）。
     */
    private fun flattenEventsToJson(events: List<OnlineBattleEvent>): String {
        val arr = JSONArray()
        events.forEach { e ->
            val o = JSONObject()
            o.put("kind", e.kind)
            e.phase?.let { o.put("phase", it) }
            val payload = e.payload
            val keys = payload.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                // payload 顶层字段平铺（键冲突以 payload 为准，kind/phase 不冲突）
                o.put(k, payload.get(k))
            }
            arr.put(o)
        }
        return arr.toString()
    }

    /**
     * RM-UI-006：组装动效输入（本回合事件 payload 展平 + 服务端权威 state 判侧）。
     * 在线局事件 pet/attacker id 口径 = `state.sides[].pets[].id`（服务端 spec id），
     * 判侧直接登记；player_id（uid）→ 侧别由 sides 顺序 + [myPlayerId] 推出。
     */
    private fun buildMotionInput(events: List<OnlineBattleEvent>, state: OnlineBattleState): BattleMotionInput {
        val motionEvents = events.map { e ->
            val fields = HashMap<String, Any?>(e.payload.length() + 1)
            val keys = e.payload.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                fields[k] = e.payload.opt(k)
            }
            MotionEventInput(kind = e.kind, fields = fields)
        }
        val playerSides = HashMap<String, MotionSide>()
        val myPets = ArrayList<SidePetLike>()
        val oppPets = ArrayList<SidePetLike>()
        state.sides.forEach { side ->
            val ms = if (side.playerId == myPlayerId) MotionSide.MY else MotionSide.OPP
            playerSides[side.playerId] = ms
            val target = if (ms == MotionSide.MY) myPets else oppPets
            side.pets.forEach { p -> target.add(SidePetLike(id = p.id, name = p.name)) }
        }
        return BattleMotionInput(events = motionEvents, sideOfPet = buildSideOfPet(myPets, oppPets, playerSides))
    }

    /**
     * OP1-16：从本回合事件反推双方动作 JSON（对齐参考端 battle_action_extractor：
     * 换人优先、每玩家取首个动作、Resonance 判 useResonance；输出 BattleActionSpec 式 JSON）。
     *
     * 归属策略：
     * - switch / skill_used / resonance 事件自带 player_id → 直接归属；
     * - damage 事件 attacker_id = 引擎 pet spec id（无 player 前缀）→ 经 [state] 的
     *   pet→player 映射反查归属（服务端权威 state.sides[].pets[].id）。
     *
     * @return (myActionJson, opponentActionJson)，任一为 null 表示该方本回合无反推动作。
     */
    private fun inferActionsFromEvents(
        events: List<OnlineBattleEvent>,
        state: OnlineBattleState,
        myPlayerId: String,
    ): Pair<String?, String?> {
        // pet id → player_id（服务端权威 state，回合结算后定位攻击方）。
        val petToPlayer = HashMap<String, String>()
        state.sides.forEach { side ->
            side.pets.forEach { pet -> petToPlayer[pet.id] = side.playerId }
        }
        // 每玩家本回合首个动作（换人优先：switch > skill；参考端 extractActions 语义）。
        val switchByPlayer = LinkedHashMap<String, String>() // player → newPetId
        val skillByPlayer = LinkedHashMap<String, String>() // player → skillId
        val resonancePlayers = LinkedHashSet<String>()
        for (e in events) {
            val p = e.payload
            when (e.kind) {
                "resonance" -> p.optString("player_id").takeIf { it.isNotBlank() }?.let { resonancePlayers.add(it) }
                "switch" -> {
                    val pid = p.optString("player_id")
                    val newPet = p.optString("new_pet_id")
                    if (pid.isNotBlank() && newPet.isNotBlank()) switchByPlayer.putIfAbsent(pid, newPet)
                }
                "skill_used" -> {
                    val pid = p.optString("player_id")
                    val skill = p.optString("skill_id")
                    if (pid.isNotBlank() && skill.isNotBlank()) skillByPlayer.putIfAbsent(pid, skill)
                }
                "damage" -> {
                    val attackerPet = p.optString("attacker_id")
                    val skill = p.optString("skill_id")
                    val pid = if (attackerPet.isNotBlank()) petToPlayer[attackerPet] else null
                    if (pid != null && skill.isNotBlank()) skillByPlayer.putIfAbsent(pid, skill)
                }
                else -> Unit
            }
        }
        fun buildAction(switchPetId: String?, skillId: String?, useResonance: Boolean): String? {
            val o = JSONObject()
            if (switchPetId != null) {
                o.put("action_type", "switch_pet")
                o.put("target_pet_id", switchPetId)
            } else if (skillId != null) {
                o.put("action_type", "use_skill")
                o.put("skill_id", skillId)
            } else {
                return null
            }
            o.put("use_resonance", useResonance)
            return o.toString()
        }
        fun actionFor(playerId: String): String? {
            val isMy = playerId == myPlayerId
            // 换人优先；同玩家首回合只取一个动作
            return buildAction(
                switchPetId = switchByPlayer[playerId],
                skillId = skillByPlayer[playerId],
                useResonance = resonancePlayers.contains(playerId),
            )
        }
        val myAction = actionFor(myPlayerId)
        // 对方 playerId：事件中出现且非 myPlayerId 的第一个（换人/技能/共鸣任一来源）。
        val oppId = (switchByPlayer.keys + skillByPlayer.keys + resonancePlayers)
            .firstOrNull { it != myPlayerId && it.isNotBlank() }
        val oppAction = oppId?.let { actionFor(it) }
        return myAction to oppAction
    }

    private fun setError(message: String) {
        reconnectCountdownJob?.cancel()
        wsClient.disconnectBattle()
        _uiState.value = _uiState.value.copy(phase = Phase.ERROR, loading = false, errorMessage = message)
    }

    /** 清空错误 → 回 IDLE（屏幕可继续操作）。 */
    fun dismissError() {
        _uiState.value = UiState()
    }

    private fun httpError(code: Int, body: String?): String {
        val msg = try { JSONObject(body.orEmpty()).optString("message") } catch (e: Exception) { "" }
        return msg.ifBlank { "HTTP $code" }
    }
}
