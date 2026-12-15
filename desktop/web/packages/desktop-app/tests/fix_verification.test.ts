/**
 * ADR-485 修复自验黑匣子：三态 verdict / 挂起期望 / 汇总文案 / 复位 / 技能归类。
 *
 * 运行注：fixVerification 经 assistantCapture 传递依赖 `@tauri-apps/api/core`
 * ⇒ 先注册 tests/panelReplayHooks.mjs 再动态加载（同 panel_self_audit.test.ts）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

type FixMod = typeof import('../src/lib/fixVerification.ts');
let mod: FixMod | null = null;
const load = async (): Promise<FixMod> => {
  if (!mod) {
    await import('./panelReplayHooks.mjs');
    mod = await import('../src/lib/fixVerification.ts');
  }
  return mod;
};

test('未观测 ≠ 通过：没有任何证据时每项显式 unobserved', async () => {
  const {
    resetFixVerification,
    fixVerificationSummaryLine,
    fixVerificationSnapshot,
    FIX_CHECKS,
  } = await load();
  resetFixVerification();
  const rows = fixVerificationSnapshot();
  assert.equal(rows.length, FIX_CHECKS.length);
  assert.ok(rows.every((r) => r.status === 'unobserved' && r.pass === 0 && r.fail === 0));
  const line = fixVerificationSummaryLine();
  assert.ok(line.startsWith('[fix-verify] 本局修复自验：'), line);
  assert.ok(line.includes('f47_protocol_bloodline=unobserved'), line);
  assert.ok(line.includes('leader_form_panel=unobserved'), line);
});

test('pass/fail 累计且 fail 优先展示；触发数保留', async () => {
  const {
    resetFixVerification,
    noteFixTrigger,
    noteFixVerdict,
    fixVerificationSnapshot,
    fixVerificationSummaryLine,
  } = await load();
  resetFixVerification();
  noteFixTrigger('f47_protocol_bloodline', '协议 f47 触发');
  noteFixVerdict('f47_protocol_bloodline', true, '引擎血脉=type:fire');
  noteFixVerdict('f47_protocol_bloodline', true, '引擎血脉=type:fire');
  noteFixTrigger('sesan_bloodline', '色散观测');
  noteFixVerdict('sesan_bloodline', false, '模型矛盾');
  noteFixVerdict('sesan_bloodline', true, '模型命中');
  const rows = fixVerificationSnapshot();
  const f47 = rows.find((r) => r.id === 'f47_protocol_bloodline');
  assert.equal(f47?.status, 'pass');
  assert.equal(f47?.pass, 2);
  assert.equal(f47?.triggers, 1);
  const sesan = rows.find((r) => r.id === 'sesan_bloodline');
  assert.equal(sesan?.status, 'fail');
  assert.equal(sesan?.pass, 1);
  assert.equal(sesan?.fail, 1);
  const line = fixVerificationSummaryLine();
  assert.ok(line.includes('f47_protocol_bloodline=pass×2'), line);
  assert.ok(line.includes('sesan_bloodline=fail×1/pass×1'), line);
});

test('挂起项触发计 trigger；未结算仍是 unobserved；结算后记 verdict', async () => {
  const {
    resetFixVerification,
    queueFixPending,
    pendingFixChecks,
    resolveFixPending,
    fixVerificationSnapshot,
    fixVerificationSummaryLine,
  } = await load();
  resetFixVerification();
  queueFixPending(
    'f47_protocol_bloodline',
    'seed:5:飞飞钥',
    '带入 ghost→协议 fire',
    undefined,
    { petName: '飞飞钥', expected: 'type:fire' },
  );
  assert.equal(pendingFixChecks('f47_protocol_bloodline').length, 1);
  let row = fixVerificationSnapshot().find((r) => r.id === 'f47_protocol_bloodline');
  assert.equal(row?.status, 'unobserved');
  assert.equal(row?.triggers, 1);
  assert.equal(row?.pending, 1);
  assert.ok(fixVerificationSummaryLine().includes('f47_protocol_bloodline=unobserved(触发1·待确认1)'));
  assert.equal(resolveFixPending('f47_protocol_bloodline', 'seed:5:飞飞钥', true, '引擎血脉=type:fire'), true);
  assert.equal(pendingFixChecks('f47_protocol_bloodline').length, 0);
  row = fixVerificationSnapshot().find((r) => r.id === 'f47_protocol_bloodline');
  assert.equal(row?.status, 'pass');
  assert.equal(row?.pass, 1);
  // 同 key 重复结算幂等 false（不重复计数）
  assert.equal(resolveFixPending('f47_protocol_bloodline', 'seed:5:飞飞钥', true, '重复'), false);
});

test('复位清空状态与挂起（跨局不串）', async () => {
  const {
    resetFixVerification,
    queueFixPending,
    noteFixVerdict,
    fixVerificationSnapshot,
  } = await load();
  resetFixVerification();
  queueFixPending('leader_form_panel', 'k', 'd');
  noteFixVerdict('leader_form_panel', true, 'ok');
  resetFixVerification();
  const row = fixVerificationSnapshot().find((r) => r.id === 'leader_form_panel');
  assert.equal(row?.status, 'unobserved');
  assert.equal(row?.pass, 0);
  assert.equal(row?.pending, 0);
});

test('技能名 → 修复 check 归类（去应对/系别后缀）', async () => {
  const { fixCheckForSkillName } = await load();
  assert.equal(fixCheckForSkillName('色散'), 'sesan_bloodline');
  assert.equal(fixCheckForSkillName('应对！色散'), 'sesan_bloodline');
  assert.equal(fixCheckForSkillName('色散（水系）'), 'sesan_bloodline');
  assert.equal(fixCheckForSkillName('离子震荡'), 'runtime_slot_power');
  assert.equal(fixCheckForSkillName('轮班'), 'runtime_slot_power');
  assert.equal(fixCheckForSkillName('应对！轮班'), 'runtime_slot_power');
  assert.equal(fixCheckForSkillName('虫击'), null);
});

test('接线守卫：结算汇总 / 新局复位 / f47 / 首领化 / 伤害观测钩子不得被重构删掉', () => {
  const poller = readFileSync(new URL('../src/lib/assistantAutoPoller.ts', import.meta.url), 'utf8');
  const feed = readFileSync(new URL('../src/lib/protocolTruthFeed.ts', import.meta.url), 'utf8');
  const mirror = readFileSync(new URL('../src/lib/assistantBattleMirror.ts', import.meta.url), 'utf8');
  assert.match(poller, /fixVerificationSummaryLine\(\)/);
  assert.match(poller, /event: 'fix_verification_summary'/);
  assert.match(poller, /queueFixPending\(\s*'f47_protocol_bloodline'/);
  assert.match(poller, /resolvePendingFixChecksInSnapshot\(snap\)/);
  assert.match(feed, /resetFixVerification\(\)/);
  assert.match(feed, /queueFixPending\(\s*'leader_form_panel'/);
  assert.match(mirror, /fixCheckForSkillName\(r\.skillName\)/);
  assert.match(mirror, /noteFixVerdict\(fixId, true/);
  assert.match(mirror, /noteFixVerdict\(fixId, false/);
});
