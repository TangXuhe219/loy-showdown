/**
 * 本人对局记录读面（ADR-293）——`GET /pvp-battle-records/mine`。
 *
 * 语义：
 * - 数据源 = 服务端 `pvp_battle_records`（桌面 / Android 悬浮助手结算上传，**三端共享**）；
 *   此前只有 `POST`，客户端对云端记录「只写不读」⇒ Web / Android 永远看不到 Windows 抓的局。
 * - `account_id` 由服务端从 JWT 取（本模块不传账号参数，禁止横向越权）；
 * - `pets[]` 是服务端投影：`isRandom` 由服务端按 `formConfId == 20000000` 单点判定，
 *   `confId` 是抽到精灵的**真实形态级 id**，客户端不得再比对哨兵字面量（L1-016）；
 * - 不回 `payload_json` 原文；缺字段一律 `null`（L1-019 不猜）。
 */
import client from './client';

/** 名单条目侧别（`unknown` = 本局无法判定上传者身份）。 */
export type CloudBattleSide = 'my' | 'enemy' | 'unknown';

/** 单槽投影（字段与服务端 `record_item_json` 逐字对齐）。 */
export interface CloudBattlePet {
  side: CloudBattleSide;
  /** 侧内槽序 0..5；簇号异常 = null。 */
  slot: number | null;
  /** f12 = 真实形态级 id（随机位也有效）。 */
  confId: number;
  /** f11 原值（随机位 = 20000000 哨兵）。 */
  formConfId: number | null;
  /** 该槽是随机位（服务端判定，客户端只消费）。 */
  isRandom: boolean;
  /** 随机位配置属性（3 草 / 4 火 / 5 水 / 6 光 … 20 幻；未知 = null）。 */
  unitType: number | null;
  petName: string | null;
  formName: string | null;
  primaryType: string | null;
  secondaryType: string | null;
  battled: boolean;
  level: number | null;
  hp: number | null;
  hpMax: number | null;
}

/** ADR-343：单侧段位视图（服务端 `rank_projection` 投影，客户端只渲染）。
 *
 * 展示口径 = **开局前**（2026-11-14 用户裁定）：对局记录显示本局开打前的段位快照，
 * 我方与对手均为 `pre_settle`（我方取 `f22.old*`，缺则回退 MatchSuccInfo 赛前快照）。
 * `source` 语义固定：`pre_settle` = 开局前快照；`post_settle` 仅为旧响应兼容保留，
 * 当前服务端不产出——见 `pre_settle` 时 UI 必须标「赛前」。
 */
export interface CloudBattleRankSide {
  uin: number | null;
  source: 'post_settle' | 'pre_settle';
  /** 累计星（协议 pvp_rank_star）。 */
  star: number;
  /** 段位名（含小段，如「初级决斗家Ⅲ」）；star=0 时为 null。 */
  rankName: string | null;
  /** 小段内星进度（大师段为 null）。 */
  starNum: number | null;
  starTotal: number | null;
  /** 大师及以上（star ≥ PVP_RANK_MASTER_ID=117）。 */
  isMaster: boolean;
  /** 超出配置表（star > 117，段位名按大师近似）。 */
  beyondTable: boolean;
  /** 大师胜点（0 ⇒ null = 未采集）。 */
  masterScore: number | null;
  /** 全服名次（0 ⇒ null = 未采集，不得显示「第 0 名」）。 */
  rankOrder: number | null;
}

/** ADR-343：双方段位块（无 f22 = null ⇒ 客户端整块隐藏）。 */
export interface CloudBattleRanks {
  my: CloudBattleRankSide;
  /** 排位 vs AI / 单边 MatchSuccInfo ⇒ null（对手无段位）。 */
  opponent: CloudBattleRankSide | null;
}

/** 单局记录（`outcome` 已由服务端按 `outcome_family` 归一，ADR-252 无平局）。 */
export interface CloudBattleRecord {
  recordId: number;
  /** 游戏对局 id（十进制字符串；与本地 `gb_<id>` 同源，可精确 join）。 */
  battleId: string;
  outcome: 'win' | 'loss' | 'unknown';
  resultCode: number;
  resultName: string | null;
  rounds: number | null;
  seconds: number | null;
  platform: string | null;
  serverReceivedAt: string;
  clientTimestamp: string;
  attributionStatus: string;
  excluded: boolean;
  myPlayerId: number | null;
  /**
   * ADR-333 P1：我方昵称（服务端按 `myPlayerId` 查 `player_identity`）。
   * `null` = 该局未判出 uid 或该 uid 尚未观测到昵称 ⇒ 客户端显式空态「昵称未采集」。
   * **只出昵称不出 uid 之外的档案**（隐私口径，与对手侧对称）。
   */
  myNickname: string | null;
  opponentRoleId: number | null;
  opponentName: string | null;
  /** ADR-343：双方段位块（`null` = 该局无 `f22` 赛后值 ⇒ UI 整块隐藏，不显示 0/空名）。 */
  ranks: CloudBattleRanks | null;
  pets: CloudBattlePet[];
  /**
   * ADR-419（2026-11-27）：双方阵容**已知配置**（详情端点才回；列表恒 `null`）。
   *
   * 数据源 = 上传载荷里 ADR-405 D5 落下的三块（`myTeamConfig` / `adversaryObserved` /
   * `resonanceMagic`）；服务端只按白名单裁剪、不解释。旧记录 / 未带入队的局 ⇒
   * 各数组为空，展示层显「未采集」（不推断）。
   */
  lineup?: import('../core/battleRoster').CloudLineupPayload | null;
}

/** ADR-343：本平台账号下出现过的游戏号（多账号选择器数据源）。 */
export interface CloudGameAccount {
  myPlayerId: number;
  nickname: string | null;
  games: number;
  lastSeenAt: string;
}

export interface CloudGameAccountsPage {
  items: CloudGameAccount[];
  /** 「全部」里没有游戏号的记录数（选择具体账号时这些不进筛选，UI 需提示）。 */
  unattributed: number;
}

export interface CloudBattlePage {
  items: CloudBattleRecord[];
  hasMore: boolean;
  nextCursor: { beforeTs: string; beforeId: number } | null;
  /** ADR-293：本人云端记录总数（与 items 同账号口径；只 COUNT，不随分页变化）。 */
  totalCount: number;
}

export interface ListMyPvpRecordsParams {
  limit?: number;
  beforeTs?: string;
  beforeId?: number;
  /** ADR-343：按游戏号筛选；缺省 = 该平台账号下全部游戏号。 */
  myPlayerId?: number;
}

/** 拉取本人云端对局记录（DESC 时间序，keyset 分页）。 */
export async function listMyPvpRecords(params: ListMyPvpRecordsParams = {}): Promise<CloudBattlePage> {
  const { data } = await client.get<CloudBattlePage>('/pvp-battle-records/mine', {
    params: {
      ...(params.limit !== undefined ? { limit: params.limit } : {}),
      ...(params.beforeTs ? { beforeTs: params.beforeTs } : {}),
      ...(params.beforeId !== undefined ? { beforeId: params.beforeId } : {}),
      ...(params.myPlayerId !== undefined ? { myPlayerId: params.myPlayerId } : {}),
    },
  });
  return data;
}

/** ADR-343：本平台账号下的游戏号列表（多账号查看选择器）。 */
export async function listMyGameAccounts(): Promise<CloudGameAccountsPage> {
  const { data } = await client.get<CloudGameAccountsPage>('/pvp-battle-records/accounts');
  return data;
}

/** 按游戏 battleId 取本人单条云端记录（详情深链；他人记录 404）。 */
export async function getMyPvpRecord(battleId: string): Promise<CloudBattleRecord | null> {
  try {
    const { data } = await client.get<{ item: CloudBattleRecord }>(
      `/pvp-battle-records/mine/${encodeURIComponent(battleId)}`,
    );
    return data.item ?? null;
  } catch (e) {
    // 404 = 不存在/非本人（如实缺省，不伪造记录）。
    const status = (e as { response?: { status?: number } })?.response?.status;
    if (status === 404) return null;
    throw e;
  }
}
