package com.loyshowdown.core.data.repository

import android.content.Context
import android.util.Log
import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.BattleUploadApi
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 对局上传仓库（A5，统一批量上传模式）—— 本地持久化队列 + 批量上报。
 *
 * 实际实现效果（2026-08-24，对齐 Flutter battle_upload_queue_service 模式）：
 * - **持久化队列**：对局结束入队（SharedPreferences JSON 数组，含逐回合文本），离线不丢；
 * - **批量上报**：单轮取 ≤20 条 → POST /analytics/upload（数组批量）→ 逐条带回合记录的
 *   POST /analytics/turns（(battle_id, turn_no) upsert 幂等）→ 成功后移除本批；
 * - **触发**：对局入队即触发批量；[processPending]（App 启动）消费积压；
 * - **幂等**：battle_uid = 本地记录 id，服务端主键去重，重传安全；
 * - **仅登录后**：未登录入队保留，登录态恢复后由 processPending 补传。
 *
 * 说明：Android 本地 turns 为简化文本（非 Flutter BattleActionSpec 结构化事件），
 * turns 上传时以 `events_json` 字符串原样打包，服务端按 turn_no 落库，可事后解析。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 Repository）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class BattleUploadRepository @Inject constructor(
    private val battleUploadApi: BattleUploadApi,
    private val authRepository: AuthRepository,
    @ApplicationContext private val context: Context,
    /** B13（ADR-203 D8）：upload_queue 健康埋点（只在上传失败 / 丢弃时上报）。 */
    private val eventTrackRepository: EventTrackRepository,
) {
    companion object {
        private const val TAG = "BattleUpload"
        private const val PREFS = "battle_upload_queue"
        private const val KEY_QUEUE = "queue_json"
        /** 单轮批量上限（服务端 /analytics/upload 单批 ≤50）。 */
        private const val BATCH_SIZE = 20
        /** 单局逐回合上限（服务端 /analytics/turns 单批 ≤200）。 */
        private const val MAX_TURNS = 200
        /** stats 统计通道 match_type 白名单（对齐参考端 _shouldUploadStats；pvp_*、local_sim 防双计口径污染）。 */
        private val STATS_ALLOWED = setOf("assistant_sim", "manual_record")

        /**
         * match_type 上传归一化（2026-08-25 契约统一）：
         * 服务端 analytics 路由白名单 = assistant_sim / manual_record / pvp_human / pvp_ai / local_sim；
         * Android 本地取值 floating_assistant（悬浮助手实战）、pvp_room（自建房间）不在白名单，
         * 原样上传会被服务端 400 永久丢弃 → 上传前映射到白名单等价语义：
         * - floating_assistant → assistant_sim（AI 助手指导下的实战，走训练侧统计）
         * - pvp_room → pvp_human（自建房间 = 在线人工对战）
         * 本地记录展示保持原值（matchTypeLabel 语义区分），仅上传通道归一化。
         */
        fun toUploadMatchType(local: String): String = when (local) {
            "floating_assistant" -> "assistant_sim"
            "pvp_room" -> "pvp_human"
            else -> local
        }
    }

    /** 服务进程级协程作用域（批量消费用）。 */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val prefs by lazy { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }

    @Volatile
    private var flushing = false

    /** 待上传任务（队列元素，与 BattleRecord 展示字段对齐）。 */
    data class PendingUpload(
        val battleUid: String,
        val matchType: String,
        val result: String,
        val totalTurns: Int,
        val endedAt: String,
        /** 逐回合事件文本（第 i 个元素 = 第 i+1 回合的事件文本列表；空则仅上传统计行）。 */
        val turns: List<List<String>> = emptyList(),
        /** 逐回合 312 维特征（ADR-027，服务端下发模型计算；与 turns 索引对齐，上传为 state_snapshot）。 */
        val features: List<String> = emptyList(),
        /** P1-10：逐回合结构化数据（与 [turns] 同序；空 = 旧记录仅文本，上传回退文本打包）。 */
        val structuredTurns: List<StructuredTurn> = emptyList(),
        /** P1-13：AI 行为字段（对齐参考端上传队列序列化：stats 含 is_ai_opponent/assistant_guided/ai_source；turns meta 含 ai_source）。 */
        val isAiOpponent: Boolean = false,
        val aiDifficulty: String? = null,
        val aiSource: String? = null,
        val assistantGuided: Boolean = false,
        /** 结束原因（P1-5：对齐参考端 stats/turns meta 携带 end_reason；null = 旧队列记录缺省）。 */
        val endReason: String? = null,
        /**
         * B1（2026-10-27）：我方/敌方 TeamSpec 快照 JSON（来源 [BattleHistoryRepository.BattleRecord]
         * 的 P1-14 字段，开局与引擎入参同源）。服务端 `/analytics/upload` 白名单**必需**
         * `my_team_spec_json`——此前 stats 行从未携带 → 服务端批量请求逐条跳过但仍 200，
         * 客户端误判成功清队列 = Android 统计行全部静默丢失的根因。null = 旧队列记录。
         */
        val myTeamSpecJson: String? = null,
        val opponentTeamSpecJson: String? = null,
        /** ADR-302 D8：协议源随机位契约 JSON（stats spec 顶层 `random_slots`）；null = 无/旧队列。 */
        val myRandomSlotsStatsJson: String? = null,
        /** B1 兜底：仅精灵名（快照缺失时构造最小 spec；服务端 parse_uploaded_spec 文档化支持按名解析阵容行、无技能组跳过配装行）。 */
        val myPetNames: List<String> = emptyList(),
        val enemyPetNames: List<String> = emptyList(),
    ) {
        fun toJson(): JsonObject = JsonObject().apply {
            addProperty("battle_uid", battleUid)
            addProperty("match_type", matchType)
            addProperty("result", result)
            addProperty("total_turns", totalTurns)
            addProperty("ended_at", endedAt)
            endReason?.let { addProperty("end_reason", it) }
            myTeamSpecJson?.let { addProperty("my_team_spec", it) }
            opponentTeamSpecJson?.let { addProperty("opponent_team_spec", it) }
            if (myPetNames.isNotEmpty()) add("my_pet_names", JsonArray().apply { myPetNames.forEach { add(it) } })
            if (enemyPetNames.isNotEmpty()) add("enemy_pet_names", JsonArray().apply { enemyPetNames.forEach { add(it) } })
            if (isAiOpponent) addProperty("is_ai_opponent", 1)
            aiDifficulty?.let { addProperty("ai_difficulty", it) }
            aiSource?.let { addProperty("ai_source", it) }
            if (assistantGuided) addProperty("assistant_guided", 1)
            if (turns.isNotEmpty()) {
                val arr = JsonArray()
                turns.forEach { turn ->
                    val turnArr = JsonArray()
                    turn.forEach { turnArr.add(it) }
                    arr.add(turnArr)
                }
                add("turns", arr)
            }
            if (features.isNotEmpty()) {
                val featArr = JsonArray()
                features.forEach { featArr.add(it) }
                add("features", featArr)
            }
            if (structuredTurns.isNotEmpty()) {
                val stArr = JsonArray()
                structuredTurns.forEach { st ->
                    stArr.add(JsonObject().apply {
                        addProperty("events_json", st.eventsJson)
                        st.action0Json?.let { addProperty("action0_json", it) }
                        st.action1Json?.let { addProperty("action1_json", it) }
                        st.stateSnapshot?.let { addProperty("state_snapshot", it) }
                    })
                }
                add("structured_turns", stArr)
            }
        }

        companion object {
            fun fromJson(json: JsonObject): PendingUpload = PendingUpload(
                battleUid = json.get("battle_uid")?.takeIf { !it.isJsonNull }?.asString ?: "",
                matchType = json.get("match_type")?.takeIf { !it.isJsonNull }?.asString ?: "local_sim",
                result = json.get("result")?.takeIf { !it.isJsonNull }?.asString ?: "loss",
                totalTurns = json.get("total_turns")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt ?: 0,
                endedAt = json.get("ended_at")?.takeIf { !it.isJsonNull }?.asString ?: "",
                turns = json.getAsJsonArray("turns")?.mapNotNull { el ->
                    if (el.isJsonArray) el.asJsonArray.mapNotNull { it.asJsonPrimitive?.asString } else null
                } ?: emptyList(),
                features = json.getAsJsonArray("features")?.mapNotNull { it.asJsonPrimitive?.asString } ?: emptyList(),
                structuredTurns = json.getAsJsonArray("structured_turns")?.mapNotNull { el ->
                    if (el.isJsonObject) {
                        val o = el.asJsonObject
                        StructuredTurn(
                            eventsJson = o.get("events_json")?.takeIf { !it.isJsonNull }?.asString ?: "",
                            action0Json = o.get("action0_json")?.takeIf { !it.isJsonNull }?.asString,
                            action1Json = o.get("action1_json")?.takeIf { !it.isJsonNull }?.asString,
                            stateSnapshot = o.get("state_snapshot")?.takeIf { !it.isJsonNull }?.asString,
                        )
                    } else null
                } ?: emptyList(),
                isAiOpponent = json.get("is_ai_opponent")
                    ?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }
                    ?.asInt != 0,
                aiDifficulty = json.get("ai_difficulty")?.takeIf { !it.isJsonNull }?.asString,
                aiSource = json.get("ai_source")?.takeIf { !it.isJsonNull }?.asString,
                assistantGuided = json.get("assistant_guided")
                    ?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }
                    ?.asInt != 0,
                endReason = json.get("end_reason")?.takeIf { !it.isJsonNull }?.asString,
                myTeamSpecJson = json.get("my_team_spec")?.takeIf { !it.isJsonNull }?.asString,
                opponentTeamSpecJson = json.get("opponent_team_spec")?.takeIf { !it.isJsonNull }?.asString,
                myPetNames = json.getAsJsonArray("my_pet_names")?.mapNotNull { it.asJsonPrimitive?.asString } ?: emptyList(),
                enemyPetNames = json.getAsJsonArray("enemy_pet_names")?.mapNotNull { it.asJsonPrimitive?.asString } ?: emptyList(),
            )
        }
    }

    /**
     * 对局结束入队并触发批量上传（best-effort，调用点不变）。
     *
     * 原单条 fire-and-forget 已升级为「入队 + 批量」：离线时入队保留，联网/登录后补传。
     * [features]：ADR-027 逐回合 312 维特征（服务端下发计算；在线/无特征对局传空列表）。
     */
    suspend fun uploadBestEffort(
        record: BattleHistoryRepository.BattleRecord,
        features: List<String> = emptyList(),
    ) = withContext(Dispatchers.IO) {
        // ADR-252 D3：**未判定局不上传**——判定失败/中断的局（常伴 0 回合、名单不全）进统计池
        // 即污染（用户口径 2026-11-01「只算 0 和」）。本地记录照存，统计/逐回合样本一律跳过。
        if (record.result != "win" && record.result != "loss") {
            Log.i(TAG, "跳过上传 battle_uid=${record.id}：本局未判定（result=${record.result}，ADR-252）")
            return@withContext
        }
        val item = PendingUpload(
            battleUid = record.id,
            matchType = record.matchType,
            result = record.result,
            totalTurns = record.totalTurns,
            endedAt = record.endedAt,
            turns = record.turns,
            features = features,
            structuredTurns = record.structuredTurns,
            isAiOpponent = record.isAiOpponent,
            aiDifficulty = record.aiDifficulty,
            aiSource = record.aiSource,
            assistantGuided = record.assistantGuided,
            endReason = record.endReason,
            // B1：快照随记录入队（P1-14 字段本来就有，stats 行此前从未带上）。
            myTeamSpecJson = record.myTeamSnapshotJson,
            opponentTeamSpecJson = record.opponentTeamSnapshotJson,
            // ADR-302 D8：协议源随机位随队入队（stats spec 顶层 random_slots）。
            myRandomSlotsStatsJson = record.myRandomSlotsStatsJson,
            myPetNames = record.myPetNames,
            enemyPetNames = record.enemyPetNames,
        )
        enqueue(item)
        Log.i(TAG, "入队 battle_uid=${item.battleUid}（统计+回合${if (features.isEmpty()) "" else "+特征"}）")
        flushOnce()
    }

    /**
     * ADR-027 隐私同意状态变化同步：
     * - 同意（true）→ 补传积压队列（重新同意即补传离线对局）；
     * - 撤回（false）→ 清空积压（撤回即停传并删除存量）。
     */
    fun onConsentChanged(consented: Boolean) {
        if (consented) {
            processPending()
        } else {
            synchronized(this) {
                prefs.edit().remove(KEY_QUEUE).apply()
                Log.i(TAG, "隐私同意撤回，已清空对局上传队列")
            }
        }
    }

    /**
     * 消费积压上传队列（App 启动 / 登录恢复时调用；幂等，fire-and-forget）。
     *
     * 一次性批量消费当前积压（含离线期间入队的对局）；失败保留队列，下次调用重试。
     * 定时补传由调用方按需触发（当前接入点：LoyShowdownApp.onCreate）。
     */
    fun processPending() {
        if (flushing) return
        scope.launch { flushOnce() }
    }

    /** 单轮批量消费（并发防重入）。 */
    private suspend fun flushOnce() {
        if (flushing) return
        flushing = true
        try {
            val token = authRepository.getAccessTokenValue() ?: return
            val batch = takeBatch(BATCH_SIZE)
            if (batch.isEmpty()) return

            // 1) 统计行批量上传（数组 ≤50；仅 assistant_sim / manual_record 走统计通道，
            //    对齐参考端 _shouldUploadStats；判断基于映射后取值，pvp_*/local_sim 防双计/口径污染）。
            //    B1（2026-10-27）：必须解析**逐条结果**再决定删队列——服务端对批量中的
            //    invalid 条目是「跳过仍返回 200」，此前只看 isSuccessful 就整批删除 =
            //    Android 统计行全部静默丢失的根因。响应逐条含 uploaded/is_idempotent/skipped。
            val statsBatch = batch.filter { toUploadMatchType(it.matchType) in STATS_ALLOWED }
            var statsOk = true
            /** 本批可从队列删除的 battleUid（null = 响应不可解析，退回整批删除的旧行为）。 */
            var removableUids: Set<String>? = null
            if (statsBatch.isNotEmpty()) {
                runCatching {
                    val body = JsonArray()
                    statsBatch.forEach { body.add(it.toStatsJson()) }
                    val resp = battleUploadApi.uploadAnalytics(body, "Bearer $token")
                    if (!resp.isSuccessful) {
                        if (statsBatch.size == 1 && resp.code() == 400) {
                            // 服务端契约：单条请求任一字段非法 → 裸 400。重试无用，下线该条
                            // 并留痕（不静默清队列，也不阻塞同批 turns 通道）。
                            Log.w(TAG, "统计单条上传 400（契约非法，下线不重试）uid=${statsBatch[0].battleUid}")
                            removableUids = statsBatch.map { it.battleUid }.toSet()
                            // B13：确定性 4xx 丢弃（重试无用 ⇒ dropped，非 failed）。
                            reportUploadQueue(
                                result = "dropped",
                                pendingAfter = loadQueue().size - 1,
                                failed = 0,
                            )
                        } else {
                            Log.w(TAG, "统计上传 HTTP ${resp.code()}（batch=${statsBatch.size}，保留队列重试）")
                            statsOk = false
                            // B13：本轮有记录上传失败（保留重试）。
                            reportUploadQueue(
                                result = "failed",
                                pendingAfter = loadQueue().size,
                                failed = statsBatch.size,
                            )
                        }
                        return@runCatching
                    }
                    val arr = (resp.body() ?: throw IllegalStateException("空响应体")).asJsonArray
                    val confirmed = mutableSetOf<String>()
                    var skipped = 0
                    arr.forEach { el ->
                        val o = el.asJsonObject
                        val uid = o.get("battle_uid")?.takeIf { !it.isJsonNull }?.asString ?: return@forEach
                        val uploaded = o.get("uploaded")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false
                        val idempotent = o.get("is_idempotent")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false
                        val skippedFlag = o.get("skipped")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false
                        if (uploaded || idempotent || skippedFlag) {
                            confirmed += uid
                            if (skippedFlag) skipped++
                        }
                    }
                    if (skipped > 0) {
                        Log.w(TAG, "统计上传有 $skipped 条被服务端跳过（invalid；已从队列下线，不再重试）")
                    }
                    removableUids = if (confirmed.isEmpty()) emptySet() else confirmed
                }.getOrElse {
                    Log.w(TAG, "统计批量上传异常: $it")
                    statsOk = false
                    // B13：网络层/解析异常 = failed（保留重试）。
                    reportUploadQueue(
                        result = "failed",
                        pendingAfter = loadQueue().size,
                        failed = statsBatch.size,
                    )
                }
            }

            // 2) 逐回合上传（带回合数据的逐条；失败不影响统计结果）。
            // P1-21（BC-4）：主动 AI 对战（pvp_ai + explicit）turns 不上传不用于训练
            //（对齐参考端 _shouldUploadTurns / ADR-014 防污染口径：explicit = 玩家知情打 AI，
            // 行为不真实；fallback = 66 匹配超时回退，玩家以为打真人 → 行为真实正常上传）。
            val turnsAllowed: (PendingUpload) -> Boolean = { item ->
                val mapped = toUploadMatchType(item.matchType)
                !(mapped == "pvp_ai" && item.aiSource == "explicit")
            }
            if (statsOk) {
                batch.forEach { item ->
                    if (item.turns.isEmpty()) return@forEach
                    if (!turnsAllowed(item)) {
                        Log.i(TAG, "explicit AI 对局跳过 turns 上传（训练防污染）uid=${item.battleUid}")
                        return@forEach
                    }
                    runCatching {
                        val resp = battleUploadApi.uploadTurns(item.toTurnsBody(), "Bearer $token")
                        if (!resp.isSuccessful) Log.w(TAG, "回合上传 HTTP ${resp.code()} uid=${item.battleUid}")
                    }.onFailure { Log.w(TAG, "回合上传异常 uid=${item.battleUid}: $it") }
                }
            }

            if (statsOk) {
                // B1：只删「已确认」的条目——统计项按响应（uploaded/is_idempotent/skipped），
                // 非统计项（仅 turns 通道）随 turns 上传完成一并删除；
                // removableUids == null 仅出现在「本批无统计项」或「请求异常」：
                // 前者整批删除（旧行为），后者已置 statsOk=false 不会进到这里。
                val statsUids = removableUids
                val toRemove = if (statsUids == null) batch
                else batch.filter {
                    toUploadMatchType(it.matchType) !in STATS_ALLOWED || it.battleUid in statsUids
                }
                if (toRemove.isNotEmpty()) removeBatch(toRemove)
                Log.i(TAG, "批量上传完成：下线 ${toRemove.size}/${batch.size} 条")
            }
            // statsOk=false（含未登录 → token 为空提前 return）时保留队列，下次轮询重试。
        } finally {
            flushing = false
        }
    }

    // ── 队列持久化（SharedPreferences JSON 数组，对齐 BattleHistoryRepository 风格） ──

    private fun enqueue(item: PendingUpload) {
        synchronized(this) {
            val queue = loadQueue() + item
            prefs.edit().putString(KEY_QUEUE, queue.joinToString(",") { it.toJson().toString() }.let { "[$it]" }).apply()
        }
    }

    private fun takeBatch(limit: Int): List<PendingUpload> = synchronized(this) {
        loadQueue().take(limit)
    }

    private fun removeBatch(batch: List<PendingUpload>) = synchronized(this) {
        val removed = batch.map { it.battleUid }.toSet()
        val remaining = loadQueue().filterNot { it.battleUid in removed }
        if (remaining.isEmpty()) {
            prefs.edit().remove(KEY_QUEUE).apply()
        } else {
            prefs.edit().putString(KEY_QUEUE, remaining.joinToString(",") { it.toJson().toString() }.let { "[$it]" }).apply()
        }
    }

    private fun loadQueue(): List<PendingUpload> {
        val raw = prefs.getString(KEY_QUEUE, null) ?: return emptyList()
        return try {
            JsonParser.parseString(raw).asJsonArray.mapNotNull { el ->
                if (el.isJsonObject) PendingUpload.fromJson(el.asJsonObject) else null
            }
        } catch (e: Exception) {
            Log.e(TAG, "队列解析失败，清空: $e")
            // B13：队列损坏清空 = 确定性丢弃（数据无法恢复，报 dropped 留观测痕）。
            reportUploadQueue(result = "dropped", pendingAfter = 0, failed = 0)
            prefs.edit().remove(KEY_QUEUE).apply()
            emptyList()
        }
    }

    /**
     * B13：upload_queue 健康埋点（schema：queue/result/pending/failed）。
     *
     * 只在**失败 / 丢弃**时上报——一局都没丢不需要事件，本事件量应长期为 0（与桌面
     * `pvpUploadQueue.ts::onFlush` 同口径）。埋点失败吞掉，不影响上传主流程。
     */
    private fun reportUploadQueue(result: String, pendingAfter: Int, failed: Int) {
        runCatching {
            val payload = JsonObject().apply {
                addProperty("queue", "pvp_battle")
                addProperty("result", result)
                addProperty("pending", pendingAfter.coerceAtLeast(0))
                addProperty("failed", failed.coerceAtLeast(0))
            }
            eventTrackRepository.trackEvent(
                com.loyshowdown.core.data.analytics.TrackEvents.UPLOAD_QUEUE,
                payload,
            )
        }.onFailure { Log.w(TAG, "upload_queue 埋点失败（吞掉）: $it") }
    }

    // ── payload 构建 ──

    /** 统计行（对齐服务端 uploaded_battles 白名单；match_type 上传前归一化）。 */
    private fun PendingUpload.toStatsJson(): JsonObject = JsonObject().apply {
        addProperty("battle_uid", battleUid)
        addProperty("match_type", toUploadMatchType(matchType))
        addProperty("result", result)
        addProperty("total_turns", totalTurns)
        addProperty("ended_at", endedAt)
        // P1-5：结束原因（对齐参考端 stats payload end_reason）
        endReason?.let { addProperty("end_reason", it) }
        // P1-13：AI 行为字段（对齐参考端上传队列 stats payload：is_ai_opponent/assistant_guided/ai_source）
        if (isAiOpponent) addProperty("is_ai_opponent", 1)
        if (assistantGuided) addProperty("assistant_guided", 1)
        aiSource?.let { addProperty("ai_source", it) }
        // B1（2026-10-27）：服务端白名单**必需** my_team_spec_json（缺了整条被跳过）。
        // 快照缺失（旧队列）时用精灵名构造最小 spec——服务端 parse_uploaded_spec 文档化
        // 支持 name-only（阵容行按名解析，无技能组跳过配装行，不猜），不是造数据。
        // ADR-302 D8：spec 顶层注入协议源 `random_slots`（解析失败/无随机位 = 原样省略）。
        buildSpecOrNames(myTeamSpecJson, myPetNames)
            ?.let { injectRandomSlotsIntoSpec(it, myRandomSlotsStatsJson) }
            ?.let { addProperty("my_team_spec_json", it) }
        buildSpecOrNames(opponentTeamSpecJson, enemyPetNames)?.let { addProperty("opponent_team_spec_json", it) }
    }

    /** ADR-302 D8：向 spec 顶层注入 `random_slots`（纯函数；spec/randomSlots 任一非法 = 原样返回）。 */
    private fun injectRandomSlotsIntoSpec(specJson: String, randomSlotsJson: String?): String {
        val slots = randomSlotsJson
            ?.takeIf { it.isNotBlank() }
            ?: return specJson
        return runCatching {
            val spec = JsonParser.parseString(specJson).takeIf { it.isJsonObject }?.asJsonObject
                ?: return specJson
            val slotsArr = JsonParser.parseString(slots).takeIf { it.isJsonArray }?.asJsonArray
                ?: return specJson
            if (slotsArr.isEmpty) return specJson
            spec.add("random_slots", slotsArr)
            spec.toString()
        }.getOrDefault(specJson)
    }

    /** 快照优先、名字兜底；两者皆无返回 null（调用方省略键，服务端按 invalid 跳过并回显）。 */
    private fun buildSpecOrNames(specJson: String?, names: List<String>): String? {
        specJson?.takeIf { it.isNotBlank() }?.let { return it }
        if (names.isEmpty()) return null
        return JsonObject().apply {
            add("pets", JsonArray().apply { names.forEach { name -> add(JsonObject().apply { addProperty("name", name) }) } })
        }.toString()
    }

    /** 逐回合请求体：{meta: {battle_uid, ...}, turns: [{turn_no, events_json, action0_json, action1_json, state_snapshot}]}。 */
    private fun PendingUpload.toTurnsBody(): JsonObject {
        val meta = JsonObject().apply {
            addProperty("battle_uid", battleUid)
            addProperty("match_type", toUploadMatchType(matchType))
            addProperty("result", result)
            addProperty("total_turns", totalTurns)
            addProperty("ended_at", endedAt)
            // P1-5：结束原因（对齐参考端 turns meta end_reason）
            endReason?.let { addProperty("end_reason", it) }
            // P1-13：turns meta 携带 ai_source（对齐参考端 battle_upload_queue_service meta）
            aiSource?.let { addProperty("ai_source", it) }
        }
        val turnsArr = JsonArray()
        turns.take(MAX_TURNS).forEachIndexed { idx, events ->
            turnsArr.add(JsonObject().apply {
                addProperty("turn_no", idx + 1)
                // P1-10：有结构化数据时优先原样上传（对齐服务端 battle_turns action0/1 + eventsJson 列）；
                // 旧记录（无 structuredTurns）回退文本打包（events_json = 文本数组 JSON）。
                val st = structuredTurns.getOrNull(idx)
                if (st != null) {
                    addProperty("events_json", st.eventsJson)
                    st.action0Json?.let { addProperty("action0_json", it) }
                    st.action1Json?.let { addProperty("action1_json", it) }
                    st.stateSnapshot?.takeIf { it.isNotBlank() }?.let { addProperty("state_snapshot", it) }
                } else {
                    addProperty("events_json", JsonArray().apply { events.forEach { add(it) } }.toString())
                    // ADR-027：312 维特征（若有）作为该回合 state_snapshot 上传。
                    features.getOrNull(idx)?.takeIf { it.isNotBlank() }?.let { addProperty("state_snapshot", it) }
                }
            })
        }
        return JsonObject().apply {
            add("meta", meta)
            add("turns", turnsArr)
        }
    }
}
