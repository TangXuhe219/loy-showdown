/**
 * 社交 API（阵容广场相关端点）
 *
 * 对齐 battle_server social_routes.dart 的阵容分享只读端点：
 * - GET /social/lineups — 阵容广场列表（匿名可访问；搜索/标签/排序/分页）
 *
 * ✅ 符合 L1-002（API 层收口）
 * ✅ 符合 L1-005（UI 不直接调用 API）
 */
import client from './client';

/**
 * 阵容广场条目（对齐 Rust SharedLineupSummary / SharedLineup 实际返回字段）。
 *
 * 服务端列表返回裸数组（Json<Vec<SharedLineupSummary>>），字段为：
 * id / author_account_id / author_name / author_avatar_url / title / description /
 * team_snapshot_json(string) / resonance_magic_name / coverage_json / version /
 * copy_count / comment_count / like_count / dislike_count / view_count /
 * created_at / updated_at。
 * pet_names / tags 等聚合字段**不随列表返回**（2026-08-31 契约对齐）。
 * author_name / author_avatar_url 自 ADR-049（2026-09-20）起随列表/详情恒返回，
 * 但**可空**（账号已删 / 无账号 → null），消费方仍须兜底占位，禁止裸用。
 */
export interface PlazaLineup {
  id: string;
  author_account_id: string;
  title: string;
  description: string | null;
  /** 队伍快照 JSON 字符串（members[].pet_name 提取见 petNamesFromSnapshot） */
  team_snapshot_json?: string | null;
  resonance_magic_name?: string | null;
  coverage_json?: string | null;
  /**
   * ADR-402：发布时预存的配队分析快照（`lineup-analysis/v1` 原始 JSON 字符串）。
   * 有值 ⇒ 广场直接渲染（不跑本地引擎）；null/缺省 ⇒ 旧数据，读面回退本地计算。
   */
  analysis_json?: string | null;
  version?: number | null;
  copy_count?: number;
  comment_count?: number;
  like_count?: number;
  dislike_count?: number;
  view_count?: number;
  /** 当前登录用户是否已点赞/点踩（登录态列表回填；匿名恒 false；加法字段，旧响应无值须兜底） */
  liked_by_me?: boolean;
  disliked_by_me?: boolean;
  created_at: string;
  updated_at: string;
  /** 作者展示名（ADR-049 AD-4：列表/详情恒回该键；null = 取不到账号，UI 回落占位名） */
  author_name?: string | null;
  /** 作者头像 URL（ADR-049 AD-4；null = 未设置头像 / 无账号 → UI 回落首字符占位） */
  author_avatar_url?: string | null;
  // ── 旧字段（服务端可能不返回；消费方必须兜底，禁止裸访问） ──
  source_team_local_id?: string | null;
  pet_names?: string[];
  tags?: string[];
  is_active?: boolean;
  formation_template_uid?: string | null;
  /** 旧结构（team_snapshot_json 的已解析对象形态，兼容旧数据） */
  team_snapshot?: { members?: Array<Record<string, unknown>> } | null;
}

// 快照取名实现已抽到 `lib/lineupSnapshotNames.ts`（ADR-234：纯函数供自愈匹配复用，
// 避免纯逻辑被迫拉起 axios/网关依赖）。此处 re-export，既有调用点零改动。
export { petNamesFromSnapshot } from '../lib/lineupSnapshotNames';

/** 阵容广场列表响应（服务端返回裸数组 Json<Vec<SharedLineupSummary>>，对齐旧 Dart 契约） */
export type PlazaLineupListResponse = PlazaLineup[];

/** 评论节点（二级树：顶级评论 + replies） */
export interface LineupCommentNode {
  id: string;
  author_account_id: string;
  author_name: string;
  author_avatar_url: string | null;
  content: string;
  liked_by_me: boolean;
  disliked_by_me: boolean;
  like_count: number;
  dislike_count: number;
  created_at: string;
  replies?: LineupCommentNode[];
}

/** 阵容详情响应（服务端 GET /social/lineups/{id} 返回扁平 SharedLineup；评论需单独拉取） */
export type PlazaLineupDetailResponse = PlazaLineup;

/**
 * 评论点赞/点踩 toggle 响应（服务端 routes::comments::toggle_comment_interaction 契约，S19 2026-09-05）：
 * like → `{"liked": bool, "like_count": N}`；dislike → `{"disliked": bool, "dislike_count": N}`。
 * 服务端评论列表不回传 liked_by_me（初始 false），点赞态以 toggle 响应回填为准。
 */
export interface CommentToggleInteractionResponse {
  liked?: boolean | null;
  like_count?: number;
  disliked?: boolean | null;
  dislike_count?: number;
}

/** 关注/粉丝条目（对齐服务端 list_followers_paginated / list_following_paginated 的 items） */
export interface FollowItem {
  user_id: string;
  username: string;
  /** 头像 URL（ADR-049 AD-4 新增；此前分页端点**无头像键**，null = 未设置头像 → 首字符占位） */
  avatar_url: string | null;
  followed_at: string;
  /**
   * **当前查看者**是否关注该行用户（2026-09-20 遗留收尾新增）。
   *
   * 此前该字段缺失，UI 只能按 Tab 猜：关注 Tab 全视为已关注、粉丝 Tab 全视为未关注
   * ⇒ **粉丝 Tab 上已回关的人也显示成「未关注」**。现按服务端真值渲染。
   * 注意与 `is_following_back`（互关）语义不同——这条是查看者视角。
   */
  is_following: boolean;
}

/**
 * 阵容拆分配置（GET /social/lineup-pets 响应项，D10 对齐 Flutter LineupExtractedPetBuild）。
 *
 * 服务端从公开阵容的物化索引 shared_lineup_pets 检索；id 格式 `{lineupId}:{memberIndex}`。
 * member_snapshot 为发布时 members[i] 原样 JSON（web/Flutter 发布字段命名有差异，
 * 除 pet_name 外一律兜底可缺）。
 * ADR-049 AD-5②：`author_account_id` 原被错填为 username（同变量发两键），已修正为真实账号 id；
 * `author_name` / `author_avatar_url` 由作者信息单一取数入口回填，两者**可空**。
 */
export interface LineupExtractedPetBuild {
  id: string;
  lineup_id: string;
  lineup_title: string;
  member_index: number;
  pet_form_uid: string;
  pet_name: string;
  member_snapshot: Record<string, unknown> | null;
  author_account_id: string;
  author_name: string | null;
  author_avatar_url: string | null;
  created_at: string;
}

/** 用户主页（对齐服务端 routes::social::UserProfile） */
export interface UserProfile {
  id: string;
  username: string;
  avatar_url: string | null;
  rating: number;
  wins: number;
  losses: number;
  win_rate: number;
  total_battles: number;
  /** 洛奕币余额（服务端 /social/profiles/me 返回；对齐 Flutter UserProfile.coins） */
  coins?: number;
  follower_count: number;
  following_count: number;
  is_following: boolean;
  is_blocked: boolean;
  created_at: string;  /** 匿名参与开关（DBT-PROTO-010）：本人视角恒为真实值（EditProfile 开关的数据源）；
   *  他人视角为 true 时 username/avatar 已被服务端掩码为「匿名用户」/null。 */
  is_anonymous: boolean;
  /** ADR-568：隐私三项（服务端 UserProfile 恒带；旧服务端可能缺席 → 可选）。
   *  1=公开 / 0=仅本人可见；profile_visible='public'|'private'。 */
  followers_list_visible?: number;
  following_list_visible?: number;
  profile_visible?: string;
}

/** 黑名单条目（对齐服务端 models::social::BlacklistEntry，GET /social/blacklist 裸数组） */
export interface BlacklistEntry {
  /** 服务端 serde rename 为 blocked_account_id。 */
  blocked_account_id: string;
  username: string;
  avatar_url: string | null;
  reason: string | null;
  created_at: string;
}

/** 互动切换响应（对齐服务端 ToggleInteractionResponse） */
export interface ToggleInteractionResponse {
  liked: boolean | null;
  disliked: boolean | null;
  like_count: number;
  dislike_count: number;
}

/** 作者阵容摘要（对齐服务端 SharedLineupSummary） */
export interface AuthorLineup {
  id: string;
  title: string;
  description: string | null;
  /** team_snapshot_json（作者列表端点返回原始 JSON，需前端提取 pet_names） */
  team_snapshot_json: string;
  resonance_magic_name: string | null;
  copy_count: number;
  comment_count: number;
  like_count: number;
  dislike_count: number;
  /** 当前登录用户是否已点赞/点踩（服务端 /mine 回填；旧响应无此字段须兜底） */
  liked_by_me?: boolean;
  disliked_by_me?: boolean;
  /** 作者展示名 / 头像（ADR-049 AD-4：mine / by-author 端点恒回；可空 → UI 占位兜底） */
  author_name?: string | null;
  author_avatar_url?: string | null;
  created_at: string;
  /** 最近更新时间（ISO；ADR-234 歧义候选取最新用） */
  updated_at?: string;
  /**
   * 发布者本地队伍 id（ADR-234 AD-1/AD-4：发布幂等键 + 客户端自愈对账键）。
   * 服务端自 2026-10-30 起随列表 / 我的阵容恒返回；历史行恒 null（旧客户端从未上送）。
   */
  source_team_local_id?: string | null;
}

/** 精灵配置投稿摘要（对齐服务端 SharedPetBuildSummary；list / mine 均返回此结构） */
export interface PetBuildShareSummary {
  id: string;
  author_account_id: string;
  /** 作者展示名（ADR-049 AD-4 回填；可空 = 取不到账号 → UI 占位兜底） */
  author_name: string | null;
  /** 作者头像 URL（ADR-049 AD-4 回填；可空 = 未设置头像 → UI 首字符占位） */
  author_avatar_url: string | null;
  title: string;
  description: string | null;
  tags: string;
  version: number;
  pet_name: string;
  pet_types: string;
  copy_count: number;
  comment_count: number;
  like_count: number;
  dislike_count: number;
  share_count: number;
  view_count: number;
  created_at: string;
  updated_at: string;
}

/** 精灵配置投稿摘要（对齐服务端 SharedPetBuild 摘要；兼容旧 PetBuildShare 别名） */
export interface PetBuildShare {
  id: string;
  author_account_id: string;
  /** 作者展示名（ADR-049 AD-4 回填；可空 → UI 占位兜底） */
  author_name?: string | null;
  /** 作者头像 URL（ADR-049 AD-4 回填；可空 = 未设置头像 → UI 首字符占位） */
  author_avatar_url?: string | null;
  title: string;
  description: string | null;
  pet_name: string;
  pet_types: string;
  copy_count: number;
  comment_count: number;
  like_count: number;
  dislike_count: number;
  created_at: string;
}

/** 精灵配置投稿详情（对齐服务端 SharedPetBuild 全字段；build_snapshot_json 为原始 JSON） */
export interface PetBuildShareDetail extends PetBuildShare {
  build_snapshot_json: string;
  tags: string;
  version: number;
  share_count: number;
  view_count: number;
  is_active: boolean;
  updated_at: string;
}

/** 精灵配置投稿评论节点（对齐服务端 SharedPetBuildComment，含二级回复） */
export interface PetBuildCommentNode {
  id: string;
  build_id: string;
  author_account_id: string;
  author_name: string | null;
  author_avatar_url: string | null;
  content: string;
  parent_comment_id: string | null;
  like_count: number;
  dislike_count: number;
  liked_by_me: boolean;
  disliked_by_me: boolean;
  created_at: string;
  replies?: PetBuildCommentNode[];
}

/** 图鉴评论节点（对齐服务端 DexComment，含二级回复） */
export interface DexCommentNode {
  id: string;
  target_type: string;
  target_id: string;
  author_account_id: string;
  author_name: string | null;
  author_avatar_url: string | null;
  content: string;
  parent_comment_id: string | null;
  like_count: number;
  dislike_count: number;
  liked_by_me: boolean;
  disliked_by_me: boolean;
  created_at: string;
  updated_at: string;
  replies?: DexCommentNode[];
}

export const socialApi = {
  /** 阵容广场列表（匿名可访问；sort_by: latest/popular；petName 按精灵名过滤） */
  listLineups: async (
    params: { sortBy?: string; tag?: string | null; keyword?: string | null; petName?: string; page?: number; pageSize?: number } = {},
  ): Promise<PlazaLineupListResponse> => {
    const { data } = await client.get('/social/lineups', {
      params: {
        sort_by: params.sortBy ?? 'latest',
        tag: params.tag || undefined,
        search: params.keyword || undefined,
        pet_name: params.petName || undefined,
        page: params.page ?? 1,
        page_size: params.pageSize ?? 20,
      },
    });
    // V53 守卫+取证（2026-09-29 实机「T.map is not a function」路由级崩溃，组件栈指向
    // PlazaLineupListPage 的 lineups.map）：data 应为裸数组（服务端 Json<Vec<_>> 契约）。
    // 非数组（SPA 回退 HTML / 网关异常文本等）⇒ 归一为空数组（消费端全部有空态，不再崩），
    // 真实形态留痕 console（ErrorBoundary 崩溃通道之外，本守卫使其不再触发崩溃）。
    if (!Array.isArray(data)) {
      const preview =
        typeof data === 'string'
          ? `string(${(data as string).length}) "${(data as string).slice(0, 80)}"`
          : `object(${Object.keys(data ?? {}).slice(0, 8).join(',')})`;
      // eslint-disable-next-line no-console
      console.error(`[plaza] /social/lineups 响应非数组（已归一空数组防崩）：${preview}`);
      return [];
    }
    return data;
  },

  /** 阵容详情（匿名可访问；返回扁平 SharedLineup，评论需另行 listLineupComments） */
  getLineup: async (lineupId: string): Promise<PlazaLineupDetailResponse> => {
    const { data } = await client.get(`/social/lineups/${lineupId}`);
    return data;
  },

  /** 阵容评论列表（GET /social/lineups/{id}/comments；服务端组好二级树：top 在前 + replies） */
  listLineupComments: async (lineupId: string): Promise<LineupCommentNode[]> => {
    const { data } = await client.get(`/social/lineups/${lineupId}/comments`);
    return data;
  },

  /** 发评论（POST /social/lineups/{id}/comments；服务端字段 parent_id） */
  postComment: async (lineupId: string, content: string, parentCommentId?: string): Promise<void> => {
    await client.post(`/social/lineups/${lineupId}/comments`, {
      content,
      parent_id: parentCommentId ?? null,
    });
  },

  /** 删除评论（DELETE /social/comments/{id}；作者可删） */
  deleteLineupComment: async (commentId: string): Promise<void> => {
    await client.delete(`/social/comments/${commentId}`);
  },

  /** 阵容评论点赞切换（POST /social/comments/{id}/like，登录；S19 2026-09-05） */
  toggleCommentLike: async (commentId: string): Promise<CommentToggleInteractionResponse> => {
    const { data } = await client.post(`/social/comments/${commentId}/like`);
    return data as CommentToggleInteractionResponse;
  },

  /** 阵容评论点踩切换（POST /social/comments/{id}/dislike，登录；S19 2026-09-05） */
  toggleCommentDislike: async (commentId: string): Promise<CommentToggleInteractionResponse> => {
    const { data } = await client.post(`/social/comments/${commentId}/dislike`);
    return data as CommentToggleInteractionResponse;
  },

  /** 点赞切换（POST /social/lineups/{id}/like） */
  toggleLineupLike: async (lineupId: string): Promise<ToggleInteractionResponse> => {
    const { data } = await client.post(`/social/lineups/${lineupId}/like`);
    return data;
  },

  /** 点踩切换（POST /social/lineups/{id}/dislike） */
  toggleLineupDislike: async (lineupId: string): Promise<ToggleInteractionResponse> => {
    const { data } = await client.post(`/social/lineups/${lineupId}/dislike`);
    return data;
  },

  /** 记录复制（POST /social/lineups/{id}/copy；已登录记录，匿名静默） */
  recordLineupCopy: async (lineupId: string): Promise<void> => {
    await client.post(`/social/lineups/${lineupId}/copy`);
  },

  /** 作者公开阵容列表（GET /social/profiles/{author_id}/lineups，匿名可访问） */
  listLineupsByAuthor: async (authorId: string): Promise<AuthorLineup[]> => {
    const { data } = await client.get(`/social/profiles/${authorId}/lineups`);
    return data;
  },

  /** 我的阵容列表（GET /social/lineups/mine，登录） */
  listMyLineups: async (): Promise<AuthorLineup[]> => {
    const { data } = await client.get('/social/lineups/mine');
    return data;
  },

  /**
   * 阵容拆分配置列表（GET /social/lineup-pets，D10 对齐 Flutter /social/lineup-pets）。
   * 物化索引 shared_lineup_pets：petFormUid 精确优先，空结果回退 petName；匿名可访问，两者必传其一。
   */
  listLineupPets: async (
    params: { petFormUid?: string; petName?: string; page?: number; pageSize?: number } = {},
  ): Promise<LineupExtractedPetBuild[]> => {
    const { data } = await client.get('/social/lineup-pets', {
      params: {
        pet_form_uid: params.petFormUid || undefined,
        pet_name: params.petName || undefined,
        page: params.page ?? 1,
        page_size: params.pageSize ?? 20,
      },
    });
    return Array.isArray(data?.lineup_pets) ? data.lineup_pets : [];
  },

  /** 用户主页（GET /social/profile/{user_id}，登录；is_following/is_blocked 相对当前用户） */
  getUserProfile: async (userId: string): Promise<UserProfile> => {
    const { data } = await client.get(`/social/profile/${userId}`);
    return data;
  },

  /** 关注（POST /social/follow，body following_id） */
  followUser: async (followingId: string): Promise<void> => {
    await client.post('/social/follow', { following_id: followingId });
  },

  /** 取消关注（DELETE /social/follow/{user_id}） */
  unfollowUser: async (userId: string): Promise<void> => {
    await client.delete(`/social/follow/${userId}`);
  },

  /** 粉丝列表（GET /social/profiles/{user_id}/followers，分页；登录） */
  listFollowers: async (userId: string, params: { page?: number; pageSize?: number } = {}): Promise<FollowItem[]> => {
    const { data } = await client.get(`/social/profiles/${userId}/followers`, {
      params: { page: params.page ?? 1, page_size: params.pageSize ?? 20 },
    });
    return (data.items ?? []) as FollowItem[];
  },

  /** 关注列表（GET /social/profiles/{user_id}/following，分页；登录） */
  listFollowing: async (userId: string, params: { page?: number; pageSize?: number } = {}): Promise<FollowItem[]> => {
    const { data } = await client.get(`/social/profiles/${userId}/following`, {
      params: { page: params.page ?? 1, page_size: params.pageSize ?? 20 },
    });
    return (data.items ?? []) as FollowItem[];
  },

  /** 精灵配置投稿列表（GET /social/pet-builds；支持 author_account_id / search 过滤，匿名可访问） */
  listPetBuilds: async (params: { authorAccountId?: string; search?: string; page?: number; pageSize?: number } = {}): Promise<PetBuildShareSummary[]> => {
    const { data } = await client.get('/social/pet-builds', {
      params: {
        author_account_id: params.authorAccountId || undefined,
        search: params.search || undefined,
        page: params.page ?? 1,
        page_size: params.pageSize ?? 20,
      },
    });
    return data;
  },

  /** 我的投稿列表（GET /social/pet-builds/mine；登录；云同步「从云端恢复」数据源） */
  listMyPetBuilds: async (): Promise<PetBuildShareSummary[]> => {
    const { data } = await client.get('/social/pet-builds/mine');
    return data;
  },

  /** 精灵配置投稿点赞切换（POST /social/pet-builds/{id}/like） */
  togglePetBuildLike: async (buildId: string): Promise<ToggleInteractionResponse> => {
    const { data } = await client.post(`/social/pet-builds/${buildId}/like`);
    return data;
  },

  /** 精灵配置投稿点踩切换（POST /social/pet-builds/{id}/dislike） */
  togglePetBuildDislike: async (buildId: string): Promise<ToggleInteractionResponse> => {
    const { data } = await client.post(`/social/pet-builds/${buildId}/dislike`);
    return data;
  },

  /** 精灵配置投稿详情（GET /social/pet-builds/{id}，匿名可访问） */
  getPetBuild: async (buildId: string): Promise<PetBuildShareDetail> => {
    const { data } = await client.get(`/social/pet-builds/${buildId}`);
    return data;
  },

  /** 发布投稿（POST /social/pet-builds；登录；build_snapshot_json 需含 pet_name/types） */
  createPetBuild: async (params: {
    title: string;
    description?: string | null;
    buildSnapshotJson: string;
    tags: string[];
    sourceBuildLocalId?: string | null;
  }): Promise<{ id: string }> => {
    const { data } = await client.post('/social/pet-builds', {
      title: params.title,
      description: params.description ?? null,
      build_snapshot_json: params.buildSnapshotJson,
      tags: params.tags,
      source_build_local_id: params.sourceBuildLocalId ?? null,
    });
    return data;
  },

  /** 更新投稿（PUT /social/pet-builds/{id}；登录 + 所有权校验） */
  updatePetBuild: async (
    buildId: string,
    params: { title?: string; description?: string | null; buildSnapshotJson?: string; tags?: string[] },
  ): Promise<{ id: string }> => {
    const { data } = await client.put(`/social/pet-builds/${buildId}`, {
      title: params.title,
      description: params.description ?? null,
      build_snapshot_json: params.buildSnapshotJson,
      tags: params.tags,
    });
    return data;
  },

  /** 撤回投稿（DELETE /social/pet-builds/{id}；软删除，登录 + 所有权校验） */
  deletePetBuild: async (buildId: string): Promise<void> => {
    await client.delete(`/social/pet-builds/${buildId}`);
  },

  /** 投稿评论列表（GET /social/pet-builds/{id}/comments；扁平数组 + parent_comment_id，前端组树） */
  listPetBuildComments: async (buildId: string): Promise<PetBuildCommentNode[]> => {
    const { data } = await client.get(`/social/pet-builds/${buildId}/comments`);
    return data;
  },

  /** 发投稿评论（POST /social/pet-builds/{id}/comments；服务端字段 parent_comment_id） */
  postPetBuildComment: async (buildId: string, content: string, parentCommentId?: string): Promise<void> => {
    await client.post(`/social/pet-builds/${buildId}/comments`, {
      content,
      parent_comment_id: parentCommentId ?? null,
    });
  },

  /** 删除投稿评论（DELETE /social/pet-build-comments/{id}；作者可删） */
  deletePetBuildComment: async (commentId: string): Promise<void> => {
    await client.delete(`/social/pet-build-comments/${commentId}`);
  },

  /** 记录投稿复制（POST /social/pet-builds/{id}/copy；已登录记录） */
  recordPetBuildCopy: async (buildId: string): Promise<void> => {
    await client.post(`/social/pet-builds/${buildId}/copy`);
  },

  /** 图鉴评论列表（GET /social/dex/{target_type}/{target_id}/comments；二级树） */
  listDexComments: async (targetType: string, targetId: string): Promise<DexCommentNode[]> => {
    const { data } = await client.get(`/social/dex/${targetType}/${targetId}/comments`);
    return data as DexCommentNode[];
  },

  /** 发图鉴评论（POST /social/dex/{target_type}/{target_id}/comments；登录） */
  createDexComment: async (targetType: string, targetId: string, content: string, parentCommentId?: string): Promise<void> => {
    await client.post(`/social/dex/${targetType}/${targetId}/comments`, {
      content,
      parent_comment_id: parentCommentId ?? null,
    });
  },

  /** 删除图鉴评论（DELETE /social/dex-comments/{id}；作者可删） */
  deleteDexComment: async (commentId: string): Promise<void> => {
    await client.delete(`/social/dex-comments/${commentId}`);
  },

  // ── 黑名单（W-M0-1，2026-09-01 接线；对齐 Rust routes::social S2c） ──

  /** 拉黑用户（POST /social/users/{user_id}/block；登录；幂等，2xx 即成功） */
  blockUser: async (userId: string): Promise<void> => {
    await client.post(`/social/users/${userId}/block`);
  },

  /** 取消拉黑（DELETE /social/blacklist/{user_id}；登录） */
  unblockUser: async (userId: string): Promise<void> => {
    await client.delete(`/social/blacklist/${userId}`);
  },

  /** 黑名单列表（GET /social/blacklist；登录；服务端返回裸数组 Json<Vec<BlacklistEntry>>） */
  listBlacklist: async (): Promise<BlacklistEntry[]> => {
    const { data } = await client.get('/social/blacklist');
    return data as BlacklistEntry[];
  },

  /** 我的主页（GET /social/profiles/me；登录；含洛奕币 coins，对齐 Flutter getMyProfile） */
  getMyProfile: async (): Promise<UserProfile> => {
    const { data } = await client.get('/social/profiles/me');
    return data as UserProfile;
  },

  /**
   * 上传/清空我的头像（POST /social/profiles/me/avatar，登录）。
   * ADR-049 AD-2：服务端原先「无 avatar_url 列 → 空操作」，现为**真实落库**，
   * 且是头像的**唯一写入口**（PATCH /social/profiles/me 不接收 avatar 字段，避免双写路径分叉）。
   * 传 URL 即设置；传 null / 空串即清空并回落「昵称首字符」占位。
   * 响应恒为 { avatar_url }（清空时为空串）。
   * 错误：400 = avatar_url 键缺失；422 = 图片审核命中高风险（M9 闸门，原样透出）；其余按网络错误处理。
   */
  uploadMyAvatar: async (avatarUrl: string | null): Promise<string> => {
    const { data } = await client.post('/social/profiles/me/avatar', { avatar_url: avatarUrl ?? '' });
    return (data as { avatar_url?: string }).avatar_url ?? '';
  },
};
