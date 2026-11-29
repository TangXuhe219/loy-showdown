package com.loyshowdown.feature.tools.viewmodel

import android.app.Application
import android.content.Context
import android.util.Log
import androidx.annotation.StringRes
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.CompositeScore
import com.loyshowdown.core.data.model.CompositeWeights
import com.loyshowdown.core.data.model.EffectiveStatsCalculator
import com.loyshowdown.core.data.model.EffectiveStatsProfile
import com.loyshowdown.core.data.model.KeywordHit
import com.loyshowdown.core.data.model.MultiConditionHitField
import com.loyshowdown.core.data.model.MultiConditionMatchGroup
import com.loyshowdown.core.data.model.MultiConditionSearchResults
import com.loyshowdown.core.data.model.MultiMatchResult
import com.loyshowdown.core.data.model.PetDimensionScores
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.PetSpeciesAnalyzer
import com.loyshowdown.core.data.model.PetSpeciesFeature
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillLearner
import com.loyshowdown.core.data.model.SpeciesAnalysis
import com.loyshowdown.core.data.model.TraitDimScore
import com.loyshowdown.core.data.repository.AliasSubmitResult
import com.loyshowdown.core.data.repository.PetAliasRepository
import com.loyshowdown.core.data.repository.PetDimensionScoresRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.TraitQuizRepository
import com.loyshowdown.core.data.search.SearchCore
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 精灵列表 ViewModel — 管理精灵图鉴列表的搜索、类型筛选、排序、多条件筛选和加载状态。
 *
 * 数据流：
 * - 初始化时从 PetRepository 加载全部精灵
 * - 搜索/筛选/排序时重新查询并更新 UiState
 * - 多条件筛选（对齐 Flutter multiConditionSearchProvider）：搜索框回车/搜索按钮触发，
 *   多词 AND 匹配（每词命中精灵名/形态名/属性/特性/技能名任一维度即算命中），
 *   按命中关键词数降序分组（全命中组优先）
 * - 通过 StateFlow 暴露给 UI 层（Compose 页面）
 *
 * 注：临时阵容逻辑自 2026-08-22 起迁移至 [com.loyshowdown.core.data.TempLineupStore]
 *（@Singleton + SharedPreferences 持久化 + formUid 恢复，跨页面共享），本 VM 不再持有。
 *
 * 注：属性中文名映射取 [Tokens.Type.zhNames]（Android 端唯一真相源，
 * 与 TypeChartViewModel 既有用法一致），仅消费数据映射，不涉及 UI 样式令牌。
 *
 * ✅ 符合 L1-003（逻辑在 VM，UI 仅渲染）、L2-015~018（Kotlin 编码：ViewModel + StateFlow、非阻塞协程）
 */
@HiltViewModel
class PetListViewModel @Inject constructor(
    private val application: Application,
    private val petRepository: PetRepository,
    // 评级六维排序（ADR-111 二批）：本地公式产物 + 特性社区聚合分（服务端）。
    private val petDimensionScoresRepository: PetDimensionScoresRepository,
    private val traitQuizRepository: TraitQuizRepository,
    // 精灵别名自优化闭环（ADR-129）：搜索零命中别名兜底 + 未命中建议/指认 + 未命中上报。
    private val petAliasRepository: PetAliasRepository,
) : ViewModel() {

    /**
     * 排序模式（对齐 Flutter PetSortField，2026-08-23 补齐 16 项）。
     *
     * 字段与方向耦合枚举（沿用 Android 既有风格）；label 自带方向箭头。
     * 与 Flutter 对应关系：
     * - 图鉴（Asc/Desc）↔ pokedex（Android 保留双向，Flutter 默认降序）
     * - 名称（Asc/Desc）↔ name
     * - 种族值↓ ↔ total；六维 ↓ ↔ hp/attack/magicAttack/defense/magicDefense/speed
     * - 有效种族值 ×5（默认/物攻/特攻/物防/魔防视角）↔ effectiveBST*，
     *   排序键复用 [EffectiveStatsCalculator]（见 [effectiveTotal]）
     * - 星光值↓ / 洛克贝↓ ↔ starValue/reviewPrice（2026-09-16 接通：ADR-035 扩展列
     *   已在 PetForm 模型与 FFI 映射就位，见 [applyFilters]；0 = 未知/无，不显示数值标签）
     */
    enum class SortMode(@StringRes val labelRes: Int, val inDropdown: Boolean = true) {
        PokedexAsc(R.string.pet_sort_pokedex_asc),
        PokedexDesc(R.string.pet_sort_pokedex_desc),
        NameAsc(R.string.pet_sort_name_asc),
        NameDesc(R.string.pet_sort_name_desc),
        TotalDesc(R.string.pet_sort_total_desc),
        HpDesc(R.string.pet_sort_hp_desc),
        AttackDesc(R.string.pet_sort_attack_desc),
        MagicAttackDesc(R.string.pet_sort_magic_attack_desc),
        DefenseDesc(R.string.pet_sort_defense_desc),
        MagicDefenseDesc(R.string.pet_sort_magic_defense_desc),
        SpeedDesc(R.string.pet_sort_speed_desc),
        EffectiveDefaultDesc(R.string.pet_sort_effective_default_desc),
        EffectiveAttackDesc(R.string.pet_sort_effective_attack_desc),
        EffectiveMagicAttackDesc(R.string.pet_sort_effective_magic_attack_desc),
        EffectiveDefenseDesc(R.string.pet_sort_effective_defense_desc),
        EffectiveMagicDefenseDesc(R.string.pet_sort_effective_magic_defense_desc),
        StarValueDesc(R.string.pet_sort_star_value_desc),
        ReviewPriceDesc(R.string.pet_sort_review_price_desc),
        // 评级六维（ADR-111 二批，用户 2026-10-13 拍板）：公式五维本地产物，
        // 特性维服务端聚合分；无数据 -1 垫底（降序末尾）。
        RatingOutputDesc(R.string.pet_sort_rating_output_desc),
        RatingDurabilityDesc(R.string.pet_sort_rating_durability_desc),
        RatingSpeedDesc(R.string.pet_sort_rating_speed_desc),
        RatingTypeDesc(R.string.pet_sort_rating_type_desc),
        RatingSkillDesc(R.string.pet_sort_rating_skill_desc),
        RatingTraitDesc(R.string.pet_sort_rating_trait_desc),
        // 综合总分（ADR-111 §4.4，2026-10-14 综合批次）：六维加权（产物权重 +
        // 特性社区分），特性无票/低置信 → 五维归一（产物 composite 兜底）。
        RatingCompositeDesc(R.string.pet_sort_rating_composite_desc),
        // ── B4-8 升序档（2026-11-03）：不进排序下拉（inDropdown=false），由下拉旁
        //    方向切换钮到达（对齐 Web PetListPage sortAsc 两维模型：字段 × 方向）。 ──
        TotalAsc(R.string.pet_sort_total_asc, inDropdown = false),
        HpAsc(R.string.pet_sort_hp_asc, inDropdown = false),
        AttackAsc(R.string.pet_sort_attack_asc, inDropdown = false),
        MagicAttackAsc(R.string.pet_sort_magic_attack_asc, inDropdown = false),
        DefenseAsc(R.string.pet_sort_defense_asc, inDropdown = false),
        MagicDefenseAsc(R.string.pet_sort_magic_defense_asc, inDropdown = false),
        SpeedAsc(R.string.pet_sort_speed_asc, inDropdown = false),
        EffectiveDefaultAsc(R.string.pet_sort_effective_default_asc, inDropdown = false),
        EffectiveAttackAsc(R.string.pet_sort_effective_attack_asc, inDropdown = false),
        EffectiveMagicAttackAsc(R.string.pet_sort_effective_magic_attack_asc, inDropdown = false),
        EffectiveDefenseAsc(R.string.pet_sort_effective_defense_asc, inDropdown = false),
        EffectiveMagicDefenseAsc(R.string.pet_sort_effective_magic_defense_asc, inDropdown = false),
        StarValueAsc(R.string.pet_sort_star_value_asc, inDropdown = false),
        ReviewPriceAsc(R.string.pet_sort_review_price_asc, inDropdown = false),
        RatingOutputAsc(R.string.pet_sort_rating_output_asc, inDropdown = false),
        RatingDurabilityAsc(R.string.pet_sort_rating_durability_asc, inDropdown = false),
        RatingSpeedAsc(R.string.pet_sort_rating_speed_asc, inDropdown = false),
        RatingTypeAsc(R.string.pet_sort_rating_type_asc, inDropdown = false),
        RatingSkillAsc(R.string.pet_sort_rating_skill_asc, inDropdown = false),
        RatingTraitAsc(R.string.pet_sort_rating_trait_asc, inDropdown = false),
        RatingCompositeAsc(R.string.pet_sort_rating_composite_asc, inDropdown = false),
        ;

        /** 是否升序（B4-8 方向切换钮图标判定；命名约定 Asc/Desc 后缀）。 */
        val isAscending: Boolean get() = name.endsWith("Asc")

        /**
         * 同字段升降互换（B4-8 方向切换；每字段都有双向档）。
         */
        fun flipDirection(): SortMode = when (this) {
            PokedexAsc -> PokedexDesc
            PokedexDesc -> PokedexAsc
            NameAsc -> NameDesc
            NameDesc -> NameAsc
            TotalDesc -> TotalAsc
            TotalAsc -> TotalDesc
            HpDesc -> HpAsc
            HpAsc -> HpDesc
            AttackDesc -> AttackAsc
            AttackAsc -> AttackDesc
            MagicAttackDesc -> MagicAttackAsc
            MagicAttackAsc -> MagicAttackDesc
            DefenseDesc -> DefenseAsc
            DefenseAsc -> DefenseDesc
            MagicDefenseDesc -> MagicDefenseAsc
            MagicDefenseAsc -> MagicDefenseDesc
            SpeedDesc -> SpeedAsc
            SpeedAsc -> SpeedDesc
            EffectiveDefaultDesc -> EffectiveDefaultAsc
            EffectiveDefaultAsc -> EffectiveDefaultDesc
            EffectiveAttackDesc -> EffectiveAttackAsc
            EffectiveAttackAsc -> EffectiveAttackDesc
            EffectiveMagicAttackDesc -> EffectiveMagicAttackAsc
            EffectiveMagicAttackAsc -> EffectiveMagicAttackDesc
            EffectiveDefenseDesc -> EffectiveDefenseAsc
            EffectiveDefenseAsc -> EffectiveDefenseDesc
            EffectiveMagicDefenseDesc -> EffectiveMagicDefenseAsc
            EffectiveMagicDefenseAsc -> EffectiveMagicDefenseDesc
            StarValueDesc -> StarValueAsc
            StarValueAsc -> StarValueDesc
            ReviewPriceDesc -> ReviewPriceAsc
            ReviewPriceAsc -> ReviewPriceDesc
            RatingOutputDesc -> RatingOutputAsc
            RatingOutputAsc -> RatingOutputDesc
            RatingDurabilityDesc -> RatingDurabilityAsc
            RatingDurabilityAsc -> RatingDurabilityDesc
            RatingSpeedDesc -> RatingSpeedAsc
            RatingSpeedAsc -> RatingSpeedDesc
            RatingTypeDesc -> RatingTypeAsc
            RatingTypeAsc -> RatingTypeDesc
            RatingSkillDesc -> RatingSkillAsc
            RatingSkillAsc -> RatingSkillDesc
            RatingTraitDesc -> RatingTraitAsc
            RatingTraitAsc -> RatingTraitDesc
            RatingCompositeDesc -> RatingCompositeAsc
            RatingCompositeAsc -> RatingCompositeDesc
        }
    }

    /**
     * 精灵特征筛选（单选下拉，对齐 Flutter PetFeatureFilter）。
     *
     * 特征为「家族视角」派生值（基于全量图鉴预计算）：
     * - 多形态 / 首领化 / 最高阶 / 不可进化 / 分支进化。
     *
     * 本枚举只承载**文案资源**；判定语义由 [PetSpeciesFeature] 统一提供
     * （[SpeciesAnalysis.matches]），与精灵选择弹层同源（L2-011）。
     */
    enum class FeatureFilter(@StringRes val labelRes: Int) {
        Any(R.string.pet_feature_any),
        NoEvolution(R.string.pet_feature_no_evolution),
        HighestStage(R.string.pet_feature_highest),
        MultiForm(R.string.pet_feature_multi_form),
        BranchEvolution(R.string.pet_feature_branch),
        LeaderForm(R.string.pet_feature_leader);

        /** 映射到跨端共享的物种级特征语义键（判定口径单一真相源）。 */
        fun toSpeciesFeature(): PetSpeciesFeature = when (this) {
            Any -> PetSpeciesFeature.Any
            NoEvolution -> PetSpeciesFeature.NoEvolution
            HighestStage -> PetSpeciesFeature.HighestStage
            MultiForm -> PetSpeciesFeature.MultiForm
            BranchEvolution -> PetSpeciesFeature.BranchEvolution
            LeaderForm -> PetSpeciesFeature.LeaderForm
        }
    }

    companion object {
        private const val TAG = "PetListViewModel"

        /** B4-8：图鉴排序偏好（SharedPreferences 文件名 / 键）。 */
        private const val PET_LIST_PREFS = "pet_list_prefs"
        private const val PREF_SORT_MODE = "sortMode"
        /** 呈现方式偏好（2026-11-05 新增，对齐 Web pet_list_prefs 的 viewMode）。 */
        private const val PREF_VIEW_MODE = "viewMode"
        /** 表格隐藏列偏好（逗号分隔的列 key；空串 = 全部显示）。 */
        private const val PREF_HIDDEN_COLUMNS = "hiddenColumns"

        /**
         * 表格默认隐藏列：有效种族值 + 评分两组（对齐 Web `PET_TABLE_DEFAULT_HIDDEN` 的组白名单规则）。
         * 默认只开「基础 + 种族值」，否则一进表格就要横向滑很久。
         * key 必须与 `PetTableColumns` 的 key 一致（改名时两处同改）。
         */
        val DEFAULT_HIDDEN_COLUMNS: Set<String> = setOf(
            "effectiveAttack", "effectiveMagicAttack", "effectiveDefense",
            "effectiveMagicDefense", "effectiveBalance",
            "ratingOutput", "ratingDurability", "ratingSpeed", "ratingType",
            "ratingSkill", "ratingTrait", "ratingComposite",
        )

        /**
         * 技能名/技能描述匹配性能护栏：单关键词最多反查的技能数（懒加载 FFI 反查上限）。
         *
         * 2026-09-03：匹配条件扩展为「技能名或技能描述」后，描述含常见字（如「攻」「回复」）
         * 的关键词会命中更多技能，此护栏限制 FFI 反查规模。
         * [TODO-技能-性能]：关键词命中大量技能（如「攻」）时只反查前 N 个，
         * 超出的技能命中不生效；后续可改为批量查询或按命中度截断。
         */
        private const val MAX_SKILLS_PER_KEYWORD = 20

        /**
         * 属性单字简写别名（对齐 Flutter multi_condition_search_provider._typeAlias）：
         * 用户输入单字「机」/「普」时仅在属性字段做精确匹配，避免被技能名/描述中
         * 的同字（如「机遇」「普通攻击」）误命中。
         */
        private val TYPE_ALIAS = mapOf("机" to "machine", "普" to "normal")
    }

    /** UI 状态：加载中、精灵列表、搜索关键词、选中类型、特征、排序模式、多条件结果、临时阵容、错误信息 */
    data class UiState(
        val isLoading: Boolean = true,
        val pets: List<PetForm> = emptyList(),
        val searchQuery: String = "",
        val selectedType: String? = null,
        val selectedFeature: FeatureFilter = FeatureFilter.Any,
        val sortMode: SortMode = SortMode.PokedexAsc,
        /** 评级排序上下文（ADR-111 二批）：公式五维产物行（formUid → 行；空 = 未加载/失败 → 角标不显示）。 */
        val ratingDims: Map<String, PetDimensionScores> = emptyMap(),
        /** 特性聚合分（特性名 → 行；空 = 未加载/失败 → 特性维/综合排序五维兜底）。 */
        val traitScores: Map<String, TraitDimScore> = emptyMap(),
        /** 综合总分权重（ADR-111 §4.4；null = 产物缺字段 → 综合排序回落五维 composite）。 */
        val compositeWeights: CompositeWeights? = null,
        /**
         * 多条件条件词（ADR-382 显式加条件：每条来自一次「搜索 / 添加条件」；空 = 普通模式）。
         * 非空时展示严格交集的分组结果列表。
         */
        val multiTerms: List<String> = emptyList(),
        /** 多条件筛选结果（分组容器，按命中数降序）。 */
        val multiMatchResults: MultiConditionSearchResults? = null,
        /** 多条件筛选执行中（用于 UI 骨架屏）。 */
        val isMultiSearching: Boolean = false,
        /**
         * 全量形态（594 行，图鉴选择器候选；ADR-129 空态「指认」经既有
         * `PetSelectSheet` 选靶时传入）。加载完成后与 `allPetsCache` 同源。
         */
        val allPets: List<PetForm> = emptyList(),
        /**
         * 未命中态「你是不是要找」建议（ADR-129 D4；仅普通模式零命中时非空）。
         * 候选 = 家族名 + 全部形态名/形态名，本地近似打分（[SearchCore.suggestNames]）。
         */
        val aliasSuggestions: List<String> = emptyList(),
        /**
         * 指认提交结果（一次性事件；UI 消费后经 [consumeAliasSubmitResult] 清空）。
         * null = 无待处理结果。
         */
        val aliasSubmitResult: AliasSubmitResult? = null,
        val error: String? = null,
        /** 呈现方式：卡片 / 紧凑卡 / 表格（跨会话保留）。 */
        val viewMode: PetViewMode = PetViewMode.Card,
        /** 表格视图隐藏的列 key（跨会话保留；默认隐藏有效种族值与评分两组）。 */
        val hiddenColumns: Set<String> = DEFAULT_HIDDEN_COLUMNS,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 筛选/排序任务守卫（Dispatchers.Default 执行，写入前校验身份防乱序，对齐 SpeedRankingViewModel.recompute）。 */
    private var filterJob: Job? = null

    /** 多条件搜索任务守卫（同上，FFI 反查 + 594 形态匹配在后台线程执行）。 */
    private var multiSearchJob: Job? = null

    /** 所有可用属性类型（与 Rust core 枚举对齐） */
    val allTypes = listOf(
        "normal", "grass", "fire", "water", "light", "ground",
        "ice", "dragon", "electric", "poison", "bug", "fighting",
        "flying", "cute", "ghost", "dark", "machine", "phantom"
    )

    /** 全量形态缓存（多条件搜索 + 家族分析基准；即 getAllPets() 的 594 行形态，对齐 Flutter 数据层）。 */
    private var allPetsCache: List<PetForm> = emptyList()

    /** 物种级聚合缓存（442 物种；普通网格 + 特征筛选基准，对齐 Flutter `Pet` 列表）。 */
    private var speciesCache: List<SpeciesAnalysis> = emptyList()

    /** 图鉴编号 → 物种索引（多条件搜索按形态映射回物种做特征筛选，对齐 Flutter pet 级特征判定）。 */
    private var speciesIndex: Map<Int, SpeciesAnalysis> = emptyMap()

    /**
     * 技能反查形态缓存（懒加载构建，避免多关键词/重复搜索时重复 FFI 调用）。
     * 键 = skillId，值 = 学习该技能的形态列表。
     */
    private val formsBySkillCache = mutableMapOf<Int, List<SkillLearner>>()

    /**
     * 形态技能池缓存（懒加载构建，多条件结果技能子卡用）。
     * 键 = formUid，值 = 该形态全部技能（对齐 Flutter 形态技能池）。
     */
    private val formsSkillsCache = mutableMapOf<String, List<Skill>>()

    /**
     * 特性名 → 描述 缓存（2026-09-03 新增：特性描述纳入多条件匹配）。
     *
     * 与 [PetRepository.traitDescriptionCached] 对应；本层再缓存一层避免每次
     * 搜索重复收集唯一特性名集合（底层 Repository 缓存已保证无重复 FFI）。
     */
    private val traitDescByNameCache = mutableMapOf<String, String>()

    /** B4-8：排序偏好存储（对齐 Web pet_list_prefs_v1；字段×方向合并为枚举名单键）。 */
    private val sortPrefs by lazy {
        application.getSharedPreferences(PET_LIST_PREFS, Context.MODE_PRIVATE)
    }

    init {
        Log.i(TAG, "[init] 开始加载精灵列表")
        // B4-8：恢复上次排序偏好（坏值静默回默认，L1-019 不猜）。
        runCatching {
            sortPrefs.getString(PREF_SORT_MODE, null)?.let { saved ->
                SortMode.valueOf(saved).let { restored ->
                    _uiState.value = _uiState.value.copy(sortMode = restored)
                }
            }
        }
        // 呈现方式 + 表格列偏好（坏值静默回默认，L1-019 不猜）
        runCatching {
            sortPrefs.getString(PREF_VIEW_MODE, null)?.let { saved ->
                PetViewMode.valueOf(saved).let { restored ->
                    _uiState.value = _uiState.value.copy(viewMode = restored)
                }
            }
            sortPrefs.getString(PREF_HIDDEN_COLUMNS, null)?.let { saved ->
                _uiState.value = _uiState.value.copy(
                    hiddenColumns = saved.split(',').filter { it.isNotBlank() }.toSet(),
                )
            }
        }
        loadPets()
        loadRatingSortContext()
        observeAliasRevision()
    }

    /**
     * 订阅别名索引变更（ADR-129）：本人指认即时生效 / WS 广播晋升 / 启动拉取完成后，
     * 普通模式重跑筛选（含别名兜底与建议重算）、多条件模式重跑搜索。
     *
     * 注：StateFlow 订阅时立即发射当前值 → 首次会多跑一轮筛选（442 物种，毫秒级），
     * 用于兜住「VM 创建前别名已就绪」的场景，故不做首值跳过。
     */
    private fun observeAliasRevision() {
        viewModelScope.launch {
            petAliasRepository.revision.collect {
                if (_uiState.value.multiTerms.isNotEmpty()) runMultiSearch() else applyFilters()
            }
        }
    }

    /** 特性聚合分缓存（成功/失败均只拉一次；排序分支经 [ratingSortValue]/[compositeSortValue] 消费）。 */
    private var traitScoreCache: Map<String, TraitDimScore>? = null

    /**
     * 评级排序上下文加载（ADR-111 二批）：本地公式五维（assets，毫秒级）后台填充；
     * 特性聚合分（网络）仅在选择特性维排序时懒加载一次（[ensureTraitScores]），
     * 失败静默空表（该维全 -1 垫底，不阻塞列表）。
     */
    private fun loadRatingSortContext() {
        viewModelScope.launch {
            try {
                val dims = petDimensionScoresRepository.loadDimensions()
                _uiState.value = _uiState.value.copy(ratingDims = dims)
            } catch (e: Exception) {
                Log.w(TAG, "[loadRatingSortContext] 评级产物加载失败（排序垫底兜底）: $e")
            }
        }
    }

    private suspend fun ensureTraitScores(): Map<String, TraitDimScore> {
        traitScoreCache?.let { return it }
        val map = try {
            traitQuizRepository.listRatings(null)
                .ratings
                .filter { it.consensusScore != null }
                .associate {
                    it.traitName to TraitDimScore(it.consensusScore!!, it.totalVotes, it.confidence)
                }
        } catch (e: Exception) {
            Log.w(TAG, "[ensureTraitScores] 特性聚合分加载失败（该维排序垫底）: $e")
            emptyMap()
        }
        traitScoreCache = map
        _uiState.value = _uiState.value.copy(traitScores = map)
        return map
    }

    /** 评级维排序键（defaultForm 代表物种；无数据 -1 垫底）。 */
    /** B4-8：按方向排序（Asc/Desc 共用同一排序键，方向由 [SortMode.isAscending] 决定）。 */
    private fun <T, R : Comparable<R>> List<T>.sortedByDir(asc: Boolean, key: (T) -> R): List<T> =
        if (asc) sortedBy(key) else sortedByDescending(key)

    private fun ratingSortValue(
        formUid: String,
        traitName: String?,
        mode: SortMode,
        dims: Map<String, PetDimensionScores>,
        traits: Map<String, TraitDimScore>,
    ): Int = if (mode == SortMode.RatingTraitDesc || mode == SortMode.RatingTraitAsc) {
        traitName?.let { traits[it]?.consensusScore } ?: -1
    } else {
        val row = dims[formUid] ?: return -1
        when (mode) {
            SortMode.RatingOutputDesc, SortMode.RatingOutputAsc -> row.output
            SortMode.RatingDurabilityDesc, SortMode.RatingDurabilityAsc -> row.durability
            SortMode.RatingSpeedDesc, SortMode.RatingSpeedAsc -> row.speed
            SortMode.RatingTypeDesc, SortMode.RatingTypeAsc -> row.typeScore
            SortMode.RatingSkillDesc, SortMode.RatingSkillAsc -> row.skill
            else -> -1
        }
    }

    /**
     * 综合总分排序键（ADR-111 §4.4，Double 精度；与 Web ratingSortValue ratingComposite
     * 分支同语义）：产物权重 + 特性社区分（无票/置信度 low → 五维归一 = 产物 composite
     * 兜底），无数据 -1 垫底。
     */
    private fun compositeSortValue(
        formUid: String,
        traitName: String?,
        dims: Map<String, PetDimensionScores>,
        traits: Map<String, TraitDimScore>,
        weights: CompositeWeights?,
    ): Double {
        val row = dims[formUid] ?: return -1.0
        if (row.composite <= 0.0) return -1.0
        val t = traitName?.let { traits[it] }
        val w = weights
        return if (w != null && t != null && t.confidence != "low") {
            CompositeScore.of(row, t.consensusScore, w)
        } else {
            row.composite
        }
    }

    /** 加载全部精灵列表 */
    fun loadPets() {
        Log.d(TAG, "[loadPets] 开始加载")
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            try {
                petRepository.initialize()
                val pets = petRepository.getAllPets()
                allPetsCache = pets
                // 物种级聚合（对齐 Flutter pet_provider：按 pokedexNo 分组构建 Pet 列表）。
                // 判定与选择弹层同源（[PetSpeciesAnalyzer]，L2-011 单一真相源）。
                speciesCache = PetSpeciesAnalyzer.analyzeSpecies(pets)
                speciesIndex = speciesCache.associateBy { it.pokedexNo }
                Log.i(TAG, "[loadPets] 加载完成: forms=${pets.size}, species=${speciesCache.size}")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    // 网格/计数/排序均以物种为单位：每物种一张 defaultForm 卡片（442 只）。
                    pets = speciesCache.map { it.defaultForm },
                    // ADR-129 空态「指认」选靶用全量形态（594 行）
                    allPets = pets,
                )
                applyFilters()
            } catch (e: Exception) {
                Log.e(TAG, "[loadPets] 加载异常: $e")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = e.message,
                )
            }
        }
    }

    /**
     * 搜索关键词变更回调。
     *
     * 2026-08-23 对齐 Flutter 2026-07-26 语义：输入仅更新搜索框文本，
     * **不触发任何过滤/查询**（普通模式无关键词过滤；多条件模式由
     * 回车/搜索按钮经 [onSearchSubmitted] 触发），避免输入卡顿。
     *
     * 2026-10-16（ADR-129 修订）：普通模式改为**对搜索词实时过滤**（下沉
     * `Dispatchers.Default` + 任务守卫，[SearchCore.filterWithAlias] 二轮制），
     * 与 Web 图鉴同口径——否则「未命中态」（建议 + 指认 + 未命中上报）不可达，
     * 且空态建议 chip「点击即改搜索词」无法生效。多条件模式仍不实时（由回车触发）。
     */
    fun onSearchQueryChanged(query: String) {
        Log.d(TAG, "[onSearchQueryChanged] 搜索词变化: query=\"$query\"")
        _uiState.value = _uiState.value.copy(searchQuery = query)
        // 多条件模式下 applyFilters 内部早退（结果由 [onSearchSubmitted] 触发重算）
        applyFilters()
    }

    /** 按属性类型筛选（多条件模式下重新执行多条件搜索）。 */
    fun onTypeSelected(type: String?) {
        Log.d(TAG, "[onTypeSelected] 筛选类型变化: type=$type")
        _uiState.value = _uiState.value.copy(selectedType = type)
        if (_uiState.value.multiTerms.isNotEmpty()) {
            runMultiSearch()
        } else {
            applyFilters()
        }
    }

    /** 按精灵特征筛选（对齐 Flutter PetFeatureFilter；多条件模式下重新执行搜索）。 */
    fun onFeatureSelected(feature: FeatureFilter) {
        Log.d(TAG, "[onFeatureSelected] 特征变化: ${feature.name}")
        _uiState.value = _uiState.value.copy(selectedFeature = feature)
        if (_uiState.value.multiTerms.isNotEmpty()) {
            runMultiSearch()
        } else {
            applyFilters()
        }
    }

    /**
     * 物种是否匹配特征（对齐 Flutter `matchPetFeature`，家族视角派生值）。
     *
     * 判定口径下沉至 [PetSpeciesAnalyzer]（[SpeciesAnalysis.matches]）：本 VM 与
     * `PetSelectSheet`（core/ui）共用同一份判定，禁止各写一套（L2-011）。
     *
     * 2026-08-30（对齐 Flutter 物种级聚合）：此前的形态级 [matchesFeature] 按每行形态
     * 独立判定，导致多形态/分支/首领化筛选结果与参考端分叉，现改为物种级判定。
     */
    private fun matchSpeciesFeature(s: SpeciesAnalysis, feature: FeatureFilter): Boolean =
        s.matches(feature.toSpeciesFeature())

    /** 切换排序模式（多条件模式排序不生效，结果按命中关键词数分组排序）。B4-8：持久化到本地偏好。 */
    fun onSortModeChanged(mode: SortMode) {
        Log.d(TAG, "[onSortModeChanged] 排序模式: ${mode.name}")
        _uiState.value = _uiState.value.copy(sortMode = mode)
        persistSortPref(mode)
        applyFilters()
    }


    /**
     * 切换呈现方式（卡片 / 紧凑卡 / 表格），写回偏好。
     * 只影响渲染形态，不改变筛选与排序结果。
     */
    fun onViewModeChanged(mode: PetViewMode) {
        if (_uiState.value.viewMode == mode) return
        _uiState.value = _uiState.value.copy(viewMode = mode)
        sortPrefs.edit().putString(PREF_VIEW_MODE, mode.name).apply()
    }

    /**
     * 更新表格隐藏列（列选择器 / 整组开关写入），写回偏好。
     * 空集 = 全部显示；写入时排序后拼接，保证同一集合只有一种存储形式。
     */
    fun onHiddenColumnsChanged(hidden: Set<String>) {
        _uiState.value = _uiState.value.copy(hiddenColumns = hidden)
        sortPrefs.edit().putString(PREF_HIDDEN_COLUMNS, hidden.sorted().joinToString(",")).apply()
    }

    /**
     * 点表头排序：同一列翻转方向，换列取该列默认方向（降序）。
     * 与排序下拉共用同一份 [SortMode] 状态——不存在「表头显示按速度排、下拉显示按图鉴号排」的分裂。
     */
    fun onSortColumn(descSort: SortMode, ascSort: SortMode) {
        val current = _uiState.value.sortMode
        val next = if (current == descSort || current == ascSort) current.flipDirection() else descSort
        onSortModeChanged(next)
    }

    /**
     * 方向切换（B4-8 对齐 Web PetListPage sortAsc 两维模型）：同字段升降互换；
     * 多条件模式下不生效（与 onSortModeChanged 同口径）。
     */
    fun flipSortDirection() {
        val cur = _uiState.value.sortMode
        onSortModeChanged(cur.flipDirection())
    }

    /**
     * 排序偏好持久化（B4-8，对齐 Web pet_list_prefs_v1 的 sortMode/sortAsc 两键合并为
     * 枚举名单键；Android 形态差异：仅持久化排序——类型/特征筛选持久化未做，登记差异）。
     */
    private fun persistSortPref(mode: SortMode) {
        runCatching {
            sortPrefs.edit().putString(PREF_SORT_MODE, mode.name).apply()
        }
    }

    // ── 多条件筛选（对齐 Flutter _triggerMultiConditionSearch / multiConditionSearchProvider）──

    /**
     * 搜索框回车 / 搜索按钮触发多条件筛选（对齐 Flutter onSubmitted，非实时防抖）。
     *
     * 空输入不进入多条件模式（由 UI 层提示「请输入关键词后再查询」）。
     * 触发后按当前输入（可含空格分隔的多词）执行 AND 匹配并分组。
     */
    fun onSearchSubmitted() {
        val raw = _uiState.value.searchQuery.trim()
        if (raw.isEmpty()) return
        // ADR-382：显式加条件；多词按分隔符拆成多条（兼容旧习惯）
        val parts = parseKeywords(raw)
        if (parts.isEmpty()) return
        val terms = _uiState.value.multiTerms
        val next = terms + parts.filter { part -> !terms.contains(part) }
        Log.i(TAG, "[onSearchSubmitted] 添加条件: query=\"$raw\", terms=$next")
        _uiState.value = _uiState.value.copy(multiTerms = next, searchQuery = "")
        runMultiSearch()
    }

    /** 移除一条条件（逐条 ×）；移除最后一条即回到普通网格。 */
    fun removeMultiTerm(index: Int) {
        val terms = _uiState.value.multiTerms
        if (index !in terms.indices) return
        val next = terms.filterIndexed { i, _ -> i != index }
        _uiState.value = _uiState.value.copy(multiTerms = next)
        if (next.isEmpty()) {
            _uiState.value = _uiState.value.copy(multiMatchResults = null, isMultiSearching = false)
            applyFilters()
        } else {
            runMultiSearch()
        }
    }

    /**
     * 清除多条件筛选并退出多条件模式（对齐 Flutter _clearAll）。
     *
     * 清空搜索框、退出多条件模式、重置结果，恢复普通网格（保留类型/特征/排序筛选）。
     */
    fun clearMultiConditionSearch() {
        Log.i(TAG, "[clearMultiConditionSearch] 退出多条件模式")
        _uiState.value = _uiState.value.copy(
            searchQuery = "",
            multiTerms = emptyList(),
            multiMatchResults = null,
            isMultiSearching = false,
        )
        applyFilters()
    }

    /**
     * 全清筛选（对齐 Flutter _clearAll，2026-08-22 复刻筛选栏「清除筛选」按钮）：
     * 清空搜索框、重置属性/特征/排序为默认、退出多条件模式，恢复普通网格。
     */
    fun clearAllFilters() {
        Log.i(TAG, "[clearAllFilters] 全清筛选")
        _uiState.value = _uiState.value.copy(
            searchQuery = "",
            selectedType = null,
            selectedFeature = FeatureFilter.Any,
            sortMode = SortMode.PokedexAsc,
            multiTerms = emptyList(),
            multiMatchResults = null,
            isMultiSearching = false,
        )
        applyFilters()
    }

    /** 执行多条件搜索（suspend：技能名反查为 FFI 懒加载；整体在 Dispatchers.Default 执行，避免主线程阻塞）。 */
    private fun runMultiSearch() {
        val terms = _uiState.value.multiTerms
        if (terms.isEmpty()) return
        val type = _uiState.value.selectedType
        val feature = _uiState.value.selectedFeature
        multiSearchJob?.cancel()
        multiSearchJob = viewModelScope.launch(Dispatchers.Default) {
            _uiState.value = _uiState.value.copy(isMultiSearching = true, error = null)
            try {
                val keywords = terms
                val results = if (keywords.isEmpty()) {
                    MultiConditionSearchResults()
                } else {
                    // ADR-129：主口径零命中时带社区俗称重跑一轮（别名只在未命中时参与）
                    performMultiConditionSearch(keywords, type, feature) { pet ->
                        petAliasRepository.aliasesFor(pet.pokedexNo.toLong(), pet.petName, pet.formName)
                    }
                }
                // ADR-382：显式条件 = 严格交集——只保留「全部条件词都命中」的分组
                val strict = results.copy(
                    groups = results.groups.filter { it.matchedKeywordCount >= keywords.size },
                )
                Log.i(TAG, "[runMultiSearch] 完成: keywords=$keywords, 分组=${strict.groups.size}, 精灵=${strict.totalCount}")
                // 仅最新一轮搜索可写入（防止旧搜索结果覆盖新搜索）。
                if (coroutineContext[Job] == multiSearchJob) {
                    _uiState.value = _uiState.value.copy(
                        isMultiSearching = false,
                        multiMatchResults = strict,
                    )
                }
            } catch (e: Exception) {
                Log.e(TAG, "[runMultiSearch] 多条件搜索异常: $e")
                if (coroutineContext[Job] == multiSearchJob) {
                    _uiState.value = _uiState.value.copy(
                        isMultiSearching = false,
                        error = e.message,
                    )
                }
            }
        }
    }

    /**
     * 关键词分词：统一走 [SearchCore.parseKeywords]（ADR-121 全应用唯一口径）。
     *
     * 支持空格 / 全半角逗号 / 分号 / 顿号分隔，归一化（全角、零宽、繁简、大小写、空白）后去重保序；
     * 拼音与繁简能力由核心提供（此前本地版无归一化、无拼音）。[MultiConditionSearchResults]
     * 中的 totalKeywordCount 即此列表长度。
     */
    fun parseKeywords(query: String): List<String> = SearchCore.parseKeywords(query)

    /**
     * 执行多条件模糊筛选并返回分组结果（对齐 Flutter _performMultiConditionSearch）。
     *
     * 算法（单轮；两轮制见本函数外层）：
     * 1. 遍历全部精灵形态，逐词执行 [matchKeywordOnForm] 维度匹配
     *    （属性筛选 form 级别、特征筛选复用 [matchesFeature] 家族视角，与普通模式一致）
     * 2. 过滤无任何命中的形态（≥1 词命中即入选，全命中组排序最前）
     * 3. 按命中关键词数降序分组（全命中组优先，对齐 Flutter 分组策略）
     * 4. 组内按图鉴号升序、形态 id 升序（对齐 Flutter 组内排序）
     *
     * 设计说明：任务约束「全部词都命中的精灵入选」对应本结果的「全命中组」；
     * 为对齐 Flutter 旗舰行为（部分命中按匹配度分组降序呈现），部分命中（≥1 词）
     * 也按命中数分组展示在下方，全命中组恒在最前。
     *
     * ADR-129 别名兜底（两轮制，与 [SearchCore.filterWithAlias] 同口径）：
     * 先按主字段口径跑一轮；**主口径零命中且 [aliasesOf] 非空**时，用社区俗称
     * 并入「精灵名 / 形态名」那一路重跑一轮（同关键词、同分组/归属/排序逻辑，
     * 俗称不改变 matchedCount 口径 → 分组结构不变）。
     *
     * @param aliasesOf 为某形态返回社区俗称列表（默认 null = 不启用别名兜底，行为与接入前一致）
     */
    private suspend fun performMultiConditionSearch(
        keywords: List<String>,
        type: String?,
        feature: FeatureFilter,
        aliasesOf: ((PetForm) -> List<String>)? = null,
    ): MultiConditionSearchResults {
        val primary = performMultiConditionSearchPass(keywords, type, feature, null)
        if (!primary.isEmpty || aliasesOf == null) return primary
        return performMultiConditionSearchPass(keywords, type, feature, aliasesOf)
    }

    /** 单轮多条件搜索（[aliasesOf] = null 时即接入 ADR-129 前的主口径行为）。 */
    private suspend fun performMultiConditionSearchPass(
        keywords: List<String>,
        type: String?,
        feature: FeatureFilter,
        aliasesOf: ((PetForm) -> List<String>)?,
    ): MultiConditionSearchResults {
        // namesOnly（2026-09-03 语义收窄）：单词搜索时仅跳过「属性名」类匹配
        //（属性别名 + 属性中文/英文名），防止单字属性词命中整系；
        // 特性/技能描述与效果正文不再受此限制（单关键词也可按描述文本命中）。
        val namesOnly = keywords.size == 1
        // 预构建每个关键词的技能名/技能描述命中形态集合（懒加载 FFI 反查 + 技能级缓存）
        val skillHitUidsByKeyword = mutableMapOf<String, Set<String>>()
        for (kw in keywords) {
            skillHitUidsByKeyword[kw] = skillHitFormUidsFor(kw)
        }

        val matches = mutableListOf<MultiMatchResult>()
        val pets = petRepository.getAllPets()
        // 2026-09-03：特性描述纳入匹配（单词/多词均可按描述命中）。特性描述仅能经
        // Rust FFI 单条反查，这里对全量形态的「唯一特性名集合」做一次性预取（写入
        // 本 VM 缓存），后续搜索命中内存，首轮成本 = 唯一特性数 × 单条查询。
        val uniqueTraitNames = pets.mapNotNullTo(mutableSetOf()) { it.traitName }
        for (name in uniqueTraitNames) {
            traitDescByNameCache.getOrPut(name) { petRepository.traitDescriptionCached(name) }
        }
        for (pet in pets) {
            // 属性筛选（form 级别，与普通模式一致）
            if (type != null && pet.primaryType != type && pet.secondaryType != type) continue
            // 特征筛选（物种级，对齐 Flutter matchPetFeature：按形态所在物种判定家族派生值；
            // 普通模式与多条件模式特征语义一致）
            val species = speciesIndex[pet.pokedexNo]
            if (feature != FeatureFilter.Any && (species == null || !matchSpeciesFeature(species, feature))) continue

            val keywordHits = mutableListOf<KeywordHit>()
            var matchedCount = 0
            // ADR-129：俗称按形态查一次（null = 主口径轮，恒空列表 → 行为与接入前一致）
            val aliasNames = aliasesOf?.invoke(pet).orEmpty()
            for (kw in keywords) {
                val fields = matchKeywordOnForm(
                    pet = pet,
                    keyword = kw,
                    namesOnly = namesOnly,
                    skillHitFormUids = skillHitUidsByKeyword[kw].orEmpty(),
                    traitDescByName = traitDescByNameCache,
                    aliasNames = aliasNames,
                )
                if (fields.isNotEmpty()) {
                    matchedCount++
                    keywordHits.add(KeywordHit(keyword = kw, hitFields = fields))
                }
            }
            if (matchedCount > 0) {
                // 特性描述（对齐 Flutter traitResult）：2026-09-03 起直接从预取缓存取
                //（首轮多条件搜索已全量缓存唯一特性名 → 描述，无需再走 Rust FFI）。
                val traitDescription = pet.traitName?.let { traitDescByNameCache[it] }.orEmpty()
                // 命中技能（对齐 Flutter skillResults）：该形态技能池 ∩ 名称或描述含任一关键词；
                // 与倒排索引 skillHitFormUidsFor 口径一致（描述命中也入选并展示技能子卡）。
                val hitSkills = skillsForFormCached(pet.id).filter { skill ->
                    keywords.any { kw ->
                        // 统一搜索核心（ADR-121）：字段=技能名/技能描述，口径与全应用一致
                        SearchCore.matchField(skill.name, kw) ||
                            SearchCore.matchField(skill.description, kw)
                    }
                }
                matches.add(
                    MultiMatchResult(
                        pet = pet,
                        matchedKeywords = keywordHits,
                        matchedKeywordCount = matchedCount,
                        totalKeywordCount = keywords.size,
                        traitDescription = traitDescription,
                        hitSkills = hitSkills,
                    ),
                )
            }
        }
        if (matches.isEmpty()) return MultiConditionSearchResults()

        // 按命中关键词数降序分组（全命中组最前）
        val groups = matches.groupBy { it.matchedKeywordCount }
            .toSortedMap(compareByDescending { it })
            .map { (count, groupMatches) ->
                MultiConditionMatchGroup(
                    matchedKeywordCount = count,
                    totalKeywordCount = keywords.size,
                    // 组内按图鉴号升序、形态 id 升序（对齐 Flutter 组内排序）
                    results = groupMatches.sortedWith(
                        compareBy({ it.pet.pokedexNo }, { it.pet.id }),
                    ),
                )
            }
        return MultiConditionSearchResults(groups = groups)
    }

    /**
     * 单个形态对单关键词的命中检测（对齐 Flutter _matchKeywordOnForm，Web/参考端简化）。
     *
     * 匹配维度：精灵名 / 形态名 / 主副属性（英文或中文名）/ 特性名+特性描述 / 技能名+技能描述。
     * [namesOnly]（单词搜索，2026-09-03 语义收窄）仅跳过「属性名」类匹配
     * （属性别名 + 属性中文/英文名），避免单字属性词导致结果膨胀；
     * 特性/技能描述不再受 namesOnly 限制——单词搜索也能按描述文本命中。
     *
     * 描述命中标签复用名称枚举（TraitName / SkillName）：UI 维度 chip 只关心
     * 「命中在哪个维度」；特性子卡/技能子卡的描述文本由上层
     * [MultiMatchResult.traitDescription] / [MultiMatchResult.hitSkills] 承载。
     *
     * 属性单字简写别名（「机」「普」）：命中别名时仅在属性字段精确匹配并直接返回，
     * 不进入其他字段（对齐 Flutter _typeAlias，避免同字误命中技能名）。
     *
     * @param aliasNames 社区俗称（ADR-129；仅在调用方显式传入时参与）。俗称并入
     *   「精灵名 / 形态名」那一路（同属名称语义，不受 [namesOnly] 单字属性词限制，
     *   避免「火狗」这类俗称在单词查询下被误跳过），归属仍为 [MultiConditionHitField.PetName]。
     */
    private fun matchKeywordOnForm(
        pet: PetForm,
        keyword: String,
        namesOnly: Boolean,
        skillHitFormUids: Set<String>,
        traitDescByName: Map<String, String>,
        aliasNames: List<String> = emptyList(),
    ): List<MultiConditionHitField> {
        val hits = mutableListOf<MultiConditionHitField>()

        // 属性单字简写别名分支（namesOnly 模式跳过，对齐 Flutter）
        if (!namesOnly) {
            val aliasType = TYPE_ALIAS[keyword]
            if (aliasType != null) {
                if (pet.primaryType == aliasType || pet.secondaryType == aliasType) {
                    hits += MultiConditionHitField.TypeName
                }
                return hits
            }
        }

        // 精灵名 / 形态名（始终匹配 — namesOnly 模式核心字段）
        // 统一搜索核心（ADR-121）：字段=精灵名/形态名，口径与全应用一致
        if (SearchCore.matchField(pet.petName, keyword)) hits += MultiConditionHitField.PetName
        if (SearchCore.matchField(pet.formName, keyword)) hits += MultiConditionHitField.FormName
        // ADR-129 社区俗称：并入「精灵名」一路（仅别名兜底轮传入；去重避免维度 chip 重复）
        if (aliasNames.any { SearchCore.matchField(it, keyword) } &&
            MultiConditionHitField.PetName !in hits
        ) {
            hits += MultiConditionHitField.PetName
        }

        // 属性名：英文枚举名或中文标签（namesOnly 模式跳过，对齐 Flutter）
        if (!namesOnly) {
            val typeNames = listOfNotNull(pet.primaryType, pet.secondaryType)
            // 统一搜索核心（ADR-121）：字段=属性英文枚举名/属性中文名（Tokens.Type.zhNames 唯一真相源），
            // 口径与全应用一致（命中仍归为属性维度 TypeName，字段级归因不变）
            val hitByEn = typeNames.any { SearchCore.matchField(it, keyword) }
            val hitByZh = typeNames.any {
                val zh = Tokens.Type.zhNames[it] ?: it
                SearchCore.matchField(zh, keyword)
            }
            if (hitByEn || hitByZh) hits += MultiConditionHitField.TypeName
        }

        // 特性名（始终匹配）/ 特性描述（2026-09-03 起始终匹配，描述文本经预取缓存）。
        // 描述命中复用 TraitName 标签：上层 traitDescription 懒查询条件（TraitName 命中）
        // 成立，特性子卡可展示命中描述。
        // traitName 为跨模块公共 API val，Kotlin 不允许智能转换，先收进局部变量。
        val traitName = pet.traitName
        if (traitName != null) {
            // 统一搜索核心（ADR-121）：字段=特性名/特性描述，口径与全应用一致
            if (SearchCore.matchField(traitName, keyword)) {
                hits += MultiConditionHitField.TraitName
            } else if (SearchCore.matchField(traitDescByName[traitName].orEmpty(), keyword)) {
                hits += MultiConditionHitField.TraitName
            }
        }

        // 技能名 / 技能描述命中（倒排索引已含描述命中的技能，见 skillHitFormUidsFor）
        if (pet.id in skillHitFormUids) hits += MultiConditionHitField.SkillName

        return hits
    }

    /**
     * 懒加载构建「技能名/技能描述命中关键词 → 学习该技能的形态集合」倒排索引。
     *
     * 数据源：技能缓存（内存）筛出名称或描述命中关键词的技能，再经
     * [PetRepository.formsBySkill] 反查形态（FFI），反查结果按技能 ID 缓存，
     * 多词/重复搜索复用，避免重复调用。
     *
     * 2026-09-03：匹配条件从「技能名」扩展为「技能名或技能描述」——
     * 单关键词也可按技能描述文本命中（描述文本在 skillCache 内存，无额外 FFI）。
     *
     * 性能护栏 [MAX_SKILLS_PER_KEYWORD]：单关键词命中的技能过多时只反查前 N 个，
     * 超出的技能匹配不生效（[TODO-技能-性能]，见 companion 注释）。
     */
    private suspend fun skillHitFormUidsFor(keyword: String): Set<String> {
        val matchingSkills = petRepository.getAllSkills()
            .filter { skill ->
                // 统一搜索核心（ADR-121）：字段=技能名/技能描述，口径与全应用一致
                SearchCore.matchField(skill.name, keyword) ||
                    SearchCore.matchField(skill.description, keyword)
            }
        val capped = matchingSkills.take(MAX_SKILLS_PER_KEYWORD)
        if (capped.size < matchingSkills.size) {
            Log.w(TAG, "[skillHitFormUidsFor] 关键词命中技能过多，仅反查前 $MAX_SKILLS_PER_KEYWORD 个: keyword=$keyword (total=${matchingSkills.size})")
        }
        val formUids = linkedSetOf<String>()
        for (skill in capped) {
            val learners = formsBySkillCache.getOrPut(skill.id) {
                petRepository.formsBySkill(skill.id)
            }
            learners.forEach { formUids += it.formUid }
        }
        return formUids
    }

    /**
     * 综合应用筛选、排序（多条件模式下不生效，由 [runMultiSearch] 接管）。
     *
     * 2026-08-23 对齐 Flutter 2026-07-26：普通模式不再按关键词过滤
     * （搜索词仅多条件模式消费，由回车/搜索按钮触发），此处仅处理
     * 属性/特征/排序。
     *
     * 2026-10-16（ADR-129 修订）：普通模式**恢复按搜索词过滤**（[SearchCore.filterWithAlias]
     * 二轮制：先主字段「精灵名/形态名」，零命中且关键词非空才用社区俗称兜底），与 Web 图鉴
     * 同口径；零命中时同步产出「你是不是要找」建议并上报未命中查询词（各一次）。
     */
    private fun applyFilters() {
        if (_uiState.value.multiTerms.isNotEmpty()) return
        filterJob?.cancel()
        val state = _uiState.value
        // 筛选/排序（442 物种过滤 + 有效种族值计算）为 CPU 密集，下沉 Dispatchers.Default（L1-009）。
        filterJob = viewModelScope.launch(Dispatchers.Default) {
            // 2026-08-30（对齐 Flutter 物种级聚合）：筛选/排序以**物种**为单位
            //（[speciesCache]，442 只），类型/种族值/属性取 [SpeciesAnalysis.defaultForm]。
            var species = speciesCache

            // 类型筛选（以 defaultForm 主副属性判定，对齐 Flutter p.defaultForm）
            state.selectedType?.let { type ->
                species = species.filter {
                    val f = it.defaultForm
                    f.primaryType == type || f.secondaryType == type
                }
            }

            // 特征筛选（物种级，对齐 Flutter matchPetFeature）
            if (state.selectedFeature != FeatureFilter.Any) {
                species = species.filter { matchSpeciesFeature(it, state.selectedFeature) }
            }

            // 关键词过滤（ADR-129）：字段=家族名（= defaultForm.petName）/ 形态名；空查询返回原列表引用。
            // 二轮制：主字段有命中 → 结果与接入前一字不变；主字段零命中才用社区俗称救场。
            if (state.searchQuery.isNotBlank()) {
                species = SearchCore.filterWithAlias(
                    species,
                    state.searchQuery,
                    { listOf(it.defaultForm.petName, it.defaultForm.formName) },
                    { aliasesForPet(it.defaultForm) },
                )
            }

            // 排序（对齐 Flutter PetSortField 16 项；有效种族值复用
            // EffectiveStatsCalculator 计算 total 作为排序键，数据取 defaultForm）。
            // B4-8：字段 × 方向两维（asc 由枚举名约定），Asc 档与 Desc 档共用排序键。
            val asc = state.sortMode.isAscending
            species = when (state.sortMode) {
                SortMode.PokedexAsc -> species.sortedBy { it.pokedexNo }
                SortMode.PokedexDesc -> species.sortedByDescending { it.pokedexNo }
                SortMode.NameAsc -> species.sortedBy { it.defaultForm.petName }
                SortMode.NameDesc -> species.sortedByDescending { it.defaultForm.petName }
                SortMode.TotalDesc, SortMode.TotalAsc ->
                    species.sortedByDir(asc) {
                        it.defaultForm.hp + it.defaultForm.attack + it.defaultForm.magicAttack +
                            it.defaultForm.defense + it.defaultForm.magicDefense + it.defaultForm.speed
                    }
                SortMode.HpDesc, SortMode.HpAsc -> species.sortedByDir(asc) { it.defaultForm.hp }
                SortMode.AttackDesc, SortMode.AttackAsc -> species.sortedByDir(asc) { it.defaultForm.attack }
                SortMode.MagicAttackDesc, SortMode.MagicAttackAsc ->
                    species.sortedByDir(asc) { it.defaultForm.magicAttack }
                SortMode.DefenseDesc, SortMode.DefenseAsc -> species.sortedByDir(asc) { it.defaultForm.defense }
                SortMode.MagicDefenseDesc, SortMode.MagicDefenseAsc ->
                    species.sortedByDir(asc) { it.defaultForm.magicDefense }
                SortMode.SpeedDesc, SortMode.SpeedAsc -> species.sortedByDir(asc) { it.defaultForm.speed }
                SortMode.EffectiveDefaultDesc, SortMode.EffectiveDefaultAsc ->
                    species.sortedByDir(asc) { effectiveTotal(it.defaultForm, EffectiveStatsProfile.Default) }
                SortMode.EffectiveAttackDesc, SortMode.EffectiveAttackAsc ->
                    species.sortedByDir(asc) { effectiveTotal(it.defaultForm, EffectiveStatsProfile.PhysicalAttack) }
                SortMode.EffectiveMagicAttackDesc, SortMode.EffectiveMagicAttackAsc ->
                    species.sortedByDir(asc) { effectiveTotal(it.defaultForm, EffectiveStatsProfile.MagicAttack) }
                SortMode.EffectiveDefenseDesc, SortMode.EffectiveDefenseAsc ->
                    species.sortedByDir(asc) { effectiveTotal(it.defaultForm, EffectiveStatsProfile.PhysicalDefense) }
                SortMode.EffectiveMagicDefenseDesc, SortMode.EffectiveMagicDefenseAsc ->
                    species.sortedByDir(asc) { effectiveTotal(it.defaultForm, EffectiveStatsProfile.MagicDefense) }
                // 星光值/洛克贝（2026-09-16 接通，对齐 Flutter PetSortField.starValue/reviewPrice）：
                // ADR-035 扩展列已在 PetForm（starValue/reviewPrice）与 FFI 映射就位。
                // 0 = 未知/无（种子库语义），与有效数据同列参与排序（Flutter null 同样落在末尾方向）。
                SortMode.StarValueDesc, SortMode.StarValueAsc ->
                    species.sortedByDir(asc) { it.defaultForm.starValue }
                SortMode.ReviewPriceDesc, SortMode.ReviewPriceAsc ->
                    species.sortedByDir(asc) { it.defaultForm.reviewPrice }
                // 评级六维（ADR-111 二批）：公式五维本地产物（repo 缓存），特性维服务端
                // 聚合分（懒加载一次）；无数据 -1 垫底（降序末尾），角标同步消费 UiState 映射。
                SortMode.RatingOutputDesc,
                SortMode.RatingDurabilityDesc,
                SortMode.RatingSpeedDesc,
                SortMode.RatingTypeDesc,
                SortMode.RatingSkillDesc,
                SortMode.RatingTraitDesc,
                SortMode.RatingOutputAsc,
                SortMode.RatingDurabilityAsc,
                SortMode.RatingSpeedAsc,
                SortMode.RatingTypeAsc,
                SortMode.RatingSkillAsc,
                SortMode.RatingTraitAsc -> {
                    val dims = try {
                        petDimensionScoresRepository.loadDimensions()
                    } catch (e: Exception) {
                        emptyMap()
                    }
                    val traits = if (state.sortMode == SortMode.RatingTraitDesc || state.sortMode == SortMode.RatingTraitAsc) {
                        ensureTraitScores()
                    } else {
                        emptyMap()
                    }
                    species.sortedByDir(asc) {
                        // PetForm.id 即 form_uid（详情路由同一业务键）。
                        ratingSortValue(it.defaultForm.id, it.defaultForm.traitName, state.sortMode, dims, traits)
                    }
                }
                // 综合总分（ADR-111 §4.4）：产物权重 + 特性社区分（懒加载一次）；
                // 权重缺字段/特性低置信 → 五维 composite 兜底；无数据 -1 垫底。
                SortMode.RatingCompositeDesc, SortMode.RatingCompositeAsc -> {
                    val dims = try {
                        petDimensionScoresRepository.loadDimensions()
                    } catch (e: Exception) {
                        emptyMap()
                    }
                    val weights = try {
                        petDimensionScoresRepository.loadCompositeWeights()
                    } catch (e: Exception) {
                        null
                    }
                    val traits = ensureTraitScores()
                    species.sortedByDir(asc) {
                        compositeSortValue(it.defaultForm.id, it.defaultForm.traitName, dims, traits, weights)
                    }
                }
            }

            // 未命中态（ADR-129 D4/D5）：普通模式零命中且有搜索词 →
            // ①本地近似建议（「你是不是要找」）；②上报未命中查询词（仓库内会话去重，
            // fire-and-forget，无用户身份）。指认入口由 UI 呈现（选靶后调 [submitAlias]）。
            val emptyQuery = state.searchQuery.trim()
            val suggestions = if (species.isEmpty() && emptyQuery.isNotEmpty()) {
                SearchCore.suggestNames(suggestionCandidates(), emptyQuery)
            } else {
                emptyList()
            }
            if (species.isEmpty() && emptyQuery.isNotEmpty()) {
                petAliasRepository.reportMiss(emptyQuery)
            }

            // 仅最新一轮筛选可写入（旧任务被取消后丢弃，防止旧结果覆盖新筛选）。
            if (coroutineContext[Job] == filterJob) {
                _uiState.value = _uiState.value.copy(
                    pets = species.map { it.defaultForm },
                    aliasSuggestions = suggestions,
                )
            }
        }
    }

    /** 形态 → 社区俗称（ADR-129 搜索兜底字段；空 = 无别名，二轮制下等价于不参与）。 */
    private fun aliasesForPet(pet: PetForm): List<String> =
        petAliasRepository.aliasesFor(pet.pokedexNo.toLong(), pet.petName, pet.formName)

    /**
     * 「你是不是要找」建议候选（ADR-129 D4）：家族名 + 全部形态名（petName / formName），
     * 去重后交给 [SearchCore.suggestNames] 打分（对齐 Web 图鉴页的候选口径）。
     * 首次调用时懒构建并缓存（594 形态，仅在零命中空态才需要）。
     */
    private var suggestionCandidatesCache: List<String>? = null

    private fun suggestionCandidates(): List<String> {
        suggestionCandidatesCache?.let { return it }
        val names = LinkedHashSet<String>()
        allPetsCache.forEach { pet ->
            if (pet.petName.isNotEmpty()) names.add(pet.petName)
            if (pet.formName.isNotEmpty()) names.add(pet.formName)
        }
        speciesCache.forEach { if (it.defaultForm.petName.isNotEmpty()) names.add(it.defaultForm.petName) }
        return names.toList().also { suggestionCandidatesCache = it }
    }

    /**
     * 提交一条指认（ADR-129 D5）：`alias` = 当前搜索词，`petName`/`formName` = 用户在既有
     * 全图鉴选择器（`PetSelectSheet`）里选中的形态。结果经 [UiState.aliasSubmitResult]
     * 一次性事件交给 UI 出文案（晋升 / 待他人指认 / 各类失败原因）。
     */
    fun submitAlias(petName: String, formName: String?) {
        val alias = _uiState.value.searchQuery.trim()
        if (alias.isEmpty() || petName.isEmpty()) return
        viewModelScope.launch {
            val result = petAliasRepository.submit(alias, petName, formName)
            Log.i(TAG, "[submitAlias] alias=\"$alias\" → petName=\"$petName\" ok=${result.ok} error=${result.error}")
            _uiState.value = _uiState.value.copy(aliasSubmitResult = result)
        }
    }

    /** 消费指认结果一次性事件（UI 出完 Snackbar 后调用，避免重复提示）。 */
    fun consumeAliasSubmitResult() {
        if (_uiState.value.aliasSubmitResult != null) {
            _uiState.value = _uiState.value.copy(aliasSubmitResult = null)
        }
    }

    /** 选中「你是不是要找」建议：把搜索词替换为该建议名（列表随 [onSearchQueryChanged] 重算）。 */
    fun onAliasSuggestionPicked(name: String) {
        Log.i(TAG, "[onAliasSuggestionPicked] 采用建议: $name")
        onSearchQueryChanged(name)
    }

    /**
     * 有效种族值（对齐 Flutter EffectiveStatsCalculator.compute(...).total）。
     *
     * 5 个视角（默认/物攻/特攻/物防/魔防）权重分配见
     * [EffectiveStatsCalculator.computeWeights]，与 Flutter effective_stats.dart 一致。
     */
    private fun effectiveTotal(pet: PetForm, profile: EffectiveStatsProfile): Int =
        EffectiveStatsCalculator.compute(
            hp = pet.hp,
            attack = pet.attack,
            magicAttack = pet.magicAttack,
            defense = pet.defense,
            magicDefense = pet.magicDefense,
            speed = pet.speed,
            profile = profile,
        ).total

    /**
     * 读取形态技能池（懒构建缓存，多条件结果技能子卡用）。
     *
     * 性能护栏：仅命中形态触发 FFI 查询（命中形态通常远少于全量 594），
     * 且按 formUid 缓存复用，重复搜索/多关键词不重复查询。
     */
    private suspend fun skillsForFormCached(formUid: String): List<Skill> =
        formsSkillsCache.getOrPut(formUid) {
            petRepository.skillsForForm(formUid)
        }
}
