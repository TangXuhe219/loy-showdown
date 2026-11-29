/**
 * 归属 P0：playerId 判侧（纯函数，零依赖）。
 *
 * 2026-11-12 局4：perform 内层 909 条事件里 actorSlot 仅 8.8%、枚举更少，而 Rust 侧已从
 * `f37.f1` 抽出施放者 playerId（>1e8 无歧义）。两军对局只有两个 playerId，与 myPlayerId
 * 比对即可定侧——不依赖「簇段空间哪侧占低段」的每局随机性。
 *
 * 抽成独立纯模块的原因：`protocolTruthFeed.ts` 带无扩展名 import，Node 原生类型擦除加载不了
 * （仓内单测一律只测纯核心，见 truthCompareCore.test.ts 头注）。本函数零依赖 ⇒ 可直测。
 */

export type PlayerSide = 'my' | 'enemy';

/**
 * 判定施放者侧别。
 *
 * @param actorPlayerId 施放者 playerId（协议 `f37.f1`；null/undefined/0 = 未观测到）
 * @param myPlayerId    本局我方 playerId（identity 判定结果；null/0 = 尚未判定）
 * @returns 侧别；任一侧信息缺失即返回 null（**不猜**，调用方继续走槽位/枚举路径）
 */
export function sideByPlayerId(
  actorPlayerId: number | null | undefined,
  myPlayerId: number | null | undefined,
): PlayerSide | null {
  if (typeof actorPlayerId !== 'number' || actorPlayerId <= 0) return null;
  if (typeof myPlayerId !== 'number' || myPlayerId <= 0) return null;
  return actorPlayerId === myPlayerId ? 'my' : 'enemy';
}
