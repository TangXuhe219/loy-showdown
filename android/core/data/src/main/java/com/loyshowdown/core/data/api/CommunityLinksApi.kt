package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.GET

/**
 * 社群加群渠道 API（B10 · ADR-192；对齐 Web `api/communityLinks.ts` 同名同义，L1-012）。
 *
 * 契约（服务端 `core/battle-server/src/routes/community.rs`，公开读无需登录）：
 * - GET /api/community-links → `{"channels": [...]}`，按 sort 升序（服务端已排序）；
 * - 渠道 id 受控词表：qq | wechat | telegram | discord（服务端播种固定 4 条；未知 id 仍渲染，
 *   兜底文案用原名——与 Web 同口径）；
 * - title/description/icon_url/join_url/qr_url 为 null = 服务端未自定义，客户端按 id 兜底；
 * - 服务端已把空串归一为 null，客户端不再做二次归一；
 * - icon_url / qr_url 可能是站内绝对路径（`/api/community-links/qr/xx.png`），客户端拼接
 *   [ServerConfig.BASE_URL] 后加载（与 Web `resolveApiUrl` 同语义）；
 * - enabled=false 的渠道**服务端全量返回**（管理端复用），客户端过滤不渲染。
 */
interface CommunityLinksApi {

    /** GET /api/community-links — 渠道配置（公开端）。 */
    @GET("api/community-links")
    suspend fun listCommunityLinks(): Response<JsonObject>
}
