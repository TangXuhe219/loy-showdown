package com.loyshowdown.feature.battleui

import com.loyshowdown.core.data.model.PetForm
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * AI 随机组队采样器形态口径测试（2026-10-15 用户反馈「AI 选精灵总是非最高阶的精灵」）。
 *
 * 口径：链级收敛（每链常驻最高阶、排除首领形态）后随机取 size 只——修复前
 * `distinctBy` 保链内首条（基础形态恒入队）；同链不得重复（家族唯一）。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class AiRandomTeamSamplerTest {

    private fun pet(
        id: String,
        familyId: String,
        stage: Int,
        formType: String = "default",
    ): PetForm = PetForm(
        id = id,
        pokedexNo = 1,
        petName = id,
        formName = "",
        primaryType = "normal",
        secondaryType = null,
        hp = 100,
        attack = 50,
        magicAttack = 50,
        defense = 50,
        magicDefense = 50,
        speed = 50,
        traitName = null,
        leaderTraitName = null,
        familyId = familyId,
        evolutionStage = stage,
        formType = formType,
    )

    @Test
    fun `AI 队只出链最高阶 - 不出基础中间阶`() {
        val pets = listOf(
            pet("st1_a", "chain_a", 1),
            pet("st2_a", "chain_a", 2),
            pet("st3_a", "chain_a", 3),
            pet("st1_b", "chain_b", 1),
            pet("st1_c", "chain_c", 1),
            pet("st2_c", "chain_c", 2),
        )
        repeat(50) {
            val team = AiRandomTeamSampler.sample(pets, size = 3)
            assertEquals(3, team.size)
            val ids = team.map { it.id }
            assertTrue("低阶形态入队: $ids", "st1_a" !in ids && "st2_a" !in ids && "st1_c" !in ids)
            assertTrue("st3_a 应可入队: $ids", ids.contains("st3_a"))
        }
    }

    @Test
    fun `首领形态不入队`() {
        val pets = listOf(
            pet("base_x", "chain_x", 1),
            pet("leader_only", "chain_y", 2, formType = "leader"),
            pet("base_z", "chain_z", 1),
        )
        repeat(50) {
            val ids = AiRandomTeamSampler.sample(pets, size = 2).map { it.id }
            assertTrue("首领形态入队: $ids", "leader_only" !in ids)
        }
    }

    @Test
    fun `同链只出一只 - 链级家族唯一`() {
        val pets = listOf(
            pet("st1_a", "chain_a", 1),
            pet("st3_a", "chain_a", 3),
            pet("st1_b", "chain_b", 1),
            pet("st1_d", "chain_d", 1),
            pet("st1_e", "chain_e", 1),
        )
        repeat(50) {
            val team = AiRandomTeamSampler.sample(pets, size = 4)
            assertEquals(4, team.size)
            assertEquals(4, team.map { AiRandomTeamSampler.familyKeyOf(it) }.distinct().size)
        }
    }

    @Test
    fun `候选不足时返回全部收敛结果`() {
        val pets = listOf(
            pet("st1_a", "chain_a", 1),
            pet("st3_a", "chain_a", 3),
        )
        val team = AiRandomTeamSampler.sample(pets, size = 6)
        assertEquals(listOf("st3_a"), team.map { it.id })
    }
}
