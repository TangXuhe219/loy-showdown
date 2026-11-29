package com.loyshowdown.feature.battleui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.search.SearchCore
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 手动锚点 ViewModel — 精灵搜索与选择（对齐 Flutter manual_anchor_page 的锚点精灵选择）。
 *
 * 2026-08-31 P1-4 修复：数据源从宝可梦 mock 切换为真实种子库精灵
 * （PetRepository.getAllPets，经 Rust FFI 查询 seed_rust.db），移除硬编码假数据。
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class ManualAnchorViewModel @Inject constructor(
    private val petRepository: PetRepository,
) : ViewModel() {

    data class PetOption(
        val id: String,
        val name: String,
        val types: List<String>,
    )

    data class UiState(
        val isLoading: Boolean = false,
        val searchQuery: String = "",
        val allPets: List<PetOption> = emptyList(),
        val filteredPets: List<PetOption> = emptyList(),
        val selectedPetId: String? = null,
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init { loadPets() }

    fun loadPets() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true)
            try {
                // 2026-08-31（竞态防御）：冷启动直接进入本页时 petCache 尚未填充 → 先初始化种子库（幂等）。
                petRepository.initialize()
                val allPets = petRepository.getAllPets().map { pet ->
                    PetOption(
                        id = pet.id,
                        name = pet.petName,
                        // 英文枚举名（如 "grass"）；UI 展示经 TypeIcon/zhNames 中文映射。
                        types = listOfNotNull(pet.primaryType, pet.secondaryType),
                    )
                }
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    allPets = allPets,
                    filteredPets = allPets,
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = e.message ?: "精灵加载失败",
                )
            }
        }
    }

    fun updateSearchQuery(query: String) {
        // 统一搜索核心（ADR-121）：字段=精灵名，口径与全应用一致（空查询返回原列表引用）
        val filtered = SearchCore.filter(_uiState.value.allPets, query) { listOf(it.name) }
        _uiState.value = _uiState.value.copy(
            searchQuery = query,
            filteredPets = filtered,
        )
    }

    fun selectPet(petId: String) {
        _uiState.value = _uiState.value.copy(selectedPetId = petId)
    }
}