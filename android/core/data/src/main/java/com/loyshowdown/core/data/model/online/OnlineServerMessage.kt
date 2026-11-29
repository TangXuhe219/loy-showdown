package com.loyshowdown.core.data.model.online

import org.json.JSONArray
import org.json.JSONObject

/**
 * 联机对战出站消息（服务端 → 客户端）模型与解析器。
 *
 * 对齐 Rust `battle-protocol` 的 `ServerMessage`（M0 冻结契约，
 * 依据《Android_联机客户端链路对齐检查表_20260824.md》§1.2）。
 *
 * 解析约定：
 * - 顶层 `type` 字符串分发（snake_case，如 `evt_battle_start`）；
 * - 未知 type 解析为 [Unknown]（契约可扩展，禁止 crash）；
 * - 可选字段（`?`）缺省容忍（`optXxx` 系列，不抛异常）。
 *
 * ✅ 符合 L1-001~003（纯模型，无 UI/IO 依赖）
 */
sealed class OnlineServerMessage {

    data class EvtRoomCreated(
        val roomId: String,
        val playerId: String,
    ) : OnlineServerMessage()

    data class EvtRoomJoined(
        val roomId: String,
        val playerId: String,
    ) : OnlineServerMessage()

    data class EvtOpponentJoined(
        val opponentName: String,
        val enemyTeam: List<PetPreview>,
        val opponentAvatarUrl: String?,
    ) : OnlineServerMessage()

    object EvtOpponentConfirmed : OnlineServerMessage()

    data class EvtBattleStart(
        val state: OnlineBattleState,
        /** ADR-027：开局基线 312 维特征（[side0, side1]，base64 f64 LE；旧服务端无 → null）。 */
        val stateFeatures: List<String?>? = null,
    ) : OnlineServerMessage()

    data class EvtAwaitAction(
        val turn: Int,
        val legalSkillChoices: List<LegalSkillChoice>,
    ) : OnlineServerMessage()

    data class EvtAwaitSwitch(
        val turn: Int,
        val alivePetIds: List<String>,
        val source: String,
    ) : OnlineServerMessage()

    data class EvtAwaitEvolutionDirection(
        val turn: Int,
        val petId: String,
        val petName: String,
        val leaderFormNames: List<String>,
        val leaderFormTokenIcons: List<String>?,
    ) : OnlineServerMessage()

    data class EvtTurnResult(
        val turn: Int,
        val events: List<OnlineBattleEvent>,
        val state: OnlineBattleState,
        val stateFeatures: List<String?>?,
    ) : OnlineServerMessage()

    data class EvtBattleEnd(
        val winnerId: String,
        val reason: String,
        val state: OnlineBattleState?,
    ) : OnlineServerMessage()

    data class EvtError(
        val code: String,
        val message: String,
    ) : OnlineServerMessage()

    data class EvtReconnect(
        val state: OnlineBattleState,
        val awaitedTurn: Int,
        val legalSkillChoices: List<LegalSkillChoice>,
        val pendingYourAction: Boolean,
    ) : OnlineServerMessage()

    data class EvtOpponentDisconnected(
        val remainingSeconds: Int,
    ) : OnlineServerMessage()

    object EvtOpponentReconnected : OnlineServerMessage()

    data class EvtPong(
        val timestamp: Int?,
    ) : OnlineServerMessage()

    /** 神秘人挑战广播（M3；经在场 WS 连接接收）。 */
    data class EvtMatchChallenge(
        val challengeId: String,
        val expiresInSeconds: Int,
        val packFamilyId: String,
    ) : OnlineServerMessage()

    /** 聊天新消息推送（C6；经在场 WS 连接接收，对齐 ServerMessage.EvtNewMessage）。 */
    data class EvtNewMessage(
        val conversationId: String,
        val messageId: String,
        val senderId: String,
        val senderName: String,
        val content: String,
        val createdAt: String,
    ) : OnlineServerMessage()

    /** 新通知推送（C6；经在场 WS 连接接收，含未读计数，对齐 ServerMessage.EvtNotification）。 */
    data class EvtNotification(
        val notificationId: String,
        val type: String,
        val sourceTitle: String,
        val contentPreview: String,
        val unreadCount: Int,
    ) : OnlineServerMessage()

    /** 未识别的 type（契约扩展/聊天通知等），保留原始 JSON 供上层容错。 */
    data class Unknown(
        val type: String,
        val raw: JSONObject,
    ) : OnlineServerMessage()

    companion object {
        /**
         * 按顶层 `type` 分发解析。未知 type 返回 [Unknown] 而非抛异常。
         *
         * @throws IllegalArgumentException 仅当 `type` 字段缺失或非法 JSON 输入
         */
        fun fromJson(json: JSONObject): OnlineServerMessage {
            val type = json.optString("type")
            return when (type) {
                "evt_room_created" -> EvtRoomCreated(
                    roomId = json.optString("room_id"),
                    playerId = json.optString("player_id"),
                )
                "evt_room_joined" -> EvtRoomJoined(
                    roomId = json.optString("room_id"),
                    playerId = json.optString("player_id"),
                )
                "evt_opponent_joined" -> EvtOpponentJoined(
                    opponentName = json.optString("opponent_name"),
                    enemyTeam = json.optJSONArray("enemy_team")?.let { parsePetPreviews(it) } ?: emptyList(),
                    opponentAvatarUrl = json.optStringOrNull("opponent_avatar_url"),
                )
                "evt_opponent_confirmed" -> EvtOpponentConfirmed
                "evt_battle_start" -> EvtBattleStart(
                    state = parseBattleState(json.getJSONObject("state")),
                    stateFeatures = json.optJSONArray("state_features")?.let { parseOptionalStringArray(it) },
                )
                "evt_await_action" -> EvtAwaitAction(
                    turn = json.optInt("turn"),
                    legalSkillChoices = json.optJSONArray("legal_skill_choices")
                        ?.let { parseLegalSkillChoices(it) } ?: emptyList(),
                )
                "evt_await_switch" -> EvtAwaitSwitch(
                    turn = json.optInt("turn"),
                    alivePetIds = json.optJSONArray("alive_pet_ids")?.let { parseStringArray(it) } ?: emptyList(),
                    source = json.optString("source"),
                )
                "evt_await_evolution_direction" -> EvtAwaitEvolutionDirection(
                    turn = json.optInt("turn"),
                    petId = json.optString("pet_id"),
                    petName = json.optString("pet_name"),
                    leaderFormNames = json.optJSONArray("leader_form_names")?.let { parseStringArray(it) } ?: emptyList(),
                    leaderFormTokenIcons = json.optJSONArray("leader_form_token_icons")?.let { parseStringArray(it) },
                )
                "evt_turn_result" -> EvtTurnResult(
                    turn = json.optInt("turn"),
                    events = json.optJSONArray("events")?.let { parseEvents(it) } ?: emptyList(),
                    state = parseBattleState(json.getJSONObject("state")),
                    stateFeatures = json.optJSONArray("state_features")?.let { parseOptionalStringArray(it) },
                )
                "evt_battle_end" -> EvtBattleEnd(
                    winnerId = json.optString("winner_id"),
                    reason = json.optString("reason"),
                    // state 可空（引擎初始化失败降级路径，服务端不发 state）。
                    state = json.optJSONObject("state")?.let { parseBattleState(it) },
                )
                "evt_error" -> EvtError(
                    code = json.optString("code"),
                    message = json.optString("message"),
                )
                "evt_reconnect" -> EvtReconnect(
                    state = parseBattleState(json.getJSONObject("state")),
                    awaitedTurn = json.optInt("awaited_turn"),
                    legalSkillChoices = json.optJSONArray("legal_skill_choices")
                        ?.let { parseLegalSkillChoices(it) } ?: emptyList(),
                    pendingYourAction = json.optBoolean("pending_your_action"),
                )
                "evt_opponent_disconnected" -> EvtOpponentDisconnected(
                    remainingSeconds = json.optInt("remaining_seconds"),
                )
                "evt_opponent_reconnected" -> EvtOpponentReconnected
                "evt_pong" -> EvtPong(timestamp = if (json.has("timestamp") && !json.isNull("timestamp")) json.optInt("timestamp") else null)
                "evt_match_challenge" -> EvtMatchChallenge(
                    challengeId = json.optString("challenge_id"),
                    expiresInSeconds = json.optInt("expires_in_seconds"),
                    packFamilyId = json.optString("pack_family_id"),
                )
                "evt_new_message" -> EvtNewMessage(
                    conversationId = json.optString("conversation_id"),
                    messageId = json.optString("message_id"),
                    senderId = json.optString("sender_id"),
                    senderName = json.optString("sender_name"),
                    content = json.optString("content"),
                    createdAt = json.optString("created_at"),
                )
                "evt_notification" -> EvtNotification(
                    notificationId = json.optString("notification_id"),
                    type = json.optString("ntype"),
                    sourceTitle = json.optString("source_title"),
                    contentPreview = json.optString("content_preview"),
                    unreadCount = json.optInt("unread_count"),
                )
                else -> Unknown(type = type, raw = json)
            }
        }

        private fun parsePetPreviews(arr: JSONArray): List<PetPreview> =
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                PetPreview(
                    name = o.optString("name"),
                    formName = o.optStringOrNull("form_name"),
                    type1 = o.optString("type1"),
                    type2 = o.optStringOrNull("type2"),
                )
            }

        private fun parseLegalSkillChoices(arr: JSONArray): List<LegalSkillChoice> =
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                LegalSkillChoice(
                    skillId = o.optString("skill_id"),
                    choices = o.optJSONArray("choices")?.let { parseStringArray(it) } ?: emptyList(),
                    lightDescription = o.optStringOrNull("light_description"),
                    darkDescription = o.optStringOrNull("dark_description"),
                )
            }

        private fun parseEvents(arr: JSONArray): List<OnlineBattleEvent> =
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                OnlineBattleEvent(
                    kind = o.optString("kind"),
                    payload = o.optJSONObject("payload") ?: JSONObject(),
                    phase = o.optStringOrNull("phase"),
                )
            }

        private fun parseBattleState(o: JSONObject): OnlineBattleState = OnlineBattleState(
            roomId = o.optString("room_id"),
            turn = o.optInt("turn"),
            phase = o.optString("phase"),
            sides = o.optJSONArray("sides")?.let { parseSides(it) } ?: emptyList(),
            weather = o.optString("weather"),
            weatherTurns = o.optInt("weather_turns"),
            winnerId = o.optStringOrNull("winner_id"),
            endReason = o.optStringOrNull("end_reason"),
            lastSkillFirstIdx = if (o.has("last_skill_first_idx") && !o.isNull("last_skill_first_idx")) o.optInt("last_skill_first_idx") else null,
            lastTurnHadPriority = o.optBoolean("last_turn_had_priority"),
            lastTurnSpeedDuelPetIds = o.optJSONArray("last_turn_speed_duel_pet_ids")?.let { parseStringArray(it) },
            lastTurnSpeedDuelSpeeds = o.optJSONArray("last_turn_speed_duel_speeds")?.let { arr ->
                (0 until arr.length()).map { arr.optInt(it) }
            },
        )

        private fun parseSides(arr: JSONArray): List<OnlineSideRuntime> =
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                OnlineSideRuntime(
                    playerId = o.optString("player_id"),
                    playerName = o.optString("player_name"),
                    pets = o.optJSONArray("pets")?.let { parsePets(it) } ?: emptyList(),
                    currentPetId = o.optString("current_pet_id"),
                    lives = o.optInt("lives"),
                    resonanceUsesLeft = o.optInt("resonance_uses_left"),
                    resonanceCooldown = o.optInt("resonance_cooldown"),
                    posMark = o.optJSONObject("pos_mark")?.let { it.toString() },
                    negMark = o.optJSONObject("neg_mark")?.let { it.toString() },
                    devotions = o.optJSONObject("devotions")?.let { d ->
                        d.keys().asSequence().associateWith { d.optInt(it) }
                    } ?: emptyMap(),
                )
            }

        private fun parsePets(arr: JSONArray): List<OnlinePetRuntime> =
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                OnlinePetRuntime(
                    id = o.optString("id"),
                    name = o.optString("name"),
                    level = o.optInt("level"),
                    maxHp = o.optInt("max_hp"),
                    hp = o.optInt("hp"),
                    energy = o.optInt("energy"),
                    energyCap = o.optInt("energy_cap"),
                    attack = o.optInt("attack"),
                    magicAttack = o.optInt("magic_attack"),
                    defense = o.optInt("defense"),
                    magicDefense = o.optInt("magic_defense"),
                    speed = o.optInt("speed"),
                    types = o.optJSONArray("types")?.let { parseStringArray(it) } ?: emptyList(),
                    skills = o.optJSONArray("skills")?.let { parseSkills(it) } ?: emptyList(),
                    statBuffs = o.optJSONArray("stat_buffs")?.let { parseStatBuffs(it) } ?: emptyList(),
                    traitBuffs = o.optJSONObject("trait_buffs")?.let { tb ->
                        buildMap { tb.keys().forEach { k -> put(k, tb.optInt(k)) } }
                    } ?: emptyMap(),
                    traitBuffLabels = o.optJSONObject("trait_buff_labels")?.let { tl ->
                        buildMap { tl.keys().forEach { k -> put(k, tl.optString(k)) } }
                    } ?: emptyMap(),
                    statusEffects = o.optJSONArray("status_effects")?.let { parseStatusEffects(it) } ?: emptyList(),
                    isLeaderTransformed = o.optBoolean("is_leader_transformed"),
                    fainted = o.optBoolean("fainted"),
                    formName = o.optStringOrNull("form_name"),
                )
            }

        private fun parseSkills(arr: JSONArray): List<OnlineSkillRuntime> =
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                OnlineSkillRuntime(
                    id = o.optString("id"),
                    name = o.optString("name"),
                    power = o.optInt("power"),
                    type = o.optString("type"),
                    category = o.optString("category"),
                    cost = o.optInt("cost"),
                    effectiveCost = if (o.has("effective_cost") && !o.isNull("effective_cost")) o.optInt("effective_cost") else null,
                    displayPower = if (o.has("display_power") && !o.isNull("display_power")) o.optInt("display_power") else null,
                    typeEffectiveness = if (o.has("type_effectiveness") && !o.isNull("type_effectiveness")) o.optDouble("type_effectiveness") else null,
                    devotionAffected = o.optBoolean("devotion_affected"),
                    usable = if (o.has("usable")) o.optBoolean("usable") else true,
                    morphFrom = if (o.has("morph_from") && !o.isNull("morph_from")) {
                        o.optString("morph_from").takeIf { it.isNotBlank() }
                    } else {
                        null
                    },
                )
            }

        private fun parseStatBuffs(arr: JSONArray): List<OnlineStatBuff> =
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                OnlineStatBuff(
                    label = o.optString("label"),
                    stacks = o.optInt("stacks"),
                    kind = o.optString("kind"),
                    display = o.optString("display").takeIf { it.isNotEmpty() },
                )
            }

        private fun parseStatusEffects(arr: JSONArray): List<OnlineStatusEffect> =
            (0 until arr.length()).mapNotNull { i ->
                val o = arr.optJSONObject(i) ?: return@mapNotNull null
                OnlineStatusEffect(
                    statusType = o.optString("status_type"),
                    stacks = o.optInt("stacks"),
                )
            }

        private fun parseStringArray(arr: JSONArray): List<String> =
            (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { s -> s.isNotBlank() || !arr.isNull(it) } }

        private fun parseOptionalStringArray(arr: JSONArray): List<String?> =
            (0 until arr.length()).map { if (arr.isNull(it)) null else arr.optString(it) }

        private fun JSONObject.optStringOrNull(key: String): String? =
            if (has(key) && !isNull(key)) optString(key) else null
    }
}

/** 对手精灵预览（evt_opponent_joined.enemy_team；仅预览字段，防作弊不含技能数值）。 */
data class PetPreview(
    val name: String,
    val formName: String?,
    val type1: String,
    val type2: String?,
)

/** 选择技能明/暗分支描述（E8 选择系统）。 */
data class LegalSkillChoice(
    val skillId: String,
    val choices: List<String>,
    val lightDescription: String?,
    val darkDescription: String?,
)

/** 战斗全量状态（服务端权威镜像，客户端只渲染不推演）。 */
data class OnlineBattleState(
    val roomId: String,
    val turn: Int,
    /** waiting_actions / resolving / ended。 */
    val phase: String,
    val sides: List<OnlineSideRuntime>,
    /** none / snow / sandstorm / rain / thunder。 */
    val weather: String,
    val weatherTurns: Int,
    val winnerId: String?,
    val endReason: String?,
    val lastSkillFirstIdx: Int?,
    val lastTurnHadPriority: Boolean,
    val lastTurnSpeedDuelPetIds: List<String>?,
    val lastTurnSpeedDuelSpeeds: List<Int>?,
)

/** 单方运行时。 */
data class OnlineSideRuntime(
    val playerId: String,
    val playerName: String,
    val pets: List<OnlinePetRuntime>,
    val currentPetId: String,
    val lives: Int,
    val resonanceUsesLeft: Int,
    val resonanceCooldown: Int,
    /** 队伍印记（原始 JSON 字符串，UI 层按需解析）。 */
    val posMark: String?,
    val negMark: String?,
    val devotions: Map<String, Int>,
)

/** 战场精灵运行时。 */
data class OnlinePetRuntime(
    val id: String,
    val name: String,
    val level: Int,
    val maxHp: Int,
    val hp: Int,
    val energy: Int,
    val energyCap: Int,
    val attack: Int,
    val magicAttack: Int,
    val defense: Int,
    val magicDefense: Int,
    val speed: Int,
    val types: List<String>,
    val skills: List<OnlineSkillRuntime>,
    val statBuffs: List<OnlineStatBuff>,
    /** 特性增益（特性名 → 层数；2026-09-21 补，DBT-ENGINE-005 ③a；旧服务端缺省空 map）。 */
    val traitBuffs: Map<String, Int> = emptyMap(),
    /** 特性增益展示文本（特性名 → 「物攻+100%」；缺省空 map → UI 回退「名称×层数」）。 */
    val traitBuffLabels: Map<String, String> = emptyMap(),
    val statusEffects: List<OnlineStatusEffect>,
    val isLeaderTransformed: Boolean,
    val fainted: Boolean,
    val formName: String?,
)

/** 技能运行时。 */
data class OnlineSkillRuntime(
    val id: String,
    val name: String,
    val power: Int,
    val type: String,
    val category: String,
    val cost: Int,
    val effectiveCost: Int?,
    val displayPower: Int?,
    val typeEffectiveness: Double?,
    val devotionAffected: Boolean,
    val usable: Boolean,
    /** 本回合槽位变形来源（复写/取念/借用；ADR-294 AD-5；旧服务端缺省 null）。 */
    val morphFrom: String? = null,
)

/** 增益减益（label/stacks/kind 与本地 BattleViewModel.StatBuffUi 对齐）。 */
data class OnlineStatBuff(
    val label: String,
    val stacks: Int,
    val kind: String,
    /**
     * 展示文本（「物攻+100%」等规范写法，2026-09-21 新增；协议 `StatBuffSpec.display`）。
     * 引擎换算，客户端禁止自行换算（L1-018）。旧服务端缺省 null → 回退「label + stacks」。
     */
    val display: String? = null,
)

/** 状态效果。 */
data class OnlineStatusEffect(
    val statusType: String,
    val stacks: Int,
)

/** 结构化战斗事件（17 种 kind，payload 为原始 JSON 由 UI 层格式化）。 */
data class OnlineBattleEvent(
    val kind: String,
    val payload: JSONObject,
    val phase: String?,
)
