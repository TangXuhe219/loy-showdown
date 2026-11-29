/**
 * 公告弹窗 · 纯逻辑层（ADR-079 起步，ADR-424 语义变更：「所有新公告都弹」）
 *
 * 从 DevProgressPopup.tsx 抽出：Node 类型擦除不支持 JSX，纯函数独立成 .ts
 * 才能进 `node --test` 单测。Android 端 DevProgressLogic 按同构算法实现
 * （哈希/指纹/队列/迁移），两端契约一致。
 *
 * 当前语义（2026-11-28 用户拍板「所有新公告都弹」，取代 ADR-079「仅开发进度标签弹」）：
 * - 弹窗候选 = **全部公告**（不再按「开发进度」标签过滤）；
 * - 已读 = 指纹集合（`<id>:<内容哈希>`，见 [fingerprintOf]），关闭即记已读；
 * - 每次启动取「最新一条未读」弹出（一次会话一条；其余未读下次启动依次消化）；
 * - 管理端编辑公告正文 → 内容哈希变化 → 指纹变化 → 视为未读重弹一次
 *   （ADR-079「运营侧更新 → 用户重新看到」语义保留）；
 * - 存量迁移（见 [migrateSeenFingerprints]）：旧单槽已读记录升级为集合，
 *   迁移当时**除最新一条外**的全部公告记已读（旧单槽指纹一并入集）——
 *   不轰炸存量，且「最新公告要弹窗」立时生效。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）、L2-008（单一职责）
 */
import type { AnnouncementItem } from '../api/announcements';

/** 已读指纹集合容量上限（存储为 JSON 数组，超限淘汰最旧，防存储无界增长）。 */
export const SEEN_CAP = 200;

/**
 * 内容哈希（Java String.hashCode 同款算法，两端跨语言一致）：
 * 管理端编辑正文 → 哈希变化 → 指纹变化 → 已关闭过的用户重弹一次。
 */
export function contentHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return h;
}

/** 公告在弹窗里应展示的正文条目（对齐公告列表页渲染口径）：
 *  条目化公告逐条出条目正文，旧形态（无条目）回退整段 content。 */
export function displayEntriesOf(a: AnnouncementItem): string[] {
  const items = a.items ?? [];
  if (items.length > 0) return items.map((i) => i.content);
  return [a.content];
}

/** 关闭指纹 `<公告id>:<内容哈希>`（与 Android fingerprintOf 同构；拼接序两端一致）。 */
export function fingerprintOf(a: AnnouncementItem): string {
  return `${a.id}:${contentHash(a.title + '\n' + a.content + '\n' + (a.items ?? []).map((i) => i.content).join('\n'))}`;
}

/** 命中公告列表取最新（created_at 降序，解析失败兜底 0；与 Android createdAtMillis 同口径）。
 *  首项作基线：全部日期非法时保持服务端序首项（对齐 Kotlin maxByOrNull 取首语义）。 */
export function pickLatest(hits: AnnouncementItem[]): AnnouncementItem | undefined {
  if (hits.length === 0) return undefined;
  return hits.slice(1).reduce(
    (a, b) => ((Date.parse(b.created_at) || 0) > (Date.parse(a.created_at) || 0) ? b : a),
    hits[0],
  );
}

/** 未读 = 指纹不在已读集合；取其中最新一条 = 本次启动的弹窗目标。
 *  全部已读 / 列表为空 → undefined（不弹）。 */
export function pickLatestUnseen(
  list: AnnouncementItem[],
  seen: ReadonlySet<string>,
): AnnouncementItem | undefined {
  return pickLatest(list.filter((a) => !seen.has(fingerprintOf(a))));
}

/** 存量迁移种子（ADR-424）：把迁移当时的**除最新一条外**全部公告记为已读；
 *  旧单槽已读指纹（若有）一并入集——防「最新一条恰好是旧单槽已关过的」被重弹。
 *  返回值可直接落存储；幂等（重复调用结果一致）。 */
export function migrateSeenFingerprints(
  list: AnnouncementItem[],
  legacyDismissed?: string | null,
): string[] {
  const latest = pickLatest(list);
  const seen = list
    .filter((a) => fingerprintOf(a) !== (latest ? fingerprintOf(latest) : ''))
    .map(fingerprintOf);
  if (legacyDismissed && !seen.includes(legacyDismissed)) seen.push(legacyDismissed);
  return seen;
}

/** 追加一条已读指纹（已在集合则去重保留单份；超 [SEEN_CAP] 淘汰最旧）。 */
export function withSeen(seen: readonly string[], fingerprint: string): string[] {
  const next = seen.filter((x) => x !== fingerprint);
  next.push(fingerprint);
  return next.length > SEEN_CAP ? next.slice(next.length - SEEN_CAP) : next;
}
