package com.loyshowdown.core.data.api

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST

/**
 * 精灵别名 API（ADR-129 · 对齐服务端 `routes/pet_aliases.rs` 与 Web `api/petAliases.ts`）。
 *
 * | 端点 | 鉴权 | 用途 |
 * |---|---|---|
 * | `GET /api/aliases` | 公开（带 token 时附本人 personal 指认） | 客户端别名缓存 |
 * | `POST /api/alias` | **需登录** | 搜索未命中时用户指认（登录门槛为用户拍板 D1） |
 * | `POST /api/search/miss` | 公开 | 未命中台账（fire-and-forget，服务端恒 204，不含用户身份） |
 *
 * 令牌由调用方（[com.loyshowdown.core.data.repository.PetAliasRepository]）显式附带
 * （有则带、无则匿名）——本端 Retrofit 无全局拦截器，与 [MappingReportApi] 同约定。
 *
 * ✅ 符合 L1-002（API 层收口）、L1-013（网络统一经 API 接口层）
 */
interface PetAliasApi {

    /**
     * 拉取别名清单（公开；带 token 时附本人指认）。响应 `{version, aliases:[global 含 disputed], mine:[personal]}`。
     *
     * 令牌可选：服务端 `OptionalAuthUser` 对无效 / 缺失令牌一律按匿名处理（公开读不因坏令牌失败）；
     * 带令牌才有 `mine`（并集消费所需），故本端在登录时显式附带。
     */
    @GET("api/aliases")
    suspend fun listAliases(
        @Header("Authorization") token: String? = null,
    ): Response<JsonObject>

    /**
     * 提交一条指认（**需登录**）。
     *
     * 成功 200 `{ok, alias, petName, pokedexNo, formId, promoted, disputed}`；
     * 拒绝 400 `{error: target_unknown|alias_too_long|moderation_blocked|empty|store_failed}` /
     * 429 `{error: rate_limited}`（错误体由调用方解析）。
     */
    @POST("api/alias")
    suspend fun submitAlias(
        @Body body: JsonObject,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    /** 上报未命中查询词（公开；服务端恒 204，失败静默——台账不影响搜索）。 */
    @POST("api/search/miss")
    suspend fun reportSearchMiss(@Body body: JsonObject): Response<Unit>
}

/**
 * 别名条目（服务端 camelCase 契约；`status` = active / disputed，`scope` = global / personal）。
 */
data class PetAliasEntry(
    val alias: String,
    val pokedexNo: Long,
    val petName: String,
    val formId: Long,
    val status: String,
    val hitCount: Long,
    val scope: String,
) {
    /** 序列化（本地快照持久化用；字段名与 `GET /api/aliases` 同名同义）。 */
    fun toJson(): JsonObject = JsonObject().apply {
        addProperty("alias", alias)
        addProperty("pokedexNo", pokedexNo)
        addProperty("petName", petName)
        addProperty("formId", formId)
        addProperty("status", status)
        addProperty("hitCount", hitCount)
        addProperty("scope", scope)
    }
}

/** 别名清单快照（`GET /api/aliases` 响应体 / 本地持久化体）。 */
data class PetAliasSnapshot(
    val version: String,
    val aliases: List<PetAliasEntry>,
    val mine: List<PetAliasEntry>,
) {
    /** 序列化（本地快照持久化用；字段名与 Web `localStorage` 快照一致）。 */
    fun toJson(): JsonObject = JsonObject().apply {
        addProperty("version", version)
        add("global", entriesToJson(aliases))
        add("mine", entriesToJson(mine))
    }

    companion object {
        /** 解析 `GET /api/aliases` 响应（缺字段容错：`alias` 为空的条目直接丢弃）。 */
        fun fromJson(root: JsonObject): PetAliasSnapshot = PetAliasSnapshot(
            version = root.stringOr("version"),
            aliases = parseEntries(root.get("aliases"), defaultScope = "global"),
            mine = parseEntries(root.get("mine"), defaultScope = "personal"),
        )

        /** 解析本地持久化体（`{version, global, mine}`，与 Web 快照同形）。 */
        fun fromStoredJson(root: JsonObject): PetAliasSnapshot = PetAliasSnapshot(
            version = root.stringOr("version"),
            aliases = parseEntries(root.get("global"), defaultScope = "global"),
            mine = parseEntries(root.get("mine"), defaultScope = "personal"),
        )

        /** 解析条目数组（非数组 / 条目缺 `alias` → 跳过；`status` 缺省 active，`scope` 缺省取默认）。 */
        fun parseEntries(raw: JsonElement?, defaultScope: String): List<PetAliasEntry> {
            val array = raw?.takeIf { it.isJsonArray }?.asJsonArray ?: return emptyList()
            val out = ArrayList<PetAliasEntry>(array.size())
            for (element in array) {
                if (!element.isJsonObject) continue
                val obj = element.asJsonObject
                val alias = obj.stringOr("alias")
                if (alias.isEmpty()) continue
                out.add(
                    PetAliasEntry(
                        alias = alias,
                        pokedexNo = obj.longOr("pokedexNo"),
                        petName = obj.stringOr("petName"),
                        formId = obj.longOr("formId"),
                        status = obj.stringOr("status").ifEmpty { "active" },
                        hitCount = obj.longOr("hitCount"),
                        scope = obj.stringOr("scope").ifEmpty { defaultScope },
                    ),
                )
            }
            return out
        }

        private fun entriesToJson(entries: List<PetAliasEntry>): JsonArray =
            JsonArray().apply { entries.forEach { add(it.toJson()) } }

        private fun JsonObject.stringOr(name: String): String =
            get(name)?.takeIf { !it.isJsonNull }?.asString.orEmpty()

        private fun JsonObject.longOr(name: String): Long =
            get(name)?.takeIf { !it.isJsonNull }?.asLong ?: 0L
    }
}
