/**
 * 队伍自动云同步（ADR-089 W4 自动上传；ADR-186 升级为「拉取 → 合并 → 上传」）。
 *
 * 用户口径（2026-10-24）：
 * - 任何一端本地保存的阵容都要同步到其他端（不只是分享到阵容广场的）；
 * - 既要增量，也要把「最新修改」带过去（某端改了配置，别端要跟上）；
 * - 各端同步按钮全部移除，只留一个不可点击的「最近同步时间」。
 *
 * 因此本模块承担**双向**自动同步：
 * 1. 拉：GET /teams（服务端镜像）；
 * 2. 合并（团队级 last-write-wins，令牌 = 客户端 `updated_at_ms`，缺失回落服务端 `updated_at`）：
 *    - 云端有、本地无 ⇒ 导入；
 *    - 双方都有且云端自上次同步后变过 ⇒ 本地更新则保留本地（随后上传），否则云端覆盖；
 *    - 云端无、本地有且本地自上次同步后未动过 ⇒ 跟随删除（不记删除上报）；
 * 3. 推：脏记录 + 删除 UID（`POST /teams/incremental`）。
 *
 * 为什么必须先拉后推：只推不拉会把别端刚改的版本当作本地旧值再盖回去（永远不收敛）。
 * 旧实现（只自动推 + 手动「从云端恢复」全量覆盖）二选一都会丢数据。
 *
 * 边界：未登录跳过（脏标记保留）；失败静默保留脏标记，下次触发自然重试；不做定时器。
 */

import {
  fetchCloudTeams,
  incrementalSyncTeams,
  restoreTeamsFromCloud,
  uploadTeamTemplatesBestEffort,
} from '../api/teamSync';
import { TrackEvents } from '../analytics/trackEvents.generated';
import {
  clearSyncEntries,
  loadTeams,
  markTeamDirty,
  persistTeams,
  readDeletedTeamUids,
  readDirtyTeamIds,
  writeLastSyncAt,
} from '../data/teamStore';
import { useAuthStore } from '../stores/authStore';
import { decideMissingRemote, decideTeamMerge } from '../lib/teamMerge';
import { trackEvent } from './eventTracker';

/** 在飞互斥：保存连点/连续删除/聚焦同时触发时合并为一次（后续变更留待下轮）。 */
let inflight = false;

/** 合并/上传算法版本（升级后一次性把既有队伍重推一次，让新增字段（标签/描述/分享关联）上云）。 */
const SYNC_ALGO_KEY = 'loy.teams.sync.algo';
/** 当前算法版本：2 = spec 增加 updated_at_ms + 队伍元数据（ADR-186）。 */
const SYNC_ALGO_VERSION = 2;

/** 上次同步时的本机时钟（毫秒；判「本地自上次同步后是否改过」，本机时钟自洽）。 */
const SYNC_LOCAL_MS_KEY = 'loy.teams.sync.local_ms';
/** 上次同步见过的最大的远端版本令牌（毫秒；判「云端自上次同步后是否变过」）。 */
const SYNC_REMOTE_MS_KEY = 'loy.teams.sync.remote_ms';

function readMs(key: string): number {
  try {
    const v = Number(localStorage.getItem(key) ?? 0);
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

function readAlgoVersion(): number {
  try {
    return Number(localStorage.getItem(SYNC_ALGO_KEY) ?? 0) || 0;
  } catch {
    return 0;
  }
}

function writeAlgoVersion(version: number): void {
  try {
    localStorage.setItem(SYNC_ALGO_KEY, String(version));
  } catch {
    /* 存储不可用：下次再试 */
  }
}

function writeMs(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* 存储不可用：本次比较退化，不影响主流程 */
  }
}

/** 远端版本令牌：客户端修改时间优先，旧客户端缺字段时回落服务端时间。 */
function remoteToken(cloud: { team_build_spec: unknown; updated_at: string }): number {
  const spec = cloud.team_build_spec as { updated_at_ms?: unknown } | null;
  const raw = spec?.updated_at_ms;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  const parsed = Date.parse(cloud.updated_at || '');
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * **自动同步主入口**（各端同语义，ADR-186）。调用方 `void syncTeamsNow()` 即可；
 * 结果只写日志/埋点，不弹 toast（用户口径：同步是后台行为，按钮都撤了）。
 */
export async function syncTeamsNow(trigger: 'boot' | 'focus' | 'local-change' | 'manual' = 'boot'): Promise<void> {
  if (inflight) return;
  if (!useAuthStore.getState().account) return; // 未登录：本地攒着，不碰脏标
  inflight = true;
  try {
    const needAlgoBackfill = readAlgoVersion() < SYNC_ALGO_VERSION;
    const cloud = await fetchCloudTeams();
    const restored = await restoreTeamsFromCloud(cloud);
    const restoredById = new Map(restored.teams.map((t) => [t.id, t]));
    const local = loadTeams();
    const localById = new Map(local.map((t) => [t.id, t]));
    const dirtyIds = readDirtyTeamIds();
    const lastLocal = readMs(SYNC_LOCAL_MS_KEY);
    const lastRemote = readMs(SYNC_REMOTE_MS_KEY);
    let maxRemote = lastRemote;
    let imported = 0;
    let updatedLocal = 0;
    let deletedLocal = 0;
    let next = [...local];

    for (const c of cloud) {
      const token = remoteToken(c);
      if (token > maxRemote) maxRemote = token;
      const l = localById.get(c.team_uid);
      if (!l) {
        const r = restoredById.get(c.team_uid);
        if (!r) continue; // 解析失败/族不兼容：跳过（不猜）
        next.push({ ...r, updatedAt: token || r.updatedAt });
        imported += 1;
        continue;
      }
      // 决策 = 纯函数（`lib/teamMerge`，单测锁定；与 Android `TeamMerge` 同规则）
      const action = decideTeamMerge({
        hasLocal: true,
        remoteToken: token,
        localUpdatedAtSec: Math.floor(l.updatedAt / 1000),
        isDirty: dirtyIds.has(l.id),
        lastSyncLocalMs: lastLocal,
        lastSyncRemoteMs: lastRemote,
      });
      if (action === 'none' || action === 'keep-local') continue;
      const r = restoredById.get(c.team_uid);
      if (!r) continue;
      const idx = next.findIndex((t) => t.id === l.id);
      if (idx < 0) continue;
      next[idx] = { ...r, id: l.id, updatedAt: token || r.updatedAt };
      updatedLocal += 1;
    }

    // 云端删除 → 本地跟随（仅「本地自上次同步后未动过」的队；新改过的保留待上传）
    if (lastLocal > 0) {
      const remoteIds = new Set(cloud.map((c) => c.team_uid));
      next = next.filter((t) => {
        if (remoteIds.has(t.id)) return true;
        const action = decideMissingRemote({
          hasLocal: true,
          localUpdatedAtSec: Math.floor(t.updatedAt / 1000),
          isDirty: dirtyIds.has(t.id),
          lastSyncLocalMs: lastLocal,
        });
        if (action === 'delete-local') {
          deletedLocal += 1;
          return false; // 跟随云端删除：**不**记删除 uid（避免再向云端报一次）
        }
        return true;
      });
    }

    if (imported || updatedLocal || deletedLocal) persistTeams(next);

    // 算法升级一次性回填（**必须在合并之后**）：旧 spec 没有 updated_at_ms / 标签 / 描述 /
    // 分享关联。合并已把较新的云端版本取回本地，此时再统一盖新时间并标脏 ⇒ 上传的
    // 是「合并后的正确内容 + 完整元数据」，不会用本机旧副本压掉别端新改动。
    if (needAlgoBackfill) {
      const mergedTeams = loadTeams().map((tm) => ({ ...tm, updatedAt: Date.now() }));
      if (mergedTeams.length > 0) persistTeams(mergedTeams);
      mergedTeams.forEach((tm) => markTeamDirty(tm.id));
      writeAlgoVersion(SYNC_ALGO_VERSION);
    }

    // 推送：重新读（合并可能改写了本地），脏记录 + 删除 UID
    const dirtyAfter = readDirtyTeamIds();
    const toPush = loadTeams().filter((t) => dirtyAfter.has(t.id));
    const deletes = readDeletedTeamUids();
    let pushed = 0;
    if (toPush.length > 0 || deletes.length > 0) {
      await incrementalSyncTeams(toPush, deletes);
      clearSyncEntries([...dirtyAfter], deletes);
      pushed = toPush.length;
      // A11：本次变更的脏阵容尽力上传模板（保留原手动增量路径的副作用，失败静默）
      if (toPush.length > 0) void uploadTeamTemplatesBestEffort(toPush).catch(() => {});
    }

    const nowIso = new Date().toISOString();
    writeLastSyncAt(nowIso);
    writeMs(SYNC_LOCAL_MS_KEY, Date.now());
    writeMs(SYNC_REMOTE_MS_KEY, maxRemote);

    trackEvent(TrackEvents.TEAM_SYNC_UPLOAD, {
      mode: 'merge',
      team_count: pushed,
      trigger,
      ok: true,
      deleted_count: deletes.length,
    });
    void imported;
    void updatedLocal;
    void deletedLocal;
  } catch {
    trackEvent(TrackEvents.TEAM_SYNC_UPLOAD, {
      mode: 'merge',
      team_count: 0,
      trigger,
      ok: false,
      deleted_count: 0,
    });
    // 静默：脏标记保留，下次保存/删除/聚焦自然重试
  } finally {
    inflight = false;
  }
}

/**
 * 本地队伍变更后的自动同步（保存/删除后 fire-and-forget）。
 *
 * ADR-186 起改为**完整同步**（先拉合并再推）——只推会把别端刚改的版本盖回去。
 */
export async function autoSyncTeamsAfterLocalChange(): Promise<void> {
  await syncTeamsNow('local-change');
}
