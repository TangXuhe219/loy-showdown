/**
 * Markdown 行内语法单一实现（mdToDelta / deltaToHtml 共用）。
 *
 * 背景（2026-10-26）：表格行的存储形态是「整行原文 + table 属性」（Web / Android
 * 编辑器同构），行内格式只能在渲染端还原。此前 mdToDelta 与 deltaToHtml 各自只处理
 * 正文行 / 完全不做单元格解析，导致表格单元格里的 `**粗体**` 以字面星号显示。
 * 本模块把行内 token 化抽成纯函数，两端消费同一份语法，避免复制粘贴漂移（L1-016 / L2-011）。
 *
 * 支持子集（与既有编辑器语法一致）：
 * `**bold**` / `*italic*` / `` `code` `` / `[text](url)` / `![alt](img)` /
 * `【类型:payload】` / `~~strike~~` / `++underline++`（非嵌套、未配对定界符按字面保留）。
 *
 * 裸 URL 自动链接化（autolink，2026-11-21）：text 片段中的 `http(s)://…` 裸 URL
 * 自动转为 `link` token（链接文本 = URL 本身），粘贴 B 站/任意站链接不再需要手写
 * `[文本](url)` 语法。行内 code 与显式链接文本内不做二次切分。
 */

export type InlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'italic'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strike'; text: string }
  | { kind: 'underline'; text: string }
  | { kind: 'link'; text: string; url: string }
  | { kind: 'image'; alt: string; url: string }
  | { kind: 'gameMarkup'; raw: string; zhType: string; payload: string };

const INLINE_PATTERN =
  /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\(([^)]+)\)|【([^:]+?):([^】]+?)】|~~([^~]+)~~|\+\+([^+]+)\+\+)/g;

/** 中文类型名 → game embed kind（与 Flutter GameEmbedKind.chineseLabel 一一对应；未知返回 undefined）。 */
export const GAME_EMBED_KIND_ZH: Record<string, string> = {
  精灵: 'pet',
  技能: 'skill',
  属性: 'type',
  血脉: 'bloodline',
  魔法: 'magic',
  特性: 'trait',
};

/**
 * 解析资源引用标记 `【类型:payload(:显示文字)?】`（对齐 Flutter parseEmbedMarkdown）。
 *
 * - payload 先按第一个 `:` 拆出显示文字（之后全部视为显示文字，名称内冒号可保留）；
 *   名称段再按 `|` 拆形态信息（仅 pet：名|形态名|形态类型）。
 * - 返回 Delta embed data 字段（仅含非空字段，对齐 Flutter GameEmbedData.toJson 存储精简）。
 * - 类型未知（非六类中文名）→ 返回 null（调用方降级为纯文本）。
 */
export function parseGameEmbedMarkup(
  zhType: string,
  payload: string,
): { kind: string; data: Record<string, string> } | null {
  const kind = GAME_EMBED_KIND_ZH[zhType];
  if (kind == null || payload === '') return null;
  const colonParts = payload.split(':');
  const namePart = colonParts[0] ?? '';
  const display = colonParts.length > 1 ? colonParts.slice(1).join(':') : '';
  const fields = namePart.split('|');

  const data: Record<string, string> = {};
  if (display !== '') data['d'] = display;
  switch (kind) {
    case 'pet':
      data['n'] = fields[0] ?? '';
      if (fields[1] !== undefined && fields[1] !== '') data['f'] = fields[1];
      if (fields[2] !== undefined && fields[2] !== '') data['ft'] = fields[2];
      break;
    case 'skill':
    case 'magic':
    case 'trait':
      data['n'] = fields[0] ?? '';
      break;
    case 'type':
      data['e'] = fields[0] ?? '';
      break;
    case 'bloodline':
      if (fields[0] === 'type') {
        data['t'] = 'type';
        if (fields[1] !== undefined && fields[1] !== '') data['e'] = fields[1];
      } else {
        data['t'] = 'leader';
      }
      break;
  }
  return { kind, data };
}

/**
 * 裸 URL 识别（autolink）：http/https 开头，终止于空白 / 引号 / 比较号 / 圆括号 /
 * 一切非 ASCII 字符（中文正文紧贴 URL 无空格时天然断开，URL 本体为 ASCII）。
 */
const BARE_URL_PATTERN = /https?:\/\/[^\s'"<>()\u0080-\uffff]+/g;

/** 剥离 URL 尾部被贪婪吃掉的句读/括号（不属于链接本体，归还为后续文本）。 */
function trimTrailingPunct(url: string): string {
  return url.replace(/[.,;:!?、。，；：！？）)》」』"']$/, '');
}

/** text 片段 → token 序列：裸 URL 切分为 link token（文本=URL 本身），其余保持 text。 */
function pushTextWithBareUrls(tokens: InlineToken[], text: string): void {
  let last = 0;
  for (const m of text.matchAll(BARE_URL_PATTERN)) {
    const index = m.index ?? 0;
    if (index > last) tokens.push({ kind: 'text', text: text.slice(last, index) });
    const url = trimTrailingPunct(m[0]);
    const rest = m[0].slice(url.length);
    if (url !== '') tokens.push({ kind: 'link', text: url, url });
    if (rest !== '') tokens.push({ kind: 'text', text: rest });
    last = index + m[0].length;
  }
  if (last < text.length) tokens.push({ kind: 'text', text: text.slice(last) });
}

/** 行内文本 → token 序列（text 片段与格式片段交替；空 text 不产出）。 */
export function parseInlineMarkdown(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE_PATTERN)) {
    const index = m.index ?? 0;
    if (index > last) pushTextWithBareUrls(tokens, text.slice(last, index));
    const whole = m[0];
    if (whole.startsWith('**')) {
      tokens.push({ kind: 'bold', text: m[2] ?? '' });
    } else if (whole.startsWith('*')) {
      tokens.push({ kind: 'italic', text: m[3] ?? '' });
    } else if (whole.startsWith('`')) {
      tokens.push({ kind: 'code', text: m[4] ?? '' });
    } else if (whole.startsWith('![')) {
      tokens.push({ kind: 'image', alt: m[5] ?? '', url: m[6] ?? '' });
    } else if (whole.startsWith('[')) {
      tokens.push({ kind: 'link', text: m[7] ?? '', url: m[8] ?? '' });
    } else if (whole.startsWith('【')) {
      tokens.push({ kind: 'gameMarkup', raw: whole, zhType: m[9] ?? '', payload: m[10] ?? '' });
    } else if (whole.startsWith('~~')) {
      tokens.push({ kind: 'strike', text: m[11] ?? '' });
    } else if (whole.startsWith('++')) {
      tokens.push({ kind: 'underline', text: m[12] ?? '' });
    }
    last = index + whole.length;
  }
  if (last < text.length) pushTextWithBareUrls(tokens, text.slice(last));
  return tokens;
}
