/**
 * 存量本地配置解析（ADR-045 L49 / E-32：「检测到本地旧配置 → 引导『导入为档案』」）
 *
 * 旧版本（w4 重写前）在 localStorage 留有三样东西：
 * - `loy_web_ai_key`           — **明文 API Key**（R-1 起已禁止）
 * - `loy_web_ai_config`        — `{ protocol, model, endpoint, style, historyLimit }`
 * - `loy_web_ai_conversations` — 本地会话镜像（真相源已迁服务端，无可迁移价值，直接丢弃）
 *
 * 本模块只做**纯解析**（不碰存储、不含 UI，L1-003 / L2-004 可脱离平台单测）；存储 IO 与清除
 * 由 store 负责，且顺序必须是「先读入内存、随即移除」——明文 Key 不得继续留在 localStorage。
 *
 * ⚠️ 旧 blob 里字段缺失 / 取值非法一律**忽略**（不臆造、不给默认值），留给用户在表单里手填。
 *
 * ✅ 符合 L1-003（纯逻辑）/ L2-004（可独立单测）/ R-3（明文 Key 不落客户端持久化）
 */
import type { AiProtocol } from '../api/aiAssistant';

/** 存量配置草稿（E-32 导入源；Key 仅内存持有，随导入上行服务端后即释放） */
export interface AiLegacyImportDraft {
  /** 旧版本留存的明文 Key（**绝不回写存储**） */
  key: string;
  protocol?: AiProtocol;
  model?: string;
  endpoint?: string;
}

/** 协议白名单（与服务端 `LlmProtocol` 同名同义；未知取值一律忽略） */
const PROTOCOLS: AiProtocol[] = ['anthropic_messages', 'openai_chat', 'openai_responses'];

/**
 * 解析存量配置草稿：无明文 Key（空 / 缺省）即返回 `null` —— 没有可导入的内容，不该打扰用户。
 */
export function parseLegacyImportDraft(
  rawKey: string | null,
  rawConfig: string | null,
): AiLegacyImportDraft | null {
  const key = (rawKey ?? '').trim();
  if (!key) return null;

  const draft: AiLegacyImportDraft = { key };
  if (!rawConfig) return draft;

  try {
    const p = JSON.parse(rawConfig) as Record<string, unknown>;
    if (PROTOCOLS.includes(p.protocol as AiProtocol)) draft.protocol = p.protocol as AiProtocol;
    if (typeof p.model === 'string' && p.model.trim()) draft.model = p.model.trim();
    if (typeof p.endpoint === 'string' && p.endpoint.trim()) draft.endpoint = p.endpoint.trim();
  } catch {
    // 旧 blob 非法 / 被外部改写 → 仅带 Key 进入表单，其余留给用户手填
  }
  return draft;
}
