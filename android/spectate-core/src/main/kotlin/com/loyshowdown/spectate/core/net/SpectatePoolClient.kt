package com.loyshowdown.spectate.core.net

import android.util.Log
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/**
 * 号池客户端（ADR-416 D3.2 · 2026-11-26）：拉池 / 认领 / 心跳 / 释放 / 上报。
 *
 * 与主应用零依赖，只依赖 [SpectateServer] + [SpectateSession]。
 * 全部方法 **串行执行在调用方协程里**（本类不持线程，不阻塞主线程：调用方须在 IO 派发）。
 *
 * 语义纪律（ADR-416 §7）：
 * - `claim` 失败（denied / cooling / forbidden）一律**不重试死磕**——号池不浪费原则；
 * - `release(reason)` 原样上报（settled / not_in_battle / error / panel_lost / manual），
 *   供管理端归因，不做映射猜测；
 * - 401 自动刷新一次令牌再重试原请求；刷新失败返回明确错误码。
 */
interface SpectatePoolApi {
    /** 拉我的池（含条目状态）。 */
    fun fetchPools(): List<SpectatePoolClient.Pool>
    /** 认领（同设备重复 = 幂等续租）。 */
    fun claim(poolId: String, uin: Long, shadowOf: Long?): SpectatePoolClient.ClaimResult
    /** 心跳续租。 */
    fun heartbeat(poolId: String, uin: Long, matchKey: String?, spectating: Boolean): Boolean
    /** 释放租约。 */
    fun release(poolId: String, uin: Long, reason: String): Boolean
    /** 设备状态上报。 */
    fun report(watchingUin: Long?, protocolOk: String?, corpusCount: Int?, appVersion: String?, note: String?): Boolean

    /**
     * **影子任务下发**（主监控专用，ADR-416 · 2026-11-27 角色分段）：
     * 把「我正在观战的 `watchedUin` 这局的对手 `opponentUin`」登记进池子，
     * 影子监控端只认领这类条目。
     */
    fun publishShadow(poolId: String, watchedUin: Long, opponentUin: Long): Boolean
}

class SpectatePoolClient(private val session: SpectateSession) : SpectatePoolApi {

    /** 池内条目快照（设备端调度只看这个）。 */
    data class PoolItem(
        val gameUin: Long,
        val status: String,
        val holderAccountId: String?,
        val holderDeviceId: String?,
        val matchKey: String?,
        val shadowOf: Long?,
        val leaseUntilMs: Long,
        val coolingUntilMs: Long,
        val lastReason: String?,
    )

    data class Pool(
        val poolId: String,
        val name: String,
        val note: String?,
        val items: List<PoolItem>,
    )

    /** 认领结果（与 ADR-416 §D3.2 的 result 字段一一对应）。 */
    sealed interface ClaimResult {
        data class Granted(val leaseUntilMs: Long, val heartbeatSec: Int) : ClaimResult
        data class Denied(
            val holderAccountId: String?,
            val holderDeviceId: String?,
            val matchKey: String?,
            val leaseUntilMs: Long,
            val shadowOf: Long?,
        ) : ClaimResult
        data object Cooling : ClaimResult
        data object NotInPool : ClaimResult
        data object Forbidden : ClaimResult
        data class Error(val reason: String) : ClaimResult
    }

    /** 拉我的池（含条目状态）。失败返回空列表 + [lastError]。 */
    @Volatile
    var lastError: String? = null
        private set

    override fun fetchPools(): List<Pool> {
        val text = request("GET", SpectateServer.POOLS, null) ?: return emptyList()
        return try {
            val root = JSONObject(text)
            val arr = root.optJSONArray("pools") ?: JSONArray()
            (0 until arr.length()).mapNotNull { i ->
                val p = arr.optJSONObject(i) ?: return@mapNotNull null
                val itemsArr = p.optJSONArray("items") ?: JSONArray()
                Pool(
                    poolId = p.optString("poolId"),
                    name = p.optString("name"),
                    note = p.optString("note").takeIf { it.isNotEmpty() && it != "null" },
                    items = (0 until itemsArr.length()).mapNotNull { j ->
                        val it0 = itemsArr.optJSONObject(j) ?: return@mapNotNull null
                        PoolItem(
                            gameUin = it0.optLong("gameUin"),
                            status = it0.optString("status", "idle"),
                            holderAccountId = it0.optString("holderAccountId").takeIf { s -> s.isNotEmpty() && s != "null" },
                            holderDeviceId = it0.optString("holderDeviceId").takeIf { s -> s.isNotEmpty() && s != "null" },
                            matchKey = it0.optString("matchKey").takeIf { s -> s.isNotEmpty() && s != "null" },
                            shadowOf = it0.optLong("shadowOf", 0L).takeIf { v -> v > 0 },
                            leaseUntilMs = it0.optLong("leaseUntilMs", 0L),
                            coolingUntilMs = it0.optLong("coolingUntilMs", 0L),
                            lastReason = it0.optString("lastReason").takeIf { s -> s.isNotEmpty() && s != "null" },
                        )
                    },
                )
            }
        } catch (t: Throwable) {
            lastError = "pools_parse:${t.javaClass.simpleName}"
            Log.w(TAG, "拉池解析失败: ${t.javaClass.simpleName}")
            emptyList()
        }
    }

    /** 认领（同设备重复 = 幂等续租）。 */
    override fun claim(poolId: String, uin: Long, shadowOf: Long?): ClaimResult {
        val body = JSONObject()
            .put("poolId", poolId)
            .put("deviceId", session.deviceId)
            .apply { if (shadowOf != null) put("shadowOf", shadowOf) }
            .toString()
        val text = request("POST", SpectateServer.claim(uin), body)
            ?: return ClaimResult.Error(lastError ?: "claim_no_response")
        return try {
            val json = JSONObject(text)
            when (json.optString("result")) {
                "granted" -> ClaimResult.Granted(
                    leaseUntilMs = json.optLong("leaseUntilMs"),
                    heartbeatSec = json.optInt("heartbeatSec", 20),
                )
                "denied" -> ClaimResult.Denied(
                    holderAccountId = json.optString("holderAccountId").takeIf { it.isNotEmpty() && it != "null" },
                    holderDeviceId = json.optString("holderDeviceId").takeIf { it.isNotEmpty() && it != "null" },
                    matchKey = json.optString("matchKey").takeIf { it.isNotEmpty() && it != "null" },
                    leaseUntilMs = json.optLong("leaseUntilMs"),
                    shadowOf = json.optLong("shadowOf", 0L).takeIf { it > 0 },
                )
                "cooling" -> ClaimResult.Cooling
                "not_in_pool" -> ClaimResult.NotInPool
                "forbidden" -> ClaimResult.Forbidden
                else -> ClaimResult.Error("claim_unknown:${json.optString("result")}")
            }
        } catch (t: Throwable) {
            ClaimResult.Error("claim_parse:${t.javaClass.simpleName}")
        }
    }

    /** 心跳续租（20s 一次）。`spectating=true` 表示协议已确认在观战。 */
    override fun heartbeat(poolId: String, uin: Long, matchKey: String?, spectating: Boolean): Boolean {
        val body = JSONObject()
            .put("poolId", poolId)
            .put("deviceId", session.deviceId)
            .put("spectating", spectating)
            .apply { if (!matchKey.isNullOrEmpty()) put("matchKey", matchKey) }
            .toString()
        val text = request("POST", SpectateServer.heartbeat(uin), body) ?: return false
        return runCatching { JSONObject(text).optString("result") == "ok" }.getOrDefault(false)
    }

    /** 释放租约（结算/不在打/异常）。 */
    override fun release(poolId: String, uin: Long, reason: String): Boolean {
        val body = JSONObject()
            .put("poolId", poolId)
            .put("deviceId", session.deviceId)
            .put("reason", reason)
            .toString()
        val text = request("POST", SpectateServer.release(uin), body) ?: return false
        return runCatching { JSONObject(text).optString("result") == "ok" }.getOrDefault(false)
    }

    /** 设备状态上报（管理端看板）。 */
    override fun report(
        watchingUin: Long?,
        protocolOk: String?,
        corpusCount: Int?,
        appVersion: String?,
        note: String?,
    ): Boolean {
        val body = JSONObject()
            .put("deviceId", session.deviceId)
            .apply {
                watchingUin?.let { put("watchingUin", it) }
                protocolOk?.let { put("protocolOk", it) }
                corpusCount?.let { put("corpusCount", it) }
                appVersion?.let { put("appVersion", it) }
                note?.let { put("note", it) }
            }
            .toString()
        val text = request("POST", SpectateServer.REPORT, body) ?: return false
        return runCatching { JSONObject(text).optString("result") == "ok" }.getOrDefault(false)
    }

    override fun publishShadow(poolId: String, watchedUin: Long, opponentUin: Long): Boolean {
        val body = JSONObject()
            .put("poolId", poolId)
            .put("deviceId", session.deviceId)
            .put("watchedUin", watchedUin)
            .put("opponentUin", opponentUin)
            .toString()
        val text = request("POST", SpectateServer.SHADOW, body) ?: return false
        return runCatching { JSONObject(text).optString("result") == "ok" }.getOrDefault(false)
    }

    /**
     * 统一请求：自动带 Bearer；401 刷新一次再重试；失败返回 null 并写 [lastError]。
     *
     * 实际效果：网络异常/5xx 都不抛，返回 null（设备端按「本轮跳过」处理，不刷屏重试）。
     * 401 只会触发**一次**刷新+重试；刷新失败直接返 null（避免令牌失效时死循环）。
     */
    private fun request(method: String, url: String, body: String?): String? {
        val first = executeOnce(method, url, body)
        if (first != null) return first
        if (lastError != "http_401") return null
        // 401 ⇒ 刷新一次后重试
        if (!session.refresh()) {
            lastError = "unauthorized"
            return null
        }
        return executeOnce(method, url, body)
    }

    /** 单次执行；401 时把 lastError 记为 `http_401` 供上层判断是否刷新。 */
    private fun executeOnce(method: String, url: String, body: String?): String? {
        val token = session.accessToken
        if (token.isNullOrEmpty()) {
            lastError = "not_logged_in"
            return null
        }
        val builder = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $token")
        val req = if (method == "POST") {
            builder.post((body ?: "{}").toRequestBody(JSON)).build()
        } else {
            builder.get().build()
        }
        return try {
            SpectateServer.http.newCall(req).execute().use { resp ->
                val text = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    lastError = "http_${resp.code}"
                    Log.w(TAG, "$method ${url.substringAfter(SpectateServer.BASE_URL)} → ${resp.code}")
                    return null
                }
                lastError = null
                text
            }
        } catch (t: Throwable) {
            lastError = "io:${t.javaClass.simpleName}"
            Log.w(TAG, "$method 请求失败: ${t.javaClass.simpleName}")
            null
        }
    }

    private companion object {
        const val TAG = "LoySpectatePool"
        val JSON = "application/json; charset=utf-8".toMediaType()
    }
}
