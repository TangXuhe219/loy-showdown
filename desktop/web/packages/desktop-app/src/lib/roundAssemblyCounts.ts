/**
 * ADR-582 §5 桥级单源化：TS 动作桶名 + 行级消歧事实 → canonical kind 词汇（Rust
 * `RoundActionKind::parse` 同词汇）。纯函数零依赖（plain `node --test` 可直测），
 * 供 `assistantBattleMirror` 的 `deriveCounter` / `deriveCountsAsAction` 桥实现共用。
 *
 * 两个「字符串解析不出 canonical kind」边角（ADR-582 §5 债务登记原文）的消歧事实：
 * - **damage 行走 skill 桶**（`meta.damageLine`，et=4 施放锚伤害行）⇒ `damage`；
 * - **阵亡强制换人走 switch 桶**（`meta.forcedSwitch`，et=13/出战位派生的强制换人帧）
 *   ⇒ `forced_switch`（Rust parse ADR-582 §5 起接受该 derive 桥显式词汇；记录字符串
 *   仍不含该词）。
 *
 * 不猜清单（L1-019）：
 * - `buff` 桶无 canonical kind ⇒ null；
 * - `magic` 桶 ⇒ null：Rust 表的 `Magic` 只定义了「**携带**提示（不计行动）」，而 TS
 *   把「**使用**共鸣魔法」（mg:use / mg:et50）按计行动上报——携带/使用在桶层不可分型，
 *   域语义未经裁定前桥不猜（ADR-582 §5 收敛批显式登记：待裁定后 Rust 增词汇再放开）。
 */

/** canonical kind 词汇（`RoundAssemblyDeriveInput.kind` 同型）。 */
export type BridgeCanonicalKind =
  | 'cast'
  | 'switch'
  | 'damage'
  | 'faint'
  | 'magic'
  | 'forced_switch';

/**
 * 桶名 + 行级事实 → canonical kind；null = 不可解析（调用方回退显式实参/旧文本判据）。
 * `facts.damageLine` / `facts.forcedSwitch` 缺省 = 无该事实（deriveCounter 旧路径等价传入空）。
 */
export function resolveBridgeCanonicalKind(
  bucket: string,
  facts: { damageLine?: boolean; forcedSwitch?: boolean } | null | undefined,
): BridgeCanonicalKind | null {
  if (facts?.damageLine && (bucket === 'skill' || bucket === 'trait')) return 'damage';
  if (bucket === 'switch' && facts?.forcedSwitch) return 'forced_switch';
  if (bucket === 'magic') return null; // 携带/使用未分型（见模块头「不猜清单」）
  const kindMap: Record<string, BridgeCanonicalKind> = {
    skill: 'cast',
    trait: 'cast',
    switch: 'switch',
    faint: 'faint',
  };
  return kindMap[bucket] ?? null;
}
