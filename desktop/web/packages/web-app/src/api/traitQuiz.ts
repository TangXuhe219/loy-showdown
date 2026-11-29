/**
 * 特性评级共创「每日一问」API（ADR-075）
 *
 * 服务端 routes/trait_quiz.rs 五端点：
 * - GET  /social/trait-quiz/today（登录必需；401=未登录 → 静默返回 null，客户端不弹窗）
 * - POST /social/trait-quiz/answer（登录必需；首答且首评该特性 +10 洛奕币，改票/复评不发）
 * - GET  /social/trait-ratings（公开可读；登录态由 client 拦截器自动附 token → 服务端回 my_tier）
 * - GET  /social/trait-ratings/{trait_name}（公开可读）
 * - PUT  /social/trait-ratings/{trait_name}（登录必需；改票以最后为准，永不发币）
 *
 * 档位契约：tier 整数 5~1（5=夯 4=顶级 3=人上人 2=NPC 1=拉完了）；
 * 展示文案唯一真相源 = 服务端 tier_labels 下发，本文件不做任何文案映射（L1-012 同名同义）。
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直调 HTTP）
 */
import client from './client';
import { getAccessToken } from '../stores/authStore';

/** 服务端 tier_labels 行。 */
export interface TraitTierLabel {
  tier: number;
  label: string;
  hint: string;
}

/** 代表精灵（服务端 auth_db 无图片列，头像由 petCatalog 本地映射解析）。 */
export interface TraitRepPet {
  pokedex_no: number;
  pet_name: string;
  form_name: string;
}

/** GET today 的 trait 块。 */
export interface TraitQuizTodayTrait {
  name: string;
  description: string;
  total_votes: number;
  representative_pet: TraitRepPet | null;
}

/** GET /social/trait-quiz/today 响应。 */
export interface TraitQuizToday {
  quiz_date: string;
  trait: TraitQuizTodayTrait | null;
  tier_labels: TraitTierLabel[];
  answered: boolean;
  my_tier: number | null;
  reward_coins: number;
  /**
   * 无题态（2026-11-26）：题库评满且无已生效公告变动 → 当日不出题。
   * 此时 `trait` 为 null、`answered` 为 true（旧客户端 fail-safe）。
   */
  no_question?: boolean;
}

/** 五档分布（tier → 票数；键为字符串因 JSON 对象键）。 */
export type TraitTierDistribution = Record<string, number>;

/** GET /social/trait-ratings 行。 */
export interface TraitRatingRow {
  trait_name: string;
  description: string;
  representative_pet: TraitRepPet | null;
  /** 盲评揭晓（AD-16）：未投票/票待复评时服务端不下发分布与主流档（防锚定干扰选项）。 */
  results_hidden: boolean;
  /** 五档分布（揭晓前为 null——消费方必须按 results_hidden 分支渲染占位）。 */
  distribution: TraitTierDistribution | null;
  total_votes: number;
  consensus_tier: number | null;
  /** 聚合 v2（ADR-111 §五）百分制共识分；**不门控**（盲评只在社区评级界面生效，图鉴雷达等可消费）；无票为 null。 */
  consensus_score?: number | null;
  /** 聚合 v2 置信度（votes<10 low / 10~29 medium / ≥30 high）；无票为 null。 */
  confidence?: 'low' | 'medium' | 'high' | null;
  my_tier: number | null;
  /** 爆料期特性（2026-10-14：新赛季爆料窗口盲评——版本未上线、无携带者信息）。 */
  is_spoiler?: boolean;
  /** 爆料特性运营填写的图标 URL（空=前端首字块兜底）。 */
  spoiler_icon_url?: string | null;
  /** 公告口径的最新变动日（YYYY-MM-DD；null=无公告命中）。 */
  changed_at: string | null;
  /** 我的票比变动旧（已评价 ∧ 公告晚于我的评级时间）→ 进复评队列。 */
  needs_recheck: boolean;
}

/** GET /social/trait-ratings/{trait_name} 单特性响应（图鉴雷达特性维消费面）。 */
export interface TraitRatingDetail {
  trait: TraitQuizTodayTrait;
  results_hidden: boolean;
  distribution: TraitTierDistribution | null;
  consensus_tier: number | null;
  consensus_score: number | null;
  confidence: 'low' | 'medium' | 'high' | null;
  my_tier: number | null;
  tier_labels: TraitTierLabel[];
}

export interface TraitRatingsList {
  tier_labels: TraitTierLabel[];
  ratings: TraitRatingRow[];
}

/** POST answer / PUT rating 共享的返回形状。 */
export interface TraitRateResult {
  awarded?: number;
  balance?: number | null;
  /** 重复作答幂等标记（多端同开弹窗的陈旧提交 → 200 + already_answered=true，非错误）。 */
  already_answered?: boolean;
  trait_name: string;
  my_tier: number;
  /** 盲评揭晓：PUT 刚投完即揭晓；answer 无此块；边缘过期票为 null。 */
  distribution?: TraitTierDistribution | null;
  total_votes: number;
  /** 揭晓前为 null。 */
  consensus_tier?: number | null;
  /** 盲评揭晓状态（PUT 回带；answer 无）。 */
  results_hidden?: boolean;
  /** PUT 后复评过期回写（复评后服务端重算；公告生效日在未来时复评后仍可能为 true）。 */
  changed_at?: string | null;
  needs_recheck?: boolean;
  /** PUT 首评标记（批量结算口径）：true=本次是首评，奖励经 flash-settle 统一发放。 */
  first_rating?: boolean;
}

/** POST flash-settle 响应（批量结算首评奖励；count 可含此前退出遗留的 pending）。 */
export interface TraitFlashSettleResult {
  count: number;
  awarded: number;
  balance: number;
}

/**
 * 拉当日题目。未登录（无 token）直接返回 null（不发请求，登录后下次进入自然触发）。
 * 网络失败静默返回 null（弹窗不阻塞主流程，与 dailyLogin 静默契约同款）。
 */
export async function fetchTraitQuizToday(): Promise<TraitQuizToday | null> {
  if (!getAccessToken()) return null;
  try {
    const { data } = await client.get<TraitQuizToday>('/social/trait-quiz/today');
    return data ?? null;
  } catch {
    return null;
  }
}

/** 提交当日作答；失败抛错由调用方提示（answer 有明确用户意图，不静默吞）。 */
export async function answerTraitQuiz(tier: number): Promise<TraitRateResult> {
  const { data } = await client.post<TraitRateResult>('/social/trait-quiz/answer', { tier });
  return data;
}

/** 全量特性评级分布（公开；登录态自动附 my_tier）。 */
export async function fetchTraitRatings(): Promise<TraitRatingsList | null> {
  try {
    const { data } = await client.get<TraitRatingsList>('/social/trait-ratings');
    return data ?? null;
  } catch {
    return null;
  }
}

/**
 * 单特性评级（公开可读；图鉴雷达特性维消费面，ADR-111）。
 * 网络失败/未知特性 → null（雷达特性维灰态，不阻塞公式五维）。
 * 聚合 v2 字段 consensus_score/confidence 不受盲评揭晓门控（用户 2026-10-13
 * 拍板：盲评只在「工具-数据-社区评级」界面对分布/主流档生效）。
 */
export async function fetchTraitRatingDetail(traitName: string): Promise<TraitRatingDetail | null> {
  try {
    const { data } = await client.get<TraitRatingDetail>(
      `/social/trait-ratings/${encodeURIComponent(traitName)}`,
    );
    return data ?? null;
  } catch {
    return null;
  }
}

/** 改票 / 首评（需登录）。批量结算口径（2026-10-13 晚间）：首评不即时入账，服务端
 * 落待结算标记并回 first_rating=true；奖励在完成/退出时经 flash-settle 一次性发放。 */
export async function putTraitRating(traitName: string, tier: number): Promise<TraitRateResult> {
  const { data } = await client.put<TraitRateResult>(
    `/social/trait-ratings/${encodeURIComponent(traitName)}`,
    { tier },
  );
  return data;
}

/** 批量结算本次刷卡的首评奖励（POST /social/trait-ratings/flash-settle）。
 * 幂等：无待结算回 (0, 0, 余额)；中断遗留的待结算下次调用自动补上。 */
export async function postTraitFlashSettle(): Promise<TraitFlashSettleResult> {
  const { data } = await client.post<TraitFlashSettleResult>(
    '/social/trait-ratings/flash-settle',
  );
  return data;
}
