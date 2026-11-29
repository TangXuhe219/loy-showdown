/**
 * 队伍三子页右下角浮球组（2026-11-22 用户定稿形态，本批落码）。
 *
 * 定稿口径（用户 2026-11-22 拍板，样品 `home-layout-preview.html` 屏④⑤⑥）：
 * - 三子页（精灵配置 / 阵容配置 / 阵容广场）右下角均为 **40px 圆球**，与全局「回到顶部」
 *   浮球同尺寸（`BackToTopFab.FAB_SIZE`）；圆球右距 20 与之同列；
 * - **新建不展开**：不做展开式 FAB，动作直接平铺成纵排圆球（间距 8）；
 * - 阵容配置 = 三颗（扫描截图导入 / 导入阵容码 / 新建队伍），其余两页各一颗（+）；
 * - 主操作（`+`）恒在**最底**（拇指可达），主色实心；次级动作为 surface 底 + 主色图标。
 *
 * 与全局浮球的避让契约（勿删）：
 * - `data-floating-anchor`：`BackToTopFab` 显示时探测所有锚点的最高上沿并把自己堆到其上方，
 *   本组件不标则两者会重叠（见 BackToTopFab 注释「避让说明」）；
 * - 底距引用外壳 CSS 变量 `--loy-bottom-inset`（移动端 = 底栏高度 / 桌面端 0），把浮球抬到
 *   移动端 BottomNav 之上——固定定位相对视口，不随外壳 `<main>` 被顶起。
 *
 * ✅ 符合 L1-007（尺寸/颜色/阴影取令牌与本文件常量，无散落硬编码）、L2-011（三页共用一份实现）
 */
import type { ReactNode } from 'react';
import { colors, shadows } from '@loyshowdown/shared-ui';

/** 浮球边长（px）：与 `BackToTopFab` 的 FAB_SIZE 同值，两处须一起改 */
const FAB_SIZE = 40;
/** 圆球右距（px）：与 `BackToTopFab` 的 FAB_RIGHT 同值，保证同列 */
const FAB_RIGHT = 20;
/** 纵排间距（px，样品定稿值） */
const FAB_GAP = 8;
/** 与移动端底栏 / 安全区的最小底距（px，与其余页面级浮窗先例一致） */
const FAB_BASE_BOTTOM = 24;

export interface PageFabAction {
  /** 稳定键：React key + `data-testid` 后缀 */
  key: string;
  /** 无障碍名 / 悬停提示 */
  label: string;
  /** 图标元素（尺寸由调用方给：主操作 19 / 次级 18，对齐样品定稿） */
  icon: ReactNode;
  /** 主操作（主色实心）；每页应恰有一颗，且放在动作数组最末 = 渲染在最底 */
  primary?: boolean;
  /**
   * 显式 `data-testid`（可选）：迁移前头部按钮已有 testid 的，沿用旧值以免打断既有
   * 验证判据 / 浏览器 harness（如 `builds_create`、`scan_entry_button`）。
   */
  testId?: string;
  onClick: () => void;
}

export function PageFabStack({
  actions,
  testIdPrefix = 'page_fab',
}: {
  /** 自上而下的动作列表；主操作放最末一颗 */
  actions: PageFabAction[];
  /** `data-testid` 前缀（默认 `page_fab`，如 `page_fab_new_team`） */
  testIdPrefix?: string;
}) {
  if (actions.length === 0) return null;
  return (
    <div
      data-floating-anchor
      style={{
        position: 'fixed',
        right: FAB_RIGHT,
        bottom: `calc(${FAB_BASE_BOTTOM}px + var(--loy-bottom-inset, 0px))`,
        zIndex: 190,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: FAB_GAP,
      }}
    >
      {actions.map((action) => (
        <button
          key={action.key}
          type="button"
          data-testid={action.testId ?? `${testIdPrefix}_${action.key}`}
          aria-label={action.label}
          title={action.label}
          onClick={action.onClick}
          style={{
            width: FAB_SIZE,
            height: FAB_SIZE,
            padding: 0,
            borderRadius: '50%',
            border: action.primary ? 'none' : `1px solid ${colors.border}`,
            background: action.primary ? colors.primary : colors.surface,
            color: action.primary ? colors.onPrimary : colors.primary,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            boxShadow: shadows.md,
          }}
        >
          {action.icon}
        </button>
      ))}
    </div>
  );
}
