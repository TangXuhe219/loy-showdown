/**
 * 悬浮助手 · 协议真值接缝（线 B1 自有叶子模块，2026-09-18）。
 *
 * 为何是独立叶子模块（对照 [lineupPanelGate](file:///d:/VScodeWorkspace/loy_showdown/desktop/web/packages/desktop-app/src/lib/lineupPanelGate.ts)）：
 * 线 A（`core/protocol-wire` + `tools/protocol_verify`，commit 74252052）已收口「pcap → 协议数据提取
 * → 白名单 JSON」上游，但取流侧线 B2（`desktop/src-tauri/**`）尚未落地。若 B1 直接引用 B2 的
 * `protocolFeed.ts`，编译即失败。故按线 B 分派总清单 §3.2 裁定：**B1 内建本接缝**——
 * 契约类型 + 协议快照状态 + `applyProtocolFeed` 入口 + 读取接口；B2 落地后由其订阅 Tauri 事件
 * 单向调用 `applyProtocolFeed`（依赖方向恒为 **B2 → B1**），本文件不再改动。
 * 未接 B2 ⇒ 恒空载荷 ⇒ 行为 = 现状（全量匹配，无闸门、无溯源）。
 *
 * 口径来源（逐字对齐，不得自行发挥）：
 * - 契约字段 = 总清单 §3.1 Tauri 事件 `assistant://protocol-feed` 的 `ProtocolFeedPayload`；
 * - 白名单语义 = `core/battle-ai/src/image_recognition/recognition_pipeline.rs:387-463`
 *   （`RecognitionWhitelist` 我方/敌方分区、空 = 全量、`null` = 不注入），L1-016 同名同义；
 * - `null` = 不可得（L1-019 禁近似兜底）；空数组 `[]` = **合法**（等价全量匹配）；
 * - 会话边界必须清空（协议数据提取规范 §三「禁止前端缓存跨局白名单」）。
 */
import { diagLog } from './assistantCapture';

/** Tauri 事件 `assistant://protocol-feed` 载荷（总清单 §3.1，字段名逐字对齐，禁增删改；
 *  批 10（2026-09-22）增 `pet_faint` kind + `deathsJson`；ADR-081（2026-10-03）增
 *  `battle_settle` kind + `settleJson`——Rust 侧同源扩展，见
 *  `assistant_protocol_capture.rs::ProtocolFeedPayload`）。 */
export interface ProtocolFeedPayload {
  kind:
    | 'lineup_whitelist'
    | 'turn_observation'
    | 'starter_lineup'
    // ADR-468 D3（2026-12-12）：0x1316 兜底开局边界（官方移除 0x3bc 后）。本接缝不缓存
    // （名单经 assistant_protocol_seed 轮询到达，0x1316 白名单载荷同帧在发）；消费方 =
    // assistantAutoPoller 的边界漏斗 + 自动开局。
    | 'fallback_starter'
    | 'pet_faint'
    | 'battle_settle'
    // ADR-225 AD-1（2026-10-29）：每局身份判定（锚点 × roster；二义时待角标裁决）。
    | 'identity_verdict'
    // ADR-288 §八：PVE 野怪展示字段（本接缝不消费，由 useWildEncounter 订阅）。
    | 'wild_encounter'
    // ADR-390：奉献层数累计（0x1324 buff_change；按承受方簇）。
    | 'devotion_state'
    | 'status';
  /** `[["pet_name","form_name"],...]`；空数组 = 合法；`null` = 本帧不注入（维持上一局名单）。 */
  myWhitelistJson: string | null;
  /** 同 `myWhitelistJson`，敌方分区。 */
  enemyWhitelistJson: string | null;
  /** 协议帧墙钟（微秒）。 */
  tWallUsec: number;
  /** 协议侧回合原始观测量（`0x131a` f2.f2 回合计数）；`null` = 本帧不带观测（维持最近观测）。 */
  turnHint: number | null;
  /** 批 10：仅 `pet_faint` 携带——`[{"casterId":..,"targetId":..,"deadType":..},...]`
   *  （`core/protocol-wire::faint` dead_info 抽取产物）；其余 kind 缺省。 */
  deathsJson?: string | null;
  /** ADR-390：仅 `devotion_state` 携带——`{"targets":[{"target":401,"devotions":{"power":1}},..]}`。
   *  协议 `0x1324 buff_change` 的本局累计层数（游戏内 ×N 口径）；target = 簇 id。 */
  devotionsJson?: string | null;
  /** ADR-081：仅 `battle_settle` 携带——
   *  `{"resultCode":..,"resultName":..,"rounds":..,"seconds":..,"isSurrender":..,
   *    "escapeStyle":..,"battleId":..}`（`core::battle_roster::BattleRoster::settle_json`）；
   *  其余 kind 缺省。 */
  settleJson?: string | null;
  /** 2026-11-10：仅 `starter_lineup` 携带——`core::protocol-wire::starter::starter_detail_json`。
   *  本接缝只取 `opponent.uin` 做开局 AI 近似判据（缺 uin ⇒ 疑似 AI，结算确认）。 */
  starterDetailJson?: string | null;
  /** 2026-11-14 局12：仅 `lineup_whitelist` 携带——`protocol_wire::enter_lineup::EnterLineup::to_json`。
   *  `0x1316 init_info` 双侧开局权威阵容：
   *  `{"applicable":bool,"my":[{petId,pos,confId,baseConfId,name,entered}],"enemy":[...]}`。
   *  **本版本协议没有 0x132c 名单帧**（局12 整局缺失）⇒ 名单/游戏真名/形态 conf 的唯一来源。 */
  enterLineupJson?: string | null;
  /** ADR-225 AD-1：仅 `identity_verdict` 携带——
   *  `{"mode":"participate|spectate|unknown","myPlayerId":<number|null>,"anchor":<number|null>,
   *    "needsBadgeProbe":<boolean>,"sidePlayerIds":[<number>..]}`；其余 kind 缺省。
   *  消费方 = `assistantIdentityProbe`（写三态机证据 + 触发角标探测）。 */
  identityJson?: string | null;
  /** ADR-288 §八：仅 `wild_encounter` 携带——`core/protocol-wire::wild_encounter::wild_units_json`
   *  产物，`[]` = 战斗结束或已无野怪；解析与消费见 `wildEncounter.ts` / `useWildEncounter`。 */
  wildUnitsJson?: string | null;
  // evidence?: ProtocolMisalignObservation;  // 保留名：原始观测量已走 turnHint/tWallUsec 通道
  //                                          // （2026-09-21 E-15 接线），此位留给未来更多观测量
  //                                          // （HP / 出战位），暂勿启用
  status?: 'running' | 'idle' | 'degraded';
  degradedReason?: string | null;
}

/** 批 10：单条协议阵亡观测（0x1324 dead_info）。
 *  V46.1 语义定案（两局金标准 + ownerId 真实帧实证）：**f1=敌方侧参与宠 id、f2=我方侧
 *  参与宠 id**（各自侧空间 1..6 / 401..406 每局随机分配）；谁是阵亡者由 `ownerId`
 *  （阵亡者归属玩家）与消费端我方 playerId 比对判别。旧 deadId/killerId 标注作废。 */
export interface ProtocolPetDeath {
  /** f1：敌方侧参与宠 id。 */
  enemyId: number;
  /** f2：我方侧参与宠 id。 */
  myId: number;
  /** 阵亡者归属玩家 id（判别器）。 */
  ownerId?: number | null;
  deadType: number;
  /** 本条到达时刻（ms 墙钟；poller 消费游标用）。 */
  atMs: number;
}

/**
 * 批 10：dead_info 实体 id → 侧别（DBT-PROTO-011）。
 *
 * **实机已裁决（2026-09-22 首局）**：我方圣水守护击杀敌方菊花梨，协议条目
 * `casterId=402（高簇）/ targetId=1（低簇）`——阵亡方在**低簇** ⇒ **高簇=我方、低簇=敌方**
 * （初版「低簇=我方」假设经此条反证翻转）。仍在册的残余不确定性（见台账）：无法单局
 * 区分「f1=caster/f2=target + 高簇=我方」与「f1=阵亡方/f2=击杀方 + 低簇=我方」两种解释
 * （二者对 f2 的侧别判定同向）；判别法 = 等首个**我方死亡**样本（解释A：targetId∈高簇；
 * 解释B：阵亡方∈低簇），出现前本映射按解释A承载。
 * **实机收敛开关**（免改代码翻转）：DevTools 控制台执行
 * `localStorage.setItem('loyshowdown_desktop_assistant.deathIdFlip','1')`
 * ⇒ 映射整体翻转（缓存即时失效，下一条死讯起生效）。
 * **消费纪律**：名字层面以「id → 槽位 → 槽位精灵名 → roster 反查」为准——映射错侧时
 * 名字反查自然落对侧（id 取错侧槽位 = 该侧同槽位精灵名，仍能正确标注阵亡头像），
 * 仅 caster（击杀方展示）受影响。
 */
/**
 * V13（2026-09-22 第四局金标准 + 用户假设定案）：**簇 = 先后手编码**（低簇 1..6 = 先手方、
 * 高簇 401..406 = 后手方；每局谁先手随机 ⇒ 簇↔侧别每局不同——四局数据全自洽：局1 我方
 * 后手〔402 击杀 1〕、局4 我方先手〔1 阵亡 401/406〕）。`deadId`/`killerId` 的簇互异。
 * **每局簇模式**经 localStorage `deathClusterMy`（'low'|'high'，默认 'high' = 高簇是我方）
 * 设定；协议侧直接锚点（先手帧）待下轮勘察（DBT-PROTO-011 残项）。
 */
export function deathSideOf(deadId: number): 'my' | 'enemy' {
  const deadClusterHigh = deadId >= 100;
  const myHigh = readDeathClusterMy() === 'high';
  return deadClusterHigh === myHigh ? 'my' : 'enemy';
}

/** 簇模式读取（'low'|'high' = 我方是哪个簇；默认 'high'，第四局实证）。 */
const DEATH_CLUSTER_MY_KEY = 'loyshowdown_desktop_assistant.deathClusterMy';
let deathClusterMyCache: 'low' | 'high' | null = null;

export function readDeathClusterMy(): 'low' | 'high' {
  if (deathClusterMyCache !== null) return deathClusterMyCache;
  try {
    const v =
      typeof window !== 'undefined'
        ? window.localStorage?.getItem(DEATH_CLUSTER_MY_KEY)
        : null;
    deathClusterMyCache = v === 'low' ? 'low' : 'high';
  } catch {
    deathClusterMyCache = 'high';
  }
  return deathClusterMyCache;
}

/** 写簇模式（每局先手变化时控制台设定；写后缓存即时失效）。 */
export function setDeathClusterMy(cluster: 'low' | 'high'): void {
  deathClusterMyCache = cluster;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(DEATH_CLUSTER_MY_KEY, cluster);
    }
  } catch {
    /* 存储不可用 = 仅本次会话内存生效 */
  }
  diagLog('protocol-seam', `阵亡簇模式设定：我方=${cluster === 'high' ? '高簇(401+，先手)' : '低簇(1-6，先手)'}（DBT-PROTO-011 簇=先后手）`);
}

/** 批 10：dead_info 实体 id → 槽位下标（0-5；两簇各自 1 起）。假设依赖同 [`deathSideOf`]。 */
export function deathSlotOf(targetId: number): number {
  return targetId >= 100 ? targetId - 401 : targetId - 1;
}

/** 白名单对（同形于 Rust `Vec<(String, String)>`：`(pet_name, form_name)`）。 */
export type WhitelistPairs = ReadonlyArray<readonly [string, string]>;

/** ADR-390：单个承受方簇的奉献累计（协议 kind → 本局累计层数）。 */
export type ProtocolDevotionCounts = Readonly<Record<string, number>>;

/** ADR-390 + 2026-12-01：单簇奉献行（数值 + 来源标注）。
 *  `base` = 该行这些 kind 来自 base 族 `206400x0` 的队伍级绝对值（同侧多簇须取 max）；
 *  缺省/空 = 纯实例族（同侧多簇求和 = 本局总授予次数）。 */
export interface ProtocolDevotionTarget {
  devotions: ProtocolDevotionCounts;
  base: readonly string[];
}

/** 协议快照（B1-1 白名单注入 / B1-2 闸门真值缓存 / B1-4 溯源 的只读取数面）。 */
export interface ProtocolSnapshot {
  /** 我方白名单；`null` = 本会话未注入（全量匹配）。 */
  myWhitelist: WhitelistPairs | null;
  /** 敌方白名单；`null` = 本会话未注入（全量匹配）。 */
  enemyWhitelist: WhitelistPairs | null;
  /** 最近一帧协议墙钟（微秒）；`null` = 不可得。 */
  tWallUsec: number | null;
  /** 协议侧回合原始观测量（`0x131a` f2.f2 回合计数）；`null` = 尚无观测。 */
  turnHint: number | null;
  /** 批3：最近一次 starter_lineup（0x3bc/0x1316）到达时刻（ms 墙钟）；`null` = 本会话未注入。
   *  供「对局中检出新首发场景」的交叉验证（新名单晚于本局开始 = 上一局确已结束）。 */
  starterLineupAt: number | null;
  status: 'running' | 'idle' | 'degraded';
  degradedReason: string | null;
  /** ADR-390：协议奉献累计（按承受方簇；键 = target 簇字符串，值 = 层数 + base 来源标注）。
   *  空 = 本局尚未见到奉献事件；侧别由消费端按 roster/簇主证据映射。 */
  devotionsByTarget: Readonly<Record<string, ProtocolDevotionTarget>>;
}

// ── B1-4 溯源契约（D-06 混源收敛；规范 §三逐字，禁增删改） ──────────────

/** 显示值来源三态：纯视觉 / 纯协议真值 / 视觉匹配经协议真值约束。 */
export type DisplaySource = 'vision' | 'protocol' | 'vision+protocol';

/** 显示值溯源字段（随面板 / 镜像 DTO 载荷下发，供消费端标注来源）。 */
export interface TruthTrace {
  /** 本显示值是否消费了协议真值。 */
  truth_used: boolean;
  /** 显示值来源三态。 */
  display_source: DisplaySource;
}

/** 缺省溯源（规范 §三：`truth_used = false` / `display_source = 'vision'`）。 */
export const DEFAULT_TRUTH_TRACE: Readonly<TruthTrace> = {
  truth_used: false,
  display_source: 'vision',
};

/**
 * 视觉识别链溯源（B1-4）：本会话匹配链**是否注入了协议白名单**（E-20/B1-1）。
 * - 已注入 ⇒ 显示值 = 视觉匹配经协议真值约束 ⇒ `truth_used: true` / `'vision+protocol'`；
 * - 未注入（`null`）⇒ 缺省 `false` / `'vision'`（未接 B2 即恒此值，行为 = 现状）。
 *
 * **仅溯源**：本函数不参与显示值选择，优先级仍由 B1-1 白名单注入 / B1-2 闸门决定。
 * 纯协议直显（`'protocol'`）仅在 B1-2 闸门放行真值成为显示值来源时由消费侧产生。
 */
export function visionChainTruthTrace(): TruthTrace {
  // F-67① 修订：视觉链有协议白名单注入时 **display_source = 'protocol'**（协议=基线，
  // 无需自我声明）——旧 'vision+protocol' 徽标是用户看到的「视觉标签」来源之一。
  return myWhitelist !== null || enemyWhitelist !== null
    ? { truth_used: true, display_source: 'protocol' }
    : { ...DEFAULT_TRUTH_TRACE };
}

// ── 模块状态（会话级；`null` = 未注入 / 不可得） ──────────────────────

/**
 * 最近一帧 `starter_lineup` 的原始 JSON 与墙钟（L-11 防御，2026-09-21）：
 * `resetProtocolSeam` 清空时若其仍新鲜（≤15 分钟 = 本局首发窗口内），自动回填我方白名单——
 * 21:46 届「点球同秒清空抹掉 3 秒前到达的名单」故态复发时，首发识别不再裸奔全量匹配。
 */
let lastStarterLineup: { myWhitelistJson: string; tWallUsec: number } | null = null;
const STARTER_LINEUP_FRESH_MS = 15 * 60_000;

/**
 * 2026-11-14 局12：`0x1316` 开局权威阵容（协议自带游戏真名 + 形态 conf）。
 *
 * 为什么单列一份：本版本协议**没有 0x132c 名单帧**（局12 整局缺失），旧链路只能靠
 * `0x3bc` 昵称 + conf→图鉴名反查，于是「双光马」被显示成「白金独角兽」、「随机到的形态」
 * 无来源、使用率面拿不到 conf 键。`enter_lineup` 是这四件事的唯一权威来源。
 */
export interface EnterLineupPet {
  petId: number | null;
  pos: number | null;
  /** 形态级 conf（含随机位实形态）。 */
  confId: number | null;
  /** 图鉴页级 conf（= `pets.json game_base_conf_id`，使用率/图鉴查表键）。 */
  baseConfId: number | null;
  /** 游戏真名（协议下发，禁止再用图鉴名替代）。 */
  name: string;
  entered: boolean | null;
}
export interface EnterLineup {
  my: EnterLineupPet[];
  enemy: EnterLineupPet[];
}
let enterLineup: EnterLineup | null = null;
let enterLineupAt = 0;

/** 解析 `enter_lineup/v1`（结构不符整帧丢弃并留痕，不猜）。 */
function applyEnterLineupJson(raw: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    diagLog('protocol-seam', 'enter_lineup JSON 解析失败（整帧丢弃，不猜）');
    return;
  }
  const obj = parsed as { applicable?: unknown; my?: unknown; enemy?: unknown };
  if (obj?.applicable !== true) return;
  const conv = (rows: unknown): EnterLineupPet[] => {
    if (!Array.isArray(rows)) return [];
    const out: EnterLineupPet[] = [];
    for (const row of rows) {
      const r = row as Record<string, unknown>;
      const num = (v: unknown): number | null =>
        typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
      const name = typeof r?.name === 'string' ? r.name.trim() : '';
      const petId = num(r?.petId);
      if (!petId && !name) continue; // 不产半条身份
      out.push({
        petId,
        pos: typeof r?.pos === 'number' && r.pos >= 0 && r.pos <= 63 ? r.pos : null,
        confId: num(r?.confId),
        baseConfId: num(r?.baseConfId),
        name,
        entered: typeof r?.entered === 'boolean' ? r.entered : null,
      });
    }
    return out;
  };
  const my = conv(obj.my);
  const enemy = conv(obj.enemy);
  if (my.length === 0 && enemy.length === 0) return;
  enterLineup = { my, enemy };
  enterLineupAt = Date.now();
  diagLog(
    'protocol-seam',
    `0x1316 开局阵容：我 ${my.length} 只 / 敌 ${enemy.length} 只（协议真名+形态conf；无 0x132c 也成立）`,
  );
}

/** 本局开局阵容（未到 ⇒ null；消费端按无证据处理）。 */
export function getEnterLineup(): EnterLineup | null {
  return enterLineup;
}
/** 开局阵容到达时刻（ms；未到 ⇒ 0）。 */
export function getEnterLineupAt(): number {
  return enterLineupAt;
}

let myWhitelist: WhitelistPairs | null = null;
let enemyWhitelist: WhitelistPairs | null = null;
/** 2026-11-10：首发帧 opponent 资料块是否已到 / 对手 uin（缺 ⇒ 疑似 AI）。 */
let starterOpponentSeen = false;
let starterOpponentUin: string | null = null;
let tWallUsec: number | null = null;
let turnHint: number | null = null;
/** ADR-390：协议奉献累计（按承受方簇；随新局清空）。 */
let devotionsByTarget: Record<string, ProtocolDevotionTarget> = {};
let status: ProtocolSnapshot['status'] = 'idle';
let degradedReason: string | null = null;
/** F-56：最近一次新局重置墙钟（陈旧回合观测丢弃窗口的锚点）。 */
let lastGameResetAt = 0;
/** 批 10：协议阵亡观测环形缓存（最近 N 条；poller 增量消费）。 */
const recentDeaths: ProtocolPetDeath[] = [];
const RECENT_DEATHS_MAX = 32;

/**
 * 解析白名单 JSON。顶层形态不符（非数组 / JSON 语法错）⇒ 返回 `[]`（= 全量匹配的合法语义）；
 * 条目形态不符（非二元组 / 元素非 string）⇒ **逐条丢弃该条目**（保留合法项），两种情况均埋点
 * 记录——**不静默**（L1-019：降级口径须可追踪）。
 *
 * 条目按 Rust `Vec<(String, String)>` **精确二元组**判定（长度恰为 2）：多项数组属畸形，
 * 不得截断前两项充作二元组（静默近似）。
 */
function parseWhitelistJson(raw: string, side: 'my' | 'enemy'): WhitelistPairs {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    diagLog('protocol-seam', `白名单 JSON 解析失败（${side}），按不注入处理：err=${String(e)}`);
    return [];
  }
  if (!Array.isArray(parsed)) {
    diagLog('protocol-seam', `白名单 JSON 非数组（${side}），按不注入处理`);
    return [];
  }
  const pairs: Array<readonly [string, string]> = [];
  let dropped = 0;
  for (const item of parsed) {
    if (Array.isArray(item) && item.length === 2 && typeof item[0] === 'string' && typeof item[1] === 'string') {
      pairs.push([item[0], item[1]]);
    } else {
      dropped += 1;
    }
  }
  if (dropped > 0) {
    diagLog('protocol-seam', `白名单条目形态不符（${side}）已逐条丢弃 n=${dropped}/${parsed.length}`);
  }
  return pairs;
}

function whitelistSize(w: WhitelistPairs | null): number {
  return w ? w.length : 0;
}

/** 名单落日志的条目上限（防超长名单刷屏；超出以 `…(+n)` 标注）。 */
const WHITELIST_LOG_MAX = 8;

/** 名单摘要（`名/形态`，默认形态写空形态 = 只留名），仅用于日志留痕。 */
function briefPairs(pairs: WhitelistPairs | null): string {
  if (!pairs || pairs.length === 0) return '-';
  const items = pairs.slice(0, WHITELIST_LOG_MAX).map(([n, f]) => (f ? `${n}/${f}` : n));
  const more = pairs.length > WHITELIST_LOG_MAX ? `…(+${pairs.length - WHITELIST_LOG_MAX})` : '';
  return items.join(',') + more;
}

/** 白名单内容指纹（仅用于「变化才埋点」，不参与业务判定）。 */
function whitelistFingerprint(): string {
  return JSON.stringify([myWhitelist, enemyWhitelist]);
}

/**
 * 写入一帧协议真值（B2 唯一入口）。
 * - `myWhitelistJson` / `enemyWhitelistJson` 为 `null` ⇒ **本帧不注入**，维持上一局名单
 *   （直至 [`resetProtocolSeam`] 在会话边界清空）；
 * - `turnHint` 仅在携带数值时覆盖（`null` = 本帧不带回合观测，**维持最近观测**——2026-09-21
 *   起 B2 逐回合发 `turn_observation`，若 `lineup_whitelist` / `status` 帧的 null 覆盖掉观测，
 *   E-15 证据会被无回合信息的帧抹掉；E-15 消费方另以帧钟新鲜度闸门兜陈旧观测）。
 */
export function applyProtocolFeed(payload: ProtocolFeedPayload): void {
  const before = whitelistFingerprint();
  if (payload.myWhitelistJson !== null) {
    myWhitelist = parseWhitelistJson(payload.myWhitelistJson, 'my');
  }
  if (payload.enemyWhitelistJson !== null) {
    enemyWhitelist = parseWhitelistJson(payload.enemyWhitelistJson, 'enemy');
  }
  if (typeof payload.tWallUsec === 'number') tWallUsec = payload.tWallUsec;
  // 2026-11-14 局12：0x1316 开局权威阵容（本版本没有 0x132c 名单帧，这是名单/真名/形态的唯一来源）。
  if (typeof payload.enterLineupJson === 'string' && payload.enterLineupJson) {
    applyEnterLineupJson(payload.enterLineupJson);
  }
  if (typeof payload.turnHint === 'number') {
    // F-56（2026-10-09 实锤：新局 0x3bc 后 10s 内收到 turn=25 陈旧观测——上一局尾部
    // 0x131a 帧跨局到达，污染新局回合计数并触发协议补齐推旧卡、杀死首发面板）⇒ 新局
    // 窗口内大值观测直接丢弃（新局真实观测恒小值起步；与 F-48② 播种闸同口径）。
    if (payload.turnHint > 6 && Date.now() - lastGameResetAt < 10_000) {
      diagLog('protocol-seam', `陈旧回合观测丢弃：turn=${payload.turnHint}（新局 10s 窗口内 >6 不采信，F-56）`);
    } else {
      turnHint = payload.turnHint;
    }
  }
  // 批 10：pet_faint 帧的 dead_info 数组入环形缓存（形态不符逐条丢弃并留痕，L1-019）。
  if (payload.kind === 'pet_faint' && typeof payload.deathsJson === 'string' && payload.deathsJson) {
    applyDeathsJson(payload.deathsJson);
  }
  // ADR-390：奉献层数累计（整份快照；target → 侧别映射在 truth feed）。
  if (payload.kind === 'devotion_state' && typeof payload.devotionsJson === 'string' && payload.devotionsJson) {
    applyDevotionsJson(payload.devotionsJson);
  }
  // L-11 防御：starter_lineup 的原始名单留存（reset 后新鲜期内可回放）。
  if (payload.kind === 'starter_lineup' && payload.myWhitelistJson !== null && typeof payload.tWallUsec === 'number') {
    lastStarterLineup = { myWhitelistJson: payload.myWhitelistJson, tWallUsec: payload.tWallUsec };
  }
  // 2026-11-10：首发帧 opponent（0x3bc f1.f2.f92）→ 开局 AI 近似判据；结算帧 ai_desc 是硬确认。
  if (payload.kind === 'starter_lineup' && typeof payload.starterDetailJson === 'string' && payload.starterDetailJson) {
    try {
      const detail = JSON.parse(payload.starterDetailJson) as { opponent?: { uin?: string | null } | null };
      starterOpponentSeen = true;
      const uin = detail.opponent?.uin;
      starterOpponentUin = typeof uin === 'string' && uin.trim() ? uin.trim() : null;
    } catch {
      /* 形态不符：不采信（不猜） */
    }
  }
  // 2026-10-31（报障 51/52 摘要「实测=空闲」复盘）：Rust 侧 `status` 只在**迁移时**
  // 发一条（`apply_capture_status` 节流）——渲染层晚挂载/事件早于监听就永远停在
  // 初值 `idle`，于是抓到 6000+ 帧的对局在报错摘要里仍显示「实测=空闲」。
  // 数据类载荷本身即「采集在跑」的直接证据（degraded 时 Rust 停发数据类事件）
  // ⇒ 无显式 status 时补推 running（状态语义仍以显式迁移事件为准）。
  if (payload.status) {
    status = payload.status;
  } else if (payload.kind !== 'status' && status === 'idle') {
    status = 'running';
  }
  degradedReason = payload.degradedReason ?? null;
  // 状态节点埋点（非逐帧热路径：B2 侧按「0x1316 每次命中发一条（同一 run 去重）」+ 状态迁移节流）。
  if (whitelistFingerprint() !== before) {
    // V20：白名单实际变化 → 通知订阅者（浮窗重推；回调异常不影响主链路）。
    try {
      whitelistChangedCb?.();
    } catch (e) {
      diagLog('protocol-seam', `白名单变更回调异常：${String(e)}`);
    }
    // 名单内容一并落盘（2026-09-21）：识别侧要拿「协议真值」当对照才能判「视觉错在哪」——
    // 只记条数无法复盘（实机 12 槽只对 1 槽时无从比对）。条目上限 8，防超长名单刷屏。
    diagLog(
      'protocol-seam',
      `白名单更新 kind=${payload.kind} 我方=${whitelistSize(myWhitelist)}[${briefPairs(myWhitelist)}] 敌方=${whitelistSize(enemyWhitelist)}[${briefPairs(enemyWhitelist)}]（0=全量匹配）`,
    );
  }
}

/** V20：白名单变更回调（浮窗面板「协议名单后到 → 重推」用；单订阅者，poller 注册）。 */
let whitelistChangedCb: (() => void) | null = null;

/** 注册白名单变更回调（幂等覆盖；applyProtocolFeed 内白名单实际变化时触发）。 */
export function onProtocolWhitelistChanged(cb: () => void): void {
  whitelistChangedCb = cb;
}

/** 只读快照（B1-1 注入 / B1-2 闸门 / B1-4 溯源 统一取数面）。 */
export function getProtocolSnapshot(): Readonly<ProtocolSnapshot> {
  return { myWhitelist, enemyWhitelist, tWallUsec, turnHint, starterLineupAt: lastStarterLineup ? lastStarterLineup.tWallUsec / 1000 : null, status, degradedReason, devotionsByTarget };
}

/** 批 10：dead_info 数组 JSON → 环形缓存（B2 侧已内容级去重；此处只做形态校验 + 留痕）。 */
function applyDeathsJson(raw: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    diagLog('protocol-seam', `deaths JSON 解析失败（pet_faint），本帧丢弃：err=${String(e)}`);
    return;
  }
  if (!Array.isArray(parsed)) {
    diagLog('protocol-seam', 'deaths JSON 非数组（pet_faint），本帧丢弃');
    return;
  }
  const atMs = Date.now();
  let accepted = 0;
  for (const item of parsed) {
    const rec = item as Record<string, unknown>;
    if (
      item && typeof item === 'object' &&
      typeof rec.enemyId === 'number' &&
      typeof rec.myId === 'number' &&
      typeof rec.deadType === 'number'
    ) {
      recentDeaths.push({
        enemyId: rec.enemyId as number,
        myId: rec.myId as number,
        ownerId: typeof rec.ownerId === 'number' ? (rec.ownerId as number) : null,
        deadType: rec.deadType as number,
        atMs,
      });
      accepted += 1;
    }
  }
  if (recentDeaths.length > RECENT_DEATHS_MAX) {
    recentDeaths.splice(0, recentDeaths.length - RECENT_DEATHS_MAX);
  }
  diagLog(
    'protocol-seam',
    `协议阵亡观测 +${accepted}（缓存 ${recentDeaths.length}）：${parsed
      .map((d) => (typeof d === 'object' && d ? `敌${(d as Record<string, unknown>).enemyId}/我${(d as Record<string, unknown>).myId}` : '?'))
      .join(' / ')}`,
  );
}

/**
 * ADR-390：`devotion_state` 载荷 → 按承受方簇的累计层数。
 *
 * 载荷是**整份累计快照**（协议累计单调）⇒ 每次整份替换；形态不符/非正数丢弃（L1-019）。
 * target 保持协议簇 id 原值——侧别不在接缝判定（由 truth feed 的 roster/簇主证据映射）。
 */
function applyDevotionsJson(raw: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    diagLog('protocol-seam', `devotions JSON 解析失败（devotion_state），本帧丢弃：err=${String(e)}`);
    return;
  }
  const targets = (parsed as { targets?: unknown })?.targets;
  if (!Array.isArray(targets)) {
    diagLog('protocol-seam', 'devotions JSON targets 非数组（devotion_state），本帧丢弃');
    return;
  }
  const next: Record<string, ProtocolDevotionTarget> = {};
  let rows = 0;
  let baseRows = 0;
  for (const item of targets) {
    const rec = item as { target?: unknown; devotions?: unknown; base?: unknown };
    const target = Number(rec?.target);
    if (!Number.isFinite(target) || target <= 0) continue;
    const src = rec?.devotions;
    if (!src || typeof src !== 'object') continue;
    const kinds: Record<string, number> = {};
    for (const [kind, v] of Object.entries(src as Record<string, unknown>)) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) kinds[kind] = n;
    }
    if (Object.keys(kinds).length === 0) continue;
    // 2026-12-01：来源标注（base 族 = 队伍级绝对值；消费端必须取 max 而不是相加）。
    const base = Array.isArray(rec.base)
      ? rec.base.filter((k): k is string => typeof k === 'string' && k.length > 0 && k in kinds)
      : [];
    if (base.length > 0) baseRows += 1;
    next[String(target)] = { devotions: kinds, base };
    rows += 1;
  }
  devotionsByTarget = next;
  diagLog(
    'protocol-seam',
    `协议奉献累计更新：${rows} 个承受方簇${baseRows > 0 ? `（其中 ${baseRows} 簇带 base 族真值，同侧须取 max）` : ''}`,
  );
}

/**
 * 批 10：协议阵亡观测增量读面（poller 消费）：返回 `atMs > sinceMs` 的条目。
 * 消费方自持游标（last atMs）；会话边界 [`resetProtocolSeam`] 清空缓存 ⇒ 游标一并归零。
 */
export function getProtocolDeathsSince(sinceMs: number): ProtocolPetDeath[] {
  return recentDeaths.filter((d) => d.atMs > sinceMs);
}

/** 匹配链入参便捷读取（结构同 `recognitionPreview.RecognitionWhitelist`；`null`/空 = 全量匹配）。 */
export function getRecognitionWhitelist(): { my: WhitelistPairs | null; enemy: WhitelistPairs | null } {
  return { my: myWhitelist, enemy: enemyWhitelist };
}

/** 2026-11-10：开局 AI 近似判据——首发帧已到且 `opponent.uin` 缺席 ⇒ 疑似 AI；结算帧 `ai_desc` 是硬确认。 */
export function getEnemyApproxAi(): { seen: boolean; approxAi: boolean } {
  return { seen: starterOpponentSeen, approxAi: starterOpponentSeen && !starterOpponentUin };
}

/** 会话边界清空（`startAssistantAutoLoopNow` / `stopAssistantAutoLoop` 调用；禁跨局缓存）。 */
export function resetProtocolSeam(opts?: { dropStarterLineup?: boolean }): void {
  const had = myWhitelist !== null || enemyWhitelist !== null;
  myWhitelist = null;
  enemyWhitelist = null;
  starterOpponentSeen = false;
  starterOpponentUin = null;
  tWallUsec = null;
  turnHint = null;
  devotionsByTarget = {};
  status = 'idle';
  degradedReason = null;
  lastGameResetAt = Date.now(); // F-56：陈旧回合观测丢弃窗口起锚
  recentDeaths.length = 0; // 批 10：阵亡观测不跨局
  // 2026-11-14：开局阵容同样不跨局（上一局的真名/形态conf 复用到新局 = 名单串档）。
  enterLineup = null;
  enterLineupAt = 0;
  // V47 新对局（dropStarterLineup=true）：**连同 starter_lineup 缓存一并丢弃**且不走回放
  // ——用户显式宣告游戏边界，上一局名单不得复活（第八局实机：新对局+点球后快速通道把
  // 上一局名单当新名单推上面板）。
  if (opts?.dropStarterLineup) {
    lastStarterLineup = null;
    diagLog('protocol-seam', '新对局重置：starter_lineup 缓存已丢弃（不回放）');
    if (had) diagLog('protocol-seam', '新对局边界清空：协议白名单/真值已复位');
    return;
  }
  // L-11 防御：本局 starter_lineup 仍在首发窗口内 ⇒ 清空后立即回填我方名单
  //（点球/重启等任何清空路径都无法再抹掉 3 秒前刚到达的首发真值）。
  if (
    lastStarterLineup &&
    Date.now() - lastStarterLineup.tWallUsec / 1000 <= STARTER_LINEUP_FRESH_MS
  ) {
    myWhitelist = parseWhitelistJson(lastStarterLineup.myWhitelistJson, 'my');
    tWallUsec = lastStarterLineup.tWallUsec;
    diagLog('protocol-seam', '清空后回放本局 starter_lineup（L-11 防御：新鲜期内首发真值不被清空路径抹除）');
  }
  if (had) diagLog('protocol-seam', '会话边界清空：协议白名单/真值已复位（禁跨局缓存）');
}
