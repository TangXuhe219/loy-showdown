/**
 * ADR-333 P1：Windows **无感**我方身份观测（uid ↔ 昵称）。
 *
 * 链路：协议 `0x0102` 玩家档案（Tauri `assistant_protocol_pet_box` 的
 * `game{uid,account,name}`）→ 本模块 → `POST /player-identity/observe` →
 * 服务端 `player_identity` 表 → 对局历史「我方一侧」按 `myPlayerId` 取昵称。
 *
 * 三条纪律（与 ADR-333 §3.1 对齐）：
 * 1. **唯一来源 = 协议档案**：本模块不读任何 OCR/视觉名字，HTTP 层 `source` 恒为
 *    `protocol_0x0102_profile`（视觉名会被服务端 400，L1-020）；
 * 2. **无 UI、无用户操作**：用户拍板「不做绑定 UI」，账号↔游戏号关联全自动；
 * 3. **去重 + 失败上限**：同 (uid, 昵称) 只报一次（改名/换号才重报）；连续失败
 *    ≥ 3 次停手（F9 错误上限，不空转），下次对局重启后重新武装。
 *
 * 独立性：与对局生命周期无关（档案只在开盒子帧出现），故由低频定时器驱动。
 */
import { invoke } from '@tauri-apps/api/core';
import {
  extractPlayerIdentity,
  sameIdentity,
  type PlayerIdentityObservation,
} from '@web/core/playerIdentity';
import { observePlayerIdentity } from '@web/api/playerIdentity';

/** 上次成功上报的观测（跨重启保留，避免每次启动重报同一条）。 */
const LAST_REPORTED_KEY = 'loyshowdown.playerIdentity.lastReported';
/** 连续失败上限（F9：超过即停手，不刷屏、不空转）。 */
const MAX_CONSECUTIVE_FAILURES = 3;

let lastReported: PlayerIdentityObservation | null = loadLastReported();
let inflight = false;
let consecutiveFailures = 0;

function loadLastReported(): PlayerIdentityObservation | null {
  try {
    const raw = globalThis.localStorage?.getItem(LAST_REPORTED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { uid?: unknown; nickname?: unknown };
    if (typeof parsed?.uid !== 'number' || typeof parsed?.nickname !== 'string') return null;
    return { uid: parsed.uid, nickname: parsed.nickname };
  } catch {
    return null;
  }
}

function persistLastReported(value: PlayerIdentityObservation): void {
  try {
    globalThis.localStorage?.setItem(LAST_REPORTED_KEY, JSON.stringify(value));
  } catch {
    /* 存储不可用不影响主链（下次启动重报一次即可，服务端幂等） */
  }
}

/**
 * 一轮身份观测（幂等；未采到档案 / 与上次相同 / 已停手 ⇒ 立即返回）。
 *
 * 永不上抛：身份观测是旁路，失败不能影响对局主链（F10 小而专注）。
 */
export async function pollPlayerIdentityObservation(): Promise<void> {
  if (inflight || consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) return;
  inflight = true;
  try {
    const raw = await invoke<string>('assistant_protocol_pet_box');
    let snapshot: unknown = null;
    try {
      snapshot = raw ? JSON.parse(raw) : null;
    } catch {
      snapshot = null;
    }
    const observation = extractPlayerIdentity(snapshot);
    if (!observation || sameIdentity(observation, lastReported)) return;
    const ok = await observePlayerIdentity(observation);
    if (ok) {
      lastReported = observation;
      consecutiveFailures = 0;
      persistLastReported(observation);
    } else {
      consecutiveFailures += 1;
    }
  } catch {
    consecutiveFailures += 1;
  } finally {
    inflight = false;
  }
}

/** 测试/登出用：复位去重与失败计数（不读存储）。 */
export function resetPlayerIdentityObserver(): void {
  lastReported = null;
  consecutiveFailures = 0;
}

/** 当前已上报值（诊断用）。 */
export function lastReportedPlayerIdentity(): PlayerIdentityObservation | null {
  return lastReported;
}
