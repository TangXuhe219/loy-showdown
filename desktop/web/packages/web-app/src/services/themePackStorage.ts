/**
 * 用户主题包本地存储（ADR-274 §5.3）—— Web / Windows 共用。
 *
 * 存储形态：`localStorage['loy.theme.packs.v1']` = `ThemePack[]` 的 JSON 文本。
 *
 * 为什么不用 IndexedDB（偏离 §5.3 的登记项 A12）：
 *  - 单包上限 64KB、最多 20 包 ⇒ 理论上限 ~1.3MB，localStorage 5MB 容量够用；
 *  - 首帧 boot 需要**同步**读取当前选择，localStorage 同步 API 正好；
 *  - 少一层异步事务与版本迁移代码，出错面更小。后续若支持预览图/大资源再迁 IndexedDB。
 *
 * 读取即校验：坏数据/越权 id/超大包在加载时丢弃并计数（不抛错、不阻塞启动）。
 *
 * ✅ 符合 L1-013（不直连文件系统；localStorage 属 UI 偏好存储）、L2-016（service 封装，页面不直调）
 */
import {
  importThemePack,
  isUserPack,
  MAX_PACK_BYTES,
  MAX_USER_PACKS,
  packByteSize,
  serializeThemePack,
  type ThemePack,
} from '@loyshowdown/shared-ui';
import { safeStorage } from '../utils/safeStorage';

const KEY = 'loy.theme.packs.v1';

export interface LoadUserPacksResult {
  packs: ThemePack[];
  /** 被丢弃的条目（id 或 '?'）+ 原因，便于设置页排障展示 */
  dropped: Array<{ id: string; reason: string }>;
}

export function loadUserPacks(): LoadUserPacksResult {
  const raw = safeStorage.getItem(KEY);
  if (!raw) return { packs: [], dropped: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { packs: [], dropped: [{ id: '?', reason: '存储内容不是合法 JSON' }] };
  }
  if (!Array.isArray(parsed)) return { packs: [], dropped: [{ id: '?', reason: '存储内容不是数组' }] };

  const packs: ThemePack[] = [];
  const dropped: Array<{ id: string; reason: string }> = [];
  for (const item of parsed) {
    const id = item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'
      ? (item as { id: string }).id
      : '?';
    // 复用导入管线：与「从文件导入」同一套校验，避免两套口径
    const result = importThemePack(serializeThemePack(item as ThemePack));
    if (!result.pack) {
      dropped.push({ id, reason: result.diagnostics.errors[0] ?? '校验失败' });
      continue;
    }
    packs.push(result.pack);
  }
  return { packs: packs.slice(0, MAX_USER_PACKS), dropped };
}

function persist(packs: ThemePack[]): boolean {
  const payload = JSON.stringify(packs);
  safeStorage.setItem(KEY, payload);
  // 回读校验：隐私模式/配额满时写入会静默失败，必须区分「写成功」与「没写进去」
  return safeStorage.getItem(KEY) === payload;
}

/**
 * 写入/覆盖一个用户包。
 *
 * 冲突策略（§5.4）：同 id 直接覆盖（调用方需先征得用户同意——UI 层负责确认）；
 * 数量上限 20，超出返回错误而不是静默丢弃。
 */
export function upsertUserPack(pack: ThemePack): { ok: boolean; errors: string[] } {
  if (!isUserPack(pack)) return { ok: false, errors: ['只能保存 user.* 命名空间的主题'] };
  if (packByteSize(pack) > MAX_PACK_BYTES) return { ok: false, errors: ['主题包超过 64KB'] };

  const { packs } = loadUserPacks();
  const index = packs.findIndex((p) => p.id === pack.id);
  if (index >= 0) packs[index] = pack;
  else if (packs.length >= MAX_USER_PACKS) {
    return { ok: false, errors: [`用户主题最多 ${MAX_USER_PACKS} 个，请先删除不用的`] };
  } else packs.push(pack);

  return persist(packs) ? { ok: true, errors: [] } : { ok: false, errors: ['本地存储写入失败（容量或隐私模式限制）'] };
}

export function removeUserPack(id: string): void {
  const { packs } = loadUserPacks();
  persist(packs.filter((p) => p.id !== id));
}

export function getUserPack(id: string): ThemePack | null {
  return loadUserPacks().packs.find((p) => p.id === id) ?? null;
}
