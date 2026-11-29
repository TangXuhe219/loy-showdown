/**
 * 技能公式分众包校准 API（ADR-115）
 *
 * 服务端 routes/skill_feedback.rs 四端点：
 * - GET  /social/skill-feedback/today（登录必需；401=未登录 → 静默 null，客户端不弹窗）
 * - POST /social/skill-feedback（登录必需；三态反馈 upsert 改票，回揭晓聚合）
 * - GET  /social/skill-feedback/{skill_id}/summary（公开读）
 * - GET  /social/skill-feedback/counts?ids=（公开读；图鉴中性计数徽章批量拉取）
 *
 * 契约：verdict ∈ 'low' | 'ok' | 'high'（低了/准/高了，文案唯一真相源 =
 * 服务端 verdict_labels 下发，本文件不做文案映射）；seen_score/seen_version =
 * 版本锚定（用户当时看到的百分位分 + skill_scores.json 产物 generated_at_unix）。
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直调 HTTP）
 */
import client from './client';
import { getAccessToken } from '../stores/authStore';

/** 服务端 verdict_labels 行。 */
export interface SkillVerdictLabel {
  verdict: 'low' | 'ok' | 'high';
  label: string;
  hint: string;
}

/** GET today 的技能题条目（题面服务端直出；公式分由客户端从本地 skill_scores.json 拼）。 */
export interface SkillFeedbackItem {
  slot: number;
  skill_id: number;
  name: string;
  type: string;
  category: string;
  power: number | null;
  cost: number | null;
  priority: number | null;
  description: string;
  answered: boolean;
  my_verdict: 'low' | 'ok' | 'high' | null;
}

/** GET /social/skill-feedback/today 响应。 */
export interface SkillFeedbackToday {
  quiz_date: string;
  items: SkillFeedbackItem[];
  verdict_labels: SkillVerdictLabel[];
}

/** 三态聚合（净偏差百分整数 −100..=100；total=0 时 net/confidence 为 null）。 */
export interface SkillFeedbackSummary {
  low: number;
  ok: number;
  high: number;
  total: number;
  net: number | null;
  confidence: 'low' | 'medium' | 'high' | null;
}

/** POST submit / GET summary 共享响应。 */
export interface SkillFeedbackSubmitResult {
  skill_id: number;
  my_verdict: 'low' | 'ok' | 'high';
  summary: SkillFeedbackSummary;
  verdict_labels: SkillVerdictLabel[];
}

/** 提交入参（seen_score/seen_version 版本锚定由调用方从本地 skill_scores.json 读出）。 */
export interface SkillFeedbackSubmitInput {
  skill_id: number;
  verdict: 'low' | 'ok' | 'high';
  reason?: string;
  seen_score: number;
  seen_version: string;
  source: 'daily' | 'spontaneous';
}

/**
 * 拉当日 3 题。未登录（无 token）直接返回 null（不发请求）；
 * 网络失败静默返回 null（弹窗不阻塞主流程，与 traitQuiz 静默契约同款）。
 */
export async function fetchSkillFeedbackToday(): Promise<SkillFeedbackToday | null> {
  if (!getAccessToken()) return null;
  try {
    const { data } = await client.get<SkillFeedbackToday>('/social/skill-feedback/today');
    return data ?? null;
  } catch {
    return null;
  }
}

/** 提交三态反馈（upsert 改票）；失败抛错由调用方提示（有明确用户意图，不静默吞）。 */
export async function submitSkillFeedback(input: SkillFeedbackSubmitInput): Promise<SkillFeedbackSubmitResult> {
  const { data } = await client.post<SkillFeedbackSubmitResult>('/social/skill-feedback', {
    skill_id: input.skill_id,
    verdict: input.verdict,
    reason: input.reason?.trim() ? input.reason.trim().slice(0, 200) : undefined,
    seen_score: input.seen_score,
    seen_version: input.seen_version,
    source: input.source,
  });
  return data;
}

/** 单技能聚合（公开；揭晓面/深层浮窗）。网络失败 → null。 */
export async function fetchSkillFeedbackSummary(
  skillId: number,
): Promise<(SkillFeedbackSummary & { my_verdict: 'low' | 'ok' | 'high' | null }) | null> {
  try {
    const { data } = await client.get<{ my_verdict: 'low' | 'ok' | 'high' | null; summary: SkillFeedbackSummary }>(
      `/social/skill-feedback/${skillId}/summary`,
    );
    return data ? { ...data.summary, my_verdict: data.my_verdict } : null;
  } catch {
    return null;
  }
}

/** 批量技能反馈总数（公开；图鉴技能 Tab 中性计数徽章一次拉）。 */
export async function fetchSkillFeedbackCounts(skillIds: number[]): Promise<Map<number, number>> {
  if (skillIds.length === 0) return new Map();
  const ids = skillIds.slice(0, 100).join(',');
  try {
    const { data } = await client.get<{ counts: Record<string, number> }>('/social/skill-feedback/counts', {
      params: { ids },
    });
    const map = new Map<number, number>();
    for (const [k, v] of Object.entries(data.counts ?? {})) {
      map.set(Number(k), v);
    }
    return map;
  } catch {
    return new Map();
  }
}
