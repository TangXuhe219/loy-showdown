package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 进化链收敛池单元测试（2026-10-15 用户反馈「AI 选精灵总是非最高阶的精灵」）。
 *
 * 口径：每链只留常驻最高阶（evolutionStage 最大）、排除首领形态（formType='leader'，
 * 战斗内临时进化不可携带）；平阶取先出现者；空 familyId 退化形态 id 隔离。
 * 跨端对齐：镜像 Web `chainFinalFamilies`（petCatalog.ts）。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class ChainFinalFormsTest {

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
    fun `每链只留最高阶 - 低阶形态不入池`() {
        val result = ChainFinalForms.of(
            listOf(
                pet("st1_a", "chain_a", 1),
                pet("st2_a", "chain_a", 2),
                pet("st3_a", "chain_a", 3),
                pet("st1_b", "chain_b", 1),
            ),
        )
        assertEquals(listOf("st3_a", "st1_b"), result.map { it.id })
    }

    @Test
    fun `首领形态永不入池 - 即便阶段更高`() {
        val result = ChainFinalForms.of(
            listOf(
                pet("base_x", "chain_x", 1),
                pet("leader_x", "chain_x", 3, formType = "leader"),
                pet("base_y", "chain_y", 1),
            ),
        )
        assertEquals(listOf("base_x", "base_y"), result.map { it.id })
    }

    @Test
    fun `平阶取先出现者 - 分支进化多顶点确定性`() {
        val result = ChainFinalForms.of(
            listOf(
                pet("branch_1", "chain_c", 3),
                pet("branch_2", "chain_c", 3),
                pet("mid", "chain_c", 2),
            ),
        )
        assertEquals(listOf("branch_1"), result.map { it.id })
    }

    @Test
    fun `空 familyId 退化形态 id 隔离 - 不同家族不误并`() {
        val result = ChainFinalForms.of(
            listOf(
                pet("orphan_1", "", 1),
                pet("orphan_2", "", 2),
                pet("normal", "chain_d", 1),
            ),
        )
        assertEquals(listOf("orphan_1", "orphan_2", "normal"), result.map { it.id })
    }

    @Test
    fun `输出保持输入插入序`() {
        val result = ChainFinalForms.of(
            listOf(
                pet("first", "chain_1", 1),
                pet("second", "chain_2", 1),
                pet("second_low", "chain_2", 1),
            ),
        )
        assertEquals(listOf("first", "second"), result.map { it.id })
    }
}
