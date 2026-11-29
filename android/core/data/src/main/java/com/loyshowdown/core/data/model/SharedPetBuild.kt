package com.loyshowdown.core.data.model

import com.google.gson.JsonArray
import com.google.gson.JsonObject

/**
 * 精灵培养投稿（分享配置）模型（对齐 Flutter SharedPetBuild）。
 *
 * 数据源：GET /social/pet-builds（列表，裸 JSON 数组）与 GET /social/pet-builds/{id}（详情）。
 * 列表精简版不含完整 build_snapshot；详情完整版含 build_snapshot_json（JSON 字符串，
 * Rust 服务端 SharedPetBuild 契约，快照内字段随端演进：Flutter 旧契约 skill_names/
 * nature_name/iv_boosted_stats，Web/Android 新契约 nature/ivs/skills）。
 */
data class SharedPetBuild(
    val id: String,
    val authorAccountId: String,
    val authorName: String,
    val authorAvatarUrl: String?,
    val title: String,
    val description: String?,
    val petName: String,
    val petTypes: List<String>,
    val tags: List<String>,
    val version: Int,
    val copyCount: Int,
    val commentCount: Int,
    val likeCount: Int,
    val dislikeCount: Int,
    val shareCount: Int,
    val isActive: Boolean,
    val likedByMe: Boolean = false,
    val dislikedByMe: Boolean = false,
    val copiedByMe: Boolean = false,
    val createdAt: String,
    val updatedAt: String,
    /** 完整快照 JSON 字符串（详情接口返回；列表接口无此字段 = null，对齐 Flutter buildSnapshot）。 */
    val buildSnapshotJson: String? = null,
) {
    /** 是否为当前用户的投稿（详情页判断是否显示编辑/撤回按钮，对齐 Flutter isOwnedBy）。 */
    fun isOwnedBy(currentAccountId: String?): Boolean =
        currentAccountId != null && authorAccountId == currentAccountId

    companion object {
        fun fromJson(json: JsonObject): SharedPetBuild {
            // build_snapshot 含 pet_name（旧版投稿缺失时兜底空串）
            val snapshot = json.getAsJsonObjectOrNull("build_snapshot")
            val petName = snapshot?.getStringOrEmpty("pet_name")
                ?: json.getStringOrEmpty("pet_name")
            return SharedPetBuild(
                id = json.getStringOrEmpty("id"),
                authorAccountId = json.getStringOrEmpty("author_account_id"),
                authorName = json.getStringOrEmpty("author_name").ifEmpty { "匿名用户" },
                authorAvatarUrl = json.getStringOrNull("author_avatar_url"),
                title = json.getStringOrEmpty("title").ifEmpty { "未命名配置" },
                description = json.getStringOrNull("description"),
                petName = petName,
                petTypes = json.getAsJsonArrayOrNull("pet_types")
                    ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                    .orEmpty(),
                tags = json.getAsJsonArrayOrNull("tags")
                    ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                    .orEmpty(),
                version = json.getIntOr("version", 1),
                copyCount = json.getIntOr("copy_count", 0),
                commentCount = json.getIntOr("comment_count", 0),
                likeCount = json.getIntOr("like_count", 0),
                dislikeCount = json.getIntOr("dislike_count", 0),
                shareCount = json.getIntOr("share_count", 0),
                isActive = json.getBooleanOr("is_active", true),
                likedByMe = json.getBooleanOr("liked_by_me", false),
                dislikedByMe = json.getBooleanOr("disliked_by_me", false),
                copiedByMe = json.getBooleanOr("copied_by_me", false),
                createdAt = json.getStringOrEmpty("created_at"),
                updatedAt = json.getStringOrEmpty("updated_at"),
                // 详情接口的 build_snapshot_json 为 JSON **字符串**（列表摘要无此字段）。
                buildSnapshotJson = json.getStringOrNull("build_snapshot_json"),
            )
        }

        /**
         * 解析服务端**裸 JSON 数组**列表响应（对齐旧 Dart 契约，2026-08-31 修正）。
         *
         * 服务端 GET /social/pet-builds 返回 `Json<Vec<SharedPetBuildSummary>>`（裸数组），
         * 并非 `{"builds":[...]}` 包装对象。
         */
        fun parseList(json: JsonArray): List<SharedPetBuild> =
            json.mapNotNull { if (it.isJsonObject) fromJson(it.asJsonObject) else null }
    }
}
