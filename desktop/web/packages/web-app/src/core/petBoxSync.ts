/**
 * 精灵盒子云端自动同步（ADR-295 §二·十四；对齐阵容/配置自动同步的机制精神：
 * 在飞互斥 + 水位 + 静默后台）。
 *
 * 与阵容同步的差异（数据形态决定，非口径分叉）：
 * - 单文档（每游戏角色一份）而非集合 ⇒ 水位 = **上次成功上传的 content_hash**，无合并逻辑；
 * - 服务端 `UNIQUE(account, game_uid, content_hash) DO NOTHING` ⇒ 重传天然幂等，重试无害；
 * - **只自动上传 `complete` 快照**——partial 是采集过程的中间态（翻页中），自动传会产生
 *   抖动版本；手动按钮保留为强制手段。
 *
 * ✅ 符合 L1-013（IO 收敛）、L1-019（失败如实呈现，不静默吞）
 */
import type { PetBoxSnapshot } from '../api/petBox';

const HASH_KEY_PREFIX = 'loy.petbox.sync.uploaded_hash.';
const TIME_KEY_PREFIX = 'loy.petbox.sync.at.';
/** 上次自动同步失败标记（下次内容变化或手动刷新时重试）。 */
const FAILED_KEY_PREFIX = 'loy.petbox.sync.failed.';

export type PetBoxSyncDecision =
  | 'upload'
  | 'unchanged'
  | 'partial'
  | 'no-uid'
  | 'no-account';

/** 纯决策（可单测）：这份快照此刻是否应该自动上传。 */
export function decideAutoUpload(
  snapshot: PetBoxSnapshot,
  account: { id: string } | null,
  lastUploadedHash: string | null,
): PetBoxSyncDecision {
  if (!account) return 'no-account';
  if (!snapshot.game.uid) return 'no-uid';
  if (snapshot.completeness.status !== 'complete') return 'partial';
  if (snapshot.content_hash === lastUploadedHash) return 'unchanged';
  return 'upload';
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 存储不可用：不影响主流程 */
  }
}

/** 在飞互斥（页面加载 / 10s 轮询 / 手动上传同时触发时合并为一次）。 */
let inflight = false;

export interface AutoUploadResult {
  decision: PetBoxSyncDecision;
  /** 上传成功/失败时为当前时间；其余 undefined。 */
  at?: string;
  error?: unknown;
}

/**
 * 自动上传（静默）：complete ∧ hash 变化 ∧ 已登录 ⇒ PUT；成功推进水位并清失败标记，
 * 失败写失败标记（UI 显示「同步失败，下次刷新重试」），其余决策静默返回。
 */
export async function autoUploadPetBox(
  snapshot: PetBoxSnapshot,
  account: { id: string } | null,
  upload: (doc: PetBoxSnapshot) => Promise<void>,
): Promise<AutoUploadResult> {
  const uidKey = snapshot.game.uid ?? 'unknown';
  const lastHash = read(HASH_KEY_PREFIX + uidKey);
  const decision = decideAutoUpload(snapshot, account, lastHash);
  if (decision !== 'upload') {
    return { decision };
  }
  if (inflight) return { decision: 'unchanged' };
  inflight = true;
  try {
    await upload(snapshot);
    const now = new Date().toISOString();
    write(HASH_KEY_PREFIX + uidKey, snapshot.content_hash);
    write(TIME_KEY_PREFIX + uidKey, now);
    write(FAILED_KEY_PREFIX + uidKey, '');
    return { decision: 'upload', at: now };
  } catch (error) {
    write(FAILED_KEY_PREFIX + uidKey, '1');
    return { decision: 'upload', error };
  } finally {
    inflight = false;
  }
}

/** 最近一次成功自动同步时刻（ISO）；无则 null。 */
export function lastAutoSyncAt(gameUid: string | null): string | null {
  if (!gameUid) return null;
  return read(TIME_KEY_PREFIX + gameUid);
}

/** 上次自动同步是否失败（UI 提示「下次刷新重试」用）。 */
export function lastAutoSyncFailed(gameUid: string | null): boolean {
  if (!gameUid) return false;
  return read(FAILED_KEY_PREFIX + gameUid) === '1';
}

/** 手动上传成功后也推进水位（否则自动同步会再传一遍同内容；服务端虽幂等，但别浪费请求）。 */
export function markUploaded(snapshot: PetBoxSnapshot): void {
  const uidKey = snapshot.game.uid ?? 'unknown';
  write(HASH_KEY_PREFIX + uidKey, snapshot.content_hash);
  write(TIME_KEY_PREFIX + uidKey, new Date().toISOString());
  write(FAILED_KEY_PREFIX + uidKey, '');
}
