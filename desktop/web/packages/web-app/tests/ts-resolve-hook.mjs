/**
 * 测试用 TypeScript 解析钩子（零依赖，Node 22.15+ 同步 registerHooks）。
 *
 * 背景：`node --test tests/*.test.ts` 依赖 Node 原生类型擦除运行 TS，但 Node 的 ESM
 * 解析器不做「无扩展名补全」，也不认识 tsconfig 的 paths 别名，故被测试模块一旦
 * 有运行时依赖（如 speedCompareCore → ../data/speedRanking）就会 ERR_MODULE_NOT_FOUND。
 *
 * 本钩子补两件事：
 *  1. 相对 specifier 无扩展名 → 依次尝试 .ts / .tsx / index.ts；
 *  2. 工作区别名 `@loyshowdown/shared-ui` → 直接指向 shared-ui 的 tokens 叶子模块
 *     （数据层对这些模块只消费 colors / tint 等令牌；指向 index.ts 会把 React 组件拉进来，
 *     而 Node 类型擦除不支持 JSX）。
 *
 * 用法：node --import ./tests/ts-resolve-hook.mjs --test tests/*.test.ts
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..'); // web-app/
const SHARED_UI_TOKENS = path.resolve(ROOT, '../shared-ui/src/theme/tokens.ts');
// 属性展示单一真相源（`typeColorMap` / `getTypeName`）：数据层（lineupCodeService 备注血脉名、
// multiConditionSearch 属性标签）会消费它；指向 index.ts 会把 React 组件拉进来（Node 类型擦除
// 不支持 JSX），故按叶子模块拼出等价出口。
const SHARED_UI_TYPECOLORS = path.resolve(ROOT, '../shared-ui/src/theme/typeColors.ts');

/** 工作区别名 → 实际源文件（仅覆盖数据层实际消费的符号） */
const ALIASES = {
  '@loyshowdown/shared-ui': SHARED_UI_TOKENS,
};

/** 虚拟模块 URL（多叶子模块合成的工作区别名出口） */
const SHARED_UI_SHIM = 'loy-shared-ui-shim:';
const SHARED_UI_LEAVES = [SHARED_UI_TOKENS, SHARED_UI_TYPECOLORS];

/** 无扩展名补全的候选顺序 */
const EXT_CANDIDATES = ['.ts', '.tsx'];

/**
 * Vite 注入的 `import.meta.env` 在裸 Node 下不存在（如 seedDataSource / assetPath 读取 BASE_URL）。
 * 统一在源码前注入 stub，`??=` 保证仅在缺失时兜底，不覆盖任何真实值。
 */
const VITE_ENV_STUB =
  "import.meta.env ??= { BASE_URL: '/', DEV: false, PROD: false, MODE: 'test', VITE_APP_BUILD_ID: 'test' };\n";

registerHooks({
  resolve(specifier, context, nextResolve) {
    const alias = ALIASES[specifier];
    if (alias) {
      // 多叶子模块合成出口（tokens + typeColors），见 SHARED_UI_LEAVES 注释
      return { url: SHARED_UI_SHIM, shortCircuit: true };
    }

    // JSON 导入：Vite 默认省略 import attribute，Node ESM 强制要求 `with { type: 'json' }`。
    // 数据层（i18n locales / seed 数据）经此补属性，使「服务层」模块也可在裸 Node 下跑测试。
    if (specifier.endsWith('.json')) {
      const resolved = nextResolve(specifier, context);
      return { ...resolved, importAttributes: { type: 'json' } };
    }

    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
      for (const ext of EXT_CANDIDATES) {
        const candidate = `${base}${ext}`;
        if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
      const indexCandidate = path.join(base, 'index.ts');
      if (existsSync(indexCandidate)) return { url: pathToFileURL(indexCandidate).href, shortCircuit: true };
    }

    // WASM 产物（wasm-bindgen web target 胶水）：`src/wasm/loader.ts` 动态
    // `import(`${import.meta.env.BASE_URL}wasm/<name>.js`)`；测试里 BASE_URL 被 stub 为 '/'，
    // 故 specifier = `/wasm/<name>.js` → 映射到 `public/wasm/`（与浏览器部署 /app/wasm/ 同源文件）。
    // 二进制（`_bg.wasm`）由 `tests/wasm-node-support.mjs` 读字节预置，不经 Node fetch。
    if (/^\/wasm\/[\w.-]+\.js$/.test(specifier)) {
      const candidate = path.join(ROOT, 'public', specifier.replace(/^\//, ''));
      if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
    }

    return nextResolve(specifier, context);
  },

  load(url, context, nextLoad) {
    if (url === SHARED_UI_SHIM) {
      const source = SHARED_UI_LEAVES.map((leaf) => `export * from '${pathToFileURL(leaf).href}';`).join('\n');
      return { format: 'module', source, shortCircuit: true };
    }
    if (url.startsWith('file:') && url.endsWith('.ts')) {
      const source = readFileSync(fileURLToPath(url), 'utf8');
      return { format: 'module-typescript', source: VITE_ENV_STUB + source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
