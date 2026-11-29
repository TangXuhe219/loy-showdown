/**
 * ADR-113 选秀反制模式 API 层（L1-002/L1-005/L1-013：网络 IO 收口）
 *
 * - POST /feature/draft/generate — 提交 ban（≤2 家族）→ 服务端小轴池采样出 AI 三只 +
 *   draftToken（一次性）+ coreId（小轴标识，素材链贯穿）+ modeRules（含 lives，规则
 *   数值唯一真相源在服务端下发侧，客户端透传不硬编码——L1-018）。
 */
import client from './client';
import type { DraftPoolPick } from '../core/draftMaterialize';

/** generate 响应 */
export interface DraftGenerateResponse {
  team: DraftPoolPick[];
  poolVersion: string;
  coreId: string;
  draftToken: string;
  modeRules: { lives: number };
}

/** 提交 ban 并生成 AI 选秀队（须登录；服务端 feature_flags 'draft_battle' 灰度） */
export async function generateDraftTeam(bans: string[]): Promise<DraftGenerateResponse> {
  const { data } = await client.post<DraftGenerateResponse>('/feature/draft/generate', { bans });
  return data;
}
