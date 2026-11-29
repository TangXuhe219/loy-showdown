package com.loyshowdown.core.data.util

/**
 * 上报/日志文本脱敏（ADR-199 §4.8 / ADR-365 单点实现）。
 *
 * 为什么抽出来：自动诊断（DiagnosticReportRepository）与一键日志包（LogBundleUploader）
 * 都要把自由文本里的令牌/身份键打码——两份正则各写一次必然漂移（L1-016）。
 * 显示名 / 精灵名 / 技能名**保留**（排障需要定位「名字错在哪」）。
 *
 * 覆盖范围（best-effort）：Bearer 令牌、JWT、`token=/password=/secret=/api_key=`、
 * `playerId=/uin=/roleId=/accountId=`、JSON 形态的身份键。
 */
object ReportSanitizer {

    /** 结构化字段的敏感键（递归掩码用）。 */
    val SECRET_KEY =
        Regex(
            "^(playerId|player_id|uin|roleId|role_id|accountId|account_id|qq|token|secret|password|authorization)$",
            RegexOption.IGNORE_CASE,
        )

    private val SECRET_TEXT = listOf(
        Regex("Bearer\\s+[A-Za-z0-9._-]+", RegexOption.IGNORE_CASE) to "Bearer ***",
        Regex("eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]+") to "***JWT***",
        Regex("(token|password|secret|api_key|authorization)\\s*=\\s*[^\\s,;&]+", RegexOption.IGNORE_CASE) to "$1=***",
        Regex("(playerId|player_id|uin|roleId|role_id|accountId|account_id|qq)\\s*=\\s*\\d{4,}", RegexOption.IGNORE_CASE) to "$1=***",
        Regex("\"(playerId|player_id|uin|roleId|role_id|accountId|account_id|qq)\"\\s*:\\s*\"?-?\\d{4,}\"?") to "\"$1\":***",
    )

    fun sanitizeText(text: String): String {
        var out = text
        SECRET_TEXT.forEach { (regex, replacement) -> out = regex.replace(out, replacement) }
        return out
    }
}
