/**
 * 技能池分组（纯函数）—— 技能选择浮层「全部」分节呈现 + 分类模式切换的唯一分组实现。
 *
 * 两种模式（设置 `skillGroupMode`，用户可切换）：
 * - `learn_method` 按习得方式：基础 / 技能石 / 血脉（现状行为）；
 * - `category` 按技能类型：攻击 / 状态 / 防御 + 血脉单列（2026-10-04 用户需求）。
 *   攻击 = physical + magical 合并，对齐引擎 `BattleSkillSpec::is_attack` 与
 *   `BattleActionPanel` 既有 `isAttack` 口径；血脉技能（learnMethod=bloodline）与
 *   category 正交，类型模式下从三桶排除、单列「血脉」节（编辑时与血脉联动的特殊性，用户拍板）。
 *
 * 归桶语义：
 * - 类型模式每技能恰属一节（血脉优先级最高，天然划分，无重复）；
 * - 习得方式模式同一技能多途径习得时按 基础→技能石→血脉 顺序归入首节，不重复出卡
 *   （对齐旧「全部=三桶去重并集」的展示语义）；
 * - 血脉节沿用既有属性门禁（`showAllBloodlineSkills || skill.type === bloodlineType`），
 *   被门禁挡掉的血脉技能不出现在任何节（与旧行为一致：血脉 tab 为空 + 提示先选血脉）；
 * - category 未知值兜底归攻击节（对齐 skillCatalog.normalizeCategory→physical）。
 *
 * 节顺序即「全部」分节渲染顺序；空节是否跳过由消费方决定（全部视图跳过、筛选标签保留）。
 *
 * ✅ 符合 L1-003（纯逻辑独立于 UI，可单测）
 * ✅ 符合 L1-016（分组规则单一实现：SkillPoolSheet 及后续消费方共用）
 */
import type { SkillEntry } from './skillCatalog';

/** 技能选择器分类方式（uiPreferencesStore 持久化的取值域） */
export type SkillGroupMode = 'learn_method' | 'category';

/** 节标识（i18n key 后缀 + 血脉节识别） */
export type SkillSectionId = 'base' | 'stone' | 'bloodline' | 'attack' | 'status' | 'defense';

export interface SkillPoolSection {
  id: SkillSectionId;
  /** 节标题 i18n key（`pet_build_edit_filter_${id}`） */
  labelKey: string;
  skills: SkillEntry[];
}

/** 技能池条目（PetSkillLink 与技能目录 join 后的形态，SkillPoolSheet 既有契约） */
export type SkillPoolEntry = { skill: SkillEntry; method: string };

/** 习得方式模式的节顺序（基础→技能石→血脉；对齐旧分组与「全部」去重顺序） */
const LEARN_METHOD_ORDER: SkillSectionId[] = ['base', 'stone', 'bloodline'];
/** 技能类型的节顺序（攻击→状态→防御→血脉单列） */
const CATEGORY_ORDER: SkillSectionId[] = ['attack', 'status', 'defense', 'bloodline'];

/** 血脉节门禁：沿用 SkillPoolSheet 旧逻辑（TeamEdit 全属性展示 / PetBuildEdit 仅当前血脉属性） */
function bloodlineSectionVisible(skill: SkillEntry, bloodlineType: string | null, showAllBloodlineSkills: boolean): boolean {
  return showAllBloodlineSkills || (bloodlineType != null && skill.type === bloodlineType);
}

/** 类型模式归节：血脉优先，其余按 category 三分（未知兜底攻击） */
function categorySectionOf(skill: SkillEntry, method: string, bloodlineType: string | null, showAllBloodlineSkills: boolean): SkillSectionId | null {
  if (method === 'bloodline') {
    return bloodlineSectionVisible(skill, bloodlineType, showAllBloodlineSkills) ? 'bloodline' : null;
  }
  switch (skill.category) {
    case 'status':
      return 'status';
    case 'defense':
      return 'defense';
    // physical / magical 合并为攻击；未知值兜底攻击（normalizeCategory 先例）
    default:
      return 'attack';
  }
}

/** 习得方式模式归节：保持旧分组映射（level_up→基础 / skill_stone→技能石 / bloodline→血脉门禁） */
function learnMethodSectionOf(skill: SkillEntry, method: string, bloodlineType: string | null, showAllBloodlineSkills: boolean): SkillSectionId | null {
  if (method === 'level_up') return 'base';
  if (method === 'skill_stone') return 'stone';
  if (method === 'bloodline') {
    return bloodlineSectionVisible(skill, bloodlineType, showAllBloodlineSkills) ? 'bloodline' : null;
  }
  return null;
}

/**
 * 构建技能池的有序分节（互斥、去重）。
 *
 * @param pool 技能池（同一技能可因多习得途径出现多条，按 id 去重归首节）
 * @param mode 分类方式（learn_method / category）
 * @param bloodlineType 当前血脉属性（bloodline 节门禁；null = 未选血脉）
 * @param showAllBloodlineSkills 血脉节是否放开属性门禁（TeamEdit 语义）
 * @returns 有序节列表（含空节，顺序即渲染顺序；「全部」= 各节顺次拼接，空节由消费方跳过）
 */
export function buildSkillSections(
  pool: SkillPoolEntry[],
  mode: SkillGroupMode,
  bloodlineType: string | null,
  showAllBloodlineSkills: boolean,
): SkillPoolSection[] {
  const order = mode === 'category' ? CATEGORY_ORDER : LEARN_METHOD_ORDER;
  const byId = new Map<SkillSectionId, SkillEntry[]>();
  for (const id of order) byId.set(id, []);

  const seenSkillIds = new Set<number>();
  // 按「节顺序优先」归桶：先按 mode 定各条目的目标节，再按节顺序取首个未重复的节，
  // 保证习得方式模式下多途径技能稳定归入 基础→技能石→血脉 的首节。
  for (const id of order) {
    for (const entry of pool) {
      const target = mode === 'category'
        ? categorySectionOf(entry.skill, entry.method, bloodlineType, showAllBloodlineSkills)
        : learnMethodSectionOf(entry.skill, entry.method, bloodlineType, showAllBloodlineSkills);
      if (target === id && !seenSkillIds.has(entry.skill.id)) {
        seenSkillIds.add(entry.skill.id);
        byId.get(id)!.push(entry.skill);
      }
    }
  }

  return order.map((id) => ({ id, labelKey: `pet_build_edit_filter_${id}`, skills: byId.get(id)! }));
}
