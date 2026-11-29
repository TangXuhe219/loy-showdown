/**
 * 共鸣/队伍魔法的「口径归一」单点（2026-11-11 实机事故定因）。
 *
 * ## 为什么需要
 *
 * 同一个队伍魔法在链路上有三种写法，混用会**静默失效**：
 * - **中文名**（引擎 `resonance_magic` / 快照 `my_resonance_magic`）：`愿力强化` / `进化之力` / `光合治愈`；
 * - **item_id**（队伍配置 / 背包）：104002 / 104007 / 104001；
 * - **引擎类型**（`ResonanceMagicAttack`）：`willpower_enhance` / `evolution_power` / `photosynthesis_heal`。
 *
 * 事故（用户 2026-11-11）：「进化之力**压根不显示按钮和图标，背包里啥也没有**」——
 * 快照给的是中文名，而背包列表用 `['photosynthesisHeal','evolution','wish']` 过滤、
 * armed 主题用 snake_case 表查 ⇒ 两处都匹配不上，界面像没装备任何魔法。
 *
 * ## 边界
 *
 * 认不出返回 `null`（不猜成某一型）——猜错会让按钮显示错误文案，比不显示更坏。
 * 纯函数、无 React 依赖，便于脱离 UI 单测。
 */

/** 共鸣魔法引擎类型（对齐 `ResonanceMagicAttack`）。 */
export type ResonanceKind = 'willpower_enhance' | 'evolution_power' | 'photosynthesis_heal';

/** item_id → 引擎类型（对齐 `data/resonance_magics.json`；未知 id 返回 null 走通用文案）。 */
export function resonanceTypeOfMagicId(magicId: number | null | undefined): ResonanceKind | null {
  const map: Record<number, ResonanceKind> = {
    104001: 'photosynthesis_heal',
    104002: 'willpower_enhance',
    104007: 'evolution_power',
  };
  return magicId != null ? map[magicId] ?? null : null;
}

/** 任意口径（中文名 / item_id / 引擎类型）→ 引擎类型；认不出 ⇒ null。 */
export function normalizeResonanceKind(value: string | number | null | undefined): ResonanceKind | null {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return resonanceTypeOfMagicId(value);
  const raw = String(value).trim();
  // 已经是引擎类型
  if (raw === 'willpower_enhance' || raw === 'evolution_power' || raw === 'photosynthesis_heal') return raw;
  // 旧数据/旧 UI kind 的 camelCase 写法（曾用于事件标签表，取反查表会显示原始键）
  if (raw === 'willpowerEnhance') return 'willpower_enhance';
  if (raw === 'evolutionPower') return 'evolution_power';
  if (raw === 'photosynthesisHeal') return 'photosynthesis_heal';
  // 纯数字字符串：按 item_id
  if (/^\d+$/.test(raw)) return resonanceTypeOfMagicId(Number(raw));
  // 中文名
  if (raw.includes('愿力')) return 'willpower_enhance';
  if (raw.includes('进化')) return 'evolution_power';
  if (raw.includes('光合')) return 'photosynthesis_heal';
  return null;
}
