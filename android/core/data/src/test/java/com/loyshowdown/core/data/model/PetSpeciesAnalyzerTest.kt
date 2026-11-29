package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 物种级进化链分析器单元测试。
 *
 * 跨端对齐：镜像 Flutter 参考端 `lib/providers/pet_provider.dart` 的家族分析（验收基准），
 * 以及 Web `data/petCatalog.ts` 的 `isChainFinal` / `hasLeaderForm` 口径。
 *
 * 本测试锁定 2026-09-14 修复的「最高阶判定」语义（技能图鉴「仅显示最高阶」误含非最高阶形态的根因）：
 * 1. 物种阶段取**默认常驻形态**（排除首领形态）的 `evolutionStage`；
 * 2. 按**非空** `familyId`（进化链）分组取链内最大阶段，链顶点物种才计入；
 * 3. 「物种含首领形态」时该物种整体计入（首领由链顶进化而来）；
 * 4. 空 `familyId` 物种不参与家族分析 → 恒非最高阶。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class PetSpeciesAnalyzerTest {

    // ── 构造辅助 ──

    /** 形态工厂（仅填分析所需字段，其余走默认值）。 */
    private fun makeForm(
        id: String,
        pokedexNo: Int,
        petName: String = "测试精灵",
        formName: String = "",
        formType: String = "default",
        familyId: String = "",
        evolutionStage: Int = 0,
        evolvesFromUid: String? = null,
    ): PetForm = PetForm(
        id = id,
        pokedexNo = pokedexNo,
        petName = petName,
        formName = formName,
        primaryType = "normal",
        secondaryType = null,
        hp = 80,
        attack = 80,
        magicAttack = 80,
        defense = 80,
        magicDefense = 80,
        speed = 80,
        traitName = null,
        leaderTraitName = null,
        isLeaderForm = formType == "leader",
        formType = formType,
        familyId = familyId,
        evolutionStage = evolutionStage,
        evolvesFromUid = evolvesFromUid,
    )

    // ── defaultFormOf ──

    @Test
    fun `defaultFormOf 优先 formType 为 default 的形态（而非 id 序）`() {
        val variant = makeForm(id = "form_a", pokedexNo = 1, formType = "variant", evolutionStage = 1)
        val default = makeForm(id = "form_z", pokedexNo = 1, formType = "default", evolutionStage = 2)

        assertEquals("应选中 formType=default 的形态，与 id 升序无关", default, PetSpeciesAnalyzer.defaultFormOf(listOf(variant, default)))
    }

    @Test
    fun `defaultFormOf 排除首领形态`() {
        val leader = makeForm(id = "form_a", pokedexNo = 1, formType = "leader", evolutionStage = 9)
        val default = makeForm(id = "form_z", pokedexNo = 1, formType = "default", evolutionStage = 2)

        assertEquals("常驻形态不应取首领形态", default, PetSpeciesAnalyzer.defaultFormOf(listOf(leader, default)))
    }

    @Test
    fun `defaultFormOf 全部首领形态时退化为任意形态`() {
        val leader = makeForm(id = "form_a", pokedexNo = 1, formType = "leader")

        assertEquals("无常驻形态时退化为首个形态", leader, PetSpeciesAnalyzer.defaultFormOf(listOf(leader)))
    }

    @Test
    fun `defaultFormOf 空列表返回 null`() {
        assertNull("无形态应返回 null", PetSpeciesAnalyzer.defaultFormOf(emptyList()))
    }

    // ── highestStagePokedexNos ──

    @Test
    fun `highestStagePokedexNos 仅链顶点计入（family_41 三阶链）`() {
        // 对齐真实数据：99 小草虫 st1 → 100 草衣虫 st2 → 101 花衣蝶 st3
        val allPets = listOf(
            makeForm(id = "form_1", pokedexNo = 99, familyId = "family_41", evolutionStage = 1),
            makeForm(id = "form_2", pokedexNo = 100, familyId = "family_41", evolutionStage = 2),
            makeForm(id = "form_3", pokedexNo = 101, familyId = "family_41", evolutionStage = 3),
        )

        assertEquals("仅链顶点（101）应计入最高阶", setOf(101), PetSpeciesAnalyzer.highestStagePokedexNos(allPets))
    }

    @Test
    fun `highestStagePokedexNos 含首领形态的物种整体计入`() {
        // 200 阶段 2（非链顶点）但含首领形态 → 计入；201 为链顶点 → 计入
        val allPets = listOf(
            makeForm(id = "form_1", pokedexNo = 200, familyId = "family_7", evolutionStage = 2),
            makeForm(id = "form_2", pokedexNo = 200, formType = "leader", familyId = "family_7", evolutionStage = 3),
            makeForm(id = "form_3", pokedexNo = 201, familyId = "family_7", evolutionStage = 3),
        )

        assertEquals(
            "含首领形态的物种（200）应与链顶点（201）一并计入",
            setOf(200, 201),
            PetSpeciesAnalyzer.highestStagePokedexNos(allPets),
        )
    }

    @Test
    fun `highestStagePokedexNos 首领形态的高阶段不抬升物种阶段`() {
        // 首领形态 stage 9 远超常驻形态 2：物种阶段须取常驻形态（2），
        // 故 202（阶段 3）仍为链顶点，且 200 因「含首领形态」计入
        val allPets = listOf(
            makeForm(id = "form_1", pokedexNo = 200, familyId = "family_8", evolutionStage = 2),
            makeForm(id = "form_2", pokedexNo = 200, formType = "leader", familyId = "family_8", evolutionStage = 9),
            makeForm(id = "form_3", pokedexNo = 202, familyId = "family_8", evolutionStage = 3),
        )

        assertEquals(
            "首领形态的阶段不应参与 maxStage 计算",
            setOf(200, 202),
            PetSpeciesAnalyzer.highestStagePokedexNos(allPets),
        )
    }

    @Test
    fun `highestStagePokedexNos 空 familyId 物种不参与（恒非最高阶）`() {
        val allPets = listOf(
            makeForm(id = "form_1", pokedexNo = 300, familyId = "", evolutionStage = 1),
            makeForm(id = "form_2", pokedexNo = 301, familyId = "", evolutionStage = 3),
        )

        assertEquals("空 familyId 物种不参与家族分析", emptySet<Int>(), PetSpeciesAnalyzer.highestStagePokedexNos(allPets))
    }

    @Test
    fun `highestStagePokedexNos 单物种非空 familyId 且自身为链顶点时计入`() {
        val allPets = listOf(makeForm(id = "form_1", pokedexNo = 400, familyId = "family_9", evolutionStage = 1))

        assertEquals(setOf(400), PetSpeciesAnalyzer.highestStagePokedexNos(allPets))
    }

    @Test
    fun `highestStagePokedexNos 多条进化链互不影响`() {
        val allPets = listOf(
            makeForm(id = "form_1", pokedexNo = 1, familyId = "family_a", evolutionStage = 1),
            makeForm(id = "form_2", pokedexNo = 2, familyId = "family_a", evolutionStage = 2),
            makeForm(id = "form_3", pokedexNo = 3, familyId = "family_b", evolutionStage = 1),
            makeForm(id = "form_4", pokedexNo = 4, familyId = "family_b", evolutionStage = 2),
        )

        assertEquals(setOf(2, 4), PetSpeciesAnalyzer.highestStagePokedexNos(allPets))
    }

    @Test
    fun `highestStagePokedexNos 同物种多形态按默认形态取阶段`() {
        // pokedexNo 500 含 variant（阶段 3）与 default（阶段 1）；物种阶段应取 default=1
        // family_c: 500(st1) 与 501(st1) 并列 → 两者均为链顶点
        val allPets = listOf(
            makeForm(id = "form_1", pokedexNo = 500, formType = "default", familyId = "family_c", evolutionStage = 1),
            makeForm(id = "form_2", pokedexNo = 500, formType = "variant", familyId = "family_c", evolutionStage = 3),
            makeForm(id = "form_3", pokedexNo = 501, familyId = "family_c", evolutionStage = 1),
        )

        assertEquals(
            "物种阶段应取默认常驻形态（st1），与 501 并列 → 均为顶点",
            setOf(500, 501),
            PetSpeciesAnalyzer.highestStagePokedexNos(allPets),
        )
    }

    @Test
    fun `highestStagePokedexNos 空输入返回空集`() {
        assertEquals(emptySet<Int>(), PetSpeciesAnalyzer.highestStagePokedexNos(emptyList()))
    }

    // ── analyzeSpecies ──（2026-09-18 新增：图鉴页与选择弹层共用的聚合 API）

    @Test
    fun `analyzeSpecies 按图鉴号升序且每物种一条`() {
        val allPets = listOf(
            makeForm(id = "form_2", pokedexNo = 101, formType = "variant", familyId = "family_41", evolutionStage = 3),
            makeForm(id = "form_1", pokedexNo = 99, familyId = "family_41", evolutionStage = 1),
        )

        val result = PetSpeciesAnalyzer.analyzeSpecies(allPets)

        assertEquals("每物种一条且按 pokedexNo 升序", listOf(99, 101), result.map { it.pokedexNo })
        assertEquals("默认形态取 formType=default 优先", "form_1", result[0].defaultForm.id)
        assertEquals("无 default 形态时退化为首个常驻形态", "form_2", result[1].defaultForm.id)
        assertFalse("99 非链顶点", result[0].isHighestStage)
        assertTrue("101 为链顶点（st3）", result[1].isHighestStage)
    }

    @Test
    fun `analyzeSpecies 多形态不含首领形态（首领单列 hasLeaderForm）`() {
        val allPets = listOf(
            // 物种 1：default + variant + leader → 多形态（2 个常驻形态）
            makeForm(id = "form_1a", pokedexNo = 1, formType = "default"),
            makeForm(id = "form_1b", pokedexNo = 1, formType = "variant"),
            makeForm(id = "form_1c", pokedexNo = 1, formType = "leader"),
            // 物种 2：default + leader → 非多形态，但有首领形态
            makeForm(id = "form_2a", pokedexNo = 2, formType = "default"),
            makeForm(id = "form_2b", pokedexNo = 2, formType = "leader"),
        )

        val result = PetSpeciesAnalyzer.analyzeSpecies(allPets).associateBy { it.pokedexNo }

        assertTrue("物种 1 有两个常驻形态 → 多形态", result.getValue(1).hasMultipleForms)
        assertTrue("物种 1 含首领形态", result.getValue(1).hasLeaderForm)
        assertFalse("物种 2 仅一个常驻形态 → 非多形态（首领不计入）", result.getValue(2).hasMultipleForms)
        assertTrue("物种 2 含首领形态", result.getValue(2).hasLeaderForm)
    }

    @Test
    fun `analyzeSpecies 分支进化 = 同家族内某来源被两个及以上物种引用`() {
        val allPets = listOf(
            // family_x：源头 form_1 分出两支（11 / 12）→ 整条家族计为分支进化
            makeForm(id = "form_1", pokedexNo = 10, familyId = "family_x", evolutionStage = 1),
            makeForm(id = "form_2", pokedexNo = 11, familyId = "family_x", evolutionStage = 2, evolvesFromUid = "form_1"),
            makeForm(id = "form_3", pokedexNo = 12, familyId = "family_x", evolutionStage = 2, evolvesFromUid = "form_1"),
            // family_y：仅 1 个物种引用来源 → 非分支
            makeForm(id = "form_4", pokedexNo = 20, familyId = "family_y", evolutionStage = 2, evolvesFromUid = "form_1"),
        )

        val result = PetSpeciesAnalyzer.analyzeSpecies(allPets).associateBy { it.pokedexNo }

        assertTrue("家族级标记应覆盖源头物种", result.getValue(10).hasBranchEvolution)
        assertTrue(result.getValue(11).hasBranchEvolution)
        assertTrue(result.getValue(12).hasBranchEvolution)
        assertFalse("引用数不足 2 → 非分支", result.getValue(20).hasBranchEvolution)
    }

    @Test
    fun `analyzeSpecies 空 familyId 不参与分支进化`() {
        val allPets = listOf(
            makeForm(id = "form_1", pokedexNo = 30, familyId = ""),
            makeForm(id = "form_2", pokedexNo = 31, familyId = "", evolvesFromUid = "form_1"),
            makeForm(id = "form_3", pokedexNo = 32, familyId = "", evolvesFromUid = "form_1"),
        )

        assertTrue(
            "空 familyId 物种不得计入分支进化",
            PetSpeciesAnalyzer.analyzeSpecies(allPets).none { it.hasBranchEvolution },
        )
    }

    @Test
    fun `analyzeSpecies 空输入返回空列表`() {
        assertEquals(emptyList<SpeciesAnalysis>(), PetSpeciesAnalyzer.analyzeSpecies(emptyList()))
    }

    // ── featurePokedexNos ──（供「按形态行筛选、物种级判定」的消费方使用）

    @Test
    fun `featurePokedexNos 六值命中口径`() {
        val allPets = listOf(
            // 物种 1：单物种链 family_z（stage 1 即链顶点）、无进化来源 → 不可进化 / 最高阶
            makeForm(id = "form_1", pokedexNo = 1, familyId = "family_z", evolutionStage = 1),
            // 物种 2/3/4：分支家族 family_b（源头 2 分出 3 / 4）→ 分支进化；仅 3/4 为链顶点
            makeForm(id = "form_2", pokedexNo = 2, familyId = "family_b", evolutionStage = 1),
            makeForm(id = "form_3", pokedexNo = 3, familyId = "family_b", evolutionStage = 2, evolvesFromUid = "form_2"),
            makeForm(id = "form_4", pokedexNo = 4, familyId = "family_b", evolutionStage = 2, evolvesFromUid = "form_2"),
            // 物种 5：多形态（default + variant）
            makeForm(id = "form_5", pokedexNo = 5, familyId = "family_m", evolutionStage = 1),
            makeForm(id = "form_6", pokedexNo = 5, formType = "variant", familyId = "family_m", evolutionStage = 1),
            // 物种 6：仅首领形态（家族唯一物种 → 计入最高阶，且含首领形态）
            makeForm(id = "form_7", pokedexNo = 6, formType = "leader", familyId = "family_l", evolutionStage = 2),
            // 物种 7：空 familyId（不参与家族分析 → 恒非最高阶）
            makeForm(id = "form_8", pokedexNo = 7, familyId = ""),
        )

        assertEquals(
            "不限 → 全部物种",
            setOf(1, 2, 3, 4, 5, 6, 7),
            PetSpeciesAnalyzer.featurePokedexNos(allPets, PetSpeciesFeature.Any),
        )
        assertEquals(
            "多形态 → 仅物种 5",
            setOf(5),
            PetSpeciesAnalyzer.featurePokedexNos(allPets, PetSpeciesFeature.MultiForm),
        )
        assertEquals(
            "首领化 → 仅物种 6",
            setOf(6),
            PetSpeciesAnalyzer.featurePokedexNos(allPets, PetSpeciesFeature.LeaderForm),
        )
        assertEquals(
            "分支进化 → family_b 全家族",
            setOf(2, 3, 4),
            PetSpeciesAnalyzer.featurePokedexNos(allPets, PetSpeciesFeature.BranchEvolution),
        )
        assertEquals(
            "最高阶 → 各家族链顶点（含首领物种）",
            setOf(1, 3, 4, 5, 6),
            PetSpeciesAnalyzer.featurePokedexNos(allPets, PetSpeciesFeature.HighestStage),
        )
        assertEquals(
            "不可进化 = 无进化来源 且 最高阶（物种 7 空 familyId 恒非最高阶）",
            setOf(1, 5, 6),
            PetSpeciesAnalyzer.featurePokedexNos(allPets, PetSpeciesFeature.NoEvolution),
        )
    }
}
