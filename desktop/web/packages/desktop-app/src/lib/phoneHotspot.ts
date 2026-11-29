/**
 * 热点采集模式批 1（ADR-355 / docs/规划_热点采集模式_v1.md §4）· `phone_hotspot*` 命令的
 * TS 契约封装。
 *
 * 【当前实际实现效果】
 * - **顶层零 import**（对齐 decisionSampler 惯例）：`@tauri-apps/api/core` 在调用时动态
 *   import，node --test 裸环境可直接测纯函数；
 * - `normalizePhoneHotspotState/Env`：wire → 强类型**机械归一**（缺字段补默认、clients
 *   归一为数组），**不做业务过滤**（广播/不可达过滤已在 Rust `filter_hotspot_clients` 完成）；
 * - 降级原因契约值与 Rust `assistant_hotspot::DEGRADED_*` 同名同义。
 *
 * UI 引导与采集接线归批 2；本模块批 1 只冻结契约（字段名 camelCase，禁止各处造名）。
 */

/** `phone_hotspot` 返回体（Rust `PhoneHotspotState` 同形）。 */
export interface PhoneHotspotState {
  ok: boolean;
  action: string;
  /** WinRT TetheringOperationalState 字面值（On / Off / InTransition / Unknown）。 */
  state: string;
  ssid: string;
  passphrase: string;
  error: string;
}

/** 热点客户端（手机）条目。 */
export interface PhoneHotspotClient {
  ip: string;
  mac: string;
}

/** `phone_hotspot_env` 返回体（Rust `PhoneHotspotEnv` 同形）。 */
export interface PhoneHotspotEnv {
  ok: boolean;
  hotspotActive: boolean;
  hotspotIp: string;
  /** 该抓哪块网卡：优先 wpcap 设备名（`\Device\NPF_{GUID}`），降级时为适配器友好名。 */
  wanName: string;
  wanIp: string;
  clients: PhoneHotspotClient[];
  error: string;
}

export type HotspotAction = 'on' | 'off' | 'status';

/** 降级原因契约值（与 Rust `assistant_hotspot::DEGRADED_*` 同名同义，批 2 消费）。 */
export const DEGRADED_HOTSPOT_OFF = 'hotspot_off';
export const DEGRADED_PHONE_NOT_CONNECTED = 'phone_not_connected';
export const DEGRADED_NO_WAN_IFACE = 'no_wan_iface';
export const DEGRADED_HOTSPOT_UNSUPPORTED = 'hotspot_unsupported';

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function bool(v: unknown): boolean {
  return v === true;
}

/** wire → 强类型机械归一（缺字段补默认；不改语义不过滤）。 */
export function normalizePhoneHotspotState(raw: unknown): PhoneHotspotState {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    ok: bool(o.ok),
    action: str(o.action),
    state: str(o.state),
    ssid: str(o.ssid),
    passphrase: str(o.passphrase),
    error: str(o.error),
  };
}

/** wire → 强类型机械归一（clients 非数组 ⇒ 空数组；条目字段补空串）。 */
export function normalizePhoneHotspotEnv(raw: unknown): PhoneHotspotEnv {
  const o = (raw ?? {}) as Record<string, unknown>;
  const clients = Array.isArray(o.clients)
    ? o.clients.map((c) => {
        const it = (c ?? {}) as Record<string, unknown>;
        return { ip: str(it.ip), mac: str(it.mac) };
      })
    : [];
  return {
    ok: bool(o.ok),
    hotspotActive: bool(o.hotspotActive),
    hotspotIp: str(o.hotspotIp),
    wanName: str(o.wanName),
    wanIp: str(o.wanIp),
    clients,
    error: str(o.error),
  };
}

/** 开 / 关 / 查移动热点（阻塞 ≤ ~12s 由 Rust 侧 spawn_blocking，调用方注意节流）。 */
export async function phoneHotspot(action: HotspotAction): Promise<PhoneHotspotState> {
  const { invoke } = await import('@tauri-apps/api/core');
  return normalizePhoneHotspotState(await invoke('phone_hotspot', { action }));
}

/** 热点环境探测（热点是否已开 / 手机连了几台 / 该抓哪块网卡）。 */
export async function phoneHotspotEnv(): Promise<PhoneHotspotEnv> {
  const { invoke } = await import('@tauri-apps/api/core');
  return normalizePhoneHotspotEnv(await invoke('phone_hotspot_env'));
}

// ── 采集来源模式（ADR-355 D2 互斥单源）──

/** 采集来源模式契约值（与 Rust `CAPTURE_MODE_*` 同名同义）。 */
export type CaptureMode = 'local' | 'phone';

/** 读取采集来源模式（`local` / `phone`）。 */
export async function getCaptureMode(): Promise<CaptureMode> {
  const { invoke } = await import('@tauri-apps/api/core');
  const raw = String(await invoke('assistant_protocol_get_capture_mode'));
  return raw === 'phone' ? 'phone' : 'local';
}

/**
 * 切换采集来源模式（Rust 侧会停止旧会话并重新起采——丢会话密钥，
 * 调用方必须提示「完全退出游戏客户端并重新登录」）。
 * `iface` 可选：热点向导「开始」时带 WAN 网卡名，一次重启同时落「模式 + 选卡」。
 * 返回更新后的预检 JSON 文本（与 `assistant_protocol_preflight` 同形）。
 */
export async function setCaptureMode(mode: CaptureMode, iface?: string): Promise<string> {
  const { invoke } = await import('@tauri-apps/api/core');
  return String(
    await invoke('assistant_protocol_set_capture_mode', { mode, iface: iface ?? null }),
  );
}

// ── 环境提示码（降级原因契约值的消费面：向导卡 S1/S2/E2 + 健康度附注）──

/**
 * 从环境快照推导当前提示码（纯函数）；`''` = 无提示。
 *
 * 实现效果：热点没开 ⇒ `hotspot_off`；开了但没有手机连上 ⇒ `phone_not_connected`；
 * 找不到 WAN 出口网卡 ⇒ `no_wan_iface`；探测自身失败（ok=false）⇒ `''`
 * （不编提示，由 `error` 字段如实呈现）。`hotspot_unsupported` 不在此推导——
 * 它来自开热点动作的失败正文（见 [`extractHotspotErrorCode`]）。
 */
export function phoneModeHintCode(
  env: Pick<PhoneHotspotEnv, 'ok' | 'hotspotActive' | 'wanName' | 'clients'>,
): string {
  if (!env.ok) return '';
  if (!env.hotspotActive) return DEGRADED_HOTSPOT_OFF;
  if (env.wanName === '') return DEGRADED_NO_WAN_IFACE;
  if (env.clients.length === 0) return DEGRADED_PHONE_NOT_CONNECTED;
  return '';
}

/** 提示码 → 用户文案（L1-007：文案集中一处；未知码返回空串不编造）。 */
export function phoneModeHintText(code: string): string {
  switch (code) {
    case DEGRADED_HOTSPOT_OFF:
      return '热点未开启：先点「开启热点」，再用手机连上它';
    case DEGRADED_PHONE_NOT_CONNECTED:
      return '等待手机连接：手机连上热点并关闭移动数据后，这里会自动就绪';
    case DEGRADED_NO_WAN_IFACE:
      return '找不到上网出口网卡，无法确定该抓哪块卡';
    case DEGRADED_HOTSPOT_UNSUPPORTED:
      return '本机不支持移动热点（无 Wi-Fi 网卡或驱动/策略限制）';
    default:
      return '';
  }
}

/**
 * 从开热点失败正文中提取契约码（Rust `winrt_err` 以 `hotspot_unsupported：` 前缀标注）；
 * 提不出返回 `''`。
 */
export function extractHotspotErrorCode(errorText: string): string {
  return errorText.startsWith(`${DEGRADED_HOTSPOT_UNSUPPORTED}：`)
    ? DEGRADED_HOTSPOT_UNSUPPORTED
    : '';
}

// ── 最近一次环境快照缓存（健康度附注用；向导卡轮询时喂入）──

let lastPhoneEnv: PhoneHotspotEnv | null = null;

/** 向导卡每次轮询到环境快照时喂入（模块级单例，供健康度附注只读消费）。 */
export function notePhoneHotspotEnv(env: PhoneHotspotEnv): void {
  lastPhoneEnv = env;
}

/** 当前提示码只读投影（从未喂入 ⇒ `''`——不编造状态）。 */
export function phoneModeHintNow(): string {
  return lastPhoneEnv ? phoneModeHintCode(lastPhoneEnv) : '';
}
