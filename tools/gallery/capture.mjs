#!/usr/bin/env node
/**
 * 界面画廊采集（RM-OPS-004 / docs/ops/version-gallery-spec.md）
 *
 * 用法（仓库根执行）：
 *   # 先起本地服务（pnpm dev 或 dist preview），再采一版
 *   node tools/gallery/capture.mjs --out D:/_gallery_staging
 *   node tools/gallery/capture.mjs --out D:/_gallery_staging --themes light --viewports 1920x1080
 *   node tools/gallery/capture.mjs --out D:/_gallery_staging --dry-run      # 只打印矩阵
 *   node tools/gallery/capture.mjs --out D:/_gallery_staging --screen board=/   # 冒烟/自定义屏
 *
 * Git Bash 注意：以 `/` 开头的参数会被 MSYS 改写成 Windows 路径。--screen 支持省略前导斜杠
 * （`--screen pets=pets`），或执行前设 `MSYS_NO_PATHCONV=1`。
 *
 * 依赖：复用 tools/consistency 已安装的 playwright（不在本目录再装一份）。
 *
 * 确定性（同版本重跑哈希应稳定）：
 *   - reduced-motion + 注入 CSS 关闭所有动画/过渡/光标闪烁；
 *   - 等 document.fonts 完成、等 networkidle；
 *   - 隐藏滚动条，固定视口截图（默认非整页）。
 *
 * 主题：写 localStorage['loy.theme.v2'] = {packId:'builtin.mist', mode, overrides:{}}，
 * 并在 page 启动前注入（早于 theme-boot），保证首帧就是目标主题。
 *
 * 产物：
 *   <out>/<release_id>/web/<slug>-<theme>-<viewport>.png
 *   <out>/<release_id>/manifest.json        （含 sha256 / 失败清单）
 *   docs/gallery/index.json                 （版本索引，入 git；二进制进 NAS）
 *
 * 退出码：有失败屏 → 1（仍写 manifest，便于排查）；全部成功 → 0。
 */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { dirname, resolve, join, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../consistency/package.json', import.meta.url));
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const RELEASES_DIR = join(REPO, 'deploy/releases');
const DEFAULT_INDEX = join(REPO, 'docs/gallery/index.json');
const THEME_KEY = 'loy.theme.v2';
const THEME_PACK = 'builtin.mist';

/** 默认 10 屏（规格 §3）；可用 --screen slug=path 追加/覆盖 */
const DEFAULT_SCREENS = [
  ['home', '/'],
  ['pets', '/pets'],
  ['pet-detail', '/pets/2000001'],
  ['skills', '/skills'],
  ['calculator', '/calculator'],
  ['party', '/party'],
  ['data', '/data'],
  ['speed-ranking', '/speed-ranking'],
  ['type-chart', '/type-chart'],
  ['trait-rating', '/trait-rating'],
];

const args = process.argv.slice(2);
function flag(name) { return args.includes(`--${name}`); }
function opt(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}
function list(name, fallback) {
  const raw = opt(name, '');
  return raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : fallback;
}
function parseScreens() {
  const map = new Map(DEFAULT_SCREENS);
  args.forEach((a, i) => {
    if (a !== '--screen') return;
    const [slug, rawPath] = String(args[i + 1] || '').split('=');
    if (!slug) throw new Error('--screen 需要 slug=path');
    // Git Bash 会把以 / 开头的参数改写成 Windows 路径；允许省略前导斜杠，
    // 也接受 MSYS_NO_PATHCONV=1 的写法（路径原样以 / 开头）。
    const p = !rawPath ? '/' : (/^https?:/.test(rawPath) || rawPath.startsWith('/') ? rawPath : '/' + rawPath);
    map.set(slug.trim(), p);
  });
  return [...map.entries()];
}

function latestRelease() {
  const files = existsSync(RELEASES_DIR)
    ? require('node:fs').readdirSync(RELEASES_DIR).filter((f) => /^\d.*\.json$/.test(f)).sort()
    : [];
  if (!files.length) throw new Error(`没有发布 JSON：${RELEASES_DIR}`);
  return join(RELEASES_DIR, files.at(-1));
}

function readRelease() {
  const raw = opt('release', 'latest');
  const path = raw === 'latest' ? latestRelease() : resolve(REPO, raw);
  const data = JSON.parse(readFileSync(path, 'utf8'));
  if (!data.id) throw new Error(`发布 JSON 缺 id：${path}`);
  return { path, data };
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

async function main() {
  const out = opt('out', '');
  const screens = parseScreens();
  const themes = list('themes', ['light', 'dark']);
  const viewports = list('viewports', ['1920x1080', '390x844']).map((v) => {
    const [w, h] = v.split('x').map(Number);
    if (!w || !h) throw new Error(`视口格式应为 1920x1080：${v}`);
    return { width: w, height: h };
  });
  const baseUrl = opt('base-url', 'http://localhost:1421').replace(/\/$/, '');
  const index = opt('index', DEFAULT_INDEX);
  const fullPage = flag('full-page');
  const headed = flag('headed');

  const { data: release } = readRelease();
  if (!out) throw new Error('必须给 --out（素材是二进制，不默认写进仓库）');
  const outDir = resolve(out, release.id);
  if (outDir.startsWith(REPO + require('node:path').sep)) {
    console.warn('[warn] --out 在仓库内：素材可能被误提交（建议仓库外目录，上传 NAS 后即可删）');
  }

  const matrix = themes.flatMap((theme) => viewports.flatMap((vp) => screens.map(([slug, path]) => ({ slug, path, theme, vp }))));
  console.log(`[gallery] ${release.id} · commit=${release.release_commit || '—'} · ${matrix.length} 张（${screens.length} 屏 × ${themes.length} 主题 × ${viewports.length} 视口）`);
  console.log(`[gallery] base=${baseUrl} out=${outDir}`);
  if (flag('dry-run')) {
    matrix.forEach((m) => console.log(`  ${m.slug}-${m.theme}-${m.vp.width}x${m.vp.height}  ${m.path}`));
    return 0;
  }

  mkdirSync(join(outDir, 'web'), { recursive: true });
  const browser = await chromium.launch({ headless: !headed });
  const shots = [];
  const failed = [];

  for (const item of matrix) {
    const name = `${item.slug}-${item.theme}-${item.vp.width}x${item.vp.height}.png`;
    const file = join(outDir, 'web', name);
    const context = await browser.newContext({
      viewport: item.vp,
      deviceScaleFactor: 1,
      colorScheme: item.theme,
      reducedMotion: 'reduce',
      locale: 'zh-CN',
    });
    await context.addInitScript(({ key, pack, mode }) => {
      try {
        localStorage.setItem(key, JSON.stringify({ packId: pack, mode, overrides: {} }));
        localStorage.removeItem('loy.theme.snapshot');
      } catch { /* 首帧失败就交给 store 兜底 */ }
    }, { key: THEME_KEY, pack: THEME_PACK, mode: item.theme });
    const page = await context.newPage();
    try {
      const url = baseUrl + item.path;
      const resp = await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 });
      if (!resp || resp.status() >= 400) throw new Error(`HTTP ${resp ? resp.status() : 'no-response'}`);
      if (/\/login\b/.test(new URL(page.url()).pathname)) throw new Error('被重定向到登录页（需登录的页不采）');
      await page.addStyleTag({
        content: '*,*::before,*::after{animation:none!important;transition:none!important}'
          + 'html{scrollbar-width:none}body::-webkit-scrollbar{display:none}'
          + '*{caret-color:transparent!important}',
      });
      await page.evaluate(() => document.fonts?.ready ?? Promise.resolve()).catch(() => {});
      await page.waitForTimeout(350);
      await page.screenshot({ path: file, fullPage });
      shots.push({
        path: relative(outDir, file).split('\\').join('/'),
        bytes: statSync(file).size,
        sha256: sha256(file),
        slug: item.slug,
        url: item.path,
        theme: item.theme,
        viewport: `${item.vp.width}x${item.vp.height}`,
      });
      process.stdout.write('.');
    } catch (err) {
      failed.push({ slug: item.slug, url: item.path, theme: item.theme, viewport: `${item.vp.width}x${item.vp.height}`, reason: String(err.message || err) });
      process.stdout.write('x');
    } finally {
      await context.close();
    }
  }
  await browser.close();

  const manifest = {
    schema_version: 1,
    release_id: release.id,
    commit: release.release_commit || '',
    build_id: release.components?.web?.build_id || '',
    captured_at: new Date().toISOString(),
    base_url: baseUrl,
    shots,
    failed,
    nas_path: 'PENDING',
  };
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  if (index && index !== 'none') {
    const indexPath = isAbsolute(index) ? index : resolve(REPO, index);
    mkdirSync(dirname(indexPath), { recursive: true });
    const current = existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, 'utf8')) : { schema_version: 1, entries: [] };
    current.entries = (current.entries || []).filter((e) => e.release_id !== release.id);
    current.entries.push({
      release_id: release.id,
      commit: manifest.commit,
      build_id: manifest.build_id,
      shots: shots.length,
      failed: failed.length,
      nas_path: 'PENDING',
    });
    current.entries.sort((a, b) => a.release_id.localeCompare(b.release_id));
    writeFileSync(indexPath, JSON.stringify(current, null, 2) + '\n', 'utf8');
    console.log(`\n[gallery] 索引已更新：${relative(REPO, indexPath)}`);
  }

  console.log(`[gallery] 完成：${shots.length} 张 / 失败 ${failed.length}`);
  failed.forEach((f) => console.log(`  ✗ ${f.slug}-${f.theme}-${f.viewport}: ${f.reason}`));
  console.log(`[gallery] 产物：${join(outDir, 'manifest.json')}`);
  return failed.length ? 1 : 0;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error(`[gallery] 失败：${err.message}`);
  process.exit(2);
});
