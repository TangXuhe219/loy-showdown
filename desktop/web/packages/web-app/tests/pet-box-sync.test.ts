//! 精灵盒子自动同步决策（ADR-295 §二·十四）单测。
//!
//! 决策纯函数 `decideAutoUpload`：登录态 / uid / 完整性 / hash 水位 四闸。

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decideAutoUpload } from '../src/core/petBoxSync';
import type { PetBoxSnapshot } from '../src/api/petBox';

function snapshot(overrides: Partial<PetBoxSnapshot> = {}): PetBoxSnapshot {
  return {
    schema_version: 1,
    captured_at: '2026-11-06T12:00:00Z',
    source: { platform: 'windows', app_version: 'test', parser_rev: 'test' },
    game: { uid: '123456', account: '10000000001', name: '洛奕', uid_source: 'player_profile' },
    completeness: {
      status: 'complete',
      pets: 3,
      boxes: 1,
      placed: 3,
      unplaced: 0,
      slot_refs_missing: 0,
      missing: [],
    },
    field_table: { rev: 'assumed:v1' },
    content_hash: 'a'.repeat(64),
    pets: [],
    boxes: [],
    bag: null,
    ...overrides,
  };
}

const account = { id: 'acct-1' };

test('complete + 新 hash + 已登录 ⇒ upload', () => {
  assert.equal(decideAutoUpload(snapshot(), account, null), 'upload');
  assert.equal(decideAutoUpload(snapshot(), account, 'b'.repeat(64)), 'upload');
});

test('同 hash（水位未变）⇒ unchanged（服务端幂等，不重传）', () => {
  assert.equal(decideAutoUpload(snapshot(), account, 'a'.repeat(64)), 'unchanged');
});

test('未登录 ⇒ no-account（静默跳过，UI 提示登录后自动同步）', () => {
  assert.equal(decideAutoUpload(snapshot(), null, null), 'no-account');
});

test('缺 game.uid ⇒ no-uid（服务端契约要求 uid，不能传）', () => {
  const doc = snapshot({ game: { uid: null, account: null, name: null, uid_source: null } });
  assert.equal(decideAutoUpload(doc, account, null), 'no-uid');
});

test('partial（翻页中间态）⇒ 跳过自动上传，防抖动版本', () => {
  const doc = snapshot({
    completeness: {
      status: 'partial',
      pets: 1,
      boxes: 0,
      placed: 1,
      unplaced: 0,
      slot_refs_missing: 0,
      missing: ['box_layout'],
    },
  });
  assert.equal(decideAutoUpload(doc, account, null), 'partial');
});
