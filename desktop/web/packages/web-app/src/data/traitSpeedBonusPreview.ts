/**
 * 特性速度加成预览（引擎单点消费版，2026-09-25 静态表收敛批）。
 *
 * 数据源 = Rust `battle-core::abilities::trait_speed_preview`（经 WASM
 * `trait_speed_bonus_preview` 导出）；本模块只保留类型、算式与查询入口，
 * **不再持有任何数值表**（此前 TS 静态表有非引擎来源改值史，审计 P1）。
 * 依赖 App 启动预热 `initWasm()`；未就绪时返回空数组（按无加成展示）
 * 并 console.warn 一次。
 */
import { getCachedWasmModule } from '../wasm/loader';

export type TraitBonusType = 'flat' | 'multiplier';

export interface TraitSpeedBonus {
  traitName: string;
  type: TraitBonusType;
  stacks: number;
  description: string;
  flatValue?: number;
  multiplier?: number;
}

interface WasmSpeedBonusEntry {
  trait_name: string;
  kind: string;
  stacks: number;
  description: string;
  flat_value?: number;
  multiplier?: number;
}

/** 固定值/乘算 → 速度值（算式与引擎口径一致，不含任何规则数值）。 */
export function computeBonusSpeed(baseSpeed: number, bonus: TraitSpeedBonus): number {
  if (bonus.type === 'flat') return (bonus.flatValue ?? 0) * bonus.stacks;
  return Math.round(baseSpeed * (bonus.multiplier ?? 0) * bonus.stacks);
}

let warned = false;

/**
 * 根据特性名（可选：咕噜球）获取速度加成预览条目（引擎 WASM 查询）。
 * 返回空数组 = 该特性无速度加成（或 WASM 未就绪——此时告警一次）。
 *
 * ★ ADR-442（2026-12-01）：传 `ball` 时走引擎 `trait_speed_bonus_preview_for_ball`——
 * 「契约的形状」的速度项取决于球种（normal/advanced/king +5/10/15%、insulated +50）；
 * 未配置/未知球 ⇒ 空（不猜）。不传 `ball` 的旧调用方行为不变。
 */
export function getTraitSpeedBonuses(
  traitName: string | null | undefined,
  ball?: string | null,
): TraitSpeedBonus[] {
  if (!traitName) return [];
  const wasm = getCachedWasmModule('damage-core') as {
    trait_speed_bonus_preview?: (name: string) => string;
    trait_speed_bonus_preview_for_ball?: (name: string, ball: string) => string;
  } | null;
  const raw = typeof ball === 'string' && wasm?.trait_speed_bonus_preview_for_ball
    ? wasm.trait_speed_bonus_preview_for_ball(traitName, ball)
    : wasm?.trait_speed_bonus_preview?.(traitName);
  if (raw == null) {
    if (!warned) {
      console.warn('[traitSpeedBonusPreview] WASM 未就绪，速度加成预览按无加成展示');
      warned = true;
    }
    return [];
  }
  try {
    const entries = JSON.parse(raw) as WasmSpeedBonusEntry[];
    return entries.map((e) => ({
      traitName: e.trait_name,
      type: (e.kind === 'multiplier' ? 'multiplier' : 'flat') as TraitBonusType,
      stacks: e.stacks,
      description: e.description,
      ...(e.flat_value != null ? { flatValue: e.flat_value } : {}),
      ...(e.multiplier != null ? { multiplier: e.multiplier } : {}),
    }));
  } catch (e) {
    console.warn('[traitSpeedBonusPreview] WASM 返回解析失败:', e);
    return [];
  }
}
