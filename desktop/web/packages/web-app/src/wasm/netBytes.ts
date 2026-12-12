/**
 * ADR-469b / issue #149：价值网 ONNX 字节的 **Tauri IPC 通道**（绕开桌面壳 http 静态服务）。
 *
 * 背景（2026-12-12 打包装机态取证）：Tauri WebView2 同源内 `/wasm/*` 全 200，而
 * `/models/*.onnx` 全 404——桌面壳的 http 静态资产服务层不含 `models/` 目录（构建期
 * dist 有模型，出包闸也过）。结论：模型字节不能依赖 http 通道，改为主窗经 Tauri
 * invoke 向 Rust 要字节（`read_bundled_model_bytes` 命令读随包资源），再喂给各加载点；
 * http 路径保留为合法回退（Web / 非 Tauri / IPC 失败）。
 *
 * **文件名单一真相源（同步义务）**：`BUNDLED_MODEL_REL_PATHS` 是三个随包模型 posix
 * 相对路径的唯一 TS 来源；Rust 侧白名单数组
 * `desktop/src-tauri/src/bundled_model_bytes.rs::ALLOWED_MODEL_REL_PATHS` 是它的**镜像**，
 * 改任何一项必须同时改另一处（新增模型 = 两处都加，否则命令侧 `model_not_allowed`）。
 *
 * 探测口径与 `damageCore.ts` 的原生计算通道逐字一致：只认 `window.__TAURI_INTERNALS__.invoke`，
 * 不 import `@tauri-apps/*`（web 构建零影响）；探测一次并缓存，非 Tauri / 探测失败永久返回 null。
 *
 * Tauri v2 invoke 参数：Rust 命令参数 `rel: String` 在 JS 侧按 camelCase 传（单词无差异，
 * 故 `{ rel }` 直接可用）；命令返回 `tauri::ipc::Response::new(bytes)` = 原始二进制，
 * JS 侧 resolve 为 `ArrayBuffer`（零 JSON 包装）。
 */

/** 三类价值网的 posix 相对路径（相对项目根 / bundle.resources 目标目录）。 */
export const BUNDLED_MODEL_REL_PATHS = {
  /** 军师格子岗：post-action cell-net（ADR-179 A）。 */
  cell: 'models/value_net_v2_3008_observed_cell.onnx',
  /** 军师叶岗：decision-point student（ADR-179 B）。 */
  leaf: 'models/value_net_v2_3008_observed.onnx',
  /** 对手网：3008 omniscient（仅对局 AI side 1 叶评估）。 */
  opponent: 'models/value_net_v2_3008.onnx',
} as const;

export type NetKind = keyof typeof BUNDLED_MODEL_REL_PATHS;

/** Worker init 消息可携带的字节（主窗走 IPC 取到才有；缺字段 = 该岗 Worker 回退 http）。 */
export interface AdvisorWorkerNetBytes {
  cell?: ArrayBuffer;
  leaf?: ArrayBuffer;
}

/** Rust 命令名（与 `bundled_model_bytes.rs` 的 `#[tauri::command] fn` 一致）。 */
const READ_BUNDLED_MODEL_COMMAND = 'read_bundled_model_bytes';

interface TauriInternals {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

let tauriInvoke: TauriInternals['invoke'] | null = null;
let tauriProbed = false;

/** 探测 Tauri 运行时并取原生 invoke（探测一次；非 Tauri / 探测失败永久返回 null）。 */
function ensureTauriInvoke(): TauriInternals['invoke'] | null {
  if (!tauriProbed) {
    tauriProbed = true;
    try {
      const internals =
        typeof window !== 'undefined'
          ? (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__
          : undefined;
      if (internals && typeof internals.invoke === 'function') {
        const nativeInvoke = internals.invoke;
        tauriInvoke = nativeInvoke.bind(internals);
      }
    } catch {
      tauriInvoke = null;
    }
  }
  return tauriInvoke;
}

/**
 * 取随包价值网字节：Tauri 运行时经 invoke 返回 ArrayBuffer；非 Tauri / 命令 Err /
 * 异常一律返回 null（调用方回退 http）。失败可观测由调用方 reason 记录（本函数按
 * 既有 `loadNetBytes` 契约静默，避免把探测噪声带进主窗启动链）。
 */
export async function loadNetBytes(kind: NetKind): Promise<ArrayBuffer | null> {
  const invoke = ensureTauriInvoke();
  if (!invoke) return null;
  try {
    const raw = await invoke(READ_BUNDLED_MODEL_COMMAND, { rel: BUNDLED_MODEL_REL_PATHS[kind] });
    if (raw instanceof ArrayBuffer) return raw;
    // 兼容性兜底：若桥把 Raw 包装成 TypedArray（不同 tauri 版本 / 传输层差异），
    // 复制成独立 ArrayBuffer 再返回（避免把视图的 offset 语义漏给调用方）。
    if (ArrayBuffer.isView(raw)) {
      const view = raw as ArrayBufferView;
      return (view.buffer as ArrayBuffer).slice(view.byteOffset, view.byteOffset + view.byteLength);
    }
    return null;
  } catch {
    return null;
  }
}

/** 测试专用：重置 Tauri 探测缓存（生产路径不调用）。 */
export function __resetNetBytesProbeForTests(): void {
  tauriProbed = false;
  tauriInvoke = null;
}
