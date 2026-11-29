package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.constants.GameConstants
import com.loyshowdown.core.data.model.DEFAULT_SPEED_BONUS
import com.loyshowdown.core.data.model.DEFAULT_SPEED_IV
import com.loyshowdown.core.data.model.DEFAULT_SPEED_NATURE_LEVEL
import com.loyshowdown.core.data.model.MarkClearCatalog
import com.loyshowdown.core.data.model.MarkClearType
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.SpeedBonus
import com.loyshowdown.core.data.model.SpeedCompareAnalyzer
import com.loyshowdown.core.data.model.SpeedCompareResult
import com.loyshowdown.core.data.model.SpeedEntry
import com.loyshowdown.core.data.model.SpeedGroup
import com.loyshowdown.core.data.model.SpeedLocation
import com.loyshowdown.core.data.model.SpeedMarkerSlot
import com.loyshowdown.core.data.model.SpeedNatureLevel
import com.loyshowdown.core.data.model.SpeedReferencePoint
import com.loyshowdown.core.data.model.SpeedSideResult
import com.loyshowdown.core.data.model.SpeedTier
import com.loyshowdown.core.data.model.SpeedTierLevel
import com.loyshowdown.core.data.model.SpeedTierRange
import com.loyshowdown.core.data.repository.PetAliasRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.search.SearchCore
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.loy_showdown_ffi.FfiIndividualValues
import uniffi.loy_showdown_ffi.FfiPetBaseStats
import uniffi.loy_showdown_ffi.calculatePetStats
import uniffi.loy_showdown_ffi.traitSpeedBonusPreview

/**
 * 速度线 ViewModel —— 速度排行 5 区间分组（对齐 Flutter speed_ranking_page 完整版）。
 *
 * 2026-08-21 补齐（对齐 Flutter）：
 * - 特征筛选：6 档 FeatureFilter，默认「最高阶」（对齐 Flutter _config.featureFilter = highestStage），
 *   推导逻辑与 PetListViewModel.matchesFeature 一致（家族视角）
 * - 特性加成模式：基础速度恒定（性格+IV 标准配置，两种查看模式共用，对齐 Flutter _speedIvs/
 *   _speedNatureModifier），withTraitBonus 模式叠加特性速度加成（最大理论值），
 *   有加成的形态按场景展开为多个条目（如预警 1层/2层）
 * - 搜索防抖 300ms（对齐 Flutter _onSearchChanged）
 * - 分组携带 startRank（UI 展示排名区间，对齐 Flutter SpeedGroup.startRank）
 * - 区间输出模型层 [SpeedTier]（level/groups/speedRange/formCount），供列表与 SpeedTierColorBar 消费
 *
 * ✅ 符合 L1-003（UI 零业务）、L2-017（计算放 IO 线程）
 */
@HiltViewModel
class SpeedRankingViewModel @Inject constructor(
    private val petRepository: PetRepository,
) : ViewModel() {

    /**
     * 精灵特征筛选（单选，对齐 Flutter PetFeatureFilter）。
     *
     * 特征为「家族视角」派生值（基于全量图鉴预计算）：
     * 多形态 / 首领化 / 最高阶 / 不可进化 / 分支进化。
     */
    enum class FeatureFilter(val label: String) {
        Any("不限"),
        NoEvolution("不可进化"),
        HighestStage("最高阶"),
        MultiForm("多形态"),
        BranchEvolution("分支进化"),
        LeaderForm("首领化"),
    }

    /** UI 状态。 */
    data class UiState(
        val isLoading: Boolean = true,
        /**
         * 初始化加载失败原因（B25 · ADR-238 新增）：null = 无错误。
         * 原实现无 try-catch，catalog/FFI 初始化抛异常时协程静默死亡、isLoading 恒 true → 页面永远卡骨架屏。
         */
        val loadError: String? = null,
        /** 5 区间（模型层 SpeedTier，含 level/groups/speedRange/formCount，供列表与颜色条消费）。 */
        val tiers: List<SpeedTier> = emptyList(),
        val searchQuery: String = "",
        val typeFilter: String? = null,
        /** 特征筛选，默认「最高阶」（对齐 Flutter 速度线默认筛选最高阶）。 */
        val featureFilter: FeatureFilter = FeatureFilter.HighestStage,
        val totalForms: Int = 0,
        /**
         * 特性加成模式（对齐 Flutter SpeedViewMode.withTraitBonus）：
         * 开启时在基础速度上叠加特性速度加成（最大理论值），有加成的形态展开为多个条目。
         */
        val traitBonusMode: Boolean = false,
        /**
         * 颠倒速度（2026-11-05 用户需求）：下赛季「颠倒速度」机制下的倒序展示。
         *
         * 纯展示开关（[SpeedCompareAnalyzer.invertTiers]）：档位与同档分组整体镜像（低速在前），
         * 筛选 / 搜索 / 定位 / 对比口径一律不变；页面会话内状态，重进默认常规序（不对齐偏好持久化）。
         */
        val inverted: Boolean = false,
        /**
         * 「清印记」标记显示过滤（2026-09-03 新增，多选）：当前应显示的标记方向集合。
         * 「全部」= 三个方向全选/全不选；单项 toggle 只增删该方向。空集合 = 不显示任何标记。
         * 默认全开启（与速度线默认展示清印记精灵的意图一致）。
         */
        val markClearFilter: Set<MarkClearType> = MarkClearType.entries.toSet(),
        /**
         * 满速参照轴（2026-09-13 新增，速度降序）：定位浮窗的对比基准。
         *
         * 随属性 / 特征筛选变化，**刻意不含搜索词**（对齐 Web speedCompareCore.buildSpeedReference：
         * 含搜索词会导致任何精灵都只剩「第 1 名 / 共 1 只」）。
         */
        val referenceAxis: List<SpeedReferencePoint> = emptyList(),
        /** 定位浮窗状态（null = 未打开）。搜索提交后按命中形态弹出。 */
        val position: PositionState? = null,
        /**
         * 定位标记落位（2026-09-13 新增「全量速度线 + 定位标记」）：
         * 按当前配置速度求标记行插在哪个区间的哪一组之前（[SpeedCompareAnalyzer.locateMarkerSlot]，
         * 基于页面实际渲染的分组速度，特性加成模式下与线上显示速度同源）。
         * null = 无定位或速度线为空（页面不渲染标记）。
         */
        val positionMarkerSlot: SpeedMarkerSlot? = null,
        /** 两两对比弹窗是否打开。 */
        val compareOpen: Boolean = false,
        /** 对比 A 侧（默认空；由定位浮窗带入当前配置）。 */
        val compareA: CompareSideState = CompareSideState(),
        /** 对比 B 侧（默认空）。 */
        val compareB: CompareSideState = CompareSideState(),
        /** 两侧形态均就绪时的对比结果（任一为空 = null）。 */
        val compareResult: SpeedCompareResult? = null,
    )

    /**
     * 定位浮窗状态（2026-09-13 新增）。
     *
     * @param matches 搜索命中的形态（口径 = 页面本次筛选 + 搜索展示的形态，已去重，最多 [SpeedCompareAnalyzer.MATCH_LIMIT] 条）
     * @param index 当前选中下标（瓦片行选中项）
     * @param natureLevel 性格档位（加速 / 中性 / 减速）
     * @param ivUserView 速度个体（用户视角 0/7/8/9/10，0 = 未加个体）
     * @param bonus 速度加成（用户推演参数，固定值与百分比各自独立、可同时生效，默认均为 0；非游戏规则值，不经引擎）
     * @param speed 配置速度（性格 + 个体）叠加 [bonus] 后的推演速度
     * @param fullSpeed 该形态的满速基准（加速 + 速度个体 10），与速度线排行同源口径（**不含加成**）
     * @param location 相对 [UiState.referenceAxis] 的定位结果
     */
    data class PositionState(
        val matches: List<PetForm>,
        val index: Int,
        val natureLevel: SpeedNatureLevel,
        val ivUserView: Int,
        val bonus: SpeedBonus = DEFAULT_SPEED_BONUS,
        val speed: Int,
        val fullSpeed: Int,
        val location: SpeedLocation,
    )

    /** 对比单侧状态（[form] 为空 = 该侧尚未选定，UI 呈搜索态）。 */
    data class CompareSideState(
        val form: PetForm? = null,
        val natureLevel: SpeedNatureLevel = DEFAULT_SPEED_NATURE_LEVEL,
        val ivUserView: Int = DEFAULT_SPEED_IV,
        /** 速度加成（用户推演参数，默认 [DEFAULT_SPEED_BONUS]；切换档位 / 个体时保持不变）。 */
        val bonus: SpeedBonus = DEFAULT_SPEED_BONUS,
        /** 已算得速度（配置速度叠加加成；[form] 为空时为 null）。 */
        val speed: Int? = null,
    )

    /** 对比侧别。 */
    enum class CompareSide { A, B }

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 全量形态 + 预计算基础速度（初始化一次，筛选/加成模式切换复用）。 */
    private var allBaseEntries: List<Pair<PetForm, Int>> = emptyList()

    /** 全量形态缓存（特征筛选家族视角推导基准，对齐 PetListViewModel.allPetsCache）。 */
    private var allPetsCache: List<PetForm> = emptyList()

    /**
     * 形态 → 清印记标记方向集合（formUid → Set<MarkClearType>，2026-09-03 新增）。
     * init 时一次性预计算（8 个清印记技能反查 + 特性判定），computeTiers 构造 [SpeedEntry]
     * 时按 [PetForm.id] O(1) 注入，避免逐形态读技能数据阻塞 UI。
     */
    private var markClearByForm: Map<String, Set<MarkClearType>> = emptyMap()

    // ── 特征预计算（2026-09-03 用户确认语义，对齐 Web petCatalog.ts / speedRanking.ts）──
    // 首领形态 = 对战内临时进化形态，不算常驻最高阶；普通进化链跨 pokedexNo 共享
    // family_id（如 family_41：小草虫→草衣虫→花衣蝶），链顶点即「最高阶」。
    /** 家族链 group key（familyId 优先，空则按 pokedexNo 自成一族） */
    private fun chainKey(p: PetForm): String = p.familyId.ifEmpty { "p:${p.pokedexNo}" }

    /** 链级普通形态（非 leader）最大进化阶段：family_id → max stage */
    private var chainNormalMaxByFamily: Map<String, Int> = emptyMap()

    /** 物种级普通形态最大阶段：pokedexNo → max stage */
    private var speciesNormalMaxByPokedex: Map<Int, Int> = emptyMap()

    /** 链顶点物种（普通进化链最终形态的 pokedexNo 集合） */
    private var chainFinalPokedex: Set<Int> = emptySet()

    /** 有普通进化来源的物种（其普通形态 evolvesFromUid 非空 → 非原生精灵） */
    private var speciesWithNormalParent: Set<Int> = emptySet()

    /** 多形态物种（非 leader 形态 >1，含 default+variant） */
    private var speciesMultiForm: Set<Int> = emptySet()

    /** 分支进化链（家族内某进化来源被 >=2 个形态引用，含首领分支） */
    private var branchChainKeys: Set<String> = emptySet()

    /** 根据全量形态预计算特征旗标（init 后一次性计算，供 matchesFeature O(1) 查询）。 */
    private fun precomputeFeatureFlags() {
        val normalByPokedex = mutableMapOf<Int, MutableList<PetForm>>()
        for (p in allPetsCache) {
            normalByPokedex.getOrPut(p.pokedexNo) { mutableListOf() }.add(p)
        }
        speciesNormalMaxByPokedex = normalByPokedex.mapValues { (_, list) ->
            list.filter { !it.isLeaderForm }.maxOfOrNull { it.evolutionStage } ?: 1
        }
        val chainMax = mutableMapOf<String, Int>()
        for (p in allPetsCache) {
            if (p.isLeaderForm) continue
            val key = chainKey(p)
            chainMax[key] = maxOf(chainMax[key] ?: 1, p.evolutionStage)
        }
        chainNormalMaxByFamily = chainMax
        val finalSet = mutableSetOf<Int>()
        val parentSet = mutableSetOf<Int>()
        val multiSet = mutableSetOf<Int>()
        for ((pokedex, list) in normalByPokedex) {
            val normal = list.filter { !it.isLeaderForm }
            if (normal.size > 1) multiSet += pokedex
            if (normal.any { it.evolvesFromUid != null }) parentSet += pokedex
            val key = normal.firstOrNull()?.let { chainKey(it) }
            val speciesMax = speciesNormalMaxByPokedex[pokedex] ?: 1
            val chainMaxStage = key?.let { chainMax[it] } ?: speciesMax
            if (normal.isNotEmpty() && speciesMax == chainMaxStage) finalSet += pokedex
        }
        chainFinalPokedex = finalSet
        speciesWithNormalParent = parentSet
        speciesMultiForm = multiSet
        val branch = mutableSetOf<String>()
        val fromCount = mutableMapOf<String, MutableMap<String, Int>>()
        for (p in allPetsCache) {
            val key = chainKey(p)
            val uid = p.evolvesFromUid ?: continue
            val counts = fromCount.getOrPut(key) { mutableMapOf() }
            counts[uid] = (counts[uid] ?: 0) + 1
        }
        for ((key, counts) in fromCount) {
            if (counts.values.any { it >= 2 }) branch += key
        }
        branchChainKeys = branch
    }

    /**
     * 预计算「形态 → 清印记标记方向集合」（formUid → Set<MarkClearType>，2026-09-03 新增）。
     *
     * 双向命中并集：
     * 1. **技能命中**：遍历 [MarkClearCatalog.SKILL_ENTRIES] 的每个清印记技能，
     *    经 [PetRepository.formsBySkill] 反查学习该技能的形态，把技能方向并入对应 form.id；
     * 2. **特性命中**：遍历 [allPetsCache]，按 [MarkClearCatalog.directionsForTrait] 判定
     *    （traitName / leaderTraitName）并入方向集合。
     *
     * 结果仅用于查看模式展示，标记为纯展示层；同形态可叠加多个方向（倾泻双方 + 焚尽我方 等）。
     */
    private suspend fun precomputeMarkClearMapping() {
        val map = mutableMapOf<String, MutableSet<MarkClearType>>()
        // 技能命中
        for ((skillId, entry) in MarkClearCatalog.SKILL_ENTRIES) {
            val learners = petRepository.formsBySkill(skillId)
            for (learner in learners) {
                map.getOrPut(learner.formUid) { mutableSetOf() }.addAll(entry.directions)
            }
        }
        // 特性命中
        for (form in allPetsCache) {
            val traitDirs = MarkClearCatalog.directionsForTrait(form.traitName, form.leaderTraitName)
            if (traitDirs.isNotEmpty()) {
                map.getOrPut(form.id) { mutableSetOf() }.addAll(traitDirs)
            }
        }
        markClearByForm = map.mapValues { it.value.toSet() }
    }

    /** 速度线固定计算配置：性格增速 +20%，速度 IV 60 其余 0（对齐 Flutter _speedIvs/_speedNatureModifier，两种查看模式共用同一基础配置）。 */
    private val speedIvs = FfiIndividualValues(0, 0, 0, 0, 0, 60)
    private val speedNature = "胆小 速度+ 物攻-"

    /** 搜索防抖 Job（300ms 延迟后重算，对齐 Flutter _onSearchChanged Timer）。 */
    private var searchJob: Job? = null

    /** 重算 Job（取消防乱序：每次筛选变更触发新一轮，取消上一轮未完成的纯计算）。 */
    private var recomputeJob: Job? = null

    /** 定位浮窗计算 Job（搜索提交 / 切换形态 / 调档位共用一个，后发取消先发）。 */
    private var positionJob: Job? = null

    /** 对比计算 Job（任一侧变更触发两侧重算，后发取消先发）。 */
    private var compareJob: Job? = null

    /** 初次加载 Job（retry 重入时先取消，防双跑）。 */
    private var loadJob: Job? = null

    init {
        loadInitial()
    }

    /**
     * 重试入口（B25 · ADR-238）：错误态 ErrorState 的重试按钮调用。
     * 重置错误与加载态后重新走初始化链路。
     */
    fun retry() {
        loadJob?.cancel()
        _uiState.value = _uiState.value.copy(isLoading = true, loadError = null)
        loadInitial()
    }

    /** 初始化加载（B25 · ADR-238：包 try-catch，失败落 [UiState.loadError] 而非静默卡骨架）。 */
    private fun loadInitial() {
        loadJob = viewModelScope.launch {
            try {
                petRepository.initialize()
                val pets = petRepository.getAllPets()
                allPetsCache = pets
                // 特征旗标预计算（首领不入常驻最高阶等语义，见 precomputeFeatureFlags）
                precomputeFeatureFlags()
                // 清印记标记映射预计算（8 个清印记技能反查 + 特性判定；computeTiers 按 form.id O(1) 注入）
                precomputeMarkClearMapping()
                // 预计算每形态基础速度（Rust 公式，与伤害计算器同步；含特性加成模式共用，不再切换 IV 配置）
                allBaseEntries = withContext(Dispatchers.IO) {
                    pets.map { form ->
                        val stats = calculatePetStats(
                            FfiPetBaseStats(
                                hp = form.hp,
                                attack = form.attack,
                                magicAttack = form.magicAttack,
                                defense = form.defense,
                                magicDefense = form.magicDefense,
                                speed = form.speed,
                            ),
                            speedIvs,
                            speedNature,
                        )
                        form to stats.speed
                    }
                }
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    totalForms = allBaseEntries.size,
                )
                recompute()
            } catch (e: Exception) {
                Log.e(TAG, "[SpeedRanking] 初始化失败", e)
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    loadError = e.message ?: e.javaClass.simpleName,
                )
            }
        }
    }

    /** 搜索：立即回填输入框文本，300ms 防抖后重算（对齐 Flutter _onSearchChanged）。 */
    fun setSearch(query: String) {
        _uiState.value = _uiState.value.copy(searchQuery = query)
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            delay(SEARCH_DEBOUNCE_MS)
            recompute()
        }
    }

    /**
     * 搜索提交（2026-09-13 新增，对齐 Web SpeedRankingPage.handleSearchSubmit）：
     * 以「当前筛选 + 搜索词」取命中形态并弹出定位浮窗。
     *
     * 口径：
     * - 命中形态集合 = 带搜索词的一次排行结果（[computeTiers] 传搜索词）展平去重，
     *   与页面展示口径同源（属性 / 特征 / 查看模式一致），最多 [SpeedCompareAnalyzer.MATCH_LIMIT] 条；
     * - 页面速度线**恒为全量**（不带搜索词），搜索不再过滤列表（2026-09-13 用户确认
     *   「全量速度线 + 定位标记」）：命中形态在列表中高亮，另插定位标记行；
     * - 默认选中形态 = 主打形态 → 无形态名形态 → 第一个（[SpeedCompareAnalyzer.defaultMatchIndex]）；
     * - 默认档位 = 加速 + 速度个体 10（用户视角），速度值经 Rust Core 计算；
     * - 无命中 / 空搜索词 → 不弹窗（空搜索词同时关闭已打开的浮窗）。
     */
    fun submitSearch() {
        searchJob?.cancel()
        val state = _uiState.value
        if (state.searchQuery.isBlank()) {
            closePosition()
            return
        }
        recomputeJob?.cancel()
        positionJob?.cancel()
        positionJob = viewModelScope.launch {
            // 页面速度线：恒为全量（不含搜索词）。rawTiers = 降序原序（排行口径），
            // 写入页面时按颠倒速度开关转成显示序（标记落位与列表同序）。
            val rawTiers = withContext(Dispatchers.Default) { computeTiers(state) }
            val tiers = if (state.inverted) SpeedCompareAnalyzer.invertTiers(rawTiers) else rawTiers
            val reference = withContext(Dispatchers.Default) { buildReferenceAxis(state) }
            // 命中形态：带搜索词再排一次（对齐 Web collectFormMatches 内部 buildSpeedRanking(search)），
            // 直接复用排行链路（属性 / 特征 / 查看模式一致），不重复实现过滤；
            // 需要降序序（展平即名次序），故传 rawTiers 链路的原始输出
            val matches = withContext(Dispatchers.Default) {
                SpeedCompareAnalyzer.collectMatchedForms(computeTiers(state, state.searchQuery))
            }
            // 同步页面排行（提交即定稿，避免与 300ms 防抖结果不一致）
            _uiState.value = _uiState.value.copy(
                tiers = tiers,
                referenceAxis = reference,
                position = null,
                positionMarkerSlot = null,
            )
            if (matches.isEmpty()) return@launch
            val position = computePosition(
                matches = matches,
                index = SpeedCompareAnalyzer.defaultMatchIndex(matches),
                natureLevel = DEFAULT_SPEED_NATURE_LEVEL,
                ivUserView = DEFAULT_SPEED_IV,
                bonus = DEFAULT_SPEED_BONUS,
            )
            _uiState.value = _uiState.value.copy(
                position = position,
                positionMarkerSlot = SpeedCompareAnalyzer.locateMarkerSlot(
                    tiers,
                    position.speed,
                    state.inverted,
                ),
            )
        }
    }

    /**
     * 点击速度线瓦片：以该形态打开定位浮窗（ADR-314 D1，2026-11-08）。
     *
     * 口径：
     * - 目标 = **被点击的那一个形态**（浮窗内不出形态切换行），档位回默认（加速 + 个体 10 + 无加成），
     *   与搜索提交开浮窗的默认档位一致；
     * - 与 [submitSearch] 不同：**不动页面排行**、不清空其它状态，只换浮窗目标与标记落位；
     * - 标记落位按 [UiState.tiers]（已是颠倒速度处理后的显示序）与 [UiState.inverted] 求，
     *   与搜索路径同一落位口径（[SpeedCompareAnalyzer.locateMarkerSlot]）。
     */
    fun openPositionForEntry(form: PetForm) {
        updatePosition(
            matches = listOf(form),
            index = 0,
            natureLevel = DEFAULT_SPEED_NATURE_LEVEL,
            ivUserView = DEFAULT_SPEED_IV,
            bonus = DEFAULT_SPEED_BONUS,
        )
    }

    /** 切换定位浮窗内的形态瓦片：**重置档位为默认**（加速 + 个体 10 + 无加成，对齐 Web SpeedPositionPanel.selectForm）。 */
    fun selectPositionForm(index: Int) {
        val position = _uiState.value.position ?: return
        if (index !in position.matches.indices) return
        updatePosition(
            position.matches,
            index,
            DEFAULT_SPEED_NATURE_LEVEL,
            DEFAULT_SPEED_IV,
            DEFAULT_SPEED_BONUS,
        )
    }

    /** 切换定位浮窗内的性格档位（保留当前形态、个体与加成）。 */
    fun setPositionNature(level: SpeedNatureLevel) {
        val position = _uiState.value.position ?: return
        updatePosition(position.matches, position.index, level, position.ivUserView, position.bonus)
    }

    /** 切换定位浮窗内的速度个体（用户视角 0/7/8/9/10，保留当前形态、性格档位与加成）。 */
    fun setPositionIv(ivUserView: Int) {
        val position = _uiState.value.position ?: return
        updatePosition(
            position.matches,
            position.index,
            position.natureLevel,
            ivUserView,
            position.bonus,
        )
    }

    /**
     * 调整定位浮窗内的速度加成（固定值与百分比各自独立、可同时生效，保留当前形态、性格档位与个体）。
     *
     * 加成为**用户推演参数**（非游戏规则值）：与档位 / 个体同样走「先算配置速度、再叠加加成」
     * （[SpeedCompareAnalyzer.applySpeedBonus]），改后定位摘要与页面标记行随之刷新（自动定位，无需定位按钮）。
     */
    fun setPositionBonus(bonus: SpeedBonus) {
        val position = _uiState.value.position ?: return
        updatePosition(
            position.matches,
            position.index,
            position.natureLevel,
            position.ivUserView,
            bonus,
        )
    }

    /** 关闭定位浮窗（同时移除定位标记行）。 */
    fun closePosition() {
        positionJob?.cancel()
        _uiState.value = _uiState.value.copy(position = null, positionMarkerSlot = null)
    }

    /**
     * 由定位浮窗进入两两对比：把当前定位配置（形态 + 档位 + 个体 + 加成）作为 A 侧，
     * 关闭定位浮窗并打开对比弹窗（对齐 Web SpeedPositionPanel onCompare 语义）。
     *
     * A 侧速度 = 配置速度（性格 + 个体，经 Rust Core）叠加加成（[SpeedCompareAnalyzer.applySpeedBonus]）。
     */
    fun openCompareFromPosition() {
        val position = _uiState.value.position ?: return
        val form = position.matches.getOrNull(position.index) ?: return
        positionJob?.cancel()
        compareJob?.cancel()
        compareJob = viewModelScope.launch {
            val configured = withContext(Dispatchers.IO) {
                speedOf(form, GameConstants.ivToStored(position.ivUserView), SpeedCompareAnalyzer.natureName(position.natureLevel))
            }
            _uiState.value = _uiState.value.copy(
                position = null,
                positionMarkerSlot = null,
                compareOpen = true,
                compareA = CompareSideState(
                    form = form,
                    natureLevel = position.natureLevel,
                    ivUserView = position.ivUserView,
                    bonus = position.bonus,
                    speed = SpeedCompareAnalyzer.applySpeedBonus(configured, position.bonus),
                ),
                compareB = CompareSideState(),
                compareResult = null,
            )
        }
    }

    /** 关闭对比弹窗（保留两侧选择，便于再次打开）。 */
    fun closeCompare() {
        compareJob?.cancel()
        _uiState.value = _uiState.value.copy(compareOpen = false)
    }

    /** 选定对比某一侧的形态；`form = null` 表示「重选」——清空该侧回到搜索态。 */
    fun selectCompareForm(side: CompareSide, form: PetForm?) {
        applyCompareSide(
            side,
            if (form == null) CompareSideState() else CompareSideState(form = form),
        )
    }

    /** 切换对比某一侧的性格档位（保留该侧加成）。 */
    fun setCompareNature(side: CompareSide, level: SpeedNatureLevel) {
        applyCompareSide(side, compareSideOf(side).copy(natureLevel = level, speed = null))
    }

    /** 切换对比某一侧的速度个体（用户视角 0/7/8/9/10，保留该侧加成）。 */
    fun setCompareIv(side: CompareSide, ivUserView: Int) {
        applyCompareSide(side, compareSideOf(side).copy(ivUserView = ivUserView, speed = null))
    }

    /** 调整对比某一侧的速度加成（固定值与百分比各自独立、可同时生效，保留该侧档位与个体；两侧可各设各的）。 */
    fun setCompareBonus(side: CompareSide, bonus: SpeedBonus) {
        applyCompareSide(side, compareSideOf(side).copy(bonus = bonus, speed = null))
    }

    /**
     * 对比弹窗内的精灵搜索（纯查询，供弹窗输入框即输即搜）。
     *
     * 口径对齐 Web `speedCompareCore.searchPetForms`：命中精灵名 / 形态名，
     * 跳过任一种族值非正的脏数据，最多取前 [COMPARE_SEARCH_LIMIT] 条。
     */
    fun searchCompareForms(query: String): List<PetForm> =
        SpeedCompareAnalyzer.searchPetForms(allPetsCache, query, limit = COMPARE_SEARCH_LIMIT)

    fun setTypeFilter(type: String?) {
        _uiState.value = _uiState.value.copy(typeFilter = type)
        recompute()
    }

    fun setFeatureFilter(feature: FeatureFilter) {
        _uiState.value = _uiState.value.copy(featureFilter = feature)
        recompute()
    }

    /**
     * 特性加成模式切换：基础速度不变（固定标准配置），仅展示层叠加特性加成，无需重算 FFI。
     *
     * 2026-08-21 修正：旧实现切换为「全 IV 31 + 开朗」的极限配置，与 Flutter 不符
     * （Flutter 两种查看模式共用同一基础配置，仅叠加特性加成），已对齐。
     */
    fun setTraitBonusMode(enabled: Boolean) {
        _uiState.value = _uiState.value.copy(traitBonusMode = enabled)
        recompute()
    }

    /**
     * 颠倒速度开关（2026-11-05 用户需求）。
     *
     * 纯展示变换（[SpeedCompareAnalyzer.invertTiers] 自反）：直接翻转当前 tiers 并重算标记落位，
     * 不重跑排行（筛选 / 搜索 / 满速参照轴 / 对比口径全部不变）。标记落位按镜像后的比较方向求，
     * 保证「你的速度」在倒序列表里仍落在正确位置。
     */
    fun setInverted(enabled: Boolean) {
        val state = _uiState.value
        if (state.inverted == enabled) return
        val tiers = SpeedCompareAnalyzer.invertTiers(state.tiers)
        _uiState.value = state.copy(
            inverted = enabled,
            tiers = tiers,
            positionMarkerSlot = state.position?.let {
                SpeedCompareAnalyzer.locateMarkerSlot(tiers, it.speed, enabled)
            },
        )
    }

    /**
     * 切换单个清印记方向标记的显隐（多选，2026-09-03 新增）。
     *
     * 「全部」= 三个方向全选/全不选；单项 toggle 仅增删该方向。标记为**纯展示过滤**
     * （[SpeedEntry.markClearTypes] 已在 computeTiers 持有全量命中方向），切换无需重算区间，
     * 只更新 UiState 的 [UiState.markClearFilter]。空集合 = 不显示任何标记。
     */
    fun toggleMarkClearDirection(type: MarkClearType) {
        val current = _uiState.value.markClearFilter
        val next = if (type in current) current - type else current + type
        _uiState.value = _uiState.value.copy(markClearFilter = next)
    }

    /**
     * 「全部」开关：当前已全选 → 全部取消；否则 → 全选（全选中时某一方向被取消则不视为全选）。
     */
    fun toggleMarkClearAll() {
        val current = _uiState.value.markClearFilter
        val all = MarkClearType.entries.toSet()
        _uiState.value = _uiState.value.copy(
            markClearFilter = if (current == all) emptySet() else all,
        )
    }

    /**
     * 形态是否匹配特征（2026-09-03 用户确认语义，与 Web speedRanking.ts / petCatalog.ts 逐条对齐）。
     *
     * 首领形态 = 对战内临时进化形态，**不计入常驻最高阶**：
     * - 最高阶 / 不可进化只看普通进化链顶点（family_id 跨 pokedexNo 同链取普通最大阶段）
     *   的普通形态，首领形态恒不参与；
     * - 首领化仅首领形态本身参与；
     * - 多形态 = 物种（pokedexNo）内非 leader 形态（default+variant）> 1。
     * 全部基于 [precomputeFeatureFlags] 预计算旗标，O(1) 判定。
     */
    fun matchesFeature(p: PetForm, feature: FeatureFilter): Boolean = when (feature) {
        FeatureFilter.Any -> true
        // 最高阶：物种为普通进化链顶点，且该形态为普通形态（排除首领）。
        FeatureFilter.HighestStage ->
            !p.isLeaderForm && p.pokedexNo in chainFinalPokedex
        // 不可进化：链顶点 且 物种无普通进化来源（首领不影响；迪莫仅可战斗内首领化 → 仍属不可进化）。
        FeatureFilter.NoEvolution ->
            !p.isLeaderForm &&
                p.pokedexNo in chainFinalPokedex &&
                p.pokedexNo !in speciesWithNormalParent
        // 多形态：物种非 leader 形态（default+variant）> 1。
        FeatureFilter.MultiForm -> p.pokedexNo in speciesMultiForm
        // 首领化：仅首领形态自身（普通形态不混入）。
        FeatureFilter.LeaderForm -> p.isLeaderForm
        // 分支进化：家族链内某进化来源被 >=2 个形态引用（含首领分支）。
        FeatureFilter.BranchEvolution -> chainKey(p) in branchChainKeys
    }

    /**
     * 筛选变更 → 后台线程重算（过滤/排序/分组/分箱 + 满速参照轴），避免阻塞主线程导致交互卡顿。
     *
     * 纯计算无挂起点，采用 Job 身份守卫在写入前校验，防止旧一轮结果覆盖新一轮（F9 防错误自旋）。
     * 写入以「最新 UiState」为基线（而非调用时快照），避免覆盖期间新产生的定位 / 对比状态。
     */
    private fun recompute() {
        recomputeJob?.cancel()
        val state = _uiState.value
        recomputeJob = viewModelScope.launch(Dispatchers.Default) {
            val tiers = computeTiers(state)
            val reference = buildReferenceAxis(state)
            if (coroutineContext[Job] == recomputeJob) {
                // 以「最新 UiState」为基线写入，避免覆盖期间新产生的定位 / 对比状态
                val latest = _uiState.value
                val position = latest.position
                // 显示序 = 排行降序 + 颠倒速度镜像（开关可能在计算期间被切换，故按 latest 判定）
                val viewTiers = if (latest.inverted) SpeedCompareAnalyzer.invertTiers(tiers) else tiers
                _uiState.value = latest.copy(
                    tiers = viewTiers,
                    referenceAxis = reference,
                    // 浮窗已打开时随筛选同步刷新定位（速度不变，仅参照轴 / 分组变化）与标记落位
                    position = position?.copy(
                        location = SpeedCompareAnalyzer.locateOnSpeedLine(reference, position.speed),
                    ),
                    positionMarkerSlot = position?.let {
                        SpeedCompareAnalyzer.locateMarkerSlot(viewTiers, it.speed, latest.inverted)
                    },
                )
            }
        }
    }

    /**
     * 满速参照轴（2026-09-13 新增）：按当前属性 / 特征筛选取全量形态的基础满速，速度降序去重。
     *
     * **刻意不含搜索词**（对齐 Web `buildSpeedReference`）；「含特性加成」模式不改变基础满速，
     * 故参照轴与查看模式无关（对齐 Web：参照取 `entry.baseSpeed`）。
     */
    private fun buildReferenceAxis(state: UiState): List<SpeedReferencePoint> {
        val typeFilter = state.typeFilter
        val feature = state.featureFilter
        val entries = allBaseEntries.filter { (form, _) ->
            val matchesType = typeFilter == null ||
                form.primaryType == typeFilter ||
                form.secondaryType == typeFilter
            val matchesFeature = feature == FeatureFilter.Any || matchesFeature(form, feature)
            matchesType && matchesFeature
        }
        return SpeedCompareAnalyzer.buildSpeedReference(entries)
    }

    /**
     * 生成定位状态：按档位经 Rust Core 计算**配置速度**，再叠加用户速度加成得推演速度，最后相对参照轴定位。
     *
     * 配置速度恒由引擎计算（[speedOf]），本层仅用数据层纯函数叠加用户自填加成（[SpeedCompareAnalyzer.applySpeedBonus]），
     * 不实现任何游戏数值公式（L1-018：游戏规则值单源 = 引擎；加成属用户推演参数，为有意例外）。
     */
    private suspend fun computePosition(
        matches: List<PetForm>,
        index: Int,
        natureLevel: SpeedNatureLevel,
        ivUserView: Int,
        bonus: SpeedBonus,
    ): PositionState {
        val form = matches[index]
        val configured = withContext(Dispatchers.IO) {
            speedOf(form, GameConstants.ivToStored(ivUserView), SpeedCompareAnalyzer.natureName(natureLevel))
        }
        val speed = SpeedCompareAnalyzer.applySpeedBonus(configured, bonus)
        val fullSpeed = withContext(Dispatchers.IO) {
            speedOf(
                form,
                GameConstants.ivToStored(DEFAULT_SPEED_IV),
                SpeedCompareAnalyzer.natureName(DEFAULT_SPEED_NATURE_LEVEL),
            )
        }
        return PositionState(
            matches = matches,
            index = index,
            natureLevel = natureLevel,
            ivUserView = ivUserView,
            bonus = bonus,
            speed = speed,
            fullSpeed = fullSpeed,
            location = SpeedCompareAnalyzer.locateOnSpeedLine(_uiState.value.referenceAxis, speed),
        )
    }

    /** 重算定位浮窗（切换形态 / 调档位 / 个体 / 加成；后发取消先发 + Job 身份守卫）。 */
    private fun updatePosition(
        matches: List<PetForm>,
        index: Int,
        natureLevel: SpeedNatureLevel,
        ivUserView: Int,
        bonus: SpeedBonus,
    ) {
        positionJob?.cancel()
        positionJob = viewModelScope.launch {
            val position = computePosition(matches, index, natureLevel, ivUserView, bonus)
            if (coroutineContext[Job] == positionJob) {
                val latest = _uiState.value
                _uiState.value = latest.copy(
                    position = position,
                    // 改性格 / 个体 / 加成 → 推演速度变化 → 标记行实时移动（跨分组时 UI 滚动过去）；
                    // latest.tiers 已是显示序，落位比较方向随颠倒速度开关（latest.inverted）
                    positionMarkerSlot = SpeedCompareAnalyzer.locateMarkerSlot(
                        latest.tiers,
                        position.speed,
                        latest.inverted,
                    ),
                )
            }
        }
    }

    /** 读取指定侧别的对比状态。 */
    private fun compareSideOf(side: CompareSide): CompareSideState =
        if (side == CompareSide.A) _uiState.value.compareA else _uiState.value.compareB

    /**
     * 更新某一侧对比状态并重算两侧速度与对比结果。
     *
     * 每侧速度 = 配置速度（性格 + 个体，经 Rust Core）叠加该侧加成（[SpeedCompareAnalyzer.applySpeedBonus]）；
     * 任一形态或速度缺失 → 结果置空（UI 呈「待选两侧」提示）。
     * 写入前以 Job 身份守卫防旧结果覆盖（F9 防错误自旋）。
     */
    private fun applyCompareSide(side: CompareSide, next: CompareSideState) {
        compareJob?.cancel()
        val current = _uiState.value
        _uiState.value = if (side == CompareSide.A) {
            current.copy(compareA = next, compareResult = null)
        } else {
            current.copy(compareB = next, compareResult = null)
        }
        compareJob = viewModelScope.launch {
            val snapshot = _uiState.value
            val sideA = snapshot.compareA
            val sideB = snapshot.compareB
            val speedA = sideA.form?.let { form ->
                SpeedCompareAnalyzer.applySpeedBonus(configuredSpeed(form, sideA), sideA.bonus)
            }
            val speedB = sideB.form?.let { form ->
                SpeedCompareAnalyzer.applySpeedBonus(configuredSpeed(form, sideB), sideB.bonus)
            }
            val formA = sideA.form
            val formB = sideB.form
            val result = if (formA != null && formB != null && speedA != null && speedB != null) {
                SpeedCompareAnalyzer.compareSpeedSides(
                    SpeedSideResult(formA, sideA.natureLevel, sideA.ivUserView, speedA, sideA.bonus),
                    SpeedSideResult(formB, sideB.natureLevel, sideB.ivUserView, speedB, sideB.bonus),
                )
            } else {
                null
            }
            if (coroutineContext[Job] == compareJob) {
                val latest = _uiState.value
                _uiState.value = latest.copy(
                    compareA = latest.compareA.copy(speed = speedA),
                    compareB = latest.compareB.copy(speed = speedB),
                    compareResult = result,
                )
            }
        }
    }

    /** 按某一侧配置计算**配置速度**（性格 + 个体，可挂起，切到 IO 线程调用 FFI；加成由调用处叠加）。 */
    private suspend fun configuredSpeed(form: PetForm, side: CompareSideState): Int =
        withContext(Dispatchers.IO) {
            speedOf(form, GameConstants.ivToStored(side.ivUserView), SpeedCompareAnalyzer.natureName(side.natureLevel))
        }

    /**
     * 单形态速度计算（Rust Core 权威公式经 UniFFI）：仅速度个体生效，其余五项个体为 0。
     *
     * 公式：`round(round(1.1×速度种族值 + 速度个体 + 10) × (1 + 性格修正)) + 50`，
     * 个体入参为内部值（用户视角 ×6，见 [GameConstants.ivToStored]），性格修正 加速 +0.2 / 中性 0 / 减速 -0.1。
     */
    private fun speedOf(form: PetForm, ivStored: Int, natureName: String): Int = calculatePetStats(
        FfiPetBaseStats(
            hp = form.hp,
            attack = form.attack,
            magicAttack = form.magicAttack,
            defense = form.defense,
            magicDefense = form.magicDefense,
            speed = form.speed,
        ),
        FfiIndividualValues(0, 0, 0, 0, 0, ivStored),
        natureName,
    ).speed

    /**
     * 筛选 → 生成条目（按查看模式展开）→ 排序 → 同速分组 → 5 区间分箱（纯函数，供后台线程执行）。
     *
     * @param searchQuery 搜索词：**仅**用于「收集搜索命中形态」（[SpeedCompareAnalyzer.collectMatchedForms] 的输入）。
     *   页面速度线恒传空串（默认值）→ 列表恒为全量，搜索不再过滤速度线（2026-09-13 用户确认
     *   「全量速度线 + 定位标记」：搜索命中形态改为在列表中高亮 + 另插定位标记行）。
     */
    private fun computeTiers(state: UiState, searchQuery: String = ""): List<SpeedTier> {
        val typeFilter = state.typeFilter
        val feature = state.featureFilter

        // 搜索：统一搜索核心（ADR-121），字段=精灵名/形态名，口径与全应用一致
        //（空查询返回原列表引用 → 速度线恒为全量；多关键词 AND 先行、全空回退 OR + 拼音）。
        // ADR-129：主字段零命中时用社区俗称兜底（filterWithAlias 二轮制 → 现有结果一字不变，
        // 对齐 Web `speedRanking.buildSpeedRanking`；索引为进程内只读快照，唯一写入方 = PetAliasRepository）。
        val searched = SearchCore.filterWithAlias(
            allBaseEntries,
            searchQuery,
            fieldsOf = { (form, _) -> listOf(form.petName, form.formName) },
            aliasFieldsOf = { (form, _) ->
                PetAliasRepository.aliasesFor(form.pokedexNo.toLong(), form.petName, form.formName)
            },
        )
        val filtered = searched.filter { (form, _) ->
            val matchesType = typeFilter == null ||
                form.primaryType == typeFilter ||
                form.secondaryType == typeFilter
            val matchesFeature = feature == FeatureFilter.Any || matchesFeature(form, feature)
            matchesType && matchesFeature
        }

        // 按查看模式生成条目：basic 单条目；withTraitBonus 有加成时按场景展开（如预警 1层/2层）
        val entries = filtered.flatMap { (form, baseSpeed) ->
            // 清印记标记（纯展示：注入全量命中方向，UI 按 markClearFilter 过滤显示）
            val markTypes = markClearByForm[form.id] ?: emptySet()
            if (!state.traitBonusMode) {
                listOf(
                    SpeedEntry(
                        petName = form.petName,
                        form = form,
                        speed = baseSpeed,
                        markClearTypes = markTypes,
                    ),
                )
            } else {
                val bonuses = TraitSpeedBonusPreview.getBonuses(form.traitName)
                if (bonuses.isEmpty()) {
                    // 无特性加成：仅展示基础速度（对齐 Flutter）
                    listOf(
                        SpeedEntry(
                            petName = form.petName,
                            form = form,
                            speed = baseSpeed,
                            baseSpeed = baseSpeed,
                            markClearTypes = markTypes,
                        ),
                    )
                } else {
                    // 有特性加成：每个加成场景生成一个条目
                    bonuses.map { bonus ->
                        val bonusSpeed = bonus.computeBonusSpeed(baseSpeed)
                        SpeedEntry(
                            petName = form.petName,
                            form = form,
                            speed = baseSpeed + bonusSpeed,
                            baseSpeed = baseSpeed,
                            traitBonusSpeed = bonusSpeed,
                            traitBonusDescription = bonus.description,
                            markClearTypes = markTypes,
                        )
                    }
                }
            }
        }

        // 排序：速度降序 → 图鉴号升序 → 形态 id 升序（对齐 Flutter _filterSortAndGroupSpeeds）
        val sorted = entries.sortedWith(
            compareByDescending<SpeedEntry> { it.speed }
                .thenBy { it.form.pokedexNo }
                .thenBy { it.form.id },
        )

        // 同速分组 + 全局排名（startRank 从 1 开始，供 UI 展示排名区间）
        val groups = mutableListOf<SpeedGroup>()
        var globalRank = 0
        var currentSpeed: Int? = null
        var current = mutableListOf<SpeedEntry>()
        for (entry in sorted) {
            globalRank++
            if (entry.speed != currentSpeed) {
                if (current.isNotEmpty()) {
                    groups.add(
                        SpeedGroup(
                            speed = currentSpeed!!,
                            entries = current.toList(),
                            startRank = globalRank - current.size,
                        ),
                    )
                }
                current = mutableListOf(entry)
                currentSpeed = entry.speed
            } else {
                current.add(entry)
            }
        }
        if (current.isNotEmpty()) {
            groups.add(
                SpeedGroup(
                    speed = currentSpeed!!,
                    entries = current.toList(),
                    startRank = globalRank - current.size + 1,
                ),
            )
        }

        return classify(groups)
    }

    /**
     * 5 区间动态分箱（移植 Flutter SpeedTierClassifier）：
     * 目标每区间 = ceil(总形态数/5)；同速分组不拆分；从高速开始填充，
     * 当前区间达标即切下一区间；最后一区间接收剩余。
     */
    private fun classify(groups: List<SpeedGroup>): List<SpeedTier> {
        val levels = SpeedTierLevel.entries
        if (groups.isEmpty()) {
            return levels.map { SpeedTier(level = it) }
        }
        val totalForms = groups.sumOf { it.entries.size }
        val targetPerTier = (totalForms + levels.size - 1) / levels.size

        val tierGroups = List(levels.size) { mutableListOf<SpeedGroup>() }
        var currentTier = 0
        var currentCount = 0

        for (group in groups) {
            if (currentCount >= targetPerTier &&
                currentTier < levels.size - 1 &&
                tierGroups[currentTier].isNotEmpty()
            ) {
                currentTier++
                currentCount = 0
            }
            tierGroups[currentTier].add(group)
            currentCount += group.entries.size
        }

        return tierGroups.mapIndexed { index, tierList ->
            SpeedTier(
                level = levels[index],
                groups = tierList,
                speedRange = SpeedTierRange(
                    min = tierList.lastOrNull()?.speed ?: 0,
                    max = tierList.firstOrNull()?.speed ?: 0,
                ),
                formCount = tierList.sumOf { it.entries.size },
            )
        }
    }

    companion object {
        private const val TAG = "LoyShowdown"

        /** 搜索防抖延迟（毫秒，对齐 Flutter 300ms）。 */
        private const val SEARCH_DEBOUNCE_MS = 300L

        /** 对比弹窗搜索候选上限（对齐 Web SpeedCompareDialog 传 8）。 */
        private const val COMPARE_SEARCH_LIMIT = 8
    }
}

// ═════════════════════════════════════════════════════════════════════
//  特性速度加成预览（引擎单点消费版，2026-09-28 收敛批）
//
//  数据源 = Rust `battle_core::abilities::trait_speed_preview`（经 UniFFI
//  `traitSpeedBonusPreview` 导出，JSON 契约与 wasm 同名同义）。本模块只保留
//  类型、算式与 JSON 解析，**不再持有任何数值表**——此前 Kotlin 静态表与引擎
//  漂移（缺「先知」），与 Web 2026-09-25 收敛前同款审计 P1 教训（L1-016/018：
//  规则数值唯一真相源 = 引擎）。FFI 失败/解析异常 → 空列表（按无加成展示）
//  + Log 有声降级一次（与 Web traitSpeedBonusPreview 口径一致）。
//  [TraitSpeedBonusPreview.querySource] 为 JVM 单测注入缝（单测无 native 库）。
// ═════════════════════════════════════════════════════════════════════

/** 特性速度加成类型（对齐引擎表 `kind` 字段：flat / multiplier）。 */
enum class TraitBonusType {
    /** 固定值加成（如 +50、+100）。 */
    FLAT,

    /** 百分比加成（如 +20%、+75%）。 */
    MULTIPLIER,
}

/** 特性速度加成预览条目（字段与引擎表条目一一对应）。 */
data class TraitSpeedBonus(
    val traitName: String,
    val type: TraitBonusType,
    val stacks: Int,
    val description: String,
    val flatValue: Int = 0,
    val multiplier: Double = 0.0,
) {
    /**
     * 根据基础速度计算加成后的速度增量。
     * - FLAT：`flatValue × stacks`
     * - MULTIPLIER：`(baseSpeed × multiplier × stacks).round()`
     */
    fun computeBonusSpeed(baseSpeed: Int): Int = when (type) {
        TraitBonusType.FLAT -> flatValue * stacks
        TraitBonusType.MULTIPLIER -> (baseSpeed * multiplier * stacks).roundToInt()
    }
}

/**
 * 特性速度加成预览查询（引擎 UniFFI 单点消费；不在表中的特性 = 无速度加成）。
 *
 * @property querySource 查询源注入缝：默认走 FFI；JVM 单测无 native 库，
 *   注入桩函数返回引擎表 JSON 样本即可（禁止在测试外覆写）。
 */
object TraitSpeedBonusPreview {

    /** 查询源注入缝：默认走 FFI；仅 JVM 单测覆写（单测无 native 库），业务代码禁止触碰。 */
    var querySource: (String) -> String = { name -> traitSpeedBonusPreview(name) }

    /** 有声降级只告警一次（对齐 Web traitSpeedBonusPreview 的 warned 口径）。 */
    private var degradedLogged = false

    /**
     * 根据特性名获取速度加成预览条目（每次查询走引擎，无本地缓存/本地表）。
     *
     * 返回空列表表示该特性无速度加成（在「含特性加成」模式下显示基础速度），
     * 或 FFI 失败/JSON 异常（此时已 Log 有声降级）。
     * 返回多个条目表示同一特性有多个场景（如预警 1层/2层）。
     *
     * 解析用 gson（非 org.json）：:app JVM 单测的 org.json 系 returnDefaultValues
     * 桩（构造即 no-op、length()=0），gson 为真实库可单测（惯例同 PetVersionAdjustmentsViewModel）。
     */
    fun getBonuses(traitName: String?): List<TraitSpeedBonus> {
        if (traitName.isNullOrEmpty()) return emptyList()
        return try {
            com.google.gson.JsonParser.parseString(querySource(traitName)).asJsonArray.map { el ->
                val e = el.asJsonObject
                TraitSpeedBonus(
                    traitName = e.get("trait_name").asString,
                    type = if (e.get("kind").asString == "multiplier") TraitBonusType.MULTIPLIER else TraitBonusType.FLAT,
                    stacks = e.get("stacks").asInt,
                    description = e.get("description").asString,
                    flatValue = e.get("flat_value")?.asInt ?: 0,
                    multiplier = e.get("multiplier")?.asDouble ?: 0.0,
                )
            }
        } catch (e: Exception) {
            if (!degradedLogged) {
                degradedLogged = true
                android.util.Log.w("SpeedRanking", "特性速度加成 FFI 查询失败，按无加成展示（有声降级，对齐 Web）", e)
            }
            emptyList()
        }
    }
}
