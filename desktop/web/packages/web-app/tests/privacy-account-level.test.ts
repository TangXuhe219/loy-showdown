/**
 * 隐私同意「账号级」与开关云同步单测（ADR-568）
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/privacy-account-level.test.ts
 *
 * 背景：此前重同意判据用**本机 localStorage 的 policy_version**（换浏览器/换端必弹）、
 * 对局总结/赛后补两开关只存本机（换端不一致）。ADR-568 改为服务端账号级：
 * - 版本：GET /settings/privacy-consent 回 `policy_version`，判据 = 已同意 && 服务端版本 ≠ 当前；
 *   旧服务端不回字段 → 回退本地缓存（不恶化）；
 * - 开关：PATCH /settings/preferences per-key 时间戳 LWW（值 + 时间戳同批落库）。
 *
 * 覆盖：
 * - 纯函数：computeNeedsReconsent / resolveServerPolicyVersion / resolveBattleSettingLww；
 * - store 级：fetchConsent 服务端权威（含旧服务端字段缺席回退）、setConsent 提交当前版本、
 *   撤回清空版本、开关 setter 打时间戳并云推送。
 *
 * ✅ 符合 L2-004（核心判定可脱离平台独立单测）
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

// 内存 localStorage 桩（node 无实现；必须在动态 import 被测模块前就位）
const ls = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => ls.get(k) ?? null,
  setItem: (k: string, v: string) => {
    ls.set(k, v);
  },
  removeItem: (k: string) => {
    ls.delete(k);
  },
  clear: () => ls.clear(),
  key: (i: number) => [...ls.keys()][i] ?? null,
  get length() {
    return ls.size;
  },
};

const consent = await import('../src/stores/privacyConsentStore.ts');
const sync = await import('../src/core/battleSettingsSync.ts');
const { settingsApi } = await import('../src/api/settings.ts');
const { useBattleSettingsStore } = await import('../src/stores/battleSettingsStore.ts');

const CURRENT = consent.PRIVACY_POLICY_VERSION;
const ACCESS_TOKEN_KEY = 'loy_web_access_token';
const CONSENT_CACHE_KEY = 'loy_web_privacy_consent';

// ── 纯函数 ──────────────────────────────────────────────────────────────────

test('computeNeedsReconsent：已同意且版本 ≠ 当前才需要重弹', () => {
  assert.equal(consent.computeNeedsReconsent(true, null), true, '无版本记录 → 弹');
  assert.equal(consent.computeNeedsReconsent(true, '2026-01-01-v1'), true, '旧版本 → 弹');
  assert.equal(consent.computeNeedsReconsent(true, CURRENT), false, '当前版本 → 不弹');
  assert.equal(consent.computeNeedsReconsent(false, null), false, '未同意 → 门不出现（由 consented 决定）');
  assert.equal(consent.computeNeedsReconsent(true, null, 'other-current'), true, '可注入当前版本做跨版本判定');
});

test('resolveServerPolicyVersion：服务端字段为准；字段缺席（旧服务端）回退本地缓存', () => {
  assert.equal(consent.resolveServerPolicyVersion({ policy_version: CURRENT }, 'stale'), CURRENT, '服务端有值用服务端');
  assert.equal(consent.resolveServerPolicyVersion({ policy_version: null }, 'stale'), null, '服务端显式 null（同意过但无版本）→ 不是本地说了算');
  assert.equal(consent.resolveServerPolicyVersion({}, 'stale'), 'stale', '字段缺席（旧服务端）→ 回退本地缓存');
  assert.equal(consent.resolveServerPolicyVersion({}, null), null, '字段缺席且本地无缓存 → null');
});

test('resolveBattleSettingLww：per-key 时间戳 LWW（云端有记录优先于从未设置的本地）', () => {
  const { resolveBattleSettingLww } = sync;
  assert.equal(resolveBattleSettingLww(undefined, { value: true, ts: 0 }), 'none', '双方都无 → 不动作（默认值）');
  assert.equal(resolveBattleSettingLww(undefined, { value: false, ts: 5 }), 'push-local', '仅本地有 → 推本地');
  assert.equal(resolveBattleSettingLww({ value: false, ts: 3 }, { value: true, ts: 0 }), 'apply-remote', '本地从未设置 + 云端有记录 → 采用云端');
  assert.equal(resolveBattleSettingLww({ value: false, ts: 0 }, { value: true, ts: 0 }), 'apply-remote', '本地从未设置 + 云端有无时间戳记录 → 采用云端');
  assert.equal(resolveBattleSettingLww({ value: false, ts: 10 }, { value: true, ts: 20 }), 'push-local', '本地更新 → 推本地');
  assert.equal(resolveBattleSettingLww({ value: false, ts: 20 }, { value: true, ts: 10 }), 'apply-remote', '云端更新 → 应用云端');
  assert.equal(resolveBattleSettingLww({ value: false, ts: 10 }, { value: false, ts: 10 }), 'none', '时间戳相等 → 不动作');
});

// ── fetchConsent：服务端权威 ────────────────────────────────────────────────

function seedToken(): void {
  ls.set(ACCESS_TOKEN_KEY, 'test-token');
}

type ConsentRes = Record<string, unknown>;
let lastFetch: ConsentRes = { consented: true, consented_at: '2026-12-25T00:00:00Z', policy_version: CURRENT };
const originalGet = settingsApi.getPrivacyConsent;
const originalPut = settingsApi.updatePrivacyConsent;
const originalPatch = settingsApi.patchUiPreferences;

function stubConsentApi(): void {
  settingsApi.getPrivacyConsent = (async () => ({ ...lastFetch })) as typeof settingsApi.getPrivacyConsent;
}

test('fetchConsent：服务端版本 = 当前版本 → 不需要重同意（换端不再弹）', async () => {
  seedToken();
  stubConsentApi();
  lastFetch = { consented: true, consented_at: '2026-12-25T00:00:00Z', policy_version: CURRENT };
  await consent.usePrivacyConsentStore.getState().fetchConsent();
  const s = consent.usePrivacyConsentStore.getState();
  assert.equal(s.consented, true);
  assert.equal(s.policyVersion, CURRENT);
  assert.equal(s.needsReconsent, false, '服务端已记当前版本 → 换浏览器也不弹');
});

test('fetchConsent：服务端版本为空（同意过但早于 v2）→ 需要重同意', async () => {
  seedToken();
  stubConsentApi();
  lastFetch = { consented: true, consented_at: '2026-12-01T00:00:00Z', policy_version: null };
  await consent.usePrivacyConsentStore.getState().fetchConsent();
  const s = consent.usePrivacyConsentStore.getState();
  assert.equal(s.policyVersion, null);
  assert.equal(s.needsReconsent, true, '账号无版本记录 → 弹一次全文重同意');
});

test('fetchConsent：旧服务端不回 policy_version 字段 → 回退本地缓存口径（不因服务端未升级误弹）', async () => {
  seedToken();
  stubConsentApi();
  // 本机缓存已是当前版本（此前已同意过），服务端响应**不含**该字段
  ls.set(CONSENT_CACHE_KEY, JSON.stringify({ consented: true, consented_at: '2026-12-25T00:00:00Z', policy_version: CURRENT }));
  lastFetch = { consented: true, consented_at: '2026-12-25T00:00:00Z' }; // 无 policy_version 键
  await consent.usePrivacyConsentStore.getState().fetchConsent();
  const s = consent.usePrivacyConsentStore.getState();
  assert.equal(s.policyVersion, CURRENT, '字段缺席 → 用本地缓存版本');
  assert.equal(s.needsReconsent, false);
});

// ── setConsent：提交版本 + 撤回清空 ─────────────────────────────────────────

test('setConsent(true)：向服务端提交当前版本并置 needsReconsent=false；撤回清空本地版本', async () => {
  seedToken();
  const putCalls: Array<{ consented: boolean; policyVersion?: string }> = [];
  settingsApi.updatePrivacyConsent = (async (consented: boolean, policyVersion?: string) => {
    putCalls.push({ consented, policyVersion });
    return consented
      ? { consented: true, consented_at: '2026-12-27T00:00:00Z', policy_version: policyVersion ?? null }
      : { consented: false, consented_at: null, policy_version: null };
  }) as typeof settingsApi.updatePrivacyConsent;

  await consent.usePrivacyConsentStore.getState().setConsent(true);
  assert.deepEqual(putCalls[0], { consented: true, policyVersion: CURRENT }, '同意必须携带当前版本');
  let s = consent.usePrivacyConsentStore.getState();
  assert.equal(s.needsReconsent, false);
  assert.equal(s.policyVersion, CURRENT);
  const cached = JSON.parse(ls.get(CONSENT_CACHE_KEY) ?? '{}') as { policy_version?: string };
  assert.equal(cached.policy_version, CURRENT, '本地缓存同步写版本（离线兜底）');

  await consent.usePrivacyConsentStore.getState().setConsent(false);
  assert.equal(putCalls[1].consented, false);
  assert.equal(putCalls[1].policyVersion, undefined, '撤回不携带版本');
  s = consent.usePrivacyConsentStore.getState();
  assert.equal(s.policyVersion, null, '撤回清空版本');
  assert.equal(s.consented, false);

  settingsApi.updatePrivacyConsent = originalPut;
});

// ── 开关 setter：打时间戳 + 云推送 ──────────────────────────────────────────

test('setAutoBattleSummary：本地落 per-key 时间戳并 PATCH 到 /settings/preferences', async () => {
  const patches: Array<Record<string, unknown>> = [];
  settingsApi.patchUiPreferences = (async (prefs: Record<string, unknown>) => {
    patches.push(prefs);
    return { preferences: prefs, updated_at: '2026-12-27T00:00:00Z' };
  }) as typeof settingsApi.patchUiPreferences;

  useBattleSettingsStore.getState().setAutoBattleSummary(false);
  const s = useBattleSettingsStore.getState();
  assert.equal(s.autoBattleSummary, false);
  assert.ok(s.autoBattleSummaryTs > 0, '显式设置必须打时间戳');
  const cached = JSON.parse(ls.get('loy.battle_settings.v2') ?? '{}') as { autoBattleSummaryTs?: number };
  assert.equal(cached.autoBattleSummary, false, '本地镜像落盘');
  assert.equal(cached.autoBattleSummaryTs, s.autoBattleSummaryTs, '时间戳随值同批落盘');

  // 等 fire-and-forget 推送完成
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(patches.length, 1, '应推送一次云端');
  assert.equal(patches[0].auto_battle_summary, false);
  assert.equal(patches[0].auto_battle_summary_ts, s.autoBattleSummaryTs, '值与时间戳必须同批（LWW 判据依赖原子落库）');

  useBattleSettingsStore.getState().setBackfillAiAdvice(true);
  await new Promise((r) => setTimeout(r, 0));
  const last = patches[patches.length - 1];
  assert.equal(last.backfill_ai_advice, true);
  assert.ok(Number(last.backfill_ai_advice_ts) > 0);

  settingsApi.patchUiPreferences = originalPatch;
});

test('applyRemoteBattleSettings：沿用云端时间戳应用（防回环推高）', () => {
  useBattleSettingsStore.getState().applyRemoteBattleSettings({
    autoBattleSummary: { value: false, ts: 12345 },
  });
  const s = useBattleSettingsStore.getState();
  assert.equal(s.autoBattleSummary, false);
  assert.equal(s.autoBattleSummaryTs, 12345, '必须沿用云端 ts，不得打新时间戳（否则回推覆盖云端）');
});

after(() => {
  settingsApi.getPrivacyConsent = originalGet;
  settingsApi.updatePrivacyConsent = originalPut;
  settingsApi.patchUiPreferences = originalPatch;
});
