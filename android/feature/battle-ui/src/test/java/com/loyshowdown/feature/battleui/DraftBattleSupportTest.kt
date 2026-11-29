package com.loyshowdown.feature.battleui

import com.google.gson.JsonParser
import com.loyshowdown.core.data.model.PetForm
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ADR-113 选秀反制模式纯逻辑单测（P4 Android 批 · L2-004 脱离平台单测）：
 * - [AiRandomTeamSampler]：AI 随机组队链级家族唯一（§2.5 既有缺陷修复的回归锁）；
 * - [DraftBattleSupport]：快照 lives 注入 / wiki 配装换算 / 满个体与自选天分口径。
 */
class DraftBattleSupportTest {

    // ── 家族唯一采样（ADR-113 §2.5 修复回归锁） ────────────────

    private fun form(uid: String, familyId: String, dex: Int = 1) = PetForm(
        id = uid,
        pokedexNo = dex,
        petName = "pet-$uid",
        formName = "",
        primaryType = "fire",
        secondaryType = null,
        hp = 100, attack = 100, magicAttack = 100, defense = 100, magicDefense = 100, speed = 100,
        traitName = null,
        leaderTraitName = null,
        familyId = familyId,
    )

    @Test
    fun `sampler dedups same family pets`() {
        // 同家族 3 只（进化链）+ 异家族 3 只 → 采样至多各家族 1 只。
        val pets = listOf(
            form("a1", "family_1", 1),
            form("a2", "family_1", 1),
            form("a3", "family_1", 1),
            form("b1", "family_2", 2),
            form("b2", "family_2", 2),
            form("c1", "family_3", 3),
        )
        val sampled = AiRandomTeamSampler.sample(pets, size = 6)
        assertEquals(3, sampled.size)
        // 链级唯一：每家族至多 1 只（修复前 shuffled().take(6) 可同链重复）。
        assertEquals(sampled.map { it.familyId }.distinct().size, sampled.size)
    }

    @Test
    fun `sampler blank family falls back to form uid isolation`() {
        // familyId 数据缺口（空串）：不同精灵不被误并为同家族（Web chainKeyOf 兜底同口径）。
        val pets = listOf(
            form("x1", "", 10),
            form("x2", "", 11),
        )
        assertEquals(2, AiRandomTeamSampler.sample(pets, size = 6).size)
        // 同一精灵多形态（familyId 空但 uid 不同）——按 uid 隔离不折叠。
        assertTrue(AiRandomTeamSampler.sample(pets, 6).distinctBy { it.id }.size == 2)
    }

    // ── 快照 lives 注入（ADR-113 §2.1 固定 2 命格） ─────────────

    @Test
    fun `inject lives writes both sides and keeps pets`() {
        val snap = """{"my":{"pets":[{"name":"A"}],"resonance_magic":"x"},"enemy":{"pets":[{"name":"B"}]}}"""
        val out = DraftBattleSupport.injectLivesIntoSnapshot(snap, 2)
        val root = JsonParser.parseString(out).asJsonObject
        assertEquals(2, root.getAsJsonObject("my").get("lives").asInt)
        assertEquals(2, root.getAsJsonObject("enemy").get("lives").asInt)
        // 既有字段保真（pets/共鸣魔法不丢）。
        assertEquals("A", root.getAsJsonObject("my").getAsJsonArray("pets")[0].asJsonObject.get("name").asString)
        assertEquals("x", root.getAsJsonObject("my").get("resonance_magic").asString)
        assertEquals("B", root.getAsJsonObject("enemy").getAsJsonArray("pets")[0].asJsonObject.get("name").asString)
    }

    @Test
    fun `inject lives is idempotent`() {
        val once = DraftBattleSupport.injectLivesIntoSnapshot("""{"my":{},"enemy":{}}""", 2)
        val twice = DraftBattleSupport.injectLivesIntoSnapshot(once, 2)
        assertEquals(once, twice)
    }

    // ── wiki 配装换算 ───────────────────────────────────────────

    @Test
    fun `talent stats map snake keys to slot iv keys`() {
        val keys = DraftBattleSupport.talentStatsToIvKeys(listOf("hp", "magic_attack", "unknown", "speed"))
        assertEquals(setOf("hp", "magicAttack", "speed"), keys)
    }

    @Test
    fun `bloodline slot value resolves known types and drops specials`() {
        assertEquals("草系血脉", DraftBattleSupport.bloodlineSlotValueOf("草"))
        assertEquals("首领血脉", DraftBattleSupport.bloodlineSlotValueOf("首领"))
        // 特殊血脉（引擎不下发）→ null；空白 → null。
        assertNull(DraftBattleSupport.bloodlineSlotValueOf("奇异"))
        assertNull(DraftBattleSupport.bloodlineSlotValueOf(null))
    }

    // ── 槽位物化（满个体 / 自选天分口径，Web balancedIvs 同语义） ──

    @Test
    fun `empty iv keys yield full six iv sixty`() {
        val slot = DraftBattleSupport.toTeamSlot("uid", nature = null, ivKeys = emptySet(), bloodline = null, skillIds = listOf(1, 2))
        assertEquals(60, slot.ivHp)
        assertEquals(60, slot.ivAttack)
        assertEquals(60, slot.ivMagicAttack)
        assertEquals(60, slot.ivDefense)
        assertEquals(60, slot.ivMagicDefense)
        assertEquals(60, slot.ivSpeed)
        assertEquals(listOf(1, 2), slot.skills)
        assertEquals("uid", slot.petFormId)
    }

    @Test
    fun `selected iv keys yield sixty and others zero`() {
        val slot = DraftBattleSupport.toTeamSlot(
            "uid",
            nature = "胆小 速度+ 物攻-",
            ivKeys = setOf("speed", "hp"),
            bloodline = "火系血脉",
            skillIds = emptyList(),
        )
        assertEquals(60, slot.ivSpeed)
        assertEquals(60, slot.ivHp)
        assertEquals(0, slot.ivAttack)
        assertEquals(0, slot.ivMagicAttack)
        assertEquals(0, slot.ivDefense)
        assertEquals(0, slot.ivMagicDefense)
        assertEquals("胆小 速度+ 物攻-", slot.nature)
        assertEquals("火系血脉", slot.bloodline)
        assertFalse(slot.skills.isNotEmpty())
        assertTrue(slot.skills.isEmpty())
    }

    /** AI 共鸣魔法（2026-10-15 拍板「AI 侧需要带」）：确定性、三型内、注入 enemy 侧。 */
    @Test
    fun `enemy resonance magic deterministic and injected into enemy side`() {
        val names = setOf("光合治愈", "愿力强化", "进化之力")
        for (coreId in listOf("v2:1-2-3", "v2:100-200-300", "", "x")) {
            val a = DraftBattleSupport.enemyResonanceMagicFor(coreId)
            assertEquals("同 coreId 须稳定：$coreId", a, DraftBattleSupport.enemyResonanceMagicFor(coreId))
            assertTrue("须为三型之一：$a", a in names)
        }
        val snap = """{"my":{"pets":[]},"enemy":{"pets":[]}}"""
        val out = DraftBattleSupport.injectEnemyResonanceMagic(snap, "愿力强化")
        assertTrue("须含 enemy resonance_magic：$out", out.contains("\"resonance_magic\":\"愿力强化\""))
        assertTrue("my 侧不受影响：$out", out.contains("\"my\""))
    }
}
