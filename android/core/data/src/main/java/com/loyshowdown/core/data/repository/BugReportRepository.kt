package com.loyshowdown.core.data.repository

import android.util.Log
import com.google.gson.JsonNull
import com.google.gson.JsonObject
import com.loyshowdown.core.data.api.BugReportApi
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Bug 报告仓库 —— 用户主动提交 Bug 报告（POST /bug-reports）。
 *
 * 实际实现效果（2026-08-24，对齐服务端 bug_reports.rs 契约）：
 * - 请求体 `{description}`（服务端复用 feedback 表，feedback_type='bug'）；
 * - requireAuth：未登录返回失败提示（Bug 报告需登录态归属）；
 * - 服务端单条写入，Bug 报告为用户主动低频行为，不做批量（与对局/错误上报区分）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 Repository）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class BugReportRepository @Inject constructor(
    private val bugReportApi: BugReportApi,
    private val authRepository: AuthRepository,
) {

    class BugReportException(message: String, cause: Throwable? = null) : Exception(message, cause)

    /** 提交 Bug 报告（requireAuth）。
     *
     * 扩展参数对齐 Flutter BugReportSubmitRequest 契约（DC-05）：除 description 外携带
     * category / turn_logs_json / click_timestamps；服务端 axum `Json<serde_json::Value>`
     * 宽容解析、仅消费 description，多余字段不报错（2026-09-02 P0-4 接线 DebugBattle 用）。
     */
    suspend fun submit(
        description: String,
        category: String? = null,
        turnLogsJson: String? = null,
        clickTimestampsJson: String? = null,
        /** 来源房间/场景标识（如左右互搏 "debug-battle"），对齐参考端 BugReportSubmitRequest.room_id。 */
        roomId: String? = null,
    ): Boolean = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue()
            ?: throw BugReportException("未登录，无法提交 Bug 报告")
        if (description.isBlank()) throw BugReportException("请填写问题描述")

        Log.i("LoyShowdown", "[BugReportRepository.submit] len=${description.length}")
        val body = JsonObject().apply {
            addProperty("description", description.trim())
            category?.takeIf { it.isNotBlank() }?.let { addProperty("category", it) }
            turnLogsJson?.let { addProperty("turn_logs_json", it) }
            clickTimestampsJson?.let { addProperty("click_timestamps", it) }
            roomId?.let { addProperty("room_id", it) }
        }
        val response = bugReportApi.submitReport(body, "Bearer $token")
        if (response.isSuccessful) {
            true
        } else {
            throw BugReportException("HTTP ${response.code()}: ${response.errorBody()?.string()}")
        }
    }
}
