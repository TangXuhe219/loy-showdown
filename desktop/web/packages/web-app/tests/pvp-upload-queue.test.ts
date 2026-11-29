/**
 * PVP 上报持久化重试队列单测（ADR-177 P0，2026-10-22）。
 *
 * 覆盖：
 * - 失败保留 / 成功与幂等命中移除 / 确定性 4xx 丢弃；
 * - 同 battleId 去重与载荷更新；
 * - 跨实例持久化（storage 恢复后补发）；
 * - 容量上限按最旧丢弃；
 * - `createPvpRecordUploader` 上传异常时入队并返回 `queued`。
 *
 * ✅ L2-004（纯逻辑，storage/post/now/log 全注入）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPvpUploadQueue,
  type PvpUploadQueueEntry,
  type PvpUploadQueueStorage,
} from '../src/api/pvpUploadQueue.ts';
import {
  createPvpRecordUploader,
  type PvpBattleRecord,
} from '../src/api/pvpRecords.ts';

function record(battleId: string): PvpBattleRecord {
  return {
    battleId,
    resultCode: 66,
    resultName: 'WIN_HP',
    rounds: 3,
    seconds: 60,
    isSurrender: false,
    realPvp: true,
    myPlayerId: 604988215,
    rankStars: [],
    matchRoster: [],
    skillUsage: [],
    effectUsage: [],
    pets: [],
    clientTimestamp: '2026-10-22T00:00:00Z',
  };
}

function memoryStorage(seed: PvpUploadQueueEntry[] = []): {
  state: { entries: PvpUploadQueueEntry[] };
  storage: PvpUploadQueueStorage;
} {
  const state = { entries: JSON.parse(JSON.stringify(seed)) as PvpUploadQueueEntry[] };
  return {
    state,
    storage: {
      load: () => JSON.parse(JSON.stringify(state.entries)) as PvpUploadQueueEntry[],
      save: (entries) => {
        state.entries = JSON.parse(JSON.stringify(entries)) as PvpUploadQueueEntry[];
      },
    },
  };
}

const now = (): string => '2026-10-22T00:00:00Z';
const noopLog = (): void => {};

test('enqueue：同 battleId 去重并更新载荷', () => {
  const { storage } = memoryStorage();
  const q = createPvpUploadQueue({ post: async () => true, storage, now, log: noopLog });
  assert.equal(q.enqueue(record('1')), true);
  const richer = record('1');
  richer.rankVision = { myRankText: '100', source: 'vision' };
  assert.equal(q.enqueue(richer), true);
  assert.equal(q.stats().pending, 1);
  assert.equal(storage.load()[0]?.record.rankVision?.myRankText, '100');
});

test('flush：成功 true 与幂等命中 false 都从队列移除', async () => {
  const { storage } = memoryStorage();
  const q = createPvpUploadQueue({
    post: async (r) => r.battleId !== 'dup',
    storage,
    now,
    log: noopLog,
  });
  q.enqueue(record('ok'));
  q.enqueue(record('dup'));
  const res = await q.flush();
  assert.deepEqual(res, { uploaded: 1, duplicate: 1, dropped: 0, failed: 0, pending: 0 });
  assert.equal(storage.load().length, 0);
});

test('flush：网络错误保留重试，恢复后补发成功', async () => {
  const { storage } = memoryStorage();
  let offline = true;
  const q = createPvpUploadQueue({
    post: async () => {
      if (offline) throw new Error('offline');
      return true;
    },
    storage,
    now,
    log: noopLog,
  });
  q.enqueue(record('1'));
  const first = await q.flush();
  assert.equal(first.failed, 1);
  assert.equal(first.pending, 1);
  assert.equal(storage.load()[0]?.attempts, 1);
  offline = false;
  const second = await q.flush();
  assert.equal(second.uploaded, 1);
  assert.equal(second.pending, 0);
});

test('flush：确定性 400 丢弃且留痕（不无限重试）', async () => {
  const { storage } = memoryStorage();
  const logs: string[] = [];
  const q = createPvpUploadQueue({
    post: async () => {
      throw Object.assign(new Error('bad request'), { response: { status: 400 } });
    },
    storage,
    now,
    log: (m) => logs.push(m),
  });
  q.enqueue(record('1'));
  const res = await q.flush();
  assert.equal(res.dropped, 1);
  assert.equal(res.pending, 0);
  assert.ok(logs.some((l) => l.includes('丢弃（HTTP 400）')));
});

test('flush：401/403/5xx 保留（登录或恢复后可成功）', async () => {
  for (const status of [401, 403, 500, 503]) {
    const { storage } = memoryStorage();
    const q = createPvpUploadQueue({
      post: async () => {
        throw Object.assign(new Error(`status ${status}`), { response: { status } });
      },
      storage,
      now,
      log: noopLog,
    });
    q.enqueue(record(String(status)));
    const res = await q.flush();
    assert.equal(res.failed, 1, `HTTP ${status} 应保留`);
    assert.equal(res.pending, 1, `HTTP ${status} 应保留`);
  }
});

test('持久化：新实例从 storage 恢复并补发', async () => {
  const { storage } = memoryStorage();
  const q1 = createPvpUploadQueue({ post: async () => false, storage, now, log: noopLog });
  q1.enqueue(record('1'));
  q1.enqueue(record('2'));
  assert.equal(storage.load().length, 2);

  const q2 = createPvpUploadQueue({ post: async () => true, storage, now, log: noopLog });
  assert.equal(q2.stats().pending, 2);
  const res = await q2.flush();
  assert.equal(res.uploaded, 2);
  assert.equal(storage.load().length, 0);
});

test('容量：超过 maxEntries 按最旧丢弃', () => {
  const { storage } = memoryStorage();
  const logs: string[] = [];
  const q = createPvpUploadQueue({
    post: async () => true,
    storage,
    now,
    log: (m) => logs.push(m),
    maxEntries: 2,
  });
  q.enqueue(record('1'));
  q.enqueue(record('2'));
  q.enqueue(record('3'));
  const ids = storage.load().map((e) => e.record.battleId);
  assert.deepEqual(ids, ['2', '3']);
  assert.equal(q.stats().pending, 2);
  assert.ok(logs.some((l) => l.includes('丢弃最旧一局')));
});

test('拒绝入队：非 PVP / battleId 缺失', () => {
  const { storage } = memoryStorage();
  const q = createPvpUploadQueue({ post: async () => true, storage, now, log: noopLog });
  const nonPvp = { ...record('x'), realPvp: false } as unknown as PvpBattleRecord;
  assert.equal(q.enqueue(nonPvp), false);
  assert.equal(q.enqueue({ ...record(''), battleId: '' }), false);
  assert.equal(q.stats().pending, 0);
});

test('flush 期间新入队不被覆盖（结算瞬间并发）', async () => {
  const { storage } = memoryStorage();
  let releasePost: (() => void) | null = null;
  let markStarted: (() => void) | null = null;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const q = createPvpUploadQueue({
    post: async (r) => {
      if (r.battleId === '1') {
        markStarted?.();
        await new Promise<void>((resolve) => {
          releasePost = resolve;
        });
      }
      return true;
    },
    storage,
    now,
    log: noopLog,
  });
  q.enqueue(record('1'));
  const flushing = q.flush();
  await started;
  assert.equal(q.enqueue(record('2')), true);
  releasePost?.();
  const res = await flushing;
  assert.equal(res.uploaded, 1);
  assert.equal(res.pending, 1);
  assert.deepEqual(storage.load().map((e) => e.record.battleId), ['2']);
});

test('createPvpRecordUploader：上传异常 → 入队并返回 queued', async () => {
  const queued: PvpBattleRecord[] = [];
  const uploader = createPvpRecordUploader({
    fetchRoster: async () => [
      { cluster: 1, entity: 1, confId: 3719, playerId: 604988215, hp: 300, hpMax: 300, battled: true },
    ],
    fetchMyPlayerId: async () => 604988215,
    now,
    post: async () => {
      throw new Error('offline');
    },
    enqueue: (r) => queued.push(r),
    log: noopLog,
  });
  const outcome = await uploader.handleSettle({
    resultCode: 66,
    resultName: 'WIN_HP',
    battleId: '2884095858096224575',
    realPvp: true,
    rounds: 3,
    seconds: 60,
  });
  assert.equal(outcome, 'queued');
  assert.equal(queued.length, 1);
  assert.equal(queued[0]?.battleId, '2884095858096224575');
});

test('createPvpRecordUploader：成功仍返回 uploaded（不改变旧路径）', async () => {
  const uploader = createPvpRecordUploader({
    fetchRoster: async () => [
      { cluster: 1, entity: 1, confId: 3719, playerId: 604988215, hp: 300, hpMax: 300, battled: true },
    ],
    fetchMyPlayerId: async () => 604988215,
    now,
    post: async () => true,
    enqueue: () => {
      throw new Error('success 不应入队');
    },
    log: noopLog,
  });
  const outcome = await uploader.handleSettle({
    resultCode: 66,
    resultName: 'WIN_HP',
    battleId: '2884095858096224576',
    realPvp: true,
    rounds: 3,
    seconds: 60,
  });
  assert.equal(outcome, 'uploaded');
});
