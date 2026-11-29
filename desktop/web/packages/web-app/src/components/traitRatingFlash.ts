/**
 * 连续评价（快速评价 · anki 式刷卡）队列纯函数
 *
 * 队列语义（2026-11-05 用户拍板，取代 2026-10-13「未评价段保持传入顺序」口径）：
 * - 两段队列：① 没评价过的（my_tier == null）优先；② 我的票比公告旧的已评价
 *   特性（needs_recheck，按 changed_at 降序 = 最新变动的先复评）；
 * - ① 段内部出卡优先级（"先推新的、先推评价少的"）：
 *   a. 爆料期特性置顶（is_spoiler，尚未上线的新赛季特性最缺票）；
 *   b. 公告变动日 changed_at 降序（最近新增 / 改动的特性先出，无公告的垫底）；
 *   c. 评价人数 total_votes 升序（票少的长尾特性先出，避免热门恒热、冷门恒冷）；
 *   d. 特性名兜底（保证顺序稳定、可测、不随接口返回顺序漂移）。
 * - 无跳过动作（弹窗只有五档评价 + 右上角关闭）；
 * - 完成判定 = 两段队列全部处理完（index 越过队尾），服务端复核后才发
 *   一生一次的 1000 洛奕币完成奖励。
 * ✅ 符合 L1-003（纯逻辑）、L2-004（可脱离平台单测）、F12（无状态 reducer）
 */
import type { TraitRatingRow } from '../api/traitQuiz';

/** 刷卡队列：names = 两段拼接后的出卡顺序；fresh/recheck = 两段各自的张数（进度计数用）。 */
export interface FlashQueue {
  names: string[];
  fresh: number;
  recheck: number;
}

/** 未评价段的出卡优先级：爆料 → 最近变动 → 票少 → 名字（全部为稳定键，可测）。 */
function compareFresh(a: TraitRatingRow, b: TraitRatingRow): number {
  if (!!a.is_spoiler !== !!b.is_spoiler) return a.is_spoiler ? -1 : 1;
  const changed = (b.changed_at ?? '').localeCompare(a.changed_at ?? '');
  if (changed !== 0) return changed;
  const votes = (a.total_votes ?? 0) - (b.total_votes ?? 0);
  if (votes !== 0) return votes;
  return a.trait_name.localeCompare(b.trait_name);
}

/** 构建队列：未评价段（按出卡优先级）+ 待复评段（changed_at 降序）。 */
export function buildFlashQueue(rows: TraitRatingRow[]): FlashQueue {
  const fresh = rows
    .filter((r) => r.my_tier == null)
    .sort(compareFresh)
    .map((r) => r.trait_name);
  const recheck = rows
    .filter((r) => r.needs_recheck)
    .sort((a, b) => (b.changed_at ?? '').localeCompare(a.changed_at ?? ''))
    .map((r) => r.trait_name);
  return { names: [...fresh, ...recheck], fresh: fresh.length, recheck: recheck.length };
}

/** 完成判定：队列为空或 index 越过队尾（两段皆处理完）。 */
export function flashDone(index: number, queue: string[]): boolean {
  return queue.length === 0 || index >= queue.length;
}
