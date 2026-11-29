/**
 * 全站面包屑层级（2026-10-28 用户反馈：所有页面缺少面包屑，用户不知道自己在哪里）。
 *
 * 设计口径：
 * - 只做「桌面/宽屏」（Web ≥840px 与 Windows 桌面壳）；移动端底部 Tab 已够用，
 *   面包屑会额外占用本就紧张的首屏高度（用户明确要求暂不做移动端）。
 * - 层级来源 = 本文件的静态路由表 + `resolveRouteTitleKey`（文案键单一真相源），
 *   不依赖页面内手写的「返回」链接（那些链接的目标本身就跨端不一致）。
 * - 纯函数、零 React / i18next 依赖，可被 Web 与 Windows 两个壳共用（映射 L1-003 / L1-016）。
 *
 * ✅ 符合 L1-003（纯逻辑）、L1-016（层级口径单点收敛）
 */
import { resolveRouteTitleKey } from './routeTitle';

export interface BreadcrumbItem {
  /** i18n 文案键 */
  labelKey: string;
  /** 可点击路径；缺省 = 当前页（不可点） */
  path?: string;
}

interface ModuleDef {
  labelKey: string;
  path: string;
  /** 归属该一级模块的路径前缀（按「段」匹配，避免 '/u' 误吞 '/user-agreement'） */
  prefixes: string[];
}

/** 4 个 Tab 根路由（面包屑不显示；与 web App.tsx 的 TAB_ROOT_ROUTES 同义）。 */
const TAB_ROOT_ROUTES = new Set(['/', '/tools', '/party', '/profile']);

/**
 * 详情页在实体名加载出来之前的通用末段文案。
 *
 * 用它而不是复用列表标题：详情页的父级（列表）必须保持可点，
 * 否则「精灵图鉴」会变成不可点的当前页（用户 2026-10-28 反馈「面包屑需要可以点击」）。
 */
export const BREADCRUMB_DETAIL_KEY = 'breadcrumb_detail';

/**
 * 一级模块（与 4 个 Tab 同义）。
 *
 * 声明顺序不参与判定：按最长前缀命中，避免 `/data-proposals` 被 `/data` 抢走。
 */
const MODULES: ModuleDef[] = [
  {
    labelKey: 'nav_showdown',
    path: '/',
    prefixes: [
      '/ai-battle',
      '/self-combat',
      '/battles',
      '/articles',
      '/online-match',
      '/online-battle',
      '/custom-room',
      '/draft',
      '/draft-live',
      '/community',
      '/announcements',
      '/feedback',
      '/about',
      '/support-author',
      '/download',
      '/login',
      '/forgot-password',
      '/privacy',
      '/user-agreement',
      '/leaderboard',
    ],
  },
  {
    labelKey: 'nav_tools',
    path: '/tools',
    prefixes: [
      '/tools',
      '/data',
      '/pets',
      '/skills',
      '/type-chart',
      '/compare',
      '/calculator',
      '/speed-ranking',
      '/transmission',
      '/trait-rating',
      '/version-adjustments',
      '/ai-assistant',
      '/assistant',
      '/terms',
    ],
  },
  {
    labelKey: 'nav_party',
    path: '/party',
    prefixes: ['/party', '/teams', '/builds', '/lineups'],
  },
  {
    labelKey: 'nav_profile',
    path: '/profile',
    prefixes: [
      '/profile',
      '/u',
      '/follow',
      '/messages',
      '/settings',
      '/proposals',
      '/data-proposals',
    ],
  },
];

/** 段级前缀匹配：`/pets` 命中 `/pets` 与 `/pets/x`，不命中 `/petsx`。 */
function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function resolveModule(pathname: string): ModuleDef | null {
  if (pathname === '/') return null;
  let best: ModuleDef | null = null;
  let bestLen = -1;
  for (const mod of MODULES) {
    for (const prefix of mod.prefixes) {
      if (!matchesPrefix(pathname, prefix)) continue;
      if (prefix.length > bestLen) {
        best = mod;
        bestLen = prefix.length;
      }
    }
  }
  return best;
}

interface ParentRule {
  pattern: RegExp;
  parents: (match: RegExpMatchArray) => BreadcrumbItem[];
}

/**
 * 详情/子页 → 父级链（列表页可点）。
 *
 * 顺序敏感：更具体的规则（含 /comments/ 的三级路径）必须排在前面。
 */
const PARENT_RULES: ParentRule[] = [
  {
    pattern: /^\/lineups\/([^/]+)\/comments\/[^/]+$/,
    parents: (m) => [
      { labelKey: 'lineup_plaza_title', path: '/lineups' },
      { labelKey: 'lineup_detail_title', path: `/lineups/${m[1]}` },
    ],
  },
  {
    pattern: /^\/articles\/([^/]+)\/comments\/[^/]+$/,
    parents: (m) => [
      { labelKey: 'article_title', path: '/articles' },
      { labelKey: 'article_detail_title', path: `/articles/${m[1]}` },
    ],
  },
  {
    pattern: /^\/articles\/([^/]+)\/edit$/,
    parents: (m) => [
      { labelKey: 'article_title', path: '/articles' },
      { labelKey: 'article_detail_title', path: `/articles/${m[1]}` },
    ],
  },
  { pattern: /^\/articles\/editor$/, parents: () => [{ labelKey: 'article_title', path: '/articles' }] },
  { pattern: /^\/articles\/[^/]+$/, parents: () => [{ labelKey: 'article_title', path: '/articles' }] },
  { pattern: /^\/pets\/[^/]+$/, parents: () => [{ labelKey: 'pet_list_title', path: '/pets' }] },
  { pattern: /^\/skills\/[^/]+$/, parents: () => [{ labelKey: 'skill_list_title', path: '/skills' }] },
  { pattern: /^\/terms\/[^/]+$/, parents: () => [{ labelKey: 'tools_terms', path: '/terms' }] },
  { pattern: /^\/data\/pets\/[^/]+$/, parents: () => [{ labelKey: 'data_hub_title', path: '/data' }] },
  { pattern: /^\/data\/evaluation\/[^/]+$/, parents: () => [{ labelKey: 'data_hub_title', path: '/data' }] },
  { pattern: /^\/battles\/[^/]+$/, parents: () => [{ labelKey: 'battle_list_title', path: '/battles' }] },
  // 队伍编辑/扫描/新建：父级是「队伍配置」列表页（可点回列表）
  {
    pattern: /^\/teams\/(new|scan|[^/]+)$/,
    parents: () => [{ labelKey: 'config_title', path: '/teams' }],
  },
  { pattern: /^\/builds\/(edit|[^/]+)$/, parents: () => [{ labelKey: 'pet_build_list_title', path: '/builds' }] },
  { pattern: /^\/lineups\/[^/]+$/, parents: () => [{ labelKey: 'lineup_plaza_title', path: '/lineups' }] },
  {
    pattern: /^\/ai-assistant\/models$/,
    parents: () => [{ labelKey: 'ai_assistant_title', path: '/ai-assistant' }],
  },
  { pattern: /^\/assistant\/scan$/, parents: () => [{ labelKey: 'battle_assistant_title', path: '/assistant' }] },
  {
    pattern: /^\/assistant\/onboarding$/,
    parents: () => [{ labelKey: 'battle_assistant_title', path: '/assistant' }],
  },
  { pattern: /^\/compare\/select$/, parents: () => [{ labelKey: 'compare_title', path: '/compare' }] },
  {
    pattern: /^\/data-proposals\/submit$/,
    parents: () => [{ labelKey: 'data_proposal_my_title', path: '/data-proposals' }],
  },
  {
    pattern: /^\/ai-battle\/(ready|battle)$/,
    parents: () => [{ labelKey: 'matchmaking_title', path: '/ai-battle' }],
  },
  { pattern: /^\/draft-live$/, parents: () => [{ labelKey: 'draft_title', path: '/draft' }] },
  { pattern: /^\/online-battle$/, parents: () => [{ labelKey: 'online_match_title', path: '/online-match' }] },
  { pattern: /^\/custom-room$/, parents: () => [{ labelKey: 'online_match_title', path: '/online-match' }] },
  // 关注列表：父级是「对方主页」（不是自己的「我的」页）
  {
    pattern: /^\/follow\/([^/]+)$/,
    parents: (m) => [{ labelKey: 'user_profile_title_others', path: `/u/${m[1]}` }],
  },
  // 消息域子页统一挂在「消息中心」下（/messages 自身不再加父级）
  { pattern: /^\/messages\/.+$/, parents: () => [{ labelKey: 'msg_center_title', path: '/messages' }] },
];

function resolveParents(pathname: string): BreadcrumbItem[] {
  for (const rule of PARENT_RULES) {
    const matched = pathname.match(rule.pattern);
    if (matched) return rule.parents(matched);
  }
  return [];
}

/**
 * 沉浸式页面不渲染面包屑。
 *
 * 这些页面是「占满内容区」的整页体验（聊天、对战、选秀征召），自带顶部上下文，
 * 在内容区顶插一行会把 `height: var(--loy-content-height)` 的布局挤破。
 */
const HIDDEN_PREFIXES = ['/messages/chat', '/ai-assistant', '/online-battle', '/ai-battle/battle', '/draft-live'];

export function isBreadcrumbHidden(pathname: string): boolean {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return HIDDEN_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`));
}

/**
 * 解析当前路径的面包屑。
 *
 * 返回空数组或单段时，UI 不渲染（根页/一级页不需要面包屑）。
 */
export function resolveBreadcrumbs(pathname: string): BreadcrumbItem[] {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  // 4 个 Tab 根页：面包屑只会渲染成「工具 › 工具」，直接不显示。
  if (TAB_ROOT_ROUTES.has(normalized)) return [];
  const mod = resolveModule(normalized);
  if (!mod) return [];
  const parents = resolveParents(normalized);
  const currentKey = resolveRouteTitleKey(normalized);
  const crumbs: BreadcrumbItem[] = [{ labelKey: mod.labelKey, path: mod.path }, ...parents];
  if (currentKey) {
    const last = crumbs[crumbs.length - 1];
    if (last && last.labelKey === currentKey) {
      // 详情页只有列表标题（如 /pets/:id 解析出「精灵图鉴」）：
      // **保留父级的可点路径**，当前页补一段通用「详情」——否则用户点「精灵图鉴」回不到列表。
      // 页面拿到实体名后由 useBreadcrumbTitle 把末段覆盖成精灵名/文章标题。
      crumbs.push({ labelKey: BREADCRUMB_DETAIL_KEY });
    } else {
      crumbs.push({ labelKey: currentKey });
    }
  }
  return crumbs;
}
