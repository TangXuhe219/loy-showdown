/**
 * ADR-457：星陨斩杀构成 → 技能格视图（纯函数、可单测）。
 *
 * 数据源 = wasm `battle_preview_skill_damages_v2` 行（Rust `starfall_preview` 单点）。
 * 本模块只做 snake_case → 视图字段与缺省归一，**不计算任何公式/层数**（L1-018）。
 * 旧 wasm / 无星陨层 ⇒ null（UI 不出层数块，不猜）。
 */
import type { SkillDamagePreviewItem } from '@web/wasm/battleCore';

/**
 * ADR-457：星陨斩杀构成（数据源 = Rust `starfall_preview`，经 preview v2 行透传）。
 * UI 只消费：构成数字、合计占当前 HP%、所需层数、是否致死；不在此算公式/层数。
 */
export interface SkillCellStarfall {
  /** 当前层数下实际会触发的引爆伤害（直杀 ⇒ 0）。 */
  damage: number;
  /** 受击方印记层（协议状态板口径）。 */
  baseStacks: number;
  /** 特性额外星陨层（月牙雪糕等）。 */
  extraStacks: number;
  /** 引爆总层数（base + extra；与所需层数同口径比较）。 */
  totalStacks: number;
  /** 本次直伤后是否真的会引爆。 */
  applied: boolean;
  /** 直伤 + 星陨 + 回合末结算（绝对值）。 */
  combinedDamage: number;
  /** 合计占受击方**当前 HP** 百分比（斩杀口径）。 */
  combinedPct: number;
  /** 所需星陨总层数（null = 99 层仍不够，UI 显示 `>99`）。 */
  requiredLayers: number | null;
  /** 合计 ≥ 当前 HP。 */
  lethal: boolean;
}

interface StarfallFields {
  damage?: number | null;
  baseStacks?: number | null;
  extraStacks?: number | null;
  totalStacks?: number | null;
  applied?: boolean | null;
  combinedDamage?: number | null;
  combinedPct?: number | null;
  requiredLayers?: number | null;
  lethal?: boolean | null;
}

function mapStarfall(f: StarfallFields): SkillCellStarfall | null {
  if (typeof f.damage !== 'number' || typeof f.combinedDamage !== 'number') return null;
  return {
    damage: Math.max(0, Math.round(f.damage)),
    baseStacks: Math.max(0, Math.round(f.baseStacks ?? 0)),
    extraStacks: Math.max(0, Math.round(f.extraStacks ?? 0)),
    totalStacks: Math.max(0, Math.round(f.totalStacks ?? 0)),
    applied: f.applied === true,
    combinedDamage: Math.max(0, Math.round(f.combinedDamage)),
    combinedPct:
      typeof f.combinedPct === 'number' && Number.isFinite(f.combinedPct) ? f.combinedPct : 0,
    requiredLayers:
      typeof f.requiredLayers === 'number' ? Math.max(0, Math.round(f.requiredLayers)) : null,
    lethal: f.lethal === true,
  };
}

/** 从引擎预览行取**普通视图**星陨构成；字段缺失（旧 wasm）⇒ null。 */
export function starfallCellOf(
  row: SkillDamagePreviewItem | undefined | null,
): SkillCellStarfall | null {
  if (!row) return null;
  return mapStarfall({
    damage: row.starfall_damage,
    baseStacks: row.starfall_base_stacks,
    extraStacks: row.starfall_extra_stacks,
    totalStacks: row.starfall_stacks,
    applied: row.starfall_applied,
    combinedDamage: row.combined_damage,
    combinedPct: row.combined_hp_percent,
    requiredLayers: row.required_starfall_layers,
    lethal: row.lethal,
  });
}

/** 从引擎预览行取**应对成功视图**星陨构成；无应对分支/旧 wasm ⇒ null。 */
export function counterStarfallCellOf(
  row: SkillDamagePreviewItem | undefined | null,
): SkillCellStarfall | null {
  if (!row) return null;
  return mapStarfall({
    damage: row.counter_starfall_damage,
    baseStacks: row.starfall_base_stacks,
    extraStacks: row.starfall_extra_stacks,
    totalStacks: row.counter_starfall_stacks ?? row.starfall_stacks,
    applied: row.counter_starfall_applied,
    combinedDamage: row.counter_combined_damage,
    combinedPct: row.counter_combined_hp_percent,
    requiredLayers: row.counter_required_starfall_layers,
    lethal: row.counter_lethal,
  });
}
