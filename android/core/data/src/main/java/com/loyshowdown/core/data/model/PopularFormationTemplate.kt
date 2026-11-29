package com.loyshowdown.core.data.model

import com.google.gson.JsonObject
import com.google.gson.JsonParser

/**
 * 广场「常见」热门阵容模板（GET /formation-templates/popular 行）。
 *
 * 对齐 Flutter PopularFormationTemplate / 服务端 template_to_json（migration005）。
 * 字段为服务端响应直映射；「常见」卡片最小渲染仅消费
 * usageCount / totalLikeCount / topTags / petNames（对齐参考端注释）。
 *
 * ✅ 符合 L1-013（解析收敛数据层）、L2-015（不可变 data class）
 */
data class PopularFormationTemplate(
    /** 模板唯一标识（内容哈希 16 位十六进制，跨用户一致）。 */
    val formationTemplateUid: String,
    /** 6 个形态 UID（排序后，与 form_uids_key 对应）。 */
    val formUids: List<String>,
    /** 阵容快照（SavedTeamSpec JSON；卡片不解析，预留扩展点）。 */
    val teamSnapshot: JsonObject?,
    /** 被战斗助手匹配次数（列表按此降序）。 */
    val usageCount: Int,
    /** 关联分享阵容点赞数之和（服务端 MVP 恒 0，字段占位）。 */
    val totalLikeCount: Int,
    /** 关联阵容标签频次前 3（服务端 MVP 恒空数组，字段占位）。 */
    val topTags: List<String>,
    /** 6 只精灵名称（服务端从 team_snapshot 提取，卡片头像直接消费）。 */
    val petNames: List<String>,
    /** 模板最后更新时间（ISO8601；服务端时间窗过滤依据）。 */
    val updatedAt: String,
    /** 当前账号是否已点赞（服务端登录态回填，匿名恒 false。ADR-062 新增）。 */
    val liked: Boolean = false,
) {
    companion object {
        /** 从服务端响应 JSON 解析（templates 数组元素）；结构异常返回 null 跳过。 */
        fun fromJson(obj: JsonObject): PopularFormationTemplate? {
            val uid = obj.get("formation_template_uid")?.takeIf { it.isJsonPrimitive }?.asString
                ?: return null
            fun strList(key: String): List<String> =
                obj.getAsJsonArray(key)?.mapNotNull { el -> el.takeIf { it.isJsonPrimitive }?.asString }
                    ?: emptyList()
            return PopularFormationTemplate(
                formationTemplateUid = uid,
                formUids = strList("form_uids"),
                teamSnapshot = obj.getAsJsonObject("team_snapshot"),
                usageCount = obj.get("usage_count")?.takeIf { it.isJsonPrimitive }?.asInt ?: 0,
                totalLikeCount = obj.get("total_like_count")?.takeIf { it.isJsonPrimitive }?.asInt ?: 0,
                topTags = strList("top_tags"),
                petNames = strList("pet_names"),
                updatedAt = obj.get("updated_at")?.takeIf { it.isJsonPrimitive }?.asString ?: "",
                liked = obj.get("liked")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false,
            )
        }

        /** 解析 templates 数组（容错跳过坏行）。 */
        fun parseList(body: JsonObject): List<PopularFormationTemplate> {
            val arr = body.getAsJsonArray("templates") ?: return emptyList()
            return arr.mapNotNull { el ->
                runCatching {
                    (el as? JsonObject)?.let { fromJson(it) }
                }.getOrNull()
            }.filterNotNull()
        }

        /** 解析响应体文本。 */
        fun parseList(body: String): List<PopularFormationTemplate> =
            parseList(JsonParser.parseString(body).asJsonObject)
    }
}

/**
 * 模板关联分享阵容摘要（POST /formation-templates/related-lineups 行，对齐服务端
 * lineup_to_related_json / Flutter TemplateRelatedLineup）。
 */
data class TemplateRelatedLineup(
    val id: String,
    val title: String,
    val copyCount: Int,
    val likeCount: Int,
) {
    companion object {
        /** 解析 lineups 数组（容错跳过坏行）。 */
        fun parseList(body: JsonObject): List<TemplateRelatedLineup> {
            val arr = body.getAsJsonArray("lineups") ?: return emptyList()
            return arr.mapNotNull { el ->
                val obj = el as? JsonObject ?: return@mapNotNull null
                runCatching {
                    TemplateRelatedLineup(
                        id = obj.get("id")?.takeIf { it.isJsonPrimitive }?.asString ?: return@mapNotNull null,
                        title = obj.get("title")?.takeIf { it.isJsonPrimitive }?.asString ?: "",
                        copyCount = obj.get("copy_count")?.takeIf { it.isJsonPrimitive }?.asInt ?: 0,
                        likeCount = obj.get("like_count")?.takeIf { it.isJsonPrimitive }?.asInt ?: 0,
                    )
                }.getOrNull()
            }
        }
    }
}
