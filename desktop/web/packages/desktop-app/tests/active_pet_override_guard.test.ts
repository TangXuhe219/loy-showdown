/**
 * 出战名覆盖值（activePetOverride）写入口守卫（源文本断言）。
 *
 * 规则：名字与时间戳必须同生同灭——写走 setActivePetOverride（打时间戳），改名走
 * renameActivePetOverride（保留原时间戳），清走 clearActivePetOverride。任何绕过这三个
 * 入口的直写，都会让时间戳与名字脱钩：2026-12-13 实机有一处直写，读的时候被当成
 * 「已超时 1797137633s」立刻清掉，那一路出战位观察从不生效（issue #172 附带缺陷）。
 *
 * 为什么用源文本：这几个入口的运行时行为依赖浮窗/协议会话，headless 跑不到；
 * 源文本断言防「后续重构又加了一处直写而没人发现」。已知盲区（正则管不到）：经别名
 * 引用写入——那种改法在评审里应当被拦，这里不假装能兜住。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const feed = readFileSync(
  new URL('../src/lib/protocolTruthFeed.ts', import.meta.url),
  'utf8',
);

/** 对覆盖值的「写入」形态：`=`、`||=`、`??=`、`&&=`（`==` / `===` 比较不算）。 */
const WRITE_RE = /\bactivePetOverride\[[^\]]+\]\s*(?:=[^=]|\|\|=|\?\?=|&&=)/g;
/** 时间戳的写入形态（只在打时间戳的写入口里出现）。 */
const WRITE_AT_RE = /\bactivePetOverrideAt\[[^\]]+\]\s*(?:=[^=]|\|\|=|\?\?=|&&=)/g;
/** 删除形态：`delete obj[k]` 与 `Reflect.deleteProperty(obj, k)`。 */
const DELETE_RE = /\b(?:delete\s+activePetOverride(?:At)?\[[^\]]+\]|Reflect\.deleteProperty\(\s*activePetOverride(?:At)?\s*,)/g;
/** 整体改写形态：`Object.assign(obj, …)`、`Reflect.set(obj, …)`。 */
const MUTATE_RE = /\b(?:Object\.assign|Reflect\.set)\(\s*activePetOverride(?:At)?\b/g;

/** 取 `function <name>(` 起到顶格 `}` 止的函数体切片。 */
function bodyOf(name: string): string {
  const start = feed.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `找不到函数 ${name}`);
  const end = feed.indexOf('\n}', start);
  assert.ok(end > start, `函数 ${name} 的结束位置找不到顶格 }`);
  return feed.slice(start, end);
}

/** 全文件里命中任一 `res`、且不落在 `allowedBodies` 任一切片内的匹配。 */
function offensesOutside(allowedBodies: string[], res: readonly RegExp[]): string[] {
  const ranges = allowedBodies.map((b) => {
    const start = feed.indexOf(b);
    assert.ok(start >= 0, '切片在文件中找不到');
    return [start, start + b.length] as const;
  });
  const out: string[] = [];
  for (const re of res) {
    for (const m of feed.matchAll(re)) {
      const at = m.index ?? -1;
      if (!ranges.some(([s, e]) => at >= s && at < e)) out.push(m[0]);
    }
  }
  return out;
}

test('activePetOverride 的写入只出现在写入口与改名入口', () => {
  const allowed = [bodyOf('setActivePetOverride'), bodyOf('renameActivePetOverride')];
  assert.deepEqual(offensesOutside(allowed, [WRITE_RE, MUTATE_RE]), []);
});

test('activePetOverrideAt 的写入只在写入口（改名不续期、清除即删）', () => {
  assert.deepEqual(offensesOutside([bodyOf('setActivePetOverride')], [WRITE_AT_RE]), []);
});

test('删除只出现在清除入口', () => {
  assert.deepEqual(offensesOutside([bodyOf('clearActivePetOverride')], [DELETE_RE]), []);
});

test('三个入口的函数体切片互不重叠、都非空（切片失效会让上面的断言变成空转）', () => {
  const bodies = ['setActivePetOverride', 'renameActivePetOverride', 'clearActivePetOverride'].map(bodyOf);
  bodies.forEach((b, i) => {
    assert.ok(b.length > 40, `切片 ${i} 过短，疑似截断失效`);
    for (let j = i + 1; j < bodies.length; j += 1) {
      assert.ok(!b.includes(bodies[j]), `切片 ${i} 吞并了切片 ${j}`);
    }
  });
});

test('守卫正则自己认得各种直写形态（拿不到真源码就自测）', () => {
  // 前 4 个是「按索引写」形态：只该被 WRITE_RE 命中。
  const writeSamples = [
    'activePetOverride[side] = name;',
    'activePetOverride[side] ||= name;',
    'activePetOverride[side] ??= name;',
    'activePetOverride[side] &&= name;',
  ];
  for (const s of writeSamples) {
    assert.match(s, new RegExp(WRITE_RE.source), `应当识别为写入：${s}`);
  }
  // 后 2 个是「整体改写」形态：只该被 MUTATE_RE 命中。
  const mutateSamples = [
    'Object.assign(activePetOverride, { my: x });',
    'Reflect.set(activePetOverride, side, name);',
  ];
  for (const s of mutateSamples) {
    assert.match(s, new RegExp(MUTATE_RE.source), `应当识别为整体改写：${s}`);
  }
  const delSamples = ['delete activePetOverride[side];', 'Reflect.deleteProperty(activePetOverrideAt, side);'];
  for (const s of delSamples) assert.match(s, new RegExp(DELETE_RE.source), `应当识别为删除：${s}`);
  // 比较不算写入。
  assert.doesNotMatch('if (activePetOverride[side] !== petName) {', new RegExp(WRITE_RE.source));
});

test('技能栏缓存按簇存取：旧的「ByEntity」命名不得复现', () => {
  assert.doesNotMatch(feed, /skillBarByEntity/);
  assert.match(feed, /const skillBarByCluster = new Map<number, number\[\]>\(\)/);
});
