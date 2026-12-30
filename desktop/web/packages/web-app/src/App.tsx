/**
 * App 根组件（外壳对齐 Flutter Web MainShell，2026-08-22 重构）
 *
 * Flutter Web 外壳（lib/main.dart §桌面端）：
 * - 桌面端（≥840px）：WebGlobalNav 暖白磨砂顶部导航 56vp（logo + 4 个主 Tab + 登录后用户入口）
 * - 内容区：ResponsiveScaffold 限宽 1120px 居中
 * - 4 个主 Tab：Showdown（首页仪表盘）、工具（ToolsHub）、队伍（PartyHub）、我的（Profile）
 *
 * 移动端（<840px）切底部 NavigationBar 84vp，对齐 Flutter MainShell 断点。
 * ✅ 符合 L1-001~003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens/常量）
 */
import { Routes, Route, NavLink, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import './i18n'; // i18n 初始化（ADR-010 Web 端）
import type { ReactNode, ElementType, CSSProperties } from 'react';
import { Wrench, User, Sun, Moon } from 'lucide-react';
import { isAxiosError } from 'axios';
// O-6（ADR-047）：Skeleton 供路由级 lazy 分割的加载占位（RouteChunkFallback）
import { colors, spacing, dimensions, animation, ResponsiveLayout, useResponsive, useToast, ErrorBoundary, Skeleton, borderRadius } from '@loyshowdown/shared-ui';
import { useLanguage } from './i18n/useLanguage';
// 会话AZ：标签页标题横切（路由 → *_title i18n 键）。2026-09-14 抽离为 utils/routeTitle.ts，
// 供 App（document.title）与传动模拟页（解析 ?from= 生成「返回{页面名}」文案）复用。
import { APP_BASE_TITLE, resolveRouteTitleKey } from './utils/routeTitle';
import { isArticleDetailPath } from './utils/articleRoute';
// ADR-048（波次 2 W-2）：页面浏览埋点。eventTracker 模块内自带队列 + 退避 + 30s 轮询 +
// 模块加载自启动——两端 App.tsx 各 import 一次即覆盖 web + Windows（desktop-app 有独立 App.tsx）。
import { trackPageView } from './service/eventTracker';
// ADR-215 D1：wasm 预热改为「load 后延迟 + 主线程空闲 + 连接感知」，
// 首访不再与路由 chunk / 种子预热抢带宽（首屏后 6s 才起，弱网直接不预热）。
import { scheduleWasmWarmup } from './wasm/warmup';
import { resolvePageKey } from './data/eventQueueStore';

/** 洛克王国风格精灵球图标：圆形 + 内嵌圆角星星（扁平化） */
function RocoBallIcon({ size = 22, color = 'currentColor', strokeWidth = 1.5 }: { size?: number; color?: string; strokeWidth?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      {/* 外圆 */}
      <circle cx="12" cy="12" r="9.5" />
      {/* 内嵌五角星（圆角） */}
      <path d="M12 6.5l1.76 3.57 3.94.57-2.85 2.78.67 3.93L12 15.33l-3.52 1.5.67-3.93L6.3 10.64l3.94-.57z" />
    </svg>
  );
}
import { useAuthStore, getAccessToken, getRefreshToken } from './stores/authStore';
import { authSync } from './host/hostBridge';
import { syncTeamsNow } from './service/teamAutoSync';
import { syncPetBuildsNow } from './core/petBuildSync';
import { syncDamageCalcModeOnBoot } from './core/uiPreferencesSync';
import { syncBattleSettingsOnBoot } from './core/battleSettingsSync';
import { syncUiHintsOnBoot } from './core/uiHints';
import { syncSlotCardsExpandedOnBoot } from './core/slotCardsPreference';
import { syncGameRankSpiritsShownOnBoot } from './core/gameRankSpiritsPreference';
// 2026-11-26：账号级「不再弹出每日特性评价」开关（/settings/ui-hints 键 daily_quiz_opt_out）
import { syncDailyQuizOptOutOnBoot } from './core/dailyQuizPreference';
import { useToolsHubOrderStore } from './stores/toolsHubOrderStore';

import { useThemeStore } from './stores/themeStore';
import { usePrivacyConsentStore } from './stores/privacyConsentStore';
import { authApi } from './api/auth';
// ADR-027：会话恢复后消费积压上传队列
import { processUploadQueue } from './core/battleUploader';
// ADR-296：全模式对局记录补传（本机记录 → 云端个人记录通道；未登录/无队列零开销）
import { startClientRecordSync, flushClientRecordSync, backfillClientRecords } from './core/clientRecordSync';
import { loadBattleRecords } from './data/battleRecordStore';
// 每日登录领币（对齐 Flutter daily_login_provider：会话恢复成功即 claim）
import { claimDailyLoginCoins } from './api/dailyLogin';
// 会话AG：消息未读 30s 轮询（对齐 Flutter main.dart 30s invalidate + 前后台切换）
import { useUnreadPoll } from './hooks/useUnreadPoll';
// 会话AG：401 刷新彻底失败事件（client.ts 广播，此处弹 toast 引导重登，替代旧硬跳转）
import { SESSION_EXPIRED_EVENT } from './api/client';
// ADR-425 D2：种子数据预热改由统一空闲调度器负责（load + 8s + idle + 连接感知）——
// 旧的「挂载后 300ms 无条件 preloadAll」会与用户点击的页面 chunk 抢带宽。
import { scheduleSeedWarmup } from './data/seedWarmup';
import SplashOverlay from './components/SplashOverlay';
import { BackToTopFab } from './components/BackToTopFab';
// 全站面包屑（2026-10-28）：只在桌面/宽屏渲染，桌面壳（Windows）复用同一组件。
import { AppBreadcrumb } from './components/AppBreadcrumb';
// 全局背景立绘层（配置单点 config/appBackdrop.ts，当前加益；最终架构换白加尔只改配置）。
// 壳层恒用 default 形态；彩蛋界面自带一例 easter 形态（见 components/EasterEggOverlay）。
import { GlobalBackdrop } from './components/GlobalBackdrop';
// ADR-051：底部导航自动隐藏（滚动方向驱动）+ 沉浸模式开关（瞬时态与用户设置分离在同一 store）
import { useAutoHideBottomNav } from './hooks/useAutoHideBottomNav';
import { useUiPreferencesStore } from './stores/uiPreferencesStore';
// ── O-6（ADR-047）：路由级代码分割 ──
// 全部路由页由 eager import 改为 React.lazy（默认导出签名零改动，AD-2 行为不变）：
// 主 chunk 不再携带 50+ 页面与重库（react-markdown 系 / pinyin-pro / jsqr / qrcode），
// 各页面按路由拆为独立 chunk，首次导航时按需加载；加载期由 <Suspense> 骨架屏占位
// （RouteChunkFallback，见下方定义）。壳层常驻组件（OnlineChannel / ChallengeToast /
// NotificationToast / BattlePatchChannel / SplashOverlay / BackToTopFab）保持 eager。
const LoginPage = lazy(() => import('./pages/LoginPage'));
const PrivacyPolicyPage = lazy(() => import('./pages/PrivacyPolicyPage'));
// 2026-11-29 客户端下载页（原 beta 申请/资格页；beta 已全面放开）
const DownloadPage = lazy(() => import('./pages/DownloadPage'));
const UserAgreementPage = lazy(() => import('./pages/UserAgreementPage'));
const HomePage = lazy(() => import('./pages/HomePage'));
const SearchResultsPage = lazy(() => import('./pages/SearchResultsPage'));
const ToolsHubPage = lazy(() => import('./pages/ToolsHubPage'));
const PetListPage = lazy(() => import('./pages/PetListPage'));
const PetDetailPage = lazy(() => import('./pages/PetDetailPage'));
const SkillListPage = lazy(() => import('./pages/SkillListPage'));
const SkillDetailPage = lazy(() => import('./pages/SkillDetailPage'));
// ADR-463 S3：图鉴完整评论页（引用卡入口落点；pet=familyId / skill=skillUid）
const DexCommentsPage = lazy(() => import('./pages/DexCommentsPage'));
const TypeChartPage = lazy(() => import('./pages/TypeChartPage'));
const PetCompareSelectPage = lazy(() => import('./pages/PetCompareSelectPage'));
const PetComparePage = lazy(() => import('./pages/PetComparePage'));
const SpeedRankingPage = lazy(() => import('./pages/SpeedRankingPage'));
const TraitRatingPage = lazy
(() => import('./pages/TraitRatingPage'));
// ADR-384：游戏内「羁绊排行」镜像（榜单 / 族系详情+趋势）
const GameRankPage = lazy(() => import('./pages/GameRankPage'));
const GameRankFamilyPage = lazy(() => import('./pages/GameRankFamilyPage'));
const GameRankPlayerPage = lazy(() => import('./pages/GameRankPlayerPage'));
const PartyHubPage = lazy(() => import('./pages/PartyHubPage'));
// ADR-295：精灵盒子（账号级全量收藏浏览；Windows 实时采集 / 云端中转只读）
const PetBoxPage = lazy(() => import('./pages/PetBoxPage'));
const TeamEditPage = lazy(() => import('./pages/TeamEditPage'));
const LineupScanPage = lazy(() => import('./pages/LineupScanPage'));
const PlazaLineupListPage = lazy(() => import('./pages/PlazaLineupListPage'));
const PlazaLineupDetailPage = lazy(() => import('./pages/PlazaLineupDetailPage'));
const DamageCalculatorPage = lazy(() => import('./pages/DamageCalculatorPage'));
const DataHubPage = lazy(() => import('./pages/DataHubPage'));
const PetDataDetailPage = lazy(() => import('./pages/PetDataDetailPage'));
const EvaluationDetailPage = lazy(() => import('./pages/EvaluationDetailPage'));
const TermGlossaryPage = lazy(() => import('./pages/TermGlossaryPage'));
const TermGlossaryDetailPage = lazy(() => import('./pages/TermGlossaryDetailPage'));
const PetBuildListPage = lazy(() => import('./pages/PetBuildListPage'));
const PetBuildEditPage = lazy(() => import('./pages/PetBuildEditPage'));
const PetBuildDetailPage = lazy(() => import('./pages/PetBuildDetailPage'));
const UserProfilePage = lazy(() => import('./pages/UserProfilePage'));
const EditProfilePage = lazy(() => import('./pages/EditProfilePage'));
const FeedbackPage = lazy(() => import('./pages/FeedbackPage'));
const BattleListPage = lazy(() => import('./pages/BattleListPage'));
const BattleDetailPage = lazy(() => import('./pages/BattleDetailPage'));
// ADR-493 P4：对局公开分享只读页（/s/battle/:token；匿名可访问）
const PublicBattleSharePage = lazy(() => import('./pages/PublicBattleSharePage'));
const LeaderboardPage = lazy(() => import('./pages/LeaderboardPage'));
const ProposalPage = lazy(() => import('./pages/ProposalPage'));
const MyDataProposalsPage = lazy(() => import('./pages/MyDataProposalsPage'));
const DataProposalSubmitPage = lazy(() => import('./pages/DataProposalSubmitPage'));
const FollowListPage = lazy(() => import('./pages/FollowListPage'));
const MessageCenterPage = lazy(() => import('./pages/MessageCenterPage'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'));
const TransmissionPage = lazy(() => import('./pages/TransmissionPage'));
const LocalAiBattlePage = lazy(() => import('./pages/LocalAiBattlePage'));
const AiBattleMatchmakingPage = lazy(() => import('./pages/AiBattleMatchmakingPage'));
const DraftBattlePage = lazy(() => import('./pages/DraftBattlePage'));
const DraftLivePage = lazy(() => import('./pages/DraftLivePage'));
const OnlineMatchmakingPage = lazy(() => import('./pages/OnlineMatchmakingPage'));
const OnlineBattlePage = lazy(() => import('./pages/OnlineBattlePage'));
const CustomRoomPage = lazy(() => import('./pages/CustomRoomPage'));
import OnlineChannel from './components/challenge/OnlineChannel';
import ChallengeToast from './components/challenge/ChallengeToast';
import NotificationToast from './components/challenge/NotificationToast';
import BattlePatchChannel from './lib/battlePatch';
// ADR-493 D3：对局总结全局 Host（第一局结束后主动询问 / 自动生成触发）
import BattleSummaryHost from './components/battle/BattleSummaryHost';
// 2026-12-25 隐私政策 v2：已同意但版本落后的用户需看全文重新同意
import PrivacyPolicyReconsentGate from './components/legal/PrivacyPolicyReconsentGate';
// 2026-12-25：对局结束后的轻量反馈抽样（立即邀请 + 后台预生成问题 + 动态频率）
import PostBattleFeedbackHost from './components/battle/PostBattleFeedbackHost';
// 2026-12-30：详情页答题卡（回看记录后可边看回放边答；与 Host 恢复弹窗 pathname 互补）
import PostBattleFeedbackAnswerCard from './components/battle/PostBattleFeedbackAnswerCard';
import TraitQuizDialog from './components/TraitQuizDialog';
// ADR-079：开发进度公告弹窗（悬浮助手开发中公示；管理端公告打「开发进度」标签即弹，可关闭）
import DevProgressPopup from './components/DevProgressPopup';
import WebUpdateBanner from './components/WebUpdateBanner';
const AiBattleReadyPage = lazy(() => import('./pages/AiBattleReadyPage'));
const BattleAssistantPage = lazy(() => import('./pages/BattleAssistantPage'));
const AssistantPermissionsPage = lazy(() => import('./pages/AssistantPermissionsPage'));
const BattleAssistantScanPage = lazy(() => import('./pages/BattleAssistantScanPage'));
const SelfCombatPage = lazy(() => import('./pages/SelfCombatPage'));
const ProfilePage = lazy(() => import('./pages/ProfilePage'));
// ADR-422：洛奕币余额与收支明细（Android 薄壳同样打开此页）。
const CoinsPage = lazy(() => import('./pages/CoinsPage'));
const ArticleZonePage = lazy(() => import('./pages/ArticleZonePage'));
const ArticleDetailPage = lazy(() => import('./pages/ArticleDetailPage'));
const CommentThreadPage = lazy(() => import('./pages/CommentThreadPage'));
const ArticleEditorPage = lazy(() => import('./pages/ArticleEditorPage'));
const PetVersionAdjustmentsPage = lazy(() => import('./pages/PetVersionAdjustmentsPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const AboutPage = lazy(() => import('./pages/AboutPage'));
const CreatorsPage = lazy(() => import('./pages/CreatorsPage'));
const AnnouncementListPage = lazy(() => import('./pages/AnnouncementListPage'));
const CommunityPage = lazy(() => import('./pages/CommunityPage'));
const SupportAuthorPage = lazy(() => import('./pages/SupportAuthorPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const ReplyMentionPage = lazy(() => import('./pages/ReplyMentionPage'));
const LikesReceivedPage = lazy(() => import('./pages/LikesReceivedPage'));
const NewFollowersPage = lazy(() => import('./pages/NewFollowersPage'));
const OfficialMessagesPage = lazy(() => import('./pages/OfficialMessagesPage'));
const ConversationListPage = lazy(() => import('./pages/ConversationListPage'));
const ChatPage = lazy(() => import('./pages/ChatPage'));
const ChatSettingsPage = lazy(() => import('./pages/ChatSettingsPage'));
const MessageSettingsPage = lazy(() => import('./pages/MessageSettingsPage'));
const ContactsPage = lazy(() => import('./pages/ContactsPage'));
const AntiHarassmentPage = lazy(() => import('./pages/AntiHarassmentPage'));
const AiAssistantPage = lazy(() => import('./pages/AiAssistantPage'));
const AiModelProfilesPage = lazy(() => import('./pages/AiModelProfilesPage'));

/** O-6（ADR-047）：路由 chunk 加载占位——复用 shared-ui Skeleton 骨架屏模式（令牌取值），
 *  <Suspense> 包裹 <Routes>，首次导航/深链直达时页面区显示骨架直至 chunk 就绪。
 *
 *  ADR-425 D6（2026-11-28）：补一行「正在加载 · {页名}」。只有骨架时用户无法区分
 *  「点了没反应」与「正在加载」——用户原话「点击工具的具体功能点不进去」。
 *  页名复用既有单点映射 utils/routeTitle.ts（不新建映射表，L1-016）。 */
function RouteChunkFallback() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const titleKey = resolveRouteTitleKey(pathname);
  const target = titleKey ? t(titleKey) : '';
  return (
    <div
      aria-busy="true"
      aria-live="polite"
      style={{
        padding: `${spacing.xxl}px ${spacing.lg}px`,
        maxWidth: 720,
        margin: '0 auto',
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.md,
      }}
    >
      <div style={{ fontSize: 13, color: colors.textSecondary }}>
        {target ? t('route_loading_with_name', { name: target }) : t('route_loading')}
      </div>
      <Skeleton width="40%" height={24} />
      <Skeleton height={14} />
      <Skeleton height={14} />
      <Skeleton width="78%" height={14} />
    </div>
  );
}

// ── 4 个主 Tab（对齐 Flutter _tabs：Showdown/工具/队伍/我的；2026-08-26 配置→队伍）
// Tab 标签文案走 i18n（ADR-010），labelKey 对应 nav_* 翻译条目，随语言切换即时更新 ──
interface TabItem {
  path: string;
  label: string;
  /** 匹配子路径前缀（如 /pets 归入"工具"Tab） */
  match: string[];
}

interface TabDef extends Omit<TabItem, 'label'> {
  labelKey: string;
}

const tabDefs: TabDef[] = [
  { path: '/', labelKey: 'nav_showdown', match: ['/'] },
  { path: '/tools', labelKey: 'nav_tools', match: ['/tools', '/data', '/tools/pet-box', '/terms', '/compare', '/pets', '/skills', '/type-chart', '/calculator', '/speed-ranking', '/game-rank', '/transmission', '/ai-assistant', '/trait-rating'] },
  { path: '/party', labelKey: 'nav_party', match: ['/party', '/teams', '/builds', '/lineups'] },
  { path: '/profile', labelKey: 'nav_profile', match: ['/profile'] },
];

/** 本地化后的 Tab 列表（每次渲染按当前语言取 label） */
function useLocalizedTabs(): TabItem[] {
  const { t } = useTranslation();
  return tabDefs.map((d) => ({ path: d.path, label: t(d.labelKey), match: d.match }));
}

/** 当前激活 Tab hook（顶/底部导航共用） */
function useActiveTab(): TabItem {
  const location = useLocation();
  const tabs = useLocalizedTabs();
  return (
    tabs.find((t) => t.match.some((p) => (p === '/' ? location.pathname === '/' : location.pathname.startsWith(p)))) ??
    tabs[0]
  );
}

/** 4 个 Tab 根路由集合（底部导航唯一显示条件；TabItem.match 含大量子页，不可复用） */
const TAB_ROOT_ROUTES = new Set(tabDefs.map((d) => d.path));

/**
 * ADR-051 AD-7：当前路由是否属「4 个 Tab 根路由」——移动端底部导航的唯一显示条件。
 *
 * 对齐 Android `LoyShowdownApp.kt` 的 `isTabRoute`（**既存基准端契约**，§6.6 跨端同步）：
 * 底栏只在 4 个 tab 根路由显示；push 子页（详情 / 编辑 / 对战 / 聊天 / 登录 / 隐私等）一律不显示。
 * 必须**精确匹配**——`TabItem.match` 为前缀匹配且含 `/data` `/pets` `/terms` 等子页，
 * 若沿用会把底栏带回子页（与 Android 口径分叉）。
 */
function isTabRootRoute(pathname: string): boolean {
  // 容忍尾斜杠（`/tools/` 与 `/tools` 等价；`/` 自身保持）
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return TAB_ROOT_ROUTES.has(normalized);
}

// ── 顶部全局导航（对齐 Flutter Web WebGlobalNav：暖白磨砂 + logo + 4 链接 + 登录后用户入口）──
function TopNav() {
  const { t } = useTranslation();
  const tabs = useLocalizedTabs();
  const activeTab = useActiveTab();

  return (
    <nav
      style={{
        height: 56,
        // 暖白磨砂背景（surface 88% + blur(18) 磨砂风格，对齐 WebGlobalNavLink）。背景用 var(--loy-nav-bg) 变量，深色主题下自动切换为深色磨砂）
        background: 'var(--loy-nav-bg)',
        backdropFilter: 'blur(18px)',
        WebkitBackdropFilter: 'blur(18px)',
        display: 'flex',
        alignItems: 'center',
        padding: `0 ${spacing.xxl}px`,
        boxSizing: 'border-box',
        flexShrink: 0,
        // 底部 1px 暖细线（outlineVariant 对等）
        borderBottom: `1px solid ${colors.border}`,
        position: 'sticky',
        top: 0,
        zIndex: 100,
      }}
    >
      {/* logo：雾蓝圆点 + 品牌名（对齐 WebGlobalNavLink） */}
      <span style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
        <span style={{ width: 12, height: 12, borderRadius: '50%', background: colors.primary, display: 'inline-block' }} />
        <span style={{ color: colors.text, fontSize: 16, fontWeight: 600, letterSpacing: -0.2 }}>{t('app_name')}</span>
      </span>

      {/* 导航链接：active 雾蓝 600 + 8% 主色圆角底；hover 暖灰 */}
      <div style={{ display: 'flex', gap: 4, marginLeft: 36 }}>
        {tabs.map((tab) => {
          const selected = activeTab.path === tab.path;
          return (
            <NavLink
              key={tab.path}
              to={tab.path}
              end={tab.path === '/'}
              style={{
                padding: '8px 16px',
                borderRadius: borderRadius.lg,
                textDecoration: 'none',
                fontSize: 14,
                color: selected ? colors.primary : colors.text,
                fontWeight: selected ? 600 : 400,
                background: selected ? colors.primarySoft : 'transparent',
                transition: 'background 0.15s ease, color 0.15s ease',
              }}
              onMouseEnter={(e) => {
                if (!selected) e.currentTarget.style.background = 'rgba(0,0,0,0.05)'; /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
              }}
              onMouseLeave={(e) => {
                if (!selected) e.currentTarget.style.background = 'transparent';
              }}
            >
              {tab.label}
            </NavLink>
          );
        })}
      </div>

      {/* 右侧操作区：语言切换（仅显示当前 中/EN）→ 主题切换（仅显示当前 日/夜）→ 登录/用户入口 */}
      <div style={{ flex: 1 }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <LangToggleButton />
        <ThemeToggleButton />
        <LoginBadge />
      </div>
    </nav>
  );
}

/** 语言切换按钮：仅显示当前语言（zh-CN 显示「中」，en-US 显示「EN」），点击在两者间切换（对齐设置页 ADR-010 逻辑） */
function LangToggleButton() {
  const { language, setLanguage } = useLanguage();
  const isZh = language === 'zh-CN';
  return (
    <button
      onClick={() => setLanguage(isZh ? 'en-US' : 'zh-CN')}
      title={isZh ? 'English' : '中文'}
      aria-label={isZh ? 'English' : '中文'}
      style={{
        padding: '8px 14px',
        borderRadius: borderRadius.round,
        border: `1px solid ${colors.border}`,
        background: colors.surface,
        color: colors.text,
        fontSize: 13,
        fontWeight: 600,
        cursor: 'pointer',
        userSelect: 'none',
      }}
    >
      {isZh ? '中' : 'EN'}
    </button>
  );
}

/** 主题切换按钮：仅显示当前模式图标（浅色 ☀ / 深色 🌙），点击切换日/夜 */
function ThemeToggleButton() {
  const themeMode = useThemeStore((s) => s.mode);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  const isLight = themeMode === 'light';
  return (
    <button
      onClick={toggleTheme}
      title={isLight ? '切换深色主题' : '切换浅色主题'}
      aria-label={isLight ? '切换深色主题' : '切换浅色主题'}
      style={{
        width: 34,
        height: 34,
        padding: 0,
        borderRadius: borderRadius.round,
        border: `1px solid ${colors.border}`,
        background: colors.surface,
        color: colors.text,
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {isLight ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  );
}

/** 登录态按钮（未登录跳 /login；已登录显示用户名并跳 /profile；未登录文案走 i18n） */
function LoginBadge() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const account = useAuthStore((s) => s.account);
  if (account) {
    return (
      <span
        role="button"
        tabIndex={0}
        onClick={() => navigate('/profile')}
        style={{
          padding: '10px 20px',
          borderRadius: borderRadius.round,
          background: colors.primarySoft,
          color: colors.primary,
          fontSize: 14,
          fontWeight: 600,
          cursor: 'pointer',
          userSelect: 'none',
        }}
      >
        {account.username}
      </span>
    );
  }
  return (
    <span
      role="button"
      tabIndex={0}
      onClick={() => navigate('/login')}
      style={{
        padding: '10px 20px',
        borderRadius: borderRadius.round,
        background: colors.primary,
        color: '#FFFFFF',
        fontSize: 14,
        fontWeight: 500,
        cursor: 'pointer',
        userSelect: 'none',
      }}
    >
      {t('login_button')}
    </span>
  );
}

// ── 移动端底部导航（对齐 Flutter NavigationBar 84vp + 4 Tab 图标+标签；ADR-051 加自动隐藏）──

/**
 * ADR-051 §3.1 跨端几何契约的 CSS 表达式：
 *   总高 = max(bottomNavHeight, bottomNavMinContentHeight + 系统底部安全区)
 * 两值均取自 design-tokens（L1-007，禁止再写字面量 84）；下限项保证三键导航等大安全区场景
 * 下内容区不被压垮（触摸目标可用）。
 */
const NAV_HEIGHT_CSS = `max(${dimensions.bottomNavHeight}px, calc(${dimensions.bottomNavMinContentHeight}px + env(safe-area-inset-bottom)))`;

/** 无障碍：用户声明偏好减少动效时不播放过渡（L3-005；同 themeStore 的 prefers-color-scheme 模块级订阅法） */
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** 底栏显隐过渡（时长 / 缓动取自 design-tokens animation，ADR-051 §3.3；禁止硬编码时长 L1-007）
 *  ADR-274 P0：animation.duration* 已改 CSS 变量（自带 ms 单位，支持动效倍率），此处不再拼 `ms`。 */
function navTransition(prop: 'height' | 'transform'): string {
  return REDUCED_MOTION ? 'none' : `${prop} ${animation.durationNormal} ${animation.easing}`;
}

/**
 * 页面路由转场容器：pathname 变化时补挂一次进场动画（`styles/motion.css` 的 `.is-route-enter`）。
 *
 * 为什么不用 `key={pathname}` 重挂载：换 key 会销毁整棵页面子树，丢失页内滚动位置与组件状态
 * （深链返回、图鉴筛选条件、聊天草稿都会丢）。这里只切 class，DOM 与状态原地保留。
 *
 * 动画本身是纯 opacity（见 motion.css 头注）：<main> 是滚动容器，位移会临时改变 scrollHeight。
 */
function RouteTransition({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (REDUCED_MOTION) return;
    const el = ref.current;
    if (!el) return;
    // 先摘再强读 offsetWidth 触发回流，保证连续切换（含同路径 query 变化）都能重放动画
    el.classList.remove('is-route-enter');
    void el.offsetWidth;
    el.classList.add('is-route-enter');
  }, [pathname]);

  return (
    <div ref={ref} className="route-transition">
      {children}
    </div>
  );
}

/**
 * @param hidden ADR-051：是否已由滚动方向判定收起（仅沉浸模式开启时可能为 true）
 */
function BottomNav({ hidden }: { hidden: boolean }) {
  const activeTab = useActiveTab();
  const tabs = useLocalizedTabs();
  // 图标与 tabDefs 顺序一一对应（首页/队伍=精灵球，工具=扳手，我的=用户）
  const icons: ElementType[] = [
    RocoBallIcon as unknown as ElementType,
    Wrench,
    RocoBallIcon as unknown as ElementType,
    User,
  ];
  const items: Array<{ path: string; label: string; Icon: ElementType }> = tabs.map((tab, i) => ({
    path: tab.path,
    label: tab.label,
    Icon: icons[i],
  }));
  return (
    <nav
      // 右下角浮层锚点：仅在底栏实际占位时参与 BackToTopFab 垂直堆叠避让——隐藏态高度为 0
      // 且摘除本标记，避免浮球为一条不在位的底栏让位（ADR-051 AD-8）
      data-floating-anchor={hidden ? undefined : true}
        style={{
          // ADR-051 §3.1 跨端几何契约：总高 = max(bottomNavHeight, bottomNavMinContentHeight + 安全区)
          // 定位使 zIndex 生效（背景立绘层引入后，底栏不透明必须盖在其上）
          position: 'relative',
          height: hidden ? 0 : NAV_HEIGHT_CSS,
          overflow: 'hidden',
          flexShrink: 0,
          zIndex: 100,
          transition: navTransition('height'),
        }}
    >
      {/* 内层保持固定总高并整体下移：与高度收敛叠加 = 滑出 + 收起
          （对齐 Android slideOutVertically + shrinkVertically，ADR-051 §3.3） */}
      <div
        style={{
          height: NAV_HEIGHT_CSS,
          background: colors.surface,
          borderTop: `1px solid ${colors.border}`,
          display: 'flex',
          paddingBottom: 'env(safe-area-inset-bottom)',
          boxSizing: 'border-box',
          transform: hidden ? 'translateY(100%)' : 'translateY(0)',
          transition: navTransition('transform'),
        }}
      >
        {items.map((item) => {
          const selected = activeTab.path === item.path;
          return (
            <NavLink
              key={item.path}
              to={item.path}
              end={item.path === '/'}
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                textDecoration: 'none',
                color: selected ? colors.primary : colors.textSecondary,
              }}
            >
              <item.Icon
                size={22}
                strokeWidth={selected ? 2 : 1.5}
                style={{ opacity: selected ? 1 : 0.7 }}
              />
              <span style={{ fontSize: 11, fontWeight: selected ? 600 : 400 }}>{item.label}</span>
            </NavLink>
          );
        })}
      </div>
    </nav>
  );
}

// ── 主布局（≥840px 顶部导航，<840px 底部导航，对齐 Flutter MainShell 断点）──
function AppLayout({ children }: { children: ReactNode }) {
  const { isDesktop } = useResponsive();
  const themeMode = useThemeStore((s) => s.mode);
  const location = useLocation();
  const immersiveBottomNav = useUiPreferencesStore((s) => s.immersiveBottomNav);
  const bottomNavHidden = useUiPreferencesStore((s) => s.bottomNavHidden);

  // ADR-051 AD-7：底栏显示条件 = 非桌面端 且 当前路由属 4 个 tab 根路由
  //（对齐 Android LoyShowdownApp 的 isTabRoute——补齐既存跨端契约缺口，非新增行为）
  const showBottomNav = !isDesktop && isTabRootRoute(location.pathname);
  // 沉浸模式：仅在底栏本应可见时才可能被滚动方向收起（ADR-051 AD-3 / AD-5）
  useAutoHideBottomNav(showBottomNav && immersiveBottomNav);
  const bottomNavCollapsed = showBottomNav && immersiveBottomNav && bottomNavHidden;

  /** 外壳滚动容器（= 内容区 `<main>`）：路由切换回顶的唯一落点。 */
  const contentRef = useRef<HTMLElement>(null);

  /**
   * 路由切换回顶（ADR-387，2026-11-22 用户拍板：切 tab 一律回顶）。
   *
   * 根因背景：`<main>` 是跨路由常驻的滚动容器，此前没有任何一处重置 scrollTop，
   * 于是「在工具页滚到中段 → 点首页」会带着旧偏移渲染新页面（实测 /tools 滚到 321
   * 后切首页，pathname 已变但 `main.scrollTop` 仍是 321）。新页面配合 lazy 分块
   * 的骨架屏时视口里就是空白/半张页，用户观感是「点了 tab 没反应 / 像卡死」。
   *
   * 为什么用 `useLayoutEffect`：在浏览器绘制前归零，避免旧偏移的新页面先闪一帧。
   * 为什么只在 shell 做（不逐页写）：外壳是滚动容器与导航的共同祖先，单点收敛
   * （L1-016）；页面的「返回原位」类恢复（如工具页搜索返回 ADR-382 的快照还原）
   * 走自己的 rAF 在本次归零之后重放，不会被覆盖。
   * 只认 pathname：同路径 query 变化（?q= 等）属于页面内状态，不归零。
   */
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (el) el.scrollTop = 0;
  }, [location.pathname]);

  // 应用主题（data-theme CSS 变量全局切换，含切换前首帧）
  // 伤害公式 WASM 预热（审计 P1：此前仅伤害计算器页 initWasm ⇒
  // 其余经 wasm/damageCore 桥的消费方一直在跑 TS 拷贝兜底；失败降级为有声告警）。
  // ADR-215 D1：不再挂载即拉 —— 改为 load + 6s + 空闲才预热，连接拮据时跳过
  // （需要引擎真值的页面各自按需 initWasm，不依赖本预热）。
  useEffect(() => scheduleWasmWarmup(), []);

  useEffect(() => {
    document.documentElement.dataset.theme = themeMode;
  }, [themeMode]);

  return (
    <div
      style={
        {
          display: 'flex',
          flexDirection: 'column',
          height: '100dvh',
          width: '100vw',
          // 场景色从 <main> 上移到壳层（背景立绘层的底色垫在全视口下，含导航后侧）；
          // 定位上下文：GlobalBackdrop 绝对定位铺满本壳层，overflow 裁掉出血部分。
          position: 'relative',
          overflow: 'hidden',
          background: colors.background,
          // 底部 chrome 实际占位高度：底栏可见时为令牌总高，其余（桌面端 / 路由门控未命中 /
          // 沉浸模式已收起）为 0px。供页内 `position: fixed` 的右下角浮层避让底部 Tab。
          // 固定定位的 bottom 相对「视口」而非 <main>，不会随 <main>（flex:1，被底栏顶起）
          // 一起上移，故页内 FAB 需引用本变量把自身抬到底栏之上。
          // 口径钉死为「实际占位」而非「底栏名义高度」——否则沉浸模式收起后页内浮层会在底部留下
          // 一条 84px 空档，且 `--loy-content-height` 会算错（ADR-051 §3.1）。
          // 契约：右下角浮层锚点标记见 BackToTopFab 避让说明（data-floating-anchor）。
          '--loy-bottom-inset': `${showBottomNav && !bottomNavCollapsed ? dimensions.bottomNavHeight : 0}px`,
          '--loy-top-inset': isDesktop ? `${dimensions.globalNavHeight}px` : '0px',
          // 可用内容高度 = <main> 实际拿到的高度（视口 − 顶部导航 − 底部导航）。
          // 需要「占满整屏」的页面（聊天式布局：中部滚动区 + 底部输入区垫底）以
          // `height: var(--loy-content-height, 100%)` 消费；页面**不得**自行计算导航高度
          // （壳层几何口径单点收敛，L1-016）。
          '--loy-content-height':
            'calc(100dvh - var(--loy-top-inset) - var(--loy-bottom-inset))',
        } as CSSProperties
      }
    >
      {/* 背景立绘层：壳层内首个子元素，绝对定位垫底（main / TopNav / BottomNav 均为
          定位元素且 DOM 序靠后，天然盖在其上；层序口径见各元素 position 标注） */}
      <GlobalBackdrop variant="default" />
      {isDesktop && <TopNav />}
      <main ref={contentRef} style={{ flex: 1, background: 'transparent', position: 'relative', overflowY: 'auto', overflowX: 'hidden' }}>
        {/* 自适应外壳：宽屏正文居中限宽 1120（对齐 Flutter ResponsiveScaffold），窄屏铺满 */}
        <RouteTransition>
        <ResponsiveLayout>
          {/* 面包屑（2026-10-28 用户口径：只做桌面/宽屏，移动端不做——不占首屏高度）。
              放在内容列内、随页面滚动：不与页面自身的 sticky 头部抢层级。 */}
          {isDesktop && (
            <div style={{ padding: `4px ${spacing.xl}px 0` }}>
              <AppBreadcrumb />
            </div>
          )}
          {children}</ResponsiveLayout>
        </RouteTransition>
        {/* 回到顶部：全局挂载，向上找最近可滚动祖先（即本 <main>）——
            自动覆盖所有「外壳滚动」长页面；自带内层 overflow 滚动容器的页面
            （根 height: var(--loy-content-height, 100%) + 内层 flex:1 overflow auto）其 <main> 不滚动，
            本全局实例自动隐藏，由各页自挂实例接管（互斥、不重复）。对齐 Flutter FAB 一屏高度阈值。 */}
        <BackToTopFab />
      </main>
      {showBottomNav && <BottomNav hidden={immersiveBottomNav && bottomNavHidden} />}
    </div>
  );
}

// 会话AM：未绑定邮箱提醒每会话只弹一次（模块级标记，StrictMode 双挂载也不重复；对齐 Flutter _emailVerificationReminderShown）
let amEmailReminderShown = false;

// ── 会话AZ：标签页标题横切（路由 → *_title i18n 键映射）
// 2026-09-14：APP_BASE_TITLE / ROUTE_TITLE_EXACT / ROUTE_TITLE_PREFIX / resolveRouteTitleKey
// 已整体搬迁至 ./utils/routeTitle.ts（本文件顶部已 import），以便传动模拟页同源解析 ?from= 来源页标题。
// 此处不再保留原定义，避免重复定义。

export default function App() {
  // ADR-425 D2：种子数据预热不再是「挂载 300ms 无条件 preloadAll」（旧实现注释写
  // pets.json ≈3.6MB，实际已 6.8MB，且与 SW install 预缓存叠加成十几秒的带宽洪峰）。
  // 现改为 load + 8s + 主线程空闲 + 连接感知；工具页各自的按需加载路径完全不变
  //（seedDataSource 有 in-flight 去重，预热与页面并发只会发一次请求）。
  useEffect(() => scheduleSeedWarmup(), []);

  // 会话恢复：有 token 且尚未加载账号时拉取 /auth/me（对齐 Flutter 启动恢复）
  const { t } = useTranslation();
  const { toast } = useToast();
  useEffect(() => {
    const account = useAuthStore.getState().account;
    if (!getAccessToken() || account) return;
    authApi
      .fetchMe()
      .then((a) => {
        useAuthStore.getState().setAccount(a);
        // ADR-406 根治批：会话恢复同样要把登录态回写原生 AuthRepository
        //（setSession 只在新登录时触发，冷启动恢复走本分支）——否则原生
        // BetaAccessGate 仍 fail-closed，悬浮球/采集的账号门禁失效。
        authSync({
          accessToken: getAccessToken() ?? undefined,
          refreshToken: getRefreshToken() ?? undefined,
          session: JSON.stringify({ account: a, player: null }),
        });
        // 每日登录领币（对齐 Flutter 冷启动会话恢复即 claim）：仅 awarded 弹提示，已领/失败静默
        void claimDailyLoginCoins().then((awarded) => {
          if (awarded) toast(t('win_daily_coins_toast', { amount: awarded.amount }), 'success');
        });
        // ADR-027：会话恢复后刷新隐私同意状态并消费积压上传队列（先拉同意再消费，避免竞态）
        void usePrivacyConsentStore
          .getState()
          .fetchConsent()
          .then(() => processUploadQueue())
          .catch(() => {});
        // ADR-296：会话恢复后补传未同步的全模式对局记录（无同意闸，独立于 ADR-027 队列）
        void flushClientRecordSync();
      })
      .catch((e: unknown) => {
        // 恢复失败分流：仅服务端明确拒绝（有 response 且 401/403）才清会话，网络层错误保留 token 静默（对齐 desktop LoginBadge）
        if (isAxiosError(e) && e.response && (e.response.status === 401 || e.response.status === 403)) {
          useAuthStore.getState().clearSession();
        }
      });
  }, []);

  // ADR-296：全模式对局记录补传（启动补一次 + 联网事件补传；未登录/无队列零开销）
  // 首次启动额外做一次本机历史回填（升级前的局从未同步过；按浏览器存档只做一次）。
  useEffect(() => {
    startClientRecordSync();
    backfillClientRecords(loadBattleRecords());
  }, []);

  // ── 会话AG 以下三个为独立 effect（勿并入上方会话恢复区，AC daily-login hunks 在内） ──

  // 消息未读 30s 轮询（对齐 Flutter main.dart:524-536；后台暂停/前台立即刷，回填 messageStore 角标）
  useUnreadPoll();
  // 登录态必须在渲染期读取（hook 只能在这里调用）：effect 回调在 commit 阶段执行，
  // 那时没有 dispatcher，任何 useXxxStore(selector) 都会抛 React #321 并卸载整棵树。
  const authAccount = useAuthStore((s) => s.account);
  // ADR-186：队伍跨端自动同步——启动拉取合并 + 聚焦（60s 节流）再拉；无任何按钮。
  useEffect(() => {
    if (!authAccount) return;
    void syncTeamsNow('boot');
    void syncPetBuildsNow().catch(() => undefined);
  }, [authAccount]);

  // UI 偏好云同步（2026-10-25 公式 v2 · 批3.5）：登录后拉取计算器档位等偏好并
  // LWW 合并（远端较新应用远端；本地较新推送本地；未登录/离线静默跳过）。
  useEffect(() => {
    if (!authAccount) return;
    void syncDamageCalcModeOnBoot();
    // ADR-568：对局总结自动生成 / 赛后补全 AI 建议 两开关账号级 LWW 对齐（换端一致）
    void syncBattleSettingsOnBoot();
    // 2026-11-21：编辑提示「不再提示」账号级标记（勾选才落；换设备后回来）。
    void syncUiHintsOnBoot();
    // ADR-386：工具页自定义顺序账号级同步（只比 tools_hub_order 自己的按键时间戳）
    void useToolsHubOrderStore.getState().syncOnBoot();
    // 2026-11-24：成员卡片组「展开/收起全部配置」账号级偏好（编辑页 ↔ 阵容广场互通）
    void syncSlotCardsExpandedOnBoot();
    // ADR-435：玩家榜精灵小头像显示账号级偏好（关 = 原本 UI）
    void syncGameRankSpiritsShownOnBoot();
    // 2026-11-26：每日特性快评「不再弹出」账号级开关（关掉 = 连 today 都不拉）
    void syncDailyQuizOptOutOnBoot();
  }, [authAccount]);


  // 前台恢复刷新账号（对齐 Flutter main.dart:595-617 resumed → 60s 节流 refreshAccountInfo，
  // 修 isTester/头像/昵称等管理端变更需重启才生效的问题；失败保留旧账号不登出）
  useEffect(() => {
    let lastRefreshAt = 0;
    const refreshAccount = () => {
      if (!getAccessToken()) return;
      const now = Date.now();
      if (now - lastRefreshAt < 60_000) return; // 60s 节流（桌面/移动窗口聚焦频繁，对齐参考端）
      lastRefreshAt = now;
      authApi
        .fetchMe()
        .then((a) => useAuthStore.getState().setAccount(a))
        .catch(() => undefined); // 拉取失败不修改本地会话（对齐 refreshAccountInfo best-effort）
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refreshAccount();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', refreshAccount);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', refreshAccount);
    };
  }, []);

  // 会话过期 toast：client.ts 401 刷新彻底失败 → 广播事件（已清登录态），此处提示引导重登
  useEffect(() => {
    const onSessionExpired = () => {
      toast(t('web_session_expired_toast'), 'error');
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
  }, [t, toast]);

  // ── 会话AM：启动后一次性提示区（独立 effect，勿并入上方恢复区；对齐 Flutter main.dart 4.5/4.6）──
  // ① 测试权限一次性提示：isTester 且该账号未提示过（localStorage per-account 持久化，对齐 tester_popup_shown_<id>）
  // ② 未绑定邮箱一次性提醒：登录态 email 为空 → toast 引导去 /settings（服务端无弹窗契约，参考端 AlertDialog 收敛为 toast）
  const amAccount = useAuthStore((s) => s.account);
  const amIsTester = useAuthStore((s) => s.isTester);
  useEffect(() => {
    if (!amAccount) return;
    if (amIsTester) {
      const key = `tester_popup_shown_${amAccount.id}`;
      let shown = true;
      try {
        shown = localStorage.getItem(key) === '1';
        if (!shown) localStorage.setItem(key, '1');
      } catch {
        // 存储不可用：本次仍提示，不做持久化
      }
      if (!shown) toast(t('web_tester_permission_toast'), 'success');
    }
    if (!amAccount.email && !amEmailReminderShown) {
      amEmailReminderShown = true;
      toast(t('web_email_bind_reminder_toast'), 'warning');
    }
  }, [amAccount, amIsTester, t, toast]);

  // ── 会话AZ：标签页标题随路由/语言切换（独立 effect，勿并入上方各区）──
  const location = useLocation();
  // 文章详情：公告弹窗不弹 + 标题由页面按文章名写入（ADR-191 修订；见 utils/articleRoute.ts）
  const articleDetailRoute = isArticleDetailPath(location.pathname);
  useEffect(() => {
    const key = resolveRouteTitleKey(location.pathname);
    if (!articleDetailRoute) {
      document.title = key ? `${t(key)} · Loy Showdown` : APP_BASE_TITLE;
    }
    // ADR-048 W-2：页面浏览埋点复用同一归一化键（routeTitle 已是「路径→语义键」单点映射，
    // page_key 无需另建映射表；表未覆盖的路由由 resolvePageKey 回落首段，防静默漏页）。
    trackPageView(resolvePageKey(key, location.pathname));
  }, [location.pathname, t, articleDetailRoute]);

  return (
    <AppLayout>
      {/* M3/C6：常驻在线通道（挑战/广告 + 通知/聊天推送）+ 挑战浮层 + 通知 toast（登录态下生效） */}
      <OnlineChannel />
      <ChallengeToast />
      <NotificationToast />
      {/* 5B-5：应对技能/映射补丁通知通道（/ws/notifications + 启动清单拉取，登录态下生效） */}
      <BattlePatchChannel />
      {/* ADR-493 D3：对局总结全局 Host（第一局结束后主动询问 + 自动生成触发；不阻断对局结算） */}
      <BattleSummaryHost />
      <PrivacyPolicyReconsentGate />
      <PostBattleFeedbackHost />
      <PostBattleFeedbackAnswerCard />
      {/* ADR-075：每日特性快评弹窗（登录态自管拉取，当日未答才弹；内部会话级幂等） */}
      <TraitQuizDialog />
      {/* ADR-079：开发进度公告弹窗（公开端自管拉取，命中「开发进度」标签且未关闭过才弹）。
          文章详情页不弹：全屏遮罩会盖住正文，且浏览器型 AI 每次新会话无 dismiss 记录、
          必弹会直接阻断阅读（ADR-191 修订）。 */}
      {!articleDetailRoute && <DevProgressPopup />}
      {/* 新版本可用轻提示（探针不再自动刷新，2026-10-14） */}
      <WebUpdateBanner />
      {/* 8C-2（W47）：路由级错误边界——任何单页渲染崩溃降级为「重载」卡，壳层/导航存活，不再白全站 */}
      <ErrorBoundary title={t('route_error_boundary_title')} actionLabel={t('route_error_boundary_reload')}>
      {/* O-6（ADR-047）：Suspense 兜住全部 lazy 路由 chunk 的加载期（骨架屏）；chunk 加载失败
          （弱网/发版后旧 chunk 失效）由外层 ErrorBoundary 降级为「重载」卡，壳层存活 */}
      <Suspense fallback={<RouteChunkFallback />}>
      <Routes>
        {/* 登录/注册（独立于 4 Tab） */}
        <Route path="/login" element={<LoginPage />} />
        {/* ADR-027：隐私政策文档页（同消息已撤回动作随文档） */}
        <Route path="/privacy" element={<PrivacyPolicyPage />} />
        {/* 2026-11-29 客户端下载（beta 全面放开，原 /beta 申请页作废） */}
        <Route path="/download" element={<DownloadPage />} />
        <Route path="/beta" element={<Navigate to="/download" replace />} />
        {/* migration035：用户协议文档页（合同性质，纯文档查看） */}
        <Route path="/user-agreement" element={<UserAgreementPage />} />
        {/* A7：反馈页（设置页「反馈」入口，登录后可用） */}
        <Route path="/feedback" element={<FeedbackPage />} />
        {/* 4 个主 Tab */}
        <Route path="/" element={<HomePage />} />
        {/* 统一搜索结果页（首页单一搜索「查看全部结果」落点，2026-11-22 IA 重排） */}
        <Route path="/search" element={<SearchResultsPage />} />
        <Route path="/tools" element={<ToolsHubPage />} />
        {/* ADR-295：精灵盒子（本机实时 / 云端中转） */}
        <Route path="/tools/pet-box" element={<PetBoxPage />} />
        <Route path="/data" element={<DataHubPage />} />
        {/* D1：精灵数据详情（DataHub 精灵 chip/表格行点击进入） */}
        <Route path="/data/pets/:petName" element={<PetDataDetailPage />} />
        {/* D2：精灵综合评价详情（EvaluationRankingView 排行行点击进入） */}
        <Route path="/data/evaluation/:petName" element={<EvaluationDetailPage />} />
        <Route path="/party" element={<PartyHubPage />} />
        <Route path="/profile" element={<ProfilePage />} />
        {/* ADR-422：我的 → 洛奕币副标题进入；Android 薄壳同一路径。 */}
        <Route path="/coins" element={<CoinsPage />} />
        {/* 工具 Tab 子页（由 ToolsHub 入口进入，也可直达） */}
        <Route path="/pets" element={<PetListPage />} />
        <Route path="/pets/:petId" element={<PetDetailPage />} />
        <Route path="/skills" element={<SkillListPage />} />
        <Route path="/skills/:skillId" element={<SkillDetailPage />} />
        {/* ADR-463 S3：图鉴完整评论页（引用卡「查看全部」落点） */}
        <Route path="/dex-comments/:targetType/:targetId" element={<DexCommentsPage />} />
        <Route path="/type-chart" element={<TypeChartPage />} />
        <Route path="/compare/select" element={<PetCompareSelectPage />} />
        <Route path="/compare" element={<PetComparePage />} />
        <Route path="/calculator" element={<DamageCalculatorPage />} />
        <Route path="/speed-ranking" element={<SpeedRankingPage />} />
        {/* ADR-384：游戏内「羁绊排行」镜像（综合热度榜 / 族系 Top100 / 跨期趋势） */}
        <Route path="/game-rank" element={<GameRankPage />} />
        <Route path="/game-rank/family/:familyId" element={<GameRankFamilyPage />} />
        <Route path="/game-rank/player/:infoId" element={<GameRankPlayerPage />} />
          {/* 特性评级图鉴（2026-10-14 改版独立板块：速度线式档区表 + 评价解锁制） */}
          <Route path="/trait-rating" element={<TraitRatingPage />} />
        <Route path="/version-adjustments" element={<PetVersionAdjustmentsPage />} />
        <Route path="/terms" element={<TermGlossaryPage />} />
        <Route path="/terms/:termId" element={<TermGlossaryDetailPage />} />
        <Route path="/teams" element={<PartyHubPage />} />
        <Route path="/teams/new" element={<TeamEditPage />} />
        <Route path="/teams/scan" element={<LineupScanPage />} />
        <Route path="/teams/:teamId" element={<TeamEditPage />} />
        {/* 阵容广场列表（首页「搜索队伍」跳转目标，对齐 Flutter PlazaLineupListPage initialQuery） */}
        <Route path="/lineups" element={<PlazaLineupListPage />} />
        {/* 阵容广场详情（对齐 Flutter PlazaLineupDetailPage） */}
        <Route path="/lineups/:lineupId" element={<PlazaLineupDetailPage />} />
        {/* 阵容评论楼中楼（W-M 会话 M：Flutter 版阵容/文章共用一线程页，Web 扩阵容侧路由同页复用） */}
        <Route path="/lineups/:lineupId/comments/:commentId" element={<CommentThreadPage />} />
        {/* 精灵配置系列 */}
        <Route path="/builds" element={<PetBuildListPage />} />
        <Route path="/builds/edit" element={<PetBuildEditPage />} />
        <Route path="/builds/:buildId" element={<PetBuildDetailPage />} />
        {/* 文章专区（对齐 Flutter ArticleZonePage + ArticleDetailPage + 编辑） */}
        <Route path="/articles" element={<ArticleZonePage />} />
        <Route path="/articles/editor" element={<ArticleEditorPage />} />
        {/* 2026-09-04：编辑路由（仅作者，编辑器内回填 + PUT） */}
        <Route path="/articles/:articleId/edit" element={<ArticleEditorPage />} />
        <Route path="/articles/:articleId/comments/:commentId" element={<CommentThreadPage />} />
        <Route path="/articles/:articleId" element={<ArticleDetailPage />} />
        {/* 账号/用户系列 */}
        <Route path="/u/:userId" element={<UserProfilePage />} />
        <Route path="/profile/edit" element={<EditProfilePage />} />
        <Route path="/follow/:userId" element={<FollowListPage />} />
        <Route path="/messages" element={<MessageCenterPage />} />
        {/* 消息系统系列（对齐 Flutter message/ 11 页，2026-08-23 对齐） */}
        <Route path="/messages/reply-mention" element={<ReplyMentionPage />} />
        <Route path="/messages/likes" element={<LikesReceivedPage />} />
        <Route path="/messages/new-followers" element={<NewFollowersPage />} />
        <Route path="/messages/official" element={<OfficialMessagesPage />} />
        <Route path="/messages/conversations" element={<ConversationListPage />} />
        {/* BS-P1：无 cid 的 /messages/chat 深链（?peer= 新会话，未登录发起私信与 ContactsPage 入口共用；ChatPage 内部按 ?peer 匹配/建会话） */}
        <Route path="/messages/chat" element={<ChatPage />} />
        <Route path="/messages/chat/:conversationId" element={<ChatPage />} />
        <Route path="/messages/chat-settings/:conversationId" element={<ChatSettingsPage />} />
        <Route path="/messages/settings" element={<MessageSettingsPage />} />
        <Route path="/messages/contacts" element={<ContactsPage />} />
        <Route path="/messages/anti-harassment" element={<AntiHarassmentPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        {/* 工具 Hub 子标签 */}
        <Route path="/transmission" element={<TransmissionPage />} />
        <Route path="/battles" element={<BattleListPage />} />
        <Route path="/battles/:battleId" element={<BattleDetailPage />} />
        {/* ADR-493 P4：对局公开分享页（二维码扫码落点；匿名只读） */}
        <Route path="/s/battle/:token" element={<PublicBattleSharePage />} />
        <Route path="/leaderboard" element={<LeaderboardPage />} />
        <Route path="/proposals" element={<ProposalPage />} />
        {/* 数据修正提案工作流（P1-2：我的提案列表 / 提交页） */}
        <Route path="/data-proposals" element={<MyDataProposalsPage />} />
        <Route path="/data-proposals/submit" element={<DataProposalSubmitPage />} />
        {/* AI 对战链路（battle-core WASM 引擎建议：执行该回合操作） */}
        <Route path="/ai-battle" element={<AiBattleMatchmakingPage />} />
        <Route path="/draft" element={<DraftBattlePage />} />
        {/* 3v3 选秀真人局征召（2026-10-15；分轮同步盲选+双盲配装，完成后移交 /online-battle） */}
        <Route path="/draft-live" element={<DraftLivePage />} />
        <Route path="/ai-battle/ready" element={<AiBattleReadyPage />} />
        <Route path="/ai-battle/battle" element={<LocalAiBattlePage />} />
        {/* M2c 在线对战链路（服务端权威结算，双方实时同步） */}
        <Route path="/online-match" element={<OnlineMatchmakingPage />} />
        <Route path="/online-battle" element={<OnlineBattlePage />} />
        {/* M2b 自建房间（房间码邀请 + 复用 /online-battle 对局链路） */}
        <Route path="/custom-room" element={<CustomRoomPage />} />
        {/* 战斗助手 + 左右互搏 */}
        <Route path="/assistant" element={<BattleAssistantPage />} />
        <Route path="/assistant/permissions" element={<AssistantPermissionsPage />} />
        <Route path="/assistant/scan" element={<BattleAssistantScanPage />} />
        <Route path="/self-combat" element={<SelfCombatPage />} />
        {/* 通用 AI 助手（BYOK：用户自带 Key，服务端透明转发不落库） */}
        <Route path="/ai-assistant" element={<AiAssistantPage />} />
        {/* 模型管理页（E-23/E-24 双入口共用：会话模型弹层底部按钮 + 设置页入口） */}
        <Route path="/ai-assistant/models" element={<AiModelProfilesPage />} />
        <Route path="/support-author" element={<SupportAuthorPage />} />
        {/* 社群加群渠道页（2026-10-25 社群入口批）：「我的」页直达行 + 关于页次级入口 */}
        <Route path="/community" element={<CommunityPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/about" element={<AboutPage />} />
        {/* ADR-563：开发者与创作者门户（公开可浏览；申请表单需登录）。 */}
        <Route path="/creators" element={<CreatorsPage />} />
        <Route path="/announcements" element={<AnnouncementListPage />} />
        {/* BK③：404 通配兜底——未知 URL 不再渲染空白内容区（壳层导航仍在） */}
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      </Suspense>
      </ErrorBoundary>
      {/* BS-P3：每日首启启动页覆盖层（对齐 Flutter splash_page.dart，1.5s 后淡出卸载） */}
      <SplashOverlay />
    </AppLayout>
  );
}
