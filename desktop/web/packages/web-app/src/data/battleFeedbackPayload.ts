/**
 * 对战反馈载荷（ADR-337）——把「这一局到底发生了什么」打成一份可复现的 JSON。
 *
 * ## 为什么要有这个文件
 *
 * 现有 Bug 上报只带一段描述 + 手工裁剪的精简快照（只有 HP/能量/阵亡），**不含回合事件**。
 * 于是「这个伤害算错了」这类问题无法复现：没有哪一回合、哪个技能、引擎给了什么推演。
 *
 * ## 载荷内容（最小可复现集）
 *
 * - 构建身份：`app_build_id`（版本/commit）+ `engine_hash`（WASM 契约指纹）
 * - 平台与页面
 * - 对局标识：房间号 / 对局 id / 对局类型
 * - **完整回合事件**（含 ADR-334 的伤害推演）
 * - 双方最终快照
 *
 * ## 边界
 *
 * - 只放**玩家自己看得到**的东西（CORR-BATTLE-062）：不塞敌方隐藏特性、不塞本地推断。
 * - 超过 2MB 时**显式截断并留标记**（`truncated: true` + `droppedTurns`），
 *   绝不静默裁成「看起来完整」（L1-019）。
 */
import { resolveAppVersion, resolvePlatform } from './eventQueueStore';
import { wasmContractHash } from '../wasm/battleCore';
import {
  FEEDBACK_PAYLOAD_MAX_BYTES,
  truncateTurnsToBudget,
  utf8Bytes,
  type TurnBatch,
} from './battleFeedbackTruncate';

// 上限与字节口径的单点在 battleFeedbackTruncate（纯函数模块，可脱离浏览器单测）。
export { FEEDBACK_PAYLOAD_MAX_BYTES, utf8Bytes };

export interface BattleFeedbackPayload {
  schema: 'loy-battle-feedback/v1';
  appBuildId: string;
  engineHash: string | null;
  platform: string;
  /** 页面来源（online-battle / local-ai / battle-detail / self-combat…）。 */
  surface: string;
  createdAt: string;
  roomId?: string | null;
  matchId?: number | null;
  battleKind?: string | null;
  /** 逐回合事件（原样事件数组；键名与战报/上传同源）。 */
  turns: Array<{ turn: number; events: unknown[] }>;
  /** 双方最终快照（调用方给，可为空）。 */
  finalState?: unknown;
  truncated?: boolean;
  droppedTurns?: number;
}

export interface BuildFeedbackPayloadParams {
  surface: string;
  turns: TurnBatch[];
  finalState?: unknown;
  roomId?: string | null;
  matchId?: number | null;
  battleKind?: string | null;
}

/**
 * 构建载荷（含超限截断）。
 *
 * 截断策略：从**最早的回合**开始丢（保留最近几回合 = 最可能是出问题的地方），
 * 丢弃数量写进 `droppedTurns`，`truncated` 置 true。
 */
export function buildBattleFeedbackPayload(params: BuildFeedbackPayloadParams): BattleFeedbackPayload {
  const base: BattleFeedbackPayload = {
    schema: 'loy-battle-feedback/v1',
    appBuildId: resolveAppVersion(),
    engineHash: (() => {
      try {
        return wasmContractHash() ?? null;
      } catch {
        return null;
      }
    })(),
    platform: resolvePlatform(),
    surface: params.surface,
    createdAt: new Date().toISOString(),
    roomId: params.roomId ?? null,
    matchId: params.matchId ?? null,
    battleKind: params.battleKind ?? null,
    turns: [...params.turns],
    ...(params.finalState !== undefined ? { finalState: params.finalState } : {}),
  };

  // 超限截断单点在 battleFeedbackTruncate（纯函数，含 truncated/droppedTurns 标记）。
  return truncateTurnsToBudget(base);
}

/** 载荷 → 可读文本（剪贴板 / 下载降级用；与 JSON 等价，便于人工粘贴）。 */
export function payloadToText(payload: BattleFeedbackPayload): string {
  return JSON.stringify(payload, null, 2);
}
