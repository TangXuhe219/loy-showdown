/**
 * ADR-456：B 面板「本回合结算」数据视图与技能斩杀合成（纯函数，可单测）。
 *
 * 数据源 = Rust `battle_status_settlement`（只读 E 层；公式单点在引擎）。
 * 本模块**只做形状校验、字段读取与算术合成**，不复制任何状态伤害公式：
 * - 每层伤害 `perLayer`、tick 次数 `ticks`、死线每层 `freeze.perLayer` 都由引擎下发；
 * - 技能新增层数来自 P0 的图鉴文案估算（`skillStatusDelta.ts`），带「估算」语义；
 * - 合成顺序 = 直伤 → 技能冻结即时检查 → 回合末 DoT → 雪天 +2 → 回合末冻毙检查，
 *   先发生的致死原因胜出（与 `turn_end_phase_resolver` 的实际顺序一致）。
 *
 * ✅ 符合 L1-018（规则数值/公式不下沉到前端）、L1-019（缺数不编，估算显式标注）。
 */

export type StatusTickKind = 'poisonMark' | 'poison' | 'parasite' | 'burn';

export interface StatusSettlementTick {
  kind: StatusTickKind;
  stacks: number;
  /** 当前层数下的单次 tick 伤害。 */
  perTick: number;
  /** 每 1 层的伤害（引擎同式；用于技能新增层数估算）。 */
  perLayer: number;
  /** 本次结算的 tick 次数（毒/毒印受复方汤剂类特性影响）。 */
  ticks: number;
  total: number;
}

export interface StatusSettlementFreeze {
  stacks: number;
  /** 每 1 层的死线（maxHp×5%，向下取整；引擎同式）。 */
  perLayer: number;
  lineNow: number;
  immune: boolean;
  /** "type:ice" / "trait" / "type+trait"；不免疫 = null。 */
  immuneSource: string | null;
  /** 雪天回合末 +2；被免疫/环天顶弧替换 = 0。 */
  weatherAdd: number;
  /** 环天顶弧替换成的星陨层数；未替换 = 0。 */
  weatherReplacedByMeteor: number;
  lineAfterWeather: number;
}

export interface StatusSettlementView {
  ok: boolean;
  side: 'my' | 'enemy';
  hp: number;
  maxHp: number;
  fainted: boolean;
  statuses: StatusSettlementTick[];
  tickTotal: number;
  burnDecayTo: number;
  freeze: StatusSettlementFreeze;
  weather: string;
  weatherTurns: number;
  assumptions: string[];
}

export interface StatusDelta {
  poison?: number;
  poisonMark?: number;
  burn?: number;
  parasite?: number;
  freeze?: number;
}

export interface CombinedSettlement {
  hp: number;
  maxHp: number;
  direct: number;
  stockTick: number;
  deltaTick: number;
  tickTotal: number;
  /** 结算后 HP（下限 0；不扣冻结死线）。 */
  hpAfter: number;
  freezeStacksAfterSkill: number;
  freezeStacksAfterWeather: number;
  freezeLineAfterSkill: number;
  freezeLineAfterWeather: number;
  /** 先发生的致死原因；null = 存活。 */
  lethal: 'direct' | 'settlement' | 'freeze' | null;
  /** 灼烧结算后层数（含技能新增；未存在 = 0）。 */
  burnStacksAfter: number;
}

function finite(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function asStatusKind(v: unknown): StatusTickKind | null {
  return v === 'poisonMark' || v === 'poison' || v === 'parasite' || v === 'burn' ? v : null;
}

/**
 * 解析 Rust 结算 JSON。形状不合法 / ok=false ⇒ null（界面显示不可用，不编数字）。
 */
export function parseStatusSettlement(raw: string | null | undefined): StatusSettlementView | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  let o: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    o = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (o.ok !== true) return null;
  const statuses: StatusSettlementTick[] = [];
  if (Array.isArray(o.statuses)) {
    for (const row of o.statuses) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      const kind = asStatusKind(r.kind);
      if (!kind) continue;
      statuses.push({
        kind,
        stacks: finite(r.stacks),
        perTick: finite(r.perTick ?? r.per_tick),
        perLayer: finite(r.perLayer ?? r.per_layer),
        ticks: Math.max(1, finite(r.ticks, 1)),
        total: finite(r.total),
      });
    }
  }
  const f = (o.freeze && typeof o.freeze === 'object' ? o.freeze : {}) as Record<string, unknown>;
  const freeze: StatusSettlementFreeze = {
    stacks: finite(f.stacks),
    perLayer: finite(f.perLayer ?? f.per_layer),
    lineNow: finite(f.lineNow ?? f.line_now),
    immune: f.immune === true,
    immuneSource: typeof f.immuneSource === 'string' ? f.immuneSource : null,
    weatherAdd: finite(f.weatherAdd ?? f.weather_add),
    weatherReplacedByMeteor: finite(f.weatherReplacedByMeteor ?? f.weather_replaced_by_meteor),
    lineAfterWeather: finite(f.lineAfterWeather ?? f.line_after_weather),
  };
  return {
    ok: true,
    side: o.side === 'my' ? 'my' : 'enemy',
    hp: finite(o.hp),
    maxHp: finite(o.maxHp ?? o.max_hp),
    fainted: o.fainted === true,
    statuses,
    tickTotal: finite(o.tickTotal ?? o.tick_total),
    burnDecayTo: finite(o.burnDecayTo ?? o.burn_decay_to),
    freeze,
    weather: typeof o.weather === 'string' ? o.weather : 'None',
    weatherTurns: finite(o.weatherTurns ?? o.weather_turns),
    assumptions: Array.isArray(o.assumptions)
      ? o.assumptions.filter((x): x is string => typeof x === 'string')
      : [],
  };
}

/**
 * 把一个技能（直伤 + 本次新增状态层数）与存量结算合成「本回合会不会死」。
 *
 * 顺序（与引擎一致）：
 * 1. 直伤 ≥ HP ⇒ direct
 * 2. 技能施加冻结后立即检查：`HP - 直伤 < 死线(存量+本次冻结)` ⇒ freeze
 * 3. 回合末 DoT：`HP - 直伤 - 存量tick - 本次tick ≥ 0` 检查 ⇒ settlement
 * 4. 雪天 +2 后再检查死线 ⇒ freeze
 *
 * 注意：`perLayer × 层数` 与引擎的 `floor(maxHp×rate×层数)` 在逐层取整上可能差 ≤ 层数-1，
 * 本函数用于展示估算；结算区本身的数字用引擎 `total`，不经过这里。
 */
export function combineSettlement(
  settlement: StatusSettlementView | null,
  directDamage: number | null | undefined,
  delta?: StatusDelta | null,
): CombinedSettlement | null {
  if (!settlement || settlement.fainted || settlement.hp <= 0) return null;
  const direct = Math.max(0, Math.round(directDamage ?? 0));
  const byKind = new Map(settlement.statuses.map((s) => [s.kind, s] as const));
  const tickOf = (kind: StatusTickKind): StatusSettlementTick | undefined => byKind.get(kind);
  const addTick = (kind: StatusTickKind, layers: number | undefined): number => {
    const row = tickOf(kind);
    const n = Math.max(0, Math.round(layers ?? 0));
    if (!row || n <= 0) return 0;
    return row.perLayer * n * row.ticks;
  };
  const deltaTick =
    addTick('poisonMark', delta?.poisonMark)
    + addTick('poison', delta?.poison)
    + addTick('parasite', delta?.parasite)
    + addTick('burn', delta?.burn);
  const tickTotal = settlement.tickTotal + deltaTick;
  const hp = settlement.hp;
  const hpAfter = Math.max(0, hp - direct - tickTotal);

  // 免疫只拦新施加；已有冻结层仍算死线（CORR-BATTLE-021）。
  const skillFreeze = settlement.freeze.immune ? 0 : Math.max(0, Math.round(delta?.freeze ?? 0));
  const freezeStacksAfterSkill = settlement.freeze.stacks + skillFreeze;
  const freezeStacksAfterWeather = freezeStacksAfterSkill + settlement.freeze.weatherAdd;
  const freezeLineAfterSkill = settlement.freeze.perLayer * freezeStacksAfterSkill;
  const freezeLineAfterWeather = settlement.freeze.perLayer * freezeStacksAfterWeather;

  let lethal: CombinedSettlement['lethal'] = null;
  if (direct >= hp) {
    lethal = 'direct';
  } else if (freezeStacksAfterSkill > 0 && hp - direct < freezeLineAfterSkill) {
    // 技能施加冻结后的即时检查（先于回合末 DoT）。
    lethal = 'freeze';
  } else if (direct + tickTotal >= hp) {
    lethal = 'settlement';
  } else if (freezeStacksAfterWeather > 0 && hp - direct - tickTotal < freezeLineAfterWeather) {
    // 雪天 +2 在回合末冻毙检查之前。
    lethal = 'freeze';
  }

  const burn = tickOf('burn');
  const burnStacksAfter = Math.floor((burn?.stacks ?? 0) + Math.max(0, Math.round(delta?.burn ?? 0))) / 2;
  return {
    hp,
    maxHp: settlement.maxHp,
    direct,
    stockTick: settlement.tickTotal,
    deltaTick,
    tickTotal,
    hpAfter,
    freezeStacksAfterSkill,
    freezeStacksAfterWeather,
    freezeLineAfterSkill,
    freezeLineAfterWeather,
    lethal,
    burnStacksAfter: Math.floor(burnStacksAfter),
  };
}
