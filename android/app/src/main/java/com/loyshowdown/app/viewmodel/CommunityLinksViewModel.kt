package com.loyshowdown.app.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.repository.CommunityChannel
import com.loyshowdown.core.data.repository.CommunityLinksRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 社群加群渠道 VM（B10 · ADR-192）：加载 GET /community-links 的 enabled 渠道。
 *
 * 三态齐全（loading / error+重试 / 空）；数据零本地兜底——空列表就显「准备中」空态（L1-019）。
 */
@HiltViewModel
class CommunityLinksViewModel @Inject constructor(
    private val repository: CommunityLinksRepository,
) : ViewModel() {

    data class UiState(
        val isLoading: Boolean = true,
        val channels: List<CommunityChannel> = emptyList(),
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        load()
    }

    fun load() {
        _uiState.value = _uiState.value.copy(isLoading = true, error = null)
        viewModelScope.launch {
            try {
                val channels = repository.listEnabledChannels()
                _uiState.value = UiState(isLoading = false, channels = channels)
            } catch (e: Exception) {
                Log.w(TAG, "社群渠道加载失败: ${e.message}")
                _uiState.value = _uiState.value.copy(isLoading = false, error = e.message)
            }
        }
    }

    private companion object {
        const val TAG = "CommunityLinks"
    }
}
