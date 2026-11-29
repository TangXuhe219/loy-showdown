/**
 * 提案 API
 *
 * 对齐 Rust battle-server `/proposals*` 端点（Phase 3，全部保护路由需登录）：
 * - GET  /proposals                — 提案列表
 * - POST /proposals                — 创建提案（author_id/author_name 服务端以 JWT 为准）
 * - GET  /proposals/{id}           — 提案详情
 * - POST /proposals/{id}/vote      — 投票（vote=true 赞成 / false 反对；upsert 可改票）
 * - GET  /proposals/{id}/timeline  — 提案时间线（创建/投票/状态变更记录）
 *
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直接调用 API）
 */
import client from './client';

/** 提案条目（对齐服务端 Proposal） */
export interface Proposal {
  id: string;
  title: string;
  content: string;
  author_id: string;
  author_name: string;
  /** 分类："balance" 平衡 | "feature" 功能 | "rule" 规则 | "other" 其他 */
  category: string;
  /** 状态："draft" 草稿 | "voting" 投票中 | "approved" 已通过 | "rejected" 已拒绝 | "implemented" 已实现 */
  status: string;
  votes_for: number;
  votes_against: number;
  vote_deadline: string | null;
  created_at: string;
  updated_at: string;
}

/** 时间线事件（对齐服务端 TimelineEvent） */
export interface TimelineEvent {
  id: string;
  proposal_id: string;
  /** "created" 创建 | "vote" 投票 | "comment" 评论 | "status_change" 状态变更 */
  event_type: string;
  user_id: string;
  user_name: string;
  content: string | null;
  created_at: string;
}

export const proposalsApi = {
  /** 提案列表（登录） */
  listProposals: async (): Promise<Proposal[]> => {
    const { data } = await client.get('/proposals');
    return data as Proposal[];
  },

  /** 创建提案（登录；author 以服务端 JWT 为准，body 仅透传） */
  createProposal: async (input: {
    title: string;
    content: string;
    category: string;
    authorId: string;
    authorName: string;
  }): Promise<Proposal> => {
    const { data } = await client.post('/proposals', {
      title: input.title,
      content: input.content,
      category: input.category,
      author_id: input.authorId,
      author_name: input.authorName,
    });
    return data as Proposal;
  },

  /** 提案详情（登录） */
  getProposal: async (proposalId: string): Promise<Proposal> => {
    const { data } = await client.get(`/proposals/${proposalId}`);
    return data as Proposal;
  },

  /** 投票（登录；vote=true 赞成 / false 反对；重复投票改票） */
  voteProposal: async (proposalId: string, vote: boolean, userId: string, userName: string): Promise<void> => {
    await client.post(`/proposals/${proposalId}/vote`, { vote, user_id: userId, user_name: userName });
  },

  /** 提案时间线（登录） */
  getTimeline: async (proposalId: string): Promise<TimelineEvent[]> => {
    const { data } = await client.get(`/proposals/${proposalId}/timeline`);
    return data as TimelineEvent[];
  },
};
