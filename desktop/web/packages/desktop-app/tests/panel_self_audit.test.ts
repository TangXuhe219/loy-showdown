/**
 * ADR-358 自审计框架守卫：去重计数 / 严重级升级 / 汇总文案 / 清零。
 *
 * 运行注：`panelSelfAudit` 经 `assistantCapture` 传递依赖 `@tauri-apps/api/core`
 * ⇒ 先注册 tests/panelReplayHooks.mjs 再动态加载（模板同 visionCrossCheck.test.ts）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

type Audit = typeof import('../src/lib/panelSelfAudit.ts');
let mod: Audit | null = null;
const load = async (): Promise<Audit> => {
  if (!mod) {
    await import('./panelReplayHooks.mjs');
    mod = await import('../src/lib/panelSelfAudit.ts');
  }
  return mod;
};

test('noteAuditFinding：同 id 去重计数，汇总列出 id×次数', async () => {
  const { noteAuditFinding, auditSummaryLine, resetPanelSelfAudit, auditFindingsSnapshot } = await load();
  resetPanelSelfAudit();
  noteAuditFinding({ id: 't_a', severity: 'warn', message: 'A 命中' });
  noteAuditFinding({ id: 't_a', severity: 'warn', message: 'A 命中' });
  noteAuditFinding({ id: 't_b', severity: 'info', message: 'B 命中' });
  const snap = auditFindingsSnapshot();
  assert.equal(snap.find((f) => f.id === 't_a')?.count, 2);
  assert.equal(snap.find((f) => f.id === 't_b')?.count, 1);
  const line = auditSummaryLine();
  assert.ok(line.includes('t_a×2!'), line);
  assert.ok(line.includes('t_b×1'), line);
});

test('noteAuditFinding：info 与 warn 同 id ⇒ 整体升 warn', async () => {
  const { noteAuditFinding, auditFindingsSnapshot, resetPanelSelfAudit } = await load();
  resetPanelSelfAudit();
  noteAuditFinding({ id: 't_c', severity: 'info', message: '先 info' });
  assert.equal(auditFindingsSnapshot().find((f) => f.id === 't_c')?.severity, 'info');
  noteAuditFinding({ id: 't_c', severity: 'warn', message: '后 warn' });
  assert.equal(auditFindingsSnapshot().find((f) => f.id === 't_c')?.severity, 'warn');
});

test('总结：零发现也明说（不沉默）', async () => {
  const { resetPanelSelfAudit, auditSummaryLine } = await load();
  resetPanelSelfAudit();
  assert.equal(auditSummaryLine(), '[audit] 本局自审计：零发现');
});

test('clearAuditFinding：清除后汇总消失', async () => {
  const { noteAuditFinding, clearAuditFinding, auditSummaryLine, resetPanelSelfAudit } = await load();
  resetPanelSelfAudit();
  noteAuditFinding({ id: 't_d', severity: 'warn', message: 'D 命中' });
  assert.ok(auditSummaryLine().includes('t_d'));
  clearAuditFinding('t_d');
  assert.equal(auditSummaryLine(), '[audit] 本局自审计：零发现');
});
