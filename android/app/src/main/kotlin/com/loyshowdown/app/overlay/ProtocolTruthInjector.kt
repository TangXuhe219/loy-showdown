package com.loyshowdown.app.overlay

import com.loyshowdown.app.capture.ProtocolCaptureProbe
import org.json.JSONArray
import org.json.JSONObject
import uniffi.loy_showdown_ffi.battleApplyProtocolLive

/**
 * 协议真值 → 引擎注入（ADR-183 批5；ADR-429 批1 增 `turn`）。
 *
 * 实际实现效果：把协议实时观测到的 **HP / 最大 HP / 能量 / 名字**写进当前引擎会话，
 * 并（在拿到出战位真值时）下发 **出战位 + 阵亡**——让伤害预估、军师血量基准与「谁在场」
 * 都与协议一致。载荷契约与 Rust `battle_apply_protocol_live` 同名同义（L1-012）。
 *
 * **回合号（ADR-429 批1）**：`turn` = 协议收束计数 + 1（引擎 `state.turn` 语义 =
 * 「正在决策的回合」；`round_no > 0` 才带）。Rust 侧 `TruthFrame.turn` 只进不退——
 * 引擎 turn 从此跟随协议收束点推进，横幅回放链退役。
 *
 * **阵亡的下发是有条件的**：只有该侧**已拿到出战位真值**（`0x131a` on_field → roster 槽位）
 * 才下发 `fainted`。原因：阵亡注入必须与出战位切换同拍，否则引擎会停在「出战宠已死」
 * 并弹换人，而面板又无法把真实出战位写回 ⇒ 高亮错精灵。出战位未观测到时退回
 * 「只写真值标量」，阵亡仍由引擎自身伤害流判定。
 *
 * 载荷示例：
 * `{"myIndex":0,"turn":3,"activeSlots":{"my":1,"enemy":3},"sides":{"my":[{"slot":1,"name":"水灵","hp":231,"hpMax":261,"energy":4,"fainted":false}],"enemy":[...]}}`
 */
/**
 * 按 `(side, slot)` 装配出战宠 `skillRuntime`（ADR-459 P2-1，Android 同契约）。
 *
 * 数据源 = `ProtocolCaptureProbe.creatureFullJson()`（`{lineup,round}`；round 含
 * `myOnField`/`enemy` 的 `dynamicSkills` 与 `chargingSkillId`）。我方取 myOnField[0]；
 * 敌方按 roster 簇号命中（缺簇回落 onField）。技能 id→名取 `probe.skillPools`
 * 同侧同槽的 equipped_ids/equipped_names 逐位映射；未命中不带 name（Rust 显式降级）。
 */
private fun buildSkillRuntimeBySlot(
    probe: ProtocolCaptureProbe.State,
): Map<Pair<String, Int>, JSONObject> {
    val raw = ProtocolCaptureProbe.creatureFullJson() ?: return emptyMap()
    val root = runCatching { JSONObject(raw) }.getOrNull() ?: return emptyMap()
    val round = root.optJSONObject("round") ?: return emptyMap()
    val out = mutableMapOf<Pair<String, Int>, JSONObject>()
    fun nameMap(side: String, slot: Int): Map<Long, String> {
        val pool = probe.skillPools.firstOrNull { it.side == side && it.slot == slot } ?: return emptyMap()
        return pool.equippedIds.zip(pool.equippedNames)
            .filter { (_, n) -> n.isNotBlank() && !n.startsWith("技能#") }
            .associate { (id, n) -> id.toLong() to n }
    }
    fun runtimeFor(c: JSONObject, names: Map<Long, String>): JSONObject? {
        val dyn = c.optJSONArray("dynamicSkills") ?: return null
        if (dyn.length() == 0) return null
        val skills = JSONArray()
        for (i in 0 until dyn.length()) {
            val d = dyn.optJSONObject(i) ?: continue
            val id = d.optLong("skillId", 0L).takeIf { it > 0 } ?: continue
            val item = JSONObject().put("skillId", id)
            names[id]?.let { item.put("name", it) }
            if (d.has("state") && !d.isNull("state")) item.put("state", d.optInt("state"))
            if (d.has("cdRound") && !d.isNull("cdRound")) item.put("cdRound", d.optLong("cdRound"))
            skills.put(item)
        }
        if (skills.length() == 0) return null
        val rt = JSONObject().put("observed", true).put("skills", skills)
        if (c.has("chargingSkillId") && !c.isNull("chargingSkillId")) {
            val cid = c.optLong("chargingSkillId")
            rt.put("chargingSkillId", cid)
            if (cid > 0) names[cid]?.let { rt.put("chargingSkillName", it) }
        }
        return rt
    }
    val mySlot = probe.myActiveSlot
    if (mySlot in 1..6) {
        val c = round.optJSONArray("myOnField")?.optJSONObject(0)
        if (c != null) runtimeFor(c, nameMap("my", mySlot))?.let { out["my" to mySlot] = it }
    }
    val enemySlot = probe.enemyActiveSlot
    if (enemySlot in 1..6) {
        val arr = round.optJSONArray("enemy")
        val cluster = probe.enemyRoster.firstOrNull { it.slot == enemySlot }?.clusterId ?: 0L
        var hit: JSONObject? = null
        if (arr != null) {
            for (i in 0 until arr.length()) {
                val c = arr.optJSONObject(i) ?: continue
                if (cluster > 0L && c.optLong("clusterId", 0L) == cluster) {
                    hit = c
                    break
                }
                if (hit == null && c.optBoolean("onField", false)) hit = c
            }
        }
        if (hit != null) runtimeFor(hit, nameMap("enemy", enemySlot))?.let { out["enemy" to enemySlot] = it }
    }
    return out
}

internal fun buildProtocolLivePayload(probe: ProtocolCaptureProbe.State): String? {
    if (probe.liveHp.isEmpty()) return null
    val myActiveKnown = probe.myActiveSlot in 1..6
    val enemyActiveKnown = probe.enemyActiveSlot in 1..6

    // ADR-429 批2：簇 → 槽映射（buff 账按 clusterId 键，载荷按槽键；roster 缺席的簇
    // 映射不到槽 ⇒ 效果不下发，不猜——大师以下敌方无 roster 属预期降级）。
    val clusterToSlotMy = probe.myRoster.filter { it.clusterId > 0 }.associate { it.clusterId to it.slot }
    val clusterToSlotEnemy = probe.enemyRoster.filter { it.clusterId > 0 }.associate { it.clusterId to it.slot }

    /** 槽 → 效果账 JSON（id/stacks/name；键名与 wasm 现行契约一致）。空 = 无观测。 */
    fun effectsJson(slot: Int, clusterToSlot: Map<Long, Int>): JSONArray? {
        val clusters = clusterToSlot.filterValues { it == slot }.keys
        if (clusters.isEmpty()) return null
        val buffs = probe.buffPets
            .filter { it.clusterId in clusters }
            .flatMap { it.buffs }
            .filter { it.buffId > 0L }
        if (buffs.isEmpty()) return null
        return JSONArray().apply {
            buffs.forEach { b ->
                put(
                    JSONObject().apply {
                        put("id", b.buffId)
                        put("stacks", b.stacks)
                        if (b.name.isNotBlank()) put("name", b.name)
                    },
                )
            }
        }
    }

    // ADR-459 P2-1：双方出战宠技能回合态（冷却/蓄力）真值随行（与 Windows 同契约）。
    // 来源 = creatureFull.round 的 dynamicSkills + chargingSkillId；技能 id→名用 probe
    // skillPools（equipped_ids/equipped_names 逐位对应）解析，缺名不猜（Rust 侧记 incomplete）。
    val skillRuntimeBySlot = buildSkillRuntimeBySlot(probe)

    fun rows(side: String, activeKnown: Boolean, clusterToSlot: Map<Long, Int>): JSONArray = JSONArray().apply {
        probe.liveHp
            .filter { it.side == side && it.slot in 1..6 }
            .sortedBy { it.slot }
            .forEach { row ->
                put(
                    JSONObject().apply {
                        put("slot", row.slot)
                        if (row.name.isNotBlank()) put("name", row.name)
                        // 只下发协议观测到实时血量的槽（roster 的 hp 是快照，不是战斗血量）。
                        row.hp?.takeIf { it >= 0 }?.let { put("hp", it) }
                        row.hpMax.takeIf { it > 0 }?.let { put("hpMax", it) }
                        row.energy?.takeIf { it >= 0 }?.let { put("energy", it) }
                        // ADR-338：当前有效等级（state.f91）随行——Rust 侧写 level_truth
                        // 压过引擎规则通道，伤害预估按实际等级（冥古龙降级逐档下移）。
                        row.level?.takeIf { it > 0 }?.let { put("level", it) }
                        // 阵亡：仅在该侧出战位真值可用时下发（见函数注释）。
                        if (activeKnown) {
                            row.hp?.let { put("fainted", it <= 0) }
                        }
                        // ADR-429 批2：效果账随行（状态系/特性层/能力等级/能耗/吸血/湿印记；
                        // Rust 单点 protocol_effects 消费，未映射族留痕不猜）。
                        effectsJson(row.slot, clusterToSlot)?.let { put("effects", it) }
                        // ADR-459 P2-1：技能回合态真值（观测到才带键；缺失 = 不猜）。
                        skillRuntimeBySlot[side to row.slot]?.let { put("skillRuntime", it) }
                    },
                )
            }
    }

    val my = rows("my", myActiveKnown, clusterToSlotMy)
    val enemy = rows("enemy", enemyActiveKnown, clusterToSlotEnemy)
    if (my.length() == 0 && enemy.length() == 0) return null
    val payload = JSONObject()
        .put("myIndex", 0)
        // ADR-429 批1：回合号随真值下发。引擎 `state.turn` 语义 =「正在决策的回合」
        // = 已收束回合数 + 1（与旧 step 链 / desync 对账公式同口径）⇒ 值取
        // `roundNo + 1`；`roundNo <= 0`（未收束）不带键，开局 turn 保持 battleStart=1。
        // Rust 侧 `TruthFrame.turn` 只进不退。
        .apply { if (probe.roundNo > 0) put("turn", probe.roundNo + 1) }
        // ADR-429 批2：天气真值（账本 weather 块；Rust apply_weather_truth 单点拒写未建模键）。
        .apply {
            if (probe.weatherKey.isNotBlank()) {
                put(
                    "weather",
                    JSONObject().put("key", probe.weatherKey).apply {
                        if (probe.weatherExpireRound >= 0) put("expireRound", probe.weatherExpireRound)
                    },
                )
            }
        }
        .put("sides", JSONObject().put("my", my).put("enemy", enemy))
    val slots = JSONObject()
    if (myActiveKnown) slots.put("my", probe.myActiveSlot)
    if (enemyActiveKnown) slots.put("enemy", probe.enemyActiveSlot)
    if (slots.length() > 0) payload.put("activeSlots", slots)
    return payload.toString()
}

/**
 * 调用 FFI 注入；返回回执 JSON（`applied/faintsAccounted/nameChanged/revived/winnerCleared`）。
 *
 * 无活动会话时返回 `null`（Rust 侧不构造空回执兜底，L1-019）。
 */
internal fun protocolLiveInject(payload: String): String? = battleApplyProtocolLive(payload)

/** 引擎合法动作全集（FFI `battle_legal_actions_json` 直通；`side` 0=我方 1=敌方）。 */
internal fun legalActionsJson(side: Int): String =
    uniffi.loy_showdown_ffi.battleLegalActionsJson(side.toUByte())

/**
 * 合法动作**决策点坐标**（ADR-298 D4-1）：`{turn, state_fingerprint}`。
 *
 * `turn/fingerprint` 为 null = 无会话或旧格式裸数组（兼容期）。消费端必须与
 * `advice.my_recommendation.turn/state_fingerprint` 比对；不一致即丢弃建议。
 */
internal data class LegalActionsDecisionPoint(
    val turn: Int?,
    val stateFingerprint: String?,
)

/** 解析合法动作信封坐标；旧裸数组返回 (null, null)（兼容期不伪造坐标）。 */
internal fun parseLegalActionsDecisionPoint(json: String?): LegalActionsDecisionPoint {
    if (json.isNullOrBlank()) return LegalActionsDecisionPoint(null, null)
    return runCatching {
        val obj = org.json.JSONObject(json)
        if (!obj.has("actions")) return@runCatching LegalActionsDecisionPoint(null, null)
        LegalActionsDecisionPoint(
            turn = if (obj.isNull("turn")) null else obj.optInt("turn"),
            stateFingerprint = obj.optString("state_fingerprint").takeIf { it.isNotBlank() },
        )
    }.getOrDefault(LegalActionsDecisionPoint(null, null))
}

/**
 * 合法动作 JSON → UI 行（容错解析；坏数据返回空表，不猜）。
 *
 * **契约 v2（ADR-298 D4-1）**：入参是信封 `{turn, state_fingerprint, actions}`；
 * 同时兼容旧裸数组（未升级的 .so / 历史缓存）——两者都不猜字段，解析失败即空表。
 */
internal fun parseLegalActions(json: String?): List<LegalActionUi> {
    if (json.isNullOrBlank()) return emptyList()
    val arr = runCatching {
        org.json.JSONObject(json).optJSONArray("actions")
    }.getOrNull() ?: runCatching {
        org.json.JSONArray(json)
    }.getOrNull() ?: return emptyList()
    return runCatching {
        (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            LegalActionUi(
                actionId = o.optString("action_id"),
                label = o.optString("label"),
                energyCost = o.optInt("energy_cost"),
                note = o.optString("note"),
                affordable = o.optBoolean("affordable", true),
            )
        }
    }.getOrDefault(emptyList())
}
