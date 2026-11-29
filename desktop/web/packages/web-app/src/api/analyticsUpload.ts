/**
 * 对局数据上传 API（ADR-027：stats / turns 双通道）
 *
 * 对齐 Flutter battle_upload_api_client.dart：
 * - POST /analytics/upload  — 脱敏对局统计行（单条或批量 ≤50，battle_uid 幂等）
 * - POST /analytics/turns   — 逐回合过程数据（{meta, turns}，≤50 行/请求，(battle_uid,turn_no) 幂等）
 *
 * 鉴权：复用 client（401 自动 refresh）；超时：stats 30s / turns 60s。
 * 错误三分法（调用方 battleUploader 消费）：
 * - 网络/5xx/超时 → 可重试（队列保留）
 * - 400（参数/白名单）/ 403（未同意隐私政策）→ 永久失败（丢弃并记录）
 *
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直接调用 API）、L1-013（网络 IO 收敛 API 层）
 */
import client from './client';

/** stats 统计行（对齐 Flutter _buildPayload 白名单字段） */
export interface StatsUploadEntry {
  /** 对局幂等键（客户端生成，≤128 字符） */
  battle_uid: string;
  /** 白名单：assistant_sim / manual_record（仅本地对局上传统计，防在线双计） */
  match_type: 'assistant_sim' | 'manual_record';
  /** ADR-252：只上传已判定局（未判定 = 判定失败/中断，不上传、不入统计池）。 */
  result: 'win' | 'loss';
  total_turns?: number;
  end_reason?: string;
  season_id?: string;
  started_at?: string;
  ended_at?: string;
  /** 我方队伍规格 JSON（服务端解析精灵名喂 pet_usage_stats；必填） */
  my_team_spec_json: string;
  opponent_team_spec_json?: string;
  pack_id?: string;
  pack_version?: string;
  is_ai_opponent?: number;
  /** 1 = AI 军师/助手指导下进行（训练侧降权，2026-08-10 污染防护） */
  assistant_guided?: number;
  ai_source?: string;
}

/** 逐回合数据行（对齐 Flutter UploadedBattleTurnRecord） */
export interface TurnUploadEntry {
  turn_no: number;
  /** 事件流 JSON 字符串（本地对局=日志增量文本数组；在线对局=结构化 BattleEvent 数组） */
  events_json: string;
  action0_json?: string;
  action1_json?: string;
  /** base64(f64 LE, 312 维)，本地对局由 WASM encode_state_features 产出；在线对局留空 */
  state_snapshot?: string;
}

/** turns 元信息（对齐 Flutter meta 白名单） */
export interface TurnsUploadMeta {
  battle_uid: string;
  schema_version: number;
  app_version: string;
  build_number: string;
  pack_id: string;
  pack_version: number;
  /** 白名单：assistant_sim / manual_record / pvp_human / pvp_ai / local_sim */
  match_type: string;
  /** ADR-252：未判定局不上传（历史 draw 行由服务端「不聚合」兜底，客户端不再产生）。 */
  result: 'win' | 'loss';
  season_id?: string;
  total_turns: number;
  ended_at?: string;
  assistant_guided?: number;
}

/** 上传 stats（单条发对象，批量发数组；服务端逐条幂等） */
export async function uploadStats(entries: StatsUploadEntry[]): Promise<unknown> {
  const body = entries.length === 1 ? entries[0] : entries;
  const { data } = await client.post('/analytics/upload', body, { timeout: 30000 });
  return data;
}

/** 上传逐回合数据（同一 battle_uid 可分块多次调用，服务端 upsert 幂等） */
export async function uploadTurns(meta: TurnsUploadMeta, turns: TurnUploadEntry[]): Promise<{
  battle_uid: string;
  accepted: number;
  is_idempotent: boolean;
}> {
  const { data } = await client.post('/analytics/turns', { meta, turns }, { timeout: 60000 });
  return data;
}
