/**
 * PartyHubPage 桌面端队伍中心（原 ConfigHubPage，2026-08-26 重命名）
 *
 * W6 相位2 接管（2026-09-08）：原为桌面定制简化版（仅队伍 Tab + [TODO] 延后卡，
 * builds/plaza 因 ADR-005「纯离线核心」延后）。网关批（W3）后服务端域解禁，
 * 改为整页复用 web PartyHubPage——三 Tab（精灵配置/阵容配置/阵容广场，
 * 默认选中「阵容配置」对齐 Flutter config_hub_page.dart initialIndex: 1，
 * TabBar 置顶次级导航语义与 kIsWeb 分支一致）。
 * 子页路由（/builds*、/lineups*）见 App.tsx W6 路由块；TeamList 跳转 /teams/:teamId
 * 与桌面路由匹配不变。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 web 同源实现，无硬编码色值）
 */
import WebPartyHubPage from '@web/pages/PartyHubPage';

export default function PartyHubPage() {
  return <WebPartyHubPage />;
}
