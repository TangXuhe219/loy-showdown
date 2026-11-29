package com.loyshowdown.core.data.model

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 评价数据 turns/path 解析单元测试（ADR-096 Q1 接线，2026-10-11）。
 *
 * 背景：Android 端 EvaluationPathView 组件自 2026-08-25 移植后一直未接入屏幕，
 * 根因之一是数据层 [EvaluationAsset.fromJson] 丢弃 turns/path 过程数据。本次补齐解析，
 * 契约对齐 Web RawEvalDetail（snake_case）。
 *
 * 覆盖：
 * 1. 四路逐回合路径解析（物攻/魔攻 × solo/with_teammate）；
 * 2. step 字段缺省回退（skill_name/damage v2 数据缺省 → null）；
 * 3. best_nature / teammate_note / teammate_pet_name；
 * 4. 五维评分字段回归（既有口径不回归）。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class EvaluationAssetParseTest {

    /** 最小完整条目（含一路 solo turns + 一路 with_teammate） */
    private val rawJson = """
    {
      "pet_name": "测试精灵",
      "form_name": "形态甲",
      "pokedex_no": 123,
      "is_highest_stage": true,
      "speed": {"value": 223, "score": 55.5},
      "physical_attack": {
        "solo": {
          "final_score": 125.0,
          "normalized_score": 32.8,
          "turns": [
            {
              "turn": 2, "max_damage": 148, "killed_count": 0,
              "path": [
                {"turn": 2, "actor": "attacker", "action": "useSkill", "kills_after": 0,
                 "state_note": "测试精灵 使用技能 光刃，造成 148 伤害"},
                {"turn": 2, "actor": "enemy", "action": "useSkill", "kills_after": 0,
                 "state_note": "基准精灵 使用技能 许愿星，对测试精灵造成 144 伤害"}
              ]
            }
          ]
        },
        "with_teammate": {
          "teammate_pet_name": "队友喵",
          "final_score": 190.5,
          "turns": [
            {"turn": 1, "max_damage": 60, "killed_count": 1,
             "path": [{"turn": 1, "actor": "teammate1", "action": "useSkill", "skill_name": "协力技", "damage": 60, "kills_after": 1}]}
          ]
        },
        "best_nature": "固执",
        "teammate_note": "组队收益不高于 Solo，未展示队友数据"
      },
      "magic_attack": {
        "solo": {"final_score": 100.0, "normalized_score": 28.0, "turns": []},
        "best_nature": "保守"
      },
      "physical_durability": {"score": 61.0},
      "magic_durability": {"score": 62.0}
    }
    """.trimIndent()

    private fun parse(): EvaluationAsset =
        EvaluationAsset.fromJson(JsonParser.parseString(rawJson).asJsonObject)

    @Test
    fun `solo 逐回合路径解析（回合头 + 步骤行 + 事件文本）`() {
        val asset = parse()
        val turns = asset.physicalAttack.soloTurns
        assertEquals(1, turns.size)
        val t = turns[0]
        assertEquals(2, t.turn)
        assertEquals(148, t.maxDamage)
        assertEquals(0, t.killedCount)
        assertEquals(2, t.path.size)
        // v2 数据无 skill_name/damage 字段 ⇒ null（事件文本由 stateNote 承载）
        assertNull(t.path[0].skillName)
        assertNull(t.path[0].damage)
        assertEquals(0, t.path[0].killsAfter)
        assertEquals("attacker", t.path[0].actor)
        assertEquals("useSkill", t.path[0].action)
        assertTrue(t.path[0].stateNote!!.contains("光刃"))
        assertEquals("enemy", t.path[1].actor)
    }

    @Test
    fun `with_teammate 维度与队友信息解析`() {
        val asset = parse()
        val wt = asset.physicalAttack.withTeammate
        assertNotNull(wt)
        assertEquals("队友喵", wt!!.teammatePetName)
        assertEquals(190.5, wt.finalScore, 0.001)
        assertEquals(1, wt.turns.size)
        // 显式 skill_name/damage 字段（如存在）透传
        assertEquals("协力技", wt.turns[0].path[0].skillName)
        assertEquals(60, wt.turns[0].path[0].damage)
        assertEquals("teammate1", wt.turns[0].path[0].actor)
    }

    @Test
    fun `最优性格与队友收益备注解析（空串归 null）`() {
        val asset = parse()
        assertEquals("固执", asset.physicalAttack.bestNature)
        assertEquals("保守", asset.magicAttack.bestNature)
        assertEquals("组队收益不高于 Solo，未展示队友数据", asset.physicalTeammateNote)
        assertNull(asset.magicTeammateNote)
    }

    @Test
    fun `五维评分既有口径不回归`() {
        val asset = parse()
        assertEquals(123, asset.pokedexNo)
        assertEquals(223, asset.speedValue)
        assertEquals(55.5, asset.speedScore, 0.001)
        assertEquals(32.8, asset.physicalAttackScore, 0.001)
        assertEquals(28.0, asset.magicAttackScore, 0.001)
        assertEquals(61.0, asset.physicalDurabilityScore, 0.001)
        assertEquals(62.0, asset.magicDurabilityScore, 0.001)
    }

    @Test
    fun `魔攻 solo 空路径与缺失 with_teammate 回退`() {
        val asset = parse()
        assertTrue(asset.magicAttack.soloTurns.isEmpty())
        assertNull(asset.magicAttack.withTeammate)
    }
}
