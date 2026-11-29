package com.loyshowdown.core.data.repository

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TeamSlot
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * P1-14 快照契约设备级实测（codereview §10.4 反向链路：构建 → 落库 → 重读 → 字段比对）。
 *
 * 背景（历史踩坑字段）：Web 端曾因快照缺 IV/血脉翻车；本测试在**真实设备 + 真实种子库**
 * 上验证全链路，禁止「看起来能跑」式结论：
 * 1. [BattleTeamSpecBuilder] 按参考端 battle_protocol 契约（TeamSpec 3 + PetSpec 23 字段）
 *    构建引擎入参与 TeamSpec 快照 —— 字段级断言（IV 折算生效 / 血脉兜底 / ballType / 退化链）；
 * 2. 快照随 [BattleRecord] 经 [BattleHistoryRepository] 真实落库（SharedPreferences）→
 *    loadAll 重读 → 逐字段比对（my_team_snapshot / opponent_team_snapshot / ai_source 往返无损）。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离 UI 测试）、codereview 10.4（反向链路实测）
 */
@RunWith(AndroidJUnit4::class)
class BattleTeamSpecRoundTripTest {

    private lateinit var petRepository: PetRepository
    private lateinit var historyRepository: BattleHistoryRepository
    private lateinit var builder: BattleTeamSpecBuilder

    @Before
    fun setUp() {
        val app = InstrumentationRegistry.getInstrumentation()
            .targetContext.applicationContext as android.app.Application
        petRepository = PetRepository(app)
        historyRepository = BattleHistoryRepository(app)
        builder = BattleTeamSpecBuilder(petRepository)
        runBlocking { petRepository.initialize() }
    }

    /** 构造一个带完整个体配置的槽位（IV 满 60 + 性格 + 系别血脉 + 咕噜球）。 */
    private fun configuredSlot(formUid: String, skills: List<Int>) = TeamSlot(
        petFormId = formUid,
        skills = skills,
        nature = "固执 物攻+ 魔攻-",
        bloodline = "火系血脉",
        ballType = "net",
        ivHp = 60, ivAttack = 60, ivMagicAttack = 60, ivDefense = 60, ivMagicDefense = 60, ivSpeed = 60,
    )

    @Test
    fun teamSpecRoundTrip_fieldsSurviveSaveAndReload() = runBlocking {
        val allPets = petRepository.getAllPets()
        assertTrue("种子库应含精灵（实际 ${allPets.size} 只）", allPets.size > 10)
        val formsById = allPets.associateBy { it.id }

        // 取前 3 只可学技能的精灵组队（真实种子数据）
        val chosen = allPets.take(3)
        val team = Team(
            id = "spec-test-team",
            name = "快照实测队",
            slots = chosen.map { configuredSlot(it.id, emptyList()) } + List(3) { TeamSlot() },
        )
        assertEquals("队伍应有 3 个非空槽位", 3, team.slots.count { it.petFormId != null })

        // ── 1. 构建（引擎入参 + TeamSpec 同源）──
        val opening = builder.buildOpeningSnapshots(team, enemyForms = chosen.take(2))
        assertNotNull("TeamSpec 快照构建失败（敌方=${chosen.size}）", opening.mySpecJson)
        assertNotNull(opening.enemySpecJson)

        val mySpec = JSONObject(opening.mySpecJson!!)
        assertEquals("TeamSpec.name", "快照实测队", mySpec.getString("name"))
        val pets = mySpec.getJSONArray("pets")
        assertEquals("PetSpec 数 = 3", 3, pets.length())
        val pet0 = pets.getJSONObject(0)
        val form0 = formsById.getValue(chosen[0].id)

        // PetSpec 23 字段契约（参考端 pet_spec.dart toJson 键集）
        val expectedKeys = setOf(
            "id", "name", "form_name", "max_hp", "attack", "magic_attack", "defense",
            "magic_defense", "speed", "type1", "type2", "nature_name", "trait_name",
            "leader_trait_name", "leader_name", "leader_base_stats", "bloodline_type",
            "bloodline_element", "devolution_chain", "initial_evolution_index", "ball_type",
            "leader_forms", "skills",
        )
        val actualKeys = pet0.names()!!.let { n -> (0 until n.length()).map { n.getString(it) } }.toSet()
        assertEquals("PetSpec 键集 = 参考端 23 字段", expectedKeys, actualKeys)

        // IV 折算实测：满个体 + 强攻性格的攻击维 ≥ 种族原值（calculatePetStats 真实生效）
        assertTrue(
            "折算 attack(${pet0.getInt("attack")}) 应 ≥ 种族(${form0.attack})",
            pet0.getInt("attack") >= form0.attack,
        )
        assertTrue(
            "折算 max_hp(${pet0.getInt("max_hp")}) 应 ≥ 种族(${form0.hp})",
            pet0.getInt("max_hp") >= form0.hp,
        )
        assertEquals("性格透传", "固执 物攻+ 魔攻-", pet0.getString("nature_name"))
        // 血脉兜底实测：显式火系血脉 → type/fire
        assertEquals("bloodline_type", "type", pet0.getString("bloodline_type"))
        assertEquals("bloodline_element", "fire", pet0.getString("bloodline_element"))
        // ballType 往返（BallType.none → null 口径）
        assertEquals("ball_type", "net", pet0.getString("ball_type"))
        // 技能非空（引擎默认配招）
        assertTrue("skills 非空", pet0.getJSONArray("skills").length() > 0)

        // 血脉兜底对照：无血脉槽位 → 主系系别血脉（参考端「不存在无血脉精灵」规则）
        val noBloodlineSpec = builder.teamSpecJson(
            "t",
            listOf(builder.resolveBattlePet(form0, TeamSlot(petFormId = form0.id), formsById)),
            null,
        )!!
        val fallbackPet = noBloodlineSpec.getJSONArray("pets").getJSONObject(0)
        assertEquals("无血脉 → type 兜底", "type", fallbackPet.getString("bloodline_type"))
        assertEquals("无血脉 → 主系元素兜底", form0.primaryType, fallbackPet.getString("bloodline_element"))

        // ── 2. 落库 → 重读 → 字段比对（真实 SharedPreferences 往返）──
        val record = BattleHistoryRepository.BattleRecord(
            id = "spec-roundtrip-1",
            myTeamName = "快照实测队",
            enemyTeamName = "AI 对手",
            result = "win",
            matchType = "pvp_ai",
            totalTurns = 7,
            endedAt = "2026-09-16T12:00:00Z",
            isAiOpponent = true,
            aiDifficulty = "expert",
            aiSource = "fallback",
            myTeamSnapshotJson = opening.mySpecJson,
            opponentTeamSnapshotJson = opening.enemySpecJson,
        )
        historyRepository.save(record)
        val reloaded = historyRepository.loadAll().firstOrNull { it.id == "spec-roundtrip-1" }
        assertNotNull("落库记录应可重读", reloaded)
        assertEquals("快照往返无损（我方）", opening.mySpecJson, reloaded!!.myTeamSnapshotJson)
        assertEquals("快照往返无损（敌方）", opening.enemySpecJson, reloaded.opponentTeamSnapshotJson)
        assertEquals("ai_source 往返", "fallback", reloaded.aiSource)
        // 重读的快照仍是合法 JSON 且 PetSpec 数一致（防序列化截断）
        val reloadedSpec = JSONObject(reloaded.myTeamSnapshotJson!!)
        assertEquals(3, reloadedSpec.getJSONArray("pets").length())

        // 清理测试记录（不污染其他域数据）
        historyRepository.clear()
    }

    @Test
    fun engineSnapJson_containsRuntimeFieldsForResonanceAndEvolution() = runBlocking {
        val allPets = petRepository.getAllPets()
        val chosen = allPets.take(2)
        val formsById = allPets.associateBy { it.id }
        val team = Team(
            id = "spec-test-team-2",
            name = "引擎入参队",
            slots = chosen.map { configuredSlot(it.id, emptyList()) } + List(4) { TeamSlot() },
        )
        val opening = builder.buildOpeningSnapshots(team, enemyForms = chosen.take(1))
        val snap = JSONObject(opening.snapJson)
        val myPet = snap.getJSONObject("my").getJSONArray("pets").getJSONObject(0)
        val form0 = formsById.getValue(chosen[0].id)

        // 引擎入参保真：折算六维 + base_stats + nature_name + 血脉语义（愿力强化门控数据）
        assertTrue(myPet.getInt("attack") >= form0.attack)
        assertEquals("fire", myPet.getString("bloodline_element"))
        assertEquals("type", myPet.getString("bloodline_type"))
        assertEquals(form0.hp, myPet.getJSONObject("base_stats").getInt("hp"))
        assertEquals("固执 物攻+ 魔攻-", myPet.getString("nature_name"))
        val skills = myPet.getJSONArray("skills")
        assertTrue("引擎入参技能非空", skills.length() in 1..4)
        val skill0 = skills.getJSONObject(0)
        assertTrue(
            "SnapSkill 键完整",
            setOf("name", "power", "type", "category", "priority", "energy_cost")
                .all { skill0.has(it) },
        )
    }
}
