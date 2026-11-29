/**
 * 视觉对账调试窗入口（vision-debug.html 专属，ADR-098 · 2026-10-11）。
 *
 * 独立于主应用 main.tsx：不引入 offlineApiGate / 路由 / 壳层布局，仅 i18n + 根组件
 * （照 overlayMain 先例）。ADR-095 口径：本窗 = 纯视图——数据全部来自
 * `vision_debug_tail` 命令轮询（Rust 尾缓存，主窗是唯一写入者），**禁止 import 任何
 * 生产模块**（protocolTruthFeed / poller / visionTrace 等——防 F-39 双实例形态复辟）。
 */
import { createRoot } from 'react-dom/client';
import '@web/i18n';
import VisionDebugRoot from './VisionDebugRoot';

const rootEl = document.getElementById('vision-debug-root');
if (!rootEl) throw new Error('Vision debug root element not found');

createRoot(rootEl).render(<VisionDebugRoot />);
