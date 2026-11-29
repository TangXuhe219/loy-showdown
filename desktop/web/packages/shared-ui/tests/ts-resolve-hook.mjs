/**
 * shared-ui 测试用 TypeScript 解析钩子（零依赖，Node 22.15+ 同步 registerHooks）。
 *
 * 背景：`node --test tests/*.test.ts` 靠 Node 原生类型擦除跑 TS，但 Node 的 ESM 解析器
 * 不做「无扩展名补全」，故被测模块里的 `import { spacing } from '../theme/tokens'`
 * 会 ERR_MODULE_NOT_FOUND（与 web-app/tests/ts-resolve-hook.mjs 同因同解）。
 *
 * 本钩子只补一件事：相对 specifier 无扩展名 → 依次尝试 .ts / .tsx / index.ts。
 * 用法：node --import ./tests/ts-resolve-hook.mjs --test tests/*.test.ts
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

/** 无扩展名补全的候选顺序 */
const EXT_CANDIDATES = ['.ts', '.tsx'];

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
      for (const ext of EXT_CANDIDATES) {
        const candidate = `${base}${ext}`;
        if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
      const indexCandidate = path.join(base, 'index.ts');
      if (existsSync(indexCandidate)) return { url: pathToFileURL(indexCandidate).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
