/**
 * Web 损坏源文件恢复工具 · JSX 闭合标签修复 pass
 *
 * 背景：损坏发生在「CJK/emoji 字符 + 紧邻 ASCII<0x40」处，JSX 闭合标签 `</div>` 的 `<`
 * 常被 GBK 解码成对吞掉，留下 `内容/div>`。本 pass 扫描源码，把「非 ASCII 字符紧跟
 * /标签名>」恢复为 `</标签名>`（仅在内容后紧贴闭合标签处，避免误伤注释/URL）。
 *
 * 用法：node fixjsx.mjs <file...> [--write]
 * ✅ 临时恢复工具，非业务代码（L1-002：tools 工具层）
 */
import { readFileSync, writeFileSync } from 'node:fs';

const [, , ...args] = process.argv;
const write = args.includes('--write');
const files = args.filter((a) => !a.startsWith('--') && a.endsWith('.tsx'));

// 非 ASCII 字符紧跟 `/标签名>`（JSX 闭合标签丢失 `<`）
const RE = /([\u0080-\uFFFF])\/([A-Za-z][A-Za-z0-9_-]*)\s*>/g;

let total = 0;
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  if (!RE.test(text)) { RE.lastIndex = 0; continue; }
  RE.lastIndex = 0;
  const out = text.replace(RE, (m, ch, tag) => `${ch}</${tag}>`);
  total += (text.match(RE) || []).length;
  if (write && out !== text) writeFileSync(f, out, 'utf8');
  console.log(`${write ? 'fixed  ' : 'DRY    '} ${f}`);
}
console.log(`TOTAL closing-tag fixes: ${total}`);
