/**
 * 桌面网关接管注册（V53，2026-09-29 netlog 定案 · 队列版）。
 *
 * 背景：`axios.create()` 在**创建时**快照当时 defaults（baseURL+adapter 固化进
 * instance.defaults）。桌面壳的 offlineApiGate 在 main chunk 体内注入 adapter/baseURL，
 * 而本包 api 实例所在的 chunk **早于** main 模块体求值（boot 静态链）⇒ 实例创建时
 * 桥尚未挂载，register-once 形态会静默空转（instance 永不被接管）——请求全部打到
 * 页面源 `tauri.localhost/api`（本地 SPA 回退 404/HTML），表现为登录无反应/广场空/
 * 通知 404（netlog 实测 612:19 分流悬殊）。
 *
 * 修复 = **window 队列**：实例一律推入 `window.__LOY_GATE_QUEUE__`（无论桥在不在）；
 * gate 挂桥时消费整条队列并对后续 register 即时接管。接管动作 = 注册**请求拦截器**
 * （每次请求把 baseURL 钉到网关实时值——时序竞态无关紧要）+ 回填 adapter。
 * Web 构建/浏览器 dev 下 gate 永不消费队列 ⇒ 空数组零成本（同源 `/api` 本就是 Web 语义）。
 */
interface GatedInstance {
  defaults: { baseURL?: string; adapter?: unknown };
  // axios AxiosInstance 结构性子集（泛型宽松签名，规避 InternalAxiosRequestConfig
  // 缺索引签名的 TS2345；行为等价：注册一个请求拦截器）。
  interceptors: { request: { use: (fn: (config: any) => any) => void } };
}

declare global {
  interface Window {
    /** 桥挂载前的实例队列（offlineApiGate 挂桥时消费并清空；Web 构建下永存不消费） */
    __LOY_GATE_QUEUE__?: GatedInstance[];
    __LOY_GATE__?: { register: (instance: GatedInstance) => void };
  }
}

export function applyDesktopGate(instance: GatedInstance): void {
  try {
    const w = window as unknown as Window;
    if (w.__LOY_GATE__) {
      w.__LOY_GATE__.register(instance); // 桥已在：即时接管
      return;
    }
    // 桥未挂（chunk 求值序早于 main）：入队等消费
    (w.__LOY_GATE_QUEUE__ ??= []).push(instance);
  } catch {
    /* 非浏览器环境：跳过 */
  }
}

/** 桥的 apiBase 读数形态 */
interface DesktopGateUrlBridge {
  apiBase?: () => string | null;
}

/**
 * 读桌面网关桥给出的 API 基址（实际形态如 `https://loyshowdown.com/api`，含 `/api` 后缀）。
 *
 * 实际实现效果：桥挂两种形态（函数 / `{apiBase()}` 对象）都兼容读取；Web 构建/浏览器
 * dev 下桥永不存在 ⇒ 返回 null；非浏览器环境或桥抛异常同样返回 null（不外抛）。
 */
export function getGatewayApiBase(): string | null {
  try {
    const bridge = (window as unknown as { __LOY_GATE_API_BASE__?: DesktopGateUrlBridge | (() => string | null) })
      .__LOY_GATE_API_BASE__;
    const apiBase = typeof bridge === 'function' ? bridge() : bridge?.apiBase?.();
    return apiBase ?? null;
  } catch {
    return null;
  }
}

/**
 * 解析请求 URL：桌面壳下把相对 '/api/...' 钉到网关绝对地址（fetch 在桌面 webview 被
 * 环境吞——V53 定案；axios 链走实例接管，裸 fetch 链走本 helper）；Web 下原样返回
 * （同源 '/api' 即正确语义）。绝对 URL 原样透传。
 */
export function resolveApiUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  const apiBase = getGatewayApiBase();
  if (apiBase) return apiBase + url.replace(/^\/api/, '');
  return url;
}
