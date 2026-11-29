/**
 * 预缓存清单与预算守卫（ADR-425 D1）
 *
 * 为什么要有这组测试：预缓存从 592 项 / 7.68MB 掉到 9 项 / 651KB 这件事，
 * 靠「跑一次构建看看」无法防复发——真正的回归是「半年后有人又往清单里加一类资产」。
 * 这里把两条口径钉死：
 * 1. 清单 = index.html + 入口闭包 + 字体/manifest/favicon，页面 chunk / 图标 / 数据不进；
 * 2. 超过 16 项或 1MiB（传输估算）必须抛错（postbuild 不捕获 ⇒ 构建失败）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MAX_PRECACHE_BYTES,
  MAX_PRECACHE_ENTRIES,
  assertBudget,
  pickShellFiles,
} from '../scripts/precache-budget.mjs';

test('预缓存预算：入口壳规模内通过（9 项 / 651KB）', () => {
  assert.doesNotThrow(() =>
    assertBudget({ entries: 9, bytes: 651 * 1024, sizes: [] }),
  );
});

test('预缓存预算：字节超限必须抛错（构建失败）', () => {
  assert.throws(
    () =>
      assertBudget({
        entries: 9,
        bytes: MAX_PRECACHE_BYTES + 1,
        sizes: [{ rel: 'assets/index-x.js', wire: MAX_PRECACHE_BYTES + 1 }],
      }),
    /超预算/,
  );
});

test('预缓存预算：条数超限必须抛错（防止再按「所有 .js/.png」膨胀）', () => {
  assert.throws(
    () =>
      assertBudget({
        entries: MAX_PRECACHE_ENTRIES + 1,
        bytes: 1000,
        sizes: [{ rel: 'assets/Page-a.js', wire: 1000 }],
      }),
    /超预算/,
  );
});

test('预缓存清单：只留入口闭包与外壳件，页面 chunk / 图标 / 数据被排除', () => {
  const dir = mkdtempSync(join(tmpdir(), 'loy-precache-'));
  try {
    mkdirSync(join(dir, 'assets', 'icons'), { recursive: true });
    mkdirSync(join(dir, 'fonts'), { recursive: true });
    mkdirSync(join(dir, 'data'), { recursive: true });

    writeFileSync(
      join(dir, 'index.html'),
      [
        '<link rel="icon" href="/favicon.svg">',
        '<link rel="modulepreload" crossorigin href="/app/assets/vendor-BBB.js">',
        '<link rel="stylesheet" crossorigin href="/app/assets/index-CCC.css">',
        '<script type="module" crossorigin src="/app/assets/index-AAA.js"></script>',
      ].join('\n'),
    );
    for (const rel of [
      'assets/index-AAA.js',
      'assets/vendor-BBB.js',
      'assets/index-CCC.css',
      'assets/Page-DDD.js',
      'assets/icons/buff-E.png',
      'manifest.webmanifest',
      'favicon.svg',
      'data/pets.json',
      'sw.js',
      'version.json',
    ]) {
      writeFileSync(join(dir, rel), 'x');
    }

    assert.deepEqual(pickShellFiles(dir), [
      'assets/index-AAA.js',
      'assets/index-CCC.css',
      'assets/vendor-BBB.js',
      'favicon.svg',
      'index.html',
      'manifest.webmanifest',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
