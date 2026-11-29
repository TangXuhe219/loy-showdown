/**
 * 悬浮助手 · 对局回放帧采集（ADR-143 P1）
 *
 * 采集点：`assistantAutoPoller.driveEngineFromClosedRound()` 在 `stepEngineBoth` +
 * `flushEngineTruthNow()` 之后调用——此时影子引擎已按协议真值注入校准，帧既包含
 * 「引擎当时推演的场面」，也带协议实际观测的 HP/能量/出战名（真值覆盖）。
 *
 * 内存生命周期：回合收束追加 → 结算时 `takeReplayFrames()` 交给回放存储 → 游戏边界
 * `resetReplayFrames()` 清空。采集异常一律静默（回放失败绝不影响对局主链）。
 *
 * ✅ 符合 L1-019（影子/真值分字段，不混成一个 state）
 */
import type { BattleSideView, BattleSnapshot } from '@web/wasm/battleCore';
import type { StagePet, StageSide } from '@web/types/battleStage';
import type { BattleTurnAction } from '@web/data/battleRecordStore';
import type { ReplayFrame, ReplayTruthSide } from '@web/data/replayStore';
import {
  getProtocolEnergyBySide,
  getProtocolTruth,
  getRoundHistory,
  type ProtocolActionLine,
} from './protocolTruthFeed';

/** 内存上限（防异常长局把主窗内存拖大；40 回合账本上限之上再留余量）。 */
const MAX_FRAMES = 60;

let frames: ReplayFrame[] = [];

/**
 * 已消费的事件条数（ADR-334）。
 *
 * 引擎快照里的 `events` 是**累计**的（battle-core `state.events` 从不清空），而回放帧要的是
 * 「本回合发生了什么」。所以采集时按指针切片：只取上次之后新增的那段，再推进指针。
 * 清帧（`clearReplayFrames`）时归零，否则跨局会把上一局的事件算进新局。
 */
let consumedEventCount = 0;

function mapPet(pet: BattleSideView['pets'][number]): StagePet {
  return {
    id: String(pet.instance_id),
    name: pet.name,
    types: [...(pet.types ?? [])],
    hp: pet.hp,
    maxHp: pet.max_hp,
    energy: pet.energy,
    energyCap: pet.energy_cap ?? null,
    fainted: pet.fainted,
    traitName: pet.trait_name ?? null,
    bloodlineType: null,
    bloodlineElement: null,
    statusEffects: (pet.status_effects ?? []).map((se) => ({ status_type: se.type, stacks: se.stacks })),
    statBuffs: [
      ...(pet.buffs ?? []).map((b) => ({
        label: b.display ?? b.key,
        stacks: b.stacks,
        kind: b.polarity === 'debuff' ? 'debuff' : 'buff',
        ...(b.display ? { display: b.display } : {}),
      })),
      ...(pet.permanent_buffs ?? []).map((b) => ({
        label: b.display ?? b.key,
        stacks: b.stacks,
        kind: 'buff',
        ...(b.display ? { display: b.display } : {}),
      })),
      ...(pet.permanent_debuffs ?? []).map((b) => ({
        label: b.display ?? b.key,
        stacks: b.stacks,
        kind: 'debuff',
        ...(b.display ? { display: b.display } : {}),
      })),
    ],
  };
}

function mapSide(view: BattleSideView | null | undefined, fallbackName: string): StageSide {
  if (!view) return { playerName: fallbackName, pets: [], currentIndex: -1 };
  return {
    playerName: view.player_name || fallbackName,
    pets: (view.pets ?? []).map(mapPet),
    currentIndex: typeof view.current_idx === 'number' ? view.current_idx : -1,
    // 深拷印记/贡献：引擎快照对象可能被后续注入复用，帧必须冻结在采集时刻。
    posMark: view.pos_mark ? { type: view.pos_mark.type, stacks: view.pos_mark.stacks } : null,
    negMark: view.neg_mark ? { type: view.neg_mark.type, stacks: view.neg_mark.stacks } : null,
    devotions: { ...(view.devotions ?? {}) },
    resonanceLeft: view.resonance_uses_left,
    resonanceCooldown: view.resonance_cooldown,
  };
}

function mapActions(lines: ProtocolActionLine[]): BattleTurnAction[] {
  return lines.map((a) => ({
    side: a.side,
    kind: a.kind,
    text: a.text,
    ...(a.damage != null ? { damage: a.damage } : {}),
    ...(a.hpAfter != null ? { hpAfter: a.hpAfter } : {}),
    ...(a.effectId != null ? { effectId: a.effectId } : {}),
  }));
}

function truthSide(side: 'my' | 'enemy', energy: ReturnType<typeof getProtocolEnergyBySide>): ReplayTruthSide {
  const tr = getProtocolTruth();
  const s = tr[side];
  // **深拷**：`truth.*.hpByName` 会被后续伤害观测原地写入（protocolTruthFeed 即时回写），
  // 直接持引用会让历史帧被后来的观测篡改（回放失真）。帧必须冻结采集时刻的真值。
  const hpByName: ReplayTruthSide['hpByName'] = {};
  for (const [name, value] of Object.entries(s?.hpByName ?? {})) {
    hpByName[name] = { hp: value.hp, hpMax: value.hpMax };
  }
  return {
    ...(s?.activeName ? { activeName: s.activeName } : {}),
    hpByName,
    energyByName: { ...(energy[side] ?? {}) },
  };
}

/**
 * 采集一个回合帧（回合末）。
 *
 * @param round 协议回合号（收束口径）
 * @param snap  引擎影子快照（null/缺侧 = 该回合无影子帧，仍保留行动行）
 * @param actions 本回合收束动作行（调用方传 roundHistory 的 ordered 快照；缺省回读账本）
 * @param degraded 引擎错位降级期（帧标 degraded，UI 提示「影子可能不可靠」）
 */
export function captureReplayFrame(params: {
  round: number;
  snap: BattleSnapshot | null;
  actions?: ProtocolActionLine[];
  degraded?: boolean;
}): void {
  try {
    const { round, snap } = params;
    if (!Number.isFinite(round) || round <= 0) return;
    const lines =
      params.actions ??
      getRoundHistory().find((r) => r.round === round)?.actions ??
      [];
    const actions = mapActions(lines);
    const homeIdx = snap && typeof snap.home_side_idx === 'number' ? snap.home_side_idx : 0;
    const myView = snap?.sides?.[homeIdx] ?? null;
    const oppView = snap?.sides?.[1 - homeIdx] ?? null;
    const available = !!(snap && myView && oppView);
    // ADR-373：本地引擎 player_id 固定 p1=side0 / p2=side1（snapshot.rs 硬编码）；
    // 回放用 home_side_idx 还原哪一侧是「我方」，共鸣等只带 player_id 的事件才能判侧。
    const playerSides: Record<string, 'my' | 'opp'> | undefined = available
      ? {
          p1: homeIdx === 0 ? 'my' : 'opp',
          p2: homeIdx === 0 ? 'opp' : 'my',
        }
      : undefined;
    const energy = getProtocolEnergyBySide();
    // ADR-334：本回合事件（含伤害推演）→ 回放可展开明细。
    // 累计快照按指针切片；快照缺失（无影子帧）时留空，不猜。
    const snapshotEvents = (snap?.events ?? []) as Array<Record<string, unknown>>;
    let turnEvents: Array<Record<string, unknown>> | undefined;
    if (snapshotEvents.length >= consumedEventCount) {
      turnEvents = snapshotEvents.slice(consumedEventCount);
      consumedEventCount = snapshotEvents.length;
    }
    const frame: ReplayFrame = {
      turn: round,
      weather: snap?.weather ?? null,
      weatherTurns: typeof snap?.weather_turns === 'number' ? snap.weather_turns : 0,
      my: mapSide(myView, '我方'),
      opp: mapSide(oppView, '敌方'),
      truth: { my: truthSide('my', energy), opp: truthSide('enemy', energy) },
      actions,
      ...(turnEvents && turnEvents.length > 0 ? { events: turnEvents } : {}),
      ...(playerSides ? { playerSides } : {}),
      shadow: { available, ...(params.degraded ? { degraded: true } : {}) },
    };
    const at = frames.findIndex((f) => f.turn === round);
    if (at >= 0) frames[at] = frame;
    else frames.push(frame);
    if (frames.length > MAX_FRAMES) frames = frames.slice(frames.length - MAX_FRAMES);
  } catch (e) {
    console.debug('[replay-frames] 采集异常（忽略）', e);
  }
}

/**
 * 补齐「有行动行但没有影子帧」的回合（结算末回合未收束 / 引擎降级期）。
 * 只写入行动行 + `available:false`，不伪造场面（L1-019）。
 *
 * 纯函数：返回新数组，不读写模块内存（结算前已 `takeReplayFrames()`，边界会清空内存）。
 */
export function withUnavailableReplayFrames(
  base: ReplayFrame[],
  turns: Array<{ turn: number; structuredActions?: BattleTurnAction[] }>,
): ReplayFrame[] {
  const out = [...base];
  for (const t of turns) {
    if (out.some((f) => f.turn === t.turn)) continue;
    out.push({
      turn: t.turn,
      weather: null,
      weatherTurns: 0,
      my: { playerName: '我方', pets: [], currentIndex: -1 },
      opp: { playerName: '敌方', pets: [], currentIndex: -1 },
      truth: { my: { hpByName: {}, energyByName: {} }, opp: { hpByName: {}, energyByName: {} } },
      actions: t.structuredActions ?? [],
      shadow: { available: false },
    });
  }
  return out.sort((a, b) => a.turn - b.turn);
}

/** 取本局帧快照（排序副本；调用方随后应在边界清空）。 */
export function takeReplayFrames(): ReplayFrame[] {
  return [...frames].sort((a, b) => a.turn - b.turn);
}

/** 清空内存帧（新局/结算边界）。 */
export function resetReplayFrames(): void {
  frames = [];
  // ADR-334：事件指针必须同清——否则新局的累计事件会被当成「上局已消费」而丢掉。
  consumedEventCount = 0;
}
