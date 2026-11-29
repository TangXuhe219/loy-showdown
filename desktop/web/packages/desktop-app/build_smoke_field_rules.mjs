// smoke_field_rules 打包器（smoke_10b 口径：esbuild JS API + 相对路径 stub 重定向）。
// 只测 battleFieldRecognition 纯解析（用户口径四规则闸门），全部依赖桩掉。
// 运行：node build_smoke_field_rules.mjs && node smoke_field_rules.out.mjs
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const esbuildLibUrl = new URL(
  '../../../../node_modules/.pnpm/esbuild@0.25.0/node_modules/esbuild/lib/main.js',
  import.meta.url,
);
const { build } = await import(esbuildLibUrl);

const here = dirname(fileURLToPath(import.meta.url));
const depStub = join(here, 'smoke_field_rules_stubs', 'deps.mjs');
const relativeStubs = new Map([
  ['recognitionPreview', depStub],
  ['digitTemplates', depStub],
  ['battleBannerParser', depStub],
  ['assistantBattleMirror', depStub],
  ['assistantProtocolSeam', depStub],
  ['protocolTruthFeed', depStub],
]);

const stubPlugin = {
  name: 'smoke-field-rules-stubs',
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
  entryPoints: [join(here, 'smoke_field_rules.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: join(here, 'smoke_field_rules.out.mjs'),
  plugins: [stubPlugin],
  alias: {
    '@tauri-apps/api/core': join(here, 'smoke_9a_stubs', 'tauri_core.mjs'),
  },
});
console.log('bundle ok');
