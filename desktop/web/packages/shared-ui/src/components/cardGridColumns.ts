/**
 * 列表卡网格分列判定（RM-UI-003，纯函数，无 React / DOM 依赖）。
 *
 * 为什么要有这个模块：原 `ResponsiveCardGrid` 用 `useWindowClass()` 按**窗口**宽度分列
 * （≥840 → 3 列），而卡片的**内容最小宽**是硬的（队伍卡 6×36 头像行 + 右栏动作带 + 内边距
 * ≈348px）。940px 窗口（正文列扣掉页面内边距后约 900）下 3 列只剩约 295px ⇒ 内容溢出被
 * `overflow:hidden` 裁掉。`minmax(0, 1fr)` 只保证**轨道**不被内容撑宽，对内容溢出无效。
 *
 * 判定口径（三档语义与 `useWindowClass` / `gridColumnsOf` 完全一致：
 * compact 1 / medium 2 / expanded 3）：
 * - 档位**改由容器宽度**决定（容器 = 网格自身宽度，由 ResizeObserver 观测），不再看窗口；
 * - 档位给出该宽度下的**列数上限**，再逐列降档：只要
 *   `列宽 = (容器宽 - gap × (列数 - 1)) / 列数 < 卡片最小内容宽` 就减一列。
 *
 * 为什么选「降档」而不是「缩内容」：卡片里的 6 个头像是 36px 的定尺头像（跨档视觉一致，
 * 不随档位缩放），缩内容只能靠压缩头像或换行 —— 压缩会牺牲可读性且各端形态分叉，
 * 折行会在宽屏把一行的阵容拆成两行（信息密度崩）。少一列只是列表变长，卡片本身完整可读。
 * 折行仅作**兜底**保留在卡片头像行上（窄于一列最小宽时才触发，见 TeamListPage）。
 *
 * ✅ 符合 L1-006（数据驱动自适应）、L3-005（响应式布局）、L2-004（可脱离平台独立单测）
 */
import { breakpoints, spacing } from '../theme/tokens';

/** 分档名（与 `WindowClass` 同名同义，但这里的输入是**容器**宽度，不是窗口宽度） */
export type CardGridTier = 'compact' | 'medium' | 'expanded';

/** 各档列数（与 `gridColumnsOf` 同一映射，语义单一真相源） */
const TIER_MAX_COLUMNS: Record<CardGridTier, number> = {
  compact: 1,
  medium: 2,
  expanded: 3,
};

/**
 * 卡片最小内容宽默认值（px）。
 *
 * 不是设计令牌（令牌域是颜色 / 间距 / 圆角 / 字体），而是**卡片内容结构推出来的硬下限**：
 * 6 槽小头像行（6×36 + 5×2 = 226）+ 右栏动作带（删除 36 + 间距 4 + 共鸣魔法 40 = 80）
 * + HarmonyCard 左右内边距（16×2 = 32）≈ 338 ⇒ 取 340 留 2px 抗字体差异。
 *
 * 卡片结构不同的列表应显式传 `minCardWidth`（如 TeamListPage 按其卡片实测传 348），
 * 本默认值只服务「未声明者仍是安全值」的六处既有复用（禁止各页自写同义 grid，L2-011 / L1-016）。
 */
export const CARD_GRID_DEFAULT_MIN_CARD_WIDTH = 340;

export interface CardGridColumnOptions {
  /** 网格列间距（px）；默认 `spacing.sm`，与 `ResponsiveCardGrid` 的 gap 默认值同源 */
  gap?: number;
  /** 卡片最小内容宽（px）；默认 [CARD_GRID_DEFAULT_MIN_CARD_WIDTH] */
  minCardWidth?: number;
}

/**
 * 容器宽度 → 分档（阈值取设计令牌 `breakpoints`：tablet 600 / desktop 840）。
 * 与 `useWindowClass` 的三档边界相同，因此「窗口 = 容器」时行为与既有实现一致。
 */
export function cardGridTierOf(containerWidth: number): CardGridTier {
  if (containerWidth < breakpoints.tablet) return 'compact';
  if (containerWidth < breakpoints.desktop) return 'medium';
  return 'expanded';
}

/** 列宽浮点比较容差（避免 1060-16)/3 这类除法的尾差把「刚好放得下」判成放不下） */
const WIDTH_EPSILON = 1e-6;

/**
 * 容器宽度 → 列数（1 / 2 / 3）。
 *
 * @param containerWidth 网格容器内容宽（px；非有限值 / ≤0 视为未测量，返回 1）
 * @param options gap 与卡片最小内容宽（不传取令牌 / 默认常量）
 */
export function cardGridColumns(containerWidth: number, options: CardGridColumnOptions = {}): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 1;
  const gap = options.gap ?? spacing.sm;
  const minCardWidth = options.minCardWidth ?? CARD_GRID_DEFAULT_MIN_CARD_WIDTH;
  const maxColumns = TIER_MAX_COLUMNS[cardGridTierOf(containerWidth)];
  for (let columns = maxColumns; columns > 1; columns -= 1) {
    const columnWidth = (containerWidth - gap * (columns - 1)) / columns;
    if (columnWidth + WIDTH_EPSILON >= minCardWidth) return columns;
  }
  // 连一列都放不下：仍返回 1（容器自身比卡片还窄时由卡片内部兜底，不能返回 0 列把内容藏掉）
  return 1;
}
