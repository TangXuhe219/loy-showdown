/**
 * 悬浮战斗助手 · 前端配置常量与捕获辅助（W7/E1-E2，ADR-018 桌面落地）。
 *
 * 单一真相源约定：
 * - 目标进程名 / 热键设置 / 引导标记存 localStorage（本模块键名为唯一入口），
 *   启动或变更时经 Tauri 命令同步到 Rust（`set_assistant_target_process` /
 *   `set_assistant_hotkey`），Rust 侧不落盘。
 * - 批9C-1（2026-09-10）：三键读写在 safeStorage 之上（隐私模式/禁存储容错），且
 *   setter 经 notifyConfigChanged 通知文件镜像落盘（app_data_dir/assistant.json，
 *   见 assistantPersistence.ts）——WebView2 清缓存丢 localStorage 时由文件恢复。
 * - **W2 互通点**：W2 设置批（SettingsPage 悬浮助手组）若落地「目标进程名」配置项，
 *   须复用本模块导出的 `TARGET_PROCESS_KEY` / `getTargetProcessName`（键名见下）；
 *   本键名当前为本会话定义（W2 未落地，按分派「先定义常量并互通」执行）。
 *
 * 事件名与 Rust 侧 assistant_overlay.rs 保持一致（对照 Flutter overlay 通道语义的映射表见该模块注释）。
 */
import { invoke } from '@tauri-apps/api/core';
import { safeGetItem, safeRemoveItem, safeSetItem } from '@web/utils/safeStorage';

// ── 事件名（Rust assistant_overlay.rs 同名常量） ──
/** 热键截图成功（Rust → 全部窗口，载荷 = 窗口截图结果） */
export const EV_ASSISTANT_CAPTURE = 'loy:assistant:capture';
/** 热键截图失败（Rust → 全部窗口，载荷 = { message }） */
export const EV_ASSISTANT_CAPTURE_ERROR = 'loy:assistant:capture-error';
/** 点球被拒：游戏客户端未运行（Rust → 全部窗口，空载荷）。浮窗据此提示「请先启动游戏」——
 *  对齐 2026-09-21 用户口径：点球「开一局」前若游戏没开，只提示、不开局、不识别。 */
export const EV_ASSISTANT_TARGET_MISSING = 'loy:assistant:target-missing';
/** 自动循环运行态广播（主窗 → 全部窗口，载荷 = { json } = AssistantAutoLoopState）。
 *  悬浮球据此两态换色（灰 = 未启动 / 蓝 = 进行中）并判定单击语义（开一局 / 结束确认），
 *  对齐 Android 悬浮球 `ballLocked` 两态配色与 `onBallClick()` 三分支。 */
export const EV_ASSISTANT_AUTO_STATE = 'loy:assistant:auto-state';
/** 球窗索取当前运行态（球窗 → 全部窗口；主窗监听到即经 EV_ASSISTANT_AUTO_STATE 回推）。
 *  防球窗挂载 / 看门狗热重启后球色与实际循环态脱节（球窗与主窗 JS 上下文不共享）。 */
export const EV_ASSISTANT_AUTO_QUERY = 'loy:assistant:auto-state-query';
/**
 * ADR-223 D1（H-P1）：面板形态切换广播（设置页 → 浮窗）。
 * 载荷 `{ form: 'hud' | 'full' }`。浮窗与设置页是**不同 webview 上下文**，
 * localStorage 不保证同刻可见（且设置页改动时浮窗常已在跑）⇒ 走事件显式同步。
 */
export const EV_ASSISTANT_PANEL_FORM = 'loy:assistant:panel-form';
/**
 * ADR-436 D3：浮窗字号百分比变更广播（Rust → 全部窗口，载荷 `{ scale: number }`）。
 * 与 `assistant_mode.rs::assistant_overlay_font_scale_set` 事件名逐字一致。
 */
export const EV_OVERLAY_FONT_SCALE = 'loy:assistant:overlay-font-scale';
/**
 * #75：AI 军师档位变更广播（Rust → 全部窗口，载荷 `{ mode: 'local' | 'explain' | 'deep' }`）。
 * 主窗与浮窗分属独立的 WebView2 数据目录、不共享 localStorage ⇒ 档位的真相在 Rust
 * （`assistant_mode.rs::assistant_advisor_mode_set`，事件名逐字一致），各窗收到后镜像到
 * 自己的 localStorage。消费方见 `advisorModeHost.ts`。
 */
export const EV_ASSISTANT_ADVISOR_MODE = 'loy:assistant:advisor-mode';
/**
 * #75：旧版本留在浮窗存储里的档位的迁移握手（纯前端事件，不经 Rust、不落盘）。
 * 升级前浮窗里的「深度」开关只写浮窗自己的存储；升级后如果主窗也没选过、Rust 也没有记录，这个选择
 * 就没有人迁移（设置页显示「纯本地」，浮窗却仍按旧选择在跑）。
 * - `…-legacy-report`（浮窗 → 主窗，载荷 `{ mode }`）：报上本窗存着的显式档位；
 * - `…-legacy-request`（主窗 → 全部窗口，无载荷）：问一句，浮窗收到后再报一次。
 * 两个方向各发一次，而且都是先挂好监听再发 ⇒ 不论主窗和浮窗谁先启动，至少一条能送达。
 * 裁决只在主窗做（`advisorModeHost.ts::adoptReportedAdvisorMode`）。
 */
export const EV_ASSISTANT_ADVISOR_LEGACY_REPORT = 'loy:assistant:advisor-mode-legacy-report';
export const EV_ASSISTANT_ADVISOR_LEGACY_REQUEST = 'loy:assistant:advisor-mode-legacy-request';
/** 浮窗就绪（浮窗 → 主窗，主窗据此重推最近战斗状态，对齐 requestInitialState） */
export const EV_OVERLAY_READY = 'loy:overlay:ready';
/** 「结束对局？」确认弹窗（球窗单击 → Rust 中转 → 浮窗渲染，对齐 Android showEndBattleConfirm）。
 *  球窗仅 48×48 容不下弹窗，故由浮窗承载；无载荷。 */
export const EV_OVERLAY_END_CONFIRM = 'loy:overlay:end-confirm';
/** 战斗状态镜像（主窗 → 浮窗，载荷 = { json }，对齐 pushBattleState/showBattleOverlay） */
export const EV_OVERLAY_BATTLE_STATE = 'loy:overlay:battle-state';
/** 隐藏战斗浮层（主窗 → 浮窗，对齐 hideBattleOverlay） */
export const EV_OVERLAY_BATTLE_HIDE = 'loy:overlay:battle-hide';
/** 短暂提示（主窗 → 浮窗，载荷 = { text }，6s 自动消失，对齐 showBriefNote） */
export const EV_OVERLAY_BRIEF_NOTE = 'loy:overlay:brief-note';
/** 用户动作（浮窗 → 主窗，载荷 = { json }，对齐 userAction） */
export const EV_OVERLAY_USER_ACTION = 'loy:overlay:user-action';
/**
 * 局末「补充反馈描述」弹卡（主窗 → 浮窗，载荷 = { json }（暂空，语义即「弹一次」）；
 * 2026-12-24 反馈引导批）。本局点过「🐞 报错」⇒ 结算时浮窗暂不隐藏，收到本事件后就地弹
 * 「这局遇到了什么问题？」卡片；提交/跳过经 [EV_OVERLAY_USER_ACTION] `action=reportIssueNote`
 * 回传，主窗再走统一 hide 收场。
 */
export const EV_OVERLAY_FEEDBACK_PROMPT = 'loy:overlay:feedback-prompt';
/** 深度档校验裁定回推（主窗 → 浮窗；ADR-095：校验在主窗 wasm 执行，浮窗只收裁定渲染）。 */
export const EV_OVERLAY_DEEP_VERDICT = 'loy:overlay:deep-verdict';
/**
 * E1 技能三场景回推（主窗 → 浮窗；ADR-206 D6/B2 遗留收口）。
 *
 * 载荷 = `{ reqId, json }`：`json` = `SkillVariantsPreview` 序列化（null = 无会话/不可算）。
 * 请求方向走 [EV_OVERLAY_USER_ACTION] 的 `action=requestVariants`。
 */
export const EV_OVERLAY_SKILL_VARIANTS = 'loy:overlay:skill-variants';
/** LLM 讲解上下文回包（主窗 → 浮窗；2026-10-15 取数回主窗补齐——浮窗无 wasm，
 *  载荷 = AdvisorExplainDocResponse：{ requestId, ok, system?, user?, … }）。 */
export const EV_OVERLAY_ADVISOR_CONTEXT = 'loy:overlay:advisor-context';
/** 首发选择面板推送（主窗 → 浮窗，载荷 = { json }，四态，对齐 showLineupPanel） */
export const EV_OVERLAY_LINEUP_SHOW = 'loy:overlay:lineup-show';
/** 隐藏首发选择面板（主窗 → 浮窗，对齐 hideLineupPanel） */
export const EV_OVERLAY_LINEUP_HIDE = 'loy:overlay:lineup-hide';
/** 谁先手弹窗推送（主窗 → 浮窗，载荷 = { json } = {myMayDie,enemyMayDie}，对齐 showWhoFirstPanel） */
export const EV_OVERLAY_WHO_FIRST_SHOW = 'loy:overlay:who-first-show';
/** 隐藏谁先手弹窗（主窗 → 浮窗，对齐 hideWhoFirstPanel） */
export const EV_OVERLAY_WHO_FIRST_HIDE = 'loy:overlay:who-first-hide';
/** 浮窗尺寸模式广播（Rust → 浮窗，载荷 = { auto: boolean }；ADR-101 D1 手动拖拽仲裁：
 *  auto=false = 用户拖边改过尺寸、自动量高停用；auto=true = 已「恢复自适应」）。
 *  字面值与 Rust `assistant_overlay::EV_SIZE_MODE` 逐字一致，改其一须同步。 */
export const EV_OVERLAY_SIZE_MODE = 'loy:overlay:size-mode';
/** 首发取消回传（浮窗 → 主窗，无载荷，对齐 lineupCanceled） */
export const EV_OVERLAY_LINEUP_CANCEL = 'loy:overlay:lineup-cancel';
/** 阵容确认 / 分析请求回传（浮窗 → 主窗，载荷 = { json } = 编辑后 12 槽阵容，对齐 analyzeLineup；
 *  Android ADR-032 S2a 后「确认」即触发首发分析，原 lineup-confirm 通道已废弃） */
export const EV_OVERLAY_LINEUP_ANALYZE = 'loy:overlay:lineup-analyze';
/** 谁先手选择回传（浮窗 → 主窗，载荷 = { json }，对齐 whoFirstSelected） */
export const EV_OVERLAY_WHO_FIRST_SELECTED = 'loy:overlay:who-first-selected';
/** 谁先手弹窗关闭回传（浮窗 → 主窗，无载荷，对齐 whoFirstClosed） */
export const EV_OVERLAY_WHO_FIRST_CLOSED = 'loy:overlay:who-first-closed';

// ── ADR-084 视觉脉冲通道（Rust vision_pulse.rs / assistant_protocol_capture.rs 同名常量） ──
/** watcher 变化检测结果（Rust → 前端，载荷 = BannerPulseResult；仅在任一 ROI 变化时推送）。 */
export const EV_FRAME_CHANGED = 'loy:assistant:frame-changed';
/** 协议关键事件到达通知（Rust → 前端，载荷 = { reason: 'turn'|'faint'|'starter'|'settle'|'whitelist' }）。
 *  前端据此立即触发一轮视觉 pulse 与主轮询 kick——把「定时器等下一拍」换成「事件到了就去看」。 */
export const EV_VISION_KICK = 'loy:assistant:vision-kick';

// ── localStorage 键（W2 互通点：SettingsPage 悬浮助手组复用这些键） ──
const KEY_NS = 'loyshowdown_desktop_assistant';
/** 目标进程名（capture_window 的 process_name 参数来源） */
export const TARGET_PROCESS_KEY = `${KEY_NS}.targetProcess`;
/** 截图热键设置（{ enabled, modifiers, key }，默认 Ctrl+Shift+F9 对齐 ADR-018） */
export const HOTKEY_KEY = `${KEY_NS}.hotkey`;
/** 首次启用引导完成标记（E3：置 1 后引导页不再自动弹出） */
export const ONBOARDED_KEY = `${KEY_NS}.onboarded`;
/** 关闭主窗行为（ADR-118 D6）：`tray`（默认，最小化到托盘）/ `exit`（退出应用） */
export const CLOSE_BEHAVIOR_KEY = `${KEY_NS}.closeBehavior`;

/** 目标进程默认值（对齐 Flutter TargetAppConfig.targetProcessName） */
export const DEFAULT_TARGET_PROCESS = 'NRC-Win64-Shipping';

/** 窗口截图结果（Rust DtoWindowCapture；字段为 snake_case 直出） */
export interface WindowCapture {
  path: string;
  title: string;
  width: number;
  height: number;
  data_url: string;
  /**
   * V50：截图触发目的（Rust `handle_hotkey_capture_with_purpose` 并入载荷）。
   * `'skills_refresh'` = ↻ 手动刷新技能 —— 前端走技能取样专用管线（只回写出战技能，
   * 不推/不换任何面板、不动会话状态）；缺省（热键/点球）= 全链识别，行为不变。
   */
  purpose?: string;
}

/** 热键设置（modifiers ∈ ctrl/alt/shift/super） */
export interface HotkeySettings {
  enabled: boolean;
  modifiers: string[];
  key: string;
}

/** 默认热键：Ctrl+Shift+F9（对齐 ADR-018 hotkey_settings_provider 默认值） */
export const DEFAULT_HOTKEY: HotkeySettings = { enabled: true, modifiers: ['ctrl', 'shift'], key: 'f9' };

/** 是否运行在 Tauri 环境（纯浏览器 dev 时全部助手命令不可用） */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * 悬浮助手诊断埋点（2026-09-16 用户裁定）：同时进 DevTools console 与 Rust 落盘日志。
 *
 * 必要性：球窗 / 浮窗 / 主窗是三个独立 webview，各自的 `console.*` 只在各自 DevTools 可见，
 * 关窗即丢——「点球后没有首发识别页面 / 卡顿很久」这类跨窗时序问题事后无法追溯。
 * 这里经 `assistant_diag_log` 命令把关键节点写进 Rust 日志，与 xcap / OCR 后端日志同档：
 * Windows `%LOCALAPPDATA%\com.loyshowdown.desktop\logs\assistant.log`。
 *
 * 仅用于**状态节点**埋点（点球 / 收帧 / 场景判定 / 面板推送 / 看门狗超时），不用于热路径逐帧打点。
 */
export function diagLog(scope: string, message: string, level: 'info' | 'warn' = 'info'): void {
  if (level === 'warn') console.warn(`[assistant][${scope}] ${message}`);
  else console.info(`[assistant][${scope}] ${message}`);
  if (!isTauri()) return;
  void invoke('assistant_diag_log', { scope, message, level }).catch(() => {
    /* 诊断链路失败不干扰主流程 */
  });
}

/**
 * ADR-433 D5：**告警级**诊断埋点——用户口径「所有问题都要能日志验证」，此前全链只有
 * INFO，身份判错/矛盾灌入这类真故障混在 INFO 里无法按级别筛。仅用于故障态，不用于常规节点。
 */
export function diagWarn(scope: string, message: string): void {
  diagLog(scope, message, 'warn');
}

// ── 配置变更通知（批9C-1：assistantPersistence 经此挂钩写文件镜像，未注册时 no-op） ──
let onConfigChanged: (() => void) | null = null;

/** 注册配置变更监听（assistantPersistence 启动接线调用一次；多次注册以最后者为准） */
export function registerAssistantConfigChanged(listener: () => void): void {
  onConfigChanged = listener;
}

function notifyConfigChanged(): void {
  try {
    onConfigChanged?.();
  } catch (e) {
    console.warn('[assistantCapture] 配置变更监听器异常:', e);
  }
}

/** 读目标进程名（未配置回落默认值；非法 JSON 同样回落） */
export function getTargetProcessName(): string {
  const v = safeGetItem(TARGET_PROCESS_KEY);
  return v && v.trim() ? v.trim() : DEFAULT_TARGET_PROCESS;
}

/** 写目标进程名（空串视为恢复默认值语义：移除键） */
export function setTargetProcessName(name: string): void {
  const trimmed = name.trim();
  if (trimmed) safeSetItem(TARGET_PROCESS_KEY, trimmed);
  else safeRemoveItem(TARGET_PROCESS_KEY);
  notifyConfigChanged();
}

/** 读热键设置（缺项/损坏回落默认 Ctrl+Shift+F9） */
export function loadHotkeySettings(): HotkeySettings {
  const raw = safeGetItem(HOTKEY_KEY);
  if (!raw) return { ...DEFAULT_HOTKEY };
  try {
    const parsed = JSON.parse(raw) as Partial<HotkeySettings>;
    if (!Array.isArray(parsed.modifiers) || typeof parsed.key !== 'string' || !parsed.key) {
      return { ...DEFAULT_HOTKEY };
    }
    return {
      enabled: parsed.enabled !== false,
      modifiers: parsed.modifiers.filter((m) => typeof m === 'string'),
      key: parsed.key,
    };
  } catch {
    return { ...DEFAULT_HOTKEY };
  }
}

/** 写热键设置 */
export function saveHotkeySettings(settings: HotkeySettings): void {
  safeSetItem(HOTKEY_KEY, JSON.stringify(settings));
  notifyConfigChanged();
}

/** 是否已完成首次启用引导（E3） */
export function isOnboarded(): boolean {
  return safeGetItem(ONBOARDED_KEY) === '1';
}

/** 标记首次启用引导完成（E3） */
export function setOnboarded(): void {
  safeSetItem(ONBOARDED_KEY, '1');
  notifyConfigChanged();
}

// ── 关闭主窗行为（ADR-118 D6：托盘驻留批次） ──
// 真相源 = localStorage（会话）+ assistant.json 文件镜像（持久，随 9C-1 三键扩为四键）；
// 变更经 `syncAssistantConfigToRust` 同步进 Rust（`set_assistant_close_behavior`），
// 由 `lib.rs#on_window_event` 在 main 窗 CloseRequested 时二分消费。

/** 关闭主窗行为：`tray` = 最小化到系统托盘（默认，D6 拍板）/ `exit` = 直接退出应用 */
export type CloseBehavior = 'tray' | 'exit';

/** 读关闭行为（缺省/损坏回落 `tray`——默认值即拍板口径，非法值不放行退出分支） */
export function getCloseBehavior(): CloseBehavior {
  return safeGetItem(CLOSE_BEHAVIOR_KEY) === 'exit' ? 'exit' : 'tray';
}

/** 写关闭行为（变更即镜像 + 同步 Rust） */
export function setCloseBehavior(behavior: CloseBehavior): void {
  safeSetItem(CLOSE_BEHAVIOR_KEY, behavior);
  notifyConfigChanged();
}

// ── 样本贡献本地开关（批9B 扩展区；ADR-028 双重门禁的本地侧，默认关） ──
// 存储走 safeStorage（对齐 9C-1 收敛后形态）；不进 assistant.json 文件镜像
// （该镜像契约=9C-1 三键 {targetProcess,hotkey,onboarded}，样本开关默认关、
// 缺失即合规态，无需跨缓存清除恢复）。
/** 样本贡献开关（战斗画面 → R2 HMAC 通道的本地侧闸门） */
export const SAMPLE_CONTRIBUTION_KEY = `${KEY_NS}.sampleContribution`;
/** 推送标识开关（统一样本 → /floating/samples Bearer 通道的本地侧闸门） */
export const SAMPLE_PUSH_KEY = `${KEY_NS}.samplePush`;

function readSwitch(key: string, defaultOn = false): boolean {
  const v = safeGetItem(key);
  if (v === '1') return true;
  if (v === '0') return false;
  return defaultOn;
}

function writeSwitch(key: string, on: boolean): void {
  // 显式关必须写 '0' 而非删键：默认开的键（样本贡献）缺省态≠关，两者必须可区分。
  safeSetItem(key, on ? '1' : '0');
}

/**
 * 读样本贡献开关（**默认开**，2026-10-13 用户拍板修订 ADR-028 本地侧默认值：
 * 不上传敏感信息（client_id 脱敏 sha256 前 8 位），开才合理；提示可关闭（设置页
 * 悬浮助手组开关项），远端总闸 sample_contributor_enabled 保留=服务端可一键全关）。
 * 语义翻转代价：旧版「显式关=删键」与「从未设置」不可区分，翻转后老用户曾显式
 * 关闭的会被重新打开（需在设置页再关一次，会写成显式 '0' 不再歧义）。
 */
export function isSampleContributionEnabled(): boolean {
  return readSwitch(SAMPLE_CONTRIBUTION_KEY, true);
}

/** 写样本贡献开关。 */
export function setSampleContributionEnabled(on: boolean): void {
  writeSwitch(SAMPLE_CONTRIBUTION_KEY, on);
}

/** 读推送标识开关（默认关）。 */
export function isSamplePushEnabled(): boolean {
  return readSwitch(SAMPLE_PUSH_KEY);
}

/** 写推送标识开关。 */
export function setSamplePushEnabled(on: boolean): void {
  writeSwitch(SAMPLE_PUSH_KEY, on);
}

// ── 画面识别总开关（ADR-437 · 2026-12-01）────────────────────────────────────
//
// 执行侧真值在 Rust：`assistant_mode.json::visionCaptureEnabled` + `frame_pool` 全局原子。
// 关闭 = **纯协议模式**——Rust 拒绝一切取帧（帧池 / xcap 兜底 / ROI 直采 / 脉冲 / 整屏），
// 并在同一调用内释放常驻 GraphicsCaptureSession ⇒ Windows 11 沿被采集窗口画的黄框消失。
//
// 前端只缓存一份**只读镜像**，用途有二：
//   ① 设置页回显与纯协议模式提示；
//   ② 跳过明知会失败的视觉调用（横幅监听 / 后台取样 / 轮询视觉段），避免每轮刷「取帧失败」。
// 刷新点：启动（assistantBackgroundBoot）与设置页挂载/写入后。**不落 localStorage**——
// 三个 WebView2 profile 各有一份 localStorage，双写必然分叉（与面板形态同因，L1-016）。
let visionCaptureEnabled = true;

/** 当前是否允许读取游戏画面（缺省 true；仅缓存，权威值在 Rust）。 */
export function isVisionCaptureEnabled(): boolean {
  return visionCaptureEnabled;
}

/** 从 Rust 拉取权威值并更新缓存（失败保持现值：非 Tauri/旧命令不反转默认）。 */
export async function refreshVisionCaptureEnabled(): Promise<boolean> {
  try {
    const v = await invoke<boolean>('assistant_get_vision_capture');
    visionCaptureEnabled = v === true;
  } catch {
    /* 非 Tauri 环境或命令缺失：保持缺省（与旧行为一致） */
  }
  return visionCaptureEnabled;
}

/**
 * 写入画面识别总开关（Rust 落盘 + 执行侧立即生效 + 释放采集会话）。
 *
 * 与读不同，写**必须**把错误抛给调用方：静默失败会让设置页显示「已关」而黄框还在，
 * 比不提供开关更糟（映射 L1-019 禁止静默）。返回归一化后的实际值。
 */
export async function setVisionCaptureEnabled(enabled: boolean): Promise<boolean> {
  const actual = await invoke<boolean>('assistant_set_vision_capture', { enabled });
  visionCaptureEnabled = actual === true;
  return visionCaptureEnabled;
}

// ── 首发配置读取范围（ADR-086 AD-4 · 2026-10-05）──
// 两档：all=全部 6 只（默认，用户拍板：阵容代入错误也能用局内真值二次纠正）/
// random_only=仅随机宠（? 槽，倒计时紧张场景）。槽位筛选证据 = random_mark 问号
// 像素探针（probeStarterRandomSlots）；设置只管「读哪些槽」，自动触发时机与提示
// 契约（AD-5）在 assistantAutoPoller / assistantStarterInspect。

/** 首发配置读取范围（ADR-086 AD-4 两档）。 */
export type StarterInspectScope = 'all' | 'random_only';

export const STARTER_INSPECT_SCOPE_KEY = `${KEY_NS}.starterInspectScope`;

/** 读首发读取范围（缺项/脏值回落 'all'——用户拍板默认全读）。 */
export function readStarterInspectScope(): StarterInspectScope {
  return safeGetItem(STARTER_INSPECT_SCOPE_KEY) === 'random_only' ? 'random_only' : 'all';
}

/** 写首发读取范围。 */
export function writeStarterInspectScope(scope: StarterInspectScope): void {
  safeSetItem(STARTER_INSPECT_SCOPE_KEY, scope);
  notifyConfigChanged();
}

/**
 * data URL 截图 → JPEG 字节（批9B 扩展区；样本契约 shots/<id>/screenshot.jpg）。
 * capture_window/capture_screen 产物为 PNG data_url，经 canvas 解码重编码转 JPEG
 * （quality 0.9）。纯 webview 侧实现（Image + canvas），node 冒烟不覆盖；
 * 解码/编码失败返回 null（调用方按「本帧不入队」处理）。
 */
export function captureDataUrlToJpeg(dataUrl: string, quality = 0.9): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0);
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              resolve(null);
              return;
            }
            blob
              .arrayBuffer()
              .then((buf) => resolve(new Uint8Array(buf)))
              .catch(() => resolve(null));
          },
          'image/jpeg',
          quality,
        );
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/** 热键展示串（"Ctrl+Shift+F9" 形式） */
export function hotkeyLabel(settings: HotkeySettings): string {
  const mods = settings.modifiers.map((m) => {
    const l = m.toLowerCase();
    if (l === 'ctrl' || l === 'control') return 'Ctrl';
    if (l === 'alt') return 'Alt';
    if (l === 'shift') return 'Shift';
    if (l === 'super' || l === 'meta' || l === 'cmd' || l === 'win') return 'Win';
    return m;
  });
  const key = settings.key.toUpperCase();
  return [...mods, key].join('+');
}

// ── 批4：区域截图（横幅高频通道——免全帧编码/落盘/回读） ──────────────────

/** 单区域小图产物（Rust DtoRegionCapture，camelCase）。 */
export interface RegionCapture {
  path: string;
  width: number;
  height: number;
}

/** capture_window_regions 返回体（帧尺寸 + 各区域小图）。 */
export interface WindowRegionsCapture {
  width: number;
  height: number;
  regions: RegionCapture[];
}

/**
 * 抓帧 + 多区域裁剪小图（批4：全帧只在内存裁剪，不落盘不 base64——
 * 省全帧 JPEG 编码与回读；OCR 走小图路径）。
 * [regions] 比例值（0..1，按实际帧尺寸换算）。
 * [purpose]（CORR-RECOG-024）：'work' = 横幅 OCR 工作图（①推进回合，大量空帧，
 * 落 regions_work/ 小环形永不入训练批）；缺省 = ②a 素材（落 regions/，收集器
 * 按素材白名单入批）。
 */
export async function captureWindowRegions(
  processName: string,
  regions: Array<{ left: number; top: number; width: number; height: number; rotation?: number }>,
  opts?: { ids?: string[]; scene?: string; purpose?: 'work' | 'material' },
): Promise<WindowRegionsCapture> {
  return invoke<WindowRegionsCapture>('capture_window_regions', {
    processName,
    regions,
    // ids/scene 进落盘文件名（2026-10-13 训练粒度：region_{场景}_{区域id}_{ms}.jpg）；
    // 不传时 Rust 侧落下标/unknown，向后兼容旧调用。
    ids: opts?.ids ?? null,
    scene: opts?.scene ?? null,
    purpose: opts?.purpose ?? null,
  });
}

/** 按目标进程名截取窗口客户区（复用既有 capture_window 命令管道）。
 *  批2 v3：includeDataUrl=false 跳过 base64+大字符串 IPC（横幅高频通道只用 path+w/h，
 *  Rust 侧同时省掉「回读文件+编码」两步）——兼容 A/B 取证。 */
export async function captureTargetWindow(
  processName: string,
  opts?: { includeDataUrl?: boolean },
): Promise<WindowCapture> {
  return invoke<WindowCapture>('capture_window', {
    processName,
    includeDataUrl: opts?.includeDataUrl !== false,
  });
}

// ── ADR-084 视觉脉冲通道（Rust vision_pulse.rs 同形契约；serde camelCase 直出） ──

/** 单 ROI 脉冲结果。text 三态：string（含空串 = 横幅消失/预检判空）= 本次已 OCR；
 *  null = 本次未 OCR（未变化 / OCR 冷却中 / 失败 / ROI 越界）。 */
export interface BannerPulseRegion {
  id: string;
  changed: boolean;
  hash: number;
  text: string | null;
  /** OCR 平均置信度 0~1（text 非 null 且非空时才有）。 */
  conf: number | null;
  /** 本 ROI OCR 耗时 ms（插桩）。 */
  ocrMs: number | null;
}

/** 一次脉冲完整输出（assistant_banner_pulse 返回体 = EV_FRAME_CHANGED 载荷，同构）。 */
export interface BannerPulseResult {
  width: number;
  height: number;
  /** 整链耗时 ms（插桩：frameMs = 取帧+ROI 读回，ocrMs = OCR 合计）。 */
  tookMs: number;
  frameMs: number;
  ocrMs: number;
  regions: BannerPulseRegion[];
}

/**
 * 横幅脉冲（ADR-084）：一次 IPC 完成「ROI 直采 → dHash 差分 → 仅变化区域内存 OCR」，
 * 免 JPEG 落盘/读盘与多次 invoke。prevHashes 由调用方维护（首轮传 null 数组建立基线）。
 * 失败抛错（调用方回退旧 captureWindowRegions + ocr_region 链）。
 */
export async function assistantBannerPulse(
  processName: string,
  items: Array<{ id: string; left: number; top: number; width: number; height: number }>,
  prevHashes: Array<number | null>,
  scene?: string,
): Promise<BannerPulseResult> {
  const ids = items.map((it) => it.id);
  const regions = items.map(({ left, top, width, height }) => ({ left, top, width, height }));
  return invoke<BannerPulseResult>('assistant_banner_pulse', {
    processName,
    ids,
    regions,
    prevHashes,
    // scene 进 roi_ 落盘名（训练粒度：roi_{场景}_{ms}_{seq}_{区域id}.png）。
    scene: scene ?? null,
  });
}

/** 启动/更新 watcher 订阅（幂等；items 变化 = 场景切换重订 rect，重置基线）。 */
export async function visionWatchStart(
  processName: string,
  items: Array<{ id: string; left: number; top: number; width: number; height: number }>,
  scene?: string,
): Promise<boolean> {
  const ids = items.map((it) => it.id);
  const regions = items.map(({ left, top, width, height }) => ({ left, top, width, height }));
  return invoke<boolean>('vision_watch_start', { processName, ids, regions, scene: scene ?? null });
}

/** 停止 watcher（横幅通道停止/结算/重置时调用；幂等；非 Tauri 空操作）。 */
export async function visionWatchStop(): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke('vision_watch_stop');
  } catch {
    /* 停止失败不干扰主流程（下轮 start 会覆盖状态） */
  }
}

/** 把 localStorage 的助手配置同步到 Rust（应用启动与设置变更时调用；非 Tauri 环境空操作） */
export async function syncAssistantConfigToRust(): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke('set_assistant_target_process', { name: getTargetProcessName() });
    // 2026-10-28 用户口径（CORR-BETA-002）：截图热键**冻结退化**——采集已是协议全自动，
    // 热键只服务「用户辅助标定截图」一个场景，而标定由开发侧 RegionCalibratorPage
    // 自带 capture_window 完成，不依赖热键；保留入口只会让用户误以为必须开启。
    // 故启动同步不再注册全局热键（旧配置 enabled=true 也不再生效）。Rust 命令
    // `set_assistant_hotkey` 保留未删：后续若恢复入口，改回此处注册即可。
    // ADR-118 D6：关闭主窗行为（tray/exit）——Rust `on_window_event` 二分消费。
    await invoke('set_assistant_close_behavior', { behavior: getCloseBehavior() });
  } catch {
    /* 命令失败静默：配置项在消费处有独立错误反馈 */
  }
}

/** 读取浮窗字号百分比（ADR-436 D3，Rust 单源，默认 100，范围 80~150）。 */
export async function getOverlayFontScale(): Promise<number> {
  if (!isTauri()) return 100;
  try {
    const v = await invoke<number>('assistant_overlay_font_scale_get');
    return typeof v === 'number' && Number.isFinite(v) ? v : 100;
  } catch {
    return 100;
  }
}

/** 写入浮窗字号百分比并广播给浮窗实时生效（ADR-436 D3）。 */
export async function setOverlayFontScale(scale: number): Promise<number> {
  const clamped = Math.max(80, Math.min(150, Math.round(scale)));
  if (!isTauri()) return clamped;
  try {
    return await invoke<number>('assistant_overlay_font_scale_set', { scale: clamped });
  } catch {
    return clamped;
  }
}
