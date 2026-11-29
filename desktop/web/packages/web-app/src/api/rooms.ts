/**
 * 自建房间 API 封装（M2b · 服务端内存房间）
 *
 * 服务端契约（core/battle-server/src/routes/rooms.rs + referee.rs）：
 * - POST /rooms/custom        {player_name, team, client_player_id?} → {room_id, player_id, room_code}
 * - POST /rooms/join-by-code  {room_code, player_name, team, client_player_id?} → {room_id, player_id} | 404
 * - POST /rooms/{id}/start    {} → {status: 'starting'} | 403 非房主 | 409 对手未加入/离线
 * - DELETE /rooms/{id}/leave  {} → {removed: true}
 * - GET /rooms/{id}/status    → {status, is_host, room_code?, opponent_name?}
 *   （房间不存在时返回 HTTP 200 + {status:'not_found'}，不是 404）
 *
 * 身份说明：所有端点以 JWT sub 为准，body/query 的 player_id 仅兼容保留（Srv-P0-2），
 * 故本层不传 player_id。
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）、L1-005（UI 经状态容器调用）
 */
import client from './client';
import type { ServerTeamSpec } from '../core/teamToServerSpec';

/** 创建/加入房间响应 */
export interface RoomCreateResponse {
  room_id: string;
  player_id: string;
  room_code?: string;
}

/** 房间状态响应（对齐 referee::room_status；not_found 为 200 状态码） */
export interface RoomStatusResponse {
  status: 'waiting' | 'ready' | 'starting' | 'in_battle' | 'ended' | 'not_found';
  is_host?: boolean;
  room_code?: string;
  opponent_name?: string | null;
  /** 对战格式（服务端权威 = 房主建房时决定；客端据此进征召页/对战页） */
  format?: 'singles66' | 'draft3v3';
  opponent_avatar_url?: string | null;
}

/** 创建自建房间（房主；返回 room_id + player_id + 6 位 room_code） */
export async function createCustomRoom(p: {
  player_name: string;
  team: ServerTeamSpec;
  client_player_id?: string;
  /** 对战格式（'singles66' 缺省 / 'draft3v3'；2026-10-15 房间同征召流程）。 */
  format?: string;
}): Promise<RoomCreateResponse> {
  const { data } = await client.post<RoomCreateResponse>('/rooms/custom', {
    player_name: p.player_name,
    team: p.team,
    client_player_id: p.client_player_id,
    format: p.format ?? 'singles66',
  });
  return data;
}

/** 通过房间码加入（客端；404 → 房间不存在/已满/非自建/非 Waiting） */
export async function joinRoomByCode(p: {
  room_code: string;
  player_name: string;
  team: ServerTeamSpec;
  client_player_id?: string;
}): Promise<RoomCreateResponse> {
  const { data } = await client.post<RoomCreateResponse>('/rooms/join-by-code', {
    room_code: p.room_code,
    player_name: p.player_name,
    team: p.team,
    client_player_id: p.client_player_id,
  });
  return data;
}

/** 房主开始对战（仅房主 + Ready + 对手 10s 内在线） */
export async function startRoom(roomId: string): Promise<{ status: string }> {
  const { data } = await client.post<{ status: string }>(`/rooms/${roomId}/start`, {});
  return data;
}

/** 离开房间（房主离开销毁房间；客端离开回 Waiting；InBattle/Ended 禁止离开）。
 * 注意：服务端 leave_room 用 axum `Json` extractor 解析 body，必须携带 JSON body（{}）。 */
export async function leaveRoom(roomId: string): Promise<{ removed: boolean }> {
  const { data } = await client.delete<{ removed: boolean }>(`/rooms/${roomId}/leave`, { data: {} });
  return data;
}

/** 查询房间状态（每次调用刷新服务端 last_seen_at，供房主 start 在线判定）。
 * player_id 走 query 兼容保留（服务端身份以 JWT 为准，Srv-P0-2）。 */
export async function roomStatus(roomId: string, playerId?: string): Promise<RoomStatusResponse> {
  const query = playerId ? `?player_id=${encodeURIComponent(playerId)}` : '';
  const { data } = await client.get<RoomStatusResponse>(`/rooms/${roomId}/status${query}`);
  return data;
}
