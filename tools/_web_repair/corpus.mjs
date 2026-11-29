/**
 * Web 损坏源文件恢复工具 · 语料提取器 v2
 *
 * 从 vite 产物 bundle 提取字符串字面量（单/双引号 + 模板静态段）。
 * 关键：识别正则字面量（含引号字符类），避免把正则误当字符串起点导致巨型伪捕获。
 *
 * 用法：node corpus.mjs <bundle.js...> <out.json>
 * ✅ 临时恢复工具，非业务代码（L1-002：tools 工具层）
 */
import { readFileSync, writeFileSync } from 'node:fs';

/** 判断当前位置是否可能开始一个正则（前一字符非表达式结尾） */
function canStartRegex(js, i) {
  // 找前一个非空白字符
  let j = i - 1;
  while (j >= 0 && /\s/.test(js[j])) j--;
  if (j < 0) return true;
  const prev = js[j];
  // 表达式结尾字符（值/调用/下标后）→ 不可能是正则（是除法）
  if (/[A-Za-z0-9_$)\]}"]/.test(prev)) return false;
  return true;
}

/** 跳过正则字面量，返回结束下标（闭 / 之后） */
function skipRegex(js, i) {
  // js[i] === '/'
  let j = i + 1;
  const n = js.length;
  let inClass = false;
  while (j < n) {
    const ch = js[j];
    if (ch === '\\') { j += 2; continue; }
    if (ch === '[') { inClass = true; j++; continue; }
    if (ch === ']') { inClass = false; j++; continue; }
    if (ch === '/' && !inClass) return j + 1;
    if (ch === '\n' && !inClass) return j; // 未闭合正则（罕见），保守返回
    j++;
  }
  return j;
}

function extractStrings(js) {
  const out = [];
  const n = js.length;
  let i = 0;
  while (i < n) {
    const c = js[i];
    if (c === '/' && js[i + 1] !== '/' && js[i + 1] !== '*') {
      if (canStartRegex(js, i)) { i = skipRegex(js, i); continue; }
      i++; continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      let j = i + 1;
      let s = '';
      while (j < n) {
        const ch = js[j];
        if (ch === '\\') {
          s += ch + (js[j + 1] ?? '');
          j += 2;
          continue;
        }
        if (q === '`' && ch === '$' && js[j + 1] === '{') {
          if (s) out.push(s);
          s = '';
          j += 2;
          let depth = 1;
          while (j < n && depth > 0) {
            const cc = js[j];
            if (cc === '{') depth++;
            else if (cc === '}') depth--;
            j++;
          }
          continue;
        }
        if (ch === q) break;
        s += ch;
        j++;
      }
      if (s) out.push(s);
      i = j + 1;
    } else {
      i++;
    }
  }
  return out;
}

/** 解码 \uXXXX / \xXX 转义（用于生成可匹配变体） */
function unescapeStr(s) {
  return s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

const [, , ...args] = process.argv;
if (args.length < 2) {
  console.error('用法: node corpus.mjs <bundle.js...> <out.json>');
  process.exit(1);
}
const outFile = args[args.length - 1];
const bundleFiles = args.slice(0, -1);

const seen = new Set();
const corpus = [];
for (const f of bundleFiles) {
  const js = readFileSync(f, 'utf8');
  for (const raw of extractStrings(js)) {
    if (raw.length < 2 || raw.length > 500 || /^\s+$/.test(raw)) continue;
    const variants = [raw, unescapeStr(raw)];
    for (const v of variants) {
      if (!seen.has(v)) {
        seen.add(v);
        corpus.push(v);
      }
    }
  }
}

writeFileSync(outFile, JSON.stringify(corpus), 'utf8');
console.log(`corpus: ${corpus.length} strings from ${bundleFiles.length} bundles -> ${outFile}`);
