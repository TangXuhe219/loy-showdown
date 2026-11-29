/**
 * 更新公告文本 → 结构化块（2026-11-20 用户口径：发现新版本要「按钮 → 公告卡片」）。
 *
 * 为什么自己解析而不引 markdown 库：
 * - notes 是我们自己写的固定形态（`#`/`##`/`###` 标题、`- ` 子弹、空行、少量 `**粗体**`/`` `代码` ``），
 *   不需要通用 markdown（表格/图片/HTML 一律不该出现在更新说明里）；
 * - 桌面端不额外背一个 markdown 依赖；纯函数可单测、可预测（L1-003/L2-004）。
 *
 * 口径：
 * - CRLF 归一；连续空行折叠成一个 `spacer`；
 * - 行内 `**x**` / `__x__` / `` `x` `` 去掉标记保留文字；`[文字](链接)` 只留文字（卡片不放外链）；
 * - 不识别的行原样作正文（不吞内容）。
 */

export type ReleaseNoteBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'bullet'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'spacer' };

const HEADING_RE = /^(#{1,3})\s+(.*)$/;
const BULLET_RE = /^[-*]\s+(.*)$/;

/** 去掉行内 markdown 标记（只处理更新说明里会出现的几种）。 */
export function stripInlineMarkdown(line: string): string {
  return line
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

/** 更新说明 → 渲染块序列（空输入 ⇒ 空数组，卡片自行显示「未提供说明」）。 */
export function parseReleaseNotes(raw: string | null | undefined): ReleaseNoteBlock[] {
  const text = (raw ?? '').replace(/\r\n?/g, '\n');
  const out: ReleaseNoteBlock[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (out.length > 0 && out[out.length - 1].kind !== 'spacer') {
        out.push({ kind: 'spacer' });
      }
      continue;
    }
    const heading = trimmed.match(HEADING_RE);
    if (heading) {
      const level = heading[1].length as 1 | 2 | 3;
      const content = stripInlineMarkdown(heading[2]);
      if (content) out.push({ kind: 'heading', level, text: content });
      continue;
    }
    const bullet = trimmed.match(BULLET_RE);
    if (bullet) {
      const content = stripInlineMarkdown(bullet[1]);
      if (content) out.push({ kind: 'bullet', text: content });
      continue;
    }
    out.push({ kind: 'text', text: stripInlineMarkdown(trimmed) });
  }
  // 结尾的空行没有意义
  while (out.length > 0 && out[out.length - 1].kind === 'spacer') out.pop();
  return out;
}
