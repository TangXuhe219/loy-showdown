package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 技能池分节单测（2026-10-04，技能选择器「按类型分类」模式）。
 *
 * 跨端对齐：与 Web `tests/skill-pool-grouping.test.ts` 同契约（改动须两端同步）。
 *
 * 锁定语义：
 * - LEARN_METHOD 三节（基础/技能石/血脉）顺序与归桶——现状行为回归锁；
 * - CATEGORY 四节（攻击/状态/防御/血脉单列）：血脉技能不入类型节；
 * - 攻击节 = physical + magical 合并；未知 category 兜底归攻击；
 * - 同 id 多途径去重归首节（基础→技能石→血脉）；未知 learnMethod 兜底归基础；
 * - 空节保留（筛选标签需要），节顺序即「全部」渲染顺序。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class SkillGroupingTest {

    // ── 构造辅助 ──

    /** 技能工厂（仅填分组所需字段：id/category/learnMethod）。 */
    private fun makeSkill(
        id: Int,
        category: String = "physical",
        learnMethod: String = "level_up",
    ): Skill = Skill(
        id = id,
        name = "技能$id",
        power = 50,
        type = "fire",
        category = category,
        priority = 0,
        cost = 0,
        maxHits = null,
        learnMethod = learnMethod,
    )

    private fun idsBySection(mode: SkillGroupMode, skills: List<Skill>): Map<SkillGroupId, List<Int>> =
        SkillGrouping.buildSections(skills, mode).associate { it.id to it.skills.map { s -> s.id } }

    @Test
    fun `习得方式模式三节顺序与归桶（现状行为回归锁）`() {
        val sections = SkillGrouping.buildSections(
            listOf(
                makeSkill(1, learnMethod = "level_up"),
                makeSkill(2, learnMethod = "skill_stone"),
                makeSkill(3, learnMethod = "bloodline"),
            ),
            SkillGroupMode.LEARN_METHOD,
        )
        assertEquals(listOf(SkillGroupId.BASE, SkillGroupId.STONE, SkillGroupId.BLOODLINE), sections.map { it.id })
        assertEquals(listOf(1), sections[0].skills.map { it.id })
        assertEquals(listOf(2), sections[1].skills.map { it.id })
        assertEquals(listOf(3), sections[2].skills.map { it.id })
    }

    @Test
    fun `类型模式四节血脉单列且不出现在类型节`() {
        val byId = idsBySection(
            SkillGroupMode.CATEGORY,
            listOf(
                makeSkill(1, category = "physical"),
                makeSkill(2, category = "magical", learnMethod = "skill_stone"),
                makeSkill(3, category = "status"),
                makeSkill(4, category = "defense"),
                // 血脉技能即便 category=physical 也只归血脉节
                makeSkill(5, category = "physical", learnMethod = "bloodline"),
            ),
        )
        assertEquals(listOf(SkillGroupId.ATTACK, SkillGroupId.STATUS, SkillGroupId.DEFENSE, SkillGroupId.BLOODLINE), byId.keys.toList())
        // 攻击节 = physical + magical 合并
        assertEquals(listOf(1, 2), byId[SkillGroupId.ATTACK])
        assertEquals(listOf(3), byId[SkillGroupId.STATUS])
        assertEquals(listOf(4), byId[SkillGroupId.DEFENSE])
        assertEquals(listOf(5), byId[SkillGroupId.BLOODLINE])
    }

    @Test
    fun `未知category兜底归攻击节 未知learnMethod兜底归基础节`() {
        val categoryIds = idsBySection(
            SkillGroupMode.CATEGORY,
            listOf(makeSkill(1, category = "weird")),
        )
        assertEquals(listOf(1), categoryIds[SkillGroupId.ATTACK])

        val learnIds = idsBySection(
            SkillGroupMode.LEARN_METHOD,
            listOf(makeSkill(2, learnMethod = "unknown_method")),
        )
        assertEquals(listOf(2), learnIds[SkillGroupId.BASE])
    }

    @Test
    fun `同id多途径去重归首节 不重复出卡`() {
        val byId = idsBySection(
            SkillGroupMode.LEARN_METHOD,
            listOf(
                makeSkill(1, learnMethod = "level_up"),
                makeSkill(1, learnMethod = "skill_stone"),
                makeSkill(2, learnMethod = "skill_stone"),
                makeSkill(2, learnMethod = "bloodline"),
                makeSkill(3, learnMethod = "bloodline"),
            ),
        )
        // 技能1 基础+技能石 → 基础；技能2 技能石+血脉 → 技能石；技能3 仅血脉 → 血脉
        assertEquals(listOf(1), byId[SkillGroupId.BASE])
        assertEquals(listOf(2), byId[SkillGroupId.STONE])
        assertEquals(listOf(3), byId[SkillGroupId.BLOODLINE])
    }

    @Test
    fun `空节保留返回 节顺序即全部视图渲染顺序 标签与节对应`() {
        val sections = SkillGrouping.buildSections(
            listOf(makeSkill(1, category = "status")),
            SkillGroupMode.CATEGORY,
        )
        assertEquals(4, sections.size)
        assertEquals(listOf(0, 1, 0, 0), sections.map { it.skills.size })

        val labels = SkillGrouping.filterLabels(SkillGroupMode.CATEGORY)
        assertEquals(listOf("全部", "攻击", "状态", "防御", "血脉"), labels)
        assertEquals(listOf("全部", "基础", "技能石", "血脉"), SkillGrouping.filterLabels(SkillGroupMode.LEARN_METHOD))
    }
}
