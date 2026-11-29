/**
 * Web 损坏源文件恢复工具 · 修复器 v2（bundle 字符串语料驱动 · 子串匹配）
 *
 * 用法：node repair.mjs <corpus.json> <file...> [--write] [--report out.json]
 *
 * 修复原理：损坏文件每个丢失位为 U+FFFD（+可选 '?'）标记。取其所在行前后各 ~24 字符
 * 完好上下文（tail/head），在语料中按「子串」匹配定位损坏的字符串内容：
 *   1) 同时含 tail 尾段 与 head 首段 → 用两者之间的缺失段替换损坏位
 *   2) 仅含 tail 尾段（内容尾部损坏）→ 用该串在 tail 之后的部分替换
 *   3) 仅含 head 首段（内容头部损坏）→ 用该串在 head 之前的部分替换
 *   4) tail 恰好到语料串末尾 → 内容完好、仅丢失闭合定界符 → 空替换 + 引号补全
 * 修复后逐行做引号平衡补全（单/双引号，跳过注释）。
 *
 * ✅ 临时恢复工具，非业务代码（L1-002：tools 工具层）
 */
import { readFileSync, writeFileSync } from 'node:fs';

const MARK = /\uFFFD\??/g;

// ── 语料过滤 + 索引 ──
function buildIndexes(corpus) {
  const prefixIdx = new Map(); // 前缀(1..16) -> Set<idx>
  const suffixIdx = new Map(); // 后缀(1..16) -> Set<idx>
  const gramIdx = new Map();   // 4-gram -> Set<idx>
  corpus.forEach((c, ci) => {
    const len = c.length;
    for (let k = 1; k <= Math.min(16, len); k++) {
      const p = c.slice(0, k);
      if (!prefixIdx.has(p)) prefixIdx.set(p, new Set());
      prefixIdx.get(p).add(ci);
      const s = c.slice(len - k);
      if (!suffixIdx.has(s)) suffixIdx.set(s, new Set());
      suffixIdx.get(s).add(ci);
    }
    for (let i = 0; i + 4 <= len; i++) {
      const g = c.slice(i, i + 4);
      if (!gramIdx.has(g)) gramIdx.set(g, new Set());
      gramIdx.get(g).add(ci);
    }
  });
  return { prefixIdx, suffixIdx, gramIdx };
}

/** 含 s 作为子串的语料下标集合（近似：交集 4-gram，再用 indexOf 精确过滤由调用方做） */
function candidatesContaining(s, idx) {
  if (s.length < 4) {
    // 短串：退化为后缀/前缀集合并集
    const set = new Set();
    const ps = idx.prefixIdx.get(s);
    const ss = idx.suffixIdx.get(s);
    if (ps) ps.forEach((x) => set.add(x));
    if (ss) ss.forEach((x) => set.add(x));
    return set;
  }
  const grams = [];
  for (let i = 0; i + 4 <= s.length; i++) grams.push(s.slice(i, i + 4));
  let set = null;
  for (const g of grams) {
    const gs = idx.gramIdx.get(g);
    if (!gs || gs.size === 0) return new Set();
    if (set === null) { set = new Set(gs); }
    else {
      for (const x of set) if (!gs.has(x)) set.delete(x);
      if (set.size === 0) return set;
    }
  }
  return set ?? new Set();
}

/**
 * 对单个损坏位尝试修复。
 * @returns {{replacement?:string, reason:string, k:number, l:number}}
 */
function repairToken(text, tokenStart, tokenEnd, corpus, idx) {
  const lineStart = text.lastIndexOf('\n', tokenStart - 1) + 1;
  const lineEndIdx = text.indexOf('\n', tokenEnd);
  const lineEnd = lineEndIdx === -1 ? text.length : lineEndIdx;
  let tail = text.slice(lineStart, tokenStart).slice(-24);
  let head = text.slice(tokenEnd, lineEnd).slice(0, 24);

  // 字符串上下文限定：若损坏位位于单/双引号字符串内，把 tail/head 收到字符串边界内
  // （避免把引号外的代码/CSS 文本卷入匹配，防错误长替换）
  {
    let qOpen = -1, qClose = -1, q = null;
    // 回找本行内最近的未闭合/已闭合引号（跳过注释与转义）
    const before = text.slice(lineStart, tokenStart);
    for (let i = before.length - 1; i >= 0; i--) {
      const ch = before[i];
      if (ch === "'" || ch === '"' || ch === '`') {
        // 该引号是否已闭合（其右侧在损坏位之前有配对的同引号）？
        const rest = before.slice(i + 1);
        let j = 0, closed = false;
        while (j < rest.length) {
          if (rest[j] === '\\') { j += 2; continue; }
          if (rest[j] === ch) { closed = true; break; }
          j++;
        }
        if (!closed) { qOpen = i; q = ch; break; }
      }
    }
    if (qOpen !== -1) {
      // 找闭合引号（损坏位之后）
      const after = text.slice(tokenEnd, lineEnd);
      let j = 0;
      while (j < after.length) {
        if (after[j] === '\\') { j += 2; continue; }
        if (after[j] === q) { qClose = j; break; }
        j++;
      }
      tail = text.slice(lineStart + qOpen + 1, tokenStart).slice(-24);
      if (qClose !== -1) head = after.slice(0, qClose).slice(0, 24);
      // 注：qClose 为 -1 时（闭合引号被损坏吞掉），head 保持行上下文，交由引号平衡补全
    }
  }

  // 1) 同时匹配 tail 尾段(子串) + head 首段(子串)
  for (let k = Math.min(16, tail.length); k >= 2; k--) {
    const s = tail.slice(-k);
    const candS = candidatesContaining(s, idx);
    if (candS.size === 0) continue;
    for (let l = Math.min(16, head.length); l >= 2; l--) {
      const h = head.slice(0, l);
      const candH = candidatesContaining(h, idx);
      if (candH.size === 0) continue;
      let best = null;
      for (const ci of candS) {
        if (!candH.has(ci)) continue;
        const c = corpus[ci];
        const p = c.lastIndexOf(s);
        if (p === -1) continue;
        const q = c.indexOf(h, p + k);
        if (q === -1) continue;
        const lost = c.slice(p + k, q);
        if (lost.length > 12) continue; // 质量闸：真实丢失通常很短
        if (!best || lost.length < best.lost.length) best = { lost, ci, k, l };
      }
      if (best) return { replacement: best.lost, reason: `both k=${k} l=${l}`, k, l };
    }
  }

  // 2) 仅 tail 尾段（内容尾部损坏）→ 取 C 中 tail 之后的部分
  const kMax = Math.min(16, tail.length);
  for (let k = kMax; k >= 1; k--) {
    const s = tail.slice(-k);
    if (k === 1 && /[\x00-\x7F]/.test(s)) continue; // 单字符仅允许非 ASCII（防误配）
    const candS = candidatesContaining(s, idx);
    if (candS.size === 0) continue;
    let best = null;
    for (const ci of candS) {
      const c = corpus[ci];
      const p = c.lastIndexOf(s);
      if (p === -1 || p + k > c.length) continue;
      const rest = c.slice(p + k);
      if (!rest || rest.length > 12) continue;
      if (!best || rest.length < best.rest.length) best = { rest, ci, k };
    }
    if (best) return { replacement: best.rest, reason: `tail-rest k=${best.k}`, k: best.k, l: 0 };
  }

  // 3) 仅 head 首段（内容头部损坏）→ 取 C 中 head 之前的部分
  for (let l = Math.min(16, head.length); l >= 1; l--) {
    const h = head.slice(0, l);
    if (l === 1 && /[\x00-\x7F]/.test(h)) continue;
    const candH = candidatesContaining(h, idx);
    if (candH.size === 0) continue;
    let best = null;
    for (const ci of candH) {
      const c = corpus[ci];
      const q = c.indexOf(h);
      if (q === -1 || q === 0) continue;
      const pre = c.slice(0, q);
      if (!pre || pre.length > 12) continue;
      if (!best || pre.length < best.pre.length) best = { pre, ci, l };
    }
    if (best) return { replacement: best.pre, reason: `head-pre l=${best.l}`, k: 0, l: best.l };
  }

  // 4) tail 恰好到语料串末尾（内容完好，丢失闭合定界符）→ 空替换
  for (let k = Math.min(16, tail.length); k >= 1; k--) {
    const s = tail.slice(-k);
    if (k === 1 && /[\x00-\x7F]/.test(s)) continue;
    const candS = candidatesContaining(s, idx);
    if (candS.size === 0) continue;
    for (const ci of candS) {
      const c = corpus[ci];
      const p = c.lastIndexOf(s);
      if (p !== -1 && p + k === c.length) {
        return { replacement: '', reason: `delim k=${k}`, k, l: 0 };
      }
    }
  }

  return { reason: 'no-match', k: 0, l: 0 };
}

/**
 * 引号平衡补全：对单行内未闭合的单/双引号字符串补上闭合引号。
 * 跳过注释段；不处理反引号模板（可能跨行）。
 * 返回 [修正后文本, 是否改动]
 */
function fixQuotes(line) {
  let out = '';
  let i = 0;
  const n = line.length;
  let inComment = false; // /* */ 块注释
  let lineComment = false;
  while (i < n) {
    const ch = line[i];
    if (lineComment) { out += line.slice(i); break; }
    if (inComment) {
      if (ch === '*' && line[i + 1] === '/') { out += '*/'; i += 2; inComment = false; continue; }
      out += ch; i++; continue;
    }
    if (ch === '/' && line[i + 1] === '/') { lineComment = true; out += line.slice(i); break; }
    if (ch === '/' && line[i + 1] === '*') { inComment = true; out += '/*'; i += 2; continue; }
    if (ch === "'" || ch === '"') {
      const q = ch;
      // 找闭合
      let j = i + 1;
      while (j < n) {
        if (line[j] === '\\') { j += 2; continue; }
        if (line[j] === q) break;
        j++;
      }
      if (j < n) { out += line.slice(i, j + 1); i = j + 1; continue; }
      // 未闭合 → 内容从 i+1 到行尾；闭合点 = 内容后第一个空白/逗号/括号/尖括号前
      let contentEnd = n;
      for (let t = i + 1; t < n; t++) {
        const cc = line[t];
        if (cc === ',' || cc === ')' || cc === '}' || cc === '>' || cc === ' ' || cc === '\t' || cc === ']') { contentEnd = t; break; }
      }
      // 若内容为空（'' 相邻闭合符），直接在引号后补
      out += line.slice(i, contentEnd) + q;
      i = contentEnd;
      continue;
    }
    out += ch;
    i++;
  }
  return out === line ? [line, false] : [out, true];
}

// ── 主流程 ──
const [, , ...args] = process.argv;
const write = args.includes('--write');
const reportIdx = args.indexOf('--report');
const reportFile = reportIdx !== -1 ? args[reportIdx + 1] : null;
const files = args.filter((a) => !a.startsWith('--') && (a.endsWith('.tsx') || a.endsWith('.ts')));
const corpusArg = args.find((a) => a.endsWith('.json'));
if (!corpusArg || files.length === 0) {
  console.error('用法: node repair.mjs <corpus.json> <file...> [--write] [--report out.json]');
  process.exit(1);
}

// 过滤语料：去除超大伪字符串（词法误捕获）与单字符噪声
let corpus = JSON.parse(readFileSync(corpusArg, 'utf8'));
const before = corpus.length;
corpus = corpus.filter((s) => s.length <= 500 && s.length >= 2);
console.log(`corpus=${before} -> ${corpus.length} files=${files.length}`);

const idx = buildIndexes(corpus);

const report = [];
let totalRepaired = 0, totalFailed = 0, totalQuoted = 0;
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  MARK.lastIndex = 0;
  if (!MARK.test(text)) { console.log(`skip(no damage): ${f}`); continue; }
  MARK.lastIndex = 0;

  let out = text;
  let m;
  let repaired = 0, failed = 0, quoted = 0;
  while ((m = MARK.exec(out)) !== null) {
    const start = m.index, end = m.index + m[0].length;
    const r = repairToken(out, start, end, corpus, idx);
    if (r.replacement !== undefined) {
      out = out.slice(0, start) + r.replacement + out.slice(end);
      MARK.lastIndex = start + r.replacement.length;
      repaired++;
    } else {
      report.push({ file: f, at: start, context: out.slice(Math.max(0, start - 24), end + 24), reason: r.reason });
      MARK.lastIndex = end;
      failed++;
    }
  }

  // 引号平衡补全（逐行）
  const lines = out.split('\n');
  const newLines = lines.map((ln) => {
    if (!ln.includes("'") && !ln.includes('"')) return ln;
    const [fixed, changed] = fixQuotes(ln);
    if (changed) quoted++;
    return fixed;
  });
  out = newLines.join('\n');

  if (write && (repaired > 0 || quoted > 0)) writeFileSync(f, out, 'utf8');
  console.log(`${write ? 'repaired' : 'DRY   '} ${f}: repaired=${repaired} failed=${failed} quotes=${quoted}`);
  totalRepaired += repaired; totalFailed += failed; totalQuoted += quoted;
}

if (reportFile) writeFileSync(reportFile, JSON.stringify(report, null, 2), 'utf8');
console.log(`TOTAL repaired=${totalRepaired} unrepaired=${totalFailed} quotesFixed=${totalQuoted} report=${reportFile ?? '-'}`);
