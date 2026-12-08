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
  /** 价值网两岗加载结果（缺岗 = 该岗回退旧行为，不阻断）。 */
  valueNets: { cell: boolean; leaf: boolean } | null;
}

export interface WorkerProgressEvent {
  jobKey: number;
  progressJson: string;
}

type AdviceCallback = (adviceJson: string, jobKey: number) => void;
type ProgressCallback = (ev: WorkerProgressEvent) => void;
type StateCallback = (state: AdvisorWorkerState) => void;

let worker: Worker | null = null;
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
 * **新鲜的** worker 装配读数：载荷内嵌的 `my_recommendation.state_fingerprint`（Worker
 * 侧装配从快照状态现算）与当前决策点指纹一致才返回，否则 null——决策点已翻页而 Worker
 * 首个装配未到时，消费方回落 `sessionAdvice()`（推演中载荷）而不是用过期数字。
 * `currentFp == null`（无决策点上下文）时不做新鲜度判（调用方自担）。
 */
export function freshWorkerAdvice(currentFp: string | null): string | null {
  if (!latestAdvice) return null;
  if (currentFp == null) return latestAdvice.adviceJson;
  try {
    const parsed = JSON.parse(latestAdvice.adviceJson) as {
      my_recommendation?: { state_fingerprint?: string | null };
    };
    const fp = parsed.my_recommendation?.state_fingerprint ?? null;
    return fp === currentFp ? latestAdvice.adviceJson : null;
  } catch {
    return null;
  }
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
      valueNets?: { cell: boolean; leaf: boolean };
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
        setState({ status: 'ready', canary: msg.canary ?? null, valueNets: msg.valueNets ?? null });
        return;
      case 'handshake_failed':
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
        // 作业作废：保留最近装配供终态展示（不清 latestAdvice——决策点收尾数字仍有价值）。
        return;
      default:
        return;
    }
  };
  worker.onerror = () => {
    // Worker 脚本级错误（加载失败等）：与握手失败同处理（不重试，调用方降级）。
    if (state.status === 'starting') {
      setState({ status: 'handshake_failed', failReason: 'worker_error' });
    }
  };
  worker.postMessage({ type: 'init', canary: mainCanary });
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
  const buf = snapshotBytes.buffer as ArrayBuffer;
  worker.postMessage({ type: 'job', jobKey, snapshot: buf }, [buf]);
  return true;
}

/** 停当前作业（决策点关闭/降级）：置停止令牌并回传最终装配。 */
export function stopAdvisorJob(): void {
  if (!worker || state.status !== 'ready') return;
  worker.postMessage({ type: 'stop' });
}

/** 终止 Worker（会话收尾 / 模式切回 inline）。幂等。 */
export function stopAdvisorWorker(): void {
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
