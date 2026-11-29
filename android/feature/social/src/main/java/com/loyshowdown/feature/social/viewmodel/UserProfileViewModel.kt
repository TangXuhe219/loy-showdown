package com.loyshowdown.feature.social.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.model.SharedPetBuild
import com.loyshowdown.core.data.repository.ArticleRepository
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.MessageRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.google.gson.JsonObject
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 用户主页 ViewModel —— 用户信息 + 精灵 + 阵容 + 文章（对齐 Flutter user_profile_page 3 Tab）。
 *
 * 实际实现效果（2026-08-21 / 2026-09-01）：
 * - 基本信息：GET /social/profile/{userId}（自己主页 userId="me"）
 * - 「精灵」Tab（2026-09-01 接线，对齐 Flutter _buildPetsTab）：
 *   自己主页 → GET /social/pet-builds/mine（需登录，未登录空列表）
 *   他人主页 → GET /social/pet-builds?author_account_id=（匿名可浏览）
 * - 「阵容」Tab：GET /social/profiles/{accountId}/lineups（复用 SharedLineup 模型）
 * - 「文章」Tab：GET /articles?author={accountId}（复用 ArticleRepository）
 * - accountId 解析优先级：路由 userId → profile.id → profile.account_id（服务端字段兼容）
 * - 精灵/阵容/文章加载失败不阻塞基本信息展示（降级为空列表 + 日志）
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）、L1-013（网络 IO 收敛 Repository）
 */
@HiltViewModel
class UserProfileViewModel @Inject constructor(
    private val socialRepository: SocialRepository,
    private val articleRepository: ArticleRepository,
    private val authRepository: AuthRepository,
    private val messageRepository: MessageRepository,
) : ViewModel() {

    data class UiState(
        val isLoading: Boolean = true,
        val profile: JsonObject? = null,
        val isOwnProfile: Boolean = false,
        /** 查看他人主页时：我是否已关注该用户（GET /social/profile/{id} 的 is_following，未登录为 false）。 */
        val isFollowing: Boolean = false,
        /** 关注/取关请求中（按钮 loading + 禁用，对齐 Flutter profileActionProvider ProfileLoading）。 */
        val isTogglingFollow: Boolean = false,
        /** 拉黑状态（B4-1 对齐 Web handleToggleBlock；服务端 profile.is_blocked，缺省 false）。 */
        val isBlocked: Boolean = false,
        val isTogglingBlock: Boolean = false,
        /** 该作者的精灵培养投稿（自己主页=我的投稿 / 他人主页=作者过滤，用户主页精灵 Tab 数据源）。 */
        val petBuilds: List<SharedPetBuild> = emptyList(),
        val lineups: List<SharedLineup> = emptyList(),
        val articles: List<JsonObject> = emptyList(),
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 已加载的目标账号 ID（用于 Tab 数据请求）。 */
    private var resolvedAccountId: String? = null

    fun loadProfile(userId: String?) {
        viewModelScope.launch {
            _uiState.value = UiState(isLoading = true)
            try {
                val token = authRepository.getAccessTokenValue()
                val profile = socialRepository.getUserProfile(
                    userId = userId ?: "me",
                    token = token,
                )
                // accountId 解析：路由 userId → profile.id → profile.account_id
                val accountId = userId
                    ?: profile.getAsJsonPrimitiveOrNull("id")?.asString
                    ?: profile.getAsJsonPrimitiveOrNull("account_id")?.asString
                resolvedAccountId = accountId

                // 并行加载「精灵」+「阵容」+「文章」Tab（失败降级为空列表，不阻塞基本信息）
                // 精灵 Tab（2026-09-01 接线）：自己主页 → mine（需登录）；他人主页 → 作者过滤（匿名可浏览）。
                val petBuilds = if (accountId != null) {
                    try {
                        if (userId == null) {
                            val ownToken = authRepository.getAccessTokenValue()
                            if (ownToken == null) emptyList() else socialRepository.listMyPetBuilds(ownToken)
                        } else {
                            socialRepository.listSharedPetBuilds(keyword = null, token = token, authorAccountId = accountId)
                        }
                    } catch (e: Exception) {
                        Log.w("LoyShowdown", "[UserProfileVM] 精灵投稿加载失败，降级空列表: $e")
                        emptyList()
                    }
                } else emptyList()

                val lineups = if (accountId != null) {
                    try {
                        socialRepository.fetchSharedLineupsByAuthor(accountId, token)
                    } catch (e: Exception) {
                        Log.w("LoyShowdown", "[UserProfileVM] 阵容加载失败，降级空列表: $e")
                        emptyList()
                    }
                } else emptyList()

                val articles = if (accountId != null) {
                    try {
                        val resp = articleRepository.getArticles(author = accountId, token = token)
                        resp.getAsJsonArrayOrNull("articles")
                            ?.mapNotNull { if (it.isJsonObject) it.asJsonObject else null }
                            .orEmpty()
                    } catch (e: Exception) {
                        Log.w("LoyShowdown", "[UserProfileVM] 文章加载失败，降级空列表: $e")
                        emptyList()
                    }
                } else emptyList()

                _uiState.value = UiState(
                    isLoading = false,
                    profile = profile,
                    isOwnProfile = userId == null,
                    // 他人主页的 is_following（自己主页/未登录 → 服务端返回 null 或缺失，兜底 false）。
                    isFollowing = profile.get("is_following")?.takeIf { !it.isJsonNull }?.asBoolean ?: false,
                    isBlocked = profile.get("is_blocked")?.takeIf { !it.isJsonNull }?.asBoolean ?: false,
                    petBuilds = petBuilds,
                    lineups = lineups,
                    articles = articles,
                )
                Log.i("LoyShowdown", "[UserProfileVM] 加载完成: userId=$userId, 精灵=${petBuilds.size}, 阵容=${lineups.size}, 文章=${articles.size}")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[UserProfileVM] 加载失败: $e")
                _uiState.value = UiState(isLoading = false, error = e.message)
            }
        }
    }

    /**
     * 关注 / 取消关注目标用户（仅他人主页）。
     *
     * 实际实现效果（2026-08-24，对齐 Flutter profileActionProvider.followUser/unfollowUser）：
     * - 按当前 isFollowing 分发：未关注 → POST /social/profiles/{id}/follow；已关注 → DELETE 同路径；
     * - 成功后翻转 isFollowing 并同步粉丝数（±1，clamp ≥ 0），UI 按钮即时切换文案；
     * - 未登录 / 目标 ID 缺失 / 请求失败 → 返回 false，UI 以 SnackBar 提示；
     * - 请求期间 isTogglingFollow=true（按钮 loading + 禁用，防连点）。
     *
     * @param onResult true = 操作成功
     */
    fun toggleFollow(onResult: (Boolean) -> Unit) {
        val targetId = resolvedAccountId
        val token = authRepository.getAccessTokenValue()
        if (targetId == null || token == null) {
            onResult(false)
            return
        }
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isTogglingFollow = true)
            try {
                if (_uiState.value.isFollowing) {
                    socialRepository.unfollowUser(targetId, token)
                } else {
                    socialRepository.followUser(targetId, token)
                }
                val flipped = !_uiState.value.isFollowing
                // 同步本地粉丝数（对齐 Flutter：关注/取关后刷新 profile 计数）。
                val profile = _uiState.value.profile
                if (profile != null) {
                    val key = if (profile.has("fans_count")) "fans_count" else "follower_count"
                    val fans = runCatching { profile.get(key).asInt }.getOrDefault(0)
                    profile.addProperty(key, if (flipped) fans + 1 else (fans - 1).coerceAtLeast(0))
                }
                _uiState.value = _uiState.value.copy(
                    isFollowing = flipped,
                    isTogglingFollow = false,
                )
                Log.i("LoyShowdown", "[UserProfileVM] 关注操作成功: targetId=$targetId, isFollowing=$flipped")
                onResult(true)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[UserProfileVM] 关注操作失败: $e")
                _uiState.value = _uiState.value.copy(isTogglingFollow = false)
                onResult(false)
            }
        }
    }

    /**
     * 私信入口（2026-10-29）：主页直点「私信」创建/获取会话，成功后由 UI 导航 chat/{conversationId}。
     *
     * 为什么下沉到本 VM：账号 ID 是内部 UUID，界面不展示、用户无从获取；原唯一入口
     * 「会话列表 → 发起私信 → 手输对方账号 ID」实际上不可用。委托 core:data MessageRepository
     * （POST /social/messages 幂等），与 SocialViewModel.startConversation（通讯录入口）同契约。
     *
     * @param onSuccess 会话 ID 就绪（UI 跳 Chat）
     * @param onError 未登录 / 目标缺失 / 请求失败（UI SnackBar 提示）
     */
    fun startConversation(onSuccess: (String) -> Unit, onError: () -> Unit) {
        val targetId = resolvedAccountId
        val token = authRepository.getAccessTokenValue()
        if (targetId == null || token == null) {
            onError()
            return
        }
        viewModelScope.launch {
            try {
                val body = messageRepository.startConversation(targetId, token)
                val conversationId = body.get("conversation")
                    ?.takeIf { it.isJsonObject }
                    ?.asJsonObject
                    ?.get("id")
                    ?.takeIf { !it.isJsonNull }
                    ?.asString
                if (conversationId.isNullOrEmpty()) {
                    Log.e("LoyShowdown", "[UserProfileVM] 发起私信失败：会话 ID 为空")
                    onError()
                } else {
                    Log.i("LoyShowdown", "[UserProfileVM] 发起私信成功: convId=$conversationId")
                    onSuccess(conversationId)
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[UserProfileVM] 发起私信失败: $e")
                onError()
            }
        }
    }

    /**
     * 拉黑 / 取消拉黑目标用户（仅他人主页；B4-1 对齐 Web handleToggleBlock）。
     *
     * 实际实现效果：按当前 isBlocked 分发 POST /social/users/{id}/block（幂等）/
     * DELETE 同路径；成功翻转 isBlocked（对方广场内容随之屏蔽/恢复由服务端口径保证）；
     * 未登录 / 目标 ID 缺失 / 请求失败 → 返回 false，UI 以 SnackBar 提示；请求期间
     * isTogglingBlock=true（按钮禁用防连点）。调用方负责拉黑前二次确认（UI 层）。
     */
    fun toggleBlock(onResult: (Boolean) -> Unit) {
        val targetId = resolvedAccountId
        val token = authRepository.getAccessTokenValue()
        if (targetId == null || token == null) {
            onResult(false)
            return
        }
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isTogglingBlock = true)
            try {
                if (_uiState.value.isBlocked) {
                    socialRepository.unblockUser(targetId, token)
                } else {
                    socialRepository.blockUser(targetId, token)
                }
                _uiState.value = _uiState.value.copy(
                    isBlocked = !_uiState.value.isBlocked,
                    isTogglingBlock = false,
                )
                Log.i("LoyShowdown", "[UserProfileVM] 拉黑操作成功: targetId=$targetId, isBlocked=${_uiState.value.isBlocked}")
                onResult(true)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[UserProfileVM] 拉黑操作失败: $e")
                _uiState.value = _uiState.value.copy(isTogglingBlock = false)
                onResult(false)
            }
        }
    }

    private fun JsonObject.getAsJsonPrimitiveOrNull(key: String) =
        if (has(key) && get(key).isJsonPrimitive) get(key).asJsonPrimitive else null

    private fun JsonObject.getAsJsonArrayOrNull(key: String) =
        if (has(key) && get(key).isJsonArray) getAsJsonArray(key) else null
}
