/**
 * 后台无感采样（2026-10-21 · user 口径「即使不点悬浮球也要在后台无感收集对局数据和裁剪图像」）。
 *
 * 为什么单独一条链：现有 ADR-110 的 ②a 小头像采集挂在**前台自动轮询**（`assistantAutoPoller`
 * 的视觉 tick）上，只有用户点球/热键启动会话才会跑。beta 用户大多只想安静打局，不点球 ⇒
 * 首发 12 / 战场 2 / 换人 5 三处一张都不落盘。本模块用**协议事件**驱动一条轻量截图循环：
 *
 * - `starter_lineup`（0x3bc）⇒ 首发态：采 `lineup_selection` 的 12 个 `*_avatar`；
 * - `turn_observation`（0x131a）⇒ 战斗态：每 1.5s 采一次按钮亮态（换人面板判定）+ 头像
 *   （`SelectionUiTracker` 内部 8s 驻留节流，场景切换边沿必采）；
 * - `battle_settle`（0x132c）⇒ 收尾：停表 + 强制冲一次训练 ROI 上传批。
 *
 * 三处素材的落盘/上传完全复用既有链路：`capture_window_regions` 写
 * `%TEMP%/loy_showdown_window_captures/regions/region_{场景}_{区域id}_{ms}.jpg`
 * → `collect_training_roi_files` 的 ②a 白名单（avatar / jini_to_be_deployed）→
 * `trainingRoiContributor` 的 `source=training_roi` 批。**不新增服务端契约**。
 *
 * 门禁（缺一不可）：
 * - 本地「样本贡献」开（默认开；用户显式关即完全不截图）；
 * - 非记录模式（记录模式对用户的承诺是「不做局内识别与截图」，不绕开）；
 * - 前台自动轮询未运行（running 时由 `assistantAutoPoller` 采，避免双份）；
 * - 协议已给出对局边界（只在首发/战斗中采，桌面/大厅/结算后不采）。
 *
 * 纪律：本模块只落素材，**不回写名单/形态/血量/回合**任何真值面（设计文档 §6）。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  diagLog,
  getTargetProcessName,
  isSampleContributionEnabled,
  isTauri,
  isVisionCaptureEnabled,
} from './assistantCapture';
import { getAssistantAutoLoopState, isAssistantRecordMode } from './assistantAutoPoller';
import { createDesktopSelectionTracker } from './assistantSelectionTracker';
import { loadCaptureRegions } from './assistantLineupFlow';
import { getProtocolActiveDynamicSkills } from './protocolTruthFeed';
import { maybeFlushTrainingRois } from './trainingRoiContributor';
import { EVENT_PROTOCOL_FEED } from './protocolFeed';
import type { RegionDefinition } from './regionCalibration';
import type { SelectionUiTracker } from './selectionUiDetector';

/** 采样 tick（按钮亮态判定需要连续 2 次确认；1s ⇒ 换人面板 ~2s 内确认）。 */
const TICK_MS = 1000;
/** 首发态最长采样时长（防止 0x131a 丢失时无限采首发）。 */
const STARTER_MAX_MS = 120_000;
/** 战斗态无协议事件超时（结算帧丢失/断线兜底；4 分钟无事件即停）。 */
const BATTLE_IDLE_MS = 240_000;
/** 客户区尺寸/标定档位刷新间隔（窗口缩放后自动换档）。 */
const REGION_REFRESH_MS = 30_000;

type Phase = 'idle' | 'starter' | 'battle';

let started = false;
let phase: Phase = 'idle';
let timer: number | null = null;
let tickBusy = false;
let lastEventAt = 0;
let regions: RegionDefinition[] | null = null;
let regionsAt = 0;
let regionsKey = '';
let starterTracker: SelectionUiTracker | null = null;
let battleTracker: SelectionUiTracker | null = null;
let battleScene: 'battle' | 'battle_7skills' = 'battle';
const logged = new Set<string>();

/** 同 key 只留一条日志（避免 1.5s tick 刷屏）。 */
function logOnce(key: string, message: string): void {
  if (logged.has(key)) return;
  logged.add(key);
  diagLog('bg-sample', message);
}

function resetLogged(): void {
  logged.clear();
}

/** 新建两个独立的 tracker：首发只采头像；战斗还要做按钮亮态/换人卡判定（状态不能混）。 */
function resetTrackers(): void {
  starterTracker = createDesktopSelectionTracker('bg-sample');
  battleTracker = createDesktopSelectionTracker('bg-sample');
}

/** 7 技 UI 判定：协议技能池 ≥7 即 7 技栏；拿不到就按普通战斗（区域差异很小，仍可采）。 */
function pickBattleScene(): 'battle' | 'battle_7skills' {
  try {
    const my = getProtocolActiveDynamicSkills('my');
    const enemy = getProtocolActiveDynamicSkills('enemy');
    if (my.ids.length >= 7 || enemy.ids.length >= 7) return 'battle_7skills';
  } catch {
    /* 协议真值未就绪：按普通战斗 */
  }
  return 'battle';
}

function ensureTimer(): void {
  if (timer !== null) return;
  timer = window.setInterval(() => {
    void tick();
  }, TICK_MS);
}

function stopTimer(): void {
  if (timer === null) return;
  window.clearInterval(timer);
  timer = null;
}

/** 协议事件入口（0x3bc / 0x131a / 0x132c；其余 kind 忽略）。 */
function onProtocolEvent(kind: string | undefined): void {
  const now = Date.now();
  if (kind === 'starter_lineup') {
    phase = 'starter';
    lastEventAt = now;
    resetTrackers();
    resetLogged();
    diagLog('bg-sample', '协议首发（0x3bc）⇒ 后台采样进入首发态（12 槽头像）');
    ensureTimer();
    void tick();
    return;
  }
  if (kind === 'turn_observation') {
    if (phase !== 'battle') {
      phase = 'battle';
      battleScene = pickBattleScene();
      diagLog(
        'bg-sample',
        `协议回合（0x131a）⇒ 后台采样进入战斗态（场景=${battleScene}）`,
      );
      // 只在「进入战斗态」这一拍立即采一次；后续回合仅续命，采样交给 1.5s 定时器，
      // 避免高回合频率把 tick 打成事件驱动（按钮/头像本身有 8s 驻留节流）。
      void tick();
    }
    lastEventAt = now;
    ensureTimer();
    return;
  }
  if (kind === 'battle_settle') {
    phase = 'idle';
    lastEventAt = now;
    stopTimer();
    diagLog('bg-sample', '协议结算（0x132c）⇒ 后台采样停止，强制冲一次训练 ROI 上传批');
    // 给最后一批裁剪落盘留 2s，再强制冲批（不受 10min 频率闸限制）。
    window.setTimeout(() => {
      void maybeFlushTrainingRois(true).catch(() => {});
    }, 2000);
  }
}

/** 读取/刷新标定区域（客户区尺寸变化即换档；失败不阻塞下一 tick）。 */
async function ensureRegions(processName: string): Promise<RegionDefinition[] | null> {
  const now = Date.now();
  if (regions && now - regionsAt < REGION_REFRESH_MS) return regions;
  try {
    const size = await invoke<{ width: number; height: number }>(
      'assistant_target_window_size',
      { processName },
    );
    const key = `${size.width}x${size.height}`;
    if (!regions || key !== regionsKey) {
      regions = await loadCaptureRegions(size.width, size.height);
      regionsKey = key;
      diagLog('bg-sample', `标定档位 ${key}（${regions.length} 区域）`);
    }
    regionsAt = now;
    return regions;
  } catch (e) {
    logOnce('region', `后台采样：标定区域不可用（不阻断对局）——${String(e)}`);
    return null;
  }
}

async function tick(): Promise<void> {
  if (phase === 'idle' || tickBusy) return;
  tickBusy = true;
  try {
    const now = Date.now();
    if (!isSampleContributionEnabled()) {
      logOnce('off', '后台采样暂停：样本贡献开关已关（不再截图）');
      return;
    }
    // ADR-437：画面识别关闭 = 纯协议模式，后台取样整条停（承诺「不读屏」就要覆盖到采样）。
    if (!isVisionCaptureEnabled()) {
      logOnce('vision-off', '后台采样暂停：画面识别已关闭（纯协议模式）');
      return;
    }
    if (getAssistantAutoLoopState().running) return; // 前台轮询在采，避免双份
    if (isAssistantRecordMode()) {
      logOnce('record', '后台采样暂停：记录模式承诺不做局内截图（关记录模式即恢复）');
      return;
    }
    const maxAge = phase === 'starter' ? STARTER_MAX_MS : BATTLE_IDLE_MS;
    if (now - lastEventAt > maxAge) {
      diagLog('bg-sample', `后台采样超时（${phase} 无协议事件 ${maxAge}ms）⇒ 停止`);
      phase = 'idle';
      stopTimer();
      return;
    }
    const processName = getTargetProcessName();
    if (!processName) {
      logOnce('process', '后台采样：未配置目标进程名（设置页填写后自动生效）');
      return;
    }
    const regs = await ensureRegions(processName);
    if (!regs) return;
    if (phase === 'starter') {
      await starterTracker?.trackFrame(processName, 'lineup_selection', regs);
      return;
    }
    battleScene = pickBattleScene();
    await battleTracker?.trackFrame(processName, battleScene, regs);
  } catch (e) {
    logOnce('tick', `后台采样 tick 失败（不阻断对局）：${String(e)}`);
  } finally {
    tickBusy = false;
  }
}

/**
 * 常驻挂载（幂等；非 Tauri 环境空操作）。由 `assistantBackgroundBoot` 在播种门后调用。
 *
 * 不立即启动 tick：等协议给出对局边界（0x3bc/0x131a）才采，桌面/大厅零截图。
 */
export function startAssistantBackgroundSampler(): void {
  if (started || !isTauri()) return;
  started = true;
  diagLog('bg-sample', '后台无感采样已挂载（等待 0x3bc/0x131a；不点球也生效）');
  void listen<{ kind?: string }>(EVENT_PROTOCOL_FEED, (event) => {
    const kind = event.payload?.kind;
    if (typeof kind === 'string') onProtocolEvent(kind);
  }).catch((e) => diagLog('bg-sample', `协议事件订阅失败：${String(e)}`));
}

/** 当前后台采样相位（诊断/冒烟用；不影响采集）。 */
export function getBackgroundSamplePhase(): Phase {
  return phase;
}
