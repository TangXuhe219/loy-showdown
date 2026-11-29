package com.loyshowdown.feature.battleui

import android.app.Application
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.api.DraftApi
import com.loyshowdown.core.data.api.DraftGenerateRequest
import com.loyshowdown.core.data.api.DraftGenerateResponse
import com.loyshowdown.core.data.model.BallType
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.ResonanceMagic
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.service.TrainingReferenceIndex
import com.google.gson.JsonParser
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * ADR-113 选秀反制人机模式 ViewModel（P4 Android 批，2026-10-14）——
 * 三段向导状态机：①盲选 3（锁家族，同链唯一）→ ②ban 1（家族级，生成前）→
 * ③调 /feature/draft/generate 揭示（只露身份不露配招）+ 反制配置（性格/个体值/血脉/
 * 4 技能槽/常见配装一键填入）+ 选首发 + 难度三档 → 开战（会话载荷写入
 * [DraftBattleSessionStore]，复用既有 battle 路由开局）。
 *
 * 对面 AI 三只的配装物化口径（与 Web draftMaterialize 同语义，数据源复用
 * Android 侧 ADR-093 培养参考索引 TrainingReferenceIndex——**无降级口径**）：
 * - 性格 = pvp 众数性格（升/降维 → natureStorageString）；
 * - 天分 = pvp top-3（各 IV 60，未选维 0）；
 * - 血脉 = pvp 血脉众数名 → 槽位血脉格式（首领/18 系可解析，特殊血脉不下发）；
 * - 技能 = PVP 携带率降序 ∩ 形态可学面（学习方式白名单）top-4；
 *   零命中 → 空配置（引擎/构建器回落技能池前 4，Web toWasmPetForm 兜底同义）。
 *
 * 契约要点：
 * - lives 由服务端 modeRules 下发（L1-018 客户端透传不硬编码），开局注入快照两侧；
 * - draft 元数据（coreId/poolVersion/draftToken）随对局持有，结束走 /match/report-draft；
 * - 身份解析铁律（CORR-RECOG 系教训）：一律 form_uid 精确匹配，禁止按名字猜；
 *   未命中回落 conf_id（gamePetId 反查 → 主形态优先）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（状态本 VM 自持）、L1-018（规则数值透传）、
 *    L2-011（复用 PetSelectSheet 数据源 / TrainingReferenceIndex / 既有对战链）
 */
@HiltViewModel
class DraftBattleViewModel @Inject constructor(
    private val application: Application,
    private val petRepository: PetRepository,
    private val authRepository: AuthRepository,
    private val draftApi: DraftApi,
    private val draftSessionStore: DraftBattleSessionStore,
    private val draftReuseStore: DraftReuseStore,
) : ViewModel() {

    /** 向导步骤。 */
    enum class DraftStep { PICK, BAN, CONFIG }

    /** 我方单只反制配置（揭示后全开放；物化为 TeamSlot 前的中间态）。 */
    data class DraftPetConfig(
        /** 当前形态（家族锁定，形态属配置面可切换非首领形态）。 */
        val formUid: String,
        /** 性格存储串（「胆小 速度+ 物攻-」natureOptions 同格式；null = 无性格）。 */
        val nature: String? = null,
        /** 自选天分维（选中项 IV 60，最多 3 项；空 = 均衡满个体）。 */
        val ivKeys: Set<String> = emptySet(),
        /** 血脉（槽位格式「火系血脉」/「首领血脉」；null = 无 → 引擎主系兜底）。 */
        val bloodline: String? = null,
        /** 4 技能槽（技能 id；开战校验非空）。 */
        val skills: List<Int> = emptyList(),
        /** 咕噜球（BallType.name 字符串；null = 未指定。仅「契约的形状」特性持有者可设，
         *  ADR-113 §2.1「咕噜球全开放」承诺项，2026-10-15 补齐）。 */
        val ballType: String? = null,
    )

    /** wiki 常见配装解析结果（我方一键填入与 AI 物化共用单点）。 */
    data class WikiBuild(
        val nature: String?,
        val ivKeys: Set<String>,
        val bloodline: String?,
        /** PVP 携带率 top-4（∩ 可学面白名单）；零命中 = 空列表。 */
        val skillIds: List<Int>,
    ) {
        val hasReference: Boolean
            get() = nature != null || ivKeys.isNotEmpty() || bloodline != null || skillIds.isNotEmpty()
    }

    /** UI 状态。 */
    data class UiState(
        val step: DraftStep = DraftStep.PICK,
        val petsLoading: Boolean = true,
        /** 全图鉴形态行（PetSelectSheet 候选；首领由组件层过滤）。 */
        val pets: List<PetForm> = emptyList(),
        /** 盲选 3 只（家族锁定；形态可在配置步切换）。 */
        val picked: List<PetForm> = emptyList(),
        /** ban 1 只（家族级，2026-10-14 用户验收收敛）。 */
        val bans: List<PetForm> = emptyList(),
        /** 我方反制配置（与 picked 同序）。 */
        val configs: List<DraftPetConfig> = emptyList(),
        /** 服务端生成结果（含 modeRules/draftToken；进入 CONFIG 步非空）。 */
        val draft: DraftGenerateResponse? = null,
        /** AI 三只本地解析形态（揭示卡数据源；与 draft.team 同序）。 */
        val enemyForms: List<PetForm> = emptyList(),
        /** 首发索引（0..2，3 选 1）。 */
        val starterIndex: Int = 0,
        /** 已上线共鸣魔法列表（队伍级配置项数据源；PetRepository FFI resonance_magics）。 */
        val resonanceMagics: List<ResonanceMagic> = emptyList(),
        /** 队伍共鸣魔法（道具 itemId；null = 不携带。2026-10-15 用户反馈补配置入口，
         *  此前恒 null → 选秀局玩家带不上共鸣魔法）。 */
        val magicItemId: Int? = null,
        /** AI 难度（Free/Standard/Elite；默认设备档，开局前一次性选定）。 */
        val grade: String = "Standard",
        val generating: Boolean = false,
        val starting: Boolean = false,
        /** 一次性提示（拦截/错误文案；Screen 消费后清除）。 */
        val message: String? = null,
        /** 上次成型配队（2026-10-26：null = 无记忆，「沿用上次配队」入口隐藏）。 */
        val reuseMemory: DraftReuseStore.Memory? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 开战导航事件（battle 路由 URL；Screen 消费后清除）。 */
    private val _battleRoute = MutableStateFlow<String?>(null)
    val battleRoute: StateFlow<String?> = _battleRoute.asStateFlow()

    /** 已沿用、待生成后带入配装的快照（手动改选/改 ban 即作废，防错配到别只） */
    private var pendingReuseMemory: DraftReuseStore.Memory? = null

    init {
        // 难度默认 = 设备基准档（对齐 P0-5 deviceBaseGrade；选秀局新链路无历史胜率样本）。
        _uiState.update {
            it.copy(grade = AiDifficultySelector.deviceBaseGrade(Runtime.getRuntime().availableProcessors()))
        }
        viewModelScope.launch {
            val memory = runCatching { draftReuseStore.load() }.getOrNull()
            _uiState.update { it.copy(reuseMemory = memory) }
            try {
                petRepository.initialize()
                val pets = petRepository.getAllPets()
                // 共鸣魔法清单（已上线子集；加载失败不阻塞流程——配置项隐藏即可）。
                val magics = runCatching { petRepository.resonanceMagics().filter { m -> m.isReleased } }
                    .getOrDefault(emptyList())
                _uiState.update { it.copy(petsLoading = false, pets = pets, resonanceMagics = magics) }
            } catch (e: Exception) {
                _uiState.update { it.copy(petsLoading = false, message = "图鉴加载失败：${e.message}") }
            }
        }
    }

    // ── 步骤 ①：盲选 3 只 ──────────────────────────────────────

    /**
     * 盲选一只：同链冲突拦截（家族唯一，文案对齐 TeamEditViewModel g2 口径）；
     * 满 3 只由 UI 关闭选择面板。
     */
    fun pickPet(formUid: String) {
        val st = _uiState.value
        val pet = st.pets.firstOrNull { it.id == formUid } ?: return
        if (st.picked.any { AiRandomTeamSampler.familyKeyOf(it) == AiRandomTeamSampler.familyKeyOf(pet) }) {
            _uiState.update { it.copy(message = "无法上阵同家族精灵") }
            return
        }
        if (st.picked.size >= DRAFT_TEAM_SIZE) return
        pendingReuseMemory = null
        _uiState.update { it.copy(picked = it.picked + pet) }
    }

    /** 盲选满 3 只 → 进入 ban 步。 */
    fun confirmPicked() {
        val st = _uiState.value
        if (st.picked.size != DRAFT_TEAM_SIZE) return
        _uiState.update { it.copy(step = DraftStep.BAN) }
    }

    /** ban 步返回盲选（保留已选）。 */
    fun backToPick() {
        _uiState.update { it.copy(step = DraftStep.PICK) }
    }

    /**
     * 一键沿用上次配队（用户 2026-10-26 拍板）：盲选 3 + ban + 共鸣魔法一次填好，
     * 生成后自动带入上次配装（[buildInitialConfigs]）。
     * 目录定位不到任一记忆家族 → 整体拒绝并提示，禁止按名猜/部分填充。
     */
    fun reuseLastTeam() {
        val st = _uiState.value
        val memory = st.reuseMemory ?: return
        if (st.pets.isEmpty()) {
            _uiState.update { it.copy(message = "图鉴加载中，请稍后再试") }
            return
        }
        val resolved = memory.picks.map { resolveMemoryPet(it, st.pets) }
        if (resolved.any { it == null }) {
            _uiState.update { it.copy(message = "上次配队已失效（精灵数据变动），请手动选择") }
            return
        }
        val pets = resolved.filterNotNull()
        if (pets.map { AiRandomTeamSampler.familyKeyOf(it) }.distinct().size != DRAFT_TEAM_SIZE) {
            _uiState.update { it.copy(message = "上次配队已失效（精灵数据变动），请手动选择") }
            return
        }
        val pickedKeys = pets.map { AiRandomTeamSampler.familyKeyOf(it) }.toSet()
        val ban = memory.banFamilyKey
            ?.takeIf { it !in pickedKeys }
            ?.let { key ->
                st.pets.firstOrNull {
                    AiRandomTeamSampler.familyKeyOf(it) == key && !it.isLeaderForm
                }
            }
        pendingReuseMemory = memory
        _uiState.update {
            it.copy(
                picked = pets,
                bans = listOfNotNull(ban),
                magicItemId = memory.magicItemId,
                step = DraftStep.BAN,
                message = if (memory.banFamilyKey != null && ban == null) {
                    "上次的 Ban 位已失效，请重新选择"
                } else {
                    null
                },
            )
        }
    }

    /** 记忆快照 → 当前图鉴形态（链键严格匹配 + formUid 精确；首领形态不可携带） */
    private fun resolveMemoryPet(mem: DraftReuseStore.PetMemory, pets: List<PetForm>): PetForm? {
        val byChain = pets.filter {
            AiRandomTeamSampler.familyKeyOf(it) == mem.familyKey && !it.isLeaderForm
        }
        return byChain.firstOrNull { it.id == mem.formUid } ?: byChain.firstOrNull()
    }

    // ── 步骤 ②：ban 1 只 ──────────────────────────────────────

    /** ban 一只（家族级）：与已 ban 重复拦截；满 2 只由 UI 关闭选择面板。 */
    fun banPet(formUid: String) {
        val st = _uiState.value
        val pet = st.pets.firstOrNull { it.id == formUid } ?: return
        if (st.bans.any { AiRandomTeamSampler.familyKeyOf(it) == AiRandomTeamSampler.familyKeyOf(pet) }) {
            _uiState.update { it.copy(message = "这只已经 Ban 过了") }
            return
        }
        if (st.bans.size >= DRAFT_BAN_SIZE) return
        _uiState.update { it.copy(bans = it.bans + pet) }
    }

    /** 提交 ban 并生成对面阵容（登录门 + 服务端小轴池采样）→ 揭示并初始化我方默认配置。 */
    fun generate() {
        val st = _uiState.value
        if (st.generating || st.bans.size != DRAFT_BAN_SIZE) return
        val token = authRepository.getAccessTokenValue()
        if (token == null) {
            _uiState.update { it.copy(message = "在线对战需要登录账号后才能使用") }
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(generating = true, message = null) }
            try {
                // bans = family_id 列表（链级，恰 2 个；服务端契约 body {"bans":[...]})。
                val resp = draftApi.generateDraftTeam(
                    DraftGenerateRequest(bans = st.bans.map { it.familyId }),
                    "Bearer $token",
                )
                if (!resp.isSuccessful) {
                    val err = runCatching {
                        JsonParser.parseString(resp.errorBody()?.string().orEmpty())
                            .asJsonObject?.get("error")?.asString
                    }.getOrNull()
                    val msg = when {
                        err == "pool_exhausted" -> "可选池不足（Ban 掉的太多），请调整 Ban 位"
                        resp.code() == 403 -> "功能暂未开放（服务端灰度中）"
                        resp.code() == 401 -> "登录已过期，请重新登录后再试"
                        else -> "生成失败，请稍后重试"
                    }
                    _uiState.update { it.copy(message = msg) }
                    return@launch
                }
                val body = resp.body()
                // modeRules 必须下发（lives 唯一真相源在服务端，L1-018 客户端禁止兜底硬编码；
                // 缺失 = 契约违例，按生成失败处理而非伪造规则值）。
                if (body == null || body.team.size != DRAFT_TEAM_SIZE || body.modeRules == null) {
                    _uiState.update { it.copy(message = "生成失败，请稍后重试") }
                    return@launch
                }
                // 揭示三只身份解析（form_uid 精确 → confId 回落主形态；禁止按名猜）。
                val forms = withContext(Dispatchers.IO) {
                    body.team.map { resolveEnemyForm(it.confId, it.formUid) }
                }
                if (forms.any { it == null }) {
                    _uiState.update { it.copy(message = "对面阵容解析失败（数据版本差异），请重新生成") }
                    return@launch
                }
                _uiState.update {
                    it.copy(
                        draft = body,
                        enemyForms = forms.mapNotNull { f -> f },
                        // 默认全空（反制配置全开放；技能必填由开战校验）；
                        // 若盲选步沿用了上次配队 → 按 familyKey 带入上次配装。
                        configs = buildInitialConfigs(it.picked),
                        starterIndex = 0,
                        step = DraftStep.CONFIG,
                    )
                }
            } catch (e: Exception) {
                _uiState.update { it.copy(message = "生成失败，请稍后重试") }
            } finally {
                _uiState.update { it.copy(generating = false) }
            }
        }
    }

    // ── 步骤 ③：反制配置 + 首发 + 难度 ────────────────────────

    /** 更新单只配置（不可变替换）。 */
    fun updateConfig(index: Int, transform: (DraftPetConfig) -> DraftPetConfig) {
        _uiState.update { st ->
            if (index !in st.configs.indices) return@update st
            st.copy(configs = st.configs.mapIndexed { i, c -> if (i == index) transform(c) else c })
        }
    }

    /** 切换形态（非首领形态；家族锁定，切换清空已选技能——可学面随形态变化）。 */
    fun changeForm(index: Int, formUid: String) {
        updateConfig(index) { it.copy(formUid = formUid, skills = emptyList()) }
    }

    /** 个体值维开关（最多 3 项；未选 = 满个体）。 */
    fun toggleIv(index: Int, ivKey: String) {
        updateConfig(index) { c ->
            if (ivKey in c.ivKeys) {
                c.copy(ivKeys = c.ivKeys - ivKey)
            } else if (c.ivKeys.size >= DRAFT_IV_MAX) {
                _uiState.update { it.copy(message = "个体值最多选 $DRAFT_IV_MAX 项") }
                c
            } else {
                c.copy(ivKeys = c.ivKeys + ivKey)
            }
        }
    }

    /** 技能开关（最多 4 个）。 */
    fun toggleSkill(index: Int, skillId: Int) {
        updateConfig(index) { c ->
            if (skillId in c.skills) {
                c.copy(skills = c.skills - skillId)
            } else if (c.skills.size >= DRAFT_SKILL_MAX) {
                _uiState.update { it.copy(message = "技能最多携带 $DRAFT_SKILL_MAX 个") }
                c
            } else {
                c.copy(skills = c.skills + skillId)
            }
        }
    }

    /** 「按常见配装填入」：wiki 常见配装（众数性格/天分 top3/血脉众数/携带率 top4）。 */
    fun applyCommonBuild(index: Int) {
        val st = _uiState.value
        val form = st.pets.getOrNull(index) ?: return
        val config = st.configs.getOrNull(index) ?: return
        val currentForm = formOfUid(config.formUid) ?: form
        viewModelScope.launch {
            val build = wikiBuildFor(currentForm)
            if (!build.hasReference) {
                _uiState.update { it.copy(message = "这只精灵暂无实战配装参考") }
                return@launch
            }
            updateConfig(index) { c ->
                c.copy(
                    nature = build.nature,
                    ivKeys = build.ivKeys,
                    bloodline = build.bloodline,
                    skills = build.skillIds,
                )
            }
        }
    }

    fun setStarter(index: Int) {
        if (index in 0 until DRAFT_TEAM_SIZE) {
            _uiState.update { it.copy(starterIndex = index) }
        }
    }

    /** 队伍共鸣魔法（道具 itemId；null = 不携带。写入 playerTeam.resonanceMagicItemId → 快照 my.resonance_magic）。 */
    fun setMagic(itemId: Int?) {
        _uiState.update { it.copy(magicItemId = itemId) }
    }

    /** 咕噜球（BallType.name 字符串；None = 未指定 → 存 null。镜像 TeamEditViewModel.updateSlotBallType）。 */
    fun updateBallType(index: Int, ball: BallType) {
        updateConfig(index) { it.copy(ballType = if (ball == BallType.None) null else ball.name) }
    }

    /** 难度三档（开局前一次性选定，ADR-054 口径；对局中不可改）。 */
    fun setGrade(grade: String) {
        if (grade in setOf("Free", "Standard", "Elite")) {
            _uiState.update { it.copy(grade = grade) }
        }
    }

    // ── 开战 ───────────────────────────────────────────────────

    /**
     * 生成后初始配置：有沿用快照 → 按 familyKey 带入上次配装（形态按目录校正）；
     * 无键匹配 = 保持全空（禁止按槽位猜配）。
     */
    private fun buildInitialConfigs(picked: List<PetForm>): List<DraftPetConfig> {
        val memory = pendingReuseMemory
        pendingReuseMemory = null
        val pets = _uiState.value.pets
        return picked.map { pet ->
            val key = AiRandomTeamSampler.familyKeyOf(pet)
            val mem = memory?.picks?.firstOrNull { it.familyKey == key }
            if (mem == null) {
                DraftPetConfig(formUid = pet.id)
            } else {
                val formUid = pets.firstOrNull {
                    it.id == mem.formUid && AiRandomTeamSampler.familyKeyOf(it) == key
                }?.id ?: pet.id
                DraftPetConfig(
                    formUid = formUid,
                    nature = mem.nature,
                    ivKeys = mem.ivKeys,
                    bloodline = mem.bloodline,
                    skills = mem.skills,
                    ballType = mem.ballType,
                )
            }
        }
    }

    /** 记录本次成型配队（3 只均已配技能时；供下次一键沿用） */
    private fun rememberReuseTeam(st: UiState) {
        if (st.picked.size != DRAFT_TEAM_SIZE || st.configs.size != st.picked.size) return
        val memory = DraftReuseStore.Memory(
            picks = st.picked.mapIndexed { i, pet ->
                val cfg = st.configs[i]
                DraftReuseStore.PetMemory(
                    familyKey = AiRandomTeamSampler.familyKeyOf(pet),
                    formUid = cfg.formUid,
                    name = st.pets.firstOrNull { it.id == cfg.formUid }?.petName ?: pet.petName,
                    nature = cfg.nature,
                    ivKeys = cfg.ivKeys,
                    bloodline = cfg.bloodline,
                    skills = cfg.skills,
                    ballType = cfg.ballType,
                )
            },
            banFamilyKey = st.bans.firstOrNull()?.let { AiRandomTeamSampler.familyKeyOf(it) },
            magicItemId = st.magicItemId,
            updatedAt = System.currentTimeMillis(),
        )
        runCatching { draftReuseStore.save(memory) }
        _uiState.update { it.copy(reuseMemory = memory) }
    }

    /**
     * 开战：校验技能非空 → 物化我方 3 槽 + AI 三只 wiki 配装 → 会话载荷写入
     * [DraftBattleSessionStore] → 发 battle 路由导航事件（复用既有对战页开局）。
     */
    fun startBattle() {
        val st = _uiState.value
        val draft = st.draft ?: return
        if (st.starting) return
        if (st.configs.any { it.skills.isEmpty() }) {
            _uiState.update { it.copy(message = "每只精灵至少配置 1 个技能") }
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(starting = true, message = null) }
            try {
                rememberReuseTeam(st)
                val playerTeam = Team(
                    id = DRAFT_TEAM_ID,
                    name = "选秀挑战",
                    // 3 槽即 3v3（引擎按快照 pets 数组跑，不要求凑满 6 槽）。
                    slots = st.configs.map {
                        DraftBattleSupport.toTeamSlot(it.formUid, it.nature, it.ivKeys, it.bloodline, it.skills, it.ballType)
                    },
                    // 队伍共鸣魔法（2026-10-15 用户反馈补配置入口；null = 不携带 →
                    // BattleTeamSpecBuilder 不写 my.resonance_magic，引擎按未携带初始化）。
                    resonanceMagicItemId = st.magicItemId,
                )
                // AI 三只按 wiki 常见配装物化（与服务端揭示身份同序；保证「揭示的对手 = 实际对手」）。
                val enemySlots = st.enemyForms.map { form ->
                    val b = wikiBuildFor(form)
                    DraftBattleSupport.toTeamSlot(form.id, b.nature, b.ivKeys, b.bloodline, b.skillIds)
                }
                draftSessionStore.put(
                    PendingDraftBattle(
                        playerTeam = playerTeam,
                        enemyFormUids = st.enemyForms.map { it.id },
                        enemySlots = enemySlots,
                        enemyName = "选秀对手",
                        meta = DraftMeta(
                            lives = draft.modeRules.lives,
                            coreId = draft.coreId,
                            poolVersion = draft.poolVersion,
                            draftToken = draft.draftToken,
                        ),
                        starterIndex = st.starterIndex,
                    ),
                )
                _battleRoute.value =
                    "battle?teamId=$DRAFT_TEAM_ID&aiGrade=${st.grade}&aiSource=${BattleViewModel.AI_SOURCE_EXPLICIT}" +
                        "&draft=1&starter=${st.starterIndex}"
            } catch (e: Exception) {
                _uiState.update { it.copy(message = "开局准备失败：${e.message}") }
            } finally {
                _uiState.update { it.copy(starting = false) }
            }
        }
    }

    /** Screen 消费导航事件后清除。 */
    fun onBattleNavigated() {
        _battleRoute.value = null
    }

    /** Screen 消费提示后清除。 */
    fun onMessageShown() {
        _uiState.update { it.copy(message = null) }
    }

    // ── 内部辅助 ───────────────────────────────────────────────

    /** 当前形态对象（config.formUid → PetForm；防御性回落盲选形态）。 */
    fun formOfUid(formUid: String): PetForm? = _uiState.value.pets.firstOrNull { it.id == formUid }

    /**
     * 形态可学技能池（配置卡技能选择数据源；学习方式白名单过滤 + 去重，IO 线程）。
     * 与 [wikiBuildFor] 的可学面口径同源（Web SKILL_POOL_METHODS）。
     */
    suspend fun skillPoolFor(formUid: String): List<Skill> = withContext(Dispatchers.IO) {
        petRepository.skillsForFormWithMethod(formUid)
            .filter { it.learnMethod.isBlank() || it.learnMethod in SKILL_POOL_METHODS }
            .distinctBy { it.id }
    }

    /** 家族非首领形态列表（形态切换下拉候选；家族锁定仅形态属配置面）。 */
    fun normalFormsOf(picked: PetForm): List<PetForm> =
        if (picked.familyId.isBlank()) {
            listOf(picked)
        } else {
            _uiState.value.pets.filter { it.familyId == picked.familyId && !it.isLeaderForm }
        }

    /**
     * 身份解析（CORR-RECOG 铁律：form_uid 精确匹配优先，禁止按名字猜）：
     * form_uid 未命中（目录版本差）→ conf_id（gamePetId）反查，主形态优先。
     */
    private fun resolveEnemyForm(confId: Long, formUid: String): PetForm? {
        val pets = _uiState.value.pets
        pets.firstOrNull { it.id == formUid }?.let { return it }
        val byConf = pets.filter { it.gamePetId?.toLong() == confId }
        return byConf.firstOrNull { it.isPrimaryForm } ?: byConf.firstOrNull()
    }

    /**
     * wiki 常见配装解析（我方一键填入与 AI 物化共用单点；数据源 TrainingReferenceIndex）。
     * IO 均切后台线程（资产读取/技能库查询，L2-017）。
     */
    private suspend fun wikiBuildFor(form: PetForm): WikiBuild {
        val app = application.applicationContext
        val hints = withContext(Dispatchers.IO) {
            TrainingReferenceIndex.buildHints(app, form.id, form.petName)
        }
        val nature = hints
            ?.takeIf { !it.natureName.isNullOrEmpty() && it.natureUp != null && it.natureDown != null }
            ?.let { TrainingReferenceIndex.natureStorageString(it.natureName!!, it.natureUp!!, it.natureDown!!) }
        val ivKeys = DraftBattleSupport.talentStatsToIvKeys(hints?.talentStats ?: emptyList())
        val bloodName = withContext(Dispatchers.IO) {
            TrainingReferenceIndex.formDataFor(app, form.id, form.petName)
        }?.pvp?.bloods?.firstOrNull()?.name
        val bloodline = DraftBattleSupport.bloodlineSlotValueOf(bloodName)
        // 技能：形态可学面（学习方式白名单，Web SKILL_POOL_METHODS 同口径）∩ 携带率排序 top4。
        val learnable = withContext(Dispatchers.IO) {
            petRepository.skillsForFormWithMethod(form.id)
                .filter { it.learnMethod.isBlank() || it.learnMethod in SKILL_POOL_METHODS }
        }
        val usage = withContext(Dispatchers.IO) {
            TrainingReferenceIndex.skillUsage(app, form.id, form.petName)
        }
        val skillIds = if (usage != null && learnable.any { (usage[it.id] ?: 0) > 0 }) {
            // 携带率降序 → 威力降序 → 名称升序（与 EnemyConfigMatcher G5 预填同口径）。
            learnable.sortedWith(
                compareByDescending<com.loyshowdown.core.data.model.Skill> { usage[it.id] ?: 0 }
                    .thenByDescending { it.power }
                    .thenBy { it.name },
            ).take(DRAFT_SKILL_MAX).map { it.id }
        } else {
            emptyList()
        }
        return WikiBuild(nature, ivKeys, bloodline, skillIds)
    }

    companion object {
        /** 选秀队规模（3v3）。 */
        const val DRAFT_TEAM_SIZE = 3

        /** ban 位数量（固定 2）。 */
        const val DRAFT_BAN_SIZE = 1  // 2026-10-14 用户验收：2 ban 对 3v3 太多，收敛为 1

        /** 个体值自选上限（wiki 天分 top-3「3 项 60」语义）。 */
        const val DRAFT_IV_MAX = 3

        /** 技能槽上限。 */
        const val DRAFT_SKILL_MAX = 4

        /** 我方选秀队路由 teamId（非持久化队伍标识；对战页经会话存储取真实载荷）。 */
        const val DRAFT_TEAM_ID = "draft_battle"

        /**
         * 技能池学习方式白名单（Web draftMaterialize.SKILL_POOL_METHODS 同口径；
         * 血脉/传说技不入池。Android learn_method 取值 base/level_up/stone/bloodline/legend，
         * 'skill_stone' 为 Web 侧取值、Android 侧保留兼容）。
         */
        private val SKILL_POOL_METHODS = setOf("base", "level_up", "stone", "skill_stone")
    }
}
