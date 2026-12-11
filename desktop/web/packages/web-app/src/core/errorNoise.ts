/**
 * 全局错误上报的「可归因性」过滤（纯函数；单测 `tests/error-noise.test.ts`）。
 *
 * 背景（2026-12-12 发版闸 triage）：生产诊断里长期挂着 4xx AxiosError 与
 * 跨域 `Script error.`，它们都不是「未捕获的硬错误」：
 * - Axios 4xx = 用户输入 / 接口校验拒绝，UI 应就地提示；全局捕获再报一次只会制造噪音；
 * - `Script error.` = 跨域脚本被浏览器脱敏后的 opaque 错误，没有 message/stack/文件名，
 *   上报了也无法归因（同源脚本会带真实 message）。
 *
 * 纪律：只过滤这两类**可证明不可归因/非硬错误**的形态；5xx、网络错误、其它异常照常上报，
 * 不做启发式吞错（L1-019：缺口显式，不静默）。
 */

/** Axios 4xx 是否属于「客户端可处理」的拒绝（不满足则照常上报）。 */
export function isNonActionableRejection(reason: unknown): boolean {
  const maybe = reason as {
    isAxiosError?: boolean;
    response?: { status?: number };
  } | null;
  if (!maybe?.isAxiosError) return false;
  const status = maybe.response?.status;
  return typeof status === 'number' && status >= 400 && status < 500;
}

/** 是否为跨域脚本的 opaque `Script error.`（无堆栈、无文件，浏览器有意脱敏）。 */
export function isOpaqueScriptErrorMessage(message: string): boolean {
  return /^script error\.?$/i.test(message.trim());
}
