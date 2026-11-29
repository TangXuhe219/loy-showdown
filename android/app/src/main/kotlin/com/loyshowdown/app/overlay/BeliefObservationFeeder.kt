package com.loyshowdown.app.overlay

import android.util.Log
import org.json.JSONArray
import uniffi.loy_showdown_ffi.observeEnemyEvent

/**
 * ADR-267 · 敌方配置信念观测入账（Android 侧，复用 Windows 同一 Rust 实现）。
 *
 * 背景：Rust 早已导出 `observe_enemy_event` / `enemy_belief_summary`（与 wasm 同名同义，
 * ADR-097 P2 / ADR-112），Windows 从协议伤害行喂入后，`speed_line` 的
 * `belief_min/max` 收窄、军师估值随配置收窄改善；Android 此前零调用 ⇒ 速度线永远停在
 * 「理论区间」，这是「面板比桌面浅」的一条真实内容缺口（对照表 F1）。
 *
 * 本对象只做一件事：**把协议伤害行翻译成 Rust 认的 damage 观测事件**，其余（反解、
 * 收窄、矛盾判定、快照）全部在 Rust —— 客户端不复制任何数值规则（L1-018）。
 *
 * 安全边界（宁可不喂，也不喂错）：
 * - 只喂 `kind=damage` 且 `damage>0` 的行；
 * - 归属只认**簇编码**（401..406 = 敌方槽 0..5），缺簇的行直接跳过（不猜侧别）；
 * - **名字守卫**：引擎该槽名字与协议名单名字互不包含时不喂——旋转/补槽/占位期间
 *   槽序可能漂移，喂错槽会把信念收窄到对手另一只身上（L1-019：近似会沿链路放大）；
 * - 同一观测（槽/方向/技能/伤害/剩余 HP）只喂一次（有界 LRU 防内存增长）。
 *
 * ✅ 符合 L1-003（本对象属数据装配层，不在 UI）、L1-013（IO 由调用方调度）、
 * L1-018（换算全在 Rust）、L1-019（不确定即跳过并留痕）。
 */
internal object BeliefObservationFeeder {
    private const val TAG = "LoyBelief"
    private const val MAX_SEEN = 512

    /** 已入账观测键（插入序 LRU；跨局由 [reset] 清空）。 */
    private val seen = object : LinkedHashMap<String, Boolean>(64, 0.75f, false) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Boolean>?): Boolean =
            size > MAX_SEEN
    }

    /**
     * 本局已确认「引擎没有该槽」的敌方槽位（熔断）。
     *
     * 实机 2026-11-04：大师以下对局赛前只拿到 1 只敌方昵称（引擎敌侧 = 1 槽），
     * 协议第 2~6 槽的动作仍会到达 ⇒ 每拍都向 Rust 发一条注定 `pet not found` 的观测。
     * 这类**确定性失败**不该重复尝试：按槽熔断，本局不再喂该槽。
     */
    private val deadSlots = mutableSetOf<Int>()

    /** 新局清空去重表与熔断表（Rust 侧 `enemy_beliefs` 由引擎会话重建自然清空）。 */
    fun reset() {
        synchronized(seen) { seen.clear() }
        synchronized(deadSlots) { deadSlots.clear() }
    }

    /**
     * 喂入一批协议动作行。
     *
     * @param actionsRaw `protocolActionsJson()` 原样（结构化行，非显示文案）
     * @param enemySideIdx 引擎敌方侧下标（悬浮助手 home=0 ⇒ 敌方=1）
     * @param engineEnemyNames 引擎敌侧 6 槽显示名（名字守卫用；空串 = 未知，守卫跳过该槽）
     * @param rosterEnemyNames 协议名单敌侧 6 槽物种名（同上）
     * @param myActiveSlotKnown 我方出战位是否已由协议确证（`myActiveSlot in 1..6`）。
     *        **false 时跳过 defender 方向**：Rust 反解「我方攻击敌方」要用我方**当前出战**
     *        的技能/攻击维，出战位未知或换人后未同步时会把伤害算到另一只身上，
     *        实机 2026-11-04 表现为 `skill not carried by attacker: 抛石`（见 ADR-267 附录）。
     */
    fun feed(
        actionsRaw: String,
        enemySideIdx: Int,
        engineEnemyNames: List<String>,
        rosterEnemyNames: List<String>,
        myActiveSlotKnown: Boolean,
    ) {
        if (actionsRaw.isBlank()) return
        val arr = runCatching { JSONArray(actionsRaw) }.getOrNull() ?: return
        var applied = 0
        var rejected = 0
        var guarded = 0
        var skippedDirection = 0
        for (i in 0 until arr.length()) {
            val row = arr.optJSONObject(i) ?: continue
            if (row.optString("kind") != "damage") continue
            val damage = row.optLong("damage", -1L)
            if (damage <= 0L) continue
            val actor = row.optLong("actor_cluster", -1L)
            val target = row.optLong("target_cluster", -1L)
            // 敌方 = 401..406（簇编码；1..6 为我方，不喂）
            val slot: Int
            val direction: String
            when {
                actor in 401L..406L -> {
                    slot = (actor - 401L).toInt()
                    direction = "attacker"
                }
                target in 401L..406L -> {
                    slot = (target - 401L).toInt()
                    direction = "defender"
                }
                else -> continue
            }
            // 出战位未知 ⇒ 不喂 defender 方向（见 myActiveSlotKnown 注释）
            if (direction == "defender" && !myActiveSlotKnown) {
                skippedDirection++
                continue
            }
            // 该槽已被判定「引擎无此槽」⇒ 不再重复喂（熔断）
            if (synchronized(deadSlots) { slot in deadSlots }) continue
            // 名字守卫：两侧都非空且互不包含 ⇒ 槽序可能漂移，跳过（留痕计数）
            val engineName = engineEnemyNames.getOrNull(slot).orEmpty()
            val rosterName = rosterEnemyNames.getOrNull(slot).orEmpty()
            if (engineName.isNotBlank() && rosterName.isNotBlank() &&
                !engineName.contains(rosterName) && !rosterName.contains(engineName)
            ) {
                guarded++
                continue
            }
            val skill = row.optString("skill_name").ifBlank { row.optString("describe") }
            val hpAfter = row.optLong("hp_after", -1L)
            val key = "$slot|$direction|$skill|$damage|$hpAfter"
            val isNew = synchronized(seen) {
                if (seen.containsKey(key)) {
                    false
                } else {
                    seen[key] = true
                    true
                }
            }
            if (!isNew) continue
            val event = org.json.JSONObject().apply {
                put("type", "damage")
                put("side", enemySideIdx)
                put("pet_slot", slot)
                if (engineName.isNotBlank()) put("pet_name", engineName)
                put("direction", direction)
                if (skill.isNotBlank()) put("skill_name", skill)
                put("observed_damage", damage)
                put("hit_count", 1)
            }
            val resp = runCatching { observeEnemyEvent(event.toString()) }.getOrNull()
            val status = resp?.let { runCatching { org.json.JSONObject(it).optString("status") }.getOrNull() }
            if (status == "applied") {
                applied++
            } else {
                rejected++
                // 确定性失败（引擎没有该槽）⇒ 熔断该槽，避免每拍重复尝试
                if (resp?.contains("pet not found") == true) {
                    synchronized(deadSlots) { deadSlots.add(slot) }
                }
                Log.i(TAG, "[信念] 未入账 slot=$slot dir=$direction dmg=$damage status=${status ?: "无会话"} resp=${resp?.take(160)}")
            }
        }
        if (applied > 0 || guarded > 0 || skippedDirection > 0) {
            Log.i(
                TAG,
                "[信念] 本轮入账=$applied 拒绝=$rejected 名字守卫跳过=$guarded " +
                    "出战位未知跳过=$skippedDirection 熔断槽=${synchronized(deadSlots) { deadSlots.sorted() }}",
            )
        }
    }
}
