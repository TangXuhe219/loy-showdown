package com.loyshowdown.feature.battleui.motion

import com.loyshowdown.feature.battleui.resonanceTypeLabel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 对战动效计划分支表测试（RM-UI-006 / ADR-373，移植 Web tests/battle-motion-plan.test.ts 口径）。
 *
 * 测的是**口径**而不是观感：
 * - 每个协议事件都有确定动作（不留「未知就不动」的暗坑）；
 * - 无事件 / 全被降级 ⇒ 空计划（调用方不白起协程）；
 * - reducedMotion 下降级，**浮字保留**（读数不能降级掉）；
 * - 侧别无法判定时不产出动作（不猜）；
 * - 应对编排：被应对动作先出 → 30% 应对动作插入 → 被应对慢放 → 两者播完；
 * - 真实链路形状（本地引擎扁平事件）必须仍能产出（「纯函数全绿≠会上屏」回归锁）。
 *
 * ✅ 符合 L2-004（纯函数可独立单测）
 */
class BattleMotionPlanTest {

    /** Android 横幅第 0 行立即出现 ⇒ firstRowAtMs=0；300ms/条。 */
    private val timing = MotionTiming(
        stepMs = 300,
        firstRowAtMs = 0,
        impactDelayMs = 117, // lunge 260 × 0.45
        actionDurationMs = mapOf(
            MotionAction.IDLE to 0,
            MotionAction.ATTACK_LUNGE to 260,
            MotionAction.STATUS_CAST to 360,
            MotionAction.GUARD_BRACE to 300,
            MotionAction.RESONANCE_CAST to 620,
            MotionAction.HIT_SHAKE to 320,
            MotionAction.FAINT_COLLAPSE to 720,
            MotionAction.REVIVE_RISE to 520,
            MotionAction.SWAP_IN to 560,
        ),
        floatDurationMs = 900,
        shakeDurationMs = 320,
        flashDurationMs = 180,
    )

    private fun ev(kind: String, vararg fields: Pair<String, Any?>): MotionEventInput =
        MotionEventInput(kind = kind, fields = fields.toMap())

    /** 两位精灵：p1_0 我方、p2_0 敌方。 */
    private val sideOfPet: SideResolver = { petId, _ ->
        when (petId) {
            "p1_0" -> MotionSide.MY
            "p2_0" -> MotionSide.OPP
            else -> null
        }
    }

    @Test
    fun 无事件_空计划() {
        val plan = buildMotionPlan(emptyList(), sideOfPet, timing)
        assertTrue(plan.empty)
        assertTrue(plan.units.isEmpty())
        assertTrue(plan.floats.isEmpty())
        assertEquals(0, plan.endMs)
    }

    @Test
    fun 伤害事件_攻方前冲_受方命中点震动闪白浮字() {
        val plan = buildMotionPlan(
            listOf(ev("damage", "attacker_id" to "p1_0", "defender_id" to "p2_0", "damage" to 128)),
            sideOfPet,
            timing,
        )
        assertEquals(
            listOf(MotionSide.MY to MotionAction.ATTACK_LUNGE, MotionSide.OPP to MotionAction.HIT_SHAKE),
            plan.units.map { it.side to it.action },
        )
        assertEquals("受击在攻击命中点出现", 117, plan.units.first { it.action == MotionAction.HIT_SHAKE }.delayMs)
        assertEquals(listOf(MotionSide.OPP to "-128"), plan.floats.map { it.side to it.text })
        assertEquals(117, plan.floats[0].delayMs)
        assertEquals(1, plan.flashes.size)
        assertEquals(117, plan.flashes[0].delayMs)
        assertEquals(ShakePower.LIGHT, plan.shakes[0].power) // 无 derivation ⇒ normal ⇒ 轻震
    }

    @Test
    fun 状态防御技能_各自独立动作() {
        val status = buildMotionPlan(
            listOf(ev("skill_used", "pet_id" to "p1_0", "skill_name" to "聚能", "category" to "status")),
            sideOfPet,
            timing,
        )
        assertEquals(listOf(MotionSide.MY to MotionAction.STATUS_CAST), status.units.map { it.side to it.action })

        val defense = buildMotionPlan(
            listOf(ev("skill_used", "pet_id" to "p2_0", "skill_name" to "冰墙", "category" to "defense")),
            sideOfPet,
            timing,
        )
        assertEquals(listOf(MotionSide.OPP to MotionAction.GUARD_BRACE), defense.units.map { it.side to it.action })
    }

    @Test
    fun 共鸣魔法_固定单色resonanceCast() {
        val resolver: SideResolver = { _, playerId ->
            when (playerId) {
                "p1" -> MotionSide.MY
                "p2" -> MotionSide.OPP
                else -> null
            }
        }
        val plan = buildMotionPlan(
            listOf(ev("resonance", "player_id" to "p1", "resonance_type" to "evolution_power")),
            resolver,
            timing,
        )
        assertEquals(
            listOf(MotionSide.MY to MotionAction.RESONANCE_CAST),
            plan.units.map { it.side to it.action },
        )
    }

    @Test
    fun 阵亡复活_抖动缩小淡出_升起() {
        val plan = buildMotionPlan(
            listOf(
                ev("faint", "pet_id" to "p2_0"),
                ev("revive", "pet_id" to "p1_0", "hp_after" to 120),
            ),
            sideOfPet,
            timing,
        )
        assertEquals(
            listOf(MotionAction.FAINT_COLLAPSE, MotionAction.REVIVE_RISE),
            plan.units.map { it.action },
        )
    }

    @Test
    fun 换人_单条swapIn() {
        val resolver: SideResolver = { petId, _ ->
            when {
                petId.startsWith("p1_") -> MotionSide.MY
                petId.startsWith("p2_") -> MotionSide.OPP
                else -> null
            }
        }
        val plan = buildMotionPlan(
            listOf(ev("switch", "player_id" to "p1", "old_pet_id" to "p1_0", "new_pet_id" to "p1_1")),
            resolver,
            timing,
        )
        assertEquals(1, plan.beats.size)
        assertEquals(0, plan.beats[0].row)
        assertEquals(listOf(MotionAction.SWAP_IN), plan.beats[0].units.map { it.action })
    }

    @Test
    fun 克制应对成功_重震与counter分级() {
        val superHit = buildMotionPlan(
            listOf(
                ev(
                    "damage", "attacker_id" to "p1_0", "defender_id" to "p2_0", "damage" to 300,
                    "derivation" to mapOf("inputs" to mapOf("typeModifier" to 2)),
                ),
            ),
            sideOfPet,
            timing,
        )
        assertEquals(ShakePower.HEAVY, superHit.shakes[0].power)
        assertEquals(HitTier.SUPER, superHit.flashes[0].tier)

        val counter = buildMotionPlan(
            listOf(
                ev(
                    "damage", "attacker_id" to "p1_0", "defender_id" to "p2_0", "damage" to 90,
                    "is_counter_success" to true,
                ),
            ),
            sideOfPet,
            timing,
        )
        assertEquals(ShakePower.HEAVY, counter.shakes[0].power)
        assertEquals(HitTier.COUNTER, counter.flashes[0].tier)
    }

    @Test
    fun reducedMotion_位移震屏闪白全消失_浮字保留() {
        val plan = buildMotionPlan(
            listOf(
                ev("skill_used", "pet_id" to "p1_0", "category" to "status"),
                ev("damage", "attacker_id" to "p1_0", "defender_id" to "p2_0", "damage" to 128),
                ev("faint", "pet_id" to "p2_0"),
            ),
            sideOfPet,
            timing,
            reducedMotion = true,
        )
        assertTrue("降级后不应有位移动作", plan.units.isEmpty())
        assertTrue("降级后不应震屏", plan.shakes.isEmpty())
        assertTrue("降级后不应闪白", plan.flashes.isEmpty())
        assertEquals("浮字是读数，必须保留", listOf("-128"), plan.floats.map { it.text })
    }

    @Test
    fun 侧别无法判定_不产出动作() {
        val plan = buildMotionPlan(
            listOf(ev("damage", "attacker_id" to "unknown_a", "defender_id" to "unknown_b", "damage" to 50)),
            sideOfPet = { _, _ -> null },
            timing = timing,
        )
        assertTrue(plan.empty)
    }

    @Test
    fun hitTierOf_只认事件里已有的依据() {
        assertEquals(HitTier.NORMAL, hitTierOf(emptyMap()))
        assertEquals(HitTier.RESIST, hitTierOf(mapOf("derivation" to mapOf("inputs" to mapOf("typeModifier" to 0.5)))))
        assertEquals(HitTier.NORMAL, hitTierOf(mapOf("derivation" to mapOf("inputs" to mapOf("typeModifier" to 1)))))
        assertEquals(
            HitTier.COUNTER,
            hitTierOf(mapOf("is_counter_success" to true, "derivation" to mapOf("inputs" to mapOf("typeModifier" to 2)))),
        )
    }

    @Test
    fun 同侧多条浮字_递增错峰序号() {
        val plan = buildMotionPlan(
            listOf(
                ev("status_tick", "pet_id" to "p2_0", "damage" to 12),
                ev("damage", "attacker_id" to "p1_0", "defender_id" to "p2_0", "damage" to 30),
            ),
            sideOfPet,
            timing,
        )
        assertEquals(listOf(0, 1), plan.floats.map { it.index })
    }

    // ── 拍（beat）：与战报横幅对齐 ─────────────────────────────────────────────

    @Test
    fun 拍携带横幅行号_atMs_phase_start不占行() {
        val plan = buildMotionPlan(
            listOf(
                ev("phase_start", "phase_code" to "round_end"),
                ev("skill_used", "pet_id" to "p1_0", "player_id" to "p1", "category" to "status"),
                ev("damage", "attacker_id" to "p1_0", "defender_id" to "p2_0", "damage" to 128),
            ),
            sideOfPet,
            timing,
        )
        assertEquals(2, plan.rowCount)
        assertEquals(
            listOf(0 to 0, 1 to 300),
            plan.beats.map { it.row to it.atMs },
        )
        assertEquals(
            listOf(MotionAction.STATUS_CAST, MotionAction.ATTACK_LUNGE),
            plan.beats.map { it.units[0].action },
        )
        assertEquals(listOf("-128"), plan.beats[1].floats.map { it.text })
        assertEquals(1, plan.beats[1].flashes.size)
        assertEquals(1, plan.beats[1].shakes.size)
    }

    @Test
    fun reducedMotion_拍仍在_浮字按时刻可播() {
        val plan = buildMotionPlan(
            listOf(
                ev("skill_used", "pet_id" to "p1_0", "category" to "status"),
                ev("damage", "attacker_id" to "p1_0", "defender_id" to "p2_0", "damage" to 128),
            ),
            sideOfPet,
            timing,
            reducedMotion = true,
        )
        assertEquals(false, plan.empty)
        assertTrue(plan.units.isEmpty())
        assertEquals("伤害拍只剩浮字，但拍本身必须在", 1, plan.beats.size)
        assertEquals(listOf("-128"), plan.beats[0].floats.map { it.text })
        assertEquals(300, plan.beats[0].atMs)
    }

    // ── 应对编排（ADR-373 用户 2026-11-20 口径） ────────────────────────────────

    @Test
    fun 防御应对攻击_攻击先出_三成插防御_攻击慢放() {
        val plan = buildMotionPlan(
            listOf(
                // 引擎顺序：应对方先手 → 防御 skill_used 在攻击 damage 之前。
                ev(
                    "skill_used", "player_id" to "p1", "pet_id" to "p1_0", "category" to "defense",
                    "is_counter_success" to true, "countered_skill_category" to "physical",
                ),
                ev("damage", "attacker_id" to "p2_0", "defender_id" to "p1_0", "damage" to 50),
            ),
            sideOfPet,
            timing,
        )
        assertEquals(1, plan.beats.size)
        assertEquals(1, plan.beats[0].row)
        val attack = plan.units.first { it.action == MotionAction.ATTACK_LUNGE }
        val guard = plan.units.first { it.action == MotionAction.GUARD_BRACE }
        assertEquals(MotionSide.OPP, attack.side)
        assertEquals(MotionSide.MY, guard.side)
        assertEquals("防御在攻击 30%（260×0.3）插入", 78, guard.delayMs)
        assertEquals(78, attack.slowAtMs)
        assertEquals(0.5f, attack.slowFactor)
        assertEquals("0.3d + 0.7d/0.5 = 1.7d", 442, attack.effectiveDurationMs)
        // 命中反馈在慢放后的攻击峰值：0.3d + (0.45-0.3)d/0.5 = 156ms。
        assertEquals(listOf(MotionSide.MY to "-50"), plan.floats.map { it.side to it.text })
        assertEquals(156, plan.floats[0].delayMs)
        assertEquals(156, plan.flashes[0].delayMs)
        assertEquals(156, plan.shakes[0].delayMs)
    }

    @Test
    fun 攻击应对状态_状态先出_三成插攻击_状态慢放() {
        val plan = buildMotionPlan(
            listOf(
                ev(
                    "damage", "attacker_id" to "p1_0", "defender_id" to "p2_0", "damage" to 90,
                    "is_counter_success" to true, "countered_skill_category" to "status",
                ),
                ev("skill_used", "player_id" to "p2", "pet_id" to "p2_0", "category" to "status"),
            ),
            sideOfPet,
            timing,
        )
        assertEquals(1, plan.beats.size)
        assertEquals(1, plan.beats[0].row)
        val status = plan.units.first { it.action == MotionAction.STATUS_CAST }
        val attack = plan.units.first { it.action == MotionAction.ATTACK_LUNGE }
        assertEquals(MotionSide.OPP, status.side)
        assertEquals(MotionSide.MY, attack.side)
        assertEquals("状态 360 × 30%", 108, attack.delayMs)
        assertEquals(108, status.slowAtMs)
        assertEquals("0.3×360 + 0.7×360/0.5", 612, status.effectiveDurationMs)
        assertEquals(listOf(MotionSide.OPP to "-90"), plan.floats.map { it.side to it.text })
        assertEquals("攻击命中点 108 + 260×0.45", 225, plan.floats[0].delayMs)
    }

    @Test
    fun 状态应对防御_防御先出_三成插状态_防御慢放() {
        val plan = buildMotionPlan(
            listOf(
                ev(
                    "skill_used", "player_id" to "p1", "pet_id" to "p1_0", "category" to "status",
                    "is_counter_success" to true, "countered_skill_category" to "defense",
                ),
                ev("skill_used", "player_id" to "p2", "pet_id" to "p2_0", "category" to "defense"),
            ),
            sideOfPet,
            timing,
        )
        assertEquals(1, plan.beats.size)
        assertEquals(1, plan.beats[0].row)
        val guard = plan.units.first { it.action == MotionAction.GUARD_BRACE }
        val status = plan.units.first { it.action == MotionAction.STATUS_CAST }
        assertEquals(MotionSide.OPP, guard.side)
        assertEquals(MotionSide.MY, status.side)
        assertEquals("防御 300 × 30%", 90, status.delayMs)
        assertEquals(90, guard.slowAtMs)
        assertEquals("0.3×300 + 0.7×300/0.5", 510, guard.effectiveDurationMs)
        assertTrue("无伤害，不出浮字", plan.floats.isEmpty())
    }

    @Test
    fun 被应对技能被打断_用counteredSkillCategory合成动作() {
        val plan = buildMotionPlan(
            listOf(
                ev(
                    "skill_used", "player_id" to "p1", "pet_id" to "p1_0", "category" to "defense",
                    "is_counter_success" to true, "countered_skill_category" to "physical",
                ),
            ),
            sideOfPet,
            timing,
        )
        assertEquals(1, plan.beats.size)
        assertEquals(0, plan.beats[0].row)
        assertEquals(
            listOf(
                Triple(MotionSide.OPP, MotionAction.ATTACK_LUNGE, 0),
                Triple(MotionSide.MY, MotionAction.GUARD_BRACE, 78),
            ),
            plan.units.map { Triple(it.side, it.action, it.delayMs) },
        )
        assertEquals(78, plan.units[0].slowAtMs)
        assertEquals(442, plan.units[0].effectiveDurationMs)
    }

    @Test
    fun 旧数据缺counteredSkillCategory_用被应对事件反推() {
        val plan = buildMotionPlan(
            listOf(
                ev("skill_used", "player_id" to "p1", "pet_id" to "p1_0", "category" to "defense", "is_counter_success" to true),
                ev("damage", "attacker_id" to "p2_0", "defender_id" to "p1_0", "damage" to 50),
            ),
            sideOfPet,
            timing,
        )
        assertEquals(1, plan.beats.size)
        assertEquals(1, plan.beats[0].row)
        assertEquals(78, plan.units.first { it.action == MotionAction.GUARD_BRACE }.delayMs)
        assertEquals(78, plan.units.first { it.action == MotionAction.ATTACK_LUNGE }.slowAtMs)
    }

    @Test
    fun 应对场景endMs_覆盖慢放动作与命中浮字() {
        val plan = buildMotionPlan(
            listOf(
                ev(
                    "skill_used", "player_id" to "p1", "pet_id" to "p1_0", "category" to "defense",
                    "is_counter_success" to true, "countered_skill_category" to "physical",
                ),
                ev("damage", "attacker_id" to "p2_0", "defender_id" to "p1_0", "damage" to 50),
            ),
            sideOfPet,
            timing,
        )
        // row1 atMs=300；慢放攻击 442ms；命中浮字 156+900=1056ms ⇒ endMs≥1356。
        assertTrue("endMs=${plan.endMs} 应覆盖慢放动作与浮字", plan.endMs >= 1356)
        assertEquals(2, plan.rowCount)
    }

    // ── 真实链路回归锁：本地引擎扁平事件形状 ──────────────────────────────────────

    @Test
    fun 真实链路_本地引擎扁平事件_计划非空() {
        val events = listOf(
            ev("phase_start", "phase_code" to "before_move", "phase_label" to "出手前"),
            ev("skill_used", "player_id" to 0, "pet_id" to "雷伊_0", "skill_name" to "瞬雷千斩", "category" to "status"),
            ev(
                "damage",
                "attacker_id" to "雷伊_0", "defender_id" to "熔岩兽_0", "skill_name" to "瞬雷千斩",
                "damage" to 210, "defender_hp_after" to 120, "hit_count" to 1, "is_counter_success" to false,
            ),
        )
        val sideOf = buildSideOfPet(
            myPets = listOf(SidePetLike(id = "101", name = "雷伊")),
            oppPets = listOf(SidePetLike(id = "201", name = "熔岩兽")),
            playerSides = mapOf("0" to MotionSide.MY, "1" to MotionSide.OPP),
        )
        val plan = buildMotionPlan(events, sideOf, timing)
        assertEquals("扁平事件经真实判侧必须仍能产出动效", false, plan.empty)
        assertEquals(
            listOf(0 to "MY:STATUS_CAST", 1 to "MY:ATTACK_LUNGE, OPP:HIT_SHAKE"),
            plan.beats.map { it.row to it.units.joinToString { u -> "${u.side}:${u.action}" } },
        )
        assertEquals(listOf(MotionSide.OPP to "-210"), plan.beats[1].floats.map { it.side to it.text })
    }

    // ── 判侧单点（buildSideOfPet）────────────────────────────────────────────────

    @Test
    fun 判侧_两套id口径都登记() {
        val sideOf = buildSideOfPet(
            myPets = listOf(SidePetLike(id = "101", name = "雷伊")),
            oppPets = listOf(SidePetLike(id = "201", name = "熔岩兽")),
        )
        assertEquals(MotionSide.MY, sideOf("101", null))
        assertEquals(MotionSide.OPP, sideOf("201", null))
        assertEquals(MotionSide.MY, sideOf("雷伊_0", null))
        assertEquals(MotionSide.OPP, sideOf("熔岩兽_0", null))
        assertNull(sideOf("谁_1", null))
    }

    @Test
    fun 判侧_镜像同名同槽冲突_判不出() {
        val sideOf = buildSideOfPet(
            myPets = listOf(SidePetLike(id = "1", name = "雷伊")),
            oppPets = listOf(SidePetLike(id = "2", name = "雷伊")),
        )
        assertNull(sideOf("雷伊_0", null))
        assertEquals(MotionSide.MY, sideOf("1", null))
        assertEquals(MotionSide.OPP, sideOf("2", null))
    }

    @Test
    fun 判侧_真值舞台无真实槽位_按名字兜底() {
        val sideOf = buildSideOfPet(
            myPets = listOf(SidePetLike(id = "truth-0-雷伊", name = "雷伊")),
            oppPets = listOf(SidePetLike(id = "truth-0-熔岩兽", name = "熔岩兽")),
        )
        assertEquals(MotionSide.MY, sideOf("雷伊_3", null))
        assertEquals(MotionSide.OPP, sideOf("熔岩兽_5", null))
        assertNull(sideOf("不存在的精灵_3", null))
    }

    @Test
    fun 判侧_playerId优先于id表() {
        val sideOf = buildSideOfPet(
            myPets = listOf(SidePetLike(id = "101", name = "雷伊")),
            oppPets = listOf(SidePetLike(id = "201", name = "熔岩兽")),
            playerSides = mapOf("p1" to MotionSide.MY, "p2" to MotionSide.OPP),
        )
        assertEquals(MotionSide.MY, sideOf("任意pet", "p1"))
        assertEquals(MotionSide.OPP, sideOf("任意pet", "p2"))
        assertNull(sideOf("雷伊_0", "陌生人"))
    }

    // ── 共鸣文案归一（ADR-373 顺手修复） ─────────────────────────────────────────

    @Test
    fun 共鸣文案_snake_case归一() {
        assertEquals("愿力强化", resonanceTypeLabel("willpower_enhance"))
        assertEquals("进化之力", resonanceTypeLabel("evolution_power"))
        assertEquals("光合治愈", resonanceTypeLabel("photosynthesis_heal"))
        assertEquals("愿力强化", resonanceTypeLabel("willpowerEnhance"))
        assertEquals("未知", resonanceTypeLabel("未知"))
    }
}
