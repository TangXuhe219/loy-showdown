import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replayLookupKeys } from '../src/data/replayStore';

test('replayLookupKeys：云端纯数字 id 与助手局 gb_/floating_ 本机缓存键互通', () => {
  const id = '4036157875322623610';
  assert.deepEqual(replayLookupKeys(id), [id, `gb_${id}`, `floating_${id}`]);
  assert.deepEqual(replayLookupKeys(`gb_${id}`), [`gb_${id}`, id, `floating_${id}`]);
  assert.deepEqual(replayLookupKeys(`floating_${id}`), [`floating_${id}`, id, `gb_${id}`]);
});

test('replayLookupKeys：非数字/空值原样返回（不造前缀）', () => {
  assert.deepEqual(replayLookupKeys(''), []);
  assert.deepEqual(replayLookupKeys('  '), []);
  assert.deepEqual(replayLookupKeys('battle_abc'), ['battle_abc']);
  assert.deepEqual(replayLookupKeys('gb_notdigits'), ['gb_notdigits']);
});
