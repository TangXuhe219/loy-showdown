/**
 * 速度线「清印记标记」类型（Web 端 · 对齐 Android MarkClearType.kt，用户确认 2026-09-03 三方向方案）。
 *
 * 给速度线上的精灵叠加可视化标记：凡是拥有「能清/偷取印记」技能或特性的精灵，
 * 按其作用方向绘制对应符号：
 * - [SELF]：驱散**我方**印记 → 左下到右上斜杠 `/`
 * - [ENEMY]：驱散**敌方**印记（含偷取敌方印记）→ 左上到右下斜杠 `\`
 * - [BOTH]：驱散**双方**印记 → 圆圈 `○`
 *
 * 同一精灵可叠加多个标记（如同时拥有倾泻(双方) 与焚尽(我方)），见 SpeedEntry.markClearTypes。
 *
 * ⚠️ 方向语义唯一真相源 = Rust 战斗内核（core/battle-core/src/abilities/*），本表为**跨端一致的
 * 静态投影**，与 Android `core/data/model/MarkClearType.kt` 逐条同步（L1-016 跨端同源）。
 * 技能 id（= game_skill_id）与形态技能链关联：Web 消费 `form.skills[].skillId` 反查。
 *
 * ✅ 符合 L1-003（枚举仅为数据标识）、L1-018（方向语义以 Rust 战斗内核为单一真相源）
 */
import type { PetFormEntry } from './petCatalog';

export type MarkClearType = 'SELF' | 'ENEMY' | 'BOTH';

/** 标记方向语义（展示用 label / symbol，对齐 Android MarkClearType）。 */
export const MARK_CLEAR_META: Record<MarkClearType, { label: string; symbol: string }> = {
  /** 驱散我方印记（左下到右上斜杠 `/`）。 */
  SELF: { label: '我方', symbol: '/' },
  /** 驱散/偷取敌方印记（左上到右下斜杠 `\`）。 */
  ENEMY: { label: '敌方', symbol: '\\' },
  /** 驱散双方印记（圆圈 `○`）。 */
  BOTH: { label: '双方', symbol: '○' },
};

/** 枚举条目数组（顺序即筛选 chip 展示顺序，与 Android MarkClearType.entries 一致）。 */
export const MARK_CLEAR_TYPES: MarkClearType[] = ['SELF', 'ENEMY', 'BOTH'];

/** 全部方向集合（「全部」chips 全选态判断）。 */
export const ALL_MARK_CLEAR_TYPES: Set<MarkClearType> = new Set(MARK_CLEAR_TYPES);

/**
 * 清印记能力条目（技能 / 特性通用）：展示名 + 作用方向集合。
 * [name] 为筛选行的「依据清单」呈现来源（SpeedRankingPage `MarkClearFilterRow`），
 * 技能名取自 `assets/seed_data/skills.json` 的 `name`（id = game_skill_id）。
 */
export interface MarkClearEntry {
  /** 展示名（技能名 / 特性名）。 */
  name: string;
  /** 作用方向集合。 */
  directions: Set<MarkClearType>;
}

/**
 * 「清印记」技能分类表（skill/game_skill_id → 条目）。
 * 每条目以 Rust 源锚定（skill_effect_handler / remaining_skill_effects / effect_context
 * 的 `clear_all_marks(side)` / `clear_all_marks_both()`），与 Android MarkClearCatalog 逐条同步。
 *
 * ⚠️ 2026-11-05 数据包 2.0.64 换号：吹散 / 拟寄生 / 焚尽 的占位 id（7999xxx）已由
 * 真实游戏 id 取代（pak/Bwiki 归并），三端同步改号；由 mark-clear 单测的
 * 「id ↔ 名称一致」守卫锁死，后续再换号会直接红，不再静默失配（CORR-DATA 见数据债）。
 */
export const MARK_CLEAR_SKILL_ENTRIES: Record<number, MarkClearEntry> = {
  // 倾泻：clear_all_marks_both() → 双方（remaining_skill_effects_2.rs QingXieSkillEffect）
  7021170: { name: '倾泻', directions: new Set(['BOTH']) },
  // 焚烧烙印：clear_all_marks_both() → 双方（remaining_skill_effects_2.rs FenShaoLaoYinSkillEffect）
  7040500: { name: '焚烧烙印', directions: new Set(['BOTH']) },
  // 吹散：清双方1层印记/清敌方增益（选择分支，双方分支计入双方；remaining_skill_effects_3.rs 吹散暗分支）
  7021190: { name: '吹散', directions: new Set(['BOTH']) },
  // 焚毁：clear_all_marks(敌方) → 敌方（remaining_skill_effects_2.rs FenHuiSkillEffect）
  7040470: { name: '焚毁', directions: new Set(['ENEMY']) },
  // 食腐：clear_all_marks(敌方) → 敌方（remaining_skill_effects_2.rs ShiFuSkillEffect）
  7130310: { name: '食腐', directions: new Set(['ENEMY']) },
  // 翅刃：驱散敌方所有印记（chi_ren_skill_effect.rs）
  7130290: { name: '翅刃', directions: new Set(['ENEMY']) },
  // 拟寄生：偷取敌方印记 → 敌方（描述「偷取敌方印记」，纳入清印记范围）
  7130340: { name: '拟寄生', directions: new Set(['ENEMY']) },
  // 焚尽：clear_all_marks(自身/我方) → 我方（remaining_skill_effects_2.rs FenJinSkillEffect）
  7040680: { name: '焚尽', directions: new Set(['SELF']) },
};

/** 特性名 → 条目（回合结束时偷取敌方1层印记；te_shu_qing_jie_chang_jing_trait.rs）。 */
export const MARK_CLEAR_TRAIT_ENTRIES: Record<string, MarkClearEntry> = {
  '特殊清洁场景': { name: '特殊清洁场景', directions: new Set(['ENEMY']) },
};

/** 构建「方向 → 依据名清单」（技能按 id 升序在前、特性在后；与 Android `BASIS_BY_DIRECTION` 同序）。 */
function buildBasisByDirection(): Record<MarkClearType, string[]> {
  const basis: Record<MarkClearType, string[]> = { SELF: [], ENEMY: [], BOTH: [] };
  const skillEntries = Object.keys(MARK_CLEAR_SKILL_ENTRIES)
    .map(Number)
    .sort((a, b) => a - b)
    .map((id) => MARK_CLEAR_SKILL_ENTRIES[id]);
  for (const entry of [...skillEntries, ...Object.values(MARK_CLEAR_TRAIT_ENTRIES)]) {
    for (const direction of entry.directions) basis[direction].push(entry.name);
  }
  return basis;
}

/**
 * 各方向的「筛选依据」清单（方向 → 构成该方向的技能 / 特性显示名）。
 * 消费方：速度线清印记多选行，选中方向后展示其依据（对齐 Android `MarkClearCatalog.BASIS_BY_DIRECTION`）。
 */
export const MARK_CLEAR_BASIS: Record<MarkClearType, readonly string[]> = buildBasisByDirection();

/** 全方向依据并集（去重，顺序 SELF → ENEMY → BOTH），对应「全部」选中态的单行依据（对齐 Android `BASIS_ALL`）。 */
export const MARK_CLEAR_BASIS_ALL: readonly string[] = Array.from(
  new Set(MARK_CLEAR_TYPES.flatMap((type) => MARK_CLEAR_BASIS[type])),
);

/**
 * 取形态特性名命中的印记方向集合。
 * 消费形态主特性 `trait.name` 与首领特性名 `leaderTraitName`（petCatalog 家族级派生），
 * 二者命中方向合并——对齐 Android `MarkClearCatalog.directionsForTrait(traitName, leaderTraitName)` 双参口径。
 */
export function directionsForTrait(
  traitName: string | null | undefined,
  leaderTraitName?: string | null,
): Set<MarkClearType> {
  const result = new Set<MarkClearType>();
  for (const name of [traitName, leaderTraitName]) {
    const entry = name ? MARK_CLEAR_TRAIT_ENTRIES[name] : undefined;
    if (entry) entry.directions.forEach((d) => result.add(d));
  }
  return result;
}

/**
 * 判定某形态命中的清印记方向集合（技能反查 + 特性判定）。
 * Web 端 `form.skills[].skillId` 即形态学习技能链，与 Android `PetRepository.formsBySkill` 等价
 * （均为「技能 → 学习其的形态」的同一关联）。
 */
export function markClearTypesForForm(form: PetFormEntry): Set<MarkClearType> {
  const result = new Set<MarkClearType>();
  for (const link of form.skills) {
    const entry = MARK_CLEAR_SKILL_ENTRIES[link.skillId];
    if (entry) entry.directions.forEach((d) => result.add(d));
  }
  directionsForTrait(form.trait?.name, form.leaderTraitName).forEach((d) => result.add(d));
  return result;
}
