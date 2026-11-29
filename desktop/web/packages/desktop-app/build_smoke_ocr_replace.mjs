// smoke_ocr_replace 打包器（纯函数冒烟，零桩依赖：bannerOcrReplace/bannerFuzzyAlign 无 IO 链）。
// 运行：node build_smoke_ocr_replace.mjs && node smoke_ocr_replace.out.mjs
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// esbuild 未在本包依赖内：直连仓库根 .pnpm 内的 esbuild lib（ESM 不吃 NODE_PATH）
const esbuildLibUrl = new URL(
  '../../../../node_modules/.pnpm/esbuild@0.25.0/node_modules/esbuild/lib/main.js',
  import.meta.url,
);
const { build } = await import(esbuildLibUrl);

const here = dirname(fileURLToPath(import.meta.url));

await build({
  entryPoints: [`${here}/smoke_ocr_replace.ts`],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: `${here}/smoke_ocr_replace.out.mjs`,
  logLevel: 'error',
});
console.log('bundle ok');
