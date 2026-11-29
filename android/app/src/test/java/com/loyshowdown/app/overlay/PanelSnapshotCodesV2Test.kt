package com.loyshowdown.app.overlay

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * PanelSnapshot v2 消费解析器测试（ADR-351 P3 Batch B · 2026-11-17）。
 *
 * 覆盖两条纪律：
 * 1. **键名契约锁**（D5-② 消费一致性用例的地基）：解析器读的键名与 Rust serde
 *    序列化产物逐字一致（camelCase / 枚举 snake_case 值），改键名 = 契约升版；
 * 2. **缺证回退不崩**（D5-③）：空串 / 损坏 JSON / 字段缺席一律返回 null/空，
 *    消费端按 `—`/`?` 渲染，禁止抛异常、禁止回落本地推导。
 */
class PanelSnapshotCodesV2Test {

    /** 最小可用 v2 快照（键名 = Rust serde 实产形态，已用 cargo 探针对拍 2026-11-17）。 */
    private val snapshot = """
        {"schema":"panel_snapshot/v2","epoch":1,"turn":{"value":3,"source":"protocol","reason":null},
         "my":{"slots":[
            {"slot":1,
             "hpLine":{"value":"2层冻结/85/333","source":"protocol","reason":null},
             "displaySkills":{"value":["火焰喷发"],"source":"protocol","reason":null},
             "buffBuckets":{"value":{
                "statLevels":[{"label":"萌化","stacks":-2,"category":"stat_buff","buffId":11}],
                "statusEffects":[{"label":"冻结","stacks":2,"category":"special_stack","buffId":12}]},
               "source":"protocol","reason":null}}],
           "activeSlot":{"value":1,"source":"protocol","reason":null},
           "activeState":"confirmed",
           "displayCurrent":{"value":0,"source":"protocol","reason":null}},
         "enemy":{"slots":[
            {"slot":2,
             "hpLine":{"value":"4层冻结/15%/100%","source":"protocol","reason":null},
             "displaySkills":{"value":[],"source":"protocol","reason":null},
             "buffBuckets":{"value":{"statLevels":[],"statusEffects":[]},"source":"protocol","reason":null}}],
           "activeSlot":{"value":null,"source":"none","reason":"active_unconfirmed"},
           "activeState":"unconfirmed",
           "displayCurrent":{"value":-1,"source":"engine","reason":null},
           "speedLine":{"value":"速 88~104","source":"engine","reason":null},
           "configRow":{"value":{
              "natureUp":"attack","natureDown":"magicAttack",
              "ivSlots":[
                {"stat":"hp","value":8},
                {"stat":"speed","value":10},
                null],
              "display":"物攻+/魔攻-｜生命8 速度10 ?"},
            "source":"plaza","reason":null}},
         "focus":{"kind":"followActive"},
         "gaps":["enemy:active_unconfirmed"],
         "damageHpMaxLines":{"value":[
            {"name":"烈焰冲锋","text":"72~104?"},
            {"name":"无区间技","text":null}],
           "source":"engine","reason":null},
         "rounds":{"value":{"roundNo":2,"cards":[
            {"round":2,"current":false,"lines":["我方迪莫 使用了【火焰喷发】"]},
            {"round":3,"current":true,"lines":["敌方乌拉塔 阵亡"]}]},
           "source":"protocol","reason":null},
         "advisorLine":{"value":"建议 换上罗隐 · 胜率 67%","source":"engine","reason":null}}
    """.trimIndent()

    // ── 键名契约锁 ───────────────────────────────────────────────────────────

    @Test
    fun displayCurrent_reads_protocol_and_engine_values() {
        assertEquals(0, PanelSnapshotCodes.displayCurrent(snapshot, "my"))
        assertEquals(-1, PanelSnapshotCodes.displayCurrent(snapshot, "enemy"))
    }

    @Test
    fun focus_parses_follow_active_and_pinned() {
        val follow = PanelSnapshotCodes.focus(snapshot)!!
        assertFalse(follow.pinned)
        val pinned = JSONObject(snapshot).put(
            "focus",
            JSONObject().put("kind", "pinned").put("side", "enemy").put("slot", 2),
        ).toString()
        val view = PanelSnapshotCodes.focus(pinned)!!
        assertTrue(view.pinned)
        assertEquals("enemy", view.side)
        assertEquals(2, view.slot)
    }

    @Test
    fun hpLine_reads_side_specific_text() {
        assertEquals("2层冻结/85/333", PanelSnapshotCodes.hpLine(snapshot, "my", 1))
        assertEquals("4层冻结/15%/100%", PanelSnapshotCodes.hpLine(snapshot, "enemy", 2))
        // 槽不存在 ⇒ null（消费端 `—`）
        assertNull(PanelSnapshotCodes.hpLine(snapshot, "my", 9))
    }

    @Test
    fun buffBuckets_splits_stat_levels_and_status_effects() {
        val buckets = PanelSnapshotCodes.buffBuckets(snapshot, "my", 1)!!
        assertEquals(1, buckets.statLevels.size)
        assertEquals("萌化", buckets.statLevels[0].label)
        assertEquals(-2, buckets.statLevels[0].stacks)
        assertEquals(listOf("冻结"), buckets.statusEffects.map { it.label })
        assertEquals(2, buckets.statusEffects[0].stacks)
    }

    @Test
    fun speedLine_reads_enemy_text_with_evidence_flag() {
        val line = PanelSnapshotCodes.speedLine(snapshot)!!
        assertEquals("速 88~104", line.text)
        assertTrue(line.hasEvidence)
        // reason 非空 = 缺证占位形态（`速 —`）
        val base = JSONObject(snapshot)
        base.getJSONObject("enemy").put(
            "speedLine",
            JSONObject().put("value", "速 —").put("source", "none")
                .put("reason", "speed_no_evidence"),
        )
        val view = PanelSnapshotCodes.speedLine(base.toString())!!
        assertEquals("速 —", view.text)
        assertFalse(view.hasEvidence)
    }

    @Test
    fun damageHpMaxLines_keeps_null_text_as_not_shown() {
        val lines = PanelSnapshotCodes.damageHpMaxLines(snapshot)
        assertEquals(2, lines.size)
        assertEquals("72~104?", lines[0].text)
        assertNull(lines[1].text) // text = null ⇒ 该行不显示（调用方跳过）
    }

    @Test
    fun rounds_reads_cards_with_current_flag() {
        val cards = PanelSnapshotCodes.rounds(snapshot)!!
        assertEquals(2, cards.size)
        assertEquals(2, cards[0].round)
        assertFalse(cards[0].current)
        assertEquals(listOf("我方迪莫 使用了【火焰喷发】"), cards[0].lines)
        assertTrue(cards[1].current)
        assertEquals("敌方乌拉塔 阵亡", cards[1].lines[0])
    }

    @Test
    fun advisorLine_reads_text() {
        assertEquals("建议 换上罗隐 · 胜率 67%", PanelSnapshotCodes.advisorLine(snapshot))
    }

    @Test
    fun displaySkills_distinguishes_known_empty_from_unknown() {
        // 已知但全被过滤 = 空表（非 null）
        val known = PanelSnapshotCodes.displaySkills(snapshot, "my", 1)
        assertNotNull(known)
        assertEquals(listOf("火焰喷发"), known)
        val filteredEmpty = PanelSnapshotCodes.displaySkills(snapshot, "enemy", 2)
        assertNotNull(filteredEmpty)
        assertTrue(filteredEmpty!!.isEmpty())
    }

    // ── B4 · configRow（ADR-351 双源仲裁批：仲裁在 Rust，本解析器只读结果）──

    @Test
    fun configRow_reads_nature_ivs_display_and_source() {
        val row = PanelSnapshotCodes.configRow(snapshot)!!
        assertEquals("attack", row.natureUp)
        assertEquals("magicAttack", row.natureDown)
        assertEquals(3, row.ivSlots.size)
        assertEquals(PanelSnapshotCodes.IvSlotView("hp", 8), row.ivSlots[0])
        assertEquals(PanelSnapshotCodes.IvSlotView("speed", 10), row.ivSlots[1])
        assertNull(row.ivSlots[2]) // 第三槽未解出 = null（固定槽位制）
        assertEquals("物攻+/魔攻-｜生命8 速度10 ?", row.display)
        assertEquals("plaza", row.source)
        assertNull(row.reason) // 广场直显分支：reason = null
    }

    @Test
    fun configRow_reads_contradiction_reason_when_suppressed() {
        // 矛盾分支：source=none + reason=belief_contradicts_plaza，行内容全 ?（恒可渲染）
        val base = JSONObject(snapshot)
        base.getJSONObject("enemy").put(
            "configRow",
            JSONObject().put(
                "value",
                JSONObject()
                    .put("natureUp", JSONObject.NULL)
                    .put("natureDown", JSONObject.NULL)
                    .put("ivSlots", org.json.JSONArray().put(JSONObject.NULL).put(JSONObject.NULL).put(JSONObject.NULL))
                    .put("display", "?/?｜? ? ?"),
            ).put("source", "none").put("reason", "belief_contradicts_plaza"),
        )
        val row = PanelSnapshotCodes.configRow(base.toString())!!
        assertNull(row.natureUp)
        assertEquals("?/?｜? ? ?", row.display)
        assertEquals("none", row.source)
        assertEquals("belief_contradicts_plaza", row.reason)
    }

    @Test
    fun configRow_unknown_value_returns_null() {
        // value=null（理论形态：行键在但值缺）⇒ null，消费端按全 ? 渲染不崩
        val base = JSONObject(snapshot)
        base.getJSONObject("enemy").put(
            "configRow",
            JSONObject().put("value", JSONObject.NULL).put("source", "none")
                .put("reason", "config_unresolved"),
        )
        assertNull(PanelSnapshotCodes.configRow(base.toString()))
    }

    // ── D5-③：缺证回退不崩 ─────────────────────────────────────────────────

    @Test
    fun absent_snapshot_falls_back_to_nulls_without_throwing() {
        for (blank in listOf("", "   ")) {
            assertNull(PanelSnapshotCodes.displayCurrent(blank, "my"))
            assertNull(PanelSnapshotCodes.focus(blank))
            assertNull(PanelSnapshotCodes.hpLine(blank, "my", 1))
            assertNull(PanelSnapshotCodes.buffBuckets(blank, "my", 1))
            assertNull(PanelSnapshotCodes.speedLine(blank))
            assertNull(PanelSnapshotCodes.configRow(blank))
            assertTrue(PanelSnapshotCodes.damageHpMaxLines(blank).isEmpty())
            assertNull(PanelSnapshotCodes.advisorLine(blank))
            assertNull(PanelSnapshotCodes.rounds(blank))
            assertNull(PanelSnapshotCodes.displaySkills(blank, "my", 1))
        }
    }

    @Test
    fun malformed_or_partial_snapshot_falls_back_to_nulls_without_throwing() {
        for (bad in listOf("{", "not-json", "{}", """{"my":{}}""")) {
            assertNull(PanelSnapshotCodes.displayCurrent(bad, "my"))
            assertNull(PanelSnapshotCodes.hpLine(bad, "my", 1))
            assertNull(PanelSnapshotCodes.buffBuckets(bad, "my", 1))
            assertNull(PanelSnapshotCodes.speedLine(bad))
            assertNull(PanelSnapshotCodes.configRow(bad))
            assertTrue(PanelSnapshotCodes.damageHpMaxLines(bad).isEmpty())
            assertNull(PanelSnapshotCodes.advisorLine(bad))
            // focus 在 "{}" 上得 null；在合法 JSON 但无 focus 键上也得 null
            assertNull(PanelSnapshotCodes.rounds(bad))
        }
    }

    @Test
    fun unknown_value_states_return_null_not_guesses() {
        // rounds unknown（value=null + reason）⇒ null，不造空回合
        val unknown = JSONObject(snapshot)
            .put("rounds", JSONObject().put("value", JSONObject.NULL).put("source", "none")
                .put("reason", "rounds_unavailable")).toString()
        assertNull(PanelSnapshotCodes.rounds(unknown))
        // advisorLine 无建议（value=null）⇒ null（块不渲染）
        val noAdvice = JSONObject(snapshot)
            .put("advisorLine", JSONObject().put("value", JSONObject.NULL).put("source", "none")
                .put("reason", "advisor_no_action")).toString()
        assertNull(PanelSnapshotCodes.advisorLine(noAdvice))
        // displayCurrent 引擎下标未接 ⇒ null（消费端保持现值，不猜槽 0）
        val engineBase = JSONObject(snapshot)
        engineBase.getJSONObject("my").put(
            "displayCurrent",
            JSONObject().put("value", JSONObject.NULL).put("source", "none")
                .put("reason", "engine_active_index_unavailable"),
        )
        assertNull(PanelSnapshotCodes.displayCurrent(engineBase.toString(), "my"))
    }
}
