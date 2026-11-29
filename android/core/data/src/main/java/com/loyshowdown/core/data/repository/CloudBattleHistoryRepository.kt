package com.loyshowdown.core.data.repository

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.loyshowdown.core.data.api.PvpRecordApi
import com.loyshowdown.core.data.model.TruthReplayFold
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 云端对局记录（ADR-293）——读面模型与仓库。
 *
 * 数据源 = `GET /pvp-battle-records/mine`（服务端从 JWT 取账号，客户端不传 accountId）。
 * 服务端已完成名单投影：随机位 `isRandom`、抽到的真实形态级 `confId` 与展示名同源产出
 * （`pvp_stats::project_record_roster`）；本层**只做形状解析**，不做随机位判定、不补默认值。
 *
 * 错误语义：
 * - 未登录（无 token）→ [listMine] 返回 `null`（调用方按「仅本机」展示，不当作空数据）；
 * - HTTP 非 2xx → 抛 [CloudBattleHistoryException]（调用方显示「云端记录未加载」）；
 * - 404（单条）→ [getByBattleId] 返回 `null`（不存在/非本人，不伪造记录）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 Repository）、L2-017（suspend + IO 线程）、L1-019（不猜）
 */
data class CloudBattlePet(
    /** `my` / `enemy` / `unknown`（unknown = 本局名单归属未判定）。 */
    val side: String,
    /** 侧内槽序 0..5；簇号异常 = null。 */
    val slot: Int?,
    /** f12 = 真实形态级 id（随机位也有效）。 */
    val confId: Long,
    /** f11 原值（随机位 = 20000000 哨兵）。 */
    val formConfId: Long?,
    val isRandom: Boolean,
    /** 随机位配置属性（3 草 / 4 火 / 5 水 … 20 幻；未知 = null）。 */
    val unitType: Int?,
    val petName: String?,
    val formName: String?,
    val primaryType: String?,
    val secondaryType: String?,
    val battled: Boolean,
    val level: Int?,
    val hp: Int?,
    val hpMax: Int?,
)

/** ADR-343：单侧段位视图（服务端 `rank_projection` 投影；客户端只渲染，不自造映射）。
 *
 * 展示口径 = **开局前**（2026-11-14 用户裁定）：我方与对手均为 `pre_settle` 赛前快照
 * ⇒ UI 标「赛前」；`post_settle` 仅为旧响应兼容保留，当前服务端不产出。
 */
data class CloudBattleRankSide(
    val uin: Long?,
    val source: String,
    val star: Long,
    val rankName: String?,
    val starNum: Int?,
    val starTotal: Int?,
    val isMaster: Boolean,
    val beyondTable: Boolean,
    val masterScore: Long?,
    val rankOrder: Long?,
)

/** ADR-343：双方段位块（null = 该局无 f22 ⇒ UI 整块隐藏）。 */
data class CloudBattleRanks(
    val my: CloudBattleRankSide,
    /** 排位 vs AI / 单边 MatchSuccInfo ⇒ null。 */
    val opponent: CloudBattleRankSide?,
)

/** ADR-343：本平台账号下出现过的游戏号（多账号选择器数据源）。 */
data class CloudGameAccount(
    val myPlayerId: Long,
    val nickname: String?,
    val games: Int,
    val lastSeenAt: String,
)

/** ADR-343：游戏号列表 + 未标注账号的记录数。 */
data class CloudGameAccountsPage(
    val items: List<CloudGameAccount>,
    val unattributed: Int,
)

data class CloudBattleRecord(
    val recordId: Long,
    val battleId: String,
    /** `win` / `loss` / `unknown`（ADR-252 无平局，服务端按 outcome_family 归一）。 */
    val outcome: String,
    val resultCode: Int,
    val rounds: Int?,
    val seconds: Int?,
    val platform: String?,
    /** 服务端接收时间（ISO-8601；列表排序/展示用）。 */
    val serverReceivedAt: String,
    val clientTimestamp: String,
    val attributionStatus: String,
    val excluded: Boolean,
    val myPlayerId: Long?,
    /**
     * ADR-333 P1：我方昵称（服务端按 `myPlayerId` 查 `player_identity`）。
     *
     * `null` = 该局未判出 uid 或该 uid 尚未观测到昵称 ⇒ UI 显式「昵称未采集」，不猜。
     * 只出昵称不出 uid 之外的档案（隐私口径，与对手侧对称）。
     */
    val myNickname: String?,
    val opponentRoleId: Long?,
    val opponentName: String?,
    /** ADR-343：双方段位块（null = 无 f22 赛后值 ⇒ 整块隐藏）。 */
    val ranks: CloudBattleRanks?,
    val pets: List<CloudBattlePet>,
)

/**
 * ADR-333：一局真值回放事实（`replay_facts/v1` 的 Android 视图）。
 *
 * `turns` 为空 = 该局无可回放回合（调用方显示「该局无回放数据」，不伪造）。
 */
data class TruthReplayFacts(
    val turns: List<TruthReplayFold.TurnFact>,
    val dropped: Int,
    val platform: String?,
)

/** 一页云端记录（`nextBeforeTs/Id` = 下一页 keyset 游标；null = 没有更多）。 */
data class CloudBattlePage(
    val items: List<CloudBattleRecord>,
    val hasMore: Boolean,
    val nextBeforeTs: String?,
    val nextBeforeId: Long?,
    /** ADR-293：本人云端记录总数（与 items 同账号口径；只 COUNT，不随分页变化）。 */
    val totalCount: Int,
)

class CloudBattleHistoryException(message: String) : Exception(message)

@Singleton
class CloudBattleHistoryRepository @Inject constructor(
    private val api: PvpRecordApi,
    private val authRepository: AuthRepository,
) {
    companion object {
        /** 云端单页条数（服务端上限 50）。 */
        const val PAGE_SIZE = 20
    }

    /** 拉本人云端记录首页/下一页；未登录返回 null（调用方显示「登录后可看各端记录」）。 */
    suspend fun listMine(
        limit: Int = PAGE_SIZE,
        beforeTs: String? = null,
        beforeId: Long? = null,
        myPlayerId: Long? = null,
    ): CloudBattlePage? = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue() ?: return@withContext null
        val resp = api.listMine(limit, beforeTs, beforeId, myPlayerId, "Bearer $token")
        if (!resp.isSuccessful) {
            throw CloudBattleHistoryException("云端对局记录加载失败（HTTP ${resp.code()}）")
        }
        val body = resp.body() ?: throw CloudBattleHistoryException("云端对局记录响应为空")
        parsePage(body)
    }

    /** ADR-343：本平台账号下的游戏号列表；未登录返回 null。 */
    suspend fun listAccounts(): CloudGameAccountsPage? = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue() ?: return@withContext null
        val resp = api.listAccounts("Bearer $token")
        if (!resp.isSuccessful) {
            throw CloudBattleHistoryException("游戏号列表加载失败（HTTP ${resp.code()}）")
        }
        val body = resp.body() ?: throw CloudBattleHistoryException("游戏号列表响应为空")
        CloudGameAccountsPage(
            items = (body.arrayOrNull("items") ?: JsonArray()).mapNotNull { elem ->
                val o = elem.takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
                val uin = o.longOrNull("myPlayerId")?.takeIf { it > 0 } ?: return@mapNotNull null
                CloudGameAccount(
                    myPlayerId = uin,
                    nickname = o.stringOrNull("nickname"),
                    games = o.intOrNull("games") ?: 0,
                    lastSeenAt = o.stringOrNull("lastSeenAt").orEmpty(),
                )
            },
            unattributed = body.intOrNull("unattributed") ?: 0,
        )
    }

    /** 按游戏 battleId 取本人单条；404/未登录返回 null。 */
    suspend fun getByBattleId(battleId: String): CloudBattleRecord? = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue() ?: return@withContext null
        val resp = api.getMine(battleId, "Bearer $token")
        if (resp.code() == 404) return@withContext null
        if (!resp.isSuccessful) {
            throw CloudBattleHistoryException("云端对局记录加载失败（HTTP ${resp.code()}）")
        }
        val item = resp.body()?.get("item")?.takeIf { it.isJsonObject }?.asJsonObject
            ?: return@withContext null
        parseRecord(item)
    }

    /**
     * ADR-333：取本人一局**真值回放事实**（`replay_facts/v1`）。
     *
     * 404 / 未登录 ⇒ `null`（= 该局无回放数据，正常空态，不抛错、不弹窗）。
     * 解析只做形状映射；折叠规则在 [com.loyshowdown.core.data.model.TruthReplayFold]。
     */
    suspend fun getReplayFacts(battleId: String): TruthReplayFacts? = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue() ?: return@withContext null
        val resp = api.getReplayFacts(battleId, "Bearer $token")
        if (resp.code() == 404) return@withContext null
        if (!resp.isSuccessful) {
            throw CloudBattleHistoryException("回放事实加载失败（HTTP ${resp.code()}）")
        }
        val facts = resp.body()?.get("facts")?.takeIf { it.isJsonObject }?.asJsonObject
            ?: return@withContext null
        parseTruthReplayFacts(facts)
    }

    private fun parseTruthReplayFacts(facts: JsonObject): TruthReplayFacts {
        val turns = (facts.arrayOrNull("turns") ?: JsonArray()).mapNotNull { elem ->
            val obj = elem.takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
            val turn = obj.intOrNull("turn") ?: return@mapNotNull null
            val hp = (obj.arrayOrNull("hp") ?: JsonArray()).mapNotNull { entry ->
                val arr = entry.takeIf { it.isJsonArray }?.asJsonArray ?: return@mapNotNull null
                if (arr.size() != 3) return@mapNotNull null
                val side = arr.get(0).takeIf { it.isJsonPrimitive }?.asInt ?: return@mapNotNull null
                val slot = arr.get(1).takeIf { it.isJsonPrimitive }?.asInt ?: return@mapNotNull null
                val value = arr.get(2).takeIf { it.isJsonPrimitive }?.asInt ?: return@mapNotNull null
                TruthReplayFold.HpChange(side, slot, value)
            }
            val deaths = (obj.arrayOrNull("deaths") ?: JsonArray()).mapNotNull { entry ->
                val arr = entry.takeIf { it.isJsonArray }?.asJsonArray ?: return@mapNotNull null
                if (arr.size() != 2) return@mapNotNull null
                val side = arr.get(0).takeIf { it.isJsonPrimitive }?.asInt ?: return@mapNotNull null
                val slot = arr.get(1).takeIf { it.isJsonPrimitive }?.asInt ?: return@mapNotNull null
                TruthReplayFold.DeathChange(side, slot)
            }
            TruthReplayFold.TurnFact(
                turn = turn,
                myOnField = obj.intOrNull("myOnField"),
                enemyOnField = obj.intOrNull("enemyOnField"),
                hp = hp,
                deaths = deaths,
            )
        }
        return TruthReplayFacts(
            turns = turns,
            dropped = facts.intOrNull("dropped") ?: 0,
            platform = facts.stringOrNull("platform"),
        )
    }

    private fun parsePage(root: JsonObject): CloudBattlePage {
        val items = (root.arrayOrNull("items") ?: JsonArray()).mapNotNull { elem ->
            elem.takeIf { it.isJsonObject }?.asJsonObject?.let(::parseRecord)
        }
        val cursor = root.get("nextCursor")?.takeIf { it.isJsonObject }?.asJsonObject
        return CloudBattlePage(
            items = items,
            hasMore = root.boolOrFalse("hasMore"),
            nextBeforeTs = cursor?.stringOrNull("beforeTs"),
            nextBeforeId = cursor?.longOrNull("beforeId"),
            totalCount = root.intOrNull("totalCount") ?: items.size,
        )
    }

    private fun parseRecord(o: JsonObject): CloudBattleRecord = CloudBattleRecord(
        recordId = o.longOrNull("recordId") ?: 0L,
        battleId = o.stringOrNull("battleId").orEmpty(),
        outcome = o.stringOrNull("outcome") ?: "unknown",
        resultCode = o.intOrNull("resultCode") ?: 0,
        rounds = o.intOrNull("rounds"),
        seconds = o.intOrNull("seconds"),
        platform = o.stringOrNull("platform"),
        serverReceivedAt = o.stringOrNull("serverReceivedAt").orEmpty(),
        clientTimestamp = o.stringOrNull("clientTimestamp").orEmpty(),
        attributionStatus = o.stringOrNull("attributionStatus").orEmpty(),
        excluded = o.boolOrFalse("excluded"),
        myPlayerId = o.longOrNull("myPlayerId"),
        myNickname = o.stringOrNull("myNickname"),
        opponentRoleId = o.longOrNull("opponentRoleId"),
        opponentName = o.stringOrNull("opponentName"),
        ranks = parseRanks(o.get("ranks")?.takeIf { it.isJsonObject }?.asJsonObject),
        pets = (o.arrayOrNull("pets") ?: JsonArray()).mapNotNull { elem ->
            elem.takeIf { it.isJsonObject }?.asJsonObject?.let(::parsePet)
        },
    )

    /** ADR-343：`ranks` 块（无 `my` 或 `star` ⇒ null，不猜）。 */
    private fun parseRanks(o: JsonObject?): CloudBattleRanks? {
        o ?: return null
        val my = parseRankSide(o.get("my")?.takeIf { it.isJsonObject }?.asJsonObject) ?: return null
        return CloudBattleRanks(
            my = my,
            opponent = parseRankSide(o.get("opponent")?.takeIf { it.isJsonObject }?.asJsonObject),
        )
    }

    private fun parseRankSide(o: JsonObject?): CloudBattleRankSide? {
        o ?: return null
        return CloudBattleRankSide(
            uin = o.longOrNull("uin"),
            source = o.stringOrNull("source") ?: return null,
            star = o.longOrNull("star") ?: return null,
            rankName = o.stringOrNull("rankName"),
            starNum = o.intOrNull("starNum"),
            starTotal = o.intOrNull("starTotal"),
            isMaster = o.boolOrFalse("isMaster"),
            beyondTable = o.boolOrFalse("beyondTable"),
            masterScore = o.longOrNull("masterScore"),
            rankOrder = o.longOrNull("rankOrder"),
        )
    }

    private fun parsePet(o: JsonObject): CloudBattlePet = CloudBattlePet(
        side = o.stringOrNull("side") ?: "unknown",
        slot = o.intOrNull("slot"),
        confId = o.longOrNull("confId") ?: 0L,
        formConfId = o.longOrNull("formConfId"),
        isRandom = o.boolOrFalse("isRandom"),
        unitType = o.intOrNull("unitType"),
        petName = o.stringOrNull("petName"),
        formName = o.stringOrNull("formName"),
        primaryType = o.stringOrNull("primaryType"),
        secondaryType = o.stringOrNull("secondaryType"),
        battled = o.boolOrFalse("battled"),
        level = o.intOrNull("level"),
        hp = o.intOrNull("hp"),
        hpMax = o.intOrNull("hpMax"),
    )
}

// ── Gson 安全读取（缺键/脏类型一律 null/false，不猜） ──

private fun JsonObject.stringOrNull(key: String): String? =
    get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isString }
        ?.asString?.takeIf { it.isNotBlank() }

private fun JsonObject.longOrNull(key: String): Long? =
    get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isNumber }
        ?.asLong

private fun JsonObject.intOrNull(key: String): Int? =
    get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isNumber }
        ?.asInt

private fun JsonObject.boolOrFalse(key: String): Boolean =
    get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }
        ?.asBoolean ?: false

private fun JsonObject.arrayOrNull(key: String): JsonArray? =
    get(key)?.takeIf { it.isJsonArray }?.asJsonArray
