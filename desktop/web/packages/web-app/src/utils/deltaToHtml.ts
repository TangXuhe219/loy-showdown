/**
 * 游戏资源引用数据契约（单一真相源：gameEmbed.ts，仅供类型）。
 * 仅用 `import type` —— Node ESM（node --test）需显式扩展名解析相对导入，
 * 而源码走 Vite/bundler 用无扩展名；type-only 在运行时被擦除，Node 无需解析。
 * 运行时要用的 parseGameEmbed / gameEmbedDisplayText 为纯函数，内联本文件
 * （与 mdToDelta.ts / deltaToMarkdown.ts 同为自包含模块），避免 Node 无法解析扩展名。
 * gameEmbed.ts 仍作为浏览器渲染层（articleGameEmbed.ts）的反解析权威实现。
 */
import type { GameEmbedData } from './gameEmbed';
import { parseInlineMarkdown } from './inlineMarkdown';

/**
 * 文章正文 content_json → 安全 HTML 序列化（2026-09-04 重写：对齐 Android ArticleContentRenderer.parseBlocks）
 *
 * 输入为服务端存储的富文本 JSON（Quill Delta 风格 {"ops":[...]}），
 * 输出为经过 XSS 防护的 HTML 片段（不含 <html>/<body> 外壳），
 * 供文章详情页直接注入 <article> 容器。
 *
 * 实现效果（对齐 Android / Flutter 参考端行分组语义，2026-09-04）：
 * - 行分组按 `\n` 切分（非「按 op 成行」）：兼容三种数据源产物——
 *   ① Web 编辑器（文本 op 与行尾 `\n` op 分离）；② Android 编辑器（单 op 内
 *   文本 + 行尾换行 + 块属性，如段落/标题/引用）；③ 单 op 内含多行的代码块。
 *   修复旧实现把「多行同 op」压成 `<br>` 一坨、段落/标题/引用粘连的问题。
 * - 代码块（code-block）连续行聚合为单个 <pre><code>（保留内部换行）。
 * - 列表（bullet/ordered）连续行聚合为 <ul>/<ol>（对齐旧实现 + Android）。
 * - 表格（table row/separator）连续行聚合为 <table>，分隔行推断表头
 *   （分隔行不渲染；单元格按 `|` 切分，去行首尾边界符，中间空 cell 保留；
 *   单元格行内格式由 `inlineMarkdown.ts` 同源还原；表格外层包横向滚动容器，
 *   窄屏不挤压列宽——2026-10-26 修复）。
 * - 分隔线（divider）→ <hr>；图片（insert 为 {"image": url}）→ <img>。
 * - 游戏资源引用（insert 为 {"game": {...}}，精灵/技能/属性/血脉/魔法/特性）→
 *   **行内**片段（2026-11-28：不再截断当前行独立成行，对齐 Android parseBlocks 行内
 *   追加语义），<span class="article-game-embed" data-*>= 占位节点，由渲染层水合为
 *   可交互「图标 + 名称」行内链接（对齐 Flutter GameEmbedWidget，2026-09-04 补齐）。
 * - 行内格式：code/strike/underline/italic/bold + 安全 color/background +
 *   http/https 链接白名单；行内 span 独立包裹（属性变化跨 span 各自生效）。
 *
 * 设计原则（与服务端同源）：
 * - 纯函数、无副作用
 * - 严格 HTML 转义：所有文本节点经 escapeHtml 处理
 * - 属性白名单：link 必须 http/https；color/background 仅允许安全色值；
 *   图片 src 放宽至 http/https/协议相对/相对路径/data:image（对齐 Android/Flutter 无协议限制）
 *
 * ✅ 符合 L1-003（纯函数）、L2-004（可单元测试）
 */

interface DeltaOp {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

/** 行内格式（作用于文本片段）。 */
interface Inline {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  link?: string;
  color?: string;
  background?: string;
}

/** 块级属性（作用于整行，Quill 惯例挂在行尾换行 op 上）。 */
interface Block {
  header?: number;
  list?: 'ordered' | 'bullet';
  blockquote?: boolean;
  codeBlock?: boolean;
  table?: string;
  divider?: boolean;
}

/** 带格式的文本片段。`kind?: undefined` 使 `Segment` 成为可判别联合（`s.kind === 'game'` 可收窄）。 */
interface Span {
  kind?: undefined;
  text: string;
  inline: Inline;
}

/**
 * 行内片段：文本 span 或游戏资源引用（2026-11-28 embed 行内化）。
 *
 * 资源引用与 Android `ArticleContentRenderer.parseBlocks` 同语义：作为行内片段
 * 追加进当前行（「图标 + 名称」与前后文字同行流动），**不再截断当前行**——
 * 旧实现 flush 当前行 + 独立成行，会把「倾泻；乌拉塔的冰爪可以换成驭念」这类
 * 一句夹多个引用拆成逐片段换行（用户反馈的配队描述强制换行）。
 */
type Segment = Span | { kind: 'game'; data: GameEmbedData };

/** 解析后的逻辑行（文本行 / 图片行）。图片保持独立块（对齐 Android flush 语义）。 */
type Line =
  | { kind: 'text'; spans: Segment[]; block: Block }
  | { kind: 'image'; url: string };

/** 归一化 content_json 为 op 列表 */
function normalizeOps(contentJson: unknown): DeltaOp[] {
  let decoded: unknown = contentJson;
  if (typeof contentJson === 'string') {
    try {
      decoded = JSON.parse(contentJson);
    } catch {
      return [];
    }
  }
  if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
    const ops = (decoded as Record<string, unknown>)['ops'];
    if (Array.isArray(ops)) return ops.filter((e) => e && typeof e === 'object') as DeltaOp[];
    return [];
  }
  if (Array.isArray(decoded)) return decoded.filter((e) => e && typeof e === 'object') as DeltaOp[];
  return [];
}

/** HTML 文本转义 */
function escapeHtml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** HTML 属性值转义 */
function escapeAttr(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** URL 安全白名单（链接）：仅 http/https */
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

function safeUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!URL_SCHEME_RE.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return trimmed;
  } catch {
    return null;
  }
  return null;
}

/**
 * 图片 URL 安全白名单：对齐 Android Coil / Flutter Image.network（无协议限制），
 * 仅在此收紧为「可安全放入 <img src>」的取值，避免 javascript:/data:text/html 等注入。
 * 允许：http/https 绝对地址、协议相对地址（//cdn...）、相对路径（/assets/...、./x.png、x.png）、
 * data: 图片（仅 image/* 前缀，限定 png/jpeg/gif/webp/avif/bmp/svg）。
 */
const SAFE_DATA_IMG_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml)[;,]/i;

function safeImageUrl(url: string): string | null {
  const trimmed = url.trim();
  if (trimmed === '') return null;
  const lower = trimmed.toLowerCase();
  // 危险协议直接拒绝（不放入 <img>）
  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:')) return null;
  if (lower.startsWith('data:')) {
    // data: 仅允许图片 MIME，防 data:text/html;base64 等 XSS
    return SAFE_DATA_IMG_RE.test(trimmed) ? trimmed : null;
  }
  // 协议相对（//cdn...）或相对路径（/、./、../、无 scheme）
  if (lower.startsWith('//')) return trimmed;
  if (!URL_SCHEME_RE.test(trimmed)) return trimmed;
  // 其他带 scheme 的：仅放宽到 http/https
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? trimmed : null;
  } catch {
    return null;
  }
}

/** 安全颜色：仅允许 #RGB/#RRGGBB/合法命名色 白名单 */
const SAFE_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const SAFE_COLOR_NAMES = new Set(['red', 'green', 'blue', 'yellow', 'orange', 'purple', 'gray', 'grey', 'black', 'white', 'transparent']);

function safeColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (SAFE_COLOR_RE.test(v) || SAFE_COLOR_NAMES.has(v.toLowerCase())) return v;
  return null;
}

/** 解析 op attributes → 行内格式 + 块级属性（未识别 key 忽略 → 降级，对齐 Android parseInlineFormat）。 */
function parseAttrs(attrs: Record<string, unknown> | undefined): { inline: Inline; block: Block } {
  const a = attrs ?? {};
  const inline: Inline = {
    bold: a['bold'] === true,
    italic: a['italic'] === true,
    underline: a['underline'] === true,
    strike: a['strike'] === true,
    code: a['code'] === true,
    link: typeof a['link'] === 'string' ? a['link'] : undefined,
    color: typeof a['color'] === 'string' ? a['color'] : undefined,
    background: typeof a['background'] === 'string' ? a['background'] : undefined,
  };
  const block: Block = {};
  const header = a['header'];
  if (header != null) {
    const h = typeof header === 'number' ? header : Number.parseInt(String(header), 10) || 0;
    if (h >= 1 && h <= 6) block.header = h;
  }
  if (a['list'] === 'ordered') block.list = 'ordered';
  else if (a['list'] === 'bullet') block.list = 'bullet';
  if (a['blockquote'] === true) block.blockquote = true;
  if (a['code-block'] === true) block.codeBlock = true;
  if (typeof a['table'] === 'string' && a['table'] !== '') block.table = a['table'] as string;
  if (a['divider'] === true) block.divider = true;
  return { inline, block };
}

/** 展示文本：displayName 非空优先，否则 name（对齐 Flutter GameEmbedData.displayText）。 */
function gameEmbedDisplayText(data: GameEmbedData): string {
  return data.displayName !== '' ? data.displayName : data.name;
}

/**
 * 解析 insert 为 {game: {...}} 的资源引用。name/displayName 任一非空即视为有效
 * （未知 kind 也降级保留，对齐 gameEmbed.ts parseGameEmbed 语义）。
 *
 * 兼容两种生产数据形态（2026-09-04 实测：loyshowdown.com 真实文章《欢迎各位小洛克！》data 嵌套形态）：
 * ① 扁平：{game: {kind, n, f, ft, uid, e, t, d}}（本地脚本构造）
 * ② data 嵌套：{game: {kind, data: {n, f, ft, uid, e, t, d}}}（服务端/Android 写入形态）
 *    —— 先取 game 直读字段，缺失回退到 game.data 内层对象再读。
 */
function parseGameEmbed(game: Record<string, unknown>): GameEmbedData | null {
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
  const name = get('n');
  const displayName = get('d');
  if (kind === '' && name === '' && displayName === '') return null;
  return {
    kind,
    name,
    formName: get('f'),
    formType: get('ft'),
    formUid: get('uid'),
    element: get('e'),
    bloodlineType: get('t'),
    displayName,
  };
}

/**
 * ops → 逻辑行列表。
 *
 * 语义（对齐 Android parseBlocks）：string insert 按 `\n` 切分，每个非空片段作为
 * 行内内容累积，每个 `\n` 处结束一行——该行的块级属性取**当前 op** 的属性
 * （文本与行尾属性同 op：Android 单 op 形态；属性在独立 `\n` op 上：Web 编辑器形态）。
 * 若单 op 内含多行（如代码块全文），切分处均应用该 op 的块属性。
 */
function toLines(ops: DeltaOp[]): Line[] {
  const lines: Line[] = [];
  let spans: Segment[] = [];

  const flush = (block: Block) => {
    // 空行（无内容且无块属性）不产生块（对齐 Android flushBlock 丢弃语义）。
    if (spans.length === 0 && Object.keys(block).length === 0) return;
    lines.push({ kind: 'text', spans, block });
    spans = [];
  };

  for (const op of ops) {
    const { inline, block } = parseAttrs(op.attributes);
    const insert = op.insert;

    // insert 为对象（embed）。
    if (insert && typeof insert === 'object') {
      const obj = insert as Record<string, unknown>;
      if (typeof obj['image'] === 'string') {
        // 图片 → 先 flush 当前行，作为独立块（对齐 Android flushBlock 语义）。
        flush({});
        const url = safeImageUrl(obj['image'] as string);
        if (url != null) lines.push({ kind: 'image', url });
      } else if (obj['game'] && typeof obj['game'] === 'object') {
        // 游戏资源引用 → 行内片段追加进当前行，不截断（对齐 Android parseBlocks：
        // currentSpans.add(gameEmbed)；行只按 \n 结束）。
        const data = parseGameEmbed(obj['game'] as Record<string, unknown>);
        if (data != null) spans.push({ kind: 'game', data });
      }
      // 其他 embed（未知格式）→ 降级跳过。
      continue;
    }
    if (typeof insert !== 'string') continue;

    const parts = insert.split('\n');
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part !== '') spans.push({ text: part, inline });
      if (i < parts.length - 1) flush(block);
    }
  }
  flush({});
  return lines;
}

/** 渲染单个 span 的行内内容（转义 → 格式嵌套 → 颜色/背景 → 链接最外层）。 */
function renderSpan(span: Span): string {
  let out = escapeHtml(span.text);
  const { inline } = span;
  if (inline.code) out = `<code>${out}</code>`;
  if (inline.strike) out = `<s>${out}</s>`;
  if (inline.underline) out = `<u>${out}</u>`;
  if (inline.italic) out = `<em>${out}</em>`;
  if (inline.bold) out = `<strong>${out}</strong>`;

  const color = safeColor(inline.color);
  if (color != null) out = `<span style="color:${escapeAttr(color)}">${out}</span>`;
  const background = safeColor(inline.background);
  if (background != null) out = `<span style="background-color:${escapeAttr(background)}">${out}</span>`;

  if (typeof inline.link === 'string') {
    const safe = safeUrl(inline.link);
    if (safe != null) out = `<a href="${escapeAttr(safe)}" target="_blank" rel="noopener noreferrer">${out}</a>`;
  }
  return out;
}

/** 渲染行内内容（多片段拼接：文本 span 走格式渲染，资源引用走占位节点——均在行内流动）。 */
function renderSpans(spans: Segment[]): string {
  return spans.map((s) => (s.kind === 'game' ? renderGameEmbed(s.data) : renderSpan(s))).join('');
}

/** 行纯文本（表格 / 代码块聚合用）：资源引用取展示文本（displayName 优先），按字面保留。 */
function spanText(spans: Segment[]): string {
  return spans.map((s) => (s.kind === 'game' ? gameEmbedDisplayText(s.data) : s.text)).join('');
}

/** 表格行按 `|` 切分单元格（markdown 语法：行首尾 `|` 是边界符不产生单元格，中间空 cell 保留）。 */
function rowCells(text: string): string[] {
  let t = text.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|')) t = t.slice(0, -1);
  return t.split('|').map((s) => s.trim());
}

/** 分隔行判定（所有单元格为 `-` 串，允许 GFM 对齐冒号 `:---:`）。 */
function isSeparatorRow(text: string): boolean {
  const cells = rowCells(text);
  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c));
}

/**
 * 渲染聚合表格（连续 table 行）：分隔行剔除、存在分隔行时首个数据行提升为表头（对齐 Android/Flutter）。
 *
 * 外层 `.article-table-scroll` 提供窄屏横向滚动（单元格有最小宽度，表格不再被压成一列一字）；
 * `tabindex=0` 让键盘用户可聚焦后用方向键滚动。
 */
function renderTable(textRows: { type: string; text: string }[]): string {
  const data = textRows.filter((r) => r.type !== 'separator' && !isSeparatorRow(r.text));
  if (data.length === 0) return '';
  const hasSeparator = textRows.some((r) => r.type === 'separator' || isSeparatorRow(r.text));
  const headerCells = hasSeparator ? rowCells(data[0].text) : [];
  const bodyRows = hasSeparator ? data.slice(1) : data;

  let out = '<div class="article-table-scroll" tabindex="0"><table>';
  if (hasSeparator && headerCells.some((c) => c !== '')) {
    out += `<thead><tr>${headerCells.map((c) => `<th>${renderInlineMarkup(c)}</th>`).join('')}</tr></thead>`;
  }
  if (bodyRows.length > 0) {
    out += '<tbody>';
    for (const row of bodyRows) {
      const cells = rowCells(row.text);
      out += `<tr>${cells.map((c) => `<td>${renderInlineMarkup(c)}</td>`).join('')}</tr>`;
    }
    out += '</tbody>';
  }
  return out + '</table></div>';
}

/** 将游戏资源引用序列化为占位节点（data-* 携带原始字段，供渲染层水合为可交互行内链接）。
 *
 * 2026-09-04：对齐 Flutter GameEmbedWidget —— 行内「图标 + 名称」，无类别徽标、无卡片背景。
 * 占位阶段无法同步解析真实图标（需目录异步），故先渲染品牌色下划线的名称文本（对齐 Flutter
 * icon 缺失时的降级表现），水合后升级为「图标 + 名称」行内链接；任意阶段都不呈现类别徽标。
 */
function renderGameEmbed(data: GameEmbedData): string {
  const label = gameEmbedDisplayText(data);
  return (
    '<span class="article-game-embed" data-kind="' +
    escapeAttr(data.kind) +
    '" data-name="' +
    escapeAttr(data.name) +
    '" data-form-name="' +
    escapeAttr(data.formName) +
    '" data-form-type="' +
    escapeAttr(data.formType) +
    '" data-form-uid="' +
    escapeAttr(data.formUid) +
    '" data-element="' +
    escapeAttr(data.element) +
    '" data-bloodline-type="' +
    escapeAttr(data.bloodlineType) +
    '" data-display-name="' +
    escapeAttr(data.displayName) +
    '" role="button" tabindex="0">' +
    '<span class="article-game-embed-name">' +
    escapeHtml(label) +
    '</span>' +
    '</span>'
  );
}

/**
 * 表格单元格行内 Markdown → 安全 HTML。
 *
 * 表格行以「整行原文」存储（Web / Android 编辑器同构），行内格式只能在渲染端还原；
 * 与 mdToDelta 共用 `inlineMarkdown.ts` 的 token 化结果，避免两套语法漂移。
 * 文本 / 属性值一律转义，链接走与正文同级的 URL 白名单；图片与资源引用在单元格内
 * 按字面保留（与 Android / SSR 的单元格能力集一致）。
 */
function renderInlineMarkup(text: string): string {
  return parseInlineMarkdown(text)
    .map((token) => {
      switch (token.kind) {
        case 'text':
          return escapeHtml(token.text);
        case 'bold':
          return `<strong>${escapeHtml(token.text)}</strong>`;
        case 'italic':
          return `<em>${escapeHtml(token.text)}</em>`;
        case 'code':
          return `<code>${escapeHtml(token.text)}</code>`;
        case 'strike':
          return `<s>${escapeHtml(token.text)}</s>`;
        case 'underline':
          return `<u>${escapeHtml(token.text)}</u>`;
        case 'link': {
          const safe = safeUrl(token.url);
          return safe != null
            ? `<a href="${escapeAttr(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(token.text)}</a>`
            : escapeHtml(token.text);
        }
        case 'image':
          // 表格单元格只还原文本类行内格式；图片/资源引用保持字面文本，
          // 与 Android / SSR 的单元格能力集一致（避免同一篇文章三端呈现分叉）。
          return escapeHtml(`![${token.alt}](${token.url})`);
        case 'gameMarkup':
          return escapeHtml(token.raw);
      }
    })
    .join('');
}

/** 将文章正文 content_json 序列化为安全 HTML 片段 */
export function deltaToHtml(contentJson: unknown): string {
  const ops = normalizeOps(contentJson);
  const lines = toLines(ops);
  let buffer = '';
  let i = 0;

  /** 聚合循环用：取当前位置的文本行（越界或图片行返回 null，同时完成 TS 收窄）。 */
  const textLineAt = (idx: number): Extract<Line, { kind: 'text' }> | null => {
    if (idx >= lines.length) return null;
    const l = lines[idx];
    return l.kind === 'text' ? l : null;
  };

  while (i < lines.length) {
    const line = lines[i];
    if (line.kind === 'image') {
      buffer += `<img src="${escapeAttr(line.url)}" alt="" loading="lazy">`;
      i++;
      continue;
    }
    const b = line.block;

    // 分隔线
    if (b.divider) {
      buffer += '<hr>';
      i++;
      continue;
    }

    // 列表聚合（连续同类型行）
    if (b.list) {
      const tag = b.list === 'ordered' ? 'ol' : 'ul';
      let items = '';
      while (true) {
        const cur = textLineAt(i);
        if (!cur || cur.block.list !== b.list) break;
        items += `<li>${renderSpans(cur.spans)}</li>`;
        i++;
      }
      buffer += `<${tag}>${items}</${tag}>`;
      continue;
    }

    // 表格聚合（连续 table 行）
    if (b.table) {
      const textRows: { type: string; text: string }[] = [];
      while (true) {
        const cur = textLineAt(i);
        if (!cur || cur.block.table == null) break;
        textRows.push({ type: cur.block.table as string, text: spanText(cur.spans) });
        i++;
      }
      buffer += renderTable(textRows);
      continue;
    }

    // 代码块聚合（连续 code-block 行 → 单个 <pre><code>，保留换行）
    if (b.codeBlock) {
      const chunks: string[] = [];
      while (true) {
        const cur = textLineAt(i);
        if (!cur || !cur.block.codeBlock) break;
        chunks.push(spanText(cur.spans));
        i++;
      }
      while (chunks.length > 0 && chunks[0] === '') chunks.shift();
      while (chunks.length > 0 && chunks[chunks.length - 1] === '') chunks.pop();
      if (chunks.length > 0) buffer += `<pre><code>${escapeHtml(chunks.join('\n'))}</code></pre>`;
      continue;
    }

    // 单行：标题 / 引用 / 段落
    const inner = renderSpans(line.spans);
    if (inner === '') {
      i++; // 空段丢弃（对齐 Android flushBlock：空内容不产生块）
      continue;
    }
    if (b.header) buffer += `<h${b.header}>${inner}</h${b.header}>`;
    else if (b.blockquote) buffer += `<blockquote>${inner}</blockquote>`;
    else buffer += `<p>${inner}</p>`;
    i++;
  }
  return buffer;
}

/** 提取纯文本（用于摘要等）。游戏资源引用以展示文本（displayName 优先，否则 name）补齐，避免「精灵（）」空括号。 */
export function deltaToPlainText(contentJson: unknown): string {
  const ops = normalizeOps(contentJson);
  let buffer = '';
  for (const op of ops) {
    if (typeof op.insert === 'string') {
      buffer += op.insert;
      continue;
    }
    if (op.insert && typeof op.insert === 'object') {
      const obj = op.insert as Record<string, unknown>;
      if (obj['game'] && typeof obj['game'] === 'object') {
        const data = parseGameEmbed(obj['game'] as Record<string, unknown>);
        if (data != null) buffer += gameEmbedDisplayText(data);
      }
    }
  }
  return buffer.replace(/\s+/g, ' ').trim();
}
