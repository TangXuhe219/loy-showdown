/**
 * 决策数据自动上传器（2026-12-25 · B 轨产品化数据回流）状态机单测。
 * 覆盖：三重前置门（登录 / 当前政策已同意 / 上传总开关）、分批 scan→upload→ack、失败不推进游标。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  configureDecisionTraceUploaderForTest,
  processDecisionTraceUploadQueue,
  type DecisionTraceUploaderDeps,
} from '../src/lib/decisionTraceUploader.ts';

interface CallLog {
  invokes: Array<{ cmd: string; args?: Record<string, unknown> }>;
  uploads: unknown[][];
}

function makeDeps(
  overrides: Partial<DecisionTraceUploaderDeps> = {},
  log: CallLog = { invokes: [], uploads: [] },
): DecisionTraceUploaderDeps {
  const scans = [
    {
      rows: [{ schema: 'realtime_decision_sample/v1', sessionId: 's1' }],
      nextOffsets: { samples: 100, overlays: 0 },
      hasMore: true,
    },
    {
      rows: [{ schema: 'decision_trace_overlay/v1', sessionId: 's1' }],
      nextOffsets: { samples: 100, overlays: 50 },
      hasMore: false,
    },
  ];
  let scanIdx = 0;
  return {
    invoke: async (cmd, args) => {
      log.invokes.push({ cmd, args });
      if (cmd === 'decision_trace_upload_scan') {
        const s = scans[Math.min(scanIdx++, scans.length - 1)];
        return JSON.stringify(s);
      }
      return JSON.stringify({ ok: true });
    },
    getAccessToken: () => 'tok',
    getConsent: () => ({
      loaded: true,
      consented: true,
      policyVersion: '2026-12-25-v2',
      needsReconsent: false,
    }),
    policyVersion: '2026-12-25-v2',
    getUploadOptIn: async () => ({ opt_in: true }),
    uploadRows: async (rows) => {
      log.uploads.push(rows);
      return { accepted: true };
    },
    ...overrides,
  };
}

test('前置门：未登录 / 未加载 / 未同意 / 需重同意 / 版本旧 / 上传开关关 → 不扫描不上传', async () => {
  const cases: Array<Partial<DecisionTraceUploaderDeps>> = [
    { getAccessToken: () => null },
    { getConsent: () => ({ loaded: false, consented: true, policyVersion: '2026-12-25-v2', needsReconsent: false }) },
    { getConsent: () => ({ loaded: true, consented: false, policyVersion: null, needsReconsent: false }) },
    { getConsent: () => ({ loaded: true, consented: true, policyVersion: '2026-12-25-v2', needsReconsent: true }) },
    { getConsent: () => ({ loaded: true, consented: true, policyVersion: '2026-12-20-v1', needsReconsent: false }) },
  ];
  for (const overrides of cases) {
    const log: CallLog = { invokes: [], uploads: [] };
    configureDecisionTraceUploaderForTest(makeDeps(overrides, log));
    await processDecisionTraceUploadQueue();
    assert.equal(log.invokes.length, 0, JSON.stringify(overrides));
    assert.equal(log.uploads.length, 0);
  }
  configureDecisionTraceUploaderForTest(null);
});

test('上传总开关关闭：先扫描到待传行，再查开关 → 不上传不 ack', async () => {
  const log: CallLog = { invokes: [], uploads: [] };
  let optInCalls = 0;
  configureDecisionTraceUploaderForTest(
    makeDeps(
      {
        getUploadOptIn: async () => {
          optInCalls += 1;
          return { opt_in: false };
        },
      },
      log,
    ),
  );
  await processDecisionTraceUploadQueue();
  assert.deepEqual(log.invokes.map((x) => x.cmd), ['decision_trace_upload_scan']);
  assert.equal(optInCalls, 1);
  assert.equal(log.uploads.length, 0);
  configureDecisionTraceUploaderForTest(null);
});

test('分批 scan→upload→ack：hasMore 时继续，ack 携带下一游标', async () => {
  const log: CallLog = { invokes: [], uploads: [] };
  configureDecisionTraceUploaderForTest(makeDeps({}, log));
  await processDecisionTraceUploadQueue();
  assert.deepEqual(log.invokes.map((x) => x.cmd), [
    'decision_trace_upload_scan',
    'decision_trace_upload_ack',
    'decision_trace_upload_scan',
    'decision_trace_upload_ack',
  ]);
  assert.equal(log.uploads.length, 2);
  assert.equal(log.uploads[0].length, 1);
  assert.equal(log.uploads[1].length, 1);
  const ack1 = JSON.parse(String(log.invokes[1].args?.payload));
  assert.deepEqual(ack1, { samplesOffset: 100, overlaysOffset: 0 });
  const ack2 = JSON.parse(String(log.invokes[3].args?.payload));
  assert.deepEqual(ack2, { samplesOffset: 100, overlaysOffset: 50 });
  configureDecisionTraceUploaderForTest(null);
});

test('空扫描：不调用 upload / ack / 服务端开关', async () => {
  const log: CallLog = { invokes: [], uploads: [] };
  let optInCalls = 0;
  configureDecisionTraceUploaderForTest(
    makeDeps(
      {
        invoke: async (cmd, args) => {
          log.invokes.push({ cmd, args });
          return JSON.stringify({ rows: [], nextOffsets: { samples: 0, overlays: 0 }, hasMore: false });
        },
        getUploadOptIn: async () => {
          optInCalls += 1;
          return { opt_in: true };
        },
      },
      log,
    ),
  );
  await processDecisionTraceUploadQueue();
  assert.deepEqual(log.invokes.map((x) => x.cmd), ['decision_trace_upload_scan']);
  assert.equal(optInCalls, 0);
  assert.equal(log.uploads.length, 0);
  configureDecisionTraceUploaderForTest(null);
});

test('上传失败：保留游标（不 ack），不抛出', async () => {
  const log: CallLog = { invokes: [], uploads: [] };
  configureDecisionTraceUploaderForTest(
    makeDeps(
      {
        uploadRows: async () => {
          throw new Error('network down');
        },
      },
      log,
    ),
  );
  await processDecisionTraceUploadQueue();
  assert.deepEqual(log.invokes.map((x) => x.cmd), ['decision_trace_upload_scan']);
  configureDecisionTraceUploaderForTest(null);
});
