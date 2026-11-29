/**
 * Node 下 WASM 支持模块（**仅测试用**；生产由浏览器 / WebView 的 fetch + 胶水自带加载路径承担）。
 *
 * 为什么需要（Node 与浏览器两处差异）：
 * 1. `src/wasm/loader.ts` 动态 import `${import.meta.env.BASE_URL}wasm/<name>.js`；测试里 BASE_URL
 *    被 stub 为 '/' ⇒ specifier = `/wasm/<name>.js`，由 `tests/ts-resolve-hook.mjs` 映射到
 *    `public/wasm/`（与浏览器部署 `/app/wasm/` 同一份文件）；
 * 2. wasm-bindgen **web target 胶水**默认用 `fetch(new URL('<name>_bg.wasm', import.meta.url))` 取
 *    二进制，Node 原生 `fetch` 不支持 `file:` ⇒ 本模块用 `node:fs` 读字节，作为
 *    `init({ module_or_path })`（BufferSource 路径，胶水走 `WebAssembly.instantiate`）预置。
 *
 * 预置的是 **ESM 模块缓存中的同一实例**（与 loader 解析出的 file URL 相同）⇒ 门面
 * `ensureLineupCodec()` 后到即用，不重复实例化 2.6MB wasm、也不需要 fetch 垫片。
 *
 * 用法（测试文件**静态 import**，保证在任何用例前完成加载）：
 * ```ts
 * import './wasm-node-support.mjs';
 * ```
 * 加载失败**直接抛错**（测试即失败）——不静默降级，符合 ADR-064 §四「异步边界失败必须显式」。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..'); // web-app/

/**
 * 模块名与 `src/core/lineupCodeCore.ts` 门面一致（`damage-core`）。
 * `damage-core.js` / `battle-core.js` 是**同一份 wasm 的二等名副本**（build.ps1 第 4 步复制），
 * 门面选 `damage-core` = 团队编辑页既有 `team-advisor` 桥已加载的模块，避免二次实例化。
 */
const MODULE = 'damage-core';

const glue = await import(pathToFileURL(path.join(ROOT, 'public', 'wasm', `${MODULE}.js`)).href);
const wasmBytes = readFileSync(path.join(ROOT, 'public', 'wasm', `${MODULE}_bg.wasm`));
// 新式单对象入参（避免 wasm-bindgen 的 deprecated 参数告警）；BufferSource 直接实例化。
await glue.default({ module_or_path: wasmBytes });

// 经门面确认「编解码器就绪」（走 loader 真实路径：动态 import + 实例缓存命中）。
const { ensureLineupCodec } = await import('../src/core/lineupCodeCore.ts');
await ensureLineupCodec();
