package com.loyshowdown.core.data.model

import com.google.gson.JsonArray
import com.google.gson.JsonObject

/**
 * 版本更新公告客户端数据模型（对齐 Flutter lib/models/announcement_data.dart）。
 *
 * 对应服务端 GET /api/announcements 公开端响应：
 * - [AnnouncementLevel]：3 种级别（常规/警告/紧急），与服务端枚举对齐
 * - [AnnouncementTargetType]：2 种目标类型（App/数据包），与服务端枚举对齐
 * - [AnnouncementStatus]：2 种状态（草稿/已发布），仅管理端返回，客户端列表页不使用
 * - [AnnouncementRecord]：单条公告记录（不可变），从服务端公开端 JSON 解析
 * - [AnnouncementPage]：分页结果（announcements + total + limit + offset）
 *
 * 解析采用 Gson JsonObject 手动解析（与 SharedLineup.kt 风格一致，
 * 复用同包 internal 安全读取辅助函数）。
 * 纯数据模型，不依赖 Drift / Riverpod / UI。
 */

/** 版本更新公告级别（对齐 Flutter AnnouncementLevel，与服务端枚举对齐）。 */
enum class AnnouncementLevel(val apiValue: String, val label: String) {
    /** 常规更新日志。 */
    info("info", "常规"),

    /** 含行为变更/不兼容修改。 */
    warning("warning", "警告"),

    /** 紧急修复/严重 Bug 修复。 */
    error("error", "紧急");

    companion object {
        /** 从服务端存储值解析，未知值兜底为 [info]（对齐 Flutter AnnouncementLevel.parse）。 */
        fun parse(value: String?): AnnouncementLevel = when (value) {
            "warning" -> warning
            "error" -> error
            else -> info
        }
    }
}

/** 版本更新公告目标类型（对齐 Flutter AnnouncementTargetType，与服务端枚举对齐）。 */
enum class AnnouncementTargetType(val apiValue: String, val label: String) {
    /** App 客户端版本更新（对应 pubspec.yaml version）。 */
    app("app", "App"),

    /** 数据包版本更新（对应 pack_version/build_id）。 */
    pack("pack", "数据包");

    companion object {
        /** 从服务端存储值解析，未知值兜底为 [app]（对齐 Flutter AnnouncementTargetType.parse）。 */
        fun parse(value: String?): AnnouncementTargetType = when (value) {
            "pack" -> pack
            else -> app
        }
    }
}

/**
 * 版本更新公告状态（对齐 Flutter AnnouncementStatus，仅管理端返回，客户端列表页不使用）。
 *
 * 公开端 GET /api/announcements 强制筛选 status='published'，
 * 客户端列表页收到的所有公告均为已发布状态。
 */
enum class AnnouncementStatus(val apiValue: String) {
    /** 草稿（管理端未发布）。 */
    draft("draft"),

    /** 已发布。 */
    published("published");

    companion object {
        /** 从服务端存储值解析，未知值兜底为 [draft]（对齐 Flutter AnnouncementStatus.parse）。 */
        fun parse(value: String?): AnnouncementStatus = when (value) {
            "published" -> published
            else -> draft
        }
    }
}

/** 公告标签（受控词表，2026-09-28 公告标签化批；镜像服务端 `models/announcement.rs` ANNOUNCEMENT_TAGS）。 */
enum class AnnouncementTag(val apiValue: String, val label: String) {
    /** 功能更新。 */
    UPDATE("update", "功能更新"),

    /** 问题修复。 */
    FIX("fix", "问题修复"),

    /** 平衡调整。 */
    BALANCE("balance", "平衡调整"),

    /** 活动。 */
    ACTIVITY("activity", "活动"),

    /** 维护。 */
    MAINTENANCE("maintenance", "维护"),

    /** 系统。 */
    SYSTEM("system", "系统");

    companion object {
        /** 词表值 → 中文文案（未知值兜底原样展示，对齐服务端客户端兼容口径）。 */
        fun labelOf(value: String): String = entries.firstOrNull { it.apiValue == value }?.label ?: value

        /** 词表展示顺序（筛选行排序用；未知值由调用方排尾部）。 */
        val order: List<String> = entries.map { it.apiValue }
    }
}

/**
 * 公告条目（2026-09-29 条目级标签批）：单条公告正文拆为逐条小公告，每条独立标签；
 * 对齐服务端 `models::announcement::AnnouncementItem`（{content, tags[]}）。
 */
data class AnnouncementItemData(
    /** 条目文本（单行小公告）。 */
    val content: String,
    /** 条目标签（受控词表值；空 = 不参与标签筛选）。 */
    val tags: List<String> = emptyList(),
)

/**
 * 版本更新公告记录（对齐 Rust battle-server Announcement 模型，2026-08-31 契约修正）。
 *
 * 服务端公开端返回单条字段（models/announcement.rs）：
 * `id(String)/title/content/category("system"|"update"|"event"|"maintenance")/is_important/created_at`
 * —— 与旧 Dart 契约（level/target_type/target_version/tags/url/dismissable/published_at）不同，
 * Android 在解析层做字段映射：category→level、is_important→dismissable、created_at→publishedAt；
 * target_version/tags/url 服务端不返回，兜底为空值。
 */
data class AnnouncementRecord(
    /** 公告 ID（服务端 UUID 字符串，直接按 String 解析；禁止转 Int——多条公告会同时兜底成同一值，LazyColumn key 冲突必崩）。 */
    val id: String,
    /** 公告标题（如「v1.2.0 更新」）。 */
    val title: String,
    /** 公告内容（多行纯文本，支持 \n 换行）。 */
    val content: String,
    /** 公告分类原值（服务端 category："system"|"update"|"event"|"maintenance"；
     *  ADR-424 公告弹窗 chip 用——与 Web AnnouncementCategoryChip 同词表）。 */
    val category: String = "",
    /** 公告级别（服务端 category 映射，未知兜底 [info]）。 */
    val level: AnnouncementLevel = AnnouncementLevel.info,
    /** 目标类型（App / 数据包，服务端不返回，默认 App）。 */
    val targetType: AnnouncementTargetType = AnnouncementTargetType.app,
    /** 关联版本号（服务端不返回，空串）。 */
    val targetVersion: String,
    /** 自定义标签数组（服务端不返回，空数组）。 */
    val tags: List<String> = emptyList(),
    /** 详情链接（服务端不返回，null）。 */
    val url: String? = null,
    /** 是否可关闭（服务端 is_important 反转：重要公告不可关闭）。 */
    val dismissable: Boolean = true,
    /** 发布时间（服务端 created_at）。 */
    val publishedAt: String? = null,
    /** 条目列表（2026-09-29 条目级标签批；空 = 旧形态公告，回退整段渲染）。 */
    val items: List<AnnouncementItemData> = emptyList(),
) {
    companion object {
        /**
         * 从服务端公开端 JSON 解析（对齐 Rust Announcement 模型字段映射）。
         *
         * 服务端公开端 JSON 字段：id/title/content/category/is_important/created_at/tags/items。
         */
        fun fromJson(json: JsonObject): AnnouncementRecord = AnnouncementRecord(
            id = json.getStringOrEmpty("id"),
            title = json.getStringOrEmpty("title"),
            content = json.getStringOrEmpty("content"),
            category = json.getStringOrNull("category") ?: "",
            level = AnnouncementLevel.parse(json.getStringOrNull("category")),
            targetVersion = "",
            tags = runCatching {
                val arr = json.get("tags")
                if (arr == null || !arr.isJsonArray) emptyList()
                else arr.asJsonArray.filter { it.isJsonPrimitive }.map { it.asString }
            }.getOrDefault(emptyList()),
            dismissable = !json.getBooleanOr("is_important", false),
            publishedAt = json.getStringOrNull("created_at"),
            items = runCatching {
                val arr = json.get("items")
                if (arr == null || !arr.isJsonArray) emptyList()
                else arr.asJsonArray.mapNotNull { el ->
                    if (!el.isJsonObject) null
                    else AnnouncementItemData(
                        content = el.asJsonObject.getStringOrEmpty("content"),
                        tags = el.asJsonObject.get("tags")?.takeIf { it.isJsonArray }
                            ?.asJsonArray
                            ?.filter { it.isJsonPrimitive }
                            ?.map { it.asString }
                            ?: emptyList(),
                    )
                }
            }.getOrDefault(emptyList()),
        )
    }
}

/**
 * 公告列表结果（2026-08-31 契约修正：服务端返回裸数组，无分页字段）。
 *
 * 服务端 GET /api/announcements 返回 `Json<Vec<Announcement>>` 裸数组（全量），
 * 无 total/limit/offset；[total] 兜底为当前列表长度，[hasMore] 恒 false（不支持分页）。
 */
data class AnnouncementPage(
    /** 当前页公告列表。 */
    val announcements: List<AnnouncementRecord>,
    /** 公告总数（服务端不返回，兜底为列表长度）。 */
    val total: Int,
    /** 每页条数（客户端传入值）。 */
    val limit: Int,
    /** 当前页偏移量（客户端传入值）。 */
    val offset: Int,
) {
    /** 是否还有更多数据（服务端全量返回，恒 false）。 */
    val hasMore: Boolean
        get() = offset + announcements.size < total

    companion object {
        /** 从服务端**裸数组**解析（对齐 Rust `Json<Vec<Announcement>>`）。 */
        fun fromJson(json: JsonArray): AnnouncementPage {
            val announcements = json.mapNotNull { if (it.isJsonObject) AnnouncementRecord.fromJson(it.asJsonObject) else null }
            return AnnouncementPage(
                announcements = announcements,
                total = announcements.size,
                limit = 0,
                offset = 0,
            )
        }
    }
}
