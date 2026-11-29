/**
 * 统一日期时间格式化（2026-10-27 用户拍板口径）。
 *
 * 所有页面的时间展示一律走这里，输出 `YYYY年MM月DD日 HH:mm`（24 小时制、浏览器本地时区）。
 *
 * 收敛原因（此前各页各写一套）：
 * - `new Date(iso).toLocaleDateString('zh-CN')` → `2026/10/27`（丢时刻）；
 * - `toLocaleString('zh-CN', { hour12: false })` → `2026/10/27 19:37:36`；
 * - `iso.slice(0, 19).replace('T', ' ')` → `2026-10-27T11:37:36` 的 UTC 原文（少 8 小时）；
 * - 相对时间回退 `MM-DD` → `10-27`（跨年无法辨识）。
 * 现在只保留本文件一处实现，页面禁止再自行 slice / toLocale*（见 docs/corrections/corrections_ui.md）。
 *
 * 例外（有意保留）：即时通讯形态的时间（聊天会话列表「刚刚/昨天/HH:mm」、聊天气泡 HH:mm）
 * 走 `stores/messageShared.ts` 的 `formatConversationTime` / `formatMessageTime`，不套本格式。
 */

const pad = (n: number): string => String(n).padStart(2, '0')

/** 无时区后缀的日期时间文本（服务端 SQLite `CURRENT_TIMESTAMP` 形态）按 UTC 解释。 */
const NAIVE_DATETIME = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?(\.\d+)?$/

/**
 * 解析后端时间值为 Date。
 *
 * 支持：RFC3339 文本（带 `Z` / `+08:00` 偏移）、Unix 秒 / 毫秒、Date。
 * - 数字：绝对值 < 1e11 视为 Unix 秒（当前毫秒级时间戳约 1.7e12，秒级约 1.7e9）。
 * - 无时区文本：按 UTC 解析（服务端统一以 `chrono::Utc::now()` 写库，SQLite 默认值亦为 UTC）。
 */
export function parseDateTime(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    const ms = Math.abs(value) < 1e11 ? value * 1000 : value
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? null : d
  }

  const text = value.trim()
  if (!text) return null
  if (/^-?\d{9,14}$/.test(text)) return parseDateTime(Number(text))
  const normalized = NAIVE_DATETIME.test(text) ? `${text.replace(' ', 'T')}Z` : text
  const d = new Date(normalized)
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * 时间展示：`YYYY年MM月DD日 HH:mm`。
 *
 * - 空值 → `placeholder`（默认 `-`）；
 * - 无法解析 → 原样返回原始文本（保留现场，避免把异常值吞成占位符）。
 */
export function formatDateTime(
  value: string | number | Date | null | undefined,
  placeholder = '-',
): string {
  if (value === null || value === undefined || value === '') return placeholder
  const d = parseDateTime(value)
  if (!d) return typeof value === 'string' ? value : placeholder
  return `${d.getFullYear()}年${pad(d.getMonth() + 1)}月${pad(d.getDate())}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 日期展示：`YYYY年MM月DD日`（只有日期语义时用，例如赛季起止日）。 */
export function formatDate(
  value: string | number | Date | null | undefined,
  placeholder = '-',
): string {
  if (value === null || value === undefined || value === '') return placeholder
  const d = parseDateTime(value)
  if (!d) return typeof value === 'string' ? value : placeholder
  return `${d.getFullYear()}年${pad(d.getMonth() + 1)}月${pad(d.getDate())}日`
}
