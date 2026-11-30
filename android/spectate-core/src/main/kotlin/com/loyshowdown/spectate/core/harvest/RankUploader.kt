package com.loyshowdown.spectate.core.harvest

import com.loyshowdown.spectate.core.net.SpectateServer
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * 羁绊排行分块上传（ADR-431 D3）。
 *
 * 鉴权链：监控号 access token（[SpectateSession]）→ `GET /game-rank/upload-token`（24h）
 * → `POST /game-rank/upload?period=&capturedAt=`（`X-Upload-Token`）。
 * **零网页依赖、零内置令牌**：取不到就显式失败，禁止静默跳过（L1-019）。
 *
 * 口径与主应用一致：
 * - `period` = 文件名日期 `yyyyMMdd` → `yyyy-MM-dd`；
 * - `capturedAt` = 文件名导出时刻（RFC3339 **必带秒**：秒=0 时 `toString()` 会省秒，
 *   服务端 RFC3339 校验 400，2026-11-25 事故）；
 * - 服务端 `ingest` 按族系合并同 period 并内联算派生层 ⇒ 上传成功即 Web 可见。
 */
class RankUploader(
    private val accessTokenProvider: () -> String?,
    private val baseUrl: String = SpectateServer.BASE_URL,
    private val http: OkHttpClient = SpectateServer.http,
    /**
     * access token 过期时刷新会话（SpectateSession.refresh）。
     *
     * 2026-11-30 实机：登录后隔 20 分钟才点采集球，access token（15 分钟）已过期，
     * 取上传令牌恒 401。没有这个回调，整轮分块都传不上去。
     */
    private val refreshAccessToken: (() -> Boolean)? = null,
) {

    sealed interface Outcome {
        data class Uploaded(val period: String, val familyCount: Int, val entryCount: Int) : Outcome
        data class Failed(val reason: String, val retryable: Boolean) : Outcome
        data object NotLoggedIn : Outcome
    }

    @Volatile
    private var token: String? = null

    @Volatile
    private var tokenExpiresAtMs: Long = 0L

    /** 最近一次取令牌失败原因（UI 显式展示用）。 */
    @Volatile
    var lastError: String? = null
        private set

    fun clearToken() {
        token = null
        tokenExpiresAtMs = 0L
    }

    /**
     * 取（并缓存）24h 上传令牌。
     *
     * @return null = 未登录或服务端拒绝（原因在 [lastError]）
     */
    fun ensureToken(force: Boolean = false): String? {
        val cached = token
        if (!force && cached != null && System.currentTimeMillis() < tokenExpiresAtMs) return cached
        var issued = requestToken()
        // access token 过期（401）：刷新会话后重试一次（refresh token 有效即可续上）
        if (issued == null && lastError == "token_http_401" &&
            refreshAccessToken?.invoke() == true
        ) {
            issued = requestToken()
        }
        return issued
    }

    /** 单次取令牌（不含缓存与刷新逻辑）。 */
    private fun requestToken(): String? {
        val access = accessTokenProvider()?.trim().orEmpty()
        if (access.isEmpty()) {
            lastError = "not_logged_in"
            return null
        }
        val req = Request.Builder()
            .url("$baseUrl/game-rank/upload-token")
            .header("Authorization", "Bearer $access")
            .get()
            .build()
        return try {
            http.newCall(req).execute().use { resp ->
                val text = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    lastError = "token_http_${resp.code}"
                    return null
                }
                val json = runCatching { JSONObject(text) }.getOrNull()
                val value = json?.optString("token").orEmpty()
                if (value.isBlank()) {
                    lastError = "token_empty"
                    return null
                }
                val ttl = json?.optLong("ttlSeconds", DEFAULT_TTL_SECONDS) ?: DEFAULT_TTL_SECONDS
                token = value
                tokenExpiresAtMs = System.currentTimeMillis() +
                    ((ttl - 60L).coerceAtLeast(60L)) * 1000L
                lastError = null
                value
            }
        } catch (t: Throwable) {
            lastError = "token_io:${t.javaClass.simpleName}"
            null
        }
    }

    /** 上传一个分块；失败原因显式返回，文件保留由调用方决定。 */
    fun upload(file: File): Outcome {
        if (!file.isFile) return Outcome.Failed("file_missing:${file.name}", false)
        val period = periodOf(file.name) ?: return Outcome.Failed("bad_period:${file.name}", false)
        val capturedAt = capturedAtOf(file.name)
        var issued = ensureToken()
        if (issued == null) {
            return if (lastError == "not_logged_in") Outcome.NotLoggedIn
            else Outcome.Failed(lastError ?: "no_token", true)
        }
        var outcome = post(file, issued, period, capturedAt)
        if (outcome is Outcome.Failed && outcome.reason.startsWith("http_401")) {
            // 令牌过期/失效：强取一次再试（24h 令牌在长跑里可能跨过期点）
            issued = ensureToken(force = true) ?: return outcome
            outcome = post(file, issued, period, capturedAt)
        }
        return outcome
    }

    private fun post(file: File, issued: String, period: String, capturedAt: String): Outcome {
        val url = "$baseUrl/game-rank/upload" +
            "?period=${enc(period)}&capturedAt=${enc(capturedAt)}"
        val req = Request.Builder()
            .url(url)
            .header("X-Upload-Token", issued)
            .post(file.asRequestBody(TEXT))
            .build()
        return try {
            http.newCall(req).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    // 5xx 可重试；4xx（令牌/参数/期次问题）重试无用
                    return Outcome.Failed("http_${resp.code}:${body.take(120)}", resp.code >= 500)
                }
                val json = runCatching { JSONObject(body) }.getOrNull()
                Outcome.Uploaded(
                    period = json?.optString("periodKey").orEmpty().ifBlank { period },
                    familyCount = json?.optInt("familyCount", 0) ?: 0,
                    entryCount = json?.optInt("entryCount", 0) ?: 0,
                )
            }
        } catch (t: Throwable) {
            Outcome.Failed("io:${t.javaClass.simpleName}", true)
        }
    }

    companion object {
        private const val DEFAULT_TTL_SECONDS = 86_400L
        private val TEXT = "text/plain; charset=utf-8".toMediaType()
        private val STAMP = Regex("(\\d{8})_(\\d{6})")
        private val OUT_FORMAT = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US)
        private val IN_FORMAT = DateTimeFormatter.ofPattern("yyyyMMddHHmmss", Locale.US)

        /** 文件名日期段 → 期次（`yyyy-MM-dd`）；不符合命名返回 null。 */
        fun periodOf(fileName: String): String? {
            val m = STAMP.find(fileName) ?: return null
            val d = m.groupValues[1]
            return "${d.substring(0, 4)}-${d.substring(4, 6)}-${d.substring(6, 8)}"
        }

        /** 文件名导出时刻 → RFC3339（**必带秒**）；解析失败回退当前时刻。 */
        fun capturedAtOf(
            fileName: String,
            zone: ZoneId = ZoneId.systemDefault(),
            now: OffsetDateTime = OffsetDateTime.now(),
        ): String {
            val m = STAMP.find(fileName)
            val parsed = m?.let {
                runCatching {
                    LocalDateTime.parse(it.groupValues[1] + it.groupValues[2], IN_FORMAT)
                }.getOrNull()
            }
            val t = parsed?.atZone(zone)?.toOffsetDateTime() ?: now
            return t.withNano(0).format(OUT_FORMAT)
        }

        private fun enc(value: String): String = URLEncoder.encode(value, "UTF-8")
    }
}
