package com.loyshowdown.core.data.repository

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.loyshowdown.core.data.api.ClientBattleRecordApi
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 全模式对局记录（ADR-296）——读面模型与仓库。
 *
 * 与 [CloudBattleHistoryRepository]（PVP 实战）分通道：本仓库只碰
 * `/battle-records`（本地 AI / 左右互搏 / 选秀 / 在线），**不参与统计/聚合/训练**。
 * 服务端返回的槽位字段为 snake_case（`form_name` / `slot_index` / `is_random` / `conf_id`）。
 *
 * 错误语义：未登录 → list 返回 null；HTTP 非 2xx → 抛 [ClientBattleRecordException]；
 * 404（单条）→ null。
 */
data class ClientBattleSlot(
    val name: String,
    val formName: String?,
    val slotIndex: Int?,
    val isRandom: Boolean,
    val confId: Long?,
)

data class ClientBattleRecordRow(
    val recordUid: String,
    val mode: String,
    val result: String,
    val rounds: Int?,
    val endedAt: String?,
    val myName: String?,
    val opponentName: String?,
    val mySlots: List<ClientBattleSlot>,
    val enemySlots: List<ClientBattleSlot>,
    val platform: String?,
    val serverReceivedAt: String,
)

data class ClientBattlePage(
    val items: List<ClientBattleRecordRow>,
    val hasMore: Boolean,
    val nextBeforeTs: String?,
    val nextBeforeId: Long?,
    /** 本人全模式记录总数（「我的」页计数用）。 */
    val totalCount: Int,
)

class ClientBattleRecordException(message: String) : Exception(message)

@Singleton
class ClientBattleRecordRepository @Inject constructor(
    private val api: ClientBattleRecordApi,
    private val authRepository: AuthRepository,
) {
    companion object {
        const val PAGE_SIZE = 20
    }

    /** 批量上报（单条或数组；服务端逐条幂等）。未登录返回 false。 */
    suspend fun upload(entries: List<JsonObject>): Boolean = withContext(Dispatchers.IO) {
        if (entries.isEmpty()) return@withContext false
        val token = authRepository.getAccessTokenValue() ?: return@withContext false
        val body: JsonElement = if (entries.size == 1) entries[0] else JsonArray().apply {
            entries.forEach { add(it) }
        }
        val resp = api.upload(body, "Bearer $token")
        if (!resp.isSuccessful) throw ClientBattleRecordException("全模式记录上传失败（HTTP ${resp.code()}）")
        true
    }

    /** 拉本人全模式记录。未登录返回 null。 */
    suspend fun listMine(
        limit: Int = PAGE_SIZE,
        beforeTs: String? = null,
        beforeId: Long? = null,
    ): ClientBattlePage? = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue() ?: return@withContext null
        val resp = api.listMine(limit, beforeTs, beforeId, "Bearer $token")
        if (!resp.isSuccessful) throw ClientBattleRecordException("全模式记录加载失败（HTTP ${resp.code()}）")
        val body = resp.body() ?: throw ClientBattleRecordException("全模式记录响应为空")
        parsePage(body)
    }

    /** 按 recordUid 取本人单条；404/未登录 → null。 */
    suspend fun getByRecordUid(recordUid: String): ClientBattleRecordRow? = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue() ?: return@withContext null
        val resp = api.getMine(recordUid, "Bearer $token")
        if (resp.code() == 404) return@withContext null
        if (!resp.isSuccessful) throw ClientBattleRecordException("全模式记录加载失败（HTTP ${resp.code()}）")
        resp.body()?.get("item")?.takeIf { it.isJsonObject }?.asJsonObject?.let(::parseRow)
    }

    /** 删除本人单条（幂等；未登录返回 false）。 */
    suspend fun delete(recordUid: String): Boolean = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue() ?: return@withContext false
        val resp = api.deleteMine(recordUid, "Bearer $token")
        if (!resp.isSuccessful) throw ClientBattleRecordException("全模式记录删除失败（HTTP ${resp.code()}）")
        resp.body()?.get("deleted")?.takeIf { !it.isJsonNull }?.asBoolean ?: false
    }

    private fun parsePage(root: JsonObject): ClientBattlePage {
        val items = (root.get("items")?.takeIf { it.isJsonArray }?.asJsonArray ?: JsonArray())
            .mapNotNull { e -> e.takeIf { it.isJsonObject }?.asJsonObject?.let(::parseRow) }
        val cursor = root.get("nextCursor")?.takeIf { it.isJsonObject }?.asJsonObject
        return ClientBattlePage(
            items = items,
            hasMore = root.boolOrFalse("hasMore"),
            nextBeforeTs = cursor?.stringOrNull("beforeTs"),
            nextBeforeId = cursor?.longOrNull("beforeId"),
            totalCount = root.intOrNull("totalCount") ?: items.size,
        )
    }

    private fun parseRow(o: JsonObject): ClientBattleRecordRow = ClientBattleRecordRow(
        recordUid = o.stringOrNull("recordUid").orEmpty(),
        mode = o.stringOrNull("mode").orEmpty(),
        result = o.stringOrNull("result") ?: "unknown",
        rounds = o.intOrNull("rounds"),
        endedAt = o.stringOrNull("endedAt"),
        myName = o.stringOrNull("myName"),
        opponentName = o.stringOrNull("opponentName"),
        mySlots = parseSlots(o.get("mySlots")),
        enemySlots = parseSlots(o.get("enemySlots")),
        platform = o.stringOrNull("platform"),
        serverReceivedAt = o.stringOrNull("serverReceivedAt").orEmpty(),
    )

    private fun parseSlots(value: JsonElement?): List<ClientBattleSlot> {
        val arr = value?.takeIf { it.isJsonArray }?.asJsonArray ?: return emptyList()
        return arr.mapNotNull { e ->
            val o = e.takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
            val name = o.stringOrNull("name") ?: return@mapNotNull null
            ClientBattleSlot(
                name = name,
                formName = o.stringOrNull("form_name"),
                slotIndex = o.intOrNull("slot_index"),
                isRandom = o.boolOrFalse("is_random"),
                confId = o.longOrNull("conf_id"),
            )
        }
    }
}

// ── Gson 安全读取（缺键/脏类型一律 null/false，不猜） ──

private fun JsonObject.stringOrNull(key: String): String? =
    get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isString }
        ?.asString?.takeIf { it.isNotBlank() }

private fun JsonObject.intOrNull(key: String): Int? =
    get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isNumber }
        ?.asInt

private fun JsonObject.longOrNull(key: String): Long? =
    get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isNumber }
        ?.asLong

private fun JsonObject.boolOrFalse(key: String): Boolean =
    get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }
        ?.asBoolean ?: false
