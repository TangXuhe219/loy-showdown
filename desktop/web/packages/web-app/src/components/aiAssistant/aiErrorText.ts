/**
 * AI 助手错误码 → i18n 键映射（E-11）
 *
 * 分层约束（L1-005）：状态容器只落**错误码**（`AiAssistantErrorCode`），
 * 文案在 UI 层按当前语言解析——容器不硬编码 UI 文案。
 *
 * 消费方（两处共用，避免文案分叉）：
 * - `AiMessageList`：助手消息气泡的**内联错误态**（请求已建流但失败 / 流内 error 终态）
 * - `AiAssistantPage`：**顶部横幅**（请求未发出即失败，如超长拦截，无对应消息气泡）
 *
 * ✅ 符合 L1-005（UI 层解析文案）、L1-007（文案走 i18n，不硬编码于容器）
 */
import type { AiAssistantErrorCode, AiConnectivityOutcome } from '../../stores/aiAssistantStore';

/** 错误码 → i18n 键（与服务端 HTTP 状态码映射见 store `mapHttpStatus`） */
const ERROR_TEXT_KEY: Record<AiAssistantErrorCode, string> = {
  // 403 未同意隐私政策（ADR-027 门禁）
  privacy: 'ai_error_privacy',
  // 400 question / key / model / endpoint 校验失败
  bad_request: 'ai_error_bad_request',
  // 413 超过 MAX_QUESTION_CHARS
  too_long: 'ai_error_too_long',
  // 422 输入内容安全审核拦截
  moderation: 'ai_error_moderation',
  // 404 会话非本人或不存在（服务端统一返回，不泄露存在性）
  not_found: 'ai_error_not_found',
  // 无可用模型档案（客户端侧早退；悬浮球场景静默失败可见化，2026-10-06）
  no_profile: 'ai_not_configured_desc',
  // 429（原「每日配额」已废止 ADR-134 · BYOK 豁免；映射保留兜底未来限流层的 429）
  quota: 'ai_error_quota',
  // 502 / 503 上游模型服务不可用（上游 429 → 503）
  upstream: 'ai_error_upstream',
  // 401 且刷新失败
  unauthorized: 'ai_error_unauthorized',
  // 客户端 60s 超时（与服务端 TIMEOUT_MS 同量级）
  timeout: 'ai_error_timeout',
  // 网络层失败（断网 / DNS 等）
  network: 'ai_error_network',
  // 流内 error 事件（输出审核拦截 / 生成中断）
  stream: 'ai_error_stream',
  unknown: 'ai_error_unknown',
};

export function aiErrorTextKey(code: AiAssistantErrorCode): string {
  return ERROR_TEXT_KEY[code];
}

/**
 * 连通性自检结论 → i18n 键（保存 Key 后的自动探测结果徽标）。
 *
 * 与服务端 `routes::ai_assistant::connectivity_reason` 的 9 个标签 + 客户端 4 个专有标签
 * （`unauthorized` / `timeout` / `network` / `server_unavailable`，见 store `AiConnectivityOutcome`）
 * 一一对应；新增取值时**两端必须同步**，否则徽标无文案可用。
 */
const CONNECTIVITY_TEXT_KEY: Record<AiConnectivityOutcome, string> = {
  // 服务端判定：链路可用
  ok: 'ai_connectivity_ok',
  // 未发起请求即失败（Key / 端点为空）
  invalid_request: 'ai_connectivity_invalid_request',
  // 服务端出网失败（上游不可达）
  transport: 'ai_connectivity_transport',
  // 上游响应无法解析（协议选错 / 非兼容端点）
  decode: 'ai_connectivity_decode',
  // 401 / 403：用户的 API Key 无效或无权限
  auth: 'ai_connectivity_auth',
  // 404：端点路径或模型名不存在
  not_found: 'ai_connectivity_not_found',
  // 429：上游限流（可稍后重试）
  rate_limited: 'ai_connectivity_rate_limited',
  // 400 / 422：请求被上游拒绝（模型名不受支持等）
  bad_request: 'ai_connectivity_bad_request',
  // 上游 5xx 等笼统故障
  upstream: 'ai_connectivity_upstream',
  // 本站登录会话失效（需重新登录，与 API Key 无关）
  unauthorized: 'ai_connectivity_unauthorized',
  // 探测超时（未在客户端限时内返回）
  timeout: 'ai_connectivity_timeout',
  // 浏览器到本站网络失败（断网 / 请求被中止）
  network: 'ai_connectivity_network',
  // 本站后端未就绪（部署未更新 / 路由缺失 / 服务端错误），需联系维护者
  server_unavailable: 'ai_connectivity_server_unavailable',
};

/** 结论 → i18n 键 */
export function aiConnectivityTextKey(outcome: AiConnectivityOutcome): string {
  return CONNECTIVITY_TEXT_KEY[outcome];
}

/**
 * 结论是否为「非用户配置问题」（走警示色而非错误色）。
 *
 * 区分理由：`rate_limited` / `transport` / `timeout` / `network` / `server_unavailable`
 * 都不是用户配置写错——限流与上游故障稍后重试即可，本站后端未就绪则需联系维护者；
 * 标红（错误色）会误导用户去改本来正确的 Key / 端点 / 模型名。
 * 其余（`auth` / `not_found` / `bad_request` 等）必须用户动手修正，才用错误色。
 */
export function isTransientConnectivityIssue(outcome: AiConnectivityOutcome): boolean {
  return (
    outcome === 'rate_limited' ||
    outcome === 'transport' ||
    outcome === 'timeout' ||
    outcome === 'network' ||
    outcome === 'server_unavailable'
  );
}
