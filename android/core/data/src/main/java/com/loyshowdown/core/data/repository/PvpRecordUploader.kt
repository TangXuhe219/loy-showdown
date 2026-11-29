package com.loyshowdown.core.data.repository

import android.content.Context
import android.util.Log
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.LadderApi
import com.loyshowdown.core.data.api.PvpRecordApi
import com.loyshowdown.core.data.model.ResonanceMagics
import dagger.hilt.android.qualifiers.ApplicationContext
import java.time.Instant
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import uniffi.loy_showdown_ffi.trySkillName

/**
 * PVP 协议记录上传器（ADR-246 D14）。
 *
 * 实际实现效果：
 * - 输入 = Rust `protocol_settle_json()`（结算记录数组，含 `settle` 原文 + `roster`）；
 * - 逐条按 `epoch` 去重（SharedPreferences 记录最后成功上传的纪元），失败保留重试；
 * - 闸：`settle.realPvp == true`、`battleId` 非空、roster 非空（与服务端同口径，不猜）；
 * - ADR-320 D10：`matchKind=ranked_ai` 不走完整记录（realPvp=false 会被闸挡），改走
 *   `POST /ladder/observe`（只计 self；星/名次/胜点优先 f22 赛后值；不进统计池）。
 * - 载荷：settle 全字段原样透传 + `pets`（FFI snake_case → 服务端 camelCase）+
 *   `myPlayerId` + `clientTimestamp`；`rankVision` 暂缺（段位识别未接）；
 * - 不上传观战/未归属判定：服务端 `attribution_status` 单源裁决（ADR-230），客户端不重复判。
 *
 * 边界：best-effort（失败只日志，不阻断对局）；不新增持久化队列（结算记录本身有界 4 局，
 * 进程重启后由下一局的 FFI 队列覆盖——与 Windows fire-and-forget 同口径）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 Repository）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class PvpRecordUploader @Inject constructor(
    private val pvpRecordApi: PvpRecordApi,
    private val ladderApi: LadderApi,
    private val authRepository: AuthRepository,
    @ApplicationContext private val context: Context,
) {
    companion object {
        private const val TAG = "PvpRecordUpload"
        private const val PREFS = "pvp_record_upload"
        private const val KEY_LAST_EPOCH = "last_epoch"
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val prefs by lazy { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }

    @Volatile
    private var flushing = false

    /** 触发一次上传（幂等；同一时刻只跑一个消费循环）。 */
    fun uploadSettledRecords(settleArrayJson: String) {
        if (flushing) return
        flushing = true
        scope.launch {
            try {
                runCatching { flush(settleArrayJson) }
                    .onFailure { Log.w(TAG, "上传失败（保留重试）: ${it.message}") }
            } finally {
                flushing = false
            }
        }
    }

    private suspend fun flush(raw: String) {
        val token = authRepository.getAccessTokenValue() ?: return
        val records = runCatching { JsonParser.parseString(raw).asJsonArray }.getOrNull() ?: return
        if (records.size() == 0) return
        var lastEpoch = prefs.getLong(KEY_LAST_EPOCH, -1L)
        for (element in records) {
            val record = element.takeIf { it.isJsonObject }?.asJsonObject ?: continue
            val epoch = record.get("epoch")?.takeIf { !it.isJsonNull }?.asLong ?: -1L
            if (epoch <= lastEpoch) continue
            // ADR-320 D10：ranked_ai（realPvp=false）走轻量同步；完整记录闸会挡掉。
            val matchKind = record.get("settle")?.takeIf { it.isJsonObject }
                ?.asJsonObject?.get("matchKind")?.takeIf { !it.isJsonNull }?.asString
            if (matchKind == "ranked_ai") {
                val ok = uploadRankedAiSnapshot(record, token, epoch)
                if (ok) {
                    lastEpoch = epoch
                    prefs.edit().putLong(KEY_LAST_EPOCH, lastEpoch).apply()
                }
                continue
            }
            val body = buildRecord(record) ?: continue
            val response = pvpRecordApi.upload(body, "Bearer $token")
            if (response.isSuccessful) {
                val json = response.body()
                val duplicateOf = json?.get("duplicateOf")?.takeIf { !it.isJsonNull }
                Log.i(
                    TAG,
                    "已上传 epoch=$epoch battle=${body.get("battleId")} " +
                        "stored=${json?.get("stored")} aggregated=${json?.get("aggregated")} " +
                        "duplicateOf=$duplicateOf",
                )
                // 成功或服务端判重 = 这一局已落库，推进游标（失败则保留重试）。
                lastEpoch = epoch
                prefs.edit().putLong(KEY_LAST_EPOCH, lastEpoch).apply()
            } else {
                Log.w(TAG, "服务端拒绝 epoch=$epoch code=${response.code()}")
                // 4xx（契约/权限）重试无意义，但保留游标会让后面局被卡住 ⇒ 推进游标。
                // 401 例外：登录态可能可恢复（令牌刷新/重新登录），保留重试机会。
                if (response.code() in 400..499 && response.code() != 401) {
                    lastEpoch = epoch
                    prefs.edit().putLong(KEY_LAST_EPOCH, lastEpoch).apply()
                }
            }
        }
    }

    /**
     * ADR-320 D10：排位 vs AI 的轻量天梯快照。
     *
     * `pvp_battle_records` 只收 `realPvp=true`，而低段排位 AI 填充局 `real_pvp=0`
     * （`ai_desc=1|...`）⇒ 完整记录闸会挡掉；由本路径单独进天梯（只计 self，不带队伍/技能/回合）。
     * 星/名次/胜点优先取 `pvpRankSettle` 赛后值，缺则回退 `matchRoster` 赛前值；
     * `seasonMaxStar = max(f12, newStar, star)`（f12 是赛前值，当前赛季最高要含本局新星）。
     *
     * 返回 true = 可推进 epoch（2xx / 确定性 4xx / 数据不全跳过）；false = 401/5xx/网络异常，保留重试。
     */
    private suspend fun uploadRankedAiSnapshot(
        record: JsonObject,
        token: String,
        epoch: Long,
    ): Boolean {
        val settle = record.get("settle")?.takeIf { it.isJsonObject }?.asJsonObject ?: return true
        val anchored = record.get("my_player_id")
            ?.takeIf { !it.isJsonNull }
            ?.let { runCatching { it.asLong }.getOrNull() }
            ?: return true
        if (anchored <= 0) return true
        val rank = settle.get("pvpRankSettle")?.takeIf { it.isJsonObject }?.asJsonObject
        val roster = settle.get("matchRoster")?.takeIf { it.isJsonArray }?.asJsonArray
        // ADR-343：锚点与帧内 uin 矛盾 ⇒ 不把这一局当 self 上报（宁缺不错号，DBT-STATS-007）。
        val rosterUins = roster?.mapNotNull { element ->
            if (!element.isJsonObject) null
            else runCatching { element.asJsonObject.get("uin")?.asLong }.getOrNull()
        }.orEmpty()
        val myPlayerId = anchored.takeIf { rosterUins.isEmpty() || rosterUins.contains(it) }
            ?: return true
        val self = roster?.firstOrNull { element ->
            element.isJsonObject &&
                runCatching { element.asJsonObject.get("uin")?.asLong }.getOrNull() == myPlayerId
        }?.asJsonObject
        fun longOrNull(obj: JsonObject?, key: String): Long? =
            obj?.get(key)?.takeIf { !it.isJsonNull }
                ?.let { runCatching { it.asLong }.getOrNull() }

        val newStar = longOrNull(rank, "newStar")
        val star = newStar ?: longOrNull(self, "f5")
        if (star == null) {
            Log.w(TAG, "D10 跳过：ranked_ai 但缺 star（myPlayerId=$myPlayerId）")
            return true
        }
        val rankOrder = longOrNull(rank, "newOrder") ?: longOrNull(self, "f9")
        val masterScore = longOrNull(rank, "newMasterScore") ?: longOrNull(self, "f11")
        val f12 = longOrNull(self, "f12")
        val seasonMaxStar = listOfNotNull(f12, newStar, star).maxOrNull()
        val battleId = settle.get("battleId")
            ?.takeIf { !it.isJsonNull }
            ?.let { runCatching { it.asString }.getOrNull() }
            ?.takeIf { it.isNotBlank() }
        val observedAt = when {
            epoch >= 1_000_000_000_000_000L -> Instant.ofEpochMilli(epoch / 1000).toString()
            epoch >= 1_000_000_000_000L -> Instant.ofEpochMilli(epoch).toString()
            else -> Instant.now().toString()
        }
        val body = JsonObject().apply {
            addProperty("gameUin", myPlayerId)
            addProperty("matchKind", "ranked_ai")
            addProperty("star", star)
            rankOrder?.let { addProperty("rankOrder", it) }
            masterScore?.let { addProperty("masterScore", it) }
            seasonMaxStar?.let { addProperty("seasonMaxStar", it) }
            battleId?.let { addProperty("battleId", it) }
            addProperty("observedAt", observedAt)
        }
        return try {
            val response = ladderApi.observe(body, "Bearer $token")
            if (response.isSuccessful) {
                Log.i(TAG, "D10 已同步 battle=$battleId star=$star order=$rankOrder score=$masterScore")
                true
            } else {
                Log.w(TAG, "D10 失败 code=${response.code()} battle=$battleId")
                // 4xx（除 401）重试无意义；401/5xx 保留重试。
                response.code() in 400..499 && response.code() != 401
            }
        } catch (e: Exception) {
            Log.w(TAG, "D10 异常: ${e.message}")
            false
        }
    }

    /** settle 记录 → 上报契约（不做语义推断；缺字段照实缺省）。 */
    private fun buildRecord(record: JsonObject): JsonObject? {
        val settle = record.getAsJsonObject("settle") ?: return null
        if (settle.get("realPvp")?.takeIf { !it.isJsonNull }?.asBoolean != true) return null
        val battleId = settle.get("battleId")
            ?.takeIf { !it.isJsonNull && it.asString.isNotBlank() }
            ?.asString
            ?: return null
        val roster = record.getAsJsonArray("roster") ?: return null
        if (roster.size() == 0) return null
        val myPlayerId = record.get("my_player_id")
            ?.takeIf { !it.isJsonNull }
            ?.asLong
            ?.takeIf { it > 0 }

        val pets = JsonArray()
        // ADR-343：帧内双方 uin（与 `my_player_id` 同空间）——锚点与它们矛盾时不硬塞。
        val sideIds = mutableSetOf<Long>()
        for (item in roster) {
            val pet = item.takeIf { it.isJsonObject }?.asJsonObject ?: continue
            val confId = pet.longOrNull("conf_id") ?: continue
            val playerId = pet.longOrNull("player_id") ?: continue
            sideIds.add(playerId)
            pets.add(
                JsonObject().apply {
                    addProperty("confId", confId)
                    addProperty("playerId", playerId)
                    addProperty("battled", pet.get("battled")?.takeIf { !it.isJsonNull }?.asBoolean ?: false)
                    // FFI roster 已排除展示位（合成实体）；显式写 false 供服务端同闸。
                    addProperty("displayOnly", false)
                    addProperty("cluster", pet.longOrNull("cluster_id") ?: 0L)
                    pet.longOrNull("form_conf_id")?.let { addProperty("formConfId", it) }
                    addProperty("hp", pet.longOrNull("hp") ?: 0L)
                    addProperty("hpMax", pet.longOrNull("hp_max") ?: 0L)
                    pet.get("name")?.takeIf { !it.isJsonNull }?.asString?.let { addProperty("name", it) }
                    pet.get("side")?.takeIf { !it.isJsonNull }?.asString?.let { addProperty("side", it) }
                    pet.longOrNull("slot")?.let { addProperty("slot", it) }
                },
            )
        }
        if (pets.size() == 0) return null

        // ADR-343：锚点不在本局双方 uin 中 ⇒ 不写 `myPlayerId`（交服务端 opponentRoleId 对称
        // 消除），否则这条记录会归到旧游戏号下（DBT-STATS-007）。名单缺席时沿用锚点。
        val assertedPlayerId = myPlayerId?.takeIf { sideIds.isEmpty() || sideIds.contains(it) }
        if (myPlayerId != null && assertedPlayerId == null) {
            Log.w(TAG, "PVP身份：锚点 $myPlayerId 不在本局双方 uin $sideIds 中 ⇒ 不硬塞")
        }

        return JsonObject().apply {
            // settle 全字段原样透传（resultCode/resultName/rounds/seconds/isSurrender/
            // realPvp/rankStars/matchRoster/skillUsage/effectUsage/battleId）。
            settle.entrySet().forEach { (key, value) -> add(key, value) }
            addProperty("battleId", battleId)
            assertedPlayerId?.let { addProperty("myPlayerId", it) }
            addProperty("clientTimestamp", Instant.now().toString())
            add("pets", pets)
            // ADR-293：随机位 + 随机属性（0x1316 `pet_type`/`unit_type`）——服务端骨架键的
            // 属性唯一来源；缺帧/非随机局 = 键省略（不猜，L1-019）。
            PvpRandomSlots.build(
                record.get("init_slots")?.takeIf { it.isJsonObject }?.asJsonObject,
            )?.let { add("randomSlots", it) }
            // ADR-405 D6：我方队伍共鸣魔法（f35 skill_id → 名；表外省略，不猜）。
            record.getAsJsonObject("resonance")
                ?.get("skillId")
                ?.takeIf { !it.isJsonNull }
                ?.let { runCatching { it.asInt }.getOrNull() }
                ?.let { sid -> ResonanceMagics.bySkillId(sid)?.name }
                ?.let { addProperty("resonanceMagic", it) }
            // ADR-405 D6：敌方可观测配置（血脉/性格/技能面；只写已揭示值）。
            buildAdversaryObserved(record.getAsJsonObject("creatures"))?.let {
                add("adversaryObserved", it)
            }
        }
    }

    /**
     * ADR-405 D6：`creatureFull{lineup,round}` → 敌方可观测配置行（上限 6）。
     *
     * 口径：
     * - 优先 `round.enemy`（0x131a 每帧全量 6 只），缺则 `lineup.enemy`（0x1316）；
     * - 性格 = `nature`（f7，ADR-305 语义未取证 ⇒ 只传 id + `sources=f7`，不冒充确认值）；
     * - 血脉 = `bloodElement`（f47；`leader` 单独类型；只进统计/语料，不上屏 ADR-313 D5）；
     * - 技能 = `carriedSkillIds`（f12 ≥2），否则动态栏；名字经 `trySkillName` 三段表，
     *   表外 id 不计名（不猜）。
     */
    private fun buildAdversaryObserved(creatures: JsonObject?): JsonArray? {
        if (creatures == null) return null
        val round = creatures.getAsJsonObject("round")
        val lineup = creatures.getAsJsonObject("lineup")
        val list = round?.getAsJsonArray("enemy")?.takeIf { it.size() > 0 }
            ?: lineup?.getAsJsonArray("enemy")?.takeIf { it.size() > 0 }
            ?: return null
        val out = JsonArray()
        for (i in 0 until minOf(list.size(), 6)) {
            val c = list.get(i).takeIf { it.isJsonObject }?.asJsonObject ?: continue
            val natureId = c.get("nature")?.takeIf { !it.isJsonNull }?.let {
                runCatching { it.asInt }.getOrNull()
            }?.takeIf { it > 0 }
            val bloodEl = c.get("bloodElement")?.takeIf { !it.isJsonNull }?.asString
            val ids = mutableListOf<Long>()
            c.getAsJsonArray("carriedSkillIds")?.forEach { v ->
                runCatching { v.asLong }.getOrNull()?.takeIf { it > 0 }?.let { ids.add(it) }
            }
            if (ids.size < 2) {
                c.getAsJsonArray("dynamicSkills")?.forEach { v ->
                    val o = v.takeIf { it.isJsonObject }?.asJsonObject ?: return@forEach
                    o.get("skillId")?.takeIf { !it.isJsonNull }?.let {
                        runCatching { it.asLong }.getOrNull()?.takeIf { id -> id > 0 }?.let { id ->
                            ids.add(id)
                        }
                    }
                }
            }
            val names = ids.distinct().mapNotNull { id ->
                runCatching { trySkillName(id.toUInt()) }.getOrNull()
            }.filter { it.isNotBlank() }
            if (natureId == null && bloodEl == null && names.isEmpty()) continue
            val row = JsonObject().apply {
                addProperty("slot", i)
                addProperty("name", c.get("name")?.takeIf { !it.isJsonNull }?.asString ?: "")
            }
            natureId?.let { row.addProperty("natureId", it) }
            if (bloodEl != null) {
                row.addProperty("bloodlineType", if (bloodEl == "leader") "leader" else "type")
                if (bloodEl != "leader") row.addProperty("bloodlineElement", bloodEl)
            }
            if (names.size >= 2) {
                row.add("skillNames", JsonArray().apply { names.forEach { add(it) } })
            }
            row.add(
                "sources",
                JsonArray().apply {
                    add("0x1316/0x131a")
                    if (natureId != null) add("f7")
                    if (bloodEl != null) add("f47")
                    if (names.size >= 2) add("skillBar")
                },
            )
            out.add(row)
        }
        return out.takeIf { it.size() > 0 }
    }

    private fun JsonObject.longOrNull(key: String): Long? =
        get(key)?.takeIf { !it.isJsonNull }?.let { runCatching { it.asLong }.getOrNull() }
}
