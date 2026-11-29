package com.loyshowdown.core.data.model

/**
 * 技能学习方式兼容判断（对齐 Flutter `pet_provider._buildPet` 的 learn_method 兼容映射）。
 *
 * 种子库 `pet_form_skills.learn_method` 存在两套值（历史遗留 + pak-public-kit 原始值）：
 * - 标准值：`base` / `stone` / `bloodline` / `legend` / `level_up`
 * - pak 原始值：`level`（升级习得，同 level_up）/ `machine`（学习装置，同 stone）/
 *   `blood`（血脉，同 bloodline）
 *
 * 实际种子库（seed_rust.db）当前分布：`bloodline` / `level_up` / `skill_stone` / `legend`
 * （注意技能石是 `skill_stone` 而非 `stone`）。
 *
 * 2026-08-24（数据层对齐）：原 Android 各文件硬编码 `learnMethod == "stone"`，
 * 与种子库实际值 `skill_stone` 不匹配 → 技能石分组/筛选全部失效；
 * 且未兼容 `level`/`machine`/`blood` 等 pak 原始值。统一收敛到本文件判断（L2-011）。
 */
object SkillLearnMethod {
    /** 基础技能（升级/传说习得；level 为 pak 原始值，legend 归入基础组展示）。 */
    val BASE: Set<String> = setOf("base", "level_up", "level", "legend")

    /** 技能石技能（machine 为 pak 原始值，与 stone 同义）。 */
    val STONE: Set<String> = setOf("stone", "skill_stone", "machine")

    /** 血脉技能（blood 为 pak 原始值，与 bloodline 同义）。 */
    val BLOODLINE: Set<String> = setOf("bloodline", "blood")

    /** 是否基础技能。 */
    fun isBase(method: String): Boolean = method in BASE

    /** 是否技能石技能。 */
    fun isStone(method: String): Boolean = method in STONE

    /** 是否血脉技能。 */
    fun isBloodline(method: String): Boolean = method in BLOODLINE
}

/** [Skill.learnMethod] 兼容判断（对齐 Flutter：stone/skill_stone/machine 均为技能石）。 */
fun Skill.isStoneSkill(): Boolean = SkillLearnMethod.isStone(learnMethod)

/** [Skill.learnMethod] 兼容判断（对齐 Flutter：bloodline/blood 均为血脉技能）。 */
fun Skill.isBloodlineSkill(): Boolean = SkillLearnMethod.isBloodline(learnMethod)

/** [Skill.learnMethod] 兼容判断（对齐 Flutter：base/level_up/level/legend 均为基础技能）。 */
fun Skill.isBaseSkill(): Boolean = SkillLearnMethod.isBase(learnMethod)
