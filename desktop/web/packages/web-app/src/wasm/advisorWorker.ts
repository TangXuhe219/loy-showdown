/**
 * ADR-460 P2-2b：军师搜索 Worker 宿主（Worker 线程入口）。
 *
 * 职责：在独立 Worker 里加载**与主窗同一份** wasm 产物（`wasm/battle-core.js` 胶水），
 * 完成启动握手（比对 `build_canary`）后，接收主窗经无损快照通道
 * （`advisor_session_snapshot_export` → postcard 字节）发来的决策点快照，
 * `advisor_job_start_from_snapshot` 开作业并**零预算**推进（`advisor_job_step` 切片，
 * 「跑到决策点作废为止」），按里程碑装配五区块建议并回传。Worker 只读快照、
 * 永不回写主窗会话（D3.5）；种子由 Rust 从状态确定性派生，两侧各自算必然一致。
 *
 * **为什么不 import battleCore 门面**：desktop-app 的 vite shim 会把 `wasm/battleCore`
 * 的导入重定向到 `assistantBattleMirror`（主窗镜像，触碰 window/DOM）——Worker 里
 * 不能走它。本文件只按 URL 动态加载 wasm-bindgen 胶水（与 `core/wasm/bench_advisor_job.mjs`
 * 同款方式），门面类型不得引入。
 *
 * 消息协议（与 `advisorWorkerHost.ts` 成对，改动须两侧同步）：
 * - 主窗 → Worker：`init {canary, netBytes?: {cell?: ArrayBuffer, leaf?: ArrayBuffer}}`
 *   （canary = 主窗侧 `build_canary()`；netBytes = 主窗经 Tauri IPC 取到的随包模型字节，
 *   issue #149，缺字段/缺岗 = Worker 回退 http fetch）；
 *   `job {jobKey, snapshot: ArrayBuffer}`（transfer；jobKey = 主窗决策点序号，仅作回执对账）；
 *   `stop`（停当前作业推进，非终止 Worker）；`shutdown`（终止 Worker 前置清理，可省略）。
 * - Worker → 主窗：`ready {canary, valueNets: {cell: {ok, reason}, leaf: {ok, reason}}}`；
 *   `handshake_failed {reason: 'engine_version_mismatch', workerCanary, mainCanary}`
 *   （此后 Worker 拒绝处理任何 job，主窗按 ADR-459 D1 登记停发原因并降级 inline 宿主）；
 *   `progress {jobKey, progressJson}`；`assembled {jobKey, adviceJson}`（里程碑装配）；
 *   `gone {jobKey}`（作业被会话清表等不可推进情形）。
 *
 * 装配里程碑与 inline 宿主同口径（样本数翻倍才重装配、首个里程碑 64；见 wasm
 * `battle_session::advice` 的缓存口径）——Worker 内自持缓存，主窗只消费。
 *
 * 资产 URL（ADR-469 D1）：glue 与三张价值网的地址一律取 `./assetPaths`（单源），
 * 本文件不再自行拼接部署前缀、也不再出现价值网文件名（守卫见 tests/workerAssetPathsGate）。
 */

import { advisorNetUrl, wasmGlueUrl } from './assetPaths';
import type { AdvisorNetLoadResult } from './advisorNetTypes';
import type { AdvisorWorkerNetBytes } from './netBytes';

/** Worker 侧 wasm 胶水（具名导出；类型收窄为实际用到的函数）。 */
interface AdvisorWorkerGlue {
  build_canary: () => string;
  advisor_job_start_from_snapshot: (bytes: Uint8Array) => string | null | undefined;
  advisor_job_step: (jobId: number, maxIters: number) => string | null | undefined;
  advisor_job_progress: (jobId: number) => string | null | undefined;
  advisor_job_assemble: (jobId: number) => string | null | undefined;
  advisor_job_stop: (jobId: number) => boolean;
  advisor_job_drop: (jobId: number) => boolean;
  advisor_cell_net_load_bytes: (bytes: Uint8Array) => boolean;
  advisor_leaf_net_load_bytes: (bytes: Uint8Array) => boolean;
  /** ADR-469 D3：上次加载失败的 Rust 侧 Err 串（读后清空；旧产物无此导出 ⇒ 可选）。 */
  advisor_net_last_error?: () => string;
  /** ADR-487：信念世界合法域安装（旧产物无此导出 ⇒ 可选，保持单世界旧行为）。 */
  install_belief_world_domain?: (json: string) => number;
  /** ADR-487：军师信念多世界配置（缺省关闭；旧产物无导出 ⇒ 跳过）。 */
  set_advisor_belief_config?: (json: string) => number;
  /** 先验包安装（与主窗同源；旧产物/缺字段 ⇒ 跳过，采样器显式降级 uniform）。 */
  install_prior_bundle?: (json: string) => number;
  memory: { buffer: ArrayBuffer };
}

/// <reference lib="webworker" />
const ctx = self as unknown as DedicatedWorkerGlobalScope;

let glue: AdvisorWorkerGlue | null = null;
/** 测试专用：注入伪造 wasm 胶水（生产路径只经 init 动态加载）。 */
export function __setAdvisorWorkerGlueForTests(g: AdvisorWorkerGlue | null): void {
  glue = g;
}
/** 握手失败后置位：拒绝一切后续 job（主窗负责降级与解除=重建 Worker）。 */
let poisoned = false;
/** 当前作业：(jobKey 对账用, wasm 作业 id, 装配缓存)。 */
let currentJob: { jobKey: number; jobId: number; assembledAtSims: number } | null = null;
/**
 * 推进循环代际令牌（复核 #84 [medium]）：`job` 消息只替换 `currentJob` 不会打断在途
 * 循环——旧循环醒来后重读共享 `currentJob` 会继续推**新**作业，每个决策点叠加一条
 * 永久并行循环（N 倍 step + progress 消息风暴）。每代循环持有自己的代号，代号不符
 * 即退出；对照 inline 泵的「开新泵前先停旧泵」同纪律。
 */
let pumpGeneration = 0;

/** 推进节奏：每片迭代数与片间隔（独立线程，间隔只为让消息循环能进来处理 supersede）。 */
const STEP_ITERS = 50;
const STEP_GAP_MS = 4;
/** 装配里程碑：样本数相对上次装配翻倍（首个里程碑 64）——与 wasm 读操作缓存同口径。 */
const FIRST_MILESTONE = 64;
const milestoneNext = (assembledAt: number): number => assembledAt + Math.max(FIRST_MILESTONE, assembledAt);

/** Worker 侧 wasm 线性内存（MB）。C7「Worker 内存峰值」的口径 = 这份线性内存，
 *  不是 renderer 进程 RSS（后者含主窗基线，无法拆分）。 */
function wasmMemMb(): number {
  try {
    return Math.round((glue?.memory.buffer.byteLength ?? 0) / 1048576);
  } catch {
    return 0;
  }
}

function post(msg: unknown, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) ctx.postMessage(msg, transfer);
  else ctx.postMessage(msg);
}

/** 推进循环：切片 step + 里程碑装配回传；作业被覆盖/清表即停。`gen` = 本循环的
 *  代际代号——`job` 消息替换作业时代号已翻新，旧循环醒来即退出（不叠加）。 */
async function pumpLoop(gen: number): Promise<void> {
  while (currentJob && glue && !poisoned && gen === pumpGeneration) {
    const { jobKey, jobId } = currentJob;
    const stepRaw = glue.advisor_job_step(jobId, STEP_ITERS);
    if (stepRaw == null) {
      // 作业没了（单槽被覆盖 / 会话清表）：通知主窗，本循环退出。
      post({ type: 'gone', jobKey });
      currentJob = null;
      return;
    }
    let sims = 0;
    try {
      sims = (JSON.parse(stepRaw) as { my_simulations?: number }).my_simulations ?? 0;
    } catch {
      sims = 0;
    }
    post({ type: 'progress', jobKey, progressJson: stepRaw });
    // 里程碑装配：样本数翻倍才重装配（同 wasm 读操作缓存口径）。
    if (sims >= milestoneNext(currentJob.assembledAtSims)) {
      const adviceJson = glue.advisor_job_assemble(jobId);
      if (typeof adviceJson === 'string') {
        currentJob.assembledAtSims = sims;
        post({ type: 'assembled', jobKey, adviceJson, memMb: wasmMemMb() });
      }
    }
    // 让出线程处理新消息（supersede / stop / shutdown）。
    await new Promise((r) => setTimeout(r, STEP_GAP_MS));
  }
}

/**
 * 价值网两岗加载（URL 取自 `assetPaths` 单源，与主窗 ensureAdvisorCellNet/LeafNet 同址）。
 *
 * ADR-469 D2：失败**必须带原因**（失败 = 该岗回退旧行为，但主窗 ready 行要可读留痕，
 * L1-019 禁止静默）。原因口径（按失败点顺序）：
 * - 胶水缺该岗 loader ⇒ `loader_missing`（旧 wasm 产物）；
 * - 主窗经 IPC 带字节（issue #149）：优先直接喂字节，**不发 http**；loader 返回 false ⇒
 *   读 Rust 侧 `advisor_net_last_error()`（与 http 分支同口径），loader 抛错 ⇒
 *   `fetch_error:<异常文本>`（沿用既有原因词表，避免 ready 行消费方解析分叉）；
 * - 无字节（非 Tauri / IPC 失败）⇒ fetch：抛错 ⇒ `fetch_error:<异常文本>`；非 2xx ⇒
 *   `http_<status>`（404 = dist 缺 onnx，403 = 静态服务拒绝）；loader false ⇒ 同上。
 */
export async function loadValueNets(
  netBytes?: AdvisorWorkerNetBytes,
): Promise<{ cell: AdvisorNetLoadResult; leaf: AdvisorNetLoadResult }> {
  /** loader 返回 false / 抛错后的统一原因读取（Rust Err 串；旧产物无导出 ⇒ load_false）。 */
  const lastLoadError = (): string => {
    try {
      return glue?.advisor_net_last_error?.() || 'load_false';
    } catch {
      return 'load_false';
    }
  };
  const load = async (
    url: string,
    loader: ((b: Uint8Array) => boolean) | undefined,
    bytes?: ArrayBuffer,
  ): Promise<AdvisorNetLoadResult> => {
    if (!loader) return { ok: false, reason: 'loader_missing' };
    // issue #149：主窗 IPC 已带字节 ⇒ 优先直喂，成功即不再走 http。
    if (bytes) {
      let ok: boolean;
      try {
        ok = loader(new Uint8Array(bytes));
      } catch (e) {
        // 与 http 分支的 loader 抛错同口径（wasm 未就绪 / 内存越界）。
        return { ok: false, reason: `fetch_error:${String(e)}` };
      }
      return ok ? { ok: true, reason: '' } : { ok: false, reason: lastLoadError() };
    }
    let resp: Response;
    try {
      resp = await fetch(url);
    } catch (e) {
      return { ok: false, reason: `fetch_error:${String(e)}` };
    }
    if (!resp.ok) return { ok: false, reason: `http_${resp.status}` };
    let ok: boolean;
    try {
      ok = loader(new Uint8Array(await resp.arrayBuffer()));
    } catch (e) {
      // loader 自身抛错（wasm 未就绪 / 内存越界）——同属 fetch 步之后的失败，带原因回报。
      return { ok: false, reason: `fetch_error:${String(e)}` };
    }
    if (ok) return { ok: true, reason: '' };
    return { ok: false, reason: lastLoadError() };
  };
  const [cell, leaf] = await Promise.all([
    load(advisorNetUrl('cell'), glue?.advisor_cell_net_load_bytes?.bind(glue), netBytes?.cell),
    load(advisorNetUrl('leaf'), glue?.advisor_leaf_net_load_bytes?.bind(glue), netBytes?.leaf),
  ]);
  return { cell, leaf };
}

ctx.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as {
    type?: string;
    canary?: string;
    jobKey?: number;
    snapshot?: ArrayBuffer;
    netBytes?: AdvisorWorkerNetBytes;
    /** ADR-487：主窗同源信念域/配置（init 携带；缺省 ⇒ 单世界旧行为）。 */
    belief?: { domainJson?: string; configJson?: string; priorJson?: string };
  };
  switch (msg?.type) {
    case 'init': {
      if (poisoned) return;
      try {
        // 动态加载与主窗同一份 wasm 胶水（@vite-ignore：产物在 public/，不进打包图；
        // URL 单源见 assetPaths）。
        const mod = (await import(/* @vite-ignore */ wasmGlueUrl())) as Record<
          string,
          unknown
        >;
        await (mod.default as () => Promise<unknown>)();
        glue = mod as unknown as AdvisorWorkerGlue;
      } catch (e) {
        post({ type: 'handshake_failed', reason: 'worker_wasm_load_failed', workerCanary: String(e), mainCanary: msg.canary ?? '' });
        poisoned = true;
        return;
      }
      if (!glue || typeof glue.build_canary !== 'function') {
        post({ type: 'handshake_failed', reason: 'worker_wasm_load_failed', workerCanary: 'no-glue', mainCanary: msg.canary ?? '' });
        poisoned = true;
        return;
      }
      // 快照通道导出守卫（复核 #84 [medium]）：旧产物缺任一导出 ⇒ job 分支会抛
      // TypeError（unhandled rejection，连 gone 都不回）。握手期一次性判齐，缺导出
      // 按 handshake_failed 降级——比逐 job 静默停摆可观察。
      if (
        typeof glue.advisor_job_start_from_snapshot !== 'function' ||
        typeof glue.advisor_job_step !== 'function' ||
        typeof glue.advisor_job_assemble !== 'function'
      ) {
        post({ type: 'handshake_failed', reason: 'snapshot_exports_missing', workerCanary: 'old-wasm-artifact', mainCanary: msg.canary ?? '' });
        poisoned = true;
        return;
      }
      const workerCanary = glue.build_canary();
      // ADR-460 D3.5 启动握手：构建标识不一致 = 主窗与 Worker 的 wasm 不同批，
      // 快照解码/对账都不可信 ⇒ 停发（engine_version_mismatch），主窗降级 inline。
      if (workerCanary !== (msg.canary ?? '')) {
        post({ type: 'handshake_failed', reason: 'engine_version_mismatch', workerCanary, mainCanary: msg.canary ?? '' });
        poisoned = true;
        return;
      }
      // ADR-487：主窗随 init 带来同一份合法域、配置与可选先验包（两侧同源；Tauri 下先验包
      // 也由主窗经 IPC 读取数据包同一文件后随载荷下发——DBT-AI-003 ①）。缺字段/旧产物 ⇒
      // 只在本侧保持单世界旧行为，不阻断握手；先验缺失/非法由采样器显式降级
      // `skills:prior_missing_uniform_learnable`（L1-019），不伪造先验。
      const belief = msg.belief as
        | { domainJson?: string; configJson?: string; priorJson?: string; priorReason?: string }
        | undefined;
      let domainInstalled = false;
      if (belief?.domainJson && typeof glue.install_belief_world_domain === 'function') {
        try {
          domainInstalled = Number(glue.install_belief_world_domain(belief.domainJson)) > 0;
        } catch {
          /* 域非法/旧产物：保持单世界 */
        }
      }
      if (belief?.priorJson && typeof glue.install_prior_bundle === 'function') {
        try {
          glue.install_prior_bundle(belief.priorJson);
        } catch {
          /* 先验包非法：旧先验/缺省 uniform（采样器显式降级） */
        }
      }
      if (domainInstalled && belief?.configJson && typeof glue.set_advisor_belief_config === 'function') {
        try {
          glue.set_advisor_belief_config(belief.configJson);
        } catch {
          /* 配置非法：保持缺省关闭 */
        }
      }
      const valueNets = await loadValueNets(msg.netBytes);
      post({ type: 'ready', canary: workerCanary, valueNets, memMb: wasmMemMb() });
      return;
    }
    case 'job': {
      if (poisoned || !glue || !msg.snapshot) return;
      // 新决策点 = 覆盖旧作业（wasm 作业表单槽同语义）；旧循环经代际令牌自行退出。
      const prevJobId = currentJob?.jobId ?? 0;
      const started = glue.advisor_job_start_from_snapshot(new Uint8Array(msg.snapshot));
      let jobId = 0;
      let stopPayload: string | null = null;
      if (typeof started === 'string' && started) {
        try {
          const parsed = JSON.parse(started) as { job_id?: number; stop_payload?: string | null };
          jobId = Number(parsed.job_id ?? 0) || 0;
          stopPayload = typeof parsed.stop_payload === 'string' ? parsed.stop_payload : null;
        } catch {
          jobId = 0;
        }
      }
      if (jobId > 0) {
        currentJob = { jobKey: msg.jobKey ?? 0, jobId, assembledAtSims: 0 };
        pumpGeneration += 1;
        void pumpLoop(pumpGeneration);
      } else {
        // 开不了（解码失败=版本错位兜底 / 硬闸载荷）：停旧作业（复核 #84 [low]：原实现
        // 只置 null 不停旧树）+ 翻代际让在途循环退出 + 透传 gone。
        if (prevJobId > 0) {
          try {
            glue.advisor_job_stop(prevJobId);
          } catch {
            /* 作业可能已被覆盖 */
          }
        }
        currentJob = null;
        pumpGeneration += 1;
        post({ type: 'gone', jobKey: msg.jobKey ?? 0, stopPayload });
      }
      return;
    }
    case 'stop': {
      if (currentJob && glue) {
        glue.advisor_job_stop(currentJob.jobId);
        // 停止位翻转后立刻装配一次，让 finished 状态与最终数字可见（同 inline 口径）。
        const adviceJson = glue.advisor_job_assemble(currentJob.jobId);
        if (typeof adviceJson === 'string') {
          post({ type: 'assembled', jobKey: currentJob.jobKey, adviceJson, memMb: wasmMemMb() });
        }
        currentJob = null;
      }
      return;
    }
    case 'shutdown': {
      // 尽力而为（复核 #84 [low]）：terminate 立即终止、不排空消息队列，本消息大概率
      // 不可达——真正的回收是 terminate 随整个 Worker/wasm 实例一并释放，此分支只是
      // 万一消息赶上了的兜底。
      if (currentJob && glue) {
        try {
          glue.advisor_job_drop(currentJob.jobId);
        } catch {
          /* 丢弃失败随 Worker 终止一并回收 */
        }
        currentJob = null;
      }
      return;
    }
    default:
      break;
  }
};
