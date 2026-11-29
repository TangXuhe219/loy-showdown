/**
 * 发布失败自愈的**纯匹配规则**（ADR-234 AD-4 M1~M4）。
 *
 * 只依赖类型与「快照取名」纯函数 ⇒ Node 单测可直接 import（不拉起 axios / 数据库 / 网关）。
 * IO（读写本地库、调发布接口）在 `service/teamPublishReconcile.ts`，两边共用本文件的规则。
 *
 * ✅ 符合 L1-003（判定层与 UI 解耦）、L2-004（可脱离平台单测）、L1-019（歧义不猜内容）
 */

import type { Team } from '../data/teamStore';
import { petNamesFromSnapshot, snapshotHasRandomSlots } from './lineupSnapshotNames';

/**
 * 广场阵容条目的**结构子集**（服务端 `SharedLineupSummary`；`AuthorLineup` 满足它）。
 * 用结构类型而非 import AuthorLineup：避免 lib → api 的运行期依赖。
 */
export interface LineupLike {
  id: string;
  title?: string | null;
  team_snapshot_json?: string | null;
  updated_at?: string;
  source_team_local_id?: string | null;
}

/** 命中规则（顺序即优先级，短路） */
export type ReconcileRule = 'source' | 'legacy' | 'legacy_ambiguous';

export interface ReconcileHeal {
  teamId: string;
  lineupId: string;
  rule: ReconcileRule;
}

export interface ReconcilePlan<L extends LineupLike = LineupLike> {
  /** 可直接回填 id 的队伍（精确 / 高置信 / 歧义但取最新） */
  heals: ReconcileHeal[];
  /** 服务端确实没有记录，需要补发的队伍原对象 */
  needRepublish: Team[];
  /** 命中记录（与服务端返回的条目同引用，便于调用方回填互动数据） */
  matched: Map<string, L>;
}

/** 本地队伍的非随机槽精灵名（随机槽与空槽不参与匹配，见 ADR-234 AD-4 M2） */
export function fixedPetNames(team: Team): string[] {
  return team.slots
    .filter((s) => s.slotType !== 'random' && s.pet?.name)
    .map((s) => s.pet!.name.trim())
    .filter(Boolean);
}

/** 该队伍是否需要自愈（想公开、但服务端没有记录） */
export function needsPublishHeal(team: Team): boolean {
  return team.isShared === true && !team.sharedLineupId;
}

/**
 * 单队 → 广场记录匹配（纯函数，不修改入参）。
 *
 * - M1：`source_team_local_id === team.id`（精确，ADR-234 幂等键）；
 * - M2：标题相等 + 快照成员名**覆盖**本地全部固定位精灵名（≥1 只）；
 *       纯随机队（无固定位）改用「标题相等 + 快照含 random_slots」；
 * - M3：M2 多候选 → 取 `updated_at` 最新并标记 `legacy_ambiguous`（不删不改广场数据）。
 *
 * 返回 null = 未命中（调用方按 AD-4 M4 补发）。
 */
export function matchTeamToLineup<L extends LineupLike>(
  team: Team,
  lineups: ReadonlyArray<L>,
): { lineup: L; rule: ReconcileRule } | null {
  // M1 精确键（先于一切启发式：有幂等键就不该走标题匹配）
  const bySource = lineups.find(
    (l) => typeof l.source_team_local_id === 'string' && l.source_team_local_id === team.id,
  );
  if (bySource) return { lineup: bySource, rule: 'source' };

  const title = (team.name ?? '').trim();
  if (!title) return null;
  const sameTitle = lineups.filter((l) => (l.title ?? '').trim() === title);
  if (sameTitle.length === 0) return null;

  const fixed = fixedPetNames(team);
  const candidates = sameTitle.filter((l) => {
    if (fixed.length === 0) return snapshotHasRandomSlots(l.team_snapshot_json);
    const names = new Set(petNamesFromSnapshot(l.team_snapshot_json));
    return fixed.every((n) => names.has(n));
  });
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return { lineup: candidates[0], rule: 'legacy' };

  // 歧义：取最近更新的一条（不猜内容、不删记录，只标记）
  const latest = [...candidates].sort(
    (a, b) => Date.parse(b.updated_at ?? '') - Date.parse(a.updated_at ?? ''),
  )[0];
  return { lineup: latest, rule: 'legacy_ambiguous' };
}

/** 队伍列表 + 我的广场阵容 → 自愈计划（纯函数） */
export function planPublishReconcile<L extends LineupLike>(
  teams: ReadonlyArray<Team>,
  lineups: ReadonlyArray<L>,
): ReconcilePlan<L> {
  const heals: ReconcileHeal[] = [];
  const needRepublish: Team[] = [];
  const matched = new Map<string, L>();
  for (const team of teams) {
    if (!needsPublishHeal(team)) continue;
    const hit = matchTeamToLineup(team, lineups);
    if (hit) {
      heals.push({ teamId: team.id, lineupId: hit.lineup.id, rule: hit.rule });
      matched.set(team.id, hit.lineup);
    } else {
      needRepublish.push(team);
    }
  }
  return { heals, needRepublish, matched };
}
