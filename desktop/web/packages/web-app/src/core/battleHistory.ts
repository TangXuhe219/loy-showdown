/**
 * 对局记录统一视图（ADR-293）——纯函数，零 IO / 零 React（L2-004 可单测）。
 *
 * 背景：三端对局历史此前各读**本机**存储（Windows Tauri localStorage / Web 浏览器
 * localStorage / Android SharedPreferences），因此 Web 浏览器与 Android 永远看不到
 * 悬浮助手在 Windows 上抓的实战局。本模块把两个数据源合成一个列表：
 * - **云端** = `GET /pvp-battle-records/mine`（助手实战 PVP，三端共享，含完整双方 6 槽）；
 * - **本机** = `battleRecordStore`（本地 AI / 左右互搏 / 选秀 / 在线对战；以及上传失败
 *   的助手局）。
 *
 * 合并纪律（L1-019 禁止模糊匹配）：
 * - **只按游戏 `battleId` 精确合并**（本地 id `gb_<battleId>` / `floating_<battleId>`，
 *   或记录上的 `battleId` 字段）；不按时间/对手名近似配对；
 * - 云端为主，缺失的**展示字段**（我方名 / 对手名 / 回合数）用同局本机记录补齐；
 * - 本机记录带 `localId` ⇒ 详情页仍可打开逐回合回放。
 *
 * 随机位展示（ADR-293）：云端 `pets[].isRandom` / 本地快照 `is_random` 都投影成
 * `BattleSlot.isRandom`，卡片据此在**左上角**叠「?」；`name === null` = 形态未解析
 * （图鉴缺口），如实显示「?」而不是伪造名字。
 */
import { filterItems } from './search/searchCore';
import type { CloudBattlePet, CloudBattleRanks, CloudBattleRecord } from '../api/pvpHistory';
import type { ClientBattleRecord, ClientBattleSlotPayload } from '../api/battleRecords';

/** 统一模式分组（筛选维度；与服务端/本地 matchType 的多对一映射见 {@link modeOfLocal}）。 */
export type BattleMode = 'pvp_assistant' | 'online' | 'local_ai' | 'draft' | 'manual' | 'other';

/** 模式筛选值（`any` = 全部）。 */
export type BattleModeFilter = 'any' | BattleMode;

/** 单槽视图（`null` = 空槽；卡片统一按 6 格渲染）。 */
export interface BattleSlot {
  /** 物种名；`null` = 图鉴未命中（显示「?」，不伪造）。 */
  name: string | null;
  formName?: string | null;
  /** 随机位（真实形态 + 左上「?」角标）。 */
  isRandom: boolean;
  /** 随机位配置属性（unitType；未知 = null）。 */
  unitType?: number | null;
  confId?: number | null;
}

/** 一局统一视图（云端或本机）。 */
export interface BattleHistoryItem {
  /** React key（`cloud:<id>` / `client:<uid>` / `local:<id>`）。 */
  key: string;
  /** `cloud` = PVP 实战（三端共享）；`client` = 全模式同步（ADR-296，跨端）；`local` = 仅本机。 */
  source: 'cloud' | 'client' | 'local';
  /** 游戏 battleId（可精确合并的键；缺席 = null）。 */
  battleId: string | null;
  /** ADR-296：本机记录 id（client 记录的服务端键；可用于云端删除）。 */
  recordUid?: string | null;
  /** 本机记录 id（有值 = 可打开详情/回放）。 */
  localId?: string;
  /** 结束时间（ms；云端取 serverReceivedAt）。 */
  endedAt: number;
  result: 'win' | 'loss' | 'unknown';
  mode: BattleMode;
  totalTurns: number | null;
  playerName: string | null;
  opponentName: string | null;
  mySlots: Array<BattleSlot | null>;
  oppSlots: Array<BattleSlot | null>;
  /**
   * ADR-343：该局我方的游戏号（协议 uin）。云端行 = 服务端 `myPlayerId`；本机行 =
   * 结算时写入的 `gameUin`（旧本机记录无此字段 ⇒ null = 未标注，多账号筛选时只出现在「全部」）。
   */
  myUin?: number | null;
  /** ADR-343：双方段位块（仅在云端记录携带 f22 时非 null；缺失 ⇒ UI 整块隐藏）。 */
  ranks?: CloudBattleRanks | null;
}

/** 本机记录的结构子集（避免 core → data 的运行时依赖；类型层面兼容 BattleRecord）。 */
export interface LocalBattleRecordLike {
  id: string;
  playerName?: string;
  opponentName?: string;
  result: 'win' | 'loss' | 'unknown';
  totalTurns?: number;
  endedAt: number;
  matchType?: string;
  battleId?: string;
  myTeamSnapshot?: string;
  opponentTeamSnapshot?: string;
  /** ADR-343：结算时写入的我方游戏号（旧记录无此字段 = 未标注）。 */
  gameUin?: number;
}

export const TEAM_SLOTS = 6;

/** 是否为纯数字串（长度上界 20 位，逐字符判定——不用正则构造，避免误报与可读性问题）。 */
function isDigits(value: string, maxLen = 20): boolean {
  if (!value || value.length > maxLen) return false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch < '0' || ch > '9') return false;
  }
  return true;
}

/** 协议名单偶发零宽字符；显示/占位前剥掉（与战报卡同口径）。 */
export function cleanName(name: unknown): string {
  return (typeof name === 'string' ? name : '').replace(/[\u200b-\u200d\ufeff]/g, '').trim();
}

/** 合法槽序 0..5；其余 = null（不猜）。 */
export function safeSlotIndex(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < TEAM_SLOTS ? v : null;
}

/** 放进指定槽（越界/已占用 → 第一个空槽；全满则丢弃）。泛型：槽位视图与富阵容视图共用。 */
export function placeSlot<T>(slots: Array<T | null>, index: number | null, slot: T): void {
  if (index !== null && !slots[index]) {
    slots[index] = slot;
    return;
  }
  const free = slots.findIndex((s) => !s);
  if (free >= 0) slots[free] = slot;
}

/** 本地 id → 游戏 battleId（`gb_` = 桌面助手 / `floating_` = Android 悬浮助手；其余 = null）。 */
export function parseBattleIdFromLocalId(id: string): string | null {
  const trimmed = (id ?? '').trim();
  const prefix = trimmed.startsWith('gb_')
    ? 'gb_'
    : trimmed.startsWith('floating_')
      ? 'floating_'
      : '';
  if (!prefix) return null;
  const suffix = trimmed.slice(prefix.length);
  if (!isDigits(suffix) || suffix === '0') return null;
  return suffix;
}

/** 记录自带 battleId（字符串/数字）→ 十进制字符串；非法 = null。 */
export function normalizeBattleId(value: unknown): string | null {
  if (typeof value === 'string') {
    const s = value.trim();
    return isDigits(s) && s !== '0' ? s : null;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  return null;
}

/** matchType → 统一模式（与 Web/Android/服务端同名同义）。 */
export function modeOfLocal(matchType?: string): BattleMode {
  switch (matchType) {
    case 'assistant_sim':
      return 'pvp_assistant';
    case 'pvp_human':
    case 'draft_pvp':
      return 'online';
    case 'pvp_ai':
    case 'local_sim':
      return 'local_ai';
    case 'draft_pve':
      return 'draft';
    case 'manual_record':
      return 'manual';
    default:
      return 'other';
  }
}

interface SnapshotPet {
  name?: unknown;
  form_name?: unknown;
  slot_index?: unknown;
  is_random?: unknown;
}

interface SnapshotRandomSlot {
  slot_index?: unknown;
  name?: unknown;
  form_name?: unknown;
  is_random?: unknown;
}

/**
 * 本地快照 → 6 槽视图。
 *
 * 兼容形态：
 * - `{pets:[{name, form_name, slot_index?, is_random?}], random_slots:[…]}`（ADR-293 新写入）；
 * - `{pets:[{name, form_name}]}` / `{slots:[{pet}]}`（历史记录，无槽序 → 顺序对齐）。
 *
 * 随机位：新写入把我方随机宠放在顶层 `random_slots`（`pets` 保持统计口径不变），
 * 这里按 `slot_index` 叠回真实形态 + `isRandom`。
 */
export function slotsFromLocalSnapshot(snapshotJson?: string): Array<BattleSlot | null> {
  const slots: Array<BattleSlot | null> = Array.from({ length: TEAM_SLOTS }, () => null);
  if (!snapshotJson) return slots;
  try {
    const obj = JSON.parse(snapshotJson) as {
      pets?: SnapshotPet[];
      slots?: Array<{ pet?: SnapshotPet }>;
      random_slots?: SnapshotRandomSlot[];
    };
    const pets: SnapshotPet[] = Array.isArray(obj.pets)
      ? obj.pets
      : Array.isArray(obj.slots)
        ? obj.slots.map((s) => s?.pet).filter((p): p is SnapshotPet => Boolean(p))
        : [];
    for (const p of pets) {
      const name = cleanName(p?.name);
      if (!name) continue;
      const formName = typeof p?.form_name === 'string' ? p.form_name : '';
      placeSlot(slots, safeSlotIndex(p?.slot_index), {
        name,
        ...(formName ? { formName } : {}),
        isRandom: p?.is_random === true,
      });
    }
    const randomSlots = Array.isArray(obj.random_slots) ? obj.random_slots : [];
    for (const r of randomSlots) {
      const name = cleanName(r?.name);
      const index = safeSlotIndex(r?.slot_index);
      if (!name || index === null) continue;
      slots[index] = {
        name,
        ...(typeof r?.form_name === 'string' && r.form_name ? { formName: r.form_name } : {}),
        isRandom: true,
      };
    }
  } catch {
    // 快照损坏 = 只影响头像，不阻断列表（不猜内容）
  }
  return slots;
}

/** 云端名单 → 6 槽视图（按 side 过滤；`slot=null` 的条目顺延到空槽）。 */
export function slotsFromCloudPets(pets: CloudBattlePet[], side: 'my' | 'enemy'): Array<BattleSlot | null> {
  const slots: Array<BattleSlot | null> = Array.from({ length: TEAM_SLOTS }, () => null);
  for (const p of pets) {
    if (p.side !== side) continue;
    placeSlot(slots, safeSlotIndex(p.slot), {
      name: p.petName ?? null,
      formName: p.formName ?? null,
      isRandom: p.isRandom === true,
      unitType: p.unitType ?? null,
      confId: p.confId ?? null,
    });
  }
  return slots;
}

/** 本机记录 → 统一视图。 */
export function localRecordToItem(r: LocalBattleRecordLike): BattleHistoryItem {
  return {
    key: `local:${r.id}`,
    source: 'local',
    battleId: normalizeBattleId(r.battleId) ?? parseBattleIdFromLocalId(r.id),
    localId: r.id,
    endedAt: typeof r.endedAt === 'number' ? r.endedAt : 0,
    result: r.result,
    mode: modeOfLocal(r.matchType),
    totalTurns: typeof r.totalTurns === 'number' ? r.totalTurns : null,
    playerName: r.playerName?.trim() || null,
    opponentName: r.opponentName?.trim() || null,
    myUin: typeof r.gameUin === 'number' && r.gameUin > 0 ? r.gameUin : null,
    ranks: null,
    mySlots: slotsFromLocalSnapshot(r.myTeamSnapshot),
    oppSlots: slotsFromLocalSnapshot(r.opponentTeamSnapshot),
  };
}

/** 云端记录 → 统一视图（模式恒为 PVP 实战）。 */
export function cloudRecordToItem(r: CloudBattleRecord): BattleHistoryItem {
  const parsed = Date.parse(r.serverReceivedAt);
  return {
    key: `cloud:${r.recordId}`,
    source: 'cloud',
    battleId: normalizeBattleId(r.battleId),
    endedAt: Number.isFinite(parsed) ? parsed : 0,
    result: r.outcome,
    mode: 'pvp_assistant',
    totalTurns: typeof r.rounds === 'number' ? r.rounds : null,
    // ADR-333 P1：我方昵称 = 服务端 `player_identity`（协议 0x0102 档案）命中值。
    // 缺席 ⇒ null，UI 显式「昵称未采集」（不再靠本机 OCR 名兜底跨端）。
    playerName: r.myNickname?.trim() || null,
    opponentName: r.opponentName?.trim() || null,
    // ADR-343：保留 uin 与段位块（此前 myPlayerId 在投影层被丢弃 ⇒ 无法做账号筛选）。
    myUin: typeof r.myPlayerId === 'number' && r.myPlayerId > 0 ? r.myPlayerId : null,
    ranks: r.ranks ?? null,
    mySlots: slotsFromCloudPets(r.pets, 'my'),
    oppSlots: slotsFromCloudPets(r.pets, 'enemy'),
  };
}

/**
 * 合并云端 + 本机（按 battleId 精确去重，云端为主）。
 *
 * 同一 `battleId` 命中时：保留云端记录（含完整 6 槽与随机位），
 * 用本机记录补 `localId`（详情可看回放）与缺失的展示字段。
 */
/** 可同步到云端全模式通道的模式（`assistant_sim` 走 PVP 通道，不在此列）。 */
const CLIENT_SYNC_MODES = new Set([
  'pvp_ai',
  'local_sim',
  'draft_pve',
  'draft_pvp',
  'manual_record',
  'pvp_human',
  'pvp_room',
]);

/**
 * 本机记录 → 云端全模式同步载荷（ADR-296，纯函数）。
 *
 * - 只同步摘要：模式/结果/回合/时间/双方 6 槽（name/form/slot_index/is_random）+ 双方名；
 * - `recordUid = 本机记录 id`（服务端 `(account_id, record_uid)` 幂等）；
 * - 不属于本通道的模式（`assistant_sim`/未知）→ null（不猜、不双写）。
 */
export function buildClientRecordPayload(
  record: LocalBattleRecordLike,
): ClientBattleRecord | null {
  const mode = record.matchType;
  if (!mode || !CLIENT_SYNC_MODES.has(mode)) return null;
  type SyncSlot = ClientBattleSlotPayload;
  const slots = (json?: string): SyncSlot[] =>
    slotsFromLocalSnapshot(json)
      .map((slot, index): SyncSlot | null => {
        if (!slot || !slot.name) return null;
        return {
          name: slot.name,
          ...(slot.formName ? { form_name: slot.formName } : {}),
          slot_index: index,
          ...(slot.isRandom ? { is_random: true as const } : {}),
        };
      })
      .filter((s): s is SyncSlot => Boolean(s));
  return {
    recordUid: record.id,
    mode,
    result: record.result,
    rounds: typeof record.totalTurns === 'number' ? record.totalTurns : null,
    endedAt: record.endedAt > 0 ? new Date(record.endedAt).toISOString() : null,
    myName: record.playerName?.trim() || null,
    opponentName: record.opponentName?.trim() || null,
    mySlots: slots(record.myTeamSnapshot),
    enemySlots: slots(record.opponentTeamSnapshot),
  };
}

/** 云端全模式记录（ADR-296）的槽数组 → 6 槽视图（字段为服务端 snake_case）。 */
export function slotsFromClientPayload(
  slots: ClientBattleSlotPayload[] | undefined,
): Array<BattleSlot | null> {
  const out: Array<BattleSlot | null> = Array.from({ length: TEAM_SLOTS }, () => null);
  for (const s of slots ?? []) {
    if (!s || typeof s.name !== 'string' || !s.name) continue;
    placeSlot(out, safeSlotIndex(s.slot_index), {
      name: s.name,
      formName: s.form_name ?? null,
      isRandom: s.is_random === true,
      confId: typeof s.conf_id === 'number' ? s.conf_id : null,
    });
  }
  return out;
}

/** 云端全模式记录（ADR-296）→ 统一视图（`source='client'` = 跨端同步的本机模式记录）。 */
export function cloudClientRecordToItem(r: ClientBattleRecord): BattleHistoryItem {
  const ended = r.endedAt ? Date.parse(r.endedAt) : NaN;
  const received = r.serverReceivedAt ? Date.parse(r.serverReceivedAt) : NaN;
  const endedAt = Number.isFinite(ended) ? ended : Number.isFinite(received) ? received : 0;
  return {
    key: `client:${r.recordUid}`,
    source: 'client',
    battleId: null,
    recordUid: r.recordUid,
    endedAt,
    result: r.result,
    mode: modeOfLocal(r.mode),
    totalTurns: typeof r.rounds === 'number' ? r.rounds : null,
    playerName: r.myName?.trim() || null,
    opponentName: r.opponentName?.trim() || null,
    mySlots: slotsFromClientPayload(r.mySlots),
    oppSlots: slotsFromClientPayload(r.enemySlots),
  };
}

/**
 * 合并三源（云端 PVP + 本机 + 云端全模式）：
 * - 云端 PVP 按 `battleId` 与本机精确去重（云端为主，本机补 localId/展示字段）；
 * - 云端全模式按 `recordUid == 本机记录 id` 精确去重（本机为主——可看回放，云副本不重复展示）；
 * - 其余云端全模式记录保留（来自其他设备），`source='client'`；
 * - 不按时间/名字近似配对（L1-019）。
 */
export function mergeBattleItems(
  cloud: BattleHistoryItem[],
  local: BattleHistoryItem[],
  client: BattleHistoryItem[] = [],
): BattleHistoryItem[] {
  const cloudByBattleId = new Map<string, BattleHistoryItem>();
  for (const c of cloud) {
    if (c.battleId && !cloudByBattleId.has(c.battleId)) cloudByBattleId.set(c.battleId, c);
  }
  const localIds = new Set(local.map((l) => l.localId).filter((id): id is string => Boolean(id)));
  const usedCloud = new Set<string>();
  const merged: BattleHistoryItem[] = [];
  for (const l of local) {
    const c = l.battleId ? cloudByBattleId.get(l.battleId) : undefined;
    if (!c || usedCloud.has(c.key)) {
      merged.push(l);
      continue;
    }
    usedCloud.add(c.key);
    merged.push({
      ...c,
      localId: l.localId,
      playerName: c.playerName ?? l.playerName,
      opponentName: c.opponentName ?? l.opponentName,
      totalTurns: c.totalTurns ?? l.totalTurns,
      // ADR-343：云端没有 uin（旧行）时用本机戳补；段位块只认云端（本机无协议赛后值）。
      myUin: c.myUin ?? l.myUin ?? null,
      mySlots: c.mySlots.some(Boolean) ? c.mySlots : l.mySlots,
      oppSlots: c.oppSlots.some(Boolean) ? c.oppSlots : l.oppSlots,
    });
  }
  for (const c of cloud) {
    if (!usedCloud.has(c.key)) merged.push(c);
  }
  // 云端全模式：本机已有同 uid 的副本 ⇒ 本机为准（可回放），不再重复插入
  for (const c of client) {
    if (c.recordUid && localIds.has(c.recordUid)) continue;
    merged.push(c);
  }
  return merged.sort((a, b) => b.endedAt - a.endedAt || a.key.localeCompare(b.key));
}

export interface BattleHistoryFilter {
  query: string;
  result: 'any' | 'win' | 'loss' | 'unknown';
  mode: BattleModeFilter;
}

/** 模式 + 结果 + 搜索（搜索复用全应用统一核心 ADR-121：对手名/我方名）。 */
export function filterBattleItems(
  items: BattleHistoryItem[],
  filter: BattleHistoryFilter,
): BattleHistoryItem[] {
  const byMode = filter.mode === 'any' ? items : items.filter((i) => i.mode === filter.mode);
  const byResult =
    filter.result === 'any' ? byMode : byMode.filter((i) => i.result === filter.result);
  return [
    ...filterItems(byResult, filter.query, (i) => [i.opponentName ?? '', i.playerName ?? '']),
  ];
}

/** 该局是否可打开本机详情/回放。 */
export function hasLocalDetail(item: BattleHistoryItem): boolean {
  return Boolean(item.localId);
}

/**
 * 「我的」页对局计数（ADR-293 / ADR-296 定稿口径，纯函数便于回归）。
 *
 * - PVP 不可达 / 未登录（`pvpTotal == null`）→ 本机总数（旧口径兜底）；
 * - 两通道都可达 → PVP 总数 + 全模式总数（本机记录已幂等同步，**不再额外累加**）；
 * - 仅全模式通道失败 → PVP 总数 + 本机非助手数（避免整卡掉成 0）。
 *
 * 近似声明（L1-019）：尚未同步成功的本机记录不计入，但仍在统一列表可见（只少不多）。
 */
export function computeUnifiedBattleCount(params: {
  pvpTotal: number | null;
  clientTotal: number | null;
  localTotal: number;
  localOnly: number;
}): number {
  const { pvpTotal, clientTotal, localTotal, localOnly } = params;
  if (pvpTotal == null) return localTotal;
  if (clientTotal != null) return pvpTotal + clientTotal;
  return pvpTotal + localOnly;
}

/** 模式筛选选项（顺序 = UI 展示顺序；`any` 在页面层用 i18n 组装）。 */
export const BATTLE_MODES: BattleMode[] = [
  'pvp_assistant',
  'online',
  'local_ai',
  'draft',
  'manual',
  'other',
];
