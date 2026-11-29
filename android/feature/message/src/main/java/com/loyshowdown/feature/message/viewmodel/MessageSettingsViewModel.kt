package com.loyshowdown.feature.message.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.JsonObject
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.MessageRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 消息提醒偏好 + 防骚扰设置 ViewModel。
 *
 * 实际实现效果（2026-08-23 接通真实服务端，端点已确认存在）：
 * - 消息提醒偏好：GET/PUT /social/message-settings
 *   （reply_mention_notify / like_notify / follower_notify / official_notify /
 *    stranger_msg_notify / badge_alert / smart_filter / block_words）
 * - 防骚扰/互动人群设置：GET/PUT /social/interaction-settings
 *   （who_can_comment / who_can_message / one_click_anti_harassment /
 *    one_click_expires_at / one_click_audience）
 * - 每次变更乐观更新本地状态 → PUT 全量回传；失败回滚并置 error。
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class MessageSettingsViewModel @Inject constructor(
    private val messageRepository: MessageRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {

    /** 消息提醒偏好（对齐服务端 message_settings 表字段）。 */
    data class MessageSettingsState(
        val replyMentionNotify: String = "all", // all / following / none
        val likeNotify: String = "all",         // all / following / none
        val followerNotify: String = "on",      // on / none
        val officialNotify: Boolean = true,
        val strangerMsgNotify: Boolean = true,
        val badgeAlert: Boolean = true,
        val smartFilter: Boolean = true,
        val blockWords: List<String> = emptyList(),
    )

    /** 防骚扰/互动人群设置（对齐服务端 interaction_settings 表字段）。 */
    data class InteractionSettingsState(
        val whoCanComment: String = "all",   // all / following / none
        val whoCanMessage: String = "all",   // all / following / none
        val oneClickAntiHarassment: Boolean = false,
        val oneClickExpiresAt: String? = null,
        val oneClickAudience: String = "following", // following / none
    )

    data class UiState(
        val isLoading: Boolean = true,
        val messageSettings: MessageSettingsState = MessageSettingsState(),
        val interactionSettings: InteractionSettingsState = InteractionSettingsState(),
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 拉取两套设置（服务端不存在时懒创建默认值，此处直接解析）。 */
    fun loadSettings() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            val token = authRepository.getAccessTokenValue()
            if (token.isNullOrBlank()) {
                _uiState.value = _uiState.value.copy(isLoading = false, error = "请先登录")
                return@launch
            }
            try {
                val messageBody = messageRepository.getMessageSettings(token)
                val interactionBody = messageRepository.getInteractionSettings(token)
                _uiState.value = UiState(
                    isLoading = false,
                    messageSettings = parseMessageSettings(messageBody),
                    interactionSettings = parseInteractionSettings(interactionBody),
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageSettingsVM] 加载设置失败: $e")
                _uiState.value = UiState(isLoading = false, error = e.message)
            }
        }
    }

    // ── 消息提醒偏好更新（乐观更新 + 失败回滚） ──

    fun setReplyMentionNotify(value: String) { updateMessageSettings { it.copy(replyMentionNotify = value) } }
    fun setLikeNotify(value: String) { updateMessageSettings { it.copy(likeNotify = value) } }
    fun setFollowerNotify(value: String) { updateMessageSettings { it.copy(followerNotify = value) } }
    fun setOfficialNotify(value: Boolean) { updateMessageSettings { it.copy(officialNotify = value) } }
    fun setStrangerMsgNotify(value: Boolean) { updateMessageSettings { it.copy(strangerMsgNotify = value) } }
    fun setBadgeAlert(value: Boolean) { updateMessageSettings { it.copy(badgeAlert = value) } }
    fun setSmartFilter(value: Boolean) { updateMessageSettings { it.copy(smartFilter = value) } }
    fun addBlockWord(word: String) {
        val trimmed = word.trim()
        if (trimmed.isEmpty()) return
        updateMessageSettings {
            if (it.blockWords.contains(trimmed)) it else it.copy(blockWords = it.blockWords + trimmed)
        }
    }
    fun removeBlockWord(word: String) {
        updateMessageSettings { it.copy(blockWords = it.blockWords.filterNot { w -> w == word }) }
    }

    // ── 防骚扰/互动人群设置更新 ──

    fun setWhoCanComment(value: String) { updateInteractionSettings { it.copy(whoCanComment = value) } }
    fun setWhoCanMessage(value: String) { updateInteractionSettings { it.copy(whoCanMessage = value) } }
    fun setOneClickAntiHarassment(value: Boolean) {
        updateInteractionSettings { it.copy(oneClickAntiHarassment = value) }
    }
    fun setOneClickAudience(value: String) {
        updateInteractionSettings { it.copy(oneClickAudience = value) }
    }

    // ── 内部：PUT 全量回传 ──

    private fun updateMessageSettings(transform: (MessageSettingsState) -> MessageSettingsState) {
        val previous = _uiState.value
        val updated = transform(previous.messageSettings)
        _uiState.value = previous.copy(messageSettings = updated, error = null)
        viewModelScope.launch {
            val token = authRepository.getAccessTokenValue() ?: return@launch
            try {
                val body = buildMap<String, Any?> {
                    put("reply_mention_notify", updated.replyMentionNotify)
                    put("like_notify", updated.likeNotify)
                    put("follower_notify", updated.followerNotify)
                    put("official_notify", updated.officialNotify)
                    put("stranger_msg_notify", updated.strangerMsgNotify)
                    put("badge_alert", updated.badgeAlert)
                    put("smart_filter", updated.smartFilter)
                    put("block_words", updated.blockWords.joinToString(","))
                }
                messageRepository.putMessageSettings(body, token)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageSettingsVM] 保存消息设置失败: $e")
                // 失败回滚。
                _uiState.value = previous.copy(error = e.message)
            }
        }
    }

    private fun updateInteractionSettings(transform: (InteractionSettingsState) -> InteractionSettingsState) {
        val previous = _uiState.value
        val updated = transform(previous.interactionSettings)
        _uiState.value = previous.copy(interactionSettings = updated, error = null)
        viewModelScope.launch {
            val token = authRepository.getAccessTokenValue() ?: return@launch
            try {
                val body = buildMap<String, Any?> {
                    put("who_can_comment", updated.whoCanComment)
                    put("who_can_message", updated.whoCanMessage)
                    put("one_click_anti_harassment", updated.oneClickAntiHarassment)
                    put("one_click_expires_at", updated.oneClickExpiresAt)
                    put("one_click_audience", updated.oneClickAudience)
                }
                messageRepository.putInteractionSettings(body, token)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageSettingsVM] 保存防骚扰设置失败: $e")
                _uiState.value = previous.copy(error = e.message)
            }
        }
    }

    // ── 解析 ──

    private fun parseMessageSettings(body: JsonObject): MessageSettingsState {
        fun str(key: String, default: String): String =
            body.get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive }?.asString ?: default
        fun bool(key: String, default: Boolean): Boolean =
            body.get(key)?.takeIf { !it.isJsonNull }?.let {
                if (it.isJsonPrimitive && it.asJsonPrimitive.isBoolean) it.asBoolean
                else runCatching { it.asInt == 1 }.getOrElse { default }
            } ?: default
        val words = str("block_words", "").split(",").map { it.trim() }.filter { it.isNotEmpty() }
        return MessageSettingsState(
            replyMentionNotify = str("reply_mention_notify", "all"),
            likeNotify = str("like_notify", "all"),
            followerNotify = str("follower_notify", "on"),
            officialNotify = bool("official_notify", true),
            strangerMsgNotify = bool("stranger_msg_notify", true),
            badgeAlert = bool("badge_alert", true),
            smartFilter = bool("smart_filter", true),
            blockWords = words,
        )
    }

    private fun parseInteractionSettings(body: JsonObject): InteractionSettingsState {
        fun str(key: String, default: String): String =
            body.get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive }?.asString ?: default
        fun bool(key: String, default: Boolean): Boolean =
            body.get(key)?.takeIf { !it.isJsonNull }?.let {
                if (it.isJsonPrimitive && it.asJsonPrimitive.isBoolean) it.asBoolean
                else runCatching { it.asInt == 1 }.getOrElse { default }
            } ?: default
        return InteractionSettingsState(
            whoCanComment = str("who_can_comment", "all"),
            whoCanMessage = str("who_can_message", "all"),
            oneClickAntiHarassment = bool("one_click_anti_harassment", false),
            oneClickExpiresAt = body.get("one_click_expires_at")?.takeIf { !it.isJsonNull }?.asString,
            oneClickAudience = str("one_click_audience", "following"),
        )
    }
}
