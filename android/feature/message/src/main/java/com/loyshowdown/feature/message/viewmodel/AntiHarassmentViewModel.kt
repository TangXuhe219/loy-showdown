package com.loyshowdown.feature.message.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.SocialRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 防骚扰 ViewModel —— 黑名单管理（真实列表 + 取消拉黑）。
 *
 * 实际实现效果（2026-08-23 接通真实服务端；2026-09-20 ADR-049 昵称/头像透传）：
 * - 黑名单列表：GET /social/blacklist（服务端返回**裸 JSON 数组**，元素
 *   blocked_account_id/username/avatar_url/reason/created_at）；
 *   `username`/`avatar_url` 为真实值（JOIN users 表），缺失时回落
 *   「用户 {id 前 6 位}」+ 首字占位（禁止伪造，映射 L1-019）
 * - 取消拉黑：DELETE /social/users/{id}/block（UI 先弹确认框再调用）
 * - 防骚扰/互动人群设置（who_can_comment 等）由 MessageSettingsViewModel 持久化
 *   （GET/PUT /social/interaction-settings）
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class AntiHarassmentViewModel @Inject constructor(
    private val socialRepository: SocialRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {

    /** 黑名单用户（[avatarUrl] 为服务端真实头像，null = 未设置，UI 回落首字占位）。 */
    data class BlockedUser(
        val userId: String,
        val username: String,
        val avatarUrl: String?,
        val blockedAt: String,
    )

    data class UiState(
        val isLoading: Boolean = true,
        val blockedUsers: List<BlockedUser> = emptyList(),
        val unblockSuccess: String? = null,
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init { loadBlockedUsers() }

    /** 拉取黑名单 GET /social/blacklist。 */
    fun loadBlockedUsers() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            val token = authRepository.getAccessTokenValue()
            if (token.isNullOrBlank()) {
                _uiState.value = _uiState.value.copy(isLoading = false, error = "请先登录")
                return@launch
            }
            try {
                val list = socialRepository.listBlacklist(token)
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    blockedUsers = list.map { record ->
                        BlockedUser(
                            userId = record.blockedAccountId,
                            // ADR-049：服务端已回填真实昵称；缺失（账号已删除）时才回落
                            // ID 截断展示「用户 xxx」（对齐 Flutter _truncateId），禁止伪造。
                            username = record.username.ifBlank { "用户 ${record.blockedAccountId.take(6)}" },
                            avatarUrl = record.avatarUrl,
                            blockedAt = formatBlockedAt(record.createdAt),
                        )
                    },
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[AntiHarassmentVM] 黑名单加载失败: $e")
                _uiState.value = _uiState.value.copy(isLoading = false, error = e.message)
            }
        }
    }

    /** 取消拉黑 DELETE /social/users/{id}/block，成功后从列表移除。 */
    fun unblockUser(userId: String) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再操作")
                socialRepository.unblockUser(userId, token)
                _uiState.value = _uiState.value.copy(
                    blockedUsers = _uiState.value.blockedUsers.filterNot { it.userId == userId },
                    unblockSuccess = "已解除屏蔽",
                )
                Log.d("LoyShowdown", "[AntiHarassmentVM] 取消拉黑成功: userId=$userId")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[AntiHarassmentVM] 取消拉黑失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
            }
        }
    }

    /** 格式化拉黑时间：ISO-8601 → 「yyyy-MM-dd」；解析失败原样返回。 */
    private fun formatBlockedAt(iso: String): String = try {
        val date = java.time.OffsetDateTime.parse(iso).toLocalDate()
        val m = date.monthValue.toString().padStart(2, '0')
        val d = date.dayOfMonth.toString().padStart(2, '0')
        "${date.year}-$m-$d"
    } catch (_: Exception) {
        iso
    }
}
