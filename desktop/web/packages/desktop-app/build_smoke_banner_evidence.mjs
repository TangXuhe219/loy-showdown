// smoke_banner_evidence 打包器（ADR-210 纯模块冒烟，零桩依赖：bannerEvidence 无 IO 链）。
// 运行：node build_smoke_banner_evidence.mjs && node smoke_banner_evidence.out.mjs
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
  entryPoints: [`${here}/smoke_banner_evidence.ts`],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: `${here}/smoke_banner_evidence.out.mjs`,
  logLevel: 'error',
});
console.log('bundle ok');
