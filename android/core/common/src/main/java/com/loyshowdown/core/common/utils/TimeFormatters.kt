package com.loyshowdown.core.common.utils

import java.time.Instant
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.util.Locale

/**
 * 时间格式化工具（纯函数，无 UI/IO 依赖，可脱离平台单测，L2-004）。
 *
 * 2026-09-01（P3-5 feature 拆分）：原为 app.ui.screens 包级共享函数，被 account 域
 * （FeedbackScreen）与 social 域（InvitationScreen）跨模块使用。按 L1-016「收敛不变量、
 * 禁止复制」下沉 core:common，两模块统一引用单一实现。
 *
 * 2026-10-27（用户口径）：所有日期时间一律 `yyyy年MM月dd日 HH:mm`（本地时区、24 小时制），
 * 取代此前的 `yyyy-MM-dd HH:mm` / `MM-dd HH:mm` 与「刚刚/N分钟前/MM-dd」相对时间；
 * 管理端 / Web / Android 三端同形。
 */

/** 统一输出模板：`2026年10月27日 20:03`（固定 Locale.US 保证数字为半角阿拉伯数字）。 */
private const val DATE_TIME_TEMPLATE = "%04d年%02d月%02d日 %02d:%02d"

/** 格式化 ISO 8601 时间为 `yyyy年MM月dd日 HH:mm`（本地时间；解析失败原样返回）。 */
fun formatIsoTime(iso8601: String): String {
    if (iso8601.isBlank()) return iso8601
    return try {
        val dt = OffsetDateTime.parse(iso8601)
            .atZoneSameInstant(ZoneId.systemDefault())
            .toLocalDateTime()
        renderLocalTime(dt)
    } catch (_: Exception) {
        // 兼容无时区后缀的旧文本（服务端历史上出现过 `2026-10-27T11:37:36`）
        try {
            renderLocalTime(LocalDateTime.parse(iso8601))
        } catch (_: Exception) {
            iso8601
        }
    }
}

/** 毫秒时间戳 → `yyyy年MM月dd日 HH:mm`（本地时间）。 */
fun formatEpochMillisTime(epochMillis: Long): String =
    renderLocalTime(Instant.ofEpochMilli(epochMillis).atZone(ZoneId.systemDefault()).toLocalDateTime())

private fun renderLocalTime(dt: LocalDateTime): String = String.format(
    Locale.US,
    DATE_TIME_TEMPLATE,
    dt.year,
    dt.monthValue,
    dt.dayOfMonth,
    dt.hour,
    dt.minute,
)
