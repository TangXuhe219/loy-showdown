// 导航脚本 v3：逐步点击 + 验证目标特征（失败即打印当前页诊断）
// 路径：首页 → 查询 Tab → 精灵图鉴 → 第一只精灵（详情页）
// 可靠性：每次 tap 前实时 dump 定位；tap 后验证目标出现；失败自动重试
//（应对真机窗口高度抖动导致坐标漂移）
import { execSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUiDump, matchNodes } from './consistency_lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)); // tools/consistency
const TMP = join(HERE, '_dump_tmp.xml');
const LIVE = join(HERE, 'pet_detail_live.xml');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 日志：同时输出到终端与 nav.log（规避 shell 重定向不可靠问题） */
const LOG = [];
function log(msg) { console.log(msg); LOG.push(msg); }
function dumpLog() { writeFileSync(join(HERE, 'nav.log'), LOG.join('\n') + '\n', 'utf8'); }

function dumpRaw() {
  for (let i = 0; i < 3; i++) {
    try {
      execSync('adb shell uiautomator dump /sdcard/ui.xml', { encoding: 'utf8', timeout: 20000 });
      execSync(`adb pull /sdcard/ui.xml "${TMP}"`, { encoding: 'utf8', timeout: 15000 });
      const raw = readFileSync(TMP, 'utf8');
      if (raw.includes('<hierarchy')) return raw;
    } catch { /* 重试 */ }
  }
  throw new Error('dump 连续失败');
}
function dumpNodes() { return parseUiDump(dumpRaw()); }
function textsOf(nodes) { return nodes.map((n) => n.text).filter(Boolean); }
// 注意：input tap 在部分 Compose 组件（如底部导航）上偶发无效，
// touchscreen 变体更可靠，统一使用后者
function tap(box) { execSync(`adb shell input touchscreen tap ${Math.round(box.x + box.width / 2)} ${Math.round(box.y + box.height / 2)}`, { encoding: 'utf8', timeout: 15000 }); }

/**
 * 循环「实时定位 clickText → tap → 等 verifyText 出现」直到成功。
 * 若 clickText 已存在（无需点击）直接返回；返回命中后的节点列表。
 */
async function clickUntil(nodes, clickText, verifyText, note, { bottomFirst = false } = {}) {
  for (let attempt = 0; attempt < 10; attempt++) {
    nodes = dumpNodes();
    if (matchNodes(nodes, `text=${verifyText}`)[0]) return nodes; // 目标已达成
    let hits = matchNodes(nodes, `text=${clickText}`);
    if (bottomFirst) hits = [...hits].sort((a, b) => b.box.y - a.box.y); // 底部导航取 y 最大
    const target = hits[0];
    if (!target) {
      log(`✗ 未找到『${clickText}』（${note}）；当前页: ${JSON.stringify(textsOf(nodes).slice(0, 30))}`);
      return null;
    }
    tap(target.box);
    log(`✓ 点击『${clickText}』（${note}）第 ${attempt + 1} 次`);
    // 等 verifyText 出现（最多 4 次 × 1.5s）
    let done = false;
    for (let i = 0; i < 4; i++) {
      await sleep(1500);
      const cur = dumpNodes();
      if (matchNodes(cur, `text=${verifyText}`)[0]) { nodes = cur; done = true; break; }
    }
    if (done) return nodes;
  }
  const cur = dumpNodes();
  log(`✗ 点击『${clickText}』后未出现『${verifyText}』；当前页: ${JSON.stringify(textsOf(cur).slice(0, 30))}`);
  return null;
}

// 重置
log('重置：重启 App…');
execSync('adb shell am force-stop com.loyshowdown.app');
execSync('adb shell am start -n com.loyshowdown.app/.MainActivity');
await sleep(10000);

let nodes = dumpNodes();
log(`首页 texts: ${JSON.stringify(textsOf(nodes).slice(0, 20))}`);

// 1. 点底部导航"查询"进入查询 Hub（取 y 最大的『查询』匹配）
nodes = await clickUntil(nodes, '查询', '精灵图鉴', '首页 → 查询 Hub', { bottomFirst: true });
if (!nodes) { dumpLog(); process.exit(1); }

// 2. 精灵图鉴 → 列表（verify 用 #001：图鉴列表首行编号）
nodes = await clickUntil(nodes, '精灵图鉴', '#001', '查询 Hub → 图鉴入口');
if (!nodes) { dumpLog(); process.exit(1); }

// 3. 第一只精灵 → 详情页（verify 用 Tab 标签『资料』）
nodes = await clickUntil(nodes, '#001', '资料', '图鉴列表 → 详情页');
if (!nodes) { dumpLog(); process.exit(1); }

log('=== 已进入详情页，保存 dump ===');
writeFileSync(LIVE, dumpRaw(), 'utf8');
log('done');
dumpLog();
