#!/usr/bin/env node
/**
 * 页面一致规格断言引擎 · Android 适配器（uiautomator dump）
 *
 * 与 web 版 spec_check.mjs 共享同一份规格 JSON 与断言语义，
 * 定位层换成 uiautomator XML：Compose testTag → resource-id、text、content-desc、bounds。
 *
 * 两种模式：
 *   离线：--dump <uiautomator dump xml>（静态快照，仅断言当前可见状态）
 *   设备：--device（adb 实时：dump → 断言 → tap 切换 Tab → 重新 dump → 断言下一 Tab）
 *
 * 用法：
 *   node tools/consistency/spec_check_android.mjs \
 *     --spec temp_references/docs/consistency_specs/pet_detail_page.spec.json \
 *     --locators tools/consistency/locators/pet_detail_page.android.json \
 *     --dump android/verify/cur.xml --report tools/consistency/reports/pet_detail.android.json
 *   # 或
 *   node tools/consistency/spec_check_android.mjs --spec ... --locators ... --device
 *
 * 退出码：0 = 全部通过（或全部 skipped）；1 = 存在失败（CI 门禁用）。
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUiDump, matchNodes, checkRelation, summarize, printSummary } from './consistency_lib.mjs';

/* 脚本目录与项目根：CLI 参数路径锚定项目根（loy_showdown/），临时文件放 tools/consistency/ */
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');

/* ─────────────────────────── CLI ─────────────────────────── */
const args = process.argv.slice(2);
function argVal(name) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}
const SPEC_PATH = argVal('spec');
const LOCATORS_PATH = argVal('locators');
const DUMP_PATH = argVal('dump');
const REPORT_PATH = argVal('report');
const DEVICE_MODE = args.includes('--device');
const PLATFORM = 'android';
const res = (p) => (p ? resolve(ROOT, p) : p); // CLI 参数相对项目根解析

if (!SPEC_PATH || !LOCATORS_PATH || (!DUMP_PATH && !DEVICE_MODE)) {
  console.error('用法：spec_check_android.mjs --spec <spec.json> --locators <locators.json> [--dump <xml> | --device] [--report]');
  process.exit(2);
}

const spec = JSON.parse(readFileSync(res(SPEC_PATH), 'utf8'));
const locMap = JSON.parse(readFileSync(res(LOCATORS_PATH), 'utf8'));
const locators = locMap.locators ?? {};

if (locMap.platform !== PLATFORM) {
  console.error(`platform 不匹配：locators=${locMap.platform}`);
  process.exit(2);
}

const results = [];
function record({ id, type, category, pass, message, skipped = false }) {
  results.push({ id, type, category, pass, skipped, message: message ?? '' });
}
function locatorFor(id) {
  const l = locators[id];
  return l ? (typeof l === 'string' ? { sel: l } : l) : null;
}

/** 条件元素集合（layout sections 带 condition 的 ref） */
const conditionRefs = new Set();
for (const tab of spec.layout.tabs) {
  for (const s of tab.sections) if (s.condition) conditionRefs.add(s.ref);
}

/* ───────────── 跨滚动帧语义（设备模式） ─────────────
 * Compose 惰性列表只合成可见项，需滚动合并。合并后不同帧的 y 坐标
 * 相对各自视口，不可直接比较 → 节点记录 step（首次出现的帧序号），
 * 帧内容保存在 frames 供同帧关系重判。step 越小 = 越靠上（首次滑动
 * 方向为向下，内容自顶向下依次出现）。
 */
let frames = [];
let topNodes = null;

/** 从节点列表解析节点：返回 {found, box?, reason, step?} */
function resolveNode(nodes, id) {
  const l = locatorFor(id);
  if (!l) return { found: false, reason: 'no-locator' };
  const hit = matchNodes(nodes, l.sel)[0];
  if (!hit) return { found: false, reason: 'not-found' };
  if (!hit.box) return { found: false, reason: 'not-visible' };
  return { found: true, box: hit.box, step: hit.step ?? 0 };
}

/** Tabs：规格 label 顺序 vs dump 中可见 tab 文本（按 y 分组、x 排序） */
function assertTabs(nodes) {
  const specTabs = spec.layout.scaffold.find((s) => s.type === 'TabBar')?.tabs ?? [];
  const tabNodes = [];
  for (const t of specTabs) {
    const hit = matchNodes(nodes, `text=${t}`)[0];
    if (hit) tabNodes.push({ label: t, box: hit.box });
  }
  // 按 y（行）分组，组内按 x 排序 → 恢复顺序
  tabNodes.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const domTabs = tabNodes.map((t) => t.label);
  const same = specTabs.length === domTabs.length && specTabs.every((t, i) => t === domTabs[i]);
  record({
    id: 'tabs_labels',
    type: 'tabs',
    category: 'scaffold',
    pass: same,
    message: `规格 [${specTabs.join(' / ')}] vs dump [${domTabs.join(' / ')}]`,
  });
}

/** Element：Tab 范围内各引用元素存在（节点命中） */
function assertElements(nodes, tabId) {
  const tab = spec.layout.tabs.find((t) => t.id === tabId);
  for (const s of tab.sections) {
    const r = resolveNode(nodes, s.ref);
    const isCond = !!s.condition || conditionRefs.has(s.ref);
    if (r.reason === 'no-locator') {
      record({ id: `element:${s.ref}`, type: 'element', category: tabId, pass: false, skipped: true, message: '无 locator，未断言' });
      continue;
    }
    record({
      id: `element:${s.ref}`, type: 'element', category: tabId,
      pass: r.found, skipped: !r.found && isCond,
      message: r.found ? '存在' : (isCond ? `条件元素未出现（${s.condition}）` : `元素缺失（${r.reason}）`),
    });
  }
}

/** Order：区块按规格顺序递增（同帧用 y；跨帧用 step，先出现=在上） */
function assertOrder(nodes, tabId) {
  const tab = spec.layout.tabs.find((t) => t.id === tabId);
  const pairs = [];
  for (const s of tab.sections) {
    const r = resolveNode(nodes, s.ref);
    if (r.found) pairs.push({ ref: s.ref, y: r.box.y, step: r.step });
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
    let ok, msg;
    if (prev.step === cur.step) {
      ok = cur.y >= prev.y - 1;
      msg = ok ? `y ${prev.y} → ${cur.y}` : `${prev.ref}(y=${prev.y}) 应在 ${cur.ref}(y=${cur.y}) 之前`;
    } else {
      ok = cur.step >= prev.step;
      msg = ok
        ? `step ${prev.step}(y${prev.y}) → ${cur.step}(y${cur.y})`
        : `${prev.ref}(step=${prev.step}) 应在 ${cur.ref}(step=${cur.step}) 之前`;
    }
    record({
      id: `order:${prev.ref}_before_${cur.ref}`, type: 'order', category: tabId,
      pass: ok, message: msg,
    });
  }
}

/** Relation：位置/包含关系（复用 consistency_lib.checkRelation） */
function assertRelations(nodes, groupKey) {
  const group = spec.relationships[groupKey];
  if (!group) return;
  const baseNodes = topNodes && groupKey === 'scaffold' ? topNodes : nodes;
  for (const rel of group) {
    const aId = rel.a ?? rel.parent;
    const bId = rel.b ?? rel.child;
    if (rel.platform && !rel.platform.includes(PLATFORM)) continue;
    if (rel.type === 'sticky' || rel.type === 'floating_bottom_right') {
      record({ id: rel.id, type: 'relation', category: groupKey, pass: false, skipped: true, message: `关系类型 ${rel.type} Android v1 未实现` });
      continue;
    }
    // 涉及无语义容器锚点（如立绘信息卡容器）的关系 → 跳过
    const relIds = [aId, bId].filter(Boolean);
    if (relIds.some((id) => { const l = locatorFor(id); return l && l.relations_skip; })) {
      record({ id: rel.id, type: 'relation', category: groupKey, pass: false, skipped: true, message: `关系 ${rel.id} 涉及容器锚点 ${relIds.find((id) => locatorFor(id)?.relations_skip)}，Android uiautomator 无语义，跳过` });
      continue;
    }
    const ra = resolveNode(baseNodes, aId);
    const rb = bId ? resolveNode(baseNodes, bId) : null;
    if (!ra.found || (bId && !rb.found)) {
      const miss = !ra.found ? aId : bId;
      const missLoc = locatorFor(miss);
      // 锚点缺口（未定义 locator 或 Compose 图形元素无语义）→ 跳过而非失败，
      // 避免污染真实差异清单
      if (!missLoc || missLoc.skip_when_missing) {
        record({
          id: rel.id, type: 'relation', category: groupKey,
          pass: false, skipped: true,
          message: missLoc
            ? `锚点缺失（${miss} 无语义，待 Android 补 testTag/contentDescription 后断言）`
            : `无 locator 定义（${miss}），未断言`,
        });
        continue;
      }
      record({
        id: rel.id, type: 'relation', category: groupKey,
        pass: false, skipped: !!rel.condition,
        message: `无法定位 ${miss}（${ra.found ? rb.reason : ra.reason}）`,
      });
      continue;
    }
    // 跨滚动帧判定（设备模式多帧合并时才有意义）
    const crossFrame = frames.length > 0 && rb && rb.step !== ra.step;
    if (crossFrame) {
      if (rel.type === 'contains') {
        // 子元素首次出现的帧内，父容器必然可见（父先于子出现）→ 该帧重判
        const fa = matchNodes(frames[rb.step], locatorFor(aId).sel)[0];
        const fb = matchNodes(frames[rb.step], locatorFor(bId).sel)[0];
        if (!fa || !fb) {
          record({ id: rel.id, type: 'relation', category: groupKey, pass: false, skipped: true, message: `父元素不在子元素首次出现帧内（step ${rb.step}），包含关系无法跨帧判定` });
          continue;
        }
        const okC = checkRelation('contains', fa.box, fb.box);
        record({ id: rel.id, type: 'relation', category: groupKey, pass: okC, message: okC ? '成立' : '不成立' });
        continue;
      }
      if (rel.type === 'above' || rel.type === 'below') {
        const okC = rel.type === 'above' ? ra.step <= rb.step : ra.step >= rb.step;
        record({
          id: rel.id, type: 'relation', category: groupKey,
          pass: okC,
          message: okC ? `成立（step ${ra.step} vs ${rb.step}）` : `不成立（step ${ra.step} vs ${rb.step}）`,
        });
        continue;
      }
      // left_of / right_of / same_row：坐标跨帧无意义 → 跳过
      record({ id: rel.id, type: 'relation', category: groupKey, pass: false, skipped: true, message: `关系 ${rel.type} 跨滚动帧无法判定（step ${ra.step}/${rb.step}）` });
      continue;
    }
    const ok = checkRelation(rel.type, ra.box, rb.box);
    if (ok === null) {
      record({ id: rel.id, type: 'relation', category: groupKey, pass: false, skipped: true, message: `未知关系类型 ${rel.type}` });
      continue;
    }
    record({ id: rel.id, type: 'relation', category: groupKey, pass: ok, message: ok ? '成立' : '不成立' });
  }
}

/* ─────────────────────────── 模式与主流程 ─────────────────────────── */
let nodes;
let deviceDump = () => {};
let deviceTap = () => {};
let collectWithScroll = (times = 3) => []; // 设备模式滚动合并（默认空实现）

if (DEVICE_MODE) {
  // 设备模式：分步 dump（uiautomator → /sdcard → pull 本地），20s 超时 + 重试；支持 tap / swipe
  const dumpRaw = () => {
    const tmp = join(HERE, '_dump_tmp.xml');
    for (let i = 0; i < 5; i++) {
      try {
        execSync('adb shell uiautomator dump /sdcard/ui.xml', { encoding: 'utf8', timeout: 20000 });
        execSync(`adb pull /sdcard/ui.xml "${tmp}"`, { encoding: 'utf8', timeout: 15000 });
        const raw = readFileSync(tmp, 'utf8');
        if (raw.includes('<hierarchy')) return raw;
      } catch { /* 设备/uiautomator 瞬时不稳定，重试 */ }
    }
    throw new Error('uiautomator dump 连续失败');
  };
  deviceDump = () => parseUiDump(dumpRaw());
  // 注意：input tap 在部分 Compose 组件（如底部导航）上偶发无效，touchscreen 变体更可靠
  deviceTap = (x, y) => execSync(`adb shell input touchscreen tap ${Math.round(x)} ${Math.round(y)}`, { encoding: 'utf8', timeout: 15000 });

  // 滚动合并：向上滑动 N 次，每次 dump 去重合并（覆盖 Compose 惰性列表截断）。
  // 合并时记录每个节点首次出现的帧序号 step，并保留完整帧列表供同帧关系重判。
  collectWithScroll = (times = 3) => {
    frames = [];
    const merged = [];
    const seen = new Set();
    const addFrame = (frameNodes, step) => {
      for (const n of frameNodes) {
        const k = `${n.box.x},${n.box.y}|${n.text}|${n.resourceId}|${n.contentDesc}`;
        if (!seen.has(k)) {
          seen.add(k);
          merged.push({ ...n, step });
        }
      }
    };
    const f0 = deviceDump();
    if (!topNodes) topNodes = f0; // 仅首次（详情页顶部，appbar/tabbar 可见）；后续 Tab 不再覆盖
    frames.push(f0);
    addFrame(f0, 0);
    for (let i = 0; i < times; i++) {
      execSync('adb shell input swipe 600 1800 600 600 400', { encoding: 'utf8', timeout: 15000 });
      const f = deviceDump();
      frames.push(f);
      addFrame(f, frames.length - 1);
    }
    return merged;
  };
  nodes = collectWithScroll();
  console.log('[spec-check] 设备模式：滚动合并完成');
} else {
  nodes = parseUiDump(readFileSync(res(DUMP_PATH), 'utf8'));
}

console.log(`[spec-check] android · ${DEVICE_MODE ? 'adb 设备模式' : `dump ${DUMP_PATH}`}`);

// 汇总统计在断言完成后统一计算（此前放在断言前导致 total=0）
function calcSummary() {
  return { platform: PLATFORM, page: spec.meta.page_id, ...summarize(results), mode: DEVICE_MODE ? 'device' : 'dump' };
}
const failed = () => results.filter((r) => !r.pass && !r.skipped);
const skippedAll = () => results.filter((r) => r.skipped);

function writeReport() {
  if (!REPORT_PATH) return;
  const out = res(REPORT_PATH);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ summary: calcSummary(), results, generated_at: new Date().toISOString() }, null, 2), 'utf8');
  console.log(`[spec-check] 报告已写入 ${out}`);
}

try {
  // 1. Tabs（TabBar 仅在页面顶部可见，用首帧快照）
  assertTabs(topNodes ?? nodes);

  // 2. 逐 Tab：设备模式先 tap 切换再 dump；离线模式仅断言默认 Tab（其余 skipped）
  const firstTab = spec.layout.tabs[0];
  for (const tab of spec.layout.tabs) {
    if (DEVICE_MODE && tab !== firstTab) {
      const specLabel = tab.label;
      const domLabel = locMap.tabs?.spec_to_dom?.[specLabel] ?? specLabel;
      // 滚动合并不保证 Tab 栏可见（Android Tab 栏非 pinned）：切 Tab 前先滚回顶部
      for (let i = 0; i < 5; i++) {
        execSync('adb shell input swipe 600 600 600 1800 300', { encoding: 'utf8', timeout: 15000 });
      }
      const top = deviceDump();
      // 取 y 最小的匹配（TabBar 区），避免点到内容区同名文本
      const hits = matchNodes(top, `text=${domLabel}`).sort((a, b) => a.box.y - b.box.y);
      const hit = hits[0];
      if (hit) {
        deviceTap(hit.box.x + hit.box.width / 2, hit.box.y + hit.box.height / 2);
        nodes = collectWithScroll();
      } else {
        console.warn(`[spec-check] 未在顶部 dump 中找到 Tab『${domLabel}』，跳过切换`);
      }
      // 子导航预动作（配置 Tab 的"阵容"子 Tab）
      const pre = locMap.tab_pre_actions?.[specLabel];
      if (pre) {
        for (const action of pre) {
          const ah = matchNodes(nodes, action.sel)[0];
          if (ah) {
            deviceTap(ah.box.x + ah.box.width / 2, ah.box.y + ah.box.height / 2);
            nodes = collectWithScroll();
          }
        }
      }
    } else if (!DEVICE_MODE && tab !== firstTab) {
      // 离线模式：非默认 Tab 需交互，标注 skipped
      record({ id: `tab:${tab.id}`, type: 'tab', category: tab.id, pass: false, skipped: true, message: '离线 dump 模式不驱动 Tab 切换（--device 可完整断言）' });
      continue;
    }
    assertElements(nodes, tab.id);
    assertOrder(nodes, tab.id);
    assertRelations(nodes, tab.id);
  }

  // 3. scaffold 关系（顶部快照，appbar/tabbar 仅在顶部可见）
  assertRelations(topNodes ?? nodes, 'scaffold');
} catch (err) {
  console.error('[spec-check] 执行异常（已落盘部分报告）：', err.message);
  writeReport();
  process.exit(2);
}

writeReport();
printSummary(calcSummary(), failed(), skippedAll());
process.exit(failed().length ? 1 : 0);
