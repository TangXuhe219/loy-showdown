package com.loyshowdown.feature.battleui

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.repository.SocialRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 广场阵容选择器 ViewModel（ADR-064 AD-2；战斗助手「从广场导入」数据源）。
 *
 * 职责**刻意收窄**为「按关键词/排序取一页广场列表 + 滚动加载更多」，与 feature:team
 * 的 `PlazaLineupViewModel`（标签/赛季/模板/点赞/关联阵容）互不复用——两者跨 Gradle
 * 模块边界（feature:battle-ui ↔ feature:team），抽出共享层需上提至 core，收益不抵
 * 耦合成本；本类不复制其业务语义（无标签/赛季/模板），仅共享同一 Repository 取数入口
 * （L1-013 网络 IO 收敛 Repository，无双实现分叉）。
 *
 * 交互对齐 Web `PlazaLineupPickerDialog`：搜索（300ms 防抖）+ 最新/热门排序 + 分页加载。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-013（取数收敛 Repository）、L2-017（suspend + IO）
 */
@HiltViewModel
class PlazaLineupPickerViewModel @Inject constructor(
    private val socialRepository: SocialRepository,
) : ViewModel() {

    data class UiState(
        val isLoading: Boolean = true,
        val lineups: List<SharedLineup> = emptyList(),
        val keyword: String = "",
        /** 排序：latest=最新 / popular=热门（对齐 Web Picker 两档，无「常见」）。 */
        val sortBy: String = SORT_LATEST,
        val error: String? = null,
        val hasMore: Boolean = false,
        val isLoadingMore: Boolean = false,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    private var searchJob: Job? = null
    private var page = 1

    init {
        load()
    }

    /** 首载/搜索/排序变更入口，恒取第 1 页。 */
    fun load() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            try {
                val list = fetchPage(1, _uiState.value.keyword)
                page = 1
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    lineups = list,
                    hasMore = list.size >= PAGE_SIZE,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaPickerVM] 拉取失败: $e")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    lineups = emptyList(),
                    error = e.message,
                    hasMore = false,
                )
            }
        }
    }

    /** 搜索词变更（300ms 防抖，对齐 Web SEARCH_DEBOUNCE_MS）。 */
    fun setKeyword(value: String) {
        _uiState.value = _uiState.value.copy(keyword = value)
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            delay(SEARCH_DEBOUNCE_MS)
            load()
        }
    }

    /** 排序切换（最新/热门），立即重载。 */
    fun setSortBy(sortBy: String) {
        if (_uiState.value.sortBy == sortBy) return
        _uiState.value = _uiState.value.copy(sortBy = sortBy)
        load()
    }

    /**
     * 加载更多（滚动近底触发；双闸防重 + id 去重，同 PlazaLineupViewModel 口径）。
     * 失败保留已载列表不阻断滚动。
     */
    fun loadMore() {
        val state = _uiState.value
        if (!state.hasMore || state.isLoadingMore || state.isLoading) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoadingMore = true)
            try {
                val more = fetchPage(page + 1, state.keyword)
                val merged = (_uiState.value.lineups + more).distinctBy { it.id }
                page += 1
                _uiState.value = _uiState.value.copy(
                    lineups = merged,
                    hasMore = more.size >= PAGE_SIZE,
                    isLoadingMore = false,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaPickerVM] 加载更多失败: $e")
                _uiState.value = _uiState.value.copy(isLoadingMore = false)
            }
        }
    }

    private suspend fun fetchPage(pageNo: Int, keyword: String): List<SharedLineup> =
        socialRepository.listLineups(
            sortBy = _uiState.value.sortBy,
            tag = null,
            keyword = keyword.trim().ifEmpty { null },
            page = pageNo,
            pageSize = PAGE_SIZE,
            token = null, // 匿名可浏览（公开段端点），登录态不由本选择器承担
        )

    companion object {
        const val SORT_LATEST = "latest"
        const val SORT_POPULAR = "popular"

        /** 页大小（对齐 Web Picker PAGE_SIZE=20）。 */
        const val PAGE_SIZE = 20

        /** 搜索防抖（对齐 Web SEARCH_DEBOUNCE_MS）。 */
        const val SEARCH_DEBOUNCE_MS = 300L
    }
}
