/**
 * 悬浮助手「局末补充反馈」纯函数（2026-12-24 反馈引导批）。
 *
 * 无 import、无 IO——标签规范化与消息正文拼装的单点（服务端 `normalize_feedback_tags`
 * 与 Android `OverlayFeedbackNote.kt` 同语义；契约见 docs/contracts/assistant_feedback_tags_v1.md）。
 * 服务端 normalize 是最终防线：客户端收敛只为少发脏数据，不做词表校验（对齐阵容广场自由标签）。
 */

/** 预设标签词表（与 admin_web FeedbackView、Android OverlayFeedbackNote 同口径）。 */
export const FEEDBACK_PRESET_TAGS = ['识别错了', '推荐不对', '数据不对', '其他'] as const;

/** 单条反馈标签数上限（与服务端 FEEDBACK_TAG_MAX_COUNT 一致）。 */
export const FEEDBACK_TAG_MAX_COUNT = 8;
/** 单个标签长度上限（chars 计；客户端交互上限 12，此为服务端同款硬兜底）。 */
export const FEEDBACK_TAG_MAX_CHARS = 24;
/** 描述文字上限（客户端上限；服务端消息正文上限 4000 更宽）。 */
export const FEEDBACK_NOTE_MAX_CHARS = 1000;

/**
 * 标签规范化：trim → 丢空 → 规范化形（trim + ASCII 小写）去重保留首见 →
 * 单条截断到 [FEEDBACK_TAG_MAX_CHARS] → 总数截断到 [FEEDBACK_TAG_MAX_COUNT]。
 * 非 string 元素静默丢弃（浮窗回传载荷可能被手改）。
 */
export function normalizeFeedbackTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const truncated = Array.from(trimmed).slice(0, FEEDBACK_TAG_MAX_CHARS).join('');
    const key = truncated.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(truncated);
    if (out.length >= FEEDBACK_TAG_MAX_COUNT) break;
  }
  return out;
}

/**
 * 反馈会话消息正文：`标签: a / b` + 空行 + 描述（无标签则只有描述）。
 * 管理端线程气泡直接可读；服务端侧结构化字段另有 `tags` 参数，正文仅供人读。
 */
export function buildFeedbackNoteContent(tags: string[], note: string): string {
  const tagLine = tags.length > 0 ? `标签: ${tags.join(' / ')}` : '';
  return [tagLine, note].filter(Boolean).join('\n\n');
}
