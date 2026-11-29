package com.loyshowdown.feature.tools.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.constants.PetTypeNames
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.SkillEffect
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.TermGlossary
import com.loyshowdown.core.data.repository.AliasSubmitResult
import com.loyshowdown.core.data.repository.PetAliasRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.search.SearchCore
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 工具 Hub ViewModel — 全库搜索（精灵 / 技能 / 术语 / 特性跨表，对齐 Flutter query_hub_page）。
 *
 * 数据流：
 * - 输入搜索词 → 四个分区各自经统一搜索核心 [SearchCore.rank] 打分排序
 *   （归一化 + 拼音 + 多关键词 AND 先行、AND 空且多词回退 OR；对齐 Web performGlobalSearch）
 * - 结果按「精灵 / 技能 / 术语 / 特性」分区展示，空搜索词显示入口卡片列表
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow、非阻塞协程）
 */
@HiltViewModel
class ToolsHubViewModel @Inject constructor(
    private val petRepository: PetRepository,
    // ADR-129 扩展批（2026-10-17）：工具页搜索接入「别名兜底 + 建议 + 指认」（与图鉴页同口径）
    private val petAliasRepository: PetAliasRepository,
) : ViewModel() {

    /** 特性搜索结果（对齐 Flutter TraitSearchResult：traitName + description + 代表精灵）。 */
    data class TraitSearchHit(
        val traitName: String,
        val traitDescription: String,
        /** 拥有此特性的代表精灵（进化阶段最高者），点击跳精灵详情。 */
        val pet: PetForm,
        /** 携带者（非首领形态，按精灵名去重；UI 叠头像用，最多展示 3 + `+N`，ADR-382）。 */
        val owners: List<PetForm> = emptyList(),
    )

    /** 搜索结果分区（对齐 Flutter SearchResults：精灵 / 特性 / 技能；术语为 Android 图鉴补充）。 */
    data class SearchResults(
        val pets: List<PetForm> = emptyList(),
        val skills: List<Skill> = emptyList(),
        val terms: List<TermGlossary> = emptyList(),
        val traits: List<TraitSearchHit> = emptyList(),
    ) {
        val isEmpty: Boolean
            get() = pets.isEmpty() && skills.isEmpty() && terms.isEmpty() && traits.isEmpty()
    }

    /** UI 状态。 */
    data class UiState(
        /** 输入框当前文本（打字中，未提交不触发搜索）。 */
        val queryInput: String = "",
        /**
         * 已提交的搜索条件词（ADR-382 显式加条件：每条来自一次「搜索 / 添加条件」；
         * 默认严格交集，空列表 = 显示入口卡片列表）。
         */
        val terms: List<String> = emptyList(),
        /** 并集放宽（仅空结果时由用户显式开启；增删条件即回到交集，ADR-382）。 */
        val loose: Boolean = false,
        val isSearching: Boolean = false,
        val results: SearchResults = SearchResults(),
        val error: String? = null,
        /**
         * 「你是不是要找」建议（ADR-129 D4；仅**精灵分区零命中**时非空）。
         * 候选 = 家族名 + 全部形态名，本地近似打分（[SearchCore.suggestNames]）。
         */
        val aliasSuggestions: List<String> = emptyList(),
        /** 指认提交结果（一次性事件；UI 消费后经 [consumeAliasSubmitResult] 清空）。 */
        val aliasSubmitResult: AliasSubmitResult? = null,
        /**
         * 全量形态（指认选靶弹层 `PetSelectSheet` 的候选；随搜索一并填充，
         * 与图鉴页 `PetListViewModel.UiState.allPets` 同义）。
         */
        val allPets: List<PetForm> = emptyList(),
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        // ADR-382：从详情页返回时一次性还原条件词（滚动位由 UI 首帧还原）
        ToolsSearchReturnState.peek()?.let { snap ->
            if (snap.terms.isNotEmpty()) {
                _uiState.value = _uiState.value.copy(terms = snap.terms, loose = snap.loose)
                submitSearch()
            }
        }
        observeAliasRevision()
    }

    /**
     * 订阅别名索引变更（ADR-129 扩展批）：本人指认即时生效 / 他人晋升 / 启动拉取完成后，
     * 若当前有已提交查询则按最新别名索引重跑（含兜底与建议重算）。
     * 注：StateFlow 订阅时立即发射当前值 → 首值落空查询（`searchQuery` 空）时为空操作。
     */
    private fun observeAliasRevision() {
        viewModelScope.launch {
            petAliasRepository.revision.collect {
                if (_uiState.value.terms.isNotEmpty()) submitSearch()
            }
        }
    }

    /**
     * 搜索词输入（打字中，不触发搜索）。
     *
     * 2026-08-31 对齐检查表 U2：对齐 Flutter 2026-07-26 起的「回车/搜索键提交」语义——
     * 输入过程不查询，仅更新文本；输入清空时同时清空已提交查询与结果，回到入口卡视图。
     */
    fun onQueryInput(query: String) {
        _uiState.value = _uiState.value.copy(queryInput = query)
    }

    /** 回车/搜索键提交 = 添加一条条件（首条即「搜索」，之后为「添加条件」）。 */
    fun onSearchSubmit() {
        addTerm()
    }

    /** 添加当前输入为条件：去重、清空输入、回到交集、立即重算（ADR-382）。 */
    fun addTerm() {
        val raw = _uiState.value.queryInput.trim()
        if (raw.isEmpty()) return
        // 兼容旧习惯：一次输入可含分隔符，按词拆成多条条件（ADR-382）
        val parts = SearchCore.parseKeywords(raw)
        if (parts.isEmpty()) return
        val terms = _uiState.value.terms
        val next = terms + parts.filter { part -> !terms.contains(part) }
        _uiState.value = _uiState.value.copy(terms = next, queryInput = "", loose = false)
        submitSearch()
    }

    /** 移除一条条件（逐条 ×）；移除最后一条即回到入口卡片视图。 */
    fun removeTerm(index: Int) {
        val terms = _uiState.value.terms
        if (index !in terms.indices) return
        val next = terms.filterIndexed { i, _ -> i != index }
        _uiState.value = _uiState.value.copy(terms = next, loose = false)
        if (next.isEmpty()) {
            _uiState.value = _uiState.value.copy(isSearching = false, results = SearchResults(), error = null)
        } else {
            submitSearch()
        }
    }

    /** 清除全部条件（含并集放宽）。 */
    fun clearConditions() {
        _uiState.value = _uiState.value.copy(
            terms = emptyList(),
            queryInput = "",
            loose = false,
            isSearching = false,
            results = SearchResults(),
            error = null,
        )
    }

    /** 空结果时显式放宽为并集（任一命中）；增删条件自动回到交集。 */
    fun setLoose(loose: Boolean) {
        if (_uiState.value.loose == loose) return
        _uiState.value = _uiState.value.copy(loose = loose)
        if (_uiState.value.terms.isNotEmpty()) submitSearch()
    }

    /** 外部带入初始查询词（ShowdownHub 全局搜索跳转 tools_search?initialQuery=…）：作为第一条条件。 */
    fun onInitialQuery(query: String) {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return
        _uiState.value = _uiState.value.copy(terms = listOf(trimmed), queryInput = "", loose = false)
        submitSearch()
    }

    /** 错误态「重试」：按当前条件词重新搜索。 */
    fun onRetry() {
        if (_uiState.value.terms.isNotEmpty()) submitSearch()
    }

    /** 执行跨表搜索（精灵 / 技能 / 术语 / 特性）。 */
    private fun submitSearch() {
        val terms = _uiState.value.terms
        if (terms.isEmpty()) return
        val loose = _uiState.value.loose
        _uiState.value = _uiState.value.copy(isSearching = true, error = null)
        viewModelScope.launch {
            try {
                // 2026-08-31（竞态修复）：冷启动直接搜索时 petCache 尚未填充 → 静默空结果；
                // 先初始化种子库（幂等：已初始化立即返回，有 initMutex 双重检查）。
                petRepository.initialize()
                val mode = if (loose) SearchCore.KeywordMode.OR else SearchCore.KeywordMode.AND
                // ADR-382：显式条件词 = 严格交集（loose 时才并集），不再 AUTO 回退 OR。
                val allPets = petRepository.getAllPets()
                var pets = SearchCore.rankByTerms(allPets, terms, mode) { pet ->
                    // ADR-430：属性字段 = 英文键 + 中文名/「X系」别名（与 Web 同口径；
                    // 此前只搜精灵名/形态名，中文属性名「水」在精灵分区零命中）
                    listOf(pet.petName to 0, pet.formName to 1) +
                        typeSearchFields(pet.primaryType) +
                        typeSearchFields(pet.secondaryType)
                }.map { it.item }
                // ADR-129 别名兜底 · 两轮制：精灵分区主字段零命中且任一条件词 ≥2 字时才参与
                if (pets.isEmpty() &&
                    terms.any { SearchCore.normalizeText(it).length >= SearchCore.ALIAS_MIN_QUERY_CHARS }
                ) {
                    pets = SearchCore.rankByTerms(allPets, terms, mode) { pet ->
                        petAliasRepository
                            .aliasesFor(pet.pokedexNo.toLong(), pet.petName, pet.formName)
                            .map { alias -> alias to 0 }
                    }.map { it.item }
                }
                // 技能：名称 0 / 描述 1；同名同描述去重（ADR-382，skills.json 有 30 组同名）
                val skillsRaw = SearchCore.rankByTerms(petRepository.getAllSkills(), terms, mode) {
                    listOf(it.name to 0, it.description to 1)
                }.map { it.item }
                val seenSkills = HashSet<String>()
                val skills = skillsRaw.filter { seenSkills.add(it.name + "|" + (it.description ?: "")) }
                // 术语：名称 0 / 定义 1 / 别名 2
                val termHits = SearchCore.rankByTerms(petRepository.getAllTerms(), terms, mode) {
                    listOf(it.term to 0, it.definition to 1) + it.alias.map { alias -> alias to 2 }
                }.map { it.item }
                // 特性：名称 0 / 描述 1；同名去重 + 携带者列表（按精灵名去重，ADR-382 叠头像用）
                val traitBestByName = LinkedHashMap<String, PetForm>()
                val traitOwnersByName = LinkedHashMap<String, MutableList<PetForm>>()
                for (pet in allPets) {
                    if (pet.isLeaderForm) continue
                    val traitName = pet.traitName ?: continue
                    val current = traitBestByName[traitName]
                    if (current == null || pet.evolutionStage > current.evolutionStage) {
                        traitBestByName[traitName] = pet
                    }
                    val owners = traitOwnersByName.getOrPut(traitName) { mutableListOf() }
                    if (owners.none { it.petName == pet.petName }) owners.add(pet)
                }
                val traitCandidates = traitBestByName.map { (traitName, pet) ->
                    TraitSearchHit(
                        traitName = traitName,
                        traitDescription = petRepository.traitDescriptionCached(traitName),
                        pet = pet,
                        owners = traitOwnersByName[traitName].orEmpty(),
                    )
                }
                val traitHits = SearchCore.rankByTerms(traitCandidates, terms, mode) {
                    listOf(it.traitName to 0, it.traitDescription to 1)
                }.map { it.item }
                // ADR-129 D4/D5：精灵分区零命中 → 本地近似建议 + 上报未命中（会话内去重）
                val lastTerm = terms.last()
                val suggestions = if (pets.isEmpty()) {
                    SearchCore.suggestNames(
                        allPets.flatMap { listOf(it.petName, it.formName) }.filter { n -> n.isNotEmpty() },
                        lastTerm,
                    )
                } else {
                    emptyList()
                }
                if (pets.isEmpty()) petAliasRepository.reportMiss(lastTerm)
                _uiState.value = _uiState.value.copy(
                    isSearching = false,
                    aliasSuggestions = suggestions,
                    allPets = allPets,
                    results = SearchResults(
                        pets = pets.take(12),
                        skills = skills.take(12),
                        terms = termHits.take(12),
                        traits = traitHits.take(12),
                    ),
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isSearching = false,
                    error = e.message ?: "搜索失败",
                )
            }
        }
    }

    // ───────────────────────── ADR-129 扩展批：建议 / 指认（工具页） ─────────────────────────

    /**
     * 采纳「你是不是要找」建议（ADR-129 D4）：把搜索词换成建议名并立即重搜
     * （与图鉴页 `onAliasSuggestionPicked` 同名同义）。
     */
    fun onAliasSuggestionPicked(name: String) {
        if (name.isBlank()) return
        val terms = _uiState.value.terms
        val next = if (terms.isEmpty()) listOf(name) else terms.dropLast(1) + name
        _uiState.value = _uiState.value.copy(terms = next, queryInput = "", loose = false)
        submitSearch()
    }

    /**
     * 提交一条指认（ADR-129 D5）：`alias` = 当前已提交搜索词，`petName`/`formName` =
     * 用户在既有全图鉴选择器（`PetSelectSheet`）里选中的形态。结果经 [UiState.aliasSubmitResult]
     * 一次性事件交给 UI（Snackbar 文案与 Web `pet_list_alias_*` 同源）。
     * 成功后仓库本地索引即时并库 → [observeAliasRevision] 触发本次搜索立刻命中。
     */
    fun submitAlias(petName: String, formName: String?) {
        val alias = _uiState.value.terms.lastOrNull()?.trim().orEmpty()
        if (alias.isEmpty() || petName.isEmpty()) return
        viewModelScope.launch {
            val result = petAliasRepository.submit(alias, petName, formName)
            _uiState.value = _uiState.value.copy(aliasSubmitResult = result)
        }
    }

    /** 技能详情浮窗结构化效果加载（工具页技能卡 → SkillDetailOverlay，ADR-382）。 */
    suspend fun fetchSkillEffects(skillUid: String): List<SkillEffect> = petRepository.skillEffects(skillUid)

    /** UI 消费完指认结果事件后清空（避免重组重复弹 Snackbar）。 */
    fun consumeAliasSubmitResult() {
        if (_uiState.value.aliasSubmitResult != null) {
            _uiState.value = _uiState.value.copy(aliasSubmitResult = null)
        }
    }

    /**
     * 属性搜索字段（ADR-430）：英文键 + 中文名 + 「X系」别名，同优先级 1。
     * 空属性（无副属性）返回空列表；中文名缺失时退化为仅英文键。
     */
    private fun typeSearchFields(type: String?): List<Pair<String?, Int>> {
        if (type.isNullOrBlank()) return emptyList()
        return listOf<Pair<String?, Int>>(type to 1) +
            PetTypeNames.searchAliases(type).map { alias -> alias to 1 }
    }
}
