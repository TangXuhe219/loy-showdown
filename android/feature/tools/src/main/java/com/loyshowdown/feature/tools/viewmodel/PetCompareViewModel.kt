package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.repository.PetRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 精灵对比 ViewModel（对齐 Flutter PetCompareProvider + 技能池/特性懒加载）。
 *
 * 职责：
 * - 加载全量精灵（对比页按对比 ID 筛选数据源）
 * - 维护当前对比精灵 ID 列表（支持单精灵移除，对齐 Flutter PetCompareNotifier.remove）
 * - 懒加载每个对比精灵的技能池（[PetRepository.skillsForFormWithMethod]，含 learnMethod 分组，
 *   对齐 Flutter SkillPool 的「基础技能/技能石/血脉技能」数量对比数据源）
 * - 懒加载特性描述（[PetRepository.traitDescription]，对齐 Flutter _buildTraitCell 的 description）
 *
 * 当前实现效果：
 * - skillPools / traitDescriptions 均为按需懒加载（首次加载后缓存，切换精灵不重复查询）
 * - 查询异常兜底为空列表 / 空串，不阻塞对比页渲染（与 Flutter 端 AsyncValue 兜底一致）
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow、非阻塞协程）
 */
@HiltViewModel
class PetCompareViewModel @Inject constructor(
    private val petRepository: PetRepository,
) : ViewModel() {

    /** UI 状态。 */
    data class UiState(
        val isLoading: Boolean = true,
        /** 全量精灵（对比页按 [compareIds] 筛选）。 */
        val pets: List<PetForm> = emptyList(),
        /** 当前对比精灵 ID 列表（formUid，支持单精灵移除后响应式更新）。 */
        val compareIds: List<String> = emptyList(),
        /**
         * B4-8 列内形态切换（对齐 Web PetComparePage columnFormIds）：原始 formUid →
         * 当前展示 formUid。不回写导航参数（Web 同口径——刷新/重进恢复原始形态）。
         */
        val columnFormIds: Map<String, String> = emptyMap(),
        /** formUid → 技能列表（含 learnMethod，懒加载；不含 key 表示尚未加载/加载中）。 */
        val skillPools: Map<String, List<Skill>> = emptyMap(),
        /** traitName → 描述（懒加载；value 为空串表示无描述）。 */
        val traitDescriptions: Map<String, String> = emptyMap(),
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        loadPets()
    }

    /**
     * 初始化对比列表（对齐 Flutter petCompareProvider 的初始 entries）。
     *
     * 由页面在 LaunchedEffect 中调用；配置变化重建时 VM 保留、pets 已加载，
     * 仅重新设置 compareIds（从导航参数恢复）。
     */
    fun initCompare(ids: List<String>) {
        _uiState.value = _uiState.value.copy(compareIds = ids)
    }

    /** 加载全部精灵（数据源：Rust Core 种子库，异常兜底为 error 态由 UI 空态承接）。 */
    private fun loadPets() {
        Log.i("LoyShowdown", "[PetCompareViewModel.loadPets] 开始加载")
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            try {
                petRepository.initialize()
                val pets = petRepository.getAllPets()
                _uiState.value = _uiState.value.copy(isLoading = false, pets = pets)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PetCompareViewModel.loadPets] 加载异常: $e")
                _uiState.value = _uiState.value.copy(isLoading = false, error = e.message)
            }
        }
    }

    /** 单精灵移除（对齐 Flutter PetCompareNotifier.remove，按 formUid 移除）。 */
    fun removePet(id: String) {
        Log.d("LoyShowdown", "[PetCompareViewModel.removePet] id=$id")
        _uiState.value = _uiState.value.copy(
            compareIds = _uiState.value.compareIds.filterNot { it == id },
            columnFormIds = _uiState.value.columnFormIds - id,
        )
    }

    /**
     * 列内形态切换（B4-8 对齐 Web PetComparePage handleFormChange）：仅改该列展示形态，
     * 全部行按该形态重算（属性/身高/体重/种族值/特性/技能池计数均取当前形态数据源）；
     * 不清空其他列、不回写导航参数（Web 同口径）。
     */
    fun switchColumnForm(originalId: String, newFormId: String) {
        if (originalId == newFormId) return
        Log.d("LoyShowdown", "[PetCompareViewModel.switchColumnForm] $originalId -> $newFormId")
        _uiState.value = _uiState.value.copy(
            columnFormIds = _uiState.value.columnFormIds + (originalId to newFormId),
        )
    }

    /**
     * 懒加载单个精灵技能池（对齐 Flutter SkillPool 数量对比数据源）。
     *
     * 已加载跳过；查询异常兜底为空列表（不阻塞 UI）。
     */
    fun loadSkillPool(formUid: String) {
        if (_uiState.value.skillPools.containsKey(formUid)) return
        Log.d("LoyShowdown", "[PetCompareViewModel.loadSkillPool] formUid=$formUid")
        viewModelScope.launch {
            try {
                val skills = petRepository.skillsForFormWithMethod(formUid)
                _uiState.value = _uiState.value.copy(
                    skillPools = _uiState.value.skillPools + (formUid to skills),
                )
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[PetCompareViewModel.loadSkillPool] 查询异常，按空池处理: $e")
                _uiState.value = _uiState.value.copy(
                    skillPools = _uiState.value.skillPools + (formUid to emptyList()),
                )
            }
        }
    }

    /**
     * 懒加载特性描述（对齐 Flutter _buildTraitCell 的 description 数据源）。
     *
     * ADR-262（2026-11-03）：优先按 [traitUid] 取（同名不同效果的正确路径），
     * 缓存键 = uid 优先（否则同名两只对比会互相顶掉）；名字仅兜底。
     */
    fun loadTraitDescription(traitUid: String?, traitName: String?) {
        val key = traitUid?.takeIf { it.isNotBlank() } ?: traitName?.takeIf { it.isNotBlank() } ?: return
        if (_uiState.value.traitDescriptions.containsKey(key)) return
        Log.d("LoyShowdown", "[PetCompareViewModel.loadTraitDescription] key=$key uid=$traitUid")
        viewModelScope.launch {
            try {
                val desc = petRepository.traitDescriptionByUid(traitUid, traitName)
                _uiState.value = _uiState.value.copy(
                    traitDescriptions = _uiState.value.traitDescriptions + (key to (desc ?: "")),
                )
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[PetCompareViewModel.loadTraitDescription] 查询异常，按无描述处理: $e")
                _uiState.value = _uiState.value.copy(
                    traitDescriptions = _uiState.value.traitDescriptions + (key to ""),
                )
            }
        }
    }
}
