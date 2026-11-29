package com.loyshowdown.core.data.repository

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.PetBoxApi
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 精灵盒子云端中转仓库（ADR-295）。
 *
 * 实际实现效果：
 * - [upload] 把端上产出的整份 `PetBoxSnapshot v1` 原样上传（服务端自行统计计数并裁剪版本）；
 * - [accounts] 返回云端已有的游戏角色列表（跨设备读取的入口）；
 * - [snapshot] 返回指定角色的**最新 complete** 文档原文（`null` = 云端还没有）。
 *
 * 未登录一律抛 [PetBoxException]（不静默返回空——空会被 UI 误读成「云端没有数据」）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 Repository）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class PetBoxRepository @Inject constructor(
    private val petBoxApi: PetBoxApi,
    private val authRepository: AuthRepository,
) {

    class PetBoxException(message: String, cause: Throwable? = null) : Exception(message, cause)

    /** 云端账号列表（每个游戏角色一条，新→旧）。未登录抛异常。 */
    suspend fun accounts(): List<JsonObject> = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue()
            ?: throw PetBoxException("未登录")
        val response = petBoxApi.listAccounts("Bearer $token")
        if (!response.isSuccessful) {
            throw PetBoxException("HTTP ${response.code()}")
        }
        response.body()
            ?.get("accounts")
            ?.takeIf { it.isJsonArray }
            ?.asJsonArray
            ?.mapNotNull { if (it.isJsonObject) it.asJsonObject else null }
            ?: emptyList()
    }

    /** 指定角色的最新 complete 文档原文 + 是否有更新的草稿。 */
    suspend fun snapshot(gameUid: String): Pair<String?, Boolean> = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue()
            ?: throw PetBoxException("未登录")
        val response = petBoxApi.getSnapshot(gameUid, "Bearer $token")
        if (!response.isSuccessful) {
            throw PetBoxException("HTTP ${response.code()}")
        }
        val body = response.body()
        val doc = body?.getAsJsonObject("snapshot")?.getAsJsonObject("doc")
        val hasNewerDraft = body?.get("has_newer_draft")?.takeIf { !it.isJsonNull }?.asBoolean ?: false
        (doc?.toString()) to hasNewerDraft
    }

    /** 上传整份快照（doc 为端上产出的原文；原样透传，不做端侧裁剪）。 */
    suspend fun upload(docJson: String): Boolean = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue()
            ?: throw PetBoxException("未登录")
        val parsed = runCatching { JsonParser.parseString(docJson).asJsonObject }.getOrNull()
            ?: throw PetBoxException("快照 JSON 解析失败")
        val body = JsonObject().apply { add("doc", parsed) }
        val response = petBoxApi.upload(body, "Bearer $token")
        if (response.isSuccessful) {
            true
        } else {
            throw PetBoxException("HTTP ${response.code()}: ${response.errorBody()?.string().orEmpty()}")
        }
    }
}
