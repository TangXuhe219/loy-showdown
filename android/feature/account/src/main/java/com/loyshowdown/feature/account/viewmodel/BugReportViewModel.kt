package com.loyshowdown.feature.account.viewmodel

import android.app.Application
import android.os.Build
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.repository.BugReportRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Bug 报告 ViewModel —— 用户主动 Bug 报告（POST /bug-reports）+ 对战反馈载荷导出（ADR-337）。
 *
 * 实际实现效果（2026-08-24 提交流；2026-11-11 增对战反馈载荷导出）：
 * - 描述输入本地态 + 提交中互斥；
 * - 提交成功 → submitted=true 并清空表单；失败 → error 展示服务端/异常消息；
 * - [battleFeedbackPayloadText]：构建 Android 反馈载荷文本（系统分享导出用；
 *   UI 只在点击时取文本触发分享，不进组合态，L1-009）。
 *
 * 对战反馈载荷边界（诚实口径，L1-019 禁静默近似）：
 * - feature/account **依赖方向够不到** app 模块的 BattleSessionState（L1-001：app→feature 单向），
 *   故本载荷**不含回合事件**；engineHash 亦不写（Android 侧无 wasm 契约指纹导出）——
 *   够不到的字段一律**不写键**，禁止伪装成 `loy-battle-feedback/v1` 形态
 *   （ADR-337 §4 验收禁「字段存在但恒空」）；
 * - schema 自名 `loy-android-feedback/v1` 与 Web 对战载荷契约区分；键名对齐 v1 家族语义
 *   （appBuildId / platform / createdAt）；web 端 `battleFeedbackPayload.ts` 契约零改动；
 * - 收敛路径（载荷构建下沉 / 回合事件接入）登记在 RM-UI-005 落地记录，不在本文件空转。
 *
 * ✅ 符合 L1-005（状态收敛 VM）、L2-017（suspend 非阻塞）、L1-019（无占位字段）
 */
@HiltViewModel
class BugReportViewModel @Inject constructor(
    private val repository: BugReportRepository,
    private val application: Application,
) : ViewModel() {

    data class UiState(
        val description: String = "",
        val submitting: Boolean = false,
        val submitted: Boolean = false,
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    fun updateDescription(value: String) {
        _uiState.value = _uiState.value.copy(description = value, error = null)
    }

    fun clearNotice() {
        _uiState.value = _uiState.value.copy(submitted = false, error = null)
    }

    fun submit() {
        val description = _uiState.value.description
        if (description.isBlank()) {
            _uiState.value = _uiState.value.copy(error = "请填写问题描述")
            return
        }
        if (_uiState.value.submitting) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(submitting = true, error = null)
            runCatching { repository.submit(description) }
                .onSuccess {
                    _uiState.value = _uiState.value.copy(submitting = false, submitted = true, description = "")
                }
                .onFailure {
                    _uiState.value = _uiState.value.copy(submitting = false, error = it.message)
                }
        }
    }

    /**
     * 构建对战反馈载荷文本（系统分享 EXTRA_TEXT 用）。
     *
     * 实际实现效果：版本身份（versionName / versionCode，与 AboutViewModel 同法——
     * PackageManager 直读，feature 模块不可访问 app.BuildConfig）+ 系统版本 + 设备型号
     * + 描述草稿（非空才写键）。单个键解析失败**省略该键**并留日志，不写占位值。
     */
    fun battleFeedbackPayloadText(): String {
        val payload = JSONObject()
        payload.put("schema", "loy-android-feedback/v1")
        payload.put("platform", "android")
        payload.put("createdAt", utcNowIso())
        runCatching {
            val pm = application.packageManager
            val info = pm.getPackageInfo(application.packageName, 0)
            info.versionName?.takeIf { it.isNotBlank() }?.let { payload.put("appBuildId", it) }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val code = info.longVersionCode
                if (code > 0) payload.put("appVersionCode", code)
            } else {
                @Suppress("DEPRECATION")
                val code = info.versionCode
                if (code > 0) payload.put("appVersionCode", code)
            }
        }.onFailure {
            Log.w("LoyShowdown", "[BugReportViewModel] 版本解析失败，载荷省略版本键", it)
        }
        payload.put("osVersion", "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
        payload.put("deviceModel", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
        // 描述草稿随载荷带走（分享出去开发者可直接看到用户写了什么）；空白则省略键。
        _uiState.value.description.trim().takeIf { it.isNotEmpty() }?.let {
            payload.put("description", it)
        }
        return payload.toString(2)
    }

    /** UTC ISO8601 时间戳（SimpleDateFormat 全版本可用，feature 模块不假设 java.time 脱糖）。 */
    private fun utcNowIso(): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }.format(Date())
}
