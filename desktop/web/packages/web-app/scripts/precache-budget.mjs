/**
 * SW 预缓存清单的唯一实现（ADR-425 D1）
 *
 * 从 `postbuild.mjs` 抽出成纯模块，目的有二：
 * 1. 预算守卫必须**可单测**（`tests/precache-budget.test.ts` 用构造清单验证超限会抛），
 *    不能只靠「跑一次真实构建看起来对」；
 * 2. 清单口径与「什么时候写 sw.js」解耦，后续加资产类型只改这一处（L1-016）。
 *
 * 口径：install 只装**入口壳**——index.html + 入口闭包（index / modulepreload 的
 * vendor·api·state / css）+ 字体 + manifest + favicon。页面 chunk / 图标 / 数据 /
 * wasm 一律走运行期按需缓存（`public/sw.js` 的 runtime 缓存）。
 *
 * 预算：`MAX_PRECACHE_ENTRIES` 项 / `MAX_PRECACHE_BYTES` 传输字节（每文件 min(raw,gzip) 之和）。
 * 超限即抛错 ⇒ postbuild 非零退出 ⇒ 构建失败。背景见 ADR-425 §1.1：
 * 旧实现只把「~240 项」写在注释里，图标一多就静默涨到 592 项 / 7.68MB。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

/** 预缓存条数上限 */
export const MAX_PRECACHE_ENTRIES = 16;
/** 预缓存传输字节上限（1.0 MiB，min(raw, gzip) 之和） */
export const MAX_PRECACHE_BYTES = 1024 * 1024;
/** 固定外壳件（离线壳必需且体积受控）：字体在下面按目录追加，图标走按需缓存 */
export const SHELL_FIXED = ['manifest.webmanifest', 'favicon.svg'];

/** 递归收集 dist 内全部文件的相对路径（POSIX 分隔符） */
export function collectFiles(dir, base = '') {
  const files = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    if (statSync(full).isDirectory()) files.push(...collectFiles(full, rel));
    else files.push(rel);
  }
  return files;
}

/**
 * 挑出入口壳清单（**不**做预算断言，便于单测清单口径）。
 * @param {string} distDir dist 根目录
 * @returns {string[]} 排序后的相对路径
 */
export function pickShellFiles(distDir) {
  if (!existsSync(distDir)) {
    throw new Error(`[precache] dist 目录不存在: ${distDir}（请先执行 vite build）`);
  }
  const all = new Set(collectFiles(distDir));
  const picked = new Set(['index.html']);

  // 1) 入口闭包：解析 index.html 的 <script src> / <link rel=modulepreload|stylesheet>。
  //    只认 /assets/ 下的哈希产物——入口 chunk 与它 modulepreload 的三兄弟 + css。
  const htmlPath = join(distDir, 'index.html');
  const html = existsSync(htmlPath) ? readFileSync(htmlPath, 'utf8') : '';
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const url = m[1];
    const marker = '/assets/';
    const idx = url.indexOf(marker);
    if (idx === -1) continue;
    const rel = `assets/${url.slice(idx + marker.length).split(/[?#]/)[0]}`;
    if (all.has(rel)) picked.add(rel);
  }

  // 2) 固定外壳件 + 字体（字体由 CSS 的 @font-face 引用，不是 script/link 标签，单独收）
  for (const rel of SHELL_FIXED) if (all.has(rel)) picked.add(rel);
  for (const rel of all) if (/^fonts\/.+\.woff2$/.test(rel)) picked.add(rel);

  return [...picked].sort();
}

/**
 * 量一份清单的传输成本（每文件取 min(raw, gzip) —— 服务器开了 gzip，但 png/woff2 已压缩）。
 * @param {string} distDir
 * @param {string[]} rels
 */
export function measureTransfer(distDir, rels) {
  let bytes = 0;
  const sizes = [];
  for (const rel of rels) {
    const buf = readFileSync(join(distDir, rel));
    const wire = Math.min(buf.length, gzipSync(buf, { level: 9 }).length);
    bytes += wire;
    sizes.push({ rel, wire });
  }
  return { entries: rels.length, bytes, sizes };
}

/**
 * 预算断言：超限抛错（调用方不捕获 ⇒ 构建失败）。
 * @param {{entries:number, bytes:number, sizes:Array<{rel:string,wire:number}>}} measure
 * @param {{maxEntries?:number, maxBytes?:number}} [limits]
 */
export function assertBudget(measure, limits = {}) {
  const maxEntries = limits.maxEntries ?? MAX_PRECACHE_ENTRIES;
  const maxBytes = limits.maxBytes ?? MAX_PRECACHE_BYTES;
  if (measure.entries <= maxEntries && measure.bytes <= maxBytes) return;
  const top = [...measure.sizes]
    .sort((a, b) => b.wire - a.wire)
    .slice(0, 10)
    .map((s) => `  - ${s.rel} (${(s.wire / 1024).toFixed(1)}KB)`)
    .join('\n');
  throw new Error(
    `[precache] 预缓存超预算（ADR-425 D1）：${measure.entries} 项 / ` +
      `${(measure.bytes / 1024 / 1024).toFixed(2)}MB` +
      `（上限 ${maxEntries} 项 / ${(maxBytes / 1024 / 1024).toFixed(1)}MB）。\n` +
      `最大的几项：\n${top}\n` +
      `入口壳只该含 index.html + 入口闭包 + 字体/manifest/favicon；` +
      `页面 chunk / 图标 / 数据一律走运行期按需缓存。`,
  );
}

/** 一步到位：挑清单 + 量成本 + 断言预算，返回可用于注入 sw.js 的清单 */
export function buildPrecacheList(distDir) {
  const rels = pickShellFiles(distDir);
  const measure = measureTransfer(distDir, rels);
  assertBudget(measure);
  console.log(
    `[postbuild] 预缓存 ${measure.entries} 项 / ${(measure.bytes / 1024).toFixed(0)}KB（传输估算）`,
  );
  return rels;
}
