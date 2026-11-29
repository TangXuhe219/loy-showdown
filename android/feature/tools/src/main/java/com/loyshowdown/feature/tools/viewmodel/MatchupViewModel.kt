package com.loyshowdown.feature.tools.viewmodel

import android.content.Context
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.MatchupAnalyzer
import com.loyshowdown.core.data.model.MatchupBuild
import com.loyshowdown.core.data.model.MatchupMode
import com.loyshowdown.core.data.model.MatchupSummary
import com.loyshowdown.core.data.model.MatchupWinrateMerger
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.RealMatchupEnemySource
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.getDoubleOrNull
import com.loyshowdown.core.data.model.getIntOr
import com.loyshowdown.core.data.model.getStringOrNull
import com.loyshowdown.core.data.model.natureIdToModifier
import com.loyshowdown.core.data.model.parseNatureId
import com.loyshowdown.core.data.repository.AnalyticsRepository
import com.loyshowdown.core.data.repository.FormationTemplateRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.TeamRepository
import com.loyshowdown.core.data.service.WikiCommonBuildResolver
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 对位分析 ViewModel（Android 数据 Tab）。
 *
 * 实际实现效果（2026-08-22 对齐 Flutter _MatchupDataTab + matchupProvider；B4-3 拆分双模式）：
 * - 双模式：[MatchupMode.IDEAL] 理想（双方满个体/最大化性格博弈）/
 *   [MatchupMode.COMMON_BUILD] 实战（B4-3：服务端常见配装三层 share>wiki>template +
 *   我方本地阵容槽位 → 带配置对位实算 + enemySource 口径戳 + 实战胜率卡）。
 * - 数据流：全部精灵（PetRepository.getAllPets）+ 各形态技能池 → MatchupAnalyzer
 *   批量计算 → StateFlow 三态（loading / error / data）。
 * - 计算在 [Dispatchers.Default]，技能预加载在 [Dispatchers.IO]，不阻塞主线程。
 * - 幂等：同一形态重复进入不重算；缓存 allPets / skills 表，模式切换只重算分析。
 * - 2026-10-11（ADR-096 对齐 Web 缓存口径）：
 *   ①分析结果按「形态 × 模式」缓存（切 A→B→A 不重算 A）；
 *   ②数据指纹失效检测——[PetRepository.getDataVersionInfo]（data_version/build_id/pack_version）
 *   任一变化即丢弃 allPets / skills / 结果全部缓存重算（图鉴数据包更新后不吐旧账）。
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）、L1-013（数据经 Repository）
 */
@HiltViewModel
class MatchupViewModel @Inject constructor(
    private val petRepository: PetRepository,
    private val formationTemplateRepository: FormationTemplateRepository,
    private val teamRepository: TeamRepository,
    private val analyticsRepository: AnalyticsRepository,
) : ViewModel() {

    data class UiState(
        val mode: MatchupMode = MatchupMode.IDEAL,
        val isLoading: Boolean = false,
        val summary: MatchupSummary? = null,
        val error: String? = null,
        /** B4-3 实战模式：敌方配装口径（null = 理想口径或未加载完成）。 */
        val enemySource: RealMatchupEnemySource? = null,
        /**
         * 实战对位胜率（B4-3，对齐 Web real 模式胜率卡）：链合并后行；null = 未登录/
         * 加载中/失败（静默降级，UI 按 winrateLoaded 区分）。
         */
        val winrate: List<MatchupWinrateMerger.Entry>? = null,
        val winrateLoaded: Boolean = false,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 当前被分析形态（切换形态时更新）。 */
    private var currentForm: PetForm? = null

    /** wiki 兜底层（TrainingReferenceIndex 资产读取）需要的应用上下文（Screen 侧传入）。 */
    @Volatile
    private var appContext: Context? = null

    /** 全部精灵缓存（数据指纹不变期间复用）。 */
    private var cachedAllPets: List<PetForm>? = null

    /** formUid → 技能缓存（数据指纹不变期间复用）。 */
    private var cachedSkillsByForm: Map<String, List<Skill>>? = null

    /** 分析结果缓存（key = "formId|mode"；数据指纹不变期间复用，切回旧形态不重算）。 */
    private val summaryByKey = LinkedHashMap<String, MatchupSummary>()

    /** 数据指纹（data_version/build_id/pack_version 拼接；变化 ⇒ 全部缓存失效重算）。 */
    private var dataFingerprint: String? = null

    /** 计算任务句柄（模式切换/形态切换时取消旧任务防竞态）。 */
    private var refreshJob: Job? = null

    /** 加载指定形态的对位分析（幂等防重；命中结果缓存直接复用）。 */
    fun loadMatchups(form: PetForm, context: Context? = null) {
        context?.let { appContext = it.applicationContext }
        val formId = form.id
        if (currentForm?.id == formId && !_uiState.value.isLoading &&
            summaryByKey.containsKey(cacheKey(formId, _uiState.value.mode))
        ) {
            Log.d("LoyShowdown", "[MatchupViewModel.loadMatchups] 同形态已加载，跳过")
            return
        }
        currentForm = form
        refresh()
    }

    /** 切换对位模式（理想/实战），触发重新计算。 */
    fun setMode(mode: MatchupMode, context: Context? = null) {
        context?.let { appContext = it.applicationContext }
        if (_uiState.value.mode == mode) return
        _uiState.value = _uiState.value.copy(mode = mode)
        refresh()
    }

    /** 结果缓存键（形态 × 模式）。 */
    private fun cacheKey(formId: String, mode: MatchupMode): String = "$formId|${mode.name}"

    /** 重新计算对位分析（取消旧任务，避免切换竞态）。 */
    private fun refresh() {
        val form = currentForm ?: return
        refreshJob?.cancel()
        refreshJob = viewModelScope.launch {
            val t0 = System.currentTimeMillis()
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            try {
                // 2026-08-31（竞态修复）：确保精灵仓库就绪后再 getAllPets()
                //（冷启动直接进对位分析时此前会抛 "Repository not initialized"）。
                petRepository.initialize()

                // ADR-096 ②：数据指纹检测——data_version/build_id/pack_version 任一变化
                // ⇒ 图鉴/技能/结果缓存全部失效（数据包更新后不吐旧账）
                val (dataVersion, dataBuildId, packVersion) = petRepository.getDataVersionInfo()
                val fp = "$dataVersion|$dataBuildId|$packVersion"
                if (fp != dataFingerprint) {
                    if (dataFingerprint != null) {
                        Log.i("LoyShowdown", "[MatchupViewModel.refresh] 数据指纹变化，丢弃全部缓存: $dataFingerprint -> $fp")
                    }
                    dataFingerprint = fp
                    cachedAllPets = null
                    cachedSkillsByForm = null
                    summaryByKey.clear()
                }

                // 命中结果缓存（同形态同模式且指纹未变）⇒ 直接复用，不重算
                val key = cacheKey(form.id, _uiState.value.mode)
                summaryByKey[key]?.let { cached ->
                    _uiState.value = _uiState.value.copy(isLoading = false, summary = cached, error = null)
                    Log.d("LoyShowdown", "[MatchupViewModel.refresh] 命中结果缓存: $key")
                    return@launch
                }

                // 全部精灵 + 技能池（IO 一次性预加载并缓存）
                val (allPets, skillsMap) = withContext(Dispatchers.IO) {
                    val pets = cachedAllPets ?: petRepository.getAllPets().also { cachedAllPets = it }
                    val skills = cachedSkillsByForm ?: run {
                        val map = HashMap<String, List<Skill>>()
                        for (pet in pets) {
                            map[pet.id] = petRepository.skillsForForm(pet.id)
                        }
                        map.also { cachedSkillsByForm = it }
                    }
                    pets to skills
                }
                val t1 = System.currentTimeMillis()
                Log.i("LoyShowdown", "[MatchupViewModel.refresh] 技能预加载耗时: ${t1 - t0}ms (forms=${allPets.size})")

                // 批量计算（Default 线程池，避免 FFI 阻塞主线程）。
                // B4-3：实战模式走带配置链（服务端常见配装三层 + 我方本地阵容槽位），
                // 理想模式维持原最大化口径；结果缓存 key 已含模式，互不污染。
                var enemySource: RealMatchupEnemySource? = null
                val summary = withContext(Dispatchers.Default) {
                    if (_uiState.value.mode == MatchupMode.COMMON_BUILD) {
                        val (realSummary, source) = computeRealChain(form, allPets, skillsMap)
                        enemySource = source
                        realSummary
                    } else {
                        MatchupAnalyzer(skillsByFormUid = skillsMap)
                            .analyzeAllMatchups(subjectForm = form, allPets = allPets)
                    }
                }
                summaryByKey[key] = summary
                val t2 = System.currentTimeMillis()
                Log.i(
                    "LoyShowdown",
                    "[MatchupViewModel.refresh] 完成: 分析耗时 ${t2 - t1}ms, 劣势=${summary.predators.size}, 优势=${summary.preys.size}, 均势=${summary.neutrals.size}",
                )
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    summary = summary,
                    error = null,
                    enemySource = enemySource.takeIf { _uiState.value.mode == MatchupMode.COMMON_BUILD },
                )

                // ── 实战对位胜率（B4-3，对齐 Web real 模式胜率卡；未登录/失败静默置 null）──
                if (_uiState.value.mode == MatchupMode.COMMON_BUILD) {
                    _uiState.value = _uiState.value.copy(winrate = null, winrateLoaded = false)
                    val winrate = runCatching {
                        val chainIndex = MatchupWinrateMerger.chainFinalNameIndex(allPets)
                        val queryName = MatchupWinrateMerger.queryNameFor(chainIndex, form.petName)
                        val resp = analyticsRepository.getMatchups(
                            petName = queryName,
                            seasonId = null,
                            limit = 100,
                            minSamples = 1,
                            order = "desc",
                        )
                        val raw = resp.getAsJsonArray("entries")?.mapNotNull { el ->
                            if (!el.isJsonObject) return@mapNotNull null
                            val o = el.asJsonObject
                            val win = o.getIntOr("win_count", 0)
                            val loss = o.getIntOr("loss_count", 0)
                            val opponentName = o.getStringOrNull("opponent_name") ?: return@mapNotNull null
                            MatchupWinrateMerger.Entry(
                                opponentName = opponentName,
                                winCount = win,
                                lossCount = loss,
                                totalMatches = o.getIntOr("total_matches", win + loss),
                                winRate = runCatching { o.get("win_rate")?.asDouble ?: 0.0 }.getOrDefault(0.0),
                                // ADR-246 D5：与 Web 同口径——玩家口径优先 + 样本闸；
                                // 旧实现只填池化 winRate，胜率卡恒绕过闸（可画 0%/100%）。
                                winRatePlayer = o.getDoubleOrNull("win_rate_player"),
                                uniqueDecidedUsers = o.getIntOr("unique_decided_users", 0),
                                winRateDecided = o.getIntOr("win_rate_decided", win + loss),
                                winRateSufficient = runCatching {
                                    o.get("win_rate_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean
                                }.getOrNull(),
                            )
                        }.orEmpty()
                        MatchupWinrateMerger.merge(raw, chainIndex, minSamples = 5, limit = 20)
                    }.getOrElse {
                        Log.w("LoyShowdown", "[MatchupViewModel] 实战胜率加载失败(静默): ${it.message}")
                        null
                    }
                    _uiState.value = _uiState.value.copy(winrate = winrate, winrateLoaded = true)
                } else {
                    _uiState.value = _uiState.value.copy(winrate = null, winrateLoaded = false)
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MatchupViewModel.refresh] 计算异常: $e")
                _uiState.value = _uiState.value.copy(isLoading = false, error = e.message)
            }
        }
    }

    /**
     * 实战模式计算链（B4-3，对齐 Web analyzeRealMatchups）。
     *
     * 实际实现效果：
     * - 敌方配装三层兜底：服务端 share（广场快照聚合）→ wiki 培养参考（万样本众数）→
     *   服务端 template 兜底；服务端整体失败时全走 wiki（口径戳 WIKI）；
     * - 我方配置：本地阵容库首个含该形态的槽位（formId 精确 → 家族兜底）；
     * - 任一层都没有的形态 → 理想口径（分析器内自动回退）。
     * 返回（summary, enemySource）；summary 恒非 null（最差 = 理想口径全量）。
     */
    private suspend fun computeRealChain(
        form: PetForm,
        allPets: List<PetForm>,
        skillsMap: Map<String, List<Skill>>,
    ): Pair<MatchupSummary, RealMatchupEnemySource> {
        val context = appContext
        val configs = formationTemplateRepository.fetchCommonBuilds(allPets)
        val configByUid = configs?.associateBy { it.petFormUid }

        var wikiFilled = 0
        val buildByFormId = HashMap<String, MatchupBuild>()
        for (pet in allPets) {
            val cfg = configByUid?.get(pet.id)
            val share = cfg?.takeIf { it.source == "share" }
            val wiki = if (context != null) {
                runCatching {
                    WikiCommonBuildResolver.resolve(context, pet.id, pet.petName, petRepository)
                }.getOrNull()
            } else {
                null
            }
            val build = when {
                share != null -> buildFromConfig(share, pet, skillsMap)
                wiki != null -> { wikiFilled++; wiki }
                cfg != null -> buildFromConfig(cfg, pet, skillsMap) // template 档
                else -> null
            }
            if (build != null) buildByFormId[pet.id] = build
        }
        val enemySource = when {
            configByUid == null -> RealMatchupEnemySource.WIKI
            wikiFilled > 0 -> RealMatchupEnemySource.MIXED
            else -> RealMatchupEnemySource.SERVER
        }

        val subjectBuild = resolveSubjectBuild(form, allPets)
        val summary = MatchupAnalyzer(skillsByFormUid = skillsMap).analyzeAllMatchupsWithBuilds(
            subjectForm = form,
            allPets = allPets,
            subjectBuild = subjectBuild,
            enemyBuildOf = { buildByFormId[it.id] },
        )
        Log.i(
            "LoyShowdown",
            "[MatchupViewModel.computeRealChain] 敌方配置=${configByUid?.size ?: 0}(wiki顶替=$wikiFilled), 我方配置=${subjectBuild != null}, source=$enemySource",
        )
        return summary to enemySource
    }

    /** 服务端配置 → [MatchupBuild]：性格增降引擎枚举名解析（双 null=中性）；技能按名匹配形态技能池。 */
    private fun buildFromConfig(
        cfg: FormationTemplateRepository.CommonBuildConfig,
        form: PetForm,
        skillsMap: Map<String, List<Skill>>,
    ): MatchupBuild {
        val nature = runCatching {
            val inc = cfg.natureIncreased?.uppercase()?.let { MatchupAnalyzer.Stat.valueOf(it) }
            val dec = cfg.natureDecreased?.uppercase()?.let { MatchupAnalyzer.Stat.valueOf(it) }
            if (inc != null && dec != null) MatchupAnalyzer.Nature(inc, dec) else null
        }.getOrNull()
        val pool = skillsMap[form.id].orEmpty()
        val skills = if (cfg.skillNames.isEmpty()) {
            emptyList()
        } else {
            pool.filter { it.name in cfg.skillNames }
        }
        return MatchupBuild(
            nature = nature,
            natureName = cfg.natureName,
            iv = cfg.ivs,
            skills = skills,
        )
    }

    /**
     * 我方配置（对齐 Web resolveSubjectBuild）：本地阵容库首个含该形态的槽位
     * （formId 精确 → 家族兜底）→ [MatchupBuild]（性格存串经 LineupCode 性格表解析，
     * 英文 stat key 与 [MatchupAnalyzer.Nature] 同空间；未登录/无队伍返回 null=退理想）。
     */
    private suspend fun resolveSubjectBuild(form: PetForm, allPets: List<PetForm>): MatchupBuild? {
        val teams = runCatching { teamRepository.loadAllTeams() }.getOrElse {
            Log.w("LoyShowdown", "[MatchupViewModel.resolveSubjectBuild] 队伍库加载失败(退理想): ${it.message}")
            return null
        }
        val familyByFormId = allPets.associate { it.id to it.familyId }
        val slot = teams.asSequence()
            .flatMap { it.slots.asSequence() }
            .firstOrNull { it.petFormId == form.id }
            ?: teams.asSequence()
                .flatMap { it.slots.asSequence() }
                .firstOrNull { s ->
                    s.petFormId != null && familyByFormId[s.petFormId] == form.familyId
                }
            ?: return null
        if (slot.petFormId == null) return null

        val nature = slot.nature?.let { raw ->
            runCatching {
                natureIdToModifier[parseNatureId(raw)]?.let { (inc, dec) ->
                    MatchupAnalyzer.Nature(
                        increased = MatchupAnalyzer.Stat.valueOf(inc.uppercase()),
                        decreased = MatchupAnalyzer.Stat.valueOf(dec.uppercase()),
                    )
                }
            }.getOrNull()
        }
        val skills = slot.skills.mapNotNull { petRepository.getSkillById(it) }
        return MatchupBuild(
            nature = nature,
            natureName = slot.nature,
            iv = MatchupAnalyzer.Iv(
                hp = slot.ivHp,
                attack = slot.ivAttack,
                magicAttack = slot.ivMagicAttack,
                defense = slot.ivDefense,
                magicDefense = slot.ivMagicDefense,
                speed = slot.ivSpeed,
            ),
            skills = skills,
        )
    }
}
