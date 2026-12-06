/**
 * ADR-460 D7：LLM 讲解审计（纯函数，零依赖）。
 *
 * 当前实际实现效果：
 * - `classifyLlmDecision` 按固定优先级给出「本决策点是否该触发讲解」的结论码
 *   （card_hidden > tab_hidden > mode_local > no_profile > state_not_ok）；
 *   全部满足 ⇒ eligible（reason=null）。只做判定，不触发任何运行。
 * - `formatLlmAuditLine` 把 kind 与字段序列渲染成单行 `kind=<kind> k=v ...`：
 *   null/undefined ⇒ `-`，字符串内连续空白折叠为 `_` 且超 80 字符截断，数字原样。
 *
 * ✅ 符合 L1-003（纯逻辑、无 UI/IO 依赖）、L2-004（可脱离平台单测）
 */

export type LlmMode = 'local' | 'explain' | 'deep';
export type LlmProfileState = 'yes' | 'no' | 'loading';

/** 决策点不触发的结论码（闭集；顺序即判定优先级）。 */
export type LlmDecisionReason =
  | 'card_hidden'
  | 'tab_hidden'
  | 'mode_local'
  | 'no_profile'
  | 'state_not_ok';

export type LlmRunOutcome =
  | 'run'
  | 'done'
  | 'in_flight'
  | 'cooldown'
  | 'no_profile'
  | 'mode_local'
  | 'not_ready'
  | 'timeout'
  | 'doc_build_failed'
  | 'stream_error';

export interface LlmDecisionInput {
  sectionMounted: boolean;
  cardCollapsed: boolean;
  mode: LlmMode;
  profile: LlmProfileState;
  adviceState: 'ok' | 'unavailable' | 'none';
}

/**
 * 判定顺序（首个命中即返回）：cardCollapsed ⇒ card_hidden；!sectionMounted ⇒ tab_hidden；
 * mode==='local' ⇒ mode_local；profile!=='yes' ⇒ no_profile；adviceState==='unavailable'
 * ⇒ state_not_ok；否则 eligible。
 */
export function classifyLlmDecision(input: LlmDecisionInput): {
  outcome: 'eligible' | 'skipped';
  reason: LlmDecisionReason | null;
} {
  if (input.cardCollapsed) return { outcome: 'skipped', reason: 'card_hidden' };
  if (!input.sectionMounted) return { outcome: 'skipped', reason: 'tab_hidden' };
  if (input.mode === 'local') return { outcome: 'skipped', reason: 'mode_local' };
  if (input.profile !== 'yes') return { outcome: 'skipped', reason: 'no_profile' };
  if (input.adviceState === 'unavailable') return { outcome: 'skipped', reason: 'state_not_ok' };
  return { outcome: 'eligible', reason: null };
}

/** 渲染 `kind=<kind> key=value ...`：value 为 null/undefined ⇒ `-`；字符串空白折叠 + 80 字符截断。 */
export function formatLlmAuditLine(
  kind: 'decision' | 'outcome',
  fields: ReadonlyArray<readonly [string, string | number | null | undefined]>,
): string {
  const render = (value: string | number | null | undefined): string => {
    if (value === null || value === undefined) return '-';
    if (typeof value === 'number') return String(value);
    return value.replace(/\s+/g, '_').slice(0, 80);
  };
  const body = fields.map(([key, value]) => `${key}=${render(value)}`).join(' ');
  return `kind=${kind}${body ? ` ${body}` : ''}`;
}
