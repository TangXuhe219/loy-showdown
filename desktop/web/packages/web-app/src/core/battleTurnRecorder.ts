/**
 * 本地对局逐回合数据采集 + 对局上传条目构造（ADR-027）
 *
 * 用法（本地对局页，如 SelfCombat / LocalAiBattle）：
 * 1. battleStart 后：recorder.reset(teamNames)；recorder.setBaseline(初始特征, 初始日志)
 * 2. 每回合推进后：recorder.record(turnNo, 日志增量, 我方动作, 对方动作)
 *    （日志增量 = 本回合新增 log 行；同一 turn_no 多次记录时事件追加、特征取最新，
 *      覆盖暂停-恢复分段推进的同一回合）
 * 3. 对局结束：buildBattleUpload(recorder, params) → enqueueBattleUpload(...)
 *
 * 312 维特征（state_snapshot）来自 WASM encodeBattleStateFeatures（我方视角 side 0）；
 * 与 Flutter 训练侧 base64(f64 LE) 格式一致；不可用（WASM 未就绪/旧产物）时留空，
 * 服务端 data_completeness 视作 partial。
 *
 * ✅ 符合 L1-001（纯逻辑，无 UI 依赖）、L2-011（统一构造逻辑，避免各页复制）
 */
import type { StatsUploadEntry, TurnUploadEntry, TurnsUploadMeta } from '../api/analyticsUpload';
import type { StatPetRef, StatRandomSlot } from './teamStatRefs';
export type { StatRandomSlot };
import { encodeBattleStateFeatures } from '../wasm/battleCore';
import { enqueueBattleUpload } from './battleUploader';
// ADR-048 F-4：对局结束埋点（核心动作 B）。与上传队列相互独立——埋点失败不影响上传。
import { trackEvent } from '../service/eventTracker';
import { TrackEvents } from '../analytics/trackEvents.generated';

/** 单回合累积数据（同一 turn_no 分段推进时合并）。 */
interface TurnAccum {
  events: string[];
  action0?: string;
  action1?: string;
  state?: string;
}

export interface TurnRecorder {
  /** 重置（新对局开始） */
  reset: () => void;
  /** 基线回合（turn_no=0）：初始特征 + 初始日志 */
  setBaseline: (stateSnapshot?: string, events?: string[]) => void;
  /** 记录一回合推进：日志增量追加、动作首段写入、特征取最新 */
  record: (turnNo: number, eventsDelta: string[], action0?: unknown, action1?: unknown) => void;
  /** 导出回合行（按 turn_no 升序） */
  toTurns: () => TurnUploadEntry[];
  /** 回合数（不含基线） */
  turnCount: () => number;
}

/**
 * 创建回合采集器（本地对局统一用我方视角 side 0 编码特征）。
 *
 * [options.sideIdx]：视角方索引提供者（缺省恒 0）。悬浮助手局玩家座位可能为
 * side 1（battleStart 快照 home_side_idx，ADR-137 P-B1）——传 `() => engineHomeIdx`
 * 保证特征仍是我方视角，与本地对局同口径（消费端不感知座位差异）。
 */
export function createTurnRecorder(options?: { sideIdx?: () => number }): TurnRecorder {
  const map = new Map<number, TurnAccum>();
  const sideIdx = () => options?.sideIdx?.() ?? 0;

  return {
    reset: () => map.clear(),

    setBaseline: (stateSnapshot = '', events: string[] = []) => {
      map.set(0, { events: [...events], state: stateSnapshot || encodeBattleStateFeatures(sideIdx()) });
    },

    record: (turnNo, eventsDelta, action0, action1) => {
      if (turnNo < 1) return;
      const accum = map.get(turnNo) ?? { events: [] };
      // 事件追加（同一回合多段推进不覆盖，保留完整事件流）。
      for (const line of eventsDelta) {
        const trimmed = line.trim();
        if (trimmed && !accum.events.includes(trimmed)) accum.events.push(trimmed);
      }
      // 动作仅首段写入（后续暂停-恢复段不覆盖玩家本回合初始决策）。
      if (action0 !== undefined && accum.action0 === undefined) {
        accum.action0 = JSON.stringify(action0);
      }
      if (action1 !== undefined && accum.action1 === undefined) {
        accum.action1 = JSON.stringify(action1);
      }
      // 特征取最新（本回合终态视角）。
      const snapshot = encodeBattleStateFeatures(sideIdx());
      if (snapshot) accum.state = snapshot;
      map.set(turnNo, accum);
    },

    toTurns: () =>
      [...map.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([turn_no, e]) => ({
          turn_no,
          events_json: JSON.stringify(e.events),
          action0_json: e.action0,
          action1_json: e.action1,
          state_snapshot: e.state,
        })),

    turnCount: () => map.size > 0 ? Math.max(...map.keys()) : 0,
  };
}

/** 从 WASM 快照/队伍数据提取精灵名列表（构建 my_team_spec_json 用）。 */
export function extractPetNames(pets: Array<{ name?: string }> | undefined): string[] {
  return (pets ?? []).map((p) => p.name ?? '').filter((n) => n !== '');
}

/**
 * 构造 stats 统计行（仅 assistant_sim / manual_record 本地对局走此通道；
 * 在线对局已由 /match/report 计分，双通道会污染口径——由调用方按 match_type 决定是否传）。
 */
export function buildStatsEntry(params: {
  battleUid: string;
  matchType: 'assistant_sim' | 'manual_record';
  result: 'win' | 'loss';
  totalTurns: number;
  endReason: string;
  myPetNames: string[];
  /** ADR-247：我方形态身份（优先于 myPetNames；名字只作展示）。 */
  myPetRefs?: StatPetRef[];
  /** ADR-302 D1：我方随机位（空/缺省 = 全固定，向后兼容老服务端）。 */
  randomSlots?: StatRandomSlot[];
  opponentPetNames?: string[];
  aiSource?: string;
  /** 2026-08-25：统计口径元数据（缺省沿用既有 Web 默认值，接入 manifest/服务端赛季后回填） */
  seasonId?: string;
  packId?: string;
  packVersion?: string;
  assistantGuided?: 0 | 1;
}): StatsUploadEntry {
  const {
    battleUid, matchType, result, totalTurns, endReason, myPetNames, myPetRefs, randomSlots,
    opponentPetNames, aiSource, seasonId, packId, packVersion, assistantGuided,
  } = params;
  // ADR-247：形态身份随 spec 上传；缺省时保留纯名字（服务端唯一名兜底，判不出落 `?`）。
  const myPets = myPetRefs && myPetRefs.length > 0
    ? myPetRefs.map((ref) => ({
        name: ref.name,
        ...(ref.form_uid ? { form_uid: ref.form_uid } : {}),
        ...(ref.form_id != null ? { form_id: ref.form_id } : {}),
      }))
    : myPetNames.map((name) => ({ name }));
  // ADR-302 D1：随机位随 spec 顶层上传；空数组省略字段（老服务端/审计友好）。
  const randomSlotsSpec =
    randomSlots && randomSlots.length > 0
      ? randomSlots.map((s) => ({
          slot_index: s.slot_index,
          unit_type: s.unit_type,
          ...(s.name ? { name: s.name } : {}),
          ...(s.form_uid ? { form_uid: s.form_uid } : {}),
        }))
      : undefined;
  return {
    battle_uid: battleUid,
    match_type: matchType,
    result,
    total_turns: totalTurns,
    end_reason: endReason,
    season_id: seasonId ?? '',
    my_team_spec_json: JSON.stringify({
      name: 'web_local',
      pets: myPets,
      ...(randomSlotsSpec ? { random_slots: randomSlotsSpec } : {}),
      resonance_magic: null,
    }),
    opponent_team_spec_json: opponentPetNames && opponentPetNames.length > 0
      ? JSON.stringify({ name: 'web_opponent', pets: opponentPetNames.map((name) => ({ name })), resonance_magic: null })
      : undefined,
    pack_id: packId ?? 'com.loy',
    pack_version: packVersion ?? 'web',
    is_ai_opponent: aiSource ? 1 : 0,
    assistant_guided: assistantGuided ?? 0,
    ai_source: aiSource,
  };
}

/** 构造 turns 上传（本地对局：含特征；match_type 需在白名单内）。
 *  ADR-252：只有已判定局（win/loss）才有统计意义，未判定局由调用方在入队前拦掉。 */
export function buildTurnsUpload(params: {
  battleUid: string;
  matchType: string;
  result: 'win' | 'loss';
  totalTurns: number;
  endedAtMs: number;
  turns: TurnUploadEntry[];
  /** 2026-08-25：统计口径元数据（缺省沿用既有 Web 默认值） */
  seasonId?: string;
  packId?: string;
  packVersion?: number;
  assistantGuided?: 0 | 1;
}): { meta: TurnsUploadMeta; turns: TurnUploadEntry[] } | null {
  const {
    battleUid, matchType, result, totalTurns, endedAtMs, turns,
    seasonId, packId, packVersion, assistantGuided,
  } = params;
  if (turns.length === 0) return null;
  return {
    meta: {
      battle_uid: battleUid,
      schema_version: 1,
      app_version: 'web',
      build_number: 'web',
      pack_id: packId ?? 'com.loy',
      pack_version: packVersion ?? 1,
      match_type: matchType,
      result,
      season_id: seasonId ?? '',
      total_turns: totalTurns,
      ended_at: new Date(endedAtMs).toISOString(),
      assistant_guided: assistantGuided ?? 0,
    },
    turns,
  };
}

/** turns 上传 match_type 白名单（对齐 Flutter _allowedMatchTypes；显式 AI 对战排除）。 */
export function isTurnsMatchTypeAllowed(matchType: string, aiSource?: string): boolean {
  if (matchType === 'pvp_ai' && aiSource === 'explicit') return false; // 显式 AI 不用于训练
  return ['assistant_sim', 'manual_record', 'pvp_human', 'pvp_ai', 'local_sim'].includes(matchType);
}

/**
 * 本地对局结束统一入队（stats + turns 双通道，ADR-027）。
 *
 * 由各本地对局页在 finished 时调用一次：
 * - stats：仅 statsAllowed=true（assistant_sim / manual_record）走统计通道；
 * - turns：match_type 在白名单内才上传（pvp_ai + explicit 排除）。
 */
export function enqueueLocalBattleUpload(params: {
  battleUid: string;
  matchType: string;
  /** ADR-252：未判定（unknown）由本函数在入队前拦掉，不上传任何统计/样本。 */
  result: 'win' | 'loss' | 'unknown';
  totalTurns: number;
  endReason: string;
  endedAtMs: number;
  turns: TurnUploadEntry[];
  myPetNames: string[];
  /** ADR-247：我方形态身份（优先于 myPetNames；名字只作展示）。 */
  myPetRefs?: StatPetRef[];
  /** ADR-302 D1：我方随机位（协议源；空 = 全固定）。 */
  randomSlots?: StatRandomSlot[];
  opponentPetNames?: string[];
  aiSource?: string;
  /** 是否走 stats 统计通道（assistant_sim / manual_record 才 true） */
  statsAllowed: boolean;
  /** 2026-08-25：统计口径元数据透传（缺省沿用既有默认值） */
  seasonId?: string;
  packId?: string;
  packVersion?: number;
  assistantGuided?: 0 | 1;
}): void {
  const {
    battleUid, matchType, result, totalTurns, endReason, endedAtMs, turns,
    myPetNames, myPetRefs, randomSlots, opponentPetNames, aiSource, statsAllowed,
    seasonId, packId, packVersion, assistantGuided,
  } = params;

  // ADR-048 F-4：对局结束埋点（**核心动作 B**，北极星口径）。
  // 挂此统一入口而非各页分别埋：本函数是**全部本地对局**（左右互搏 / 本地 AI）的
  // finished 单点（注释明示「由各本地对局页在 finished 时调用一次」）；各页分写会漏、
  // 而核心动作少记会直接压低北极星指标且不报错。在线对局另有 evt_battle_end 路径。
  // result 取值域 win|loss|unknown（ADR-252：无平局第三态）。
  trackEvent(TrackEvents.BATTLE_END, {
    match_type: matchType,
    result,
    total_turns: totalTurns,
  });

  // ADR-252 D3：**未判定局不上传**——判定失败/中断的局（常伴 0 回合、名单不全）进统计池
  // 即污染（用户口径 2026-11-01「只算 0 和，不然这种没法统计的会污染池子」）。
  // 埋点照记（那是行为事实），统计聚合与逐回合样本一律跳过。
  if (result !== 'win' && result !== 'loss') return;

  const statsEntry = statsAllowed
    ? buildStatsEntry({
        battleUid,
        matchType: matchType as 'assistant_sim' | 'manual_record',
        result, totalTurns, endReason, myPetNames, myPetRefs, randomSlots, opponentPetNames, aiSource,
        seasonId, packId, packVersion: packVersion != null ? String(packVersion) : undefined,
        assistantGuided,
      })
    : undefined;

  const turnsUpload = isTurnsMatchTypeAllowed(matchType, aiSource)
    ? buildTurnsUpload({ battleUid, matchType, result, totalTurns, endedAtMs, turns, seasonId, packId, packVersion, assistantGuided })
    : null;

  if (statsEntry || turnsUpload) {
    enqueueBattleUpload({ statsEntry, turns: turnsUpload ?? undefined });
  }
}
