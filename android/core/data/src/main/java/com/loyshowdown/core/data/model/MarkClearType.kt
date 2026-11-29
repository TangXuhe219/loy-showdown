package com.loyshowdown.core.data.model

/**
 * 速度线「清印记标记」类型（用户确认 2026-09-03 三方向方案）。
 *
 * 用于给速度线上的精灵叠加可视化标记：凡是拥有「能清/偷取印记」技能或特性的精灵，
 * 按其作用方向绘制对应符号：
 * - [SELF]：驱散**我方**印记 → 左下到右上斜杠 `/`
 * - [ENEMY]：驱散**敌方**印记（含偷取敌方印记）→ 左上到右下斜杠 `\`
 * - [BOTH]：驱散**双方**印记 → 圆圈 `○`
 *
 * 同一精灵可叠加多个标记（如同时拥有倾泻(双方) 与焚尽(我方)），见 [SpeedEntry.markClearTypes]。
 *
 * ✅ 符合 L1-003（枚举仅为数据标识，方向判定在数据层与 Rust 锚定）、L1-018（方向语义以 Rust 战斗内核为单一真相源）
 */
enum class MarkClearType(val label: String, val symbol: String) {
    /** 驱散我方印记（左下到右上斜杠 `/`）。 */
    SELF("我方", "/"),

    /** 驱散/偷取敌方印记（左上到右下斜杠 `\`）。 */
    ENEMY("敌方", "\\"),

    /** 驱散双方印记（圆圈 `○`）。 */
    BOTH("双方", "○"),
}

/**
 * 清印记能力条目（技能 / 特性通用）：展示名 + 作用方向集合。
 *
 * [name] 为速度线筛选行的「依据清单」呈现来源（SpeedRankingScreen `MarkClearFilterRow`），
 * 技能名取自 `assets/seed_data/skills.json` 的 `name`（id = game_skill_id）。
 */
data class MarkClearEntry(val name: String, val directions: Set<MarkClearType>)

/**
 * 「清印记」能力分类表（skill/game_skill_id → 条目）。
 *
 * ⚠️ 方向语义唯一真相源 = Rust 战斗内核（core/battle-core/src/abilities 目录），本表为**跨端一致的
 * 静态投影**，每条目用 Rust 源锚定（skill_effect_handler / remaining_skill_effects / effect_context
 * 的 `clear_all_marks(side)` / `clear_all_marks_both()`），与 Web 端 `data/markClear.ts` 逐条同步
 * （L1-016 跨端同源）。
 *
 * 参考：assets/seed_data/skills.json 的技能 id（= game_skill_id），两端以同一编号关联
 * 形态技能链（Android `PetRepository.formsBySkill` / Web `form.skills[].skillId`）。
 */
object MarkClearCatalog {

    /**
     * game_skill_id → 条目（含偷取敌方印记，用户确认 2026-09-03「驱散 + 偷取都算」）。
     * 声明顺序 = id 升序，与 Web `MARK_CLEAR_SKILL_ENTRIES` 的派生序一致（依据清单跨端同序）。
     *
     * ⚠️ 2026-11-05 数据包 2.0.64 换号：吹散 / 拟寄生 / 焚尽的占位 id（7999xxx）已由
     * 真实游戏 id 取代（pak/Bwiki 归并），与 Web `markClear.ts` 同批改号（L2-010 跨端同步）。
     */
    val SKILL_ENTRIES: Map<Int, MarkClearEntry> = mapOf(
        // 倾泻：clear_all_marks_both() → 双方（core/.../remaining_skill_effects_2.rs QingXieSkillEffect）
        7021170 to MarkClearEntry("倾泻", setOf(MarkClearType.BOTH)),
        // 吹散：清双方1层印记/清敌方增益（选择分支，双方分支计入双方；remaining_skill_effects_3.rs 吹散暗分支）
        7021190 to MarkClearEntry("吹散", setOf(MarkClearType.BOTH)),
        // 焚毁：clear_all_marks(敌方) → 敌方（remaining_skill_effects_2.rs FenHuiSkillEffect）
        7040470 to MarkClearEntry("焚毁", setOf(MarkClearType.ENEMY)),
        // 焚烧烙印：clear_all_marks_both() → 双方（remaining_skill_effects_2.rs FenShaoLaoYinSkillEffect）
        7040500 to MarkClearEntry("焚烧烙印", setOf(MarkClearType.BOTH)),
        // 焚尽：clear_all_marks(自身/我方) → 我方（remaining_skill_effects_2.rs FenJinSkillEffect）
        7040680 to MarkClearEntry("焚尽", setOf(MarkClearType.SELF)),
        // 翅刃：驱散敌方所有印记（chi_ren_skill_effect.rs）
        7130290 to MarkClearEntry("翅刃", setOf(MarkClearType.ENEMY)),
        // 食腐：clear_all_marks(敌方) → 敌方（remaining_skill_effects_2.rs ShiFuSkillEffect）
        7130310 to MarkClearEntry("食腐", setOf(MarkClearType.ENEMY)),
        // 拟寄生：偷取敌方1层印记 → 敌方（描述「偷取敌方印记」，纳入清印记范围）
        7130340 to MarkClearEntry("拟寄生", setOf(MarkClearType.ENEMY)),
    )

    /** 特性名 → 条目（回合结束时偷取敌方1层印记；te_shu_qing_jie_chang_jing_trait.rs）。 */
    val TRAIT_ENTRIES: Map<String, MarkClearEntry> = mapOf(
        "特殊清洁场景" to MarkClearEntry("特殊清洁场景", setOf(MarkClearType.ENEMY)),
    )

    /**
     * 各方向的「筛选依据」清单（方向 → 构成该方向的技能 / 特性显示名）。
     * 派生序：技能按 id 升序在前、特性在后；消费方为速度线清印记多选行（对齐 Web `MARK_CLEAR_BASIS`）。
     */
    val BASIS_BY_DIRECTION: Map<MarkClearType, List<String>> = buildBasisByDirection()

    /**
     * 全方向依据并集（去重，顺序 SELF → ENEMY → BOTH），
     * 对应「全部」选中态的单行依据（对齐 Web `MARK_CLEAR_BASIS_ALL`）。
     */
    val BASIS_ALL: List<String> =
        MarkClearType.entries.flatMap { BASIS_BY_DIRECTION.getValue(it) }.distinct()

    private fun buildBasisByDirection(): Map<MarkClearType, List<String>> {
        val basis = mutableMapOf<MarkClearType, MutableList<String>>()
        for (type in MarkClearType.entries) basis[type] = mutableListOf()
        for (entry in SKILL_ENTRIES.values + TRAIT_ENTRIES.values) {
            for (direction in entry.directions) basis.getValue(direction).add(entry.name)
        }
        return basis.mapValues { it.value.toList() }
    }

    /**
     * 取某个形态（按 traitName / leaderTraitName）命中的特性印记方向集合。
     *
     * @param traitName 形态特性名（可为 null）
     * @param leaderTraitName 首领形态特性名（可为 null）
     */
    fun directionsForTrait(traitName: String?, leaderTraitName: String?): Set<MarkClearType> {
        val result = mutableSetOf<MarkClearType>()
        TRAIT_ENTRIES[traitName]?.directions?.let { result.addAll(it) }
        TRAIT_ENTRIES[leaderTraitName]?.directions?.let { result.addAll(it) }
        return result
    }
}
