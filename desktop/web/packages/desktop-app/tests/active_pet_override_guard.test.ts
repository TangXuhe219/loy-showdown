/**
 * 出战名覆盖值（activePetOverride）写入口守卫（源文本断言）。
 *
 * 规则：名字与时间戳必须同生同灭——写走 setActivePetOverride（打时间戳），改名走
 * renameActivePetOverride（保留原时间戳），清走 clearActivePetOverride。任何绕过这三个
 * 入口的直写，都会让时间戳与名字脱钩：2026-12-13 实机有一处直写，读的时候被当成
 * 「已超时 1797137633s」立刻清掉，那一路出战位观察从不生效（issue #172 附带缺陷）。
 *
 * 为什么用源文本：这几个入口的运行时行为依赖浮窗/协议会话，headless 跑不到；
 * 源文本断言防「后续重构又加了一处直写而没人发现」。已知盲区（正则管不到，评审里应拦）：
 * 经别名引用写入（`const o = activePetOverride; o[side] = x`）、解构赋值写入
 * （`[activePetOverride[side]] = …`）、`Object.defineProperty`。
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
/** 点号写形态：`obj.my = x`（记录类型是 {my?, enemy?}，点号访问类型合法，必须一并守）。 */
const WRITE_DOT_RE = /\bactivePetOverride\.(?:my|enemy)\s*(?:=[^=]|\|\|=|\?\?=|&&=)/g;
/** 时间戳的写入形态（只在打时间戳的写入口里出现）。 */
const WRITE_AT_RE = /\bactivePetOverrideAt\[[^\]]+\]\s*(?:=[^=]|\|\|=|\?\?=|&&=)/g;
const WRITE_AT_DOT_RE = /\bactivePetOverrideAt\.(?:my|enemy)\s*(?:=[^=]|\|\|=|\?\?=|&&=)/g;
/** 删除形态：`delete obj[k]` 与 `Reflect.deleteProperty(obj, k)`（含点号形态）。 */
const DELETE_RE = /\b(?:delete\s+activePetOverride(?:At)?\[[^\]]+\]|Reflect\.deleteProperty\(\s*activePetOverride(?:At)?\s*,)/g;
const DELETE_DOT_RE = /\bdelete\s+activePetOverride(?:At)?\.(?:my|enemy)\b/g;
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
  assert.deepEqual(offensesOutside(allowed, [WRITE_RE, WRITE_DOT_RE, MUTATE_RE]), []);
});

test('activePetOverrideAt 的写入只在写入口（改名不续期、清除即删）', () => {
  assert.deepEqual(offensesOutside([bodyOf('setActivePetOverride')], [WRITE_AT_RE, WRITE_AT_DOT_RE]), []);
});

test('删除只出现在清除入口', () => {
  assert.deepEqual(offensesOutside([bodyOf('clearActivePetOverride')], [DELETE_RE, DELETE_DOT_RE]), []);
});

test('写入口必须仍打时间戳（把时间戳行删掉是本守卫要防的事故形态，必须红）', () => {
  const body = bodyOf('setActivePetOverride');
  assert.match(body, /\bactivePetOverride\[[^\]]+\]\s*=[^=]/, 'setActivePetOverride 必须写 activePetOverride');
  assert.match(body, /\bactivePetOverrideAt\[[^\]]+\]\s*=[^=]/, 'setActivePetOverride 必须同批写 activePetOverrideAt');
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
  // 点号写形态（记录类型是 {my?, enemy?}，类型合法的另一种写法）。
  assert.match('activePetOverride.my = x;', new RegExp(WRITE_DOT_RE.source));
  assert.match('activePetOverrideAt.enemy ??= x;', new RegExp(WRITE_AT_DOT_RE.source));
  assert.doesNotMatch('activePetOverride.my == x;', new RegExp(WRITE_DOT_RE.source), '比较不算写入');
  // 后 2 个是「整体改写」形态：只该被 MUTATE_RE 命中。
  const mutateSamples = [
    'Object.assign(activePetOverride, { my: x });',
    'Reflect.set(activePetOverride, side, name);',
  ];
  for (const s of mutateSamples) {
    assert.match(s, new RegExp(MUTATE_RE.source), `应当识别为整体改写：${s}`);
  }
  const delSamples = [
    'delete activePetOverride[side];',
    'Reflect.deleteProperty(activePetOverrideAt, side);',
  ];
  for (const s of delSamples) assert.match(s, new RegExp(DELETE_RE.source), `应当识别为删除：${s}`);
  assert.match('delete activePetOverrideAt.my;', new RegExp(DELETE_DOT_RE.source), '点号删除形态也要认得');
  // 比较不算写入。
  assert.doesNotMatch('if (activePetOverride[side] !== petName) {', new RegExp(WRITE_RE.source));
});

test('技能栏缓存按簇存取：旧的「ByEntity」命名不得复现', () => {
  assert.doesNotMatch(feed, /skillBarByEntity/);
  assert.match(feed, /const skillBarByCluster = new Map<number, number\[\]>\(\)/);
});

test('et=7 阵亡行不得拿击杀者/死者 id 查实体表（键空间混用 + 击杀者名当死者名）', () => {
  // ADR-453 D4：deadCasterId = dead_info 的 f1 = 击杀者 id（簇段空间 1..6/401..406）；
  // deadId（f2 死者 id）同样在簇段空间——两者查 entityToPet 都是键空间混用。
  assert.doesNotMatch(feed, /entityToPet\.get\(e\.(deadCasterId|deadId)\)/);
  assert.match(feed, /\[阵亡·跳过\] et=7/, 'et=7 通道必须保留留痕（阵亡真值单走 noteProtocolKill）');
});

test('ADR-104 增益随阵亡清在权威路径上执行（noteProtocolKill 必调 clearEffectsForPet）', () => {
  const body = bodyOf('noteProtocolKill');
  assert.match(body, /clearEffectsForPet\(/, 'et=7 分支退役后这里是唯一执行点');
});
