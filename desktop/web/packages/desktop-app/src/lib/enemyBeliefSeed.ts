/**
 * ADR-514 P1：敌方配置匹配产物 → belief 预设 seed 的纯逻辑（可单测）。
 *
 * 设计边界：
 * - 只有真实配置聚合（L1 模板 `l1_team` / L2 广场 `l2_pet`）可 seed；
 *   `cache`（来源不可考的本地缓存回放）与 `fallback`（G5 wiki 使用率推测，
 *   ADR-263 停发档）不 seed——不把推测值伪装成预设先验（L1-019）。
 * - 性格 / 个体六维任一缺失 ⇒ 不 seed（不猜、不做默认兜底）。
 * - **只覆盖属性维**（性格+个体）；技能面见 CORR-BATTLE-052④——推断配装不进引擎，
 *   P1 不 seed 技能面（ADR-514 勘误：整队强命中信号恢复后另批评估）。
 * - 防重挂键 = `${epochKey}:${slot}`：同局同槽无论成功/失败只尝试一次——观测矛盾
 *   ≥2 自动弃置后本局不得自动重挂（ADR-514 D3 语义）；局切换由调用方清空整个 Map。
 *
 * ✅ 符合 L1-016（纯函数单点）、L1-019（缺字段不猜）
 */
import type { EnemyPetConfig } from './assistantEnemyConfigMatcher';

/** 可 seed 的单个槽位（ivs 顺序 = hp/attack/magic_attack/defense/magic_defense/speed）。 */
export type SeedEligibleSlot = {
  slot: number;
  natureName: string;
  ivs: [number, number, number, number, number, number];
  /** wasm `battle_seed_enemy_belief` 的 source 留痕（'formation-l1' / 'plaza-l2'）。 */
  source: string;
};

/** matcher source → 引擎 seed source 留痕（仅真实聚合两类可 seed）。 */
const SEED_SOURCE_TAG: Partial<Record<EnemyPetConfig['source'], string>> = {
  l1_team: 'formation-l1',
  l2_pet: 'plaza-l2',
};

/** matcher `ivValues` 键序（对齐引擎入参顺序 hp/attack/magic_attack/defense/magic_defense/speed）。 */
const IV_KEYS = ['hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed'] as const;

/**
 * ADR-514 P1：判定匹配槽位是否可 seed 进 belief（预设档）。
 * 真实配置聚合（L1 模板交集 / L2 广场聚合）→ 可 seed；
 * 'cache'（来源不可考的本地缓存回放）与 'fallback'（G5 wiki 使用率推测，
 * ADR-263 停发档）→ 不 seed。nature/iv 六维不全 → 不可 seed（不猜）。
 * 判定只看属性维（性格+个体）；技能面不参与（CORR-BATTLE-052④）。
 */
export function seedEligibleSlots(matched: Map<number, EnemyPetConfig>): SeedEligibleSlot[] {
  const out: SeedEligibleSlot[] = [];
  for (const [slot, cfg] of matched) {
    const sourceTag = SEED_SOURCE_TAG[cfg.source];
    if (!sourceTag) continue;
    const natureName = typeof cfg.natureName === 'string' ? cfg.natureName.trim() : '';
    if (!natureName) continue;
    if (!cfg.ivValues) continue;
    const rawIvs = IV_KEYS.map((k) => cfg.ivValues?.[k]);
    if (rawIvs.some((v) => typeof v !== 'number' || !Number.isFinite(v))) continue;
    out.push({
      slot,
      natureName,
      ivs: rawIvs as [number, number, number, number, number, number],
      source: sourceTag,
    });
  }
  out.sort((a, b) => a.slot - b.slot);
  return out;
}

/** 防重挂键：局 epoch + 槽位。 */
export function enemyBeliefSeedKey(epochKey: string, slot: number): string {
  return `${epochKey}:${slot}`;
}

/**
 * 该 epoch 该槽是否尚未尝试过 seed。
 * 成功/失败均写入 Map（防每轮重试风暴）；矛盾弃置后本局不得自动重挂（ADR-514 D3）。
 */
export function shouldAttemptEnemyBeliefSeed(
  seeded: ReadonlyMap<string, string>,
  epochKey: string,
  slot: number,
): boolean {
  return !seeded.has(enemyBeliefSeedKey(epochKey, slot));
}

/** 记录一次 seed 尝试（status 供日志/排查，任何结果都入账防重挂）。 */
export function recordEnemyBeliefSeedAttempt(
  seeded: Map<string, string>,
  epochKey: string,
  slot: number,
  status: string,
): void {
  seeded.set(enemyBeliefSeedKey(epochKey, slot), status);
}

/** 局切换复位：清空整个防重挂 Map（新局允许重新 seed）。 */
export function clearEnemyBeliefSeedAttempts(seeded: Map<string, string>): void {
  seeded.clear();
}
