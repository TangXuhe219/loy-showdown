package com.loyshowdown.core.data.repository

import com.google.gson.JsonObject
import com.loyshowdown.core.data.api.CommunityLinksApi
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 社群加群渠道条目（B10 · ADR-192；对齐 Web `CommunityChannel` 同名同义，L1-012）。
 *
 * null 语义（服务端已把空串归一为 null）：null = 服务端未自定义，UI 按 id 兜底文案 / 内置图标。
 * [iconUrl] / [qrUrl] 可能是站内绝对路径，展示前经 [resolveUrl] 拼接 BASE_URL。
 */
data class CommunityChannel(
    val id: String,
    val sort: Int,
    val enabled: Boolean,
    val title: String?,
    val iconUrl: String?,
    val joinUrl: String?,
    val qrUrl: String?,
    val description: String?,
    val updatedAt: String?,
) {
    /** 站内绝对路径 → 绝对 URL；http(s) 原样；其他 null。 */
    fun resolveUrl(raw: String?): String? = when {
        raw.isNullOrBlank() -> null
        raw.startsWith("http://") || raw.startsWith("https://") -> raw
        raw.startsWith('/') && !raw.startsWith("//") ->
            com.loyshowdown.core.data.constants.ServerConfig.BASE_URL.trimEnd('/') + raw
        else -> null
    }

    val resolvedIconUrl: String? get() = resolveUrl(iconUrl)
    val resolvedQrUrl: String? get() = resolveUrl(qrUrl)
}

/**
 * 社群加群渠道仓库（B10）：GET /community-links 消费 + enabled 过滤（与 Web
 * `communityLinksApi.list` 同口径——服务端全量返回供管理端复用，端侧只渲染 enabled）。
 */
@Singleton
class CommunityLinksRepository @Inject constructor(
    private val api: CommunityLinksApi,
) {
    /** 拉取 enabled 渠道（sort 升序，服务端已排序此处不重排）；失败抛原异常由 VM 落错误态。 */
    suspend fun listEnabledChannels(): List<CommunityChannel> {
        val response = api.listCommunityLinks()
        if (!response.isSuccessful) return emptyList()
        val body: JsonObject = response.body() ?: return emptyList()
        val arr = body.getAsJsonArray("channels") ?: return emptyList()
        return arr.mapNotNull { el ->
            val o = el.takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
            CommunityChannel(
                id = o.get("id")?.takeIf { !it.isJsonNull }?.asString ?: return@mapNotNull null,
                sort = o.get("sort")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                enabled = o.get("enabled")?.takeIf { !it.isJsonNull }?.asBoolean ?: false,
                title = o.get("title")?.takeIf { !it.isJsonNull }?.asString,
                iconUrl = o.get("icon_url")?.takeIf { !it.isJsonNull }?.asString,
                joinUrl = o.get("join_url")?.takeIf { !it.isJsonNull }?.asString,
                qrUrl = o.get("qr_url")?.takeIf { !it.isJsonNull }?.asString,
                description = o.get("description")?.takeIf { !it.isJsonNull }?.asString,
                updatedAt = o.get("updated_at")?.takeIf { !it.isJsonNull }?.asString,
            )
        }.filter { it.enabled }
    }
}
