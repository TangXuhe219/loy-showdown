package com.loyshowdown.feature.team.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.constants.GameConstants
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.data.model.ResonanceMagics
import com.loyshowdown.core.data.model.bloodIdToBloodlineName
import com.loyshowdown.core.data.model.decodeLineupCode
import com.loyshowdown.core.data.model.natureIdToName
import com.loyshowdown.core.data.model.nonPercentAttrToStatKey
import com.loyshowdown.core.data.model.percentAttrToStatKey
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.ShareBackgroundStore
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 阵容分享 ViewModel — 将阵容码解码并解析为分享图渲染所需的完整数据。
 *
 * 实际实现效果（2026-08-23，对齐 Flutter lineup_share_page）：
 * - 解码 [decodeLineupCode] → 每只精灵经 [PetRepository.getPetByGameId] /
 *   [PetRepository.getSkillByGameId] 解析出名称/属性/性格/IV 加点/技能/血脉；
 * - 分享图固定 780×480（见 LineupShareScreen），本 VM 只产出「已解析的数据」，
 *   不含任何 UI 逻辑（对齐 Flutter lineup_code_provider 解析职责）。
 *
 * 数据映射（与 Flutter lib/models/lineup_code.dart 同源）：
 * - 性格增减项：nonPercentAttributeTypeToStatName（1=生命 2=物攻 3=魔攻 4=物防 5=魔防 6=速度）
 * - IV 加点：attributeTypeToStatName（79=生命 80=物攻 81=魔攻 82=物防 83=魔防 84=速度）
 * - 性格名：natureIdToName（30 种，兜底"未知"）
 * - 血脉名：bloodIdToBloodlineName
 * - 共鸣魔法：ResonanceMagics.byItemId
 *
 * ✅ 符合 L1-013（数据经仓库）、L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class LineupShareViewModel @Inject constructor(
    private val petRepository: PetRepository,
    private val shareBackgroundStore: ShareBackgroundStore,
) : ViewModel() {

    init {
        refreshBackground()
    }

    companion object {
        private const val TAG = "LineupShareVM"

        // ── 阵容码属性映射（ADR-064 D1/D2 收敛）──
        // 游戏属性类型 ID → **中文展示名**：id↔stat key 表源 = Rust `core/lineup-code`
        // （经 `LineupCode.kt` 薄壳懒加载暴露），中文展示名仍由展示层 [GameConstants.statKeyToZh]
        // 承担（ADR-064 §三：展示文案不属协议 crate）。此前本类持有硬编码副本，已删除。
        // 注意 PERCENT（79-84，natureData 段 / IV 加点）与非 PERCENT（1-6，posAttr/negAttr 段 /
        // 性格 ±属性）是两个编码空间，不可混用。

        /** 性格增减属性（游戏非 PERCENT 枚举 → 本地中文展示名）。 */
        private val NON_PERCENT_ATTR: Map<Int, String> = nonPercentAttrToStatKey
            .mapValues { (_, statKey) -> GameConstants.statKeyToZh(statKey) }

        /** IV 加点属性（游戏 PERCENT 枚举 → 本地中文展示名）。 */
        private val PERCENT_ATTR: Map<Int, String> = percentAttrToStatKey
            .mapValues { (_, statKey) -> GameConstants.statKeyToZh(statKey) }
    }

    /** 分享图用单只精灵（已解析，全部为展示字段）。 */
    data class SharePet(
        val petName: String,
        val primaryType: String,
        val secondaryType: String?,
        val spritePinyin: String?,
        val natureName: String,
        val posStat: String?,
        val negStat: String?,
        val ivStats: List<String>,
        val skills: List<ShareSkill>,
        val bloodlineName: String?,
    )

    /** 分享图用单个技能。 */
    data class ShareSkill(
        val name: String,
        val pinyin: String?,
    )

    data class UiState(
        val lineupCode: String = "",
        val teamName: String = "未命名阵容",
        val magicName: String? = null,
        val pets: List<SharePet> = emptyList(),
        val loading: Boolean = false,
        val error: String? = null,
        /**
         * 自定义背景图路径（null = 未设置，分享卡用默认奶油底色）。
         * 由 ShareBackgroundCropScreen 写入，本页 ON_RESUME 经 [refreshBackground] 重读。
         */
        val backgroundImagePath: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 重读自定义背景路径（从裁剪页返回时刷新；幂等）。 */
    fun refreshBackground() {
        _uiState.value = _uiState.value.copy(backgroundImagePath = shareBackgroundStore.getBackgroundPath())
    }

    /** 恢复默认背景（清除自定义路径，分享卡回退奶油底色）。 */
    fun clearBackground() {
        shareBackgroundStore.setBackgroundPath(null)
        refreshBackground()
    }

    /**
     * 解析阵容码（幂等）：解码 → 逐精灵解析 → 产出分享图数据。
     * 解码/解析失败时 [UiState.error] 置错误文案（UI 层显示兜底，不崩）。
     */
    fun resolve(lineupCode: String, teamName: String) {
        if (lineupCode.isBlank()) {
            _uiState.value = UiState(error = "阵容码为空")
            return
        }
        if (_uiState.value.lineupCode == lineupCode && _uiState.value.pets.isNotEmpty()) {
            // 同码重复进入（如配置变更重组）：跳过重复解析
            return
        }
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                lineupCode = lineupCode,
                teamName = teamName.ifBlank { "未命名阵容" },
                loading = true,
                error = null,
            )
            try {
                val decoded = decodeLineupCode(lineupCode)
                if (decoded == null) {
                    _uiState.value = _uiState.value.copy(loading = false, error = "阵容码解码失败")
                    return@launch
                }
                petRepository.initialize()
                val pets = decoded.pets.map { pet -> resolvePet(pet) }
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    pets = pets,
                    magicName = ResonanceMagics.byItemId(decoded.magicId)?.name,
                )
            } catch (e: Exception) {
                Log.e(TAG, "解析阵容码异常: ${e.message}")
                _uiState.value = _uiState.value.copy(loading = false, error = "解析失败：${e.message}")
            }
        }
    }

    /** 解析单只精灵（游戏 ID → 本地展示数据；解析失败兜底占位，不中断整体）。 */
    private suspend fun resolvePet(pet: com.loyshowdown.core.data.model.DecodedPetInfo): SharePet {
        // 随机精灵槽位：无本地精灵数据，显示「随机」占位（对齐 Flutter 随机精灵支持）。
        if (pet.isRandom) {
            return SharePet(
                petName = "随机",
                // 完全随机（randomType 为空）不伪造 normal 属性；空串由 UI 跳过属性图标。
                primaryType = pet.randomType.orEmpty(),
                secondaryType = null,
                spritePinyin = null,
                natureName = "随机",
                posStat = null,
                negStat = null,
                ivStats = emptyList(),
                skills = emptyList(),
                bloodlineName = null,
            )
        }

        val form = try {
            petRepository.getPetByGameId(pet.baseConfId)
        } catch (e: Exception) {
            Log.w(TAG, "baseConfId=${pet.baseConfId} 解析精灵失败: ${e.message}")
            null
        }

        val skills = pet.skillIds
            .filter { it > 0 && it != com.loyshowdown.core.data.model.RANDOM_SKILL_GAME_ID }
            .mapNotNull { gameId ->
                try {
                    petRepository.getSkillByGameId(gameId)
                } catch (e: Exception) {
                    Log.w(TAG, "skillId=$gameId 解析技能失败: ${e.message}")
                    null
                }
            }
            .take(4)
            .map { skill -> ShareSkill(name = skill.name, pinyin = SkillAssetMap.getPinyin(skill.name)) }

        return SharePet(
            petName = form?.petName ?: "未知精灵",
            primaryType = form?.primaryType ?: "normal",
            secondaryType = form?.secondaryType,
            spritePinyin = form?.spritePinyin,
            natureName = natureIdToName[pet.natureId] ?: "未知",
            posStat = pet.posAttrType.takeIf { it > 0 }?.let { NON_PERCENT_ATTR[it] },
            negStat = pet.negAttrType.takeIf { it > 0 }?.let { NON_PERCENT_ATTR[it] },
            ivStats = pet.ivAttributes.mapNotNull { PERCENT_ATTR[it] },
            skills = skills,
            bloodlineName = bloodIdToBloodlineName(pet.bloodId),
        )
    }
}
