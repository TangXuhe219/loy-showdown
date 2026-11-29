/**
 * Windows 单局首发真值采集（ADR-188 P1 / ADR-200）。
 *
 * 数据流：
 *   0x3bc starter_lineup = **布防信号**（协议下发早于界面动画，不在此刻截图）
 *     → 就绪轮询（整帧稳定 + 我方 6 槽头像有内容，双门同时满足才落帧）
 *     → left/right_pet_{1..6}_avatar 裁 12 张 PNG
 *   0x132c battle_settle → assistant_protocol_roster + getMyPlayerId 分侧
 *     → match.json（platform=windows / exact_set / settle_usec / roster_by_side）
 *     → IndexedDB pending → 1.5MB 分片 → POST /floating/samples(source=avatar_truth)
 *
 * 纪律：
 * - exact_set 只写集合级；单图不写 label_pet/form（身份在 match.roster_by_side）。
 * - 敌方隐藏局（isEnemyLineupHiddenAtStart）只采我方，不伪造敌方 exact_set。
 * - 就绪门控（稳定 + 内容）拒绝转场/动画帧；超时放弃本局，不拿残缺帧当真值。
 * - 上传成功才删本地；失败/未登录保留 IndexedDB，下轮重试。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  captureTargetWindow,
  diagLog,
  getTargetProcessName,
  isSampleContributionEnabled,
  isSamplePushEnabled,
  isTauri,
} from './assistantCapture';
import { collectStarterCrops, type StarterCropPatch } from './assistantAvatarSampler';
import { decodeImage, loadCaptureRegions } from './assistantLineupFlow';
import { CalibrationGeometryMismatchError } from './regionCalibration';
import type { ProtocolFeedPayload } from './assistantProtocolSeam';
import { EVENT_PROTOCOL_FEED } from './protocolFeed';
import {
  getMyPlayerId,
  getProtocolConfirmedNames,
  getProtocolLineupForms,
  isEnemyLineupHiddenAtStart,
} from './protocolTruthFeed';
import { isAssistantRecordMode } from './assistantAutoPoller';
import { desktopSampleTransport } from './assistantSampleContributor';
import { packStoreZip } from './zipStore';

const STARTER_POLL_INTERVAL_MS = 700;
const STARTER_READY_TIMEOUT_MS = 12_000;
const STARTER_MAX_AGE_MS = 30 * 60 * 1000;
const MAX_PENDING = 20;
const PART_BUDGET_BYTES = 1_500_000;
const EDGE_MIN = 0.02;
// 整帧稳定判据：两拍之间 48x27 灰度签名平均差（0..255）。转场/头像滑入动画 ⇒ 大；
// 界面静止（含倒计时数字这类小面积变化被整帧均值稀释）⇒ 小。
const FRAME_SIG_W = 48;
const FRAME_SIG_H = 27;
const FRAME_STABLE_MAX_DIFF = 3.0;

interface RosterRow {
  cluster?: number;
  confId?: number;
  playerId?: number;
  hp?: number;
  hpMax?: number;
  state?: number;
  battled?: boolean;
}

interface SettleJson {
  battleId?: string | number | null;
  resultCode?: number;
  rounds?: number;
  seconds?: number;
}

interface PendingTruth {
  id: string;
  matchJson: string;
  crops: Array<{ name: string; b64: string }>;
  uploadedParts: number[];
  createdAtMs: number;
}

interface StarterCapture {
  epoch: number;
  capturedAtMs: number;
  width: number;
  height: number;
  crops: StarterCropPatch[];
}

// ── IndexedDB 持久化（失败回落内存；进程重启会丢，但日志显式告警） ──

const DB_NAME = 'loyshowdown_desktop_avatar_truth_v1';
const STORE = 'pending';
let dbPromise: Promise<IDBDatabase | null> | null = null;
let memoryPending: PendingTruth[] = [];
let dbWarned = false;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function idbAll(): Promise<PendingTruth[]> {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => resolve((req.result as PendingTruth[]) ?? []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function idbPut(record: PendingTruth): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbDelete(id: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function listPending(): Promise<PendingTruth[]> {
  const rows = await idbAll();
  const merged = rows.length > 0 ? rows : memoryPending;
  return merged.slice().sort((a, b) => a.createdAtMs - b.createdAtMs);
}

async function savePending(record: PendingTruth): Promise<void> {
  const ok = await idbPut(record);
  if (!ok) {
    if (!dbWarned) {
      dbWarned = true;
      diagLog('truth', 'IndexedDB 不可用：真值待传仅存内存，进程重启会丢');
    }
    memoryPending = memoryPending.filter((r) => r.id !== record.id);
    memoryPending.push(record);
  }
  // 上限：超过 20 局删最旧（与 Android truth 目录上限 30 同口径；这里更保守）。
  const rows = await listPending();
  for (const old of rows.slice(0, Math.max(0, rows.length - MAX_PENDING))) {
    await idbDelete(old.id);
    memoryPending = memoryPending.filter((r) => r.id !== old.id);
    diagLog('truth', `待传真值超过 ${MAX_PENDING} 局，丢弃最旧 ${old.id}（采集仍在继续）`);
  }
}

async function markPart(id: string, index: number): Promise<void> {
  const rows = await listPending();
  const row = rows.find((r) => r.id === id);
  if (!row) return;
  if (!row.uploadedParts.includes(index)) row.uploadedParts.push(index);
  const ok = await idbPut(row);
  if (!ok) {
    const mem = memoryPending.find((r) => r.id === id);
    if (mem && !mem.uploadedParts.includes(index)) mem.uploadedParts.push(index);
  }
}

async function prunePending(): Promise<void> {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  for (const row of await listPending()) {
    if (row.createdAtMs < cutoff) {
      await idbDelete(row.id);
      memoryPending = memoryPending.filter((r) => r.id !== row.id);
      diagLog('truth', `清理过期真值 ${row.id}`);
    }
  }
}

// ── 门禁 / 配置 ──

let gateCacheAt = 0;
let gateCacheValue = false;

async function truthGateOpen(): Promise<boolean> {
  const localContribution = isSampleContributionEnabled();
  const localPush = isSamplePushEnabled();
  if (!localContribution && !localPush) return false;
  if (gateCacheAt !== 0 && Date.now() - gateCacheAt < 60_000) return gateCacheValue;
  try {
    const { default: axios } = await import('axios');
    const res = await axios.get('/config', { baseURL: '/api', timeout: 10_000 });
    const cfg = (res.data ?? {}) as Record<string, unknown>;
    gateCacheValue =
      (localContribution && cfg.sample_contributor_enabled === true) ||
      (localPush && cfg.sample_push_enabled === true);
  } catch {
    gateCacheValue = false;
  }
  gateCacheAt = Date.now();
  return gateCacheValue;
}

// ── 采集状态 ──

let started = false;
let currentEpoch = 0;
let starter: StarterCapture | null = null;
let captureTimer: ReturnType<typeof setTimeout> | null = null;
let captureRunning = false;

/**
 * 整帧灰度签名（48x27）：稳定判据的输入。返回 null = 解码失败（该拍视为不稳定）。
 */
function frameSignatureOf(imageEl: HTMLImageElement): Float32Array | null {
  const canvas = document.createElement('canvas');
  canvas.width = FRAME_SIG_W;
  canvas.height = FRAME_SIG_H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(imageEl, 0, 0, FRAME_SIG_W, FRAME_SIG_H);
  try {
    const px = ctx.getImageData(0, 0, FRAME_SIG_W, FRAME_SIG_H).data;
    const sig = new Float32Array(FRAME_SIG_W * FRAME_SIG_H);
    for (let i = 0; i < sig.length; i += 1) {
      const p = i * 4;
      sig[i] = px[p] * 0.299 + px[p + 1] * 0.587 + px[p + 2] * 0.114;
    }
    return sig;
  } catch {
    return null;
  }
}

function frameMeanDiff(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    captureTimer = setTimeout(resolve, ms);
  });
}

function onStarterEvent(payload: ProtocolFeedPayload): void {
  const epoch =
    typeof payload.tWallUsec === 'number' && payload.tWallUsec > 0
      ? payload.tWallUsec
      : Date.now() * 1000;
  currentEpoch = epoch;
  starter = null;
  void pollStarterUntilReady(epoch);
}

/**
 * 首发就绪轮询（协议 0x3bc 只是布防信号，不是截图时机）。
 *
 * 0x3bc 下发可能早于首发界面动画完成（历史 training_roi 中 12 张纯色首发帧即此问题
 * 实锤）。落帧必须同时满足三道门：
 * ① 整帧稳定：本拍与上一拍 48x27 灰度签名平均差 < [FRAME_STABLE_MAX_DIFF]（转场/
 *    头像滑入动画中差值大）；
 * ② 头像区有内容：我方 6 槽 crop 全部存在且边缘密度 ≥ [EDGE_MIN]；
 * ③ 纪元未变（期间来了新 0x3bc ⇒ 本轮作废，由新事件重新布防）。
 * 超时（12s）放弃本局——宁缺毋滥，转场帧当真值比少一局更糟（L1-019）。
 */
async function pollStarterUntilReady(epoch: number): Promise<void> {
  if (epoch !== currentEpoch) return;
  if (captureRunning) {
    diagLog('truth', '上一轮首发就绪轮询仍在运行，跳过本次布防');
    return;
  }
  if (isAssistantRecordMode()) {
    diagLog('truth', '记录模式：跳过首发真值截图');
    return;
  }
  if (!(await truthGateOpen())) {
    diagLog('truth', '样本贡献/推送门禁未开：跳过首发真值采集');
    return;
  }
  const processName = getTargetProcessName();
  if (!processName) {
    diagLog('truth', '未配置目标进程：跳过首发真值采集');
    return;
  }
  captureRunning = true;
  const startedAt = Date.now();
  const deadline = startedAt + STARTER_READY_TIMEOUT_MS;
  let prevSig: Float32Array | null = null;
  let polls = 0;
  try {
    while (Date.now() < deadline && epoch === currentEpoch) {
      polls += 1;
      try {
        const cap = await captureTargetWindow(processName, { includeDataUrl: true });
        if (!cap?.data_url || !cap.width || !cap.height) throw new Error('截图为空');
        const imageEl = await decodeImage(cap.data_url);
        const regions = await loadCaptureRegions(cap.width, cap.height);
        const sig = frameSignatureOf(imageEl);
        const stable = sig !== null && prevSig !== null && frameMeanDiff(sig, prevSig) < FRAME_STABLE_MAX_DIFF;
        const crops = await collectStarterCrops(imageEl, cap.width, cap.height, regions);
        const my = crops.filter((c) => c.side === 'my');
        const contentOk = my.length === 6 && my.every((c) => c.edgeRatio >= EDGE_MIN);
        const diff = sig && prevSig ? frameMeanDiff(sig, prevSig) : null;
        if (prevSig === null) {
          diagLog('truth', `首发就绪轮询开始（epoch=${epoch}，间隔 ${STARTER_POLL_INTERVAL_MS}ms，超时 ${STARTER_READY_TIMEOUT_MS}ms）`);
        }
        prevSig = sig;
        if (stable && contentOk) {
          starter = {
            epoch,
            capturedAtMs: Date.now(),
            width: cap.width,
            height: cap.height,
            crops,
          };
          diagLog(
            'truth',
            `首发帧就绪并落帧：第 ${polls} 拍/${Date.now() - startedAt}ms，${cap.width}x${cap.height}，` +
              `diff=${diff?.toFixed(2)}，edge[my]=${my.map((c) => c.edgeRatio.toFixed(2)).join(',')}`,
          );
          return;
        }
      } catch (e) {
        if (e instanceof CalibrationGeometryMismatchError) {
          // 本机分辨率无标定档：12s 内不会自愈（标定文件缺失是稳定状态），立即放弃
          // 并留档位信息——错误消息已含最近档与同宽高比档（比率迁移未启用的提示）。
          diagLog('truth', `本机分辨率无标定档，停止首发真值轮询：${e.message}`);
          return;
        }
        diagLog('truth', `首发就绪轮询本拍失败（${String(e)}），继续`);
      }
      await sleep(STARTER_POLL_INTERVAL_MS);
    }
    diagLog(
      'truth',
      `首发就绪门控未满足（${polls} 拍/${Date.now() - startedAt}ms，epoch=${epoch}）⇒ 本局无真值`,
    );
  } finally {
    captureRunning = false;
    if (captureTimer !== null) {
      clearTimeout(captureTimer);
      captureTimer = null;
    }
  }
}

// ── 结算配对 ──

function buildRosterSide(
  rows: RosterRow[],
  names: string[],
  forms: string[],
): Array<Record<string, unknown>> {
  return rows.slice(0, 6).map((r, i) => ({
    slot: i + 1,
    cluster_id: r.cluster ?? null,
    conf_id: r.confId ?? null,
    name: names[i] ?? '',
    form: forms[i] ?? '',
    hp: r.hp ?? null,
    hp_max: r.hpMax ?? null,
    state: r.state ?? null,
    battled: r.battled === true,
  }));
}

function cropRecord(c: StarterCropPatch): Record<string, unknown> {
  return {
    file: `${c.side}_${c.starterSlot}.png`,
    side: c.side,
    starter_slot: c.starterSlot,
    region_id: c.regionId,
    category: 'starter_avatar',
    label_level: 'exact_set',
    w: c.width,
    h: c.height,
  };
}

async function onSettleEvent(payload: ProtocolFeedPayload): Promise<void> {
  const captured = starter;
  starter = null;
  if (!captured) {
    diagLog('truth', '结算到达但无待配对首发帧（0x3bc 未采到/已过期）⇒ 本局无真值');
    return;
  }
  if (Date.now() - captured.capturedAtMs > STARTER_MAX_AGE_MS) {
    diagLog('truth', '首发帧超过 30min，丢弃');
    return;
  }
  if (isAssistantRecordMode()) return;

  const settleUsec =
    typeof payload.tWallUsec === 'number' && payload.tWallUsec > 0
      ? payload.tWallUsec
      : Date.now() * 1000;
  let settle: SettleJson | null = null;
  if (typeof payload.settleJson === 'string' && payload.settleJson.trim()) {
    try {
      const parsed = JSON.parse(payload.settleJson) as SettleJson;
      if (parsed && typeof parsed === 'object') settle = parsed;
    } catch {
      diagLog('truth', 'settleJson 解析失败（不影响名单配对）');
    }
  }
  const battleId = settle?.battleId != null ? String(settle.battleId) : null;

  let rows: RosterRow[] = [];
  try {
    const raw = await invoke<string>('assistant_protocol_roster');
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) rows = parsed as RosterRow[];
  } catch (e) {
    diagLog('truth', `读取 0x132c roster 失败：${String(e)}`);
    return;
  }
  const myPid = getMyPlayerId();
  if (!myPid) {
    diagLog('truth', '我方 playerId 未判定 ⇒ 不写 exact_set（不猜侧别）');
    return;
  }
  const myRows = rows.filter((r) => r.playerId === myPid);
  const enemyRows = rows.filter((r) => typeof r.playerId === 'number' && r.playerId > 0 && r.playerId !== myPid);
  if (myRows.length !== 6) {
    diagLog('truth', `我方 roster ${myRows.length}/6 ⇒ 本局不写 exact_set`);
    return;
  }

  const myCrops = captured.crops.filter((c) => c.side === 'my');
  if (myCrops.length !== 6 || myCrops.some((c) => c.edgeRatio < EDGE_MIN)) {
    diagLog('truth', '我方首发 crop 质量不足 ⇒ 本局不写 exact_set');
    return;
  }
  const enemyCrops = captured.crops.filter((c) => c.side === 'enemy');
  const enemyVisible =
    !isEnemyLineupHiddenAtStart() &&
    enemyRows.length === 6 &&
    enemyCrops.length === 6 &&
    enemyCrops.every((c) => c.edgeRatio >= EDGE_MIN);

  // 只用 0x132c confId 反查的确认名；禁止回退 0x3bc 玩家昵称（隐私：真值包不落昵称）。
  const myNames = getProtocolConfirmedNames('my');
  const myForms = getProtocolLineupForms('my');
  const enemyNames = getProtocolConfirmedNames('enemy');
  const enemyForms = getProtocolLineupForms('enemy');

  const rosterBySide = {
    my: buildRosterSide(myRows, myNames, myForms),
    enemy: buildRosterSide(enemyRows, enemyNames, enemyForms),
  };
  const crops = [
    ...myCrops.map(cropRecord),
    ...(enemyVisible ? enemyCrops.map(cropRecord) : []),
  ];
  const labelLevel: Record<string, string> = { my: 'exact_set' };
  if (enemyVisible) labelLevel.enemy = 'exact_set';
  const visibleSides = ['my'];
  if (enemyVisible) visibleSides.push('enemy');

  const match = {
    schema: 'match_truth_v1',
    platform: 'windows',
    settle_usec: settleUsec,
    battle_id: battleId,
    captured_at_ms: captured.capturedAtMs,
    scene: 'starter_select',
    resolution: `${captured.width}x${captured.height}`,
    roster_by_side: rosterBySide,
    crops,
    battle_crops: [],
    battle_crop_count: 0,
    battle_batch_count: 0,
    battle_label_level: 'supplementary',
    battle_label_source: 'in_battle_screenshot',
    visible_sides: visibleSides,
    label_level: labelLevel,
    label_source: 'settle_0x132c',
  };

  const record: PendingTruth = {
    id: `truth_${settleUsec}`,
    matchJson: JSON.stringify(match),
    crops: [
      ...myCrops.map((c) => ({ name: `my_${c.starterSlot}.png`, b64: c.pngB64 })),
      ...(enemyVisible
        ? enemyCrops.map((c) => ({ name: `enemy_${c.starterSlot}.png`, b64: c.pngB64 }))
        : []),
    ],
    uploadedParts: [],
    createdAtMs: Date.now(),
  };
  if (record.crops.length === 0) {
    diagLog('truth', '真值 crop 为空，跳过');
    return;
  }
  await savePending(record);
  diagLog(
    'truth',
    `真值已入队：settle=${settleUsec} battle=${battleId ?? '-'} crops=${record.crops.length} ` +
      `visible=${visibleSides.join('+')}${enemyVisible ? '' : '（敌方隐藏/质量不足，仅我方）'}`,
  );
  void flushPending();
}

// ── 上传（1.5MB 分片，成功才删） ──

let flushing = false;

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

interface Part {
  index: number;
  files: Array<{ name: string; data: Uint8Array }>;
}

function splitParts(record: PendingTruth): Part[] {
  const groups: Array<Array<{ name: string; data: Uint8Array }>> = [];
  let current: Array<{ name: string; data: Uint8Array }> = [];
  let currentBytes = 0;
  for (const crop of record.crops) {
    const data = b64ToBytes(crop.b64);
    if (current.length > 0 && currentBytes + data.length > PART_BUDGET_BYTES) {
      groups.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push({ name: crop.name, data });
    currentBytes += data.length;
  }
  if (current.length > 0) groups.push(current);
  return groups.map((files, index) => ({ index, files }));
}

async function flushPending(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    if (!(await truthGateOpen())) return;
    const { getAccessToken } = await import('@web/stores/authStore');
    const token = (await getAccessToken()) ?? null;
    if (!token) {
      diagLog('truth', '未登录/无 token：真值保留待传');
      return;
    }
    for (const record of await listPending()) {
      let match: Record<string, unknown> = {};
      try {
        match = JSON.parse(record.matchJson) as Record<string, unknown>;
      } catch {
        diagLog('truth', `matchJson 损坏，删除待传 ${record.id}`);
        await idbDelete(record.id);
        memoryPending = memoryPending.filter((r) => r.id !== record.id);
        continue;
      }
      const parts = splitParts(record);
      const encoder = new TextEncoder();
      let allOk = true;
      for (const part of parts) {
        if (record.uploadedParts.includes(part.index)) continue;
        const partJson = JSON.stringify({
          settle_usec: match.settle_usec ?? null,
          part_index: part.index,
          part_count: parts.length,
          files: part.files.map((f) => f.name),
        });
        const members = [
          { name: 'match.json', data: encoder.encode(record.matchJson) },
          { name: 'part.json', data: encoder.encode(partJson) },
          ...part.files,
        ];
        const zip = packStoreZip(members, Date.now());
        const meta = JSON.stringify({
          source: 'avatar_truth',
          schema: 'match_truth_v1',
          platform: 'windows',
          count: record.crops.length,
          battle_count: 0,
          settle_usec: match.settle_usec ?? null,
          part_index: part.index,
          part_count: parts.length,
          part_schema: 'match_truth_part_v1',
          part_file_count: part.files.length,
        });
        const ok = await desktopSampleTransport.uploadServer(zip, meta, token);
        if (!ok) {
          allOk = false;
          diagLog('truth', `分片上传失败 ${record.id} ${part.index}/${parts.length}（保留待传）`);
          break;
        }
        await markPart(record.id, part.index);
        diagLog('truth', `分片上传成功 ${record.id} ${part.index}/${parts.length} files=${part.files.length}`);
      }
      if (allOk) {
        const refreshed = (await listPending()).find((r) => r.id === record.id);
        if (refreshed && refreshed.uploadedParts.length >= parts.length) {
          await idbDelete(record.id);
          memoryPending = memoryPending.filter((r) => r.id !== record.id);
          diagLog('truth', `真值上传完成并删除本地：${record.id}`);
        }
      }
    }
  } finally {
    flushing = false;
  }
}

// ── 启动 ──

export function startAvatarTruthCollector(): void {
  if (started || !isTauri()) return;
  started = true;
  void listen<ProtocolFeedPayload>(EVENT_PROTOCOL_FEED, (event) => {
    const payload = event.payload;
    if (!payload || typeof payload.kind !== 'string') return;
    if (payload.kind === 'starter_lineup') onStarterEvent(payload);
    else if (payload.kind === 'battle_settle') void onSettleEvent(payload);
  }).catch((e) => diagLog('truth', `协议事件订阅失败：${String(e)}`));
  void prunePending();
  void flushPending();
  setInterval(() => void flushPending(), 60_000);
  diagLog('truth', 'Windows avatar_truth 采集已挂载（首发 12 crop + 0x132c roster）');
}
