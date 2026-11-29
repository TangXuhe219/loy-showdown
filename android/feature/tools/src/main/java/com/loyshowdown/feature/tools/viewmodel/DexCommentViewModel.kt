package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.DexComment
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.SocialRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 图鉴评论 ViewModel（对齐 Flutter DexCommentSectionWidget / dexCommentsProvider，ADR-024）。
 *
 * 数据流：
 * - [loadComments] 加载评论区列表（targetType='pet'，targetId=家族键，匿名可浏览）
 * - [postComment] 发表评论 / [toggleLike] / [toggleDislike] / [deleteComment]
 *   均需登录（token 为 null 时抛错，actionMessage 提示「请先登录」）
 * - 交互成功（发评/点赞/点踩/删除）后自动刷新评论列表，保持个性化状态（likedByMe 等）一致
 * - 通过 StateFlow 暴露给 UI 层；登录态前置判断用 [isLoggedIn]（同步读本地会话）
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow、非阻塞协程）
 */
@HiltViewModel
class DexCommentViewModel @Inject constructor(
    private val socialRepository: SocialRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {

    /** UI 状态：加载中、评论列表、错误信息、操作结果提示（SnackBar 消费）。 */
    data class UiState(
        val isLoading: Boolean = false,
        val comments: List<DexComment> = emptyList(),
        val error: String? = null,
        /** 操作结果提示（评论成功/失败/请先登录），SnackBar 展示后经 consumeActionMessage 清除。 */
        val actionMessage: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 当前已加载的评论目标（幂等去重：同目标不重复加载）。 */
    private var loadedTarget: Pair<String, String>? = null

    /**
     * 当前是否已登录（评论区发评论/点赞前置判断）。
     *
     * 同步读取本地会话（SharedPreferences），无需协程；
     * 由 UI 在交互前调用，未登录时弹登录引导对话框（对齐 Flutter isAuthenticatedProvider）。
     */
    fun isLoggedIn(): Boolean = authRepository.isLoggedIn()

    /** 当前登录账号 id（B4-8 删除按钮「仅作者本人」判据；未登录 null）。 */
    fun currentAccountId(): String? = authRepository.currentAccountId()

    /**
     * 加载图鉴评论列表（幂等：同目标仅首次触发，切换目标自动重载）。
     *
     * @param targetType 目标类型（'pet' | 'skill'）
     * @param targetId 目标 ID（pet=家族键，skill=技能稳定键）
     */
    fun loadComments(targetType: String, targetId: String) {
        if (loadedTarget == targetType to targetId) return
        loadedTarget = targetType to targetId
        Log.d("LoyShowdown", "[DexCommentViewModel.loadComments] targetType=$targetType, targetId=$targetId")
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            try {
                val token = authRepository.getAccessTokenValue()
                val comments = socialRepository.getDexComments(targetType, targetId, token)
                _uiState.value = _uiState.value.copy(isLoading = false, comments = comments)
                Log.i("LoyShowdown", "[DexCommentViewModel] 评论加载完成: count=${comments.size}")
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[DexCommentViewModel] 评论加载失败，降级空列表: $e")
                _uiState.value = _uiState.value.copy(isLoading = false, error = e.message)
            }
        }
    }

    /**
     * 发表评论（需登录；token 缺失抛错提示登录）。
     *
     * @param content 评论内容
     * @param parentCommentId 非 null 时为二级回复（评论区暂未接入回复入口，保留参数对齐服务端契约）
     */
    fun postComment(content: String, parentCommentId: String? = null) {
        val (targetType, targetId) = loadedTarget ?: return
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再发表评论")
                socialRepository.postDexComment(targetType, targetId, content, parentCommentId, token)
                refreshComments()
                _uiState.value = _uiState.value.copy(actionMessage = "评论成功")
                Log.i("LoyShowdown", "[DexCommentViewModel] 评论成功")
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[DexCommentViewModel] 评论失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message ?: "评论失败")
            }
        }
    }

    /** 切换点赞状态（需登录）。 */
    fun toggleLike(commentId: String) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再点赞")
                socialRepository.toggleDexCommentLike(commentId, token)
                refreshComments()
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[DexCommentViewModel] 点赞失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message ?: "操作失败")
            }
        }
    }

    /** 切换点踩状态（需登录）。 */
    fun toggleDislike(commentId: String) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再点踩")
                socialRepository.toggleDexCommentDislike(commentId, token)
                refreshComments()
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[DexCommentViewModel] 点踩失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message ?: "操作失败")
            }
        }
    }

    /** 删除自己的评论（作者软删除，需登录）。 */
    fun deleteComment(commentId: String) {
        val (targetType, targetId) = loadedTarget ?: return
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再删除")
                socialRepository.deleteDexComment(commentId, token)
                refreshComments()
                _uiState.value = _uiState.value.copy(actionMessage = "删除成功")
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[DexCommentViewModel] 删除失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message ?: "删除失败")
            }
        }
    }

    /** 消费操作结果提示（SnackBar 展示后调用，防止重复弹出）。 */
    fun consumeActionMessage() {
        _uiState.value = _uiState.value.copy(actionMessage = null)
    }

    /** 重新拉取当前目标的评论列表（交互成功后保持个性化状态一致）。 */
    private suspend fun refreshComments() {
        val (targetType, targetId) = loadedTarget ?: return
        val token = authRepository.getAccessTokenValue()
        val comments = socialRepository.getDexComments(targetType, targetId, token)
        _uiState.value = _uiState.value.copy(comments = comments)
    }
}
