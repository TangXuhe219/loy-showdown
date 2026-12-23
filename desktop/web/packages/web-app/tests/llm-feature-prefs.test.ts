/**
 * 按功能 LLM 模型 / 思考档偏好纯逻辑单测（2026-12-23 用户口径）。
 *
 * 锁口径：
 * - 功能自选 profileId 有效 → 用自选；否则回落全局当前 → 全局默认 → 首项 → null；
 * - 未选思考档 → 军师/深度讲解默认 off，其余跟随档案；功能自选（含 off）优先；
 * - 偏好按功能独立持久化（localStorage `loy_llm_feature_prefs_v1`），非法枚举/未知功能被清洗。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const backing = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => (backing.has(k) ? backing.get(k)! : null),
    setItem: (k: string, v: string) => void backing.set(k, String(v)),
    removeItem: (k: string) => void backing.delete(k),
  },
});

const prefs = await import('../src/stores/llmFeaturePrefsStore.ts');

type Profile = {
  id: string;
  name: string;
  protocol: 'anthropic_messages' | 'openai_chat' | 'openai_responses';
  model: string;
  endpoint: string;
  keyMasked: string;
  thinkingLevel: 'low' | 'medium' | 'high';
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
};
const mk = (id: string, thinkingLevel: Profile['thinkingLevel'], isDefault = false): Profile => ({
  id,
  name: id,
  protocol: 'openai_chat',
  model: 'm',
  endpoint: 'https://api.example.com/v1',
  keyMasked: 'sk-…',
  thinkingLevel,
  isDefault,
  createdAt: '',
  updatedAt: '',
});
const profiles = [mk('p1', 'low'), mk('p2', 'high', true), mk('p3', 'medium')] as never;

test('模型解析：功能自选有效 → 全局当前 → 全局默认 → 列表首项 → null', () => {
  assert.equal(prefs.resolveFeatureProfile('p3', profiles, 'p1')?.id, 'p3', '自选有效');
  assert.equal(prefs.resolveFeatureProfile('gone', profiles, 'p1')?.id, 'p1', '自选失效回当前');
  assert.equal(prefs.resolveFeatureProfile(undefined, profiles, null)?.id, 'p2', '无当前回默认');
  assert.equal(
    prefs.resolveFeatureProfile(undefined, [mk('px', 'low')] as never, null)?.id,
    'px',
    '无默认回首项',
  );
  assert.equal(prefs.resolveFeatureProfile(undefined, [], null), null, '无档案 null');
});

test('思考档：军师链默认 off；其余跟随档案；功能覆盖优先（含 off）', () => {
  assert.equal(
    prefs.resolveFeatureThinkingLevel('overlay_advisor', undefined, profiles[0] as never),
    'off',
  );
  assert.equal(
    prefs.resolveFeatureThinkingLevel('battle_advisor', undefined, profiles[0] as never),
    'off',
  );
  assert.equal(
    prefs.resolveFeatureThinkingLevel('team_gamescript', undefined, profiles[0] as never),
    'low',
    '跟随档案 thinkingLevel',
  );
  assert.equal(
    prefs.resolveFeatureThinkingLevel(
      'team_gamescript',
      { thinkingLevel: 'high' },
      profiles[0] as never,
    ),
    'high',
  );
  assert.equal(
    prefs.resolveFeatureThinkingLevel(
      'overlay_advisor',
      { thinkingLevel: 'medium' },
      profiles[0] as never,
    ),
    'medium',
    '功能自选可覆盖默认 off',
  );
  assert.equal(
    prefs.resolveFeatureThinkingLevel(
      'team_analysis',
      { thinkingLevel: 'off' },
      profiles[2] as never,
    ),
    'off',
  );
});

test('偏好按功能独立持久化，非法值清洗，不互相污染', () => {
  prefs.setFeatureProfile('team_gamescript', 'p2');
  prefs.setFeatureThinkingLevel('team_gamescript', 'medium');
  prefs.setFeatureProfile('counter_commentary', 'p1');
  prefs.setFeatureThinkingLevel('counter_commentary', 'off');

  assert.equal(prefs.getFeaturePref('team_gamescript').profileId, 'p2');
  assert.equal(prefs.getFeaturePref('team_gamescript').thinkingLevel, 'medium');
  assert.equal(prefs.getFeaturePref('counter_commentary').profileId, 'p1');
  assert.equal(prefs.getFeaturePref('counter_commentary').thinkingLevel, 'off');
  assert.equal(prefs.getFeaturePref('chat').profileId, undefined, '未设置的功能不串值');

  const raw = backing.get('loy_llm_feature_prefs_v1');
  assert.ok(raw, '已写入 localStorage');
  const parsed = JSON.parse(raw!) as Record<string, unknown>;
  assert.equal((parsed.team_gamescript as { profileId: string }).profileId, 'p2');
});

test('枚举校验：只接受 off/low/medium/high 与已知功能 id', () => {
  for (const ok of ['off', 'low', 'medium', 'high']) {
    assert.equal(prefs.isLlmRequestThinkingLevel(ok), true);
  }
  for (const bad of ['', 'none', 'max', 1, null, undefined]) {
    assert.equal(prefs.isLlmRequestThinkingLevel(bad), false);
  }
  assert.equal(prefs.isLlmFeatureId('battle_advisor'), true);
  assert.equal(prefs.isLlmFeatureId('unknown_feature'), false);
  assert.equal(prefs.isLlmFeatureId(''), false);
});
