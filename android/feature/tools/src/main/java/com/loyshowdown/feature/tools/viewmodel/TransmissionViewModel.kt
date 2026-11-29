package com.loyshowdown.feature.tools.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.TransmissionResult
import com.loyshowdown.core.data.model.TransmissionSimulator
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
 * 传动模拟 ViewModel。
 *
 * 管理精灵选择、4个技能槽位、传动模拟计算。
 * 数据流：PetRepository → Rust Core（UniFFI）→ 种子库 seed.db。
 *
 * ✅ 符合 L1-003（UI 零业务逻辑，全走 VM）
 * ✅ 符合 L2-007（StateFlow 单向数据流）
 */
@HiltViewModel
class TransmissionViewModel @Inject constructor(
    private val petRepository: PetRepository,
) : ViewModel() {

    data class UiState(
        val isLoading: Boolean = true,
        val allPets: List<PetForm> = emptyList(),
        val allSkills: List<Skill> = emptyList(),
        val selectedPet: PetForm? = null,
        /** 当前精灵的技能池（选中精灵后过滤）。 */
        val petSkillPool: List<Skill> = emptyList(),
        /** 4个技能槽位（索引0=1号位，索引3=4号位）。 */
        val selectedSkills: List<Skill?> = listOf(null, null, null, null),
        /** 传动模拟结果（4个技能全部选择后自动计算）。 */
        val result: TransmissionResult? = null,
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        loadData()
    }

    /** 加载全量精灵和技能数据。 */
    fun loadData() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            try {
                petRepository.initialize()
                val pets = petRepository.getAllPets()
                val skills = petRepository.getAllSkills()
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    allPets = pets,
                    allSkills = skills,
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = e.message,
                )
            }
        }
    }

    /**
     * 按 id 选择精灵（供公共 PetSelectSheet 与传动页深链 `?form=` 复用）。
     *
     * 双兼容匹配（2026-09-14 拍板「form_uid 优先、数值兜底」）：
     * 1. 先按 [PetForm.id]（= 种子库 form_uid 字符串）精确匹配 —— 与 Web `?form=` 传
     *    form_uid 的口径一致，也是 PetSelectSheet 回调实际传入的值；
     * 2. 未命中时，再把入参当「数据包数值形态 ID」按 [PetForm.packetFormId] 兜底匹配
     *    （兼容 Flutter / 旧端按 packetFormId 数值跳转的场景；该字段可为 null，
     *    为 null 时不参与匹配）。
     *
     * @param id 形态标识：form_uid 字符串，或（兜底）packetFormId 数值字符串
     */
    fun selectPetById(id: String) {
        val pets = _uiState.value.allPets
        val pet = pets.firstOrNull { it.id == id }
            ?: id.toIntOrNull()?.let { numericId ->
                pets.firstOrNull { it.packetFormId == numericId }
            }
        selectPet(pet)
    }

    /** 选择精灵（用于过滤技能池）。 */
    fun selectPet(pet: PetForm?) {
        _uiState.value = _uiState.value.copy(
            selectedPet = pet,
            // 先置空技能池，异步加载完成后更新（2026-08-31：删除原 L84-96 的
            // 无效 launch 死代码——其 pool 局部变量从未被使用，仅重复查询一次）。
            petSkillPool = emptyList(),
            selectedSkills = listOf(null, null, null, null),
            result = null,
        )
        // 异步加载技能池
        if (pet != null) {
            viewModelScope.launch {
                try {
                    val skills = petRepository.skillsForForm(pet.id)
                    _uiState.value = _uiState.value.copy(petSkillPool = skills)
                } catch (_: Exception) {}
            }
        }
    }

    /** 设置指定槽位的技能。 */
    fun setSkill(slotIndex: Int, skill: Skill?) {
        val current = _uiState.value.selectedSkills.toMutableList()
        if (slotIndex in 0..3) {
            current[slotIndex] = skill
        }
        _uiState.value = _uiState.value.copy(
            selectedSkills = current,
            result = null, // 清除旧结果，等待重新计算
        )
        // 4个技能全部选择后自动计算
        if (current.all { it != null }) {
            calculateTransmission(current.filterNotNull())
        }
    }

    /** 交换两个槽位的技能（拖拽排序用）。 */
    fun swapSkills(fromIndex: Int, toIndex: Int) {
        val current = _uiState.value.selectedSkills.toMutableList()
        if (fromIndex in 0..3 && toIndex in 0..3) {
            val temp = current[fromIndex]
            current[fromIndex] = current[toIndex]
            current[toIndex] = temp
        }
        _uiState.value = _uiState.value.copy(
            selectedSkills = current,
            result = null,
        )
        if (current.all { it != null }) {
            calculateTransmission(current.filterNotNull())
        }
    }

    /** 清除指定槽位的技能。 */
    fun clearSkill(slotIndex: Int) {
        val current = _uiState.value.selectedSkills.toMutableList()
        if (slotIndex in 0..3) {
            current[slotIndex] = null
        }
        _uiState.value = _uiState.value.copy(
            selectedSkills = current,
            result = null,
        )
    }

    /** 清除精灵选择。 */
    fun clearPetSelection() {
        _uiState.value = _uiState.value.copy(
            selectedPet = null,
            petSkillPool = emptyList(),
            selectedSkills = listOf(null, null, null, null),
            result = null,
        )
    }

    /** 执行传动模拟。
     *
     * ADR-335（2026-11-10）：改调 FFI 单点 `transmissionSimulateJson`（Rust
     * `boundary_common::transmission`，复用引擎 `apply_transmission`）。
     * 本地实现 `core.data.engine.TransmissionEngine` 已删除——它硬编码 4 槽、无锁定槽/
     * 特性覆写，且边界口径与引擎分叉（全槽传动值 > 0 时引擎整体轮换、本地判「不动」）。
     * 用户裁定以引擎为准，故必须走引擎导出，禁止再在客户端留算法副本（L1-016/L1-018）。
     *
     * 2026-11-25 · ADR-408 AD-1：查询与 JSON 编解码收敛到 [TransmissionSimulator]，
     * 配队编辑技能 tab 的内嵌预览消费同一入口（同一输入必同果）。
     */
    private fun calculateTransmission(skills: List<Skill>) {
        viewModelScope.launch {
            // 解析失败/旧产物缺导出 ⇒ simulator 返回 null（页面显示「不可用」而不是「无变化」，
            // L1-019：不允许静默近似）。
            val parsed = TransmissionSimulator.simulate(
                initialValues = skills.map { it.transmission },
                skillNames = skills.map { it.name },
            )
            _uiState.value = _uiState.value.copy(result = parsed)
        }
    }
}