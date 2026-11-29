/**
 * 配队编辑页精灵卡网格分列（ADR-380，纯函数，无 React / DOM 依赖）。
 *
 * 为什么不用 shared-ui `cardGridColumns`：那个函数的 compact 档固定 1 列（列表卡口径），
 * 而配队卡片在手机竖屏必须保持 2 列（6 只精灵的横向对比是核心用途）；只有极窄容器
 * （<360，4 个技能图标会被压到不可辨）才降 1 列。
 *
 * 断点消费 design-tokens `breakpoints`，禁止在组件里另写 600/840 字面量。
 *
 * ✅ 符合 L1-006（数据驱动自适应）、L1-007（断点取令牌）、L2-004（可独立单测）
 */
import { breakpoints } from '@loyshowdown/shared-ui';

/** 卡片网格分档（与 WindowClass 同名同义，但输入是**网格容器**宽度） */
export type TeamCardTier = 'compact' | 'medium' | 'expanded';

/** 极窄容器阈值：低于它 4 个技能图标会压到 <30px，改 1 列保可读/可点。
 *  300 而不是 360：真实页面 390 视口下正文宽约 335（导航/内边距），360 会把正常手机误判成 1 列。 */
export const TEAM_CARD_COMPACT_MIN = 300;

/** 容器宽 → 分档 */
export function teamCardTierOf(containerWidth: number): TeamCardTier {
  if (!Number.isFinite(containerWidth) || containerWidth < TEAM_CARD_COMPACT_MIN) return 'compact';
  if (containerWidth < breakpoints.desktop) return 'medium';
  return 'expanded';
}

/**
 * 容器宽 → 列数（1 / 2 / 3）。
 *
 * 未测量（首帧 / 隐藏）返回 2：手机与桌面占多数，且 2 列不会把卡片裁掉；
 * 1 列只用于 <360 的极窄容器。
 */
export function teamCardColumns(containerWidth: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 2;
  const tier = teamCardTierOf(containerWidth);
  if (tier === 'compact') return 1;
  if (tier === 'medium') return 2;
  return 3;
}

/** 卡片内边距（宽屏 12 / 其余 8）；组件消费**返回值**拼 px，不直接写死 */
export function teamCardPadding(containerWidth: number, wide: number, narrow: number): number {
  return Number.isFinite(containerWidth) && containerWidth >= breakpoints.desktop ? wide : narrow;
}
