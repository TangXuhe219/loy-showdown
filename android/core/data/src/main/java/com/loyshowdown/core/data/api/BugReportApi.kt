package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/** Bug 报告 API（对齐 Flutter bug_report_api_client）。 */
interface BugReportApi {
    @POST("bug-reports")
    suspend fun submitReport(
        @Body body: JsonObject,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>
}