/**
 * ADR-460 P2-2b：军师搜索 Worker 宿主（主线程客户端）。
 *
 * 生命周期：`startAdvisorWorker()` 创建 Worker（加载 `advisorWorker.ts` 入口）并发起
 * 握手（携带主窗 `build_canary()`）；`ready` = 宿主可用；`handshake_failed`
 * （engine_version_mismatch / worker_wasm_load_failed）= 按约定**不再重试**，调用方
 * （悬浮助手镜像）按 ADR-459 D1 登记停发原因并降级 inline 宿主（本模块只上报不降级，
 * 降级策略属消费方）。
 *
 * 作业驱动：每个决策点 `postAdvisorSnapshot()`（wasm `advisor_session_snapshot_export`
 * 的 postcard 字节，transfer 零拷贝）→ Worker 零预算推进 → `progress` / `assembled`
 * 回传（装配按里程碑，与 inline 读操作同口径）。**主窗与 Worker 只经快照单向流动**
 * （主窗仍是引擎会话唯一所有者，Worker 只读不回写，D3.5）。
 *
 * 消费面：`latestWorkerAdvice()` 返回最近一次 `assembled` 的五区块 JSON（供镜像 /
 * 讲解 E 块替代 `sessionAdvice()` 的 worker 模式读数）；`onWorkerAdvice(cb)` 订阅更新。
 * `sessionAdvice()`（inline 读操作）在 worker 模式下不再是军师数据源——会话侧无作业，
 * 只会返回「推演中」。
 */

/// <reference lib="webworker" />

import type { AdvisorNetLoadResult } from './advisorNetTypes';
import { loadNetBytes } from './netBytes';
import type { AdvisorWorkerNetBytes } from './netBytes';

export type AdvisorWorkerStatus =
  | 'idle'
  | 'starting'
  | 'ready'
  /** 握手失败（含 wasm 加载失败）——不自动重试；降级与否由调用方决定。 */
  | 'handshake_failed'
  | 'stopped';

export interface AdvisorWorkerState {
  status: AdvisorWorkerStatus;
  canary: string | null;
  /** 握手失败原因：engine_version_mismatch / worker_wasm_load_failed。 */
  failReason: string | null;
  workerCanary: string | null;
  mainCanary: string | null;
  /** 价值网两岗加载结果（缺岗 = 该岗回退旧行为，不阻断；reason 见 AdvisorNetLoadResult）。 */
  valueNets: { cell: AdvisorNetLoadResult; leaf: AdvisorNetLoadResult } | null;
}

export interface WorkerProgressEvent {
  jobKey: number;
  progressJson: string;
}

type AdviceCallback = (adviceJson: string, jobKey: number) => void;
type ProgressCallback = (ev: WorkerProgressEvent) => void;
type StateCallback = (state: AdvisorWorkerState) => void;

let worker: Worker | null = null;
/** starting 看门狗句柄（见 startAdvisorWorker 尾注）。 */
let startingWatchdog: ReturnType<typeof setTimeout> | null = null;
/** starting 超时（冷启动 = wasm 编译 + 价值网 fetch，实测远小于此值）。 */
const START_TIMEOUT_MS = 15000;
let state: AdvisorWorkerState = {
  status: 'idle',
  canary: null,
  failReason: null,
  workerCanary: null,
  mainCanary: null,
  valueNets: null,
};
let latestAdvice: { adviceJson: string; jobKey: number } | null = null;
/** 主窗侧决策点序号（jobKey）：只增，用于丢弃迟到回执。 */
let jobKeySeq = 0;

const adviceCallbacks = new Set<AdviceCallback>();
const progressCallbacks = new Set<ProgressCallback>();
const stateCallbacks = new Set<StateCallback>();

/** C7 读数：Worker wasm 线性内存峰值（≥16MB 增量打一行，避免日志噪声）。 */
let workerMemPeakMb = 0;
function noteWorkerMem(memMb: number): void {
  if (memMb <= workerMemPeakMb + 15) return;
  workerMemPeakMb = memMb;
  // 走控制台？宿主模块不直接依赖镜像的 diagLog（避免环）——镜像在 onWorkerAdvice 里读峰值。
}

function setState(patch: Partial<AdvisorWorkerState>): void {
  state = { ...state, ...patch };
  for (const cb of stateCallbacks) {
    try {
      cb(state);
    } catch {
      /* 订阅方异常不阻断 */
    }
  }
}

/** 最近一次上报的 Worker wasm 线性内存峰值（MB；0 = 尚未上报）。 */
export function advisorWorkerMemPeakMb(): number {
  return workerMemPeakMb;
}

export function advisorWorkerState(): AdvisorWorkerState {
  return state;
}

export function onAdvisorWorkerState(cb: StateCallback): () => void {
  stateCallbacks.add(cb);
  return () => stateCallbacks.delete(cb);
}

export function onWorkerAdvice(cb: AdviceCallback): () => void {
  adviceCallbacks.add(cb);
  return () => adviceCallbacks.delete(cb);
}

export function onWorkerProgress(cb: ProgressCallback): () => void {
  progressCallbacks.add(cb);
  return () => progressCallbacks.delete(cb);
}

/** 最近一次里程碑装配的五区块 JSON（无 ⇒ null；调用方自行回落推演中载荷）。 */
export function latestWorkerAdvice(): { adviceJson: string; jobKey: number } | null {
  return latestAdvice;
}

/**
 * **新鲜的** worker 装配读数：载荷内嵌的 `my_recommendation.identity_fingerprint`
 * （Worker 侧装配从快照状态现算；issue #187 身份层——谁在场/谁活着/谁阵亡）与当前决策点
 * 指纹一致才返回，否则 null——决策点已翻页而 Worker 首个装配未到时，消费方回落
 * `sessionAdvice()`（推演中载荷）而不是用过期数字。旧 wasm 载荷无身份层键 ⇒ 回落
 * `state_fingerprint`（= 原行为，两侧回落口径一致）。比对取身份层：hp/energy/冷却的修订
 * 层漂移不再把 worker 装配误判过期（2026-12-13 实机 18 job 全空的同因位）。
 * `currentFp == null`（无决策点上下文）同样返回 null：ADR-298 D4-1 契约是「不一致 =
 * 丢弃」，没有 null 豁免（复核 #84 [low]：原实现 null 盲放旧装配，envelope 吞错 /
 * 决策点关闭都会喂 null 进来，是新鲜度判的旁路）。
 */
export function freshWorkerAdvice(currentFp: string | null): string | null {
  if (!latestAdvice || currentFp == null) return null;
  try {
    const parsed = JSON.parse(latestAdvice.adviceJson) as {
      my_recommendation?: { identity_fingerprint?: string | null; state_fingerprint?: string | null };
    };
    const fp =
      parsed.my_recommendation?.identity_fingerprint ??
      parsed.my_recommendation?.state_fingerprint ??
      null;
    return fp === currentFp ? latestAdvice.adviceJson : null;
  } catch {
    return null;
  }
}

/**
 * issue #149：init 前并行取两岗模型字节（Tauri IPC；非 Tauri / 失败 = 不带字段，Worker
 * 回退 http）。两 invoke 并行发起、不阻塞其他启动步骤；取到后 transfer 零拷贝。
 * 若期间 Worker 已被替换 / 停止（stopAdvisorWorker），丢弃本次结果。
 */
function postInitWithNetBytes(w: Worker, mainCanary: string): void {
  void (async () => {
    let netBytes: AdvisorWorkerNetBytes | undefined;
    const transfer: Transferable[] = [];
    try {
      const [cell, leaf] = await Promise.all([loadNetBytes('cell'), loadNetBytes('leaf')]);
      if (cell || leaf) {
        netBytes = {};
        if (cell) {
          netBytes.cell = cell;
          transfer.push(cell);
        }
        if (leaf) {
          netBytes.leaf = leaf;
          transfer.push(leaf);
        }
      }
    } catch {
      // IPC 桥自身异常 ⇒ 不带字段（Worker 走 http，失败原因由 Worker 侧记录）。
      netBytes = undefined;
      transfer.length = 0;
    }
    // ADR-487：同一份信念域/配置随 init 带给 Worker（主窗与 Worker 必须同源；构建失败 ⇒
    // 不带字段，两侧同时保持单世界旧行为，防只在一侧启用导致数字口径不一致）。
    // 动态 import：不让未启用/测试导入本模块时被图鉴数据层拖入加载。
    let belief: { domainJson: string; configJson: string; priorJson?: string } | undefined;
    try {
      const { loadAdvisorBeliefWorkerPayload } = await import('../core/beliefDomain');
      belief = (await loadAdvisorBeliefWorkerPayload()) ?? undefined;
    } catch {
      belief = undefined;
    }
    // 期间被 stop / 重建：本次 init 作废（新 Worker 会走自己的 init）。
    if (w !== worker || state.status !== 'starting') return;
    try {
      const initMsg: Record<string, unknown> = { type: 'init', canary: mainCanary };
      if (netBytes) initMsg.netBytes = netBytes;
      if (belief) initMsg.belief = belief;
      if (transfer.length > 0) w.postMessage(initMsg, transfer);
      else w.postMessage(initMsg);
    } catch {
      // 投递失败：交给 15s starting 看门狗按启动失败降级（不在此重复置态）。
    }
  })();
}

/**
 * 启动 Worker 宿主并握手。`mainCanary` = 主窗 wasm `build_canary()`（由调用方取好
 * 传入——本模块不 import 门面，防 desktop-app 的 vite shim 把它重定向到主窗镜像）。
 * 重复调用幂等（已在 starting/ready ⇒ 原样返回）。
 */
export function startAdvisorWorker(mainCanary: string): void {
  if (worker && (state.status === 'starting' || state.status === 'ready')) return;
  stopAdvisorWorker();
  setState({ status: 'starting', failReason: null, workerCanary: null, mainCanary, valueNets: null });
  try {
    // Vite 约定：new URL + type:module → 独立打包的 Worker 入口（web 与 desktop 构建同构）。
    worker = new Worker(new URL('./advisorWorker.ts', import.meta.url), { type: 'module' });
  } catch (e) {
    setState({ status: 'handshake_failed', failReason: `worker_create_failed:${String(e)}` });
    worker = null;
    return;
  }
  worker.onmessage = (ev: MessageEvent) => {
    const msg = ev.data as {
      type?: string;
      canary?: string;
      valueNets?: { cell: AdvisorNetLoadResult; leaf: AdvisorNetLoadResult };
      memMb?: number;
      reason?: string;
      workerCanary?: string;
      mainCanary?: string;
      jobKey?: number;
      adviceJson?: string;
      progressJson?: string;
      stopPayload?: string | null;
    };
    switch (msg?.type) {
      case 'ready':
        if (typeof msg.memMb === 'number') noteWorkerMem(msg.memMb);
        if (startingWatchdog != null) {
          clearTimeout(startingWatchdog);
          startingWatchdog = null;
        }
        setState({ status: 'ready', canary: msg.canary ?? null, valueNets: msg.valueNets ?? null });
        return;
      case 'handshake_failed':
        if (startingWatchdog != null) {
          clearTimeout(startingWatchdog);
          startingWatchdog = null;
        }
        // D3.5：握手失败 = 两侧 wasm 不同批（或加载失败），快照/对账不可信 ⇒ 不重试。
        setState({
          status: 'handshake_failed',
          failReason: msg.reason ?? 'unknown',
          workerCanary: msg.workerCanary ?? null,
          mainCanary: msg.mainCanary ?? null,
        });
        return;
      case 'progress':
        if (typeof msg.progressJson === 'string') {
          const ev2: WorkerProgressEvent = { jobKey: msg.jobKey ?? 0, progressJson: msg.progressJson };
          for (const cb of progressCallbacks) {
            try {
              cb(ev2);
            } catch {
              /* 忽略订阅方异常 */
            }
          }
        }
        return;
      case 'assembled':
        // 迟到回执丢弃（复核 #84 [high] 的第二道防线）：jobKey 落后于当前投递序号的
        // 装配不再覆盖 latestAdvice（stop 触发的终态装配与新 job 竞态时，旧数字不回灌）。
        if ((msg.jobKey ?? 0) < jobKeySeq) return;
        if (typeof msg.memMb === 'number') noteWorkerMem(msg.memMb);
        if (typeof msg.adviceJson === 'string') {
          latestAdvice = { adviceJson: msg.adviceJson, jobKey: msg.jobKey ?? 0 };
          for (const cb of adviceCallbacks) {
            try {
              cb(latestAdvice.adviceJson, latestAdvice.jobKey);
            } catch {
              /* 忽略订阅方异常 */
            }
          }
        }
        return;
      case 'gone':
        // 作业作废：保留最近装配供终态展示（不清 latestAdvice——决策点收尾数字仍有价值；
        // 跨局清理由 clearWorkerAdvice + 新鲜度判兜底）。
        return;
      default:
        return;
    }
  };
  worker.onerror = () => {
    // Worker 脚本级错误：starting 期 = 握手失败口径（不重试）；ready 后崩溃同样接管
    // （复核 #84 [medium]：原实现只管 starting，ready 后死信箱无降级）——置 stopped
    // + failReason，镜像侧统一按 failReason 降级 inline。
    if (state.status === 'starting') {
      setState({ status: 'handshake_failed', failReason: 'worker_error' });
    } else if (state.status === 'ready') {
      setState({ status: 'stopped', canary: null, failReason: 'worker_crashed' });
    }
  };
  // 看门狗（复核 #84 [medium]）：wasm 动态加载 / 价值网 fetch 挂起时既不 onerror 也
  // 不回 handshake_failed，状态会永远 starting（该页军师恒「推演中」）。15s 无 ready
  // 即判失败降级——冷启动（wasm 编译 + 两岗网 fetch）实测远小于该值。
  if (startingWatchdog != null) clearTimeout(startingWatchdog);
  startingWatchdog = setTimeout(() => {
    if (state.status === 'starting') {
      setState({ status: 'handshake_failed', failReason: 'worker_start_timeout' });
    }
  }, START_TIMEOUT_MS);
  // issue #149：init 前并行取两岗随包模型字节（Tauri IPC）；非 Tauri/失败不带字段。
  postInitWithNetBytes(worker, mainCanary);
}

/**
 * 发送当前决策点的无损快照（wasm `advisor_session_snapshot_export()` 的字节；无快照
 * ⇒ 返回 false，调用方按不可搜索处理）。transfer 零拷贝——发送后主窗侧 buffer 失效，
 * 调用方不得复用。
 */
export function postAdvisorSnapshot(snapshotBytes: Uint8Array): boolean {
  if (!worker || state.status !== 'ready' || snapshotBytes.byteLength === 0) return false;
  jobKeySeq += 1;
  const jobKey = jobKeySeq;
  try {
    const buf = snapshotBytes.buffer as ArrayBuffer;
    worker.postMessage({ type: 'job', jobKey, snapshot: buf }, [buf]);
    return true;
  } catch {
    // transfer 失败（buffer 已 detach 等）：按投递失败处理，调用方回落 inline。
    return false;
  }
}

/** 停当前作业（决策点关闭/降级）：置停止令牌并回传最终装配。 */
export function stopAdvisorJob(): void {
  if (!worker || state.status !== 'ready') return;
  worker.postMessage({ type: 'stop' });
}

/** 终止 Worker（会话收尾 / 模式切回 inline）。幂等。 */
export function stopAdvisorWorker(): void {
  if (startingWatchdog != null) {
    clearTimeout(startingWatchdog);
    startingWatchdog = null;
  }
  if (worker) {
    try {
      worker.postMessage({ type: 'shutdown' });
      worker.terminate();
    } catch {
      /* terminate 幂等 */
    }
    worker = null;
  }
  latestAdvice = null;
  jobKeySeq = 0;
  if (state.status !== 'handshake_failed') {
    setState({ status: 'stopped', canary: null });
  }
}

/** 清空最近装配（新局/会话复位：上一局的终态数字不得流入新局展示）。 */
export function clearWorkerAdvice(): void {
  latestAdvice = null;
}
