// smoke_10b 打包器（smoke_9a 口径：esbuild JS API + 相对路径 stub 重定向 + 裸包名 alias）。
// 与 9a 差异：assistantLineupFlow / randomSlotEvidence 打真模块（被测对象），
// teamStore/speedLineCore 走 10b 专属桩。运行：node build_smoke_10b.mjs && node smoke_10b.out.mjs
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

// 相对导入重定向（assistantAutoPoller/assistantLineupFlow 运行时依赖；按 import 尾段匹配）。
// assistantLineupFlow / randomSlotEvidence / assistantAutoPoller / recognitionPreview /
// battleFieldRecognition 为真模块（被测）；其余 runtime 依赖桩掉。
const relativeStubs = new Map([
  ['assistantCapture', stub('assistantCapture.mjs')],
  ['assistantOverlayBridge', stub10b('assistantOverlayBridge.mjs')],
  ['sceneDetector', stub('sceneDetector.mjs')],
  ['assistantBattleMirror', stub('assistantBattleMirror.mjs')],
  // 2026-10-19：首发分析装配层（wasm/analytics/图鉴数据链）冒烟不测，桩掉保持产物轻量。
  ['assistantStarterAnalysis', stub10b('assistantStarterAnalysis.mjs')],
  ['assistantTemplateUpdater', stub('assistantTemplateUpdater.mjs')],
  ['assistantEnemyConfigMatcher', stub('assistantEnemyConfigMatcher.mjs')],
  // 批1 · L-15 横幅高频通道（Tauri 抓帧 + 定时器编排，冒烟不测；桩掉防残留定时器拖住进程退出）
  ['assistantBannerWatch', stub('assistantBannerWatch.mjs')],
  // 2026-10-14 ADR-112 批解堵：wiki 兜底/培养参考链经 teamSync/MarkdownEditor 相对引入
  // 真实 seedDataSource（模块级 import.meta.env 崩 node）——相对导入同样桩掉。
  ['seedDataSource', stub10b('seedDataSource.mjs')],
]);

const stubPlugin = {
  name: 'smoke-10b-stubs',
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
  entryPoints: [join(here, 'smoke_10b.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: join(here, 'smoke_10b.out.mjs'),
  plugins: [stubPlugin],
  // 2026-10-14：Vite-ism 全局兜底——import.meta.env 在 node ESM 产物 = undefined，
  // 任何新链拉进带 Vite 环境变量的模块即崩（本轮 seedDataSource 相对导入第三次咬）。
  // define 一次消掉整类问题；BASE_URL='/' 与 Vite dev 语义一致。
  define: { 'import.meta.env.BASE_URL': '"/"' },
  alias: {
    '@tauri-apps/api/core': stub('tauri_core.mjs'),
    // 真实 sceneDetector（§3d 结算判据回归）：相对导入 './sceneDetector' 会命中 relativeStubs 的
    // 「脚本化场景队列」桩（assistantAutoPoller 依赖该桩），故经虚拟裸名直连真实文件——
    // 两个实例并存不冲突（真实实例仅被 §3d 引用，其 invoke 走同一 tauri_core 桩）。
    '@smoke/sceneDetectorReal': join(here, 'src', 'lib', 'sceneDetector.ts'),
    '@tauri-apps/api/event': stub10b('tauri_event.mjs'),
    i18next: stub('i18next.mjs'),
    // 埋点链桩（2026-09-21）：ADR-049 后 eventTracker 依赖链长出 axios ⇒ 动态 require('util')
    // 在 ESM 产物不可用；smoke 不测埋点，整体 no-op（smoke_10b_stubs/eventTracker.mjs）。
    '@web/service/eventTracker': stub10b('eventTracker.mjs'),
    // 同因：@web/api/coins 经 api/client 拉 axios；deductCoins no-op（coinsApi.mjs）。
    '@web/api/coins': stub10b('coinsApi.mjs'),
    // 同因（2026-10-07 补）：ADR-091 P2 的 pvpRecords 经 api/client 拉 axios（并行批引入
    // 后未跑本冒烟 ⇒ 既有账）；no-op 桩（smoke_9a_stubs/pvpRecords.mjs）。
    '@web/api/pvpRecords': stub('pvpRecords.mjs'),
    '@web/data/petCatalog': stub('web_data.mjs'),
    '@web/data/skillCatalog': stub('web_data.mjs'),
    // 2026-10-11 解堵：并行 ADR-093 批给 assistantAutoPoller 加静态 import ⇒ 真实模块
    // 模块级 import.meta.env.BASE_URL 在 node 产物崩（冒烟不测数据装载，桩返回空）。
    '@web/data/seedDataSource': stub10b('seedDataSource.mjs'),
    '@web/data/battleRecordStore': stub('web_data.mjs'),
    '@web/data/teamStore': stub10b('web_extra.mjs'),
    '@web/core/speedLineCore': stub10b('web_extra.mjs'),
    // 2026-10-16 F-84 批解堵：ADR-124 批（2026-10-15）新增导入拉进 axios（battleMeta 经
    // api/analytics、battleTurnRecorder 经 battleUploader）⇒ node ESM 产物崩；no-op 桩。
    '@web/data/battleMeta': stub10b('web_extra.mjs'),
    '@web/core/battleTurnRecorder': stub10b('web_extra.mjs'),
    '@web/core/teamToWasm': stub('teamToWasm.mjs'),
  },
  logLevel: 'warning',
  // 2026-10-28 解堵：CJS 依赖（form-data/util）在 esbuild ESM 产物缺 require。
  banner: {
    js: "import { createRequire as __loyCreateRequire } from 'module'; const require = __loyCreateRequire(import.meta.url);",
  },
});
console.log('bundle ok -> smoke_10b.out.mjs');
