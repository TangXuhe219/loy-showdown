/**
 * 面向用户的时间格式化（默认北京时间 UTC+8）
 *
 * 用户口径（2026-12-25）：所有未特殊声明的展示时间统一为北京时间；不要把日志/UTC 直接展示给用户。
 * 使用 Intl `Asia/Shanghai` 显式换算，避免宿主时区差异。
 */
export function formatBeijingDateTime(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}
