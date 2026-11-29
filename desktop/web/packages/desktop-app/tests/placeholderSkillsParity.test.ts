/**
 * ADR-351 表B B7（P3 Batch C，2026-11-17）· 技能占位名过滤**双端一致性测试**（node 侧）。
 *
 * fixture = `core/protocol-wire/tests/fixtures/placeholder_skill_names.json`（正反例
 * 名单单一真相源）：Rust 侧 `placeholder_skills.rs::b7_shared_fixture_parity` 用
 * include_str 校验同一文件。本测试校验 TS 实现（`src/lib/skillNameGuards.ts`，浮窗
 * InferencePage 回落面 + autoPoller 入口闸在用的纯 TS 单源）与 fixture 一致——
 * 两表任一端改判据都必须两侧同改同测，防三端副本漂移（L1-016）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isPlaceholderSkillName } from '../src/lib/skillNameGuards.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// desktop-app/tests → desktop-app → packages → web → desktop → repo 根。
const REPO = path.dirname(path.dirname(path.dirname(path.dirname(path.dirname(__dirname)))));
const FIXTURE = path.resolve(REPO, 'core', 'protocol-wire', 'tests', 'fixtures', 'placeholder_skill_names.json');

type Fixture = { placeholder: string[]; real: string[] };

function loadFixture(): Fixture {
  const raw = fs.readFileSync(FIXTURE, 'utf8');
  const parsed = JSON.parse(raw) as Partial<Fixture>;
  const placeholder = Array.isArray(parsed.placeholder) ? parsed.placeholder : [];
  const real = Array.isArray(parsed.real) ? parsed.real : [];
  assert.ok(placeholder.length > 0 && real.length > 0, 'fixture 两组样本不得为空');
  for (const n of [...placeholder, ...real]) {
    assert.equal(typeof n, 'string', 'fixture 样本必须是字符串');
  }
  return { placeholder, real };
}

test('B7 fixture：placeholder 名单全判占位（与 Rust 单表一致）', () => {
  const { placeholder } = loadFixture();
  for (const name of placeholder) {
    assert.equal(isPlaceholderSkillName(name), true, `应判占位：${name}`);
  }
});

test('B7 fixture：real 名单零误伤（与 Rust 单表一致）', () => {
  const { real } = loadFixture();
  for (const name of real) {
    assert.equal(isPlaceholderSkillName(name), false, `不得误伤：${name}`);
  }
});

test('B7 fixture：空值两档极性（null/空白 = 占位，Rust 同口径）', () => {
  assert.equal(isPlaceholderSkillName(null), true);
  assert.equal(isPlaceholderSkillName(undefined), true);
  assert.equal(isPlaceholderSkillName(''), true);
  assert.equal(isPlaceholderSkillName('   '), true);
});

test('B7 fixture：两组名单无交集（同一名字不得同时是正反例）', () => {
  const { placeholder, real } = loadFixture();
  const overlap = placeholder.filter((n) => real.includes(n));
  assert.deepEqual(overlap, [], `fixture 自相矛盾：${overlap.join('/')}`);
});
