package com.loyshowdown.feature.social.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.CommunityProposal
import com.loyshowdown.core.data.model.CommunityTimelineEvent
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.CommunityProposalRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * 社区提案 ViewModel（B4-6，对齐 Web ProposalPage 单页三态：列表/详情/内嵌新建表单）。
 *
 * ## 实际实现效果
 * - **列表**：GET /proposals（匿名可）；「我的」tab 客户端过滤（对齐 Web，勿调 /proposals/mine）。
 * - **新建**：POST /proposals（登录门；服务端 status 恒 draft），成功后置顶刷新。
 * - **详情**：选中 id 切态，拉详情 + 时间线；投票幂等改票（成功重拉详情+时间线刷新计数，
 *   无本地投票态缓存——服务端无「我是否已投」端点，对齐 Web 不做本地猜测）。
 * - **登录门**：未登录点新建/投票置 [UiState.loginRequiredAction]，UI 弹「前往登录」确认框。
 * - 新建后服务端 status 恒 draft；任何状态均可投票（Web 同口径，无按状态禁投）。
 */
@HiltViewModel
class CommunityProposalViewModel @Inject constructor(
    private val repository: CommunityProposalRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {

    data class UiState(
        val isLoading: Boolean = true,
        val isRefreshing: Boolean = false,
        val proposals: List<CommunityProposal> = emptyList(),
        /** true = 「我的」tab（客户端按作者过滤，未登录显示锁态）。 */
        val myTab: Boolean = false,
        /** 列表态内嵌新建表单展开（对齐 Web showCreate）。 */
        val showCreate: Boolean = false,
        /** 详情态提案 id（非 null = 详情态）。 */
        val selectedId: String? = null,
        val detail: CommunityProposal? = null,
        val detailLoading: Boolean = false,
        val timeline: List<CommunityTimelineEvent> = emptyList(),
        /** 投票请求中（防连点）。 */
        val voting: Boolean = false,
        /** 新建提交中。 */
        val submitting: Boolean = false,
        val error: String? = null,
        /** 单次性操作提示（SnackBar 用；发布成功/已投票等）。 */
        val actionMessage: String? = null,
        /** 非空 = 未登录点互动，UI 弹「前往登录」引导，消费后清除。 */
        val loginRequiredAction: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 是否已登录（登录门判断用）。 */
    val isLoggedIn: Boolean
        get() = authRepository.getAccessTokenValue() != null

    /** 当前登录账号 id（「我的」tab 过滤用；未登录 null）。 */
    private fun currentAccountId(): String? = runCatching {
        authRepository.localSession()?.account?.id
    }.getOrNull()

    init {
        load()
    }

    /** 加载提案列表（首载/下拉刷新共用）。 */
    fun load() {
        viewModelScope.launch {
            val hasData = _uiState.value.proposals.isNotEmpty()
            _uiState.update {
                it.copy(isLoading = !hasData, isRefreshing = hasData, error = null)
            }
            try {
                val list = repository.listProposals()
                _uiState.update { it.copy(isLoading = false, isRefreshing = false, proposals = list, error = null) }
            } catch (e: Exception) {
                _uiState.update { it.copy(isLoading = false, isRefreshing = false, error = e.message) }
            }
        }
    }

    /** 切「全部/我的」tab（我的 = 客户端按作者过滤，对齐 Web）。 */
    fun setMyTab(mine: Boolean) {
        _uiState.update { it.copy(myTab = mine) }
    }

    /** 展开/收起新建表单。 */
    fun toggleCreate(show: Boolean) {
        _uiState.update { it.copy(showCreate = show) }
    }

    /**
     * 提交提案（登录门；trim 非空校验——服务端零校验，前端是唯一防线，对齐 Web）。
     * 成功：收表单 + 新提案置顶 + SnackBar 提示。
     */
    fun submitProposal(title: String, content: String, category: String) {
        val t = title.trim()
        val c = content.trim()
        if (t.isEmpty() || c.isEmpty()) {
            _uiState.update { it.copy(actionMessage = "标题和内容不能为空") }
            return
        }
        if (!isLoggedIn) {
            _uiState.update { it.copy(loginRequiredAction = "发布提案") }
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(submitting = true) }
            try {
                val created = repository.createProposal(t, c, category)
                _uiState.update {
                    it.copy(
                        submitting = false,
                        showCreate = false,
                        proposals = listOf(created) + it.proposals,
                        actionMessage = "提案已发布",
                    )
                }
            } catch (e: Exception) {
                _uiState.update { it.copy(submitting = false, actionMessage = e.message) }
            }
        }
    }

    /** 进入详情态（拉详情 + 时间线）。 */
    fun selectProposal(id: String) {
        _uiState.update { it.copy(selectedId = id, detailLoading = true, timeline = emptyList()) }
        viewModelScope.launch {
            try {
                val detail = repository.getProposal(id)
                val timeline = runCatching { repository.getTimeline(id) }.getOrDefault(emptyList())
                _uiState.update { it.copy(detailLoading = false, detail = detail, timeline = timeline) }
            } catch (e: Exception) {
                _uiState.update { it.copy(detailLoading = false, error = e.message) }
            }
        }
    }

    /** 返回列表态（清详情）。 */
    fun backToList() {
        _uiState.update { it.copy(selectedId = null, detail = null, timeline = emptyList()) }
    }

    /**
     * 投票（登录门；幂等改票——成功后重拉详情+时间线刷新计数，对齐 Web）。
     * @param vote true=赞成 / false=反对
     */
    fun vote(vote: Boolean) {
        val id = _uiState.value.selectedId ?: return
        if (!isLoggedIn) {
            _uiState.update { it.copy(loginRequiredAction = "投票") }
            return
        }
        if (_uiState.value.voting) return
        viewModelScope.launch {
            _uiState.update { it.copy(voting = true) }
            try {
                repository.vote(id, vote)
                val detail = runCatching { repository.getProposal(id) }.getOrNull()
                val timeline = runCatching { repository.getTimeline(id) }.getOrDefault(emptyList())
                _uiState.update {
                    it.copy(
                        voting = false,
                        detail = detail ?: it.detail,
                        timeline = timeline,
                        actionMessage = if (vote) "已投赞成票" else "已投反对票",
                    )
                }
            } catch (e: Exception) {
                _uiState.update { it.copy(voting = false, actionMessage = e.message) }
            }
        }
    }

    /** 清单次性操作提示。 */
    fun clearActionMessage() {
        _uiState.update { it.copy(actionMessage = null) }
    }

    /** 清登录引导（UI 弹框取消时）。 */
    fun clearLoginRequired() {
        _uiState.update { it.copy(loginRequiredAction = null) }
    }

    /** 「我的」tab 数据源：按当前账号过滤（未登录返回空——UI 显示锁态）。 */
    fun myProposals(all: List<CommunityProposal>): List<CommunityProposal> {
        val accountId = currentAccountId() ?: return emptyList()
        return all.filter { it.authorId == accountId }
    }
}
