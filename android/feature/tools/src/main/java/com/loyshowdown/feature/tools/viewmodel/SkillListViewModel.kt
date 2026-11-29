package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.annotation.StringRes
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillScore
import com.loyshowdown.core.data.repository.PetDimensionScoresRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.search.SearchCore
import com.loyshowdown.feature.tools.R
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 技能图鉴 ViewModel（对齐 Flutter skill_list_page 基础版）。
 *
 * 实际实现效果：
 * - 全量真实技能（种子库 558 条，源库仅含 is_real_skill=1 数据，无需过滤）
 * - 多关键词搜索（统一口径 [SearchCore]：归一化 + 拼音，先 AND、全空回退 OR 按命中数降序，
 *   命中面 = 技能名 + 描述；与 Web SkillListPage 同源，ADR-121）+ 属性筛选 + 分类筛选（物理/魔法/变化）
 * - 排序：名称 / 威力 / 能耗 / 分支分（应对失败/成功、明/暗）× 升降序二态切换
 * - 分支双分直接展示在列表行（2026-10-25 用户拍板）
 *
 * ✅ 符合 L1-003（UI 零业务，筛选排序在 ViewModel）、L2-007（StateFlow 单向）
 */
@HiltViewModel
class SkillListViewModel @Inject constructor(
    private val petRepository: PetRepository,
    private val dimensionScoresRepository: PetDimensionScoresRepository,
) : ViewModel() {

    /** 排序模式（defaultAscending：换模式时的默认方向；分数从高到低）。 */
    enum class SortMode(@StringRes val labelRes: Int, val defaultAscending: Boolean = true) {
        NAME(R.string.skill_sort_name),
        POWER(R.string.skill_sort_power, false),
        COST(R.string.skill_sort_cost, false),
        SCORE(R.string.skill_sort_score, false),
        TEMPLATE_RATIO(R.string.skill_sort_template_ratio, false),
        COUNTER_FAIL(R.string.skill_sort_counter_fail, false),
        COUNTER_SUCCESS(R.string.skill_sort_counter_success, false),
        LIGHT(R.string.skill_sort_light, false),
        DARK(R.string.skill_sort_dark, false),
    }

    /** UI 状态。 */
    data class UiState(
        val isLoading: Boolean = true,
        val skills: List<Skill> = emptyList(),
        val totalCount: Int = 0,
    /** 输入框草稿（ADR-382：打字不触发过滤，回车/按钮加入条件） */
    val searchQuery: String = "",
    /** 已添加的搜索条件词（默认严格交集；空 = 不限） */
    val terms: List<String> = emptyList(),
    /** 并集放宽（仅空结果时显式开启；增删条件回到交集） */
    val loose: Boolean = false,
        val typeFilter: String? = null,
        val categoryFilter: String? = null,
        val sortMode: SortMode = SortMode.NAME,
        val ascending: Boolean = true,
        /** 全技能评分（含分支双分；产物未加载 = 空，列表不显示角标、分支排序垫底）。 */
        val skillScores: Map<Long, SkillScore> = emptyMap(),
        val error: String? = null,
        /** 呈现方式：图标卡 / 详细列表（2026-11-05 新增；会话内保留，重启回默认「详细」）。 */
        val viewMode: SkillViewMode = SkillViewMode.Detail,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    companion object {
        /** 搜索防抖间隔（毫秒）：连续输入时合并为一次过滤（对齐 SpeedRankingViewModel）。 */
        private const val SEARCH_DEBOUNCE_MS = 300L
    }

    /** 全量技能缓存（筛选时复用，避免重复查询）。 */
    private var allSkills: List<Skill> = emptyList()

    /** 搜索防抖任务（300ms，对齐 SpeedRankingViewModel：连续输入仅触发最后一次过滤）。 */
    private var searchJob: Job? = null

    /** 筛选/排序任务守卫（Dispatchers.Default 执行，写入前校验身份防乱序）。 */
    private var filterJob: Job? = null

    init {
        Log.i("LoyShowdown", "[SkillListViewModel.init] 开始加载技能列表")
        viewModelScope.launch {
            try {
                petRepository.initialize()
                allSkills = petRepository.getAllSkills()
                val scores = runCatching { dimensionScoresRepository.loadSkillScores() }
                    .getOrElse { emptyMap() }
                Log.i("LoyShowdown", "[SkillListViewModel.init] 加载完成: count=${allSkills.size}, scores=${scores.size}")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    totalCount = allSkills.size,
                    skillScores = scores,
                )
                applyFilters()
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[SkillListViewModel.init] 加载异常: $e")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = e.message,
                )
            }
        }
    }

    fun setSearch(query: String) {
        // ADR-382：输入即草稿，不触发过滤；回车/「添加」把词加入条件
        _uiState.value = _uiState.value.copy(searchQuery = query)
    }

    /** 添加当前输入为条件（多词按分隔符拆分；ADR-382）。 */
    fun addTerm() {
        val raw = _uiState.value.searchQuery.trim()
        if (raw.isEmpty()) return
        val parts = SearchCore.parseKeywords(raw)
        if (parts.isEmpty()) return
        val prev = _uiState.value.terms
        val next = prev + parts.filter { part -> !prev.contains(part) }
        Log.i("LoyShowdown", "[SkillListViewModel.addTerm] terms=$next")
        _uiState.value = _uiState.value.copy(terms = next, searchQuery = "", loose = false)
        applyFilters()
    }

    /** 移除一条条件（逐条 ×）；移除最后一条回到不限。 */
    fun removeTerm(index: Int) {
        val terms = _uiState.value.terms
        if (index !in terms.indices) return
        _uiState.value = _uiState.value.copy(terms = terms.filterIndexed { i, _ -> i != index }, loose = false)
        applyFilters()
    }

    /** 清除全部条件（搜索词 + 属性/分类 + 并集放宽）。 */
    fun clearConditions() {
        _uiState.value = _uiState.value.copy(
            terms = emptyList(),
            searchQuery = "",
            typeFilter = null,
            categoryFilter = null,
            loose = false,
        )
        applyFilters()
    }

    /** 空结果时显式放宽为并集。 */
    fun setLoose(loose: Boolean) {
        if (_uiState.value.loose == loose) return
        _uiState.value = _uiState.value.copy(loose = loose)
        applyFilters()
    }

    /**
     * 全清筛选（对齐 Flutter _clearAll，2026-08-22 复刻筛选栏「清除筛选」按钮）：
     * 清空搜索、重置属性/类型筛选、排序回默认升序，恢复全量列表。
     */
    fun clearAllFilters() {
        Log.d("LoyShowdown", "[SkillListViewModel.clearAllFilters] 全清筛选")
        _uiState.value = _uiState.value.copy(
            searchQuery = "",
            terms = emptyList(),
            loose = false,
            typeFilter = null,
            categoryFilter = null,
            sortMode = SortMode.NAME,
            ascending = true,
        )
        applyFilters()
    }

    /**
     * 切换呈现方式（图标卡 / 详细）。
     * 只影响渲染形态，不改变筛选与排序结果。
     */
    fun onViewModeChanged(mode: SkillViewMode) {
        if (_uiState.value.viewMode == mode) return
        _uiState.value = _uiState.value.copy(viewMode = mode)
    }

    fun setTypeFilter(type: String?) {
        _uiState.value = _uiState.value.copy(typeFilter = type)
        applyFilters()
    }

    fun setCategoryFilter(category: String?) {
        Log.d("LoyShowdown", "[SkillListViewModel.setCategoryFilter] 分类筛选变化: category=$category")
        _uiState.value = _uiState.value.copy(
            categoryFilter = if (_uiState.value.categoryFilter == category) null else category,
        )
        applyFilters()
    }

    /** 重新加载数据（错误态重试时调用）。 */
    fun refresh() {
        Log.i("LoyShowdown", "[SkillListViewModel.refresh] 开始重新加载")
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            try {
                petRepository.initialize()
                allSkills = petRepository.getAllSkills()
                val scores = runCatching { dimensionScoresRepository.loadSkillScores() }
                    .getOrElse { emptyMap() }
                Log.i("LoyShowdown", "[SkillListViewModel.refresh] 重新加载完成: count=${allSkills.size}")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    totalCount = allSkills.size,
                    skillScores = scores,
                )
                applyFilters()
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[SkillListViewModel.refresh] 重新加载异常: $e")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = e.message,
                )
            }
        }
    }

    /** 切换排序：同模式再点 → 反转方向；换模式 → 该模式默认方向（分数默认降序）。 */
    fun toggleSort(mode: SortMode) {
        val state = _uiState.value
        Log.d("LoyShowdown", "[SkillListViewModel.toggleSort] 排序变化: mode=${mode.name}")
        _uiState.value = if (state.sortMode == mode) {
            state.copy(ascending = !state.ascending)
        } else {
            state.copy(sortMode = mode, ascending = mode.defaultAscending)
        }
        applyFilters()
    }

    /** 搜索 + 筛选 + 排序（在 Dispatchers.Default 执行，避免主线程全量过滤排序掉帧；写入前 Job 身份校验防乱序）。
     *  搜索走统一搜索核心 [SearchCore.filter]（归一化 + 拼音 + 多关键词 AND 先行、全空回退 OR），对齐 Web SkillListPage。 */
    private fun applyFilters() {
        filterJob?.cancel()
        val state = _uiState.value
        filterJob = viewModelScope.launch(Dispatchers.Default) {
            // 属性/分类筛选先行（与 Web 同序：先硬筛选再多词搜索，两者为合取、顺序不影响结果集）
            var result = allSkills.filter { skill ->
                val matchesType = state.typeFilter == null || skill.type == state.typeFilter
                val matchesCategory = state.categoryFilter == null || skill.category == state.categoryFilter
                matchesType && matchesCategory
            }

            // ADR-382：显式条件词——默认严格交集（loose 时并集），字段=技能名/技能描述
            if (state.terms.isNotEmpty()) {
                val mode = if (state.loose) SearchCore.KeywordMode.OR else SearchCore.KeywordMode.AND
                result = SearchCore.rankByTerms(result, state.terms, mode) {
                    listOf(it.name to 0, it.description to 1)
                }.map { it.item }
            }

            val comparator: Comparator<Skill> = when (state.sortMode) {
                SortMode.NAME -> compareBy { it.name }
                SortMode.POWER -> compareByDescending<Skill> { it.power }.thenBy { it.name }
                SortMode.COST -> compareByDescending<Skill> { it.cost }.thenBy { it.name }
                SortMode.SCORE,
                SortMode.TEMPLATE_RATIO,
                SortMode.COUNTER_FAIL,
                SortMode.COUNTER_SUCCESS,
                SortMode.LIGHT,
                SortMode.DARK -> compareBy { it.name }
            }

            result = when (state.sortMode) {
                // 名称：升序 A→Z / 降序 Z→A
                SortMode.NAME -> if (state.ascending) {
                    result.sortedBy { it.name }
                } else {
                    result.sortedByDescending { it.name }
                }
                // 威力 / 能耗：升序 = 小→大，降序 = 大→小（次级按名称稳定排序）
                SortMode.POWER -> if (state.ascending) {
                    result.sortedWith(compareBy<Skill> { it.power }.thenBy { it.name })
                } else {
                    result.sortedWith(comparator)
                }
                SortMode.COST -> if (state.ascending) {
                    result.sortedWith(compareBy<Skill> { it.cost }.thenBy { it.name })
                } else {
                    result.sortedWith(comparator)
                }
                // 分数（2026-10-25）：评分/合模比/分支分统一，无数据恒排最后。
                SortMode.SCORE,
                SortMode.TEMPLATE_RATIO,
                SortMode.COUNTER_FAIL,
                SortMode.COUNTER_SUCCESS,
                SortMode.LIGHT,
                SortMode.DARK -> {
                    val selector: (SkillScore) -> Double? = when (state.sortMode) {
                        SortMode.SCORE -> { s -> s.score.toDouble() }
                        SortMode.TEMPLATE_RATIO -> { s -> s.templateRatio }
                        SortMode.COUNTER_FAIL -> { s -> s.variants.counterFail?.score?.toDouble() }
                        SortMode.COUNTER_SUCCESS -> { s -> s.variants.counterSuccess?.score?.toDouble() }
                        SortMode.LIGHT -> { s -> s.variants.light?.score?.toDouble() }
                        else -> { s -> s.variants.dark?.score?.toDouble() }
                    }
                    val dir = if (state.ascending) 1 else -1
                    result.sortedWith(Comparator { a, b ->
                        val va = state.skillScores[a.id.toLong()]?.let(selector)
                        val vb = state.skillScores[b.id.toLong()]?.let(selector)
                        when {
                            va == null && vb == null -> a.name.compareTo(b.name)
                            va == null -> 1
                            vb == null -> -1
                            else -> ((va - vb) * dir).let { if (it < 0) -1 else if (it > 0) 1 else 0 }
                        }
                    })
                }
            }

            // 仅最新一轮任务可写入（旧任务被取消后丢弃结果，防止旧结果覆盖新筛选）。
            if (coroutineContext[Job] == filterJob) {
                _uiState.value = state.copy(skills = result)
            }
        }
    }
}