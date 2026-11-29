package com.loyshowdown.app.widget

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL

/**
 * 远行商人桌面小部件原生数据层（2026-08-07）。
 *
 * 实际实现效果：
 * - 读取 Flutter 写入的共享存储（SharedPreferences 文件 "FlutterSharedPreferences"，
 *   键带 "flutter." 前缀，与 lib/services/merchant_widget_bridge.dart 约定一致）：
 *   * flutter.merchant_widget_snapshot        — 最近一次快照 JSON
 *   * flutter.merchant_widget_ticket          — 短时效匿名凭证（7 天）
 *   * flutter.merchant_widget_base_url        — 服务端基地址（App 写入，避免硬编码 URL）
 *   * flutter.merchant_widget_last_success_ts — 最近成功刷新时间戳
 * - fetchCurrent()：原生层直接 HTTP 拉取 GET /widget/merchant/current
 *   （Authorization: Bearer <ticket>，10s 超时）——独立刷新不依赖主 App 前台/后台
 * - 安全：ticket 仅只读商品数据；401 视为凭证失效，调用方清票并提示打开 App
 *
 * 分层：原生 widget 包，仅 IO（SharedPreferences + HTTP），无 UI 逻辑。
 */
object MerchantWidgetApi {

    /** Flutter shared_preferences 插件默认文件名（原生读取同款存储）。 */
    private const val PREF_NAME = "FlutterSharedPreferences"

    /** Flutter 键前缀。 */
    private const val FLUTTER_PREFIX = "flutter."

    /** 快照 JSON 键。 */
    private const val SNAPSHOT_KEY = "${FLUTTER_PREFIX}merchant_widget_snapshot"

    /** 凭证键。 */
    private const val TICKET_KEY = "${FLUTTER_PREFIX}merchant_widget_ticket"

    /** 服务端基地址键。 */
    private const val BASE_URL_KEY = "${FLUTTER_PREFIX}merchant_widget_base_url"

    /** 最近成功刷新时间戳键（毫秒）。 */
    private const val LAST_SUCCESS_KEY = "${FLUTTER_PREFIX}merchant_widget_last_success_ts"

    /** 请求超时（与服务端/客户端 10s 约定一致）。 */
    private const val TIMEOUT_MS = 10_000

    /** 手动刷新防抖窗口（毫秒，5 分钟）。 */
    const val MANUAL_DEBOUNCE_MS = 5 * 60 * 1000L

    /** 数据新鲜度短路窗口（毫秒，30 分钟）。 */
    const val FRESHNESS_MS = 30 * 60 * 1000L

    // ---------------------------------------------------------------------
    // 共享存储读写
    // ---------------------------------------------------------------------

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)

    /** 读取快照 JSON；无缓存返回 null。 */
    fun readSnapshotJson(context: Context): String? =
        prefs(context).getString(SNAPSHOT_KEY, null)

    /** 读取本地 ticket；无返回 null。 */
    fun readTicket(context: Context): String? =
        prefs(context).getString(TICKET_KEY, null)

    /** 清除本地 ticket（401 失效时调用，提示用户打开 App 重签）。 */
    fun clearTicket(context: Context) {
        prefs(context).edit().remove(TICKET_KEY).apply()
    }

    /** 读取服务端基地址；App 未写入时返回 null（无法请求）。 */
    fun readBaseUrl(context: Context): String? =
        prefs(context).getString(BASE_URL_KEY, null)

    /** 最近成功刷新时间戳（毫秒）；无返回 0。 */
    fun lastSuccessTs(context: Context): Long =
        prefs(context).getLong(LAST_SUCCESS_KEY, 0L)

    /** 记录最近成功刷新时间。 */
    fun markSuccess(context: Context) {
        prefs(context).edit().putLong(LAST_SUCCESS_KEY, System.currentTimeMillis()).apply()
    }

    // ---------------------------------------------------------------------
    // 独立刷新（原生 HTTP，不经 Flutter 引擎）
    // ---------------------------------------------------------------------

    /** 拉取结果。 */
    sealed class FetchResult {
        /** 成功（快照 JSON 已更新到共享存储）。 */
        data class Success(val snapshot: JSONObject) : FetchResult()

        /** ticket 失效（401）——调用方清票并提示打开 App。 */
        object TicketInvalid : FetchResult()

        /** 网络/服务端错误（保留缓存兜底）。 */
        data class NetworkError(val message: String) : FetchResult()
    }

    /**
     * 拉取当前快照并写回共享存储。
     *
     * 成功时同时调用 [markSuccess] 并返回 [FetchResult.Success]；
     * 供 [MerchantRefreshWorker] 调用，更新 RemoteViews 渲染。
     */
    fun fetchCurrent(context: Context): FetchResult {
        val baseUrl = readBaseUrl(context) ?: return FetchResult.NetworkError("base_url 未配置")
        val ticket = readTicket(context) ?: return FetchResult.NetworkError("ticket 未配置")
        val url = URL("${baseUrl.trimEnd('/')}/widget/merchant/current")
        val conn = url.openConnection() as HttpURLConnection
        return try {
            conn.requestMethod = "GET"
            conn.connectTimeout = TIMEOUT_MS
            conn.readTimeout = TIMEOUT_MS
            conn.setRequestProperty("Authorization", "Bearer $ticket")
            conn.setRequestProperty("Accept", "application/json")
            when (conn.responseCode) {
                HttpURLConnection.HTTP_OK -> {
                    val body = readBody(conn.inputStream)
                    val json = JSONObject(body)
                    // 写回共享存储（App 下次打开也能读到最新，两端同源）
                    prefs(context).edit().putString(SNAPSHOT_KEY, body).apply()
                    markSuccess(context)
                    FetchResult.Success(json)
                }
                HttpURLConnection.HTTP_UNAUTHORIZED -> FetchResult.TicketInvalid
                else -> FetchResult.NetworkError("HTTP ${conn.responseCode}")
            }
        } catch (e: Exception) {
            FetchResult.NetworkError(e.message ?: "网络异常")
        } finally {
            conn.disconnect()
        }
    }

    private fun readBody(stream: java.io.InputStream): String {
        val reader = BufferedReader(InputStreamReader(stream, Charsets.UTF_8))
        val sb = StringBuilder()
        reader.use { r ->
            var line = r.readLine()
            while (line != null) {
                sb.append(line)
                line = r.readLine()
            }
        }
        return sb.toString()
    }

    // ---------------------------------------------------------------------
    // 快照 JSON 解析（渲染用）
    // ---------------------------------------------------------------------

    /** 从快照 JSON 中取字符串字段；缺省返回 fallback。 */
    fun str(json: JSONObject, key: String, fallback: String = ""): String =
        if (json.has(key) && !json.isNull(key)) json.getString(key) else fallback

    /** 从快照 JSON 中取整数字段；缺省返回 fallback。 */
    fun int(json: JSONObject, key: String, fallback: Int = 0): Int =
        if (json.has(key) && !json.isNull(key)) json.getInt(key) else fallback

    /** 商品名称列表（取前 [max] 个非空名）。 */
    fun goodsNames(json: JSONObject, max: Int = 3): List<String> {
        val result = mutableListOf<String>()
        if (!json.has("goods") || json.isNull("goods")) return result
        val goods = json.getJSONArray("goods")
        for (i in 0 until goods.length()) {
            if (result.size >= max) break
            val item = goods.optJSONObject(i) ?: continue
            val name = item.optString("name", "").trim()
            if (name.isNotEmpty()) result.add(name)
        }
        return result
    }
}
