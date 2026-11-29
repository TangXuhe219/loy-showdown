// smoke_f40f41 打包器（smoke_10b 口径：esbuild JS API + 相对路径 stub 重定向 + 裸包名 alias）。
// 被测真模块：protocolTruthFeed（attributeByCatalog）/ assistantAutoPoller（pickEnforceTargetSlot）；
// 其余运行时依赖桩掉（清单抄自 build_smoke_10b.mjs）。运行：node build_smoke_f40f41.mjs && node smoke_f40f41.out.mjs
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// esbuild 未在本包依赖内：直连仓库根 .pnpm 内的 esbuild lib（ESM 不吃 NODE_PATH）
const esbuildLibUrl = new URL(
  '../../../../node_modules/.pnpm/esbuild@0.25.0/node_modules/esbuild/lib/main.js',
  import.meta.url,
);
const { build } = await import(esbuildLibUrl);

const here = dirname(fileURLToPath(import.meta.url));
const stub = (name) => join(here, 'smoke_9a_stubs', name);
const stub10b = (name) => join(here, 'smoke_10b_stubs', name);

const relativeStubs = new Map([
  ['assistantCapture', stub('assistantCapture.mjs')],
  ['assistantOverlayBridge', stub10b('assistantOverlayBridge.mjs')],
  ['sceneDetector', stub('sceneDetector.mjs')],
  ['assistantBattleMirror', stub('assistantBattleMirror.mjs')],
  ['assistantTemplateUpdater', stub('assistantTemplateUpdater.mjs')],
  ['assistantEnemyConfigMatcher', stub('assistantEnemyConfigMatcher.mjs')],
  ['assistantBannerWatch', stub('assistantBannerWatch.mjs')],
  // 2026-10-19：首发分析装配层（wasm/analytics/图鉴数据链）冒烟不测。
  ['assistantStarterAnalysis', stub10b('assistantStarterAnalysis.mjs')],
]);

const stubPlugin = {
  name: 'smoke-f40f41-stubs',
  setup(buildApi) {
    buildApi.onResolve({ filter: /.*/ }, (args) => {
      if (args.kind !== 'import-statement') return undefined;
      if (args.path.startsWith('./') || args.path.startsWith('../')) {
        const tail = args.path.split('/').pop();
        if (relativeStubs.has(tail)) return { path: relativeStubs.get(tail) };
      }
      return undefined;
    });
  },
};

await build({
  entryPoints: [join(here, 'smoke_f40f41.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: join(here, 'smoke_f40f41.out.mjs'),
  plugins: [stubPlugin],
  // 2026-10-16 F-84 批解堵（与 10b 2026-10-14 同款，本套件未同步）：Vite-ism 全局兜底——
  // import.meta.env 在 node ESM 产物 = undefined，任何新链拉进带 Vite 环境变量的模块即崩
  //（本套件此前即断在 seedDataSource 模块级 BASE_URL）。
  define: { 'import.meta.env.BASE_URL': '"/"' },
  alias: {
    '@tauri-apps/api/core': stub('tauri_core.mjs'),
    '@tauri-apps/api/event': stub10b('tauri_event.mjs'),
    i18next: stub('i18next.mjs'),
    '@web/service/eventTracker': stub10b('eventTracker.mjs'),
    '@web/api/coins': stub10b('coinsApi.mjs'),
    '@web/api/pvpRecords': stub('pvpRecords.mjs'),
    '@web/data/petCatalog': stub('web_data.mjs'),
    '@web/data/skillCatalog': stub('web_data.mjs'),
    '@web/data/battleRecordStore': stub('web_data.mjs'),
    '@web/data/teamStore': stub10b('web_extra.mjs'),
    '@web/core/speedLineCore': stub10b('web_extra.mjs'),
    '@web/core/teamToWasm': stub('teamToWasm.mjs'),
    // 2026-10-16 F-84 批解堵（与 10b 同款）：seedDataSource 静态导入 + ADR-124 批新增导入
    //（battleMeta/battleTurnRecorder 经 api/analytics 拉 axios）——冒烟不测数据装载/上传链。
    '@web/data/seedDataSource': stub10b('seedDataSource.mjs'),
    '@web/data/battleMeta': stub10b('web_extra.mjs'),
    '@web/core/battleTurnRecorder': stub10b('web_extra.mjs'),
  },
  logLevel: 'warning',
  // 2026-10-28 解堵：CJS 依赖（form-data/util）在 esbuild ESM 产物缺 require。
  banner: {
    js: "import { createRequire as __loyCreateRequire } from 'module'; const require = __loyCreateRequire(import.meta.url);",
  },
});
console.log('bundle ok -> smoke_f40f41.out.mjs');
