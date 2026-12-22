/**
 * 技能栏特性格 id 归一化（纯函数，无依赖——node --test 可直接加载）。
 *
 * 2026-12-23 不死鸟定因批：协议技能栏 et=35 的特性格（pos=12）携带 8 位 id
 * （= 6 位特性 id ×100，如 20015100 = 不死鸟 200151）；et=7/et=1 施放观测则是
 * 6 位本体。消费方（`protocolTruthFeed.noteDeclaredTrait`）统一走本归一化。
 */

/** 8 位特性格 id（×100 形态）归一到 6 位特性 id；其余原样返回。 */
export function normalizeTraitBarId(id: number): number {
  return id >= 20000000 && id % 100 === 0 ? Math.floor(id / 100) : id;
}
