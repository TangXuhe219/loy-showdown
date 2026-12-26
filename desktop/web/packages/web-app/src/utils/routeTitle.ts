/**
 * 路由 → 标签页标题 i18n 键解析（2026-09-14 从 App.tsx 抽出，供 App 与传动模拟页复用）
 *
 * 背景（原会话AZ）：参考端每页 AppBar 自带标题，Web 此前全量 0 处设置 document.title，
 * 浏览器标签页恒显 index.html 静态英文标题。会话BD 补齐 24 条路由缺口。
 *
 * 本模块为纯函数 + 静态映射表，无 React / i18next 依赖，可被任意页面复用：
 * - App.tsx：随路由/语言切换更新浏览器标签页标题（document.title）
 * - TransmissionPage.tsx：解析跳转来源页 `?from=` → 生成「返回{页面名}」按钮文案
 *
 * ✅ 符合 L1-003（纯逻辑，零 UI）
 */

/** 兜底基础标题（未命中映射时回落） */
export const APP_BASE_TITLE = 'Loy Showdown — 洛奕对战平台';

/** 精确路由 → 标题键 */
const ROUTE_TITLE_EXACT: Record<string, string> = {
  '/login': 'login_title',
  '/forgot-password': 'forgot_title',
  '/privacy': 'privacy_dialog_title',
  '/feedback': 'feedback_title',
  '/tools': 'tools_title',
  '/data': 'data_hub_title',
  // ADR-386：工具页入口排序需要稳定的 page_key（原 /tools/pet-box 会回落 raw:tools、
  // /game-rank 回落 raw:game-rank，热度聚合口径不稳）；同时补上浏览器标题。
  '/tools/pet-box': 'tools_pet_box',
  '/game-rank': 'tools_game_rank',
  '/profile': 'profile_title',
  '/profile/edit': 'edit_profile_title',
  // ADR-422：本人洛奕币余额与收支明细。
  '/coins': 'coin_ledger_title',
  '/pets': 'pet_list_title',
  '/skills': 'skill_list_title',
  '/type-chart': 'type_chart_title',
  '/compare/select': 'compare_select_title',
  '/compare': 'compare_title',
  '/calculator': 'calculator_title',
  '/speed-ranking': 'speed_line_title',
  '/party': 'party_title',
  '/teams': 'config_title',
  '/articles': 'article_title',
  '/articles/editor': 'article_editor_title',
  '/transmission': 'transmission_title',
  '/battles': 'battle_list_title',
  '/leaderboard': 'leaderboard_title',
  '/data-proposals': 'data_proposal_my_title',
  '/data-proposals/submit': 'data_proposal_submit_title',
  '/online-match': 'online_match_title',
  '/online-battle': 'online_battle_title_default',
  '/custom-room': 'custom_room_title',
  '/assistant': 'battle_assistant_title',
  '/support-author': 'support_title',
  '/about': 'about_title',
  // ADR-563：开发者与创作者门户。
  '/creators': 'creators_title',
  '/announcements': 'announcement_title',
  // ── 会话BD 补齐（复用既有键）──
  '/user-agreement': 'legal_default_user_agreement_title',
  '/version-adjustments': 'pet_detail_version_adjust',
  '/terms': 'tools_terms',
  '/teams/scan': 'team_scan_title',
  '/messages': 'msg_center_title',
  '/proposals': 'settings_proposal_center',
  '/ai-battle': 'matchmaking_title',
  '/ai-battle/ready': 'matchmaking_title',
  '/ai-battle/battle': 'local_ai_battle_title',
  '/self-combat': 'showdown_self_battle',
  '/assistant/scan': 'battle_scan_title',
  // 通用 AI 助手（与 /assistant 战斗助手区分：独立标题键）
  '/ai-assistant': 'ai_assistant_title',
  // 模型管理页（会话模型弹层底部按钮 + 设置页入口共用）
  '/ai-assistant/models': 'ai_model_manage_title',
  // ── 会话BD 补齐（新键，locales 已同步补 zh/en）──
  '/teams/new': 'team_new_title',
  '/lineups': 'lineup_plaza_title',
  '/builds': 'pet_build_list_title',
  '/builds/edit': 'pet_build_edit_title',
  // ── 面包屑补齐（2026-10-28）：此前无标题键的页面，面包屑会直接少一段 ──
  '/settings': 'settings',
  '/trait-rating': 'tools_trait_rating',
  // 2026-12-01（ADR-438 D1）：beta 申请页已退役 ⇒ '/beta' 标题映射删除（路由仍重定向 /download）。
  '/community': 'community_title',
  '/draft': 'draft_title',
  '/draft-live': 'draft_live_title',
  '/messages/chat': 'conversation_title',
};

/** 参数路由前缀 → 标题键（统一以 / 结尾；按最长前缀命中，精确表优先） */
const ROUTE_TITLE_PREFIX: ReadonlyArray<readonly [string, string]> = [
  ['/pets/', 'pet_list_title'],
  ['/skills/', 'skill_list_title'],
  // ADR-463 S3：图鉴完整评论页（引用卡「查看全部」落点）
  ['/dex-comments/', 'dex_comments_page_title'],
  ['/articles/', 'article_detail_title'],
  ['/u/', 'user_profile_title_others'],
  ['/follow/', 'follow_list_title'],
  ['/messages/reply-mention', 'reply_mention_title'],
  ['/messages/likes', 'likes_received_title'],
  ['/messages/new-followers', 'new_followers_title'],
  ['/messages/official', 'official_msg_title'],
  ['/messages/conversations', 'conversation_title'],
  ['/messages/chat/', 'conversation_title'],
  ['/messages/chat-settings/', 'chat_settings_title'],
  ['/messages/settings', 'msg_settings_title'],
  ['/messages/contacts', 'contacts_title'],
  ['/messages/anti-harassment', 'anti_harass_title'],
  ['/battles/', 'battle_detail_title'],
  // ── 会话BD 补齐 ──
  ['/data/pets/', 'pet_data_detail_title'],
  ['/data/evaluation/', 'eval_detail_title'],
  ['/terms/', 'term_detail_title'],
  ['/teams/', 'team_edit_title'],
  ['/lineups/', 'lineup_detail_title'],
  ['/builds/', 'pet_build_detail_title'],
];

/** 由路径解析标题 i18n 键：精确命中优先，其次最长前缀；未命中返回 null（回落基础标题） */
export function resolveRouteTitleKey(pathname: string): string | null {
  if (ROUTE_TITLE_EXACT[pathname]) return ROUTE_TITLE_EXACT[pathname];
  // 编辑器复用同页（/articles/:articleId/edit），标题跟编辑态而非文章详情
  if (pathname.startsWith('/articles/') && pathname.endsWith('/edit')) return 'article_editor_title';
  // 评论线程页复用父级路径（/articles/:articleId/comments/:commentId），标题跟线程页而非文章详情
  if (/^\/articles\/[^/]+\/comments\//.test(pathname)) return 'comment_thread_title';
  // 评论线程页复用详情路径（/lineups/:lineupId/comments/:commentId），标题跟线程页而非阵容详情
  if (/^\/lineups\/[^/]+\/comments\//.test(pathname)) return 'comment_thread_title';
  let best: readonly [string, string] | null = null;
  for (const entry of ROUTE_TITLE_PREFIX) {
    if (pathname.startsWith(entry[0]) && (best === null || entry[0].length > best[0].length)) best = entry;
  }
  return best ? best[1] : null;
}
