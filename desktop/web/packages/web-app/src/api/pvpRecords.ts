/**
 * PVP 对局记录上报（ADR-091 P2，2026-10-07）——桌面端协议流量采集结算帧 → 云端统计数据源。
 *
 * 分层：
 * - `buildPvpBattleRecord`：纯函数（结算 JSON + 名单数组 → ADR-091 §1.1 记录 / null），
 *   闸：realPvp≠true（世界局）/battleId 缺失/pets 空 → null（不猜，L1-019）；
 * - `createPvpRecordUploader`：会话内 battleId 去重 + 依赖注入（tauri invoke / HTTP 均为
 *   注入面，本模块零平台依赖 ⇒ 可脱离平台单测，L2-004）；桌面端在 assistantAutoPoller
 *   结算监听处接线（fire-and-forget，绝不影响 ADR-081 结算主链）。
 *
 * 语义与云端契约对齐（core/battle-server routes/pvp_records.rs）：
 * - 服务端幂等 = UNIQUE(account_id, battle_id)，客户端去重只是省一次往返；
 * - 只上报 PVP 局；`displayOnly`（机幕方舟类变身候选）记录保留原样、由 P3 聚合排除
 *   （统计口径见 ADR-091 §1.2，采集层不删数据）。
 */
import client from './client';
import { observeLadderSnapshot } from './ladder';

/** 结算精灵条目（0x132c roster_json 键——protocol-wire `roster_json` 只增不改契约）。 */
export interface PvpRecordPet {
  cluster: number;
  entity: number;
  confId: number;
  formConfId?: number;
  playerId: number;
  level?: number;
  state?: number;
  battled?: boolean;
  displayOnly?: boolean;
  hp: number;
  hpMax: number;
}

/** ADR-305 AD-4：我方一只精灵的配置观测（统计回流用；字段级可选 = 缺席容忍）。 */
export interface PvpMyPetConfig {
  /** 权威形态身份（缺失/`?` 的行服务端整行丢弃）。 */
  formUid: string;
  /** 性格名（封闭枚举；null = 用户未设置，不补默认）。 */
  nature: string | null;
  /** 携带技能 id（游戏技能 id 空间；空数组 = 未配置技能）。 */
  skillIds: number[];
}

/**
 * ADR-405 D5：敌方可观测配置（逐只；**只上报已观测值**，缺省省略）。
 *
 * - `sources` 标明每条来自哪个协议通道，消费端不得把 `f7` 当「确认性格」（ADR-305 未取证）；
 * - 血脉 `bloodlineType='leader'` = 首领血脉（元素维度不适用）。
 */
export interface PvpAdversaryObservedPet {
  /** 槽位下标（0..5；与 0x132c roster 帧内槽序对齐）。 */
  slot: number;
  /** 帧内名/形态名（未揭示可为空）。 */
  name: string;
  /** 性格名（creature f7；仅在场揭示时才有）。 */
  natureName?: string;
  /** 性格原始 id（端侧无 id→名表时的替代口径；与 `natureName` 二选一，服务端归档原值）。 */
  natureId?: number;
  /** 血脉（creature f47）。 */
  bloodlineType?: 'type' | 'leader';
  bloodlineElement?: string | null;
  /** 4 技面（et=35/20 技能栏；≥2 才写）。 */
  skillNames?: string[];
  /** 证据来源（`0x1316/0x131a` / `f7` / `f47` / `et35`）。 */
  sources: string[];
}

/** 段位星条目（settle_json rankStars；双方各一）。 */
export interface PvpRankStar {
  uin: number;
  star: number;
}

/** MatchSuccInfo 原值条目（ADR-119：键 = proto 字段号 `fN`，语义未定案原值透传不解析）。 */
export interface PvpMatchSuccRaw {
  uin: number;
  [key: string]: number;
}

/** ADR-320 Phase 0c：顶层 f22 = PvpRankSettleInfo（我方赛前/赛后 星/名次/胜点）。 */
export interface PvpRankSettle {
  oldStar: number | null;
  newStar: number | null;
  oldOrder: number | null;
  newOrder: number | null;
  oldMasterScore: number | null;
  newMasterScore: number | null;
  winStreakAdditionalStar: number | null;
  randomPetAdditionalStar: number | null;
}

/** 使用汇总原值条目（ADR-135 P1：`f1.f11`/`f1.f12` 技能/效果整局使用，按 uin 聚合；
 *  计数器语义未定案原值透传，键 = proto 字段号 `fN`——与 matchRoster 同纪律同形状）。 */
export type PvpUsageRaw = PvpMatchSuccRaw;

/** 单局时长摘要（ADR-135 P1-b 心理层采集面）——Rust `BattleTimingSummary::summary_json` 产出，
 *  **原样透传**；含 DBT-PROTO-017 近似声明字段（`caveat`/`ref`，消费端**禁剥除**）。 */
export type PvpTimingSummary = Record<string, unknown>;

/** 排名/段位视觉读数（ADR-119 D3 纯视觉裁定：排名数据唯一来源=屏幕 OCR 原文；
 *  字段全可选 = 缺席容忍不回填不猜；`source` 固定 'vision' 留 provenance）。
 *
 * **2026-11-04 口径修正（用户裁定，`lib/rankVision.ts` 为实现单点）**：
 * 三个数值分属两个场景，不得混写——
 * - 局外 `lobby`：只读**我方** 段位名 / 全服排名 / 分数（胜点）；
 * - 首发 `lineup_selection`：读**双方** 段位与排名，**不含分数**。
 * 因此 `myScoreText` 只可能来自 lobby；`myRankText/enemyRankText` 只来自首发（排名）。
 * 历史字段名（「游戏内分数」）保留不改，避免破坏服务端形状校验。 */
export interface PvpRankVision {
  /** 我方全服排名（首发 `left_player_rank` 解析值）。 */
  myRankText?: string;
  /** 敌方全服排名（首发 `right_player_rank` 解析值）。 */
  enemyRankText?: string;
  /** 段位指示器读数（首发 `*_player_rank_indicator`；整串闭集命中后为规范名）。 */
  myIndicatorText?: string;
  enemyIndicatorText?: string;
  /** 我方段位名（局外 `lobby_tier_name` / `lobby_tier_name_low`，规范名含小段）。 */
  myTierText?: string;
  /** 我方分数 / 胜点（**仅局外** `lobby_score`；首发帧永不产出）。0 是合法值（0 下限）。 */
  myScoreText?: string;
  /** 本条读数的来源域（`lobby_self` = 局外我方；`lineup_both` = 首发双方段位+排名）。
   *  缺席 = 旧客户端载荷，消费端按字段存在性判断。 */
  domain?: 'lobby_self' | 'lineup_both';

  // ── ADR-273 D6 扩展（位置锚定；全部可选，缺席 = 未识别/不适用，禁止用 0 填充）──
  /** 赛季号（`S4` → 4）。 */
  seasonNo?: number;
  /** 赛季标签（`S4`）。 */
  seasonLabel?: string;
  /** 该赛季首次观测日为 0 的日历日索引（近似；`seasonDaySource='first_seen'`）。 */
  seasonDayIndex?: number;
  /** 段位档（7 档闭集，不含「决斗家」后缀）。 */
  tierFamily?: string;
  /** 低段小段 1..4（大师/未知 = 缺席）。 */
  tierSubLevel?: number;
  /** 局外全服名次（大师）；低段/未识别 = 缺席。 */
  lobbyRank?: number;
  /** 名次带（`top100`…`top99999` / `99999+`）。首发侧为双方排名派生。 */
  rankBand?: string;
  myRankBand?: string;
  enemyRankBand?: string;
  /** 显示 `99999+`（右截断；真实值未知，禁止当 99999 用）。 */
  rankCapped?: boolean;
  /** 大师胜点 = 0（左截断堆积点；禁止把 0 当缺失）。 */
  winPointsFloor?: boolean;
  /** **恒 null/缺席**：游戏不显示大师池人数 ⇒ 分位不可算（L1-019）。 */
  masterPoolSize?: null;
  /** **恒 null/缺席**：无分母。 */
  percentile?: null;
  /** 局外面板布局（`master` = 段位/排名/胜点/赛季四区；`low` = 仅段位名带小段）。 */
  layoutVariant?: 'master' | 'low' | 'unknown';
  /** 段位读数来源（ADR-279）：`lineup_text` = 首发 OCR 闭集；`lineup_badge` = 徽章取色
   *  （颜色只能判档位，无小段；每赛季换皮但色相稳定）。缺席 = 未识别。 */
  myTierSource?: 'lineup_text' | 'lineup_badge';
  enemyTierSource?: 'lineup_text' | 'lineup_badge';
  /** 探针触发原因（`settle` / `scene` / `timer`），用于区分「赛后立即读」与「兜底读」。 */
  probeReason?: 'settle' | 'scene' | 'timer';
  source: 'vision';
}

/** ADR-091 §1.1 上报记录（camelCase 直传；服务端形状校验不猜语义）。 */
export interface PvpBattleRecord {
  /**
   * 对局 id（F-104 契约：**十进制字符串**）——Rust `settle_json` 直接产出字符串
   * （u64 19 位 > 2^53，经 JS `Number` 必丢精度：真值 …420310 曾被舍成 …420000）。
   * 兼容期：旧产出若仍是 JSON number，builder 收下并转字符串（精度已损，仅过渡）。
   */
  battleId: string;
  resultCode: number;
  resultName: string | null;
  rounds: number | null;
  seconds: number | null;
  isSurrender: boolean;
  realPvp: true;
  myPlayerId: number | null;
  rankStars: PvpRankStar[];
  /** ADR-119：MatchSuccInfo 全 varint 原值透传（缺席 = 空数组）。 */
  matchRoster: PvpMatchSuccRaw[];
  /** ADR-320 Phase 0c：对局分类（ranked_human/ranked_ai/custom_pvp/pve_story/unknown）。 */
  matchKind?: string;
  /** ADR-320 Phase 0c：AI 对手标记（顶层 f26；`1|...` = AI）。 */
  lastPvpBattleAiDesc?: string;
  /** ADR-320 Phase 0c：顶层 f25（3 = AI）。 */
  lastPvpBattleType?: number;
  /** ADR-320 Phase 0c：BattleSettleInfo f3（1 = 对手是 AI / PVE；不等于模式是 PVE）。 */
  realPve?: boolean;
  /** ADR-320 Phase 0c：BattleSettleInfo f7（battle_conf_id）。 */
  battleConfId?: number;
  /** ADR-320 Phase 0c：PvpModeCtl f3（真人排位 >0；好友/PVE/AI = 0）。 */
  matched?: number;
  /** ADR-320 Phase 0c：顶层 f22 我方赛前/赛后。 */
  pvpRankSettle?: PvpRankSettle;
  /** ADR-135 P1：技能使用汇总原值（`f1.f11`；按 uin 聚合，缺席 = 空数组）。 */
  skillUsage: PvpUsageRaw[];
  /** ADR-135 P1：效果使用汇总原值（`f1.f12`）。 */
  effectUsage: PvpUsageRaw[];
  /**
   * ADR-305 AD-4（P2，2026-11-07）：**我方配置回流**（性格 + 携带技能 id），
   * 只用于「我方配置分布」统计（性格分布 / 携带面）。缺席 = 键不出现（未带入队伍
   * 或旧客户端——服务端按无观测处理，不猜）。
   *
   * `formUid` = 权威形态身份（服务端经 `form_identity::canonical` 再归一）；
   * `skillIds` = 游戏技能 id（数据包 `id == game_skill_id`）。
   */
  myTeamConfig?: PvpMyPetConfig[];
  /** ADR-135 P1-b：单局时长摘要（心理层；缺席 = 键不出现，同 rankVision 口径）。 */
  timing?: PvpTimingSummary;
  /**
   * ADR-135 P1.5：对手 **role id**（= 局内不变 UID / 名单帧 `f13` 同空间；来源 = 0x3bc 对手资料块
   * `f1.f2.f1` 缓存）。服务端身份索引的**主键原料**；缺席 = 键不出现（键判据不看 pets 分侧，
   * 身份锚点未配置时也能定人）。
   */
  opponentRoleId?: number;
  /** ADR-135 P1.5：对手昵称（同一资料块 `f1.f2.f3`；≤32 字）。索引的**展示/检索词**（不作键）。 */
  opponentNickname?: string;
  /** ADR-135 P1-c：局内博弈习惯聚合快照（敌手模型导出：攻击/换人/其他 + 残血分档 + Top 技能；
   *  缺席 = 键不出现。聚合计数非逐回合轨迹——隐私面纪律见 ADR-135 §7）。 */
  habitSummary?: Record<string, unknown>;
  /** ADR-119 D3：排名/段位视觉读数（唯一数据源；缺席 = 键不出现）。 */
  rankVision?: PvpRankVision;
  /**
   * ADR-233：逐槽随机位（来源 = `0x1316` 的 `PetData.pet_type`）。
   * `unitType` = 该随机槽配置的属性 `unit_type`（3 草 / 4 火 / 5 水 / 6 光 … 20 幻）；
   * 旧帧只有 `conf_id=20000000` 无 `pet_type` ⇒ `null`（判得出随机、判不出属性）。
   * 缺席 = 本局未取到 0x1316（属性未知），**不猜**。
   */
  randomSlots?: PvpRandomSlots;
  /**
   * ADR-405 D5：我方队伍共鸣魔法（协议 `0x132c f35` 优先，带入队配置兜底）。
   * 缺席 = 未观测（旧客户端/世界局），不猜。
   */
  resonanceMagic?: string;
  /**
   * ADR-405 D5：敌方可观测配置（逐只；只写已揭示值，缺席 = 键不出现）。
   * 长度上限 = 6（与槽位对齐）。
   */
  adversaryObserved?: PvpAdversaryObservedPet[];
  pets: PvpRecordPet[];
  clientTimestamp: string;
}

/** 单侧随机槽条目（ADR-233）。 */
export interface PvpRandomSlot {
  /** 槽序 0..5（由 `pet_id` 1..6 / 401..406 归一）。 */
  slot: number;
  /** 随机槽配置的属性 `unit_type`；`null` = 未携带 `pet_type`（属性未知，不猜）。 */
  unitType: number | null;
}

/** 双方随机槽（ADR-233）；某侧缺席 = 该侧本局未观测到 0x1316。 */
export interface PvpRandomSlots {
  my?: PvpRandomSlot[];
  enemy?: PvpRandomSlot[];
}

/** 结算 JSON（settle_json 解析态；未知键忽略）。 */
export type SettleJson = Record<string, unknown>;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * 数值原值条目规范化（ADR-119 / ADR-135 共用口径）：条目须为对象且 `uin` 为数值，其余数值键
 * 原值保留（非数值丢弃、缺席 ≠ 0 不补零）；非数组 / 脏条目剔除（不猜，L1-019）。
 */
function normalizeRawEntries(v: unknown): PvpMatchSuccRaw[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((m): PvpMatchSuccRaw[] => {
    if (!m || typeof m !== 'object') return [];
    const src = m as SettleJson;
    const uin = num(src.uin);
    if (uin === null) return [];
    const entry: PvpMatchSuccRaw = { uin };
    for (const [k, val] of Object.entries(src)) {
      if (k === 'uin') continue;
      if (typeof val === 'number' && Number.isFinite(val)) entry[k] = val;
    }
    return [entry];
  });
}

/** ADR-320 Phase 0c：顶层 f22 规范化（数值原值；缺席 = null，不补零）。 */
function normalizeRankSettle(v: unknown): PvpRankSettle | null {
  if (!v || typeof v !== 'object') return null;
  const src = v as SettleJson;
  const field = (k: string): number | null => num(src[k]);
  return {
    oldStar: field('oldStar'),
    newStar: field('newStar'),
    oldOrder: field('oldOrder'),
    newOrder: field('newOrder'),
    oldMasterScore: field('oldMasterScore'),
    newMasterScore: field('newMasterScore'),
    winStreakAdditionalStar: field('winStreakAdditionalStar'),
    randomPetAdditionalStar: field('randomPetAdditionalStar'),
  };
}

/**
 * battleId 解析（F-104）：新契约 = 十进制字符串（u64 精确，原样透传）；
 * 旧产出 = JSON number（>2^53 已丢精度，兼容收下并转字符串——服务端幂等键不变形）。
 * 空串 / 非纯数字 / 0 / 非法 → `null`（不猜，L1-019）。
 */
function parseBattleId(v: unknown): string | null {
  if (typeof v === 'string') return /^[0-9]+$/.test(v) && v !== '0' ? v : null;
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return String(Math.trunc(v));
  return null;
}

/**
 * 纯构建：结算 + 名单 → 上报记录；任一闸未过 → null（调用方静默跳过并留痕）。
 * 闸：`realPvp === true`、`battleId > 0`、pets 非空（其余字段缺省容忍——存在性如实透传）。
 */
export function buildPvpBattleRecord(
  settle: SettleJson,
  pets: unknown,
  opts: {
    myPlayerId: number | null;
    clientTimestamp: string;
    rankVision?: PvpRankVision | null;
    timing?: PvpTimingSummary | null;
    opponentRoleId?: number | null;
    opponentNickname?: string | null;
    habitSummary?: Record<string, unknown> | null;
    /** ADR-233：逐槽随机位（缺席 = 本局未取到 0x1316，属性未知）。 */
    randomSlots?: PvpRandomSlots | null;
    /** ADR-305 AD-4：我方配置回流（未经归一，服务端 canonical 处理）。 */
    myTeamConfig?: PvpMyPetConfig[] | null;
    /** ADR-405 D5：我方共鸣魔法名（缺席 = 键不出现）。 */
    resonanceMagic?: string | null;
    /** ADR-405 D5：敌方可观测配置（空/缺席 = 键不出现）。 */
    adversaryObserved?: PvpAdversaryObservedPet[] | null;
  },
): PvpBattleRecord | null {
  if (settle.realPvp !== true) return null;
  const battleId = parseBattleId(settle.battleId);
  if (battleId === null) return null;
  if (!Array.isArray(pets) || pets.length === 0) return null;
  const rankStars: PvpRankStar[] = Array.isArray(settle.rankStars)
    ? settle.rankStars
        .map((s): PvpRankStar | null => {
          if (!s || typeof s !== 'object') return null;
          const uin = num((s as SettleJson).uin);
          const star = num((s as SettleJson).star);
          if (uin === null || star === null) return null;
          return { uin, star };
        })
        .filter((s): s is PvpRankStar => s !== null)
    : [];
  // ADR-119 / ADR-135 P1：matchRoster 与使用汇总同口径原值透传（归并到 normalizeRawEntries）。
  const matchRoster = normalizeRawEntries(settle.matchRoster);
  const skillUsage = normalizeRawEntries(settle.skillUsage);
  const effectUsage = normalizeRawEntries(settle.effectUsage);
  // ADR-320 Phase 0c：协议真值（缺席 = 键不出现，不回填）。
  const pvpRankSettle = normalizeRankSettle(settle.pvpRankSettle);
  const matchKind = typeof settle.matchKind === 'string' ? settle.matchKind : null;
  const lastPvpBattleAiDesc =
    typeof settle.lastPvpBattleAiDesc === 'string' ? settle.lastPvpBattleAiDesc : null;
  const lastPvpBattleType = num(settle.lastPvpBattleType);
  const realPve = typeof settle.realPve === 'boolean' ? settle.realPve : null;
  const battleConfId = num(settle.battleConfId);
  const matched = num(settle.matched);
  return {
    battleId,
    resultCode: num(settle.resultCode) ?? 0,
    resultName: typeof settle.resultName === 'string' ? settle.resultName : null,
    rounds: num(settle.rounds),
    seconds: num(settle.seconds),
    isSurrender: settle.isSurrender === true,
    realPvp: true,
    myPlayerId: opts.myPlayerId,
    rankStars,
    matchRoster,
    // ADR-320 Phase 0c：协议真值（对局分类 / 我方赛前赛后 / AI 标记）。
    ...(matchKind ? { matchKind } : {}),
    ...(lastPvpBattleAiDesc ? { lastPvpBattleAiDesc } : {}),
    ...(lastPvpBattleType !== null ? { lastPvpBattleType } : {}),
    ...(realPve !== null ? { realPve } : {}),
    ...(battleConfId !== null ? { battleConfId } : {}),
    ...(matched !== null ? { matched } : {}),
    ...(pvpRankSettle ? { pvpRankSettle } : {}),
    skillUsage,
    effectUsage,
    // ADR-119 D3：排名/段位视觉读数（缺席 = 键不出现，不回填）。
    ...(opts.rankVision ? { rankVision: opts.rankVision } : {}),
    // ADR-135 P1-b：时长摘要（缺席 = 键不出现；近似声明字段随摘要本体透传）。
    ...(opts.timing ? { timing: opts.timing } : {}),
    // ADR-135 P1.5：对手身份（role id 精确 + 昵称检索词；缺席 = 键不出现，不回填）。
    ...(typeof opts.opponentRoleId === 'number' && Number.isFinite(opts.opponentRoleId) && opts.opponentRoleId > 0
      ? { opponentRoleId: opts.opponentRoleId }
      : {}),
    ...(typeof opts.opponentNickname === 'string' && opts.opponentNickname.trim()
      ? { opponentNickname: opts.opponentNickname.trim().slice(0, 32) }
      : {}),
    // ADR-135 P1-c：局内习惯聚合（缺席 = 键不出现；wasm 侧已按 schema 自描述）。
    ...(opts.habitSummary ? { habitSummary: opts.habitSummary } : {}),
    // ADR-233：逐槽随机位（双方均无随机槽 ⇒ 键不出现，旧服务端零破坏）。
    ...(opts.randomSlots && (opts.randomSlots.my?.length || opts.randomSlots.enemy?.length)
      ? { randomSlots: opts.randomSlots }
      : {}),
    // ADR-305 AD-4：我方配置回流（空数组 ⇒ 键不出现，不给服务端制造空观测）。
    ...(opts.myTeamConfig && opts.myTeamConfig.length > 0
      ? { myTeamConfig: opts.myTeamConfig }
      : {}),
    // ADR-405 D5：我方共鸣魔法（空白 ⇒ 键不出现；服务端只存不解释）。
    ...(typeof opts.resonanceMagic === 'string' && opts.resonanceMagic.trim()
      ? { resonanceMagic: opts.resonanceMagic.trim() }
      : {}),
    // ADR-405 D5：敌方可观测配置（上限 6 槽；空 ⇒ 键不出现）。
    ...(opts.adversaryObserved && opts.adversaryObserved.length > 0
      ? { adversaryObserved: opts.adversaryObserved.slice(0, 6) }
      : {}),
    pets: pets as PvpRecordPet[],
    clientTimestamp: opts.clientTimestamp,
  };
}

/** HTTP 直传（axios client：token 注入 + 401 刷新 + 桌面壳网关，与队伍同步同一通道）。 */
export async function uploadPvpBattleRecord(record: PvpBattleRecord): Promise<boolean> {
  const { data } = await client.post<{ stored: boolean }>('/pvp-battle-records', record);
  return data?.stored === true;
}

/**
 * ADR-218 B3/B5（2026-10-30）：RTR 上传（`POST /battle-truth`，beta 闸同族）。
 * 版本化追加 + sha 幂等（同内容重传服务端不追加）；响应含 `revision` /
 * `attributionStatus`（服务端按 ADR-230 派生）。
 */
export async function uploadBattleTruth(
  truth: Record<string, unknown>,
): Promise<{ stored: boolean; revision?: number; attributionStatus?: string }> {
  const { data } = await client.post('/battle-truth', truth);
  return data ?? { stored: false };
}

/** 注入面（桌面端以 tauri invoke 实现；测试以桩实现）。 */
export interface PvpRecordUploaderDeps {
  /** 0x132c 名单（roster_json 解析数组；缺席 = 空数组）。 */
  fetchRoster(): Promise<unknown>;
  /** ADR-080 我方身份锚点 playerId（未配置 = null）。 */
  fetchMyPlayerId(): Promise<number | null>;
  /** ADR-119 D3：本局排名/段位视觉读数（缺席 = null；实现须永不 reject——缺席容忍）。 */
  fetchRankVision?(): Promise<PvpRankVision | null>;
  /** ADR-135 P1-b：本局时长摘要（缺席 = null；实现须永不 reject——缺席容忍）。 */
  fetchTimingSummary?(): Promise<PvpTimingSummary | null>;
  /** ADR-135 P1.5：对手身份（role id + 昵称，来自 0x3bc 资料块缓存；缺席 = null——缺席容忍）。 */
  fetchOpponentIdentity?(): Promise<{ roleId: number | null; nickname: string | null } | null>;
  /** ADR-135 P1-c：局内博弈习惯聚合（wasm 敌手模型导出；缺席 = null——缺席容忍）。 */
  fetchHabitSummary?(): Promise<Record<string, unknown> | null>;
  /** ADR-233：逐槽随机位（0x1316 `PetData.pet_type`；缺席 = null——属性未知不猜）。 */
  fetchRandomSlots?(): Promise<PvpRandomSlots | null>;
  /** ADR-305 AD-4：我方配置回流快照（缺席 = null；实现须永不 reject——缺席容忍）。 */
  fetchMyTeamConfig?(): Promise<PvpMyPetConfig[] | null>;
  /** ADR-405 D5：我方共鸣魔法名（协议 f35 / 带入队；缺席 = null——未观测不猜）。 */
  fetchResonanceMagic?(): Promise<string | null>;
  /** ADR-405 D5：敌方可观测配置（逐只；缺席 = null——未观测不猜）。 */
  fetchAdversaryObserved?(): Promise<PvpAdversaryObservedPet[] | null>;
  /** ISO 时间戳。 */
  now(): string;
  /** 传输（默认 [`uploadPvpBattleRecord`]；测试注入桩）。 */
  post?(record: PvpBattleRecord): Promise<boolean>;
  /**
   * ADR-177 P0：上传失败时持久化入队（桌面接 `pvpUploadQueue`）。
   * 缺席 = 旧行为（返回 `failed`，本会话不再重试）。
   */
  enqueue?(record: PvpBattleRecord): void;
  /** 诊断日志（队列/失败原因；缺席 = 静默）。 */
  log?(message: string): void;
}

export type PvpUploadOutcome =
  | 'uploaded'
  | 'stored-duplicate'
  | 'skipped-not-pvp'
  | 'skipped-no-pets'
  | 'duplicate'
  | 'queued'
  | 'failed';

/**
 * 会话级上报器：battleId 去重 + 三重闸。返回值供调用方 diagLog 留痕（每局一行）。
 *
 * ADR-177 P0（2026-10-22）：上传异常不再直接 `failed` 丢失——注入了 `enqueue` 时把记录
 * 交给持久化重试队列并返回 `queued`；只有构建阶段异常/无记录才返回 `failed`。
 * 任何异常都不上抛（fire-and-forget：上报链故障绝不影响结算主链）。
 */
/** 帧内双方 uin（`matchRoster` 原值；脏条目剔除、缺席 = 空数组）。 */
function rosterUinsOf(settle: SettleJson): number[] {
  const arr = Array.isArray(settle.matchRoster) ? settle.matchRoster : [];
  const out: number[] = [];
  for (const raw of arr) {
    if (!raw || typeof raw !== 'object') continue;
    const uin = num((raw as SettleJson).uin);
    if (uin !== null && uin > 0) out.push(uin);
  }
  return out;
}

/**
 * ADR-343：锚点与本局双方 uin 的一致性闸（换号后锚点可能停在旧号，DBT-STATS-007）。
 *
 * - 锚点缺失 ⇒ `null`（现状）；
 * - 帧内无 uin（旧壳/AI 名单缺席）⇒ 沿用锚点（无证据推翻，服务端仍会校验）；
 * - 锚点在双方之中 ⇒ 采信；
 * - 锚点不在双方 ⇒ **返回 null（不硬塞）**，交服务端 `opponentRoleId` 对称消除。
 *   此处**不**改判「取另一侧」：观战局的锚点同样不在两侧，猜哪侧都会把观战记成参战。
 */
export function assertAnchorAgainstRoster(
  anchor: number | null,
  settle: SettleJson,
  log?: (msg: string) => void,
): number | null {
  if (anchor === null || !Number.isFinite(anchor) || anchor <= 0) return null;
  const uins = rosterUinsOf(settle);
  if (uins.length === 0) return anchor;
  if (uins.includes(anchor)) return anchor;
  log?.(
    `PVP身份：锚点 ${anchor} 不在本局双方 uin [${uins.join(',')}] 中 ⇒ 不硬塞（交服务端对称消除）`,
  );
  return null;
}

/**
 * ADR-320 D10：排位 vs AI 的轻量天梯快照。
 *
 * `pvp_battle_records` 只收 `realPvp=true`，而低段排位 AI 填充局 `real_pvp=0`（`ai_desc=1|...`）
 * ⇒ 完整记录闸会挡掉；由本路径单独进天梯（只计 self，不带队伍/技能/回合，不进统计池）。
 * 星/名次/胜点优先取 f22 赛后值，缺则回落 matchRoster 赛前值；`seasonMaxStar` 取
 * `max(f12, newStar, star)`（f12 是赛前值，当前赛季最高要含本局新星）。
 */
async function observeRankedAiSnapshot(
  settle: SettleJson,
  deps: PvpRecordUploaderDeps,
): Promise<void> {
  // ADR-343：与上传同口径——锚点与帧内 uin 矛盾 ⇒ 不当作 self 上报（宁缺不错号）。
  const myPlayerId = assertAnchorAgainstRoster(await deps.fetchMyPlayerId(), settle, deps.log);
  if (myPlayerId === null || myPlayerId <= 0) return;
  const self = Array.isArray(settle.matchRoster)
    ? settle.matchRoster
        .map((m) => (m && typeof m === 'object' ? (m as SettleJson) : null))
        .find((m) => m !== null && num(m.uin) === myPlayerId) ?? null
    : null;
  const rank = normalizeRankSettle(settle.pvpRankSettle);
  const star = rank?.newStar ?? (self ? num(self.f5) : null);
  if (star === null) return;
  const f12 = self ? num(self.f12) : null;
  const candidates = [f12, rank?.newStar ?? null, star].filter(
    (v): v is number => v !== null && Number.isFinite(v),
  );
  const seasonMaxStar = candidates.length > 0 ? Math.max(...candidates) : null;
  const battleId = parseBattleId(settle.battleId);
  await observeLadderSnapshot({
    gameUin: myPlayerId,
    matchKind: 'ranked_ai',
    star,
    rankOrder: rank?.newOrder ?? (self ? num(self.f9) : null),
    masterScore: rank?.newMasterScore ?? (self ? num(self.f11) : null),
    seasonMaxStar,
    ...(battleId ? { battleId } : {}),
    observedAt: deps.now(),
  });
}

export function createPvpRecordUploader(deps: PvpRecordUploaderDeps): {
  handleSettle: (settle: SettleJson) => Promise<PvpUploadOutcome>;
} {
  const seen = new Set<string>();
  const post = deps.post ?? uploadPvpBattleRecord;
  return {
    async handleSettle(settle: SettleJson): Promise<PvpUploadOutcome> {
      // ADR-320 D10：ranked_ai（realPvp=false）单独轻量同步；只计 self，不进统计池。
      if (settle.matchKind === 'ranked_ai') {
        void observeRankedAiSnapshot(settle, deps).catch((e) => {
          deps.log?.(`ladder observe failed: ${String(e)}`);
        });
      }
      let record: PvpBattleRecord | null = null;
      try {
        if (settle.realPvp !== true) return 'skipped-not-pvp';
        const battleId = parseBattleId(settle.battleId);
        if (battleId === null) return 'skipped-not-pvp';
        if (seen.has(battleId)) return 'duplicate';
        // 先占位再取数：构建/上传失败也视为本局已处理（服务端幂等兜底重传，客户端不重试）。
        seen.add(battleId);
        const [roster, myPlayerId, rankVision, timing, opponentIdentity, habitSummary, randomSlots, myTeamConfig, resonanceMagic, adversaryObserved] = await Promise.all([
          deps.fetchRoster(),
          deps.fetchMyPlayerId(),
          // 缺席容忍：取数异常一律 null（不上抛拖垮整局上报）。
          deps.fetchRankVision ? deps.fetchRankVision().catch(() => null) : Promise.resolve(null),
          deps.fetchTimingSummary ? deps.fetchTimingSummary().catch(() => null) : Promise.resolve(null),
          deps.fetchOpponentIdentity ? deps.fetchOpponentIdentity().catch(() => null) : Promise.resolve(null),
          deps.fetchHabitSummary ? deps.fetchHabitSummary().catch(() => null) : Promise.resolve(null),
          deps.fetchRandomSlots ? deps.fetchRandomSlots().catch(() => null) : Promise.resolve(null),
          // ADR-305 AD-4：我方配置快照（须在 clearImportedTeam 前取；异常一律 null）。
          deps.fetchMyTeamConfig ? deps.fetchMyTeamConfig().catch(() => null) : Promise.resolve(null),
          // ADR-405 D5：共鸣魔法 + 敌方可观测配置（同一时序窗口；异常一律 null）。
          deps.fetchResonanceMagic ? deps.fetchResonanceMagic().catch(() => null) : Promise.resolve(null),
          deps.fetchAdversaryObserved ? deps.fetchAdversaryObserved().catch(() => null) : Promise.resolve(null),
        ]);
        // ADR-343：锚点与帧内双方 uin 矛盾（换号后锚点停在旧号）⇒ **不硬塞**，交服务端
        // 按 `opponentRoleId` 对称消除；否则这条记录会被归到旧游戏号下，多账号筛选/统计直接错
        // （DBT-STATS-007）。矛盾时不猜「取另一侧」——观战局也可能出现锚点不在两侧。
        const assertedPlayerId = assertAnchorAgainstRoster(myPlayerId, settle, deps.log);
        record = buildPvpBattleRecord(settle, roster, {
          myPlayerId: assertedPlayerId,
          clientTimestamp: deps.now(),
          rankVision,
          timing,
          opponentRoleId: opponentIdentity?.roleId ?? null,
          opponentNickname: opponentIdentity?.nickname ?? null,
          habitSummary,
          randomSlots,
          myTeamConfig,
          resonanceMagic,
          adversaryObserved,
        });
      } catch (e) {
        deps.log?.(`PVP 记录构建失败（不上报）：${e instanceof Error ? e.message : String(e)}`);
        return 'failed';
      }
      if (!record) return 'skipped-no-pets';
      try {
        const stored = await post(record);
        return stored ? 'uploaded' : 'stored-duplicate';
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (deps.enqueue) {
          deps.enqueue(record);
          deps.log?.(`PVP 记录上传失败，已入队重试：battleId=${record.battleId} 原因=${message}`);
          return 'queued';
        }
        deps.log?.(`PVP 记录上传失败（无队列）：battleId=${record.battleId} 原因=${message}`);
        return 'failed';
      }
    },
  };
}
