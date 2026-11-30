/**
 * ADR-433 D3：连击/多段技**后续段**判据（纯函数，零依赖）。
 *
 * 协议语义（`PetSyncInfo`，`faint.rs`）：
 * - `damage` = **未截断真伤害**（f11/f13）；
 * - `overflow` = `f12` = 剩余血 − 伤害（击杀时负）；
 * - `hp_change` = 实扣（目标已死时 = 0）。
 *
 * 判据：带符号域 `damage + overflow ≤ 0`（= 目标剩余血 ≤ 0 ⇒ 这一刀打在尸体上）。
 * 击杀瞬间剩余血 > 0 ⇒ 和为正（**不是**后续段，是真观测）；后续段剩余血 0
 * ⇒ `overflow = −damage` ⇒ 和 = 0。
 *
 * 为什么只判「打尸体」而不判「同一次施放只看首段」：多段技如果目标还没死，每段都带
 * 新的剩余血/伤害信息（受击方六维的新约束），不能丢；已死后的段才是无新信息的重复。
 * 事故局（`ledger_1796024449507_925548_1`）：虫群一次施放 5~7 段，其中 4~6 段打尸体，
 * 旧实现每段各计一条观测/一次矛盾 ⇒ 6 条矛盾实为 2 次施放。
 */
export function isComboFollowup(
  damage: number,
  overflow: number | null | undefined,
): boolean {
  if (typeof damage !== 'number' || !Number.isFinite(damage)) return false;
  if (typeof overflow !== 'number' || !Number.isFinite(overflow)) return false;
  return damage + overflow <= 0;
}
