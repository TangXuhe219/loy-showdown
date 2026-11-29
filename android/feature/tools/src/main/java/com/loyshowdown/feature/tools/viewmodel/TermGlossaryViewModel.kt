package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.TermGlossary
import com.loyshowdown.core.data.model.TermMarkupText
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.search.SearchCore
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 术语表 ViewModel — 管理效果名词列表的加载、搜索和 Tab 筛选。
 *
 * 数据流：
 * - 初始化时从 PetRepository 加载全部术语
 * - 搜索/筛选时重新查询并更新 UiState
 * - 通过 StateFlow 暴露给 UI 层（Compose 页面）
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow、非阻塞协程）
 */
@HiltViewModel
class TermGlossaryViewModel @Inject constructor(
    private val petRepository: PetRepository,
) : ViewModel() {

    /** UI 状态：加载中、术语列表、搜索关键词、选中 Tab、错误信息 */
    data class UiState(
        val isLoading: Boolean = true,
        val allTerms: List<TermGlossary> = emptyList(),
        val searchQuery: String = "",
        val selectedTab: Int = 0,
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        Log.i("LoyShowdown", "[TermGlossaryViewModel.init] 开始加载术语列表")
        loadTerms()
    }

    /** 加载全部术语列表 */
    fun loadTerms() {
        Log.d("LoyShowdown", "[TermGlossaryViewModel.loadTerms] 开始加载")
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            try {
                petRepository.initialize()
                val terms = petRepository.getAllTerms()
                Log.i("LoyShowdown", "[TermGlossaryViewModel.loadTerms] 加载完成: count=${terms.size}")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    allTerms = terms,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[TermGlossaryViewModel.loadTerms] 加载异常: $e")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = e.message,
                )
            }
        }
    }

    /** 搜索关键词变更 */
    fun onSearchQueryChanged(query: String) {
        Log.d("LoyShowdown", "[TermGlossaryViewModel.onSearchQueryChanged] 搜索词变化: query=\"$query\"")
        _uiState.value = _uiState.value.copy(searchQuery = query)
    }

    /** Tab 切换 */
    fun onTabSelected(index: Int) {
        Log.d("LoyShowdown", "[TermGlossaryViewModel.onTabSelected] Tab切换: index=$index")
        _uiState.value = _uiState.value.copy(selectedTab = index)
    }

    /**
     * 根据当前搜索词 + Tab 筛选术语。
     *
     * v47 过滤规则（对齐 Flutter termGlossaryByDisplayGroupProvider）：
     * 仅展示 isRealTerm=true 的真实 PVP 术语；PVE 专用名词（魔力之源/安妮商店等）
     * 在"效果名词"页隐藏，避免干扰 PVP 对战术语认知。
     *
     * 搜索走统一搜索核心（ADR-121）：字段=术语名 / 术语定义（definition，即 Web 口径的
     * description）/ 全部别名；归一化 + 拼音 + 多关键词 AND 先行、全空回退 OR
     *（对齐 Web TermGlossaryPage `filterItems(groupTerms, query, (t) => [t.term, t.description, ...t.alias])`）。
     */
    fun filteredTerms(): List<TermGlossary> {
        val state = _uiState.value
        val tabs = listOf("mark", "buff", "debuff", "weather", "other")
        val tabKey = tabs.getOrElse(state.selectedTab) { "other" }

        val byGroup = (if (tabKey == "other") {
            state.allTerms.filter { it.displayGroup !in listOf("mark", "buff", "debuff", "weather") }
        } else {
            state.allTerms.filter { it.displayGroup == tabKey }
        }).filter { it.isRealTerm } // v47：过滤 PVE 专用名词（isRealTerm=false）

        // 统一搜索核心（ADR-121）：字段=术语名 / 术语定义（剥富文本标记后）/ 别名列表，口径与全应用一致
        // （Web 侧 description 在加载时已剥标记，此处等同处理，避免 <desc_id=N> 标记文本被当命中面）
        return SearchCore.filter(byGroup, state.searchQuery) {
            listOf(it.term, TermMarkupText.strip(it.definition)) + it.alias
        }
    }
}