/**
 * 洛奕盒子客户端「无依赖核心」——地址归一化 / 鉴权头 / 连接配置 / HTTP 传输。
 *
 * 为什么单独成文件：Web 端测试环境里 axios（api/petBox 的传递依赖）在纯 Node 下
 * 不可用（缺 form-data），而真正需要单测的是「地址怎么归一、失败怎么分类」——这些
 * 逻辑不该被一个 HTTP 库卡住（L2-004 可单测）。快照解析留在 boxAgent.ts。
 *
 * ✅ 符合 L1-013（IO 收口）、L1-019（失败分类显式）、L2-004
 */

/** 与 Agent 的 CONTRACT_VERSION 对齐；不一致时 Agent 会回 409 contract_mismatch。 */
export const BOX_CONTRACT_VERSION = 1;
const STORAGE_KEY = 'loy.box.v1';

export interface BoxAgentConfig {
  /** 归一化后的地址（无尾斜杠，含协议），例如 http://192.168.137.1:49777 */
  baseUrl: string;
  token: string;
}

export interface BoxHealth {
  schema: string;
  contract_version: number;
  sessions: number;
  bound_sessions: number;
  uids: number;
  total_pets: number;
  capture_state: string;
}

export interface BoxSession {
  client: string;
  uid: string | null;
  account: string | null;
  nick: string | null;
  frames: number;
  scan_frames: number;
  bound: boolean;
  last_seen_ms: number;
}

export interface BoxSnapshotSummary {
  uid: string;
  pet_count: number;
  box_count: number;
  frames: number;
  sessions: number;
  first_seen_ms: number;
  last_seen_ms: number;
}

/** 稳定的失败分类（页面按 code 出文案，不解析 message）。 */
export type BoxErrorCode =
  | 'box_not_configured'
  | 'box_unreachable'
  | 'box_unauthorized'
  | 'box_contract_mismatch'
  | 'box_uid_not_found'
  | 'box_bad_response';

export class BoxAgentError extends Error {
  readonly code: BoxErrorCode;
  readonly status: number;

  constructor(code: BoxErrorCode, message: string, status = 0) {
    super(message);
    this.name = 'BoxAgentError';
    this.code = code;
    this.status = status;
  }
}

/**
 * 地址归一化：允许用户只输 192.168.137.1:49777（默认 http），去掉尾斜杠与空白。
 * 空串原样返回（由调用方判空并提示），不做「猜一个默认值」的静默兜底。
 */
export function normalizeBoxBaseUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  return withScheme.replace(/\/+$/, '');
}

export function buildBoxHeaders(config: BoxAgentConfig): Record<string, string> {
  return {
    authorization: `Bearer ${config.token}`,
    'x-contract-version': String(BOX_CONTRACT_VERSION),
  };
}

/** 读取本机保存的盒子连接（无 localStorage / 未配置 ⇒ null，不抛）。 */
export function loadBoxConfig(): BoxAgentConfig | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BoxAgentConfig>;
    if (!parsed.baseUrl || !parsed.token) return null;
    return { baseUrl: normalizeBoxBaseUrl(parsed.baseUrl), token: parsed.token };
  } catch {
    return null;
  }
}

export function saveBoxConfig(config: BoxAgentConfig): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ baseUrl: normalizeBoxBaseUrl(config.baseUrl), token: config.token }),
  );
}

export function clearBoxConfig(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(STORAGE_KEY);
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function readJson(resp: Response): Promise<unknown> {
  try {
    return await resp.json();
  } catch {
    return null;
  }
}

/** HTTP 状态 → 稳定错误码（404 在盒子语境下只有一个含义：该 uid 没有数据）。 */
export function codeFromStatus(status: number): BoxErrorCode {
  if (status === 401) return 'box_unauthorized';
  if (status === 409) return 'box_contract_mismatch';
  if (status === 404) return 'box_uid_not_found';
  return 'box_bad_response';
}

/**
 * 传输层工厂：默认用全局 fetch，单测注入假实现；所有失败收敛成 BoxAgentError。
 * 这里只做「发请求 + 分类」，不解析业务文档（解析在 boxAgent.ts，复用既有单源）。
 */
export function createBoxTransport(fetchImpl?: FetchLike) {
  const doFetch: FetchLike = fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  async function request<T>(
    url: string,
    init?: RequestInit,
  ): Promise<T> {
    let resp: Response;
    try {
      resp = await doFetch(url, init);
    } catch (error) {
      throw new BoxAgentError(
        'box_unreachable',
        error instanceof Error ? error.message : String(error),
      );
    }
    if (!resp.ok) {
      const body = (await readJson(resp)) as { message?: string } | null;
      throw new BoxAgentError(
        codeFromStatus(resp.status),
        body?.message ?? `HTTP ${resp.status}`,
        resp.status,
      );
    }
    return (await readJson(resp)) as T;
  }

  return {
    get: <T>(config: BoxAgentConfig, path: string) =>
      request<T>(`${normalizeBoxBaseUrl(config.baseUrl)}${path}`, {
        headers: buildBoxHeaders(config),
      }),
    /** 配对第一步（公共端点）：拿到一次性 token 与确认码（确认码不展示给页面，见对话框说明）。 */
    pairRequest: (baseUrl: string) =>
      request<{ pairing_token: string; confirm_code: string }>(
        `${normalizeBoxBaseUrl(baseUrl)}/v1/pairing/request`,
        { method: 'POST' },
      ),
    /** 配对第二步：确认码换长期密钥。 */
    pairExchange: async (baseUrl: string, pairingToken: string, confirmCode: string) => {
      const base = normalizeBoxBaseUrl(baseUrl);
      const body = await request<{ access_key?: string }>(
        `${base}/v1/pairing/exchange`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            pairing_token: pairingToken,
            confirm_code: confirmCode,
            client_platform: 'web',
          }),
        },
      );
      if (!body?.access_key) {
        throw new BoxAgentError('box_bad_response', '配对响应缺少 access_key');
      }
      return { baseUrl: base, token: body.access_key };
    },
  };
}

export type BoxTransport = ReturnType<typeof createBoxTransport>;
