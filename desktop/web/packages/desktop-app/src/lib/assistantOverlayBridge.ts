/**
 * 悬浮助手浮窗 · 主窗侧事件桥（W7/E1，W32 扩展浮窗域骨架）。
 *
 * 职责（对照 Flutter FloatingBattleService 的推送/回调语义，通道映射表见 Rust assistant_overlay.rs）：
 * - 主窗 → 浮窗：pushBattleState / hideBattleOverlay / showLineupPanel / hideLineupPanel /
 *   showWhoFirstPanel / hideWhoFirstPanel / showBriefNote（emit 全局事件 + Tauri 命令）
 * - 浮窗 → 主窗：userAction / lineupConfirmed / lineupCanceled / analyzeLineup /
 *   whoFirstSelected / whoFirstClosed 转发给订阅者（onXxx 订阅制，对齐 service.onXxx 回调注册）
 * - 浮窗就绪（ready）→ 重推最近一次战斗状态/首发面板/谁先手载荷（对齐 requestInitialState，
 *   防浮窗启动早于首推丢帧）
 * - 启动时把 localStorage 的目标进程名/热键设置同步到 Rust（syncAssistantConfigToRust）
 *
 * 使用方：/assistant、/assistant/scan、引导页等助手域包装页在挂载时调用
 * `startAssistantOverlayBridge()`（幂等，非 Tauri 环境空操作）。
 * W38 7A-6：本文件全部推送/订阅导出均先懒启动事件桥——对局页（本地/在线）无需
 * 显式挂桥，首个 pushBattleState/onOverlayAction 调用即自愈闭环。
 * 战斗状态生产端：本地对局经 assistantBattleMirror（vite shim），在线对局挂
 * OnlineBattlePage 事件流侧（W42 落地后由 W38 相位2 接入，均走 pushBattleState 入口）。
 */
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import {
  EV_OVERLAY_BATTLE_HIDE,
  EV_OVERLAY_BATTLE_STATE,
  EV_OVERLAY_BRIEF_NOTE,
  EV_OVERLAY_LINEUP_ANALYZE,
  EV_OVERLAY_LINEUP_CANCEL,
  EV_OVERLAY_READY,
  EV_OVERLAY_USER_ACTION,
  EV_OVERLAY_WHO_FIRST_CLOSED,
  EV_OVERLAY_WHO_FIRST_SELECTED,
  diagLog,
  isTauri,
  syncAssistantConfigToRust,
} from './assistantCapture';
// F-84（2026-10-16）：真实战斗卡推送 ⇒ 关闭本局首发面板窗口（单点置位；见函数内注释）
import { closeLineupPanelWindow } from './lineupPanelGate';
// F-84 步骤 2（2026-10-16 用户拍板「带纪元的显示会话 + 显示/记账分离」）：显示会话单一权威
import {
  getDisplayEpoch,
  isDisplaySessionOpen,
  stampDisplayEpoch,
} from './assistantDisplaySession';

/** `pushBattleState` 选项：`origin:'assistant'` = 助手链生产载荷（受显示会话闸门约束）。 */
export interface PushBattleStateOptions {
  origin?: 'assistant';
}

/** userAction 载荷（浮窗回传的 JSON 字符串，对齐 Mirror.handleUserAction 入参） */
export type OverlayActionHandler = (actionJson: string) => void;

/** 前台检测结果（Rust start_foreground_detector 广播；active = 目标游戏或本应用持前台） */
export const EV_ASSISTANT_FOREGROUND = 'loy:assistant:foreground';

/** 悬浮球点击复显（Rust overlay_reopen_battle 广播；浮窗据此越过前台门禁强制渲染战斗卡） */
export const EV_OVERLAY_REOPEN = 'loy:overlay:reopen';
/** 无载荷回传（取消/关闭类） */
type VoidHandler = () => void;

let started = false;
/** 最近一次推送的战斗状态（浮窗就绪重推用；null = 无有效状态） */
let lastBattleState: string | null = null;
/** 最近一次首发面板载荷（state=loading/result/error/lead_analysis JSON；重推用） */
let lastLineupPayload: string | null = null;
/** 首发面板载荷推送时刻（浮窗就绪补帧的时效门禁；见 LINEUP_RESURRECT_TTL_MS） */
let lastLineupAt = 0;
/**
 * 首发面板载荷「复活」时效（ms）：浮窗就绪补帧时，超过该时长仍残留的首发载荷不再重推。
 *
 * 背景（D 缺陷「进入战斗后又弹一次首发界面、且 12 槽全错」）：`EV_OVERLAY_READY` 过去无条件重推
 * `lastLineupPayload`，一旦载荷因异常路径未被 `hideLineupPanel()` 清空（invoke 失败 / 页面重挂），
 * 就会在战斗阶段把「已过期窗口的首发识别结果」原样复活。首发窗口本身很短（点球 → 入场 ≈ 1 分钟内），
 * 超时载荷已无意义 ⇒ 只做 UI 时效兜底，不承担「是否仍在首发场景」的业务判定（后者归
 * `lineupPanelGate` 的 `isLineupPanelShownForThisSession` 跨链路一次性门禁）。
 */
const LINEUP_RESURRECT_TTL_MS = 60_000;
/** 最近一次谁先手载荷（{myMayDie,enemyMayDie} JSON；重推用） */
let lastWhoFirstPayload: string | null = null;
let actionHandler: OverlayActionHandler | null = null;
let lineupCancelHandler: VoidHandler | null = null;
let analyzeLineupHandler: OverlayActionHandler | null = null;
let whoFirstSelectedHandler: OverlayActionHandler | null = null;
let whoFirstClosedHandler: VoidHandler | null = null;
let unlisteners: UnlistenFn[] = [];

/** 启动事件桥（幂等；非 Tauri 环境空操作）。页挂载时调用一次即可。 */
export function startAssistantOverlayBridge(): void {
  if (started || !isTauri()) return;
  started = true;
  void syncAssistantConfigToRust();

  // 浮窗就绪 → 重推最近状态（对齐 requestInitialState 补帧语义）
  void listen(EV_OVERLAY_READY, () => {
    // F-84 步骤 2：补帧属助手链 ⇒ 标 assistant 来源（无显示会话时丢弃；热重启后由主窗
    // `EV_OVERLAY_READY → notifyState()` 回推运行态 + 下一条真实载荷自愈）。
    if (lastBattleState) void pushBattleState(lastBattleState, { origin: 'assistant' });
    // 首发载荷带时效门禁：过期载荷不复活（防「进入战斗后又弹首发」，见 LINEUP_RESURRECT_TTL_MS）
    if (lastLineupPayload && Date.now() - lastLineupAt < LINEUP_RESURRECT_TTL_MS) {
      void showLineupPanel(lastLineupPayload);
    } else if (lastLineupPayload) {
      lastLineupPayload = null;
    }
    if (lastWhoFirstPayload) void showWhoFirstPanel(lastWhoFirstPayload);
  }).then((un) => unlisteners.push(un));

  // 浮窗 userAction → 转发订阅者（生产端未接入时安全丢弃）
  void listen<{ json: string }>(EV_OVERLAY_USER_ACTION, (event) => {
    const json = event.payload?.json;
    if (typeof json === 'string' && actionHandler) {
      actionHandler(json);
    }
  }).then((un) => unlisteners.push(un));

  // 浮窗首发面板回传两通道（确认=分析 / 取消）；原 lineupConfirmed 通道已按
  // Android MainActivity :528-533 废弃（首发预测 ≠ 首发选择，以战斗首帧头像校准为准）。
  void listen(EV_OVERLAY_LINEUP_CANCEL, () => {
    lineupCancelHandler?.();
  }).then((un) => unlisteners.push(un));

  void listen<{ json: string }>(EV_OVERLAY_LINEUP_ANALYZE, (event) => {
    const json = event.payload?.json;
    if (typeof json === 'string' && analyzeLineupHandler) analyzeLineupHandler(json);
  }).then((un) => unlisteners.push(un));

  // 浮窗谁先手回传两通道（选择/关闭）
  void listen<{ json: string }>(EV_OVERLAY_WHO_FIRST_SELECTED, (event) => {
    const json = event.payload?.json;
    if (typeof json === 'string' && whoFirstSelectedHandler) whoFirstSelectedHandler(json);
  }).then((un) => unlisteners.push(un));

  void listen(EV_OVERLAY_WHO_FIRST_CLOSED, () => {
    whoFirstClosedHandler?.();
  }).then((un) => unlisteners.push(un));
}

/** 停桥（页卸载按需调用；会话级单例下通常无需调用） */
export function stopAssistantOverlayBridge(): void {
  unlisteners.forEach((un) => un());
  unlisteners = [];
  started = false;
  // 2026-09-18：随桥一并丢弃补帧载荷——开新会话时旧载荷不得复活（D 缺陷「进入战斗后又弹首发」
  // 的次要放大器；主因修复见 lineupPanelGate 的跨链路一次性门禁）。
  lastBattleState = null;
  lastLineupPayload = null;
  lastLineupAt = 0;
  lastWhoFirstPayload = null;
}

/** 推送战斗状态镜像到浮窗并显示（对齐 pushBattleOverlayState + showBattleOverlay） */
export async function pushBattleState(json: string, opts?: PushBattleStateOptions): Promise<void> {
  startAssistantOverlayBridge();
  // F-84 步骤 2 · 显示会话闸门（用户口径 2026-10-16「数据到达不得自行开视图」）：
  // 助手链载荷（mirror 镜像/协议专用卡/视觉战场/识别链）在**无显示会话**时一律丢弃——
  // 显示会话唯一入口 = 用户点球开局（`openDisplaySession`），结束（结算/停止/新局边界）即关。
  // 非 assistant 来源（本地 AI 对战页 / 扫描页手动推送）不受此闸门约束（不属助手会话语义）。
  if (opts?.origin === 'assistant' && !isDisplaySessionOpen()) {
    diagLog('overlay', '推送丢弃：无显示会话（未点球入场 · F-84 闸门）');
    return;
  }
  // F-84 步骤 2 · 纪元盖戳（所有来源统一）：浮窗丢弃**旧纪元**载荷——关一次即作废此前一切
  // 载荷（在飞载荷随之失活），取代 turn>3 陈旧卡拒收 / 60s·90s TTL 复活等时序补丁。
  const stamped = stampDisplayEpoch(json);
  // F-84（2026-10-16）：**真实战斗卡推送 = 本局首发窗口结束**（唯一置位点）——防「卡先到、
  // 面板后到」把面板推成不可见态并置位一次性门禁，导致本局面板永久不可达（实机 17:24:51）。
  // 注意全部真实卡生产端都经本函数（引擎镜像/协议专用/视觉战场/扫描页），边界清屏已改走
  // hide 通道不在此列（见 assistantBattleMirror `clearBattleCardForBoundary`）。
  lastBattleState = stamped;
  closeLineupPanelWindow();
  if (!isTauri()) return;
  // W38 7A-7 双通道统一：battle-state 也走 Rust 命令（emit 载荷），与
  // showLineupPanel/showWhoFirstPanel 同构；不再主窗侧 emit + overlay_show 两段式。
  // 2026-09-16 收敛：窗口显隐**不再由本桥驱动**（原 catch 兜底里的 stray `overlay_show`
  // 会与浮窗 `OverlayRoot.syncWindow` 的隐藏结论竞态），仅推载荷，显隐交 syncWindow 单一真相源。
  try {
    await invoke('overlay_push_battle_state', { json: stamped });
  } catch {
    // 旧壳（命令未注册）兜底回退纯事件通道，保持 dev 纯浏览器外可用
    await emit(EV_OVERLAY_BATTLE_STATE, { json: stamped });
  }
}

/**
 * 隐藏浮窗中的战斗浮层（对齐 hideBattleOverlay；无其他面板时浮窗整体自隐藏）。
 *
 * 2026-09-16 修复「点球后不出现首发纠正页」根因之一：**不再直接 `invoke('overlay_hide')`**。
 * 原实现「emit 清战斗卡 + 无条件隐藏整窗」与本函数语义自相矛盾：浮窗是**单窗口多面板**
 * （战斗卡 / 首发面板 / 谁先手 / brief note / 确认弹窗共存于 `overlay` 窗口），结算时若
 * 首发面板正在显示，无条件整窗隐藏会把刚推送的 `state=result` 首发面板一并藏掉（症状：
 * 点球后看不到首发纠正页）；且该 `invoke` 与 `OverlayRoot.syncWindow`（按 `anyVisible`
 * 联动）构成竞态——两者谁后到谁生效，表现随机。
 * 现改为只广播 `EV_OVERLAY_BATTLE_HIDE` 清战斗卡，**窗口显隐交 `OverlayRoot.syncWindow`
 * 单一真相源**（`anyVisible = battleCardVisible || lineupShowing || whoShowing || briefNote
 * || endConfirm`，无任何面板可见时它自然调 `overlay_hide`，与本函数原意图一致）。
 */
export async function hideBattleOverlay(): Promise<void> {
  lastBattleState = null;
  if (!isTauri()) return;
  // F-84 步骤 2：hide 携带**当前纪元**——浮窗据此记 maxEpoch，凡纪元更低的在飞载荷一律丢弃
  //（「关一次 = 此号之前的一切载荷作废」，旧纪元复活在任何路径下不可能，与清屏通道纪律互补）。
  await emit(EV_OVERLAY_BATTLE_HIDE, { epoch: getDisplayEpoch() });
}

/**
 * 推送首发选择面板（对齐 showLineupPanel；载荷四态见 Rust 命令注释）。
 */
export async function showLineupPanel(json: string): Promise<void> {
  startAssistantOverlayBridge();
  // F-84 步骤 2：首发面板 = 助手链专属 ⇒ 无显示会话一律丢弃（点球开局才有会话）+ 纪元盖戳。
  if (!isDisplaySessionOpen()) {
    diagLog('overlay', '首发面板推送丢弃：无显示会话（未点球入场 · F-84 闸门）');
    return;
  }
  const stamped = stampDisplayEpoch(json);
  lastLineupPayload = stamped;
  lastLineupAt = Date.now();
  if (!isTauri()) return;
  await invoke('overlay_show_lineup_panel', { json: stamped });
}

/** 隐藏首发选择面板（对齐 hideLineupPanel） */
export async function hideLineupPanel(): Promise<void> {
  startAssistantOverlayBridge();
  lastLineupPayload = null;
  lastLineupAt = 0;
  if (!isTauri()) return;
  await invoke('overlay_hide_lineup_panel');
}

/**
 * 首发面板载荷推送时刻（ms；0 = 未推送/已隐藏）。
 *
 * V42：协议名单后到的重推**时效门禁**读面（见助手 poller `repushLineupProtocolNames`）——
 * `showLineupPanel` 会把浮窗置可见，对局中重推过窗口期的载荷 = 把首发界面弹回来
 * （同类事故见 `LINEUP_RESURRECT_TTL_MS` 注释）。
 */
export function getLastLineupPanelAt(): number {
  return lastLineupAt;
}

/** 推送谁先手弹窗（对齐 showWhoFirstPanel；载荷 = {myMayDie,enemyMayDie}） */
export async function showWhoFirstPanel(json: string): Promise<void> {
  startAssistantOverlayBridge();
  // F-84 步骤 2：谁先手 = 助手链专属 ⇒ 无显示会话丢弃 + 纪元盖戳（同首发面板口径）。
  if (!isDisplaySessionOpen()) {
    diagLog('overlay', '谁先手弹窗推送丢弃：无显示会话（未点球入场 · F-84 闸门）');
    return;
  }
  const stamped = stampDisplayEpoch(json);
  lastWhoFirstPayload = stamped;
  if (!isTauri()) return;
  await invoke('overlay_show_who_first_panel', { json: stamped });
}

/** 隐藏谁先手弹窗（对齐 hideWhoFirstPanel） */
export async function hideWhoFirstPanel(): Promise<void> {
  startAssistantOverlayBridge();
  lastWhoFirstPayload = null;
  if (!isTauri()) return;
  await invoke('overlay_hide_who_first_panel');
}

/** 浮窗短暂提示（6s 自动消失，对齐 showBriefNote） */
export async function showBriefNote(text: string): Promise<void> {
  startAssistantOverlayBridge();
  // V52 面板事件日志：提示条也是用户可见呈现面，落日志（对账不靠肉眼）。
  diagLog('panel', `提示条：${text}`);
  if (!isTauri()) return;
  // 2026-09-16 收敛：仅推载荷；窗口显隐交浮窗 `OverlayRoot.syncWindow`（brief note 属非交互
  // 提示，syncWindow 会顺带把窗口切点击穿透）。原 stray `overlay_show` 会把结算后已收敛隐藏的
  // 浮窗重新拉起，且与 syncWindow 竞态。
  await emit(EV_OVERLAY_BRIEF_NOTE, { text });
}

/**
 * 悬浮球窗口 label（历史 WebView2 球窗形态）。
 *
 * 2026-09-21 起球窗为 Win32 自绘（`assistant_ball` 模块），无 webview label；本常量仅留作
 * 历史对照（smoke 夹具引用），禁止新增消费方。
 */
export const BALL_LABEL = 'assistant_ball';

/**
 * 查询悬浮球窗口当前是否可见（引导页第 3 步状态显示用）。
 *
 * 2026-09-21 起球窗为 **Win32 自绘**（非 Tauri 窗口，见 Rust `assistant_ball`），旧
 * `plugin:window|is_visible` 对其恒失败 ⇒ 引导页永远显示「未检测到悬浮球」（实机报告）。
 * 改走 `assistant_ball_visible` 命令（Rust `IsWindowVisible` 直读）。失败按不可见处理（不抛）。
 */
export async function isAssistantBallVisible(): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    return (await invoke<boolean>('assistant_ball_visible')) === true;
  } catch {
    return false;
  }
}

/**
 * 显示悬浮球（幂等）。
 *
 * 球为常驻窗，本函数仅作「确保可见」兜底（窗口被隐藏 / 被置顶窗盖住时重申置顶 + show）；
 * 窗口未创建时 Rust 侧返回错误（应用启动即建，不应发生）。
 */
export async function showAssistantBall(): Promise<void> {
  startAssistantOverlayBridge();
  if (!isTauri()) return;
  await invoke('overlay_show_ball');
}

/** 订阅浮窗用户动作（对齐 service.onOverlayAction；返回退订函数） */
export function onOverlayAction(handler: OverlayActionHandler): () => void {
  startAssistantOverlayBridge();
  actionHandler = handler;
  return () => {
    if (actionHandler === handler) actionHandler = null;
  };
}

/** 订阅首发取消（对齐 service.onLineupCanceled） */
export function onLineupCanceled(handler: VoidHandler): () => void {
  startAssistantOverlayBridge();
  lineupCancelHandler = handler;
  return () => {
    if (lineupCancelHandler === handler) lineupCancelHandler = null;
  };
}

/** 订阅阵容分析请求（对齐 service.onAnalyzeLineup；载荷 = 编辑后 12 槽阵容 JSON） */
export function onAnalyzeLineup(handler: OverlayActionHandler): () => void {
  startAssistantOverlayBridge();
  analyzeLineupHandler = handler;
  return () => {
    if (analyzeLineupHandler === handler) analyzeLineupHandler = null;
  };
}

/** 订阅谁先手选择（对齐 service.onWhoFirstSelected；载荷 = {myWentFirst,...} JSON） */
export function onWhoFirstSelected(handler: OverlayActionHandler): () => void {
  startAssistantOverlayBridge();
  whoFirstSelectedHandler = handler;
  return () => {
    if (whoFirstSelectedHandler === handler) whoFirstSelectedHandler = null;
  };
}

/** 订阅谁先手弹窗关闭（对齐 service.onWhoFirstClosed） */
export function onWhoFirstClosed(handler: VoidHandler): () => void {
  startAssistantOverlayBridge();
  whoFirstClosedHandler = handler;
  return () => {
    if (whoFirstClosedHandler === handler) whoFirstClosedHandler = null;
  };
}
