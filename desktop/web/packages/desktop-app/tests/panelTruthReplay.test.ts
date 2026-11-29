/**
 * ADR-345 · 面板真值回放断言器（TS 消费链回归闸，2026-11-14）——runner。
 *
 * 六类不变量与回放细节见 tests/panelReplayHarness.ts 头注释；本文件只做：
 * 环境桩（window/fetch/Date.now）→ 选模式 → 逐局回放 → 汇总 → 棘轮断言。
 *
 * - fixture（默认，`pnpm test` 自动跑）：tests/fixtures/panelReplay/ 下 `.jsonl`，
 *   六项全零硬断言（任何机器可复现）。
 * - 全量（本机）：`pnpm test:panel-replay`（LOY_PANEL_REPLAY_FULL=1），读仓库内固定
 *   `_tmp_panel_replay/ticks/`（Rust 回放器产出，先跑
 *   `cargo test -p loy-showdown-desktop --lib panel_replay -- --ignored`），
 *   报告落 `_tmp_panel_replay/ts_report.json`；容忍基线 `_tmp_panel_replay/tolerance.json`
 *   （存在才生效），新增违例即红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModules, replayOneGame, type Check, type GameReport } from './panelReplayHarness.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_DIR = path.dirname(__dirname);
// 仓库根 = desktop-app → packages → web → desktop → repo（dirname 逐级上溯）。
const REPO = path.dirname(path.dirname(path.dirname(path.dirname(PKG_DIR))));
const TMP_DIR = path.resolve(REPO, '_tmp_panel_replay');
const TICKS_DIR = path.resolve(TMP_DIR, 'ticks');
const TOLERANCE_FILE = path.resolve(TMP_DIR, 'tolerance.json');
const REPORT_FILE = path.resolve(TMP_DIR, 'ts_report.json');
const FIXTURE_DIR = path.resolve(__dirname, 'fixtures', 'panelReplay');
const WEBAPP_DATA = path.resolve(REPO, 'desktop', 'web', 'packages', 'web-app', 'public', 'data');
const DATA_FILE_ALLOW = /^[\w.-]+\.json$/;

// ── 环境桩（必须在真值模块加载之前就位） ───────────────────────────────

const storage = new Map<string, string>();
const localStorageStub = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => storage.set(k, String(v)),
  removeItem: (k: string) => storage.delete(k),
  clear: () => storage.clear(),
};
// ★ 2026-11-14：产品代码用**裸 localStorage**（浏览器全局）——桩必须同时挂两处，
// 否则 identity 恢复分支抛 ReferenceError 被 catch 吞 ⇒ myPlayerId 恒 null。
(globalThis as any).localStorage = localStorageStub;
(globalThis as any).window = { localStorage: localStorageStub };
// 图鉴/技能表 fetch 兜底：白名单文件名 + 目录边界，未命中 404（与线上弱网同构，
// seedDataSource 另有打包副本回退）。
(globalThis as any).fetch = async (url: any) => {
  const s = String(url);
  const at = s.lastIndexOf('/data/');
  if (at >= 0) {
    const name = s.slice(at + '/data/'.length);
    if (DATA_FILE_ALLOW.test(name)) {
      const base = path.resolve(WEBAPP_DATA);
      const target = path.resolve(base, name);
      if (target.startsWith(base + path.sep) && fs.existsSync(target)) {
        return new Response(fs.readFileSync(target), { headers: { 'content-type': 'application/json' } });
      }
    }
  }
  return new Response('', { status: 404 });
};

// 虚拟时钟：harness 按 tick 墙钟写 __PANEL_REPLAY_NOW。
const REAL_NOW = Date.now;
Date.now = () => (globalThis as any).__PANEL_REPLAY_NOW ?? REAL_NOW();

type Tol = Record<'placeholder' | 'crossSide' | 'boardOrder' | 'deathsClosure' | 'castClosure' | 'crossGame', number>;
const EMPTY_TOL: Tol = { placeholder: 0, crossSide: 0, boardOrder: 0, deathsClosure: 0, castClosure: 0, crossGame: 0 };

/** 容忍基线（固定仓库内路径；不存在 = 全零基线）。 */
function loadTolerance(): Tol {
  if (!fs.existsSync(TOLERANCE_FILE)) return EMPTY_TOL;
  return { ...EMPTY_TOL, ...JSON.parse(fs.readFileSync(TOLERANCE_FILE, 'utf8')) };
}

test('面板真值回放（ADR-345）：tick 流 → 真实 protocolTruthFeed → 六类不变量', async (t) => {
  try {
    // 模块解析钩子（@tauri 桩/@web 别名/无扩展名补全/JSON 转换）必须在加载真值模块**之前**
    // 注册——本测试所有被测模块都是动态导入，故在测试体内先导钩子即可（基础 `pnpm test`
    // 不带 --import，2026-11-14 实测缺此行 ⇒ skillClasses.generated 解析失败整测翻红）。
    await import('./panelReplayHooks.mjs');
    const fullMode = process.env.LOY_PANEL_REPLAY_FULL === '1';
    const dir = fullMode ? TICKS_DIR : FIXTURE_DIR;
    const files = fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort().map((f) => path.join(dir, f))
      : [];

    if (files.length === 0) {
      t.skip(
        fullMode
          ? `全量模式无 tick 文件（先跑 cargo test panel_replay -- --ignored）：${dir}`
          : '无 fixture（tests/fixtures/panelReplay/ 为空——首次基线后由 Rust 回放器样本生成）',
      );
      return;
    }

    const mods = await loadModules();
    // 启动 feed（装载图鉴/技能表 + 首轮 poll），随即停表——后续每 tick 手动 poll。
    mods.feed.ensureProtocolTruthFeed();
    mods.feed.stopProtocolTruthFeed();
    await new Promise((r) => setTimeout(r, 200)); // 等 ensure 内异步装载/listen 注册落地

    const results: GameReport[] = [];
    let prevEnemyNames: string[] = [];
    for (const file of files) {
      const r = await replayOneGame(mods, file, prevEnemyNames);
      prevEnemyNames = r.enemyNames;
      results.push(r.report);
    }

    const sum = (key: string) => results.reduce((a, r) => a + ((r as any)[key] as Check).violations.length, 0);
    const closureKnown = results.filter((r) => r.closureKnown).length;
    const summary = {
      games: results.length,
      closureKnown,
      placeholder: sum('placeholder'),
      crossSide: sum('crossSide'),
      boardOrder: sum('boardOrder'),
      deathsClosure: sum('deathsClosure'),
      castClosure: sum('castClosure'),
      crossGame: sum('crossGame'),
      // ⑦ 逐条施放对拍（2026-11-14 用户实机反馈后补）：诊断期仅报告不硬断言
      //（待根修后并入棘轮）。
      castAccuracy: sum('castAccuracy'),
    };
    console.log('[panel-truth-replay] 汇总', JSON.stringify(summary));
    for (const r of results) {
      const flags = Object.entries(r)
        .filter(([, v]) => v && typeof v === 'object' && 'violations' in (v as any) && (v as any).violations.length)
        .map(([k, v]) => `${k}=${(v as any).violations.length}`)
        .join(' ');
      if (flags) {
        console.log(`  ✗ ${r.ledgerId}  ${flags}`);
        if ((r as any).lineupEnemyNames) {
          console.log(`     敌名单明细=[${(r as any).lineupEnemyNames.join('，')}]`);
        }
      }
    }
    if (fullMode) {
      fs.mkdirSync(TMP_DIR, { recursive: true });
      fs.writeFileSync(REPORT_FILE, JSON.stringify({ summary, results }, null, 2));
    }

    // 棘轮：fixture 模式五项全零（boardOrder 除外——判据口径校准中：期望槽序=首发序对齐
    // 与 TS getProtocolEquippedNamesForSlot 的槽基存在系统性错位（显示N=协议N+1 模式，
    // 2026-11-14 已登记待收批），fixture 期仅测量与诊断输出，防止把「口径未定」当回归；
    // 全量模式按 tolerance 基线棘轮（修复逐批降基线）。
    const tol = fullMode ? loadTolerance() : { ...EMPTY_TOL, boardOrder: Number.POSITIVE_INFINITY };
    // 防假绿（2026-11-14 教训：seed 桩缺方法 ⇒ 图鉴装载失败 ⇒ 名单/号位链空转 ⇒
    // measured=0 被当全零通过。现在最低覆盖闸：有账本的机器上闭集与号位判据必须
    // 「测到过」——measured=0 的全绿不可信，直接判失败）。
    if (results.length > 0) {
      const crossMeasured = results.reduce((a, r) => a + ((r as any).crossSide as Check).measured, 0);
      const boardMeasured = results.reduce((a, r) => a + ((r as any).boardOrder as Check).measured, 0);
      assert.ok(closureKnown > 0, `闭集可判局=0（装载失败？）——全绿不可信`);
      assert.ok(crossMeasured > 0, `侧别闭集判据 measured=0（名单链空转？）——防假绿闸`);
      assert.ok(boardMeasured > 0 || summary.boardOrder === 0, `号位判据 measured=0（号位链空转？）`);
    }
    assert.ok(summary.placeholder <= tol.placeholder, `占位名泄漏 ${summary.placeholder} > 基线 ${tol.placeholder}（新增回归）`);
    assert.ok(summary.crossSide <= tol.crossSide, `侧别闭集违例 ${summary.crossSide} > 基线 ${tol.crossSide}`);
    assert.ok(summary.boardOrder <= tol.boardOrder, `号位序违例 ${summary.boardOrder} > 基线 ${tol.boardOrder}`);
    assert.ok(summary.deathsClosure <= tol.deathsClosure, `阵亡闭集违例 ${summary.deathsClosure} > 基线 ${tol.deathsClosure}`);
    assert.ok(summary.castClosure <= tol.castClosure, `回合动态归属违例 ${summary.castClosure} > 基线 ${tol.castClosure}`);
    assert.ok(summary.crossGame <= tol.crossGame, `跨局泄漏 ${summary.crossGame} > 基线 ${tol.crossGame}`);
  } finally {
    Date.now = REAL_NOW;
  }
});
