/**
 * Quill Delta content_json → Markdown 文本（2026-09-04 新增：Web 文章编辑器「编辑模式」回填）。
 *
 * 背景：Android 端编辑回填用 deltaToMarkdown（仅还原块级结构，行内格式不还原 [TODO]）；
 * Web 端为避免「回填后格式丢失、保存一次就永久降级」，在此还原块级结构 + 行内格式子集
 * （与 mdToDelta 支持语法对称，保证 md → delta → md round-trip 不丢格式）。
 *
 * 实际实现效果：
 * - 兼容 `{"ops":[...]}` / `[...]` / JSON 字符串；content_json 为非 JSON 纯文本时原样返回。
 * - 先按 `\n` 把 op 流聚成逻辑行（行内片段跨行拼接），兼容两种 Delta 产物：
 *   ① Web 编辑器：文本/加粗等行内 op 碎片化 + 独立 `\n` op 挂块属性；
 *   ② Android/服务端：单 op 内含「文本 + \n」+ 块属性。
 * - 块级还原：header(1-6) `#`~`###### `、有序 `1. ` / 无序 `- ` 列表、引用 `> `、
 *   代码块 ``` 围栏（整块包裹，内部原样）、分隔线 `---`、表格行原样保留
 *   （Web 编辑器暂不支持表格语法 [TODO]：再次保存时表格行会按普通文本走，不丢文字）。
 * - 行内还原：bold `**x**`、italic `*x*`、code `` `x` ``、link `[x](url)`、图片 `![](url)`；
 *   game embed（精灵/技能/属性/血脉/魔法/特性，2026-09-04 新增）→ `【类型:...】` 标记
 *   （与 Flutter embedToMarkdown / mdToDelta 语法同源，保证 round-trip 不丢引用）；
 *   strike `~~x~~` / underline `++x++`（BUG-8 修复，2026-09-05：此前回填丢格式、保存一次即
 *   永久降级，现对齐 Flutter markdown_content_converter 的标记语法，mdToDelta 对称解析）；
 *   color/background 无对应 Markdown 语法 → 仅保留文本。
 * - game embed 数据兼容扁平 `{game:{kind,n,...}}` 与 data 嵌套 `{game:{kind,data:{n,...}}}`
 *   （Flutter / Web mdToDelta 产物为 data 嵌套形态，同 deltaToHtml.parseGameEmbed 语义）。
 *
 * ✅ 符合 L1-003（纯函数）、L2-004（可单测）；与 mdToDelta 组成可逆子集
 */

interface DeltaOp {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

/** 行内片段（聚合后属于同一逻辑行）。 */
interface Segment {
  text: string;
  attrs?: Record<string, unknown>;
}

/** 兼容三种入参：{ops:[...]} 对象 / ops 数组 / JSON 字符串 / 纯文本 */
function toOps(contentJson: unknown): { ops: DeltaOp[]; plain: string | null } {
  let decoded: unknown = contentJson;
  if (typeof contentJson === 'string') {
    const trimmed = contentJson.trim();
    // 非 JSON 字符串字面量（历史纯文本文章）→ 原样返回。
    if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) {
      return { ops: [], plain: contentJson };
    }
    try {
      decoded = JSON.parse(contentJson);
    } catch {
      return { ops: [], plain: contentJson };
    }
  }
  if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
    const arr = (decoded as Record<string, unknown>)['ops'];
    if (Array.isArray(arr)) return { ops: arr.filter((e) => e && typeof e === 'object') as DeltaOp[], plain: null };
    return { ops: [], plain: null };
  }
  if (Array.isArray(decoded)) return { ops: decoded.filter((e) => e && typeof e === 'object') as DeltaOp[], plain: null };
  return { ops: [], plain: null };
}

/** kind → 中文类型名（与 Flutter GameEmbedKind.chineseLabel / mdToDelta GAME_EMBED_KIND_ZH 对应）。 */
const GAME_EMBED_KIND_ZH: Record<string, string> = {
  pet: '精灵',
  skill: '技能',
  type: '属性',
  bloodline: '血脉',
  magic: '魔法',
  trait: '特性',
};

/** 从 `{game:{...}}` 读取 embed 字段（兼容扁平与 data 嵌套两种形态，同 deltaToHtml.parseGameEmbed）。 */
function readGameEmbed(game: Record<string, unknown>): { kind: string; data: Record<string, string> } | null {
  const data = typeof game['data'] === 'object' && game['data'] != null && !Array.isArray(game['data'])
    ? (game['data'] as Record<string, unknown>)
    : {};
  const get = (k: string): string => {
    const direct = game[k];
    if (typeof direct === 'string') return direct;
    const nested = data[k];
    return typeof nested === 'string' ? nested : '';
  };
  const kind = get('kind');
  if (kind === '') return null;
  return {
    kind,
    data: {
      n: get('n'),
      f: get('f'),
      ft: get('ft'),
      uid: get('uid'),
      e: get('e'),
      t: get('t'),
      d: get('d'),
    },
  };
}

/** game embed → 标记文本 `【类型:...】`（对齐 Flutter embedToMarkdown，round-trip 用）。 */
function gameEmbedToMarkdownText(kind: string, data: Record<string, string>): string | null {
  const zh = GAME_EMBED_KIND_ZH[kind];
  if (zh == null) return null;
  const display = data['d'] !== '' ? `:${data['d']}` : '';
  let namePart: string;
  switch (kind) {
    case 'pet':
      namePart = data['n'];
      if (data['f'] !== '') namePart += `|${data['f']}`;
      if (data['ft'] !== '' && data['ft'] !== 'default') namePart += `|${data['ft']}`;
      break;
    case 'type':
      namePart = data['e'];
      break;
    case 'bloodline':
      namePart = data['t'] === 'type' ? `type|${data['e']}` : 'leader';
      break;
    default:
      namePart = data['n'];
  }
  return `【${zh}:${namePart}${display}】`;
}

/**
 * 行内格式还原（与 mdToDelta 支持语法对称；无语法者仅留文本）。
 * strike/underline 包裹顺序对齐 Flutter attrsToMarkdown（先 ~~ 后 ++，解析端按前缀区分）。
 */
function toInlineMarkdown(text: string, attrs: Record<string, unknown> | undefined): string {
  let out = text;
  if (attrs?.['code'] === true) out = `\`${out}\``;
  if (attrs?.['bold'] === true) out = `**${out}**`;
  if (attrs?.['italic'] === true) out = `*${out}*`;
  if (attrs?.['strike'] === true) out = `~~${out}~~`;
  if (attrs?.['underline'] === true) out = `++${out}++`;
  if (typeof attrs?.['link'] === 'string' && attrs['link'] !== '') {
    // 裸 URL autolink（2026-11-21）：链接文本 == 链接本身时还原为裸 URL（保持用户粘贴原文形态，
    // round-trip 无损；显式 [文本](url) 不受影响）。
    out = out === attrs['link'] ? out : `[${out}](${attrs['link']})`;
  }
  return out;
}

/** 取块级前缀（header/list/blockquote；代码块/表格/分隔线在 op 级单独处理）。 */
function blockPrefix(attrs: Record<string, unknown> | undefined): string {
  const a = attrs ?? {};
  const header = a['header'];
  const h = typeof header === 'number' ? header : header != null ? Number.parseInt(String(header), 10) : 0;
  if (h >= 1 && h <= 6) return '#'.repeat(h) + ' ';
  if (a['list'] === 'bullet') return '- ';
  if (a['list'] === 'ordered') return '1. ';
  if (a['blockquote'] === true) return '> ';
  return '';
}

/**
 * Delta → Markdown。
 *
 * 聚行语义（与 deltaToHtml.toLines 同源）：string insert 按 `\n` 切分，非空片段累积为
 * 当前行的行内片段，每个 `\n` 处用「当前 op 的块属性」结束一行；代码块/表格/分隔线
 * 因块属性挂在整段 op 上，在 op 级直接输出。
 */
export function deltaToMarkdown(contentJson: unknown): string {
  const { ops, plain } = toOps(contentJson);
  if (plain != null) return plain;

  const out: string[] = [];
  let segments: Segment[] = [];

  /** 结束当前逻辑行：拼接行内片段 + 块前缀；空行输出空串（段落间隔）。 */
  const flushLine = (blockAttrs?: Record<string, unknown>) => {
    if (segments.length === 0) {
      out.push('');
      return;
    }
    const inner = segments.map((s) => toInlineMarkdown(s.text, s.attrs)).join('');
    out.push(blockPrefix(blockAttrs) + inner);
    segments = [];
  };

  for (const op of ops) {
    const insert = op.insert;
    const attrs = op.attributes;

    // 图片 / game embed → 行内 markdown 片段（game 还原为资源引用标记，round-trip 不丢）。
    if (insert && typeof insert === 'object') {
      const obj = insert as Record<string, unknown>;
      const game = obj['game'];
      if (game && typeof game === 'object') {
        const embed = readGameEmbed(game as Record<string, unknown>);
        const md = embed != null ? gameEmbedToMarkdownText(embed.kind, embed.data) : null;
        if (md != null) segments.push({ text: md });
        continue;
      }
      const url = obj['image'];
      if (typeof url === 'string' && url !== '') {
        segments.push({ text: `![](${url})` });
      }
      continue;
    }
    if (typeof insert !== 'string') continue;

    // 代码块：整块围栏包裹（内部换行原样，去掉首尾换行）。
    if (attrs?.['code-block'] === true) {
      flushLine();
      out.push('```\n' + insert.replace(/^\n+|\n+$/g, '') + '\n```');
      continue;
    }
    // 表格行：数据行/分隔行均原样输出（保留表格 markdown 语法）。
    if (typeof attrs?.['table'] === 'string') {
      for (const line of insert.split('\n')) {
        if (line.trim() !== '') out.push(line.trim());
      }
      continue;
    }
    // 分隔线。
    if (attrs?.['divider'] === true) {
      flushLine();
      out.push('---');
      continue;
    }

    // 常规文本：按 \n 聚行。
    const parts = insert.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] !== '') segments.push({ text: parts[i], attrs });
      if (i < parts.length - 1) flushLine(attrs);
    }
  }
  flushLine();

  // 合并 3+ 换行为段落间隔，去掉首尾空行。
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
}
