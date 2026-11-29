import client from './client';
import type { PlayerIdentityObservation } from '../core/playerIdentity';
import { PLAYER_IDENTITY_SOURCE_PROTOCOL } from '../core/playerIdentity';

/**
 * ADR-333 P1：上报我方身份观测（**无感**，无 UI 入口）。
 *
 * 唯一合法来源 = 协议 `0x0102` 玩家档案；服务端按 `source` 白名单校验，
 * 视觉/OCR 名称一律被拒（L1-020 零权级）。
 *
 * 调用方负责去重（同 uid+昵称不必重复上报）；本函数只负责一次 HTTP 往返。
 */
export async function observePlayerIdentity(
  observation: PlayerIdentityObservation,
): Promise<boolean> {
  const { data } = await client.post<{ ok: boolean }>('/player-identity/observe', {
    uid: observation.uid,
    nickname: observation.nickname,
    source: PLAYER_IDENTITY_SOURCE_PROTOCOL,
  });
  return data?.ok === true;
}
