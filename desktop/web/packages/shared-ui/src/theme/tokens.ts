/**
 * Design tokens 手写消费层（匀色/莫兰迪视觉体系）。
 *
 * 数据勿手改：全部令牌值来自 ./tokens.generated.ts（由 tools/gen_tokens.py
 * 从 packages/design-tokens/tokens.json v1.7 自动生成，ADR-046）。
 * 本文件只保留：re-export（消费方导入路径不变）+ tint 派生工具。
 *
 * 消费结构（v1.7 起收敛为生成链）：
 * - tokens.json（唯一真相源）→ gen_tokens.py → tokens.generated.ts（TS 数据）
 *   + index.html 标记区（--loy-* 颜色变量，浅/暗随 data-theme 切换）
 *   + Tokens.kt（Android）/ tokens.css（规范产物）/ Tokens.ets（鸿蒙预留）；
 * - 改视觉 → 先改 tokens.json → python tools/gen_tokens.py → 提交（checkpoint 脚本自动保鲜）。
 *
 * 历史要点：2026-09-09 状态色变量化（var() 随主题切换）；2026-09-18 手工补齐
 * v1.6 三组遗漏；2026-09-19 生成链落地，暗色 5 键（error/success/accent/warning/
 * secondary）从「对齐冻结 Flutter app_colors.dart 的手抄值」收敛为 tokens.json
 * colorsDark 权威值，并补齐 warningBg/errorBg 等暗色缺口（详见 ADR-046）。
 *
 * ✅ 符合 L1-007（禁止硬编码配置）、L1-008（tokens.json 单一真相源 → 生成产物 → 平台引用）
 */
export * from './tokens.generated';

/**
 * 给颜色叠不透明度底色（替代旧 `${color}1a` 十六进制透明度拼接）。
 *
 * 颜色值为 CSS var() 表达式后，`${color}1a` 会产出 `var(--x,#hex)1a` 这类
 * 非法声明被浏览器整条丢弃（底色透明，AL 会话已在 primary 系实证同一坑），
 * 2026-09-09 状态色变量化时统一迁移到 color-mix（hex 字面量与 var() 均合法）。
 * @param color 任意 CSS 颜色（var() 表达式或 hex 字面量）
 * @param pct 不透明度百分比 0-100（旧 hex 后缀换算：14→8、18→9、1a→10、1f→12、26→15、2e→18、33→20、40→25、4d→30、55→33、66→40、80→50）
 */
export function tint(color: string, pct: number): string {
  return `color-mix(in srgb, ${color} ${pct}%, transparent)`;
}
