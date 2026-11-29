/**
 * web-app 侧的 Host Bridge v1 消费层。
 *
 * 契约真源：`@loyshowdown/host-contract`（ADR-385）。
 * 本文件只做三件事：探测宿主、解析能力清单、把 JSON 信封转成类型化结果。
 * **不实现任何业务降级**——缺能力时由调用页按 L1-019 显示显式空态。
 *
 * ✅ 符合 L1-012（边界收口）/ L1-016（单源）/ L1-019（禁止静默）
 */
import {
  HOST_BRIDGE_SCHEMA,
  HOST_RESOLVE_GLOBAL,
  type AssistantStatus,
  type HostBridgeSurface,
  type HostCapabilities,
  type HostError,
  type HostInfo,
  type HostMethodName,
  type HostResolveFn,
  type HostResult,
} from '@loyshowdown/host-contract';

type HostGlobal = typeof globalThis & {
  __LOY_HOST__?: HostBridgeSurface;
  [HOST_RESOLVE_GLOBAL]?: HostResolveFn;
};

const BAD_ENVELOPE: HostError = { code: 'failed', message: 'host bridge 返回非 JSON' };

let cachedCaps: HostCapabilities | null | undefined;
let cachedInfo: HostInfo | null | undefined;
let resolveInstalled = false;
let pendingSeq = 0;

const pending = new Map<
  string,
  {
    settle: (result: HostResult<unknown>) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();

function host(): HostBridgeSurface | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as HostGlobal).__LOY_HOST__;
}

/** 是否运行在具备 Host Bridge 的原生壳内（纯 Web / 旧桌面路径为 false）。 */
export function isNativeHost(): boolean {
  return !!host();
}

/**
 * 读取并缓存能力清单。schema 不匹配 → null（视为不可用，禁止猜测其它版本）。
 * 缓存是安全的：同一 WebView 生命周期内壳版本不会变化。
 */
export function getHostCapabilities(): HostCapabilities | null {
  if (cachedCaps !== undefined) return cachedCaps;
  const bridge = host();
  if (!bridge) {
    cachedCaps = null;
    return cachedCaps;
  }
  try {
    const parsed = JSON.parse(bridge.capabilities()) as Partial<HostCapabilities>;
    cachedCaps =
      parsed.schema === HOST_BRIDGE_SCHEMA && Array.isArray(parsed.methods)
        ? (parsed as HostCapabilities)
        : null;
  } catch {
    cachedCaps = null;
  }
  return cachedCaps;
}

/** 宿主是否真的实现了某个方法（页面必须先问再调用）。 */
export function hostHasMethod(method: HostMethodName): boolean {
  return getHostCapabilities()?.methods.includes(method) ?? false;
}

/** 宿主信息；无壳或 schema 不符时 null。首次调用走桥，之后缓存。 */
export function getHostInfo(): HostInfo | null {
  if (cachedInfo !== undefined) return cachedInfo;
  const caps = getHostCapabilities();
  if (!caps) {
    cachedInfo = null;
    return cachedInfo;
  }
  const result = hostInvoke<HostInfo>('getHostInfo');
  cachedInfo =
    result.ok && result.data?.schema === HOST_BRIDGE_SCHEMA
      ? result.data
      : {
          schema: HOST_BRIDGE_SCHEMA,
          platform: caps.platform,
          appVersion: caps.appVersion,
          bridgeVersion: 1,
        };
  return cachedInfo;
}

/**
 * 宿主视角的系统深浅色。优先读壳实时推送的全局变量（`onConfigurationChanged` 更新），
 * 其次读一次 `getHostInfo`；无壳 → null（页面回落 matchMedia）。
 */
export function getHostColorScheme(): 'light' | 'dark' | null {
  if (typeof window !== 'undefined') {
    const live = (window as HostGlobal & { __LOY_HOST_COLOR_SCHEME__?: unknown })
      .__LOY_HOST_COLOR_SCHEME__;
    if (live === 'light' || live === 'dark') return live;
  }
  return getHostInfo()?.colorScheme ?? null;
}

/**
 * 宿主给出的 API 绝对基址（含 `/api`）。壳从本地资源加载页面时，
 * 页面里的相对 `/api` 会落到虚拟 origin，必须用本值。
 */
export function getHostApiBase(): string | null {
  const base = getHostInfo()?.apiBase?.trim();
  return base ? base.replace(/\/$/, '') : null;
}

/** 页面是否来自壳内打包资源（true 时跳过 Web 版本探针与 SW 注册）。 */
export function isBundledAssetsHost(): boolean {
  return getHostInfo()?.bundledAssets === true;
}

/**
 * 是否移动端宿主（android / ios / harmony 原生壳，或移动浏览器）。
 * 用于平台相关文案：移动端不得出现「Windows 内测」等桌面端表述。
 */
export function isMobileHostPlatform(): boolean {
  const platform = getHostInfo()?.platform ?? null;
  if (platform === 'android' || platform === 'ios' || platform === 'harmony') return true;
  if (platform) return false;
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|HarmonyOS/i.test(navigator.userAgent);
}

/**
 * 宿主是否**自带原生助手行**（2026-11-27 用户拍板 B：Android 首页原生开关，离线可用，不随 web 版本漂移）。
 *
 * 读 **getHostInfo**（契约为 `HostInfo.assistantRowNative`）。2026-11-27 实机首验：
 * 旧实现误读 `capabilities()`（该面没有此字段 ⇒ 恒 undefined ⇒ 原生行与网页面双写），
 * 此处按契约纠正，禁止再回读 capabilities。
 */
export function hasNativeAssistantRow(): boolean {
  return getHostInfo()?.assistantRowNative === true;
}

/** 宿主是否**具备**悬浮助手能力（缺失视为 true）——平台能力，非账号资格。 */
export function isAssistantEnabledHost(): boolean {
  return getHostInfo()?.assistantEnabled !== false;
}

/**
 * 悬浮助手状态（账号资格 + 运行态 + 启停意图）。
 *
 * 无能力或宿主未实现该方法时返回 null——调用页必须显式降级，不得假装成功（L1-019）。
 */
export function assistantStatus(): HostResult<AssistantStatus> | null {
  if (!isAssistantEnabledHost() || !hostHasMethod('assistantStatus')) return null;
  return hostInvoke<AssistantStatus>('assistantStatus');
}

/**
 * 启停原生悬浮球（`enabled=false` 即停止并收敛协议采集）。
 *
 * 无能力/无方法时返回 null；`ok=false` 时按 error.code 提示（`denied` = 宿主侧
 * 账号门禁拒绝，fail-closed）。
 */
export function assistantSetEnabled(enabled: boolean): HostResult<{ running: boolean }> | null {
  if (!isAssistantEnabledHost() || !hostHasMethod('assistantSetEnabled')) return null;
  return hostInvoke<{ running: boolean }>('assistantSetEnabled', { enabled });
}

/**
 * 把 WebView 登录态回写原生鉴权仓库（ADR-406 根治批）。
 *
 * 薄壳后登录只在 WebView 发生，原生 `AuthRepository.sessionFlow` 不知情 ⇒
 * `BetaAccessGate` 永远 fail-closed ⇒ 悬浮球/采集等原生能力的账号门禁集体失效。
 * 登录成功 / 会话恢复后调用本方法；登出时传 `{signedOut:true}`。
 *
 * 无宿主（纯 Web）返回 null——调用方静默跳过即可，不影响网页版自身登录。
 */
export function authSync(payload: {
  accessToken?: string;
  refreshToken?: string;
  session?: string;
  signedOut?: boolean;
}): HostResult<{ synced: boolean }> | null {
  if (!hostHasMethod('authSync')) return null;
  return hostInvoke<{ synced: boolean }>('authSync', payload);
}

/**
 * 注册「原生刷新了 token」的回调（ADR-406 token 轮换互踩修复）。
 *
 * 服务端 `refresh_token` 轮换（用一次作废旧值）——原生刷新拿走新 token 后，web 手上的
 * 旧 token 立刻失效、下次刷新被拒 ⇒ `clearSession` ⇒ 原生会话/门禁被连带清空。
 * 壳层刷新后经 `window.__LOY_HOST_AUTH_TOKENS__(access, refresh)` 推回，本函数接住。
 *
 * 无壳（纯 Web）注册了也不触发，不影响网页版自身登录。
 */
export function onHostAuthTokens(cb: (accessToken: string, refreshToken: string | null) => void): void {
  if (typeof window === 'undefined') return;
  (window as HostGlobal & { __LOY_HOST_AUTH_TOKENS__?: typeof cb }).__LOY_HOST_AUTH_TOKENS__ = cb;
}

function parseEnvelope<T>(raw: string | null | undefined): HostResult<T> {
  if (!raw) return { ok: false, error: BAD_ENVELOPE };
  try {
    const parsed = JSON.parse(raw) as HostResult<T>;
    if (parsed && typeof parsed === 'object' && 'ok' in parsed) return parsed;
    return { ok: false, error: BAD_ENVELOPE };
  } catch {
    return { ok: false, error: BAD_ENVELOPE };
  }
}

/** 同步方法统一入口。调用前请先 `hostHasMethod`。 */
export function hostInvoke<T>(method: HostMethodName, params?: unknown): HostResult<T> {
  const bridge = host();
  if (!bridge) {
    return { ok: false, error: { code: 'unsupported', message: 'no native host' } };
  }
  try {
    return parseEnvelope<T>(bridge.invoke(method, JSON.stringify(params ?? {})));
  } catch (e) {
    return {
      ok: false,
      error: { code: 'failed', message: e instanceof Error ? e.message : 'invoke failed' },
    };
  }
}

function ensureResolveHandler(): void {
  if (resolveInstalled || typeof window === 'undefined') return;
  resolveInstalled = true;
  (window as HostGlobal)[HOST_RESOLVE_GLOBAL] = (callbackId, envelopeJson) => {
    const entry = pending.get(callbackId);
    if (!entry) return;
    pending.delete(callbackId);
    clearTimeout(entry.timer);
    entry.settle(parseEnvelope(envelopeJson));
  };
}

/**
 * 异步方法统一入口（相机/文件选择/安全存储等）。
 * 宿主不实现或超时 → 显式错误，调用页必须显示可解释的降级。
 */
export function hostInvokeAsync<T>(
  method: HostMethodName,
  params?: unknown,
  timeoutMs = 15_000,
): Promise<HostResult<T>> {
  const bridge = host();
  if (!bridge) {
    return Promise.resolve({
      ok: false,
      error: { code: 'unsupported', message: 'no native host' },
    });
  }
  ensureResolveHandler();
  const callbackId = `loy_${Date.now()}_${pendingSeq++}`;
  return new Promise<HostResult<T>>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(callbackId);
      resolve({ ok: false, error: { code: 'failed', message: 'host timeout' } });
    }, timeoutMs);
    pending.set(callbackId, {
      settle: (result) => resolve(result as HostResult<T>),
      timer,
    });
    try {
      bridge.invokeAsync(method, JSON.stringify(params ?? {}), callbackId);
    } catch (e) {
      pending.delete(callbackId);
      clearTimeout(timer);
      resolve({
        ok: false,
        error: { code: 'failed', message: e instanceof Error ? e.message : 'invokeAsync failed' },
      });
    }
  });
}
