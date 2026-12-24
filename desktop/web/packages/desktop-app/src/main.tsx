/// <reference types="vite/client" />

/**
 * 桌面 App 入口
 *
 * 初始化流程：
 * 1. i18n 初始化（@web/i18n，供复用页 useTranslation，与 Web 同源文案；副作用导入）
 * 2. 离线 API 闸门（./lib/offlineApiGate，副作用导入；必须先于 ./App，见模块头注释）
 * 3. 队伍持久化迁移（C1，ADR-005 §3.4）：Tauri 环境先 load_teams 合并播种 localStorage 镜像，
 *    再挂载 React（TeamList 等首帧同步读镜像即得完整数据）；非 Tauri 同步返回、行为不变
 * 4. 助手配置文件镜像播种（批9C，assistant.json 三键）→ 播种完成后同步 Rust 热键
 * 5. 服务端连通性自动检测启动（2026-10-28：地址固定，不再有网关配置/播种）
 * 6. 挂载 Router + App
 *
 * 说明：桌面端为离线核心子集（ADR-005），无 Web 版本探针 / Service Worker / PWA。
 * 主题初始化（data-theme 首帧防闪）在 App 内完成。
 *
 * ✅ 符合 L1-001~003（UI 层仅渲染，持久化初始化经适配层收口）、L1-009（不在渲染入口创建大对象）
 */
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { StrictMode } from 'react';
import '@web/i18n';
// W23（2026-09-09）：文章正文富文本排版 CSS（对齐 web main.tsx:22；ArticleDetailPage
// .article-content 容器依赖此样式，此前桌面缺导入导致 /articles/:id 正文裸排版）
import '@web/styles/article-content.css';
import './lib/offlineApiGate';
// 2026-10-28：服务端地址固定（不再有网关配置/播种），仅清理旧版本遗留的本机配置键；
// 连通性改为自动探测（serverHealth：启动首探 + 每 60s + 聚焦/断网恢复补探）。
import { clearLegacyGatewayConfig } from './lib/gatewayConfig';
import { startServerHealthMonitor } from './lib/serverHealth';
// 批9C-1/9C-2（2026-09-10）：助手三键文件镜像（assistant.json）启动播种 + 播种后同步 Rust。
// 必须在 render 门内 await：App 挂载即同步读 isOnboarded（引导跳转判定），播种晚于挂载会
// 误跳引导页；syncAssistantConfigToRust 也已并入本函数链尾（原模块顶层 fire 会在清缓存后
// 抢在播种前用默认热键注册 Rust）。
import { initAssistantPersistence } from './lib/assistantPersistence';
import { initTeamPersistence } from './lib/tauriTeamPersistence';
// 批10B-5（2026-09-10）：助手域后台常驻挂载（自动循环热键 toggle 监听 + 模板热更首触发 +
// 浮窗确认纠正帧 relay + 样本贡献器单例）。原先仅 /assistant/scan 页挂载，冷启动未访问
// 扫描页时热键 toggle 广播丢失；本挂载在 9C 播种门完成后执行，不改变 render 门时序。
// 2026-12-01（ADR-438 D1）：beta 闸退役 ⇒ 后台服务恢复**无条件**挂载（助手 = 平台能力，
// 离线可用）；开发者模式（ADR-323）改由 `startDevGate` 单独播种。
import { startAssistantBackgroundServices } from './lib/assistantBackgroundBoot';
// 2026-12-25 B 轨数据回流：对局决策数据自动后台上传（登录+政策同意+上传总开关时消费本地游标）
import { startDecisionTraceUploader } from './lib/decisionTraceUploader';
// 2026-12-25：对局结束反馈抽样可读取本局 human vs 模型分歧回合（主窗内存 -> 共享反馈问题挑选）
import { recentDecisionDivergenceTurns } from './lib/decisionSampler';
import { setPostBattleDivergenceProvider } from '@web/service/postBattleFeedback';
// #75：AI 军师档位跨窗同步（主窗侧）——真相在 Rust，主窗 / 浮窗不共享 localStorage。
import { installAdvisorModeBridge } from './lib/advisorModeHost';
// ADR-460 P3：军师 LLM 管线归主窗（决策点驱动 / 档案预载 / 每点至多一次请求 / 审计主窗化）。
// 浮窗只渲染 DTO；容器必须活在主窗长生命周期上下文（hold wasm 会话与模型档案）。
import { installAdvisorLlmPipeline, reportAdvisorLlmInstallFailure } from './lib/advisorLlmPipeline';
import { startDevGate } from './lib/devGate';
import { installTauriThemeIO } from './lib/tauriThemeIO';
import { installScanImageBridge } from './lib/scanImageBridge';
// W8 G2（2026-09-08）：ToastProvider 挂根（对齐 web main.tsx:35）。此前仅 SettingsPage 等页
// 内局部包裹，HomePage 等页 useToast 静默降级（console.warn）；挂根后全树 toast 可见，
// 页内局部包裹（SettingsPage/assistant 三页）为嵌套 Provider，功能不受影响、留待对应会话收敛。
import { ToastProvider } from '@loyshowdown/shared-ui';
import App from './App';

const root = document.getElementById('root');
if (!root) throw new Error('Root element not found');

// #75：军师档位桥接（窗口级，一次装好）：本窗里任何组件调 writeAdvisorMode 都转交 Rust 落盘 + 广播；
// 持续镜像 Rust 广播（浮窗里的快捷切换也回到本窗）；Rust 侧还没记录、而本窗 localStorage 里有显式选择
// ⇒ 替用户交上去（升级后已有选择不丢）；并裁决浮窗报来的旧选择。
// 放在模块顶层、不等持久化初始化：转交写入全靠它，晚装一会儿 = 那段时间里的切档进不了 Rust，
// 之后还会被「以 Rust 为准」改回去。它只读写 localStorage 与两条 Rust 命令，不依赖初始化。不阻塞渲染。
void installAdvisorModeBridge('main');
// ADR-460 P3：LLM 管线容器（主窗常驻）——订阅决策点 / 建议进度，触发 / 中止 / 审计 / 广播 DTO。
// 只读写事件与 store，不阻塞渲染；模块内部懒加载 Tauri / wasm / 档案 API。
// 安装失败（无常驻 Tauri / 模块缺失）不影响本地军师与预估（F9 降级），但必须留痕。
void installAdvisorLlmPipeline().catch((err) => {
  const reason = err instanceof Error ? err.message : String(err);
  console.warn('[advisor-llm] 管线容器安装失败，AI 讲解不可用（本地军师不受影响）', err);
  // 显式降级：assistant.log 留痕 + DTO 广播，浮窗不再永久停在「正在检查…」。
  void reportAdvisorLlmInstallFailure(reason);
});

// W11 J5：队伍迁移与助手播种并联（网关配置已固定，无需初始化）。
// 批9C-2：initAssistantPersistence 加入 render 门（内部链尾调 syncAssistantConfigToRust，
// 原顶层 fire 与播种的竞态见上方 import 注释）。
void Promise.all([initTeamPersistence(), initAssistantPersistence()]).finally(() => {
  // 2026-10-28：清理旧网关配置键 + 启动服务端连通性自动检测（不阻塞渲染）。
  clearLegacyGatewayConfig();
  // ADR-274 A13：主题导入/导出走系统对话框（非 Tauri 环境空操作 → 回落 Web 实现）
  installTauriThemeIO();
  // 2026-11-20 Windows 扫图批：注册扫图平台桥（图片落临时文件 + PP-OCRv5 单行 OCR；
  // web-app 只持接口，浏览器态不注册 → 扫图入口按「不支持」隐藏，L1-012）。
  installScanImageBridge();
  startServerHealthMonitor();
  // 2026-12-01（ADR-438 D1）：助手后台服务无条件启动（不再有 beta 资格门）；
  // 开发者模式（ADR-323）按账号角色单独下发，离线一律关闭。
  startAssistantBackgroundServices();
  // 2026-12-25：决策数据自动上传轮询（每 30s + online；无登录/未同意/开关关时静默跳过）
  startDecisionTraceUploader();
  // 2026-12-25：注册实时分歧回合读取器（本局采样器内存；Web 未注册时反馈问题回退总结/记录锚点）
  setPostBattleDivergenceProvider(() => recentDecisionDivergenceTurns());
  startDevGate();
  createRoot(root).render(
    // W19/Q2（2026-09-09）：恢复 StrictMode（双开回归通过，带两条前置）。
    // 历史：W4 关闭是因为开发态 effect 双调用让对局 WS 连两断一，命中当时 referee 的
    // 「Ready 断线=删房」误删分支；该服务端前置由 W13 落地（a117a9a3），房间不再误删。
    // 但 StrictMode 的 mount→cleanup(close)→mount 双连在「对局中刷新」场景仍会先撞
    // evt_error(reconnect_failed)（陈旧 close 与新连接在服务端槽位绑定上竞态，referee
    // 槽位无连接代次校验），在早先树上直接 reset+踢回匹配页＝回归不过；W16 会话补的
    // reconnect_failed 30s 宽限窗（首拒视为瞬态不立即弹回）落地后复测通过：刷新后
    // 自动重连成功（「已重新连接，第 X 回合恢复」），对手侧见断线→回归，出招/结算正常。
    // 维持恢复的两条前置：W13 房间守卫 + W16 宽限窗，两者任一回退都可能复发；
    // 残留小瑕疵：刷新方战斗日志多「连接错误/房间不存在或无法重连」两行（无功能影响）。
    <StrictMode>
      <BrowserRouter>
        {/* W8 G2：ToastProvider 挂根，App 全树 useToast 可用（LoginBadge 退出反馈、各页 toast） */}
        <ToastProvider>
          <App />
        </ToastProvider>
      </BrowserRouter>
    </StrictMode>,
  );
  // ADR-449 D4：通知 Rust「前端入口已执行」——15s 未上报 ⇒ Rust 判定白屏并 reload 一次。
  // 只做就绪信号，不携带业务（Rust 侧只写 trace/日志）。
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('assistant_webview_ready', { label: 'main' }))
    .catch(() => {});
});
