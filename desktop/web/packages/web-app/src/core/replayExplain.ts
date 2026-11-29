/**
 * 对局回放 · AI 赛后复盘语料构建（ADR-143 P2，提示词版本 replay-v2）
 *
 * 与实时军师讲解（`advisorExplain.ts`）分开：
 * - 实时讲解依赖活 wasm 会话（`sessionAdvice`/`advisor_context`），回放历史对局时没有会话；
 * - 复盘任务框架也不同（赛后分析，不是「这回合该出什么」），故独立版本化提示词。
 *
 * 输入 = 对局记录（含逐回合行动行）+ 回放帧（影子状态 + 协议真值覆盖 + 行动行）。
 * 输出 = `AdvisorExplainDoc`（复用 BYOK `askAdvisorWithDoc` 流式链，服务端按即时对话处理）。
 *
 * **2026-10-19 修复「复盘没代入数据」**：
 * - `system`（客户端作为 question 发送）除任务指令外，追加一段**对局摘要**（结果/双方阵容/
 *   逐回合一行），总长压到服务端 `MAX_QUESTION_CHARS = 1000` 以内；
 * - 完整逐回合记录仍走 `context` 块（`user`）。这样即使某些上游网关丢 system/上下文块，
 *   模型至少能看到摘要，不会回「没有对局记录」并臆测商城清单；
 * - 逐回合数据以 `frames ∪ battle.turns` 为准：帧缺失 / 帧无行动行的回合用记录里的
 *   `structuredActions`（无结构化动作时退回事件文本）补齐，不再只依赖 frames。
 *
 * ✅ 符合 F2（提示词随源码版本化）、L1-019（影子/真值分标，不编造）
 */
import type { BattleRecord } from '../data/battleRecordStore';
import type { ReplayFrame, ReplayTruthSide } from '../data/replayStore';
import type { StagePet, StageSide } from '../types/battleStage';
import type { AdvisorExplainDoc } from './advisorExplain';

export const REPLAY_PROMPT_VERSION = 'replay-v2';

/** 整局语料字符上限（超出截断并显式标注，避免撞服务端上下文上限）。 */
const MAX_WHOLE_GAME_CHARS = 14000;

/** 与服务端 `ai_assistant::MAX_QUESTION_CHARS` 同名同义（question 超长直接 413）。 */
const MAX_QUESTION_CHARS = 1000;

/** 摘要里单条行动行截断长度（目标回合放宽，整局收紧）。 */
const ACTION_CLIP_TURN = 70;
const ACTION_CLIP_WHOLE = 44;
/** 摘要里每回合最多带几条行动行（目标回合放宽，整局收紧）。 */
const ACTIONS_PER_TURN_TURN = 4;
const ACTIONS_PER_TURN_WHOLE = 2;

const SYSTEM_PROMPT = [
  '你是《洛奕对战》对战复盘分析师。用户正在回看一场**已经结束**的对局。',
  '只依据所附对局记录分析：关键回合、双方得失、可改进点；必要时给出「如果重来」的替代思路。',
  '硬性要求：',
  '1) 这是赛后复盘，不是实时建议；不要写成「现在应该出什么招」。',
  '2) 只使用记录中的精灵名/技能名/特性名/数值，不得编造未记录的内容。',
  '3) 标注「真」的数值来自实测数据，标注「影」的来自引擎推演；冲突时以真为准并说明影子偏差。',
  '4) 若本轮没有看到对局记录，直接说明「未收到记录」，禁止用训练记忆臆测站内商城/图鉴/精灵数据。',
  '5) 正文避免用「」『』包裹非精灵名，也避免用顿号把非精灵词连成三项以上——站内实体校验会误判并撤回整段回答。',
  '6) 用中文回答，先结论，再逐回合要点。',
].join('\n');

/** 行动行（帧内结构化行 / 记录回退文本统一形态）。 */
interface ActionLine {
  text: string;
}

function normName(name: string): string {
  return (name ?? '').replace(/[\u200b-\u200d\ufeff\s]/g, '');
}

function teamNames(snapshotJson?: string): string[] {
  if (!snapshotJson) return [];
  try {
    const obj = JSON.parse(snapshotJson) as {
      pets?: Array<{ name?: unknown }>;
      slots?: Array<{ pet?: { name?: unknown } }>;
    };
    const pets = Array.isArray(obj.pets)
      ? obj.pets
      : Array.isArray(obj.slots)
        ? obj.slots.map((s) => s?.pet).filter(Boolean)
        : [];
    return pets
      .map((p) => (p && typeof p.name === 'string' ? p.name : ''))
      .filter((n): n is string => Boolean(n));
  } catch {
    return [];
  }
}

function activePet(side: StageSide): StagePet | null {
  if (side.currentIndex >= 0 && side.pets[side.currentIndex]) return side.pets[side.currentIndex];
  return side.pets.find((p) => !p.fainted) ?? side.pets[0] ?? null;
}

function truthOf(truth: ReplayTruthSide, pet: StagePet | null): { hp?: string; energy?: string } {
  if (!pet || !truth) return {};
  const key = Object.keys(truth.hpByName ?? {}).find((k) => normName(k) === normName(pet.name));
  const hp = key ? truth.hpByName[key] : null;
  const eKey = Object.keys(truth.energyByName ?? {}).find((k) => normName(k) === normName(pet.name));
  const energy = eKey != null ? truth.energyByName[eKey] : null;
  return {
    ...(hp ? { hp: `${hp.hp}/${hp.hpMax}` } : {}),
    ...(energy != null ? { energy: String(energy) } : {}),
  };
}

function fmtPet(pet: StagePet | null): string {
  if (!pet) return '无';
  const energy = pet.energyCap != null ? `${pet.energy}/${pet.energyCap}` : String(pet.energy);
  return `${pet.name} HP ${pet.hp}/${pet.maxHp} 能量 ${energy}${pet.fainted ? '（阵亡）' : ''}`;
}

/** 真值 vs 影子差异（只列有协议观测且不一致的项）。 */
function diffLine(frame: ReplayFrame, side: 'my' | 'opp'): string | null {
  const view = side === 'my' ? frame.my : frame.opp;
  const truth = side === 'my' ? frame.truth.my : frame.truth.opp;
  if (!view || !truth) return null;
  const parts: string[] = [];
  for (const pet of view.pets) {
    const key = Object.keys(truth.hpByName ?? {}).find((k) => normName(k) === normName(pet.name));
    const hp = key ? truth.hpByName[key] : null;
    if (hp && hp.hp !== pet.hp) parts.push(`${pet.name} HP 真${hp.hp}/${hp.hpMax} vs 影${pet.hp}/${pet.maxHp}`);
    const eKey = Object.keys(truth.energyByName ?? {}).find((k) => normName(k) === normName(pet.name));
    const energy = eKey != null ? truth.energyByName[eKey] : null;
    if (energy != null && energy !== pet.energy) parts.push(`${pet.name} 能量 真${energy} vs 影${pet.energy}`);
  }
  return parts.length > 0 ? parts.join('；') : null;
}

function frameBlock(frame: ReplayFrame, fallback: ActionLine[]): string {
  const lines: string[] = [];
  const weather =
    frame.weather && frame.weather !== 'None'
      ? ` 天气=${frame.weather}${frame.weatherTurns ? `(${frame.weatherTurns})` : ''}`
      : '';
  lines.push(`R${frame.turn}${weather}`);
  const actions: ActionLine[] = (frame.actions?.length ?? 0) > 0 ? frame.actions : fallback;
  const actionLines = actions.map((a) => `  · ${a.text}`);
  if (actionLines.length > 0) lines.push(...actionLines);
  if (frame.shadow?.available) {
    const my = frame.my ? activePet(frame.my) : null;
    const opp = frame.opp ? activePet(frame.opp) : null;
    const myTruth = truthOf(frame.truth?.my, my);
    const oppTruth = truthOf(frame.truth?.opp, opp);
    lines.push(
      `  回合末(影)：我方 ${fmtPet(my)}｜敌方 ${fmtPet(opp)}${frame.shadow.degraded ? '（影子降级，可能不可靠）' : ''}`,
    );
    const truthParts: string[] = [];
    if (myTruth.hp || myTruth.energy) truthParts.push(`我方 ${my?.name ?? '?'} HP=${myTruth.hp ?? '-'} 能量=${myTruth.energy ?? '-'}`);
    if (oppTruth.hp || oppTruth.energy) truthParts.push(`敌方 ${opp?.name ?? '?'} HP=${oppTruth.hp ?? '-'} 能量=${oppTruth.energy ?? '-'}`);
    if (truthParts.length > 0) lines.push(`  实测数据：${truthParts.join('｜')}`);
    const myDiff = diffLine(frame, 'my');
    const oppDiff = diffLine(frame, 'opp');
    if (myDiff || oppDiff) lines.push(`  真/影差异：${[myDiff, oppDiff].filter(Boolean).join('｜')}`);
  } else {
    lines.push('  回合末：无影子帧（引擎未推进/降级）');
  }
  return lines.join('\n');
}

/** 回退回合块（无帧，只有记录行动行；不伪造场面）。 */
function recordOnlyBlock(turn: number, fallback: ActionLine[]): string {
  const lines = fallback.map((a) => `  · ${a.text}`);
  return [`R${turn}`, ...(lines.length > 0 ? lines : ['  ·（本回合无行动记录）']), '  回合末：无影子帧（仅记录行动行）'].join(
    '\n',
  );
}

/** 记录侧逐回合行动（结构化动作优先；旧记录退回事件文本）。 */
function recordActionsByTurn(battle: BattleRecord): Map<number, ActionLine[]> {
  const map = new Map<number, ActionLine[]>();
  for (const t of battle.turns ?? []) {
    const structured = (t.structuredActions ?? []).map((a) => ({ text: a.text }));
    const lines = structured.length > 0 ? structured : (t.events ?? []).map((text) => ({ text }));
    if (lines.length > 0) map.set(t.turn, lines);
  }
  return map;
}

/** 帧回合 ∪ 记录回合（排序）。 */
function allTurns(frames: ReplayFrame[], battle: BattleRecord, fallback: Map<number, ActionLine[]>): number[] {
  const set = new Set<number>();
  for (const f of frames) set.add(f.turn);
  for (const t of battle.turns ?? []) set.add(t.turn);
  for (const t of fallback.keys()) set.add(t);
  return [...set].filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
}

function header(battle: BattleRecord): string {
  const myTeam = teamNames(battle.myTeamSnapshot);
  const oppTeam = teamNames(battle.opponentTeamSnapshot);
  return [
    `【对局】我方：${battle.playerName || '我方'} vs 敌方：${battle.opponentName || '敌方'}`,
    `【结果】${battle.result === 'win' ? '胜利' : battle.result === 'loss' ? '失败' : '未判定'} · 总回合 ${battle.totalTurns} · 结束原因 ${battle.endReason || '未知'}`,
    myTeam.length > 0 ? `【我方阵容】${myTeam.join('、')}` : '',
    oppTeam.length > 0 ? `【敌方阵容】${oppTeam.join('、')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 快照缺席时从帧里兜底取精灵名（只取记录中真实出现过的名字，不补造）。 */
function framePetNames(frames: ReplayFrame[], side: 'my' | 'opp'): string[] {
  const seen = new Set<string>();
  for (const f of frames) {
    const view = side === 'my' ? f.my : f.opp;
    for (const pet of view?.pets ?? []) {
      if (pet?.name) seen.add(pet.name);
    }
  }
  return [...seen].slice(0, 6);
}

function clip(text: string, max: number): string {
  const one = (text ?? '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(one);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : one;
}

/** 按 Unicode 码点计长（服务端 `chars().count()` 口径；避免 emoji 代理对低估）。 */
function charLen(text: string): number {
  return Array.from(text).length;
}

/** 按码点截断（末尾补省略号）。 */
function clipChars(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, Math.max(0, max - 1)).join('')}…` : text;
}

/**
 * 对局摘要（进 question，服务端 1000 字闸内）。
 *
 * 目标回合分析只带目标 ±1 回合；整局按回合顺序尽量多带，超出预算截断并标注。
 * 摘要中的精灵名/行动行同时进入服务端接地白名单（question 恒被收录），降低误撤回概率。
 */
function compactSummary(
  battle: BattleRecord,
  frames: ReplayFrame[],
  fallback: Map<number, ActionLine[]>,
  targetTurn?: number,
): string {
  const lines: string[] = [];
  const snapMy = teamNames(battle.myTeamSnapshot);
  const snapOpp = teamNames(battle.opponentTeamSnapshot);
  const myTeam = snapMy.length > 0 ? snapMy : framePetNames(frames, 'my');
  const oppTeam = snapOpp.length > 0 ? snapOpp : framePetNames(frames, 'opp');
  lines.push(`结果：${battle.result === 'win' ? '胜利' : battle.result === 'loss' ? '失败' : '未判定'}｜总回合：${battle.totalTurns}`);
  lines.push(`我方：${myTeam.join('、') || '未记录'}｜敌方：${oppTeam.join('、') || '未记录'}`);

  const frameByTurn = new Map(frames.map((f) => [f.turn, f]));
  const turns = allTurns(frames, battle, fallback);
  const wanted =
    targetTurn != null ? turns.filter((n) => Math.abs(n - targetTurn) <= 1) : turns;
  const maxActions = targetTurn != null ? ACTIONS_PER_TURN_TURN : ACTIONS_PER_TURN_WHOLE;
  const clipLen = targetTurn != null ? ACTION_CLIP_TURN : ACTION_CLIP_WHOLE;
  for (const n of wanted) {
    const frame = frameByTurn.get(n);
    const actions: ActionLine[] =
      frame && (frame.actions?.length ?? 0) > 0 ? frame.actions : (fallback.get(n) ?? []);
    const body =
      actions
        .slice(0, maxActions)
        .map((a) => clip(a.text, clipLen))
        .join('；') || '无行动记录';
    lines.push(`R${n} ${body}`);
  }

  // question = SYSTEM_PROMPT + 摘要；给指令与换行留固定余量。
  const budget = Math.max(200, MAX_QUESTION_CHARS - charLen(SYSTEM_PROMPT) - 40);
  const text = lines.join('\n');
  return charLen(text) > budget ? `${clipChars(text, budget - 10)}（摘要截断）` : text;
}

function questionOf(
  battle: BattleRecord,
  frames: ReplayFrame[],
  fallback: Map<number, ActionLine[]>,
  targetTurn?: number,
): string {
  const summary = compactSummary(battle, frames, fallback, targetTurn);
  const question = `${SYSTEM_PROMPT}\n\n【对局摘要（完整逐回合记录见随附上下文；若未收到上下文，仅依据本摘要分析并说明）】\n${summary}`;
  return charLen(question) > MAX_QUESTION_CHARS
    ? clipChars(question, MAX_QUESTION_CHARS)
    : question;
}

function docOf(question: string, user: string): AdvisorExplainDoc {
  return {
    system: question,
    user,
    approxTokens: Math.ceil((question.length + user.length) / 2),
    gPromptVersion: REPLAY_PROMPT_VERSION,
  };
}

/**
 * 单回合复盘语料：目标回合 + 前后各一回合（提供因果上下文）。
 * 目标回合无回放帧时用记录里的行动行兜底（不伪造场面）。
 */
export function buildReplayTurnDoc(
  battle: BattleRecord,
  frames: ReplayFrame[],
  turn: number,
): AdvisorExplainDoc {
  const fallback = recordActionsByTurn(battle);
  const frameByTurn = new Map(frames.map((f) => [f.turn, f]));
  const turns = allTurns(frames, battle, fallback);
  const idx = turns.indexOf(turn);
  const picked = idx >= 0 ? turns.filter((n) => Math.abs(n - turn) <= 1) : [turn];
  const blocks: string[] = [];
  for (const n of picked) {
    const frame = frameByTurn.get(n);
    const fb = fallback.get(n) ?? [];
    const block = frame ? frameBlock(frame, fb) : recordOnlyBlock(n, fb);
    blocks.push(n === turn ? `== 目标回合 ==\n${block}` : block);
  }
  return docOf(
    questionOf(battle, frames, fallback, turn),
    `${header(battle)}\n\n【请分析目标回合】重点评估双方该回合的操作选择、影子推演与实际结果的差异，以及下一回合的关键点。\n\n${blocks.join('\n\n')}`,
  );
}

/** 整局复盘语料：逐回合摘要（frames ∪ 记录；超长截断并显式标注）。 */
export function buildReplayWholeGameDoc(battle: BattleRecord, frames: ReplayFrame[]): AdvisorExplainDoc {
  const fallback = recordActionsByTurn(battle);
  const frameByTurn = new Map(frames.map((f) => [f.turn, f]));
  const turns = allTurns(frames, battle, fallback);
  const blocks: string[] = [];
  for (const n of turns) {
    const frame = frameByTurn.get(n);
    const fb = fallback.get(n) ?? [];
    blocks.push(frame ? frameBlock(frame, fb) : recordOnlyBlock(n, fb));
  }
  let body = blocks.join('\n\n');
  if (body.length > MAX_WHOLE_GAME_CHARS) {
    body = `${body.slice(0, MAX_WHOLE_GAME_CHARS)}\n…（后续回合因体量上限省略）`;
  }
  return docOf(
    questionOf(battle, frames, fallback),
    `${header(battle)}\n\n【请复盘整局】先给结论（胜负主因/关键回合），再逐回合指出双方操作得失与可改进点；最后给出「如果重来」的 2~3 条建议。\n\n${body || '（本局无逐回合记录，仅有结果）'}`,
  );
}
