// smoke_viewmode 打包器（零依赖叶子模块直 bundle，无桩）。
// 运行：node build_smoke_viewmode.mjs && node smoke_viewmode.out.mjs
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const esbuildLibUrl = new URL(
  '../../../../node_modules/.pnpm/esbuild@0.25.0/node_modules/esbuild/lib/main.js',
  import.meta.url,
);
const { build } = await import(esbuildLibUrl);

const here = dirname(fileURLToPath(import.meta.url));
await build({
  entryPoints: [join(here, 'smoke_viewmode.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: join(here, 'smoke_viewmode.out.mjs'),
});
console.log('bundle ok');
