package com.loyshowdown.feature.social.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.JsonObject
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.MessageRepository
import com.loyshowdown.core.data.repository.SocialRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 社交功能 ViewModel —— 通讯录（关注列表）、关注/粉丝列表、关注/取消关注。
 *
 * 实际实现效果（2026-08-23 接通真实服务端）：
 * - 通讯录：GET /social/profiles/{我的账号ID}/following（分页 + 下拉刷新 + footer）
 * - 关注/粉丝列表：GET /social/profiles/{id}/following|followers（分页）
 * - 关注/取消关注：POST/DELETE /social/profiles/{id}/follow
 * - 未登录时返回空列表并置 error「请先登录」（UI 展示登录引导）
 * - 互动通知（新增粉丝/收到喜欢）由 MessageViewModel 提供（notification_routes.dart）
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class SocialViewModel @Inject constructor(
    private val socialRepository: SocialRepository,
    private val messageRepository: MessageRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {

    // ── UI 数据类 ──

    /** 联系人 UI 模型（通讯录 = 我关注的用户）。 */
    data class ContactUi(
        val id: String,
        val username: String,
        /** 在线状态：服务端无该字段，保留字段位（默认空字符串）。 */
        val status: String = "",
        /** 头像 URL（真实头像，空则 UI 用首字占位）。 */
        val avatarUrl: String? = null,
        /**
         * 关注时间（ISO-8601，对齐 Flutter ContactItem.followedAt）。
         * 空字符串时不显示「关注于 …」副标题。
         */
        val followedAt: String = "",
    )

    /** 关注/粉丝用户 UI 模型。 */
    data class FollowUserUi(
        val id: String,
        val username: String,
        val bio: String,
        /** 关系：following / follower / mutual / none。 */
        val relation: String,
        /** 头像 URL（真实头像）。 */
        val avatarUrl: String? = null,
    )

    // ── UI 状态 ──

    data class UiState(
        val contacts: List<ContactUi> = emptyList(),
        val following: List<FollowUserUi> = emptyList(),
        val followers: List<FollowUserUi> = emptyList(),
        val isLoading: Boolean = false,
        val isRefreshing: Boolean = false,
        val isLoadingMore: Boolean = false,
        val error: String? = null,
        val searchQuery: String = "",
        val hasMoreContacts: Boolean = false,
        val hasMoreFollowing: Boolean = false,
        val hasMoreFollowers: Boolean = false,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    // 分页游标（主线程访问）。
    private var contactPage = 1
    private var followingPage = 1
    private var followerPage = 1

    /** 当前登录用户账号 ID（通讯录查询对象）。 */
    private val myAccountId: String? = authRepository.localSession()?.account?.id

    // ── 公开方法 ──

    /**
     * 加载通讯录（我关注的用户列表）。
     *
     * 数据源：GET /social/profiles/{我的账号ID}/following。
     *
     * @param refresh true=重新拉第一页（下拉刷新）；false=由 [loadMoreContacts] 使用。
     */
    fun loadContacts(refresh: Boolean = true) {
        viewModelScope.launch {
            val accountId = myAccountId ?: run {
                _uiState.value = _uiState.value.copy(
                    isLoading = false, isRefreshing = false, contacts = emptyList(),
                    error = "请先登录",
                )
                return@launch
            }
            val token = authRepository.getAccessTokenValue()
            if (token.isNullOrBlank()) {
                _uiState.value = _uiState.value.copy(
                    isLoading = false, isRefreshing = false, contacts = emptyList(),
                    error = "请先登录",
                )
                return@launch
            }
            if (refresh) {
                contactPage = 1
                val hasData = _uiState.value.contacts.isNotEmpty()
                // 已有数据 → 下拉刷新态（isRefreshing）；无数据 → 首屏加载态（isLoading）。
                _uiState.value = _uiState.value.copy(
                    isLoading = !hasData, isRefreshing = hasData, error = null,
                )
            } else {
                _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            }
            try {
                val result = socialRepository.getFollowing(accountId, page = contactPage, token = token)
                val list = result.users.map { u ->
                    ContactUi(
                        id = u.accountId,
                        username = u.username,
                        avatarUrl = u.avatarUrl,
                        followedAt = u.followedAt,
                    )
                }
                _uiState.value = if (refresh) {
                    _uiState.value.copy(
                        isRefreshing = false, isLoading = false,
                        contacts = list, hasMoreContacts = list.size >= PAGE_SIZE, error = null,
                    )
                } else {
                    _uiState.value.copy(
                        isLoading = false,
                        contacts = _uiState.value.contacts + list,
                        hasMoreContacts = list.size >= PAGE_SIZE, error = null,
                    )
                }
                Log.d("LoyShowdown", "[SocialVM] 通讯录加载完成: ${list.size} 条")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[SocialVM] 加载通讯录失败: $e")
                _uiState.value = _uiState.value.copy(
                    isLoading = false, isRefreshing = false, error = e.message,
                )
            }
        }
    }

    /** 分页加载更多通讯录（底部 footer 触发）。 */
    fun loadMoreContacts() {
        if (!_uiState.value.hasMoreContacts || _uiState.value.isLoadingMore) return
        contactPage += 1
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoadingMore = true, error = null)
            try {
                val accountId = myAccountId ?: return@launch
                val token = authRepository.getAccessTokenValue() ?: return@launch
                val result = socialRepository.getFollowing(accountId, page = contactPage, token = token)
                val list = result.users.map { u ->
                    ContactUi(
                        id = u.accountId,
                        username = u.username,
                        avatarUrl = u.avatarUrl,
                        followedAt = u.followedAt,
                    )
                }
                _uiState.value = _uiState.value.copy(
                    isLoadingMore = false,
                    contacts = _uiState.value.contacts + list,
                    hasMoreContacts = list.size >= PAGE_SIZE,
                )
            } catch (e: Exception) {
                contactPage -= 1
                _uiState.value = _uiState.value.copy(isLoadingMore = false, error = e.message)
            }
        }
    }

    /**
     * 加载指定用户的关注列表。
     *
     * 数据源：GET /social/profiles/{userId}/following。
     */
    fun loadFollowing(userId: String, refresh: Boolean = true) {
        viewModelScope.launch {
            val token = authRepository.getAccessTokenValue()
            if (userId.isBlank() || token.isNullOrBlank()) {
                _uiState.value = _uiState.value.copy(
                    isLoading = false, following = emptyList(), error = "请先登录",
                )
                return@launch
            }
            if (refresh) {
                followingPage = 1
                _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            } else {
                _uiState.value = _uiState.value.copy(isLoadingMore = true, error = null)
            }
            try {
                val result = socialRepository.getFollowing(userId, page = followingPage, token = token)
                val list = result.users.map { u ->
                    FollowUserUi(
                        id = u.accountId,
                        username = u.username,
                        bio = "",
                        relation = if (u.isFollowing) "following" else "none",
                        avatarUrl = u.avatarUrl,
                    )
                }
                _uiState.value = if (refresh) {
                    _uiState.value.copy(
                        isLoading = false, isLoadingMore = false,
                        following = list, hasMoreFollowing = list.size >= PAGE_SIZE, error = null,
                    )
                } else {
                    _uiState.value.copy(
                        isLoadingMore = false,
                        following = _uiState.value.following + list,
                        hasMoreFollowing = list.size >= PAGE_SIZE, error = null,
                    )
                }
                Log.d("LoyShowdown", "[SocialVM] 关注列表加载完成: ${list.size} 条")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[SocialVM] 加载关注列表失败: $e")
                _uiState.value = _uiState.value.copy(isLoading = false, isLoadingMore = false, error = e.message)
            }
        }
    }

    /**
     * 加载指定用户的粉丝列表。
     *
     * 数据源：GET /social/profiles/{userId}/followers。
     */
    fun loadFollowers(userId: String, refresh: Boolean = true) {
        viewModelScope.launch {
            val token = authRepository.getAccessTokenValue()
            if (userId.isBlank() || token.isNullOrBlank()) {
                _uiState.value = _uiState.value.copy(
                    isLoading = false, followers = emptyList(), error = "请先登录",
                )
                return@launch
            }
            if (refresh) {
                followerPage = 1
                _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            } else {
                _uiState.value = _uiState.value.copy(isLoadingMore = true, error = null)
            }
            try {
                val result = socialRepository.getFollowers(userId, page = followerPage, token = token)
                val list = result.users.map { u ->
                    FollowUserUi(
                        id = u.accountId,
                        username = u.username,
                        bio = "",
                        relation = if (u.isFollowing) "mutual" else "follower",
                        avatarUrl = u.avatarUrl,
                    )
                }
                _uiState.value = if (refresh) {
                    _uiState.value.copy(
                        isLoading = false, isLoadingMore = false,
                        followers = list, hasMoreFollowers = list.size >= PAGE_SIZE, error = null,
                    )
                } else {
                    _uiState.value.copy(
                        isLoadingMore = false,
                        followers = _uiState.value.followers + list,
                        hasMoreFollowers = list.size >= PAGE_SIZE, error = null,
                    )
                }
                Log.d("LoyShowdown", "[SocialVM] 粉丝列表加载完成: ${list.size} 条")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[SocialVM] 加载粉丝列表失败: $e")
                _uiState.value = _uiState.value.copy(isLoading = false, isLoadingMore = false, error = e.message)
            }
        }
    }

    /**
     * 关注用户 POST /social/profiles/{userId}/follow。
     *
     * 用于「新增粉丝」页回关：成功后乐观更新互关状态。
     */
    fun followUser(userId: String) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再关注")
                socialRepository.followUser(userId, token)
                Log.d("LoyShowdown", "[SocialVM] 关注成功: userId=$userId")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[SocialVM] 关注失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
            }
        }
    }

    /**
     * 取消关注 DELETE /social/profiles/{userId}/follow。
     */
    fun unfollowUser(userId: String) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再取消关注")
                socialRepository.unfollowUser(userId, token)
                Log.d("LoyShowdown", "[SocialVM] 取消关注成功: userId=$userId")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[SocialVM] 取消关注失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
            }
        }
    }

    /**
     * 切换关注状态（关注/取消关注，兼容既有调用方）。
     *
     * 实际实现效果（2026-08-23）：改走 POST/DELETE /social/profiles/{id}/follow，
     * 并在 following/followers 本地列表做关系乐观更新。
     */
    fun toggleFollow(userId: String) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再关注")
                // 从本地列表判断当前关系：following 列表里是「已关注」则取消，否则关注。
                val currentRelation = _uiState.value.following.firstOrNull { it.id == userId }?.relation
                if (currentRelation == "following") {
                    socialRepository.unfollowUser(userId, token)
                } else {
                    socialRepository.followUser(userId, token)
                }

                // 乐观更新：在 following 列表中切换关注状态。
                val updated = _uiState.value.following.map { user ->
                    if (user.id == userId) {
                        val newRelation = if (user.relation == "following") "none" else "following"
                        user.copy(relation = newRelation)
                    } else user
                }
                _uiState.value = _uiState.value.copy(following = updated)

                // 同步更新 followers 列表中的关系。
                val updatedFollowers = _uiState.value.followers.map { user ->
                    if (user.id == userId) {
                        val newRelation = when (user.relation) {
                            "follower" -> "mutual"
                            "mutual" -> "follower"
                            else -> user.relation
                        }
                        user.copy(relation = newRelation)
                    } else user
                }
                _uiState.value = _uiState.value.copy(followers = updatedFollowers)

                Log.d("LoyShowdown", "[SocialVM] 切换关注状态: userId=$userId")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[SocialVM] 切换关注失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
            }
        }
    }

    /**
     * 设置搜索查询（本地过滤，不发起网络请求）。
     */
    fun setSearchQuery(query: String) {
        _uiState.value = _uiState.value.copy(searchQuery = query)
        Log.d("LoyShowdown", "[SocialVM] 搜索查询更新: query=\"$query\"")
    }

    /**
     * 创建/获取与联系人（peer）的会话（POST /social/messages）。
     *
     * P3-5 归属调整：通讯录页需「点击私信 → 跳 Chat」，该方法从 MessageViewModel
     * 下沉至本 VM（委托 core:data MessageRepository），避免 ContactsScreen 同时依赖
     * social/message 两个 feature 域（L1-016 单一归属）。
     *
     * @param peerAccountId 联系人账号 ID
     * @param onSuccess 会话 ID 就绪后的回调（UI 层据此导航到 chat/{conversationId}）
     */
    fun startConversation(peerAccountId: String, onSuccess: (String) -> Unit) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue() ?: run {
                    _uiState.value = _uiState.value.copy(error = "请先登录")
                    return@launch
                }
                val body = messageRepository.startConversation(peerAccountId.trim(), token)
                val conversation = body.getAsJsonObjectOrNull("conversation")
                val conversationId = conversation?.get("id")
                    ?.takeIf { !it.isJsonNull }?.asString
                if (conversationId.isNullOrEmpty()) {
                    _uiState.value = _uiState.value.copy(error = "发起失败：会话 ID 为空")
                } else {
                    Log.d("LoyShowdown", "[SocialVM] startConversation 成功 convId=$conversationId")
                    onSuccess(conversationId)
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[SocialVM] startConversation 失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
            }
        }
    }

    private companion object {
        const val PAGE_SIZE = 20

        /** Gson JsonObject 取嵌套对象（不存在或非对象返回 null）。 */
        private fun JsonObject.getAsJsonObjectOrNull(key: String): JsonObject? =
            if (has(key) && get(key).isJsonObject) getAsJsonObject(key) else null
    }
}
