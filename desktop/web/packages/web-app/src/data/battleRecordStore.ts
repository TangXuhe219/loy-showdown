/**
 * 对局记录数据层（本地存储 · 对齐 Flutter battles 表 + battleTurns）
 *
 * 对局结束时（左右互搏 / AI 对战）从引擎快照 + 全量日志构建记录：
 * - 结果 / 回合数 / 结束原因 / 时间戳（列表按 endedAt 降序）
 * - 每回合关键事件（按「═══ 行动回合 N」分割，控制存储体积）
 * - 阵容快照（对齐 Flutter myTeamSnapshot / opponentTeamSnapshot）
 * - 结构化回合记录（对齐 Flutter BattleTurns，含双方操作选择）
 *
 * ✅ 符合 L1-001（数据层独立）、L1-008（存储 key 集中）
 */
import type { BattleSnapshot } from '../wasm/battleCore';
import { safeStorage } from '../utils/safeStorage';

/**
 * 单回合结构化动作（2026-10-18 悬浮助手结算落库用）。
 *
 * 来源 = Rust 回合状态机 `protocol_wire::round_assembly` 的收束账本
 * （`protocolTruthFeed.getRoundHistory()`），即浮窗 ⑥ 对局动态所见的那份真值：
 * 技能/特性/换人/阵亡/共鸣/效果行，伤害行还带伤害值与剩余血量。
 * 与 [BattleTurnEvent.structuredEvents]（服务端协议事件 {kind,payload} JSON）是两套契约——
 * 后者按 WireEvent 渲染，本类型按助手行动行直接渲染（text 已成文，免二次反查）。
 */
export interface BattleTurnAction {
  side: 'my' | 'enemy' | 'unknown';
  /** 行动类别：skill / trait / switch / faint / magic / buff / damage 等（随源透传，不枚举收窄） */
  kind: string;
  /** 已成文的整行（含「我方/敌方」前缀与【】标记）。 */
  text: string;
  /** 伤害行：伤害值（缺省/null = 非伤害行或协议未带）。 */
  damage?: number | null;
  /** 伤害行：结算后剩余血量（缺省/null = 协议未带）。 */
  hpAfter?: number | null;
  /** 效果行：效果 id（名修正的锚点）。 */
  effectId?: number | null;
}

/** 单回合事件块（对齐 Flutter battleTurns 的回合事件流） */
export interface BattleTurnEvent {
  turn: number;
  /** 事件文本行（引擎日志行 / 服务端事件渲染文本；B18 起不再截断，存完整行） */
  events: string[];
  /**
   * B18：完整结构化事件（每项 = 服务端协议事件 {kind, payload} 的 JSON 串，不截断）。
   * 仅在线对局（evt_turn_result.events）落盘；引擎日志型回合无此字段，详情页按文本渲染。
   * 对齐 Flutter battle_turns 存完整事件流的复盘粒度。
   */
  structuredEvents?: string[];
  /**
   * 2026-10-18：悬浮助手实战局的逐回合结构化动作（协议回合账本快照）。
   * 有值时详情页优先按行动行渲染（侧色条 + 伤害/剩血原文），`events` 同步为同源文本行
   * （旧端回退/文本消费仍可用）；无值 = 旧记录或非助手局，保持原渲染路径。
   */
  structuredActions?: BattleTurnAction[];
}

/**
 * 结构化回合记录（对齐 Flutter BattleTurns 结构化操作）。
 * 每回合存储双方操作选择，支持对局复盘回放。
 */
export interface StructuredTurn {
  turn: number;
  /** 我方操作（skill=选招 / switch=换人 / forfeit=认输） */
  myAction?: { type: 'skill' | 'switch' | 'forfeit'; skillId?: number; switchToSlot?: number };
  /** 对手操作（在线模式下部分可见；本地 AI 对局为 undefined——引擎内部决策） */
  opponentAction?: { type: 'skill' | 'switch' | 'forfeit'; skillId?: number; switchToSlot?: number };
}

/** 对局记录（对齐 Flutter BattleRecord 核心字段） */
export interface BattleRecord {
  id: string;
  /** 我方名（队伍1 / 玩家） */
  playerName: string;
  /** 对手名（队伍2 / AI） */
  opponentName: string;
  /**
   * 我方视角结果（ADR-252）：只有「胜 / 负」是**已判定**结果，未判定单列 `unknown`。
   *
   * 游戏没有平局（用户口径 2026-10-30「本质就是个 0 和游戏」）——`draw` 不是第三种结果，
   * 而是判定失败信号；契约上已废弃，读侧一律折叠为 `unknown`（见 {@link normalizeBattleRecord}）。
   */
  result: 'win' | 'loss' | 'unknown';
  totalTurns: number;
  /**
   * 结束原因：all_pets_fainted / lives_depleted / max_turns / forfeit（本地引擎局）；
   * 助手局按真实来源写 protocol_settle / manual_stop / new_game_boundary / silent_leave
   * （ADR-252 D4 + A2 静默离局，不再一律写 lives_depleted——手动停止的未判定局被标成
   * 「生命格归 0 判负」是假信息）。
   */
  endReason: string;
  endedAt: number;
  turns: BattleTurnEvent[];

  // ── 新增：阵容快照（对齐 Flutter myTeamSnapshot / opponentTeamSnapshot） ──
  /** 我方阵容快照 JSON（对局开始时冻结，含完整队伍配置） */
  myTeamSnapshot?: string;
  /** 对手阵容快照 JSON */
  opponentTeamSnapshot?: string;

  // ── 新增：对局元信息（对齐 Flutter matchType / source / isAiOpponent） ──
  /**
   * 对局类型（对齐 Flutter battles.matchType 与上传 turns 白名单，2026-08-25 统一 5 值；
   * 2026-09-01 契约审计修正：pvp_ai 覆盖「本地 AI 对战 + 在线 AI 匹配」，本地 AI 用 source='local_sim' 区分）：
   * pvp_ai=与 AI 对战（在线匹配/本地 AI）/ pvp_human=在线人工 / assistant_sim=AI 助手指导 / manual_record=手动记录 / local_sim=本地模拟
   * 2026-10-14 ADR-113 新增：draft_pve=选秀反制人机模式（盲选3v3·2命格；独立打标，
   * 绝不并入 realPvp 统计口径）
   * 2026-10-15 新增：draft_pvp=3v3 选秀真人局（匹配/房间；独立 Glicko 评分池）。
   * 存量兼容：读侧把旧值 online→pvp_human、ai→local_sim 归一化（见 loadBattleRecords）
   */
  matchType?: 'pvp_ai' | 'pvp_human' | 'assistant_sim' | 'manual_record' | 'local_sim' | 'draft_pve' | 'draft_pvp';
  /** 对局来源（local_sim=本地 AI/助手/手动记录；online=在线匹配/人工；本地 AI 对局虽为 pvp_ai 但 source=local_sim） */
  source?: 'local_sim' | 'online';
  /**
   * ADR-293：游戏对局 id（0x132c `battleId`，十进制字符串）。
   *
   * 用于与云端 `pvp_battle_records.battle_id` **精确合并**（防同一局在统一列表里出现两次）；
   * 助手局在 `settleBattle` 落库时写入。旧记录无此字段 ⇒ 读侧仍可从 id 前缀
   * （`gb_<battleId>`）解析，不允许按时间/名字近似配对（L1-019）。
   */
  battleId?: string;
  /**
   * ADR-493 P5：开局冻结的我方队伍 id 与队伍剧本快照（`team_gamescript/v1` 原样 JSON 字符串）。
   * 用于复盘「计划 vs 实际」对照与上传 team_context；不可用赛后当前队卡代替（防事后改卡改写历史）。
   * 无队卡 = undefined（复盘 plan_comparison 必须为 null）。
   */
  myTeamId?: string;
  myGamescriptSnapshot?: string;
  /** 是否 AI 对手 */
  isAiOpponent?: boolean;
  /**
   * ADR-343：本局我方的游戏号（协议 uin）。
   *
   * 多账号查看用来按号过滤本机记录；结算时由助手链写入（与服务端 `myPlayerId` 同空间）。
   * 旧记录无此字段 ⇒ 视为「未标注」，只在「全部」视图出现（不按时间/名字猜）。
   */
  gameUin?: number;

  // ── 2026-08-25 新增：统计口径元数据（对齐 Flutter battles 表字段） ──
  /** AI 难度等级（仅 isAiOpponent=true 时有值；取值 intermediate/expert/master，对齐服务端 report-ai-local 与 Flutter/Android，2026-09-01 契约修正替代旧 casual/normal/hard） */
  aiDifficulty?: 'intermediate' | 'expert' | 'master' | null;
  /** 赛季 ID（对齐 Flutter battles.season_id；离线对局默认 ''，服务端 listSeasons 接入后回填） */
  seasonId?: string;
  /** 数据包 ID（对齐 Flutter battles.pack_id；当前 Web 默认 'com.loy'，manifest 接入后回填） */
  packId?: string;
  /** 数据包版本（对齐 Flutter battles.pack_version） */
  packVersion?: number;
  /** AI 对局来源（仅 isAiOpponent=true；explicit=主动选择不用于训练 / fallback=匹配回退可用于训练，对齐 Flutter v69） */
  aiSource?: 'explicit' | 'fallback' | null;
  /** 助手指导标记（0=无 / 1=AI 军师/悬浮助手指导下操作；assistant_sim/manual_record 天然为 1，对齐 Flutter v68） */
  assistantGuided?: 0 | 1;

  // ── 新增：结构化回合记录（对齐 Flutter BattleTurns） ──
  structuredTurns?: StructuredTurn[];

  // ── B18：结构化事件 ID→名字反查表（petId/playerId → 展示名） ──
  /** 详情页渲染 structuredEvents tile 时反查名字（在线对局落盘时由终局快照构建；缺省回退「未知精灵XXXX」） */
  nameLookup?: Record<string, string>;
}

const STORAGE_KEY = 'loy.battles.v1';

/**
 * 存量数据归一化（2026-08-25 契约统一后的读侧兼容）：
 * - result：旧拼写 lose → loss；**`draw`（历史别名）/ 缺失 → `unknown`（ADR-252 未判定）**
 * - matchType：旧取值 online → pvp_human、ai → local_sim（对齐上传 turns 白名单 5 值）
 * 不修改原记录，返回归一化副本（localStorage 存量保持原样，写入时自然使用新契约）。
 */
export function normalizeBattleRecord(raw: unknown): BattleRecord {
  const r = (raw ?? {}) as Record<string, unknown>;
  // ADR-252：结果只有「已判定（win/loss）」与「未判定（unknown）」两态——
  // 历史别名 `draw`、旧拼写 `lose`、缺失/脏值全部折叠，绝不静默补成第三种结果。
  const rawResult = typeof r.result === 'string' ? r.result : '';
  const result: BattleRecord['result'] =
    rawResult === 'win' ? 'win' : rawResult === 'loss' || rawResult === 'lose' ? 'loss' : 'unknown';
  const matchType =
    r.matchType === 'online' ? 'pvp_human' :
    r.matchType === 'ai' ? 'local_sim' :
    (r.matchType as BattleRecord['matchType']);
  return { ...(r as unknown as BattleRecord), result, ...(matchType !== undefined && { matchType }) };
}

/** 加载全部对局记录（按结束时间降序；存量数据读侧归一化兼容旧值） */
export function loadBattleRecords(): BattleRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(normalizeBattleRecord) : [];
  } catch {
    return [];
  }
}

/** 按 id 查对局记录 */
export function getBattleRecord(id: string): BattleRecord | undefined {
  return loadBattleRecords().find((r) => r.id === id);
}

/** 对局记录落盘事件（ADR-493 D3：首局结束后主动询问 / 自动生成对局总结的全局触发点）。 */
export const BATTLE_RECORD_SAVED_EVENT = 'loy:battle-record-saved';

/** 保存一条对局记录（插入 + 持久化，按 endedAt 降序） */
export function saveBattleRecord(record: BattleRecord): BattleRecord[] {
  const records = loadBattleRecords();
  const exists = records.some((r) => r.id === record.id);
  const next = exists ? records.map((r) => (r.id === record.id ? record : r)) : [...records, record];
  next.sort((a, b) => b.endedAt - a.endedAt);
  // 保留最近 100 场（防止 localStorage 无限膨胀）
  const capped = next.slice(0, 100);
  safeStorage.setItem(STORAGE_KEY, JSON.stringify(capped));
  // ADR-296：best-effort 同步到云端「全模式对局记录」（PVP 实战/未登录自动跳过；
  // 失败进持久化队列）。**动态导入**：不让存储层静态耦合 stores/api（也保证本模块的
  // 纯读取单测不加载网络栈）。写盘已完成，同步绝不阻断/回滚本地记录。
  void import('../core/clientRecordSync')
    .then((m) => m.enqueueClientRecordSync(record))
    .catch(() => {});
  // ADR-493：通知全局对局总结 Host（首局结束后主动询问 / 自动生成；不阻塞本函数）
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(BATTLE_RECORD_SAVED_EVENT, { detail: { battleId: record.id } }));
    } catch {
      /* 事件派发失败不影响落盘 */
    }
  }
  return capped;
}

/** 从引擎全量日志按回合分割，提取每回合关键事件（B18 起存完整行，不截断字符数/条数） */
export function buildTurnsFromLog(log: string[]): BattleTurnEvent[] {
  const turns: BattleTurnEvent[] = [];
  let current: BattleTurnEvent | null = null;
  for (const raw of log) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/═══ 行动回合 (\d+)/);
    if (m) {
      current = { turn: Number(m[1]), events: [] };
      turns.push(current);
      continue;
    }
    if (!current) continue; // 首回合前的初始化行忽略
    if (line.startsWith('═══') || line.startsWith('---')) continue;
    current.events.push(line);
  }
  return turns;
}

/** 从日志推断结束原因（对齐 Flutter _endReasonLabel 的语义） */
export function inferEndReason(log: string[]): string {
  const joined = log.join(' ');
  if (joined.includes('超过最大回合数')) return 'max_turns';
  if (joined.includes('无可替换精灵，判负')) return 'all_pets_fainted';
  if (joined.includes('生命格归 0，判负')) return 'lives_depleted';
  return 'lives_depleted';
}

/**
 * 从引擎终局快照构建对局记录（我方 = side0）。
 *
 * @param myTeamSnapshot  - 我方阵容 JSON（对局开始时冻结）
 * @param opponentTeamSnapshot - 对手阵容 JSON
 * @param matchType - 对局类型（pvp_ai / pvp_human / assistant_sim / manual_record / local_sim / draft_pve）
 * @param isAiOpponent - 是否 AI 对手
 * @param structuredTurns - 结构化回合记录（对齐 Flutter BattleTurns）
 */
export function buildBattleRecord(params: {
  playerName: string;
  opponentName: string;
  snapshot: BattleSnapshot;
  myTeamSnapshot?: string;
  opponentTeamSnapshot?: string;
  /** ADR-493 P5：开局冻结的我方队伍 id / 队卡快照 JSON（无则 undefined）。 */
  myTeamId?: string;
  myGamescriptSnapshot?: string;
  matchType?: BattleRecord['matchType'];
  /** 显式对局来源（优先于 matchType 派生；本地 AI 对战传 'local_sim'，在线传 'online'） */
  source?: 'local_sim' | 'online';
  isAiOpponent?: boolean;
  structuredTurns?: StructuredTurn[];
  aiDifficulty?: 'intermediate' | 'expert' | 'master' | null;
  seasonId?: string;
  packId?: string;
  packVersion?: number;
  aiSource?: 'explicit' | 'fallback' | null;
  assistantGuided?: 0 | 1;
  /** ADR-082 记录模式：用户裁定的真实结果（覆盖引擎 winner 派生——引擎态是近似投影）。 */
  resultOverride?: 'win' | 'loss' | 'unknown';
}): BattleRecord {
  const {
    playerName, opponentName, snapshot,
    myTeamSnapshot, opponentTeamSnapshot, myTeamId, myGamescriptSnapshot,
    matchType, source: explicitSource, isAiOpponent, structuredTurns,
    aiDifficulty, seasonId, packId, packVersion, aiSource, assistantGuided, resultOverride,
  } = params;
  const winner = snapshot.winner;
  // ADR-252：引擎 winner 缺席（最大回合数等）不是「平局」，是**未判定**——不进统计池。
  const result: BattleRecord['result'] = resultOverride ?? (winner === 0 ? 'win' : winner === 1 ? 'loss' : 'unknown');
  return {
    id: `battle_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    playerName,
    opponentName,
    result,
    totalTurns: snapshot.turn,
    endReason: inferEndReason(snapshot.log),
    endedAt: Date.now(),
    turns: buildTurnsFromLog(snapshot.log),
    ...(myTeamSnapshot !== undefined && { myTeamSnapshot }),
    ...(opponentTeamSnapshot !== undefined && { opponentTeamSnapshot }),
    ...(myTeamId !== undefined && { myTeamId }),
    ...(myGamescriptSnapshot !== undefined && { myGamescriptSnapshot }),
    ...(matchType !== undefined && {
      matchType,
      // 对局来源：显式传入优先（本地 AI 对战 pvp_ai 时 source='local_sim'，对齐 Flutter saveBattle source 参数）；
      // 未显式时按 matchType 派生：在线（pvp_ai / pvp_human）→ online；本地（assistant_sim / manual_record / local_sim）→ local_sim
      source: explicitSource ?? (matchType === 'pvp_human' || matchType === 'pvp_ai' ? 'online' : 'local_sim'),
    }),
    ...(isAiOpponent !== undefined && { isAiOpponent }),
    // 2026-08-25：统计口径元数据透传（aiDifficulty/aiSource 仅 AI 对局填，season/pack 由调用方提供）
    ...(aiDifficulty !== undefined && { aiDifficulty }),
    ...(seasonId !== undefined && { seasonId }),
    ...(packId !== undefined && { packId }),
    ...(packVersion !== undefined && { packVersion }),
    ...(aiSource !== undefined && { aiSource }),
    ...(assistantGuided !== undefined && { assistantGuided }),
    ...(structuredTurns !== undefined && { structuredTurns }),
  };
}
