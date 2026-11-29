package com.loyshowdown.feature.aiassistant.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.repository.AiAssistantRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * 模型档案管理 ViewModel（ADR-045 AD-7 对齐批 2026-10-24 · 欠账 B2）。
 *
 * ## 实际实现效果
 * - 档案列表 + 新建/编辑表单（弹层）/删除确认/连通性自检（POST /ai/assistant/test，
 *   reason 封闭集原样呈现，不计配额不落库）。
 * - **key 编辑语义（契约四场景）**：表单 key 留空 = 不发该字段 ⇒ 服务端保留原 Key；
 *   填写（含等于 key_masked 的值）由服务端裁决保留或覆盖——客户端不做本地判断（L1-013）。
 * - **is_default 只置不取消**（服务端约束）：表单开关只允许置 true；已是默认的档案隐藏开关。
 * - thinking_level 三档 low/medium/high（无关闭档）；是否支持思考由协议门控
 *   （anthropic_messages / openai_responses 支持，openai_chat 不可控——对齐 Web supportsThinking）。
 */
@HiltViewModel
class AiModelProfilesViewModel @Inject constructor(
    private val repository: AiAssistantRepository,
) : ViewModel() {

    /** 表单状态（id 为 null = 新建）。 */
    data class FormState(
        val id: String? = null,
        val name: String = "",
        val protocol: String = "openai_chat",
        val model: String = "",
        val endpoint: String = "",
        val key: String = "",
        val keyMasked: String? = null,
        val thinkingLevel: String? = null,
        val isDefault: Boolean = false,
        val canSetDefault: Boolean = true,
        val testing: Boolean = false,
        val testResult: String? = null, // "ok" 或 "reason" 封闭集原文
        val saving: Boolean = false,
        val nameError: Boolean = false,
        val modelError: Boolean = false,
        val keyError: Boolean = false,
    )

    data class UiState(
        val profiles: List<AiAssistantRepository.ModelProfile> = emptyList(),
        val loading: Boolean = false,
        val form: FormState? = null,
        val deleteTarget: AiAssistantRepository.ModelProfile? = null,
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        load()
    }

    fun load() {
        viewModelScope.launch {
            _uiState.update { it.copy(loading = true) }
            val list = runCatching { repository.listProfiles() }
                .getOrElse { e ->
                    _uiState.update { it.copy(loading = false, error = e.message) }
                    return@launch
                }
            _uiState.update { it.copy(loading = false, profiles = list, error = null) }
        }
    }

    /** 该协议是否支持思考档位（对齐 Web supportsThinking）。 */
    fun supportsThinking(protocol: String): Boolean =
        protocol == "anthropic_messages" || protocol == "openai_responses"

    fun openCreate() {
        _uiState.update {
            it.copy(form = FormState(canSetDefault = it.profiles.none { p -> p.isDefault }))
        }
    }

    fun openEdit(profile: AiAssistantRepository.ModelProfile) {
        _uiState.update {
            it.copy(
                form = FormState(
                    id = profile.id,
                    name = profile.name,
                    protocol = profile.protocol,
                    model = profile.model,
                    endpoint = profile.endpoint.orEmpty(),
                    key = "", // 留空 = 保留原 Key（四场景之一）
                    keyMasked = profile.keyMasked,
                    thinkingLevel = profile.thinkingLevel,
                    isDefault = profile.isDefault,
                    canSetDefault = !profile.isDefault && it.profiles.none { p -> p.isDefault },
                ),
            )
        }
    }

    fun updateForm(transform: (FormState) -> FormState) {
        _uiState.update { st -> st.copy(form = st.form?.let(transform)) }
    }

    fun dismissForm() {
        _uiState.update { it.copy(form = null) }
    }

    /** 连通性自检（用表单当前值；key 留空编辑时用 key_masked 不可行——自检须填 key，对齐 Web）。 */
    fun testConnectivity() {
        val form = _uiState.value.form ?: return
        if (form.testing) return
        _uiState.update { it.copy(form = form.copy(testing = true, testResult = null)) }
        viewModelScope.launch {
            val result = runCatching {
                repository.testConnectivity(
                    protocol = form.protocol,
                    model = form.model,
                    key = form.key,
                    endpoint = form.endpoint.ifBlank { null },
                )
            }.getOrElse { false to (it.message ?: "transport") }
            _uiState.update { st ->
                st.copy(
                    form = st.form?.copy(
                        testing = false,
                        testResult = if (result.first) "ok" else result.second,
                    ),
                )
            }
        }
    }

    /** 保存（新建/更新共用；空 key 编辑 = 不发 key 字段）。 */
    fun save() {
        val form = _uiState.value.form ?: return
        val nameBad = form.name.trim().isEmpty() || form.name.trim().length > 24
        val modelBad = form.model.trim().isEmpty()
        val keyBad = form.id == null && form.key.isBlank()
        if (nameBad || modelBad || keyBad) {
            _uiState.update {
                it.copy(form = form.copy(nameError = nameBad, modelError = modelBad, keyError = keyBad))
            }
            return
        }
        _uiState.update { it.copy(form = form.copy(saving = true)) }
        viewModelScope.launch {
            val result = runCatching {
                if (form.id == null) {
                    repository.createProfile(
                        name = form.name.trim(),
                        protocol = form.protocol,
                        model = form.model.trim(),
                        endpoint = form.endpoint.ifBlank { null },
                        key = form.key,
                        thinkingLevel = form.thinkingLevel,
                        isDefault = form.isDefault,
                    )
                } else {
                    repository.updateProfile(
                        id = form.id,
                        name = form.name.trim(),
                        protocol = form.protocol,
                        model = form.model.trim(),
                        endpoint = form.endpoint.ifBlank { null },
                        key = form.key.ifBlank { null }, // 空 = 保留原 Key
                        thinkingLevel = form.thinkingLevel,
                        isDefault = if (form.isDefault) true else null,
                    )
                }
            }
            result.fold(
                onSuccess = {
                    _uiState.update { it.copy(form = null) }
                    load()
                },
                onFailure = { e ->
                    _uiState.update { st ->
                        st.copy(form = st.form?.copy(saving = false), error = e.message)
                    }
                },
            )
        }
    }

    fun requestDelete(profile: AiAssistantRepository.ModelProfile) {
        _uiState.update { it.copy(deleteTarget = profile) }
    }

    fun confirmDelete() {
        val target = _uiState.value.deleteTarget ?: return
        viewModelScope.launch {
            runCatching { repository.deleteProfile(target.id) }
                .onSuccess {
                    _uiState.update { it.copy(deleteTarget = null) }
                    load()
                }
                .onFailure { e ->
                    _uiState.update { it.copy(deleteTarget = null, error = e.message) }
                }
        }
    }

    fun dismissDelete() {
        _uiState.update { it.copy(deleteTarget = null) }
    }

    fun clearError() {
        _uiState.update { it.copy(error = null) }
    }
}
