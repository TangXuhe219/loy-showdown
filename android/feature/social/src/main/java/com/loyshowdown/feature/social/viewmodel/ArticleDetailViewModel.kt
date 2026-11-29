package com.loyshowdown.feature.social.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.SharedLineupComment
import com.loyshowdown.core.data.repository.ArticleRepository
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.core.ui.components.GameEmbedData
import com.google.gson.JsonObject
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 文章详情 ViewModel —— 文章正文 + 互动（点赞/点踩/分享/浏览）+ 评论（点赞/点踩/删除/举报拉黑）。
 *
 * 实际实现效果（2026-08-23 对齐服务端 article_routes.dart 真实端点）：
 * - 加载：GET /social/articles/{id}（optionalAuth）→ 解析 article/tags/comments/interactions，
 *   isLiked/isDisliked 来自 interactions 数组（匿名为空 → false），isAuthor 按登录账号对比作者
 * - 浏览：进入页面即调 POST /social/articles/{id}/view（尽力而为，失败静默）
 * - 点赞/点踩：POST /social/articles/{id}/like|dislike（toggle，需登录，未登录触发登录引导）
 * - 分享：调 POST /social/articles/{id}/share（尽力而为）+ 系统分享面板
 * - 评论：GET/POST /social/articles/{id}/comments、DELETE /social/article-comments/{id}、
 *   POST /social/article-comments/{id}/like|dislike、拉黑 POST /social/blacklist/{userId}
 * - 删除文章：DELETE /social/articles/{id}（仅作者）
 *
 * 登录引导：[loginRequiredAction] 非空时 UI 弹「登录后X」对话框（对齐 Flutter _requireLogin）。
 * 拉黑确认：[blockCandidate] 非空时 UI 弹二次确认对话框（对齐 Flutter _onBlockCommentAuthor）。
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class ArticleDetailViewModel @Inject constructor(
    private val articleRepository: ArticleRepository,
    private val authRepository: AuthRepository,
    private val socialRepository: SocialRepository,
    /** B58：正文资源引用（pet/skill）点击 → uid 优先/名称兜底解析详情路由。 */
    private val petRepository: PetRepository,
) : ViewModel() {

    /** 拉黑确认候选人（UI 二次确认后调 [blockUser]）。 */
    data class BlockCandidate(val userId: String, val userName: String)

    data class UiState(
        val isLoading: Boolean = true,
        val article: JsonObject? = null,
        val comments: List<SharedLineupComment> = emptyList(),
        val error: String? = null,
        val actionMessage: String? = null,
        val isLiked: Boolean = false,
        val isDisliked: Boolean = false,
        val likeCount: Int = 0,
        val dislikeCount: Int = 0,
        val isAuthor: Boolean = false,
        val isDeleting: Boolean = false,
        /** 删除成功置位：UI 提示后返回上一页（对齐 Flutter deleteArticle 后 Navigator.pop）。 */
        val deleted: Boolean = false,
        /** 非空时 UI 弹登录引导对话框（未登录点互动），消费后清除。 */
        val loginRequiredAction: String? = null,
        /** 非空时 UI 弹拉黑二次确认对话框，消费后清除。 */
        val blockCandidate: BlockCandidate? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 已加载的文章 ID（评论/互动操作需要）。 */
    private var loadedArticleId: String? = null

    /** 当前登录账号 ID（作者判断用，暴露给 Screen 的删除权限判断）。 */
    val currentAccountId: String?
        get() = authRepository.localSession()?.account?.id

    fun loadArticle(articleId: String) {
        loadedArticleId = articleId
        viewModelScope.launch {
            _uiState.value = UiState(isLoading = true)
            try {
                val token = authRepository.getAccessTokenValue()
                val body = articleRepository.getArticleDetail(articleId, token)
                val article = body.getAsJsonObjectOrNull("article")
                // 互动状态：interactions 数组（如 ["like"]），匿名返回空 → false。
                val interactions = body.getAsJsonArrayOrNull("interactions")
                    ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                    .orEmpty()
                val isLiked = "like" in interactions
                val isDisliked = "dislike" in interactions
                val isAuthor = token != null &&
                    article?.getStringOrNull("author_account_id") == currentAccountId

                // 评论加载失败降级为空列表（不阻塞正文展示）
                val comments = try {
                    articleRepository.getArticleComments(articleId, token)
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[ArticleDetailVM] 评论加载失败，降级空列表: $e")
                    emptyList()
                }
                _uiState.value = UiState(
                    isLoading = false,
                    article = article,
                    comments = comments,
                    isLiked = isLiked,
                    isDisliked = isDisliked,
                    likeCount = article?.getIntOr("like_count", 0) ?: 0,
                    dislikeCount = article?.getIntOr("dislike_count", 0) ?: 0,
                    isAuthor = isAuthor,
                )
                // 进入页面即记录浏览（尽力而为，失败静默，对齐 Flutter recordView）。
                recordView(articleId)
                Log.i("LoyShowdown", "[ArticleDetailVM] 文章+${comments.size} 条评论加载成功")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ArticleDetailVM] 加载失败: $e")
                _uiState.value = UiState(isLoading = false, error = e.message)
            }
        }
    }

    // ── 互动 ──

    /** 记录浏览 POST /social/articles/{id}/view（尽力而为，失败静默）。 */
    fun recordView(articleId: String) {
        viewModelScope.launch {
            runCatching { articleRepository.recordArticleView(articleId) }
                .onFailure { Log.w("LoyShowdown", "[ArticleDetailVM] 记录浏览失败: $it") }
        }
    }

    /** 点赞 toggle（未登录弹登录引导，对齐 Flutter _onToggleLike）。 */
    fun toggleLike() {
        val articleId = loadedArticleId ?: return
        val token = requireLoginOrGuide("点赞") ?: return
        viewModelScope.launch {
            try {
                val liked = articleRepository.toggleArticleLike(articleId, token)
                _uiState.value = _uiState.value.copy(
                    isLiked = liked,
                    // 点踩互斥：点赞时若已点踩则取消点踩。
                    isDisliked = if (liked) false else _uiState.value.isDisliked,
                    likeCount = _uiState.value.likeCount + if (liked) 1 else -1,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ArticleDetailVM] 点赞失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message)
            }
        }
    }

    /** 点踩 toggle（未登录弹登录引导）。 */
    fun toggleDislike() {
        val articleId = loadedArticleId ?: return
        val token = requireLoginOrGuide("点踩") ?: return
        viewModelScope.launch {
            try {
                val disliked = articleRepository.toggleArticleDislike(articleId, token)
                _uiState.value = _uiState.value.copy(
                    isDisliked = disliked,
                    // 点赞互斥：点踩时若已点赞则取消点赞。
                    isLiked = if (disliked) false else _uiState.value.isLiked,
                    dislikeCount = _uiState.value.dislikeCount + if (disliked) 1 else -1,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ArticleDetailVM] 点踩失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message)
            }
        }
    }

    /** 记录分享 POST /social/articles/{id}/share（尽力而为，登录态异步调用，失败静默）。 */
    fun recordShare(articleId: String) {
        viewModelScope.launch {
            val token = authRepository.getAccessTokenValue()
            runCatching { articleRepository.recordArticleShare(articleId, token) }
                .onFailure { Log.w("LoyShowdown", "[ArticleDetailVM] 记录分享失败: $it") }
        }
    }

    /** 删除文章（仅作者；成功后 [deleted] 置位由 UI 返回）。 */
    fun deleteArticle() {
        val articleId = loadedArticleId ?: return
        val token = authRepository.getAccessTokenValue() ?: return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isDeleting = true, error = null)
            try {
                articleRepository.deleteArticle(articleId, token)
                _uiState.value = _uiState.value.copy(isDeleting = false, deleted = true)
                Log.i("LoyShowdown", "[ArticleDetailVM] 文章删除成功")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ArticleDetailVM] 删除失败: $e")
                _uiState.value = _uiState.value.copy(isDeleting = false, actionMessage = e.message)
            }
        }
    }

    // ── 评论 ──

    /** 发评论（支持回复；未登录弹登录引导）。 */
    fun postComment(content: String, parentCommentId: String?) {
        val articleId = loadedArticleId ?: return
        val token = requireLoginOrGuide("评论") ?: return
        viewModelScope.launch {
            try {
                articleRepository.addArticleComment(articleId, content, parentCommentId, token)
                // 成功后刷新评论列表
                val comments = articleRepository.getArticleComments(articleId, authRepository.getAccessTokenValue())
                _uiState.value = _uiState.value.copy(
                    comments = comments,
                    actionMessage = "评论成功",
                )
                Log.i("LoyShowdown", "[ArticleDetailVM] 评论成功")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ArticleDetailVM] 评论失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message)
            }
        }
    }

    /** 评论点赞 toggle（未登录弹登录引导；成功后本地乐观更新 likedByMe/计数）。 */
    fun toggleCommentLike(commentId: String) {
        val token = requireLoginOrGuide("点赞") ?: return
        viewModelScope.launch {
            try {
                val liked = articleRepository.toggleArticleCommentLike(commentId, token)
                updateCommentInteraction(commentId, liked = liked)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ArticleDetailVM] 评论点赞失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message)
            }
        }
    }

    /** 评论点踩 toggle（未登录弹登录引导；与点赞互斥）。 */
    fun toggleCommentDislike(commentId: String) {
        val token = requireLoginOrGuide("点踩") ?: return
        viewModelScope.launch {
            try {
                val disliked = articleRepository.toggleArticleCommentDislike(commentId, token)
                updateCommentInteraction(commentId, disliked = disliked)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ArticleDetailVM] 评论点踩失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message)
            }
        }
    }

    /**
     * 举报评论（B4-2 接真实端点 POST /comments/report：{comment_id, reason} → {reported:true}；
     * 对齐 Web api/commentReport.ts，服务端复用 feedback 表落库）。未登录先弹登录引导。
     */
    fun reportComment(commentId: String, reason: String) {
        val token = requireLoginOrGuide("举报") ?: return
        val trimmed = reason.trim()
        if (trimmed.isEmpty()) {
            _uiState.value = _uiState.value.copy(actionMessage = "请填写举报理由")
            return
        }
        viewModelScope.launch {
            try {
                articleRepository.reportComment(commentId, trimmed, token)
                _uiState.value = _uiState.value.copy(actionMessage = "已提交举报，感谢反馈")
                Log.i("LoyShowdown", "[ArticleDetailVM] 举报提交成功 commentId=$commentId")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ArticleDetailVM] 举报失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message)
            }
        }
    }

    /** 删除评论（仅作者；成功后刷新评论列表）。 */
    fun deleteComment(commentId: String) {
        val token = authRepository.getAccessTokenValue() ?: run {
            _uiState.value = _uiState.value.copy(loginRequiredAction = "删除评论")
            return
        }
        val articleId = loadedArticleId ?: return
        viewModelScope.launch {
            try {
                articleRepository.deleteArticleComment(commentId, token)
                val comments = articleRepository.getArticleComments(articleId, authRepository.getAccessTokenValue())
                _uiState.value = _uiState.value.copy(comments = comments, actionMessage = "评论已删除")
                Log.i("LoyShowdown", "[ArticleDetailVM] 评论删除成功")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ArticleDetailVM] 评论删除失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message)
            }
        }
    }

    /** 拉黑评论作者（UI 二次确认后调用，对齐 Flutter _onBlockCommentAuthor）。 */
    fun blockUser(userId: String) {
        val token = authRepository.getAccessTokenValue() ?: run {
            _uiState.value = _uiState.value.copy(loginRequiredAction = "拉黑")
            return
        }
        viewModelScope.launch {
            try {
                socialRepository.blockUser(userId, token)
                _uiState.value = _uiState.value.copy(actionMessage = "已拉黑")
                Log.i("LoyShowdown", "[ArticleDetailVM] 拉黑成功 userId=$userId")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[ArticleDetailVM] 拉黑失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message)
            }
        }
    }

    // ── UI 状态消费 ──

    /** 请求拉黑确认（设置候选，UI 弹对话框）。 */
    fun requestBlockConfirmation(userId: String, userName: String) {
        if (authRepository.getAccessTokenValue() == null) {
            _uiState.value = _uiState.value.copy(loginRequiredAction = "拉黑")
            return
        }
        _uiState.value = _uiState.value.copy(blockCandidate = BlockCandidate(userId, userName))
    }

    /** 清除操作提示（UI 展示 SnackBar 后调用）。 */
    fun consumeActionMessage() {
        _uiState.value = _uiState.value.copy(actionMessage = null)
    }

    /** 清除登录引导状态（UI 弹对话框后调用）。 */
    fun consumeLoginRequired() {
        _uiState.value = _uiState.value.copy(loginRequiredAction = null)
    }

    /** 清除拉黑确认状态（UI 弹对话框后调用）。 */
    fun consumeBlockCandidate() {
        _uiState.value = _uiState.value.copy(blockCandidate = null)
    }

    /**
     * 正文资源引用（B58）点击 → 详情路由解析（对齐 Web deep-link：pet=`pets/{formUid}`
     * 定位卡片所示形态；skill=`skill/{id}`）。解析失败返回 null（UI 静默不跳转，
     * 引用卡片仍可展示，不阻塞阅读——对齐 Web navigateToKind 失败静默）。
     */
    suspend fun resolveGameEmbedRoute(embed: GameEmbedData): String? {
        if (embed.kind != GameEmbedData.KIND_PET && embed.kind != GameEmbedData.KIND_SKILL) return null
        petRepository.initialize()
        return when (embed.kind) {
            GameEmbedData.KIND_PET ->
                petRepository.resolveFormForEmbed(embed.formUid, embed.name, embed.formName)
                    ?.let { "pets/${it.id}" }
            else -> petRepository.findSkillIdForEmbed(embed.formUid, embed.name)?.let { "skill/$it" }
        }
    }

    // ── 辅助 ──

    /** 互动前登录检查：已登录返回 token，未登录设置登录引导并返回 null。 */
    private fun requireLoginOrGuide(actionName: String): String? {
        val token = authRepository.getAccessTokenValue()
        if (token == null) {
            _uiState.value = _uiState.value.copy(loginRequiredAction = actionName)
            return null
        }
        return token
    }

    /** 本地乐观更新单条评论的点赞/点踩状态（顶层 + 二级回复递归匹配）。 */
    private fun updateCommentInteraction(commentId: String, liked: Boolean? = null, disliked: Boolean? = null) {
        fun updateOne(c: SharedLineupComment): SharedLineupComment {
            val isTarget = c.id == commentId
            val replies = c.replies.map { updateOne(it) }
            if (!isTarget) return if (replies != c.replies) c.copy(replies = replies) else c
            val likeDelta = when (liked) {
                true -> if (c.likedByMe) 0 else 1
                false -> if (c.likedByMe) -1 else 0
                null -> 0
            }
            val dislikeDelta = when (disliked) {
                true -> if (c.dislikedByMe) 0 else 1
                false -> if (c.dislikedByMe) -1 else 0
                null -> 0
            }
            return c.copy(
                likedByMe = liked ?: c.likedByMe,
                dislikedByMe = disliked ?: c.dislikedByMe,
                likeCount = (c.likeCount + likeDelta).coerceAtLeast(0),
                dislikeCount = (c.dislikeCount + dislikeDelta).coerceAtLeast(0),
                replies = replies,
            )
        }
        _uiState.value = _uiState.value.copy(comments = _uiState.value.comments.map { updateOne(it) })
    }

    // ── JsonObject 安全读取 ──

    private fun JsonObject.getAsJsonObjectOrNull(key: String): JsonObject? =
        if (has(key) && get(key).isJsonObject) getAsJsonObject(key) else null

    private fun JsonObject.getAsJsonArrayOrNull(key: String): com.google.gson.JsonArray? =
        if (has(key) && get(key).isJsonArray) getAsJsonArray(key) else null

    private fun JsonObject.getStringOrNull(key: String): String? =
        if (has(key) && !get(key).isJsonNull && get(key).isJsonPrimitive) get(key).asString else null

    private fun JsonObject.getIntOr(key: String, default: Int): Int =
        if (has(key) && !get(key).isJsonNull) runCatching { get(key).asInt }.getOrDefault(default) else default
}
