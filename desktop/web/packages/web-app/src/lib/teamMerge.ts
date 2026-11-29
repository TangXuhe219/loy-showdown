/**
 * 队伍跨端同步的**纯决策函数**（ADR-186）。
 *
 * 与 Android `TeamMerge.kt` / 桌面同一规则，三端一致（L1-016 收敛不变量）：
 * 版本令牌统一为 epoch 毫秒；水位 = 上次同步时的本机时钟 + 见过的最大远端令牌。
 *
 * 抽成纯函数的原因：合并语义是跨端契约，必须能被单测锁死——旧实现把判断散在 IO 流程里，
 * 一端改一处就漂（Windows 只推不拉、Android 手动全量覆盖，两边都不收敛）。
 */

/** 一队的处理动作（语义与 Android `TeamMerge.Action` 同名同义）。 */
export type TeamMergeAction =
  | 'import'
  | 'take-remote'
  | 'keep-local'
  | 'delete-local'
  | 'push-local'
  | 'none';

export interface DecideMergeInput {
  hasLocal: boolean;
  /** 云端版本令牌（毫秒；0 = 未知）。 */
  remoteToken: number;
  /** 本地最后修改时间（Unix **秒**；0 = 未知）。 */
  localUpdatedAtSec: number;
  isDirty: boolean;
  /** 上次成功同步时的本机时钟（毫秒；0 = 从未同步）。 */
  lastSyncLocalMs: number;
  /** 上次同步见过的最大远端令牌（毫秒；0 = 从未同步）。 */
  lastSyncRemoteMs: number;
}

/** 常规合并决策（本地副本存在与否 + 双方是否变更）。 */
export function decideTeamMerge(input: DecideMergeInput): TeamMergeAction {
  const { hasLocal, remoteToken, localUpdatedAtSec, isDirty, lastSyncLocalMs, lastSyncRemoteMs } = input;
  if (!hasLocal) return 'import';
  const localToken = localUpdatedAtSec * 1000;
  const remoteChanged = lastSyncRemoteMs <= 0 || remoteToken > lastSyncRemoteMs;
  if (!remoteChanged) return 'none'; // 云端没变：本地脏标记由上传阶段处理
  const localChanged = isDirty || (lastSyncLocalMs > 0 && localToken > lastSyncLocalMs);
  // 双方都改过：最新修改胜；只有云端变过：取云端。
  return localChanged && localToken > remoteToken ? 'keep-local' : 'take-remote';
}

export interface DecideMissingInput {
  hasLocal: boolean;
  localUpdatedAtSec: number;
  isDirty: boolean;
  lastSyncLocalMs: number;
}

/** 云端已不存在该队时的决策（删除传播）。从未成功同步过 ⇒ 不判删除（不猜）。 */
export function decideMissingRemote(input: DecideMissingInput): TeamMergeAction {
  const { hasLocal, localUpdatedAtSec, isDirty, lastSyncLocalMs } = input;
  if (!hasLocal) return 'none';
  if (lastSyncLocalMs <= 0) return 'none';
  const untouched = !isDirty && localUpdatedAtSec * 1000 <= lastSyncLocalMs;
  return untouched ? 'delete-local' : 'push-local';
}
