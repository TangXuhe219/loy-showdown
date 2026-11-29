/**
 * 性格名 → 加减属性（纯函数模块，无 React 依赖）。
 *
 * 从 `components/NatureStatSelector` 抽出（2026-11-06）：PVE 观测构建等数据层逻辑
 * 需要这条解析，但数据层不能依赖 .tsx（否则 node 单测无法加载，L2-004 要求核心逻辑
 * 可脱离 UI 单测）。组件侧改为再导出，调用方零改动。
 */
import { NATURE_ID_TO_NAME, NATURE_ID_TO_MODIFIER } from './lineupCodeCore';

export type NatureStat = string;

/** 六维键（与 `core/damageCore` 的 StatType 同集合；此处独立声明避免数据层绕道 wasm 模块）。 */
export type StatKey = 'hp' | 'attack' | 'magicAttack' | 'defense' | 'magicDefense' | 'speed';

/** 性格完整名（"胆小 速度+ 物攻-"）→ [提升项, 降低项]；无法解析返回 null。 */
export function natureToStats(nature: string | null | undefined): [StatKey, StatKey] | null {
  if (!nature) return null;
  const prefix = nature.split(' ')[0] ?? '';
  const idStr = Object.entries(NATURE_ID_TO_NAME).find(([, n]) => n === prefix)?.[0];
  if (idStr == null) return null;
  const mod = NATURE_ID_TO_MODIFIER[Number(idStr)];
  return mod ? [mod[0] as StatKey, mod[1] as StatKey] : null;
}
