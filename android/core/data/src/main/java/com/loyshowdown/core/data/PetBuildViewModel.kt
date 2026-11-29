package com.loyshowdown.core.data

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetBuildRepository
import com.loyshowdown.core.data.repository.PetBuildSyncRepository
import com.loyshowdown.core.data.search.SearchCore
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 精灵配置列表 ViewModel。
 *
 * 管理已保存的精灵配置列表、搜索、多选属性筛选（OR 语义）、删除，
 * 以及云同步（全量上传 / 增量上传 / 从云端恢复，对齐 Flutter pet_build_sync_provider）。
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow、非阻塞协程）
 */
@HiltViewModel
class PetBuildViewModel @Inject constructor(
    private val petBuildRepository: PetBuildRepository,
    private val petBuildSyncRepository: PetBuildSyncRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {

    data class UiState(
        val builds: List<PetBuild> = emptyList(),
        val searchQuery: String = "",
        /** 多选属性筛选集合（OR 语义：匹配任一选中属性即通过，对齐 Flutter _selectedTypes）。 */
        val selectedTypes: Set<String> = emptySet(),
        val isLoading: Boolean = true,
        /** 云同步进行中（UI 显示加载指示器并禁用操作）。 */
        val isSyncing: Boolean = false,
        /** 上次同步时间（ISO 字符串；null = 从未同步）。 */
        val lastSyncAt: String? = null,
        /** 一次性同步消息（成功/失败，UI 消费后经 [consumeSyncMessage] 清空）。 */
        val syncMessage: String? = null,
        /** 云同步可用（已登录 + 服务端已配置；Android 端服务端地址恒为 ServerConfig.BASE_URL）。 */
        val syncAvailable: Boolean = false,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 所有可用属性类型（英文名，顺序对齐 Tokens.Type.allNames）。 */
    val allTypes = listOf(
        "normal", "grass", "fire", "water", "light", "ground",
        "ice", "dragon", "electric", "poison", "bug", "fighting",
        "flying", "cute", "ghost", "dark", "machine", "phantom"
    )

    init {
        loadBuilds()
    }

    /** 加载已保存的配置（同时刷新云同步可用性与上次同步时间）。 */
    fun loadBuilds() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true)
            val loggedIn = authRepository.isLoggedIn()
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                builds = petBuildRepository.getAll(),
                lastSyncAt = petBuildSyncRepository.getLastSyncAt(),
                syncAvailable = loggedIn,
            )
            // ADR-186 v1.1：进页面自动同步（拉取→按最新修改合并→上传），完成后静默刷新。
            // 用户口径：同步是后台行为，页面只呈现「最近同步」时间，没有任何按钮。
            if (loggedIn) {
                _uiState.value = _uiState.value.copy(isSyncing = true)
                runCatching { petBuildSyncRepository.syncNow() }
                    .onSuccess {
                        _uiState.value = _uiState.value.copy(
                            isSyncing = false,
                            builds = petBuildRepository.getAll(),
                            lastSyncAt = petBuildSyncRepository.getLastSyncAt(),
                        )
                    }
                    .onFailure {
                        _uiState.value = _uiState.value.copy(isSyncing = false)
                        Log.w("PetBuildViewModel", "进页自动同步失败（保留本地，下次重试）: ${it.message}")
                    }
            }
        }
    }

    /** 本地变更后的自动同步（fire-and-forget；先拉合并再推，ADR-186 v1.1）。 */
    private fun autoSyncAfterLocalChange() {
        if (!authRepository.isLoggedIn()) return
        viewModelScope.launch {
            runCatching { petBuildSyncRepository.syncNow() }
                .onSuccess {
                    _uiState.value = _uiState.value.copy(
                        lastSyncAt = petBuildSyncRepository.getLastSyncAt(),
                        builds = petBuildRepository.getAll(),
                    )
                }
        }
    }

    /** 搜索关键词变更。 */
    fun onSearchQueryChanged(query: String) {
        _uiState.value = _uiState.value.copy(searchQuery = query)
    }

    /** 属性筛选 toggle（多选，对齐 Flutter onSelected 的 add/remove）。 */
    fun onTypeToggle(type: String) {
        val current = _uiState.value.selectedTypes
        _uiState.value = _uiState.value.copy(
            selectedTypes = if (type in current) current - type else current + type
        )
    }

    /** 清空所有属性筛选（「全部」chip 点击，空集合 = 不过滤）。 */
    fun clearTypeFilter() {
        _uiState.value = _uiState.value.copy(selectedTypes = emptySet())
    }

    /** 删除配置（PetBuildRepository 已 suspend + IO，删除与刷新列表同协程内完成）。 */
    fun deleteBuild(id: String) {
        viewModelScope.launch {
            petBuildRepository.delete(id)
            _uiState.value = _uiState.value.copy(builds = petBuildRepository.getAll())
            // 删除也要传播到别端（墓碑 → 增量 deletes）
            autoSyncAfterLocalChange()
        }
    }

    // ── 云同步（对齐 Flutter PetBuildSyncNotifier）──

    /** 全量上传：本地 → 云端覆盖。 */
    fun uploadFull() {
        if (_uiState.value.isSyncing) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isSyncing = true)
            try {
                val result = petBuildSyncRepository.uploadFull()
                _uiState.value = _uiState.value.copy(
                    isSyncing = false,
                    lastSyncAt = result.syncedAt,
                    syncMessage = "已上传 ${result.count} 个精灵配置到云端",
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isSyncing = false,
                    syncMessage = "上传失败: ${e.message}",
                )
            }
        }
    }

    /** 增量上传：[TODO-增量] 本地无 is_dirty 标记，仓库层降级为全量上传。 */
    fun uploadIncremental() {
        if (_uiState.value.isSyncing) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isSyncing = true)
            try {
                val result = petBuildSyncRepository.uploadIncremental()
                _uiState.value = _uiState.value.copy(
                    isSyncing = false,
                    lastSyncAt = result.syncedAt,
                    syncMessage = "已同步 ${result.count} 个精灵配置到云端",
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isSyncing = false,
                    syncMessage = "增量同步失败: ${e.message}",
                )
            }
        }
    }

    /** 从云端恢复：云端 → 本地覆盖（调用方需先二次确认）。 */
    fun restoreFromCloud() {
        if (_uiState.value.isSyncing) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isSyncing = true)
            try {
                val result = petBuildSyncRepository.restoreToLocal()
                _uiState.value = _uiState.value.copy(
                    isSyncing = false,
                    lastSyncAt = petBuildSyncRepository.getLastSyncAt(),
                    builds = petBuildRepository.getAll(),
                    syncMessage = if (result.skipped > 0) {
                        "恢复 ${result.restored} 个，${result.skipped} 个跳过"
                    } else {
                        "已从云端恢复 ${result.restored} 个精灵配置"
                    },
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isSyncing = false,
                    syncMessage = "恢复失败: ${e.message}",
                )
            }
        }
    }

    /** 消费同步消息（UI Snackbar 展示后调用，避免重复弹出）。 */
    fun consumeSyncMessage() {
        _uiState.value = _uiState.value.copy(syncMessage = null)
    }

    // ── 过滤 ──

    /** 根据当前搜索和筛选条件过滤配置（属性多选 OR + 关键词搜索）。 */
    fun filteredBuilds(): List<PetBuild> {
        val state = _uiState.value
        var result = state.builds

        // 属性筛选：精灵属性与选中集合有任一交集即通过（OR 语义，对齐 Flutter _applyFilter）
        if (state.selectedTypes.isNotEmpty()) {
            result = result.filter { build ->
                setOfNotNull(build.primaryType, build.secondaryType).any { it in state.selectedTypes }
            }
        }

        // 关键词搜索：统一搜索核心（ADR-121），字段=精灵名/形态名/性格/血脉/标签/配置描述，
        // 口径与全应用一致（归一化 + 拼音 + 多关键词 AND 先行、全空回退 OR；空查询返回原列表）。
        result = SearchCore.filter(result, state.searchQuery) {
            listOf(it.petName, it.formName, it.nature, it.bloodline, it.description) + it.tags
        }

        return result
    }
}
