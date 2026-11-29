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
 * 精灵评价详情 ViewModel —— 从本地 assets 按「形态身份」查询评价。
 *
 * 实际实现效果：
 * - 2026-08-21：移除原 mock 数据（delay 800ms + 硬编码评分），数据源 assets 降级链路；
 *   未找到时展示「无评价数据」空态
 * - 2026-10-31：查询键由 pokedexNo 改为 (pokedexNo, petName, formName)。图鉴号不唯一
 *   （多形态共用同一编号），旧实现只带图鉴号会打开同编号首条 → 点 A 形态显示 B 形态。
 *   页面仍传 petId 兼容旧链接，petName 为空时 Repository 回退图鉴号首条语义。
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class EvaluationDetailViewModel @Inject constructor(
    private val evaluationAssetRepository: EvaluationAssetRepository,
) : ViewModel() {

    data class UiState(
        val isLoading: Boolean = true,
        val evaluation: EvaluationAsset? = null,
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    fun loadEvaluation(pokedexNo: Int, petName: String = "", formName: String = "") {
        viewModelScope.launch {
            _uiState.value = UiState(isLoading = true)
            try {
                val evaluation = evaluationAssetRepository.findByFormIdentity(pokedexNo, petName, formName)
                _uiState.value = UiState(isLoading = false, evaluation = evaluation)
                Log.i(
                    "LoyShowdown",
                    "[EvaluationDetailVM] 加载完成: pokedexNo=$pokedexNo, pet=$petName, form=$formName, found=${evaluation != null}",
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[EvaluationDetailVM] 加载失败: $e")
                _uiState.value = UiState(isLoading = false, error = e.message)
            }
        }
    }
}
