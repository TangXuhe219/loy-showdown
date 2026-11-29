/**
 * Markdown 文本 → Quill Delta JSON（P1-3 文章编辑器富文本升级）。
 *
 * 设计说明：
 * - 详情页渲染走 deltaToHtml（已支持 header/bold/italic/underline/strike/link/
 *   blockquote/code-block/list/image/game embed），编辑器只需产出 Delta ops；
 * - 本模块把轻量 Markdown 子集（标题/加粗/斜体/行内代码/代码块/引用/有序无序列表/
 *   链接/图片/资源引用标记）转换为 Delta，兼顾作者输入成本（Markdown）与服务端契约（Delta JSON）；
 * - 游戏资源引用标记 `【类型:payload(:显示文字)?】`（2026-09-04 新增）：
 *   与 Flutter markdown_content_converter 标记语法同源（精灵/技能/属性/血脉/魔法/特性），
 *   合法语法 → `{insert:{game:{kind, data:{...}}}}`（data 嵌套形态，与 Flutter 产物一致，
 *   渲染端 deltaToHtml 已兼容）；未知类型/缺冒号等非法标记 → 降级为纯文本原样保留（不丢正文）。
 * - 纯函数、无副作用（L2-004 可单测）。
 * - 行内语法统一由 `inlineMarkdown.ts` 提供（与 deltaToHtml 单元格渲染同源，L1-016）。
 */
import { parseGameEmbedMarkup, parseInlineMarkdown } from './inlineMarkdown';

interface DeltaOp {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

/** 行内解析：**加粗** *斜体* `代码` [文本](url) ![alt](img) 【类型:payload】 ~~删除线~~ ++下划线++ */
function parseInline(text: string): DeltaOp[] {
  const ops: DeltaOp[] = [];
  for (const token of parseInlineMarkdown(text)) {
    switch (token.kind) {
      case 'text':
        ops.push({ insert: token.text });
        break;
      case 'bold':
        ops.push({ insert: token.text, attributes: { bold: true } });
        break;
      case 'italic':
        ops.push({ insert: token.text, attributes: { italic: true } });
        break;
      case 'code':
        ops.push({ insert: token.text, attributes: { code: true } });
        break;
      case 'strike':
        // 删除线（BUG-8 round-trip：与 deltaToMarkdown 还原语法对称，对齐 Flutter ~~strike~~）。
        ops.push({ insert: token.text, attributes: { strike: true } });
        break;
      case 'underline':
        // 下划线（对齐 Flutter ++underline++）。
        ops.push({ insert: token.text, attributes: { underline: true } });
        break;
      case 'link':
        ops.push({ insert: token.text, attributes: { link: token.url } });
        break;
      case 'image':
        ops.push({ insert: { image: token.url } });
        break;
      case 'gameMarkup': {
        // 资源引用标记（对齐 Flutter markdown_content_converter）：合法 → game embed；
        // 类型未知等非法 → 原文保留。
        const embed = parseGameEmbedMarkup(token.zhType, token.payload);
        ops.push(embed != null ? { insert: { game: { kind: embed.kind, data: embed.data } } } : { insert: token.raw });
        break;
      }
    }
  }
  return ops;
}

/** 行内解析结果 → 追加该行 op（带行尾换行 op 的块属性）。 */
function pushLine(ops: DeltaOp[], inline: DeltaOp[], blockAttrs: Record<string, unknown>) {
  for (const op of inline) ops.push(op);
  const tail: DeltaOp = { insert: '\n' };
  if (Object.keys(blockAttrs).length > 0) tail.attributes = blockAttrs;
  ops.push(tail);
}

/**
 * Markdown → Delta ops。
 *
 * 支持子集：
 * - `# `~`###### ` 标题（header 1-6）
 * - `> ` 引用（blockquote）
 * - ` ``` ` 围栏代码块（code-block；内部不做行内解析）
 * - `- ` / `* ` 无序列表（list: bullet）；`1. ` 有序列表（list: ordered）
 * - 行内 `**bold**` / `*italic*` / `` `code` `` / `[text](url)` / `![alt](img)` /
 *   `~~strike~~` / `++underline++`（BUG-8 round-trip：与 deltaToMarkdown 还原语法对称）
 */
export function mdToDelta(markdown: string): { ops: DeltaOp[] } {
  const ops: DeltaOp[] = [];
  const lines = markdown.split('\n');
  let i = 0;

  // 围栏代码块状态（遇 ``` 进出）。
  let inCodeBlock = false;
  let codeBlockBuf: string[] = [];

  const flushCodeBlock = () => {
    if (codeBlockBuf.length === 0) return;
    // 对齐 Android 编辑器（ArticleEditorViewModel.markdownToDelta CODE 分支）产物形态：
    // 代码块全文单 op（多行文本保留）→ 行尾换行挂 code-block；渲染端 deltaToHtml
    // 按 `\n` 拆行后聚合回 <pre><code>（旧实现「多行文本 op + 独立行尾标记 op」
    // 与渲染器行分组不兼容，导致代码块退化为普通段落）。
    ops.push({ insert: codeBlockBuf.join('\n') + '\n', attributes: { 'code-block': true } });
    codeBlockBuf = [];
  };

  for (; i < lines.length; i++) {
    const raw = lines[i];

    if (raw.trim().startsWith('```')) {
      if (inCodeBlock) {
        inCodeBlock = false;
        flushCodeBlock();
      } else {
        flushCodeBlock(); // 防御：前一段残留先清
        inCodeBlock = true;
      }
      continue;
    }
    if (inCodeBlock) {
      codeBlockBuf.push(raw);
      continue;
    }

    const trimmed = raw;
    // 标题
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      pushLine(ops, parseInline(heading[2]), { header: heading[1].length });
      continue;
    }
    // 引用
    const quote = /^>\s?(.*)$/.exec(trimmed);
    if (quote) {
      pushLine(ops, parseInline(quote[1]), { blockquote: true });
      continue;
    }
    // 无序列表（- 或 *）
    const ul = /^[-*]\s+(.*)$/.exec(trimmed);
    if (ul) {
      pushLine(ops, parseInline(ul[1]), { list: 'bullet' });
      continue;
    }
    // 有序列表（1. ）
    const ol = /^\d+[.)]\s+(.*)$/.exec(trimmed);
    if (ol) {
      pushLine(ops, parseInline(ol[1]), { list: 'ordered' });
      continue;
    }
    // 表格行（GFM：行首尾 `|` 包裹；分隔行 `|---|` 标 separator，供渲染端推断表头）
    if (/^\s*\|.*\|\s*$/.test(trimmed)) {
      const row = trimmed.trim();
      const cells = row.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const separator = cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c));
      // 单 op「行文本 + \n」挂 table 属性（对齐 Android 编辑器产物形态，渲染端按行聚合 <table>）。
      ops.push({ insert: `${row}\n`, attributes: { table: separator ? 'separator' : 'row' } });
      continue;
    }
    // 普通行
    if (trimmed === '') {
      ops.push({ insert: '\n' });
    } else {
      pushLine(ops, parseInline(trimmed), {});
    }
  }
  if (inCodeBlock) flushCodeBlock(); // 未闭合围栏兜底（内容不丢失）

  return { ops };
}

/** 便捷：Markdown → Delta JSON 字符串（编辑器提交 content_json 用）。 */
export function mdToDeltaJson(markdown: string): string {
  return JSON.stringify(mdToDelta(markdown));
}
