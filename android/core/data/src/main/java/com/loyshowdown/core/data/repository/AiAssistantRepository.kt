package com.loyshowdown.core.data.repository

import android.util.Log
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.constants.ServerConfig
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * AI 助手仓库（ADR-045 BYOK 链 / ADR-076 P3b Android 接入）。
 *
 * ## 实际实现效果
 * - **SSE 流式问答**：[ask] 经 [AuthRepository.authedPostStream] 拿到未消费 body，
 *   逐行解析 `event:` / `data:` 帧（与 Web `dispatchFrame` 同契约：
 *   meta / delta / thinking / proposal / done / error），以 [AiStreamEvent] 回调上抛。
 * - **配队接地上下文**（ADR-076 P2）：`context`（kind=team_edit 的 labelled 块）经独立
 *   字段上行，服务端渲染【用户上下文】块注入 system——Android 与 Web 同名同义契约（L1-012）。
 * - **档案与会话管理**（ADR-045 AD-7 对齐批 2026-10-24）：档案 CRUD + 连通性自检、
 *   会话新建/切换/重命名/置顶/软删/分页、消息分页/软删、回答反馈，与 Web 同契约字段。
 *   [defaultProfileId] 仍为「取列表首个」的便捷入口，供无档案选择 UI 的调用方使用。
 * - 零伪 AI 兜底（L1-019）：失败即失败，回调 [AiStreamEvent.Error]，不本地造回答。
 */
@Singleton
class AiAssistantRepository @Inject constructor(
    private val authRepository: AuthRepository,
) {

    /** SSE 流事件（与服务端 `chunk_to_sse`/`meta_event`/`proposal_event` 契约一一对应）。 */
    sealed interface AiStreamEvent {
        /** 会话 id（流首事件；调用方回填续聊——ephemeral 时仅流内关联、不落库）。 */
        data class Meta(val conversationId: String) : AiStreamEvent

        /** 正文增量。 */
        data class Delta(val text: String) : AiStreamEvent

        /** 思考过程增量（与正文分通道，消费方独立渲染）。 */
        data class Thinking(val text: String) : AiStreamEvent

        /** 配队提案（ADR-076 P3a：done 前下发，服务端已校验）。 */
        data class Proposal(val json: JSONObject) : AiStreamEvent

        /** 接地告警（2026-10-06 拓展，与 Web 同契约）：回答含图鉴外实体名（幻觉名）。 */
        data class GroundedWarning(val entities: List<String>) : AiStreamEvent

        /** 流结束（usage 可能为 null；messageId = 落库 assistant 消息 id，ephemeral 恒 null）。 */
        data class Done(val usageIn: Long?, val usageOut: Long?, val messageId: Long? = null) : AiStreamEvent

        /** 流内错误（增量已下发的场景，服务端契约 error 后无 done）。 */
        data class Error(val message: String) : AiStreamEvent
    }

    /** 接地上下文块（title + body，有序）。 */
    data class ContextBlock(val title: String, val body: String)

    /**
     * 取本人默认档案 id（服务端排序 = 默认优先、其次最近更新）。
     * 无档案 / 未登录 / 网络失败 → null（调用方按「请先在 Web 端配置模型档案」引导）。
     */
    suspend fun defaultProfileId(): String? = withContext(Dispatchers.IO) {
        runCatching {
            val resp = authRepository.authedGet(ServerConfig.AI_ASSISTANT_PROFILES)
            val profiles = resp.getAsJsonArray("profiles") ?: return@runCatching null
            if (profiles.size() == 0) return@runCatching null
            val first = profiles.get(0).asJsonObject
            if (first.has("id")) first.get("id").asString else null
        }.getOrElse {
            Log.w("LoyShowdown", "[AiAssistantRepository.defaultProfileId] 失败: ${it.message}")
            null
        }
    }

    /**
     * SSE 流式问答。`onEvent` 在 IO 线程逐事件回调（调用方自行切主线程更新状态）。
     *
     * 网络级失败抛 [AuthRepository.AuthException]；流内失败经 [AiStreamEvent.Error] 回调
     * 后正常返回（增量可能已下发，语义与 Web onStreamError 一致）。
     *
     * @param question 用户提问（服务端限 1000 字符）
     * @param style "advisor"（配队参谋，提案契约触发）或 "fact"
     * @param modelProfileId 模型档案 id（[defaultProfileId] 产物）
     * @param contextBlocks 配队接地上下文块（null = 无队伍数据不发 context 字段）
     * @param gapTypes 打击面缺口攻击属性（引擎属性键，2026-10-06 根修；非空且 context 在场时
     * 写入 context.gap_types——服务端据此无条件取保底候选池，意图路由失手时模型仍持有
     * 合法精灵词汇表。空 = 不启用，向后兼容）
     * @param conversationId 续聊会话 id（null = 新建；流首事件 [AiStreamEvent.Meta] 回填）
     * @param ephemeral 即时对话（ADR-136）：不建会话/不落消息/不回带历史/done 无 message_id
     * @param retry 重做标记（ADR-128：1|2，null = 首次作答）
     * @param historyLimit 回带历史条数（0 = 不带；通用助手会话续聊传 10）
     */
    suspend fun ask(
        question: String,
        style: String,
        modelProfileId: String,
        contextBlocks: List<ContextBlock>?,
        /** 服务端 context.kind 白名单：team_edit（配队对话）/ lineup_analysis（报告 AI 参谋）。 */
        contextKind: String = "team_edit",
        gapTypes: List<String> = emptyList(),
        conversationId: String? = null,
        ephemeral: Boolean = false,
        retry: Int? = null,
        historyLimit: Int = 0,
        onEvent: (AiStreamEvent) -> Unit,
    ) = withContext(Dispatchers.IO) {
        val body = JsonObject().apply {
            addProperty("question", question)
            addProperty("style", style)
            addProperty("model_profile_id", modelProfileId)
            addProperty("history_limit", historyLimit)
            conversationId?.let { addProperty("conversation_id", it) }
            // ADR-136 瞬态交互（浮球/即时解读）不落历史
            if (ephemeral) addProperty("ephemeral", true)
            retry?.let { addProperty("retry", it) }
            if (!contextBlocks.isNullOrEmpty()) {
                val ctx = JsonObject().apply {
                    addProperty("kind", contextKind)
                    val arr = com.google.gson.JsonArray()
                    for (b in contextBlocks) {
                        arr.add(
                            JsonObject().apply {
                                addProperty("title", b.title)
                                addProperty("body", b.body)
                            },
                        )
                    }
                    add("blocks", arr)
                    if (gapTypes.isNotEmpty()) {
                        val gaps = com.google.gson.JsonArray()
                        gapTypes.forEach { gaps.add(it) }
                        add("gap_types", gaps)
                    }
                }
                add("context", ctx)
            }
        }
        authRepository.authedPostStream(ServerConfig.AI_ASSISTANT_ASK, body.toString()).use { resp ->
            val source = resp.body?.source() ?: return@withContext
            var event = ""
            val data = StringBuilder()
            while (true) {
                val line = source.readUtf8Line() ?: break
                when {
                    line.startsWith("event:") -> event = line.removePrefix("event:").trim()
                    line.startsWith("data:") -> data.append(line.removePrefix("data:").removePrefix(" ").trim())
                    // 空行 = 帧边界（chunk_to_sse 帧以 \n\n 收尾）；其余行（注释/keep-alive）忽略
                    line.isEmpty() && (event.isNotEmpty() || data.isNotEmpty()) -> {
                        dispatchFrame(event, data.toString(), onEvent)
                        event = ""
                        data.setLength(0)
                    }
                }
            }
            // 流关闭时残留半帧（服务端异常截断）也尽力分发一次
            if (event.isNotEmpty() || data.isNotEmpty()) {
                dispatchFrame(event, data.toString(), onEvent)
            }
        }
    }

    /** 单帧分发（event/data → 强类型事件；未知事件静默忽略——契约向前兼容，对齐 Web）。 */
    private fun dispatchFrame(event: String, data: String, onEvent: (AiStreamEvent) -> Unit) {
        val obj: JSONObject? = runCatching { if (data.isNotEmpty()) JSONObject(data) else null }.getOrNull()
        when (event) {
            "meta" -> obj?.optString("conversation_id")?.takeIf { it.isNotEmpty() }
                ?.let { onEvent(AiStreamEvent.Meta(it)) }
            "delta" -> obj?.optString("text")?.let { onEvent(AiStreamEvent.Delta(it)) }
            "thinking" -> obj?.optString("text")?.let { onEvent(AiStreamEvent.Thinking(it)) }
            "proposal" -> obj?.let { onEvent(AiStreamEvent.Proposal(it)) }
            "grounded_warning" -> obj?.optJSONArray("entities")?.let { arr ->
                val entities = buildList {
                    for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotEmpty() }?.let { add(it) }
                }
                if (entities.isNotEmpty()) onEvent(AiStreamEvent.GroundedWarning(entities))
            }
            "done" -> {
                val usage = obj?.optJSONObject("usage")
                val messageId = obj
                    ?.takeIf { it.has("message_id") && !it.isNull("message_id") }
                    ?.optLong("message_id")
                onEvent(
                    AiStreamEvent.Done(
                        usage?.optLong("input_tokens"),
                        usage?.optLong("output_tokens"),
                        messageId,
                    ),
                )
            }
            "error" -> onEvent(AiStreamEvent.Error(obj?.optString("message") ?: "AI 助手流式失败"))
        }
    }

    // ── 模型档案 / 会话管理（ADR-045 AD-7 对齐批 2026-10-24，契约与 Web 同名同义）────

    /** 模型档案（契约 ModelProfileView；key 只上行明文，回显永远 key_masked）。 */
    data class ModelProfile(
        val id: String,
        val name: String,
        val protocol: String,
        val model: String,
        val endpoint: String?,
        val keyMasked: String?,
        val thinkingLevel: String?,
        val isDefault: Boolean,
    )

    /** 会话摘要（契约 ConversationSummary；model_profile_name 为服务端 join 冗余，禁客户端拼）。 */
    data class ConversationSummary(
        val id: String,
        val title: String,
        val modelProfileId: String?,
        val modelProfileName: String?,
        val pinned: Boolean,
        val messageCount: Int,
        val updatedAt: Long,
    )

    /** 会话消息（契约 ConversationMessage；content 不含思考——思考不落库 AD-4）。 */
    data class ConversationMessage(
        val id: String,
        val role: String,
        val content: String,
        val createdAt: Long,
    )

    private fun parseProfile(o: com.google.gson.JsonObject): ModelProfile = ModelProfile(
        id = o.get("id")?.asString.orEmpty(),
        name = o.get("name")?.asString.orEmpty(),
        protocol = o.get("protocol")?.asString.orEmpty(),
        model = o.get("model")?.asString.orEmpty(),
        endpoint = o.get("endpoint")?.takeIf { !it.isJsonNull }?.asString,
        keyMasked = o.get("key_masked")?.takeIf { !it.isJsonNull }?.asString,
        thinkingLevel = o.get("thinking_level")?.takeIf { !it.isJsonNull }?.asString,
        isDefault = o.get("is_default")?.asBoolean ?: false,
    )

    private fun parseConversation(o: com.google.gson.JsonObject): ConversationSummary = ConversationSummary(
        id = o.get("id")?.asString.orEmpty(),
        title = o.get("title")?.asString.orEmpty(),
        modelProfileId = o.get("model_profile_id")?.takeIf { !it.isJsonNull }?.asString,
        modelProfileName = o.get("model_profile_name")?.takeIf { !it.isJsonNull }?.asString,
        pinned = o.get("pinned")?.asBoolean ?: false,
        messageCount = o.get("message_count")?.asInt ?: 0,
        updatedAt = o.get("updated_at")?.asLong ?: 0L,
    )

    private fun parseMessage(o: com.google.gson.JsonObject): ConversationMessage = ConversationMessage(
        id = o.get("id")?.asString.orEmpty(),
        role = o.get("role")?.asString.orEmpty(),
        content = o.get("content")?.asString.orEmpty(),
        createdAt = o.get("created_at")?.asLong ?: 0L,
    )

    /** 档案列表（服务端排序：默认优先、其次最近更新）。 */
    suspend fun listProfiles(): List<ModelProfile> = withContext(Dispatchers.IO) {
        val resp = authRepository.authedGet(ServerConfig.AI_ASSISTANT_PROFILES)
        resp.getAsJsonArray("profiles")?.map { parseProfile(it.asJsonObject) } ?: emptyList()
    }

    /** 新建档案（name 1..24 字；key 明文必填；重名服务端 409）。 */
    suspend fun createProfile(
        name: String,
        protocol: String,
        model: String,
        endpoint: String?,
        key: String,
        thinkingLevel: String?,
        isDefault: Boolean,
    ): ModelProfile = withContext(Dispatchers.IO) {
        val body = JsonObject().apply {
            addProperty("name", name)
            addProperty("protocol", protocol)
            addProperty("model", model)
            endpoint?.let { addProperty("endpoint", it) }
            addProperty("key", key)
            thinkingLevel?.let { addProperty("thinking_level", it) }
            if (isDefault) addProperty("is_default", true)
        }
        parseProfile(authRepository.authedPost(ServerConfig.AI_ASSISTANT_PROFILES, body.toString()))
    }

    /**
     * 更新档案（部分更新）。`key` 缺省 = 保留原 Key（契约四场景：缺省/空串/等于 key_masked
     * 均保留，否则重新加密覆盖）；`isDefault` 只能置 true 不能取消（服务端约束）。
     */
    suspend fun updateProfile(
        id: String,
        name: String? = null,
        protocol: String? = null,
        model: String? = null,
        endpoint: String? = null,
        key: String? = null,
        thinkingLevel: String? = null,
        isDefault: Boolean? = null,
    ): ModelProfile = withContext(Dispatchers.IO) {
        val body = JsonObject().apply {
            name?.let { addProperty("name", it) }
            protocol?.let { addProperty("protocol", it) }
            model?.let { addProperty("model", it) }
            endpoint?.let { addProperty("endpoint", it) }
            key?.let { addProperty("key", it) }
            thinkingLevel?.let { addProperty("thinking_level", it) }
            isDefault?.let { addProperty("is_default", it) }
        }
        parseProfile(authRepository.authedPatch(ServerConfig.aiAssistantProfile(id), body.toString()))
    }

    /** 删除档案（服务端同事务解除会话绑定 + 默认档案接替）。 */
    suspend fun deleteProfile(id: String): Unit = withContext(Dispatchers.IO) {
        authRepository.authedDelete(ServerConfig.aiAssistantProfile(id))
    }

    /** 连通性自检（不计配额不落库）；返回（ok, reason 封闭集）。 */
    suspend fun testConnectivity(
        protocol: String,
        model: String,
        key: String,
        endpoint: String?,
    ): Pair<Boolean, String> = withContext(Dispatchers.IO) {
        val body = JsonObject().apply {
            addProperty("protocol", protocol)
            addProperty("model", model)
            addProperty("key", key)
            endpoint?.let { addProperty("endpoint", it) }
        }
        val resp = authRepository.authedPost(ServerConfig.AI_ASSISTANT_TEST, body.toString())
        (resp.get("ok")?.asBoolean ?: false) to (resp.get("reason")?.asString ?: "unknown")
    }

    /** 会话列表（keyset 三项游标必须同时给否则 400；20 条/页；首页全 null）。 */
    suspend fun listConversations(
        cursorPinned: Boolean? = null,
        cursorUpdatedAt: Long? = null,
        cursorId: String? = null,
    ): List<ConversationSummary> = withContext(Dispatchers.IO) {
        val qs = if (cursorPinned != null && cursorUpdatedAt != null && cursorId != null) {
            "?cursor_pinned=$cursorPinned&cursor_updated_at=$cursorUpdatedAt&cursor_id=$cursorId"
        } else {
            ""
        }
        val resp = authRepository.authedGet(ServerConfig.AI_ASSISTANT_CONVERSATIONS + qs)
        resp.getAsJsonArray("conversations")?.map { parseConversation(it.asJsonObject) } ?: emptyList()
    }

    /** 新建会话（modelProfileId 缺省继承全局默认档案）。 */
    suspend fun createConversation(modelProfileId: String? = null): ConversationSummary =
        withContext(Dispatchers.IO) {
            val body = JsonObject().apply {
                modelProfileId?.let { addProperty("model_profile_id", it) }
            }
            parseConversation(authRepository.authedPost(ServerConfig.AI_ASSISTANT_CONVERSATIONS, body.toString()))
        }

    /** 会话更新：title ≤30 字（超限 400）；换绑 model_profile_id 不刷新 updated_at。 */
    suspend fun updateConversation(
        id: String,
        title: String? = null,
        pinned: Boolean? = null,
        modelProfileId: String? = null,
    ): Unit = withContext(Dispatchers.IO) {
        val body = JsonObject().apply {
            title?.let { addProperty("title", it) }
            pinned?.let { addProperty("pinned", it) }
            modelProfileId?.let { addProperty("model_profile_id", it) }
        }
        authRepository.authedPatch(ServerConfig.aiAssistantConversation(id), body.toString())
        Unit
    }

    /** 会话软删（deleted_at；已删对列表/消息/续聊视同不存在）。 */
    suspend fun deleteConversation(id: String): Unit = withContext(Dispatchers.IO) {
        authRepository.authedDelete(ServerConfig.aiAssistantConversation(id))
    }

    /** 会话消息（50 条/页，倒序新→旧；beforeId 翻更早一页）。 */
    suspend fun listMessages(conversationId: String, beforeId: String? = null): List<ConversationMessage> =
        withContext(Dispatchers.IO) {
            val qs = beforeId?.let { "?before_id=$it" } ?: ""
            val resp = authRepository.authedGet(ServerConfig.aiAssistantMessages(conversationId) + qs)
            resp.getAsJsonArray("messages")?.map { parseMessage(it.asJsonObject) } ?: emptyList()
        }

    /** 消息软删（E-31：用服务端 id；不刷新会话 updated_at）。 */
    suspend fun deleteMessage(conversationId: String, messageId: String): Unit = withContext(Dispatchers.IO) {
        authRepository.authedDelete(ServerConfig.aiAssistantMessage(conversationId, messageId))
    }

    /** 回答反馈（ADR-128：verdict ∈ like|dislike，锚 done.message_id）。 */
    suspend fun sendFeedback(conversationId: String, messageId: String, verdict: String): Unit =
        withContext(Dispatchers.IO) {
            val body = JsonObject().apply {
                addProperty("conversation_id", conversationId)
                val mid = messageId.toLongOrNull()
                if (mid != null) addProperty("message_id", mid) else addProperty("message_id", messageId)
                addProperty("verdict", verdict)
            }
            authRepository.authedPost(ServerConfig.AI_ASSISTANT_FEEDBACK, body.toString())
            Unit
        }
}
