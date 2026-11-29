/**
 * 3v3 选秀征召 REST 阶段机客户端（2026-10-15 二次拍板流程）。
 *
 * 契约：`GET /match/draft/state` 轮询（同步揭示：进行中本轮对方内容不回传；
 * 配装双盲：只回传本人）+ `POST /match/draft/action` 提交（pick/ban/config，
 * 每阶段每方一次）。服务端权威计时，超时自动兜底。
 */
import client from './client';

export interface DraftPickDto {
  formUid: string;
  name: string;
  familyId: string;
}

export interface DraftStateDto {
  phase: 'pick1' | 'pick2' | 'ban' | 'pick3' | 'config' | 'done';
  seq: number;
  deadline_ms: number;
  now_ms: number;
  you_submitted: boolean;
  opponent_submitted: boolean;
  your_picks: DraftPickDto[];
  opponent_picks: DraftPickDto[];
  your_ban: string | null;
  opponent_ban: string | null;
  your_config_submitted: boolean;
  done: boolean;
}

export async function getDraftState(roomId: string): Promise<DraftStateDto> {
  const { data } = await client.get<DraftStateDto>('/match/draft/state', { params: { room_id: roomId } });
  return data;
}

export interface DraftActionParams {
  roomId: string;
  kind: 'pick' | 'ban' | 'config';
  /** kind=pick：身份三字段（服务端揭示卡消费） */
  formUid?: string;
  name?: string;
  /** kind=pick/ban：家族链键 */
  familyId?: string;
  /** kind=config：完整 TeamSpec（teamToServerSpec 产物；3 只身份须与己方征召一致） */
  team?: unknown;
}

export async function postDraftAction(p: DraftActionParams): Promise<{
  status: 'accepted' | 'done';
  phase: DraftStateDto['phase'];
  seq: number;
  deadline_ms: number;
  you_submitted: boolean;
}> {
  const body: Record<string, unknown> = { room_id: p.roomId, kind: p.kind };
  if (p.kind === 'pick') {
    body.formUid = p.formUid;
    body.name = p.name;
    body.familyId = p.familyId;
  } else if (p.kind === 'ban') {
    body.familyId = p.familyId;
  } else {
    body.team = p.team;
  }
  const { data } = await client.post('/match/draft/action', body);
  return data;
}
