/**
 * Web 构建后置脚本：生成 dist/version.json + 注入 SW 预缓存清单
 *
 * 实际效果：
 * - 扫描 dist/ 产物，生成预缓存清单（哈希 JS/CSS + data/*.json + fonts/icons/manifest）
 * - 替换 dist/sw.js 中的 __BUILD_ID__ / __PRECACHE__ 占位符
 * - 生成 dist/version.json（探针比对用，部署时必须 no-cache）
 *
 * 预缓存策略（ADR-425 D1，2026-11-28 收紧）：
 * - **只装入口壳**：index.html + 入口闭包（index / modulepreload 的 vendor·api·state / css）
 *   + 字体 + manifest + favicon。
 * - 路由 chunk（`*Page-*.js`）、图标（`assets/icons/**`、`assets/images/**`）、
 *   data/*.json、wasm → **一律不预缓存**，运行期按需 cache-first 写 RUNTIME 缓存。
 * - index.html / version.json → 不预缓存内容（navigate 走 network-first，保证探针与页面最新）
 *
 * **预算守卫（本文件的硬约束，不只是注释）**：清单超过 `MAX_PRECACHE_ENTRIES` 或
 * 传输字节（每文件 min(raw, gzip) 之和）超过 `MAX_PRECACHE_BYTES` ⇒ **构建失败**。
 * 背景：ADR-215 D3 只把「~240 项」写进注释，没有可执行约束，后续新增的 320 个战斗图标
 * 让清单静默涨到 592 项 / 7.68MB（每次发版全量重下），用户侧表现为「打开站点点什么
 * 都没反应、十几秒进不去」。把预算变成机械闸，防止再次无声漂移（L1-019）。
 *
 * ✅ 符合 L1-008（构建产物路径集中管理）、L1-019（禁止静默近似）、
 *    ADR-Web-017（版本探针 + 强制硬刷新）、ADR-425 D1（预缓存预算守卫）
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readEnvFile } from './utils.mjs';
// 预缓存清单 + 预算守卫的唯一实现（可单测；见 tests/precache-budget.test.ts）
import { buildPrecacheList, collectFiles } from './precache-budget.mjs';

const WEB_APP_DIR = fileURLToPath(new URL('..', import.meta.url));
// DIST_DIR 可经 argv[2] 指向 dist 快照（部署脚本对快照跑同一套后处理——sw.js 注入 +
// version.json 生成只有这一份实现；2026-10-15 事故：跳过 postbuild 的构建产物上线后
// 探针比对版本永久失配，横幅「新版本可用」每 5 分钟弹一次且点击更新无法消除）
const DIST_DIR = resolve(process.argv[2] || resolve(WEB_APP_DIR, 'dist'));
const ENV_LOCAL = resolve(WEB_APP_DIR, '.env.local');

// ── 主流程 ──
const buildId = readEnvFile(ENV_LOCAL).VITE_APP_BUILD_ID || 'dev';
const precache = buildPrecacheList(DIST_DIR);

/**
 * wasm 产物标签（ADR-425 D1）：对 dist/wasm/** 内容取 md5 前 12 位，注入 sw.js。
 * 用途：SW 用 `loy-web-wasm-<tag>` 作为 wasm 缓存名 ⇒ 多数发版（Rust 产物没变）复用缓存，
 * 不再每次发版重下 3.6MB；产物一变标签就变，旧缓存自动弃用（不会跑旧引擎）。
 */
function computeWasmTag(distDir) {
  const wasmDir = join(distDir, 'wasm');
  if (!existsSync(wasmDir)) return 'none';
  const files = collectFiles(wasmDir).sort();
  if (files.length === 0) return 'none';
  const hash = createHash('md5');
  for (const rel of files) {
    hash.update(rel);
    hash.update(readFileSync(join(wasmDir, rel)));
  }
  return hash.digest('hex').slice(0, 12);
}

const wasmTag = computeWasmTag(DIST_DIR);

// 1) 注入 sw.js
// 注意：占位符在模板注释与代码中各出现一次，必须全局替换（replace 只替换首个匹配）
const swPath = resolve(DIST_DIR, 'sw.js');
if (existsSync(swPath)) {
  let sw = readFileSync(swPath, 'utf8');
  sw = sw
    .replace(/__BUILD_ID__/g, buildId)
    .replace(/__PRECACHE__/g, JSON.stringify(precache, null, 2))
    .replace(/__WASM_TAG__/g, wasmTag);
  writeFileSync(swPath, sw, 'utf8');
  console.log(
    `[postbuild] sw.js 已注入 build_id=${buildId}，预缓存 ${precache.length} 项，wasmTag=${wasmTag}`,
  );
} else {
  console.warn('[postbuild] dist/sw.js 不存在，跳过 SW 注入');
}

// 2) 生成 version.json
writeFileSync(resolve(DIST_DIR, 'version.json'), JSON.stringify({ build_id: buildId }, null, 2), 'utf8');
console.log(`[postbuild] version.json 已生成 build_id=${buildId}`);
