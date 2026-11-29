/**
 * 彩蛋服务端鉴权 API（ADR-088 §七）。
 *
 * 两个端点都在服务端**保护段**（未登录 401），走统一 axios 实例（自动带 Bearer token、
 * 401 自动刷新）：baseURL `/api`，线上 nginx 与本地 vite 代理都会剥掉 `/api` 前缀，
 * 服务端命中 `/easter-egg/*`。
 *
 * - `POST /easter-egg/unlock`：口令 + 账号白名单双闸裁定；
 * - `GET  /easter-egg/files/{slot}`：鉴权通过后下发素材字节。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 api 层，UI 不直接 fetch）
 */
import client from './client';

/** 未放行的原因（与服务端 `reason` 字段一一对应）。 */
export type EasterEggDenyReason =
  | 'bad_passcode'
  | 'not_allowed'
  | 'not_configured'
  | 'error';

/** 口令校验结果。 */
export type EasterEggUnlockOutcome =
  | { allowed: true }
  | { allowed: false; reason: EasterEggDenyReason };

/**
 * 提交口令请服务端裁定。
 *
 * 服务端**恒 200** + `{allowed, reason}`（业务拒绝不用状态码表达，见服务端 handler 注释）：
 * 于是这里的解析就是读一个普通响应体，不必进 axios 的异常分支。三种拒绝理由在 UI 上
 * 要给**不同提示**——尤其「口令对但账号无权限」必须说清楚，否则用户会以为是自己记错了口令。
 * 网络/未知异常/响应体不符预期统一归 `error`，不冒充前三种。
 */
export async function unlockEasterEgg(passcode: string): Promise<EasterEggUnlockOutcome> {
  try {
    const res = await client.post('/easter-egg/unlock', { passcode });
    const data = res.data as { allowed?: boolean; reason?: string } | undefined;
    if (data?.allowed === true) return { allowed: true };
    const reason = data?.reason;
    if (reason === 'bad_passcode' || reason === 'not_allowed' || reason === 'not_configured') {
      return { allowed: false, reason };
    }
    return { allowed: false, reason: 'error' };
  } catch {
    return { allowed: false, reason: 'error' };
  }
}

/** 从 `Content-Disposition` 解析服务端给出的保存文件名（解析不到返回 null）。 */
function fileNameFromDisposition(disposition: unknown): string | null {
  if (typeof disposition !== 'string') return null;
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  return match ? decodeURIComponent(match[1].trim()) : null;
}

/**
 * 拉取彩蛋素材字节（需登录 + 白名单放行）。
 *
 * 用 `responseType: 'blob'` 让浏览器把响应当二进制收下来，再交给
 * utils/downloadFile 触发保存 —— 因为素材已无公开地址，`<a href>` 那条路不再可用。
 */
export async function fetchEasterEggFile(
  slot: number,
): Promise<{ blob: Blob; fileName: string | null }> {
  const res = await client.get(`/easter-egg/files/${slot}`, { responseType: 'blob' });
  return {
    blob: res.data as Blob,
    fileName: fileNameFromDisposition(res.headers['content-disposition']),
  };
}
