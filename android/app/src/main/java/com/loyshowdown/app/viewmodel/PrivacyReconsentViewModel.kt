package com.loyshowdown.app.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.api.SettingsApi
import com.loyshowdown.core.data.constants.PrivacyPolicy
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.BattleUploadRepository
import com.loyshowdown.core.data.repository.EventTrackRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * 隐私政策重同意门状态机（ADR-568 · Android 原生门；欠账 B91 的「v2 全文重同意」部分）。
 *
 * 落位 app 模块（非 feature/account）：本 VM 直接消费 retrofit `SettingsApi` 的
 * `Response` 类型，而 retrofit 依赖只在 app 模块 classpath（feature/account 仅经
 * repository 收口，不直接暴露 retrofit）——与 SettingsViewModel 同居一层。
 *
 * 判据（纯函数 [PrivacyPolicy.needsReconsent]，JVM 单测覆盖）：
 * - 账号已同意 且 服务端**回传** `policy_version` 且 版本 ≠ 当前 → 弹一次全文重同意；
 * - 旧服务端不回该字段 → 不弹（无从判断；Android 此前本就没有门，不因服务端未升级误弹）；
 * - 版本 = 当前 → 不弹（**账号级**：网页/桌面同意过，Android 登录即不弹；反之亦然）。
 *
 * 行为口径：
 * - 触发：订阅 [AuthRepository.sessionFlow]（冷启动已登录时首值即判定，对齐 SettingsViewModel）；
 * - 同意：PUT `consented=true + policy_version=当前版本`。**不**调用上传/埋点的同意联动——
 *   门只在「已同意但版本旧」时出现，链路本就在运行；`EventTrackRepository.setConsented(true)`
 *   会重置埋点 epoch，重复调用会把本已合规入队的事件误过滤（见该函数实现）；
 * - 撤回：PUT `consented=false` + 与设置页同口径的停传/清队列联动；
 * - 拉取/提交失败：不弹门（或保持门并置 error 提示）——服务端 403 上传闸始终是最终防线。
 *
 * 与 Web 门的显式差异（L1-019 不静默）：**无「功能引导」第二步**——对局总结自动生成 /
 * 赛后补全 AI 建议 / 上传总开关在 Android 尚无对应功能，弹引导即宣称未实现功能；
 * 该差异登记于 ADR-568。
 *
 * ✅ 符合 L1-003（判定/IO 在 VM，UI 只渲染）、L1-014（状态单点）、L2-017（suspend 非阻塞）
 */
@HiltViewModel
class PrivacyReconsentViewModel @Inject constructor(
    private val authRepository: AuthRepository,
    private val settingsApi: SettingsApi,
    private val battleUploadRepository: BattleUploadRepository,
    private val eventTrackRepository: EventTrackRepository,
) : ViewModel() {

    data class UiState(
        /** 是否展示重同意门（仅账号已同意且版本落后时 true）。 */
        val visible: Boolean = false,
        /** 提交中（同意/撤回请求在飞，按钮禁用）。 */
        val busy: Boolean = false,
        /** 最近一次提交失败（门内错误提示；成功/重新判定时复位）。 */
        val error: Boolean = false,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        // 登录态响应式判定（冷启动已登录：StateFlow 首值即触发；登出：复位不弹）。
        viewModelScope.launch {
            authRepository.sessionFlow.collect { session ->
                if (session == null) {
                    _uiState.value = UiState()
                } else {
                    refresh()
                }
            }
        }
    }

    /** 拉取账号级同意状态并判定是否弹门（登录后自动 / 失败后可重试）。 */
    fun refresh() {
        val token = authRepository.getAccessTokenValue() ?: return
        viewModelScope.launch {
            try {
                val resp = settingsApi.getPrivacyConsent(token)
                if (!resp.isSuccessful || resp.body() == null) {
                    // 网关错误/未升级服务端：不弹门（403 上传闸兜底；下次登录/刷新再判）。
                    _uiState.value = _uiState.value.copy(visible = false, error = false)
                    return@launch
                }
                val json = resp.body()!!
                val consented = json.get("consented")?.asBoolean ?: false
                // 键缺席（旧服务端）= get 返回 null；显式 null（新服务端无版本）= JsonNull。
                val versionEl = json.get("policy_version")
                val present = versionEl != null && !versionEl.isJsonNull
                val version = if (present) versionEl.asString else null
                _uiState.value = _uiState.value.copy(
                    visible = PrivacyPolicy.needsReconsent(consented, present, version),
                    error = false,
                )
            } catch (_: Exception) {
                // 网络失败：不弹门（不是拒绝同意，只是本次判定不可得）。
                _uiState.value = _uiState.value.copy(visible = false, error = false)
            }
        }
    }

    /** 同意当前版本政策（账号级落版本；见类注释「不联动埋点 epoch」的原因）。 */
    fun agree(onDone: (Boolean) -> Unit = {}) {
        submit(consented = true, onDone = onDone)
    }

    /** 撤回同意（停传 + 清队列，与设置页撤回同口径）。 */
    fun withdraw(onDone: (Boolean) -> Unit = {}) {
        submit(consented = false, onDone = onDone)
    }

    private fun submit(consented: Boolean, onDone: (Boolean) -> Unit) {
        val token = authRepository.getAccessTokenValue() ?: run {
            onDone(false)
            return
        }
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(busy = true, error = false)
            try {
                val body = buildMap<String, Any> {
                    put("consented", consented)
                    // ADR-568：同意携带当前版本（服务端账号级落库，换端不再重复弹）。
                    if (consented) put("policy_version", PrivacyPolicy.VERSION)
                }
                val resp = settingsApi.updatePrivacyConsent(body, token)
                if (resp.isSuccessful) {
                    if (!consented) {
                        // 撤回：与 SettingsViewModel.setPrivacyConsent(false) 同口径联动。
                        battleUploadRepository.onConsentChanged(false)
                        eventTrackRepository.setConsented(false)
                    }
                    _uiState.value = UiState() // 成功即收门（busy=false, visible=false）
                    onDone(true)
                } else {
                    _uiState.value = _uiState.value.copy(busy = false, error = true)
                    onDone(false)
                }
            } catch (_: Exception) {
                _uiState.value = _uiState.value.copy(busy = false, error = true)
                onDone(false)
            }
        }
    }
}
