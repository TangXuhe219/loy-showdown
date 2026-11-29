#!/usr/bin/env node
/**
 * 页面一致规格断言引擎（spec-driven structural diff）
 *
 * 以『页面一致规格』（temp_references/docs/consistency_specs/*.spec.json）为唯一判据，
 * 对指定平台的实际页面做结构级断言，输出 JSON 报告。
 * 设计原则：先断言后修复——未通过的条目即待修差异清单。
 *
 * 断言类型（v1）：
 *   tabs     — Tab 标签与顺序（规格 scaffold 的 tabs vs 实际 DOM，顺序敏感）
 *   element  — 元素存在且可见（locators 映射）
 *   order    — 区块顺序（规格 layout.tabs[i].sections 顺序 vs 实际 y 坐标）
 *   relation — 位置/包含关系（contains / above / below / left_of / right_of / same_row）
 *              其中 sticky / floating_bottom_right 标记为 skipped（v1 未实现）
 *
 * 条件元素：规格 section/relationship 带 condition 时，locator 未命中 → skipped（不判失败）。
 * 无 locator 的元素：跳过并在报告中标记 no-locator（视为未断言，不算通过）。
 *
 * 用法：
 *   node tools/consistency/spec_check.mjs \
 *     --spec temp_references/docs/consistency_specs/pet_detail_page.spec.json \
 *     --locators tools/consistency/locators/pet_detail_page.web.json \
 *     --url http://localhost:1421 \
 *     --report tools/consistency/reports/pet_detail.web.json
 *
 * 退出码：0 = 全部通过（或全部为 skipped）；1 = 存在失败（CI 门禁用）。
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { chromium } from 'playwright';

/* ─────────────────────────── CLI ─────────────────────────── */
const args = process.argv.slice(2);
function argVal(name) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}
const SPEC_PATH = argVal('spec');
const LOCATORS_PATH = argVal('locators');
const PLATFORM = argVal('platform') ?? 'web';
const BASE_URL = argVal('url') ?? 'http://localhost:1421';
const REPORT_PATH = argVal('report');
const HEADLESS = argVal('headless') !== 'false';

if (!SPEC_PATH || !LOCATORS_PATH) {
  console.error('用法：node spec_check.mjs --spec <spec.json> --locators <locators.json> [--url] [--report]');
  process.exit(2);
}

/* ─────────────────────────── 加载 ─────────────────────────── */
const spec = JSON.parse(readFileSync(resolve(SPEC_PATH), 'utf8'));
const locMap = JSON.parse(readFileSync(resolve(LOCATORS_PATH), 'utf8'));

if (locMap.page_id !== spec.meta.page_id) {
  console.error(`page_id 不匹配：spec=${spec.meta.page_id} locators=${locMap.page_id}`);
  process.exit(2);
}
if (locMap.platform !== PLATFORM) {
  console.error(`platform 不匹配：locators=${locMap.platform} 参数=${PLATFORM}`);
  process.exit(2);
}

/** 收集所有引用到的元素 id（layout sections + relationships a/b/parent/child） */
function collectElementIds() {
  const ids = new Set();
  for (const tab of spec.layout.tabs) {
    for (const s of tab.sections) ids.add(s.ref);
  }
  for (const group of Object.values(spec.relationships)) {
    for (const r of group) {
      if (r.a) ids.add(r.a);
      if (r.b) ids.add(r.b);
      if (r.parent) ids.add(r.parent);
      if (r.child) ids.add(r.child);
    }
  }
  return ids;
}
const allElementIds = collectElementIds();
const locators = locMap.locators ?? {};

/** 元素是否带条件（有 condition 且当前页面可能不满足） */
const conditionRefs = new Set();
for (const tab of spec.layout.tabs) {
  for (const s of tab.sections) if (s.condition) conditionRefs.add(s.ref);
}

/* ─────────────────────────── 断言收集 ─────────────────────────── */
const results = [];
function record({ id, type, category, pass, message, skipped = false }) {
  results.push({ id, type, category, pass, skipped, message: message ?? '' });
}
function locatorFor(id) {
  const l = locators[id];
  if (!l) return null;
  return typeof l === 'string' ? { sel: l } : l;
}

/* ─────────────────────────── Playwright 工具 ─────────────────────────── */
function boxOf(loc) {
  return loc.boundingBox(); // null = 不可见/不存在
}
async function resolveBox(page, id, scope) {
  const l = locatorFor(id);
  if (!l) return { found: false, reason: 'no-locator' };
  const root = scope ?? page;
  let el = root.locator(l.sel).first();
  if (!(await el.count())) return { found: false, reason: 'not-found' };
  const box = await boxOf(el);
  if (!box) return { found: false, reason: 'not-visible' };
  return { found: true, box, el };
}
async function locateVisible(page, id, scope) {
  const r = await resolveBox(page, id, scope);
  return r.found ? r.el : null;
}

/* ─────────────────────────── 断言执行 ─────────────────────────── */

/** Tabs：规格 label 顺序 vs DOM 实际顺序（无 Tab 页面跳过） */
async function assertTabs(page) {
  if (!locMap.tabs) return;
  const specTabs = spec.layout.scaffold.find((s) => s.type === 'TabBar')?.tabs ?? [];
  const bar = page.locator(locMap.tabs.bar_selector);
  const count = await bar.count();
  const domTabs = [];
  for (let i = 0; i < count; i++) {
    const t = (await bar.nth(i).innerText()).trim();
    if (t) domTabs.push(t);
  }
  const same = specTabs.length === domTabs.length && specTabs.every((t, i) => t === domTabs[i]);
  record({
    id: 'tabs_labels',
    type: 'tabs',
    category: 'scaffold',
    pass: same,
    message: `规格 [${specTabs.join(' / ')}] vs DOM [${domTabs.join(' / ')}]`,
  });
}

/** 点击指定规格 Tab（经 spec_to_dom 映射到实际 DOM 文案；无 Tab 页面跳过） */
async function clickTab(page, specLabel) {
  if (!locMap.tabs) return;
  const domLabel = locMap.tabs.spec_to_dom?.[specLabel] ?? specLabel;
  await page.locator(`${locMap.tabs.bar_selector}`, { hasText: domLabel }).first().click();
  // 等 React 完成条件渲染
  await page.waitForTimeout(300);
}

/** Element：某 Tab 范围内各引用元素存在且可见 */
async function assertElements(page, tabId, scope) {
  const tab = spec.layout.tabs.find((t) => t.id === tabId);
  for (const s of tab.sections) {
    const id = s.ref;
    const r = await resolveBox(page, id, scope);
    const isCond = !!s.condition || conditionRefs.has(id);
    if (r.reason === 'no-locator') {
      record({ id: `element:${id}`, type: 'element', category: tabId, pass: false, skipped: true, message: '无 locator，未断言' });
      continue;
    }
    if (!r.found) {
      record({
        id: `element:${id}`, type: 'element', category: tabId,
        pass: false, skipped: isCond,
        message: isCond ? `条件元素未出现（${s.condition}）` : `元素缺失（${r.reason}）`,
      });
      continue;
    }
    record({ id: `element:${id}`, type: 'element', category: tabId, pass: true, message: '存在且可见' });
  }
}

/** Order：区块 y 坐标按规格顺序递增 */
async function assertOrder(page, tabId, scope) {
  const tab = spec.layout.tabs.find((t) => t.id === tabId);
  const pairs = [];
  for (const s of tab.sections) {
    const r = await resolveBox(page, s.ref, scope);
    if (r.found) pairs.push({ ref: s.ref, y: r.box.y });
    else if (r.reason !== 'no-locator') {
      record({
        id: `order:${s.ref}`, type: 'order', category: tabId,
        pass: false, skipped: !!s.condition,
        message: `无法定位（${r.reason}），顺序无法校验`,
      });
    }
  }
  for (let i = 1; i < pairs.length; i++) {
    const prev = pairs[i - 1];
    const cur = pairs[i];
    // 容差 20px：同一行 flex 布局元素 y 可能抖动 ±数像素（如搜索框与按钮基线差异）；
    // 垂直排列的区块间距通常 ≥ 24px，不会误判
    const ok = cur.y >= prev.y - 20;
    record({
      id: `order:${prev.ref}_before_${cur.ref}`, type: 'order', category: tabId,
      pass: ok,
      message: ok ? `y ${prev.y} → ${cur.y}` : `${prev.ref}(y=${prev.y}) 应在 ${cur.ref}(y=${cur.y}) 之前`,
    });
  }
}

/** Relation：位置/包含关系（bounding box 比较） */
async function assertRelations(page, groupKey, scope) {
  const group = spec.relationships[groupKey];
  if (!group) return;
  for (const rel of group) {
    const aId = rel.a ?? rel.parent;
    const bId = rel.b ?? rel.child;
    if (rel.platform && !rel.platform.includes(PLATFORM)) continue;

    // v1 未实现的类型：标记 skipped
    if (rel.type === 'sticky' || rel.type === 'floating_bottom_right') {
      record({ id: rel.id, type: 'relation', category: groupKey, pass: false, skipped: true, message: `关系类型 ${rel.type} 的检查 v1 未实现` });
      continue;
    }

    const ra = await resolveBox(page, aId, scope);
    const rb = bId ? await resolveBox(page, bId, scope) : null;
    if (!ra.found || (bId && !rb.found)) {
      const miss = !ra.found ? aId : bId;
      record({
        id: rel.id, type: 'relation', category: groupKey,
        pass: false, skipped: !!rel.condition,
        message: `无法定位 ${miss}（${ra.found ? rb.reason : ra.reason}）`,
      });
      continue;
    }

    let pass = false;
    let msg = '';
    const A = ra.box;
    const B = rb.box;
    const overlapX = Math.min(A.x + A.width, B.x + B.width) - Math.max(A.x, B.x);
    const overlapY = Math.min(A.y + A.height, B.y + B.height) - Math.max(A.y, B.y);
    switch (rel.type) {
      case 'contains': {
        const withinX = A.x <= B.x + 1 && A.x + A.width >= B.x + B.width - 1;
        const withinY = A.y <= B.y + 1 && A.y + A.height >= B.y + B.height - 1;
        pass = withinX && withinY;
        msg = pass ? `${aId} 包含 ${bId}` : `${bId} 不在 ${aId} 内`;
        break;
      }
      case 'above':
        // b 在 a 之下（spec 语义：a 为参照，b 在其下方）；8px 容差吸收相邻元素 box 轻微重叠
        pass = A.y + A.height <= B.y + 9;
        msg = pass ? `${aId}(底 ${(A.y + A.height).toFixed(0)}) 在 ${bId}(顶 ${B.y.toFixed(0)}) 之上` : `垂直位置错误（${aId}底=${(A.y + A.height).toFixed(0)} ${bId}顶=${B.y.toFixed(0)}）`;
        break;
      case 'below':
        // a 在 b 之下（a 顶 >= b 底 + 容差；语义与 consistency_lib（Android）对齐：a 为关系主体）
        pass = A.y >= B.y + B.height - 9;
        msg = pass ? `${aId}(顶 ${A.y.toFixed(0)}) 在 ${bId}(底 ${(B.y + B.height).toFixed(0)}) 之下` : `垂直位置错误（${aId}顶=${A.y.toFixed(0)} ${bId}底=${(B.y + B.height).toFixed(0)}）`;
        break;
      case 'left_of':
        // a 在 b 之左（a 右 <= b 左 + 容差）
        pass = A.x + A.width <= B.x + 9;
        msg = pass ? `${aId}(右 ${(A.x + A.width).toFixed(0)}) 在 ${bId}(左 ${B.x.toFixed(0)}) 之左` : `水平位置错误（${aId}右=${(A.x + A.width).toFixed(0)} ${bId}左=${B.x.toFixed(0)}）`;
        break;
      case 'right_of':
        // a 在 b 之右（a 左 >= b 右 + 容差）
        pass = A.x >= B.x + B.width - 9;
        msg = pass ? `${aId}(左 ${A.x.toFixed(0)}) 在 ${bId}(右 ${(B.x + B.width).toFixed(0)}) 之右` : `水平位置错误（${aId}左=${A.x.toFixed(0)} ${bId}右=${(B.x + B.width).toFixed(0)}）`;
        break;
      case 'same_row':
        pass = overlapY > Math.min(A.height, B.height) * 0.5;
        msg = pass ? '同一行' : '不在同一行';
        break;
      default:
        record({ id: rel.id, type: 'relation', category: groupKey, pass: false, skipped: true, message: `未知关系类型 ${rel.type}` });
        continue;
    }
    record({ id: rel.id, type: 'relation', category: groupKey, pass, message: msg });
  }
}

/* ─────────────────────────── 主流程 ─────────────────────────── */
async function main() {
  const browser = await chromium.launch({ headless: HEADLESS });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const url = `${BASE_URL}${locMap.page_path ?? ''}`;
  console.log(`[spec-check] ${PLATFORM} · ${url}`);

  // 预置 localStorage（数据依赖页面的测试夹具，如队伍编辑页 /teams/:teamId）
  // locator 文件可声明 local_storage: { key: valueJson }，首次导航前注入。
  if (locMap.local_storage) {
    await page.addInitScript((data) => {
      for (const [k, v] of Object.entries(data)) localStorage.setItem(k, v);
    }, locMap.local_storage);
  }

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.locator(locMap.ready_selector).first().waitFor({ timeout: 20000 });
  console.log('[spec-check] 页面就绪');

  // 1. Tabs
  await assertTabs(page);

  // 2. 逐 Tab：元素 + 顺序 + 关系
  for (const tab of spec.layout.tabs) {
    await clickTab(page, tab.label);
    // 子导航预动作（如配置 Tab 的"阵容"子 Tab）：进入该 Tab 后先点击，再断言
    const pre = locMap.tab_pre_actions?.[tab.label];
    if (pre) {
      for (const action of pre) {
        const target = page.locator(action.sel).first();
        if (await target.count()) {
          await target.click();
          await page.waitForTimeout(150);
        }
      }
    }
    const scope = page.locator('body');
    await assertElements(page, tab.id, scope);
    await assertOrder(page, tab.id, scope);
    await assertRelations(page, tab.id, scope);
  }

  // 3. scaffold 关系（appbar/tabbar）在默认 Tab 下评估
  await assertRelations(page, 'scaffold', null);

  await browser.close();

  // 汇总
  const failed = results.filter((r) => !r.pass && !r.skipped);
  const passed = results.filter((r) => r.pass);
  const skipped = results.filter((r) => r.skipped);
  const summary = {
    platform: PLATFORM,
    page: spec.meta.page_id,
    url,
    total: results.length,
    passed: passed.length,
    failed: failed.length,
    skipped: skipped.length,
    pass_rate: results.length ? ((passed.length / results.length) * 100).toFixed(1) + '%' : 'n/a',
  };

  const report = { summary, results, generated_at: new Date().toISOString() };
  if (REPORT_PATH) {
    mkdirSync(dirname(resolve(REPORT_PATH)), { recursive: true });
    writeFileSync(resolve(REPORT_PATH), JSON.stringify(report, null, 2), 'utf8');
    console.log(`[spec-check] 报告已写入 ${REPORT_PATH}`);
  }

  console.log(`[spec-check] ✅ ${passed.length} 通过 / ❌ ${failed.length} 失败 / ⏭ ${skipped.length} 跳过`);
  if (failed.length) {
    console.log('\n── 失败清单 ──');
    for (const f of failed) console.log(`  ❌ [${f.category}] ${f.id} — ${f.message}`);
  }
  if (skipped.length) {
    console.log('\n── 跳过清单（条件/未实现，不计失败） ──');
    for (const s of skipped) console.log(`  ⏭ [${s.category}] ${s.id} — ${s.message}`);
  }

  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error('[spec-check] 执行异常：', err);
  process.exit(1);
});
