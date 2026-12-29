/**
 * 对局确定性摘要 `battle_digest/v1`（ADR-493 · D1）
 *
 * 单一事实底座：分享卡、BYOK 复盘提示词、训练上传共用本模块产物。
 * - 纯函数、零 IO、零 LLM、零视觉（L1-019 / L1-020）；同一输入两次生成逐字节一致
 *   （不写时间戳/随机数；`ended_at` 只取记录固定值）；
 * - 未知字段一律 `null`/缺省，不补默认值；耗时仅在调用方给出可靠来源时填；
 * - **实际出场**只由协议真值（frames[].truth）或结构化动作观测推导，
 *   绝不拿开局阵容快照冒充（阵容快照里有 ≠ 本局上过场）；
 * - 契约：`docs/contracts/battle_review_v1.md` §2。
 *
 * 证据锚点：`rounds[].actions[].index` 严格连续 0..n-1，`EvidenceRef.action_index` 指它。
 *
 * ✅ 符合 L1-003（纯逻辑无 UI）、L1-019（不猜不编造）、L2-004（可独立单测）
 */
import type { BattleRecord, BattleTurnAction } from '../data/battleRecordStore';
import type { ReplayFrame } from '../data/replayStore';
import { richSlotsFromSnapshot } from './battleRoster';

export const BATTLE_DIGEST_SCHEMA = 'battle_digest/v1' as const;

export type BattleDigestPlatform = 'web' | 'windows' | 'android' | 'ios' | 'harmony' | 'unknown';
export type BattleDigestResult = 'win' | 'loss' | 'unknown';
export type DigestSide = 'my' | 'opp' | 'unknown';

/** 关联块（契约 §1.1；所有存在的键必须同时携带，禁止互相替代）。 */
export interface BattleRef {
  battle_uid: string | null;
  battle_id: string | null;
  record_uid: string | null;
  game_uid: string | null;
  my_side: 0 | 1 | null;
  platform: BattleDigestPlatform;
  match_type: string | null;
  pack_id: string | null;
  pack_version: number | null;
  engine_rule_hash: string | null;
  ended_at: string | null;
}

export interface BattleDigestTeamPet {
  slot: number;
  name: string;
  family_id: number | null;
  form_id: number | null;
  /** 是否实际出场：只由协议真值/结构化动作观测推导；该侧无任何观测 = null（不拿阵容冒充）。 */
  appeared: boolean | null;
  first_seen_turn: number | null;
  last_seen_turn: number | null;
  faint_turn: number | null;
  observed: boolean;
}

export type DigestActionSource = 'structured_action' | 'structured_event' | 'frame_action' | 'event_text';

export interface BattleDigestAction {
  index: number;
  side: DigestSide;
  kind: string;
  text: string;
  damage: number | null;
  hp_after: number | null;
  skill_ref: number | null;
  skill_name: string | null;
  source: DigestActionSource;
}

export interface BattleDigestDeath {
  side: 'my' | 'opp';
  name: string;
}

export interface BattleDigestRound {
  turn: number;
  weather: string | null;
  active: { my: string | null; opp: string | null; observed: boolean };
  actions: BattleDigestAction[];
  deaths: BattleDigestDeath[];
}

export interface BattleDigestStats {
  damage_dealt: { my: number | null; opp: number | null };
  kos: { my: number | null; opp: number | null };
  turns_on_field: { my: Record<string, number>; opp: Record<string, number> };
}

export interface BattleDigestCoverage {
  record_turns: boolean;
  structured_actions: boolean;
  structured_events: boolean;
  replay_frames: boolean;
  protocol_truth: boolean;
  shadow_available_turns: number;
  shadow_degraded_turns: number;
  degraded: boolean;
}

export interface BattleDigest {
  schema: typeof BATTLE_DIGEST_SCHEMA;
  battle_ref: BattleRef;
  result: BattleDigestResult;
  end_reason: string | null;
  total_turns: number;
  duration_s: number | null;
  coverage: BattleDigestCoverage;
  teams: { my: BattleDigestTeamPet[]; opp: BattleDigestTeamPet[] };
  appearance_order: { my: string[]; opp: string[]; basis: 'protocol_truth' | 'actions' | 'none' };
  rounds: BattleDigestRound[];
  stats: BattleDigestStats;
  text_summary: string;
}

export interface BuildBattleDigestOptions {
  platform?: BattleDigestPlatform;
  battleUid?: string | null;
  gameUid?: string | null;
  mySide?: 0 | 1 | null;
  engineRuleHash?: string | null;
  /** 仅在调用方有可靠时间戳来源时传入；否则保持 null（禁止估算）。 */
  durationSeconds?: number | null;
}

const normName = (s: unknown): string =>
  typeof s === 'string' ? s.replace(/[\u200b-\u200d\ufeff]/g, '').trim() : '';

// ── 共鸣魔法·进化之力域语义标注（规则卡 rule-resonance-magic / CORR-BATTLE-014/027）──
// 背景（2026-12-29 用户反馈）：记录层同回合出现「换人 + 进化」且前后两个名字
// （如 雪影娃娃→雪影冰灵）时，复盘模型无法消歧「两次动作主体是否同一只」，
// 只能标中置信。引擎语义是确定的：进化之力 = 首领化，只作用于当前出战精灵，
// 首领化算作上场；「换人＋共鸣·进化之力」是同一精灵的连体动作。
// 此处在 digest 动作行上补**确定性**域语义注（不含任何新事实，不猜名字），
// 供复盘模型直接采用、不再降置信。判定基于 kind / 已成文文本，纯函数。
const EVOLUTION_TEXT_RE = /进化之力|首领化|进化为|进化成/;
const SWITCH_TEXT_RE = /换人|换上|换入|换宠|替换上场/;

const looksLikeEvolutionRow = (a: BattleDigestAction): boolean =>
  a.kind === 'leader_transform' || EVOLUTION_TEXT_RE.test(a.text);

const looksLikeSwitchRow = (a: BattleDigestAction): boolean =>
  a.kind === 'switch' || (SWITCH_TEXT_RE.test(a.text) && !/强制|被迫/.test(a.text));

/**
 * 给回合内首个进化类动作行追加域语义注（每回合至多一处，保持提示词紧凑）。
 * - 同回合**同侧**存在换人行 → 注明「连体动作、主体同一」（进化之力连体签名；
 *   跨侧换人不构成连体，如对方被技能强制换人的同回合我方首领化）；
 * - 无同侧换人 → 只注明「变形前后两个名字指同一只」。
 * 注释不含数字，不影响分享卡数值回查；追加在原文末尾，截断型消费者先读到原文。
 */
function annotateEvolutionActions(actions: BattleDigestAction[]): void {
  const evoRows = actions.filter(looksLikeEvolutionRow);
  if (evoRows.length === 0) return;
  const firstEvo = evoRows[0];
  const hasSwitch = actions.some((a) => a.side === firstEvo.side && looksLikeSwitchRow(a));
  const note = hasSwitch
    ? '（域语义：进化之力=首领化，首领化算作上场；同回合「换人+进化之力」是同一精灵的连体动作——进化之力只作用于刚换入的出战精灵，前后两个名字指同一只）'
    : '（域语义：进化之力=首领化，变形前后两个名字指同一只精灵）';
  firstEvo.text = `${firstEvo.text}${note}`;
}

function sideOfAction(side: BattleTurnAction['side']): DigestSide {
  const s = String(side);
  if (s === 'my') return 'my';
  if (s === 'enemy' || s === 'opp') return 'opp';
  return 'unknown';
}

/** 快照里可选的规范 id（family_id/form_id）；不存在则 null（不查图鉴猜）。 */
function snapshotIdMaps(snapshotJson: string | undefined): {
  familyByName: Map<string, number>;
  formByName: Map<string, number>;
} {
  const familyByName = new Map<string, number>();
  const formByName = new Map<string, number>();
  if (!snapshotJson) return { familyByName, formByName };
  try {
    const parsed = JSON.parse(snapshotJson) as unknown;
    if (!parsed || typeof parsed !== 'object') return { familyByName, formByName };
    const obj = parsed as Record<string, unknown>;
    const raw = Array.isArray(obj.pets)
      ? (obj.pets as unknown[])
      : Array.isArray(obj.slots)
        ? (obj.slots as unknown[]).map((s) =>
            s && typeof s === 'object' ? (s as Record<string, unknown>).pet : null,
          )
        : [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Record<string, unknown>;
      const name = normName(p.name);
      if (!name) continue;
      const fam = p.family_id;
      const form = p.form_id;
      if (typeof fam === 'number' && Number.isInteger(fam) && fam > 0) familyByName.set(name, fam);
      if (typeof form === 'number' && Number.isInteger(form) && form > 0) formByName.set(name, form);
    }
  } catch {
    /* 解析失败 ⇒ 无 id，不猜 */
  }
  return { familyByName, formByName };
}

/** 快照 → 槽位宠物（含 id）；空快照 = []。 */
function teamPetsOf(snapshotJson: string | undefined): BattleDigestTeamPet[] {
  const slots = richSlotsFromSnapshot(snapshotJson);
  const { familyByName, formByName } = snapshotIdMaps(snapshotJson);
  const out: BattleDigestTeamPet[] = [];
  slots.forEach((slot, index) => {
    if (!slot || !slot.name) return;
    out.push({
      slot: index,
      name: slot.name,
      family_id: familyByName.get(slot.name) ?? null,
      form_id: formByName.get(slot.name) ?? null,
      appeared: null,
      first_seen_turn: null,
      last_seen_turn: null,
      faint_turn: null,
      observed: false,
    });
  });
  return out;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function stateTurnFacts(truth: ReplayFrame['truth'] | undefined, side: 'my' | 'opp'): {
  activeName: string | null;
  hpByName: Record<string, { hp: number; hpMax: number }>;
  hasAnyTruth: boolean;
} {
  const t = side === 'my' ? truth?.my : truth?.opp;
  const activeName = normName(t?.activeName) || null;
  const hpByName = t?.hpByName ?? {};
  const energy = t?.energyByName ?? {};
  return {
    activeName,
    hpByName,
    hasAnyTruth: Boolean(activeName) || Object.keys(hpByName).length > 0 || Object.keys(energy).length > 0,
  };
}

function weatherOf(frame: ReplayFrame | undefined): string | null {
  const w = frame?.weather;
  if (!w || w === 'None' || w === 'none') return null;
  return w;
}

/**
 * 构建 `battle_digest/v1`。
 *
 * 动作来源优先级（同回合）：记录内 `structuredActions` → 帧内 `actions` → 记录 `events` 文本。
 * 实际出场/阵亡只认协议真值观测或结构化动作观测；影子帧状态（frame.my/opp）不参与事实推导。
 */
export function buildBattleDigest(
  battle: BattleRecord,
  frames: ReplayFrame[] = [],
  opts: BuildBattleDigestOptions = {},
): BattleDigest {
  const myTeam = teamPetsOf(battle.myTeamSnapshot);
  const oppTeam = teamPetsOf(battle.opponentTeamSnapshot);
  const teamBySide: Record<'my' | 'opp', BattleDigestTeamPet[]> = { my: myTeam, opp: oppTeam };
  const findPet = (side: 'my' | 'opp', name: string): BattleDigestTeamPet | undefined =>
    teamBySide[side].find((p) => p.name === name);

  const recordByTurn = new Map<number, NonNullable<BattleRecord['turns']>[number]>();
  for (const t of battle.turns ?? []) recordByTurn.set(t.turn, t);
  const frameByTurn = new Map<number, ReplayFrame>();
  for (const f of frames) frameByTurn.set(f.turn, f);

  const turnSet = new Set<number>();
  for (const t of battle.turns ?? []) if (Number.isFinite(t.turn) && t.turn > 0) turnSet.add(t.turn);
  for (const f of frames) if (Number.isFinite(f.turn) && f.turn > 0) turnSet.add(f.turn);
  const turns = [...turnSet].sort((a, b) => a - b);

  const order: Record<'my' | 'opp', string[]> = { my: [], opp: [] };
  const sideObserved: Record<'my' | 'opp', boolean> = { my: false, opp: false };
  let truthObservedAny = false;
  let actionObservedAny = false;
  const deadSeen: Record<'my' | 'opp', Set<string>> = { my: new Set(), opp: new Set() };
  const deathList: BattleDigestDeath[] = [];

  const observe = (side: 'my' | 'opp', rawName: string, turn: number, basis: 'truth' | 'action'): void => {
    const name = normName(rawName);
    if (!name) return;
    const pet = findPet(side, name);
    if (!pet) return;
    sideObserved[side] = true;
    pet.observed = true;
    if (pet.first_seen_turn === null || turn < pet.first_seen_turn) pet.first_seen_turn = turn;
    if (pet.last_seen_turn === null || turn > pet.last_seen_turn) pet.last_seen_turn = turn;
    if (!order[side].includes(name)) order[side].push(name);
    if (basis === 'truth') truthObservedAny = true;
    else actionObservedAny = true;
  };

  const markDeath = (side: 'my' | 'opp', rawName: string, turn: number, deathsThisTurn: BattleDigestDeath[]): void => {
    const name = normName(rawName);
    if (!name) return;
    const pet = findPet(side, name);
    if (!pet) return;
    if (deadSeen[side].has(name)) return;
    deadSeen[side].add(name);
    pet.observed = true;
    sideObserved[side] = true;
    if (pet.faint_turn === null || turn < pet.faint_turn) pet.faint_turn = turn;
    if (pet.first_seen_turn === null || turn < pet.first_seen_turn) pet.first_seen_turn = turn;
    deathsThisTurn.push({ side, name });
    deathList.push({ side, name });
  };

  const rounds: BattleDigestRound[] = [];
  let anyStructuredActions = false;
  let anyStructuredEvents = false;
  let truthObserved = false;

  for (const turn of turns) {
    const rec = recordByTurn.get(turn);
    const frame = frameByTurn.get(turn);
    if ((rec?.structuredActions?.length ?? 0) > 0) anyStructuredActions = true;
    if ((rec?.structuredEvents?.length ?? 0) > 0) anyStructuredEvents = true;

    const truthMy = stateTurnFacts(frame?.truth, 'my');
    const truthOpp = stateTurnFacts(frame?.truth, 'opp');
    if (truthMy.hasAnyTruth || truthOpp.hasAnyTruth) truthObserved = true;

    const activeMy = truthMy.activeName;
    const activeOpp = truthOpp.activeName;
    if (activeMy) observe('my', activeMy, turn, 'truth');
    if (activeOpp) observe('opp', activeOpp, turn, 'truth');

    let actions: BattleDigestAction[];
    const structured = rec?.structuredActions ?? [];
    if (structured.length > 0) {
      actions = structured.map((a, index) => {
        const side = sideOfAction(a.side);
        return {
          index,
          side,
          kind: typeof a.kind === 'string' && a.kind ? a.kind : 'action',
          text: typeof a.text === 'string' ? a.text : '',
          damage: isFiniteNumber(a.damage) ? a.damage : null,
          hp_after: isFiniteNumber(a.hpAfter) ? a.hpAfter : null,
          skill_ref: null,
          skill_name: null,
          source: 'structured_action' as const,
        };
      });
    } else if ((frame?.actions?.length ?? 0) > 0) {
      actions = (frame?.actions ?? []).map((a, index) => {
        const side = sideOfAction(a.side);
        return {
          index,
          side,
          kind: typeof a.kind === 'string' && a.kind ? a.kind : 'action',
          text: typeof a.text === 'string' ? a.text : '',
          damage: isFiniteNumber(a.damage) ? a.damage : null,
          hp_after: isFiniteNumber(a.hpAfter) ? a.hpAfter : null,
          skill_ref: null,
          skill_name: null,
          source: 'frame_action' as const,
        };
      });
    } else if (rec && (rec.events?.length ?? 0) > 0) {
      actions = (rec.events ?? []).map((line, index) => ({
        index,
        side: 'unknown' as const,
        kind: 'event',
        text: line,
        damage: null,
        hp_after: null,
        skill_ref: null,
        skill_name: null,
        source: 'event_text' as const,
      }));
    } else {
      actions = [];
    }
    annotateEvolutionActions(actions);

    const deathsThisTurn: BattleDigestDeath[] = [];

    // 动作侧观测（仅当本回合无真值 active 观测时用于补出场/阵亡信息；不覆盖真值）。
    for (const a of actions) {
      if (a.side === 'unknown') continue;
      const side = a.side;
      const text = a.text;
      if (!activeMy && side === 'my') {
        for (const pet of myTeam) {
          if (pet.name && text.includes(pet.name)) observe('my', pet.name, turn, 'action');
        }
      }
      if (!activeOpp && side === 'opp') {
        for (const pet of oppTeam) {
          if (pet.name && text.includes(pet.name)) observe('opp', pet.name, turn, 'action');
        }
      }
      const looksFaint = a.kind === 'faint' || /阵亡|倒下|失去战斗能力/.test(text);
      if (looksFaint) {
        for (const pet of teamBySide[side]) {
          if (pet.name && text.includes(pet.name)) markDeath(side, pet.name, turn, deathsThisTurn);
        }
      }
    }

    // 真值 HP ≤ 0 观测 → 阵亡（只认真值，不读影子帧）。
    for (const side of ['my', 'opp'] as const) {
      const hp = side === 'my' ? truthMy.hpByName : truthOpp.hpByName;
      for (const [rawName, v] of Object.entries(hp)) {
        if (v && isFiniteNumber(v.hp) && v.hp <= 0) markDeath(side, rawName, turn, deathsThisTurn);
      }
    }

    rounds.push({
      turn,
      weather: weatherOf(frame),
      active: { my: activeMy, opp: activeOpp, observed: Boolean(activeMy || activeOpp) },
      actions,
      deaths: deathsThisTurn,
    });
  }

  // 实际出场：该侧有过观测 ⇒ observed? true : false；整侧无任何观测 ⇒ null（不猜）。
  for (const side of ['my', 'opp'] as const) {
    for (const pet of teamBySide[side]) {
      pet.appeared = sideObserved[side] ? pet.observed : null;
    }
  }

  const basis: 'protocol_truth' | 'actions' | 'none' = truthObservedAny
    ? 'protocol_truth'
    : actionObservedAny
      ? 'actions'
      : 'none';
  const appearance_order = basis === 'none'
    ? { my: [], opp: [], basis }
    : { my: order.my, opp: order.opp, basis };

  // stats：只算有观测来源的指标；无来源填 null（不拿 0 冒充「没有」）。
  let dmgToOpp: number | null = null;
  let dmgToMy: number | null = null;
  for (const r of rounds) {
    for (const a of r.actions) {
      if (a.damage === null || a.side === 'unknown') continue;
      if (a.side === 'opp') dmgToOpp = (dmgToOpp ?? 0) + a.damage;
      if (a.side === 'my') dmgToMy = (dmgToMy ?? 0) + a.damage;
    }
  }
  const myKills = deathList.filter((d) => d.side === 'opp').length;
  const oppKills = deathList.filter((d) => d.side === 'my').length;
  const hasDeaths = deathList.length > 0;
  const turnsOnField: { my: Record<string, number>; opp: Record<string, number> } = { my: {}, opp: {} };
  for (const r of rounds) {
    if (r.active.my) turnsOnField.my[r.active.my] = (turnsOnField.my[r.active.my] ?? 0) + 1;
    if (r.active.opp) turnsOnField.opp[r.active.opp] = (turnsOnField.opp[r.active.opp] ?? 0) + 1;
  }

  const coverage: BattleDigestCoverage = {
    record_turns: (battle.turns?.length ?? 0) > 0,
    structured_actions: anyStructuredActions,
    structured_events: anyStructuredEvents,
    replay_frames: frames.length > 0,
    protocol_truth: truthObserved,
    shadow_available_turns: frames.filter((f) => f.shadow?.available === true).length,
    shadow_degraded_turns: frames.filter((f) => f.shadow?.available === true && f.shadow?.degraded === true).length,
    degraded:
      frames.some((f) => f.shadow?.available === true && f.shadow?.degraded === true) ||
      (frames.length > 0 && frames.filter((f) => f.shadow?.available === true).length < frames.length),
  };

  const result: BattleDigestResult =
    battle.result === 'win' || battle.result === 'loss' ? battle.result : 'unknown';

  const battleId =
    battle.battleId ??
    (typeof battle.id === 'string' && battle.id.startsWith('gb_') ? battle.id.slice(3) : null);

  const battle_ref: BattleRef = {
    battle_uid: opts.battleUid ?? null,
    battle_id: battleId || null,
    record_uid: battle.id || null,
    game_uid: opts.gameUid ?? null,
    my_side: opts.mySide ?? null,
    platform: opts.platform ?? 'unknown',
    match_type: battle.matchType ?? null,
    pack_id: battle.packId ?? null,
    pack_version: typeof battle.packVersion === 'number' ? battle.packVersion : null,
    engine_rule_hash: opts.engineRuleHash ?? null,
    ended_at: Number.isFinite(battle.endedAt) ? new Date(battle.endedAt).toISOString() : null,
  };

  const digest: BattleDigest = {
    schema: BATTLE_DIGEST_SCHEMA,
    battle_ref,
    result,
    end_reason: battle.endReason || null,
    total_turns: Number.isFinite(battle.totalTurns) ? battle.totalTurns : 0,
    duration_s:
      typeof opts.durationSeconds === 'number' && Number.isFinite(opts.durationSeconds) && opts.durationSeconds >= 0
        ? Math.round(opts.durationSeconds)
        : null,
    coverage,
    teams: { my: myTeam, opp: oppTeam },
    appearance_order,
    rounds,
    stats: {
      damage_dealt: { my: dmgToOpp, opp: dmgToMy },
      kos: { my: hasDeaths ? myKills : null, opp: hasDeaths ? oppKills : null },
      turns_on_field: turnsOnField,
    },
    text_summary: '',
  };

  digest.text_summary = buildTextSummary(digest);
  return digest;
}

/** 确定性文字摘要（用户示例格式的确定性版本；只用 digest 已观测字段）。 */
export function buildTextSummary(digest: BattleDigest): string {
  const resultLabel = digest.result === 'win' ? '胜利' : digest.result === 'loss' ? '失败' : '未判定';
  const parts = [`结果：${resultLabel}`];
  if (digest.battle_ref.match_type) parts.push(`模式：${digest.battle_ref.match_type}`);
  parts.push(`回合：${digest.total_turns}`);
  if (digest.end_reason) parts.push(`结束原因：${digest.end_reason}`);
  if (digest.duration_s !== null) parts.push(`耗时：${digest.duration_s} 秒`);
  const lines: string[] = [parts.join('｜')];

  const lineupLine = (side: 'my' | 'opp', label: string): void => {
    if (digest.teams[side].length === 0) return;
    const names = digest.teams[side].map((p) => p.name);
    const unplayed = digest.teams[side].filter((p) => p.appeared === false).map((p) => p.name);
    lines.push(`${label}：${names.join('、')}${unplayed.length > 0 ? `（未上场：${unplayed.join('、')}）` : ''}`);
  };
  lineupLine('my', '我方');
  lineupLine('opp', '敌方');

  for (const r of digest.rounds) {
    const body =
      r.actions.length > 0
        ? r.actions.map((a) => a.text).filter((t) => t.trim() !== '').join('；')
        : r.deaths.length > 0
          ? r.deaths.map((d) => `${d.side === 'my' ? '我方' : '敌方'} ${d.name} 阵亡`).join('；')
          : '（无动作记录）';
    lines.push(`R${r.turn} ${body}`);
  }
  return lines.join('\n');
}
