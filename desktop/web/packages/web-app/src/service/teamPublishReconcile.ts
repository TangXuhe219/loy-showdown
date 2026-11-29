/**
 * 发布失败自愈（ADR-234 AD-4）：进队伍页时对账一次，把「已分享但服务端无记录」的队伍
 * 要么接回原记录（回填 `sharedLineupId`），要么补发一次（服务端幂等 ⇒ 重发安全）。
 *
 * 分层（L2-004 可脱离 UI 单测）：
 * - **纯规则**在 `lib/teamPublishMatch.ts`（M1 source / M2 标题+成员覆盖 / M3 歧义取最新）；
 * - 本文件只做 IO：读本地库、落状态、调发布接口、按账号×版本节流。
 *
 * 为什么需要：徽标判定原本是 `isShared && !sharedLineupId` 的本地派生，而发布先落本地
 * 再发请求、失败不回滚 ⇒ 一次抖动就永久显示「发布失败」，且无人对账。
 *
 * ✅ 符合 L1-003（业务判定在服务层，UI 仅渲染）、L1-016（规则单点）、L1-019（歧义不猜）
 */

import { loadTeams, markTeamDirty, persistTeams, type Team } from '../data/teamStore';
import { useAuthStore } from '../stores/authStore';
import { buildTeamSnapshotJson, publishLineup } from '../api/teamSync';
import type { AuthorLineup } from '../api/social';
import {
  planPublishReconcile,
  type ReconcileHeal,
  type ReconcilePlan,
} from '../lib/teamPublishMatch';

// 纯规则 re-export：调用方（页面 / 单测）从服务层取同一入口，避免两处 import 路径漂移
export { matchTeamToLineup, planPublishReconcile, fixedPetNames, needsPublishHeal } from '../lib/teamPublishMatch';
export type { ReconcileHeal, ReconcileRule, ReconcilePlan } from '../lib/teamPublishMatch';

/** 把自愈命中写回本地队伍（回填 id + 状态 ok，走脏标让云端同步到其他端） */
export function applyHeals(teams: Team[], heals: ReadonlyArray<ReconcileHeal>): Team[] {
  if (heals.length === 0) return teams;
  const byTeam = new Map(heals.map((h) => [h.teamId, h]));
  let changed = false;
  const next = teams.map((t) => {
    const hit = byTeam.get(t.id);
    if (!hit) return t;
    changed = true;
    return {
      ...t,
      sharedLineupId: hit.lineupId,
      publishState: 'ok' as const,
      lastPublishError: null,
    };
  });
  if (!changed) return teams;
  persistTeams(next);
  for (const hit of heals) markTeamDirty(hit.teamId);
  return next;
}

/** 重发结果（失败带可读原因，供徽标与 toast 复用） */
export type RepublishResult = { ok: true; lineupId: string } | { ok: false; error: string };

/**
 * 单队重发（服务端口径：`(账号, source_team_local_id)` 幂等 ⇒ 重复调用不会造重复记录）。
 *
 * 用于两处：① 自愈计划里「服务端确实没记录」的队伍；② 队伍卡「重新发布」按钮。
 * 成功 / 失败都会把 `publishState` / `lastPublishError` 落本地，徽标随之更新。
 */
export async function republishTeam(team: Team): Promise<RepublishResult> {
  let snapshotJson: string;
  let magicName: string | null = null;
  try {
    snapshotJson = await buildTeamSnapshotJson(team);
    if (team.magicId != null) {
      const { seedDataSource } = await import('../data/seedDataSource');
      const magics = await seedDataSource.loadResonanceMagics().catch(() => null);
      magicName = magics?.resonance_magics?.find((m) => m.item_id === team.magicId)?.name ?? null;
    }
  } catch (err) {
    // 本地准备失败（图鉴/技能种子未就绪等）——不是网络问题也必须留痕，否则徽标无从解释
    const msg = err instanceof Error ? err.message : String(err ?? '');
    writeFailure(team.id, msg || 'prepare_failed');
    return { ok: false, error: msg || 'prepare_failed' };
  }

  try {
    const res = await publishLineup({
      title: team.name,
      description: team.description?.trim() || null,
      teamSnapshotJson: snapshotJson,
      resonanceMagicName: magicName,
      tags: team.tags ?? [],
      sourceTeamLocalId: team.id,
    });
    writeSuccess(team.id, res.id);
    return { ok: true, lineupId: res.id };
  } catch (err) {
    const e = err as { response?: { data?: { message?: string } }; message?: string } | null;
    const msg = e?.response?.data?.message || e?.message || '';
    writeFailure(team.id, msg);
    return { ok: false, error: msg };
  }
}

function updateTeam(id: string, patch: Partial<Team>): void {
  const teams = loadTeams();
  if (!teams.some((t) => t.id === id)) return; // 对账期间被删除：不复活
  const next = teams.map((t) => (t.id === id ? { ...t, ...patch } : t));
  persistTeams(next);
  markTeamDirty(id);
}

function writeSuccess(teamId: string, lineupId: string): void {
  updateTeam(teamId, {
    sharedLineupId: lineupId,
    isShared: true,
    publishState: 'ok',
    lastPublishError: null,
    lastPublishAtMs: Date.now(),
  });
}

function writeFailure(teamId: string, error: string): void {
  updateTeam(teamId, {
    publishState: 'failed',
    lastPublishError: error || null,
    lastPublishAtMs: Date.now(),
  });
}

export interface ReconcileRunResult {
  healed: number;
  republished: number;
  failed: number;
}

/**
 * 执行自愈计划（ADR-234 AD-4 M1~M4）。
 *
 * @param teams 当前队伍（调用方从 store 读最新）
 * @param lineups `/social/lineups/mine` 结果（含 source_team_local_id 与快照）
 * @param opts.republish 是否对未命中的队伍补发（未登录 / 只想对账不写广场时不补发）
 * @param opts.onLog 诊断日志（默认 console.info，便于复盘「为何自愈 / 未自愈」）
 */
export async function runPublishReconcile(
  teams: Team[],
  lineups: ReadonlyArray<AuthorLineup>,
  opts: { republish: boolean; onLog?: (msg: string) => void },
): Promise<{ result: ReconcileRunResult; teams: Team[]; plan: ReconcilePlan<AuthorLineup> }> {
  const log = opts.onLog ?? ((m: string) => console.info('[team-publish-reconcile]', m));
  const plan = planPublishReconcile(teams, lineups);
  const result: ReconcileRunResult = { healed: 0, republished: 0, failed: 0 };
  let next = teams;

  if (plan.heals.length > 0) {
    next = applyHeals(next, plan.heals);
    result.healed = plan.heals.length;
    for (const h of plan.heals) log(`heal ${h.teamId} -> ${h.lineupId} (${h.rule})`);
  }

  if (opts.republish) {
    for (const team of plan.needRepublish) {
      const r = await republishTeam(team);
      if (r.ok) {
        result.republished += 1;
        log(`republish ${team.id} -> ${r.lineupId}`);
      } else {
        result.failed += 1;
        log(`republish failed ${team.id}: ${r.error}`);
      }
    }
    if (plan.needRepublish.length > 0) next = loadTeams();
  }
  return { result, teams: next, plan };
}

// ── 每账号每版本只跑一次（避免每次进页打接口；抛错不写标记，下次自然重试） ──

const RECONCILE_FLAG_PREFIX = 'loy.publish_reconcile.v1';
/** 自愈算法版本：规则变更时递增，让所有账号重跑一次（ADR-234 AD-4） */
export const RECONCILE_ALGO_VERSION = 1;

function flagKey(): string | null {
  const id = useAuthStore.getState().account?.id ?? null;
  return id ? `${RECONCILE_FLAG_PREFIX}.${id}.${RECONCILE_ALGO_VERSION}` : null;
}

export function hasReconciled(): boolean {
  const key = flagKey();
  if (!key) return true; // 未登录不跑
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return true;
  }
}

export function markReconciled(): void {
  const key = flagKey();
  if (!key) return;
  try {
    localStorage.setItem(key, '1');
  } catch {
    /* 存储不可用：下次再跑，幂等安全 */
  }
}
