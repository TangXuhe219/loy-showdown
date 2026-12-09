package com.loyshowdown.core.data.model

import com.google.gson.JsonArray
import com.google.gson.JsonObject

/**
 * 用户反馈客户端数据模型（对齐 Flutter lib/models/feedback_data.dart）。
 *
 * - [FeedbackType]：4 种反馈类型（数据错误/界面问题/功能建议/其他），与服务端枚举对齐
 * - [FeedbackStatus]：4 态状态流转（待处理/处理中/待验证/已关闭），与服务端枚举对齐
 * - [FeedbackPriority]：3 级优先级（P0-致命/P1-严重/P2-一般），与服务端枚举对齐
 * - [FeedbackSubmitRequest]：用户提交反馈的请求体模型（含环境快照+截图）
 * - [FeedbackItem]：用户反馈列表项模型（GET /feedback/mine 响应）
 * - [FeedbackScreenshotData]：截图上传数据模型（base64 编码）
 *
 * 与 bug_report_data.dart 区分：Feedback 面向通用用户反馈（仅 feedback_type +
 * description），脱离对局上下文。
 * 解析/序列化采用 Gson JsonObject 手动解析（与 SharedLineup.kt 风格一致，
 * 复用同包 internal 安全读取辅助函数）。
 * 纯数据模型，不依赖 Drift / Riverpod / UI。
 */

/** 用户反馈类型（对齐 Flutter FeedbackType，与服务端枚举对齐）。 */
enum class FeedbackType(val apiValue: String, val label: String) {
    /** 数据错误（精灵/技能数据与实际不符）。 */
    dataError("data_error", "数据错误"),

    /** 界面问题（UI 显示异常/交互不一致）。 */
    uiIssue("ui_issue", "界面问题"),

    /** 功能建议（新功能需求/现有功能改进）。 */
    featureRequest("feature_request", "功能建议"),

    /** 其他。 */
    other("other", "其他");

    companion object {
        /** 从服务端存储值解析，未知值兜底为 [other]（对齐 Flutter FeedbackType.parse）。 */
        fun parse(value: String?): FeedbackType = when (value) {
            "data_error" -> dataError
            "ui_issue" -> uiIssue
            "feature_request" -> featureRequest
            else -> other
        }
    }
}

/**
 * 反馈状态（对齐 Flutter FeedbackStatus，与服务端枚举对齐，4 态流转）。
 *
 * 状态流转规则（与服务端 canTransitionTo 一致）：
 * - pending → in_progress, closed
 * - in_progress → pending_verification, closed, pending
 * - pending_verification → closed, in_progress
 * - closed → pending（重新打开）
 */
enum class FeedbackStatus(val apiValue: String, val label: String) {
    /** 待处理（用户刚提交，管理员尚未处理）。 */
    pending("pending", "待处理"),

    /** 处理中（管理员已查看，正在处理）。 */
    inProgress("in_progress", "进行中"),

    /** 待验证（管理员标记已解决，等待用户确认）。 */
    pendingVerification("pending_verification", "待验证"),

    /** 已关闭（用户已确认解决 / 管理员直接关闭）。 */
    closed("closed", "已关闭");

    companion object {
        /** 从服务端存储值解析，未知值兜底为 [pending]（对齐 Flutter FeedbackStatus.parse）。 */
        fun parse(value: String?): FeedbackStatus = when (value) {
            "pending" -> pending
            "in_progress" -> inProgress
            "pending_verification" -> pendingVerification
            "closed" -> closed
            else -> pending
        }
    }
}

/** 反馈优先级（对齐 Flutter FeedbackPriority，与服务端枚举对齐）。 */
enum class FeedbackPriority(val apiValue: String, val label: String) {
    /** P0-致命（阻断核心功能）。 */
    p0("p0", "P0-致命"),

    /** P1-严重（影响主要功能）。 */
    p1("p1", "P1-严重"),

    /** P2-一般（次要问题/建议）。 */
    p2("p2", "P2-一般");

    companion object {
        /** 从服务端存储值解析，未知值兜底为 [p2]（对齐 Flutter FeedbackPriority.parse）。 */
        fun parse(value: String?): FeedbackPriority = when (value) {
            "p0" -> p0
            "p1" -> p1
            else -> p2
        }
    }
}

/**
 * 截图上传数据（对齐 Flutter FeedbackScreenshotData，base64 编码）。
 *
 * 客户端将图片读取为 base64 字符串后，嵌入 JSON 上传到服务端。
 * 服务端解码后存文件系统，DB 记录相对路径。
 */
data class FeedbackScreenshotData(
    /** base64 编码的图片数据（不含 data URI 前缀）。 */
    val base64Data: String,
    /** 原始文件名（可空，服务端用于日志记录）。 */
    val filename: String?,
) {
    /** 序列化为 JSON（用于 POST /feedback 的 screenshots 数组元素，对齐 Flutter toJson）。 */
    fun toJson(): JsonObject = JsonObject().apply {
        addProperty("data", base64Data)
        filename?.let { addProperty("filename", it) }
    }
}

/**
 * 反馈提交请求体模型（对齐 Flutter FeedbackSubmitRequest，增强版）。
 *
 * 由客户端构建，通过 POST /feedback 发送到服务端。
 * 服务端响应：`{"id": <int>, "status": "pending", "message": "已提交，感谢您的反馈"}`
 */
data class FeedbackSubmitRequest(
    /** 反馈类型。 */
    val feedbackType: FeedbackType,
    /** 用户填写的反馈描述。 */
    val description: String,
    /**
     * 环境快照 JSON 字符串（由 EnvironmentSnapshot.toJsonString() 生成）。
     *
     * 格式：`{"app_version":"1.2.3","build_number":"42","device_model":"iPhone15,2",...}`
     * 服务端原样存储，不解析（前端展示时再格式化）。
     * 为 null 时服务端不记录环境信息。
     */
    val envInfo: String?,
    /**
     * 截图列表（base64 编码，最多 5 张，单张 ≤ 2MB）。
     * 为 null 或空列表时不附带截图。
     */
    val screenshots: List<FeedbackScreenshotData>?,
) {
    /** 序列化为 JSON（用于 HTTP 请求体，对齐 Flutter toJson）。 */
    fun toJson(): JsonObject = JsonObject().apply {
        addProperty("feedback_type", feedbackType.apiValue)
        addProperty("description", description)
        envInfo?.let { addProperty("env_info", it) }
        if (!screenshots.isNullOrEmpty()) {
            val arr = JsonArray()
            screenshots.forEach { arr.add(it.toJson()) }
            add("screenshots", arr)
        }
    }
}

/**
 * 反馈列表项模型（对齐 Flutter FeedbackItem，GET /feedback/mine 响应）。
 *
 * 用于客户端「我的反馈」时间线展示。
 * 字段与服务端 _feedbackToJson() 输出对齐。
 */
data class FeedbackItem(
    /** 反馈 ID。 */
    val id: Int,
    /** 反馈类型。 */
    val feedbackType: FeedbackType,
    /** 反馈描述。 */
    val description: String,
    /** 当前状态。 */
    val status: FeedbackStatus,
    /** 优先级。 */
    val priority: FeedbackPriority,
    /** 创建时间（ISO 8601 UTC）。 */
    val createdAt: String,
    /** 最后更新时间（ISO 8601 UTC）。 */
    val updatedAt: String,
    /** 管理员备注（可空）。 */
    val adminNote: String?,
    /** 解决时间（ISO 8601 UTC，可空）。 */
    val resolvedAt: String?,
    /** 环境快照 JSON 字符串（可空）。 */
    val envInfo: String?,
    /** 可能重复的反馈 ID（可空，服务端相似度去重标记）。 */
    val possibleDuplicateOf: Int?,
) {
    companion object {
        /** 从服务端 JSON 解析（对齐 Flutter FeedbackItem.fromJson）。 */
        fun fromJson(json: JsonObject): FeedbackItem = FeedbackItem(
            id = json.getIntOr("id", 0),
            feedbackType = FeedbackType.parse(json.getStringOrNull("feedback_type")),
            description = json.getStringOrEmpty("description"),
            status = FeedbackStatus.parse(json.getStringOrNull("status")),
            priority = FeedbackPriority.parse(json.getStringOrNull("priority")),
            createdAt = json.getStringOrEmpty("created_at"),
            updatedAt = json.getStringOrEmpty("updated_at"),
            adminNote = json.getStringOrNull("admin_note"),
            resolvedAt = json.getStringOrNull("resolved_at"),
            envInfo = json.getStringOrNull("env_info"),
            possibleDuplicateOf = json.getIntOrNull("possible_duplicate_of"),
        )
    }
}

/** 可空 Int 安全读取（本文件专用，风格与 SharedLineup.kt 辅助函数一致）。 */
private fun JsonObject.getIntOrNull(key: String): Int? =
    if (has(key) && !get(key).isJsonNull) runCatching { get(key).asInt }.getOrNull() else null

/**
 * 反馈会话消息（ADR-461，GET/POST /feedback/{id}/messages 响应元素）。
 *
 * `authorRole`：`user`（作者本人）/ `admin`（管理员回复）。服务端按 id 升序返回，
 * 客户端按数组顺序渲染即可（append-only，不重排）。
 */
data class FeedbackMessage(
    val id: Int,
    val feedbackId: Int,
    val authorRole: String,
    val content: String,
    val createdAt: String,
) {
    /** 是否为管理员消息（UI 决定气泡方向 / 标签）。 */
    val isAdmin: Boolean get() = authorRole == "admin"

    companion object {
        fun fromJson(json: JsonObject): FeedbackMessage = FeedbackMessage(
            id = json.getIntOr("id", 0),
            feedbackId = json.getIntOr("feedback_id", 0),
            authorRole = json.getStringOrEmpty("author_role"),
            content = json.getStringOrEmpty("content"),
            createdAt = json.getStringOrEmpty("created_at"),
        )
    }
}
