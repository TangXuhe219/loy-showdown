package com.loyshowdown.app.overlay

import com.loyshowdown.app.capture.ProtocolCaptureProbe
import com.loyshowdown.app.capture.ProtocolSessionPhase
import com.loyshowdown.app.capture.ProtocolSessionState
import kotlinx.coroutines.CompletableJob
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.loy_showdown_ffi.FfiBeliefSeedException
import uniffi.loy_showdown_ffi.battleSeedEnemyBelief
import java.util.concurrent.ConcurrentHashMap

/**
 * ADR-298 · 战斗会话进程级单点（批1）。
 *
 * 为什么必须存在（2026-11-07 实机事故）：悬浮助手的「战斗会话大脑」原本住在
 * `MainActivity` 的 `lifecycleScope`/`engineScope` 上——Activity 被系统销毁（对局中
 * 退到后台被回收/用户关掉应用小窗）时三个协议 collector 与全部会话状态一起死亡，
 * 面板窗口（服务持有）内容冻结在当回合，而协议真值继续推进（实测 turn=12 冻结 vs
 * 协议 turn=24）。Android 14+ 禁止后台拉起 Activity，任何 Activity 侧自愈都救不了。
 *
 * 实际实现效果：
 * - [sessionScope] 进程级作用域：只在 [onServiceDestroyed]（用户关球 = 会话终止，
 *   ADR-235 意图位单点）取消；Activity 任意销毁/重建不影响。
 * - [engineManager] 进程唯一实例：Activity 与服务共享同一引擎会话（禁止双实例分叉）。
 * - 会话状态 17 项（原 MainActivity 实例字段）迁入本对象；Activity 侧全部改为
 *   读写转发别名，调用点零改动。
 * - 协议 collector ①自动开局 ②新局边界+结算收场 ③协议真值驱动——从 MainActivity
 *   原文迁入（[ensureStarted] 幂等安装一次），`floatingService?.x` 改为 [service]
 *   直调（不再需要 ADR-297 的补绑自愈：驱动不住在 Activity 里，服务引用由服务自己注册）。
 * - [host]：仍留在 Activity 的 UI 侧方法（引擎启动链/补位/合法动作/活体载荷组装，
 *   批2~3 逐步迁出）。Activity 销毁后 host 指向旧实例——其方法体为 POJO/静态/binder
 *   调用仍可安全执行（已知代价，见 ADR-298 §3.2）：其中 `lifecycleScope.launch`
 *   静默 no-op ⇒ 推断页/速度线/补位窗口停止刷新，主面板真值驱动不受影响。
 *
 * ✅ 符合 L1-003（业务不依赖 UI 生命周期）/ L1-016（生命周期变化点隔离）/ F5（执行态
 *    与业务态统一）
 */
object BattleSessionState {

    // ── 进程级作用域（服务生命周期）──────────────────────────────────────

    @Volatile
    private var sessionJob: CompletableJob? = null

    @Volatile
    private var sessionScopeRef: CoroutineScope? = null

    /** 会话作用域（懒建；[onServiceDestroyed] 取消后下次访问重建）。 */
    val sessionScope: CoroutineScope
        get() = sessionScopeRef ?: synchronized(this) {
            sessionScopeRef ?: CoroutineScope(
                (sessionJob ?: kotlinx.coroutines.SupervisorJob().also { sessionJob = it }) + Dispatchers.Main.immediate,
            ).also { sessionScopeRef = it }
        }

    // ── 协作方引用 ───────────────────────────────────────────────────────

    /** 悬浮球服务（进程级存活方；onCreate 注册 / onDestroy 注销）。 */
    @Volatile
    var service: FloatingBallService? = null
        private set

    /** Activity 宿主（UI 侧方法提供方；可被新实例覆盖，服务销毁时清空）。 */
    @Volatile
    var host: Host? = null

    /** 应用上下文（engineManager 懒建用；ensureStarted / 服务注册时写入）。 */
    @Volatile
    private var appContext: android.content.Context? = null

    /**
     * Activity 宿主接口：仍住在 MainActivity 的会话侧方法（批2~3 迁出后收缩）。
     * 实现方保证：Activity 销毁后这些方法仍可被旧实例安全调用（不触碰 View/Window）。
     */
    interface Host {
        fun scheduleAutoEnterStarter(snapshot: ProtocolSessionPhase.Snapshot)
        fun releaseMatchSessionState()
        fun currentOverlayState(): OverlayState
        /**
         * 启动引擎（仍留在 Activity：依赖识别产物/已保存队伍解析等尚未下沉的入参收集）。
         *
         * ADR-298 §3.2 口径：Activity 销毁后其 POJO 方法仍可安全调用；真正终止会话的
         * 是服务销毁。批3b-2b 把**触发点**下沉后，Activity 死亡不再中断"该不该起引擎"。
         */
        fun startBattleEngineAfterStarterSelect(myWentFirst: Boolean?)
        // 批3a：refreshLegalActions / disableAutoTracking 已迁入本对象（不再经 host）。
        // 批3c：maybeProtocolEnemyRosterFill 已迁入本对象（不再经 host）。
    }

    // ── 引擎管理器单点 ───────────────────────────────────────────────────

    @Volatile
    private var engineManagerRef: FloatingBattleEngineManager? = null

    /**
     * 引擎管理器进程唯一实例（原 MainActivity `by lazy` 迁入，含军师档位回读）。
     * Activity / 服务 / 本对象三方共享同一实例——禁止双实例（会话分叉）。
     */
    fun engineManager(context: android.content.Context): FloatingBattleEngineManager =
        engineManagerRef ?: synchronized(this) {
            engineManagerRef ?: FloatingBattleEngineManager(
                context.applicationContext,
                orgEntryPoint(context).petRepository(),
                orgEntryPoint(context).eventTrackRepository(),
                orgEntryPoint(context).analyticsRepository(),
            ).also { manager ->
                // 军师档位回读（M2 2-4 · ADR-044 D5）——原 MainActivity lazy 初始化同口径。
                val prefs = context.applicationContext
                    .getSharedPreferences("floating_overlay", android.content.Context.MODE_PRIVATE)
                manager.setAdvisorGrade(
                    prefs.getString(com.loyshowdown.app.overlay.AdvisorGradeUi.PREFS_KEY, null)
                        ?: com.loyshowdown.app.overlay.AdvisorGradeUi.DEFAULT
                )
                engineManagerRef = manager
            }
        }

    /**
     * 应用级依赖入口（模块抽离前置：已从 `MainActivity` 嵌套接口提升为顶层）。
     *
     * 会话层此前写 `MainActivity.ActivityEntryPoint` ⇒ 反向依赖 Activity 壳，是搬
     * 模块时最先撞到的环；现在引用 `com.loyshowdown.app.ActivityEntryPoint`。
     */
    private fun orgEntryPoint(context: android.content.Context) =
        dagger.hilt.android.EntryPointAccessors.fromApplication(
            context.applicationContext,
            com.loyshowdown.app.ActivityEntryPoint::class.java,
        )

    // ── 会话状态（原 MainActivity 实例字段，Activity 侧别名读写）──────────

    @Volatile var isAssistantActivated: Boolean = false
    @Volatile var lineupPanelShownForThisSession: Boolean = false
    @Volatile var autoEngineStarted: Boolean = false
    @Volatile var battleDegraded: Boolean = false

    /**
     * ADR-459 P0-1：Rust 失同步守卫在**协议模式**的收束点结论。
     *
     * 旧实现协议 collector 链完全不调用 `sessionDesyncObserve`（`tryAdvanceTurn` 在
     * 协议运行时提前 return，两处调用点都在其后）⇒ 守卫在协议模式失明。本标志只作
     * 展示/建议门禁的消费位；引擎真值注入**不受它阻断**（注入正是重锚/恢复通道）。
     */
    @Volatile var protocolDesyncDegraded: Boolean = false
    @Volatile var protocolDesyncReason: String? = null
    /** ADR-459：本局首次对账是否已打「已接通」正证（正常局 degraded 恒 false ⇒ 不能只靠迁移日志）。 */
    @Volatile private var protocolDesyncObserved: Boolean = false

    @Volatile var legalActionsCache: List<LegalActionUi> = emptyList()
    @Volatile var legalActionsKey: String = ""

    @Volatile var correctedMyTeam: List<com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet>? = null
    @Volatile var correctedEnemyTeam: List<com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet>? = null
    @Volatile var correctedMyConfigs: Map<Int, EnemyPetConfig> = emptyMap()
    @Volatile var protocolSyntheticResult: com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognitionResult? = null

    @Volatile var latestEnemyConfigs: Map<Int, EnemyPetConfig> = emptyMap()
    @Volatile var forcedSwitchCache: ForcedSwitchUi? = null

    /**
     * ADR-514 P1：本局已挂敌方信念预设 seed 的槽位（0 基槽下标；与 `side=1` 绑定）。
     *
     * 随对局/引擎会话生命周期清空（[resetSessionState] / 新局边界 / 结算收场 /
     * [startBattleEngine] 成功起新会话）。同槽本局只 seed 一次：重复调用 FFI 会重置
     * `seed_contradictions` 并覆盖观测收窄后的解集；矛盾 ≥2 次被引擎弃置（ADR-514 D3）
     * 后本局不重挂预设，由后续观测重建。
     */
    private val seededEnemyBeliefSlots: MutableSet<Int> = ConcurrentHashMap.newKeySet()

    @Volatile var protocolSettledEpoch: Long = -1L
    @Volatile var protocolEpochSeen: Long = 0L
    @Volatile var protocolPhaseSeen: ProtocolSessionState = ProtocolSessionState.IDLE
    @Volatile var lastProtocolLiveSignature: String? = null

    /**
     * 上次真值合成刷新所处的协议收束回合（ADR-429 批 1）。
     * 与 [lastProtocolLiveSignature] 同生命周期：新局清空（-1 = 本局尚未刷新）；
     * roundNo 前进才触发 `refreshFromProtocolTruth`（HP 拍间抖动不重解析）。
     */
    @Volatile private var lastTruthRefreshRound: Int = -1
    @Volatile var protocolEngineEpoch: Long = -1L

    // ── 生命周期钩子 ─────────────────────────────────────────────────────

    /** 服务 onCreate：注册服务引用（collector 直调不再依赖 Activity 绑定）。 */
    fun onServiceCreated(s: FloatingBallService) {
        service = s
        appContext = s.applicationContext
        // 服务重启（关球再开）而 Activity 未重建时，重新安装 collector（旧作用域已取消）。
        host?.let { ensureStarted(it) }
    }

    /** 服务 onDestroy：用户关球 ⇒ 会话终止（作用域取消 + 状态清零，ADR-235 口径）。 */
    fun onServiceDestroyed() {
        service = null
        sessionScopeRef?.cancel(kotlinx.coroutines.CancellationException("assistant service destroyed"))
        sessionScopeRef = null
        sessionJob = null
        host = null
        resetSessionState()
    }

    /** 会话状态清零（服务销毁时调用；字段默认值与 MainActivity 原声明一致）。 */
    private fun resetSessionState() {
        isAssistantActivated = false
        lineupPanelShownForThisSession = false
        autoEngineStarted = false
        battleDegraded = false
        protocolDesyncDegraded = false
        protocolDesyncObserved = false
        protocolDesyncReason = null
        legalActionsCache = emptyList()
        legalActionsKey = ""
        correctedMyTeam = null
        correctedEnemyTeam = null
        correctedMyConfigs = emptyMap()
        protocolSyntheticResult = null
        latestEnemyConfigs = emptyMap()
        seededEnemyBeliefSlots.clear()
        forcedSwitchCache = null
        protocolSettledEpoch = -1L
        protocolEpochSeen = 0L
        protocolPhaseSeen = ProtocolSessionState.IDLE
        lastProtocolLiveSignature = null
        lastTruthRefreshRound = -1
        protocolEngineEpoch = -1L
    }

    // ── 协议 collector 安装（幂等，进程内至多一套）──────────────────────

    private var collectorJobs: List<Job>? = null

    /** 引擎侧持久化日志的节拍（每 5 拍记一条，约 5 秒）。 */
    private var engineLogTick: Int = 0

    /**
     * Activity onCreate 调用：注册 host 并（首次/重启后）安装三段协议 collector。
     * 幂等——重复调用只换 host 引用，不重复 collect（防重建后双驱动）。
     */
    fun ensureStarted(host: Host) {
        this.host = host
        appContext = (host as? android.app.Activity)?.application ?: appContext
        val active = collectorJobs?.all { it.isActive } == true
        if (active) return
        collectorJobs = listOf(
            sessionScope.launch { autoEnterCollector() },
            sessionScope.launch { sessionBoundaryCollector() },
            sessionScope.launch { protocolTruthCollector() },
        )
        android.util.Log.i("LoyFloating", "ADR-298：战斗会话 collector 已安装（进程级作用域）")
    }

    /** 是否已有活跃 collector（Activity 侧诊断/测试用）。 */
    val collectorsActive: Boolean
        get() = collectorJobs?.all { it.isActive } == true

    // ── 批3b-2a：我方队伍代入解析（原 Activity，引擎启动的前置入参）──────────

    /** 引擎槽位数（协议槽 1..6）。 */
    private const val SLOT_COUNT = 6

    /** 队伍代入解析结果（Activity 侧 `SavedMyTeam` 与本类字段一一对应）。 */
    data class ResolvedMyTeam(
        val pets: List<com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet>,
        val configs: Map<Int, EnemyPetConfig>,
        val teamName: String = "",
        val source: String = "",
        val resonanceMagic: String? = null,
    )

    /** 最近一次自动匹配成功的队伍 id（歧义消解：同名单多队取最近使用者；Windows 同口径）。 */
    private var lastAutoImportedTeamId: String? = null

    /** 名字归一（名单匹配口径：繁→简 + 去零宽/空白；与 TeamMatcher 比较键同源）。 */
    private fun protocolNormName(raw: String): String =
        com.loyshowdown.core.data.service.NameNormalizer.tradToSimp(raw)
            .replace(Regex("[\\u200b-\\u200d\\ufeff\\s]"), "")
            .trim()

    /**
     * 加载当前选中的出战队伍（[com.loyshowdown.core.data.SelectedTeamStore]）。
     * 未选择 / 读取失败 / 不存在 ⇒ null（并留痕）。
     */
    private suspend fun loadSelectedTeam(): com.loyshowdown.core.data.model.Team? {
        val ctx = appContext ?: return null
        val ep = orgEntryPoint(ctx)
        val teamId = ep.selectedTeamStore().teamId ?: run {
            android.util.Log.i("LoyFloating", "已保存出战队伍：未选择（teamId=null）")
            return null
        }
        return try {
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                ep.teamRepository().loadTeam(teamId)
            }
        } catch (e: Exception) {
            android.util.Log.w("LoyFloating", "已保存出战队伍加载失败 teamId=$teamId: ${e.message}")
            null
        } ?: run {
            android.util.Log.w("LoyFloating", "已保存出战队伍不存在 teamId=$teamId")
            null
        }
    }

    /**
     * 队伍 → 引擎入参（**按名单槽序重排**，Windows `reorderImportedByRoster` 同口径）。
     *
     * 旧实现直接拿「队伍槽序号」当引擎下标 ⇒ 用户在游戏里改过出场顺序后，整排配装错位
     * （精灵 A 的技能/个体挂到精灵 B 上）。现在对位键 = **formId（不可伪造）> 归一名字**：
     * 对不上的槽留空占位（不猜，L1-019）；`lineupNames/lineupFormIds` 为空 = 保持队伍槽序。
     */
    private suspend fun convertTeamToSaved(
        team: com.loyshowdown.core.data.model.Team,
        lineupNames: List<String>,
        lineupFormIds: List<String>,
        source: String,
    ): ResolvedMyTeam? {
        val ctx = appContext ?: return null
        val petRepo = orgEntryPoint(ctx).petRepository()
        val slotConfigs = try {
            com.loyshowdown.core.data.model.TeamMatcher.resolveSlots(team, petRepo)
        } catch (e: Exception) {
            android.util.Log.w("LoyFloating", "队伍槽位解析失败「${team.name}」: ${e.message}")
            return null
        }
        fun placeholder() = com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet(
            name = "", displayName = null, formId = "", formName = "",
            skills = emptyList(), hpPercent = null, confidence = 0.0,
        )
        val pets = MutableList(SLOT_COUNT) { placeholder() }
        val configs = mutableMapOf<Int, EnemyPetConfig>()
        val hasLineup = lineupFormIds.any { it.isNotBlank() } || lineupNames.any { it.isNotBlank() }
        val teamIndices = slotConfigs.indices.filter { slotConfigs[it].petName.isNotBlank() }
        val targetFor = IntArray(slotConfigs.size) { -1 }
        var eliminated = 0
        if (!hasLineup) {
            teamIndices.forEach { targetFor[it] = it }
        } else {
            val used = mutableSetOf<Int>()
            // ① formId（不可伪造）② 归一名字——**都要求唯一命中**（重复 = 不猜）
            for (teamIndex in teamIndices) {
                val cfg = slotConfigs[teamIndex]
                val byForm = if (cfg.formId.isNotBlank()) {
                    lineupFormIds.indices.filter {
                        lineupFormIds[it].isNotBlank() && lineupFormIds[it] == cfg.formId
                    }
                } else {
                    emptyList()
                }
                val byName = lineupNames.indices.filter {
                    lineupNames[it].isNotBlank() &&
                        protocolNormName(lineupNames[it]) == protocolNormName(cfg.petName)
                }
                val hit = (byForm.takeIf { it.size == 1 } ?: byName.takeIf { it.size == 1 })?.first()
                if (hit != null && used.add(hit)) {
                    targetFor[teamIndex] = hit
                }
            }
            // ③ **消除法**（昵称场景；近似，DBT-DATA-046）：玩家给某只改名后，该槽协议名
            // 不是物种名 ⇒ 逐名对位必然失败。仅当「队伍非空槽数 == 名单非空槽数」且
            // 「恰好 1 个队伍槽未对位 + 恰好 1 个名单槽空着」时，把剩下的配给剩下的——
            // 这是唯一解，不是猜测；多空槽一律不对位（防配装错挂）。
            val unmatchedTeam = teamIndices.filter { targetFor[it] < 0 }
            val freeLineup = (0 until SLOT_COUNT).filter {
                it !in used && lineupNames.getOrNull(it)?.isNotBlank() == true
            }
            val lineupCount = lineupNames.count { it.isNotBlank() }
            if (unmatchedTeam.size == 1 && freeLineup.size == 1 &&
                lineupCount == teamIndices.size
            ) {
                targetFor[unmatchedTeam[0]] = freeLineup[0]
                used.add(freeLineup[0])
                eliminated = 1
            }
        }
        var validCount = 0
        var unmatched = 0
        for (teamIndex in teamIndices) {
            val cfg = slotConfigs[teamIndex]
            val targetIndex = targetFor[teamIndex]
            if (targetIndex < 0 || targetIndex >= SLOT_COUNT) {
                unmatched += 1
                continue
            }
            val form = cfg.formId.takeIf { it.isNotBlank() }?.let {
                try { petRepo.getPetById(it) } catch (e: Exception) { null }
            }
            if (form == null) {
                unmatched += 1
                continue
            }
            val displayName = lineupNames.getOrNull(targetIndex)?.takeIf { it.isNotBlank() }
                ?: cfg.petName
            pets[targetIndex] = com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet(
                name = cfg.petName,
                displayName = displayName,
                formId = form.id,
                formName = form.formName,
                skills = emptyList(), // 技能经 configs.skillNames 注入（单一通道）
                hpPercent = null,
            )
            configs[targetIndex] = EnemyPetConfig(
                petFormUid = form.id,
                natureName = cfg.natureName,
                ivs = IntArray(6) { cfg.ivs.getOrElse(it) { 0 } },
                skillNames = cfg.skillNames,
                bloodlineType = cfg.bloodlineType,
                bloodlineElement = cfg.bloodlineElement,
            )
            validCount++
        }
        if (validCount == 0) {
            android.util.Log.w("LoyFloating", "队伍「${team.name}」无可用配置槽（空槽/随机槽/对位失败）——不带入")
            return null
        }
        if (unmatched > 0) {
            android.util.Log.w(
                "LoyFloating",
                "队伍「${team.name}」按名单对位：就位 $validCount 槽 / 未对位 $unmatched 槽" +
                    "（以名单槽序为准，未对位槽缺席——不猜）",
            )
        }
        if (eliminated > 0) {
            android.util.Log.w(
                "LoyFloating",
                "队伍「${team.name}」1 槽按**消除法**对位（疑似昵称；DBT-DATA-046）",
            )
        }
        android.util.Log.i(
            "LoyFloating",
            "阵容代入（$source）：「${team.name}」配置槽 $validCount/${team.slots.size} " +
                "名单槽序=${if (hasLineup) "按名单重排" else "队伍原序"}",
        )
        // 共鸣魔法：Team 只存 itemId，引擎要的是名称/类型键（愿力强化 / 进化之力 / 光合治愈）。
        // 反查失败 ⇒ null（不猜；面板合法动作里就不会出现共鸣/愿力冲击）。
        val resonanceName = com.loyshowdown.core.data.model.ResonanceMagics
            .byItemId(team.resonanceMagicItemId)?.name
        return ResolvedMyTeam(
            pets, configs,
            teamName = team.name,
            source = source,
            resonanceMagic = resonanceName,
        )
    }

    /** 加载选中出战队伍并转换（非协议路径的兼容入口，保持队伍槽序）。 */
    suspend fun resolveSavedMyTeam(): ResolvedMyTeam? {
        val team = loadSelectedTeam() ?: return null
        return convertTeamToSaved(team, emptyList(), emptyList(), "已保存出战队伍")
    }

    /**
     * 协议模式我方阵容解析（Windows `tryAutoImportTeam` + `reorderImportedByRoster` 同口径）。
     *
     * 选队阶梯（自高到低）：① 名单名集合精确命中 6/6 的唯一队 ⇒ 自动代入；② 同分多队 ⇒
     * 取最近代入过的队 > 首支（留痕）；③ 无精确命中 ⇒ 已保存出战队伍；④ 都没有 ⇒ null
     * （回落协议名单裸跑，留痕——不静默）。
     */
    suspend fun resolveMyTeamForProtocol(
        lineupNames: List<String>,
        lineupFormIds: List<String>,
        extraMatchNames: List<String> = emptyList(),
    ): ResolvedMyTeam? {
        val ctx = appContext ?: return null
        val ep = orgEntryPoint(ctx)
        val petRepo = ep.petRepository()
        val teamRepo = ep.teamRepository()
        val wanted = (lineupNames + extraMatchNames)
            .map { protocolNormName(it) }
            .filter { it.isNotBlank() }
            .toSet()
        val selected = loadSelectedTeam()
        var teams = try {
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { teamRepo.loadAllTeams() }
        } catch (e: Exception) {
            android.util.Log.w("LoyFloating", "队伍库读取失败（自动代入跳过）: ${e.message}")
            emptyList()
        }
        // 本机库为空 ⇒ 先在 2.5s 内拉一次云端（别端保存的队伍），再重新读；
        // 超时/失败不阻断引擎启动（回落到「未代入」明示）。
        if (teams.isEmpty()) {
            val synced = kotlinx.coroutines.withTimeoutOrNull(2_500L) {
                runCatching { ep.teamSyncRepository().syncNow() }.isSuccess
            } == true
            if (synced) {
                teams = runCatching {
                    kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                        teamRepo.loadAllTeams()
                    }
                }.getOrDefault(emptyList())
                android.util.Log.i(
                    "LoyFloating",
                    "阵容库为空 → 已拉取云端合并: 本地现有 ${teams.size} 支",
                )
            }
        }
        // 名字候选 ≥6 才尝试匹配（并集口径，允许 >6——见下方 exact 判定注释）。
        if (wanted.size >= 6 && teams.isNotEmpty()) {
            val scored = teams.map { team ->
                val slots = try {
                    com.loyshowdown.core.data.model.TeamMatcher.resolveSlots(team, petRepo)
                } catch (e: Exception) {
                    emptyList()
                }
                val names = slots.map { it.petName }.filter { it.isNotBlank() }
                    .map { protocolNormName(it) }
                val overlap = names.count { it in wanted }
                // **不能要求 wanted.size == 6**（2026-10-24 实机：本地 1 支队伍却仍不代入）：
                // wanted 是「名单昵称 ∪ 图鉴物种名 ∪ creature 名」的并集，昵称与物种名不同时
                // 天然 >6（实机 7 只）⇒ 等式恒假。判定只应看「队伍 6 名是否全被名单覆盖」。
                val exact = names.size == 6 && overlap == 6
                Triple(team, exact, overlap)
            }
            val exactTeams = scored.filter { it.second }.map { it.first }
            if (exactTeams.size == 1) {
                lastAutoImportedTeamId = exactTeams[0].id
                return convertTeamToSaved(exactTeams[0], lineupNames, lineupFormIds, "自动匹配")
            }
            if (exactTeams.size > 1) {
                val pick = exactTeams.find { it.id == lastAutoImportedTeamId } ?: exactTeams[0]
                android.util.Log.i(
                    "LoyFloating",
                    "自动代入歧义（${exactTeams.size} 支同名名单队）：取「${pick.name}」（可手动更换）",
                )
                lastAutoImportedTeamId = pick.id
                return convertTeamToSaved(pick, lineupNames, lineupFormIds, "自动匹配(歧义)")
            }
            // ④ 近匹配 5/6（**昵称场景，近似，DBT-DATA-046**）：玩家给某只改名后，该槽的
            // 协议名不是物种名，逐名只能命中 5 个。唯一一支 5/6 的队伍 ⇒ 剩下那个未对位
            // 槽由消除法补（`convertTeamToSaved` ③）；多支 5/6 ⇒ 歧义，不代入。
            val nearFive = scored.filter { it.third == 5 }.map { it.first }
            if (nearFive.size == 1) {
                lastAutoImportedTeamId = nearFive[0].id
                android.util.Log.w(
                    "LoyFloating",
                    "阵容**近匹配(5/6)**代入：「${nearFive[0].name}」——1 槽疑似昵称，" +
                        "按消除法对位（近似，DBT-DATA-046）",
                )
                return convertTeamToSaved(nearFive[0], lineupNames, lineupFormIds, "近匹配(5/6)")
            }
            val near = scored.filter { it.third >= 4 }.maxByOrNull { it.third }
            if (near != null) {
                android.util.Log.i(
                    "LoyFloating",
                    "自动代入未命中：名单[${wanted.joinToString("、")}] 与「${near.first.name}」" +
                        "重合 ${near.third}/6（非精确 ⇒ 不擅自代入，可用已保存出战队伍）",
                )
            }
        }
        if (selected != null) {
            return convertTeamToSaved(selected, lineupNames, lineupFormIds, "已保存出战队伍")
        }
        if (teams.isEmpty()) {
            // 数据层事实（2026-10-24 实机定案）：Android 队伍库是**设备本地库**，云端同步
            // 尚未接入（`TeamApi.syncTeams` 无调用方）⇒ 在 Windows 上配置的队伍不会出现在手机上。
            // 此时「阵容没代入」不是匹配逻辑问题，面板必须把原因说清楚。
            android.util.Log.w(
                "LoyFloating",
                "阵容未代入：本机队伍库为空（0 支）——请先在「队伍」页导入阵容码/新建队伍；" +
                    "引擎本次用协议名单 + 0x131a 真实技能裸跑（技能仍为真值，个体/性格/血脉缺省）",
            )
            com.loyshowdown.app.capture.ProtocolTeamImport.publishNote(
                "未代入：本机队伍库为空（0 支）——队伍页导入/新建后自动匹配",
            )
            return null
        }
        android.util.Log.w(
            "LoyFloating",
            "阵容未代入：无精确匹配队伍且未选择出战队伍（名单 ${wanted.size} 只，本地 ${teams.size} 支）" +
                "——引擎用协议名单裸跑",
        )
        com.loyshowdown.app.capture.ProtocolTeamImport.publishNote("未代入：无 6/6 精确匹配的队伍")
        return null
    }

    // ── 批3b-2b：协议引擎自动启动（触发点，原 host）────────────────────────

    /**
     * 协议模式自动启动引擎（ADR-183 批4 补）：BATTLE 态且引擎未活跃时，用协议 roster
     * （0x132c 物种+形态）构造引擎入参——**不依赖用户在首发面板点「确认」**。
     *
     * 迁入原因（ADR-298 批3）：原实现在 Activity，`engineScope` 随 Activity 销毁取消 ⇒
     * 对局中 Activity 被回收后，"该不该起引擎"的判断也随之停止（面板永远引擎未就绪）。
     * 本方法只做**触发与协议入参组装**（probe + petRepository，均进程级），启动动作
     * 仍经 [Host.startBattleEngineAfterStarterSelect]（入参收集与展示反应未下沉）。
     *
     * 幂等：引擎已活跃 / 本纪元已执行过 ⇒ 跳过；名单未到 ⇒ 不置纪元标记、下一拍重试。
     */
    fun ensureProtocolEngineStarted(epoch: Long) {
        val ctx = appContext ?: return
        val em = engineManager(ctx)
        if (em.isActive || protocolEngineEpoch == epoch) return
        val probe = ProtocolCaptureProbe.state.value
        if (!probe.running) return
        // roster 未到时的兜底：用名单昵称（0x3bc/0x1316）构造引擎入参——昵称通常就是
        // 物种名，formId 由名字反查（形态缺省）。0x132c 在部分对局整局不到（实机 2026-10-23），
        // 若死等 roster 则引擎永不启动（面板恒「引擎未就绪」）。
        val rosterIsEmpty = probe.myRoster.isEmpty()
        val myNick = probe.myLineup.split(' ').filter { it.isNotBlank() }
        if (rosterIsEmpty && myNick.isEmpty()) {
            android.util.Log.i("LoyFloating", "协议引擎自动启动: 等待名单（roster/0x1316 均未到，epoch=$epoch）")
            return
        }
        protocolEngineEpoch = epoch
        sessionScope.launch {
            try {
                val petRepo = orgEntryPoint(ctx).petRepository()
                // 名单昵称（0x3bc/0x1316）按槽兜底：0x132c 的物种名依赖图鉴反查，库未就绪或
                // confId 未收录时为空——旧实现因此在 toPets 里被过滤成空列表并**静默返回**，
                // 纪元标记却已消耗 ⇒ 引擎永不启动（实机「引擎未就绪」根因之一）。
                val enemyNick = probe.enemyLineup.split(' ').filter { it.isNotBlank() }
                suspend fun toPets(
                    rows: List<ProtocolCaptureProbe.RosterRow>,
                    nicknames: List<String>,
                ): List<com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet> =
                    rows.sortedBy { it.slot }.mapNotNull { row ->
                        val name = row.name.takeIf { it.isNotBlank() }
                            ?: nicknames.getOrNull(row.slot - 1).orEmpty()
                        if (name.isBlank()) return@mapNotNull null
                        val formId = runCatching {
                            petRepo.findFormIdByName(name, row.form)
                        }.getOrDefault("")
                        com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet(
                            name = name,
                            displayName = row.form.takeIf { it.isNotBlank() },
                            formId = formId,
                            formName = row.form,
                            skills = emptyList(),
                            hpPercent = null,
                            confidence = if (formId.isBlank()) 0.5 else 1.0,
                        )
                    }
                /** 名单昵称 → 槽序 rows（roster 缺席时的兜底；form 未知 = 空串，不猜）。 */
                fun nickRows(nicknames: List<String>): List<ProtocolCaptureProbe.RosterRow> =
                    nicknames.mapIndexed { index, name ->
                        ProtocolCaptureProbe.RosterRow(
                            side = "",
                            slot = index + 1,
                            clusterId = 0L,
                            name = name,
                            form = "",
                            types = emptyList(),
                            hp = 0,
                            hpMax = 0,
                            state = 3,
                        )
                    }
                // **部分 roster 不能当完整名单**（2026-10-26 实机：0x132c 先到 1 条敌方时
                // 旧实现走 roster 分支 ⇒ 引擎收到 enemy=1，直接开局失败，战斗卡永远不出）。
                // 只有 ≥6 才采信 roster；不足 6 时优先用 0x3bc/0x1316 的槽序昵称，仍不足
                // 才回退已有 roster（交给引擎的防呆判定，不伪造）。
                val myRosterComplete = probe.myRoster.size >= 6
                val myPets = if (!myRosterComplete && myNick.isNotEmpty()) {
                    toPets(nickRows(myNick), myNick)
                } else {
                    toPets(probe.myRoster, myNick)
                }
                if (myPets.isEmpty()) {
                    android.util.Log.w(
                        "LoyFloating",
                        "协议引擎自动启动: 我方名单为空（roster=${probe.myRoster.size} " +
                            "昵称=${myNick.size}）⇒ 下一拍重试",
                    )
                    protocolEngineEpoch = -1 // 不消耗纪元：下一拍重试
                    return@launch
                }
                val enemyRosterComplete = probe.enemyRoster.size >= 6
                val enemyPets = if (!enemyRosterComplete && enemyNick.isNotEmpty()) {
                    toPets(nickRows(enemyNick), enemyNick)
                } else {
                    toPets(probe.enemyRoster, enemyNick)
                }
                android.util.Log.i(
                    "LoyFloating",
                    "协议引擎入参来源: myRoster=${probe.myRoster.size}($myRosterComplete) " +
                        "enemyRoster=${probe.enemyRoster.size}($enemyRosterComplete) " +
                        "myNick=${myNick.size} enemyNick=${enemyNick.size}",
                )
                // 未确认过 ⇒ 纠正字段以协议 roster 兜底（确认路径的产物优先，不覆盖）。
                if (correctedMyTeam == null) correctedMyTeam = myPets
                if (correctedEnemyTeam.isNullOrEmpty()) correctedEnemyTeam = enemyPets
                protocolSyntheticResult =
                    com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognitionResult(
                        myTeam = myPets,
                        enemyTeam = enemyPets,
                        sceneType = "starter_select",
                        tier = if (enemyPets.isEmpty()) "master_below" else "unknown",
                        confidence = 1.0,
                        ocrText = "",
                        elapsedMs = 0,
                    )
                android.util.Log.i(
                    "LoyFloating",
                    "协议引擎自动启动: my=${myPets.size} enemy=${enemyPets.size} " +
                        "formId缺失=${myPets.count { it.formId.isBlank() }}（epoch=$epoch）",
                )
                host?.startBattleEngineAfterStarterSelect(myWentFirst = null)
            } catch (e: Exception) {
                android.util.Log.w("LoyFloating", "协议引擎自动启动失败: ${e.message}")
                protocolEngineEpoch = -1 // 允许下一拍重试
            }
        }
    }

    // ── 批3b-1：引擎启动编排（原 Activity.startBattleEngineAfterStarterSelect）──

    /** 引擎启动纯入参（UI/VM 侧只负责收集，本对象负责合并与启动）。 */
    data class StartBattleEngineRequest(
        /** 识别产物里的我方队伍（面板确认为空时作兜底底座）。 */
        val myPetsFallback: List<com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet>,
        val enemyPets: List<com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet>,
        /** 广场配装（敌方）；空表 = 无配置起引擎，后续由协议补槽。 */
        val enemyConfigs: Map<Int, EnemyPetConfig> = emptyMap(),
        /** 已保存/自动匹配的队伍（可为 null = 未代入）。 */
        val importedPets: List<com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet>? = null,
        val importedConfigs: Map<Int, EnemyPetConfig> = emptyMap(),
        val importedResonanceMagic: String? = null,
        val myStarterIndex: Int = 0,
        val enemyStarterIndex: Int = 0,
        val myWentFirst: Boolean? = null,
        val tier: String = "unknown",
    )

    /**
     * 我方引擎入参合并（批3b-1 从 MainActivity 迁入，逐条保留口径）：
     *
     * - 底座优先级：面板确认产物 > 已保存队伍 > 识别结果；
     * - 已保存队伍只补**空槽**（formId 为空才填），不覆盖确认产物；
     * - 配置与 pets 同源校验：formId 不一致的配置丢弃（防「配装挂到别的精灵」）。
     */
    fun mergeEngineMyPets(
        corrected: List<com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet>?,
        correctedConfigs: Map<Int, EnemyPetConfig>,
        importedPets: List<com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet>?,
        importedConfigs: Map<Int, EnemyPetConfig>,
        fallbackPets: List<com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet>,
    ): Pair<List<com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet>, Map<Int, EnemyPetConfig>> {
        val pets = (corrected ?: importedPets ?: fallbackPets).toMutableList()
        val configs = if (corrected != null) correctedConfigs.toMutableMap() else mutableMapOf()
        if (importedPets != null) {
            for (index in 0 until minOf(6, pets.size)) {
                val filled = pets[index].formId.isNotBlank()
                val importedPet = importedPets.getOrNull(index)
                if (!filled && importedPet != null && importedPet.formId.isNotBlank()) {
                    pets[index] = importedPet
                }
            }
            for ((index, cfg) in importedConfigs) {
                if (index >= pets.size) continue
                val petForm = pets[index].formId
                if (petForm.isBlank()) continue
                if (configs[index] == null && petForm == importedPets.getOrNull(index)?.formId) {
                    configs[index] = cfg
                }
            }
        }
        // 配置与 pets 同源校验：formId 不一致的配置丢弃（防「配装挂到别的精灵」）。
        val checked = configs.filter { (index, cfg) ->
            index < pets.size && pets[index].formId.isNotBlank() &&
                (cfg.petFormUid.isBlank() || cfg.petFormUid == pets[index].formId)
        }
        return pets to checked
    }

    /**
     * 启动战斗引擎（合并入参 → `startEngine` → 置引擎活跃 → 上传闸门置位）。
     *
     * 返回引擎快照（null = 启动失败，调用方负责提示与只读降级）。
     * **不触碰任何 View**：展示反应仍由调用方做（批3b-2 再决定是否下沉）。
     */
    suspend fun startBattleEngine(req: StartBattleEngineRequest): OverlayState? {
        val ctx = appContext ?: return null
        val (myPets, myConfigs) = mergeEngineMyPets(
            corrected = correctedMyTeam,
            correctedConfigs = correctedMyConfigs,
            importedPets = req.importedPets,
            importedConfigs = req.importedConfigs,
            fallbackPets = req.myPetsFallback,
        )
        val state = engineManager(ctx).startEngine(
            myPets = myPets,
            enemyPets = req.enemyPets,
            myStarterIndex = req.myStarterIndex,
            enemyStarterIndex = req.enemyStarterIndex,
            enemyConfigs = req.enemyConfigs,
            myConfigs = myConfigs,
            myWentFirst = req.myWentFirst,
            tier = req.tier,
            myResonanceMagic = req.importedResonanceMagic,
        )
        if (state != null) {
            // ADR-514 P1：新引擎会话 = 新局，上一会话的 seed 槽记录作废。
            seededEnemyBeliefSlots.clear()
            // ADR-514 P1 复核：起引擎即挂载可见名单命中槽（大师以上 req.enemyConfigs
            // 直接进引擎，原先全程不 seed ⇒ belief 预设缺席）。键 = 敌方槽下标 Map，
            // 与补槽链共用同一 gate（L1/L2 + nature 三段 + ivs 完整 + ivDerived==false）。
            req.enemyConfigs.forEach { (slot, config) ->
                maybeSeedEnemyBelief(slot = slot, config = config)
            }
            // 引擎活跃 = 对局中：上传闸门置位（对局结束点统一释放）。
            service?.setEngineActive(true)
            runCatching { orgEntryPoint(ctx).sampleContributor().uploadSuppressed = true }
        }
        return state
    }

    // ── 批3c：敌方配置匹配单点 + 名单补槽（原 host / Activity）────────────

    @Volatile
    private var enemyConfigMatcherRef: EnemyConfigMatcher? = null

    /**
     * 敌方配置匹配器（进程唯一实例）。
     *
     * Activity 与服务共享同一份缓存——两侧各建一份会重复请求广场模板与 PVP 使用率。
     */
    fun enemyConfigMatcher(context: android.content.Context): EnemyConfigMatcher =
        enemyConfigMatcherRef ?: synchronized(this) {
            enemyConfigMatcherRef ?: run {
                val ep = orgEntryPoint(context)
                EnemyConfigMatcher(
                    ep.formationTemplateApi(),
                    ep.petRepository(),
                    context.applicationContext,
                ).also { enemyConfigMatcherRef = it }
            }
        }

    /** 补槽签名（纪元 + 名单），并发在飞时跳过（原 Activity 字段迁入）。 */
    @Volatile
    private var protocolEnemyRosterEpoch: Long = -1L
    @Volatile
    private var protocolEnemyRosterKey: String = ""
    private var protocolEnemyRosterJob: Job? = null

    /**
     * **协议敌方名单晚到 → 引擎补槽 + 广场配装匹配**（ADR-183 实机修复，批3c 迁入）。
     *
     * 症状：协议行已有敌方精灵与技能，但配置推断/速度线（读引擎快照）全空。
     * 根因：开局敌方名单常为占位槽，名单晚到后**没有补槽路径**（`ensureProtocolEngineStarted`
     * 按 `isActive` 早退；视觉增量匹配在协议模式下被禁止）。
     *
     * 口径逐条保留：身份只认协议（0x132c > creature 块 > 0x3bc 昵称，不引入视觉）；
     * 配装走与大师以上同源的广场匹配；只补**仍为占位**的槽；匹配失败不写签名、下拍重试；
     * 名字反查不到留空占位（保槽位，不猜形态）。
     *
     * 迁入原因（ADR-298 批3）：原实现在 Activity，`engineScope` 随 Activity 销毁取消 ⇒
     * 对局中 Activity 被回收后敌方槽永远停在占位（速度线/配置推断全未知）。
     */
    fun maybeProtocolEnemyRosterFill(probe: ProtocolCaptureProbe.State) {
        val ctx = appContext ?: return
        val em = engineManager(ctx)
        if (!em.isActive) return
        // 换局失效：新对局敌方名单可能与上一局完全相同，签名必须随纪元清空。
        if (probe.epoch != protocolEnemyRosterEpoch) {
            protocolEnemyRosterEpoch = probe.epoch
            protocolEnemyRosterKey = ""
            // ADR-514 P1：换局（纪元推进）⇒ 上一局 seed 槽记录作废（禁跨局重挂）。
            seededEnemyBeliefSlots.clear()
        }
        // 观战局没有「敌方」语义（ADR-221）：不补槽、不推断。
        if (probe.viewMode == "spectate") return
        val slots = em.sideFormIds(sideIdx = 1)
        if (slots.isEmpty()) return
        val rows = probe.enemyRoster.sortedBy { it.slot }
        val nick = probe.enemyLineup.split(' ').filter { it.isNotBlank() }
        // `creature_enemy` = 0x131a/0x1316 的 creature 块（槽序保位，空串 = 该帧没带）。
        // 实机取证（2026-11-03 21:38）：`enemyLineup` 整局只有 1 个名字（0x3bc 敌方段解析
        // 不全），而 creature 块能给出多只 ⇒ 不接这条就等于 5 个槽永远是占位。
        val creature = probe.creatureEnemy
        if (rows.isEmpty() && nick.isEmpty() && creature.none { it.isNotBlank() }) return
        // 槽序口径：协议槽 1..6 ↔ 引擎敌方下标 0..5（与 startEngine 的名单下发同源）。
        // 名字优先级：0x132c roster（物种名）> creature 块 > 0x3bc 昵称。
        val bySlot: List<Pair<String, String>> = (0 until 6).map { i ->
            val row = rows.firstOrNull { it.slot == i + 1 }
            val name = row?.name?.takeIf { it.isNotBlank() }
                ?: creature.getOrNull(i)?.takeIf { it.isNotBlank() }
                ?: nick.getOrNull(i).orEmpty()
            name to row?.form.orEmpty()
        }
        val pendingSlots = (0 until 6).filter { i ->
            slots.getOrNull(i).orEmpty().isBlank() && bySlot[i].first.isNotBlank()
        }
        if (pendingSlots.isEmpty()) return
        val key = bySlot.joinToString("|") { "${it.first}#${it.second}" }
        if (key == protocolEnemyRosterKey) return
        if (protocolEnemyRosterJob?.isActive == true) return
        protocolEnemyRosterJob = sessionScope.launch {
            try {
                val petRepo = orgEntryPoint(ctx).petRepository()
                val pets: List<com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet> =
                    bySlot.map { (name, form) ->
                        val blank = com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet(
                            name = "", displayName = null, formId = "", formName = "",
                            skills = emptyList(), hpPercent = null, confidence = 0.0,
                        )
                        if (name.isBlank()) return@map blank
                        val formId = runCatching { petRepo.findFormIdByName(name, form) }
                            .getOrDefault("")
                        if (formId.isBlank()) {
                            android.util.Log.w(
                                "LoyFloating",
                                "协议敌方补槽：名字反查不到形态（name=$name form=$form）→ 该槽不补（不猜）",
                            )
                            // 保槽位：空白条目占位，Map 下标仍 = 槽下标（子列表会错位）。
                            return@map blank
                        }
                        com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet(
                            name = name,
                            displayName = form.takeIf { it.isNotBlank() },
                            formId = formId,
                            formName = form,
                            skills = emptyList(),
                            hpPercent = null,
                            confidence = 1.0,
                        )
                    }
                if (pets.none { it.formId.isNotBlank() }) return@launch
                // 广场配装匹配（整队一次；保长 6 ⇒ Map 下标 = 槽下标）
                val matched = runCatching {
                    enemyConfigMatcher(ctx).matchEnemyConfigs(pets)
                }.getOrNull()
                if (matched == null) {
                    android.util.Log.w("LoyFloating", "协议敌方补槽：配装匹配失败 → 本拍不写签名，下拍重试")
                    return@launch
                }
                if (matched.isNotEmpty()) latestEnemyConfigs = matched
                // 只补仍为占位的槽（重新取一次，任务在飞期间可能已被别的路径补过）
                val nowSlots = em.sideFormIds(sideIdx = 1)
                var filled = 0
                for (i in pendingSlots) {
                    val pet = pets.getOrNull(i) ?: continue
                    if (pet.formId.isBlank()) continue
                    if (nowSlots.getOrNull(i).orEmpty().isNotBlank()) continue
                    if (em.upsertSidePet(sideIdx = 1, petIdx = i, pet = pet, config = matched[i])) {
                        filled++
                        // ADR-514 P1：补槽同步把 L1/L2 真实配置 seed 进敌方信念（预设档；
                        // FALLBACK / 字段不全不猜）。失败只留日志，不中断补槽链。
                        maybeSeedEnemyBelief(slot = i, config = matched[i])
                    }
                }
                protocolEnemyRosterKey = key
                android.util.Log.i(
                    "LoyFloating",
                    "协议敌方补槽：名单=$key 待补=${pendingSlots.map { it + 1 }} " +
                        "配装命中=${matched.size} 补入=$filled → 速度/配置推断可用",
                )
            } catch (e: Exception) {
                android.util.Log.w("LoyFloating", "协议敌方补槽异常: ${e.message}", e)
            }
        }
    }

    /**
     * ADR-514 P1：协议敌方补槽命中配置 → 同步 seed 引擎信念（仅属性维）。
     *
     * 口径：
     * - 档位：仅 [EnemyConfigSource.TEMPLATE_L1] / [EnemyConfigSource.SINGLE_L2] 可挂
     *   （source = `formation-l1` / `plaza-l2`）；`FALLBACK`（图鉴/使用率推测，ADR-263
     *   停发档）不挂；
     * - 字段：性格须为引擎严格三段式「名 增+ 减-」（空格 split 恰 3 段，裸名不补后缀、
     *   不猜）；六维 ivs 须齐 6 项且各在 0..=60（与引擎校验同口径，matcher 已存内部值）；
     * - 失败（[FfiBeliefSeedException] / 其他异常）：日志留痕，不中断补槽循环；
     * - 防重挂：同槽本局只 seed 一次（先登记再调用）；矛盾 ≥2 次被引擎弃置（ADR-514 D3）
     *   后本局不重挂，避免重复 seed 清零 `seed_contradictions` 并覆盖观测收窄解。
     */
    private suspend fun maybeSeedEnemyBelief(slot: Int, config: EnemyPetConfig?) {
        if (slot in seededEnemyBeliefSlots) return
        val spec = enemyBeliefSeedSpec(config)
        if (spec == null) {
            android.util.Log.i(
                "LoyFloating",
                "ADR-514 信念 seed 跳过：槽=${slot + 1} source=${config?.source} " +
                    "nature=${config?.natureName} ivs=${config?.ivs?.contentToString()}（不猜）",
            )
            return
        }
        // 同槽只挂一次：矛盾弃置后本局不重挂（ADR-514 D3）。
        seededEnemyBeliefSlots.add(slot)
        try {
            val resp = withContext(Dispatchers.IO) {
                battleSeedEnemyBelief(
                    side = 1u,
                    petSlot = slot.toUInt(),
                    nature = spec.nature,
                    ivHp = spec.ivHp,
                    ivAttack = spec.ivAttack,
                    ivMagicAttack = spec.ivMagicAttack,
                    ivDefense = spec.ivDefense,
                    ivMagicDefense = spec.ivMagicDefense,
                    ivSpeed = spec.ivSpeed,
                    source = spec.source,
                )
            }
            android.util.Log.i(
                "LoyFloating",
                "ADR-514 信念 seed 成功：槽=${slot + 1} source=${spec.source} resp=$resp",
            )
        } catch (e: FfiBeliefSeedException) {
            android.util.Log.w(
                "LoyFloating",
                "ADR-514 信念 seed 失败：槽=${slot + 1} source=${spec.source} msg=${e.message}",
                e,
            )
        } catch (e: Exception) {
            android.util.Log.w(
                "LoyFloating",
                "ADR-514 信念 seed 异常：槽=${slot + 1} source=${spec.source} ${e.message}",
                e,
            )
        }
    }

    // ── 批3a：合法动作缓存 / 自动记录开关（原 host，纯会话侧）───────────────

    /**
     * 刷新合法动作缓存（ADR-243）。
     *
     * 输入签名 = 引擎回合号 + 协议回合号；签名不变则不重算（每拍调用）。
     * 引擎未活跃时清空（面板须显示「无合法动作」而不是上一局的残留）。
     */
    fun refreshLegalActions() {
        val ctx = appContext ?: return
        val em = engineManager(ctx)
        if (!em.isActive) {
            if (legalActionsCache.isNotEmpty()) {
                legalActionsCache = emptyList()
                legalActionsKey = ""
            }
            return
        }
        val key = "${em.overlayState.value.turn}|${ProtocolCaptureProbe.state.value.roundNo}"
        if (key == legalActionsKey) return
        legalActionsKey = key
        val json = runCatching { legalActionsJson(0) }.getOrNull()
        legalActionsCache = parseLegalActions(json)
    }

    /** 自动记录开关（原 host.disableAutoTracking 的唯一实现，服务直调）。 */
    fun setAutoRecordEnabled(enabled: Boolean) {
        service?.setAutoRecordEnabled(enabled)
    }

    // ── 批2：推断/速度线装配（原 MainActivity.lifecycleScope）──────────────

    /** 去抖的推断页模型重建任务（会话作用域；Activity 销毁不再中断）。 */
    private var inferenceBuildJob: Job? = null

    /**
     * 装配推断页/速度线模型（去抖 350ms）并回灌浮窗。
     *
     * ADR-298 批2：原实现跑在 Activity `lifecycleScope`——Activity 被系统回收后
     * 推断页/速度线停止刷新（批1 已知代价，实机损失的是「主动去看敌情」的能力）。
     * 迁入会话作用域后，Activity 任意销毁/重建都不影响。
     *
     * 去抖原因不变：模型构建要查技能目录，逐帧调用浪费；签名过滤仍在窗口层。
     */
    fun scheduleInferenceBuild(state: OverlayState) {
        inferenceBuildJob?.cancel()
        val ctx = appContext ?: return
        inferenceBuildJob = sessionScope.launch {
            kotlinx.coroutines.delay(350)
            val em = engineManager(ctx)
            val model = runCatching { em.buildInferenceModel(state) }
                .onFailure { android.util.Log.w("LoyFloating", "推断页模型装配失败: $it") }
                .getOrNull()
            service?.renderInferenceModel(model)
            val speed = runCatching { em.buildSpeedPageModel(state) }
                .onFailure { android.util.Log.w("LoyFloating", "速度线模型装配失败: $it") }
                .getOrNull()
            service?.renderSpeedPage(speed)
        }
    }

    // ── 批2：阵亡补位窗口（原 MainActivity，双源互证）──────────────────────

    private var forcedSwitchJob: Job? = null

    /**
     * 协议侧最近一条**我方阵亡**行（名字 + 时刻 µs）；null = 无。
     *
     * 只在本回合桶 + 最近一个已收束回合里找，避免把上一局的阵亡当成当前窗口
     * （L1-019）。名字解析不到就留空串——面板显示「等待引擎补位请求」，**不猜**。
     *
     * ADR-351 P3 B6：检测改用**结构化行**（kind=death + 我方侧〔targetSide，缺席回落
     * roster 簇侧——与 Rust 同一回退源〕），不再从成文文案正则反解；名字按 Rust 句式
     * 契约（`panel_display::format_row` death 分支 `我方{name} 阵亡`）剥定界前后缀取得。
     */
    private fun protocolRecentFaint(): Pair<String, Long>? {
        val probe = ProtocolCaptureProbe.state.value
        val rounds = probe.protocolRounds
        if (rounds.isEmpty()) return null
        val rows = (rounds.firstOrNull { it.current }?.rows.orEmpty()) +
            (rounds.firstOrNull { !it.current }?.rows.orEmpty())
        val clusterSides = (probe.myRoster + probe.enemyRoster)
            .filter { it.clusterId > 0 && it.side.isNotBlank() }
            .associate { it.clusterId to it.side }
        val row = rows.lastOrNull { r ->
            r.kind == "death" &&
                (r.targetSide == "my" || (r.targetSide.isBlank() && clusterSides[r.targetCluster] == "my"))
        } ?: return null
        val text = row.text
        val name = if (text.startsWith("我方") && text.endsWith(" 阵亡")) {
            text.removePrefix("我方").removeSuffix(" 阵亡")
        } else {
            "" // 快照缺证回退行（"—"）等非成文形态：不猜名字
        }
        return name to row.tWallUsec
    }

    /**
     * 刷新补位窗口（ADR-244 D3 双源：引擎 `pending_switch` ∪ 协议阵亡）。
     *
     * - 两源都不到 ⇒ 清缓存（面板撤下，常规军师恢复）；
     * - 引擎到 ⇒ 拉候选估值（协议侧只作 deadPet 兜底与 source 标注）；
     * - 只有协议到 ⇒ 出「已捕捉到阵亡信号，等待引擎补位请求」。
     *
     * ADR-298 批2：原实现跑在 Activity `lifecycleScope`，Activity 销毁后补位窗口
     * 不再刷新（阵亡窗口是决策关键路径，必须跟会话走），迁入会话作用域。
     */
    fun refreshForcedSwitchAsync() {
        val ctx = appContext ?: return
        val em = engineManager(ctx)
        val pending = em.pendingInfo
        val engineActive = pending.mySwitchAlive != null
        val faint = protocolRecentFaint()
        val nowUsec = System.currentTimeMillis() * 1000L
        // 新鲜度窗：阵亡行超过 30s 视为上一轮遗留（换人完成后的残留行不重新拉起面板）。
        val protocolActive = faint != null && nowUsec - faint.second <= 30_000_000L
        if (!engineActive && !protocolActive) {
            if (forcedSwitchCache != null) {
                forcedSwitchCache = null
                service?.showBattleOverlay(host?.currentOverlayState() ?: fallbackOverlayState())
            }
            return
        }
        if (forcedSwitchJob?.isActive == true) return
        forcedSwitchJob = sessionScope.launch {
            val engine = em.fetchSwitchOptions()
            val dead = engine?.deadPet?.takeIf { it.isNotBlank() } ?: faint?.first.orEmpty()
            forcedSwitchCache = when {
                engine != null -> engine.copy(
                    active = true,
                    deadPet = dead,
                    source = if (protocolActive) "both" else "engine",
                )
                // 只有协议侧：引擎还没开补位请求 ⇒ 无候选，明确等引擎（不编候选）。
                else -> ForcedSwitchUi(
                    active = true,
                    deadPet = dead,
                    source = "protocol",
                    rankSource = "unranked",
                    note = "已捕捉到阵亡信号，等待引擎补位请求",
                )
            }
            service?.showBattleOverlay(host?.currentOverlayState() ?: fallbackOverlayState())
        }
    }

    // ── ① 自动开局（ADR-214）────────────────────────────────────────────

    private suspend fun autoEnterCollector() {
        ProtocolSessionPhase.state.collect { snapshot ->
            host?.scheduleAutoEnterStarter(snapshot)
        }
    }

    // ── ② 新局边界 + 协议结算收场漏斗（ADR-183 批1/批3）────────────────

    private suspend fun sessionBoundaryCollector() {
        ProtocolSessionPhase.state.collect { snapshot ->
            // ── 新局边界（纪元推进）：上一局引擎/门禁全清（ADR-183 批3）──
            // 引擎会话是「本局」语义（精灵/回合/HP/命格），跨局必须结束——Windows 在
            // 边界漏斗里 resetSharedEngineSession 同口径；否则第二局军师/预估拿上一局状态。
            // 判据用**上一拍相位**（`protocolPhaseSeen`）：首发确认时刻的 0x3bc 也会推进
            // 纪元，但那时上一拍是 STARTER（仍属同一局），不能把刚启动的引擎掐掉。
            val previousPhase = protocolPhaseSeen
            protocolPhaseSeen = snapshot.phase
            if (snapshot.epoch != protocolEpochSeen) {
                val advanced = snapshot.epoch > protocolEpochSeen
                protocolEpochSeen = snapshot.epoch
                if (advanced) {
                    android.util.Log.i(
                        "LoyFloating",
                        "新局边界（0x3bc）⇒ 引擎/门禁复位（epoch=${snapshot.epoch} " +
                            "上一相位=$previousPhase）",
                    )
                    engineManager(appContext ?: return@collect).endEngine()
                    service?.setEngineActive(false)
                    autoEngineStarted = false
                    lineupPanelShownForThisSession = false
                    correctedMyTeam = null
                    correctedMyConfigs = emptyMap()
                    correctedEnemyTeam = null
                    protocolSyntheticResult = null
                    // 引擎会话已结束：注入签名必须清（新局同血量载荷也要重注入一次）。
                    lastProtocolLiveSignature = null
                    lastTruthRefreshRound = -1
                    // ADR-514 P1：新局边界 ⇒ 上一局 seed 槽记录作废。
                    seededEnemyBeliefSlots.clear()
                    // ADR-459 P0-3：失同步展示位按局隔离（Rust 守卫已在 epoch 内 reset，
                    // 这里同步清 Kotlin 消费位，避免新局开局短暂沿用上一局停发文案）。
                    protocolDesyncDegraded = false
        protocolDesyncObserved = false
                    protocolDesyncReason = null
                    if (previousPhase != ProtocolSessionState.STARTER &&
                        previousPhase != ProtocolSessionState.BATTLE
                    ) {
                        protocolSettledEpoch = -1L // 新局允许再次结算收尾
                    }
                }
            }
            if (snapshot.phase != ProtocolSessionState.SETTLE) {
                // 阶段刚进 BATTLE ⇒ 立即推一次浮窗。闸门用阶段机的 `userEntered`
                //（协议会话的用户意图 = 点球），**不用** `isAssistantActivated`（那是
                // 视觉截图链的激活标记——协议模式下截图可能失败/未授权，闸门会误关，
                // 2026-10-23 实机「确认后战斗面板不出现」根因）。
                if (snapshot.phase == ProtocolSessionState.BATTLE &&
                    previousPhase != ProtocolSessionState.BATTLE &&
                    snapshot.userEntered
                ) {
                    service?.showBattleOverlay(host?.currentOverlayState() ?: fallbackOverlayState())
                }
                return@collect
            }
            if (protocolSettledEpoch == snapshot.epoch) return@collect
            protocolSettledEpoch = snapshot.epoch
            android.util.Log.i(
                "LoyFloating",
                "协议结算（0x132c）⇒ 会话收尾（epoch=${snapshot.epoch}）",
            )
            if (isAssistantActivated) {
                isAssistantActivated = false
                host?.releaseMatchSessionState()
                service?.resetBattleOverlayTabs()
                setAutoRecordEnabled(false)
            }
            // 首发面板门禁复位：下一局（新纪元）重新允许弹面板（点球才开）。
            lineupPanelShownForThisSession = false
            // 协议确认产物随本局结束作废（下一局必须重新确认）。
            protocolSyntheticResult = null
            lastProtocolLiveSignature = null
            lastTruthRefreshRound = -1
            // ADR-514 P1：局结束清 seed 槽记录（新局重新允许预设挂载）。
            seededEnemyBeliefSlots.clear()
            // ADR-267：新局清信念观测去重表（Rust 侧 enemy_beliefs 随新会话重建）。
            BeliefObservationFeeder.reset()
            // [ADR-378 D5] 同一入口取管理器（首次构造在 IO；已构造则直接命中）。
            engineManagerOffMain()?.endEngine()
            service?.setEngineActive(false)
        }
    }

    // ── ③ 协议真值 → 引擎（ADR-183 批5 窄口径）──────────────────────────

    /**
     * 取引擎管理器；**首次构造在 IO 上完成**（2026-11-21 · B54 二期 ANR 登记收口 · ADR-378 D5）。
     *
     * 实际实现效果：`protocolTruthCollector` 跑在 `sessionScope = Main.immediate`，
     * 旧写法在 collect 首拍直接用 [engineManager] 构造 —— 构造函数里的
     * `getSharedPreferences("floating_overlay")` 会同步读盘（模拟器 StrictMode 实测
     * DiskRead 46ms），且 Hilt EntryPoint 取仓库也在主线程。现改为：已构造直接返回
     *（零开销），未构造才切一次 IO；构造完成后同一实例被后续每拍复用。
     * `appContext` 仍可能为空（Service 尚未注册 host）⇒ 返回 null，与旧行为一致
     *（下一拍重试，不会因一次 null 永久停摆）。
     */
    private suspend fun engineManagerOffMain(): FloatingBattleEngineManager? {
        engineManagerRef?.let { return it }
        val ctx = appContext ?: return null
        return kotlinx.coroutines.withContext(Dispatchers.IO) { engineManager(ctx) }
    }

    private suspend fun protocolTruthCollector() {
        ProtocolCaptureProbe.state.collect { probe ->
            val em = engineManagerOffMain()
            // ADR-183 批4 补：BATTLE 态引擎未起 ⇒ 协议 roster 自动启动（不依赖面板确认）；
            // roster 晚到时靠本拍的幂等重试（见 [Host.ensureProtocolEngineStarted]）。
            runCatching {
                val phaseState = ProtocolSessionPhase.state.value
                // **不要求 userEntered**（2026-10-24 实机「进对局 4~5 回合才出战斗面板」）：
                // 引擎只依赖协议数据，与「用户是否点过球」无关；旧实现把它绑在入场标记上
                // ⇒ 首发窗口没点球/点晚了，引擎就永不起，点球又会走「结束对局确认」死路。
                // 窗口显示仍由 userEntered 控制（见下方 showBattleOverlay 门控）。
                if (phaseState.phase == ProtocolSessionState.BATTLE) {
                    ensureProtocolEngineStarted(phaseState.epoch)
                }
            }
            // 协议敌方名单**晚到** ⇒ 引擎补槽 + 广场配装匹配（2026-11-03 实机：
            // 「协议能显示敌方精灵技能，但配置推断/速度线全未知」——引擎敌方槽仍是
            // 开局的 6 个占位，名单到齐后无人补）。身份只认协议，不引入视觉。
            runCatching { maybeProtocolEnemyRosterFill(probe) }
            // ADR-183 批5 补：协议模式下战斗卡由**探针数据**持续驱动（每拍 1s），
            // 不再依赖视觉识别帧（uiState.collect 可能长时间不来——「进对局后战斗
            // 面板不出现」的另一半根因）。窗口未显示时 show 幂等；阶段/内容合并
            // 在 BattleOverlayWindow.render 单点完成。
            // ADR-298：服务引用由服务自己注册（serviceRef）——不再需要 ADR-297 的
            // Activity 侧补绑自愈（驱动不随 Activity 死亡）。
            runCatching {
                if (ProtocolSessionPhase.state.value.let {
                        it.phase == ProtocolSessionState.BATTLE && it.userEntered
                    }
                ) {
                    android.util.Log.i(
                        "LoyFloating",
                        "战斗卡门控: service=${service != null} " +
                            "phase=${ProtocolSessionPhase.state.value.phase} " +
                            "userEntered=${ProtocolSessionPhase.state.value.userEntered}",
                    )
                    service?.showBattleOverlay(
                        host?.currentOverlayState()
                            ?: fallbackOverlayState().let { fallback ->
                                // 引擎活跃时以引擎快照为主（host 缺席只损失缓存装饰）。
                                if (em?.isActive == true) em.overlayState.value.copy(
                                    viewMode = ProtocolCaptureProbe.state.value.viewMode,
                                ) else fallback
                            },
                    )
                }
            }.onFailure {
                // 2026-11-10 实机：这条 runCatching 原先**静默吞异常**，面板/合并态一旦抛
                // 就表现为「HUD 一块都没有（skip: state_null）」且日志零线索。必须留证。
                android.util.Log.w("LoyFloating", "战斗卡刷新失败: ${it.message}", it)
            }
            // 引擎侧持久化摘要（2026-11-08）：「没有伤害/配置推断/军师」这类症状的根因
            // 几乎都在「引擎是否起来、名单是否灌进去」；而 logcat 在实机几十分钟内就被
            // 冲掉（采集期间 adb 还断），必须落到 filesDir/logs。
            engineLogTick += 1
            if (engineLogTick % 5 == 0) {
                val overlay = em?.overlayState?.value
                com.loyshowdown.app.capture.AssistantLog.event(
                    "ENGINE",
                    "active=${em?.isActive} turn=${probe.turn} epoch=${probe.epoch} " +
                        "roster=${probe.myRoster.size}/${probe.enemyRoster.size} " +
                        "carried=${probe.creatureCarriedMy.count { it.isNotEmpty() }}/" +
                        "${probe.creatureCarriedEnemy.count { it.isNotEmpty() }} " +
                        "engineMy=${overlay?.my?.size ?: -1} engineEnemy=${overlay?.enemy?.size ?: -1} " +
                        "ready=${overlay?.ready} err=${overlay?.startError ?: "-"}",
                )
            }
            if (em == null || !em.isActive) return@collect
            // ADR-313 P1：我方出战血脉（协议 f47）→ 引擎管理器的**视图层**输入；
            // 不写回引擎规则态（D5：可观测≠可呈现 的规则面镜像）。敌方项不取（禁止上屏）。
            runCatching {
                ProtocolCaptureProbe.activeBloodJson()?.let { raw ->
                    val my = org.json.JSONObject(raw).optString("my", "")
                    em.myActiveBloodElement = my.takeIf { it.isNotBlank() && it != "null" }
                }
            }
            // ADR-267：信念观测入账（每拍只喂新行；IO 线程，不阻塞协议轮询）。
            // 收窄由 Rust `observe_enemy_event` 落账，效果体现在速度线 belief_min/max
            // 与军师估值上——Android 侧不复制任何数值规则（L1-018）。
            if (probe.protocolActionsRaw.isNotBlank()) {
                val engineNames = em.overlayState.value.enemy.map { it.displayLabel }
                val rosterNames = probe.enemyRoster.map { it.name }
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                    runCatching {
                        BeliefObservationFeeder.feed(
                            actionsRaw = probe.protocolActionsRaw,
                            enemySideIdx = 1,
                            engineEnemyNames = engineNames,
                            rosterEnemyNames = rosterNames,
                            // 出战位未确证时，defender 方向观测会被引擎按「当前出战」
                            // 估错技能/攻击维 ⇒ 不喂（实机 2026-11-04 见 ADR-267 附录）。
                            myActiveSlotKnown = probe.myActiveSlot in 1..6,
                            myClusterBase = probe.myClusterBase,
                        )
                    }.onFailure {
                        android.util.Log.w("LoyFloating", "信念观测入账失败: ${it.message}")
                    }
                }
            }
            // ADR-429 批2b：速度先手观测入账（收束回合 → ordering；收窄敌方速度区间，
            // 速度线 belief_min/max 与军师估值受益）。反解全在 Rust（L1-018）。
            if (probe.protocolRoundsRaw.isNotBlank()) {
                val engineNames = em.overlayState.value.enemy.map { it.displayLabel }
                val rosterNames = probe.enemyRoster.map { it.name }
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                    runCatching {
                        BeliefObservationFeeder.feedSpeed(
                            roundsRaw = probe.protocolRoundsRaw,
                            enemySideIdx = 1,
                            myActiveSlot = probe.myActiveSlot,
                            enemyActiveSlot = probe.enemyActiveSlot,
                            engineEnemyNames = engineNames,
                            rosterEnemyNames = rosterNames,
                        )
                    }.onFailure {
                        android.util.Log.w("LoyFloating", "速度观测入账失败: ${it.message}")
                    }
                }
            }
            // B4（ADR-351 双源仲裁批）：反解信念配置面导出 → 装配点 extras（epoch 闸同款；
            // 公式档→原始档映射与 ±对→性格名归一在折算层 `PanelConfigFacts`，仲裁在 Rust
            // `panel_truth::arbitrate_config` 单点）。敌方 6 槽逐槽读全局引擎会话；无信念槽
            // 返回 "{}" 折算为缺席。FFI 失败（旧 .so 缺符号）⇒ 该拍不写，不崩不留残值。
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                runCatching {
                    val rows = (0..5).mapNotNull { slot ->
                        com.loyshowdown.app.capture.PanelConfigFacts.beliefFrom(
                            summaryJson = uniffi.loy_showdown_ffi.enemyBeliefSummary(1u, slot.toUInt()),
                            petSlot = slot,
                        )
                    }
                    com.loyshowdown.app.capture.PanelTruthExtras.setBeliefConfigs(probe.epoch, rows)
                }.onFailure {
                    android.util.Log.w("LoyFloating", "B4 信念配置面拉取失败: ${it.message}")
                }
            }
            refreshLegalActions()
            val payload = buildProtocolLivePayload(probe) ?: return@collect
            if (payload == lastProtocolLiveSignature) return@collect
            lastProtocolLiveSignature = payload
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                runCatching {
                    protocolLiveInject(payload)
                }.onSuccess { receipt ->
                    android.util.Log.i("LoyFloating", "协议真值注入(引擎): $receipt")
                }.onFailure {
                    android.util.Log.w("LoyFloating", "协议真值注入失败: ${it.message}")
                }
            }
            // ADR-429 批1：回合收束点（roundNo 前进）⇒ 合成态刷新——重读引擎状态
            // （含双侧伤害预览）+ 军师按回合新鲜度重启。替代旧「step 回放成功后刷新」
            // 通道；HP 拍间抖动不触发（防逐拍重解析打爆 IO）。
            val roundNow = probe.roundNo
            if (roundNow > 0 && roundNow != lastTruthRefreshRound) {
                lastTruthRefreshRound = roundNow
                runCatching {
                    em.refreshFromProtocolTruth()
                }.onSuccess {
                    android.util.Log.i("LoyFloating", "真值合成刷新: round=$roundNow")
                }.onFailure {
                    android.util.Log.w("LoyFloating", "真值合成刷新失败: ${it.message}")
                }
                // ADR-459 P0-1：协议模式失同步对账（每收束点一次，必须在真值刷新**之后**——
                // 引擎 turn 是「下一回合指针」，刷新前对账会把正常局判成落后）。
                // Rust 只做判定/自愈计数；恢复靠真值注入与守卫自身的连续回容忍带。
                runCatching {
                    val verdictJson = uniffi.loy_showdown_ffi.sessionDesyncObserve(roundNow.toUInt())
                    val v = org.json.JSONObject(verdictJson)
                    if (v.has("degraded")) {
                        val degraded = v.optBoolean("degraded", false)
                        // 正证：正常局 degraded 恒 false == 初值 ⇒ 只打迁移日志会「接通了但无日志」。
                        // 首次对账必打一行（A1 机判），之后只在降级/恢复迁移时打（防每回合刷屏）。
                        val first = !protocolDesyncObserved
                        protocolDesyncObserved = true
                        if (first || degraded != protocolDesyncDegraded) {
                            android.util.Log.i(
                                "LoyFloating",
                                "失同步对账${if (first) "已接通" else ""}：degraded=$degraded " +
                                    "level=${v.optString("level")} " +
                                    "引擎=${v.optInt("engineTurn")} 协议=${v.optInt("protocolRound")} " +
                                    "Δ=${v.optInt("delta")} 自愈=${v.optInt("healAttempts")}",
                            )
                        }
                        protocolDesyncDegraded = degraded
                        protocolDesyncReason = v.optString("reason", "").ifBlank { null }
                    }
                }.onFailure {
                    android.util.Log.w("LoyFloating", "失同步对账失败: ${it.message}")
                }
            }
        }
    }

    /** host 缺席时的最小占位快照（不伪造引擎数据；与服务 protocolFallbackOverlayState 同语义）。 */
    private fun fallbackOverlayState(): OverlayState = OverlayState(
        scene = "battle_4skills",
        phase = "BATTLE",
        tier = "",
        confidence = 0.0,
        ready = false,
        startError = "引擎未就绪：正在用协议名单启动",
        viewMode = ProtocolCaptureProbe.state.value.viewMode,
    )
}


/**
 * ADR-514 P1：敌方信念 seed 载荷（纯函数产物，直接喂 FFI `battleSeedEnemyBelief`）。
 */
internal data class EnemyBeliefSeedSpec(
    val nature: String,
    val ivHp: Int,
    val ivAttack: Int,
    val ivMagicAttack: Int,
    val ivDefense: Int,
    val ivMagicDefense: Int,
    val ivSpeed: Int,
    val source: String,
)

/**
 * ADR-514 P1：补槽配置 → 信念 seed 载荷判定（纯函数，可脱离 FFI/Android 单测）。
 *
 * 返回 null = 不可 seed（不猜，L1-019）：
 * - 配置缺省 / 来源为 [EnemyConfigSource.FALLBACK]（wiki/使用率推测，ADR-263 停发档）；
 * - `ivDerived == true`（老数据 60/0 推导或 `iv_values` 缺键 0 填 = 近似值，禁当精确预设）；
 * - 性格非引擎严格三段式「名 增+ 减-」（空格 split 非恰 3 段，裸名/缺段不补造后缀）；
 * - 六维 ivs 非恰 6 项或任一项越出 0..=60（引擎校验同界）。
 *
 * 通过时：L1=formation-l1 / L2=plaza-l2 留痕来源；ivs 顺序与 [EnemyPetConfig.ivs] 一致
 * （hp/attack/magic_attack/defense/magic_defense/speed，matcher 已存 0-60 内部值）。
 */
internal fun enemyBeliefSeedSpec(config: EnemyPetConfig?): EnemyBeliefSeedSpec? {
    if (config == null) return null
    val source = when (config.source) {
        EnemyConfigSource.TEMPLATE_L1 -> "formation-l1"
        EnemyConfigSource.SINGLE_L2 -> "plaza-l2"
        EnemyConfigSource.FALLBACK -> return null
    }
    // 推导/0 填 = 近似值，禁止当精确预设 seed（L1-019）。
    if (config.ivDerived) return null
    val nature = config.natureName
    // 严格三段式（名 增+ 减-）：与引擎 try_parse_nature_modifier_strict 的段数判据一致，
    // 裸名/缺段一律跳过（不补后缀、不猜）。
    val parts = nature.split(' ')
    if (parts.size != 3 || parts.any { it.isBlank() }) return null
    val ivs = config.ivs
    if (ivs.size != 6 || ivs.any { it !in 0..60 }) return null
    return EnemyBeliefSeedSpec(
        nature = nature,
        ivHp = ivs[0],
        ivAttack = ivs[1],
        ivMagicAttack = ivs[2],
        ivDefense = ivs[3],
        ivMagicDefense = ivs[4],
        ivSpeed = ivs[5],
        source = source,
    )
}
