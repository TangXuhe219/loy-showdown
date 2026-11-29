package com.loyshowdown.feature.tools.viewmodel

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.service.TrainingReferenceIndex
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 培养参考分区 ViewModel（B25 · ADR-238 波3：IO 下沉出 Composable，L1-003）。
 *
 * 原实现把 `withContext(Dispatchers.IO) { TrainingReferenceIndex.formDataFor(...) }`
 * 直接写在 Composable 的 LaunchedEffect 里（UI 层持 IO 调度）；本 VM 收口为
 * StateFlow 单向数据流（L2-007 / L2-017）。消费方 = 图鉴配置 Tab「培养参考」分区 +
 * 实战数据「BWIKI 参考配装兜底卡」——两者同屏共享本 VM（同一 nav entry 作用域），
 * 按 (formUid, petName) 键去重，同屏只读一次索引。
 */
@HiltViewModel
class TrainingReferenceViewModel @Inject constructor(
    @ApplicationContext private val appContext: Context,
) : ViewModel() {

    /** UI 状态：loaded=false → UI 显示骨架；data=null → 分区自隐藏（既有语义不变）。 */
    data class UiState(
        val loaded: Boolean = false,
        val data: TrainingReferenceIndex.FormData? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 已加载键（同键且已 loaded 直接复用，防同屏两个消费方重复读索引）。 */
    private var loadedKey: Pair<String?, String>? = null

    /** 按 (formUid, petName) 加载当前形态的培养参考数据。 */
    fun load(formUid: String?, petName: String) {
        val key = formUid to petName
        if (loadedKey == key && _uiState.value.loaded) return
        loadedKey = key
        _uiState.value = UiState()
        viewModelScope.launch {
            val data = withContext(Dispatchers.IO) {
                TrainingReferenceIndex.formDataFor(appContext, formUid, petName)
            }
            _uiState.value = UiState(loaded = true, data = data)
        }
    }
}
