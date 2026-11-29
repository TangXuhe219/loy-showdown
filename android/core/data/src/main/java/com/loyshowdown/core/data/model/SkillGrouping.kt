package com.loyshowdown.core.data.model

/**
 * 技能选择器分类方式（用户设置，DataStore 键 `skill_group_mode`，2026-10-04 新增）。
 *
 * - [LEARN_METHOD] 按习得方式（基础/技能石/血脉）——现状行为，默认档（存量用户零感知）；
 * - [CATEGORY] 按技能类型（攻击/状态/防御 + 血脉单列）——攻击 = physical + magical 合并，
 *   对齐引擎 `BattleSkillSpec::is_attack` 与 `PetPositionAnalyzer.SkillCategory.isAttack` 口径；
 *   血脉技能与血脉编辑联动（选血脉技自动切血脉/替换旧血脉技），类型模式下从三桶排除、
 *   单列「血脉」节（用户拍板）。
 *
 * 持久化见 [com.loyshowdown.core.data.SettingsDataStore.skillGroupModeFlow]；
 * 分节构建见 [SkillGrouping]（唯一实现，TeamEdit / PetBuildEdit / DamageCalc 共用）。
 */
enum class SkillGroupMode(val storedValue: String) {
    /** 按习得方式（基础/技能石/血脉） */
    LEARN_METHOD("learn_method"),

    /** 按技能类型（攻击/状态/防御 + 血脉单列） */
    CATEGORY("category");

    companion object {
        /** DataStore 读取兜底：未知值回默认档（对齐 themeMode Flow 容错口径）。 */
        fun fromStored(value: String?): SkillGroupMode =
            if (value == CATEGORY.storedValue) CATEGORY else LEARN_METHOD
    }
}

/** 技能池节标识（筛选标签索引 1..n 与「全部」分节渲染顺序由 [SkillGrouping.sectionOrder] 决定）。 */
enum class SkillGroupId(val zhLabel: String) {
    BASE("基础"),
    STONE("技能石"),
    BLOODLINE("血脉"),
    ATTACK("攻击"),
    STATUS("状态"),
    DEFENSE("防御"),
}

/** 技能池的一节（有序互斥；「全部」= 各节顺次分组呈现，节标题带数量，空节由消费方跳过）。 */
data class SkillPoolSection(
    val id: SkillGroupId,
    val skills: List<Skill>,
)

/**
 * 技能池分节（纯函数，与 Web `data/skillPoolGrouping.ts` 同契约）。
 *
 * 归桶语义（跨端一致，改动须两端同步）：
 * - 类型模式每技能恰属一节：血脉优先（血脉技能不入攻击/状态/防御节），
 *   physical/magical/未知 category 兜底归攻击节（对齐 Web normalizeCategory→physical）；
 * - 习得方式模式多途径同技能（同 id 多行）按 基础→技能石→血脉 顺序归首节，不重复出卡，
 *   未知 learnMethod 兜底归基础节（保证「全部」可见性，对齐旧 else->全量行为）。
 *
 * 血脉节不做属性门禁（Android 现状：血脉 tab 展示全量血脉技能；Web 端另有
 * bloodlineType 门禁为既有跨端差异，不在本批收敛）。
 *
 * ✅ 符合 L1-003（纯逻辑独立于 UI，可单测）、L1-016（分组规则单一实现）
 */
object SkillGrouping {

    /** 筛选标签顺序（索引 0 = 全部，1..n 对应本顺序；即「全部」分节渲染顺序）。 */
    fun sectionOrder(mode: SkillGroupMode): List<SkillGroupId> = when (mode) {
        SkillGroupMode.LEARN_METHOD -> listOf(SkillGroupId.BASE, SkillGroupId.STONE, SkillGroupId.BLOODLINE)
        SkillGroupMode.CATEGORY -> listOf(SkillGroupId.ATTACK, SkillGroupId.STATUS, SkillGroupId.DEFENSE, SkillGroupId.BLOODLINE)
    }

    /** 单技能归节（互斥；不会返回 null——未知值均有兜底节）。 */
    fun sectionOf(skill: Skill, mode: SkillGroupMode): SkillGroupId = when (mode) {
        SkillGroupMode.LEARN_METHOD -> when {
            skill.isBloodlineSkill() -> SkillGroupId.BLOODLINE
            skill.isStoneSkill() -> SkillGroupId.STONE
            // 基础 / blank / 未知 learnMethod 兜底归基础（对齐旧筛选 isBase||isBlank + else 全量语义）
            else -> SkillGroupId.BASE
        }
        SkillGroupMode.CATEGORY -> when {
            skill.isBloodlineSkill() -> SkillGroupId.BLOODLINE
            skill.category == "status" -> SkillGroupId.STATUS
            skill.category == "defense" -> SkillGroupId.DEFENSE
            // physical / magical / 未知值兜底归攻击
            else -> SkillGroupId.ATTACK
        }
    }

    /**
     * 构建有序互斥分节（含空节，供筛选标签保持完整；「全部」视图渲染时空节跳过）。
     * 同一技能多条目（多习得途径）按节顺序归首节去重。
     */
    fun buildSections(skills: List<Skill>, mode: SkillGroupMode): List<SkillPoolSection> {
        val order = sectionOrder(mode)
        val byId = LinkedHashMap<SkillGroupId, MutableList<Skill>>(order.size)
        order.forEach { byId[it] = mutableListOf() }
        val seen = HashSet<Int>()
        for (id in order) {
            for (skill in skills) {
                if (sectionOf(skill, mode) == id && seen.add(skill.id)) {
                    byId.getValue(id).add(skill)
                }
            }
        }
        return order.map { SkillPoolSection(it, byId.getValue(it)) }
    }

    /** 筛选标签（中文，硬编码口径与 SkillConfigSheet 现状一致；带 i18n 的页面可按 id 自取资源）。 */
    fun filterLabels(mode: SkillGroupMode): List<String> =
        listOf("全部") + sectionOrder(mode).map { it.zhLabel }
}
