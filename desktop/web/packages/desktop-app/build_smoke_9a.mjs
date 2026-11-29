// smoke_9a 打包器（esbuild JS API：相对路径 stub 重定向 + 裸包名 alias）。
// 运行：node build_smoke_9a.mjs && node smoke_9a.out.mjs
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

// 相对导入重定向（assistantAutoPoller 内部依赖；按 import 尾段匹配）
const relativeStubs = new Map([
  ['assistantCapture', stub('assistantCapture.mjs')],
  ['assistantOverlayBridge', stub('assistantOverlayBridge.mjs')],
  ['sceneDetector', stub('sceneDetector.mjs')],
  ['assistantLineupFlow', stub('assistantLineupFlow.mjs')],
  ['assistantBattleMirror', stub('assistantBattleMirror.mjs')],
  ['assistantTemplateUpdater', stub('assistantTemplateUpdater.mjs')],
  ['assistantEnemyConfigMatcher', stub('assistantEnemyConfigMatcher.mjs')],
  // 批1 · L-15 横幅高频通道（Tauri 抓帧 + 定时器编排，冒烟不测；桩掉防残留定时器拖住进程退出）
  ['assistantBannerWatch', stub('assistantBannerWatch.mjs')],
  // 2026-10-16 F-84 批解堵（与 10b 2026-10-14 ADR-112 批同款，9a 侧未同步）：wiki 兜底/
  // 培养参考链经 teamSync/MarkdownEditor 相对引入真实 seedDataSource（模块级 import.meta.env
  // 崩 node）——相对导入同样桩掉。此前 9a 自该批起构建即断（本批发现并补齐）。
  ['seedDataSource', stub10b('seedDataSource.mjs')],
]);

const stubPlugin = {
  name: 'smoke-9a-stubs',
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
  entryPoints: [join(here, 'smoke_9a.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: join(here, 'smoke_9a.out.mjs'),
  plugins: [stubPlugin],
  // 2026-10-16 F-84 批解堵（与 10b 2026-10-14 同款，9a 侧未同步）：Vite-ism 全局兜底——
  // import.meta.env 在 node ESM 产物 = undefined，任何新链拉进带 Vite 环境变量的模块即崩。
  define: { 'import.meta.env.BASE_URL': '"/"' },
  alias: {
    '@tauri-apps/api/core': stub('tauri_core.mjs'),
    '@tauri-apps/api/event': stub('tauri_event.mjs'),
    i18next: stub('i18next.mjs'),
    '@web/data/petCatalog': stub('web_data.mjs'),
    '@web/data/skillCatalog': stub('web_data.mjs'),
    '@web/data/battleRecordStore': stub('web_data.mjs'),
    '@web/core/teamToWasm': stub('teamToWasm.mjs'),
    // 2026-10-16 F-84 批解堵（与 10b 2026-10-11 ADR-093 批同款，9a 侧未同步）：poller 静态
    // import seedDataSource ⇒ 真实模块模块级 import.meta.env 在 node 产物崩（冒烟不测数据装载）。
    '@web/data/seedDataSource': stub10b('seedDataSource.mjs'),
    // 埋点/扣币链桩（2026-09-21）：eventTracker 与 @web/api/coins 的依赖链长出 axios ⇒
    // 动态 require('util') 在 esbuild ESM 产物不可用；smoke 不测这两条链（桩与 10b 共用 10b 目录）。
    '@web/service/eventTracker': stub10b('eventTracker.mjs'),
    '@web/api/coins': stub10b('coinsApi.mjs'),
    // 2026-10-16 F-84 批解堵（与 10b 2026-10-07 同款，9a 侧未同步）：ADR-091 P2 的 pvpRecords
    // 经 api/client 拉 axios（并行批引入后 9a 未跑 ⇒ 既有账）。
    '@web/api/pvpRecords': stub('pvpRecords.mjs'),
    // 2026-10-16 F-84 批解堵（与 10b 同款）：teamStore/speedLineCore 相对引入链（同 10b 桩）。
    '@web/data/teamStore': stub10b('web_extra.mjs'),
    '@web/core/speedLineCore': stub10b('web_extra.mjs'),
    // 2026-10-16 F-84 批解堵：ADR-124 批新增导入拉进 axios（同 10b 桩；详见 web_extra 注释）。
    '@web/data/battleMeta': stub10b('web_extra.mjs'),
    '@web/core/battleTurnRecorder': stub10b('web_extra.mjs'),
  },
  logLevel: 'warning',
  // 2026-10-28 解堵：新链（pvpUploadQueue → api/client → axios）带 CJS 依赖（form-data/util），
  // esbuild ESM 产物的 __require 缺 require ⇒ 运行期 "Dynamic require of util is not supported"。
  // 给产物补 createRequire 兜住 CJS 依赖；冒烟不测这条 HTTP 链（调用仍由桩/不入路径控制）。
  banner: {
    js: "import { createRequire as __loyCreateRequire } from 'module'; const require = __loyCreateRequire(import.meta.url);",
  },
});
console.log('bundle ok -> smoke_9a.out.mjs');
