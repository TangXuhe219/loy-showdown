package com.loyshowdown.feature.team.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import com.loyshowdown.core.data.model.DecodedLineup
import com.loyshowdown.core.data.model.DecodedPetInfo
import com.loyshowdown.core.data.model.LineupRecognizerResult
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.model.bloodIdToBloodlineName
import com.loyshowdown.core.data.model.decodeLineupCode
import com.loyshowdown.core.data.model.natureIdToModifier
import com.loyshowdown.core.data.model.natureIdToName
import com.loyshowdown.core.data.model.nonPercentAttrToStatKey
import com.loyshowdown.core.data.model.percentAttrToStatKey
import com.loyshowdown.core.data.repository.PetBuildRepository
import com.loyshowdown.core.data.repository.PetRepository

/**
 * 阵容扫描结果 ViewModel — 解码阵容码、映射检测、自动修复。
 *
 * 映射检测（2026-08-31 P1-7 澄清）：Flutter 参考端全库无 unknownMappings/errorMappings
 * 提示链（搜索无对应实现），Android 此字段为预留未接线（UI 不消费）；技能映射兜底由
 * 技能名回退（TeamEditViewModel.fillSlotsFromDecoded）+ Rust applyWrongMappingFix 承担。
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class LineupScanResultViewModel @Inject constructor(
    private val petRepository: PetRepository,
    private val buildRepository: PetBuildRepository,
) : ViewModel() {

    companion object {
        private const val TAG = "LineupScanResultVM"

        // ── 阵容码属性映射（ADR-064 D1/D2 收敛：表数据源 = Rust `core/lineup-code`，
        // 经 `LineupCode.kt` 薄壳懒加载暴露，本类不再持有硬编码副本）──
        // 阵容码 ivAttributes 携带的是「加点属性类型 ID」（最多 3 个），而非具体数值；
        // 游戏里对某属性加点即视为加满（+60），故导入时命中属性填 60，未命中 0。
        // 注意 PERCENT（79-84，natureData 段 / IV）与非 PERCENT（1-6，posAttr/negAttr 段 /
        // 性格 ±属性）是两个编码空间，不可混用。
    }

    data class UiState(
        val isLoading: Boolean = false,
        val decoded: DecodedLineup? = null,
        /** 图片识别结果（P0-4 阶段四：Rust lineup_recognizer 输出反序列化后）。 */
        val recognized: LineupRecognizerResult? = null,
        val unknownMappings: List<String> = emptyList(),
        val errorMappings: List<String> = emptyList(),
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    fun decodeCode(code: String) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            val decoded = decodeLineupCode(code)
            if (decoded != null) {
                // 映射检测：Flutter 参考端无 unknown/error 提示链，字段预留
                //（技能映射兜底在 TeamEditViewModel 技能名回退 + Rust applyWrongMappingFix）。
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    decoded = decoded,
                    recognized = null,
                    unknownMappings = emptyList(),
                    errorMappings = emptyList(),
                )
            } else {
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    decoded = null,
                    recognized = null,
                    error = "阵容码解码失败，请检查输入是否正确。",
                )
            }
        }
    }

    /**
     * 加载图片识别结果（P0-4 阶段四）。
     *
     * 入参为 Rust `lineup_recognizer::recognize()` 输出 JSON（或 [LineupRecognizerResult.toJson]
     * 序列化产物），经 [LineupRecognizerResult.fromJson] 反序列化后写入 [UiState.recognized]。
     * 解析失败时置 [UiState.error]，由 UI 层兜底提示。纯数据解析，无 IO。
     *
     * @param json 识别结果 JSON 字符串（经导航参数传递）
     */
    fun loadRecognitionResult(json: String) {
        _uiState.value = _uiState.value.copy(isLoading = true, error = null)
        val result = LineupRecognizerResult.fromJson(json)
        if (result != null) {
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                decoded = null,
                recognized = result,
                error = null,
            )
        } else {
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                decoded = null,
                recognized = null,
                error = "识别结果解析失败，请重试。",
            )
        }
    }

    /**
     * 保存解码宠物为本地精灵配置，返回 buildId。
     *
     * 修复：扫描结果导航 baseConfId→本地 buildId。阵容码里的 baseConfId 是图鉴号
     * （pokedex_no），而精灵配置详情页按本地配置 ID（pb_...）精确加载，故点击卡片时
     * 先用 [PetRepository.getPetByGameId] 反查本地精灵形态，反查失败返回 null
     * （UI 层提示「未找到该精灵的本地数据」不导航），成功则构造 [PetBuild] 落库后
     * 返回真实 buildId 供导航。
     *
     * 字段语义（对齐 TeamEditViewModel）：
     * - nature 存性格短名（如「固执」，非「固执 物攻+ 魔攻-」完整名），未知 ID 兜底「无修正」
     * - bloodline 经 [bloodIdToBloodlineName] 映射，无血脉返回空串
     * - skillIds 为本地技能 ID：游戏技能 ID 经 [PetRepository.getSkillByGameId] 转换，
     *   反查失败丢弃该技能（skillIds / skillNames 同源保证并行一致）
     * - 阵容码 ivAttributes 为加点属性类型列表：命中属性填 60（2026-08-31 已实现，
     *   见 [percentAttrToStatKey]（ADR-064 D2：表源 = Rust `core/lineup-code`）；
     *   原 [TODO-IV]「简化置 0」注释与实现矛盾，ADR-063 D8 清理）
     */
    suspend fun saveDecodedPet(pet: DecodedPetInfo): String? {
        return try {
            petRepository.initialize()
            val petForm = petRepository.getPetByGameId(pet.baseConfId)
            if (petForm == null) {
                Log.w(TAG, "扫描精灵 baseConfId=${pet.baseConfId} 本地未找到，跳过保存")
                return null
            }
            val skills = pet.skillIds.filter { it > 0 }.mapNotNull { gameSkillId ->
                petRepository.getSkillByGameId(gameSkillId)
            }
            // 导入 IV 加点（2026-08-31 P1-7 修复，对齐 TeamEditViewModel 主导入路径）：
            // 阵容码 ivAttributes 为加点属性类型 ID，命中属性填 60（玩家视角 10），未命中 0。
            val ivStatKeys = pet.ivAttributes.mapNotNull { percentAttrToStatKey[it] }.toSet()
            val build = PetBuild(
                id = buildRepository.generateId(),
                petFormId = petForm.id,
                petName = petForm.petName,
                formName = petForm.formName,
                familyId = petForm.familyId,
                primaryType = petForm.primaryType,
                secondaryType = petForm.secondaryType,
                // 性格短名：natureId 原始 ±属性为基，posAttr/negAttr 非零时分别覆盖
                // （性格修改道具语义，对齐 TeamEditViewModel 导入路径 / Flutter findNatureByStats；
                // 2026-09-21 修复：此前只读 natureId 原始性格，道具修正丢失）
                nature = run {
                    var posStat: String? = natureIdToModifier[pet.natureId]?.first
                    var negStat: String? = natureIdToModifier[pet.natureId]?.second
                    if (pet.posAttrType > 0) {
                        posStat = nonPercentAttrToStatKey[pet.posAttrType] ?: posStat
                    }
                    if (pet.negAttrType > 0) {
                        negStat = nonPercentAttrToStatKey[pet.negAttrType] ?: negStat
                    }
                    val inc = posStat
                    val dec = negStat
                    if (inc == null || dec == null) {
                        "无修正"
                    } else {
                        natureIdToModifier.entries
                            .firstOrNull { it.value.first == inc && it.value.second == dec }
                            ?.let { natureIdToName[it.key] } ?: "无修正"
                    }
                },
                bloodline = bloodIdToBloodlineName(pet.bloodId) ?: "",
                skillIds = skills.map { it.id },
                skillNames = skills.map { it.name },
                ivHp = if ("hp" in ivStatKeys) 60 else 0,
                ivAttack = if ("attack" in ivStatKeys) 60 else 0,
                ivMagicAttack = if ("magicAttack" in ivStatKeys) 60 else 0,
                ivDefense = if ("defense" in ivStatKeys) 60 else 0,
                ivMagicDefense = if ("magicDefense" in ivStatKeys) 60 else 0,
                ivSpeed = if ("speed" in ivStatKeys) 60 else 0,
                tags = emptyList(),
                description = "",
                createdAt = System.currentTimeMillis(),
            )
            buildRepository.save(build)
            Log.i(TAG, "扫描精灵已保存本地配置: buildId=${build.id}, petName=${build.petName}")
            build.id
        } catch (e: Exception) {
            Log.e(TAG, "扫描精灵保存本地配置异常: ${e.message}")
            null
        }
    }
}