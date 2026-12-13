/**
 * 出战名覆盖值（activePetOverride）写入口守卫（源文本断言）。
 *
 * 规则：名字与时间戳必须同生同灭——写走 setActivePetOverride（打时间戳），改名走
 * renameActivePetOverride（保留原时间戳），清走 clearActivePetOverride。任何绕过这三个
 * 入口的直写，都会让时间戳与名字脱钩：2026-12-13 实机有一处直写，读的时候被当成
 * 「已超时 1797137633s」立刻清掉，那一路出战位观察从不生效（issue #172 附带缺陷）。
 *
 * 为什么用源文本：这几个入口的运行时行为依赖浮窗/协议会话，headless 跑不到；
 * 源文本断言防「后续重构又加了一处直写而没人发现」。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const feed = readFileSync(
  new URL('../src/lib/protocolTruthFeed.ts', import.meta.url),
  'utf8',
);

/** 取 `function <name>(` 起到顶格 `}` 止的函数体切片。 */
function bodyOf(name: string): string {
  const start = feed.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `找不到函数 ${name}`);
  const end = feed.indexOf('\n}', start);
  assert.ok(end > start, `函数 ${name} 的结束位置找不到顶格 }`);
  return feed.slice(start, end);
}

/** 全文件里命中 `re`、且不落在 `allowedBodies` 任一切片内的匹配。 */
function matchesOutside(allowedBodies: string[], re: RegExp): string[] {
  const ranges = allowedBodies.map((b) => {
    const start = feed.indexOf(b);
    assert.ok(start >= 0, '切片在文件中找不到');
    return [start, start + b.length] as const;
  });
  return [...feed.matchAll(re)]
    .filter((m) => {
      const at = m.index ?? -1;
      return !ranges.some(([s, e]) => at >= s && at < e);
    })
    .map((m) => m[0]);
}

test('activePetOverride 的赋值只出现在写入口与改名入口', () => {
  const allowed = [bodyOf('setActivePetOverride'), bodyOf('renameActivePetOverride')];
  assert.deepEqual(
    matchesOutside(allowed, /\bactivePetOverride\[[^\]]+\]\s*=[^=]/g),
    [],
  );
});

test('activePetOverrideAt 的赋值只在写入口（改名不续期、清除即删）', () => {
  assert.deepEqual(
    matchesOutside([bodyOf('setActivePetOverride')], /\bactivePetOverrideAt\[[^\]]+\]\s*=[^=]/g),
    [],
  );
});

test('delete 只出现在清除入口', () => {
  assert.deepEqual(
    matchesOutside([bodyOf('clearActivePetOverride')], /\bdelete activePetOverride(?:At)?\[[^\]]+\]/g),
    [],
  );
});

test('技能栏缓存按簇存取：旧的「ByEntity」命名不得复现', () => {
  assert.doesNotMatch(feed, /skillBarByEntity/);
  assert.match(feed, /const skillBarByCluster = new Map<number, number\[\]>\(\)/);
});
