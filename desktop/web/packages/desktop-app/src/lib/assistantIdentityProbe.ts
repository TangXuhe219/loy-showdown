/**
 * ADR-225 S-P1-b · 身份判定消费与角标裁决触发（2026-10-29）。
 *
 * 职责边界（F10 单一职责）：本模块**只做接线**——
 * 1. 消费 Rust 的 `identity_verdict` 协议事件（每局至多一条）；
 * 2. `mode != unknown` ⇒ 直接把判定写进三态机证据位（`noteIdentityVerdict`）；
 * 3. `mode == unknown` 且 `needsBadgeProbe` ⇒ **每局至多一次**调用
 *    `assistant_badge_probe` 命令（Rust 侧截图 + OCR + 裁决 + 按需刷新锚点），
 *    再把结果写进证据位。
 *
 * 判定逻辑一律在 Rust（L1-003 / L1-016）：本模块不做任何「谁是參战方」的推断，
 * 只把 Rust 的结论转交给显示层。这是修「侧别反 / 观战误判」的关键——
 * 前后端各判一次必然分叉。
 *
 * 为什么每局一次：角标是静态 UI 元素，同一局反复读没有新信息；而截图 + OCR 有成本
 * （~50-150ms + 一次屏幕抓取）。若读不出（窗口未就绪/OCR 失败），本局维持 unknown，
 * 由 ADR-221 的「回合收束 ≥2 ⇒ spectate 置信」兜底，不做重试风暴。
 */

import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { diagLog } from './assistantCapture';
import { getTargetProcessName } from './assistantCapture';
import { EVENT_PROTOCOL_FEED } from './protocolFeed';
import type { ProtocolFeedPayload } from './assistantProtocolSeam';
import { noteIdentityVerdict, type AssistantViewMode } from './assistantViewMode';

/** Rust 侧身份判定的事件体（`identityJson` 解析后形状，见 `assistant_identity_verdict.rs`）。 */
export interface IdentityVerdictPayload {
  mode: AssistantViewMode;
  myPlayerId: number | null;
  anchor: number | null;
  needsBadgeProbe: boolean;
  sidePlayerIds: number[];
}

/** `assistant_badge_probe` 命令返回体（见 `assistant_identity_badge::BadgeProbeOutcome`）。 */
export interface BadgeProbeOutcome {
  mode: AssistantViewMode;
  myPlayerId: number | null;
  badgeId: number | null;
  badgeText: string;
  anchorRefreshed: boolean;
  reason: string | null;
}

/** 本局是否已发起过角标探测（每局一次；`resetIdentityProbeForNewBattle` 复位）。 */
let probedThisBattle = false;
let pending: Promise<UnlistenFn> | null = null;
let started = false;
/** 本局最近一次判定（诊断/上传侧消费；与三态机证据位同源）。 */
let lastVerdict: IdentityVerdictPayload | null = null;

/** 解析 `identityJson`（形状不符 ⇒ null，不猜）。 */
export function parseIdentityJson(raw: string | null | undefined): IdentityVerdictPayload | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<IdentityVerdictPayload>;
    const mode = v.mode;
    if (mode !== 'participate' && mode !== 'spectate' && mode !== 'unknown') return null;
    const ids = Array.isArray(v.sidePlayerIds)
      ? v.sidePlayerIds.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0)
      : [];
    return {
      mode,
      myPlayerId: typeof v.myPlayerId === 'number' && v.myPlayerId > 0 ? v.myPlayerId : null,
      anchor: typeof v.anchor === 'number' && v.anchor > 0 ? v.anchor : null,
      needsBadgeProbe: v.needsBadgeProbe === true,
      sidePlayerIds: ids,
    };
  } catch {
    return null;
  }
}

/**
 * 处理一条身份判定：写证据位；二义且未探测过 ⇒ 触发角标裁决。
 *
 * 返回最终生效的模式（`null` = 本条无效，未做任何事）。
 */
export async function applyIdentityVerdict(
  verdict: IdentityVerdictPayload,
): Promise<AssistantViewMode | null> {
  lastVerdict = verdict;
  const originalMode = verdict.mode;
  if (verdict.mode !== 'unknown') {
    noteIdentityVerdict(verdict.mode);
    diagLog(
      'identity',
      `每局判定 ${verdict.mode}（myPlayerId=${verdict.myPlayerId ?? '-'} anchor=${verdict.anchor ?? '-'} 两侧=${verdict.sidePlayerIds.join('/')}）`,
    );
    // ADR-454 D7/Q3：participate 携带 needsBadgeProbe（陈旧锚点复核）时也要走一次角标，
    // 否则陈旧锚点局永远无法自愈。只接受「更强的正证」，不改判、不降级。
    if (!verdict.needsBadgeProbe || probedThisBattle) return verdict.mode;
  } else {
    // 二义：观战 ∨ 锚点过期（ADR-225 §2.2）。角标是唯一能区分的正面证据。
    if (!verdict.needsBadgeProbe || probedThisBattle) return null;
  }
  probedThisBattle = true;
  const sidePlayerIds = verdict.sidePlayerIds;
  if (sidePlayerIds.length === 0) {
    diagLog('identity', '二义/复核但 roster 无有效 playerId——跳过角标裁决（不猜）');
    return originalMode === 'unknown' ? null : originalMode;
  }
  try {
    const outcome = await invoke<BadgeProbeOutcome>('assistant_badge_probe', {
      processName: getTargetProcessName(),
      sidePlayerIds,
    });
    if (originalMode === 'unknown' && outcome.mode !== 'unknown') {
      noteIdentityVerdict(outcome.mode);
    }
    // ★ ADR-392：角标读数 = 本机当前登录账号 = 当前操作主体（probe 语义即此）。
    // 参战 ⇒ 回写真值链的 myPlayerId（经注册口，避免 probe→truthFeed 循环依赖）：
    // 修正被陈旧锚点/污染恢复值带偏的侧别，并经 setMyPlayerId 持久化——下一局
    // 开局恢复即正确（好友对战侧别判反事故的自愈出口）。
    if (outcome.mode === 'participate' && typeof outcome.myPlayerId === 'number' && outcome.myPlayerId > 0) {
      if (originalMode !== 'participate' || outcome.myPlayerId !== verdict.myPlayerId) {
        badgeIdentityApplier?.(outcome.myPlayerId);
      }
    }
    diagLog(
      'identity',
      `角标裁决 ${outcome.mode}（badge=${outcome.badgeId ?? '读不出'} 原文="${outcome.badgeText}" ` +
        `锚点刷新=${outcome.anchorRefreshed ? '是' : '否'}${outcome.reason ? ` · ${outcome.reason}` : ''}）`,
    );
    // 原判 participate ⇒ 角标的 spectate/unknown 不作为降级依据（正证在手，ADR-414 单向升格）。
    if (originalMode !== 'unknown') return originalMode;
    return outcome.mode;
  } catch (e) {
    // 命令失败（窗口未就绪/OCR 不可用）：本局维持 unknown，由回合置信兜底，不重试。
    diagLog('identity', `角标裁决命令失败（本局维持 unknown）：${String(e)}`);
    return originalMode === 'unknown' ? null : originalMode;
  }
}

/**
 * ADR-392：角标裁决 → 真值链回写注册口（依赖倒置，同 `registerEngineInjector` 形态——
 * probe 模块不得反向 import truthFeed，防循环；truthFeed 持有 setMyPlayerId，模块装载时注册）。
 */
let badgeIdentityApplier: ((pid: number) => void) | null = null;
export function registerBadgeIdentityApplier(fn: ((pid: number) => void) | null): void {
  badgeIdentityApplier = fn;
}

/** 本局最近一次判定（诊断/上传侧取 myPlayerId 用；`null` = 尚未收到）。 */
export function getLastIdentityVerdict(): IdentityVerdictPayload | null {
  return lastVerdict;
}

/** 新对局复位（挂 `resetViewModeForNewBattle` 同一处；角标探测配额随局重置）。 */
export function resetIdentityProbeForNewBattle(): void {
  probedThisBattle = false;
  lastVerdict = null;
}

/**
 * 常驻订阅 `identity_verdict`（幂等）。与 `startProtocolFeedListener` 并列——
 * 两者都监听同一事件但职责不同（seam 维护白名单/回合，本模块维护身份判定），
 * 分属不同 evidence 域，不构成重复实现（L1-016）。
 */
export function startIdentityVerdictListener(): Promise<UnlistenFn> | null {
  if (started) return pending;
  started = true;
  pending = listen<ProtocolFeedPayload>(EVENT_PROTOCOL_FEED, (event) => {
    const payload = event.payload;
    if (!payload || payload.kind !== 'identity_verdict') return;
    const verdict = parseIdentityJson(payload.identityJson);
    if (!verdict) {
      diagLog('identity', 'identityJson 形状不符——忽略（不猜）');
      return;
    }
    void applyIdentityVerdict(verdict);
  });
  return pending;
}
