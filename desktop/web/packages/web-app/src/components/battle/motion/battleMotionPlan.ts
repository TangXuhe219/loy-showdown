/**
 * 对战动效计划（ADR-336 / ADR-373）——**纯函数，无 React / DOM 依赖**。
 *
 * ```
 * 引擎事件流 → buildMotionPlan(纯函数) → MotionPlan → 渲染层按下发动作
 * ```
 *
 * ## 词汇表（9 动作，封闭；新增动作必须先有协议事件）
 *
 * | 事件 | 动作 |
 * |---|---|
 * | `damage`（攻击技能只发 damage） | 攻方 `attack-lunge` + 受方 `hit-shake` |
 * | `skill_used.category=="status"` | `status-cast` |
 * | `skill_used.category=="defense"` | `guard-brace` |
 * | `resonance` | `resonance-cast`（固定单一淡色，不做三色） |
 * | `faint` | `faint-collapse` |
 * | `revive` | `revive-rise` |
 * | `switch` | `swap-in` |
 *
 * `status_tick` 走 `hit-shake`（轻）；`heal` 只出浮字。
 *
 * ## 应对编排（ADR-373，用户 2026-11-20 口径 = 游戏内实际表现）
 *
 * **被应对一方的动作先出；演到 30% 时应对动作插入，同时被应对动作慢放；随后两个动作各自播完。**
 * 不做金环、不做关系标签，三种应对（防御应对攻击 / 攻击应对状态 / 状态应对防御）
 * 靠「谁先动、谁后动、各自是什么动作」自然区分。
 *
 * 数据依据：
 * - 应对方 = `is_counter_success=true` 的 `damage`（攻击应对）或 `skill_used`（状态/防御应对）；
 * - 被应对技能类别 = 被应对方同回合的动作事件；被应对技能被打断（无事件）时用
 *   应对成功方事件上的 `countered_skill_category`（ADR-373 additive 字段）合成。
 *
 * ## 拍（beat）＝ 与战报横幅对齐的调度单位
 *
 * 计划按拍组织：每条产动效的事件一拍，拍携带**横幅行号** `row` 与绝对时刻 `atMs`。
 * Web 横幅第 0 行在 `step` 出现（`firstRowAtMs=step`），Android 在第 0 行立即出现
 * （`firstRowAtMs=0`）——由调用方经 `timing` 传入，计划层不猜平台。
 *
 * ## 降级（reducedMotion）
 *
 * 位移/震屏/闪白整类丢弃，只留伤害浮字与颜色变化——浮字是读数，不是装饰。
 * 降级后拍仍在（floats-only 拍），调度器照常按时刻播放浮字。
 *
 * ## 边界
 *
 * 不产生任何"玩家看不到的"动画：事件里没有的信息（例如隐藏特性触发）不会在这里凭空出现
 * （CORR-BATTLE-062 / CORR-BATTLE-064）。
 */
import type { DamageDerivationView } from '../derivationDecode';
import type { BattleSide } from './battleSideOfPet';

/** 动效词汇表（封闭集合，9 动作）。 */
export type MotionAction =
  | 'idle'
  | 'attack-lunge'
  | 'status-cast'
  | 'guard-brace'
  | 'resonance-cast'
  | 'hit-shake'
  | 'faint-collapse'
  | 'revive-rise'
  | 'swap-in';

/** 命中分级：决定震屏力度与闪白色（克制/抵抗要一眼看出来）。 */
export type HitTier = 'super' | 'normal' | 'resist' | 'counter';

/** 技能动作大类（由事件类别推出，不读客户端技能表）。 */
export type SkillKind = 'attack' | 'status' | 'defense';

export interface EventLike {
  kind: string;
  payload?: Record<string, unknown>;
}

/**
 * 计划的时间参数（由调用方从设计令牌/横幅速度构造）。
 *
 * 计划层不 import 令牌：Web 从 `animation.battle` 解析毫秒，Android 从 `Tokens.Battle`
 * 取同值——两端用同一份 `MotionTiming` 形状，口径不漂移。
 */
export interface MotionTiming {
  /** 横幅每行步进（ms）。 */
  stepMs: number;
  /** 横幅第 0 行出现时刻（Web=step / Android=0）。 */
  firstRowAtMs: number;
  /** 普通攻击命中点（前冲峰值 45%）。 */
  impactDelayMs: number;
  /** 各动作动画时长（ms；idle=0）。 */
  actionDurationMs: Record<MotionAction, number>;
  /** 浮字驻留时长（用于计算本回合演完时刻）。 */
  floatDurationMs: number;
  shakeDurationMs: number;
  flashDurationMs: number;
}

/** 应对插入点（被应对动作的 30% 处）与慢放倍率（0.5x）——两端同值。 */
export const COUNTER_INSERT_RATIO = 0.3;
export const COUNTER_SLOW_FACTOR = 0.5;
/** 攻击前冲峰值在 keyframes 里的进度（与 battleMotionCss 同源）。 */
export const ATTACK_IMPACT_PROGRESS = 0.45;

export interface UnitMotion {
  side: BattleSide;
  /** 精灵 id（有则带，供渲染层定位到具体立绘）。 */
  petId: string | null;
  action: MotionAction;
  /** 动作序号：同一帧里同一单位可能先后动作，渲染层按序播放/重启。 */
  order: number;
  /** 相对拍起点的延迟（ms）：命中点/应对插入点。 */
  delayMs?: number;
  /** 该动作的基准动画时长（已按回放倍速缩放；渲染层据此设 CSS animation-duration）。 */
  durationMs?: number;
  /** 慢放起点（相对该单位动作开始；ms）。仅应对编排的被应对方使用。 */
  slowAtMs?: number;
  /** 慢放倍率（0.5 = 半速）。 */
  slowFactor?: number;
  /** 含慢放后的有效时长（调度器保活用）。 */
  effectiveDurationMs?: number;
}

export interface FloatSpec {
  side: BattleSide;
  /** 展示内容（已格式化的数值文本，如 `-128`、`+40`）。 */
  text: string;
  kind: 'damage' | 'heal' | 'energy' | 'status';
  /** 同侧多条时的序号（渲染层据此横向错峰）。 */
  index: number;
  /** 相对拍起点的延迟（ms）。 */
  delayMs?: number;
}

export interface ShakeSpec {
  side: BattleSide;
  power: 'light' | 'heavy';
  /** 相对拍起点的延迟（ms）。 */
  delayMs?: number;
}

/** 需要闪白的单位（克制闪白更强，为渲染层提供分级）。 */
export interface FlashSpec {
  side: BattleSide;
  petId: string | null;
  tier: HitTier;
  /** 相对拍起点的延迟（ms）。 */
  delayMs?: number;
  /** 同侧连续闪白的重启序号（渲染层作 key）。 */
  order?: number;
}

/** 一拍 = 一条产动效事件的全套呈现（与横幅第 row+1 行同刻播放）。 */
export interface MotionBeat {
  /** 源事件在「过滤 phase_start 后的事件列表」里的下标（横幅行号，0 起）。 */
  row: number;
  /** 相对回合开始的绝对播放时刻（ms）。 */
  atMs: number;
  units: UnitMotion[];
  floats: FloatSpec[];
  shakes: ShakeSpec[];
  flashes: FlashSpec[];
}

export interface MotionPlan {
  units: UnitMotion[];
  floats: FloatSpec[];
  shakes: ShakeSpec[];
  flashes: FlashSpec[];
  /** 按事件顺序的拍列表（调度器唯一消费形状；聚合数组仅供测试/旧消费方）。 */
  beats: MotionBeat[];
  /** 本回合演完时刻（含动作/浮字/闪白/震屏；不含换气间隔）。 */
  endMs: number;
  /** 横幅行数（过滤 phase_start；即使没有动效也用于回放驻留）。 */
  rowCount: number;
  /** 空计划（无事件 / 全部被降级过滤）：调用方据此跳过调度，不白起定时器。 */
  empty: boolean;
}

export interface BuildMotionPlanInput {
  events: EventLike[];
  /** （精灵 id, 玩家 id?）→ 侧别。返回 null 表示无法判定（不猜，按「无侧别」处理）。 */
  sideOfPet: (petId: string, playerId?: string) => BattleSide | null;
  timing: MotionTiming;
  /** 系统「减少动态效果」偏好。 */
  reducedMotion?: boolean;
}

const EMPTY_PLAN: MotionPlan = {
  units: [],
  floats: [],
  shakes: [],
  flashes: [],
  beats: [],
  endMs: 0,
  rowCount: 0,
  empty: true,
};

/**
 * 事件载荷双形状兼容（wire 嵌套 payload / 本地引擎平铺）。
 * payload 为空对象时回退事件本体——双保险：wireEvent.ts 修了源头，这里兜历史数据。
 */
function payloadOf(ev: EventLike): Record<string, unknown> {
  if (ev.payload && Object.keys(ev.payload).length > 0) return ev.payload;
  return ev as unknown as Record<string, unknown>;
}

function str(p: Record<string, unknown>, key: string): string {
  const v = p[key];
  return v == null ? '' : String(v);
}

function num(p: Record<string, unknown>, key: string): number {
  const v = p[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** 事件的 player_id（空串 = 未带，归一成 undefined，让侧别解析走 id 表）。 */
function playerIdOf(p: Record<string, unknown>): string | undefined {
  const v = str(p, 'player_id');
  return v === '' ? undefined : v;
}

function opposite(side: BattleSide): BattleSide {
  return side === 'my' ? 'opp' : 'my';
}

/**
 * 从伤害事件里读命中分级。
 *
 * 只认**已经随事件下发**的依据：`derivation` 的克制倍率与应对标记。
 * 没有 derivation（旧包 / 服务端未透传）⇒ 退化成 `normal`，**不前端补算克制**。
 */
export function hitTierOf(p: Record<string, unknown>): HitTier {
  if (p.is_counter_success === true) return 'counter';
  const derivation = p.derivation as Partial<DamageDerivationView> | undefined;
  const mult = derivation?.inputs?.typeModifier;
  if (typeof mult !== 'number') return 'normal';
  if (mult > 1) return 'super';
  if (mult < 1) return 'resist';
  return 'normal';
}

/** 原始技能类别 → 技能动作大类（`physical/magical` = 攻击）。 */
export function skillKindOfCategory(category: string): SkillKind | null {
  if (category === 'physical' || category === 'magical') return 'attack';
  if (category === 'status') return 'status';
  if (category === 'defense') return 'defense';
  return null;
}

/** 技能动作大类 → 动作词汇。 */
export function actionOfSkillKind(kind: SkillKind): MotionAction {
  if (kind === 'defense') return 'guard-brace';
  if (kind === 'status') return 'status-cast';
  return 'attack-lunge';
}

function durationOf(timing: MotionTiming, action: MotionAction): number {
  const d = timing.actionDurationMs[action];
  return Number.isFinite(d) && d > 0 ? d : 0;
}

// ── 事件扫描（应对编排需要两遍：先找应对对，再按锚点输出场景） ───────────────────

interface ScanItem {
  /** 原事件下标（含 phase_start，便于抑制时定位）。 */
  index: number;
  /** 横幅行号（phase_start = -1）。 */
  row: number;
  ev: EventLike;
  p: Record<string, unknown>;
  playerId?: string;
  kind: string;
  /** 该事件的「动作方」侧别（damage=攻方 / skill_used=施法方 / switch=新宠方）。 */
  side: BattleSide | null;
  /** 动作方精灵 id。 */
  petId: string | null;
  skillKind: SkillKind | null;
  action: MotionAction | null;
  /** 攻击伤害事件的受方侧别（仅 damage）。 */
  defenderSide: BattleSide | null;
  defenderPetId: string | null;
  isCounter: boolean;
  /** 应对成功方事件上带的「被应对技能类别」（ADR-373）。 */
  counteredCategory: string | null;
}

interface CounterScene {
  /** 应对成功方事件下标。 */
  counterIndex: number;
  /** 被应对方动作事件下标（被打断时 null）。 */
  counteredIndex: number | null;
  /** 场景挂在哪条事件的拍上。 */
  anchorIndex: number;
  counterSide: BattleSide;
  counteredSide: BattleSide;
  counterPetId: string | null;
  counteredPetId: string | null;
  counterAction: MotionAction;
  counteredAction: MotionAction;
  /** 被应对方是攻击时，它的伤害载荷（用于命中浮字/闪白/震屏）。 */
  counteredDamage: Record<string, unknown> | null;
  /** 应对方是攻击时，它的伤害载荷。 */
  counterDamage: Record<string, unknown> | null;
  /** 被应对动作起点 = 锚点拍起点（相对拍）。 */
  slowAtMs: number;
  effectiveCounteredMs: number;
  counterStartMs: number;
  /** 被应对攻击的命中时刻（相对拍起点；仅 attacked 时）。 */
  counteredImpactMs: number | null;
  /** 应对攻击的命中时刻（相对拍起点；仅 attack 应对时）。 */
  counterImpactMs: number | null;
}

/**
 * 被应对动作的「进度 → 场景时间」换算。
 *
 * 前 30% 按原速，30% 之后按 `COUNTER_SLOW_FACTOR` 慢放；攻击峰值在
 * `ATTACK_IMPACT_PROGRESS`，用于把命中浮字/闪白/震屏对齐到慢放后的命中点。
 */
function progressTimeMs(progress: number, durationMs: number): number {
  const slowAt = durationMs * COUNTER_INSERT_RATIO;
  if (progress <= COUNTER_INSERT_RATIO) return progress * durationMs;
  return slowAt + ((progress - COUNTER_INSERT_RATIO) * durationMs) / COUNTER_SLOW_FACTOR;
}

function scanEvents(
  events: EventLike[],
  sideOfPet: (petId: string, playerId?: string) => BattleSide | null,
): { items: ScanItem[]; rowCount: number } {
  const items: ScanItem[] = [];
  let row = -1;
  for (let index = 0; index < events.length; index += 1) {
    const ev = events[index];
    if (ev.kind === 'phase_start') {
      items.push({
        index,
        row: -1,
        ev,
        p: payloadOf(ev),
        kind: ev.kind,
        side: null,
        petId: null,
        skillKind: null,
        action: null,
        defenderSide: null,
        defenderPetId: null,
        isCounter: false,
        counteredCategory: null,
      });
      continue;
    }
    row += 1;
    const p = payloadOf(ev);
    const playerId = playerIdOf(p);
    let side: BattleSide | null = null;
    let petId: string | null = null;
    let skillKind: SkillKind | null = null;
    let action: MotionAction | null = null;
    let defenderSide: BattleSide | null = null;
    let defenderPetId: string | null = null;

    switch (ev.kind) {
      case 'damage': {
        petId = str(p, 'attacker_id') || null;
        side = sideOfPet(str(p, 'attacker_id'), playerId);
        defenderPetId = str(p, 'defender_id') || null;
        defenderSide = sideOfPet(str(p, 'defender_id'), playerId);
        skillKind = 'attack';
        action = 'attack-lunge';
        break;
      }
      case 'skill_used': {
        petId = str(p, 'pet_id') || null;
        side = sideOfPet(str(p, 'pet_id'), playerId);
        skillKind = str(p, 'category') === 'defense' ? 'defense' : 'status';
        action = actionOfSkillKind(skillKind);
        break;
      }
      case 'resonance': {
        side = sideOfPet('', playerId);
        action = 'resonance-cast';
        break;
      }
      case 'faint': {
        petId = str(p, 'pet_id') || null;
        side = sideOfPet(str(p, 'pet_id'), playerId);
        action = 'faint-collapse';
        break;
      }
      case 'revive': {
        petId = str(p, 'pet_id') || null;
        side = sideOfPet(str(p, 'pet_id'), playerId);
        action = 'revive-rise';
        break;
      }
      case 'switch': {
        const newId = str(p, 'new_pet_id');
        const oldId = str(p, 'old_pet_id');
        petId = newId || oldId || null;
        side = sideOfPet(newId, playerId) ?? sideOfPet(oldId, playerId);
        action = 'swap-in';
        break;
      }
      case 'status_tick': {
        petId = str(p, 'pet_id') || null;
        side = sideOfPet(str(p, 'pet_id'), playerId);
        action = 'hit-shake';
        break;
      }
      case 'heal': {
        petId = str(p, 'pet_id') || null;
        side = sideOfPet(str(p, 'pet_id'), playerId);
        break;
      }
      default:
        break;
    }

    items.push({
      index,
      row,
      ev,
      p,
      playerId,
      kind: ev.kind,
      side,
      petId,
      skillKind,
      action,
      defenderSide,
      defenderPetId,
      isCounter: p.is_counter_success === true,
      counteredCategory: str(p, 'countered_skill_category') || null,
    });
  }
  return { items, rowCount: row + 1 };
}

/** 找被应对方的动作事件（同回合、对方侧、与类别匹配；取离应对事件最近的一条）。 */
function isCounteredActionCandidate(it: ScanItem, counteredSide: BattleSide): boolean {
  if (it.side !== counteredSide) return false;
  if (it.kind === 'damage') {
    // 被应对的攻击：对方侧的攻击伤害；排除技能效果触发的「反击」行。
    return !it.isCounter && str(it.p, 'skill_id') !== 'counter';
  }
  return it.kind === 'skill_used';
}

function findCounteredItem(
  items: ScanItem[],
  counter: ScanItem,
  kind: SkillKind,
): ScanItem | null {
  const counteredSide = opposite(counter.side as BattleSide);
  const candidates = items.filter((it) => {
    if (it.index === counter.index || it.row < 0) return false;
    if (it.side !== counteredSide) return false;
    if (kind === 'attack') {
      return it.kind === 'damage' && !it.isCounter && str(it.p, 'skill_id') !== 'counter';
    }
    return it.kind === 'skill_used' && it.skillKind === kind;
  });
  if (candidates.length === 0) return null;
  // 同回合至多一条；若有杂项，取事件下标最近的一条（应对方先手，通常在后）。
  return candidates.reduce((best, cur) =>
    Math.abs(cur.index - counter.index) < Math.abs(best.index - counter.index) ? cur : best,
  );
}

/** 旧数据无 `countered_skill_category`：从被应对方同回合的动作事件反推类别。 */
function findCounteredItemAny(items: ScanItem[], counter: ScanItem): ScanItem | null {
  const counteredSide = opposite(counter.side as BattleSide);
  const candidates = items.filter(
    (it) => it.index !== counter.index && it.row >= 0 && isCounteredActionCandidate(it, counteredSide),
  );
  if (candidates.length === 0) return null;
  return candidates.reduce((best, cur) =>
    Math.abs(cur.index - counter.index) < Math.abs(best.index - counter.index) ? cur : best,
  );
}

function buildCounterScenes(items: ScanItem[], timing: MotionTiming): CounterScene[] {
  const scenes: CounterScene[] = [];
  for (const counter of items) {
    if (counter.row < 0 || !counter.isCounter) continue;
    if (counter.kind !== 'damage' && counter.kind !== 'skill_used') continue;
    if (!counter.side || !counter.action) continue;
    const counteredSide = opposite(counter.side);

    // 被应对技能类别：优先事件字段；旧数据缺字段时用被应对方事件反推。
    const fieldKind = counter.counteredCategory
      ? skillKindOfCategory(counter.counteredCategory)
      : null;
    // 新数据用字段精确匹配；旧数据缺字段时从对方同回合动作事件反推（找不到才降级）。
    const counteredItem = fieldKind
      ? findCounteredItem(items, counter, fieldKind)
      : findCounteredItemAny(items, counter);
    const counteredKind = fieldKind ?? counteredItem?.skillKind ?? null;
    if (!counteredKind) continue; // 旧数据且被应对事件也不存在 ⇒ 只播应对动作（走普通路径）。
    const counteredAction = actionOfSkillKind(counteredKind);
    const anchor = counteredItem ?? counter;
    const d1 = durationOf(timing, counteredAction);
    if (d1 <= 0) continue;

    const slowAtMs = Math.round(d1 * COUNTER_INSERT_RATIO);
    const effectiveCounteredMs = Math.round(
      slowAtMs + (d1 - slowAtMs) / COUNTER_SLOW_FACTOR,
    );
    const counterStartMs = slowAtMs;
    const counterDamage =
      counter.kind === 'damage' ? counter.p : null;
    const counteredDamage =
      counteredItem && counteredItem.kind === 'damage' ? counteredItem.p : null;

    scenes.push({
      counterIndex: counter.index,
      counteredIndex: counteredItem?.index ?? null,
      anchorIndex: anchor.index,
      counterSide: counter.side,
      counteredSide,
      counterPetId: counter.petId,
      counteredPetId: counteredItem?.petId ?? null,
      counterAction: counter.action,
      counteredAction,
      counteredDamage,
      counterDamage,
      slowAtMs,
      effectiveCounteredMs,
      counterStartMs,
      counteredImpactMs:
        counteredDamage != null
          ? Math.round(progressTimeMs(ATTACK_IMPACT_PROGRESS, d1))
          : null,
      counterImpactMs:
        counterDamage != null
          ? Math.round(counterStartMs + ATTACK_IMPACT_PROGRESS * durationOf(timing, counter.action))
          : null,
    });
  }
  return scenes;
}

/**
 * 构建动效计划。
 *
 * 事件按传入顺序消费（引擎事件流本身是有序的）；每条产动效的事件产一拍。
 * 应对场景例外：动作/命中特效统一挂到锚点拍（被应对方动作事件，缺失时挂应对事件），
 * 两条源事件在各自拍内不再重复输出。
 */
export function buildMotionPlan(input: BuildMotionPlanInput): MotionPlan {
  const { events, sideOfPet, timing, reducedMotion = false } = input;
  if (!events || events.length === 0) return EMPTY_PLAN;

  const { items, rowCount } = scanEvents(events, sideOfPet);
  const scenes = buildCounterScenes(items, timing);

  const sceneByAnchor = new Map<number, CounterScene>();
  const sceneEventIndexes = new Set<number>();
  for (const scene of scenes) {
    sceneByAnchor.set(scene.anchorIndex, scene);
    sceneEventIndexes.add(scene.counterIndex);
    if (scene.counteredIndex != null) sceneEventIndexes.add(scene.counteredIndex);
  }

  const units: UnitMotion[] = [];
  const floats: FloatSpec[] = [];
  const shakes: ShakeSpec[] = [];
  const flashes: FlashSpec[] = [];
  const beats: MotionBeat[] = [];
  const floatIndexBySide: Record<BattleSide, number> = { my: 0, opp: 0 };
  let order = 0;
  let flashOrder = 0;
  let maxEnd = 0;

  const atMsOf = (row: number): number => timing.firstRowAtMs + row * timing.stepMs;

  const pushFloat = (
    side: BattleSide,
    text: string,
    kind: FloatSpec['kind'],
    delayMs = 0,
  ): FloatSpec => {
    const spec: FloatSpec = { side, text, kind, index: floatIndexBySide[side], delayMs };
    floats.push(spec);
    floatIndexBySide[side] += 1;
    return spec;
  };

  const pushFlash = (
    beatFlashes: FlashSpec[],
    side: BattleSide,
    petId: string | null,
    tier: HitTier,
    delayMs: number,
  ): void => {
    const spec: FlashSpec = { side, petId, tier, delayMs, order: flashOrder++ };
    beatFlashes.push(spec);
  };

  const unitEnd = (atMs: number, u: UnitMotion): number => {
    const start = atMs + (u.delayMs ?? 0);
    const duration = u.effectiveDurationMs ?? durationOf(timing, u.action);
    return start + duration;
  };

  let beatUnits: UnitMotion[] = [];
  let beatFloats: FloatSpec[] = [];
  let beatShakes: ShakeSpec[] = [];
  let beatFlashes: FlashSpec[] = [];
  const flushBeat = (row: number): void => {
    if (
      beatUnits.length === 0 &&
      beatFloats.length === 0 &&
      beatShakes.length === 0 &&
      beatFlashes.length === 0
    ) {
      return;
    }
    const atMs = atMsOf(row);
    beats.push({ row, atMs, units: beatUnits, floats: beatFloats, shakes: beatShakes, flashes: beatFlashes });
    units.push(...beatUnits);
    shakes.push(...beatShakes);
    flashes.push(...beatFlashes);
    for (const u of beatUnits) maxEnd = Math.max(maxEnd, unitEnd(atMs, u));
    for (const f of beatFloats) {
      maxEnd = Math.max(maxEnd, atMs + (f.delayMs ?? 0) + timing.floatDurationMs);
    }
    for (const s of beatShakes) {
      maxEnd = Math.max(maxEnd, atMs + (s.delayMs ?? 0) + timing.shakeDurationMs);
    }
    for (const f of beatFlashes) {
      maxEnd = Math.max(maxEnd, atMs + (f.delayMs ?? 0) + timing.flashDurationMs);
    }
    beatUnits = [];
    beatFloats = [];
    beatShakes = [];
    beatFlashes = [];
  };

  /** 统一构造单位动作：durationMs 取 timing（已按回放倍速缩放），渲染层据此设 CSS 时长。 */
  const makeUnit = (
    side: BattleSide,
    petId: string | null,
    action: MotionAction,
    extra: Partial<UnitMotion> = {},
  ): UnitMotion => ({
    side,
    petId,
    action,
    order: order++,
    durationMs: durationOf(timing, action),
    ...extra,
  });

  /** 应对场景：被应对动作先出，30% 处应对动作插入，被应对动作慢放后两者播完。 */
  const emitScene = (scene: CounterScene): void => {
    if (reducedMotion) {
      // 降级：位移整类丢弃；只保留伤害读数。场景内的伤害浮字仍然要出来。
      const emitSceneDamage = (payload: Record<string, unknown> | null, target: BattleSide, delayMs: number | null) => {
        if (!payload || delayMs == null) return;
        const dmg = num(payload, 'damage');
        beatFloats.push(pushFloat(target, `-${Math.abs(dmg)}`, 'damage', delayMs));
      };
      emitSceneDamage(scene.counteredDamage, scene.counterSide, scene.counteredImpactMs);
      emitSceneDamage(scene.counterDamage, scene.counteredSide, scene.counterImpactMs);
      return;
    }

    // 被应对方动作：立即开始，30% 后慢放。
    beatUnits.push(
      makeUnit(scene.counteredSide, scene.counteredPetId, scene.counteredAction, {
        slowAtMs: scene.slowAtMs,
        slowFactor: COUNTER_SLOW_FACTOR,
        effectiveDurationMs: scene.effectiveCounteredMs,
      }),
    );
    // 应对方动作：被应对动作演到 30% 时插入。
    beatUnits.push(
      makeUnit(scene.counterSide, scene.counterPetId, scene.counterAction, {
        delayMs: scene.counterStartMs,
      }),
    );

    // 被应对的是攻击：命中效果落在慢放后的攻击峰值；受击方不再叠 hit-shake
    // （它正在演 guard/status，叠加会打断编排），只留闪白+浮字+场地震屏。
    if (scene.counteredDamage && scene.counteredImpactMs != null) {
      const tier = hitTierOf(scene.counteredDamage);
      const dmg = num(scene.counteredDamage, 'damage');
      pushFlash(beatFlashes, scene.counterSide, scene.counterPetId, tier, scene.counteredImpactMs);
      beatFloats.push(pushFloat(scene.counterSide, `-${Math.abs(dmg)}`, 'damage', scene.counteredImpactMs));
      beatShakes.push({
        side: scene.counterSide,
        power: tier === 'super' || tier === 'counter' ? 'heavy' : 'light',
        delayMs: scene.counteredImpactMs,
      });
    }
    // 应对的是攻击：命中效果落在应对攻击自身命中点；被应对方同样只留读数反馈。
    if (scene.counterDamage && scene.counterImpactMs != null) {
      const tier = hitTierOf(scene.counterDamage);
      const dmg = num(scene.counterDamage, 'damage');
      pushFlash(beatFlashes, scene.counteredSide, scene.counteredPetId, tier, scene.counterImpactMs);
      beatFloats.push(pushFloat(scene.counteredSide, `-${Math.abs(dmg)}`, 'damage', scene.counterImpactMs));
      beatShakes.push({
        side: scene.counteredSide,
        power: tier === 'super' || tier === 'counter' ? 'heavy' : 'light',
        delayMs: scene.counterImpactMs,
      });
    }
  };

  for (const item of items) {
    if (item.row < 0) continue; // phase_start：不占横幅行
    const row = item.row;

    const scene = sceneByAnchor.get(item.index);
    if (scene) {
      emitScene(scene);
      flushBeat(row);
      continue;
    }
    if (sceneEventIndexes.has(item.index)) {
      // 场景的另一端事件：动作/伤害特效已由锚点拍统一输出，这里不重复。
      continue;
    }

    const p = item.p;
    switch (item.kind) {
      // ── 攻击：攻击方前冲，命中点受方震动 + 闪白 + 浮字 ─────────────────
      case 'damage': {
        const attackerSide = item.side;
        const defenderSide = item.defenderSide;
        const tier = hitTierOf(p);
        const dmg = num(p, 'damage');
        if (!reducedMotion) {
          if (attackerSide) {
            beatUnits.push(makeUnit(attackerSide, item.petId, 'attack-lunge'));
          }
          if (defenderSide) {
            beatUnits.push(
              makeUnit(defenderSide, item.defenderPetId, 'hit-shake', {
                delayMs: timing.impactDelayMs,
              }),
            );
            pushFlash(beatFlashes, defenderSide, item.defenderPetId, tier, timing.impactDelayMs);
            beatShakes.push({
              side: defenderSide,
              power: tier === 'super' || tier === 'counter' ? 'heavy' : 'light',
              delayMs: timing.impactDelayMs,
            });
          }
        }
        if (defenderSide) {
          // 浮字是读数：reducedMotion 下也保留。
          beatFloats.push(
            pushFloat(defenderSide, `-${Math.abs(dmg)}`, 'damage', reducedMotion ? 0 : timing.impactDelayMs),
          );
        }
        break;
      }
      // ── 状态跳伤（毒/灼烧）：轻震 + 浮字 ────────────────────────────
      case 'status_tick': {
        const side = item.side;
        const dmg = num(p, 'damage');
        if (side) {
          if (!reducedMotion) {
            beatUnits.push(makeUnit(side, item.petId, 'hit-shake'));
            beatShakes.push({ side, power: 'light' });
          }
          if (dmg !== 0) beatFloats.push(pushFloat(side, `-${Math.abs(dmg)}`, 'status'));
        }
        break;
      }
      // ── 非攻击技能：状态=起身柔光 / 防御=后撤格挡 ─────────────────────
      case 'skill_used': {
        const side = item.side;
        const action = item.action;
        if (side && action && !reducedMotion) {
          beatUnits.push(makeUnit(side, item.petId, action));
        }
        break;
      }
      // ── 共鸣魔法：固定单一淡色光环（不做三色） ────────────────────────
      case 'resonance': {
        if (item.side && !reducedMotion) {
          beatUnits.push(makeUnit(item.side, null, 'resonance-cast'));
        }
        break;
      }
      // ── 阵亡 / 复活 ────────────────────────────────────────────────
      case 'faint': {
        if (item.side && !reducedMotion) {
          beatUnits.push(makeUnit(item.side, item.petId, 'faint-collapse'));
        }
        break;
      }
      case 'revive': {
        if (item.side && !reducedMotion) {
          beatUnits.push(makeUnit(item.side, item.petId, 'revive-rise'));
        }
        break;
      }
      // ── 换人：两段 swap-in（旧画面淡出 → 新宠滑入回弹） ────────────────
      case 'switch': {
        if (item.side && !reducedMotion) {
          beatUnits.push(makeUnit(item.side, item.petId, 'swap-in'));
        }
        break;
      }
      // ── 治疗（若有治疗事件） ────────────────────────────────────────
      case 'heal': {
        const side = item.side;
        const amount = num(p, 'amount') || num(p, 'hp_after');
        if (side && amount > 0) beatFloats.push(pushFloat(side, `+${Math.abs(amount)}`, 'heal'));
        break;
      }
      default:
        // 其余事件不产动效（天气/印记/特性触发等由既有横幅与图标承载）。
        break;
    }
    flushBeat(row);
  }

  if (beats.length === 0) {
    // 没有动效但可能有横幅行：rowCount/endMs 仍返回，回放按行数驻留。
    return {
      ...EMPTY_PLAN,
      rowCount,
      endMs: rowCount > 0 ? atMsOf(rowCount - 1) + timing.stepMs : 0,
    };
  }
  return {
    units,
    floats,
    shakes,
    flashes,
    beats,
    endMs: Math.max(maxEnd, atMsOf(rowCount - 1) + timing.stepMs),
    rowCount,
    empty: false,
  };
}
