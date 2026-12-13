/**
 * ADR-460 D7：LLM 讲解审计（纯函数，零依赖）。
 *
 * 当前实际实现效果：
 * - `classifyLlmDecision` 按固定优先级给出「本决策点是否该触发讲解」的结论码
 *   （card_hidden > mode_local > no_profile > state_not_ok）；
 *   全部满足 ⇒ eligible（reason=null）。只做判定，不触发任何运行。
 * - `LlmAuditReason` 是 `[llm-audit]` 原因码的完整闭集：`LlmDecisionReason` 的静态
 *   判定码 + 管线运行期结论码（never_sufficient / in_flight / decision_superseded /
 *   doc_build_failed / stream_error / grounded_warning / timeout）。
 *   `tab_hidden` 已从闭集退役：ADR-460 P3 把 LLM 编排迁到主窗管线容器后，触发与浮窗
 *   停在哪个 tab 无关，不再存在「页面没挂载所以不跑」这一结论。
 * - `formatLlmAuditLine` 把 kind 与字段序列渲染成单行 `kind=<kind> k=v ...`：
 *   null/undefined ⇒ `-`，字符串内连续空白折叠为 `_` 且超 80 字符截断，数字原样。
 *
 * ✅ 符合 L1-003（纯逻辑、无 UI/IO 依赖）、L2-004（可脱离平台单测）
 */

export type LlmMode = 'local' | 'explain' | 'deep';
export type LlmProfileState = 'yes' | 'no' | 'loading';

/** 决策点不触发的静态结论码（闭集；顺序即判定优先级）。 */
export type LlmDecisionReason = 'card_hidden' | 'mode_local' | 'no_profile' | 'state_not_ok';

/**
 * `[llm-audit]` 原因码完整闭集（ADR-460 D7）。静态判定码之外，运行期结论码由主窗
 * 管线容器写入；`tab_hidden` 不在闭集内（见文件头）。
 */
export type LlmAuditReason =
  | LlmDecisionReason
  | 'never_sufficient'
  /** 预留：手动触发撞在飞请求时的拒绝码（当前只进 DTO notice，不落决策行）。 */
  | 'in_flight'
  | 'decision_superseded'
  | 'doc_build_failed'
  | 'stream_error'
  /** 预留：接地告警（ask 层暂未透出 grounded_warning）。 */
  | 'grounded_warning'
  /** 预留：流式超时（当前无墙钟超时；建流前失败走 stream_error）。 */
  | 'timeout';

export interface LlmDecisionInput {
  cardCollapsed: boolean;
  mode: LlmMode;
  profile: LlmProfileState;
  adviceState: 'ok' | 'unavailable' | 'none';
}

/**
 * 判定顺序（首个命中即返回）：cardCollapsed ⇒ card_hidden；mode==='local' ⇒ mode_local；
 * profile!=='yes' ⇒ no_profile；adviceState==='unavailable' ⇒ state_not_ok；否则 eligible。
 *
 * 不再接收「讲解块是否挂载」——ADR-460 P3 后触发与页面无关，`tab_hidden` 已退役。
 */
export function classifyLlmDecision(input: LlmDecisionInput): {
  outcome: 'eligible' | 'skipped';
  reason: LlmDecisionReason | null;
} {
  if (input.cardCollapsed) return { outcome: 'skipped', reason: 'card_hidden' };
  if (input.mode === 'local') return { outcome: 'skipped', reason: 'mode_local' };
  if (input.profile !== 'yes') return { outcome: 'skipped', reason: 'no_profile' };
  if (input.adviceState === 'unavailable') return { outcome: 'skipped', reason: 'state_not_ok' };
  return { outcome: 'eligible', reason: null };
}

/** LLM 审计 / 汇总行共用的字段类型：`[键, 值]`。 */
export type LlmAuditFields = ReadonlyArray<readonly [string, string | number | null | undefined]>;

/**
 * 渲染 `key=value ...`：value 为 null/undefined ⇒ `-`；字符串空白折叠 + 80 字符截断。
 * 审计行（`formatLlmAuditLine`）与会话汇总行（`[llm-summary]`）共用同一套 null / 截断口径。
 */
export function formatLlmAuditFields(fields: LlmAuditFields): string {
  const render = (value: string | number | null | undefined): string => {
    if (value === null || value === undefined) return '-';
    if (typeof value === 'number') return String(value);
    // Array.from 按码点切：slice(0,80) 按 UTF-16 码元会把增补平面字符（emoji/生僻字）
    // 截成半个代理对，落盘变 U+FFFD。
    return Array.from(value.replace(/\s+/g, '_')).slice(0, 80).join('');
  };
  return fields.map(([key, value]) => `${key}=${render(value)}`).join(' ');
}

/** 渲染 `kind=<kind> key=value ...`（字段渲染规则见 `formatLlmAuditFields`）。 */
export function formatLlmAuditLine(kind: 'decision' | 'outcome', fields: LlmAuditFields): string {
  const body = formatLlmAuditFields(fields);
  return `kind=${kind}${body ? ` ${body}` : ''}`;
}
