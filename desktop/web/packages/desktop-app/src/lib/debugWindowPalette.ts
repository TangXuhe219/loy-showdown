// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 调试窗共用暗色调色板（ADR-098 视觉对账窗 / ADR-213 协议开发者视图）。
 *
 * 为什么不走 `tokens.css`：调试窗是**独立 HTML 入口**（无壳层主题体系、无 i18n 壳、无路由），
 * 与浮窗/调试窗同源固定暗色是既有决策（见 `vision-debug.html` 头注释与 ADR-098）。
 * 提到本文件是为了**不复制第二份颜色常量**（L1-016 / L2-011）——两个调试窗共用同一份。
 */
export const DEBUG_PALETTE = {
  panel: 'rgba(31, 41, 51, 0.94)',
  card: '#1E2A3A',
  cardBorder: '#3A4A63',
  rowBg: '#263548',
  text: '#E8EDF2',
  textBody: '#B7C2D6',
  textDim: '#9AA7B4',
  brand: '#4FA3F7',
  warn: '#F0C94A',
  danger: '#E05A5A',
  good: '#5CB85C',
} as const;

export type DebugPalette = typeof DEBUG_PALETTE;
