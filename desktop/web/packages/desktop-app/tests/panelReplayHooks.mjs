/**
 * ADR-345 面板真值回放 · 模块解析钩子（`node --import` 先行加载）。
 *
 * node --test 没有 vite 的 resolve.alias，两件事在这里补：
 * 1. `@tauri-apps/api/core` / `@tauri-apps/api/event` → 本目录桩（见各桩文件头注释）；
 * 2. `@web/*` → `packages/web-app/src/*`（与 vite.config.ts 的 alias 同一映射，运行期版）。
 *
 * 只影响本进程的模块解析；不修改任何被测源码（协议真值链原样加载）。
 */
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEBAPP_SRC = path.resolve(__dirname, '..', '..', 'web-app', 'src');
const SEED_STUB_URL = pathToFileURL(path.join(__dirname, 'panelReplaySeedStub.mjs')).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@tauri-apps/api/core') {
      return {
        url: pathToFileURL(path.join(__dirname, 'panelReplayInvokeStub.mjs')).href,
        shortCircuit: true,
      };
    }
    if (specifier === '@tauri-apps/api/event') {
      return {
        url: pathToFileURL(path.join(__dirname, 'panelReplayEventStub.mjs')).href,
        shortCircuit: true,
      };
    }
    if (specifier.startsWith('@web/')) {
      const rest = specifier.slice('@web/'.length);
      for (const cand of [rest, `${rest}.ts`, `${rest}.tsx`, path.join(rest, 'index.ts')]) {
        try {
          const r = nextResolve(pathToFileURL(path.join(WEBAPP_SRC, cand)).href, context);
          if (r.url && r.url.endsWith('/web-app/src/data/seedDataSource.ts')) {
            return { url: SEED_STUB_URL, shortCircuit: true };
          }
          return r;
        } catch {
          /* 尝试下一候选 */
        }
      }
    }
    try {
      const r = nextResolve(specifier, context);
      // seedDataSource 顶层读 import.meta.env（vite 专属）→ 重定向到 node 桩
      //（同一数据文件/同一 fetch 通道，见 panelReplaySeedStub.mjs 头注释）。
      if (r.url && r.url.endsWith('/web-app/src/data/seedDataSource.ts')) {
        return { url: SEED_STUB_URL, shortCircuit: true };
      }
      return r;
    } catch (err) {
      // vite 风格无扩展名相对导入（源码内 './x' → './x.ts'）——node ESM 需补全。
      if (specifier.startsWith('.') && context.parentURL && !/\.[cm]?[jt]sx?$/i.test(specifier)) {
        const base = path.dirname(fileURLToPath(context.parentURL));
        for (const ext of ['.ts', '.tsx']) {
          const cand = path.resolve(base, specifier + ext);
          try {
            const r = nextResolve(pathToFileURL(cand).href, context);
            if (r.url && r.url.endsWith('/web-app/src/data/seedDataSource.ts')) {
              return { url: SEED_STUB_URL, shortCircuit: true };
            }
            return r;
          } catch {
            /* 尝试下一扩展名 */
          }
        }
      }
      throw err;
    }
  },
  load(url, context, nextLoad) {
    // vite 风格裸 import '*.json'（node 需要 import attributes）——转成等价 ESM 模块。
    // 只转应用源码内的 JSON；node_modules 的 CJS require('.json') 保持原生（曾误伤
    // mime-db/db.json：CJS 侧拿到 `export default` 直接语法错）。
    if (url.endsWith('.json') && !url.includes('node_modules')) {
      try {
        const data = JSON.parse(fs.readFileSync(fileURLToPath(url), 'utf8'));
        return { format: 'module', source: `export default ${JSON.stringify(data)};`, shortCircuit: true };
      } catch {
        /* 读/解析失败走默认（报错可见） */
      }
    }
    return nextLoad(url, context);
  },
});
