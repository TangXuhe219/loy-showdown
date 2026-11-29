/**
 * 排名 / 段位 / 分数 / 赛季 视觉域（ADR-275 场景归属 + ADR-273 位置锚定）。
 *
 * 两个 ADR 的职责划分（禁止越界）：
 * - **ADR-275**（本模块的 `RankDomain` 段）：三个数值分属两个场景——
 *   局外 `lobby` 只读**我方**段位/排名/分数；首发 `lineup_selection` 读**双方**段位+排名、
 *   **不含分数**。本模块是该归属的**唯一**判定点（`rankDomainOfScene` /
 *   `scoreAllowedInDomain`）。
 * - **ADR-273**（本模块的解析段）：位置是**分段量**，不是单一标量——
 *   低段 = `tier_family + tier_sub_level` 序数（无胜点/无排名）；
 *   大师 = **绝对名次带**（胜点只是赛季内进度）。
 *   解析一律**整串正则**（不做模糊包含），`null` 语义严格（0 只用于大师胜点下限）。
 *
 * 解析单源下沉 Rust Core 是 ADR-273 **D9 / P0** 的既定目标（新 `rank_metrics` 模块，
 * FFI 给 Android、WASM 给 Web/Windows）。本文件当前是**唯一实现**（禁止 Android 复制一份，
 * L1-016 / L2-011）；下沉时按函数逐一平移，字段名与 D6 契约一致，避免二次返工。
 * `[TODO P0-R]` Rust 下沉批次。
 *
 * 纯函数 / 无 IO / 无 OCR / 无平台依赖（L1-003 / L2-004），可 node 冒烟。
 *
 * ✅ 符合 L1-003、L1-007/L1-016（区域 id / 闭集 / 边界单点）、L1-019（两端截断与无分母
 *    如实登记，不猜不造）、L2-004、L2-011
 */

// ─────────────────────────────────────────────────────────────────────────────
// 一、场景归属（ADR-275）
// ─────────────────────────────────────────────────────────────────────────────

/** 排名域：决定「这一帧能读哪些值」。 */
export type RankDomain =
  /** 局外：只读我方（段位名 / 排名 / 分数）。 */
  | 'lobby_self'
  /** 首发：读双方（段位 / 排名），**不含分数**。 */
  | 'lineup_both';

/**
 * 场景 → 排名域。返回 `null` = 该场景**不参与**排名识别（战斗 / 结算 / 阵容图）。
 *
 * `lobby` 只允许读我方：局外界面不显示对手数据，把读到的值套到敌方即造假。
 */
export function rankDomainOfScene(scene: string | null | undefined): RankDomain | null {
  switch (scene) {
    case 'lobby':
      return 'lobby_self';
    case 'lineup_selection':
      return 'lineup_both';
    default:
      return null;
  }
}

/**
 * 分数写入门禁（ADR-275 D2 核心约束）：只有 `lobby_self` 域允许产出分数。
 *
 * 首发界面不显示分数，任何在该帧读到的数字都是排名/UI 残留。
 */
export function scoreAllowedInDomain(domain: RankDomain): boolean {
  return domain === 'lobby_self';
}

// ─────────────────────────────────────────────────────────────────────────────
// 二、区域 id（含历史别名）
// ─────────────────────────────────────────────────────────────────────────────

/** 局外场景的区域 id（ADR-273 D7）。 */
export const LOBBY_TIER_REGION = 'lobby_tier_name';
/** 低段段位名（带罗马小段）；PC 档未标定 ⇒ 缺席即 null（不顶替）。 */
export const LOBBY_TIER_LOW_REGION = 'lobby_tier_name_low';
export const LOBBY_RANK_REGION = 'lobby_rank';
export const LOBBY_SCORE_REGION = 'lobby_score';
export const LOBBY_SEASON_REGION = 'lobby_season';

/** 首发场景的区域 id（左右 = 我/敌，与 12 槽头像同侧别约定）。 */
export const LINEUP_MY_RANK_REGION = 'left_player_rank';
export const LINEUP_ENEMY_RANK_REGION = 'right_player_rank';
export const LINEUP_MY_TIER_REGION = 'left_player_rank_indicator';
export const LINEUP_ENEMY_TIER_REGION = 'right_player_rank_indicator';

/**
 * 区域 id 历史别名（实测发现的**标定档不一致**，L1-019 登记）。
 *
 * 事实：`regions_pc_1_78(1920x1080).json` 的 lobby 四区 id 为 `region_1..region_4`
 * （名称字段正确，仅 id 未归一），其余档位均用 `lobby_*`。1920×1080 是最常用 PC 分辨率，
 * 不兼容则该档局外通道全空。**根修 = 归一该 JSON 的 id**（`[TODO]` 标定档清理），
 * 本表只作过渡兼容，禁止在新档位继续使用 `region_N`。
 */
const LOBBY_ID_ALIASES: Readonly<Record<string, readonly string[]>> = {
  [LOBBY_TIER_REGION]: ['region_1'],
  [LOBBY_RANK_REGION]: ['region_2'],
  [LOBBY_SCORE_REGION]: ['region_3'],
  [LOBBY_SEASON_REGION]: ['region_4'],
};

/** 某规范 id 在标定档里可能出现的全部 id（规范 id 在前，别名在后）。 */
export function regionIdCandidates(canonicalId: string): readonly string[] {
  return [canonicalId, ...(LOBBY_ID_ALIASES[canonicalId] ?? [])];
}

/** 本模块全部消费的区域 id（调用方据此过滤标定档）。 */
export const RANK_VISION_REGION_IDS: readonly string[] = [
  LOBBY_TIER_REGION,
  LOBBY_TIER_LOW_REGION,
  LOBBY_RANK_REGION,
  LOBBY_SCORE_REGION,
  LOBBY_SEASON_REGION,
  LINEUP_MY_RANK_REGION,
  LINEUP_ENEMY_RANK_REGION,
  LINEUP_MY_TIER_REGION,
  LINEUP_ENEMY_TIER_REGION,
];

// ─────────────────────────────────────────────────────────────────────────────
// 三、闭集与边界（ADR-273 D2 / D5）
// ─────────────────────────────────────────────────────────────────────────────

/** 段位档（7 档闭集；序数 = 下标，见 `positionOrdinal`）。 */
export type TierFamily = '见习' | '初级' | '中级' | '高级' | '特级' | '首席' | '大师';

export const TIER_FAMILIES: readonly TierFamily[] = [
  '见习',
  '初级',
  '中级',
  '高级',
  '特级',
  '首席',
  '大师',
];

/** 段位全名（UI 展示 / 诊断用；闭集唯一来源）。 */
export const TIER_NAMES: readonly string[] = TIER_FAMILIES.map((f) => `${f}决斗家`);

/** 低段小段罗马数字 → 阿拉伯数字（含 ASCII 容错：OCR 常把 Ⅰ 读成 I）。 */
const SUB_LEVEL_CHARS: Readonly<Record<string, 1 | 2 | 3 | 4>> = {
  'Ⅰ': 1, 'Ⅱ': 2, 'Ⅲ': 3, 'Ⅳ': 4,
  'I': 1, 'II': 2, 'III': 3, 'IV': 4,
  'ⅰ': 1, 'ⅱ': 2, 'ⅲ': 3, 'ⅳ': 4,
};

/** 大师池人数：**恒 null**（游戏内不显示；无分母 ⇒ 分位不可算，L1-019）。 */
export const MASTER_POOL_SIZE: null = null;
/** 分位：**恒 null**（同上）。 */
export const PERCENTILE: null = null;

/**
 * 名次带边界（产品口径，不是分位估计；改边界须带 `rank_band_policy_rev` + recompute）。
 *
 * ⚠️ **双源冲突（待统一，P2）**：服务端 `core/battle-server/src/services/pvp_stats.rs`
 * 的 `DEFAULT_RANK_BANDS` 仍是旧 6 档（`top100…top10000` + `10000+`），与本表的
 * `top50000 / top99999 / 99999+` 不一致 ⇒ 同一名次在「客户端上报」与「服务端聚合」
 * 两侧会得到不同档键。本表按 ADR-273 D2（用户拍板初版带集）实现；
 * 服务端升级须同时加 `rank_band_policy_rev` 并对历史数据 recompute，故不在本批硬改。
 * `[TODO P2-2]`
 */
export const DEFAULT_RANK_BANDS: readonly { readonly maxRank: number; readonly label: string }[] = [
  { maxRank: 100, label: 'top100' },
  { maxRank: 500, label: 'top500' },
  { maxRank: 1000, label: 'top1000' },
  { maxRank: 5000, label: 'top5000' },
  { maxRank: 10000, label: 'top10000' },
  { maxRank: 50000, label: 'top50000' },
  { maxRank: 99999, label: 'top99999' },
];

/** 右截断桶（显示 `99999+`，语义 ≥100000；**禁止**当真实名次参与均值/插值/排序）。 */
export const RANK_BAND_CAPPED = '99999+';

/** 名次显示上限（`+` 表示超过）。 */
export const RANK_DISPLAY_CAP = 99999;

// ─────────────────────────────────────────────────────────────────────────────
// 四、解析（整串正则；不做模糊包含）
// ─────────────────────────────────────────────────────────────────────────────

/** OCR 文本归一：去不可见字符、全角数字转半角、折叠空白、去首尾空白。 */
export function normalizeOcrText(raw: string | null | undefined): string {
  return (raw ?? '')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s\u3000]+/g, ' ')
    .trim();
}

/** 赛季读数。 */
export interface SeasonReading {
  seasonNo: number;
  /** `S4`（显示用；与 `seasonNo` 同源）。 */
  seasonLabel: string;
}

/**
 * 赛季解析（ADR-273 D4）：`^S(\d+)赛季$` —— **S 必选**。
 *
 * 缺 S（`54赛季`）/ 多出数字 / 空串 ⇒ null（判识别失败，多帧重试；**不静默补 S、不改数字**）。
 */
export function parseSeasonText(raw: string | null | undefined): SeasonReading | null {
  const t = normalizeOcrText(raw);
  if (!t) return null;
  const m = t.match(/^S(\d+)赛季$/);
  if (!m) return null;
  const seasonNo = Number.parseInt(m[1], 10);
  if (!Number.isFinite(seasonNo) || seasonNo <= 0) return null;
  return { seasonNo, seasonLabel: `S${seasonNo}` };
}

/** 段位读数。 */
export interface TierReading {
  family: TierFamily;
  /** 低段小段（1..4）；大师为 null（局外大师面板不显示小段）。 */
  subLevel: 1 | 2 | 3 | 4 | null;
  /** 规范名（`初级决斗家Ⅱ` / `大师决斗家`）。 */
  canonical: string;
}

/**
 * 段位解析（ADR-273 D5）：`^(见习|初级|…|大师)决斗家\s*([ⅠⅡⅢⅣ])?$` —— **整串匹配**。
 *
 * 与旧实现的差异（重要）：旧版用「包含 + 编辑距离 1」，会把 `奖励：初级决斗家` 这类混读
 * 当成段位；ADR-273 要求整串，混读一律 null（宁可不出）。
 */
export function parseTierText(raw: string | null | undefined): TierReading | null {
  const t = normalizeOcrText(raw);
  if (!t) return null;
  const m = t.match(/^(见习|初级|中级|高级|特级|首席|大师)决斗家 ?(Ⅰ|Ⅱ|Ⅲ|Ⅳ|IV|III|II|I)?$/);
  if (!m) return null;
  const family = m[1] as TierFamily;
  const subChar = m[2] ?? '';
  const sub = subChar ? (SUB_LEVEL_CHARS[subChar] ?? null) : null;
  // 大师不带小段（局外大师面板不显示）；OCR 多读了小段也按 null 处理，不报错。
  const subLevel = family === '大师' ? null : sub;
  // 低段必带小段：缺小段的低段读数视为不完整（可能是奖励页文字），拒收。
  if (family !== '大师' && subLevel === null) return null;
  const canonical = family === '大师' ? '大师决斗家' : `${family}决斗家${subChar}`;
  return { family, subLevel, canonical };
}

/**
 * 位置序数（ADR-273 D5）：`family_index*4 + sub_level`，范围 1..28。
 *
 * **序数不是等距实力**：只用于排序/分组，禁止求均值或差值。大师无小段 ⇒ null。
 */
export function positionOrdinal(reading: TierReading | null): number | null {
  if (!reading || reading.subLevel === null) return null;
  const idx = TIER_FAMILIES.indexOf(reading.family);
  if (idx < 0) return null;
  return idx * 4 + reading.subLevel;
}

/** 排名读数。 */
export interface RankReading {
  rank: number;
  /** 显示为 `99999+`（右截断；真实值未知，禁止当 99999 用）。 */
  capped: boolean;
}

/**
 * 排名解析（ADR-273 D7）：`^排名\s*(\d+)(\+)?$`（整串）。
 *
 * `99999+` ⇒ `{rank: 99999, capped: true}`（值钳到显示上限，语义由 `capped` 承载）。
 * 超过 99999 且无 `+` ⇒ 判识别异常（不可能是真实名次）⇒ null。
 */
export function parseRankText(raw: string | null | undefined): RankReading | null {
  const t = normalizeOcrText(raw);
  if (!t) return null;
  const m = t.match(/^排名 ?(\d+)(\+)?$/);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  const capped = m[2] === '+';
  if (!capped && n > RANK_DISPLAY_CAP) return null;
  return { rank: Math.min(n, RANK_DISPLAY_CAP), capped };
}

/**
 * 胜点解析（ADR-273 D7）：`^胜点\s*(\d+)$`（整串；**仅大师**）。
 *
 * **0 是合法值**（0 下限；`winPointsFloor=true`）。低段面板无该区域 ⇒ 调用方不调用。
 */
export function parseScoreText(raw: string | null | undefined): number | null {
  const t = normalizeOcrText(raw);
  if (!t) return null;
  const m = t.match(/^胜点 ?(\d+)$/);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

/**
 * 首发排名宽松解析（`left/right_player_rank`）。
 *
 * 首发屏该处的**显示形态未经实拍定案**（可能无「排名」前缀、或带「#」），故走宽松档：
 * 单数字串才收，同框两段以上数字判歧义 ⇒ null。
 * `[TODO]` 实拍定案后收敛为与 `parseRankText` 同规格。
 */
export function parseRankLoose(raw: string | null | undefined): RankReading | null {
  const t = normalizeOcrText(raw);
  if (!t) return null;
  const runs = t.match(/\d{1,7}/g);
  if (!runs || runs.length !== 1) return null;
  const n = Number.parseInt(runs[0], 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  const capped = t.includes('+');
  if (!capped && n > RANK_DISPLAY_CAP) return null;
  return { rank: Math.min(n, RANK_DISPLAY_CAP), capped };
}

/** 名次带派生（`rank` + `capped` → band）。`capped` 优先（≥100000 的右截断桶）。 */
export function rankBandOf(reading: RankReading | null): string | null {
  if (!reading) return null;
  if (reading.capped) return RANK_BAND_CAPPED;
  for (const b of DEFAULT_RANK_BANDS) {
    if (reading.rank <= b.maxRank) return b.label;
  }
  return RANK_BAND_CAPPED;
}

// ─────────────────────────────────────────────────────────────────────────────
// 五、多帧一致（ADR-273 D7：同一值连续 2 帧一致，或 3 帧中 2 帧一致才提交）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 单字段多帧一致性投票器（纯状态机，无 IO）。
 *
 * 规则（ADR-273 D7）：连续 2 帧同值 **或** 最近 3 帧中 2 帧同值 ⇒ 提交。
 * 提交后同值不再重复报（`committed`），值变化才重新起票。
 *
 * 为什么必须做：OCR 单帧不可信（S↔5、数字/闭集误读）；ADR-273 明确「单帧不落库」。
 */
export class RankFieldConsensus<T> {
  private window: T[] = [];
  private committed: T | undefined;

  /** 喂入一帧读数（`null`/`undefined` = 本帧未读到，**不计票**，也不清空窗口）。 */
  note(value: T | null | undefined): { committed: boolean; value?: T } {
    if (value == null) return { committed: false };
    this.window.push(value);
    if (this.window.length > 3) this.window.shift();
    const n = this.window.length;
    // 连续 2 帧同值
    const consecutive = n >= 2 && this.window[n - 1] === this.window[n - 2];
    // 最近 3 帧中 2 帧同值（且窗口内最多两种取值，防三值各一被误判）
    const majority =
      n >= 3
      && new Set(this.window).size <= 2
      && this.window.filter((v) => v === value).length >= 2;
    if (!consecutive && !majority) return { committed: false };
    if (this.committed === value) return { committed: false };
    this.committed = value;
    return { committed: true, value };
  }

  /** 当前已提交值（未提交过 = undefined）。 */
  get value(): T | undefined {
    return this.committed;
  }

  /** 新对局 / 赛季变化 / TTL 失效时复位。 */
  reset(): void {
    this.window = [];
    this.committed = undefined;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 六、观测契约（ADR-273 D6）
// ─────────────────────────────────────────────────────────────────────────────

/** 布局变体：大师面板（段位/排名/胜点/赛季四区）vs 低段面板（仅段位名带小段）。 */
export type LayoutVariant = 'master' | 'low' | 'unknown';

/** 观测时相（ADR-273 D7：局外是每局必经阶段，一条读数可同时服务赛前/赛后）。 */
export type ObservedPhase = 'pre_match' | 'post_match' | 'idle';

/** 段位文本来源（`lobby_text` 权威；`lineup_badge` 仅交叉校验）。 */
export type TierSource = 'lobby_text' | 'lineup_badge';

/**
 * 一条局外观测（字段对齐 ADR-273 D6；camelCase 为 TS 侧投影）。
 *
 * **null 语义（强制）**：null = 不可用/不适用/未识别；0 只用于大师胜点的合法下限。
 * 低段 `winPoints / ladderRank / rankBand / percentile` 恒 null；段位未知时全部位置字段
 * null，仅保留 `tierTextRaw` 供诊断。禁止用 0、99999、空串或上局值填充。
 */
export interface LobbyRankObservation {
  seasonNo: number | null;
  seasonLabel: string | null;
  /** 该赛季首次观测日为 0 的日历日索引（近似；`seasonDaySource='first_seen'`）。 */
  seasonDayIndex: number | null;
  seasonDaySource: 'first_seen' | null;
  tierFamily: TierFamily | null;
  tierSubLevel: 1 | 2 | 3 | 4 | null;
  tierTextRaw: string;
  tierSource: TierSource | null;
  /** 大师胜点；低段/未知 = null。0 是合法值（见 `winPointsFloor`）。 */
  winPoints: number | null;
  /** 大师且胜点 = 0（左截断堆积点）。 */
  winPointsFloor: boolean;
  /** 大师全服名次；低段/未识别 = null。 */
  ladderRank: number | null;
  /** 显示 `99999+`。 */
  rankCapped: boolean;
  rankBand: string | null;
  /** **恒 null**（游戏不显示大师池人数）。 */
  masterPoolSize: null;
  /** **恒 null**（无分母）。 */
  percentile: null;
  layoutVariant: LayoutVariant;
  /** ISO 时间串。 */
  observedAt: string;
  scene: 'lobby';
  source: 'vision';
  /** 与首发读数配对的局锚（battle_id / uin / epoch）。 */
  matchAnchor: string | null;
  observedPhase: ObservedPhase;
  prevMatchAnchor: string | null;
  nextMatchAnchor: string | null;
  /** 本局 `post − pre`（缺任一侧 ⇒ null；不推算）。 */
  deltaWinPoints: number | null;
}

/** 解析输入：一帧内各区域的 OCR 原文（缺 = 该区未读到/未标定）。 */
export interface LobbyFrameTexts {
  /** 大师段位区（`lobby_tier_name`）。 */
  tierMaster?: string | null;
  /** 低段段位区（`lobby_tier_name_low`）。 */
  tierLow?: string | null;
  rank?: string | null;
  score?: string | null;
  season?: string | null;
}

/** 解析产物（未做多帧投票；投票在调用侧，见 `RankFieldConsensus`）。 */
export interface LobbyFrameParse {
  layoutVariant: LayoutVariant;
  season: SeasonReading | null;
  tier: TierReading | null;
  tierTextRaw: string;
  rank: RankReading | null;
  score: number | null;
}

/**
 * 单帧解析（ADR-273 D7 解析顺序：赛季 → 段位（先大师区、再低段区）→ 低段/大师分支）。
 *
 * 关键约束：
 * - **低段**：`rank/score` 一律 null（面板无该两区，即使坐标上读到别的东西也不采）；
 * - **大师**：才允许 `rank/score`；
 * - 布局未知：段位与数值全 null，只留原文供诊断（不猜）。
 */
export function parseLobbyFrame(texts: LobbyFrameTexts): LobbyFrameParse {
  const season = parseSeasonText(texts.season);
  const masterTier = parseTierText(texts.tierMaster);
  const lowTier = parseTierText(texts.tierLow);

  // 段位归属：大师区命中大师档 ⇒ master；低段区命中低段档 ⇒ low。
  // 单区档位（PC 多数只标了 lobby_tier_name）读到低段名 ⇒ 按低段处理。
  let tier: TierReading | null = null;
  let layoutVariant: LayoutVariant = 'unknown';
  if (masterTier) {
    tier = masterTier;
    layoutVariant = masterTier.family === '大师' ? 'master' : 'low';
  } else if (lowTier) {
    tier = lowTier;
    layoutVariant = lowTier.family === '大师' ? 'master' : 'low';
  }

  const tierTextRaw = normalizeOcrText(texts.tierMaster) || normalizeOcrText(texts.tierLow);
  const isMaster = layoutVariant === 'master';
  return {
    layoutVariant,
    season,
    tier,
    tierTextRaw,
    // 低段/未知：不读空框（坐标上可能读到别的 UI，一律不采）。
    rank: isMaster ? parseRankText(texts.rank) : null,
    score: isMaster ? parseScoreText(texts.score) : null,
  };
}

/**
 * 组装一条观测（纯函数；已投票的值由调用方传入）。
 *
 * `seasonDayIndex` 由调用方按「该赛季首次观测日为 0」的日历日差算好后传入；
 * 本函数不做时钟推理（保持纯函数可测）。
 */
export function buildLobbyObservation(input: {
  parsed: LobbyFrameParse;
  confirmedTier: TierReading | null;
  confirmedRank: RankReading | null;
  confirmedScore: number | null;
  seasonDayIndex: number | null;
  observedAt: string;
  matchAnchor?: string | null;
  observedPhase?: ObservedPhase;
  prevMatchAnchor?: string | null;
  nextMatchAnchor?: string | null;
  deltaWinPoints?: number | null;
}): LobbyRankObservation {
  const tier = input.confirmedTier;
  const isMaster = tier?.family === '大师';
  const rank = isMaster ? input.confirmedRank : null;
  const score = isMaster ? input.confirmedScore : null;
  return {
    seasonNo: input.parsed.season?.seasonNo ?? null,
    seasonLabel: input.parsed.season?.seasonLabel ?? null,
    seasonDayIndex: input.parsed.season ? input.seasonDayIndex : null,
    seasonDaySource: input.parsed.season && input.seasonDayIndex != null ? 'first_seen' : null,
    tierFamily: tier?.family ?? null,
    tierSubLevel: tier?.subLevel ?? null,
    tierTextRaw: input.parsed.tierTextRaw,
    tierSource: tier ? 'lobby_text' : null,
    winPoints: score,
    winPointsFloor: score === 0,
    ladderRank: rank?.rank ?? null,
    rankCapped: rank?.capped ?? false,
    rankBand: rankBandOf(rank),
    masterPoolSize: MASTER_POOL_SIZE,
    percentile: PERCENTILE,
    layoutVariant: input.parsed.layoutVariant,
    observedAt: input.observedAt,
    scene: 'lobby',
    source: 'vision',
    matchAnchor: input.matchAnchor ?? null,
    observedPhase: input.observedPhase ?? 'idle',
    prevMatchAnchor: input.prevMatchAnchor ?? null,
    nextMatchAnchor: input.nextMatchAnchor ?? null,
    deltaWinPoints: input.deltaWinPoints ?? null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 七、展示口径（ADR-273 D8）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 位置展示串：`S4 · 大师 · 前 500 名` / `S4 · 初级决斗家Ⅱ`。
 *
 * 名次未知 ⇒ 「未上榜 / —」（**不得**显示 0 或 99999；`99999+` 原样带加号）。
 * 禁止「前 x%」文案（无分母）。
 */
export function formatPositionLabel(obs: LobbyRankObservation | null): string {
  if (!obs) return '—';
  const season = obs.seasonLabel ?? '';
  if (obs.tierFamily === '大师') {
    let pos = '未上榜';
    if (obs.ladderRank != null) {
      pos = obs.rankCapped ? '前 99999+ 名' : `前 ${obs.ladderRank} 名`;
    }
    return [season, '大师', pos].filter(Boolean).join(' · ');
  }
  if (obs.tierFamily) {
    const sub = obs.tierSubLevel ? ['', 'Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ'][obs.tierSubLevel] : '';
    return [season, `${obs.tierFamily}决斗家${sub}`].filter(Boolean).join(' · ');
  }
  return [season, '段位未知'].filter(Boolean).join(' · ') || '—';
}
