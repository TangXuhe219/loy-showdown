/**
 * 防守方受击乘区合成（ADR-346）——纯函数，便于单测（不依赖 React/WASM 运行时）。
 *
 * 语义（与 `DamageCalculatorPage` 的 chip 一致）：
 * - 手动减伤% 非 0 ⇒ **覆盖**引擎自动值（不再叠乘），且忽略自动的属性克制覆写，
 *   避免「手填一个数 + 引擎再乘一次」的重复计算；
 * - 无防守方特性 ⇒ 确定中性（`unknown=false`，乘区 1.0）；
 * - 有特性但引擎不可用 / 未收录 / 上下文不足 ⇒ `unknown=true` 且
 *   `applied=null`，调用方必须把伤害标记「未含特性减伤」，**禁止**静默按 1.0
 *   当作已算（L1-019）。
 *
 * ✅ 符合 L1-016（单点）、L1-018（数值来自引擎查询）、L1-019（不静默近似）
 */

import type { TraitIncomingResult } from '../wasm/damageCore';

export interface IncomingResolution {
  /** 实际进入 `finalModifier` 的乘区（1.0 中性；0 = 免疫；>1 易伤） */
  multiplier: number;
  /** 实际生效的乘区（null = 未知/未计入，用于 chip 与「≈」标记） */
  applied: number | null;
  /** 未知/未判定（禁止当成「不生效」） */
  unknown: boolean;
  /** 引擎返回的属性克制覆写（手动覆盖时为 null） */
  typeModifierOverride: number | null;
  /** 最终用于伤害公式的克制倍率 = 覆写 ?? 原始值 */
  effectiveTypeModifier: number;
}

export function resolveIncoming(args: {
  /** 防守方是否配置了特性（没配置 = 确定无特性） */
  hasTrait: boolean;
  /** 引擎查询结果（null = WASM 未就绪/调用失败/无特性） */
  result: TraitIncomingResult | null;
  /** 手动减伤%（本侧作为受击方；0 = 用引擎自动值） */
  manualReducePercent: number;
  /** 原始属性克制倍率（引擎覆写前） */
  originalTypeModifier: number;
}): IncomingResolution {
  const { hasTrait, result, manualReducePercent, originalTypeModifier } = args;

  if (manualReducePercent !== 0) {
    const multiplier = Math.max(0, 1 - manualReducePercent / 100);
    return {
      multiplier,
      applied: multiplier,
      unknown: false,
      typeModifierOverride: null,
      effectiveTypeModifier: originalTypeModifier,
    };
  }

  if (!hasTrait) {
    return {
      multiplier: 1,
      applied: 1,
      unknown: false,
      typeModifierOverride: null,
      effectiveTypeModifier: originalTypeModifier,
    };
  }

  if (result == null || !result.determinate) {
    return {
      multiplier: 1,
      applied: null,
      unknown: true,
      typeModifierOverride: null,
      effectiveTypeModifier: originalTypeModifier,
    };
  }

  return {
    multiplier: result.incomingMultiplier,
    applied: result.incomingMultiplier,
    unknown: false,
    typeModifierOverride: result.typeModifierOverride,
    effectiveTypeModifier: result.typeModifierOverride ?? originalTypeModifier,
  };
}
