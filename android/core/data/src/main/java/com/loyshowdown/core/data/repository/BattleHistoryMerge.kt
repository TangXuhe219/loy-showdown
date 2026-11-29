package com.loyshowdown.core.data.repository

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.common.RandomSlotRecord
import com.loyshowdown.core.data.search.SearchCore
import java.time.Instant
import java.time.OffsetDateTime

/**
 * 对局记录统一视图（ADR-293）——纯函数，零 IO / 零 Android 依赖（可 JUnit 单测）。
 *
 * 背景：Android 此前只读本机 `battle_history`；悬浮助手在 Windows 上抓的 PVP 实战局
 * 只存在于那台机器的 localStorage ⇒ 换端看不到。本对象把两个数据源合成一个列表：
 * - **云端** `GET /pvp-battle-records/mine`（助手实战 PVP，三端共享，含完整双方 6 槽）；
 * - **本机** [BattleHistoryRepository.BattleRecord]（本地 AI / 左右互搏 / 选秀 / 在线对战；
 *   以及上传失败的助手局）。
 *
 * 合并纪律（L1-019 禁止模糊匹配）：**只按游戏 battleId 精确合并**（本机记录 `battleId`
 * 字段，或 id 前缀 `gb_` / `floating_`），绝不按时间/对手名近似配对；云端为主，
 * 缺失展示字段用同局本机记录补齐，并保留本机 id 供详情回放。
 *
 * 随机位：云端 `isRandom` 由服务端单点判定；本机快照按 `is_random` / `random_slots`
 * 投影。`name == null` = 形态未解析（显示「?」，不伪造名字）。
 */
enum class BattleHistoryMode(val key: String) {
    PVP_ASSISTANT("pvp_assistant"),
    ONLINE("online"),
    LOCAL_AI("local_ai"),
    DRAFT("draft"),
    MANUAL("manual"),
    OTHER("other");

    companion object {
        /** matchType → 统一模式（与 Web/服务端同名同义）。 */
        fun of(matchType: String?): BattleHistoryMode = when (matchType) {
            "assistant_sim", "floating_assistant" -> PVP_ASSISTANT
            "pvp_human", "pvp_room", "draft_pvp" -> ONLINE
            "pvp_ai", "local_sim" -> LOCAL_AI
            "draft_pve" -> DRAFT
            "manual_record" -> MANUAL
            else -> OTHER
        }
    }
}

/** 单槽视图（null = 空槽；UI 统一按 6 格渲染）。 */
data class BattleSlotView(
    /** 物种名；null = 图鉴未命中（显示「?」）。 */
    val name: String?,
    val formName: String?,
    /** 随机位（真实形态 + 左上「?」角标）。 */
    val isRandom: Boolean,
    val unitType: Int? = null,
    val confId: Long? = null,
)

/** 一局统一视图（云端 PVP / 云端全模式 / 本机）。 */
data class BattleHistoryItem(
    val key: String,
    /** `cloud` = PVP 实战；`client` = 全模式同步（ADR-296）；`local` = 仅本机。 */
    val source: String,
    val battleId: String?,
    /** ADR-296：全模式记录的服务端键（可用于云端删除）；PVP/本机为 null。 */
    val recordUid: String? = null,
    /** 本机记录 id（有值 = 可打开详情/回放）。 */
    val localId: String?,
    val endedAtMs: Long,
    /** `win` / `loss` / `unknown`。 */
    val result: String,
    val mode: BattleHistoryMode,
    val totalTurns: Int?,
    val playerName: String?,
    val opponentName: String?,
    val mySlots: List<BattleSlotView?>,
    val oppSlots: List<BattleSlotView?>,
    /** ADR-343：该局我方游戏号（云端 = 服务端 `myPlayerId`；本机 = 结算写戳；null = 未标注）。 */
    val myUin: Long? = null,
    /** ADR-343：双方段位块（仅云端记录携带 f22 时非 null；null ⇒ UI 整块隐藏）。 */
    val ranks: CloudBattleRanks? = null,
)

object BattleHistoryMerge {

    private const val TEAM_SLOTS = 6

    /** 本地 id → 游戏 battleId（`gb_` 桌面助手 / `floating_` 安卓悬浮助手；其余 = null）。 */
    fun parseBattleIdFromLocalId(id: String?): String? {
        val trimmed = id?.trim().orEmpty()
        val prefix = when {
            trimmed.startsWith("gb_") -> "gb_"
            trimmed.startsWith("floating_") -> "floating_"
            else -> return null
        }
        val suffix = trimmed.removePrefix(prefix)
        if (suffix.isEmpty() || suffix.length > 20 || suffix == "0") return null
        if (suffix.any { it !in '0'..'9' }) return null
        return suffix
    }

    /** 记录自带 battleId（数字串）→ 十进制字符串；非法 = null。 */
    fun normalizeBattleId(value: String?): String? {
        val s = value?.trim().orEmpty()
        if (s.isEmpty() || s.length > 20 || s == "0") return null
        if (s.any { it !in '0'..'9' }) return null
        return s
    }

    /** 本机记录 → 统一视图。 */
    fun localRecordToItem(record: BattleHistoryRepository.BattleRecord): BattleHistoryItem =
        BattleHistoryItem(
            key = "local:${record.id}",
            source = "local",
            battleId = normalizeBattleId(record.battleId) ?: parseBattleIdFromLocalId(record.id),
            localId = record.id,
            endedAtMs = parseIsoMs(record.endedAt),
            result = record.result,
            mode = BattleHistoryMode.of(record.matchType),
            totalTurns = record.totalTurns.takeIf { it > 0 },
            playerName = record.myTeamName.trim().ifEmpty { null },
            opponentName = record.enemyTeamName.trim().ifEmpty { null },
            mySlots = slotsFromLocalSnapshot(record.myTeamSnapshotJson, record.myRandomSlots),
            oppSlots = slotsFromLocalSnapshot(record.opponentTeamSnapshotJson, emptyList()),
        )

    /** 云端记录 → 统一视图（模式恒为 PVP 实战）。 */
    fun cloudRecordToItem(record: CloudBattleRecord): BattleHistoryItem =
        BattleHistoryItem(
            key = "cloud:${record.recordId}",
            source = "cloud",
            battleId = normalizeBattleId(record.battleId),
            localId = null,
            endedAtMs = parseIsoMs(record.serverReceivedAt),
            result = record.outcome,
            mode = BattleHistoryMode.PVP_ASSISTANT,
            totalTurns = record.rounds,
            // ADR-333 P1：我方昵称 = 服务端 `player_identity`（协议 0x0102 档案）命中值；
            // 缺席 ⇒ null，UI 显式「昵称未采集」（不再靠本机 OCR 名兜底跨端）。
            playerName = record.myNickname?.trim()?.ifEmpty { null },
            opponentName = record.opponentName?.trim()?.ifEmpty { null },
            // ADR-343：保留 uin 与段位（此前投影层丢弃 uin ⇒ 无法做账号筛选）。
            myUin = record.myPlayerId?.takeIf { it > 0 },
            ranks = record.ranks,
            mySlots = slotsFromCloudPets(record.pets, "my"),
            oppSlots = slotsFromCloudPets(record.pets, "enemy"),
        )

    /** ADR-296：云端全模式记录（本地模式跨端同步）→ 统一视图（`source='client'`）。 */
    fun cloudClientRecordToItem(record: ClientBattleRecordRow): BattleHistoryItem =
        BattleHistoryItem(
            key = "client:${record.recordUid}",
            source = "client",
            battleId = null,
            recordUid = record.recordUid,
            localId = null,
            endedAtMs = parseIsoMs(record.endedAt ?: record.serverReceivedAt),
            result = record.result,
            mode = BattleHistoryMode.of(record.mode),
            totalTurns = record.rounds,
            playerName = record.myName,
            opponentName = record.opponentName,
            mySlots = slotsFromClientSlots(record.mySlots),
            oppSlots = slotsFromClientSlots(record.enemySlots),
        )

    private fun slotsFromClientSlots(slots: List<ClientBattleSlot>): List<BattleSlotView?> {
        val out = MutableList<BattleSlotView?>(TEAM_SLOTS) { null }
        for (s in slots) {
            place(
                out,
                s.slotIndex,
                BattleSlotView(
                    name = s.name,
                    formName = s.formName,
                    isRandom = s.isRandom,
                    confId = s.confId,
                ),
            )
        }
        return out
    }

    /**
     * 合并三源（云端 PVP + 本机 + 云端全模式）：
     * - PVP 按 `battleId` 精确去重（云端为主，本机补 localId/展示字段）；
     * - 全模式按 `recordUid == 本机记录 id` 精确去重（本机为准，云副本不重复）；
     * - 其余全模式记录保留（来自其他设备），`source='client'`；禁止时间/名字近似配对。
     */
    fun merge(
        cloud: List<BattleHistoryItem>,
        local: List<BattleHistoryItem>,
        client: List<BattleHistoryItem> = emptyList(),
    ): List<BattleHistoryItem> {
        val cloudByBattleId = LinkedHashMap<String, BattleHistoryItem>()
        for (c in cloud) {
            val id = c.battleId ?: continue
            cloudByBattleId.putIfAbsent(id, c)
        }
        val usedCloud = HashSet<String>()
        val merged = ArrayList<BattleHistoryItem>(cloud.size + local.size)
        for (l in local) {
            val c = l.battleId?.let { cloudByBattleId[it] }
            if (c == null || usedCloud.contains(c.key)) {
                merged.add(l)
                continue
            }
            usedCloud.add(c.key)
            merged.add(
                c.copy(
                    localId = l.localId,
                    playerName = c.playerName ?: l.playerName,
                    opponentName = c.opponentName ?: l.opponentName,
                    totalTurns = c.totalTurns ?: l.totalTurns,
                    // ADR-343：云端没有 uin（旧行）时用本机戳补；段位块只认云端。
                    myUin = c.myUin ?: l.myUin,
                    mySlots = if (c.mySlots.any { it != null }) c.mySlots else l.mySlots,
                    oppSlots = if (c.oppSlots.any { it != null }) c.oppSlots else l.oppSlots,
                ),
            )
        }
        for (c in cloud) if (!usedCloud.contains(c.key)) merged.add(c)
        // 云端全模式：本机已有同 uid 副本 ⇒ 本机为准（可回放），不再重复插入
        val localIds = local.mapNotNull { it.localId }.toSet()
        for (c in client) {
            if (c.recordUid != null && localIds.contains(c.recordUid)) continue
            merged.add(c)
        }
        return merged.sortedWith(
            compareByDescending<BattleHistoryItem> { it.endedAtMs }.thenBy { it.key },
        )
    }

    /** 模式 + 结果 + 搜索（搜索复用全应用统一核心 ADR-121：对手名/我方名）。 */
    fun filter(
        items: List<BattleHistoryItem>,
        query: String,
        result: String,
        mode: BattleHistoryMode?,
    ): List<BattleHistoryItem> {
        val byMode = if (mode == null) items else items.filter { it.mode == mode }
        val byResult = if (result == "any") byMode else byMode.filter { it.result == result }
        return SearchCore.filter(byResult, query) { listOf(it.opponentName, it.playerName) }
    }

    /**
     * 本机快照 → 6 槽视图。
     *
     * 兼容：`{pets:[{name,form_name,slot_index?,is_random?}], random_slots:[…]}`（新写入）与
     * `{pets:[{name,form_name}]}` / `{slots:[{pet}]}`（历史记录，顺序对齐）。
     * [fallbackRandomSlots] = 旧链路 OCR 的 `myRandomSlots`（只有槽序号 + 名字，无形态名）。
     */
    fun slotsFromLocalSnapshot(
        json: String?,
        fallbackRandomSlots: List<RandomSlotRecord> = emptyList(),
    ): List<BattleSlotView?> {
        val slots = MutableList<BattleSlotView?>(TEAM_SLOTS) { null }
        if (!json.isNullOrBlank()) {
            runCatching {
                val root = JsonParser.parseString(json).asJsonObject
                val pets = root.arrayOrNull("pets")
                    ?: root.arrayOrNull("slots")?.mapNotNull { elem ->
                        elem.takeIf { it.isJsonObject }?.asJsonObject?.get("pet")
                            ?.takeIf { it.isJsonObject }?.asJsonObject
                    } ?: JsonArray()
                for (pet in pets) {
                    if (!pet.isJsonObject) continue
                    val o = pet.asJsonObject
                    val name = o.stringOrNull("name")?.let(::cleanName) ?: continue
                    if (name.isEmpty()) continue
                    place(
                        slots,
                        o.intOrNull("slot_index"),
                        BattleSlotView(
                            name = name,
                            formName = o.stringOrNull("form_name"),
                            isRandom = o.boolOrFalse("is_random"),
                        ),
                    )
                }
                for (r in root.arrayOrNull("random_slots") ?: JsonArray()) {
                    if (!r.isJsonObject) continue
                    val o = r.asJsonObject
                    val slot = o.intOrNull("slot_index") ?: continue
                    val name = o.stringOrNull("name")?.let(::cleanName) ?: continue
                    if (slot !in 0 until TEAM_SLOTS || name.isEmpty()) continue
                    slots[slot] = BattleSlotView(
                        name = name,
                        formName = o.stringOrNull("form_name"),
                        isRandom = true,
                    )
                }
            }.onFailure {
                // 快照损坏只影响头像，不阻断列表（不猜内容）
            }
        }
        // 旧链路兜底：OCR 随机槽（只有槽号 + 名字，形态名/属性未知 ⇒ 如实缺省）
        for (r in fallbackRandomSlots) {
            val slot = r.slotIndex
            if (slot !in 0 until TEAM_SLOTS) continue
            if (slots[slot] != null) continue
            val name = cleanName(r.petName)
            if (name.isEmpty()) continue
            slots[slot] = BattleSlotView(name = name, formName = null, isRandom = true)
        }
        return slots
    }

    /** 云端名单 → 6 槽视图（按 side 过滤；slot=null 的条目顺延到空槽）。 */
    fun slotsFromCloudPets(pets: List<CloudBattlePet>, side: String): List<BattleSlotView?> {
        val slots = MutableList<BattleSlotView?>(TEAM_SLOTS) { null }
        for (p in pets) {
            if (p.side != side) continue
            place(
                slots,
                p.slot,
                BattleSlotView(
                    name = p.petName,
                    formName = p.formName,
                    isRandom = p.isRandom,
                    unitType = p.unitType,
                    confId = p.confId,
                ),
            )
        }
        return slots
    }

    private fun place(slots: MutableList<BattleSlotView?>, index: Int?, slot: BattleSlotView) {
        if (index != null && index in 0 until TEAM_SLOTS && slots[index] == null) {
            slots[index] = slot
            return
        }
        val free = slots.indexOfFirst { it == null }
        if (free >= 0) slots[free] = slot
    }

    /** 零宽字符（协议名单偶发）；显示/占位前剥掉。 */
    private fun cleanName(raw: String?): String =
        raw.orEmpty().replace(Regex("[\u200b-\u200d\ufeff]"), "").trim()

    /** ISO-8601（含 `Z` / `+00:00`）→ epoch ms；非法 = 0（排序尾部，不伪造时间）。 */
    private fun parseIsoMs(raw: String?): Long {
        val s = raw?.trim().orEmpty()
        if (s.isEmpty()) return 0L
        return runCatching { OffsetDateTime.parse(s).toInstant().toEpochMilli() }
            .recoverCatching { Instant.parse(s).toEpochMilli() }
            .getOrDefault(0L)
    }

    private fun JsonObject.stringOrNull(key: String): String? =
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isString }
            ?.asString

    private fun JsonObject.intOrNull(key: String): Int? =
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isNumber }
            ?.asInt

    private fun JsonObject.boolOrFalse(key: String): Boolean =
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }
            ?.asBoolean ?: false

    private fun JsonObject.arrayOrNull(key: String): JsonArray? =
        get(key)?.takeIf { it.isJsonArray }?.asJsonArray
}
