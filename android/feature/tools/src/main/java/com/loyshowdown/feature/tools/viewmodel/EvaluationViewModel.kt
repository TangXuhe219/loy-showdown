package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.EvaluationAsset
import com.loyshowdown.core.data.repository.EvaluationAssetRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 精灵综合评价 ViewModel —— 从本地 assets 加载评价数据 + Tier 分组（对齐 Flutter evaluationProvider）。
 *
 * 实际实现效果（2026-08-21）：
 * - 数据源从 /analytics/pets（错误：评价数据是本地离线计算产物）改为 assets/data/evaluation_results.json
 * - Tier 分组：五维均分 80/65/50 → T0/T1/T2/T3（对齐 Flutter 评价排名百分位语义）
 * - 列表仅展示最高阶形态（is_highest_stage=true，对齐 Flutter 评价排名规则）
 * - 点击导航 evaluation_detail/{pokedexNo}（对齐 Flutter 详情跳转）
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class EvaluationViewModel @Inject constructor(
    private val evaluationAssetRepository: EvaluationAssetRepository,
) : ViewModel() {

    data class UiState(
        val isLoading: Boolean = true,
        /** 全部评价数据（最高阶形态）。 */
        val evaluations: List<EvaluationAsset> = emptyList(),
        /** 当前选中 Tier 索引（0=T0, 1=T1, 2=T2, 3=T3）。 */
        val selectedTier: Int = 0,
        val error: String? = null,
    )

    val tiers: List<String> = listOf("T0", "T1", "T2", "T3")

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init { loadData() }

    fun loadData() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            try {
                val all = evaluationAssetRepository.loadAll()
                    .filter { it.isHighestStage }
                    .sortedByDescending { it.overallScore }
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    evaluations = all,
                )
                Log.i("LoyShowdown", "[EvaluationVM] 加载完成: ${all.size} 只最高阶形态")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[EvaluationVM] 加载失败: $e")
                _uiState.value = _uiState.value.copy(isLoading = false, error = e.message)
            }
        }
    }

    fun setTier(index: Int) {
        _uiState.value = _uiState.value.copy(selectedTier = index)
    }

    /** 当前 Tier 下的精灵列表（按综合评分降序）。 */
    fun filteredEvaluations(): List<EvaluationAsset> {
        val state = _uiState.value
        val tier = tiers.getOrNull(state.selectedTier) ?: "T0"
        return state.evaluations.filter { it.tier == tier }
    }
}
