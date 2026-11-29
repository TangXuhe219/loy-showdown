package com.loyshowdown.core.data.repository

import android.content.Context
import android.util.Log
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.model.getAsJsonArrayOrNull
import com.loyshowdown.core.data.model.getIntOr
import com.loyshowdown.core.data.model.getStringOrEmpty
import com.loyshowdown.core.common.RandomSlotRecord
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 对局历史仓库 —— 本地存储（SharedPreferences + JSON 数组，对齐 Flutter 本地 battles 表语义）。
 *
 * 实际实现效果（2026-08-21）：
 * - Flutter 端对局历史读本地 DB（battles 表，battleListProvider），非服务端 API
 * - Android 端此前错误调用不存在的服务端 battles/history → 改为本地 SharedPreferences 存储
 * - 存储字段（简化版，对齐 Flutter BattleInfo 核心展示字段）：
 *   id / myTeamName / enemyTeamName / result(win|loss|draw) / matchType / totalTurns / endedAt / turns
 * - turns：逐回合事件文本（List<List<String>>，第 i 个元素 = 第 i+1 回合的事件文本列表，
 *   对齐 Flutter battleTurns 每回合 events 数组的简化文本版；旧数据缺失时默认空列表）
 * - 对局记录量小（个人对局），SharedPreferences 足够；后续量大可迁移 Rust Core 持久化
 *
 * ✅ 符合 L1-013（IO 收敛 Repository）、L2-017（Dispatchers.IO）
 */
/**
 * 单个回合的结构化数据（P1-10，对齐 Flutter battle_turns 表行字段语义）。
 *
 * - [eventsJson]：本回合引擎事件 JSON 数组字符串（Rust events 原样，每元素含 kind/phase
 *   与 payload 字段；详情页据此结构化渲染）。
 * - [action0Json] / [action1Json]：本回合双方实际动作 JSON（玩家 action0，AI/手动 action1；
 *   Rust battle_action_to_json 格式；暂停恢复回合不重复采集）。
 * - [stateSnapshot]：本回合终态 312 维特征 base64（ADR-027，与 Flutter state_snapshot 语义一致）。
 */
data class StructuredTurn(
    val eventsJson: String,
    val action0Json: String? = null,
    val action1Json: String? = null,
    val stateSnapshot: String? = null,
)

@Singleton
class BattleHistoryRepository @Inject constructor(
    @ApplicationContext private val context: Context,
    /** ADR-296：全模式对局记录云端同步（PVP 实战自动跳过；fire-and-forget，不阻断落库）。 */
    private val clientRecordSync: ClientBattleRecordSync,
) {

    /** 本地对局记录（简化版 BattleInfo）。 */
    data class BattleRecord(
        val id: String,
        val myTeamName: String,
        val enemyTeamName: String,
        val result: String,       // win / loss / draw
        /**
         * 本地取值域（2026-08-25 契约统一，上传时经 BattleUploadRepository.toUploadMatchType 归一化）：
         * - local_sim / pvp_ai / manual_record 与上传白名单一致；
         * - floating_assistant（悬浮助手实战）→ 上传映射 assistant_sim；
         * - pvp_room（自建房间）→ 上传映射 pvp_human。
         */
        val matchType: String,    // local_sim / pvp_ai / draft_pve / manual_record / floating_assistant / pvp_room
        val totalTurns: Int,
        val endedAt: String,      // ISO 8601
        /**
         * ADR-293：游戏对局 id（0x132c `battleId`，十进制字符串）。
         *
         * 统一对局记录按它与云端 `pvp_battle_records.battle_id` **精确合并**（防同一局重复展示）；
         * 悬浮助手结算时从 `ProtocolCaptureProbe` 取。旧记录无此字段 → null（读侧仍可从
         * id 前缀 `floating_<battleId>` 解析；**禁止**按时间/对手名近似配对，L1-019）。
         */
        val battleId: String? = null,
        /**
         * 结束原因（P1-5·2026-09-16，契约同名同义对齐 Web/服务端 W35 拆分口径）：
         * lives_depleted / forfeit / disconnect_timeout / disconnect / all_pets_fainted / max_turns；
         * 本地链路由 [.Companion.inferEndReasonFromLog] 从引擎日志推断，在线链路取服务端上报 reason。
         * 旧记录无此字段 → null（展示「未知」，不造近似值）。
         */
        val endReason: String? = null,
        /** 逐回合事件文本（第 i 个元素 = 第 i+1 回合的事件文本列表；对齐 Flutter battleTurns 简化文本版）。 */
        val turns: List<List<String>> = emptyList(),
        /**
         * P1-10：逐回合**结构化**回合数据（对齐 Flutter battle_turns 表：action0/action1 +
         * eventsJson + stateSnapshot 语义；Android 无本地 SQLite，结构化数据随记录存 SharedPreferences）。
         *
         * 第 i 个元素 = 第 i+1 回合；为空列表表示该记录为旧数据（仅文本 turns，
         * 详情页文本回退渲染）。与 [turns] 并存（turns 保留作上传 stats/兼容回退）。
         */
        val structuredTurns: List<StructuredTurn> = emptyList(),
        /**
         * ADR-297：逐**决策点**快照（`decision_snapshot/v1` JSON 原文，一条 = 一个决策点）。
         *
         * 与 [structuredTurns] 的区别：后者记「发生了什么」（结果侧），本字段记「当时有
         * 哪些选择、军师建议什么、我选了什么」（决策侧）。决策侧**赛后不可重建**（合法
         * 动作依赖当回合引擎状态、建议依赖 MCTS 随机性），故必须当场采集。
         *
         * 旧记录无此 key → 空列表（读侧回退，不造近似值，L1-019）。入库前一律经
         * `battleDecisionSnapshotCheckJson` 校验（阻断项不收）。
         */
        val decisionSnapshots: List<String> = emptyList(),
        /**
         * 我方随机精灵槽位识别结果（对局内嵌；2026-08-22 随机精灵支持）。
         *
         * 随机槽位每局由游戏随机抽取，实体+配置（个体/性格/加点/技能）只记录在本对局，
         * 不写回队伍本身（队伍仅保存 slotType=random 结构）。旧数据缺省空列表。
         */
        val myRandomSlots: List<RandomSlotRecord> = emptyList(),
        /**
         * 敌方是否携带随机精灵（技能界面 6 只指示器识别：星星=常规 / 问号=随机）。
         *
         * true 表示敌方含随机精灵 → 本局不计入阵容相关统计数据（服务端聚合排除依据之一）。
         * 旧数据缺省 false。
         */
        val enemyHasRandom: Boolean = false,
        /**
         * ADR-027：我方精灵名列表（stats 上传 my_team_spec_json 喂 pet_usage_stats 用；
         * 也参与 battle_uid 内容哈希）。旧数据缺省空列表。
         */
        val myPetNames: List<String> = emptyList(),
        /**
         * ADR-027：敌方精灵名列表（stats 上传 opponent_team_spec_json 用）。旧数据缺省空列表。
         */
        val enemyPetNames: List<String> = emptyList(),
        // ── P1-13：AI 行为字段（对齐 Flutter battles 表 v58/v68/v69 列）──
        /**
         * 是否 AI 对手（对齐 is_ai_opponent）：true = AI 对战（pvp_ai / 引擎驱动），
         * false = 真人对手（pvp_human / 左右互搏 / 本地模拟）。默认 false。
         */
        val isAiOpponent: Boolean = false,
        /**
         * AI 难度档（对齐 ai_difficulty，仅 isAiOpponent 时有值）：
         * intermediate（Free）/ expert（Standard）/ master（Elite），与上报口径一致。
         */
        val aiDifficulty: String? = null,
        /**
         * AI 对局来源语义（对齐 ai_source，v69/ADR-014 训练口径，仅 isAiOpponent 时有值）：
         * explicit = 用户主动选 AI 对战（turns 不上传不用于训练）；fallback = 66 单打超时回退本地 AI
         * （P1-21 · 2026-09-16：fallback 语义已自 online_battle 回退链透传，见 BattleViewModel.AI_SOURCE_*）。
         */
        val aiSource: String? = null,
        /**
         * 是否助手指导（对齐 assistant_guided，v68/ADR-014 污染防护）：true = 引擎/助手驱动对局
         * （assistant_sim 悬浮助手、manual_record 手动记录天然为 1）；AI 对战用军师建议不置 1（对齐参考端）。
         */
        val assistantGuided: Boolean = false,
        /**
         * 我方 TeamSpec 快照（P1-14 · 2026-09-16，对齐参考端 battles.my_team_snapshot：
         * battle_protocol TeamSpec 3 字段 + PetSpec 23 字段 JSON 字符串，含 IV 折算六维 /
         * 血脉语义 / ballType / 性格 / 技能池）。开局与引擎入参同源构建；null = 旧数据或构建失败。
         */
        val myTeamSnapshotJson: String? = null,
        /** 敌方 TeamSpec 快照（对齐参考端 battles.opponent_team_snapshot；null = 旧数据或构建失败）。 */
        val opponentTeamSnapshotJson: String? = null,
        /**
         * ADR-302 D8：**协议源**随机位（stats spec 顶层 `random_slots` 契约 JSON 原文）。
         * 与视觉 `myRandomSlots`（L1-020 零权级）严格分离；只透传给统计链（PendingUpload），
         * 不落历史 JSON（审计走服务端 raw_json）；null = 无随机位 / 旧壳无 0x1316。
         */
        val myRandomSlotsStatsJson: String? = null,
    ) {
        /**
         * 胜/负/未判定中文标签（ADR-252）。
         *
         * 游戏无平局（用户口径 2026-10-30「本质就是个 0 和游戏」）——`draw` 不是第三种结果，
         * 而是判定失败信号；读侧已折叠为 `unknown`，展示统一「未判定」。
         */
        val resultLabel: String
            get() = when (result) {
                "win" -> "胜利"
                "loss" -> "失败"
                else -> "未判定"
            }

        /** 对局来源中文标签（详情页副标题展示）。 */
        val matchTypeLabel: String
            get() = when (matchType) {
                "floating_assistant" -> "悬浮助手实战"
                "pvp_ai" -> "AI 对战"
                "pvp_human" -> "在线对战"
                "pvp_room" -> "自建房间"
                // ADR-113 选秀反制人机模式（盲选3v3·2命格·ban2）独立打标。
                "draft_pve" -> "选秀挑战"
                // 2026-10-15 并列模式：3v3 选秀真人局（独立 Glicko 评分池，draft_pvp）。
                "draft_pvp" -> "3v3 选秀·真人"
                "manual_record" -> "手动记录"
                else -> "本地模拟"
            }

        /**
         * 结束原因中文标签（详情页副标题展示；枚举值与 Web BattleDetailPage.endReasonLabel /
         * 服务端 W35 判负拆分口径同名同义，未知枚举原样透出不造翻译）。
         */
        val endReasonLabel: String
            get() = when (endReason) {
                "lives_depleted" -> "生命值耗尽"
                "forfeit" -> "投降"
                "disconnect_timeout" -> "掉线超时判负"
                "disconnect" -> "掉线判负"
                "all_pets_fainted" -> "全队阵亡"
                "max_turns" -> "达到最大回合数"
                null -> "未知"
                else -> endReason
            }

        /** 本局是否含随机精灵（我方随机槽位 或 敌方携带随机）→ 不计入阵容统计。 */
        val hasRandom: Boolean get() = myRandomSlots.isNotEmpty() || enemyHasRandom

        companion object {
            /**
             * 结果读侧归一（ADR-252）：只有 win/loss 是**已判定**；历史别名 `draw`、旧拼写
             * `lose`、缺失/脏值一律折叠为 `unknown`（未判定），绝不静默补第三态。
             */
            fun normalizeResult(raw: String): String = when (raw) {
                "win" -> "win"
                "loss", "lose" -> "loss"
                else -> "unknown"
            }

            fun fromJson(json: JsonObject): BattleRecord = BattleRecord(
                id = json.getStringOrEmpty("id"),
                myTeamName = json.getStringOrEmpty("my_team_name").ifBlank { "我方队伍" },
                enemyTeamName = json.getStringOrEmpty("enemy_team_name").ifBlank { "敌方队伍" },
                result = normalizeResult(json.getStringOrEmpty("result")),
                matchType = json.getStringOrEmpty("match_type").ifEmpty { "local_sim" },
                totalTurns = json.getIntOr("total_turns", 0),
                endedAt = json.getStringOrEmpty("ended_at"),
                // ADR-293：游戏对局 id（旧 JSON 无 key → null，向后兼容）
                battleId = json.get("battle_id")?.takeIf { !it.isJsonNull }?.asString,
                // 结束原因（旧 JSON 无 key → null → 展示「未知」，向后兼容）
                endReason = json.get("end_reason")?.takeIf { !it.isJsonNull }?.asString,
                // 兼容旧数据：turns 缺失/非法时默认空列表（详情页做优雅降级）
                turns = json.getAsJsonArrayOrNull("turns")?.mapNotNull { turnElement ->
                    if (turnElement.isJsonArray) {
                        turnElement.asJsonArray.mapNotNull { eventElement ->
                            if (eventElement.isJsonPrimitive && eventElement.asJsonPrimitive.isString) {
                                eventElement.asString
                            } else {
                                null
                            }
                        }
                    } else {
                        null
                    }
                } ?: emptyList(),
                // 随机精灵字段：旧 JSON 无对应 key → 缺省空/False（读取兼容）
                // P0a: RandomSlotRecord 已迁移至 contract 包，fromJson 接受 org.json.JSONObject
                myRandomSlots = json.getAsJsonArrayOrNull("my_random_slots")?.mapNotNull { elem ->
                    if (elem.isJsonObject) {
                        // Gson JsonObject → org.json.JSONObject 桥接
                        val orgJson = org.json.JSONObject(elem.asJsonObject.toString())
                        RandomSlotRecord.fromJson(orgJson)
                    } else null
                } ?: emptyList(),
                // Gson JsonObject 无 optBoolean：安全读取布尔（旧 JSON 无 key → false）
                enemyHasRandom = json.get("enemy_has_random")
                    ?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }
                    ?.asBoolean ?: false,
                // ADR-027：精灵名列表（旧 JSON 无 key → 空列表）
                myPetNames = json.getAsJsonArrayOrNull("my_pet_names")
                    ?.mapNotNull { if (it.isJsonPrimitive && it.asJsonPrimitive.isString) it.asString else null }
                    ?: emptyList(),
                enemyPetNames = json.getAsJsonArrayOrNull("enemy_pet_names")
                    ?.mapNotNull { if (it.isJsonPrimitive && it.asJsonPrimitive.isString) it.asString else null }
                    ?: emptyList(),
                // P1-10：结构化逐回合数据（旧 JSON 无 key → 空列表 → 详情文本回退）
                structuredTurns = json.getAsJsonArrayOrNull("structured_turns")?.mapNotNull { elem ->
                    if (elem.isJsonObject) structuredTurnFromJson(elem.asJsonObject) else null
                } ?: emptyList(),
                // ADR-297：决策侧快照（旧 JSON 无 key → 空列表，不造近似值）
                decisionSnapshots = json.getAsJsonArrayOrNull("decision_snapshots")?.mapNotNull { elem ->
                    if (elem.isJsonPrimitive && elem.asJsonPrimitive.isString) elem.asString else null
                } ?: emptyList(),
                // P1-13：AI 行为字段（旧 JSON 无 key → 缺省 false/null，向后兼容）
                isAiOpponent = json.get("is_ai_opponent")
                    ?.takeIf { it.isJsonPrimitive && (it.asJsonPrimitive.isBoolean || it.asJsonPrimitive.isNumber) }
                    ?.let { if (it.asJsonPrimitive.isBoolean) it.asBoolean else it.asInt != 0 } ?: false,
                aiDifficulty = json.get("ai_difficulty")?.takeIf { !it.isJsonNull }?.asString,
                aiSource = json.get("ai_source")?.takeIf { !it.isJsonNull }?.asString,
                assistantGuided = json.get("assistant_guided")
                    ?.takeIf { it.isJsonPrimitive && (it.asJsonPrimitive.isBoolean || it.asJsonPrimitive.isNumber) }
                    ?.let { if (it.asJsonPrimitive.isBoolean) it.asBoolean else it.asInt != 0 } ?: false,
                // P1-14：TeamSpec 快照（旧 JSON 无 key → null，向后兼容）
                myTeamSnapshotJson = json.get("my_team_snapshot")?.takeIf { !it.isJsonNull }?.asString,
                opponentTeamSnapshotJson = json.get("opponent_team_snapshot")?.takeIf { !it.isJsonNull }?.asString,
            )

            /** Gson JsonObject → StructuredTurn（字段缺省容错）。 */
            private fun structuredTurnFromJson(o: JsonObject): StructuredTurn = StructuredTurn(
                eventsJson = o.getStringOrEmpty("events_json"),
                action0Json = o.get("action0_json")?.takeIf { !it.isJsonNull }?.asString,
                action1Json = o.get("action1_json")?.takeIf { !it.isJsonNull }?.asString,
                stateSnapshot = o.get("state_snapshot")?.takeIf { !it.isJsonNull }?.asString,
            )
        }
    }

    /**
     * 我方随机精灵槽位识别记录（对局内嵌）。
     *
     * 字段语义对齐队伍槽位/阵容码：
     * - [ivHp]~[ivSpeed]：个体值（引擎存储值 0-60，玩家视角 7-10 ×6 换算）
     * - [evAttributes]：加点属性类型（0-5 对应 hp/attack/magicAttack/defense/magicDefense/speed，
     *   最多 3 个，对齐阵容码 DecodedPetInfo.ivAttributes）
     * - [skills]：识别到的技能名（OCR 原始文本）
     *
     * 类型已迁移至 [com.loyshowdown.feature.battleui.contract.RandomSlotRecord]，
     * 此处为兼容别名（P0a 预拆边界收口，2026-08-26）。
     */
    // 注：RandomSlotRecord 已迁移至 feature:battle-ui contract 包，此处不再嵌套定义。
    // BattleRecord.myRandomSlots 字段类型已切换为 contract.RandomSlotRecord，
    // 但因 Kotlin data class 可互操作，序列化/反序列化逻辑不受影响。

    companion object {
        private const val PREFS_NAME = "battle_history"
        private const val KEY_RECORDS = "records_json"

        // P0-6 对手建模 ExperienceDB 原始记录本地存储（独立 key，与对局历史分开）：
        // 对齐 Flutter experience_records 表语义（原始记录逐条 + 数量上限 + 加载上限）。
        private const val KEY_EXPERIENCE_RECORDS = "experience_records_json"

        /** 本地行为记录总量上限（对齐 Flutter ExperienceDbStore.defaultMaxPerTier=5000）。 */
        private const val MAX_EXPERIENCE_RECORDS = 5000

        /** 单局开局加载上限（对齐 Flutter loadRecords(limit=1000)，内存友好）。 */
        private const val EXPERIENCE_LOAD_LIMIT = 1000

        /**
         * 从本地引擎战斗日志推断结束原因（本地链路 pvp_ai / local_sim 无服务端判负上报）。
         *
         * 启发式与 Web `battleRecordStore.inferEndReason` 同关键词同默认值（同名同义契约），
         * 关键词对应 Rust 引擎日志：battle_engine「超过最大回合数」/ faint_handler
         * 「无可替换精灵，判负」「生命格归 0，判负」。
         *
         * L1-019 临时债登记：本推断依赖日志文案关键词，属近似口径 —— 引擎文案变更时
         * 会退化为默认 lives_depleted；收敛路径 = FFI state_to_json 输出权威 end_reason
         * 字段后整体替换（下游影响：本地对局记录的结束原因展示与 stats 上传）。
         */
        fun inferEndReasonFromLog(log: List<String>): String {
            val joined = log.joinToString(" ")
            return when {
                joined.contains("超过最大回合数") -> "max_turns"
                joined.contains("无可替换精灵，判负") -> "all_pets_fainted"
                else -> "lives_depleted"
            }
        }
    }

    private val prefs by lazy {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    /** 保存一条对局记录（插入头部，最新在前）。 */
    suspend fun save(record: BattleRecord) = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[BattleHistoryRepository.save] id=${record.id}, result=${record.result}")
        val current = loadRecords()
        val updated = (listOf(record) + current).take(100) // 上限 100 条，防止无限增长
        prefs.edit().putString(KEY_RECORDS, updated.map { it.toJson() }.toString()).apply()
        // ADR-296：本机落盘成功后 best-effort 同步云端（PVP 实战/未登录自动跳过；
        // 失败进持久化队列）。同步绝不阻断/回滚本地记录。
        runCatching { clientRecordSync.enqueue(record) }
            .onFailure { Log.w("LoyShowdown", "[BattleHistoryRepository] 记录同步入队失败: ${it.message}") }
    }

    /** 加载全部对局记录（按时间倒序）。 */
    suspend fun loadAll(): List<BattleRecord> = withContext(Dispatchers.IO) {
        loadRecords()
    }

    /**
     * 玩家对 AI 的最近 [limit] 场对局胜率统计（P0-5 难度自适应数据源，
     * 对齐 Flutter `recentAiBattleWinStats`）。
     *
     * 口径：matchType = pvp_ai（AI 对战链路落库）的记录按插入序取最近 [limit] 场
     * （loadRecords 已最新在前），统计 result == "win" 的场数。
     * 返回 (totalGames, wins)；无对局时均为 0（调用方保持设备基准档位）。
     */
    suspend fun recentPvpAiWinStats(limit: Int = 10): Pair<Int, Int> = withContext(Dispatchers.IO) {
        val rows = loadRecords()
            .filter { it.matchType == "pvp_ai" }
            .take(limit)
        val wins = rows.count { it.result == "win" }
        rows.size to wins
    }

    /** 按 id 加载单条对局记录（详情页用；未找到返回 null）。 */
    suspend fun loadById(id: String): BattleRecord? = withContext(Dispatchers.IO) {
        loadRecords().firstOrNull { it.id == id }
    }

    // ── P0-6 对手建模 ExperienceDB 原始记录持久化 ──
    //
    // 契约 = FFI 层 load_experience_records / export_experience_records 的 JSON 格式：
    // `[{context_key, action_key, timestamp}, ...]`（Rust serde OpponentActionRecord，
    // 对齐 Flutter experience_records 表行 + battle_ai.OpponentActionRecord）。
    // 本仓库只做「不透明 JSON 追加/截取」，不解析结构 —— 结构契约归 Rust 引擎持有。

    /**
     * 读取最近 [limit] 条行为记录（JSON 数组字符串；无记录返回 "[]"）。
     *
     * P1-16（BC-2）：[accountId] 非空时按账号分组过滤（记录级 `account_id` 戳），
     * 旧数据（无戳）一并纳入（向后兼容）。参考端按段位候选加载（rankTier）；Android
     * 账号模型无段位字段 → 先账号隔离，段位分组登记债（收敛条件 = 账号段位字段落地）。
     */
    suspend fun loadExperienceRecords(
        limit: Int = EXPERIENCE_LOAD_LIMIT,
        accountId: String? = null,
    ): String =
        withContext(Dispatchers.IO) {
            val raw = prefs.getString(KEY_EXPERIENCE_RECORDS, null) ?: return@withContext "[]"
            try {
                val arr = JsonParser.parseString(raw).asJsonArray
                // 数组按落库顺序（旧→新）；FFI 重建频率表与顺序无关，取最新 limit 条对齐 Flutter。
                val filtered = if (accountId.isNullOrBlank()) {
                    (0 until arr.size()).map { arr[it] }
                } else {
                    (0 until arr.size()).map { arr[it] }.filter { elem ->
                        val rec = elem.takeIf { it.isJsonObject }?.asJsonObject
                        val recAccount = rec?.get("account_id")?.takeIf { !it.isJsonNull }?.asString
                        recAccount == null || recAccount == accountId
                    }
                }
                val start = (filtered.size - limit).coerceAtLeast(0)
                val sub = JsonArray()
                for (i in start until filtered.size) sub.add(filtered[i])
                sub.toString()
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[BattleHistoryRepository] experience 读取失败: $e")
                "[]"
            }
        }

    /**
     * 读取全量行为记录（P1-16：全局先验聚合源，对齐参考端 GlobalExperienceAggregator
     * 读全表语义；上限即 [MAX_EXPERIENCE_RECORDS] 总量闸）。无记录返回 "[]"。
     */
    suspend fun loadAllExperienceRecords(): String = withContext(Dispatchers.IO) {
        prefs.getString(KEY_EXPERIENCE_RECORDS, null) ?: "[]"
    }

    /**
     * 追加本局新导出的行为记录（对局结束时调用一次，Rust take_records 消费语义保证不重复）。
     *
     * [recordsJson]：FFI `export_experience_records` 返回值（空串/空数组忽略）。
     * [accountId]：P1-16 账号分组戳（逐记录写 `account_id`；Rust serde 反序列化忽略
     * 未知字段，加载链路无损）。旧数据无戳 = 账号无关，所有账号可见。
     * 总量保留最新 [MAX_EXPERIENCE_RECORDS] 条（对齐 Flutter cleanup maxPerTier），防本地膨胀。
     * 失败静默：不影响对局结束流程（下一局重新积累，对齐 Flutter 落库失败静默）。
     */
    suspend fun appendExperienceRecords(recordsJson: String, accountId: String? = null) = withContext(Dispatchers.IO) {
        if (recordsJson.isBlank()) return@withContext
        try {
            val incoming = JsonParser.parseString(recordsJson).asJsonArray
            if (incoming.isEmpty) return@withContext
            // 账号分组戳（不透明 JSON 追加之外的唯一加工；结构契约仍归 Rust 引擎持有）
            if (!accountId.isNullOrBlank()) {
                for (i in 0 until incoming.size()) {
                    incoming[i].takeIf { it.isJsonObject }?.asJsonObject?.addProperty("account_id", accountId)
                }
            }
            val current = try {
                JsonParser.parseString(prefs.getString(KEY_EXPERIENCE_RECORDS, null) ?: "[]").asJsonArray
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[BattleHistoryRepository] experience 旧数据解析失败，重建: $e")
                JsonArray()
            }
            val merged = JsonArray()
            for (i in 0 until current.size()) merged.add(current.get(i))
            for (i in 0 until incoming.size()) merged.add(incoming.get(i))
            while (merged.size() > MAX_EXPERIENCE_RECORDS) merged.remove(0)
            prefs.edit().putString(KEY_EXPERIENCE_RECORDS, merged.toString()).apply()
            Log.d("LoyShowdown", "[BattleHistoryRepository] 追加行为记录: +${incoming.size()}, 现有=${merged.size()}")
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[BattleHistoryRepository] experience 追加失败（静默）: $e")
        }
    }

    /** 清空对局历史。 */
    suspend fun clear() = withContext(Dispatchers.IO) {
        prefs.edit().remove(KEY_RECORDS).apply()
    }

    private fun loadRecords(): List<BattleRecord> {
        val raw = prefs.getString(KEY_RECORDS, null) ?: return emptyList()
        return try {
            val array: JsonArray = JsonParser.parseString(raw).asJsonArray
            array.mapNotNull { element ->
                if (element.isJsonObject) BattleRecord.fromJson(element.asJsonObject) else null
            }
        } catch (e: Exception) {
            Log.e("LoyShowdown", "[BattleHistoryRepository] 解析失败: $e")
            emptyList()
        }
    }

    private fun BattleRecord.toJson(): JsonObject = JsonObject().apply {
        addProperty("id", id)
        addProperty("my_team_name", myTeamName)
        addProperty("enemy_team_name", enemyTeamName)
        addProperty("result", result)
        addProperty("match_type", matchType)
        addProperty("total_turns", totalTurns)
        addProperty("ended_at", endedAt)
        // ADR-293：游戏对局 id（仅在有值时写入，保持旧记录 JSON 兼容）
        battleId?.let { addProperty("battle_id", it) }
        // 结束原因（仅在有值时写入，保持旧记录 JSON 兼容）
        endReason?.let { addProperty("end_reason", it) }
        val turnsArr = JsonArray()
        for (turn in turns) {
            val turnArr = JsonArray()
            for (event in turn) turnArr.add(event)
            turnsArr.add(turnArr)
        }
        add("turns", turnsArr)
        // 随机精灵字段（2026-08-22；仅在有值时写入，保持旧记录 JSON 兼容）
        if (myRandomSlots.isNotEmpty()) {
            val slotsArr = JsonArray()
            for (slot in myRandomSlots) {
                slotsArr.add(randomSlotRecordToGson(slot))
            }
            add("my_random_slots", slotsArr)
        }
        if (enemyHasRandom) {
            addProperty("enemy_has_random", true)
        }
        // ADR-027：精灵名列表（仅在有值时写入，保持旧记录 JSON 兼容）
        if (myPetNames.isNotEmpty()) {
            val myArr = JsonArray()
            for (name in myPetNames) myArr.add(name)
            add("my_pet_names", myArr)
        }
        if (enemyPetNames.isNotEmpty()) {
            val enemyArr = JsonArray()
            for (name in enemyPetNames) enemyArr.add(name)
            add("enemy_pet_names", enemyArr)
        }
        // P1-10：结构化逐回合数据（仅在有值时写入，保持旧记录 JSON 兼容）
        if (structuredTurns.isNotEmpty()) {
            val stArr = JsonArray()
            for (st in structuredTurns) {
                val o = JsonObject().apply {
                    addProperty("events_json", st.eventsJson)
                    st.action0Json?.let { addProperty("action0_json", it) }
                    st.action1Json?.let { addProperty("action1_json", it) }
                    st.stateSnapshot?.let { addProperty("state_snapshot", it) }
                }
                stArr.add(o)
            }
            add("structured_turns", stArr)
        }
        // ADR-297：决策侧快照（仅在有值时写入，保持旧记录 JSON 兼容）
        if (decisionSnapshots.isNotEmpty()) {
            val dArr = JsonArray()
            for (snapshot in decisionSnapshots) dArr.add(snapshot)
            add("decision_snapshots", dArr)
        }
        // P1-13：AI 行为字段（仅在非默认值写入，保持旧记录 JSON 兼容）
        if (isAiOpponent) addProperty("is_ai_opponent", 1)
        aiDifficulty?.let { addProperty("ai_difficulty", it) }
        aiSource?.let { addProperty("ai_source", it) }
        if (assistantGuided) addProperty("assistant_guided", 1)
        // P1-14：TeamSpec 快照（仅在有值时写入，保持旧记录 JSON 兼容）
        myTeamSnapshotJson?.let { addProperty("my_team_snapshot", it) }
        opponentTeamSnapshotJson?.let { addProperty("opponent_team_snapshot", it) }
    }

    /**
     * RandomSlotRecord 序列化（P0a: 类型已迁移至 contract 包）。
     * contract.toJson() 返回 org.json.JSONObject，转为 Gson JsonObject 供 BattleHistoryRepository 使用。
     *
     * 使用独立函数而非扩展函数，避免与 contract.toJson() 成员函数命名冲突
     * （Kotlin 成员函数优先于扩展函数，会导致递归调用）。
     */
    private fun randomSlotRecordToGson(slot: RandomSlotRecord): JsonObject {
        val orgJson = slot.toJson() // 调用 contract 成员函数 → org.json.JSONObject
        return JsonParser.parseString(orgJson.toString()).asJsonObject
    }
}
