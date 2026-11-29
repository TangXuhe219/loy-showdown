package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.PetDimensionScores
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.model.SharedPetBuild
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillScore
import com.loyshowdown.core.data.model.TraitDimScore
import com.loyshowdown.core.data.model.TraitEffect
import com.loyshowdown.core.data.model.TraitTierLabel
import com.loyshowdown.core.data.model.TypeChartAnalyzer
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.BattleHistoryRepository
import com.loyshowdown.core.data.repository.EvaluationAssetRepository
import com.loyshowdown.core.data.repository.PetDimensionScoresRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.SkillFeedbackRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.core.data.repository.TraitQuizRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.loy_showdown_ffi.getFullTypeChart

/**
 * 精灵详情 ViewModel — 管理单个精灵的详细信息、特性描述、技能列表、分享配置。
 *
 * 数据流：
 * - 外部传入 formUid 后调用 loadPet() 加载数据
 * - 并行加载：精灵基本信息（PetRankForm）、特性描述（traits 表）、
 *   该形态技能学习表（pet_form_skills，Rust Core 联查）、分享配置（GET /social/pet-builds）
 * - 通过 StateFlow 暴露给 UI 层
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow、非阻塞协程）
 */
@HiltViewModel
class PetDetailViewModel @Inject constructor(
    private val petRepository: PetRepository,
    private val socialRepository: SocialRepository,
    private val authRepository: AuthRepository,
    // 2026-08-31（F3 阵容子 Tab 接线补齐）：本地对局记录查询依赖，此前缺注入导致编译失败。
    private val battleHistoryRepository: BattleHistoryRepository,
    // 评价数据仓库（排行榜/详细评价入口按数据显隐，对齐 Flutter evaluationAvailableProvider）。
    private val evaluationAssetRepository: EvaluationAssetRepository,
    // 六维评级（ADR-111）：本地公式产物仓库 + 特性社区聚合分（服务端）。
    private val petDimensionScoresRepository: PetDimensionScoresRepository,
    private val traitQuizRepository: TraitQuizRepository,
    // ADR-115 技能公式分校准：中性计数徽章批量拉取（服务端公开端点）。
    private val skillFeedbackRepository: SkillFeedbackRepository,
) : ViewModel() {

    /** UI 状态：加载中、精灵详情、特性描述、该形态技能列表、同编号其他形态、分享配置、错误信息 */
    data class UiState(
        val isLoading: Boolean = true,
        /**
         * 形态 / 前后翻只切换中（2026-11-05 P0 加载编排）：仅在已有内容时置 true，
         * UI 保留旧内容渲染；isLoading 仅表示「首进无内容」的整页骨架，二者互斥使用。
         */
        val isSwitchingForm: Boolean = false,
        val pet: PetForm? = null,
        val traitDescription: String? = null,
        /** 特性结构化效果（trait_effects 表，P0 数据源闭环 2026-08-25）。 */
        val traitEffects: List<TraitEffect> = emptyList(),
        val skills: List<Skill> = emptyList(),
        /** 同图鉴编号的其他形态（用于形态切换）。 */
        val alternateForms: List<PetForm> = emptyList(),
        /**
         * 家族全部形态（同 family_id，用于进化链；family_id 为空时为空列表）。
         *
         * 数据源：seed_rust.db 扩展字段 family_id（批次 6 种子库 schema 扩展）。
         */
        val familyForms: List<PetForm> = emptyList(),
        /** 服务端该精灵的分享配置（配置 Tab 热门配置，匿名可浏览，加载失败降级空列表）。 */
        val sharedBuilds: List<SharedPetBuild> = emptyList(),
        /**
         * 服务端包含该精灵的公开分享阵容（配置 Tab 阵容子 Tab「阵容拆分」分区；
         * 按精灵名搜索 GET /social/lineups keyword，2026-08-31 F3 接入，失败降级空列表）。
         */
        val sharedLineups: List<SharedLineup> = emptyList(),
        /**
         * 本地对局记录中精灵名命中该精灵的对局（配置 Tab 阵容子 Tab「实战数据」分区；
         * myPetNames/enemyPetNames 命中，2026-08-31 F3 接入，失败降级空列表）。
         */
        val battleRecords: List<BattleHistoryRepository.BattleRecord> = emptyList(),
        /**
         * 本地对局快照中提取的精灵级实战配置（养成 Tab「实战数据」分区，对齐 Flutter
         * battleDataPetBuildsByPetNameProvider + BattleDataPetBuildCard，2026-09-16 S4 接入）。
         *
         * 数据源 = 本地对局记录的 my/opponentTeamSnapshotJson（TeamSpec JSON，与参考端
         * battles 表快照同键同义：name / nature_name / trait_name /
         * bloodline_type / bloodline_element / skills[].name）；
         * 排除自对弈（local_sim）与手动记录（manual_record），失败降级空列表。
         */
        val battlePetBuilds: List<BattlePetBuild> = emptyList(),
        /**
         * 综合评价数据是否可用（全量评价非空，排行榜/详细评价入口显隐门控；
         * 对齐 Flutter evaluationAvailableProvider，2026-09-16 S4 接入）。
         */
        val evaluationAvailable: Boolean = false,
        /**
         * 当前精灵是否有评价数据（详细评价按钮显隐门控；
         * 对齐 Flutter evaluationDetailProvider(pokedexNo) 非空判定）。
         */
        val hasEvaluationDetail: Boolean = false,
        /**
         * 18×18 属性克制矩阵 chart[attack][defend] = Relation（克制关系明细用）。
         *
         * 数据源：Rust damage-core getFullTypeChart()（与 TypeChart 页同源）。
         * 加载失败降级空矩阵（克制区显示「无特殊克制关系」）。
         */
        val typeChart: Map<String, Map<String, TypeChartAnalyzer.Relation>> = emptyMap(),
        /**
         * 前一只精灵（pokedexNo - 1，图鉴前后导航用；图鉴首只时为 null → 箭头禁用）。
         *
         * 对齐 Flutter _DexNavigator 的 petByPokedexNoProvider(pokedexNo - 1)。
         */
        val prevPet: PetForm? = null,
        /**
         * 后一只精灵（pokedexNo + 1，图鉴前后导航用；图鉴末只时为 null → 箭头禁用）。
         *
         * 对齐 Flutter _DexNavigator 的 petByPokedexNoProvider(pokedexNo + 1)。
         */
        val nextPet: PetForm? = null,
        /**
         * 首领形态列表（同 familyId 且 isLeaderForm=true，形态切换用）。
         *
         * 对齐 Flutter _FormSwitcher 的 leaderForms；种子库当前无首领形态数据
         *（is_leader_form 全为 0），无首领形态时为空列表（形态切换仅显示普通形态）。
         */
        val leaderForms: List<PetForm> = emptyList(),
        /**
         * 六维评级 · 当前形态公式五维行（ADR-111；本地 assets 产物，null = 无数据 →
         * 评级雷达灰态，种族值雷达不受影响）。
         */
        val petDimensionScores: PetDimensionScores? = null,
        /**
         * 六维评级 · 特性维社区聚合分（ADR-111；服务端聚合 v2 consensus_score，
         * null = 无票/拉取失败 → 该维灰态「?」，禁止 0 分顶替）。
         */
        val traitDimScore: TraitDimScore? = null,
        /**
         * 我对此特性的评级（ADR-408 AD-2；null = 未评 / 匿名 / 尚未加载）。
         * 与 [traitDimScore] 同源响应（GET /social/trait-ratings/{trait_name} 的 my_tier），
         * 图鉴特性行三分支（未登录不引导 / 未评 1.5s 浮现评级按钮 / 已评 chip + 修改评级）依据它判定。
         */
        val traitMyTier: Int? = null,
        /** 档位展示文案（服务端 tier_labels 单点下发；空 = 旧服务端 → 图鉴不显示档位名）。 */
        val traitTierLabels: List<TraitTierLabel> = emptyList(),
        /** 特性评级详情是否已尝试拉取（图鉴 1.5s 引导等它，避免「已评却先闪按钮」）。 */
        val traitRatingLoaded: Boolean = false,
        /** 特性评级提交在途（纯净评价卡档位按钮禁用，防重复提交）。 */
        val traitRatingSubmitting: Boolean = false,
        /** 特性评级提交一次性结果（UI 展示后调 [consumeTraitRatingResult] 清除）。 */
        val traitRatingResult: TraitRatingSubmitResult? = null,
        /** 全技能评分表（技能 Tab 角标 + 池概要；空 Map = 无数据静默降级）。 */
        val skillScores: Map<Long, SkillScore> = emptyMap(),
        /** ADR-115 中性计数徽章（skill_id → 已收反馈条数，不带方向；空 Map = 静默不显）。 */
        val skillFeedbackCounts: Map<Long, Int> = emptyMap(),
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 特性评级提交结果（一次性；成功/失败文案由 UI 映射，VM 不下发文案）。 */
    enum class TraitRatingSubmitResult { SAVED, FAILED }

    /**
     * 形态内容缓存（LRU ≤ 8）：formUid → 已加载 UiState 快照（含网络富化结果）。
     *
     * 2026-11-05 P0 加载编排：形态切换 / 前后翻只命中缓存即发布（零加载态零闪动，
     * 对齐 Web 端 formIndex 纯本地切换口径，骨架仅首进无内容时出现）；每个富化步骤
     * 成功后回写快照，任务被取消时缓存保底为核心内容。VM 级作用域：返回列表再进
     * 详情会新建 VM 重新加载（本地 FFI 毫秒级，可接受）。
     */
    private val contentCache = object : LinkedHashMap<String, UiState>(8, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, UiState>): Boolean =
            size > 8
    }

    /** 18×18 克制矩阵缓存：与精灵无关的纯函数结果（FFI + 解析），VM 内只算一次。 */
    private var cachedTypeChart: Map<String, Map<String, TypeChartAnalyzer.Relation>>? = null

    /** 当前加载任务句柄（防快速连点形态 chip / 连续翻只的晚到覆盖竞态）。 */
    private var loadJob: Job? = null

    /** 消费非致命错误提示（切换失败等；UI SnackBar 展示后调用，避免重复弹出）。 */
    fun consumeError() {
        if (_uiState.value.error != null) {
            _uiState.value = _uiState.value.copy(error = null)
        }
    }

    /**
     * 当前登录态（配置 Tab 空态登录门 + 反馈/数据纠错入口登录门，对齐 Flutter
     * `authStateProvider is Authenticated` 口径）。登录态变更需重进页面刷新。
     */
    fun isLoggedIn(): Boolean = authRepository.isLoggedIn()

    /**
     * 提交 / 改票当前精灵特性的评级（ADR-408 AD-2 图鉴特性行 → 纯净评价卡）。
     *
     * 当前实际实现效果：
     * - 走既有 `PUT /social/trait-ratings/{traitName}`（改票永不发币、以最后一次为准）；
     * - 成功即回填 [UiState.traitMyTier]（chip 从「给这个特性评级」切到「我的评级：X」），
     *   然后触发既有 `flash-settle` 批量结算（ADR-130 口径④，幂等）；
     * - 共识分/票数**不本地重算**：随后以服务端单特性响应刷新（零算法改动，L1-016）；
     * - 未登录直接落 FAILED（UI 已按登录态隐藏引导，此处仅兜底）。
     */
    fun submitTraitRating(tier: Int) {
        val state = _uiState.value
        val traitName = state.pet?.traitName?.takeIf { it.isNotBlank() } ?: return
        if (state.traitRatingSubmitting) return
        val token = authRepository.getAccessTokenValue()
        if (token.isNullOrBlank()) {
            _uiState.value = state.copy(traitRatingResult = TraitRatingSubmitResult.FAILED)
            return
        }
        _uiState.value = state.copy(traitRatingSubmitting = true, traitRatingResult = null)
        val formUid = state.pet?.id
        viewModelScope.launch {
            try {
                val result = traitQuizRepository.putRating(traitName, tier, token)
                // 提交期间用户可能已翻只/切形态：仅当仍是同一形态时回填（防串到别的特性）。
                if (_uiState.value.pet?.id != formUid) return@launch
                _uiState.value = _uiState.value.copy(
                    traitRatingSubmitting = false,
                    traitMyTier = result.myTier,
                    traitRatingResult = TraitRatingSubmitResult.SAVED,
                )
                // 同步回写形态缓存：否则翻只回来命中旧快照（my_tier 仍为空）会重新浮现引导。
                formUid?.let { contentCache[it] = _uiState.value }
                // 首评奖励批量结算（幂等，失败静默，不阻断评价主链路）。
                traitQuizRepository.flashSettle(token)
                // 用服务端单特性响应刷新聚合分 / 票数 / 我的评级（不克隆任何聚合算法）。
                val detail = traitQuizRepository.ratingDetail(traitName, token)
                if (detail != null && _uiState.value.pet?.id == formUid) {
                    val latest = _uiState.value
                    _uiState.value = latest.copy(
                        traitDimScore = detail.score,
                        traitMyTier = detail.myTier ?: latest.traitMyTier,
                        traitTierLabels = detail.tierLabels.ifEmpty { latest.traitTierLabels },
                    )
                    formUid?.let { contentCache[it] = _uiState.value }
                }
                Log.i("LoyShowdown", "[PetDetailViewModel] 特性评级已提交: $traitName → $tier")
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[PetDetailViewModel] 特性评级提交失败: ${e.message}")
                _uiState.value = _uiState.value.copy(
                    traitRatingSubmitting = false,
                    traitRatingResult = TraitRatingSubmitResult.FAILED,
                )
            }
        }
    }

    /** 消费特性评级一次性结果（UI 弹完 SnackBar / 关卡片后调用，避免重复提示）。 */
    fun consumeTraitRatingResult() {
        if (_uiState.value.traitRatingResult != null) {
            _uiState.value = _uiState.value.copy(traitRatingResult = null)
        }
    }

    /**
     * 加载指定精灵的详细信息、特性描述和技能学习表。
     * @param petFormUid 精灵形态 UID（pet_forms.form_uid）
     */
    fun loadPet(petFormUid: String) {
        Log.i("LoyShowdown", "[PetDetailViewModel.loadPet] 开始加载: formUid=$petFormUid")
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            // 缓存命中：直接发布（不落任何加载态，页面内容零闪动）。
            contentCache[petFormUid]?.let { cached ->
                Log.d("LoyShowdown", "[PetDetailViewModel.loadPet] 缓存命中: formUid=$petFormUid")
                _uiState.value = cached.copy(isSwitchingForm = false, error = null)
                return@launch
            }
            val hadContent = _uiState.value.pet != null
            _uiState.value = if (hadContent) {
                // 2026-11-05 P0：切换加载保留旧内容（仅标记切换中），
                // 禁止整页骨架——消灭「切形态整屏骨架屏」。
                _uiState.value.copy(isSwitchingForm = true, error = null)
            } else {
                UiState(isLoading = true)
            }
            try {
                petRepository.initialize()
                val pet = petRepository.getPetById(petFormUid)
                if (pet == null) {
                    Log.w("LoyShowdown", "[PetDetailViewModel.loadPet] 未找到精灵: formUid=$petFormUid")
                    if (hadContent) {
                        // 切换目标不存在：保留旧内容 + 错误提示，不打断当前页面。
                        _uiState.value = _uiState.value.copy(isSwitchingForm = false, error = "未找到精灵信息")
                    } else {
                        _uiState.value = UiState(isLoading = false, error = "未找到精灵信息")
                    }
                    return@launch
                }
                Log.d("LoyShowdown", "[PetDetailViewModel.loadPet] 精灵基本信息加载完成: name=${pet.petName}")
                // 并行加载：特性描述 + 技能列表
                Log.d("LoyShowdown", "[PetDetailViewModel.loadPet] 开始并行加载特性描述和技能")
                // ADR-262（2026-11-03）：特性描述按 trait_uid 精确取（同名不同效果的正确路径），
                // traitName 仅在 uid 缺失/未命中时兜底。
                val traitDesc = petRepository.traitDescriptionByUid(pet.traitUid, pet.traitName)
                // P0 数据源闭环（2026-08-25）：特性结构化效果（trait_effects 表，按 traitName 关联）。
                val traitEffects = pet.traitName?.let { petRepository.traitEffectsByTraitName(it) } ?: emptyList()
                // 技能列表：优先带学习方法版本（skill.learnMethod，技能 Tab「全部/基础技能/技能石/血脉」
                // 分组数据源，对齐 Flutter SkillPool）。旧 .so 无 querySkillsForFormWithMethod 符号时
                // 降级普通查询（learnMethod 为空串，UI 仅展示「全部」组，不阻塞）。
                val skills = try {
                    petRepository.skillsForFormWithMethod(petFormUid)
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PetDetailViewModel.loadPet] 技能带学习方法查询失败，降级 skillsForForm: $e")
                    petRepository.skillsForForm(petFormUid)
                } catch (e: UnsatisfiedLinkError) {
                    // [TODO] 兼容旧 .so（缺 querySkillsForFormWithMethod 符号 → UnsatisfiedLinkError），
                    // 待最低 FFI 版本升级后移除该降级分支。
                    Log.w("LoyShowdown", "[PetDetailViewModel.loadPet] skillsForFormWithMethod 不可用（旧 .so），降级 skillsForForm: $e")
                    petRepository.skillsForForm(petFormUid)
                }
                // 加载同图鉴编号的其他形态（用于形态切换）。
                // 性能优化（2026-08-31）：allPets 缓存全量约 500+ 条，其后多次 filter/sortedBy/findNeighborPet
                // 属于纯内存计算，原实现跑在 viewModelScope 的主线程协程上，会阻塞 UI 重组
                // （详情页 4 Tab 共享此状态，首屏加载与形态切换时主线程卡顿明显）。
                // 现整体移入 Dispatchers.Default（CPU 密集任务专用线程池），不占用主线程。
                val petDetailDerived = withContext(Dispatchers.Default) {
                    val allPets = petRepository.getAllPets()
                    val alt = allPets.filter { it.pokedexNo == pet.pokedexNo && it.id != pet.id }
                    // 家族全部形态（进化链；family_id 非空时按 family_id 过滤，进化链按 stage 排序）
                    val fam = if (pet.familyId.isNotEmpty()) {
                        allPets
                            .filter { it.familyId == pet.familyId }
                            .sortedBy { it.evolutionStage }
                    } else {
                        emptyList()
                    }
                    // 首领形态（形态切换；对齐 Flutter pet.leaderForms，种子库当前无首领数据）
                    val lead = allPets.filter { it.familyId == pet.familyId && it.isLeaderForm }
                    // 图鉴前后导航（对齐 Flutter _DexNavigator：pokedexNo ± 1 查找）
                    val prev = findNeighborPet(allPets, pet.pokedexNo - 1, pet)
                    val next = findNeighborPet(allPets, pet.pokedexNo + 1, pet)
                    PetDetailDerived(alt, fam, lead, prev, next)
                }
                val alternateForms = petDetailDerived.alternateForms
                val familyForms = petDetailDerived.familyForms
                val leaderForms = petDetailDerived.leaderForms
                val prevPet = petDetailDerived.prevPet
                val nextPet = petDetailDerived.nextPet
                // 属性克制矩阵（克制关系明细；FFI 异常降级空矩阵不阻塞）。
                // 2026-11-05 P0：矩阵与精灵无关（纯函数结果），VM 内只算一次，
                // 翻只 / 切形态零重复 FFI + 解析开销；失败结果不缓存（下次重试）。
                val typeChart = cachedTypeChart ?: try {
                    withContext(Dispatchers.IO) {
                        TypeChartAnalyzer.parseChart(getFullTypeChart())
                    }
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PetDetailViewModel] 克制矩阵加载失败，降级空矩阵: $e")
                    emptyMap()
                }.also { if (it.isNotEmpty()) cachedTypeChart = it }
                Log.i("LoyShowdown", "[PetDetailViewModel.loadPet] 核心数据加载完成: traitFound=${traitDesc != null}, skillsCount=${skills.size}, alternateForms=${alternateForms.size}, familyForms=${familyForms.size}, chartSize=${typeChart.size}")
                // 核心数据（本地 FFI，毫秒级）先发，首屏不被网络请求阻塞。
                _uiState.value = UiState(
                    isLoading = false,
                    pet = pet,
                    traitDescription = traitDesc,
                    traitEffects = traitEffects,
                    skills = skills,
                    alternateForms = alternateForms,
                    familyForms = familyForms,
                    typeChart = typeChart,
                    prevPet = prevPet,
                    nextPet = nextPet,
                    leaderForms = leaderForms,
                )
                // 核心内容入缓存：形态切换 / 翻只再次进入零加载。
                contentCache[petFormUid] = _uiState.value
                // 六维评级（ADR-111）后台填充：本地公式五维 + 全技能评分（assets 产物）
                // + 特性社区聚合分（网络）。任一失败静默降级 null/空 Map（评级雷达
                // 对应维度灰态，不影响种族值雷达与图鉴主流程）。
                try {
                    val dimScores = petDimensionScoresRepository.dimensionsOf(petFormUid)
                    val skillScoreMap = petDimensionScoresRepository.loadSkillScores()
                    _uiState.value = _uiState.value.copy(
                        petDimensionScores = dimScores,
                        skillScores = skillScoreMap,
                    )
                    contentCache[petFormUid] = _uiState.value
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PetDetailViewModel] 评级产物加载失败（灰态兜底）: $e")
                }
                // ADR-115 中性计数徽章：当前形态技能池 ids 一次批量拉（≤100 服务端截断）；
                // 失败静默空 Map（不显徽章，不阻塞图鉴主流程）。
                try {
                    val poolIds = skills.map { it.id.toLong() }.distinct()
                    if (poolIds.isNotEmpty()) {
                        val counts = skillFeedbackRepository.fetchCounts(poolIds)
                        if (counts.isNotEmpty()) {
                            _uiState.value = _uiState.value.copy(skillFeedbackCounts = counts)
                            contentCache[petFormUid] = _uiState.value
                        }
                    }
                } catch (e: Exception) {
                    Log.d("LoyShowdown", "[PetDetailViewModel] 反馈计数加载失败（静默）: ${e.message}")
                }
                val traitNameForDim = pet.traitName
                if (!traitNameForDim.isNullOrBlank()) {
                    try {
                        // 登录态 token：服务端同响应回填 my_tier（ADR-408 AD-2 图鉴特性行
                        // 「我的评级 / 未评引导」数据源）；匿名时 my_tier 恒 null。
                        val token = authRepository.getAccessTokenValue()
                        val detail = traitQuizRepository.ratingDetail(traitNameForDim, token)
                        _uiState.value = _uiState.value.copy(
                            traitDimScore = detail?.score,
                            traitMyTier = detail?.myTier,
                            traitTierLabels = detail?.tierLabels ?: emptyList(),
                            traitRatingLoaded = true,
                        )
                        contentCache[petFormUid] = _uiState.value
                    } catch (e: Exception) {
                        Log.d("LoyShowdown", "[PetDetailViewModel] 特性聚合分加载失败（灰态）: ${e.message}")
                        // 拉取失败也标记已尝试：图鉴不浮评级引导（宁可不出，不误导用户）。
                        _uiState.value = _uiState.value.copy(traitRatingLoaded = true)
                    }
                } else {
                    _uiState.value = _uiState.value.copy(traitRatingLoaded = true)
                }
                // 分享配置（keyword=精灵名，匿名可浏览）：后台填充，失败降级空列表不阻塞。
                // 原实现串行 await 网络调用，弱网下会阻塞 UiState 导致详情页长时间 loading。
                try {
                    val token = authRepository.getAccessTokenValue()
                    val sharedBuilds = socialRepository.listSharedPetBuilds(
                        keyword = pet.petName,
                        token = token,
                    )
                    _uiState.value = _uiState.value.copy(sharedBuilds = sharedBuilds)
                    contentCache[petFormUid] = _uiState.value
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PetDetailViewModel] 分享配置加载失败，降级空列表: $e")
                }
                // F3 阵容子 Tab（2026-08-31 全量对齐检查表）：后台填充，失败降级空列表不阻塞。
                // - 用户分享分区：按精灵名搜索公开分享阵容（GET /social/lineups keyword，匿名可浏览，
                //   对齐 Flutter _LineupTab 用户分享分区 = SharedLineupCard 列表；2026-08-31 P1-1
                //   更正：原实现将培养配置投稿（pet-builds）误用于用户分享，已改为阵容分享）；
                // - 实战数据分区：本地对局记录中精灵名命中（myPetNames/enemyPetNames，对齐 Flutter
                //   battleDataLineupsByPetNameProvider 的 battles 表语义；Flutter 展示精灵配置快照，
                //   Android 本地记录无精灵级快照，降级为对局列表，见检查表 F3 备注）。
                // - 养成 Tab 实战数据分区（2026-09-16 S4）：同一份本地记录的队伍快照（TeamSpec JSON）
                //   提取精灵级配置（对齐 Flutter battleDataPetBuildsByPetNameProvider），与阵容 Tab
                //   的对局行列表区分。
                try {
                    val token = authRepository.getAccessTokenValue()
                    val sharedLineups = socialRepository.listLineups(
                        sortBy = "latest",
                        tag = null,
                        keyword = pet.petName,
                        token = token,
                    )
                    val allRecords = battleHistoryRepository.loadAll()
                    val battleRecords = allRecords.filter {
                        it.myPetNames.contains(pet.petName) || it.enemyPetNames.contains(pet.petName)
                    }
                    // 快照 JSON 解析为 CPU 密集操作，移出主线程（同上 petDetailDerived 口径）。
                    val battlePetBuilds = withContext(Dispatchers.Default) {
                        extractBattlePetBuilds(allRecords, pet.petName)
                    }
                    _uiState.value = _uiState.value.copy(
                        sharedLineups = sharedLineups,
                        battleRecords = battleRecords,
                        battlePetBuilds = battlePetBuilds,
                    )
                    contentCache[petFormUid] = _uiState.value
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PetDetailViewModel] 阵容拆分/实战数据加载失败，降级空列表: $e")
                }
                // 评价数据可用性（排行榜/详细评价入口显隐门控，失败降级不可用不阻塞）。
                try {
                    val allEvaluations = evaluationAssetRepository.loadAll()
                    _uiState.value = _uiState.value.copy(
                        evaluationAvailable = allEvaluations.isNotEmpty(),
                        // 门控按形态身份判定（2026-10-31）：图鉴号非唯一，用编号判定会让
                        // 「同编号无评价的形态」也放出详情入口，进页后落到空态或错形态。
                        hasEvaluationDetail = allEvaluations.any {
                            it.petName == pet.petName && it.formName == pet.formName
                        },
                    )
                    contentCache[petFormUid] = _uiState.value
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PetDetailViewModel] 评价数据加载失败，降级不可用: $e")
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PetDetailViewModel.loadPet] 加载异常: $e")
                if (hadContent) {
                    // 切换失败：恢复旧内容 + 错误提示（UI 以 SnackBar 呈现），不打断当前页面。
                    _uiState.value = _uiState.value.copy(
                        isSwitchingForm = false,
                        error = e.message ?: "加载失败",
                    )
                } else {
                    _uiState.value = UiState(
                        isLoading = false,
                        error = e.message,
                    )
                }
            }
        }
    }

    /**
     * 按图鉴编号查找相邻精灵（图鉴前后导航用，对齐 Flutter petByPokedexNoProvider）。
     *
     * 同 pokedexNo 存在多形态时（如「迪莫」与「圣光迪莫」同号）：
     * 1. 优先取与当前精灵同名（petName）的形态（同物种主形态）；
     * 2. 否则取第一个形态兜底。
     *
     * @param allPets 全量形态列表
     * @param targetNo 目标图鉴编号（pokedexNo ± 1）
     * @param current 当前精灵（用于同名优先匹配）
     * @return 相邻精灵；目标编号无精灵时返回 null（首/末只，箭头禁用）
     */
    private fun findNeighborPet(allPets: List<PetForm>, targetNo: Int, current: PetForm): PetForm? {
        val candidates = allPets.filter { it.pokedexNo == targetNo }
        if (candidates.isEmpty()) return null
        return candidates.firstOrNull { it.petName == current.petName } ?: candidates.first()
    }
}

/**
 * [PetDetailViewModel.loadPet] 中在 [Dispatchers.Default] 上计算出的派生数据容器。
 *
 * 背景（性能优化 2026-08-31）：一次聚合 allPets 全量（约 500+ 条）的多次
 * filter / sortedBy / findNeighborPet 结果，供主线程一次性数据提取写入 UiState，
 * 避免在 ViewModel 主线程协程上逐项计算阻塞 UI 重组。
 */
private data class PetDetailDerived(
    val alternateForms: List<PetForm>,
    val familyForms: List<PetForm>,
    val leaderForms: List<PetForm>,
    val prevPet: PetForm?,
    val nextPet: PetForm?,
)

/** 实战配置数据来源（对齐 Flutter BattleDataPetBuildSource 三有效值）。 */
enum class BattleDataSource {
    /** AI 对战（本地 pvp_ai）。 */
    PVP_AI,

    /** 人人对战（本地 pvp_room 自建房间/在线对战）。 */
    PVP_HUMAN,

    /** 战斗助手（本地 floating_assistant 悬浮助手实战）。 */
    ASSISTANT,
}

/**
 * 精灵级实战配置（养成 Tab「实战数据」分区卡片数据，对齐 Flutter BattleDataPetBuild）。
 *
 * 从本地对局记录的队伍快照（TeamSpec JSON）中按精灵名提取；
 * 字段语义与参考端 TeamSpec 键一一对应（L1-012 同名同义契约）。
 */
data class BattlePetBuild(
    val petName: String,
    val natureName: String? = null,
    val traitName: String? = null,
    /** 血脉类型原始值：null / "type" / "leader"。 */
    val bloodlineType: String? = null,
    /** 血脉属性元素英文名（bloodlineType == "type" 时有效，如 "fire"）。 */
    val bloodlineElement: String? = null,
    val skillNames: List<String> = emptyList(),
    val source: BattleDataSource,
    /** 该精灵所在方对局结果：win / loss / draw（对方精灵时已反转）。 */
    val matchResult: String,
    /** 对局结束时间（ISO 8601，用于排序与展示）。 */
    val endedAt: String,
)

/**
 * 从本地对局记录快照中提取指定精灵的实战配置（对齐 Flutter
 * pet_config_provider 的 battles 表提取逻辑，用户确认 2026-07-27 口径）：
 *
 * - 仅纳入 pvp_ai / pvp_room / floating_assistant 三类对局（排除自对弈 local_sim
 *   与手动记录 manual_record，对齐 Flutter 排除 local_sim 的口径）；
 * - 解析 my/opponentTeamSnapshotJson，按精灵名（TeamSpec `name` 键）查找；
 * - 精灵在我方 → 结果 = 对局结果；在对方 → 结果反转（win↔loss，draw 不变）；
 * - 一场对局双方都含该精灵 → 两条记录（分别计胜负，对齐 Flutter）；
 * - 快照缺失 / JSON 解析失败 / 未命中 → 跳过该对局；
 * - 结果按对局结束时间降序（最新在前）。
 */
private fun extractBattlePetBuilds(
    records: List<BattleHistoryRepository.BattleRecord>,
    petName: String,
): List<BattlePetBuild> {
    fun sourceOf(matchType: String): BattleDataSource? = when (matchType) {
        "pvp_ai" -> BattleDataSource.PVP_AI
        "pvp_room" -> BattleDataSource.PVP_HUMAN
        "floating_assistant" -> BattleDataSource.ASSISTANT
        else -> null
    }

    fun invert(result: String): String = when (result) {
        "win" -> "loss"
        "loss" -> "win"
        else -> result
    }

    /** 在 TeamSpec JSON 的 `pets` 数组中查找指定精灵名，返回其配置或 null。 */
    fun findPetInSnapshot(snapshotJson: String?): BattlePetBuildPartial? {
        if (snapshotJson.isNullOrBlank()) return null
        return try {
            val pets = org.json.JSONObject(snapshotJson).optJSONArray("pets") ?: return null
            for (i in 0 until pets.length()) {
                val petJson = pets.optJSONObject(i) ?: continue
                if (petJson.optString("name") == petName) {
                    val skills = mutableListOf<String>()
                    val skillsArray = petJson.optJSONArray("skills")
                    if (skillsArray != null) {
                        for (j in 0 until skillsArray.length()) {
                            val skillJson = skillsArray.optJSONObject(j) ?: continue
                            val name = skillJson.optString("name")
                            if (name.isNotEmpty()) skills.add(name)
                        }
                    }
                    return BattlePetBuildPartial(
                        petName = petJson.optString("name"),
                        natureName = petJson.optString("nature_name").ifEmpty { null },
                        traitName = petJson.optString("trait_name").ifEmpty { null },
                        bloodlineType = petJson.optString("bloodline_type").ifEmpty { null },
                        bloodlineElement = petJson.optString("bloodline_element").ifEmpty { null },
                        skillNames = skills,
                    )
                }
            }
            null
        } catch (e: Exception) {
            null
        }
    }

    val result = mutableListOf<BattlePetBuild>()
    for (record in records) {
        val source = sourceOf(record.matchType) ?: continue
        val myPet = findPetInSnapshot(record.myTeamSnapshotJson)
        if (myPet != null) {
            result.add(myPet.toBattlePetBuild(source, record.result, record.endedAt))
        }
        val opponentPet = findPetInSnapshot(record.opponentTeamSnapshotJson)
        if (opponentPet != null) {
            result.add(opponentPet.toBattlePetBuild(source, invert(record.result), record.endedAt))
        }
    }
    return result.sortedByDescending { it.endedAt }
}

/** 快照中单个精灵的配置片段（提取自 TeamSpec PetSpec JSON）。 */
private data class BattlePetBuildPartial(
    val petName: String,
    val natureName: String?,
    val traitName: String?,
    val bloodlineType: String?,
    val bloodlineElement: String?,
    val skillNames: List<String>,
) {
    fun toBattlePetBuild(
        source: BattleDataSource,
        matchResult: String,
        endedAt: String,
    ) = BattlePetBuild(
        petName = petName,
        natureName = natureName,
        traitName = traitName,
        bloodlineType = bloodlineType,
        bloodlineElement = bloodlineElement,
        skillNames = skillNames,
        source = source,
        matchResult = matchResult,
        endedAt = endedAt,
    )
}