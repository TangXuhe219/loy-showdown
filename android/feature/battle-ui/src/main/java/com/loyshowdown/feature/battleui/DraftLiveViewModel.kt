package com.loyshowdown.feature.battleui

import android.app.Application
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.api.DraftApi
import com.loyshowdown.core.data.api.DraftLiveActionRequest
import com.loyshowdown.core.data.api.DraftLivePickDto
import com.loyshowdown.core.data.api.DraftLiveStateDto
import com.loyshowdown.core.data.api.OnlineMatchApi
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.BallType
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TeamSlot
import com.loyshowdown.core.data.model.online.OnlineTeamSpecBuilder
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.google.gson.JsonParser
import dagger.hilt.android.lifecycle.HiltViewModel
import androidx.lifecycle.SavedStateHandle
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * 3v3 选秀征召 ViewModel（2026-10-15 二次拍板流程；Web DraftLivePage 同构）。
 *
 * 全流程单 VM：排队（format=draft3v3，占位队伍、纯真人不回退 AI）→ 匹配成功
 * （room_id/player_id）→ 征召轮询（R1/R2/R3 同步盲选 + 后置同步 ban + 配装双盲）
 * → 完成后我方 3 只终配置入 [PendingLiveDraftStore] → battle 路由直连
 * （matchType=draft_pvp，评分走 3v3 独立池）。
 *
 * 当前实际实现效果：
 * - 轮询 `GET /match/draft/state` 1.5s（同步揭示由服务端裁剪，本 VM 原样透传）；
 * - 提交 `POST /match/draft/action`（pick/ban/config 每阶段一次）；配装提交走
 *   [OnlineTeamSpecBuilder]（名字=征召身份，服务端逐名校对防偷换）；
 * - 配装段临近截止（8s）自动提交当前配置（空技能由转换器补撞击，保证可战）；
 * - 超时兜底以服务端权威为准（选人/ban 随机合法、配装裸配），本 VM 只展示倒计时。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（状态本 VM 自持）、L2-011（配置卡/配装
 *    转换/wiki 配装全部单点复用）
 */
@HiltViewModel
class DraftLiveViewModel @Inject constructor(
    private val application: Application,
    private val draftApi: DraftApi,
    private val onlineMatchApi: OnlineMatchApi,
    private val authRepository: AuthRepository,
    private val petRepository: PetRepository,
    private val onlineTeamSpecBuilder: OnlineTeamSpecBuilder,
    private val pendingLiveDraftStore: PendingLiveDraftStore,
    private val draftReuseStore: DraftReuseStore,
    savedStateHandle: SavedStateHandle,
) : ViewModel(), DraftConfigController {

    /** 流程大阶段。 */
    enum class Stage { MATCHING, DRAFTING, DONE, ERROR }

    data class UiState(
        val stage: Stage = Stage.MATCHING,
        /** 征召态（服务端字段原样镜像）。 */
        val phase: String = "pick1",
        val seq: Long = 0,
        val deadlineMs: Long = 0,
        val youSubmitted: Boolean = false,
        val opponentSubmitted: Boolean = false,
        val yourPicks: List<DraftLivePickDto> = emptyList(),
        val opponentPicks: List<DraftLivePickDto> = emptyList(),
        val yourBan: String? = null,
        val opponentBan: String? = null,
        val yourConfigSubmitted: Boolean = false,
        /** 我方配装（双盲；3 卡）。 */
        val configs: List<DraftBattleViewModel.DraftPetConfig> = emptyList(),
        val magicItemId: Int? = null,
        /** 已上线共鸣魔法列表（配装段队伍级选择项）。 */
        val resonanceMagics: List<com.loyshowdown.core.data.model.ResonanceMagic> = emptyList(),
        val busy: Boolean = false,
        val message: String? = null,
        /** 上次成型配队可用（2026-10-26：入口显隐）。 */
        val reuseAvailable: Boolean = false,
        /** 正在自动沿用上次配队（横幅 + 取消入口）。 */
        val reuseActive: Boolean = false,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 开战导航事件（online_battle 直连路由；Screen 消费后清除）。 */
    private val _battleRoute = MutableStateFlow<String?>(null)
    val battleRoute: StateFlow<String?> = _battleRoute.asStateFlow()

    private var roomId: String? = null
    private var playerId: String? = null
    private var pollJob: Job? = null
    private var autoSubmitTried = false
    /** 上次成型配队（null = 无记忆） */
    private var reuseMemory: DraftReuseStore.Memory? = null
    /** 正在自动沿用的计划（null = 未启用） */
    private var reusePlan: DraftReuseStore.Memory? = null
    /** 自动提交进行中（防轮询重复发起） */
    private var reuseInFlight = false

    init {
        reuseMemory = runCatching { draftReuseStore.load() }.getOrNull()
        _uiState.update { it.copy(reuseAvailable = reuseMemory != null) }
        // 入口二分（2026-10-15）：带 roomId/playerId = 房间局直连（跳过排队，房主 start
        // 后双方进征召）；否则走 3v3 真人匹配排队。
        val attachRoom = savedStateHandle.get<String>("roomId")?.takeIf { it.isNotBlank() }
        val attachPlayer = savedStateHandle.get<String>("playerId")?.takeIf { it.isNotBlank() }
        if (attachRoom != null && attachPlayer != null) {
            roomId = attachRoom
            playerId = attachPlayer
            _uiState.update { it.copy(stage = Stage.DRAFTING) }
            pollJob = viewModelScope.launch { pollDraftState() }
        } else {
            startMatchmaking()
        }
    }

    // ── 排队 → 匹配 ─────────────────────────────────────────────

    /** 加入 3v3 选秀真人匹配（占位队伍：征召页现场配队；纯真人 allow_ai=false）。 */
    private fun startMatchmaking() {
        viewModelScope.launch {
            try {
                val session = authRepository.localSession()
                val playerName = session?.player?.nickname?.takeIf { it.isNotBlank() }
                    ?: session?.account?.username ?: "玩家"
                val accountId = session?.account?.id ?: ""
                val clientPlayerId = session?.player?.id?.takeIf { it.isNotBlank() } ?: accountId
                val token = authRepository.getAccessTokenValue()
                    ?: throw IllegalStateException("未登录")
                val body = JSONObject().apply {
                    put("player_name", playerName)
                    put("team", JSONObject().apply {
                        put("name", "3v3 选秀队伍")
                        put("pets", org.json.JSONArray())
                        put("resonance_magic", JSONObject.NULL)
                    })
                    put("pack_family_id", ServerConfig.PACK_FAMILY_ID)
                    put("format", "draft3v3")
                    put("allow_ai", false)
                    put("ai_only", false)
                    if (clientPlayerId.isNotBlank()) put("client_player_id", clientPlayerId)
                }
                val resp = onlineMatchApi.joinQueue(body.toString(), "Bearer $token")
                if (!resp.isSuccessful) throw IllegalStateException("入队失败（${resp.code()}）")
                val json = resp.body()?.let { JSONObject(it) } ?: throw IllegalStateException("空响应")
                when (json.optString("status")) {
                    "matched" -> onMatched(json)
                    "queued" -> pollUntilMatched()
                    else -> throw IllegalStateException("匹配异常：${json.optString("status")}")
                }
            } catch (e: Exception) {
                _uiState.update { it.copy(stage = Stage.ERROR, message = e.message ?: "匹配失败") }
            }
        }
    }

    private suspend fun pollUntilMatched() {
        val token = authRepository.getAccessTokenValue() ?: return
        while (viewModelScope.isActive) {
            delay(POLL_MS)
            val resp = onlineMatchApi.waitQueue("Bearer $token")
            val json = resp.body()?.let { JSONObject(it) } ?: continue
            when (json.optString("status")) {
                "matched" -> {
                    onMatched(json)
                    return
                }
                "queued", "unmatched" -> Unit
                else -> {
                    // 3v3 纯真人：不应出现 ai_fallback；出现即报错避免静默转 AI。
                    _uiState.update { it.copy(stage = Stage.ERROR, message = "匹配异常：${json.optString("status")}") }
                    return
                }
            }
        }
    }

    private fun onMatched(json: JSONObject) {
        roomId = json.optString("room_id").takeIf { it.isNotBlank() } ?: return
        playerId = json.optString("player_id").takeIf { it.isNotBlank() } ?: return
        _uiState.update { it.copy(stage = Stage.DRAFTING) }
        pollJob = viewModelScope.launch { pollDraftState() }
    }

    // ── 征召轮询 ────────────────────────────────────────────────

    private suspend fun pollDraftState() {
        while (viewModelScope.isActive) {
            fetchDraftState()
            if (_uiState.value.stage != Stage.DRAFTING) return
            // 沿用上次配队：阶段推进后自动提交下一轮（youSubmitted 等待对方期间挂起）
            advanceReuse()
            // 配装段临近截止自动提交（服务端超时兜底仍在；一次为限）。
            val st = _uiState.value
            if (st.phase == "config" && !st.youSubmitted && !autoSubmitTried &&
                st.deadlineMs - System.currentTimeMillis() < 8_000
            ) {
                autoSubmitTried = true
                submitConfig(fromAuto = true)
            }
            delay(POLL_MS)
        }
    }

    private suspend fun fetchDraftState() {
        val room = roomId ?: return
        val token = authRepository.getAccessTokenValue() ?: return
        try {
            val resp = draftApi.getDraftLiveState(room, "Bearer $token")
            val dto = resp.body() ?: return
            applyState(dto)
        } catch (_: Exception) {
            // 网络抖动：下一轮重试
        }
    }

    private fun applyState(dto: DraftLiveStateDto) {
        _uiState.update { st ->
            val configs = if (dto.phase == "config" && st.configs.isEmpty()) {
                dto.yourPicks.map { DraftBattleViewModel.DraftPetConfig(formUid = it.formUid) }
            } else {
                st.configs
            }
            st.copy(
                stage = if (dto.done) Stage.DRAFTING else st.stage, // done 仍待玩家点「进入对战」
                phase = dto.phase,
                seq = dto.seq,
                deadlineMs = dto.deadlineMs,
                youSubmitted = dto.youSubmitted,
                opponentSubmitted = dto.opponentSubmitted,
                yourPicks = dto.yourPicks,
                opponentPicks = dto.opponentPicks,
                yourBan = dto.yourBan,
                opponentBan = dto.opponentBan,
                yourConfigSubmitted = dto.yourConfigSubmitted,
                configs = configs,
            )
        }
    }

    // ── 提交（pick / ban / config）────────────────────────────────

    fun submitPick(pick: DraftLivePickDto) {
        val room = roomId ?: return
        submitAction(
            DraftLiveActionRequest(
                roomId = room,
                kind = DraftActionKind.PICK,
                formUid = pick.formUid,
                name = pick.name,
                familyId = pick.familyId,
            ),
        )
    }

    fun submitBan(familyId: String) {
        val room = roomId ?: return
        submitAction(
            DraftLiveActionRequest(
                roomId = room,
                kind = DraftActionKind.BAN,
                familyId = familyId,
            ),
        )
    }

    /** 配装提交（双盲）：[OnlineTeamSpecBuilder] 单点转换；名字=征召身份（服务端校验）。 */
    fun submitConfig(fromAuto: Boolean = false) {
        val room = roomId ?: return
        val st = _uiState.value
        if (st.youSubmitted && st.phase == "config") return
        viewModelScope.launch {
            try {
                val team = buildMyTeam()
                val spec = onlineTeamSpecBuilder.build(team)
                val ok = postAction(
                    DraftLiveActionRequest(
                        roomId = room,
                        kind = DraftActionKind.CONFIG,
                        team = JsonParser.parseString(spec.toString()),
                    ),
                )
                if (ok) {
                    // 成型配队入库（下次一键沿用）；自动兜底裸配由 rememberReuseTeam 拒绝
                    rememberReuseTeam()
                    fetchDraftState()
                    if (fromAuto) _uiState.update { it.copy(message = "已自动提交当前配装") }
                } else if (!fromAuto) {
                    _uiState.update { it.copy(message = "配装提交失败") }
                }
            } catch (e: Exception) {
                if (!fromAuto) _uiState.update { it.copy(message = e.message ?: "配装提交失败") }
            }
        }
    }

    /** 单次动作 POST（busy 收口；返回是否成功） */
    private suspend fun postAction(req: DraftLiveActionRequest): Boolean {
        _uiState.update { it.copy(busy = true) }
        return try {
            val token = authRepository.getAccessTokenValue() ?: return false
            val resp = draftApi.postDraftLiveAction(req, "Bearer $token")
            if (!resp.isSuccessful) {
                _uiState.update { it.copy(message = "操作失败（${resp.code()}）") }
                false
            } else {
                true
            }
        } catch (e: Exception) {
            _uiState.update { it.copy(message = e.message ?: "操作失败") }
            false
        } finally {
            _uiState.update { it.copy(busy = false) }
        }
    }

    private fun submitAction(req: DraftLiveActionRequest) {
        viewModelScope.launch {
            postAction(req)
            fetchDraftState()
        }
    }

    // ── 沿用上次配队（2026-10-26）───────────────────────────────

    /** 入口：一键沿用上次配队（选人/ban 自动逐轮提交；配装段一次代入） */
    fun reuseLastTeam() {
        val plan = reuseMemory ?: return
        if (cachedPets().isEmpty()) {
            _uiState.update { it.copy(message = "图鉴加载中，请稍后再试") }
            return
        }
        val resolved = plan.picks.map { resolveMemoryPet(it) }
        if (resolved.any { it == null } ||
            resolved.filterNotNull().map { AiRandomTeamSampler.familyKeyOf(it) }.distinct().size != 3
        ) {
            _uiState.update { it.copy(message = "上次配队已失效（精灵数据变动），请手动选择") }
            return
        }
        reusePlan = plan
        _uiState.update { it.copy(reuseActive = true) }
        viewModelScope.launch { advanceReuse() }
    }

    fun cancelReuse() {
        reusePlan = null
        _uiState.update { it.copy(reuseActive = false) }
    }

    /** 推进一步：pick/ban 自动提交；config 一次带入配装后结束沿用 */
    private suspend fun advanceReuse() {
        val plan = reusePlan ?: return
        val st = _uiState.value
        if (reuseInFlight || st.busy || st.stage != Stage.DRAFTING) return
        if (st.youSubmitted) {
            // 配装已提交 / 完成：沿用没有后续收益，收掉横幅；选人/ban 等待对方期间保持挂起
            if (st.phase == "config" || st.phase == "done") {
                reusePlan = null
                _uiState.update { it.copy(reuseActive = false) }
            }
            return
        }
        if (st.phase == "done") {
            reusePlan = null
            _uiState.update { it.copy(reuseActive = false) }
            return
        }
        if (st.phase == "config") {
            applyReuseConfigs(plan)
            reusePlan = null
            _uiState.update { it.copy(reuseActive = false) }
            return
        }
        val isBan = st.phase == "ban"
        val targetKey: String
        val pick: DraftLivePickDto?
        if (isBan) {
            val key = plan.banFamilyKey ?: run {
                stopReuse("上次配队没有记录 Ban 位，请手动选择")
                return
            }
            if (!isReuseLegal(key, true, st)) {
                stopReuse("上次 Ban 的「${familyDisplayName(key)}」已不可用，请手动选择")
                return
            }
            targetKey = key
            pick = null
        } else {
            val mem = plan.picks.getOrNull(st.yourPicks.size)
            val form = mem?.let { resolveMemoryPet(it) }
            if (mem == null || form == null) {
                stopReuse("上次配队已失效（精灵数据变动），请手动选择")
                return
            }
            if (!isReuseLegal(mem.familyKey, false, st)) {
                stopReuse("上次配队中的「${form.petName}」已被 Ban 或选走，已停止沿用，请手动选择")
                return
            }
            targetKey = mem.familyKey
            pick = DraftLivePickDto(
                formUid = form.id,
                name = form.petName,
                // 服务端链键 = 记忆键（与上次征召提交的 familyId 同源；不用形态重算）
                familyId = mem.familyKey,
            )
        }
        reuseInFlight = true
        try {
            val room = roomId ?: return
            val ok = postAction(
                DraftLiveActionRequest(
                    roomId = room,
                    kind = if (isBan) DraftActionKind.BAN else DraftActionKind.PICK,
                    formUid = pick?.formUid,
                    name = pick?.name,
                    familyId = targetKey,
                ),
            )
            if (ok) {
                fetchDraftState()
            } else {
                stopReuse("沿用上次配队失败，请手动选择")
            }
        } finally {
            reuseInFlight = false
        }
    }

    private fun stopReuse(message: String) {
        reusePlan = null
        _uiState.update { it.copy(reuseActive = false, message = message) }
    }

    /** 当前征召态下该家族是否仍可提交（服务端同规则） */
    private fun isReuseLegal(key: String, isBan: Boolean, st: UiState): Boolean {
        if (key == st.yourBan || key == st.opponentBan) return false
        val mine = st.yourPicks.map { it.familyId }
        val taken = (mine + st.opponentPicks.map { it.familyId }).toSet()
        return if (isBan) key !in taken else key !in mine && key !in taken
    }

    /** 配装段：按 familyKey 带入上次配装（只填不交，交给玩家复核） */
    private fun applyReuseConfigs(plan: DraftReuseStore.Memory) {
        val st = _uiState.value
        val configs = st.yourPicks.mapIndexed { i, pick ->
            val base = st.configs.getOrNull(i)
                ?: DraftBattleViewModel.DraftPetConfig(formUid = pick.formUid)
            val mem = plan.picks.firstOrNull { it.familyKey == pick.familyId }
                ?: return@mapIndexed base
            val form = resolveMemoryPet(mem)
            base.copy(
                formUid = form?.id ?: base.formUid,
                nature = mem.nature,
                ivKeys = mem.ivKeys,
                bloodline = mem.bloodline,
                skills = mem.skills,
                ballType = mem.ballType,
            )
        }
        _uiState.update {
            it.copy(
                configs = configs,
                magicItemId = plan.magicItemId,
                message = "已代入上次配装，请检查后提交",
            )
        }
    }

    /** 记录成型配队（3 只均配技能；自动裸配不覆盖上次好配队） */
    private fun rememberReuseTeam() {
        val st = _uiState.value
        if (st.yourPicks.size != 3 || st.configs.size != 3) return
        if (st.configs.any { it.skills.isEmpty() }) return
        val picks = st.yourPicks.mapIndexed { i, pick ->
            val cfg = st.configs[i]
            val form = cachedPets().firstOrNull { it.id == cfg.formUid }
            DraftReuseStore.PetMemory(
                familyKey = pick.familyId,
                formUid = cfg.formUid,
                name = form?.petName ?: pick.name,
                nature = cfg.nature,
                ivKeys = cfg.ivKeys,
                bloodline = cfg.bloodline,
                skills = cfg.skills,
                ballType = cfg.ballType,
            )
        }
        val memory = DraftReuseStore.Memory(
            picks = picks,
            banFamilyKey = st.yourBan,
            magicItemId = st.magicItemId,
            updatedAt = System.currentTimeMillis(),
        )
        runCatching { draftReuseStore.save(memory) }
        reuseMemory = memory
        _uiState.update { it.copy(reuseAvailable = true) }
    }

    /** 记忆快照 → 当前图鉴形态（链键严格匹配 + formUid 精确；首领形态不可携带） */
    private fun resolveMemoryPet(mem: DraftReuseStore.PetMemory): PetForm? {
        val byChain = cachedPets().filter {
            AiRandomTeamSampler.familyKeyOf(it) == mem.familyKey && !it.isLeaderForm
        }
        return byChain.firstOrNull { it.id == mem.formUid } ?: byChain.firstOrNull()
    }

    private fun familyDisplayName(key: String): String =
        cachedPets().firstOrNull {
            AiRandomTeamSampler.familyKeyOf(it) == key && !it.isLeaderForm
        }?.petName ?: key

    /** 队伍共鸣魔法（双盲配装项）。 */
    fun setMagic(itemId: Int?) {
        _uiState.update { it.copy(magicItemId = itemId) }
    }

    /**
     * 我方 3 只终配置 → [Team]（配装提交与开战交接同一产物；名字=征召身份）。
     * 未配置技能的槽位留空（OnlineTeamSpecBuilder 空技能自动补撞击，保证可战）。
     */
    private suspend fun buildMyTeam(): Team {
        val st = _uiState.value
        val slots = withContext(Dispatchers.IO) {
            st.yourPicks.mapIndexed { i, pick ->
                val cfg = st.configs.getOrNull(i)
                val form = resolveForm(pick)
                TeamSlot(
                    petFormId = form?.id ?: pick.formUid,
                    skills = cfg?.skills ?: emptyList(),
                    nature = cfg?.nature,
                    bloodline = cfg?.bloodline,
                    ivHp = ivOf(cfg?.ivKeys, "hp"),
                    ivAttack = ivOf(cfg?.ivKeys, "attack"),
                    ivMagicAttack = ivOf(cfg?.ivKeys, "magicAttack"),
                    ivDefense = ivOf(cfg?.ivKeys, "defense"),
                    ivMagicDefense = ivOf(cfg?.ivKeys, "magicDefense"),
                    ivSpeed = ivOf(cfg?.ivKeys, "speed"),
                    ballType = cfg?.ballType,
                )
            }
        }
        return Team(
            id = DRAFT_LIVE_TEAM_ID,
            name = "3v3 选秀队伍",
            slots = slots,
            resonanceMagicItemId = st.magicItemId,
        )
    }

    /** 征召完成 → 交接开战（亮队伍不亮首发；首发在对战页确认、不互告）。 */
    fun enterBattle() {
        val room = roomId ?: return
        val player = playerId ?: return
        viewModelScope.launch {
            try {
                val team = buildMyTeam()
                pendingLiveDraftStore.put(room, team)
                _battleRoute.value = "online_battle?roomId=$room&playerId=$player&matchType=draft_pvp"
            } catch (e: Exception) {
                _uiState.update { it.copy(message = e.message ?: "开战准备失败") }
            }
        }
    }

    fun onBattleNavigated() {
        _battleRoute.value = null
    }

    fun onMessageShown() {
        _uiState.update { it.copy(message = null) }
    }

    // ── DraftConfigController（配置卡控制面；与 DraftBattleViewModel 同构） ──

    override fun formOfUid(formUid: String): PetForm? = cachedPets().firstOrNull { it.id == formUid }

    /** 全图鉴非首领候选（选人/ban 弹窗数据源；显隐过滤在 Screen 层按征召规则做）。 */
    fun normalFormsOfAllChains(): List<PetForm> = cachedPets().filter { !it.isLeaderForm }

    override fun normalFormsOf(picked: PetForm): List<PetForm> =
        if (picked.familyId.isBlank()) listOf(picked)
        else cachedPets().filter { it.familyId == picked.familyId && !it.isLeaderForm }

    override suspend fun skillPoolFor(formUid: String): List<Skill> = withContext(Dispatchers.IO) {
        petRepository.skillsForFormWithMethod(formUid)
            .filter { it.learnMethod.isBlank() || it.learnMethod in SKILL_POOL_METHODS }
            .distinctBy { it.id }
    }

    override fun changeForm(index: Int, formUid: String) {
        updateConfig(index) { it.copy(formUid = formUid, skills = emptyList()) }
    }

    override fun applyCommonBuild(index: Int) {
        val st = _uiState.value
        val cfg = st.configs.getOrNull(index) ?: return
        val form = formOfUid(cfg.formUid) ?: return
        viewModelScope.launch {
            val build = resolveWikiBuild(application.applicationContext, petRepository, form)
            if (!build.hasReference) {
                _uiState.update { it.copy(message = "这只精灵暂无实战配装参考") }
                return@launch
            }
            updateConfig(index) {
                it.copy(
                    nature = build.nature,
                    ivKeys = build.ivKeys,
                    bloodline = build.bloodline,
                    skills = build.skillIds,
                )
            }
        }
    }

    override fun updateConfig(
        index: Int,
        transform: (DraftBattleViewModel.DraftPetConfig) -> DraftBattleViewModel.DraftPetConfig,
    ) {
        _uiState.update { st ->
            if (index !in st.configs.indices) return@update st
            st.copy(configs = st.configs.mapIndexed { i, c -> if (i == index) transform(c) else c })
        }
    }

    override fun toggleIv(index: Int, ivKey: String) {
        updateConfig(index) { c ->
            if (ivKey in c.ivKeys) {
                c.copy(ivKeys = c.ivKeys - ivKey)
            } else if (c.ivKeys.size >= 3) {
                c
            } else {
                c.copy(ivKeys = c.ivKeys + ivKey)
            }
        }
    }

    override fun toggleSkill(index: Int, skillId: Int) {
        updateConfig(index) { c ->
            if (skillId in c.skills) {
                c.copy(skills = c.skills - skillId)
            } else if (c.skills.size >= 4) {
                c
            } else {
                c.copy(skills = c.skills + skillId)
            }
        }
    }

    override fun updateBallType(index: Int, ball: BallType) {
        updateConfig(index) { it.copy(ballType = if (ball == BallType.None) null else ball.name) }
    }

    // ── 内部辅助 ────────────────────────────────────────────────

    /** 形态解析（配置卡数据源；一次拉取缓存，与征召身份按 form_uid/name 兜底匹配）。 */
    private fun cachedPets(): List<PetForm> {
        petCache?.let { return it }
        return emptyList()
    }

    private fun resolveForm(pick: DraftLivePickDto): PetForm? =
        cachedPets().firstOrNull { it.id == pick.formUid }
            ?: cachedPets().firstOrNull { it.petName == pick.name }

    private fun ivOf(keys: Set<String>?, key: String): Int =
        if (keys.isNullOrEmpty()) 60 else if (key in keys) 60 else 0

    @Volatile
    private var petCache: List<PetForm>? = null

    init {
        viewModelScope.launch {
            runCatching {
                petRepository.initialize()
                petCache = withContext(Dispatchers.IO) { petRepository.getAllPets() }
                val magics = withContext(Dispatchers.IO) { petRepository.resonanceMagics() }
                    .filter { it.isReleased }
                _uiState.update { it.copy(resonanceMagics = magics) }
            }
        }
    }

    companion object {
        /** 征召队伍 id（非持久化；仅配装提交/交接用）。 */
        const val DRAFT_LIVE_TEAM_ID = "draft_live"

        private const val POLL_MS = 1_500L

        /** 技能池学习方式白名单（Web SKILL_POOL_METHODS 同口径）。 */
        private val SKILL_POOL_METHODS = setOf("base", "level_up", "stone", "skill_stone")
    }
}

/** 征召动作类型（POST /match/draft/action kind 值；服务端契约）。 */
object DraftActionKind {
    const val PICK = "pick"
    const val BAN = "ban"
    const val CONFIG = "config"
}
