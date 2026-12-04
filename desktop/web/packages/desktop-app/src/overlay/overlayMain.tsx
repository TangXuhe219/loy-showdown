// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * 悬浮助手浮窗入口（overlay.html 专属，W7/E1）。
 *
 * 独立于主应用 main.tsx：不引入路由 / 壳层布局，仅 i18n（复用 @web/i18n 键，
 * win_overlay_* 命名空间）+ 浮窗根组件。
 *
 * 2026-10-15：**引入 offlineApiGate（仅传输层，必须首行 import）**——浮窗本就有
 * BYOK 讲解 / 热门配置 / 模型档案三条 HTTP 链（ADR-071 S1/S4），但网关桥
 * `__LOY_GATE_API_BASE__` 只在主窗安装 ⇒ 浮窗 fetch/axios 打到 tauri 本地源全灭，
 * 且被「热门配置静默降级」掩盖成「未配置模型档案」误导文案（V53 fetch 出口当年
 * 只修了主窗）。网关桥是 URL/传输解析、非状态生产者，不违反浮窗纯视图红线。
 *
 * ADR-095 D4（2026-10-11）：**浮窗生产者退役**——不再 ensureProtocolTruthFeed()。
 * V42 时代的理由（「浮窗 getProtocolTruth() 恒空」）已随 F-78 显示改读 DTO 消亡；
 * 本地轮询实例在浮窗回合机无 wasm 恒死（F-78 根因）且造成双窗日志重复（F-75e）。
 * 现架构：主窗 = 唯一协议真值生产者；浮窗 = 纯视图（DTO/载荷 + 用户事件回传）。
 */
import '../lib/offlineApiGate';
import { createRoot } from 'react-dom/client';
import '@web/i18n';
// ADR-206 B2：推断页样式（--ov-* 变量定义在 overlay.html :root，与主题常量 C 同源语义）。
import './inferencePage.css';
import OverlayRoot from './OverlayRoot';

// ADR-291 §九 诊断：把浮窗内的 JS 错误与挂载事实写进助手日志。
// 背景：实机「面板显示不出来」时，window 可见但内容为空白，无法从 Rust 日志区分
// 「React 没挂载（资源/JS 失败）」与「挂载了但没内容」。
const overlayDiag = (message: string) => {
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('assistant_diag_log', { scope: 'overlay-js', message }))
    .catch(() => {});
};
window.addEventListener('error', (event) => {
  overlayDiag(`error: ${event.message} @ ${event.filename}:${event.lineno}`);
});
window.addEventListener('unhandledrejection', (event) => {
  overlayDiag(`unhandledrejection: ${String((event as PromiseRejectionEvent).reason).slice(0, 200)}`);
});
overlayDiag(`overlay-mount url=${location.href} hash=${location.hash}`);
// ADR-449 D4：浮窗前端入口已执行 ⇒ 通知 Rust 就绪（15s 未上报 ⇒ 判定白屏并 reload 一次）。
void import('@tauri-apps/api/core')
  .then(({ invoke }) => invoke('assistant_webview_ready', { label: 'overlay' }))
  .catch(() => {});

// 2026-10-30 鬼面板清算：开发期写进本 profile 的两个键会长期残留——
// `hudPreviewVariant` 让预览通道持续注入 mock 载荷并把档位翻成 hud（真载荷被丢、
// 「无对局也弹面板」「数据不刷新」皆由此来）；旧 `panelForm` 键在档位下沉 Rust 单源后
// 只剩误导。两者均为开发专用，任何用户都不该有 ⇒ 挂载前无条件清除（自愈式）。
try {
  localStorage.removeItem('loyshowdown_desktop_assistant.hudPreviewVariant');
  localStorage.removeItem('loyshowdown_desktop_assistant.overlay.panelForm');
} catch {
  /* 存储不可用：跳过（键不存在即无影响） */
 }

const rootEl = document.getElementById('overlay-root');
if (!rootEl) throw new Error('Overlay root element not found');

// ADR-223（2026-10-30 实机）：透明浮窗的 WebView2 在部分环境下**首个合成帧为空白且不自行恢复**；
// 实测在 React 挂载**之前**写入一个真实可见的小方块即可稳定触发首绘（挂载之后写无效）。
// 这里用 2x2 深色块：视觉上等同不存在，但足以促成一次真实绘制提交。
document.body.insertAdjacentHTML(
  'beforeend',
  '<div aria-hidden="true" style="position:fixed;left:0;top:0;width:2px;height:2px;background:#000;pointer-events:none;z-index:-1"></div>',
);

createRoot(rootEl).render(<OverlayRoot />);
