/**
 * 桌面网关闸门（原「离线 API 闸门」；批C C1 2026-09-08 范围升级：
 * ADR-005「桌面纯离线」→「可配置服务端」，用户已拍板全量对齐方向）
 *
 * 背景（第零批冒烟实测，2026-09-07）：dev/打包态下 vite 静态服务器对 `/api/*`
 * 返回 200 + index.html（SPA 回退不检查 Accept），axios 会把 HTML 字符串当成功
 * 响应 resolve，复用页把非数组当数据渲染直接白屏（如 PetVersionAdjustmentsPage
 * 的 `visible.map is not a function`）。
 *
 * 行为（本版本）：
 * - 未配置服务器（gatewayConfig 无配置）：维持原契约不变——所有 axios 请求按
 *   「网络错误」拒绝（code = ERR_DESKTOP_OFFLINE），走各复用页既有 catch →
 *   错误/空态分支，现有页面零回归。
 * - 已配置服务器：仅放行 /api 前缀请求（域白名单，非配置服务器一律拒）——
 *   · 相对路径（web-app api 层实例 baseURL '/api' 快照于实例创建，含
 *     formationTemplates/plazaFormation 的独立实例）：重写为 {服务器}/api/... 后
 *     委托 axios 内建适配器；
 *   · 绝对 URL：仅当 origin = 配置服务器 且路径 /api 前缀；
 *   · 其余（同源非 /api、其他域）：拒绝，同 ERR_DESKTOP_OFFLINE 码（消费方 catch
 *     分支保持同构；桌面壳内 axios 仅承载 API 流量，静态资源走标签/fetch 不设限）。
 *   服务器不可达 / CORS 失败自然走各页既有 catch 错误分支。
 * - 同步 axios.defaults.baseURL = 基地址（含初次加载与运行期配置变更）：裸 axios
 *   调用（如 client.ts 401 刷新的 `/api/auth/refresh`）经此获得正确基地址，绝对化后
 *   落入上方「绝对 URL」白名单分支；实例 baseURL 已快照不受影响。
 *
 * 时序约束：必须在 main.tsx 中先于 `./App` 导入（ESM 按声明序执行）——
 * axios.create 实例创建时快照 defaults.adapter，本模块晚于实例创建则对其失效；
 * 前置的 @web/i18n 仅引 i18n 库与文案 JSON，无 axios 依赖（已核）。
 * 配置源 gatewayConfig 为同步读（localStorage 模块加载即得），无启动竞态。
 *
 * ✅ 符合 L1-013（网络 IO 收口）、L2-013（失败可观测：console.warn + 明确错误码）
 */
import axios from 'axios';
import type { AxiosDefaults, InternalAxiosRequestConfig } from 'axios';
import { invoke } from '@tauri-apps/api/core';
import { getConfiguredServerUrl, getGatewayApiBase, subscribeGatewayChanges } from './gatewayConfig';

const OFFLINE_CODE = 'ERR_DESKTOP_OFFLINE';

/** axios 内建适配器（浏览器 = xhr）：替换 defaults 前捕获，放行请求最终委托给它 */
const nativeAdapter = axios.getAdapter(
  axios.defaults.adapter as NonNullable<AxiosDefaults['adapter']>,
);

function rejectRequest(config: InternalAxiosRequestConfig, label: string, reason: string): never {
  console.warn(`[offlineApiGate] 拒绝请求（${reason}）: ${label}`);
  throw Object.assign(new Error(`桌面网关：请求被拒绝（${reason}；${label}）`), {
    isAxiosError: true,
    code: OFFLINE_CODE,
    config,
  });
}

/** axios buildFullPath 语义：绝对 url 直通（不得与 baseURL 拼接），相对才合并 */
function resolveFullPath(baseURL: string, url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (!url) return baseURL;
  if (!baseURL) return url;
  return `${baseURL.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`;
}

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

axios.defaults.adapter = async (config) => {
  const label = `${(config.method ?? 'get').toUpperCase()} ${config.url ?? ''}`;
  const serverUrl = getConfiguredServerUrl();

  // 未配置服务器：全拒（与 2026-09-07 离线契约同语义）
  if (!serverUrl) rejectRequest(config, label, '未配置服务器');

  const fullPath = resolveFullPath(config.baseURL ?? '', config.url ?? '');

  // V53 决策留痕（2026-09-30 排障）：每次重写决策一行——baseURL 是什么/走哪个分支，
  // 「预热 reject 非 /api 路径」类问题的直接证据（诊断面，稳定后可撤）。
  void invoke('assistant_diag_log', {
    scope: 'gate',
    message: `decision ${label} fullPath=${fullPath.slice(0, 80)} instBase=${String(config.baseURL ?? '').slice(0, 40)} defBase=${String(axios.defaults.baseURL ?? '').slice(0, 40)}`,
  }).catch(() => {});

  // 绝对 URL：白名单域 + /api 路径才放行
  if (/^https?:\/\//i.test(fullPath)) {
    const target = new URL(fullPath);
    const server = new URL(serverUrl);
    if (target.origin !== server.origin) rejectRequest(config, label, '目标域不在白名单');
    if (!isApiPath(target.pathname)) rejectRequest(config, label, '非 /api 路径');
    return nativeAdapter(config);
  }

  // 相对路径：仅 /api 前缀放行，重写到配置服务器（config.url 绝对化即完成重写，
  // 适配器内 buildFullPath 对绝对 url 直通，baseURL 无需改动）
  if (isApiPath(fullPath)) {
    const apiBase = getGatewayApiBase(serverUrl);
    if (apiBase) {
      config.url = apiBase + fullPath.slice('/api'.length);
      return nativeAdapter(config);
    }
  }

  rejectRequest(config, label, '非 /api 路径');
};

// baseURL 注入：初次加载 + 订阅运行期配置变更（未配置回置空串 = axios 原始默认）
const applyBaseURL = (serverUrl: string | null): void => {
  axios.defaults.baseURL = serverUrl ?? '';
};
applyBaseURL(getConfiguredServerUrl());
subscribeGatewayChanges(applyBaseURL);

// V53 实例接管补丁（2026-09-29 netlog 定案）：`axios.create()` 会在**创建时**把当时的
// defaults 合并快照进 `instance.defaults`（baseURL 与 adapter 都固化）——web-app/api
// 下多个 `axios.create` 实例（client/plazaFormation/formationTemplates/commonBuilds）
// 在模块求值期创建，**早于**本 gate（main chunk 体内执行）注入 adapter/baseURL ⇒
// 这些实例各自持有「baseURL='/api' + 内建 xhr adapter」的旧快照，请求全部打到
// tauri.localhost/api（本地 SPA 回退 404/HTML）——netlog 实测 612:19 的分流悬殊即此
// （登录 auth/me / 通知 / 阵容列表全在此列，表现=「登录没反应/广场没阵容」）。
// 修法 = **运行时全局桥**（web-app 不能反向 import desktop-app）：本模块挂
// `window.__LOY_GATE__`，web-app/api 实例经桥注册 **request 拦截器**（每次请求把
// config.baseURL 钉到当前网关 + adapter 回填一次）——注册时机竞态无关紧要，拦截器
// 在请求时读实时值。Web 构建（无桥）下零成本跳过（同源 `/api` 本就是 Web 语义）。
// 消费队列 + 挂桥（见 desktopGate.ts 队列版注释）：boot 链 chunk 早于本模块求值，
// 实例注册时 __LOY_GATE__ 尚未挂载 ⇒ register-once 会静默空转（实锤：auth/me 打
// tauri 而 plazaFormation 打 prod——同桥不同果即队列缺失）。此处消费
// window.__LOY_GATE_QUEUE__ 全量接管，之后 register 即时接管。
const pendingClients: Array<{
  defaults: { baseURL?: string; adapter?: unknown };
  interceptors: { request: { use: (fn: (config: unknown) => unknown) => void } };
}> = [];
function takeOver(instance: {
  defaults: { baseURL?: string; adapter?: unknown };
  interceptors: { request: { use: (fn: (config: unknown) => unknown) => void } };
}): void {
  instance.defaults.adapter = axios.defaults.adapter;
  instance.interceptors.request.use((config) => {
    // 每次请求钉 baseURL（请求级 config 优先级最高，压过实例快照的旧值）。
    // V53 补丁（16:28 会话预热失败回归）：**取到空值不钉**——启动播种完成前
    // getConfiguredServerUrl() 可能为 null，钉空串会让 mergeConfig 退回相对 url
    // ⇒ gate 相对分支 reject「非 /api 路径」。保留实例快照（'/api'）让重写分支吃它。
    const server = getConfiguredServerUrl();
    // 钉 **apiBase（含 /api）**：实例的请求路径不带 /api 前缀（如 '/formation-templates/...'），
    // 钉裸基地址会让绝对分支判「非 /api 路径」reject（06:10 决策日志实锤）。
    if (server) (config as { baseURL?: string }).baseURL = getGatewayApiBase(server) ?? undefined;
    return config;
  });
}
function attachGateBridge(): void {
  const w = window as Window & {
    __LOY_GATE_QUEUE__?: Array<{
      defaults: { baseURL?: string; adapter?: unknown };
      interceptors: { request: { use: (fn: (config: unknown) => unknown) => void } };
    }>;
    __LOY_GATE__?: unknown;
  };
  for (const instance of w.__LOY_GATE_QUEUE__ ?? []) pendingClients.push(instance);
  w.__LOY_GATE_QUEUE__ = [];
  for (const instance of pendingClients) takeOver(instance);
  w.__LOY_GATE__ = { register: (instance) => {
    pendingClients.push(instance);
    takeOver(instance);
  } };
  // V53 fetch 出口（aiAssistant 用裸 fetch + 相对 '/api/...' URL——fetch 在桌面 webview
  // 被环境吞且不受 axios gate 管辖）：暴露当前 apiBase 供其拼绝对 URL。
  (w as unknown as { __LOY_GATE_API_BASE__?: () => string | null }).__LOY_GATE_API_BASE__ =
    () => {
      const server = getConfiguredServerUrl();
      return server ? getGatewayApiBase(server) : null;
    };
}
attachGateBridge();
