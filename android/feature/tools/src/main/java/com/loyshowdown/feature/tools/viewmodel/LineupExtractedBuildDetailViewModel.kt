package com.loyshowdown.feature.tools.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.model.SharedLineupMember
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 阵容拆分配置详情 ViewModel（对齐 Flutter LineupExtractedPetBuildDetailPage；P1-7）。
 *
 * 实际实现效果：
 * - 入参 lineupId + petName：加载阵容详情（GET /social/lineups/{id}）后，
 *   从 team_snapshot.members 提取 petName 命中的成员作为「拆分配置」；
 * - 成员缺失/加载失败各有兜底状态；来源阵容保留在 UiState.lineup 供「查看来源阵容」跳转。
 *
 * ✅ 符合 L2-007（ViewModel+StateFlow 单向数据流）、L1-005（UI 经 Repository 收口）
 */
@HiltViewModel
class LineupExtractedBuildDetailViewModel @Inject constructor(
    private val socialRepository: SocialRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {

    data class UiState(
        val loading: Boolean = true,
        val error: Boolean = false,
        /** 来源阵容（标题/作者/互动数据，供「查看来源阵容」跳转）。 */
        val lineup: SharedLineup? = null,
        /** 提取出的精灵配置（petName 命中的 members 首项；null = 未命中）。 */
        val member: SharedLineupMember? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState = _uiState.asStateFlow()

    /** 加载阵容详情并提取目标精灵配置（幂等，重复调用只取首次结果）。 */
    fun load(lineupId: String, petName: String) {
        if (!_uiState.value.loading || _uiState.value.lineup != null) return
        viewModelScope.launch {
            val token = authRepository.getAccessTokenValue()
            try {
                val lineup = socialRepository.getLineup(lineupId, token)
                val member = lineup.members.firstOrNull { it.petName == petName }
                _uiState.value = UiState(
                    loading = false,
                    error = false,
                    lineup = lineup,
                    member = member,
                )
            } catch (e: Exception) {
                android.util.Log.w(
                    "LineupExtractedBuildDetail",
                    "加载阵容详情失败 lineupId=$lineupId: ${e.message}",
                )
                _uiState.value = UiState(loading = false, error = true)
            }
        }
    }
}
