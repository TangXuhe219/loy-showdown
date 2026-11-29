/**
 * 本机回放真值事实的本地存储（2026-11-24，用户口径：「本机采集 = 本机最全」）。
 *
 * 背景：真值事实（逐回合 在场/HP/阵亡）此前只在结算时于内存生成 → 直传云端，
 * **本机不落盘**。于是「影子帧没存下 + 上传成功」的局：云端有真值、本机详情却什么都
 * 显示不出来（列表 localId 优先走本机详情，云端那份被合并隐藏）。
 *
 * 现口径：
 * - 本机采集的真值事实**先落本机**（独立 IndexedDB，与影子帧同为缓存优先的读源），
 *   上传成功与否都不影响本机回放；
 * - 容量：保留最近 200 局（与云端 replay_facts 保留数同口径），按 savedAt 淘汰；
 * - 只读本机生成的原样载荷（不解释语义，与服务端契约同形）。
 */
import type { ReplayFactsPayload } from '../api/replayFacts';

const DB_NAME = 'loy_replay_facts_v1';
const DB_VERSION = 1;
const STORE = 'facts';
const KEEP_PER_LOCAL = 200;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'battleId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

/** 落一局真值事实（同局覆盖；幂等）。返回是否写入成功。 */
export async function saveLocalReplayFacts(battleId: string, payload: ReplayFactsPayload): Promise<boolean> {
  const id = (battleId ?? '').trim();
  if (!id || !payload || !Array.isArray(payload.turns) || payload.turns.length === 0) return false;
  const db = await openDb();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ battleId: id, savedAt: Date.now(), payload });
    await txDone(tx);
    void pruneLocalFacts(db);
    return true;
  } catch {
    return false;
  }
}

/** 读一局本机真值事实（无 = null）。 */
export async function getLocalReplayFacts(battleId: string): Promise<ReplayFactsPayload | null> {
  const id = (battleId ?? '').trim();
  if (!id) return null;
  const db = await openDb();
  if (!db) return null;
  try {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(id) as IDBRequest<{ payload: ReplayFactsPayload } | undefined>;
    const row = await new Promise<{ payload: ReplayFactsPayload } | undefined>((resolve) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(undefined);
    });
    return row?.payload ?? null;
  } catch {
    return null;
  }
}

/** 按 savedAt 保留最近 KEEP_PER_LOCAL 局（超出删除最旧）。best-effort。 */
async function pruneLocalFacts(db: IDBDatabase): Promise<void> {
  try {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const all = await new Promise<Array<{ battleId: string; savedAt: number }>>((resolve) => {
      const req = store.getAll() as IDBRequest<Array<{ battleId: string; savedAt: number }>>;
      req.onsuccess = () => resolve(req.result ?? []);
      req.onerror = () => resolve([]);
    });
    if (all.length <= KEEP_PER_LOCAL) return;
    all.sort((a, b) => b.savedAt - a.savedAt);
    for (const row of all.slice(KEEP_PER_LOCAL)) store.delete(row.battleId);
    await txDone(tx);
  } catch {
    /* 淘汰失败不影响本次落库 */
  }
}
