/**
 * 技能槽显示顺序（2026-11-11 实机「传动看不出」事故收敛）。
 *
 * ## 事故
 *
 * 引擎每回合按传动改写 `skill_slot_order`（号位 → 携带技能下标），且端到端契约测试证明
 * 导出正确。但界面永远显示原始顺序——因为排序判据写的是
 * `order.length === specs.length`，而 `skills` 里**含「聚能」等运行时技能**，
 * 长度恒比 `order` 多 1 ⇒ 判据恒 false ⇒ 静默回退自然序，**排序代码从未执行过**。
 *
 * ## 口径
 *
 * - `order` 覆盖的是**携带技能**（0..n）；`skills` = 携带技能 + 聚能 + 授予技。
 * - 先按 `order` 取携带技能，再把未被 `order` 覆盖的技能（聚能/授予技）追加在后面；
 *   面板把聚能放进固定槽，不依赖这里的相对位置。
 * - `order` 缺失/为空 ⇒ 原样返回（旧产物兼容），**不猜**。
 */

export interface PanelSkillLike {
  name: string;
}

export function orderPanelSkills<T extends PanelSkillLike>(specs: T[], order: number[] | null | undefined): T[] {
  if (!order || order.length === 0) return specs;
  const picked: T[] = [];
  for (const idx of order) {
    const s = specs[idx];
    if (s) picked.push(s);
  }
  // 未被号位覆盖的（聚能 / 授予技）：保持原有相对顺序追加
  const rest = specs.filter((_, i) => !order.includes(i));
  return [...picked, ...rest];
}
