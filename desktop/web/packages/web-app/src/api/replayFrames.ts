import client from './client';
import type { ReplayFrame } from '../data/replayStore';

/**
 * 2026-11-24（用户口径：云端回放要与本机影子回放完全一致，缓存优先 + 数量限制）：
 * 影子帧云端存储（`battle_replay_frames`，幂等键 `(account, battle_id)`）。
 *
 * - 上传：采集端（Windows）本机落库成功后尽力上传；失败只影响"跨设备可看"，不阻断本机回放；
 * - 读取：404 = 该局无影子帧（旧局/非采集端局），是正常空态；网络失败同样返回 null
 *   （调用方自动退回真值回放面板，不阻断页面）；
 * - 只归本人：账号由服务端从 JWT 取，本模块不传账号参数（同 replayFacts）。
 */
export interface ReplayFramesAck {
  stored: boolean;
  battleId: string;
  frames: number;
  bytes: number;
}

/** 上传一局影子帧（尽力而为；失败返回 null 不抛——本机回放不受影响）。 */
export async function uploadReplayFrames(
  battleId: string,
  frames: ReplayFrame[],
): Promise<ReplayFramesAck | null> {
  try {
    const { data } = await client.post<ReplayFramesAck>('/battle-replay-frames', { battleId, frames });
    return data;
  } catch {
    return null;
  }
}

/** 拉一局影子帧；不存在（404）/网络失败 ⇒ `null`（UI 退回真值回放，不伪造）。 */
export async function fetchReplayFrames(
  battleId: string,
): Promise<{ frames: ReplayFrame[]; storedAt?: string } | null> {
  try {
    const { data } = await client.get<{ frames?: ReplayFrame[]; storedAt?: string }>(
      `/battle-replay-frames/${encodeURIComponent(battleId)}`,
    );
    return data?.frames && data.frames.length > 0 ? { frames: data.frames, storedAt: data.storedAt } : null;
  } catch {
    return null;
  }
}
