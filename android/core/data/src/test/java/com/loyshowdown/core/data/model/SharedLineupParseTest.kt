package com.loyshowdown.core.data.model

import com.google.gson.JsonArray
import com.google.gson.JsonNull
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * SharedLineup 快照解析契约测试（2026-09-26 契约修正回归）。
 *
 * 契约双形态：
 * - Rust battle-server（现行）：`team_snapshot_json` / `coverage_json` 为 **JSON 字符串**，
 *   不返回 pet_names / tags（serde 直出结构体，见 core/battle-server models/shared_lineup.rs）；
 * - 旧 Dart 服务端（兼容）：`team_snapshot` / `coverage` 为对象、pet_names 为数组。
 *
 * 两形态都须可解析；坏数据（非法 JSON / members 混入 null 项）兜底为空，不得崩溃
 * （对齐 Web social.ts 的 team_snapshot_json 主契约 + team_snapshot 旧形态兜底）。
 *
 * ✅ 符合 L2-004（纯 JVM 可脱离平台单测）、L1-019（契约口径以服务端真实返回为准）
 */
class SharedLineupParseTest {

    /** Rust 服务端详情响应形态：team_snapshot_json / coverage_json 均字符串 → members/coverage 正常解析。 */
    @Test
    fun rustDetail_snapshotJsonString_parsesMembersCoverageAndDerivedPetNames() {
        val body = JsonObject().apply {
            addProperty("id", "l1")
            addProperty("author_account_id", "a1")
            addProperty("title", "巨灵石咔咔鸟")
            addProperty("resonance_magic_name", "愿力强化")
            addProperty("team_snapshot_json", snapshotJsonStringOf(memberOf("巨灵石咔咔鸟", "3e3c", "平常的样子")))
            addProperty(
                "coverage_json",
                """{"covered_types":["ground"],"uncovered_types":["ice"],"advantage_matchups":[],"disadvantage_matchups":[]}""",
            )
            addProperty("version", 1)
        }

        val lineup = SharedLineup.fromDetailJson(body)

        assertEquals(1, lineup.members.size)
        val member = lineup.members[0]
        assertEquals("巨灵石咔咔鸟", member.petName)
        assertEquals("平常的样子", member.formName)
        assertEquals("3e3c", member.petFormUid)
        assertEquals(listOf("3017", null), member.skillUids)
        assertEquals("ground", member.bloodlineElement)
        // Rust 服务端不返回 pet_names → 从成员派生。
        assertEquals(listOf("巨灵石咔咔鸟"), lineup.petNames)
        assertNotNull(lineup.coverage)
        assertEquals(listOf("ground"), lineup.coverage!!.coveredTypes)
        assertEquals(listOf("ice"), lineup.coverage!!.uncoveredTypes)
    }

    /** Rust 服务端列表响应形态（裸数组 + parseList）：同样按 team_snapshot_json 字符串解析。 */
    @Test
    fun rustList_bareArray_parsesMembersFromSnapshotJsonString() {
        val item = JsonObject().apply {
            addProperty("id", "l2")
            addProperty("title", "双奶消耗")
            addProperty(
                "team_snapshot_json",
                snapshotJsonStringOf(
                    memberOf("火羽", "f001", null),
                    memberOf("晶石蜗", "f002", "西瓜碧玺的样子"),
                ),
            )
        }

        val list = SharedLineup.parseList(JsonArray().apply { add(item) })

        assertEquals(1, list.size)
        assertEquals(2, list[0].members.size)
        assertEquals("火羽", list[0].members[0].petName)
        assertEquals("西瓜碧玺的样子", list[0].members[1].formName)
        assertEquals(listOf("火羽", "晶石蜗"), list[0].petNames)
        assertNull(list[0].coverage)
    }

    /** 旧 Dart 服务端兼容形态：team_snapshot / coverage 对象 + pet_names 数组仍可解析（键存在时优先）。 */
    @Test
    fun legacyDart_objectSnapshotAndPetNames_stillParses() {
        val body = JsonObject().apply {
            addProperty("id", "l3")
            add(
                "team_snapshot",
                JsonParser.parseString("""{"members":[{"pet_name":"火羽","pet_form_uid":"f1","skill_uids":["3017"]}]}""").asJsonObject,
            )
            add("pet_names", JsonArray().apply { add("火羽") })
            add("coverage", JsonParser.parseString("""{"covered_types":["fire"]}""").asJsonObject)
        }

        val lineup = SharedLineup.fromListJson(body)

        assertEquals(1, lineup.members.size)
        assertEquals("火羽", lineup.members[0].petName)
        assertEquals(listOf("火羽"), lineup.petNames)
        assertNotNull(lineup.coverage)
    }

    /** 坏数据兜底：非法 JSON 字符串不崩溃（members/coverage 兜底空）；members 混入 null 项跳过。 */
    @Test
    fun malformedSnapshot_fallsBackToEmptyWithoutCrash() {
        val bad = JsonObject().apply {
            addProperty("id", "l4")
            addProperty("team_snapshot_json", "not-a-json{")
            addProperty("coverage_json", "also-bad{")
        }
        val lineup = SharedLineup.fromDetailJson(bad)
        assertTrue(lineup.members.isEmpty())
        assertTrue(lineup.petNames.isEmpty())
        assertNull(lineup.coverage)

        val mixed = JsonObject().apply {
            addProperty("id", "l5")
            addProperty("team_snapshot_json", """{"members":[null,${memberOf("火羽", "f1", null)}]}""")
        }
        val lineup2 = SharedLineup.fromListJson(mixed)
        assertEquals(1, lineup2.members.size)
        assertEquals("火羽", lineup2.members[0].petName)
    }

    /** 快照对象无 members 键：安全兜底空列表（不崩溃）。 */
    @Test
    fun snapshotWithoutMembersArray_fallsBackToEmpty() {
        val body = JsonObject().apply {
            addProperty("id", "l6")
            addProperty("team_snapshot_json", """{"some_other_key":1}""")
        }
        val lineup = SharedLineup.fromListJson(body)
        assertTrue(lineup.members.isEmpty())
    }

    // ── 构造辅助（程序化构建避免手写转义 JSON） ──

    /** 单成员快照（formName 可空；技能数组含 null 项模拟空技能槽，对齐服务端真实快照形态）。 */
    private fun memberOf(petName: String, formUid: String, formName: String?): JsonObject =
        JsonObject().apply {
            addProperty("pet_name", petName)
            addProperty("pet_form_uid", formUid)
            formName?.let { addProperty("form_name", it) }
            addProperty("nature_name", "固执")
            add("iv_boosted_stats", JsonArray().apply { add("attack") })
            addProperty("bloodline_type", "type")
            addProperty("bloodline_element", "ground")
            add("skill_uids", JsonArray().apply { add("3017"); add(JsonNull.INSTANCE) })
            add("skill_names", JsonArray().apply { add("地震"); add(JsonNull.INSTANCE) })
            add("skill_types", JsonArray().apply { add("ground"); add(JsonNull.INSTANCE) })
            add("types", JsonArray().apply { add("ground") })
        }

    /** 快照外层 JSON **字符串**（模拟服务端 team_snapshot_json 的双编码形态）。 */
    private fun snapshotJsonStringOf(vararg members: JsonObject): String =
        JsonObject().apply {
            add("members", JsonArray().apply { members.forEach { add(it) } })
        }.toString()
}
