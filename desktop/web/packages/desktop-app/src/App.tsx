/**
 * 桌面端壳层（对齐 Web App.tsx 的 4 Tab 结构，改为桌面侧边栏布局）
 *
 * 结构（对齐 Flutter Web MainShell 语义）：
 * - 左侧 240px 侧边栏：品牌 + 4 个导航项（首页/工具/队伍/设置）
 * - 顶部 56px 标题栏：当前模块名 + 主题切换
 * - 内容区：ResponsiveScaffold 限宽 1120 居中（对齐 Web 正文区）
 *
 * 页面复用策略（ADR-005 §3.1）：
 * - 纯数据页直接复用 web-app 源码（@web/pages/*）
 * - 计算/持久化页（伤害计算/队伍编辑/设置/首页）为桌面定制
 *
 * 主题：经 useThemeStore（@web/stores/themeStore）全局切换 data-theme（与 Web 同源）
 * 2026-09-18 令牌收敛（试点）：去除 fontFamily 硬编码；主题切换由「☀️/🌙 文字胶囊」
 * 改为 lucide 图标按钮（对齐 web-app App.tsx ThemeToggleButton）；壳层高度/间距/圆角/
 * 过渡时长改取 dimensions / borderRadius / animation 令牌（此前为字面量）。
 * ✅ 符合 L1-001~003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens，无硬编码色值）
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import type { ComponentType, CSSProperties } from 'react';
import { Routes, Route, NavLink, Navigate, useLocation, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Sun, Moon } from 'lucide-react';
// O-6（ADR-047）：Skeleton 供路由级 lazy 分割的加载占位（RouteChunkFallback）
import { colors, spacing, borderRadius, animation, dimensions, ResponsiveLayout, ErrorBoundary, Skeleton } from '@loyshowdown/shared-ui';
import { useThemeStore } from '@web/stores/themeStore';
import { useToolsHubOrderStore } from '@web/stores/toolsHubOrderStore';
import { useLanguage } from '@web/i18n/useLanguage';
import { startVerifyProbeUploader } from './lib/verifyProbeUploader';
import { runSilentRoundMigration } from '@web/service/battleRecordRoundMigration';
import { loadBattleRecords, saveBattleRecord } from '@web/data/battleRecordStore';
import { getReplayForBattle, saveReplay } from '@web/data/replayStore';
// 全站面包屑（2026-10-28）：与 Web 共用同一组件与路由层级表（@web 别名直连）。
import { AppBreadcrumb } from '@web/components/AppBreadcrumb';
// 数据包热更（ADR-256 P3 · B 方案「已就绪待重启」）
import { checkDataPack, pendingDataPack, restartForDataPack } from './lib/dataPackUpdate';

// 工具 Tab 子页（复用 web-app 源码）
// ── O-6（ADR-047）：路由级代码分割 ──
// 全部路由页由 eager import 改为 React.lazy（默认导出签名零改动，AD-2 行为不变）；
// 首次导航/深链直达时按需加载 chunk，加载期由 <Suspense> 骨架屏占位（RouteChunkFallback）。
// 壳层常驻组件（OnlineChannel / ChallengeToast / NotificationToast / BattlePatchChannel /
// LoginBadge / BackToTopFab）与数据层（stores / hooks / seedDataSource）保持 eager。
const ToolsHubPage = lazy(() => import('@web/pages/ToolsHubPage'));
// ADR-295：精灵盒子（web-app 页面，桌面壳挂同一路由）
const PetBoxPage = lazy(() => import('@web/pages/PetBoxPage'));
const PetListPage = lazy(() => import('@web/pages/PetListPage'));
const PetDetailPage = lazy(() => import('@web/pages/PetDetailPage'));
const SkillListPage = lazy(() => import('@web/pages/SkillListPage'));
const SkillDetailPage = lazy(() => import('@web/pages/SkillDetailPage'));
// ADR-463 S3：图鉴完整评论页（引用卡落点；Web/Windows 同源同一实现）
const DexCommentsPage = lazy(() => import('@web/pages/DexCommentsPage'));
// 特性评级图鉴页（ADR-130 指定评价入口的宿主页；此前 ToolsHub 卡片在桌面是死链）
const TraitRatingPage = lazy(() => import('@web/pages/TraitRatingPage'));
const TypeChartPage = lazy(() => import('@web/pages/TypeChartPage'));
const TermGlossaryPage = lazy(() => import('@web/pages/TermGlossaryPage'));
const TermGlossaryDetailPage = lazy(() => import('@web/pages/TermGlossaryDetailPage'));
const DataHubPage = lazy(() => import('@web/pages/DataHubPage'));
// 队伍 Tab（桌面定制：仅队伍，builds/plaza 服务端耦合延后；原 ConfigHub，2026-08-26 重命名）
const PartyHubPage = lazy(() => import('./pages/PartyHubPage'));
const TeamEditPage = lazy(() => import('@web/pages/TeamEditPage'));
// 工具（伤害计算器；复用 web 版，经 wasm/damageCore 双兜底降级 TS 计算）
const DamageCalculatorPage = lazy(() => import('@web/pages/DamageCalculatorPage'));
// 第零批挂载（2026-09-07，对齐检查表 P1-W1~W5；path 与 web-app App.tsx 同名页逐一核对：
// 对比页为 /compare、/compare/select，版本调整为 /version-adjustments，提案域为 /data-proposals*）
const SpeedRankingPage = lazy(() => import('@web/pages/SpeedRankingPage'));
const PetComparePage = lazy(() => import('@web/pages/PetComparePage'));
const PetCompareSelectPage = lazy(() => import('@web/pages/PetCompareSelectPage'));
const PetVersionAdjustmentsPage = lazy(() => import('@web/pages/PetVersionAdjustmentsPage'));
const AboutPage = lazy(() => import('@web/pages/AboutPage'));
const AnnouncementListPage = lazy(() => import('@web/pages/AnnouncementListPage'));
const FeedbackPage = lazy(() => import('@web/pages/FeedbackPage'));
const DataProposalSubmitPage = lazy(() => import('@web/pages/DataProposalSubmitPage'));
const MyDataProposalsPage = lazy(() => import('@web/pages/MyDataProposalsPage'));
// W1 纯本地挂载批（2026-09-08，分派批A A1~A8；纯本地性 imports 核查见分派表 〇² 节）
const SelfCombatPage = lazy(() => import('@web/pages/SelfCombatPage'));
const AiBattleReadyPage = lazy(() => import('@web/pages/AiBattleReadyPage'));
const LocalAiBattlePage = lazy(() => import('@web/pages/LocalAiBattlePage'));
const BattleListPage = lazy(() => import('@web/pages/BattleListPage'));
const BattleDetailPage = lazy(() => import('@web/pages/BattleDetailPage'));
// ADR-493 P4：对局公开分享只读页（/s/battle/:token；与 Web 同源页面）
const PublicBattleSharePage = lazy(() => import('@web/pages/PublicBattleSharePage'));
const TransmissionPage = lazy(() => import('@web/pages/TransmissionPage'));
const LineupScanPage = lazy(() => import('@web/pages/LineupScanPage'));
const PetDataDetailPage = lazy(() => import('@web/pages/PetDataDetailPage'));
const EvaluationDetailPage = lazy(() => import('@web/pages/EvaluationDetailPage'));
const PrivacyPolicyPage = lazy(() => import('@web/pages/PrivacyPolicyPage'));
// 2026-11-29 客户端下载页（原 beta 申请页，beta 已全面放开）
const DownloadPage = lazy(() => import('@web/pages/DownloadPage'));
const UserAgreementPage = lazy(() => import('@web/pages/UserAgreementPage'));
// /ai-battle 桌面离线包装（web 版 B10 登录门 + 权限端点 catch 无本地降级，桌面必死，见该文件头注释）
const AiBattleMatchmakingLocalPage = lazy(() => import('./pages/AiBattleMatchmakingLocalPage'));

// ── W5 消息域挂载（相位2，2026-09-08）：11 页复用 web-app 源码，路径族与 web App.tsx /messages* 一致 ──
const MessageCenterPage = lazy(() => import('@web/pages/MessageCenterPage'));
const ReplyMentionPage = lazy(() => import('@web/pages/ReplyMentionPage'));
const LikesReceivedPage = lazy(() => import('@web/pages/LikesReceivedPage'));
const NewFollowersPage = lazy(() => import('@web/pages/NewFollowersPage'));
const OfficialMessagesPage = lazy(() => import('@web/pages/OfficialMessagesPage'));
const ConversationListPage = lazy(() => import('@web/pages/ConversationListPage'));
const ChatPage = lazy(() => import('@web/pages/ChatPage'));
const ChatSettingsPage = lazy(() => import('@web/pages/ChatSettingsPage'));
const MessageSettingsPage = lazy(() => import('@web/pages/MessageSettingsPage'));
const ContactsPage = lazy(() => import('@web/pages/ContactsPage'));
const AntiHarassmentPage = lazy(() => import('@web/pages/AntiHarassmentPage'));
// 通用 AI 助手域两页（并行会话 2026-09-19 挂载 /ai-assistant*，O-6 lazy 化时并入）
const AiAssistantPage = lazy(() => import('@web/pages/AiAssistantPage'));
const AiModelProfilesPage = lazy(() => import('@web/pages/AiModelProfilesPage'));
// W5：未读 30s 轮询（B-1 行为契约）+ 徽标数据源（web messageStore 全局单例，useSyncExternalStore）。
// W27 5A-7②：useUnreadPoll 收敛 @web 单源（原 desktop-app 复制体与 web-app 版逐行逻辑等价、
// 仅注释/相对导入差异，web-app 侧经 AG/W24 持续演进，桌面复制体已成漂移隐患）
import { useUnreadPoll } from '@web/hooks/useUnreadPoll';
// 回到顶部全局挂载（桌面壳层独立 <main>，经 @web/* 复用 web-app 同一组件）
import { BackToTopFab } from '@web/components/BackToTopFab';
import { useUnreadSummary } from '@web/data/messageStore';

// ── W6 内容+社交域挂载（相位2，2026-09-08）：文章/广场/builds/用户域/排行·分析·提案，路径族与 web App.tsx 一致 ──
const ArticleZonePage = lazy(() => import('@web/pages/ArticleZonePage'));
const ArticleEditorPage = lazy(() => import('@web/pages/ArticleEditorPage'));
const ArticleDetailPage = lazy(() => import('@web/pages/ArticleDetailPage'));
const CommentThreadPage = lazy(() => import('@web/pages/CommentThreadPage'));
const PlazaLineupListPage = lazy(() => import('@web/pages/PlazaLineupListPage'));
const PlazaLineupDetailPage = lazy(() => import('@web/pages/PlazaLineupDetailPage'));
const PetBuildListPage = lazy(() => import('@web/pages/PetBuildListPage'));
const PetBuildEditPage = lazy(() => import('@web/pages/PetBuildEditPage'));
const PetBuildDetailPage = lazy(() => import('@web/pages/PetBuildDetailPage'));
const ProfilePage = lazy(() => import('@web/pages/ProfilePage'));
// ADR-384/435 羁绊排行（工具页卡片直达；此前桌面独立路由表漏搬 ⇒ 点卡片 404「页面走丢了」）
const GameRankPage = lazy(() => import('@web/pages/GameRankPage'));
const GameRankFamilyPage = lazy(() => import('@web/pages/GameRankFamilyPage'));
const GameRankPlayerPage = lazy(() => import('@web/pages/GameRankPlayerPage'));
// 我的页跳转目标（ProfilePage 内 /coins、/community 链接；漏搬同样 404）
const CoinsPage = lazy(() => import('@web/pages/CoinsPage'));
const CommunityPage = lazy(() => import('@web/pages/CommunityPage'));
const EditProfilePage = lazy(() => import('@web/pages/EditProfilePage'));
const UserProfilePage = lazy(() => import('@web/pages/UserProfilePage'));
const FollowListPage = lazy(() => import('@web/pages/FollowListPage'));
const LeaderboardPage = lazy(() => import('@web/pages/LeaderboardPage'));
const ProposalPage = lazy(() => import('@web/pages/ProposalPage'));
const SupportAuthorPage = lazy(() => import('@web/pages/SupportAuthorPage'));

// 桌面定制页
const HomePage = lazy(() => import('./pages/HomePage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
// W27 5A-7③：开发机工具（识别结果对照 §4.2 / 区域标定 ROI 编辑器）改 IS_DEV 条件 lazy——
// 原静态 import 使生产包白带两 debug 页链（IS_DEV 只挡 JSX 与路由，不挡 import）；
// 恒 falsy 分支经 define 替换 + DCE 后 import() 整体剔除（生产构建零产物）。
// lazy 常量声明在下方 IS_DEV 之后（模块级 TDZ）。
import { isOnboarded, setOnboarded } from './lib/assistantCapture';
// 批9C-1（2026-09-10）：裸 localStorage 收敛 safeStorage（tester 一次性标记；先例=web App 同位 try-catch）
import { safeGetItem, safeSetItem } from '@web/utils/safeStorage';
// ADR-048 W-2：页面浏览埋点（tracker 模块自身覆盖 @web 侧全量能力；此处只消费两个纯函数）。
// 与 web App.tsx 同口径：routeTitle 语义键 + 首段回落。本端有独立 App.tsx，故须单独接线。
import { trackPageView } from '@web/service/eventTracker';
import { resolvePageKey } from '@web/data/eventQueueStore';
import { resolveRouteTitleKey } from '@web/utils/routeTitle';
import { isArticleDetailPath } from '@web/utils/articleRoute';

// ── W4（在线对战域，相位2，2026-09-08）：对战链路页 + 壳层常驻组件（复用 web-app，禁改其源）──
// LoginPage：对战链路硬依赖——匹配页未登录 handleStart 会 navigate('/login')，桌面此前无该路由；
// 离线闸门下登录提交走「拒绝→catch→错误提示」分支，网关（W3）配置服务器后即为真实登录。
const LoginPage = lazy(() => import('@web/pages/LoginPage'));
const OnlineMatchmakingPage = lazy(() => import('@web/pages/OnlineMatchmakingPage'));
const OnlineBattlePage = lazy(() => import('@web/pages/OnlineBattlePage'));
const CustomRoomPage = lazy(() => import('@web/pages/CustomRoomPage'));
import OnlineChannel from '@web/components/challenge/OnlineChannel';
import ChallengeToast from '@web/components/challenge/ChallengeToast';
import NotificationToast from '@web/components/challenge/NotificationToast';
// 8C-3（W47）：应对技能/映射补丁通知通道（web App.tsx:96 同款；登录态自启，离线零副作用）
import BattlePatchChannel from '@web/lib/battlePatch';
// ADR-493 D3：对局总结全局 Host（第一局结束后主动询问 / 自动生成触发；与 Web 同源组件）
import BattleSummaryHost from '@web/components/battle/BattleSummaryHost';
// 2026-12-25 隐私政策 v2：已同意但版本落后的用户需看全文重新同意（与 Web 同源组件）
import PrivacyPolicyReconsentGate from '@web/components/legal/PrivacyPolicyReconsentGate';
// 2026-12-25：对局结束后的轻量反馈抽样（与 Web 同源组件）
import PostBattleFeedbackHost from '@web/components/battle/PostBattleFeedbackHost';
// 2026-12-30：详情页答题卡（与 Web 同源；回看记录后可边看回放边答）
import PostBattleFeedbackAnswerCard from '@web/components/battle/PostBattleFeedbackAnswerCard';
// ADR-079：开发进度公告弹窗（复用 @web 组件；管理端公告打「开发进度」标签即弹，可关闭）
import DevProgressPopup from '@web/components/DevProgressPopup';
// ADR-075/115：每日合并推题弹窗（特性快评 + 技能分校准；复用 @web 组件，自管拉取与
// 当日跳过持久化——2026-10-25 三端同步批，与 Web 同源同语义）
import TraitQuizDialog from '@web/components/TraitQuizDialog';
import { useAuthStore } from '@web/stores/authStore';

// ── W8 壳层全局收尾批（相位1，2026-09-08）：G1 登录徽标 + G3 忘记密码页 ──
// LoginBadge 自带完整会话恢复链（fetchMe→fetchConsent→processUploadQueue + 两处桌面适配），
// 挂载即生效；App 内不再另拉 /auth/me（原 W4 最小版已删，以 LoginBadge 为单一真相源防双拉）。
import LoginBadge from './components/LoginBadge';
// 2026-10-16：Npcap 缺失降级提示条（协议流量采集组件未安装 → 「立即安装」拉起随包安装器）
import { NpcapInstallBanner } from './components/NpcapInstallBanner';
// 2026-10-21：应用内更新横幅（beta 高频发版；启动自动检查 → 下载/安装/重启，不走浏览器）
import { UpdateBanner } from './components/UpdateBanner';
// ADR-182：存储位置不可用（移动盘未插/盘符变化）或迁移失败时的全局横幅
import { StorageAlertBanner } from './components/StorageLocationCard';
// 2026-10-28：服务端连通性自动检测的失败提示条（地址固定，用户不再手动测试/配置）
import { ServerHealthBanner } from './components/ServerHealthBanner';
const ForgotPasswordPage = lazy(() => import('@web/pages/ForgotPasswordPage'));
// 10C-5（2026-09-10）：404 通配兜底页复用 @web 版（web App.tsx:112 同源，零桌面复制体）
const NotFoundPage = lazy(() => import('@web/pages/NotFoundPage'));

// ── W7 悬浮助手批（相位1，2026-09-08，ADR-018）：/assistant 域，桌面包装组件落本包 ──
// 2026-09-16 入口改口（用户裁定）：原 E2 `/assistant` 桌面工具条页（含「显示悬浮窗 / 启用引导 /
// 截图识别」三入口）已移除；Hub 助手卡直进 /assistant/onboarding，其内保留 /assistant/scan 次级入口。
const DesktopAssistantScanPage = lazy(() => import('./pages/assistant/DesktopAssistantScanPage'));
const AssistantOnboardingPage = lazy(() => import('./pages/assistant/AssistantOnboardingPage'));
// 2026-12-01（ADR-438 D1）：/assistant/* 入口 beta 门禁已退役（助手 = 平台能力，离线可用）
import AssistantPreflightGate from './components/AssistantPreflightGate';

// ── W23 桌面壳层全局挂载批（2026-09-09）：对齐 web App.tsx:423-517 全局层（种子预热/
//    前台刷新/会话过期 toast/一次性提示）。imports 独立成块不碰既有行（重复模块分别导入
//    标识符不冲突），恢复链每日登录领取在 LoginBadge（W8 单一恢复真相源），此处不重复 claim。
import { isAxiosError } from 'axios';
import { useToast } from '@loyshowdown/shared-ui';
import { getAccessToken } from '@web/stores/authStore';
import { syncTeamsNow } from '@web/service/teamAutoSync';
import { syncPetBuildsNow } from '@web/core/petBuildSync';
import { syncBattleSettingsOnBoot } from '@web/core/battleSettingsSync';

import { authApi } from '@web/api/auth';
import { SESSION_EXPIRED_EVENT } from '@web/api/client';
// ADR-425 D2：种子预热改由 web-app 的统一空闲调度器负责（桌面壳与 Web 同口径）
import { scheduleSeedWarmup } from '@web/data/seedWarmup';

/** O-6（ADR-047）：路由 chunk 加载占位——复用 shared-ui Skeleton 骨架屏模式（令牌取值），
 *  <Suspense> 包裹 <Routes>，首次导航/深链直达时页面区显示骨架直至 chunk 就绪。
 *  ADR-425 D6：补一行「正在加载 · {页名}」，与 web-app 的 fallback 同口径。 */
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

// ── 主导航项（对齐 Web tabs 分组语义）──
interface NavItem {
  path: string;
  /** i18n 键（@web/i18n nav_*，与 Web 同源文案）；缺省回退 label（devOnly 开发工具无键） */
  labelKey?: string;
  label: string;
  match: string[];
  /** 仅开发构建（dev server）可见；生产构建自动剔除入口（对齐参考端 kDebugMode 守卫） */
  devOnly?: boolean;
}

// 构建环境门禁：开发机工具（区域标定）仅在 dev 构建注册导航与路由
const IS_DEV = import.meta.env.DEV;

// W27 5A-7③：开发机工具 lazy 组件（生产构建 = 恒 null 占位，import() 被 DCE 剔除）
const RecognitionReviewPage: ComponentType = IS_DEV
  ? lazy(() => import('./pages/debug/RecognitionReviewPage'))
  : () => null;
// ADR-223 H-P0/H-P1：战场 HUD 合成态预览（仅开发构建；生产包被条件 lazy + DCE 剔除）
const HudPreviewPage: ComponentType = IS_DEV
  ? lazy(() => import('./pages/debug/HudPreviewPage'))
  : () => null;
// 区域标定（2026-10-04 用户口径调整）：生产构建路由保留可用、导航不显示——
// 实机可标定分辨率档，界面无入口；生产经 Ctrl+Alt+C 快捷键直达（见 AppLayout）
const RegionCalibratorPage: ComponentType = lazy(() => import('./pages/debug/RegionCalibratorPage'));
const HudBindingCalibratorPage: ComponentType = lazy(() => import('./pages/debug/HudBindingCalibratorPage'));

const allNavItems: NavItem[] = [
  // W1 A9：左右互搏/AI 对战/对局记录为首页（Showdown Hub 语义）入口，归属首页高亮
  { path: '/', labelKey: 'nav_showdown', label: '首页', match: ['/', '/self-combat', '/ai-battle', '/battles'] },
  {
    path: '/tools',
    labelKey: 'nav_tools',
    label: '工具',
    match: ['/tools', '/tools/pet-box', '/data', '/pets', '/skills', '/trait-rating', '/type-chart', '/terms', '/calculator', '/compare', '/speed-ranking', '/version-adjustments', '/data-proposals', '/transmission', '/ai-assistant', '/game-rank'],
  },
  { path: '/party', labelKey: 'nav_party', label: '队伍', match: ['/party', '/teams', '/builds', '/lineups'] },
  // W5 消息域（相位2）：入口标签复用 @web/i18n 既有 msg_center_title 键（navLabel 机制消费）
  { path: '/messages', labelKey: 'msg_center_title', label: '消息', match: ['/messages'] },
  // W6（相位2）：「我的」Tab（对齐 Flutter 4 Tab 之 我的=ProfilePage）；/u、/follow、/articles 随组高亮
  { path: '/profile', labelKey: 'nav_profile', label: '我的', match: ['/profile', '/u/', '/follow', '/articles', '/coins', '/community'] },
  { path: '/recognition-review', label: '识别对照', match: ['/recognition-review'], devOnly: true },
  // ADR-223：战争 HUD 合成态预览（仅开发构建；不开游戏验版式）
  { path: '/hud-preview', label: 'HUD 预览', match: ['/hud-preview'], devOnly: true },
  // 区域标定：devOnly 仅指导航入口；路由生产可用，Ctrl+Alt+C 快捷键直达（见 AppLayout / 路由注册处）
  { path: '/region-calibrator', label: '区域标定', match: ['/region-calibrator'], devOnly: true },
  { path: '/settings', labelKey: 'settings', label: '设置', match: ['/settings', '/about', '/announcements', '/feedback', '/privacy', '/user-agreement'] },
];

/** 运行时导航项：非 dev 构建剔除 devOnly 项（开发机工具入口隐藏） */
const navItems: NavItem[] = IS_DEV ? allNavItems : allNavItems.filter((n) => !n.devOnly);

/** 导航标签：优先 i18n 键（复用 @web/i18n nav_*），devOnly 开发工具回退中文 label */
function navLabel(item: NavItem, t: (key: string) => string): string {
  return item.labelKey ? t(item.labelKey) : item.label;
}

/** 当前激活导航项 */
function useActiveNav(): NavItem {
  const location = useLocation();
  return (
    navItems.find((n) =>
      n.match.some((p) => (p === '/' ? location.pathname === '/' : location.pathname.startsWith(p))),
    ) ?? navItems[0]
  );
}

/** 侧边栏（桌面专用布局；对手动检查 Web 顶部导航的视觉语言：active 主色 + soft 圆角底） */
function SidebarNav() {
  const activeNav = useActiveNav();
  const { t } = useTranslation();
  // W5：消息未读徽标（web messageStore 全局单例；30s 轮询 + 页面内同步驱动更新）。
  // 未登录恒为 0 不显示（对齐 Flutter unreadSummaryProvider「未登录返回空值」语义，
  // messageStore 本地种子未读不计入侧边栏徽标）
  const account = useAuthStore((s) => s.account);
  const unread = useUnreadSummary();
  const messageUnread = account
    ? unread.replyAndMention + unread.like + unread.follow + unread.official + unread.conversation
    : 0;
  // 悬停项（Web 顶部导航以 onMouseEnter/Leave 变色；侧栏同一视觉语言，底色取 surfaceSecondary）
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);

  return (
    <nav
      style={{
        width: 240,
        flexShrink: 0,
        background: 'var(--loy-nav-bg)',
        borderRight: `1px solid ${colors.border}`,
        display: 'flex',
        flexDirection: 'column',
        padding: `${spacing.md}px ${spacing.sm}px`,
        gap: 4,
        boxSizing: 'border-box',
        height: '100%',
      }}
    >
      {/* 品牌 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 9,
          padding: `${spacing.lg}px ${spacing.md}px ${spacing.xl}px`,
        }}
      >
        <span style={{ width: 12, height: 12, borderRadius: '50%', background: colors.primary, display: 'inline-block' }} />
        <span style={{ color: colors.text, fontSize: 16, fontWeight: 600, letterSpacing: -0.2 }}>
          {t('app_name')}
        </span>
      </div>

      {navItems.map((item) => {
        const selected = activeNav.path === item.path;
        return (
          <NavLink
            key={item.path}
            to={item.path}
            end={item.path === '/'}
            onMouseEnter={() => setHoveredPath(item.path)}
            onMouseLeave={() => setHoveredPath(null)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              // v1.4 Web 导航项口径：8px 15px（原桌面 10px 14px 为早期样式）
              padding: '8px 16px',
              borderRadius: borderRadius.lg,
              textDecoration: 'none',
              fontSize: 14,
              color: selected ? colors.primary : colors.text,
              fontWeight: selected ? 600 : 400,
              background: selected
                ? colors.primarySoft
                : hoveredPath === item.path
                  ? colors.surfaceSecondary
                  : 'transparent',
              transition: `background ${animation.durationFast}ms ${animation.easing}, color ${animation.durationFast}ms ${animation.easing}`,
            }}
          >
            <span>{navLabel(item, t)}</span>
            {/* W5：消息项未读徽标（样式对齐 web MessageCenterPage quick_entry_badge，99+ 封顶） */}
            {item.path === '/messages' && messageUnread > 0 && (
              <span
                style={{
                  marginLeft: 'auto',
                  background: colors.error,
                  color: colors.onPrimary, /* @theme-fixed: 错误徽标上的固定白字 */
                  fontSize: 11,
                  borderRadius: borderRadius.full,
                  padding: '1px 6px',
                  minWidth: 18,
                  textAlign: 'center',
                }}
              >
                {messageUnread > 99 ? '99+' : messageUnread}
              </span>
            )}
          </NavLink>
        );
      })}
    </nav>
  );
}

/** 语言切换按钮：仅显示当前语言（zh-CN「中」/ en-US「EN」），点击切换（复制 web App.tsx LangToggleButton 模式，A10 ③） */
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
        borderRadius: borderRadius.full,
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

/** 顶部标题栏：当前模块名 + 语言切换 + 主题切换 */
function HeaderBar() {
  const activeNav = useActiveNav();
  const { t } = useTranslation();
  const themeMode = useThemeStore((s) => s.mode);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  const isLight = themeMode !== 'dark';

  return (
    <header
      style={{
        // 壳层高度取 dimensions 令牌（与 Web TopNav 同值 56）
        height: dimensions.globalNavHeight,
        flexShrink: 0,
        background: 'var(--loy-nav-bg)',
        borderBottom: `1px solid ${colors.border}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        // 水平内边距对齐 Web TopNav（spacing.xxl = 24；原桌面为 spacing.xl = 20）
        padding: `0 ${spacing.xxl}px`,
        boxSizing: 'border-box',
      }}
    >
      {/* 面包屑（2026-10-28）：有层级时显示「模块 › 列表 › 当前」，一级页回退为模块名。 */}
      <div style={{ minWidth: 0, display: 'flex', alignItems: 'center' }}>
        <AppBreadcrumb variant="header" fallback={navLabel(activeNav, t)} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
        <LangToggleButton />
        {/* 主题切换：仅显示当前模式图标（浅色 ☀ / 深色 🌙），点击切换日/夜
            （对齐 web-app App.tsx ThemeToggleButton；原为「☀️ 浅色」文字胶囊 emoji 早期样式） */}
        <button
          onClick={toggleTheme}
          title={themeMode === 'dark' ? '切换浅色主题' : '切换深色主题'}
          aria-label={themeMode === 'dark' ? '切换浅色主题' : '切换深色主题'}
          style={{
            width: dimensions.iconButtonSize,
            height: dimensions.iconButtonSize,
            padding: 0,
            borderRadius: borderRadius.full,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.text,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {isLight ? <Sun size={20} /> : <Moon size={20} />}
        </button>
        {/* W8 G1（2026-09-08）：登录徽标挂载（组件内 useDesktopSessionRestore 自动执行会话恢复，
            未登录灰字占位 / 已登录用户名+退出；toast 依赖根节点 ToastProvider，见 main.tsx W8 G2） */}
        <LoginBadge />
      </div>
    </header>
  );
}

/** 不限宽路由（开发机工具页：标定画布需要尽可能大的编辑区，宽屏下不做居中限宽，见 RegionCalibratorPage） */
const FULL_WIDTH_ROUTES: readonly string[] = ['/region-calibrator'];

/** 开发机专用路由（ADR-048 W-2：不计入运营埋点口径——非真实用户路径，混入会稀释页面热度与漏斗分母） */
const DEV_ONLY_ROUTES: readonly string[] = ['/recognition-review', '/region-calibrator', '/hud-preview'];

/** 主布局：侧边栏 + 标题+ 限宽内容*/
function AppLayout({ children }: { children: ReactNode }) {
  const themeMode = useThemeStore((s) => s.mode);
  const { pathname } = useLocation();
  const navigate = useNavigate();

  // 应用主题（data-theme CSS 变量全局切换，含切换前首帧）
  useEffect(() => {
    document.documentElement.dataset.theme = themeMode;
  }, [themeMode]);

  // 区域标定隐藏入口（2026-10-04 用户口径）：生产导航不显示该工具页，
  // Ctrl+Alt+C 直达 /region-calibrator（dev 构建另有侧栏入口，快捷键同样生效）。
  // 输入控件聚焦时不拦截（避开设置页快捷键录制等场景）。
  useEffect(() => {
    // ADR-386 工具页入口排序 · 账号级同步（2026-12-01 用户报「工具没有账号级的排序」定因）：
    // web-app 在自身 App.tsx 里挂 `syncOnBoot()`（与账号偏好按键 LWW 合并），desktop-app 是独立
    // 入口、此前漏挂 ⇒ 桌面端只写本地 localStorage、启动不拉账号顺序。本地即真相，失败静默。
    void useToolsHubOrderStore.getState().syncOnBoot();
  }, []);
  // ADR-472 D3：验证探针排水上传器（启动 + 每 5min；队列空零开销，失败留队列重试）。
  useEffect(() => {
    startVerifyProbeUploader();
  }, []);
  // ADR-583 P3（2026-12-28 用户口径「热更之后静默自动修复」）：存量对局记录/回放帧
  // 幽灵回合迁移——启动跑一次，幂等（roundSemantics 盖章跳过已修），全程静默无 UI。
  useEffect(() => {
    void runSilentRoundMigration({
      loadRecords: loadBattleRecords,
      saveRecord: saveBattleRecord,
      getReplay: (battleId) => getReplayForBattle(battleId),
      saveReplay: (p) => saveReplay(p),
    }).then((s) => {
      if (s.recordsMigrated > 0) {
        console.info(
          `[round-migration] 存量回合迁移：扫描 ${s.recordsScanned} 局 / 修正 ${s.recordsMigrated} 局 / 回放帧 ${s.replayFramesMigrated} 局（ADR-583 P3）`,
        );
      }
    });
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (e.ctrlKey && e.altKey && (e.code === 'KeyC' || e.key === 'c' || e.key === 'C')) {
        e.preventDefault();
        navigate('/region-calibrator');
      }
      // ADR-223 方案 C：HUD 绑定校准器直达（2026-10-31，同上守卫口径）。
      if (e.ctrlKey && e.altKey && (e.code === 'KeyH' || e.key === 'h' || e.key === 'H')) {
        e.preventDefault();
        navigate('/hud-bindings');
      }
    };
    window.addEventListener('keydown', onKey);
    const onMainNav = (ev: Event) => {
      const target = (ev as CustomEvent<string>).detail;
      if (typeof target === 'string' && target.startsWith('/')) {
        navigate(target);
      }
    };
    window.addEventListener('loy:main-navigate', onMainNav);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('loy:main-navigate', onMainNav);
    };
  }, [navigate]);

  // ADR-048 W-2：页面浏览埋点。desktop-app 有独立 App.tsx（不 import @web/App），
  // 故必须在此单独接线——同 web 端口径：routeTitle 语义键 + 首段回落防漏页。
  // devOnly 开发机工具页（识别结果对照 / 区域标定）不计入运营口径。
  useEffect(() => {
    if (DEV_ONLY_ROUTES.includes(pathname)) return;
    trackPageView(resolvePageKey(resolveRouteTitleKey(pathname), pathname));
  }, [pathname]);

  return (
    <div
      style={
        {
          display: 'flex',
          height: '100vh',
          width: '100vw',
          background: colors.background,
          // 壳层几何口径（与 web AppLayout 同名同义，页面跨端复用同一变量名）：
          // 桌面壳无底部导航 → bottom inset 恒 0；顶部为 HeaderBar（globalNavHeight）。
          '--loy-top-inset': `${dimensions.globalNavHeight}px`,
          '--loy-bottom-inset': '0px',
          // 可用内容高度 = <main> 实际拿到的高度（同 web：视口 − 顶部导航 − 底部导航）；
          // 需要「占满整屏」的页面以 `height: var(--loy-content-height, 100%)` 消费。
          '--loy-content-height':
            'calc(100vh - var(--loy-top-inset) - var(--loy-bottom-inset))',
        } as CSSProperties
      }
    >
      <SidebarNav />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <HeaderBar />
        {/* 服务端不可达（自动探测失败才出现；按原因上报，恢复后自动收起） */}
        <ServerHealthBanner />
        {/* Npcap 缺失降级提示条（横幅跨内容列；恢复/忽略后自收起，见组件文档） */}
        <NpcapInstallBanner />
        {/* 应用内更新横幅（有新版本才显示；启动检查静默失败） */}
        <UpdateBanner />
        {/* ADR-182：存储位置不可用 / 迁移失败的全局横幅（只读降级必须在任何页面都看得见） */}
        <StorageAlertBanner />
        <main style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', background: colors.background }}>
          <ResponsiveLayout maxWidth={FULL_WIDTH_ROUTES.includes(pathname) ? null : undefined}>{children}</ResponsiveLayout>
          {/* 回到顶部：桌面壳层全局挂载（同 web AppLayout），向上找最近可滚动祖先即本 <main> */}
          <BackToTopFab />
        </main>
      </div>
    </div>
  );
}

// W23：未绑定邮箱提醒每会话只弹一次（模块级标记，StrictMode 双挂载也不重复；对齐 web App.tsx:417）
let amEmailReminderShown = false;

export default function App() {
  // ── 会话恢复已迁移（W8 G1，2026-09-08）：原此处为 W4 最小版 fetchMe（仅拉 /auth/me），
  //     与 HeaderBar <LoginBadge /> 内 useDesktopSessionRestore 幂等重复，现删去以免双拉，
  //     以 LoginBadge 为单一真相源（完整链 + 网关未配置跳过 / 仅 HTTP 拒绝才 clearSession 两处桌面适配）。
  //     OnlineChannel 等组件自门控（account!==null 才激活），恢复链路迁走后语义不变。

  // ── W5（B-1 行为契约）：消息未读 30s 轮询，启动即刷+前台恢复即刷+后台暂停；未登录空转。
  //     与 OnlineChannel WS 推送构成双通道（对齐参考端 main.dart:1607）：推送写 toast/实时总线，
  //     轮询写 messageStore 未读态（兜底），无重复写路径。
  useUnreadPoll();

  // ── W23 桌面壳层全局挂载批（2026-09-09）：以下对齐 web App.tsx:423-517 全局层四段 ──
  const { t } = useTranslation();
  const { toast } = useToast();
  // 文章详情：开发进度公告不弹（正文页会被全屏遮罩盖住；与 web App.tsx 同口径）
  const { pathname } = useLocation();
  const articleDetailRoute = isArticleDetailPath(pathname);

  // 种子数据后台预热（ADR-425 D2，2026-11-28 改）：与 web 同口径——load + 8s + 空闲 +
  // 连接感知，不再「挂载 300ms 无条件 preloadAll」与用户点击抢带宽。
  // 桌面种子经 sync-seed-data 同步到 public/data（离线可用），失败静默。
  useEffect(() => scheduleSeedWarmup(), []);

  // 数据包热更（ADR-256 P3 · B 方案）：启动先查跨进程「已下载待重启」，
  // 再触发一次下载检查（Rust 侧 12h 节流）；有就绪数据即询问是否立即重启。
  // 只有重启后 resolve_seed_db_path 才会采用 seed_hotfix/seed_rust.db。
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const pending = (await pendingDataPack()) ?? (await checkDataPack());
      if (cancelled || !pending) return;
      if (window.confirm(t('data_pack_ready_confirm'))) {
        await restartForDataPack();
      }
    })();
    return () => {
      cancelled = true;
    };
    // 仅启动执行一次：文案随语言切换不影响本判定，无需把 t 放进依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 前台恢复刷新账号（对齐 web App.tsx:463-484 / Flutter main.dart resumed → 60s 节流 fetchMe，
  // ADR-186：队伍跨端自动同步——启动拉取合并 + 登录态变化再拉；无任何按钮。
  const teamSyncAccount = useAuthStore((s) => s.account);
  useEffect(() => {
    if (!teamSyncAccount) return;
    void syncTeamsNow('boot');
    void syncPetBuildsNow().catch(() => undefined);
    // ADR-568：对局总结自动生成 / 赛后补全 AI 建议 两开关账号级 LWW 对齐（换端一致；
    // 桌面壳此前没有任何偏好 boot 同步，本批起与网页同口径）
    void syncBattleSettingsOnBoot();
  }, [teamSyncAccount]);

  // 修 isTester/头像/昵称等管理端变更需重启才生效的问题）。
  // 失败语义（10C-2 收敛，对齐 web App.tsx:558-563）：仅服务端明确拒绝（有 response 且 401/403）
  // 才 clearSession；网关 5xx/网络失败保留会话（离线闸门下 fetchMe 必拒，不可误清有效 token），下次聚焦再试。
  useEffect(() => {
    let lastRefreshAt = 0;
    const refreshAccount = () => {
      if (!getAccessToken()) return;
      const now = Date.now();
      if (now - lastRefreshAt < 60_000) return; // 60s 节流（桌面窗口聚焦频繁，对齐参考端）
      lastRefreshAt = now;
      authApi
        .fetchMe()
        .then((a) => useAuthStore.getState().setAccount(a))
        .catch((e: unknown) => {
          if (isAxiosError(e) && e.response && (e.response.status === 401 || e.response.status === 403)) {
            useAuthStore.getState().clearSession();
          }
          // 无 response（网络/闸门拒绝）或非凭据类状态码：保留本地会话不动
        });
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

  // 会话过期 toast（对齐 web App.tsx:487-493）：client.ts 401 刷新彻底失败 → 广播事件
  // （登录态已被 client 侧清除），此处提示引导重登；ToastProvider 已挂根（main.tsx W8 G2）。
  useEffect(() => {
    const onSessionExpired = () => {
      toast(t('web_session_expired_toast'), 'error');
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
  }, [t, toast]);

  // ── 启动后一次性提示区（对齐 web App.tsx:495-517 / Flutter main.dart 4.5/4.6）──
  // ① 测试权限一次性提示：isTester 且该账号未提示过（localStorage per-account 持久化）；
  //    服务端暂未下发 is_tester 字段 → 恒 false 属预期（与 web 同构，AM 会话已核实）。
  // ② 未绑定邮箱一次性提醒：登录态 email 为空 → toast 引导去 /settings。
  const amAccount = useAuthStore((s) => s.account);
  const amIsTester = useAuthStore((s) => s.isTester);
  useEffect(() => {
    if (!amAccount) return;
    if (amIsTester) {
      const key = `tester_popup_shown_${amAccount.id}`;
      // 批9C-1：safeStorage 收敛（原裸 try-catch 同语义：读失败=未提示过，写失败仅内存生效）
      const shown = safeGetItem(key) === '1';
      if (!shown) safeSetItem(key, '1');
      if (!shown) toast(t('web_tester_permission_toast'), 'success');
    }
    if (!amAccount.email && !amEmailReminderShown) {
      amEmailReminderShown = true;
      toast(t('web_email_bind_reminder_toast'), 'warning');
    }
  }, [amAccount, amIsTester, t, toast]);

  // ── W27 5A-5：首次启用引导一次性跳转（assistantCapture.isOnboarded 此前定义后全包零消费）──
  // isOnboarded()===false（从未完成引导）→ replace 跳 /assistant/onboarding 并立即置位防循环
  // （StrictMode 双挂载/会话内重挂载不再重复触发；引导页完成时写同一 ONBOARDED_KEY，语义不变）。
  // 未进过引导的用户每次冷启动补跳一次（置位后仅在完成引导前生效），属一次性引导语义。
  const navigate = useNavigate();
  useEffect(() => {
    if (isOnboarded()) return;
    setOnboarded();
    navigate('/assistant/onboarding', { replace: true });
  }, [navigate]);

  return (
    <AppLayout>
      {/* ── W4：常驻在线通道（挑战/消息/通知推送）+ 挑战浮层 + 通知 toast。
              对齐 web App.tsx「登录态下生效」语义：三组件均内部自门控（account!==null 才连 WS /
              有事件才渲染），壳层无条件挂载即与 web 同构；未登录/离线时零副作用。 ── */}
      <OnlineChannel />
      <ChallengeToast />
      <NotificationToast />
      {/* 8C-3（W47）：补丁通知通道，与 web App.tsx:642 同位；组件自门控（登录态才连 /ws/notifications） */}
      <BattlePatchChannel />
      {/* ADR-493 D3：对局总结全局 Host（首局结束后主动询问 + 自动生成触发；与 Web 同源组件） */}
      <BattleSummaryHost />
      <PrivacyPolicyReconsentGate />
      <PostBattleFeedbackHost />
      <PostBattleFeedbackAnswerCard />
      {/* ADR-079：开发进度公告弹窗（公开端自管拉取，命中「开发进度」标签且未关闭过才弹）；
          文章详情页不弹（全屏遮罩盖住正文，ADR-191 修订） */}
      {!articleDetailRoute && <DevProgressPopup />}
      {/* ADR-075/115：每日合并推题弹窗（登录态自管拉取，未答才弹；Skip 当日持久化 localStorage，
          与 Web 完全同源——2026-10-25 三端同步批在此挂载，此前桌面壳从未挂载该弹窗） */}
      <TraitQuizDialog />
      {/* 8C-2（W47）：路由级错误边界——任何单页渲染崩溃降级为「重载」卡，侧边栏/壳层存活，不再白全站 */}
      <ErrorBoundary title={t('route_error_boundary_title')} actionLabel={t('route_error_boundary_reload')}>
      {/* O-6（ADR-047）：Suspense 兜住全部 lazy 路由 chunk 的加载期（骨架屏）；chunk 加载失败
          （打包态资源缺失等）由外层 ErrorBoundary 降级为「重载」卡，壳层存活 */}
      <Suspense fallback={<RouteChunkFallback />}>
      <Routes>
        {/* 首页 */}
        <Route path="/" element={<HomePage />} />
        {/* 工具 Tab：入口 + 子页 */}
        <Route path="/tools" element={<ToolsHubPage />} />
        {/* ADR-295：精灵盒子（本机实时 / 云端中转） */}
        <Route path="/tools/pet-box" element={<PetBoxPage />} />
        <Route path="/data" element={<DataHubPage />} />
        <Route path="/pets" element={<PetListPage />} />
        <Route path="/pets/:petId" element={<PetDetailPage />} />
        <Route path="/skills" element={<SkillListPage />} />
        <Route path="/skills/:skillId" element={<SkillDetailPage />} />
        {/* ADR-463 S3：图鉴完整评论页（引用卡「查看全部」落点） */}
        <Route path="/dex-comments/:targetType/:targetId" element={<DexCommentsPage />} />
        <Route path="/trait-rating" element={<TraitRatingPage />} />
        <Route path="/type-chart" element={<TypeChartPage />} />
        <Route path="/terms" element={<TermGlossaryPage />} />
        <Route path="/terms/:termId" element={<TermGlossaryDetailPage />} />
        {/* 工具（伤害计算器） */}
        <Route path="/calculator" element={<DamageCalculatorPage />} />
        {/* 第零批挂载（P1-W1~W3）：速度榜 / 精灵对比 / 版本调整
            入口：/speed-ranking ← ToolsHub 卡片；/compare(/select)、/version-adjustments ← PetDetailPage；
            版本调整行跳转目标 = /pets/:petId（与 web-app 一致，桌面已有该路由，BUG-9 等价成立） */}
        <Route path="/speed-ranking" element={<SpeedRankingPage />} />
        <Route path="/compare" element={<PetComparePage />} />
        <Route path="/compare/select" element={<PetCompareSelectPage />} />
        <Route path="/version-adjustments" element={<PetVersionAdjustmentsPage />} />
        {/* 第零批挂载（P1-W4/W5）：关于 / 公告 / 反馈 / 数据提案（入口在桌面 SettingsPage）；
            详情/技能页「数据反馈」Link → /data-proposals/submit?target_type=… 预填，死入口就此接通 */}
        <Route path="/about" element={<AboutPage />} />
        <Route path="/announcements" element={<AnnouncementListPage />} />
        <Route path="/feedback" element={<FeedbackPage />} />
        <Route path="/data-proposals" element={<MyDataProposalsPage />} />
        <Route path="/data-proposals/submit" element={<DataProposalSubmitPage />} />
        {/* ── W1 纯本地挂载批（相位1，2026-09-08，批A A1~A8）：页面纯本地或 API 段降级空态 ──
            A1 新建队伍（原 404 死链）/ A2 左右互搏 / A3 本地 AI 对战（/ai-battle 用桌面离线包装，
            ready/battle 复用 web 页 WASM 本地结算）/ A4 对局记录（B18 结构化战报自动继承）；
            /teams/new、/teams/scan 静态段由 React Router 排名优先于 /teams/:teamId 动态段，顺序无关 */}
        <Route path="/teams/new" element={<TeamEditPage />} />
        <Route path="/self-combat" element={<SelfCombatPage />} />
        <Route path="/ai-battle" element={<AiBattleMatchmakingLocalPage />} />
        <Route path="/ai-battle/ready" element={<AiBattleReadyPage />} />
        <Route path="/ai-battle/battle" element={<LocalAiBattlePage />} />
        {/* 通用 AI 助手（E-13 BYOK，与 web-app 同源页面）：/ai-assistant 为 ToolsHub 卡片目标；
            /ai-assistant/models 为模型管理页（E-23 双入口：① 会话内模型弹层底部按钮 / ② 设置页入口）。
            路由与 web App.tsx 同路径同名页，键对齐 `@web/utils/routeTitle.ts` */}
        <Route path="/ai-assistant" element={<AiAssistantPage />} />
        <Route path="/ai-assistant/models" element={<AiModelProfilesPage />} />
        <Route path="/battles" element={<BattleListPage />} />
        <Route path="/battles/:battleId" element={<BattleDetailPage />} />
        {/* ADR-493 P4：对局公开分享页（/s/battle/:token；与 Web 同源） */}
        <Route path="/s/battle/:token" element={<PublicBattleSharePage />} />
        {/* A5 传动模拟器（ToolsHub 卡片死链就此接活）/ A6 阵容扫码 T7（OCR 部分可裁，扫码/粘贴解码纯本地） */}
        <Route path="/transmission" element={<TransmissionPage />} />
        <Route path="/teams/scan" element={<LineupScanPage />} />
        {/* A7 数据详情 D1/D2（DataHub 行点击目标；分析 API 段经 offlineApiGate 拒绝 → catch 空态） */}
        <Route path="/data/pets/:petName" element={<PetDataDetailPage />} />
        <Route path="/data/evaluation/:petName" element={<EvaluationDetailPage />} />
        {/* A8 静态文档页 */}
        <Route path="/privacy" element={<PrivacyPolicyPage />} />
        {/* 2026-11-29 客户端下载（原 beta 申请页已作废） */}
        <Route path="/download" element={<DownloadPage />} />
        <Route path="/beta" element={<Navigate to="/download" replace />} />
        <Route path="/user-agreement" element={<UserAgreementPage />} />
        {/* 队伍 Tab：入口 + 队伍编辑 */}
        <Route path="/party" element={<PartyHubPage />} />
        <Route path="/teams/:teamId" element={<TeamEditPage />} />
        {/* ── W6 · 内容+社交域（相位2，2026-09-08）：19 条路由与 web App.tsx 一一对应 ──
            文章 ×5（editor 静态段先于 :articleId 动态段，语义同 web）；广场 /lineups ×2；
            builds ×3（/builds/edit 静态段先于 :buildId）；用户域 /u、/profile、/follow；
            排行·分析·提案·支持作者·邀请。
            网关（W3）未配置服务器时经 offlineApiGate 拒绝 → 各页既有 catch 错误/空态分支；
            登录态依赖 W3 C3 会话恢复接线（未接线前 authStore 为空 → 各页未登录分支） */}
        <Route path="/articles" element={<ArticleZonePage />} />
        <Route path="/articles/editor" element={<ArticleEditorPage />} />
        <Route path="/articles/:articleId/edit" element={<ArticleEditorPage />} />
        <Route path="/articles/:articleId/comments/:commentId" element={<CommentThreadPage />} />
        <Route path="/articles/:articleId" element={<ArticleDetailPage />} />
        <Route path="/lineups" element={<PlazaLineupListPage />} />
        <Route path="/lineups/:lineupId" element={<PlazaLineupDetailPage />} />
        {/* 阵容评论楼中楼（W-M 会话 M：Flutter 版阵容/文章共用一线程页，Web 扩阵容侧路由同页复用） */}
        <Route path="/lineups/:lineupId/comments/:commentId" element={<CommentThreadPage />} />
        <Route path="/builds" element={<PetBuildListPage />} />
        <Route path="/builds/edit" element={<PetBuildEditPage />} />
        <Route path="/builds/:buildId" element={<PetBuildDetailPage />} />
        <Route path="/u/:userId" element={<UserProfilePage />} />
        <Route path="/profile" element={<ProfilePage />} />
        {/* 桌面路由表补齐（2026-12-01 用户报「工具-羁绊排行打不开 / 页面走丢了」定因：
            web-app 有、desktop-app 独立路由表漏搬 ⇒ ToolsHub 卡片与我的页链接全 404）。
            同批补 /coins、/community：ProfilePage 与 AboutPage 是 @web 共享页，桌面渲染它们就有这两个链接。 */}
        <Route path="/game-rank" element={<GameRankPage />} />
        <Route path="/game-rank/family/:familyId" element={<GameRankFamilyPage />} />
        <Route path="/game-rank/player/:infoId" element={<GameRankPlayerPage />} />
        <Route path="/coins" element={<CoinsPage />} />
        <Route path="/community" element={<CommunityPage />} />
        <Route path="/profile/edit" element={<EditProfilePage />} />
        <Route path="/follow/:userId" element={<FollowListPage />} />
        <Route path="/leaderboard" element={<LeaderboardPage />} />
        <Route path="/proposals" element={<ProposalPage />} />
        <Route path="/support-author" element={<SupportAuthorPage />} />
        {/* 设置 */}
        <Route path="/settings" element={<SettingsPage />} />
        {/* ── W5 消息域（相位2，2026-09-08）：/messages 及 9 条子路由
            （对齐 Flutter message/ 11 页 ↔ web App.tsx /messages* 同名路径族；
            登录态未读数据经 30s 轮询刷新，见 @web/hooks/useUnreadPoll；离线闸门下走各页 catch 空态）── */}
        <Route path="/messages" element={<MessageCenterPage />} />
        <Route path="/messages/reply-mention" element={<ReplyMentionPage />} />
        <Route path="/messages/likes" element={<LikesReceivedPage />} />
        <Route path="/messages/new-followers" element={<NewFollowersPage />} />
        <Route path="/messages/official" element={<OfficialMessagesPage />} />
        <Route path="/messages/conversations" element={<ConversationListPage />} />
        <Route path="/messages/chat/:conversationId" element={<ChatPage />} />
        <Route path="/messages/chat-settings/:conversationId" element={<ChatSettingsPage />} />
        <Route path="/messages/settings" element={<MessageSettingsPage />} />
        <Route path="/messages/contacts" element={<ContactsPage />} />
        <Route path="/messages/anti-harassment" element={<AntiHarassmentPage />} />
        {/* 开发机工具：识别结果对照（实施规范 v1 §4.2）——仅 dev 构建注册路由（W27 5A-7③ lazy + Suspense） */}
        {IS_DEV && (
          <Route
            path="/recognition-review"
            element={
              <Suspense fallback={null}>
                <RecognitionReviewPage />
              </Suspense>
            }
          />
        )}
        {/* ADR-223 H-P0/H-P1：战场 HUD 合成态预览（仅 dev 构建注册路由） */}
        {IS_DEV && (
          <Route
            path="/hud-preview"
            element={
              <Suspense fallback={null}>
                <HudPreviewPage />
              </Suspense>
            }
          />
        )}
        {/* 区域标定（可视化 ROI 编辑器）：dev 与生产均注册路由；生产导航无入口，
            仅 Ctrl+Alt+C 快捷键可达（2026-10-04 用户口径：实机可标定、界面不显示） */}
        <Route
          path="/region-calibrator"
          element={
            <Suspense fallback={null}>
              <RegionCalibratorPage />
            </Suspense>
          }
        />
        {/* ADR-223 方案 C：HUD 布局绑定校准器（截图 + 游戏框标注 + 可拖 HUD 块）。
            同 region-calibrator 口径：生产注册路由、界面不显示，Ctrl+Alt+H 直达。 */}
        <Route
          path="/hud-bindings"
          element={
            <Suspense fallback={null}>
              <HudBindingCalibratorPage />
            </Suspense>
          }
        />
        {/* ═══ W4（在线对战域，相位2，2026-09-08）路由块：只在本分段内追加，勿动他人分段 ═══
            离线闸门契约：未配置网关时 API 全拒 → 匹配页/房间面板走既有 catch 错误分支；
            /online-battle 直进无撮合态有 !roomId 守卫（引导回匹配页），均不白屏。
            完整链路（匹配→对局→结算）需 W3 网关配置本地 battle-server + 登录后双开验证。 */}
        <Route path="/login" element={<LoginPage />} />
        {/* M2c 在线对战链路（服务端权威撮合/结算，与 web App.tsx 同路径同名页） */}
        <Route path="/online-match" element={<OnlineMatchmakingPage />} />
        <Route path="/online-battle" element={<OnlineBattlePage />} />
        {/* M2b 自建房间（房间码邀请 + 复用 /online-battle 对局链路；HomePage 匹配入口组亦内嵌同款面板） */}
        <Route path="/custom-room" element={<CustomRoomPage />} />
        {/* ═══ W7 悬浮助手批（相位1，2026-09-08，ADR-018）路由块：只在本分段内追加，勿动他人分段 ═══
            E3 /assistant/onboarding 首次启用引导（悬浮窗权限桌面等价 = 目标进程 + 全局热键 + 显示悬浮球）
              —— 2026-09-16 入口改口（用户裁定）：本页为助手域唯一落地页，Hub 助手卡直进本页；
              原 E2 `/assistant` 桌面包装页（web 版正文 + 桌面截图工具条）已移除。
            /assistant/scan 桌面截图识别（capture_window/capture_screen 原生捕获）——保留为引导页次级入口。
            全部纯本地命令（Tauri capture/hotkey/浮窗），无 API 依赖，离线闸门不涉及。 */}
        <Route path="/assistant/scan" element={<AssistantPreflightGate><DesktopAssistantScanPage /></AssistantPreflightGate>} />
        <Route path="/assistant/onboarding" element={<AssistantPreflightGate><AssistantOnboardingPage /></AssistantPreflightGate>} />
        {/* ═══ W8 壳层全局收尾批（相位1，2026-09-08）路由块：只在本分段内追加，勿动他人分段 ═══
            G3 /forgot-password：LoginPage「忘记密码」navigate 目标（此前死链 404）；
            G4 /teams alias 到队伍中心（web App.tsx:479 同款；nav match 已含 '/teams'，此前深链 404）。
            React Router v6 按排名匹配：静态段 /teams(/new、/scan) 优先于 /teams/:teamId 动态段，
            与声明位置无关，故 /teams/new、/teams/scan（W1 块）语义不受影响。 */}
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/teams" element={<PartyHubPage />} />
        {/* ═══ 10C-5（2026-09-10）路由块：只在本分段内追加 ═══
            404 通配兜底（web App.tsx:744-745 同款）：未知 URL 不再渲染空白内容区
            （壳层侧边栏/标题栏仍在），与 web 端导航体验对齐 */}
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      </Suspense>
      </ErrorBoundary>
    </AppLayout>
  );
}
