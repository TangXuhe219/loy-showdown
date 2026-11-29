/**
 * 对战匹配 / 对局上报 API 封装（M2c 在线对战）
 *
 * 服务端契约（core/battle-server/src/routes/match_queue.rs / match_report.rs）：
 * - POST /match/queue        {player_name, team: TeamSpec, pack_family_id, allow_ai, ai_only}
 *   → {status: 'queued'|'matched', room_id?, player_id?}
 * - POST /match/queue/wait   （无 body）→ {status: 'queued'|'matched', room_id?, player_id?}
 * - POST /match/queue/leave  → {status: 'left'}
 * - POST /match/report       {room_id} → {match_id, is_idempotent, player_a?, player_b?}
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）、L1-005（UI 经状态容器调用）
 */
import client from './client';
import type { ServerTeamSpec } from '../core/teamToServerSpec';

/** 入队响应（撮合成功时携带 room_id + player_id） */
export interface QueueResponse {
  status: 'queued' | 'matched' | string;
  room_id?: string;
  player_id?: string;
  message?: string;
}

/** 入队参数 */
export interface JoinQueueParams {
  player_name: string;
  team: ServerTeamSpec;
  pack_family_id?: string;
  /** 对战格式（'singles66' 缺省 / 'draft3v3'；2026-10-15 同格式才配对）。 */
  format?: string;
  allow_ai?: boolean;
  ai_only?: boolean;
}

/** 加入匹配队列（返回 queued 或直接 matched）。
 * allow_ai 默认 true：对齐 Dart 66 单打语义——入队后向在线玩家广播神秘人挑战 +
 * 服务端按动态 7~15s AI 回退窗口（compute_ai_timeout_ms，2026-09-01 对齐 Dart `_computeAiTimeout`）
 * 内无人撮合/接受则回退 AI（服务端下发 ai_fallback，Web 端经 waitQueue 静默转本地 AI 对战）。 */
export async function joinQueue(p: JoinQueueParams): Promise<QueueResponse> {
  const { data } = await client.post<QueueResponse>('/match/queue', {
    player_name: p.player_name,
    team: p.team,
    pack_family_id: p.pack_family_id ?? 'com.loy',
    format: p.format ?? 'singles66',
    allow_ai: p.allow_ai ?? true,
    ai_only: p.ai_only ?? false,
  });
  return data;
}

/** 轮询撮合结果（入队后周期调用，直至 matched） */
export async function waitQueue(): Promise<QueueResponse> {
  const { data } = await client.post<QueueResponse>('/match/queue/wait');
  return data;
}

/** 退出匹配队列 */
export async function leaveQueue(): Promise<{ status: string }> {
  const { data } = await client.post<{ status: string }>('/match/queue/leave');
  return data;
}

/** 对局上报（零信任：仅 room_id；服务端从内存 Room 取权威数据并幂等落库）。
 * W40/7C-4：match_id 为服务端数字序号（参考端 as num 强转），UUID 移 match_uuid。 */
export async function reportMatch(roomId: string): Promise<{
  match_id: number;
  match_uuid?: string | null;
  is_idempotent: boolean;
  cancelled?: boolean;
  player_a?: { id: string; rating: number };
  player_b?: { id: string; rating: number };
}> {
  const { data } = await client.post('/match/report', { room_id: roomId });
  return data;
}

/** 本地 AI 对局结果上报（B1 · 对齐 Flutter MatchReportApiClient.reportAiLocal）。
 *
 * 服务端契约（core/battle-server/src/routes/match_report.rs report_ai_local_match）：
 * - 本地 AI 对局全程本地引擎结算（服务端无 Room），MVP 信任客户端上报的 result/turns
 * - battle_uid 必须 'local_' 前缀（幂等键；重复上报返回 is_idempotent=true，不重复加分）
 * - ai_difficulty：intermediate/expert/master（决定 AI 共享账号 ai_<difficulty> 的评分锚点）
 * - 需登录（AuthUser）；服务端按账号日限 30 次（超限 429）
 * 响应：{match_id, is_idempotent, player_a, player_b, scored, match_kind, coin_reward}
 * （W40/7C-4：match_id 数字序号 + match_uuid；ADR-054：scored/match_kind 透出计分口径）
 *
 * **计分口径（ADR-054，用户 2026-09-21 拍板）**：`aiSource='fallback'`（人人匹配降级为 AI）
 * 才计分（Glicko + 胜负 + 洛奕币，match_kind='ranked'）；`'explicit'`（主动选 AI 对战）
 * **不计分**（三者皆不变，match_kind='casual' 仅留对局历史）。缺省 = explicit。 */
export async function reportAiLocal(p: {
  battleUid: string;
  /** ADR-252：只有已判定局上报（未判定无胜负可计）。 */
  result: 'win' | 'loss';
  totalTurns: number;
  aiDifficulty: 'intermediate' | 'expert' | 'master';
  /** ADR-054：AI 对局来源；缺省 = explicit（不计分） */
  aiSource?: 'explicit' | 'fallback';
  playerTeamSpecJson?: string;
  opponentTeamSpecJson?: string;
  packFamilyId?: string;
  packVersion?: string;
}): Promise<{
  match_id: number;
  match_uuid?: string | null;
  is_idempotent: boolean;
  player_a?: { id: string; rating: number };
  player_b?: { id: string; rating: number };
  /** ADR-054：本局是否计分（false = 主动 AI 对战，评分/胜负/洛奕币均不变） */
  scored?: boolean;
  /** ADR-054：'ranked'（计分）/ 'casual'（不计分） */
  match_kind?: string;
  coin_reward?: { awarded: number; balance: number };
}> {
  const { data } = await client.post('/match/report-ai-local', {
    battle_uid: p.battleUid,
    result: p.result,
    total_turns: p.totalTurns,
    ai_difficulty: p.aiDifficulty,
    // ADR-054：显式声明来源（缺省服务端按 explicit 处理 = 不计分）
    ai_source: p.aiSource ?? 'explicit',
    player_team_spec_json: p.playerTeamSpecJson,
    opponent_team_spec_json: p.opponentTeamSpecJson,
    pack_family_id: p.packFamilyId ?? '',
    pack_version: p.packVersion ?? '',
  });
  return data;
}

/** ADR-113 选秀反制对局结果上报（POST /match/report-draft）。
 *
 * 服务端契约（core/battle-server/src/routes/draft_battle.rs report_draft_match）：
 * - battle_uid 必须 'draft_' 前缀（幂等键，重复上报 is_idempotent=true）
 * - draft_token = generate 下发的一次性令牌：服务端校验并原子消费（重放 → 400），
 *   每局奖励（胜 +8 / 负 +2）只在令牌首次消费时发放，日上限 20（reason=
 *   'draft_mode_reward' 独立日限维度）；match_kind='draft_pve' 不进任何评分口径
 * - coreId 透传落库（小轴素材链：draft_generations ↔ match_records ↔ uploaded_battles）。
 * 响应：{match_id, match_uuid, is_idempotent, coin_reward{awarded, balance}} */
export async function reportDraftMatch(p: {
  battleUid: string;
  draftToken: string;
  coreId: string;
  /** ADR-252：只有已判定局上报（未判定无胜负可计）。 */
  result: 'win' | 'loss';
  totalTurns: number;
  playerTeamSpecJson?: string;
  opponentTeamSpecJson?: string;
}): Promise<{
  match_id: number;
  match_uuid?: string | null;
  is_idempotent: boolean;
  coin_reward?: { awarded: number; balance: number };
}> {
  const { data } = await client.post('/match/report-draft', {
    battle_uid: p.battleUid,
    draft_token: p.draftToken,
    core_id: p.coreId,
    result: p.result,
    total_turns: p.totalTurns,
    player_team_spec_json: p.playerTeamSpecJson,
    opponent_team_spec_json: p.opponentTeamSpecJson,
  });
  return data;
}

/** 神秘人挑战接受（M3：先到先得配对；失败返回 status=error + 中文 message）。 */
export async function acceptChallenge(p: {
  challengeId: string;
  playerName: string;
  team: ServerTeamSpec;
  packFamilyId?: string;
}): Promise<{
  status: string;
  room_id?: string;
  player_id?: string;
  opponent_name?: string;
  error?: string;
  message?: string;
}> {
  const { data } = await client.post('/match/challenge/accept', {
    challenge_id: p.challengeId,
    player_name: p.playerName,
    team: p.team,
    pack_family_id: p.packFamilyId ?? 'com.loy',
    pack_version: '',
  });
  return data;
}
