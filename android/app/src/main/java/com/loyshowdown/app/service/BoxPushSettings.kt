package com.loyshowdown.app.service

import android.content.Context

/**
 * 第二屏（盒子）连接配置：地址 + 配对 token，存 SharedPreferences。
 *
 * 地址格式：192.168.0.12:49777（自动补 http://）或完整 http://...；
 * 二维码文本格式：loybox://192.168.0.12:49777?token=xxxx。
 */
object BoxPushSettings {
    data class Config(val enabled: Boolean, val baseUrl: String, val token: String)

    private const val PREFS = "loy_box_push"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_BASE = "base_url"
    private const val KEY_TOKEN = "token"

    fun load(context: Context): Config {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return Config(
            enabled = prefs.getBoolean(KEY_ENABLED, false),
            baseUrl = prefs.getString(KEY_BASE, "").orEmpty(),
            token = prefs.getString(KEY_TOKEN, "").orEmpty(),
        )
    }

    fun save(context: Context, config: Config) {
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_ENABLED, config.enabled)
            .putString(KEY_BASE, normalize(config.baseUrl))
            .putString(KEY_TOKEN, config.token.trim())
            .apply()
    }

    /** 归一化：补 http://、去尾斜杠、去空白。空串原样返回（由调用方判空）。 */
    fun normalize(input: String): String {
        val trimmed = input.trim()
        if (trimmed.isEmpty()) return ""
        val withScheme = if (trimmed.startsWith("http://", true) || trimmed.startsWith("https://", true)) {
            trimmed
        } else {
            "http://$trimmed"
        }
        return withScheme.trimEnd('/')
    }

    /** 解析二维码文本（loybox://host:port?token=...）；不是该前缀返回 null。 */
    fun parseQr(text: String): Config? {
        val raw = text.trim()
        if (!raw.startsWith("loybox://", ignoreCase = true)) return null
        val rest = raw.substring("loybox://".length)
        val parts = rest.split("?token=", limit = 2)
        if (parts.size != 2) return null
        val host = parts[0].trim()
        val token = parts[1].trim()
        if (host.isEmpty() || token.isEmpty()) return null
        return Config(enabled = true, baseUrl = normalize(host), token = token)
    }
}
