/**
 * 敌方「常见配装」状态（2026-12-01 ADR-441 / F2）。
 *
 * 来源 = `matchEnemyConfigs`（L1 队伍模板 / L2 广场聚合 / 本地缓存 / G5 wiki 兜底），
 * 字段 = 性格 + 个体 + 技能名 + 样本数。**只用于只读估算与候选呈现**（标「估算」），
 * 不写回引擎真值态、不进军师——违反口径即等于用别家配装冒充携带面
 * （CORR-BATTLE-052④ / L1-019）。
 *
 * 独立成模块（不是 poller 内部状态）的原因：poller 已 import mirror，mirror 再用
 * poller 的 getter 会形成环；本模块零依赖，两边都能引。
 *
 * ✅ 符合 L1-016（单点状态）、L1-019（未知不猜；缺字段如实 null）
 */
import type { Stats } from '@web/wasm/damageCore';

/** 与 `EnemyPetConfig['source']` 同值域（这里不 import 以避免把 matcher 的依赖带进来）。 */
export type EnemyCommonSource = 'l1_team' | 'l2_pet' | 'cache' | 'fallback';

export interface EnemyCommonSkillMeta {
  name: string;
  power: number;
  type: string;
  category: string;
}

/** 单个名单槽的常见配装。 */
export interface EnemyCommonBuildSlot {
  /** 名单名（用于 DTO 按名下发候选面）。 */
  name: string;
  natureName: string | null;
  /** 六维增强值（协议/条目键；未知 null）。 */
  ivValues: Record<string, number> | null;
  /** base + 个体 + 性格重算的六维（null = 缺形态条目，估算回落引擎值）。 */
  stats: Stats | null;
  /** 常见技能（带图鉴元数据；仅估算/候选呈现）。 */
  skills: EnemyCommonSkillMeta[];
  source: EnemyCommonSource;
  sampleCount: number;
}

let bySlot = new Map<number, EnemyCommonBuildSlot>();

/** poller 写入（整份替换；随新局清空）。 */
export function setEnemyCommonBySlot(next: Map<number, EnemyCommonBuildSlot>): void {
  bySlot = next;
}

/** 只读读取（键 = 名单槽 0 基）。 */
export function getEnemyCommonBySlot(): ReadonlyMap<number, EnemyCommonBuildSlot> {
  return bySlot;
}

export function resetEnemyCommonBuild(): void {
  bySlot = new Map();
}

/**
 * 引擎下标 → 名单槽（`slotMap` 为「名单槽 → 引擎下标」；无表/未命中按恒等）。
 *
 * 首发旋转下两者不同空间（本局 `敌[3,4,1,5,2,0]`），薄预估/板行的键空间换算都靠它。
 */
export function engineIdxToPanelSlot(slotMap: readonly number[] | null, engineIdx: number): number {
  if (!slotMap || slotMap.length === 0) return engineIdx;
  const slot = slotMap.findIndex((v) => v === engineIdx);
  return slot >= 0 ? slot : engineIdx;
}

/** 取某引擎下标对应的敌方常见配装（仅 enemy 侧；无配置 ⇒ undefined，不猜）。 */
export function commonBuildForEngineIdx(
  side: 'my' | 'enemy',
  engineIdx: number,
  slotMap: readonly number[] | null,
): EnemyCommonBuildSlot | undefined {
  if (side !== 'enemy') return undefined;
  return bySlot.get(engineIdxToPanelSlot(slotMap, engineIdx));
}

/** `battle_quick_damage` 载荷的六维口径（Rust `QuickCombatant`：snake_case、六键全必填）。 */
export interface QuickPayloadStats {
  hp: number;
  attack: number;
  magic_attack: number;
  defense: number;
  magic_defense: number;
  speed: number;
}

/**
 * 常见配装六维 → 快算载荷六维（2026-12-12 实机回归修复）。
 *
 * `Stats` 是 camelCase（`magicAttack`/`magicDefense`，`calculatePetStats` 原生产物），
 * 而 `battle_quick_damage` 的 Rust `QuickCombatant` 只认 snake_case。2026-12-01 ADR-441 F2
 * 把 camelCase 直接 `{...spread}` 进载荷 ⇒ 每条估算都 `bad_json: missing field 'magic_attack'`
 * ⇒ 板行/率行自 12-02 起整局全灭。**估算涉敌必经本函数**——禁止再把槽上的 `stats` 原样展开。
 */
export function commonStatsForQuickPayload(stats: Stats): QuickPayloadStats {
  return {
    hp: stats.hp,
    attack: stats.attack,
    magic_attack: stats.magicAttack,
    defense: stats.defense,
    magic_defense: stats.magicDefense,
    speed: stats.speed,
  };
}
