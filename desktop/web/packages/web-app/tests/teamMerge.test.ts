/**
 * ADR-186 队伍跨端同步决策单测（纯函数）。
 *
 * 与 Android `TeamMergeTest` 同用例集（三端同规则）：
 * - 云端新 ⇒ 取云端；本地新 ⇒ 保留本地并上传；
 * - 只有云端变 ⇒ 取云端；
 * - 云端消失且本地自上次同步后没动过 ⇒ 跟随删除；
 * - 云端消失但本地新改过/从未同步 ⇒ 保留（不误删）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { decideMissingRemote, decideTeamMerge } from '../src/lib/teamMerge.ts';

const T0 = 1_000_000;
const MIN = 60_000;

test('cloud only → import', () => {
  assert.equal(
    decideTeamMerge({
      hasLocal: false,
      remoteToken: T0,
      localUpdatedAtSec: 0,
      isDirty: false,
      lastSyncLocalMs: 0,
      lastSyncRemoteMs: 0,
    }),
    'import',
  );
});

test('cloud changed after last sync → take-remote', () => {
  assert.equal(
    decideTeamMerge({
      hasLocal: true,
      remoteToken: T0 + 5 * MIN,
      localUpdatedAtSec: Math.floor((T0 + MIN) / 1000),
      isDirty: false,
      lastSyncLocalMs: T0 + MIN,
      lastSyncRemoteMs: T0,
    }),
    'take-remote',
  );
});

test('both changed, local newer → keep-local', () => {
  assert.equal(
    decideTeamMerge({
      hasLocal: true,
      remoteToken: T0 + 2 * MIN,
      localUpdatedAtSec: Math.floor((T0 + 6 * MIN) / 1000),
      isDirty: true,
      lastSyncLocalMs: T0,
      lastSyncRemoteMs: T0,
    }),
    'keep-local',
  );
});

test('both changed, cloud newer → take-remote', () => {
  assert.equal(
    decideTeamMerge({
      hasLocal: true,
      remoteToken: T0 + 9 * MIN,
      localUpdatedAtSec: Math.floor((T0 + 3 * MIN) / 1000),
      isDirty: true,
      lastSyncLocalMs: T0,
      lastSyncRemoteMs: T0,
    }),
    'take-remote',
  );
});

test('cloud unchanged → none (local dirty pushed later)', () => {
  assert.equal(
    decideTeamMerge({
      hasLocal: true,
      remoteToken: T0,
      localUpdatedAtSec: Math.floor((T0 + 3 * MIN) / 1000),
      isDirty: true,
      lastSyncLocalMs: T0,
      lastSyncRemoteMs: T0,
    }),
    'none',
  );
});

test('missing remote deletes untouched local', () => {
  assert.equal(
    decideMissingRemote({
      hasLocal: true,
      localUpdatedAtSec: Math.floor((T0 - MIN) / 1000),
      isDirty: false,
      lastSyncLocalMs: T0,
    }),
    'delete-local',
  );
});

test('missing remote keeps locally edited team', () => {
  assert.equal(
    decideMissingRemote({
      hasLocal: true,
      localUpdatedAtSec: Math.floor((T0 + MIN) / 1000),
      isDirty: true,
      lastSyncLocalMs: T0,
    }),
    'push-local',
  );
});

test('missing remote never deletes before first successful sync', () => {
  assert.equal(
    decideMissingRemote({
      hasLocal: true,
      localUpdatedAtSec: Math.floor((T0 - MIN) / 1000),
      isDirty: false,
      lastSyncLocalMs: 0,
    }),
    'none',
  );
});
