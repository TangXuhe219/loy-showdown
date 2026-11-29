/**
 * 文章 API
 *
 * 对齐 Rust battle-server 的 `/social/articles*` 端点（S3e，2026-08-24 补齐互动）：
 * - GET  /social/articles              — 文章列表（{articles, page, page_size}；2026-09-03 起
 *                                         支持 keyword/tag/category/sort_by 筛选）
 * - GET  /social/articles/{id}         — 详情（{article, tags, comments, interactions}；
 *                                         正文为 Delta 时 article 额外返回 content_json）
 * - POST /social/articles/{id}/view    — 记录浏览（view_count + 1）
 * - POST /social/articles/{id}/like    — 点赞切换（登录；返回 {liked, like_count}）
 * - GET  /social/articles/{id}/comments — 评论列表（扁平，按 parent_id 组树）
 * - POST /social/articles/{id}/comments — 发评论（登录；parent_comment_id 二级回复）
 * - POST /social/article-comments/{cid}/like|dislike — 评论点赞/点踩切换（S1 2026-09-05）
 * - DELETE /social/article-comments/{cid} — 删除评论（仅作者）
 * - POST /social/articles/{id}/share — 记录分享（登录幂等，S3 2026-09-05）
 *
 * 契约说明（2026-09-03 修复）：服务端 articles.content 列混存两类正文——Web/Android 编辑器
 * 提交的 Quill Delta JSON 与老数据纯文本。服务端详情响应在识别为 Delta 时透传 content_json；
 * 本层在 content_json 缺失时再按内容形状兜底识别，其余缺失字段（头像/封面等）显式补 null，
 * 不伪造数据。详情页优先 content_json（富文本），否则 content 纯文本。
 *
 * ✅ 符合 L1-002（API 层收口 / 契约映射收敛于此层）
 * ✅ 符合 L1-005（UI 不直接调用 API）
 */
import client from './client';

/** 服务端文章行（Rust Article 结构；列表场景无 content 正文） */
interface RawArticle {
  id: string;
  title: string;
  author_id: string;
  author_name: string;
  /** 作者头像 URL（ADR-049 遗留收尾）：服务端随 `LEFT JOIN users` 取 `u.avatar_url`。
   *  null = 未设置头像（回落首字符占位）；旧服务端无此键时同样解为 null。 */
  author_avatar_url?: string | null;
  content?: string;
  /** 服务端识别正文为 Quill Delta JSON 时透传（2026-09-03 契约补齐） */
  content_json?: string | null;
  summary: string;
  tags: string[];
  /** 分类：guide=攻略 / column=专栏；未设置/旧数据为 null */
  category?: string | null;
  /** 是否已发布（false=草稿） */
  is_published?: boolean;
  view_count: number;
  like_count: number;
  comment_count: number;
  is_pinned: boolean;
  is_liked?: boolean;
  created_at: string;
  updated_at: string;
}

/** 服务端扁平评论行（Rust Comment 结构） */
interface RawComment {
  id: string;
  author_id: string;
  author_name: string;
  /** 头像 URL。ADR-049 AD-4 的回填范围**未覆盖文章评论**（服务端 list_comments_for_target 不选该列），
   *  故当前恒缺省；此处保留可选键，待服务端补齐后无需再改消费者（映射解为 null 即占位渲染）。 */
  author_avatar_url?: string | null;
  content: string;
  parent_id: string | null;
  like_count: number;
  created_at: string;
}

/** 文章（对齐 Flutter _articleToJson 输出；缺失字段已做兜底映射） */
export interface Article {
  id: string;
  author_account_id: string;
  author_name: string;
  author_avatar_url: string | null;
  title: string;
  summary: string | null;
  /** 富文本 Delta JSON 字符串（详情页渲染用）；服务端纯文本文章无此字段 */
  content_json?: string | null;
  /** 服务端纯文本正文（content_json 缺失时的兜底渲染数据源） */
  content?: string | null;
  cover_url: string | null;
  /** 分类（guide=攻略 / column=专栏；服务端未设置/旧数据为 null） */
  category?: string | null;
  /** 标签（服务端 tags JSON 列；列表与详情均返回） */
  tags?: string[];
  /** 是否已发布（false=草稿，列表卡片显示草稿标识） */
  is_published?: boolean;
  like_count: number;
  dislike_count: number;
  comment_count: number;
  share_count: number;
  view_count: number;
  created_at: string;
  updated_at: string;
}

/** 文章列表响应 */
export interface ArticleListResponse {
  articles: Article[];
  page: number;
  page_size: number;
}

/** 文章详情响应（含评论树 + 互动状态） */
export interface ArticleDetailResponse {
  article: Article;
  tags: string[];
  /** 二级评论树（服务端扁平数组按 parent_id 组树后输出） */
  comments: ArticleCommentNode[];
  /** 互动状态（liked 等；匿名返回空数组） */
  interactions: string[];
}

/** 评论节点（二级树：顶级评论 + replies） */
export interface ArticleCommentNode {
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
  /** 顶级评论的回复列表（二级） */
  replies?: ArticleCommentNode[];
}

/**
 * 评论点赞/点踩 toggle 响应（服务端 toggle_comment_interaction 契约，2026-09-05 S1）：
 * like → `{"liked": bool, "like_count": N}`；dislike → `{"disliked": bool, "dislike_count": N}`。
 * 服务端评论列表不回传 liked_by_me（初始 false），点赞态以 toggle 响应回填为准。
 */
export interface CommentToggleResponse {
  liked?: boolean;
  like_count?: number;
  disliked?: boolean;
  dislike_count?: number;
}

/** 服务端扁平评论 → Web 评论树（顶层在前、回复在后，按 parent_id 归并到父节点） */
function buildCommentTree(flat: RawComment[]): ArticleCommentNode[] {
  const nodes = new Map<string, ArticleCommentNode>();
  for (const c of flat) {
    nodes.set(c.id, {
      id: c.id,
      author_account_id: c.author_id,
      author_name: c.author_name,
      author_avatar_url: c.author_avatar_url ?? null, // ADR-049 遗留收尾：服务端已回传作者头像
      content: c.content,
      liked_by_me: false,
      disliked_by_me: false,
      like_count: c.like_count,
      dislike_count: 0,
      created_at: c.created_at,
    });
  }
  const roots: ArticleCommentNode[] = [];
  for (const c of flat) {
    const node = nodes.get(c.id)!;
    if (c.parent_id && nodes.has(c.parent_id)) {
      const parent = nodes.get(c.parent_id)!;
      parent.replies = parent.replies ?? [];
      parent.replies.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

/** 判断正文文本是否为 Quill Delta JSON（content 列由编辑器原样落库；纯文本为 false）。 */
function isDeltaContent(content: string | null | undefined): boolean {
  if (!content) return false;
  const trimmed = content.trimStart();
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return false;
  try {
    const parsed = JSON.parse(content) as unknown;
    if (Array.isArray(parsed)) return true;
    if (parsed && typeof parsed === 'object') {
      const ops = (parsed as { ops?: unknown }).ops;
      return Array.isArray(ops);
    }
  } catch {
    return false;
  }
  return false;
}

/** 服务端文章行 → Web Article（缺失字段显式兜底；Delta 正文经 content_json 透传，纯文本走 content） */
function mapRawArticle(a: RawArticle): Article {
  // 优先采用服务端判别的 content_json；兼容旧服务端/纯文本无该字段的场景，
  // 本地再按内容形状兜底识别（老数据 content 列混存 Delta JSON）。
  const isDelta = a.content_json != null || isDeltaContent(a.content);
  return {
    id: a.id,
    author_account_id: a.author_id,
    author_name: a.author_name,
    author_avatar_url: a.author_avatar_url ?? null, // ADR-049 遗留收尾：服务端随 LEFT JOIN users 回传
    title: a.title,
    summary: a.summary || null,
    content_json: isDelta ? (a.content_json ?? a.content) : null,
    content: isDelta ? null : (a.content ?? null),
    cover_url: null,
    category: a.category ?? null,
    tags: a.tags ?? [],
    is_published: a.is_published ?? true,
    like_count: a.like_count,
    dislike_count: 0,
    comment_count: a.comment_count,
    share_count: 0,
    view_count: a.view_count,
    created_at: a.created_at,
    updated_at: a.updated_at,
  };
}

/** 文章写入参数（创建 POST / 编辑 PUT 共用契约；title/content_json/summary 必填，其余可选） */
export interface ArticleWriteParams {
  title: string;
  content_json: string;
  summary: string;
  tags?: string[];
  is_published?: boolean;
  category?: string | null;
  cover_url?: string | null;
}

export const articleApi = {
  /** 文章列表（服务端支持 keyword/tag/category/sort_by 筛选与分页；参数透传） */
  listArticles: async (
    params: { sortBy?: string; category?: string | null; tag?: string | null; keyword?: string | null; page?: number; pageSize?: number } = {},
  ): Promise<ArticleListResponse> => {
    const { data } = await client.get('/social/articles', {
      params: {
        sort_by: params.sortBy ?? 'latest',
        category: params.category || undefined,
        tag: params.tag || undefined,
        keyword: params.keyword || undefined,
        page: params.page ?? 1,
        page_size: params.pageSize ?? 20,
      },
    });
    const list = data as { articles?: RawArticle[]; page?: number; page_size?: number };
    return {
      articles: (list.articles ?? []).map(mapRawArticle),
      page: list.page ?? 1,
      page_size: list.page_size ?? 20,
    };
  },

  /** 我的文章列表（GET /social/articles/mine；含未发布草稿，需登录；服务端按作者全量返回
   *  不分页，对齐 Flutter myArticlesProvider——用户主页文章 Tab 自视角数据源，BC 2026-09-10） */
  getMyArticles: async (): Promise<ArticleListResponse> => {
    const { data } = await client.get('/social/articles/mine');
    const list = data as { articles?: RawArticle[]; page?: number; page_size?: number };
    return {
      articles: (list.articles ?? []).map(mapRawArticle),
      page: list.page ?? 1,
      page_size: list.page_size ?? 0,
    };
  },

  /** 文章详情（匿名可访问；含评论树与互动状态；不递增浏览，浏览走 recordView） */
  getArticle: async (articleId: string): Promise<ArticleDetailResponse> => {
    const { data } = await client.get(`/social/articles/${articleId}`);
    const raw = data.article as RawArticle;
    const interactions: string[] = data.interactions ?? [];
    return {
      article: mapRawArticle(raw),
      tags: data.tags ?? raw.tags ?? [],
      comments: buildCommentTree(data.comments ?? []),
      interactions,
    };
  },

  /** 记录浏览（POST /view，view_count + 1；失败静默不影响阅读） */
  recordView: async (articleId: string): Promise<void> => {
    try {
      await client.post(`/social/articles/${articleId}/view`);
    } catch {
      // 浏览记录失败不阻塞阅读
    }
  },

  /** 点赞切换（POST /like，登录；返回最新状态与计数） */
  toggleLike: async (articleId: string): Promise<{ liked: boolean; like_count: number }> => {
    const { data } = await client.post(`/social/articles/${articleId}/like`);
    return data as { liked: boolean; like_count: number };
  },

  /**
   * 点踩切换（POST /dislike，登录；对齐参考端 article_api_client.dart toggleArticleDislike）。
   * 服务端契约（articles.rs toggle_dislike）：{"disliked": bool, "dislike_count": N}
   * （注意与评论 toggle 的 {liked, like_count} 口径不同）；与点赞互斥——点踩激活时服务端
   * 清除已有点赞（单向：点赞不清点踩）。
   */
  toggleDislike: async (articleId: string): Promise<{ disliked: boolean; dislike_count: number }> => {
    const { data } = await client.post(`/social/articles/${articleId}/dislike`);
    return data as { disliked: boolean; dislike_count: number };
  },

  /** 创建文章（POST /social/articles，需登录） */
  createArticle: async (params: ArticleWriteParams): Promise<{ article_id: string; created_at: string }> => {
    const { data } = await client.post('/social/articles', {
      title: params.title,
      content_json: params.content_json,
      summary: params.summary,
      tags: params.tags ?? [],
      is_published: params.is_published ?? true,
      category: params.category ?? null,
      cover_url: params.cover_url ?? null,
    });
    return data as { article_id: string; created_at: string };
  },

  /** 编辑文章（PUT /social/articles/{id}，需登录仅作者；响应 {"updated_at"}） */
  updateArticle: async (articleId: string, params: ArticleWriteParams): Promise<{ updated_at: string }> => {
    const { data } = await client.put(`/social/articles/${articleId}`, {
      title: params.title,
      content_json: params.content_json,
      summary: params.summary,
      tags: params.tags ?? [],
      is_published: params.is_published ?? true,
      category: params.category ?? null,
      cover_url: params.cover_url ?? null,
    });
    return data as { updated_at: string };
  },

  /** 删除文章（DELETE /social/articles/{id}，需登录仅作者；响应 {"deleted": true}） */
  deleteArticle: async (articleId: string): Promise<{ deleted: boolean }> => {
    const { data } = await client.delete(`/social/articles/${articleId}`);
    return data as { deleted: boolean };
  },

  /** 发评论（POST /comments，content 必填；parent_comment_id 可选二级回复） */
  postComment: async (articleId: string, content: string, parentCommentId?: string): Promise<void> => {
    await client.post(`/social/articles/${articleId}/comments`, {
      content,
      parent_comment_id: parentCommentId ?? null,
    });
  },

  /** 文章评论点赞切换（POST /social/article-comments/{id}/like，登录；S1 2026-09-05） */
  toggleCommentLike: async (commentId: string): Promise<CommentToggleResponse> => {
    const { data } = await client.post(`/social/article-comments/${commentId}/like`);
    return data as CommentToggleResponse;
  },

  /** 文章评论点踩切换（POST /social/article-comments/{id}/dislike，登录） */
  toggleCommentDislike: async (commentId: string): Promise<CommentToggleResponse> => {
    const { data } = await client.post(`/social/article-comments/${commentId}/dislike`);
    return data as CommentToggleResponse;
  },

  /** 删除文章评论（DELETE /social/article-comments/{id}，仅评论作者） */
  deleteComment: async (commentId: string): Promise<void> => {
    await client.delete(`/social/article-comments/${commentId}`);
  },

  /** 记录分享（POST /social/articles/{id}/share，登录幂等；S3 2026-09-05，失败调用方静默） */
  recordShare: async (articleId: string): Promise<{ recorded: boolean; share_count: number }> => {
    const { data } = await client.post(`/social/articles/${articleId}/share`);
    return data as { recorded: boolean; share_count: number };
  },
};
