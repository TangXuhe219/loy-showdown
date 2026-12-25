/**
 * 技能公式分众包校准 API（ADR-115）+ 技能综合分社区校正（ADR-462 S2）
 *
 * 服务端 routes/skill_feedback.rs 四端点：
 * - GET  /social/skill-feedback/today（登录必需；401=未登录 → 静默 null，客户端不弹窗）
 * - POST /social/skill-feedback（登录必需；三态反馈 upsert 改票，回揭晓聚合 + 综合分 + 发币结果）
 * - GET  /social/skill-feedback/{skill_id}/summary（公开读；含综合分 8 字段）
 * - GET  /social/skill-feedback/counts?ids=（公开读；图鉴中性计数徽章批量拉取）
 *
 * 契约（ADR-462 D7）：每项/summary/submit 平铺 8 字段（base_score〔null ⇔ defaulted〕/
 * correction{delta,net_weighted} / composite_score / samples / defaulted /
 * score_version / correction_version / formula_meta）；today 根带 reward 发币额度块。
 * ★版本锚 = `{score_version}:{correction_version}` 组合锚（compositeAnchor）——
 * seen_version 必须上报该组合锚票才进校正样本；旧客户端纯 generated_at_unix 的票
 * 只进原始净偏差 summary（服务端双口径并存）。
 * 常数（formula_meta.constants + formula_meta.aggregation）全部服务端下发，禁硬编码（L1-018）。
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直调 HTTP）
 */
import client from './client';
import { getAccessToken } from '../stores/authStore';
import { canonicalSkillGameId, legacySkillGameId } from '../data/skillNameFixes';

/** 服务端 verdict_labels 行。 */
export interface SkillVerdictLabel {
  verdict: 'low' | 'ok' | 'high';
  label: string;
  hint: string;
}

/** 「分数怎么来的」单段说明（服务端 explain 块；客户端只渲染，不写文案）。 */
export interface SkillExplainSection {
  title: string;
  /** 可多行的公式（`
` 分行；客户端 pre-wrap 渲染）。 */
  formula?: string;
  /** 逐条说明（每条一句人话）。 */
  lines?: string[];
  /** 公式里的「因数」逐项解释（term + detail）。 */
  terms?: Array<{ term: string; detail: string }>;
}

/** 常数条目（中文名 + 数值 + 含义；数值由服务端插值，客户端不重算）。 */
export interface SkillExplainConstant {
  key: string;
  label: string;
  value: number;
  meaning: string;
}

/** 面向用户的完整规则说明（服务端 compose；界面上禁止出现内部代号/AD 编号）。 */
export interface SkillFormulaExplain {
  composite?: SkillExplainSection;
  base?: SkillExplainSection;
  correction?: SkillExplainSection;
  constants?: {
    correction?: SkillExplainConstant[];
    base?: SkillExplainConstant[];
  };
}

/** 公式元数据（服务端装配：产物 meta 透传 + aggregation 聚合常数块 + explain 说明块注入）。 */
export interface SkillFormulaMeta {
  name?: string;
  /** 面向用户的公式名（如「技能合模分（全库百分位）」；界面优先显示它，而不是内部代号）。 */
  display_name?: string;
  version?: number;
  summary?: string;
  /** 完整公式与因数解释（服务端下发；旧服务端/旧产物缺省 → 面板回落到基础拆层）。 */
  explain?: SkillFormulaExplain;
  /** 合模分公式常数（键名 → 数值；提案表单目标下拉的数据源）。 */
  constants?: Record<string, number>;
  /** 综合分聚合口径常数（ADR-462 D4 服务端注入；禁客户端硬编码）。 */
  aggregation?: {
    gain: number;
    cap: number;
    shrink_k: number;
    default_base: number;
    reason_weight_full_chars: number;
  };
  terms?: Record<string, string>;
}

/** 技能综合分 8 字段（today 每项 / summary / submit 三处同构；ADR-462 D7）。 */
export interface SkillCompositeFields {
  /** 合模分；null ⇔ defaulted=true（缺分不冒充测量，L1-019）。 */
  base_score: number | null;
  correction: { delta: number; net_weighted: number } | null;
  /** 技能综合分 = 合模分 + 社区校正（卡片主数字）。 */
  composite_score: number;
  /** 版本内校正样本数（shrink 的 N）。 */
  samples: number;
  defaulted: boolean;
  score_version: string | null;
  correction_version: number | null;
  formula_meta: SkillFormulaMeta | null;
}

/** 发币额度块（today 根 / submit 响应；数值全服务端下发，客户端只渲染）。 */
export interface SkillFeedbackReward {
  coins: number;
  reason_bonus_coins: number;
  reason_min_chars: number;
  spontaneous_daily_limit: number;
  spontaneous_remaining: number;
}

/** GET today 的技能题条目（题面服务端直出；综合分 8 字段并入每项）。 */
export interface SkillFeedbackItem extends SkillCompositeFields {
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
  reward: SkillFeedbackReward;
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
export interface SkillFeedbackSubmitResult extends SkillCompositeFields {
  skill_id: number;
  my_verdict: 'low' | 'ok' | 'high';
  summary: SkillFeedbackSummary;
  verdict_labels: SkillVerdictLabel[];
  /** 本次实际发放（ADR-462 D5：基础 5 / 理由奖励 +5；改票/复评 0）。 */
  awarded: number;
  reason_bonus_awarded: number;
  balance: number | null;
  first_rating: boolean;
  spontaneous_remaining: number;
}

/**
 * 组合版本锚（ADR-462 D7：`{score_version}:{correction_version}`）。
 * 服务端缺目录（score_version=null）时回 null → 调用方回落本地产物版本锚
 * （票只进原始净偏差 summary，不进校正样本——显式降级，L1-019）。
 */
export function compositeAnchor(item: {
  score_version: string | null;
  correction_version: number | null;
}): string | null {
  if (item.score_version == null || item.correction_version == null) return null;
  return `${item.score_version}:${item.correction_version}`;
}

/** 提交入参（seen_version 必须是组合锚才进校正样本；离线回退见 compositeAnchor 注释）。 */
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
    // 服务端技能反馈库仍按旧本地 id 建键（DBT-DATA-086 B2 数据迁移待落）→ 协议 id 映回旧 id
    skill_id: legacySkillGameId(input.skill_id),
    verdict: input.verdict,
    reason: input.reason?.trim() ? input.reason.trim().slice(0, 200) : undefined,
    seen_score: input.seen_score,
    seen_version: input.seen_version,
    source: input.source,
  });
  return data;
}

/** 单技能聚合（公开；揭晓面/深层浮窗/自发入口综合分数据源）。网络失败 → null。 */
export async function fetchSkillFeedbackSummary(
  skillId: number,
): Promise<
  | (SkillFeedbackSummary & {
      my_verdict: 'low' | 'ok' | 'high' | null;
      composite: SkillCompositeFields | null;
    })
  | null
> {
  try {
    const { data } = await client.get<{
      my_verdict: 'low' | 'ok' | 'high' | null;
      summary: SkillFeedbackSummary;
      base_score: number | null;
      correction: { delta: number; net_weighted: number } | null;
      composite_score: number;
      samples: number;
      defaulted: boolean;
      score_version: string | null;
      correction_version: number | null;
      formula_meta: SkillFormulaMeta | null;
    }>(`/social/skill-feedback/${legacySkillGameId(skillId)}/summary`);
    if (!data) return null;
    // 综合分 8 字段平铺在响应根（ADR-462 D7）；旧服务端（未升级）缺字段 → null 由调用方回退。
    const composite: SkillCompositeFields | null =
      data.composite_score == null
        ? null
        : {
            base_score: data.base_score,
            correction: data.correction,
            composite_score: data.composite_score,
            samples: data.samples,
            defaulted: data.defaulted,
            score_version: data.score_version,
            correction_version: data.correction_version,
            formula_meta: data.formula_meta,
          };
    return { ...data.summary, my_verdict: data.my_verdict, composite };
  } catch {
    return null;
  }
}

/** 批量技能反馈总数（公开；图鉴技能 Tab 中性计数徽章一次拉）。 */
export async function fetchSkillFeedbackCounts(skillIds: number[]): Promise<Map<number, number>> {
  if (skillIds.length === 0) return new Map();
  // 服务端按旧 id 建键：请求映回旧 id，响应键映回协议 id（调用方按 skill.id 查）。
  const ids = skillIds.slice(0, 100).map((id) => legacySkillGameId(id)).join(',');
  try {
    const { data } = await client.get<{ counts: Record<string, number> }>('/social/skill-feedback/counts', {
      params: { ids },
    });
    const map = new Map<number, number>();
    for (const [k, v] of Object.entries(data.counts ?? {})) {
      const raw = Number(k);
      map.set(canonicalSkillGameId(raw) || raw, v);
    }
    return map;
  } catch {
    return new Map();
  }
}

// ───────────────────────── 公式提案（ADR-462 D6 · S1b） ─────────────────────────

/** POST /data-proposals/formula 入参（服务端 routes/data_proposals.rs 同名契约）。 */
export interface SkillFormulaProposalInput {
  /** `skill_formula`（合模分公式常数）| `aggregation_formula`（综合分聚合口径）。 */
  proposal_type: 'skill_formula' | 'aggregation_formula';
  /** 组合版本锚（compositeAnchor 产出；锚定提交者看到的分数版本）。 */
  anchor: string;
  /** 目标常数/参数名（formula_meta.constants 或 formula_meta.aggregation 的键）。 */
  target: string;
  current_value: string;
  proposed_value: string;
  reason: string;
  evidence: string;
}

/**
 * 提交公式提案（需登录；服务端入库 data_proposals 共用收件箱，status=pending）。
 * 提案不改分（ADR-462 D6：采纳才改）；失败抛错由调用方提示。
 */
export async function submitSkillFormulaProposal(
  input: SkillFormulaProposalInput,
): Promise<{ proposal_id: number; status: string }> {
  const { data } = await client.post<{ proposal_id: number; status: string }>(
    '/data-proposals/formula',
    input,
  );
  return data;
}
