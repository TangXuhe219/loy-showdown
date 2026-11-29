/**
 * ADR-333 P1：我方身份（uid ↔ 昵称）——**纯函数**抽取与校验。
 *
 * 唯一来源 = 协议 `0x0102` 玩家档案（服务端 `PetBoxSnapshot.game{uid, account, name}`，
 * 见 `core/protocol-wire/src/pet_box.rs` 的 `PlayerProfile`）。
 *
 * **视觉/OCR 名称禁止进入本链路**（L1-020 零权级；用户 2026-11-10 拍板：99% 正确率的
 * 视觉也会让 1% 的局无法归属）。本模块只搬运协议事实，不做任何猜测性补全。
 */

/** 一条身份观测（与服务端 `POST /player-identity/observe` 契约同形状）。 */
export interface PlayerIdentityObservation {
  /** 游戏内 uid（与 `0x132c` 名单 `f13` / `myPlayerId` 同空间）。 */
  uid: number;
  /** 档案昵称（协议原文，trim 后非空且 ≤64 字符）。 */
  nickname: string;
}

/** 服务端唯一合法的身份来源标识（枚举封闭；新增来源须先改 ADR-333）。 */
export const PLAYER_IDENTITY_SOURCE_PROTOCOL = 'protocol_0x0102_profile';

/**
 * 从精灵盒子快照（`PetBoxSnapshot v1`）抽取身份观测。
 *
 * 判据（缺一即 `null`，不猜）：
 * - `game.uid` 为正的安全整数（快照里是字符串，兼容数值）；
 * - `game.name` 为字符串，trim 后非空且 ≤64 字符。
 *
 * 快照未采到档案时 `game` 各字段为 `null` ⇒ 返回 `null`（调用方跳过本轮，不报空名）。
 */
export function extractPlayerIdentity(snapshot: unknown): PlayerIdentityObservation | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const game = (snapshot as { game?: unknown }).game;
  if (!game || typeof game !== 'object') return null;
  const rawUid = (game as { uid?: unknown }).uid;
  const uid =
    typeof rawUid === 'string'
      ? Number(rawUid)
      : typeof rawUid === 'number'
        ? rawUid
        : Number.NaN;
  if (!Number.isSafeInteger(uid) || uid <= 0) return null;
  const rawName = (game as { name?: unknown }).name;
  if (typeof rawName !== 'string') return null;
  const nickname = rawName.trim();
  if (nickname.length === 0 || nickname.length > 64) return null;
  return { uid, nickname };
}

/** 两次观测是否等价（去重上报用；改名/换号视为不同）。 */
export function sameIdentity(
  a: PlayerIdentityObservation | null,
  b: PlayerIdentityObservation | null,
): boolean {
  if (!a || !b) return a === b;
  return a.uid === b.uid && a.nickname === b.nickname;
}
