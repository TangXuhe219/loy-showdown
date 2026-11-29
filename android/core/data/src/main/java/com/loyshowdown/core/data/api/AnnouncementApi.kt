package com.loyshowdown.core.data.api

import com.google.gson.JsonArray
import retrofit2.Response
import retrofit2.http.*

/**
 * 公告 API（对齐 Rust battle-server /api/announcements 公开端）。
 *
 * 实际实现效果（2026-08-31 契约修正）：服务端返回**裸 JSON 数组**
 * `Json<Vec<Announcement>>`（对齐 Web 端契约），并非 `{"announcements":[...]}` 包装对象；
 * 服务端当前**不支持分页**（忽略 limit/offset，全量返回已发布公告）。
 * 单条字段：id/title/content/category(is_important 等，见 AnnouncementRecord 解析)。
 */
interface AnnouncementApi {

    /** GET /api/announcements — 已发布公告列表（公开，无需登录；服务端全量返回）。 */
    @GET("api/announcements")
    suspend fun getAnnouncements(
        @Query("limit") limit: Int,
        @Query("offset") offset: Int,
    ): Response<JsonArray>
}
