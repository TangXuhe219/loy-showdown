package com.loyshowdown.feature.social.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.repository.ArticleRepository
import com.loyshowdown.core.data.repository.AuthRepository
import com.google.gson.JsonObject
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 文章专区 ViewModel —— 文章列表 + 分类/标签/搜索筛选（对齐 Flutter articleZoneFilterProvider）。
 *
 * 实际实现效果（2026-08-23 对齐服务端契约）：
 * - 筛选状态：分类（0=全部/1=攻略/2=专栏）+ 标签 + 关键词 + 排序（latest/popular）
 * - GET /social/articles 传 sort_by/category/tag/keyword/author/page/page_size
 * - 热门标签仅在无分类筛选时展示（与分类筛选互斥，对齐 Flutter _FilterSection）
 * - [loadArticles] 支持下拉刷新复用（isRefreshing 与首载 isLoading 分离）
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class ArticleZoneViewModel @Inject constructor(
    private val articleRepository: ArticleRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {

    /** 默认热门标签（对齐 Flutter kArticleDefaultTags）。 */
    companion object {
        val kArticleDefaultTags: List<String> = listOf("新手", "PVP", "PVE", "攻略", "杂谈")
    }

    data class UiState(
        val isLoading: Boolean = true,
        val isRefreshing: Boolean = false,
        val articles: List<JsonObject> = emptyList(),
        val searchQuery: String = "",
        val selectedCategory: Int = 0,
        val selectedTag: String? = null,
        val sortBy: String = "latest",
        val error: String? = null,
    ) {
        /** 是否有活跃筛选（搜索词/分类/标签任一非默认），空态双动作判断用。 */
        val hasActiveFilter: Boolean
            get() = searchQuery.isNotBlank() || selectedCategory != 0 || selectedTag != null
    }

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init { loadArticles() }

    /** 加载文章列表（下拉刷新时 [asRefresh] 为 true，保留旧数据）。 */
    fun loadArticles(asRefresh: Boolean = false) {
        val state = _uiState.value
        viewModelScope.launch {
            _uiState.value = if (asRefresh) state.copy(isRefreshing = true, error = null)
            else state.copy(isLoading = true, error = null)
            try {
                val category = when (state.selectedCategory) {
                    1 -> "guide"
                    2 -> "column"
                    3 -> "mechanics"
                    else -> null
                }
                val keyword = state.searchQuery.takeIf { it.isNotBlank() }
                val response = articleRepository.getArticles(
                    category = category,
                    tag = state.selectedTag,
                    keyword = keyword,
                    sortBy = state.sortBy,
                    token = authRepository.getAccessTokenValue(),
                )
                val articlesList = response.getAsJsonArrayOrNull("articles")
                    ?.mapNotNull { if (it.isJsonObject) it.asJsonObject else null }
                    .orEmpty()
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    isRefreshing = false,
                    articles = articlesList,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ArticleZoneVM] 加载失败: $e")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    isRefreshing = false,
                    error = e.message,
                )
            }
        }
    }

    /** 更新搜索关键词并刷新。 */
    fun setSearch(query: String) {
        _uiState.value = _uiState.value.copy(searchQuery = query)
        loadArticles()
    }

    /** 切换分类（0=全部/1=攻略/2=专栏），切换分类时清空标签（与热门标签互斥展示，对齐 Flutter）。 */
    fun setCategory(index: Int) {
        _uiState.value = _uiState.value.copy(selectedCategory = index, selectedTag = null)
        loadArticles()
    }

    /** 切换标签筛选（点击同一标签再次点击取消）。 */
    fun setTag(tag: String?) {
        _uiState.value = _uiState.value.copy(selectedTag = tag)
        loadArticles()
    }

    /** 清除全部筛选（搜索+分类+标签），对齐 Flutter 空态「清除筛选」动作。 */
    fun clearFilters() {
        _uiState.value = _uiState.value.copy(
            searchQuery = "",
            selectedCategory = 0,
            selectedTag = null,
        )
        loadArticles()
    }

    private fun JsonObject.getAsJsonArrayOrNull(key: String): com.google.gson.JsonArray? =
        if (has(key) && get(key).isJsonArray) getAsJsonArray(key) else null
}
