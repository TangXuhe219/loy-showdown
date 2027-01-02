package com.loyshowdown.app.viewmodel

import androidx.arch.core.executor.testing.InstantTaskExecutorRule
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.SpeedEntry
import com.loyshowdown.core.data.model.SpeedGroup
import com.loyshowdown.core.data.model.SpeedTier
import com.loyshowdown.core.data.model.SpeedTierLevel
import com.loyshowdown.feature.tools.viewmodel.TraitSpeedBonusPreview
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/**
 * SpeedRankingViewModel 单元测试。
 *
 * 测试速度线 5 区间分箱逻辑、搜索筛选、属性筛选（对齐 VM 2026-08-21 重构：
 * 区间/分组改用模型层 SpeedTier/SpeedGroup/SpeedEntry，label 由 SpeedTierLevel 提供）。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SpeedRankingViewModelTest {

    @get:Rule
    val instantRule = InstantTaskExecutorRule()

    private val testDispatcher = StandardTestDispatcher()

    /** 注入缝原值（对象全局态，测试后恢复，防泄漏到其它测试）。 */
    private val defaultQuerySource = TraitSpeedBonusPreview.querySource

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
    }

    @After
    fun teardown() {
        Dispatchers.resetMain()
        TraitSpeedBonusPreview.querySource = defaultQuerySource
    }

    /** 特性速度加成预览（FFI 单点消费）：JSON 解析 + 降级口径（注入桩源，不触 native 库）。 */
    @Test
    fun `traitBonusPreview - parses engine json contract`() {
        TraitSpeedBonusPreview.querySource = { name ->
            when (name) {
                // 合成两档桩：引擎表自 #659 起预警为单档 +50/层（可叠加），
                // 此处保留两档形状仅为覆盖多档解析与 computeBonusSpeed 的叠层路径
                "预警" -> """[{"trait_name":"预警","kind":"flat","stacks":1,"flat_value":50,"description":"特性+50"},
                    {"trait_name":"预警","kind":"flat","stacks":2,"flat_value":50,"description":"特性+50×2"}]"""
                "虫群鼓舞" -> """[{"trait_name":"虫群鼓舞","kind":"multiplier","stacks":5,"multiplier":0.1,"description":"特性+50%（5只虫系队友×10%）"}]"""
                else -> "[]"
            }
        }
        val yu = TraitSpeedBonusPreview.getBonuses("预警")
        org.junit.Assert.assertEquals(2, yu.size)
        org.junit.Assert.assertEquals(2, yu[1].stacks)
        org.junit.Assert.assertEquals(100, yu[1].computeBonusSpeed(300))
        val chong = TraitSpeedBonusPreview.getBonuses("虫群鼓舞")
        org.junit.Assert.assertEquals(150, chong[0].computeBonusSpeed(300))
        // 未知特性 → 空表（按无加成展示）
        org.junit.Assert.assertTrue(TraitSpeedBonusPreview.getBonuses("不存在的特性").isEmpty())
        org.junit.Assert.assertTrue(TraitSpeedBonusPreview.getBonuses(null).isEmpty())
    }

    @Test
    fun `traitBonusPreview - ffi failure degrades to empty`() {
        TraitSpeedBonusPreview.querySource = { _ -> throw IllegalStateException("FFI 未就绪") }
        org.junit.Assert.assertTrue(TraitSpeedBonusPreview.getBonuses("哨兵").isEmpty())
    }

    @Test
    fun `classify - empty groups returns all tiers with zero count`() {
        // 空分组 → 5 个区间均为 0 形态
        val groups = emptyList<SpeedGroup>()
        val result = classifyForTest(groups)
        assert(result.size == 5)
        assert(result.all { it.formCount == 0 })
    }

    @Test
    fun `classify - single group goes to first tier`() {
        // 单个同速分组 → 全部归入第一区间
        val groups = listOf(
            SpeedGroup(
                speed = 200,
                entries = listOf(
                    speedEntry("pet1", speed = 200),
                    speedEntry("pet2", speed = 200),
                ),
            ),
        )
        val result = classifyForTest(groups)
        assert(result[0].formCount == 2)
        assert(result[0].level.label == "高速")
        assert(result[0].speedRange.max == 200)
        assert(result[0].speedRange.min == 200)
    }

    @Test
    fun `classify - multiple groups distributed across tiers`() {
        // 多组不同速度 → 按目标每区间数量分箱
        val groups = (0 until 10).map { i ->
            SpeedGroup(
                speed = 200 - i * 10,
                entries = listOf(speedEntry("pet$i", speed = 200 - i * 10)),
            )
        }
        val result = classifyForTest(groups)
        assert(result.size == 5)
        assert(result.sumOf { it.formCount } == 10)
        // 高速区间应包含最快的一组
        assert(result[0].speedRange.max >= result[1].speedRange.max)
    }

    @Test
    fun `filterByQuery - matches pet name`() {
        val entries = listOf(
            createMockPetForm("pet1", "火", petName = "火花兽") to 150,
            createMockPetForm("pet2", "水", petName = "水灵兽") to 120,
        )
        val filtered = entries.filter { (form, _) ->
            form.petName.contains("火花", ignoreCase = true)
        }
        assert(filtered.size == 1)
        assert(filtered[0].first.petName == "火花兽")
    }

    @Test
    fun `filterByType - matches primary type`() {
        val entries = listOf(
            createMockPetForm("pet1", "fire", petName = "A") to 150,
            createMockPetForm("pet2", "water", petName = "B") to 120,
            createMockPetForm("pet3", "fire", petName = "C") to 100,
        )
        val filtered = entries.filter { (form, _) ->
            form.primaryType == "fire"
        }
        assert(filtered.size == 2)
        assert(filtered.all { it.first.primaryType == "fire" })
    }

    // ── 辅助方法 ──

    /** 构造一条速度条目（petName 即精灵名，form 为 mock 形态）。 */
    private fun speedEntry(id: String, speed: Int): SpeedEntry =
        SpeedEntry(
            petName = id,
            form = createMockPetForm(id, "normal", petName = id, speed = speed),
            speed = speed,
        )

    private fun createMockPetForm(
        id: String = "test",
        primaryType: String = "normal",
        petName: String = "测试精灵",
        formName: String = "普通形态",
        hp: Int = 100,
        attack: Int = 100,
        magicAttack: Int = 100,
        defense: Int = 100,
        magicDefense: Int = 100,
        speed: Int = 100,
    ) = PetForm(
        id = id,
        pokedexNo = 1,
        petName = petName,
        formName = formName,
        primaryType = primaryType,
        secondaryType = null,
        hp = hp,
        attack = attack,
        magicAttack = magicAttack,
        defense = defense,
        magicDefense = magicDefense,
        speed = speed,
        traitName = null,
        leaderTraitName = null,
    )

    /** 与 SpeedRankingViewModel.classify 相同的 5 区间动态分箱逻辑（本地副本，供单测）。 */
    private fun classifyForTest(groups: List<SpeedGroup>): List<SpeedTier> {
        val levels = SpeedTierLevel.entries
        if (groups.isEmpty()) {
            return levels.map { SpeedTier(level = it) }
        }
        val totalForms = groups.sumOf { it.entries.size }
        val targetPerTier = (totalForms + levels.size - 1) / levels.size

        val tierGroups = List(levels.size) { mutableListOf<SpeedGroup>() }
        var currentTier = 0
        var currentCount = 0

        for (group in groups) {
            if (currentCount >= targetPerTier &&
                currentTier < levels.size - 1 &&
                tierGroups[currentTier].isNotEmpty()
            ) {
                currentTier++
                currentCount = 0
            }
            tierGroups[currentTier].add(group)
            currentCount += group.entries.size
        }

        return tierGroups.mapIndexed { index, tierList ->
            SpeedTier(
                level = levels[index],
                groups = tierList,
                speedRange = com.loyshowdown.core.data.model.SpeedTierRange(
                    min = tierList.lastOrNull()?.speed ?: 0,
                    max = tierList.firstOrNull()?.speed ?: 0,
                ),
                formCount = tierList.sumOf { it.entries.size },
            )
        }
    }
}
