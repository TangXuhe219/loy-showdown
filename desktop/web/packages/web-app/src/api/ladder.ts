//! ADR-320 D10：轻量天梯快照 API（只坐标；只收排位；只计 self）。
//
// 与 `POST /pvp-battle-records` 解耦：`ranked_ai` 的 `realPvp=false` 会被完整记录闸挡掉，
// 由本接口单独进天梯（不进统计池、不带队伍/技能/回合）。
import client from './client';

export type LadderMatchKind = 'ranked_human' | 'ranked_ai';

export interface LadderObserveInput {
  /** 游戏 uin（用户自己的 id；服务端哈希成 subject_id）。 */
  gameUin: number;
  matchKind: LadderMatchKind;
  /** 当前段位星（协议 f5 / f22.new）。 */
  star: number;
  /** 全服名次（低段 0；大师段非零）。 */
  rankOrder?: number | null;
  /** 大师胜点（低段 0）。 */
  masterScore?: number | null;
  /** 赛季最高星（协议 f12；游戏 UI 不显示，平台标「协议内部/平台统计」）。 */
  seasonMaxStar?: number | null;
  /** 对局 id（十进制字符串；有则服务端按此幂等，重放安全）。 */
  battleId?: string;
  /** RFC3339；缺省 = 服务端当前时间。 */
  observedAt?: string;
}

/** 上报一条轻量天梯快照；失败由调用方决定是否吞掉（不阻塞对局主链）。 */
export async function observeLadderSnapshot(input: LadderObserveInput): Promise<void> {
  await client.post('/ladder/observe', input);
}
