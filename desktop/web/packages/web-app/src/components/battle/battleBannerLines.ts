/**
 * 回合横幅「行动行」聚合（ADR-373 · 用户 2026-11-20 口径；2026-11-23 收窄）。
 *
 * 背景：横幅此前逐条渲染**全部协议事件**（状态附加/特性触发/印记/天气…），
 * 一个回合能拉出十几行，太长。游戏内的「战斗动态栏」记录的是**每个自然回合
 * 双方宠物的行动情况**（技能/换人/阵亡等），不是引擎全部原始事件。
 *
 * 2026-11-23 用户三问拍板（ADR-388）：
 * - 阵亡/复活**单独成行**；
 * - 持续伤害跳伤（status_tick）**不保留**；
 * - 首领化/进化形态变化**算行动、保留**。
 *
 * 本模块把原始事件收敛为**行动行**：
 * - 保留：damage / skill_used / resonance / switch / faint / revive /
 *   leader_transform / form_transform；
 * - 过滤：phase_start（阶段头）、status_tick（2026-11-23 拍板）、status_applied /
 *   status_cleared / stat_stage_changed / trait_triggered / mark_* / weather_changed /
 *   dice_* / heal ——这些细节仍在完整战报的「详细模式」里。
 *
 * 行号与动效计划**同一口径**：过滤 phase_start 后计数；`atMs` 用
 * `firstRowAtMs + row*stepMs`（Web 横幅第 0 行在 step 后出现，Android 立即）。
 * 这样横幅行动行与立绘动作/浮字同刻，不会因过滤细节行而错拍。
 * 注意：行动行白名单收窄**不重排行号**——细节事件仍占 `row`，否则会与动效错拍。
 */

import type { WireEvent } from './wireEvent';

export interface BannerActionLine {
  /** 源事件在「过滤 phase_start 后的事件列表」里的下标（与动效计划同一口径）。 */
  row: number;
  /** 相对回合开始的揭示时刻（ms）。 */
  atMs: number;
  ev: WireEvent;
}

/**
 * 回合行动行白名单（封闭；新增先问「这是不是一次行动」）。
 * 与 Android `ROUND_ACTION_KINDS`（BattleEventKinds.kt）同名同义（跨端契约）。
 */
export const ROUND_ACTION_KINDS = [
  'damage',
  'skill_used',
  'resonance',
  'switch',
  'faint',
  'revive',
  'leader_transform',
  'form_transform',
] as const;

const ACTION_KINDS = new Set<string>(ROUND_ACTION_KINDS);

export function isRoundActionKind(kind: string): boolean {
  return ACTION_KINDS.has(kind);
}

/** @deprecated 语义已泛化到回合记录；保留旧名为兼容既有调用。 */
export function isBannerActionKind(kind: string): boolean {
  return isRoundActionKind(kind);
}

/**
 * 回合记录 / 完整战报默认视图的事件投影：只保留行动事件（跳过阶段头与细节）。
 * 顺序 = 原始事件序；调用方自行决定渲染样式（纯函数，无 UI 依赖）。
 */
export function buildRoundActionEvents(events: WireEvent[]): WireEvent[] {
  return events.filter((ev) => ev.kind !== 'phase_start' && isRoundActionKind(ev.kind));
}

/**
 * 从原始事件流构建行动行。
 *
 * @param events 本回合原始事件（含 phase_start；顺序 = 引擎事件序）
 * @param stepMs 横幅步进（回放已按倍速除过）
 * @param firstRowAtMs 横幅第 0 行出现时刻（Web=stepMs，Android=0）
 */
export function buildBannerActionLines(
  events: WireEvent[],
  stepMs: number,
  firstRowAtMs: number,
): BannerActionLine[] {
  const lines: BannerActionLine[] = [];
  let row = -1;
  for (const ev of events) {
    if (ev.kind === 'phase_start') continue;
    row += 1;
    if (!isBannerActionKind(ev.kind)) continue;
    lines.push({ row, atMs: firstRowAtMs + row * stepMs, ev });
  }
  return lines;
}
