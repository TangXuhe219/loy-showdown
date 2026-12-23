/**
 * 模型档案元数据（协议 / 思考档位的展示与能力口径）
 *
 * 为什么单独成模块：协议名、协议默认路径、思考档位标签在「档案表单」「档案卡片」「会话头部」
 * 三处消费，集中一份避免各写一套标签导致文案分叉（L1-012 契约同名同义 / L1-016 收敛变化点）。
 *
 * ⚠️ 本模块只描述**服务端既有口径**，不复制规则数值（L1-018）：
 * - 协议与默认路径 = `llm_proxy.rs` 的适配分支（端点由服务端补全，客户端仅提示）
 * - 思考档位三档 = 服务端 `ai_model_profiles.thinking_level`；各档预算由服务端折算
 *
 * ✅ 符合 L1-003（纯逻辑，零 UI）/ L1-012 / L1-016 / L1-018
 */
import type { AiProtocol, AiThinkingLevel } from '../../api/aiAssistant';

/** 协议展示顺序（表单下拉沿用旧版顺序，用户肌肉记忆不变） */
export const PROTOCOL_ORDER: AiProtocol[] = [
  'openai_chat',
  'openai_responses',
  'anthropic_messages',
];

/** 协议 → i18n 标签键 */
export const PROTOCOL_LABEL_KEY: Record<AiProtocol, string> = {
  openai_chat: 'ai_protocol_openai_chat',
  openai_responses: 'ai_protocol_openai_responses',
  anthropic_messages: 'ai_protocol_anthropic',
};

/** 协议 → 服务端自动补全的请求路径（仅用于表单提示文案） */
export const PROTOCOL_DEFAULT_PATH: Record<AiProtocol, string> = {
  openai_chat: '/v1/chat/completions',
  openai_responses: '/v1/responses',
  anthropic_messages: '/v1/messages',
};

/** 思考强度档位（E-27：三档，**不含「关闭」**；关闭档已被需求方明确排除） */
export const THINKING_LEVELS: AiThinkingLevel[] = ['low', 'medium', 'high'];

/** 思考档位 → i18n 标签键 */
export const THINKING_LABEL_KEY: Record<AiThinkingLevel, string> = {
  low: 'ai_thinking_low',
  medium: 'ai_thinking_medium',
  high: 'ai_thinking_high',
};

/**
 * 该协议 / 端点是否能**受控**设置思考强度（E-28「不可控」标注的依据）。
 *
 * 服务端单一真相源：`anthropic_messages` 发 `thinking.budget_tokens`、`openai_responses`
 * 发 `reasoning.effort`，二者档位可控；`openai_chat` 一般无思考参数可发（只能被动接收上游
 * 可能夹带的 `reasoning_content`）——**例外：MiMo 端点**（`llm_proxy.rs::is_mimo_endpoint`）
 * 会按档位下发 `thinking.type`（low=disabled / medium|high=enabled；2026-12-23 请求级
 * `off` 也显式 disabled），故按端点一并放行，UI 不再误报「档位不生效」。
 */
export function isMimoEndpoint(endpoint: string | null | undefined): boolean {
  // 与服务端 `llm_proxy.rs::is_mimo_endpoint` 同口径（精确 host / 子域，不做任意子串匹配）。
  const lower = (endpoint ?? '').trim().toLowerCase();
  const rest = lower.includes('://') ? lower.slice(lower.indexOf('://') + 3) : lower;
  const authority = rest.split('/')[0] ?? '';
  const host = authority.split(':')[0] ?? authority;
  return host === 'xiaomimimo.com' || host.endsWith('.xiaomimimo.com');
}

export function supportsThinking(protocol: AiProtocol, endpoint?: string | null): boolean {
  if (protocol !== 'openai_chat') return true;
  return isMimoEndpoint(endpoint);
}
