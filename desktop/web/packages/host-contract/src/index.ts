/**
 * Loy Showdown · Host Bridge v1 契约（唯一真相源）
 *
 * 目的：让同一份 `web-app` 在 Web / Windows(Tauri) / Android / iOS / HarmonyOS
 * 等不同宿主里运行，而各端只需要实现同一套**很小**的宿主能力接口。
 *
 * 设计约束（不可改）：
 * - JS 表面只有 3 个入口：capabilities / invoke / invokeAsync。
 *   新增能力只加方法名，不新增注入对象，避免每端改一次 WebView 注入代码。
 * - 统一信封：{ ok: true, data } | { ok: false, error: { code, message } }。
 * - 能力协商：页面必须先读 capabilities()，缺失能力必须显式降级（L1-019），
 *   禁止静默假装成功。
 * - 安全：宿主只允许白名单方法；不得暴露任意 invoke / eval / 文件系统整盘访问。
 * - 版本：v1 只做**加法**（加方法/加字段）；破坏性变更必须开 v2 并双版本并存。
 *
 * ✅ 符合 L1-012（跨语言边界显式隔离）、L1-016（单源）、L1-019（禁止静默近似）
 */

/** 桥协议标识。宿主返回的 `schema` 必须逐字一致，否则页面视为不可用。 */
export const HOST_BRIDGE_SCHEMA = 'loy_host/v1' as const;

/** 宿主平台标识。`web` 表示没有原生壳（纯浏览器）。 */
export type HostPlatform = 'android' | 'ios' | 'harmony' | 'windows' | 'web';

/** 系统深浅色（宿主视角；WebView 的 prefers-color-scheme 不总是可信）。 */
export type HostColorScheme = 'light' | 'dark';

/** 错误码闭集。新增错误码属于 v1 加法，页面必须对未知码走 `failed` 兜底。 */
export type HostErrorCode = 'unsupported' | 'denied' | 'failed' | 'bad_request';

export interface HostError {
  code: HostErrorCode;
  message: string;
}

/** 所有桥调用统一信封。 */
export type HostResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: HostError };

/** 宿主基本信息。 */
export interface HostInfo {
  schema: typeof HOST_BRIDGE_SCHEMA;
  platform: HostPlatform;
  /** 应用版本号（如 Android versionName）；纯 Web 可为构建版本。 */
  appVersion: string;
  /** 桥协议版本；当前固定 1。 */
  bridgeVersion: number;
  /**
   * 宿主视角的系统深浅色（v1 加法，可选）。
   * WebView 的 `prefers-color-scheme` 受宿主主题影响可能恒为 light，页面在
   * theme=system 时应优先消费本字段；缺失则回落 matchMedia。
   */
  colorScheme?: HostColorScheme;
  /**
   * API 基址（v1 加法，可选；含 `/api` 后缀，如 `https://loyshowdown.com/api`）。
   * 壳从本地资源加载页面时，`/api` 相对路径会落到虚拟 origin，必须由宿主给出绝对基址；
   * 纯 Web / 桌面旧路径缺失即沿用同源 `/api`。
   */
  apiBase?: string;
  /**
   * 页面是否来自壳内打包资源（v1 加法，可选）。
   * true 时页面应跳过 Web 版本探针与 Service Worker 注册（随 APK 更新，不走 Web 热更）。
   */
  bundledAssets?: boolean;
  /**
   * 宿主是否**具备**悬浮助手能力（v1 加法，可选；缺失视为 true）。
   *
   * 语义自 2026-11-25 收窄为**平台能力存在性**（不是「当前账号能否用」）：
   * - true：本宿主有原生悬浮球链路（如 Android），账号门禁见 `assistantStatus.capabilityAllowed`；
   * - false：平台根本没有该能力（如纯 Web），不得展示「战斗助手（客户端）」等原生引流入口。
   */
  assistantEnabled?: boolean;
  /**
   * 宿主是否**自带原生助手行**（v1 加法，2026-11-27 ADR-417，可选；缺失视为 false）。
   *
   * true 时页面必须隐藏自己的助手行（能力 + 开关由壳在首页顶部原生渲染，离线可用、
   * 不随 web 版本漂移）；缺失/false 的宿主（Web/Windows/旧壳）保持网页行。
   *
   * ★ 读取入口是 **getHostInfo**（不是 capabilities）：本字段属于宿主信息面；
   * 2026-11-27 实机首验发现 web 侧误读 capabilities（永为 undefined ⇒ 双行），此处为契约单点。
   */
  assistantRowNative?: boolean;
}

/**
 * 悬浮助手状态（`assistantStatus` 结果，v1 加法 2026-11-25）。
 *
 * 门禁口径：`capabilityAllowed` 为服务端 entitlement + 离线缓存的**账号级**资格
 * （fail-closed：未确认 = false），与原生启动闸 `FloatingBallController.start` 同源；
 * 页面据此决定开关是否可交互，**不得**用它替代原生闸（改包可绕过 UI 但绕不过服务端）。
 *
 * 2026-11-25 实机「有球没 VPN」后补 vpn / permissions 三组——悬浮助手 = 悬浮球 +
 * 协议采集两件事，状态面缺一不可（否则页面分不清「球开了没抓帧」与「全好了」）。
 */
export interface AssistantStatus {
  /** 能力准入（2026-11-29 起 beta 退出：默认 true，仅灰测可下发 false）。 */
  capabilityAllowed: boolean;
  /** 原生悬浮球服务是否运行中。 */
  running: boolean;
  /** 用户的启停意图位（服务重启是否复活由它决定）。 */
  powerIntent: boolean;
  /** 协议采集服务（VPN）是否运行中。 */
  vpnRunning: boolean;
  /**
   * 系统侧真值：本应用 VPN 网络是否仍连接（2026-11-25「球关了状态栏 VPN 钥匙还在」）。
   * 旧壳可能无此字段 ⇒ 消费方按 `vpnRunning` 兜底。
   */
  vpnSystemUp?: boolean;
  /** 采集服务实例是否存活（内存侧；与 `vpnSystemUp` 正交，可区分「服务没了接口还在」）。 */
  vpnInstanceAlive?: boolean;
  /** 最近一轮关闭后审计行（+2s/+6s/+12s；诊断取证用，未审计过为 null）。 */
  vpnAudit?: string | null;
  /** VPN 授权是否已授予（系统 establish() 曾成功且未撤销）。 */
  vpnConsent: boolean;
  /** 权限三件套（对齐旧原生 gate.ready）：悬浮窗 / 无障碍 / VPN 授权。 */
  permissions: {
    /** 悬浮窗权限（悬浮球可见的前提）。 */
    overlay: boolean;
    /** 无障碍服务（游戏内手势/截图兜底）。 */
    accessibility: boolean;
    /** VPN 授权（抓帧）。 */
    vpnConsent: boolean;
  };
}

/** 能力清单：宿主实际实现的方法名（未列出的方法即不可用）。 */
export interface HostCapabilities {
  schema: typeof HOST_BRIDGE_SCHEMA;
  platform: HostPlatform;
  appVersion: string;
  methods: HostMethodName[];
}

/** v1 方法名闭集。 */
export type HostMethodName =
  | 'getHostInfo'
  | 'openExternal'
  | 'copyText'
  | 'shareText'
  | 'toast'
  | 'getSafeArea'
  | 'scanImage'
  | 'pickFile'
  | 'secureStorage'
  // v1 加法（2026-11-23 · ADR-385 §6.8）：羁绊排行采集控制面从原生页收敛到 web 页。
  // 宿主不实现时必须显式降级（页面隐藏开发者区并说明），禁止假装成功。
  | 'harvestStatus'
  | 'harvestSetEnabled'
  | 'harvestSetUploadConfig'
  | 'harvestUploadLatest'
  // v1 加法（2026-11-24）：采集 VPN 独立开关/授权（发布版悬浮助手 UI 禁用后采集链补口）。
  | 'harvestVpnSetEnabled'
  | 'harvestVpnConsent'
  // v1 加法（2026-11-24）：采集链权限检查（悬浮窗 / 无障碍 / VPN）与系统设置入口。
  | 'harvestPermissions'
  | 'harvestOpenPermissionSettings'
  // v1 加法（2026-11-25 · ADR-385 §6.8 永久原生边界补口）：悬浮助手原生球启停。
  // 语义：助手是**永久原生能力**（悬浮窗/无障碍/VPN 链路），Web 只做开关入口；
  // 能否用由宿主侧账号门禁（BetaAccessGate：服务端 entitlement + 离线缓存，fail-closed）决定。
  | 'assistantStatus'
  | 'assistantSetEnabled'
  // v1 加法（2026-11-25 · ADR-406 根治批）：WebView 登录态回写原生鉴权仓库。
  // 薄壳后登录只在 WebView 发生，原生 sessionFlow 恒 null ⇒ BetaAccessGate 永远
  // fail-closed；登录/登出后必须同步，否则原生能力的账号门禁集体失效。
  | 'authSync'
  // v1 加法（2026-11-29 · ADR-426 D3.6）：第二屏（盒子）推送配置与配对。
  // 推送本身在原生（采集服务产出 panel_snapshot/v2），Web 只做配置面；
  // 配对走原生（避免 WebView mixed-content 与 token 落 localStorage）。
  | 'boxPushGet'
  | 'boxPushSet'
  | 'boxPushPairStart'
  | 'boxPushPairConfirm';

export type HostMethodMode = 'sync' | 'async';

/**
 * 方法规格。`since` 用于版本说明（v1 / v1.1）；
 * `params` / `result` 为 JSON 形状说明，真源以本文件下方接口为准。
 */
export interface HostMethodSpec {
  name: HostMethodName;
  mode: HostMethodMode;
  since: 'v1' | 'v1.1';
  params: string;
  result: string;
  /** 是否必须由宿主声明能力后才允许调用（v1.1 预留能力默认 true）。 */
  requiresCapability: boolean;
}

/**
 * v1 方法表。**同步方法必须立刻返回**；耗时/需要系统 UI 的方法必须走 async。
 * P0 Android 只实现前 6 个同步方法；v1.1 三个 async 方法按迁移批次启用。
 */
export const HOST_METHODS_V1: readonly HostMethodSpec[] = [
  {
    name: 'getHostInfo',
    mode: 'sync',
    since: 'v1',
    params: '{}',
    result: 'HostInfo',
    requiresCapability: false,
  },
  {
    name: 'openExternal',
    mode: 'sync',
    since: 'v1',
    params: '{ url: string }  // 仅 http/https',
    result: '{ opened: boolean }',
    requiresCapability: true,
  },
  {
    name: 'copyText',
    mode: 'sync',
    since: 'v1',
    params: '{ text: string }',
    result: '{ copied: boolean }',
    requiresCapability: true,
  },
  {
    name: 'shareText',
    mode: 'sync',
    since: 'v1',
    params: '{ text: string; title?: string }',
    result: '{ shared: boolean }',
    requiresCapability: true,
  },
  {
    name: 'toast',
    mode: 'sync',
    since: 'v1',
    params: '{ text: string }',
    result: '{ shown: boolean }',
    requiresCapability: true,
  },
  {
    name: 'getSafeArea',
    mode: 'sync',
    since: 'v1',
    params: '{}',
    result: 'HostSafeArea',
    requiresCapability: true,
  },
  {
    name: 'scanImage',
    mode: 'async',
    since: 'v1.1',
    params: "{ source: 'camera' | 'gallery'; purpose?: string }",
    result: '{ dataUrl: string; mime: string; width: number; height: number }',
    requiresCapability: true,
  },
  {
    name: 'pickFile',
    mode: 'async',
    since: 'v1.1',
    params: '{ accept?: string[]; multiple?: boolean }',
    result: '{ files: { name: string; mime: string; size: number; dataBase64: string }[] }',
    requiresCapability: true,
  },
  {
    name: 'secureStorage',
    mode: 'async',
    since: 'v1.1',
    params: "{ op: 'get' | 'set' | 'delete'; key: string; value?: string }",
    result: '{ value?: string }',
    requiresCapability: true,
  },
] as const;

/** 安全区（CSS px）。WebView 边缘到系统栏的距离；无系统栏时为 0。 */
export interface HostSafeArea {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface OpenExternalParams {
  url: string;
}

export interface CopyTextParams {
  text: string;
}

export interface ShareTextParams {
  text: string;
  title?: string;
}

export interface ToastParams {
  text: string;
}

export interface ScanImageParams {
  source: 'camera' | 'gallery';
  purpose?: string;
}

export interface ScanImageResult {
  dataUrl: string;
  mime: string;
  width: number;
  height: number;
}

export interface PickFileParams {
  accept?: string[];
  multiple?: boolean;
}

export interface PickFileResult {
  files: Array<{
    name: string;
    mime: string;
    size: number;
    dataBase64: string;
  }>;
}

export interface SecureStorageParams {
  op: 'get' | 'set' | 'delete';
  key: string;
  value?: string;
}

export interface SecureStorageResult {
  value?: string;
}

/**
 * 宿主注入到 `window.__LOY_HOST__` 的对象形状。
 *
 * - `capabilities()` / `invoke()` 返回 JSON 字符串（Android `@JavascriptInterface`
 *   只能返回原始类型；跨端统一为字符串，页面侧负责 parse）。
 * - `invokeAsync` 完成后，宿主调用 `window.__LOY_HOST_RESOLVE__(callbackId, envelopeJson)`。
 */
export interface HostBridgeSurface {
  capabilities(): string;
  invoke(method: string, paramsJson: string): string;
  invokeAsync(method: string, paramsJson: string, callbackId: string): void;
}

/** 异步结果回传的全局函数名（页面侧注册）。 */
export const HOST_RESOLVE_GLOBAL = '__LOY_HOST_RESOLVE__' as const;

export type HostResolveFn = (callbackId: string, envelopeJson: string) => void;
