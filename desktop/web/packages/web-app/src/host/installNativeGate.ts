/**
 * 原生壳（Android/HarmonyOS 本地打包资源）的 API 网关接入。
 *
 * 背景：壳从 `https://appassets.androidplatform.net/app/` 这类虚拟 origin 加载页面，
 * 页面里的相对 `/api` 会落到虚拟 origin（无后端）。宿主在 `getHostInfo` 里给出
 * `apiBase`（如 `https://loyshowdown.com/api`）后，本模块复用桌面壳已有的
 * `__LOY_GATE_QUEUE__` / `__LOY_GATE__` 机制，把早于本模块求值的 axios 实例接管到绝对基址。
 *
 * 纯 Web / 桌面旧路径：`apiBase` 缺失 → 不安装任何东西，行为与之前完全一致。
 *
 * ✅ 符合 L1-013（IO 经统一 API 层）/ L1-016（单源），复用 desktopGate 队列而非另造一套
 */
import { getHostApiBase, isBundledAssetsHost } from './hostBridge';

interface GatedInstance {
  defaults: { baseURL?: string; adapter?: unknown };
}

interface NativeGateWindow {
  __LOY_GATE_QUEUE__?: GatedInstance[];
  __LOY_GATE__?: { register: (instance: GatedInstance) => void };
  __LOY_GATE_API_BASE__?: () => string | null;
}

/** 安装原生壳 API 基址（幂等；无 apiBase 时空操作）。 */
export function installNativeHostGate(): void {
  if (typeof window === 'undefined') return;
  const apiBase = getHostApiBase();
  if (!apiBase) return;
  const w = window as unknown as NativeGateWindow;
  if (w.__LOY_GATE__) return; // 已有桌面/原生网关：不覆盖

  const register = (instance: GatedInstance) => {
    instance.defaults.baseURL = apiBase;
  };
  w.__LOY_GATE_API_BASE__ = () => apiBase;
  w.__LOY_GATE__ = { register };
  for (const instance of w.__LOY_GATE_QUEUE__ ?? []) register(instance);
  w.__LOY_GATE_QUEUE__ = [];
}

/** 打包资源随 APK 更新：跳过 Web 版本探针与 SW 注册，避免缓存/版本口径分叉。 */
export function shouldUseWebUpdateAndSw(): boolean {
  return !isBundledAssetsHost();
}
