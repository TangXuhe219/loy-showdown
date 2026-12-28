/**
 * 对局记录「幽灵回合」静默迁移（ADR-583 P3 · 2026-12-28）。
 *
 * ## 修复什么
 *
 * ADR-582 前的采集语义下，开局双方**入场特性**（自动行为）会凑齐「双方已行动」⇒
 * 收束出只含特性行的**幽灵回合 1**，此后整局 +1 错位（换人/施放全部归错回合、
 * 回合 1 无回放画面、总结回合数虚高）。本模块对**存量记录/回放帧**做结构性修复：
 * 幽灵回合的行并入下一回合，后续回合号整体 -1——与 ADR-583 离线重放的协议窗口
 * 口径在回合边界上等价（更深的逐行重算走 P4 语料线）。
 *
 * ## 静默与幂等
 *
 * - 记录盖 `roundSemantics` 扩展字段（ADR-582 语义 = 2；未盖 = 待检）——迁移一次
 *   幂等跳过；启动跑、热更后跑、跑多少遍都安全；
 * - 全程 try/catch 静默（迁移失败不阻断启动，下次再试）；无 UI、无提示（用户口径
 *   2026-12-28：客户端热更之后需要**静默自动修复**）。
 *
 * 注：`roundSemantics` 暂以扩展字段写入（`as BattleRecord`），不动 battleRecordStore
 * 公私分叉的类型面——待两树收敛后正式入型（ADR-583 §5）。
 *
 * ✅ 符合 L1-003 / L1-016（判定纯函数单源）/ L1-019（不可迁移的记录不伪装已修）/ L2-004
 */

import type { BattleRecord, BattleTurnAction, BattleTurnEvent } from '../data/battleRecordStore';
import type { ReplayFrame } from '../data/replayStore';

/** 当前回合语义版本（ADR-582「特性行不计行动」= 2；1/缺失 = 旧语义待检）。 */
export const ROUND_SEMANTICS_ADR582 = 2;

/** 特性行判定（kind 优先；旧记录缺 kind 时按文本回退）。 */
function isTraitRow(a: BattleTurnAction): boolean {
  if (a.kind === 'trait') return true;
  if (a.kind && a.kind !== 'unknown') return false;
  return (a.text ?? '').includes('触发特性');
}

/** 幽灵回合形态：有行且**全部**是特性行（真实回合必有施放/换人/阵亡行）。 */
function isGhostTurn(t: BattleTurnEvent | undefined): boolean {
  const rows = t?.structuredActions;
  if (!rows || rows.length === 0) return false;
  return rows.every(isTraitRow);
}

export interface TurnMigrationResult {
  turns: BattleTurnEvent[];
  changed: boolean;
  /** 被合并掉的幽灵回合数。 */
  mergedGhostRounds: number;
}

/**
 * 结构性迁移：循环把头部的幽灵回合行并入下一回合并整体重编号。
 * 只动回合分组/编号，不改任何行内容（原文可追溯）。
 */
export function migrateGhostRoundTurns(turns: BattleTurnEvent[]): TurnMigrationResult {
  if (turns.length < 2) return { turns, changed: false, mergedGhostRounds: 0 };
  const next = turns.map((t) => ({ ...t, structuredActions: t.structuredActions ? [...t.structuredActions] : t.structuredActions }));
  let merged = 0;
  while (next.length >= 2 && isGhostTurn(next[0])) {
    const ghost = next.shift() as BattleTurnEvent;
    const target = next[0];
    target.structuredActions = [...(ghost.structuredActions ?? []), ...(target.structuredActions ?? [])];
    merged += 1;
  }
  if (merged === 0) return { turns, changed: false, mergedGhostRounds: 0 };
  const renumbered = next.map((t, i) => ({ ...t, turn: i + 1 }));
  return { turns: renumbered, changed: true, mergedGhostRounds: merged };
}

export interface RecordMigrationResult {
  record: BattleRecord;
  changed: boolean;
}

/**
 * 迁移一条对局记录（含回放帧口径的 totalTurns 修正 + roundSemantics 盖章）。
 * 已是当前语义（roundSemantics ≥ 2）⇒ 原样返回（幂等）。
 */
export function migrateGhostRoundRecord(record: BattleRecord): RecordMigrationResult {
  const current = (record as { roundSemantics?: number }).roundSemantics;
  if (typeof current === 'number' && current >= ROUND_SEMANTICS_ADR582) {
    return { record, changed: false };
  }
  const { turns, changed, mergedGhostRounds } = migrateGhostRoundTurns(record.turns ?? []);
  const totalTurns = changed ? Math.max(1, record.totalTurns - mergedGhostRounds) : record.totalTurns;
  const migrated = {
    ...record,
    ...(changed ? { turns, totalTurns } : {}),
    roundSemantics: ROUND_SEMANTICS_ADR582,
  } as BattleRecord;
  return { record: migrated, changed: true };
}

export interface FrameMigrationResult {
  frames: ReplayFrame[];
  changed: boolean;
}

/** 回放帧迁移：与记录同口径（幽灵帧的动作并入下一帧、整体重编号）。 */
export function migrateGhostRoundFrames(frames: ReplayFrame[]): FrameMigrationResult {
  if (frames.length < 2) return { frames, changed: false };
  const acts = (f: ReplayFrame) => (f.actions ?? []) as BattleTurnAction[];
  const next = frames.map((f) => ({ ...f, actions: [...acts(f)] as ReplayFrame['actions'] }));
  let merged = 0;
  while (next.length >= 2) {
    const head = acts(next[0]);
    if (head.length === 0 || !head.every(isTraitRow)) break;
    const ghost = next.shift() as ReplayFrame;
    (next[0].actions as BattleTurnAction[]) = [
      ...((ghost.actions ?? []) as BattleTurnAction[]),
      ...(next[0].actions as BattleTurnAction[]),
    ];
    merged += 1;
  }
  if (merged === 0) return { frames, changed: false };
  const renumbered = next.map((f, i) => ({ ...f, turn: i + 1 }));
  return { frames: renumbered, changed: true };
}

/** 迁移执行器依赖（可注入便于单测；默认接线上真实存储）。 */
export interface MigrationDeps {
  loadRecords: () => BattleRecord[];
  saveRecord: (record: BattleRecord) => unknown;
  getReplay: (battleId: string) => Promise<import('../data/replayStore').ReplayRecord | null>;
  saveReplay: (params: { battleId: string; endedAt: number; frames: ReplayFrame[] }) => Promise<boolean>;
}

export interface MigrationRunSummary {
  recordsScanned: number;
  recordsMigrated: number;
  replayFramesMigrated: number;
}

/**
 * 静默迁移入口（启动 / 热更后调用一次；幂等）：
 * 扫描全部对局记录 → 迁移幽灵回合 → 盖 roundSemantics → 回写 →
 * 对已迁移且存有回放帧的局同步迁移帧。全链 try/catch 静默（失败下次再试）。
 */
export async function runSilentRoundMigration(deps: MigrationDeps): Promise<MigrationRunSummary> {
  const summary: MigrationRunSummary = { recordsScanned: 0, recordsMigrated: 0, replayFramesMigrated: 0 };
  try {
    const records = deps.loadRecords();
    summary.recordsScanned = records.length;
    for (const record of records) {
      try {
        const { record: migrated, changed } = migrateGhostRoundRecord(record);
        if (!changed) continue;
        deps.saveRecord(migrated);
        summary.recordsMigrated += 1;
        if (record.battleId) {
          try {
            const replay = await deps.getReplay(record.battleId);
            if (replay?.frames?.length) {
              const { frames, changed: framesChanged } = migrateGhostRoundFrames(replay.frames);
              if (framesChanged) {
                const ok = await deps.saveReplay({ battleId: record.battleId, endedAt: record.endedAt, frames });
                if (ok) summary.replayFramesMigrated += 1;
              }
            }
          } catch {
            /* 帧迁移失败不回滚记录迁移（下次启动重试帧） */
          }
        }
      } catch {
        /* 单条失败不阻断其余记录 */
      }
    }
  } catch {
    /* 全链失败静默：下次启动再试 */
  }
  return summary;
}
