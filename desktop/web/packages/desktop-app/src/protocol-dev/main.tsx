// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 协议开发者视图入口（protocol-dev.html 专属，ADR-213 · 2026-10-29）。
 *
 * 独立于主应用 main.tsx：不引 offlineApiGate / 路由 / 壳层，仅根组件（对齐
 * vision-debug/main.tsx 先例）。ADR-095 口径：本窗 = 纯视图——数据全部来自 Rust 命令
 * （`protocol_dev_tail` / `protocol_dev_frame_detail` / `assistant_protocol_dev_caches`），
 * **禁止 import 任何生产模块**（protocolTruthFeed / poller / assistantCapture 等）。
 */
import { createRoot } from 'react-dom/client';
import ProtocolDevRoot from './ProtocolDevRoot';

const rootEl = document.getElementById('protocol-dev-root');
if (!rootEl) throw new Error('Protocol dev root element not found');

createRoot(rootEl).render(<ProtocolDevRoot />);
