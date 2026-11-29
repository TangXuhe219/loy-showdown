/**
 * 悬浮样本回流 · 服务端调用收口（识别对照页「服务端拉取」模式消费）
 *
 * 职责：把「列批次 / 下批次 ZIP / 回传标定覆盖 / 读服务端最新标定」四个服务端接口收敛到本模块，
 * 页面只调本模块导出的函数，禁止页面内联 URL 或裸 fetch。
 *
 * 通道约束（对齐 assistantSampleContributor.ts 的桌面通道写法）：
 * - 统一用 **默认 axios 实例**（`axios.get/post` + `baseURL: '/api'`），**不新建 axios.create 实例**——
 *   桌面壳在 main.tsx 早期对 `axios.defaults.adapter` 打了全局网关补丁（offlineApiGate），
 *   只有走默认实例才会被「未配置全拒 / 已配置仅放行 /api 且重写到配置服务器」这套契约拦截；
 *   新建实例会在创建时快照当时（可能未打补丁）的 adapter，从而绕过闸门。
 * - 服务器地址取自 `gatewayConfig.getConfiguredServerUrl()`（未配置 → 明确错误，提示去设置页）；
 * - 身份 token 取自 `@web/stores/authStore` 的 `getAccessToken()`（localStorage 真源；无 token → 明确错误）。
 *
 * 错误契约：所有失败都归一为「人读 error 字符串」——
 * - listFloatingSamples / downloadFloatingBatch / fetchLatestCalibration 抛 Error；
 * - submitCalibrationOverride 返回 `{ ok:false, path:'', error }`（不抛），便于 UI 直接提示。
 * - 403 单独识别为「需要 admin/maintainer 账号」。
 *
 * ✅ 符合 L1-013（网络 IO 收口）、L2-013（失败可观测：区分状态码 + 人读原因）
 */
import axios from 'axios';
import { getConfiguredServerUrl } from './gatewayConfig';
import { getAccessToken } from '@web/stores/authStore';

/** API 相对基址（经 offlineApiGate 重写到配置服务器的 {base}/api）。 */
const API_BASE = '/api';

// ── 类型契约 ────────────────────────────────────────────────

/** 列批次筛选参数（familyId/platformFamily/sessionId 会被转成服务端蛇形查询键）。 */
export interface FloatingSampleListParams {
  /** 只取此时刻之前的批次（epoch ms）。 */
  before?: number;
  /** 来源过滤（如 corrected / auto_calibration）。 */
  source?: string;
  /** 条数上限（服务端约束 1-500）。 */
  limit?: number;
  /** 档位 key（原样透传，禁止前端拼接/改写）。 */
  familyId?: string;
  /** 平台族（pc / mobile）。 */
  platformFamily?: string;
  /** 会话 id。 */
  sessionId?: string;
}

/**
 * 批次摘要（GET /floating/samples/export 的 batches 元素，蛇形字段已映射为驼峰）。
 * family_id 为档位 key（含分辨率的完整 token，如 `2_33(2670x1200)`），必须原样使用。
 */
export interface FloatingBatchSummary {
  id: string;
  /** "batch" | "single"（服务端当前恒为 batch，保留字符串以便容错）。 */
  type: string;
  /** 创建时间（epoch ms）。 */
  createdAt: number;
  /** 批次级来源（多来源混合时为 mixed）。 */
  source: string;
  /** 明细来源列表。 */
  sources: string[];
  /** 帧数。 */
  count: number;
  /** ZIP 字节数。 */
  size: number;
  /** 账号脱敏标识。 */
  accountIdHint: string;
  /** 档位 key（原样透传）。 */
  familyId: string;
  /** 平台族 pc / mobile。 */
  platformFamily: string;
  /** 帧角色。 */
  frameRole: string;
  /** 会话 id。 */
  sessionId: string;
}

/** 单个区域的标定比例（0..1，服务端 override 契约）。 */
export interface CalibrationRegionRatio {
  top_ratio: number;
  left_ratio: number;
  width_ratio: number;
  height_ratio: number;
  /** 旋转角（度，顺时针；缺省不写）。 */
  rotation?: number;
}

/** POST /floating/calibrate/override 请求体（familyId → family_id）。 */
export interface CalibrationOverrideBody {
  familyId: string;
  platformFamily?: string;
  scene?: string;
  note?: string;
  /** 键 = region id；值 = 该区域比例坐标。 */
  regions: Record<string, CalibrationRegionRatio>;
}

/** 回传结果（失败不抛，返回 error 供 UI 提示）。 */
export interface CalibrationOverrideResult {
  ok: boolean;
  /** 成功时 = 服务端落盘的标定文件路径。 */
  path: string;
  /** 失败原因（人读）。 */
  error?: string;
}

// ── 前置校验 ────────────────────────────────────────────────

function requireGateway(): void {
  if (!getConfiguredServerUrl()) {
    throw new Error('未配置网关服务器：请先到「设置」页配置服务端地址，再使用服务端拉取');
  }
}

function requireToken(): string {
  const token = getAccessToken();
  if (!token) {
    throw new Error('未登录：请先登录账号（拉取回流样本需登录；回传标定还需 admin/maintainer 权限）');
  }
  return token;
}

// ── 错误归一 ────────────────────────────────────────────────

/** 从服务端响应体提取人读消息（兼容 JSON 对象/字符串/arraybuffer）。 */
function serverMessage(data: unknown): string {
  if (data instanceof ArrayBuffer) {
    // responseType:'arraybuffer' 时 4xx 错误体也是 ArrayBuffer，先解码再试 JSON
    try {
      return serverMessage(JSON.parse(new TextDecoder().decode(data)));
    } catch {
      return '';
    }
  }
  if (typeof data === 'string') return data.trim().slice(0, 300);
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>;
    for (const key of ['message', 'error', 'detail', 'msg']) {
      if (typeof o[key] === 'string' && (o[key] as string).trim()) {
        return (o[key] as string).trim().slice(0, 300);
      }
    }
  }
  return '';
}

/** 把 axios / 其他异常统一转成人读 Error。 */
function toReadableError(e: unknown, fallback: string): Error {
  if (e instanceof Error && !axios.isAxiosError(e)) return e;
  if (axios.isAxiosError(e)) {
    if (e.code === 'ERR_DESKTOP_OFFLINE') {
      // 2026-10-28：服务端地址已固定，用户无从「配置」——失败只可能是网络/服务不可达。
      return new Error('无法连接服务器（网络不可达）：请检查网络，客户端会自动重试');
    }
    const status = e.response?.status;
    const msg = serverMessage(e.response?.data);
    const suffix = msg ? `：${msg}` : '';
    if (status === 403) return new Error(`需要 admin/maintainer 账号（HTTP 403）${suffix}`);
    if (status === 401) return new Error(`未登录或登录已过期（HTTP 401），请重新登录${suffix}`);
    if (status === 400) return new Error(`请求被服务端拒绝（HTTP 400）${suffix}`);
    if (status) return new Error(`请求失败（HTTP ${status}）${suffix}`);
    if (e.code === 'ECONNABORTED') return new Error(`${fallback}：请求超时`);
    return new Error(`${fallback}：网络不可达（${e.message}）`);
  }
  return new Error(`${fallback}：${String(e)}`);
}

// ── 批次摘要映射 ────────────────────────────────────────────

function toSummary(raw: unknown): FloatingBatchSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === 'string' ? o.id : '';
  if (!id) return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    id,
    type: str(o.type),
    createdAt: num(o.created_at),
    source: str(o.source),
    sources: Array.isArray(o.sources) ? o.sources.filter((s): s is string => typeof s === 'string') : [],
    count: num(o.count),
    size: num(o.size),
    accountIdHint: str(o.account_id_hint),
    familyId: str(o.family_id),
    platformFamily: str(o.platform_family),
    frameRole: str(o.frame_role),
    sessionId: str(o.session_id),
  };
}

// ── 接口 ────────────────────────────────────────────────────

/**
 * 列可导出的批次（GET /api/floating/samples/export，Bearer）。
 * 空筛选（familyId/platformFamily/sessionId 均空）时只带 limit，取最近 N 条。
 */
export async function listFloatingSamples(
  params: FloatingSampleListParams = {},
): Promise<FloatingBatchSummary[]> {
  requireGateway();
  const token = requireToken();
  try {
    const res = await axios.get('/floating/samples/export', {
      baseURL: API_BASE,
      timeout: 20000,
      headers: { Authorization: `Bearer ${token}` },
      params: {
        ...(params.before !== undefined ? { before: params.before } : {}),
        ...(params.source ? { source: params.source } : {}),
        ...(params.limit !== undefined ? { limit: params.limit } : {}),
        ...(params.familyId ? { family_id: params.familyId } : {}),
        ...(params.platformFamily ? { platform_family: params.platformFamily } : {}),
        ...(params.sessionId ? { session_id: params.sessionId } : {}),
      },
    });
    const data = (res.data ?? {}) as { batches?: unknown };
    const raw = Array.isArray(data.batches) ? data.batches : [];
    return raw.map(toSummary).filter((b): b is FloatingBatchSummary => b !== null);
  } catch (e) {
    throw toReadableError(e, '拉取样本列表失败');
  }
}

/** 下载批次原始 ZIP 字节（GET /api/floating/samples/export/{id}，Bearer）。 */
export async function downloadFloatingBatch(id: string): Promise<Uint8Array> {
  requireGateway();
  const token = requireToken();
  if (!id) throw new Error('下载批次失败：批次 id 为空');
  try {
    const res = await axios.get(`/floating/samples/export/${encodeURIComponent(id)}`, {
      baseURL: API_BASE,
      timeout: 60000,
      responseType: 'arraybuffer',
      headers: { Authorization: `Bearer ${token}` },
    });
    const buf = res.data as unknown;
    if (!(buf instanceof ArrayBuffer)) {
      throw new Error('下载批次失败：服务端未返回二进制 ZIP 数据');
    }
    return new Uint8Array(buf);
  } catch (e) {
    throw toReadableError(e, `下载批次 ${id} 失败`);
  }
}

/**
 * 回传某档位的人工标定覆盖（POST /api/floating/calibrate/override，Bearer，**仅 admin/maintainer**）。
 * 失败不抛，返回 `{ ok:false, error }`（含 403 的「需要 admin/maintainer 账号」提示）。
 */
export async function submitCalibrationOverride(
  body: CalibrationOverrideBody,
): Promise<CalibrationOverrideResult> {
  try {
    requireGateway();
    const token = requireToken();
    if (!body.familyId) {
      return { ok: false, path: '', error: 'family_id 为空：当前样本缺少 regions_used.family_id' };
    }
    if (Object.keys(body.regions ?? {}).length === 0) {
      return { ok: false, path: '', error: '无可回传区域（regions 为空）' };
    }
    const res = await axios.post(
      '/floating/calibrate/override',
      {
        family_id: body.familyId,
        ...(body.platformFamily ? { platform_family: body.platformFamily } : {}),
        ...(body.scene ? { scene: body.scene } : {}),
        ...(body.note ? { note: body.note } : {}),
        regions: body.regions,
      },
      { baseURL: API_BASE, timeout: 20000, headers: { Authorization: `Bearer ${token}` } },
    );
    const data = (res.data ?? {}) as { ok?: unknown; path?: unknown };
    return { ok: data.ok === true, path: typeof data.path === 'string' ? data.path : '' };
  } catch (e) {
    return { ok: false, path: '', error: toReadableError(e, '回传标定修正失败').message };
  }
}

/**
 * 读服务端某档位最新标定（GET /api/floating/calibrate/latest?aspect_bucket=<familyId>，匿名）。
 * 返回原始响应对象（含 config/confidence/sample_count）或 null；失败抛 Error。
 */
export async function fetchLatestCalibration(familyId: string): Promise<unknown | null> {
  requireGateway();
  if (!familyId) throw new Error('载入服务端标定失败：family_id 为空');
  try {
    const res = await axios.get('/floating/calibrate/latest', {
      baseURL: API_BASE,
      timeout: 15000,
      params: { aspect_bucket: familyId },
    });
    const data = res.data as unknown;
    if (!data || typeof data !== 'object') return null;
    return data;
  } catch (e) {
    throw toReadableError(e, `载入服务端标定（${familyId}）失败`);
  }
}
