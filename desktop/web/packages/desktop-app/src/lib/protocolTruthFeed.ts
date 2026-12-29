/**
 * 协议真值馈送（浮窗消费面）· V42（2026-09-23）。
 *
 * 为什么存在：协议解析链（0x130b/1316/131a/1324/132c/0102）已在 Rust 侧落地并经用户
 * 金标准逐条验证（技能使用/换人/阵亡/共鸣魔法/六维），但**浮窗仍走旧路径**（视觉识别 +
 * 图鉴猜测）⇒ 用户实机观感「和最初版本一模一样」。本模块把协议真值接到浮窗消费面。
 *
 * V42 修正（2026-09-23 实机反馈「首发浮窗/战斗浮窗还是旧的垃圾东西」）：
 * 1. **侧别判定加固**：myPlayerId 未判定时**不再退化为「第一个池 = 敌方」**（旧实现会把
 *    我方池误当敌方，制造假真值）；改为「白名单我方 ∩ roster 玩家分组」主判 + 「白名单
 *    敌方 ∩ roster（取反）」副判，两条都无证据时保持 null（消费端走旧路径，不猜）。
 * 2. **名单按簇排序**：0x132c roster 逐只带簇 id（我方/敌方两簇段每局随机，DBT-PROTO-011），
 *    槽序 = 同侧簇升序 ⇒ 6 槽名可直接对位首发/存活面板。
 * 3. **技能元数据**：0x131a 技能池给的是图鉴同空间 id（7 位，如 7050210=天洪），据此带出
 *    type/cost/power ⇒ 浮窗技能区不再是「零值空壳」（旧实现只回填名字，属性/威力全 0）。
 * 4. **任意窗口可自启**（`ensureProtocolTruthFeed`）：协议态是本模块的**进程内**模块态，
 *    overlay 是独立 webview ⇒ 主窗启动不等于浮窗有值（旧实现浮窗读恒空，V40 接了个寂寞）。
 * 5. **ADR-080 手动身份锚点（2026-10-03）**：记录窗可输入我方玩家 ID（Rust 持久化
 *    `assistant_own_identity.json`），判定链最高优先——roster 分组直接判等命中即定，
 *    行动回放兜底同理；未命中显式告警一次后回退启发式（L1-019 不猜）。
 *
 * 数据获取走 **invoke 命令**（记录窗先例：跨窗事件在独立 webview 不可靠，状态查询一律
 * 走命令）；轮询 3s；单例状态 + 订阅者通知（mirror 推浮窗）。
 *
 * ✅ 符合 L1-012（跨窗走 Tauri 命令契约）、L1-016（协议真值单源，消费端不自造）、
 *    L1-019（无证据不猜：侧别未知即返回 null）。
 */
import { invoke } from '@tauri-apps/api/core';
// 2026-12-02：簇→（侧别,槽位）纯解码口（实测伤害对位曾硬编码 1..6=my，见模块注释）。
import { decodeClusterSlotWithBase, normalizeClusterBase } from './clusterSlotDecode';
// 2026-12-23：技能栏特性格 id 归一化（8 位 ×100 形态 → 6 位特性 id；纯函数）。
import { normalizeTraitBarId } from './traitBarId';
// ADR-364：creature 列表按槽取块（cluster 段地板自证；纯函数供血脉与回填共用）。
import { creatureSlotLookup } from './protocolBloodline';
// ADR-454 D4/D6：技能面快照唯一选择口（(side, cluster)；禁止按名匹配）。
import { selectConfirmedSkillFace } from './skillFaceSelect';
// ADR-473 链路 A：技能栏归属纯函数（簇侧内判定；簇只和簇比、实体只和实体比）。
import { findClusterOfEntity, judgeSkillBarOwner } from './skillBarOwner';
// ADR-454 后续：状态 tick 家族（中毒/灼烧/冻结）→ 伤害行来源标签。
import { statusFamilyName } from './statusDamage';
// 技能类别表（脱离/迅捷）——由 tools/gen_skill_classes.py 从种子库生成，禁止手改。
import { isDetachSkillId } from './skillClasses.generated';
// 2026-12-25 阵亡等换人 keepalive 标志推导（纯函数单点，轻依赖模块便于单测）。
import { computeFaintSwitchAwaitSide } from './protocolPendingGate';
// 2026-11-10：状态栏/回合动态效果显示策略（零依赖叶模块；单测锚点，防规则放宽后回归）。
import { isDisplayableStatus, TRAIT_EFFECT_ALLOWLIST } from './statusDisplayPolicy';
import { alignedNameIsTrusted, backfillRankOf, type BannerNameTier } from './bannerBackfillGate';
export { isInternalEffectName } from './statusDisplayPolicy';
// 2026-11-10：变形技槽位折叠（借用/复写/取念——随机技替换变形槽，不累积；用户报障）。
// 2026-11-21（ADR-377 G27-2）：morphSlotOf / castMatchesCarried —— 变形槽来源标注 +
// 应对变体不误标「借用变形」。
import {
  collapseMorphSkillList,
  replaceMorphSlotInCarried,
  morphSlotOf,
  castMatchesCarried,
  MORPH_SKILL_IDS,
} from './morphSkillSlots';
// ADR-221 D2：显示层模式三态机（零依赖叶子；证据钩子 + 身份闸消费点在本模块）。
import {
  getViewMode,
  hasParticipationPositiveEvidence,
  noteEpochForViewMode,
  noteEvidence0x130b,
  noteRoundClosed,
  resetViewModeForNewBattle,
} from './assistantViewMode';
import {
  resetIdentityProbeForNewBattle,
  registerBadgeIdentityApplier,
} from './assistantIdentityProbe';
// 2026-11-12 局4：归属 P0（playerId 判侧）单一实现（纯函数，单测 side_by_player_id.test.ts）。
import { sideByPlayerId } from './sideByPlayerId';
// ADR-433 D3：连击后续段判据（纯函数，零依赖；单测 combo_followup.test.ts）。
import { isComboFollowup } from './comboFollowup';
// ADR-393：身份仲裁纯函数（唯一簇主 / 死讯反证；零依赖，单测见 tests/identity_arbiter.test.ts）。
import { deathIdentityVerdict, soleOwnerIdentity } from './identityArbiter';
import { loadSkillCatalog } from '@web/data/skillCatalog';
import { buildSkillRuntimePayloadForSide } from './protocolSkillRuntime';
import { loadPetCatalog } from '@web/data/petCatalog';
// 2026-11-14：游戏自身技能战斗表合并（图鉴缺行 → 补全/校正；修「技能面少技 + 无预估」）
import { mergeGameSkillConf, type SkillCombatMeta } from './skillCombatTable';
// ADR-358：本地面板缺口叶模块（审计/视觉/轮询共用，零依赖防环）
import { getLocalPanelGaps, setLocalPanelGap, setPanelGapChangeListener } from './panelGaps';
// ADR-358：面板自审计（只诊断，零权级）——动作语义/换人因果/数值自洽/引擎对齐
import { clearAuditFinding, noteAuditFinding, resetPanelSelfAudit } from './panelSelfAudit';
// ADR-485：修复自验黑匣子（首领化协议观测挂起项 + 新局复位）
import { queueFixPending, resetFixVerification } from './fixVerification';
// ADR-358：技能描述语义 token 解析 + 伤害↔HP 自洽期望（纯函数，可单测）
import { auditSyncRows, isCounterGated, parseForcedSwitchDirection, type ForcedSwitchDirection } from './skillSemantics';
// 2026-12-24：协议脱离技能（风隐等）⇒ 我方强制换人窗口（施放帧即开，不等换人行）。
// 2026-12-25：窗口 keepalive（协议态判活：出战名翻转/过期才关，回合收束不误关）。
import { detachWindowFromCast, isDetachWindowStale, isDetachWindowStillAwaiting, type ProtocolDetachWindow } from './protocolDetachWindow';
// ADR-359：施放↔行闭合等式分类（纯函数）
import { auditActionShapes, classifyPerformParity } from './auditCompare';
// ADR-359：逐回合六域语料（纯构建 + 本模块负责落日志；提取见 tools/verify/round_facts_from_log.py）
import { buildRoundFacts, buildSettleFacts, type RoundFactsFaceSlot, type SettleFactsInput } from './roundFacts';
// ADR-361：首发名单按槽位归一（大师以下敌白名单只有 1 名时按 enter petId 归槽）
import { mergeSeamNamesBySlot, starterNamesBySlot } from './starterSlots';
// ADR-293：随机位哨兵单点（`formConfId === 20000000`；禁止本模块再写字面量）。
import { isRandomFormConf } from '@web/core/randomSlot';
// ADR-364：号位槽表纯函数（f25 槽值 → 排序/最新 roll 折叠；skillSlotComposition 零依赖可单测）
import { pickLatestSlotPerSkill } from './skillSlotComposition';
// ADR-379：敌方面观测锚定判定（观测选源 + 合并/拒收，零依赖纯函数可单测）
import { anchorEnemyFace, selectObservedIds } from './enemyFaceAnchor';
// ADR-212：技能/特性 id→名权威表（覆盖层 = ADR-207 热更缓存；回退打包副本）
import { seedDataSource } from '@web/data/seedDataSource';
// 2026-10-19：毒层反推探针走**注册注入器**（不在本模块静态 import battleCore——
// protocolTruthFeed ⇄ battleCore 的静态值导入会形成循环依赖，主窗口模块初始化期
// 触发 `Cannot access 'Lt' before initialization` 白屏；注入方 = assistantBattleMirror）。
// ADR-104 命名链 v2（2026-10-13）：游戏配置 buff 表查名（refimpl 对表批落地；生成物勿手改）。
import { BUFF_BASE_NAMES, EFFECT_NAMES, STAT_STAGE_MAP } from './effectNames.generated';
import { diagLog } from './assistantCapture';
// 批 1（ADR-353）：实时决策采样 tick（模块自身零回依赖，见 decisionSampler.ts 头注）。
import { decisionSamplerTick } from './decisionSampler';
// ADR-199：自动诊断汇总（归一化事实 → spool → /diagnostics/reports）。
import { reportDiagnostic } from './assistantDiagnostics';
import { getProtocolSnapshot, getRecognitionWhitelist, getEnterLineup } from './assistantProtocolSeam';
import { aggregateDevotionsBySide, resolveDevotionTargetSide } from './devotionAggregate';
// ADR-099：横幅闭集对齐候选收集（纯函数叶子）
import { collectBannerSkillCandidates, fuzzyMatchBest } from './bannerFuzzyAlign';
// ADR-210：横幅施放证据留存（未匹配在册名也记——未收录 id 的唯一名字来源；纯模块可 smoke）
import {
  getBannerEvidence,
  getUnmatchedBannerEvidence,
  noteBannerEvidence,
  resetBannerEvidence,
  type BannerCastEvidence,
} from './bannerEvidence';
// CORR-RECOG-021：自动挖掘（横幅×施放共现投票 + 施放环；写侧闸在 Rust skill_alias_observe）
import { voteSkillName } from './aliasAutoMiner';
// ADR-094：回合状态机决策类型（**仅类型导入**——运行时经 mirror 注册的桥回调消费，
// 防 V53「门面漏转发」复发；语义实现单点 = core/protocol-wire round_assembly）。
import type { RoundAssemblyDecision } from '@web/wasm/battleCore';

/**
 * 2026-10-19：毒层反推探针注入器（避免静态 import battleCore 形成循环依赖 ⇒ 主窗白屏）。
 * 注入方 = `assistantBattleMirror`（已 import battleCore 的 wasm 属主模块）。
 */
type PoisonProbeFn = (side: 'my' | 'enemy', damage: number) => string | null;
let poisonProbeFn: PoisonProbeFn | null = null;
export function registerPoisonProbe(fn: PoisonProbeFn | null): void {
  poisonProbeFn = fn;
}

/** 协议技能（0x131a 技能池 id + 图鉴元数据；图鉴未命中时元数据为零值，名字仍可辨识）。 */
export interface ProtocolSkill {
  /** 图鉴同空间技能 id（7 位）。 */
  id: number;
  name: string;
  /** 属性英文枚举（图鉴同源；空 = 图鉴未命中）。 */
  type: string;
  power: number;
  energyCost: number;
}

/** 单侧协议真值（浮窗消费面）。 */
export interface ProtocolSideTruth {
  /** 出战精灵簇 id（f44.f7.f1；0 = 未知）。 */
  activeCluster: number;
  /** 出战精灵名（簇 → 0x132c 名单 → 图鉴 confId 映射；空 = 未知）。 */
  activeName: string;
  /**
   * ★ 2026-12-01（ADR-441 / C2）：**协议级**出战观察时间戳（ms；0 = 无）。
   * 只由 `noteActivePet` 的协议路径写入——视觉补写/身份纠正不写（L1-020 零权级）。
   * 显示层据此与 Rust 真相快照比新鲜度（`activeTruthMerge.ts`），消换人 3–7s 滞后。
   */
  activeObservedAt?: number;
  /** ADR-444 D1.3：槽基（恒 0；消费端禁止猜）。 */
  activeSlotBase?: 0;
  /** ADR-444 D1.3：Rust 仲裁来源（on_field/switch/cast/vision_skill_bar/none）。 */
  activeSource?: string;
  /** ADR-444 D1.4：未确认原因（identity_conflict/slot_unassigned/...；null = 已确认）。 */
  activeReason?: string | null;
  /** 出战精灵的真实技能名（协议技能池；空 = 未就绪）。 */
  skillNames: string[];
  /** 出战精灵的真实技能（含图鉴元数据；消费端优先用这个）。 */
  skills: ProtocolSkill[];
  /** 该侧玩家 id。 */
  playerId: number;
  /** 该侧 6 只名单（0x132c；按簇升序 = 槽序；空 = 未取）。 */
  rosterNames: string[];
  /** F-85 晚批 #2：`rosterNames` 逐槽来源是否 **0x3bc 昵称兜底**（true = 该槽 0x132c 物种名
   *  缺席，名字是玩家昵称/视觉名——名称链据此让位给 creature 形态级）。 */
  rosterFromStarter?: boolean[];
  /**
   * 该侧 6 只**形态名**（0x132c confId → 图鉴 form；与 `rosterNames` 同序同长，空串 = 该形态无名
   * 〔默认形态 / 首领化——首领化的形态名由 petName 自身区分，如「圣水守护」〕）。
   * 形态可解析的根据：`game_base_conf_id` 是 **form 级** id（448 个形态各有唯一 confId）。
   */
  rosterForms: string[];
  /** 出战精灵在该侧名单中的槽位（0 起；-1 = 未知）。 */
  activeSlot: number;
  /** 出战精灵形态名（同 rosterForms 口径；空 = 无名/未知）。 */
  activeForm: string;
  /**
   * 精灵名 → 形态名（0x132c confId 反查；空串形态不入表）。
   * 名与形态可能来自**不同源**（名单走 0x3bc 槽序、形态只有 0x132c 有），故**按名对齐**，
   * 消费端不要按下标取 `rosterForms`（跨源下标体系不同，按下标取会串档）。
   */
  formByName: Record<string, string>;
  /**
   * 精灵名 → 血量真值（0x132c `hp`/`hpMax`；**显示真值，不参与引擎计算**——
   * 用户口径 2026-09-23：「剩余血量也可以取视觉的值，但不能够作为真值计算」，
   * 协议这条比视觉更硬：这是服务端快照值）。
   */
  hpByName: Record<string, { hp: number; hpMax: number }>;
  /**
   * 精灵名 → 当前有效等级（0x131a creature `state.f91`；ADR-338 真值，局17 前**只喂
   * 引擎不喂面板** ⇒ BattleHud「等级常显」整场零 Lv——ADR-350 C 把它带上消费面：
   * 镜像 `buildSide` 在 pet.battleLevel/level 缺席时按名回落此表）。
   */
  levelByName: Record<string, number>;
}

/** 本回合实际施放的技能（0x1324 et=1 表演流真值；顺序 = 事件序）。 */
export interface ProtocolCast {
  /** 技能名（图鉴映射；未命中回落 `技能{id}`）。 */
  skill: string;
}

/**
 * 一条**结构化对局动作**（V42c：用户口径「各个回合的双方行动」）。
 *
 * 行文格式（用户 2026-09-23 明确指定）：我方X 使用了【技能】/ 我方X 换上了 Y /
 * 我方X 阵亡 / 我方X 使用了进化之力。排序 = 共鸣魔法 → 换人 → 技能 → 阵亡
 * （用户口径：「共鸣魔法不受技能交换限制，游戏中是先放共鸣魔法动画，然后才是换人或者技能操作」）。
 */
export interface ProtocolActionLine {
  side: 'my' | 'enemy' | 'unknown';
  kind: 'magic' | 'switch' | 'trait' | 'skill' | 'faint' | 'buff';
  /** 已成文的整行（含侧别前缀）。 */
  text: string;
  /** F-52：技能 id（行动修正的锚——名修正按 id 沉淀对表语料+未来自愈）。 */
  skillId?: number | null;
  /** F-52：归属精灵名（修正时重建行文用）。 */
  pet?: string;
  /** ADR-102：伤害行标记——行文非「使用了【】」格式，correctRoundAction 重建须跳过。 */
  damageLine?: boolean;
  /** ADR-104：伤害行结构化值（修正/渲染消费，免正则反解）。 */
  damage?: number | null;
  /** ADR-104：伤害行剩余血量（null = 协议未带）。 */
  hpAfter?: number | null;
  /**
   * ADR-456：状态伤害来源（中毒/灼烧/冻结/诅咒）。et=3 家族解析后写这里，
   * 渲染器直接出 chip——禁止再从 `text` 括号反解（旧实现括号被重建行文吞掉）。
   */
  statusKind?: string | null;
  /**
   * ADR-351 B6（Batch C，2026-11-17）：击杀溢出量（正数 = 打超出剩余 HP 的部分；
   * 协议同步块 `overflow` 取反）。结构化留存供快照装配判定「该行带溢出后缀」——
   * rounds 行契约暂无 overflow 字段（ADR-351 分歧登记表「待扩」），携带溢出的
   * 行在快照侧走文本透传，后缀不静默丢。
   */
  overflow?: number;
  /** ADR-104：buff 行效果 id（名修正 → effectNameOverrides 沉淀）。 */
  effectId?: number | null;
  /**
   * ★ ADR-356（2026-11-18 局20）：换人行**换入目标名**（结构化）——引擎收束取义用。
   * 旧实现靠正则从行文反解 `A → B（换人）`；et=37 补位行文曾是「…供给了【X】」⇒ 反解
   * 失败 ⇒ switchToName=null ⇒ 引擎 pending=switch 空转、回合永久卡在 turn3。
   */
  switchToName?: string | null;
  /** ADR-112 防线1：行稳定键（pushAction 去重键随行冻结——观测台账撤回锚点，
   *  排序/修正/补录不改）。 */
  rowKey?: string;
  /** F-85 晚批 #1：推入时刻（ms）——et=13 强制换人回溯的"新鲜度"判据（技能退场与换人帧
   *  同批到达；主动换人相隔完整选招期）。显示/归属启发式专用，不入任何真值口径。 */
  t?: number;
  /** ADR-112 防线2：归属证据等级（CORR-RECOG-025 金字塔归属投影）——
   *  slot=协议槽位直解(P1) / manual=人工修正(P4) / pool|catalog|infer=推断补缺(P3) /
   *  none=挂起不猜。随行冻结，消费端只读。 */
  /** 2026-10-18：**回合末特性行**（协议 effect 2017153 族「每回合偷取一层印记」等）——
   *  行序归回合尾/上一回合尾（不再因协议晚到被排到下一回合开头 = 用户「特性被放到回合前」）。 */
  endOfTurn?: boolean;
  attrSource?: AttributionSource;
  /** ADR-112 防线2：人工与协议归属分歧标记（P4 未静默翻转 P1——侧别按协议、
   *  分歧显性化留痕对表，CORR-RECOG-025「禁止静默翻转」）。 */
  attrConflict?: boolean;
  /** ADR-112 防线5：不变量违规标记（I1 阵亡后行动 / I2 阵亡后受伤 / I4 血量异常回升）。
   * 有值 = 存疑行（只留痕不自动纠正——纠正是修正交互的职责）。 */
  suspect?: string;
  /** ADR-210：未收录技能行的**横幅证据快照**（推入时刻冻结；用户数秒后才点开改名时
   *  横幅早已被下一帧覆盖 ⇒ 证据必须随行存）。只在 id 未收录且近窗证据未匹配在册名时
   *  出现——已匹配在册名的文本走 F-43① 显示仲裁，不需要候选语义。 */
  bannerEvidence?: BannerCastEvidence;
  /** ADR-276 D2：该行已被**视觉晚到回填**改写过（每行只回填一次，防后续噪声覆盖人工修正）。 */
  visionRecovered?: boolean;
}

/** 归属证据等级（ADR-112 防线2 · CORR-RECOG-025 金字塔的归属投影）。 */
export type AttributionSource = 'slot' | 'player' | 'manual' | 'pool' | 'catalog' | 'infer' | 'none';

/** 全量协议真值（双方 + 动作/魔法/出招提示）。 */
export interface ProtocolTruth {
  my: ProtocolSideTruth | null;
  enemy: ProtocolSideTruth | null;
  /** 最近一次宣告动作（0x1322：技能名或特殊动作名；null = 无）。 */
  lastAction: string | null;
  /** 最近一次共鸣魔法使用描述（null = 无）。 */
  lastMagic: string | null;
  /**
   * 本回合**实际施放**的技能序列（0x1324 et=1，按事件序；回合切换时清空）。
   * 这是「本回合双方出了什么招」的真值来源——横幅 OCR 漏采时的诚实替代（非近似）。
   */
  casts: ProtocolCast[];
  /**
   * **已完成回合数**（用户口径：进游戏 = 回合 0；双方各行动一次 → 回合 1）。
   * 由协议动作自身推导（双方都「行动过」才 +1），不用引擎回合号（引擎占位推进会虚高）。
   */
  roundNo: number;
  /** 上一个**已完成回合**的双方动作（供浮窗「上回合操作」区直显；空 = 尚无完成回合）。 */
  roundActions: ProtocolActionLine[];
  /**
   * V42g：本回合**归属不明**的技能（浮窗据此弹「这是谁用的？」由用户点选；选后自愈）。
   * 空 = 无待办（正常态）。
   */
  pendingUnattributed: Array<{ skillId: number; name: string }>;
  /**
   * ADR-097 P4 · 自动先手观测：刚收束回合满足「双方各一次 priority=0 技能、无魔法/
   * 换人/特性/额外行动段」时产出（桶内到达序即事件序 ⇒ 首条技能行侧别 = 首动方，
   * 闭区间语义：敌先手 ⇒ 敌速 ≥ 我速）。null = 本回合不满足门控（不猜）。
   * 消费方 = 镜像层推入信念链；敌方速度加成等隐变量按 D5 单口径近似（ADR §五）。
   */
  speedObservation: { roundNo: number; enemyFirst: boolean } | null;
  /**
   * 用户口径 2026-10-13（v2 覆盖 ADR-104 印记清单）：双方**能力等级状态栏**——
   * 显示「物攻10」这类**属性等级数值**（= 10 层，力量增效 10 层=物攻+100%），
   * 换人/阵亡清零（引擎规则一致）。印记类 buff（毒丝/星陨印记等）不上屏（留痕）。
   */
  statStages: { my: ProtocolStatStage[]; enemy: ProtocolStatStage[] };
  /** 状态栏 v2（2026-10-14 用户口径：增益/减益/特性/印记/效果全族，对战同款呈现）。 */
  statusBoard: { my: ProtocolStatusEntry[]; enemy: ProtocolStatusEntry[] };
}

/** 用户口径 2026-10-13：状态栏单条 = 某宠某属性的净等级（同属性家族变体合并）。 */
export interface ProtocolStatStage {
  pet: string;
  /** 物攻|魔攻|物防|魔防|速度|命中|闪避|暴击（STAT_STAGE_MAP 官方名）。 */
  stat: string;
  /** 净层数（+10 = 提升 10 层；-3 = 降低 3 层；Σ提升−Σ降低）。 */
  value: number;
}

/**
 * 状态栏条目（2026-10-14 用户口径升级：「能力等级栏」→**双方状态栏**，对战同款呈现
 * 增益/减益/特性/印记/效果——能接尽接）。四族：
 * - `buff`/`debuff`：能力等级族净层数（STAT_STAGE_MAP，增益/减益按净层符号分）；
 * - `effect`：印记/效果族（et=2 观测的非能力等级 buff——吸血等触发式增益落此族；
 *   `stacks` = f16 层数真值，无 = 不猜）；
 * - `trait`：特性（图鉴静态元数据，按名字/形态联立；展示级）。
 */
export interface ProtocolStatusEntry {
  pet: string;
  kind: 'buff' | 'debuff' | 'effect' | 'trait';
  /** 官方效果帧文件名（ADR-199 图集按 buffId 命中；缺省 = 无官方图标走文字兜底）。 */
  icon?: string;
  /** 展示名（能力等级=属性名；效果族=效果名；特性=特性名）。 */
  label: string;
  /** 层数（能力等级=净层数绝对值；效果族=f16 层数；特性无）。 */
  stacks?: number;
}

let truth: ProtocolTruth = {
  my: null, enemy: null, lastAction: null, lastMagic: null, casts: [],
  roundNo: 0, roundActions: [], pendingUnattributed: [], speedObservation: null,
  statStages: { my: [], enemy: [] },
  statusBoard: { my: [], enemy: [] },
};

/**
 * V42g：**人工归属**一条技能（浮窗点选回调）——写入自愈缓存并即时把该技能补进本回合动作行。
 * side/pet 由用户决定（`unknown` 不允许：点选就是给答案）。返回是否生效。
 */
export function setManualAttribution(
  skillId: number,
  side: 'my' | 'enemy',
  petName: string,
): boolean {
  if (!(skillId > 0)) return false;
  const name = skillById.get(skillId)?.name ?? `技能${skillId}`;
  // ADR-582 §5 残留①（2026-12-28）：手动归属也可能落在**挂起的特性 id** 上（ownerOfSkill
  // 兜底不排特性段 ⇒ pendingUnattributed 会收特性候选）——man: 行与 et=1 链同口径：
  // 特性行走 trait 桶、文案「触发特性」、不计行动（counts=false）。
  const isTrait = isTraitId(skillId);
  manualAttribution.set(skillId, { side, pet: petName });
  persistAttributionCorrection(skillId, side, petName); // F-76a 落盘（跨重启存活）
  pendingUnattributed = pendingUnattributed.filter((p) => p.skillId !== skillId);
  const text = `${sidePrefix(side)}${petName ? `${petName} ` : ' '}${isTrait ? '触发特性' : '使用了'}【${name}】`;
  const ok = pushAction(`man:${skillId}:${side}:${petName}`, isTrait ? 'trait' : 'skill', side, text, !isTrait, { skillId, pet: petName });
  truth = { ...truth, pendingUnattributed: [...pendingUnattributed] };
  diagLog('proto-truth', `人工归属：${text}（写入自愈缓存，同技能后续自动套用）`);
  if (ok) notify();
  return ok;
}

// ── V42c：回合动作累积（结构化行；见 ProtocolActionLine 口径） ──────────────
/** 本回合累积的四类行（分桶以便按「魔法→换人→技能→阵亡」排序）。 */
const roundBuckets: Record<'magic' | 'switch' | 'trait' | 'skill' | 'faint' | 'buff', ProtocolActionLine[]> = {
  magic: [], switch: [], trait: [], skill: [], faint: [], buff: [],
};
// ── V60b（F-28 换人行二修）──────────────────────────────────────────────────
// V60 首版「0x1322 宣告 × 施放侧宠变化」交叉实机未触发（宣告是**单值覆盖缓存**，
// 3s 轮询极易错过/被技能宣告覆盖；且换人后首发动作常为未收录技 → 归属 unknown
// 交叉链断）。二修改**纯观察驱动**：ownerOfSkill（池归属，特性行同源已验证）解析出
// (side, pet) 与该侧**上一次已归属施放宠**不同 ⇒ 出「我方 旧→新（换人）」。
// 旧宠名 = 上次施放宠（用户预期格式「由xx→xx」）；首次施放（无 prev）不出（开局
// 首发不算换人）。0x1322 宣告降级为辅助日志不再参与判定。
const lastCastPetBySide: { my?: string; enemy?: string } = {};
/** 2026-11-14：开局阵容出战位异常（多只）留痕去重。 */
let lastEnterActiveLogged = '';

/**
 * 2026-10-18：**回合末触发特性** id 集合（协议 effect 族；目前收录
 * 2017153「每回合偷取一层印记」= 食尘短绒「特殊清洁场景」的协议映射 id，
 * 200256 为图鉴 trait id 兜底）。新发现回合末特性在此补行（宁缺勿错——
 * 未收录走默认时序，不收改语义）。
 */
const END_OF_TURN_TRAIT_IDS = new Set<number>([2017153, 20171530, 200256]);
// 换人行回摆抑制账本（2026-10-13 二次实机实锤：观察驱动换人行每回合 A↔B 正反来回
// 伪造——视觉/协议出战名来源打架 + 入场特性触发改写「施放者」⇒ 一次跳变一条假换人行
// （实机加油蟹↔翠顶夫人、荆棘电环↔电球咩咩无限对摆）。判据：A→B 产行后同侧 B→A 在
// 抑制窗内 = 回摆（来源抖动特征），只更新施放账本不产行；真实换上又换下有 et=13 协议
// 事件独立产出，不走本观察兜底。键=方向化 sw 串，值=产行时刻 ms。
const recentSwitchAt = new Map<string, number>();
/** 回摆抑制窗（ms）：真实 A→B→A 战术换人间隔通常远超此窗（多回合）；窗内回摆
 *  按来源抖动吞掉。90s 覆盖约 3~6 回合节奏。 */
const SWITCH_REVERSE_SUPPRESS_MS = 90_000;
/** 已落痕的协议动作去重键（防同一动作跨帧重复入列）。 */
const actionSeen = new Set<string>();
/**
 * V42g（用户口径 2026-09-23「技能归属不到是否有解法…当对局有技能缺失直接呈现技能池给用户选择，
 * 用户选完再走下一步」）：**人工归属**。用户点选后写入本表 ⇒ 同 skillId 后续自动套用（自愈），
 * 并进入 `attribution_votes` 日志轨（协议/池/人工 多源对账，冲突可回溯）。
 */
const manualAttribution = new Map<number, { side: 'my' | 'enemy'; pet: string }>();
/** 本回合归属不明、等待用户点选的技能（skillId → 名）。 */
let pendingUnattributed: Array<{ skillId: number; name: string }> = [];
/** 技能归属自愈命中次数（对账用）。 */
let attributionSelfHealHits = 0;
/** 协议阵亡名单（键 = `侧|精灵名`，2026-10-14 侧别隔离——镜像局同名互染曾致双亡
 *  注入引擎、命格双杀、军师判终局停摆；0x1324 et=7 真值）——供引擎真值注入。 */
const protocolDeaths = new Set<string>();
/**
 * 由 Rust 真相快照并入 `protocolDeaths` 的键（2026-12-16 化蝶·化茧）：
 * `hp_zero` 是伤害帧弱判，Rust 侧可被存活证据撤销；快照里消失的键要同步从
 * `protocolDeaths` 移除，否则引擎注入 `fainted:true` / 名册灰显仍按旧死亡残留。
 */
const snapshotDeathKeys = new Set<string>();
/**
 * 2026-12-02（实机假阵亡黑匣子）：死亡登记 vs 事实的不变量计数（随局清）。
 * - `deadActing` / `deadDamaged`：I1/I2 触发的「已登记死亡仍行动/受伤」条数；
 * - `deathHpConflicts`：死亡原子后快照又观测到 HP>0（`revive_suspect`）条数。
 * 黑匣子 diff 消费——面板与协议死亡名单同源时，只有这组计数能把上游假死显性化。
 */
let invariantDeadActing = 0;
let invariantDeadDamaged = 0;
let deathHpConflicts = 0;
/** 冲突去重键（同一 `侧|宠` 只计一次；快照每拍都带 reviveSuspect，不能每拍累加）。 */
const deathHpConflictKeys = new Set<string>();

/** 只读出口（黑匣子 diff；不参与任何判定）。 */
export function getProtocolInvariantCounts(): {
  deadActing: number;
  deadDamaged: number;
  deathHpConflicts: number;
} {
  return {
    deadActing: invariantDeadActing,
    deadDamaged: invariantDeadDamaged,
    deathHpConflicts,
  };
}
/**
 * F-43③b：阵亡者名 → 击杀方簇 id（poller 死讯消化喂入；dead_info 对侧参与宠 id）。
 * 注入行据此带 `killerName` ⇒ wasm 侧按引擎规则源扣命格（赎价击杀方追加等）。
 * 键 = `侧|死者名`（同镜像局同名隔离）。
 */
const killerClusterByVictim = new Map<string, number>();

/**
 * 2026-12-25 阵亡等换人 keepalive（`faintSwitchAwait`）：每侧记录**最近一次登记死亡**
 * 的亡宠名（`noteProtocolKill` 权威路径写入，新死亡覆盖旧值）。是否仍处「等换人」由
 * payload 装配时逐拍计算（`computeFaintSwitchAwaitSide`，单点在 protocolPendingGate）：
 * 死亡仍登记在册（快照可撤销，假阵亡撤销即自动失效）且协议出战名仍空/仍是亡宠
 * （换入观测未到）。wasm 侧幂等确保阵亡 pending 并把出战位钉在亡宠——修复 ADR-442
 * 兜底顶位造成的强制换人窗口丢失（实机 2026-12-25 01:07 局「补位等待期军师推荐水炮」
 * 根因，详见 ADR）。
 */
const awaitingFaintSwitch: { my?: string; enemy?: string } = {};

/** F-43③b：记录一条协议击杀关系（幂等覆盖）。`victimSide` 不可判时传 'unknown'（不猜）。 */
export function noteProtocolKill(
  victimName: string,
  killerCluster: number,
  victimSide: 'my' | 'enemy' | 'unknown' = 'unknown',
): void {
  if (victimName && killerCluster > 0) {
    killerClusterByVictim.set(sideNameKey(victimSide, victimName), killerCluster);
  }
  // F-44⑦：死讯（dead_info）是**活的**阵亡通道（0x1324 et=7 整局不发——注入行 fainted
  // 此前恒 false ⇒ 命格扣减永不触发）。阵亡事实同步入 protocolDeaths，注入行下次轮询
  // 即带 fainted:true + killerName，wasm 侧按引擎规则扣命。
  if (victimName) {
    protocolDeaths.add(sideNameKey(victimSide, victimName));
    // 2026-12-25 keepalive：登记「本侧最近一次死亡」锚（新死亡覆盖旧值）。是否仍等换人
    // 由 payload 装配逐拍计算（死亡撤销 / 换入观测到达即自动失效，见
    // computeFaintSwitchAwaitSide）；侧别不可判（'unknown'）不记——不猜侧（L1-019）。
    if (victimSide === 'my' || victimSide === 'enemy') {
      awaitingFaintSwitch[victimSide] = victimName;
    }
    // ADR-260 P0-2（2026-11-02，08:15 局千棘盔 200s 漏显根因）：**死亡原子 > HP**——
    // 阵亡登记同时把 hpByNameAll 归零。旧实现保留死亡前最后一次 HP（472），镜像层
    // 「协议存活否决引擎假阵亡」闸据此把显示改回"活"⇒ 死讯到达后 200s 仍显示存活，
    // 期间 I1「阵亡后行动」/I2「阵亡后受伤」连环报警。HP 归零后该闸自然失效，
    // 显示/注入/存活面板三路同读一个事实（死亡原子是终态，HP 是过程量）。
    if (victimSide === 'my' || victimSide === 'enemy') {
      const k = sideNameKey(victimSide, victimName);
      const prev = hpByNameAll.get(k);
      if (prev && prev.hp > 0) {
        hpByNameAll.set(k, { ...prev, hp: 0 });
      }
    }
    clearStaleActiveOnDeath(victimSide, victimName);
    // ADR-104：增益/能力等级随阵亡清。唯一执行点在这条权威路径上（noteProtocolKill）——
    // et=7 分支不再自行识别死者（键空间混用 + 与本通道双登记风险，见该分支注释）。
    clearEffectsForPet(victimName, victimSide);
  }
}

/**
 * 2026-10-18（「敌乌拉塔 0/263 一直在场」根因）：**阵亡即清该侧活跃账本**——
 * `lastCastPetBySide`/`activePetOverride` 在宠阵亡后会残留旧名，注入行持续把关
 * `current_idx` 拉回 0 血死宠（影子仿真/预估/军师全基于僵尸）。协议换人/替补出手
 * 会重新写入新名（观察驱动），无需在此猜下一只。
 */
function clearStaleActiveOnDeath(
  side: 'my' | 'enemy' | 'unknown',
  name: string,
): void {
  if (side === 'unknown' || !name) return;
  const norm = nameKey(resolvePetName(name));
  if (norm === '') return;
  const cur = lastCastPetBySide[side];
  if (cur && nameKey(resolvePetName(cur)) === norm) delete lastCastPetBySide[side];
  const ov = activePetOverride[side];
  if (ov && nameKey(resolvePetName(ov)) === norm) {
    clearActivePetOverride(side);
  }
  // ★ 2026-11-20（局26 实机：机幕方舟阵亡后 truth.activeName 仍是死宠，补位换人行
  // from 与预估攻击者全按死方舟走 —— 16:54:39/16:55:27 两行「方舟→X」实证）：
  // 死亡即清真值快照的出战名 = **待换人空态**（下一帧 noteActivePet 观测即回填，
  // 与「死者不得上屏」同口径；不猜替补是谁）。
  const t = truth[side];
  if (t?.activeName && nameKey(resolvePetName(t.activeName)) === norm) {
    truth = { ...truth, [side]: { ...t, activeName: '' } };
    notify();
  }
}

/**
 * F-46⑥（2026-10-07 深夜用户验收「敌方技能用过的不显示，全是图鉴兜底」）：敌方已观测
 * 技能队列——协议施放事件经归属层（池/图鉴反查/侧别推断）判为**敌方**且图鉴在册 ⇒ 入队；
 * poller 每战场帧消费回写引擎敌宠技能槽（替换名单执行的威力前四兜底）。随会话重置。
 */
const enemyObservedSkillQueue: Array<{ pet: string; skillId: number; name: string }> = [];

/** F-46⑥：消费敌方观测技能队列（取出并清空；poller 战场帧调用）。 */
export function drainEnemyObservedSkills(): Array<{ pet: string; skillId: number; name: string }> {
  const out = [...enemyObservedSkillQueue];
  enemyObservedSkillQueue.length = 0;
  return out;
}

/**
 * F-47 面板黑匣子（用户口径 2026-10-08：「面板上任何一个东西动了，都要快照……应当消费
 * 什么，和实际显示什么都要有」）：累积版敌方观测技能 + 协议阵亡名的只读快照出口，
 * 供镜像在每次内容变化的推送时打「应显 vs 实显」对账行。随会话重置。
 */
const enemyObservedLog: Array<{ pet: string; name: string }> = [];

export function getEnemyObservedLog(): Array<{ pet: string; name: string }> {
  return [...enemyObservedLog];
}

/** ADR-132 P1c（2026-10-16 对表定案）：**簇号→名 权威读取口**——簇序 ≠ 名单槽序
 * （敌侧实证：0x132c 线序 [恶魔狼…巨噬针鼹…] vs 0x3bc 槽序 [巨噬针鼹…]），凡「簇号−段基」
 * 被当名册下标使用的点必须改走本口（按簇号直接取名），槽位仅用于显示。 */
export function getProtocolNameByCluster(cluster: number): string | null {
  return clusterToName.get(cluster) ?? null;
}

/**
 * **槽位 → 簇号**（单点身份查询，2026-11-13 局6 新增）。
 *
 * 为什么需要：技能面/号位/出战 过去都用**名字**当查表键，而名字会变（昵称 / 形态名 /
 * 首领化 / 进化显示覆盖），一变就查不到 ⇒ 面板落「无证据」或停在旧形态。
 * 协议 roster 行自带 `cluster`（每局稳定、首领化不变），槽位→簇是**结构事实**，
 * 用它做键即可免疫名字漂移。
 *
 * 规则：**只认本局 roster 行（`playerRoster`，同侧簇升序=槽序）直取**；roster 未到 /
 * 该侧无行 / 侧别未判明（`sideOfPlayer` unknown）⇒ null（不猜）。
 *
 * ★ 2026-11-13 局11 删除原②「段基反推」：roster（0x132c）常到局末才发，早局证据
 * 不足时 `myClusterBase()` 默认链回落 1，敌侧即被反推到 401 段 = **我方簇空间**，
 * 而我方簇在 0x131a 池里 100% 有 equippedIds ⇒ 敌方槽位取到**我方携带面**并当
 * 协议真值上屏/入对拍日志（实测：敌方4号位 truth = 我方幻影灵菇
 * 藤绞/抽枝/加固/吓退+潮汐）。侧别是结构事实，缺证据 = null（L1-019），消费方
 * 各自回落既有兜底（技能面回落名→簇反查）。
 */
export function getProtocolClusterForSlot(
  side: 'my' | 'enemy',
  slot: number,
): number | null {
  if (!(slot >= 0 && slot <= 5)) return null;
  // ① roster 直取：本侧行按簇升序 = 槽序（与 rosterNames 装配同口径）。
  for (const [pid, rows] of playerRoster) {
    if (sideOfPlayer(pid) !== side) continue;
    const sorted = rows.slice().sort((a, b) => a.cluster - b.cluster);
    if (sorted.length > slot) return sorted[slot].cluster;
  }
  return null;
}

/** ADR-359：槽位 → 协议携带面（原始 ids + 解析来源），审计专用只读投影。 */
export interface ProtocolSlotFace {
  cluster: number;
  /** roster = 0x132c 直取（结构事实）；segment = 段基+簇主证据（仅我方）；none = 解不出。 */
  source: 'roster' | 'segment' | 'none';
  ownerPlayerId: number | null;
  /** 簇主（0x131a 池 playerId）判定的侧别是否与本侧一致；无簇主证据时恒 true。 */
  sideOk: boolean;
  /** **原始** equippedIds 顺序（未做展示面合成：不含变形槽替换/进化追加/施放观测）。 */
  ids: number[];
  /** 池帧收到时刻（ms）；0 = 本局尚无池帧。 */
  poolFrameAt: number;
}

/**
 * ★ ADR-359：**按槽取协议携带面 ids**（原样）——技能面逐槽对拍的协议侧入口。
 *
 * 与既有 `getProtocolEquippedNamesForSlot` 的差别：
 * - 返回 **ids**（不经过名字解析、不因某个 id 解不出名就截断）；
 * - 返回 **解析来源**（roster / segment / none），把「协议没给面」与「槽→簇没解出」
 *   分开——这正是旧「号位对拍 协议[-]」无法定位的根因；
 * - `segment` 兜底**仅我方**且必须 `clusterOwner` 同侧为证（局11 串侧事故的硬防线）。
 *
 * 只读、不参与显示链（显示仍走 getProtocolClusterForSlot/名字 getter，语义不变）。
 */
export function getProtocolEquippedIdsForSlot(side: 'my' | 'enemy', slot: number): ProtocolSlotFace {
  const none: ProtocolSlotFace = {
    cluster: 0,
    source: 'none',
    ownerPlayerId: null,
    sideOk: true,
    ids: [],
    poolFrameAt: poolFrameMeta.receivedAtMs,
  };
  if (!(slot >= 0 && slot <= 5)) return none;
  // ① roster 直取（与 getProtocolClusterForSlot 同口径）。
  let cluster = 0;
  let source: ProtocolSlotFace['source'] = 'none';
  for (const [pid, rows] of playerRoster) {
    if (sideOfPlayer(pid) !== side) continue;
    const sorted = rows.slice().sort((a, b) => a.cluster - b.cluster);
    if (sorted.length > slot) {
      cluster = sorted[slot].cluster;
      source = 'roster';
      break;
    }
  }
  // ② 段基兜底（**仅我方**，且必须有簇主同侧为证——缺证据=不解，L1-019）。
  if (cluster <= 0 && side === 'my') {
    const base = myClusterBase();
    const cand = base + slot;
    const owner = clusterOwner.get(cand);
    if (owner != null && sideOfPlayer(owner) === 'my') {
      cluster = cand;
      source = 'segment';
    }
  }
  if (cluster <= 0) return none;
  const owner = clusterOwner.get(cluster) ?? null;
  const sideOk = owner == null ? true : sideOfPlayer(owner) === side;
  return {
    cluster,
    source,
    ownerPlayerId: owner,
    sideOk,
    ids: sideOk ? [...(clusterEquippedIds.get(cluster) ?? [])] : [],
    poolFrameAt: poolFrameMeta.receivedAtMs,
  };
}

/** ADR-359：单簇协议面原始视图（审计/离线排查用；不做展示面合成）。 */
export function getProtocolClusterFace(cluster: number): {
  cluster: number;
  ownerPlayerId: number | null;
  equippedIds: number[];
  castIds: number[];
  skillIds: number[];
} {
  return {
    cluster,
    ownerPlayerId: clusterOwner.get(cluster) ?? null,
    equippedIds: [...(clusterEquippedIds.get(cluster) ?? [])],
    castIds: [...(clusterCastSkillIds.get(cluster) ?? [])],
    skillIds: [...(clusterSkillIds.get(cluster) ?? [])],
  };
}

/**
 * **该槽的协议携带面（名字，按 equippedIds 顺序）**——对拍闸用（2026-11-13 局6 批5）。
 *
 * 语义：0x131a `skill_pools` 每回合下发每簇 `equippedIds`（**有序 = 号位序**），
 * 是「这一只现在实际带哪 4 技、按什么顺序」的唯一真值。面板号位行应与它逐项一致。
 * 只返回**能在技能表里解出名字**的项；解不出即停（不猜、不占位）。
 */
/**
 * **槽位 → 物种/形态 confId**（结构键，2026-11-13 局11 新增）。
 *
 * 为什么需要：敌方阵容假设（使用率面 / 图鉴面 / 威胁候选）过去都用**显示名**做查表键
 * （`宠物名|形态名`），而显示名会漂移——进化、首领化、玩家昵称、以及新宠在本地
 * 名字表里整段缺失（如 conf 3798 无名）⇒ 查不到 form ⇒ 使用率面缺席 ⇒ 面板掉回
 * 图鉴学习面（用户实机：「有 Bwiki 使用率，怎么能到图鉴」）。
 * confId 是游戏自身身份（0x132c f12，玩家改不了），槽位→conf 与槽位→簇同源
 * （本侧 roster 行按簇升序 = 槽序），用它键接图鉴/使用率即免疫名字漂移。
 *
 * 规则：只认本局 roster 直取；roster 未到 / 该侧无行 / 侧别未判明 ⇒ null（不猜）。
 */
export function getProtocolConfForSlot(side: 'my' | 'enemy', slot: number): number | null {
  if (!(slot >= 0 && slot <= 5)) return null;
  // ★ 2026-11-14 局12：开局阵容（0x1316 f22 `base_conf_id`）优先——那正是图鉴
  // `game_base_conf_id` 空间（使用率面/图鉴查表键），且不依赖 0x132c（本版本无该帧）。
  // ★ ADR-364（局25 实机）：enter 行按 **petId 段地板**定槽（行序 = 揭示序 ≠ 槽序，
  // 局25 敌方 enter 只有 1 行 petId=403，旧 `rows[slot]` 把 2 号槽的 conf 读给 0 号槽
  // ⇒ 使用率面整串位）。petId 缺失的旧行不猜位（L1-019）。
  {
    const enter = getEnterLineup();
    const rows = enter ? (side === 'my' ? enter.my : enter.enemy) : [];
    for (const r of rows) {
      const pid = typeof r.petId === 'number' ? r.petId : 0;
      if (!(pid > 0)) continue;
      const s = pid - (pid < 400 ? 1 : 401);
      if (s !== slot) continue;
      const base = r.baseConfId ?? null;
      if (base != null) return base;
    }
  }
  for (const [pid, rows] of playerRoster) {
    if (sideOfPlayer(pid) !== side) continue;
    const sorted = rows.slice().sort((a, b) => a.cluster - b.cluster);
    const conf = sorted.length > slot ? sorted[slot].confId : undefined;
    if (typeof conf === 'number' && conf > 0) return conf;
  }
  return null;
}

/**
 * **该槽的协议携带面（名字，按 equippedIds 顺序）**——对拍闸用（2026-11-13 局6 批5）。
 *
 * 语义：0x131a `skill_pools` 每回合下发每簇 `equippedIds`（**有序 = 号位序**），
 * 是「这一只现在实际带哪 4 技、按什么顺序」的唯一真值。面板号位行应与它逐项一致。
 * 只返回**能在技能表里解出名字**的项；解不出即停（不猜、不占位）。
 */
export function getProtocolEquippedNamesForSlot(
  side: 'my' | 'enemy',
  slot: number,
): string[] {
  const cluster = getProtocolClusterForSlot(side, slot);
  if (cluster == null || cluster <= 0) return [];
  const ids = clusterEquippedIds.get(cluster) ?? [];
  const out: string[] = [];
  for (const id of ids) {
    const nm = skillById.get(id)?.name;
    if (!nm) break; // 名字解不出 ⇒ 该面不可比（不猜）
    out.push(nm);
  }
  return out;
}

export function getProtocolDeathNames(): string[] {
  // 黑匣子对账消费（显示名比对）⇒ 剥侧前缀去重；侧别语义在协议死亡名单内部（键）。
  // 2026-10-31：**只用于「有哪些名字死过」的粗展示**；按侧对账/报错载荷必须走
  // `getProtocolDeathEntries`（双方同名精灵时按名字比对会串侧，见 CORR-BATTLE-035）。
  const out = new Set<string>();
  for (const key of protocolDeaths) out.add(key.slice(key.indexOf('|') + 1));
  return [...out];
}

/// 阵亡条目（保留侧别；`unknown` = 协议侧别未判定，不得按名字猜）。
export interface ProtocolDeathEntry {
  side: 'my' | 'enemy' | 'unknown';
  name: string;
}

/**
 * 阵亡真值（带侧别）——报错载荷与黑匣子对账的唯一读取口。
 *
 * 2026-10-31（用户报障 51 复盘）：同局双方可能同名（迪莫/彩蝶鲨），旧出口
 * `getProtocolDeathNames` 剥掉侧前缀后按名字对两侧花名册 ⇒ 敌方迪莫阵亡被
 * 报成「我方迪莫漏显」。侧别是协议死亡记录的内建语义（键 = `side|name`），
 * 显示/对账一律按侧消费。
 */
export function getProtocolDeathEntries(): ProtocolDeathEntry[] {
  // ADR-452 S2-c：阵亡唯一源 = Rust 快照 deaths（有快照即以快照为准，含空集）。
  if (truthSnap) {
    return truthSnap.deaths.map((d) => ({ side: d.side, name: d.pet }));
  }
  return [...protocolDeaths].map((key) => {
    const bar = key.indexOf('|');
    const side = key.slice(0, bar);
    return {
      side: side === 'my' || side === 'enemy' ? side : 'unknown',
      name: key.slice(bar + 1),
    };
  });
}

/** 指定侧的阵亡名（按侧对账用；不含另一侧同名宠）。 */
export function getProtocolDeathNamesBySide(side: 'my' | 'enemy'): string[] {
  return getProtocolDeathEntries().filter((d) => d.side === side).map((d) => d.name);
}

/** ADR-112 防线5 I2：该名是否已在协议阵亡登记（不变量闸消费——只读判据）。
 *  `side` 缺省 = 跨侧宽松判（只用于 suspect 留痕级判据；注入/扣命一律带侧）。 */
function isDeadPet(name: string, side?: 'my' | 'enemy'): boolean {
  if (truthSnap) {
    const clean = name.replace(/[\u200b-\u200d\ufeff ]/g, '').trim();
    return truthSnap.deaths.some(
      (d) => (side ? d.side === side : true) && d.pet === clean,
    );
  }
  if (side) return protocolDeaths.has(sideNameKey(side, name));
  return [...protocolDeaths].some((k) => k.endsWith(`|${name}`));
}

/** 只读出口：该名是否已在协议阵亡登记（ADR-452 S2-c：快照为唯一源；视觉阵亡不并入）。 */
export function isProtocolPetDead(side: 'my' | 'enemy', name: string): boolean {
  const clean = name.replace(/[\u200b-\u200d\ufeff ]/g, '').trim();
  if (!clean) return false;
  if (truthSnap) {
    return truthSnap.deaths.some(
      (d) =>
        d.side === side &&
        (d.pet === clean || resolvePetNameForSide(d.pet, side) === resolvePetNameForSide(clean, side)),
    );
  }
  return protocolDeaths.has(sideNameKey(side, clean));
}

/**
 * F-44③（2026-10-07 晚实锤：开局前把「妙脆角」修正为「迪莫」只落了记录窗 header，速度线
 * 空速/无头像、引擎/名单执行全链仍按未收录名走——修正完全没传播）：首发面板确认回传的
 * **用户修正名 = 金标准**（覆盖 0x132c 物种名与 0x3bc 昵称；CORR 口径：人工修正最高）。
 * build() 按槽位应用 ⇒ 速度线/头像/播种/名单执行/配置推断全链吃到修正。
 */
const starterNameOverrides: { my: Array<string | null>; enemy: Array<string | null> } = {
  my: new Array(6).fill(null),
  enemy: new Array(6).fill(null),
};
/** F-50③：首发修正的**形态**名（用户在面板手选形态；播种技能池按此选学习面）。 */
const starterFormOverrides: { my: Array<string | null>; enemy: Array<string | null> } = {
  my: new Array(6).fill(null),
  enemy: new Array(6).fill(null),
};

/** F-44③/F-50③：首发面板确认回传喂入（12 槽修正名/形态；空 = 不覆盖）。新对局随 reset 清空。 */
export function noteStarterCorrection(
  side: 'my' | 'enemy',
  names: Array<string | null>,
  forms?: Array<string | null>,
): void {
  // ADR-132 P0-①：修正前的链上有效名（当前 truth 名单；供改名对与引擎回注比对）。
  const prevNames = Array.from({ length: 6 }, (_, i) => {
    const t = truth[side]?.rosterNames?.[i];
    return t && t.trim() ? t.trim() : null;
  });
  // ── 2026-11-01 实机「我方场上一直是迪莫，中间却变成兽花蕾」根因闸 ──
  // 现象：自动开局把**轮询识别结果**经首发面板回传，本函数按「人工修正=金标准」整份写进
  // 真值层（09:13:43 实锤：修正 [兽花蕾、卡瓦重、加油蟹、卡瓦重、花衣蝶、…]——多槽重名、
  // 迪莫丢失），顶掉同一时刻**完整正确**的 0x3bc 名单 [迪莫、兽花蕾、加油蟹、卡瓦重、花衣蝶、
  // 星云旅者] ⇒ 槽位→名字错位 ⇒ 出战名/施法归属/技能面全线跟着错（表现为「我方变成兽花蕾」）。
  // 口径（L1-019：协议=真值、视觉=取样）：协议该侧名单基本完整时，修正只允许**小改动**
  //（人工纠错通常 1~2 槽）；重名（同一份名单里同只出现 ≥2 次）或改动 ≥3 槽 ⇒ 判为识别错位，
  // 整份拒收并留痕（真值保持协议名单）。
  // ★ CORR-RECOG-003（多形态同名）：重名判定按 **(名, 形态)** 形态级键——4×卡瓦重
  //（同名不同形态）是合法队伍，按名判重会整份拒收；形态缺席（forms 空/未传）时键
  // 退化为纯名 = 与旧行为逐字节一致（视觉预填无形态 ⇒ 错位名单仍被拒，2026-11-01
  // 「兽花蕾/卡瓦重错位」事故判据不放松）。名+形态全同才算重复（真复制/错位）。
  {
    const seen = new Set<string>();
    let duplicate = false;
    for (let i = 0; i < 6; i += 1) {
      const n = names[i];
      if (!n) continue;
      const form = (forms ?? [])[i]?.trim() ?? '';
      const k = `${nameKey(resolvePetNameForSide(n, side))}|${form}`;
      if (seen.has(k)) {
        duplicate = true;
        break;
      }
      seen.add(k);
    }
    const protoCount = prevNames.filter((n): n is string => !!n).length;
    let diffCount = 0;
    if (protoCount >= 4) {
      for (let i = 0; i < 6; i += 1) {
        const incoming = (names[i] ?? '').trim();
        const current = prevNames[i];
        if (!incoming || !current) continue;
        if (nameKey(resolvePetNameForSide(incoming, side)) !== nameKey(resolvePetNameForSide(current, side))) {
          diffCount += 1;
        }
      }
    }
    if (duplicate || diffCount >= 3) {
      diagLog(
        'proto-truth',
        `首发修正拒收（槽位错位判定）：${side === 'my' ? '我' : '敌'}方来单[${names.slice(0, 6).map((n) => n ?? '-').join('、')}]`
          + `（重名=${duplicate}，与协议名单差异 ${diffCount} 槽 / 协议 ${protoCount} 名）——保留协议名单，视觉仅作取样`,
      );
      return;
    }
  }
  let applied = 0;
  names.slice(0, 6).forEach((n, i) => {
    if (n && starterNameOverrides[side][i] !== n) {
      starterNameOverrides[side][i] = n;
      applied += 1;
    }
  });
  (forms ?? []).slice(0, 6).forEach((f, i) => {
    if (f) starterFormOverrides[side][i] = f;
  });
  if (applied > 0) {
    diagLog('proto-truth', `首发修正传播（${side === 'my' ? '我' : '敌'}方 ${applied} 槽）：${names.slice(0, 6).map((n) => n ?? '-').join('、')}——金标准覆盖名单链`);
  }
  // ADR-132 P0-①（2026-10-16 实机 201859/206474 定因）：修正必须**全链回注**——
  // ①改名归一：账本/簇名/HP/阵亡键同帧翻转（消除「改名被观察层当换人→规则⑩抑制」伪行；
  //   同实例改名 ≠ 换人，L2）；
  // ②别名登记：昵称 → 物种名（0x3bc 每局重发昵称；别名表使后续协议帧/下一局自动归一，
  //   并供 OCR 场名匹配/横幅主语反查消费——F-97 校准链的半边根因）；
  // ③引擎回注（applier）：占位槽换真身 + 在册改名；④真值即时注入。
  for (let i = 0; i < 6; i += 1) {
    const oldN = prevNames[i];
    const newN = (names[i] ?? '').trim() || null;
    if (!oldN || !newN || oldN === newN) continue;
    // skipStarterSources：槽级覆盖已精确到槽（见 renamePetEverywhere 注释）；starter 侧
    // 的昵称→物种名归一由别名表在名字入口承担（resolvePetName）。
    renamePetEverywhere(oldN, newN, { skipStarterSources: true, side });
    maybeRegisterPetNameAlias(oldN, newN);
  }
  try {
    starterCorrectionApplier?.({
      side,
      prevNames,
      names: names.slice(0, 6).map((n) => n ?? null),
      forms: (forms ?? []).slice(0, 6).map((f) => f ?? null),
    });
  } catch (e) {
    diagLog('proto-truth', `修正回注引擎异常（不阻断显示链）：${String(e)}`);
  }
  flushEngineTruthInjection();
}

/** ADR-132 P0-①：首发修正回注引擎的 applier（poller 注册——持有引擎会话与槽位映射）。 */
export interface StarterCorrectionInput {
  side: 'my' | 'enemy';
  /** 修正前链上有效名（逐槽；null = 缺席）。 */
  prevNames: Array<string | null>;
  /** 修正后名单（逐槽；null = 缺席）。 */
  names: Array<string | null>;
  /** 用户修正形态（逐槽；null = 未指定）。 */
  forms: Array<string | null>;
}
let starterCorrectionApplier: ((input: StarterCorrectionInput) => void) | null = null;

/** ADR-132 P0-①：注册首发修正回注 applier（poller 模块态注册；null 注销）。 */
export function registerStarterCorrectionApplier(
  fn: ((input: StarterCorrectionInput) => void) | null,
): void {
  starterCorrectionApplier = fn;
}

/** F-50③：本侧槽位形态解析顺序 = 用户修正 > 协议（0x132c confId）> 空（默认形态）。 */
export function getResolvedSlotForms(side: 'my' | 'enemy'): string[] {
  const proto = getProtocolLineupForms(side);
  return Array.from({ length: 6 }, (_, i) =>
    starterFormOverrides[side][i] ?? proto[i] ?? '',
  );
}

/**
 * F-44 钥匙扣：出战位观察喂入（dead_info 阵亡时刻双出战位 = 当前出战对的硬证据）。
 * 优先级高于 lastCastPetBySide（施放账本）；新对局随 resetClusterMaps 清空。
 */
const activePetOverride: { my?: string; enemy?: string } = {};

/**
 * ★ 2026-11-13 局7 P2：override 的**有效期与一致性**（解「换了人面板还是旧的」）。
 *
 * 旧实现的读法是 `activePetOverride[side] ?? truthActive`（`??` 不是 `||`）——
 * 只要 override 存在就**永久压过 Rust 真值与 0x131a onField**，而它只在
 * 「阵亡 / 新局」两处清除。于是一次误归属（晚到的 et=1 施放、过期视觉）就能把整局
 * 出战钉死成错的，面板焦点/技能/号位/军师全跟着错。
 *
 * 现规则（两条，任一不满足即让位真值）：
 * ① **时效**：override 写入超过 `OVERRIDE_TTL_MS` ⇒ 视为过期（视觉/施放都是"瞬时证据"，
 *    长局里不应有永久权威）；
 * ② **一致性**：本局 roster 已有名字时，override 名必须在 roster 内（不在 ⇒ 脏值）。
 * 过期/脏值一律清除并留痕，然后回落 `truthActive`（Rust 仲裁 + onField 观测）。
 */
const activePetOverrideAt: { my?: number; enemy?: number } = {};
const OVERRIDE_TTL_MS = 45_000;

/** 写 override 的**唯一入口**（顺带打时间戳；避免各处散写忘记 TTL）。 */
function setActivePetOverride(side: 'my' | 'enemy', name: string): void {
  activePetOverride[side] = name;
  activePetOverrideAt[side] = Date.now();
}

/**
 * 只改名、不续期（物种桥 / 名单改名同步）：证据还是当初那一份，新鲜度不因改名而变。
 * 必须走这里而不是直写——直写会让时间戳与名字脱钩（2026-12-13 实机：时间戳缺失的覆盖值
 * 一读即被当成「已超时」清除，那一路出战位观察从不生效）。
 */
function renameActivePetOverride(side: 'my' | 'enemy', name: string): void {
  if (activePetOverrideAt[side] == null) {
    setActivePetOverride(side, name);
    return;
  }
  activePetOverride[side] = name;
}

/** 清 override：名字与时间戳一起清。 */
function clearActivePetOverride(side: 'my' | 'enemy'): void {
  delete activePetOverride[side];
  delete activePetOverrideAt[side];
}

/** 读 override（带时效 + roster 一致性校验；不合格即清并返回 undefined）。 */
function overrideActiveFor(side: 'my' | 'enemy'): string | undefined {
  const name = activePetOverride[side];
  if (!name) return undefined;
  const age = Date.now() - (activePetOverrideAt[side] ?? 0);
  if (age > OVERRIDE_TTL_MS) {
    diagLog('proto-truth', `[出战·override 过期] ${side}「${name}」超时 ${Math.round(age / 1000)}s ⇒ 让位真值`);
    clearActivePetOverride(side);
    return undefined;
  }
  const roster = (side === 'my' ? truth.my?.rosterNames : truth.enemy?.rosterNames) ?? [];
  if (roster.some((n) => n && n.trim())) {
    const normName = resolvePetName(name);
    const k = nameKey(normName);
    const inRoster = roster.some((n) => n && nameKey(resolvePetName(String(n))) === k);
    if (!inRoster) {
      // ★ 2026-11-20（局26 实机：「装卡」= 裘卡的帧内昵称 ⇒ 越界被拒 ⇒ 回落**已阵亡**
      // 的方舟，后续补位行/预估全按死宠走）：物种桥兜底——昵称/形态名经 creature conf
      // 兑物种名后命中名单 ⇒ 采纳**名单名**（下游统一按名单名建键，昵称不另立）。
      const species = resolveSpeciesName(normName);
      const viaSpecies = species && species !== normName
        ? roster.find((n) => n && nameKey(resolvePetName(String(n))) === nameKey(species))
        : undefined;
      if (viaSpecies) {
        diagLog(
          'proto-truth',
          `[出战·override 物种桥] ${side}「${name}」→「${viaSpecies}」（帧内昵称兑物种名后命中名单）`,
        );
        renameActivePetOverride(side, viaSpecies);
        return viaSpecies;
      }
      diagLog('proto-truth', `[出战·override 越界] ${side}「${name}」不在本局名单 ⇒ 让位真值`);
      clearActivePetOverride(side);
      return undefined;
    }
  }
  return name;
}

/**
 * ADR-452 S1 / L1-020：**视觉冲突上报的唯一入口**。
 *
 * 视觉只允许记录「这里可能不对」，不得写 truth / `activePetOverride` / `activeDynamicSkills`
 * / 引擎会话。旧壳无该命令 ⇒ 仅本地日志，不阻断既有链。
 */
export function recordVisionConflict(
  side: 'my' | 'enemy',
  field: string,
  proposed: string,
  detail?: string,
): void {
  const d = detail ?? '';
  diagLog(
    'vision-conflict',
    `[vision-conflict] ${side}/${field} proposed=${proposed || '-'}${d ? ` ${d}` : ''}`,
  );
  void invoke('assistant_battle_truth_vision_conflict', {
    json: JSON.stringify({ side, field, proposed, detail: d, atMs: Date.now() }),
  }).catch(() => {
    /* 旧壳静默：冲突记录是增量能力，缺席不阻断 */
  });
}

/**
 * ADR-452 S1：视觉技能面不再有显示权级。
 *
 * 保留函数只为旧调用点不编译断裂；恒 `false`（技能面来源改由协议/账本决定）。
 */
export function isVisualSkillFaceActive(_side: 'my' | 'enemy'): boolean {
  return false;
}

/** ADR-452 S1：视觉技能面只记冲突，不写 `activeDynamicSkills` / truth。 */
export function noteVisualSkillFace(petName: string, ids: number[]): void {
  const clean = ids.filter((n) => Number.isFinite(n) && n > 0);
  if (!petName || clean.length < 3) return;
  recordVisionConflict('my', 'skill_face', petName, `ids=${clean.join('/')}`);
  diagLog(
    'vision-conflict',
    `视觉技能面（冲突提示，不写面）：我「${petName}」${clean.length} 技：${clean
      .map((id) => skillById.get(id)?.name ?? `#${id}`)
      .join('、')}`,
  );
}

/** ADR-452 S1：视觉出战只记冲突，不写 override / truth / 引擎 current_idx。 */
export function noteVisualActivePet(side: 'my' | 'enemy', petName: string): boolean {
  if (!petName) return false;
  recordVisionConflict(side, 'active_name', petName, 'visual_skill_bar');
  return false;
}

export function noteActivePet(
  side: 'my' | 'enemy',
  petName: string,
  opts?: {
    deriveSwitch?: boolean;
    /** 观察来源：协议（dead_info/换人行）打新鲜度时间戳；视觉补写**不打**（L1-020）。 */
    source?: 'protocol' | 'visual';
  },
): void {
  if (!petName) return;
  // ADR-452 S1 / L1-020：视觉补写只记冲突，**不写**任何 truth/override/引擎字段。
  if (opts?.source === 'visual') {
    recordVisionConflict(side, 'active_name', petName, 'noteActivePet(visual)');
    return;
  }
  if (isProtocolPetDead(side, petName)) return; // 死宠不得重新成为出战位
  // ★ ADR-433 D1（2026-11-30 实机 Q3）：「出战位连续」前提——观察到的名字必须是**本局
  // 名单内**的宠。事故形态：击杀者/陈旧簇名「花衣螺」不在本局名单，却被当作我方新出战
  // ⇒ 派生「花衣蝶 → 花衣螺（换人·阵亡强制）」假换人行（后被审计修正为椰浆布丁）。
  // 名单不足 2 名（未装配）时不拦（保持旧行为，不制造新的空转）。
  const lineup = getProtocolLineupNames(side).filter(Boolean);
  if (lineup.length >= 2 && !lineup.some((n) => samePetIdentity(n, petName))) {
    diagLog(
      'proto-truth',
      `出战位观察拒绝（ADR-433：不在本局名单）：${side === 'my' ? '我' : '敌'}「${petName}」∉ [${lineup.join('、')}]`,
    );
    return;
  }
  const prevActive = activePetOverride[side] || truth[side]?.activeName || '';
  // ADR-433 D1「出战位连续」：只有协议观测（et=13 换人 / 阵亡时刻双出战位）才允许
  // **派生换人行**；视觉补写 / 击杀者观察只是「当前出战位事实」，不是一次换人动作
  //（visual fill 的前提恰恰是出战位断流 ⇒ 不连续，不得借它回填叙事行）。
  const deriveSwitch = opts?.deriveSwitch !== false;
  if (
    deriveSwitch
    && prevActive
    // ADR-433：身份级比较（昵称↔物种/进化形态互通）——同名宠物换名（花衣蝶/花衣螺）
    // 不得被当成一次换人，否则会派生出「A→A」的假换人行。
    && !samePetIdentity(prevActive, petName)
  ) {
    // 2026-10-20（F-164 单一漏斗）：**出战位变化派生换人行**——旧实现换人行只由 et=13 /
    // 施放者变化两个通道产生，阵亡强制换人（多一个选宠步骤）经常两个通道都没行 ⇒ 面板
    // 只更新出战宠、回合动态缺换人行。出战位是唯一观测点，这里统一补行（同一对 from>to
    // 用同一 key 去重，不重复产行）。
    const fromName = resolvePetName(prevActive);
    const toName = resolvePetName(petName);
    const key = `sw:${side}:${prevActive}>${petName}`;
    if (
      nameKey(fromName) !== nameKey(toName)
      && !actionSeen.has(key)
      // 2026-10-20（实机 R3 重复换人行）：已有换人行 ⇒ 不再派生。
      && !hasSwitchRowTo(side, petName)
    ) {
      const prevDead =
        isProtocolPetDead(side, prevActive)
        || (lastFaintBySide[side] !== '' && nameKey(resolvePetName(lastFaintBySide[side])) === nameKey(fromName));
      const pre = side === 'my' ? '我方' : '敌方';
      const row = `${pre} ${fromName} → ${toName}（换人${prevDead ? '·阵亡强制' : ''}）`;
      // 2026-11-02 实机（R8 迪莫阵亡、强制换人被归到 R9）：出战位派生通道此前**无条件**把
      // 换人行 push 进**当前**回合桶；而阵亡换人帧常晚于回合边界 10~15s 到达 ⇒ 落到下一回合。
      // 阵亡强制换人 = 阵亡回合的后果，必须回填「含该宠阵亡行的已收束回合」（叙事序：阵亡→换人）。
      const faintRound = prevDead
        ? [...roundHistory]
            .reverse()
            .find((r) =>
              r.actions.some((a) => a.kind === 'faint' && a.text.includes(fromName)),
            )
        : undefined;
      if (faintRound && !hasSwitchRowTo(side, toName)) {
        const line: ProtocolActionLine = {
          side, kind: 'switch', text: row, pet: fromName, t: Date.now(),
        };
        let afterIdx = -1;
        faintRound.actions.forEach((a, i) => {
          if (a.text.includes(fromName)) afterIdx = i;
        });
        faintRound.actions.splice(afterIdx + 1, 0, line);
        actionSeen.add(key);
        // 回溯插入的是已收束回合的行：不计入当前回合行动标记。
        roundBridgeAction(side, false, false);
        recentSwitchAt.set(key, Date.now());
        diagLog('panel', `动作行[switch] ${line.text}`);
        diagLog(
          'proto-truth',
          `换人行产出（出战位派生·阵亡强制·回溯归 R${faintRound.round}）：${fromName} → ${toName}`,
        );
        notify();
      } else if (pushAction(key, 'switch', side, row, !prevDead, {
        ...(prevDead ? { forcedSwitch: true } : {}),
      })) {
        recentSwitchAt.set(key, Date.now());
        diagLog('proto-truth', `换人行产出（出战位派生${prevDead ? '·阵亡强制' : ''}）：${fromName} → ${toName}`);
      }
    }
  }
  if (activePetOverride[side] !== petName) {
    setActivePetOverride(side, petName);
    diagLog('proto-truth', `出战位观察（${side === 'my' ? '我' : '敌'}）：${petName}（dead_info 双出战位证据）`);
    // ADR-452 S2-c：不再原地回写 `truth[side]`（activeName/Slot/Form/ObservedAt）——
    // 消费方统一读 Rust 快照投影；此处只留 override 供引擎注入链使用。
    notify();
    // ADR-132 P0-②：出战位观测即注入（不等 3s 轮询）——阵亡强制换人的新出战同帧入引擎
    // current_idx（名字/台账解析见 battle_apply_protocol_truth 的 activeNames 段）。
    flushEngineTruthInjection();
  }
}
/** 上一次引擎真值注入的签名（内容不变不重复注入，L1-015）。 */
let lastInjectSig = '';
/** 2026-12-24：上次注入是否携带 detachForced（窗口开/关必须强制注入一次，
 *  否则 structural 让路后 lastInjectSig 里没有窗口键 ⇒ 关闭时被签名去重吞掉，
 *  protocol_detach pending 清不掉）。 */
let lastInjectDetachActive = false;

/**
 * ADR-132 P0-①（2026-10-16）：**引擎播种槽位映射**（名单槽位 → 引擎宠物下标）。
 *
 * 播种（poller `ensureEngineSessionInner`）把名单按「图鉴命中序 + 占位补齐 + 首发旋转」
 * 落进引擎 pets 数组 ⇒ 槽位与引擎下标不再是恒等映射；本表由播种方登记（与 rotate/pad
 * 完全同序），注入行据此携带 `index` 行锚。**名字键在「昵称改名 / 占位补槽」场景必失配**
 *（引擎名字 = 昵称或占位名，链上名字 = 修正/物种名），旧实现整行静默丢弃 ⇒
 * HP/阵亡真值长期缺席（本局 206474 对账差异 1 条的同源半面）。null = 未登记（回落名字键）。
 * 随新局复位（resetProtocolTruthForNewGame）。
 */
let engineSlotMap: { my: number[] | null; enemy: number[] | null } = { my: null, enemy: null };

/** ADR-132 P0-①：登记引擎播种槽位映射（poller 播种成功后调用；null 清空）。 */
export function setEngineSlotMap(map: { my: number[] | null; enemy: number[] | null }): void {
  engineSlotMap = { my: map.my ?? null, enemy: map.enemy ?? null };
}

/** 只读出口（2026-10-19）：显示层按槽位回推出战名（引擎下标 → 名单槽，禁止直读下标）。 */
export function getEngineSlotMap(): { my: number[] | null; enemy: number[] | null } {
  return {
    my: engineSlotMap.my ? [...engineSlotMap.my] : null,
    enemy: engineSlotMap.enemy ? [...engineSlotMap.enemy] : null,
  };
}

/**
 * 引擎真值注入（V42h 抽出为可即时调用；轮询 ⑥ 与改名传播共用）：把协议确认的
 * 名字/HP/HP上限/阵亡 写入 wasm 会话状态。内容不变不重复注入（L1-015）。
 * 2026-10-15 实机批 #2（「改名后面板过一会才翻」）：改名后**立即**调本函数 ⇒
 * 引擎会话名字即改（旧实现等下一轮注入，≤3s 滞后）。
 * ADR-132 P0-①：行携带 `index` 锚（引擎播种槽位映射）；P0-②：死亡/换人观测即调本函数
 * （不再等 3s 轮询——军师建议与预估在阵亡同帧后即基于新出战位）。
 */
/**
 * ADR-390：协议奉献累计 → 按侧聚合（只聚合**已观测且侧别可证**的 target）。
 *
 * - target 侧别证据：`clusterOwner`（对局池 playerId）→ roster 行归属 → 开局
 *   enter_lineup petId → **段基解码**（派生证据，无段证据仍 unknown）。前三源在对局中
 *   可能整体缺席（敌方无池 playerId / 结算 roster 到结算才到 / enter_lineup 缺行），
 *   旧实现三源皆缺即跳过 ⇒ 协议已累计的敌方奉献整批丢失（2026-12-06 实机）。
 * - 只输出**至少有一个已映射 target** 的侧；无观测的侧不写（避免把「未观测」当 0
 *   清掉引擎值）。
 *
 * ★ 2026-12-01（本局账本 `ledger_1796127132661_735904_1` 实证）：旧实现「同侧所有
 * target 相加」是错的——base 族 `206400x0` 的 `stack_result` 是**队伍级绝对值**，
 * 同一时刻挂在同侧某一个簇上（吸血 target1=5 / target3=4 是同一计数器的两次快照），
 * 相加得 9，游戏真值 5。聚合口径按族别分流（`devotionAggregate.ts` + Rust
 * `targets_json` 的 `base` 标注）：base 同侧取 max、实例族同侧求和。
 */
function protocolDevotionsBySide():
  | { my?: Record<string, number>; enemy?: Record<string, number> }
  | null {
  const devByTarget = getProtocolSnapshot().devotionsByTarget;
  if (!devByTarget || Object.keys(devByTarget).length === 0) return null;
  const sourceByTarget = new Map<number, string>();
  const sideOfTarget = (cluster: number): 'my' | 'enemy' | 'unknown' => {
    const r = resolveDevotionTargetSide(cluster, {
      ownerOf: (c) => clusterOwner.get(c) ?? null,
      sideOfPlayer,
      rosterSideOf: (c) => {
        for (const [pid, rows] of playerRoster) {
          if (rows.some((row) => row.cluster === c)) return sideOfPlayer(pid);
        }
        return 'unknown';
      },
      enterLineupSideOf: (c) => {
        // 开局 enter_lineup 的 petId 就是簇号（双侧全量；缺行 = unknown）。
        const enter = getEnterLineup();
        const inRows = (rows: Array<{ petId?: number | null }> | undefined): boolean =>
          (rows ?? []).some((row) => typeof row.petId === 'number' && row.petId === c);
        if (inRows(enter?.my)) return 'my';
        if (inRows(enter?.enemy)) return 'enemy';
        return 'unknown';
      },
      segmentSideOf: sideOfCluster,
    });
    sourceByTarget.set(cluster, r.source);
    return r.side;
  };
  const rows = Object.entries(devByTarget)
    .map(([targetKey, row]) => ({
      target: Number(targetKey),
      devotions: row.devotions,
      base: row.base,
    }))
    .filter((row) => Number.isFinite(row.target) && row.target > 0);
  const agg = aggregateDevotionsBySide(rows, sideOfTarget);
  const totals = { my: agg.my, enemy: agg.enemy };
  const unmapped = agg.unmapped;
  // ADR-390 诊断（L1-019：降级禁静默）：逐 target 的定侧结果 + **证据源**留痕——「抓到了
  // 但没显示」时能直接从日志判是哪一环断的（owner / roster / enter_lineup / segment）。
  const trace = [
    ...agg.resolved.map((r) => `${r.target}→${r.side}(${sourceByTarget.get(r.target) ?? '?'})`),
    ...unmapped.map((t) => `${t}→?(none)`),
  ];
  {
    const sig = trace.join(' ') + `|my=${JSON.stringify(totals.my)}|enemy=${JSON.stringify(totals.enemy)}`;
    if (sig !== lastDevotionMapSig) {
      lastDevotionMapSig = sig;
      diagLog(
        'proto-truth',
        `奉献侧别映射（ADR-390·base 取 max / 实例求和）：${trace.join(' / ') || '无 target'}；我方=${JSON.stringify(totals.my)} 敌方=${JSON.stringify(totals.enemy)}`
          + (unmapped.length > 0 ? `；⚠ 侧别不可证跳过 ${unmapped.length} 个簇=[${unmapped.join(',')}]（不注入，不猜）` : ''),
      );
    }
  }
  const out: { my?: Record<string, number>; enemy?: Record<string, number> } = {};
  if (agg.mapped.my > 0) out.my = totals.my;
  if (agg.mapped.enemy > 0) out.enemy = totals.enemy;
  return Object.keys(out).length > 0 ? out : null;
}

/** ADR-390：奉献侧别映射留痕签名（内容不变不打，防 3s 轮询刷屏）。 */
let lastDevotionMapSig = '';
/**
 * 最近一次「协议奉献按侧」聚合结果（`{my?,enemy?}`）。
 *
 * ★ 2026-11-28（用户「奉献层数不对」）：面板原先显示**引擎侧** `BattleSide.devotions`
 * ——那是引擎自有效果记账与协议注入的混合值（且注入在侧别不可证时会整段跳过）。
 * 游戏内 `×N` 的口径就是「本局协议累计获得层数」⇒ 呈现层应直接消费本聚合（同源 = 协议），
 * 引擎值只作无协议观测时的回落。
 */
let lastProtocolDevotions: { my?: Record<string, number>; enemy?: Record<string, number> } | null = null;

/** 面板/镜像取「协议奉献按侧累计」（null = 本局尚无任何侧别可证的观测）。 */
export function getProtocolDevotionsBySide(): { my?: Record<string, number>; enemy?: Record<string, number> } | null {
  return lastProtocolDevotions;
}

/**
 * 真值行**字段装配**纯函数（issue #187，2026-12-13 定因）——从
 * `flushEngineTruthInjection` 的 `rowsOf` 内联闭包抽出，逐字段等价，便于行为单测。
 *
 * 行始终携带完整字段（`hp` / `hpMax` / `energy` / 结构层字段）；**是否真的写 hp/energy
 * 由 wasm 侧按载荷顶层 `structural` 开关裁定**（issue #187 后续 · death_round 感知恢复）：
 * - 全量载荷：照旧全部写入；
 * - `structural: true` 载荷（收束 step 后让路）：跳过 hp/hpMax/energy 写入（保留引擎刚
 *   step 出的本回合结算值，避免滞后协议真值覆写 ⇒ 指纹 A→B→A），**仅**在行说活着
 *   （fainted=false）而引擎记着死、且 `death_round <= 载荷 turn`（F-136 假杀）时用该行
 *   hp/hpMax 恢复并解除阵亡。行里必须保留 hp/hpMax/energy 数值，恢复才有数据可用。
 */
export interface TruthRowParts {
  name: string;
  hp?: { hp: number; hpMax: number } | null;
  fainted: boolean;
  killerName?: string;
  index?: number;
  entityId?: number | null;
  traitName?: string | null;
  energy?: number;
  level?: number;
  effects?: Array<{ id: number; stacks: number; name: string }>;
  /** ADR-459 P2-1：技能回合态（冷却可用性 + 蓄力）协议真值。 */
  skillRuntime?: Record<string, unknown>;
}

/** 装配单只宠的真值行（键序与旧内联实现一致：sig 去重依赖 JSON.stringify 的键序）。 */
export function buildTruthRow(parts: TruthRowParts): Record<string, unknown> {
  return {
    name: parts.name,
    hp: parts.hp ? parts.hp.hp : -1,
    hpMax: parts.hp ? parts.hp.hpMax : -1,
    fainted: parts.fainted,
    ...(parts.killerName ? { killerName: parts.killerName } : {}),
    ...(parts.index !== undefined ? { index: parts.index } : {}),
    ...(parts.entityId != null ? { entityId: parts.entityId } : {}),
    ...(parts.traitName ? { traitName: parts.traitName } : {}),
    ...(typeof parts.energy === 'number' ? { energy: parts.energy } : {}),
    ...(typeof parts.level === 'number' ? { level: parts.level } : {}),
    ...(parts.effects && parts.effects.length > 0 ? { effects: parts.effects } : {}),
    ...(parts.skillRuntime ? { skillRuntime: parts.skillRuntime } : {}),
  };
}

/**
 * 协议真值 → 引擎注入。
 *
 * `structural = true`（issue #187 后续：death_round 感知恢复安全版）：载荷顶层带
 * `structural: true`，行仍带完整数值；wasm 侧不写 hp/hpMax/energy（让位给引擎刚结算的
 * 值），结构层字段（fainted / 出战名 / 等级 / 效果…）照常应用；F-136 假杀由引擎按
 * `death_round <= 载荷 turn` 恢复 hp 并解除阵亡。专给「收束驱动 `stepEngineBoth` 之后、
 * 协议真值滞后一拍」的收束点用（尾部 `flushEngineTruthNow(true, true)`）。
 */
function flushEngineTruthInjection(force = false, structural = false): void {
  try {
    // ADR-498 D2：回合内 hp/energy 真值已领先引擎 step（见 hpEnergyAheadOfStep 注释）⇒
    // 即使非 structural 调用也按 structural 发（只让位 hp/hpMax/energy），不更新全量 sig；
    // 否则 poll ⑥ 会在收束 step 前把本回合已结算 hp 写进引擎，step 再扣一次 ⇒ 双扣回跳。
    const deferHpEnergy = structural || hpEnergyAheadOfStep;
    if (truth.my || truth.enemy) {
      // 2026-10-15 unknown 桶防串侧：`unknown|名`（侧别不可解的死讯/击杀）在**两侧同名**
      // 时不得双侧判死/双侧套 killer（镜像局「双亡注入 → 命格扣穿 → 军师判终局」主嫌）。
      // 歧义即不注入只留痕（L1-019 不猜侧别）。
      const bothSideNames = new Set<string>(
        (truth.my?.rosterNames ?? []).filter((n) => (truth.enemy?.rosterNames ?? []).includes(n)),
      );
      const rowsOf = (t: ProtocolSideTruth | null, side: 'my' | 'enemy') => {
        const slotMap = side === 'my' ? engineSlotMap.my : engineSlotMap.enemy;
        return (t?.rosterNames ?? []).map((nm, slotIdx) => {
          const hp = sideScopedGet(hpByNameAll, side, nm);
          // F-43③b：击杀方名随行（簇 → 名）——wasm 注入据此走引擎规则源扣命格。
          // 2026-10-14：阵亡/击杀键带侧（镜像局同名互染曾致双亡注入、命格双杀、军师判终局）。
          const ambiguous = bothSideNames.has(nm);
          const kc = killerClusterByVictim.get(sideNameKey(side, nm))
            ?? (ambiguous ? undefined : killerClusterByVictim.get(sideNameKey('unknown', nm)));
          const killerName = kc != null ? clusterToName.get(kc) ?? '' : '';
          // ADR-132 P0-①：行锚 = 播种槽位映射（名字键失配时的回落；见 setEngineSlotMap）。
          const rowIndex = slotMap && slotMap[slotIdx] >= 0 ? slotMap[slotIdx] : undefined;
          // ADR-132 P2 · L4a（2026-10-16）：能量真值随行（et=1 f26 观测；缺省不覆盖——
          // wasm 侧钳制 0..=energy_cap）。长回合后引擎仿真能量漂移不再污染预估/军师。
          const energyNow = sideScopedGet(energyBySide, side, nm);
          // ADR-132 P2 · L4b（2026-10-16）：**印记账本随行**——该宠当前在场的协议效果
          //（effectId→stacks；wasm 侧按 base=id/10 查映射表：2032007 族=全技能能耗-层数，
          // 未映射族计数回执 = L4c 留痕面）。
          const fxLedger =
            sideScopedGet(activeEffectsByPet, side, nm) ??
            activeEffectsByPet.get(sideNameKey('unknown', nm)) ??
            undefined;
          const effectsNow = fxLedger
            ? [...fxLedger.entries()]
                .filter(([, st]) => st > 0)
                // 2026-10-20（ADR-170 P1,F-188）：随行**效果名**——wasm 侧据此把已注册
                // 特性名（恶魔的晚宴/偏振…）写入 trait_buffs/spec.trait_name，供伤害公式
                // 与信念反解消费（旧实现只给 id/stacks，能力等级之外全部 unmapped）。
                .map(([id, stacks]) => ({ id, stacks, name: effectDisplayName(id) }))
            : undefined;
          // 2026-12-23：协议宣告特性 > 图鉴静态反查（不死鸟定因：图鉴联立缺席时
          // 敌方特性从未入引擎，MCTS 对「保留 1 血」类特性推演系统性偏乐观）。
          const traitName = declaredTraitByPet.get(sideNameKey(side, nm)) ?? traitFor(nm);
          // ADR-338：协议等级真值随行（0x131a state.f91 当前有效等级）——wasm 侧写
          // `level_truth` 压过引擎规则通道，伤害预估按实际等级（冥古龙降级逐档下移）。
          // 缺省不带键（回落引擎三通道），与 energy 同款「只写观测值」口径。
          const levelNow = sideScopedGet(liveLevelByName, side, nm);
          // ADR-178：行级实例锚随行（0x132c 簇段解码 base+slot；缺席不带键）——
          // wasm 侧实体优先定位 + 无锚回填（同侧同名的 HP/阵亡写串由此分开）。
          const rowEntity = getRosterEntityBySlot(side, slotIdx);
          // issue #187 后续：行始终带 hp/hpMax/energy；structural 让路由载荷顶层开关
          // 交 wasm 单点裁定（skip 写入 + death_round 感知假杀恢复）。
          const skillRuntime = skillRuntimeForRow(side, nm);
          return buildTruthRow({
            name: nm,
            hp,
            fainted:
              protocolDeaths.has(sideNameKey(side, nm)) ||
              (!ambiguous && protocolDeaths.has(sideNameKey('unknown', nm))),
            killerName,
            index: rowIndex,
            entityId: rowEntity,
            traitName,
            energy: energyNow,
            level: levelNow,
            effects: effectsNow,
            skillRuntime,
          });
        });
      };
      // V47：随注入带**当前出战宠名**（引擎 `current_idx` 写回 ⇒ 技能伤害预估随换人走）。
      // ADR-082：出战名发**顶层** `activeNames`（旧形态双重不可达）。
      // 2026-10-18：旧名残留（lastCast 滞后于阵亡）在**阵亡登记点**清除（见
      // `clearStaleActiveOnDeath`）——此处不再按死亡表过滤（显式协议出战名含阵亡回合
      // 卡面出战，是引擎出战位不变量的一部分）。
      const myActive = truth.my?.activeName;
      const enemyActive = truth.enemy?.activeName;
      // ADR-132 P1b（2026-10-16）：**槽位权威出战位**——随载荷带播种槽位映射 + 协议名单槽位，
      // wasm 侧优先按槽位切 current_idx（绕开基名/形态名/昵称互不包含的名字失配）。
      const mySlot = truth.my?.activeSlot;
      const enemySlot = truth.enemy?.activeSlot;
      // ADR-178：出战实例锚（0x131a creature 出战观察）随载荷——wasm 侧实体权威切
      // current_idx（实体 > 名字 > 槽位），根修「引擎出战位与协议分叉」泄漏点。
      // ADR-452 S1（L1-020）：视觉零权级——不再因视觉近期活跃而丢弃协议实体锚。
      const myActiveEntity = getActiveCreatureEntity('my');
      const enemyActiveEntity = getActiveCreatureEntity('enemy');
      // ADR-390：协议奉献累计（未观测/侧别不可证 ⇒ null，不写引擎）。
      const protocolDevotions = protocolDevotionsBySide();
      lastProtocolDevotions = protocolDevotions;
      const detachNow = getProtocolDetachWindow();
      const detachChanged = (detachNow !== null) !== lastInjectDetachActive;
      // 2026-12-25 阵亡等换人 keepalive：逐拍计算（死亡撤销 / 换入观测到达即自动失效，
      // 协议出战名与 activeNames 同源）。
      const faintAwaitMy = computeFaintSwitchAwaitSide(
        awaitingFaintSwitch.my,
        truth.my?.activeName ?? '',
        protocolDeaths.has(sideNameKey('my', awaitingFaintSwitch.my ?? '')),
      );
      const faintAwaitEnemy = computeFaintSwitchAwaitSide(
        awaitingFaintSwitch.enemy,
        truth.enemy?.activeName ?? '',
        protocolDeaths.has(sideNameKey('enemy', awaitingFaintSwitch.enemy ?? '')),
      );
      const payload = {
        myIndex: 0,
        // issue #187 后续：structural 开关上行到载荷顶层（wasm 单点裁定 hp/hpMax/energy
        // 写入让路 + death_round 感知假杀恢复；全量载荷不带该键，sig 口径不变）。
        // ADR-498 D2：deferHpEnergy 含「回合内窗口自动降级」（hpEnergyAheadOfStep）。
        // 2026-12-24：协议脱离强制换人窗口（风隐等施放帧开启）⇒ 引擎建 protocol_detach
        // pending，让合法动作/军师/换人候选面板在我方选人窗口内立即工作；窗口关闭即不带
        // 该键，wasm 侧自动清理对应 pending（换人行到达时另有 active 变更清理路径）。
        ...(detachNow
          ? {
              detachForced: {
                side: detachNow.side,
                reason: detachNow.reason,
                bothSides: detachNow.bothSides,
                ...(detachNow.skillId != null ? { skillId: detachNow.skillId } : {}),
              },
            }
          : {}),
        ...(deferHpEnergy ? { structural: true } : {}),
        // 2026-12-25 阵亡等换人 keepalive：任一侧处于「阵亡且换入观测未到」即携带该键；
        // 两侧都退出窗口后本键缺席 ⇒ wasm 清理本路径 pending（协议出战名 = 换入已观测）。
        ...((faintAwaitMy || faintAwaitEnemy)
          ? {
              faintSwitchAwait: {
                ...(faintAwaitMy ? { my: faintAwaitMy } : {}),
                ...(faintAwaitEnemy ? { enemy: faintAwaitEnemy } : {}),
              },
            }
          : {}),
        sides: { my: rowsOf(truth.my, 'my'), enemy: rowsOf(truth.enemy, 'enemy') },
        ...(engineSlotMap.my || engineSlotMap.enemy
          ? { slotMaps: { my: engineSlotMap.my, enemy: engineSlotMap.enemy } }
          : {}),
        ...((mySlot != null && mySlot >= 0) || (enemySlot != null && enemySlot >= 0)
          ? {
              activeSlots: {
                ...(mySlot != null && mySlot >= 0 ? { my: mySlot } : {}),
                ...(enemySlot != null && enemySlot >= 0 ? { enemy: enemySlot } : {}),
              },
            }
          : {}),
        ...((myActive || enemyActive)
          ? {
              activeNames: {
                ...(myActive ? { my: myActive } : {}),
                ...(enemyActive ? { enemy: enemyActive } : {}),
              },
            }
          : {}),
        ...((myActiveEntity != null || enemyActiveEntity != null)
          ? {
              activeEntities: {
                ...(myActiveEntity != null ? { my: myActiveEntity } : {}),
                ...(enemyActiveEntity != null ? { enemy: enemyActiveEntity } : {}),
              },
            }
          : {}),
      // ADR-390：协议奉献累计（按侧；只带已观测且侧别可证的 target 聚合）。
      ...(protocolDevotions ? { devotions: protocolDevotions } : {}),
      // ADR-429 批3：**回合合成键**——引擎 turn 语义 =「已执行完的回合数 + 1」，即
      // 「下一步要执行的回合指针」（与 Android 载荷同契约；wasm 侧只进不退，未收束不带键）。
      // ★ 2026-12-02 实机定因（军师整局停发）：旧值 `roundNo + 1` 是**执行后**的指针，
      // 而本注入在收束驱动 `stepEngineBoth` **之前**执行（flush 先注入真值再 step）——
      // 收束 R 时引擎还没执行 R，其 turn 本应是 R；注入先把 turn 抬到 R+1，随后 step 再 +1
      // ⇒ 引擎恒比协议多 1（实机 15:50:50 `R1 bothActed 引擎 2→3`、15:54 `引擎9/协议7`），
      // Rust `desync_guard` 归一后 Δ=1 连续命中 ⇒ 粘性降级「本局军师停发」。
      // 正确口径：合成键 = **最后已收束回合**（= 引擎应立即执行的回合），执行推进交给 step。
      ...(truth.roundNo > 0 ? { turn: truth.roundNo } : {}),
      // ADR-429 批3：**天气合成键**——账本 weather 块原样（key 为 weather_key 单源产物；
      // 未建模 key 由 wasm 单点拒写，不猜）。跨局边界：账本随新局 reset，天气缺席 =
      // 不带键（引擎保持，开局 0x1316 init 天气会覆盖）。
      ...(protocolWeatherTruth()),
      };
      const sig = JSON.stringify(payload);
      // 2026-10-20（F-136 根因）：**协议内容未变 ≠ 引擎态未变**。旧实现按载荷签名去重，
      // 引擎 step 之后（影子仿真重复结算 322 伤害把乌拉塔打死）协议载荷与上拍完全相同 ⇒
      // 注入被整段跳过 ⇒ 假阵亡/假 0 血在面板滞留到下一次协议事件（本局 27s）。
      // force = 引擎刚推进/刚自演化后的强制回灌（内容不变也要写回），由 flushEngineTruthNow(true)
      // 在每次引擎 step 后调用。
      if ((force || sig !== lastInjectSig || detachChanged) && payload.sides.my.length + payload.sides.enemy.length > 0) {
        if (!engineInjector) {
          const msg = '引擎真值注入跳过：注入器未注册（wasm 属主窗口未加载 mirror）';
          if (!injectFailLogged.has(msg)) {
            injectFailLogged.add(msg);
            diagLog('proto-truth', msg);
          }
        } else {
          try {
            const out = engineInjector(JSON.stringify(payload));
            // ★ issue #187 / 后续：structural 注入**不更新全量 sig**——载荷带 `structural:true`
            // 键与全量形态不同；若让它覆盖 lastInjectSig，收束后 2s 的常规全量注入会因
            // 「sig 变了」把**尚未更新的旧 hp 行**整批写回，回退只是延迟复发。全量去重只对
            // 全量内容比较：协议真值行真的变化（sig 变）才再次注入。
            if (!deferHpEnergy) lastInjectSig = sig;
            lastInjectDetachActive = detachNow !== null;
            // ADR-171：回执里的未映射效果 id 入机制缺口台账（报错快照自动携带）。
            try {
              const receipt = out ? (JSON.parse(out) as Record<string, unknown>) : null;
              if (receipt) recordUnmappedEffects(receipt.effectsUnmappedIds);
            } catch {
              /* 回执非 JSON（旧产物）不阻断注入 */
            }
            // 注入即刷新引擎视图（阵亡/HP/出战位在面板同帧可见；不刷新 = 黑匣子「阵亡漏显」）。
            try { engineSnapshotRefresher?.(); } catch { /* 视图刷新失败不阻断注入 */ }
            diagLog('proto-truth', `引擎真值注入：${out}（名单/HP/阵亡/出战名 → 会话）${deferHpEnergy ? '（structural：hp/energy 让位，假杀按 death_round 恢复）' : ''}`);
          } catch (e) {
            const msg = `引擎真值注入失败（fn 抛错）：${String(e)}`;
            if (!injectFailLogged.has(msg)) {
              injectFailLogged.add(msg);
              diagLog('proto-truth', msg);
            }
          }
        }
      }
    }
  } catch (e) {
    const msg = `引擎真值注入通道异常：${String(e)}`;
    if (!injectFailLogged.has(msg)) {
      injectFailLogged.add(msg);
      diagLog('proto-truth', msg);
    }
  }
}

// ── 机制覆盖台账（2026-10-20 · ADR-171）────────────────────────────────────────
//
// 用户口径：「某一回合有问题点报错即可，不要一直文字反馈」。引擎回执里的
// `effectsUnmappedIds` 逐条记录「协议看到、引擎没实现」的效果 id——把它累积成
// 覆盖率台账并随报错快照上传，机制缺口就能从**实机对局自动汇总**，不再靠人肉描述。
// 键 = id×侧（不同宠物携带同一效果合并；pets 保留来源以便定位是哪只）。

export interface UnmappedEffectObservation {
  id: number;
  base: number;
  name: string;
  side: 'my' | 'enemy';
  stacks: number;
  pets: string[];
  firstSeenAt: string;
  lastSeenAt: string;
}

const unmappedEffectLedger = new Map<string, UnmappedEffectObservation>();

/** 合并一批引擎回执里的未映射效果（同 id×侧去重；名称/宠物/层数取并集）。 */
function recordUnmappedEffects(rows: unknown): void {
  if (!Array.isArray(rows)) return;
  const now = new Date().toISOString();
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const id = typeof r.id === 'number' ? r.id : 0;
    if (!id) continue;
    const side: 'my' | 'enemy' = r.side === 1 ? 'enemy' : 'my';
    const key = `${id}:${side}`;
    const pet = typeof r.pet === 'string' ? r.pet : '';
    const name = typeof r.name === 'string' ? r.name : '';
    const stacks = typeof r.stacks === 'number' ? r.stacks : 1;
    const prev = unmappedEffectLedger.get(key);
    if (prev) {
      prev.lastSeenAt = now;
      prev.stacks = Math.max(prev.stacks, stacks);
      if (name && !prev.name) prev.name = name;
      if (pet && !prev.pets.includes(pet)) prev.pets.push(pet);
    } else {
      unmappedEffectLedger.set(key, {
        id,
        base: typeof r.base === 'number' ? r.base : Math.floor(id / 10),
        name,
        side,
        stacks,
        pets: pet ? [pet] : [],
        firstSeenAt: now,
        lastSeenAt: now,
      });
      // 首见即日志留痕（机制缺口不再静默；后续同一 id 不刷屏）。
      diagLog(
        'proto-truth',
        `[机制缺口] 未映射效果 #${id}${name ? `（${name}）` : ''} 侧=${side}${pet ? ` 宠物=${pet}` : ''} 层=${stacks}`,
      );
    }
  }
}

/** 本局至今未映射效果覆盖台账（报错快照/日志消费；只读拷贝）。 */
export function getUnmappedEffectsReport(): UnmappedEffectObservation[] {
  return [...unmappedEffectLedger.values()].map((v) => ({ ...v, pets: [...v.pets] }));
}

/** 会话边界（新局/结算）清空机制缺口台账——只反映本局。 */
export function resetUnmappedEffectsReport(): void {
  unmappedEffectLedger.clear();
}

/** 机制缺口的一行摘要（报错 summary 用；无缺口返回空串）。 */
export function unmappedEffectsSummary(): string {
  const rows = getUnmappedEffectsReport();
  if (rows.length === 0) return '';
  return rows
    .slice(0, 12)
    .map((r) => `#${r.id}${r.name ? `(${r.name})` : ''}×${r.pets.length || 1}`)
    .join('、');
}

/**
 * ADR-132 P0-②（2026-10-16）：**即时注入出口**——阵亡消化 / 换人观测到达后立即调用，
 * 不再等 3s 轮询 ⑥（军师建议与预估在阵亡同帧后即基于新出战位，消除「推荐已亡宠技能」
 * 的窗口）。内部签名去重（内容不变零开销，L1-015）。
 *
 * `structural = true`：只灌结构字段（hp/hpMax/energy 让位给引擎刚结算的值，假杀按
 * `death_round` 恢复），供收束驱动 `stepEngineBoth` 之后的强制回灌用，见 issue #187 及后续。
 */
export function flushEngineTruthNow(force = false, structural = false): void {
  flushEngineTruthInjection(force, structural);
}

/**
 * ADR-132 P0-①（2026-10-16）：**引擎即时改名**——显式改名对（首发确认/改名/形态修正 * 金标准回注）。引擎侧只改名字 + 登记旧名台账（同实例改名 ≠ 换人：槽位/HP/命格/状态
 * 不动），台账供后续名字查询（含出战位注入）O(1) 回落。幂等（旧名已不在 ⇒ 计 miss，
 * 不报错）。返回引擎回执串（`{"applied":..,"renamed":..,"renameMisses":..}`；注入器
 * 缺席/异常返回 null——调用方据此留痕）。
 */
export function flushEngineRenames(
  side: 'my' | 'enemy',
  pairs: Array<{ old: string; new: string }>,
): string | null {
  const clean = pairs.filter((p) => p.old && p.new && p.old !== p.new);
  if (clean.length === 0) return null;
  if (!engineInjector) return null;
  try {
    return engineInjector(JSON.stringify({ myIndex: 0, renames: { [side]: clean } }));
  } catch (e) {
    const msg = `引擎改名注入失败（fn 抛错）：${String(e)}`;
    if (!injectFailLogged.has(msg)) {
      injectFailLogged.add(msg);
      diagLog('proto-truth', msg);
    }
    return null;
  }
}
/**
 * V53：各侧最近施放簇（出战位占位——**派生已挂起**：et=1 字段语义被用户手动记录证伪，
 * 待 0x1324 滚动帧离线对表后恢复写入；当前恒空 = 诚实无出战位）。
 */
const lastCasterCluster: { my?: number; enemy?: number } = {};
/** V53：施放原始观测去重（`ordinal:actor:target:skill`；仅日志对表用，不驱动任何派生）。 */
const observedCasts = new Set<string>();
/** 实体 id → {名, 侧}（阵亡归属；来自 0x132c roster 的 entity 字段）。 */
const entityToPet = new Map<number, { name: string; playerId: number }>();
/**
 * 簇 → 已知技能 id 集合（**跨帧累积**；0x131a 每帧只带当回合出战精灵的池，
 * 累积后即可由「施放技能 id」反查**是哪个簇（=哪只精灵）在施放**）。
 */
const clusterSkillIds = new Map<number, Set<number>>();
/**
 * 2026-10-19（用户实机：进化后显示全量 7 技）：**实际施放观测**技能集（展示面用）。
 *
 * 区分三个集合：
 * - `clusterSkillIds` = 0x131a 池全量（学习面 7 技，仅用于归属判定，**禁止上屏**）；
 * - `clusterEquippedIds` = f25 槽 1..4 **携带**（配置的 4 技，展示主体）；
 * - `clusterCastSkillIds` = 实际施放过的 skillId（敌方防御/状态技揭示的唯一来源）。
 *
 * 展示面 = 携带 4 技 ∪ 实际施放观测（同名保留携带项）；绝不再并全量池。
 */
const clusterCastSkillIds = new Map<number, Set<number>>();
/**
 * ★ ADR-379（局27 G27-3/G27-8）：**按「施放宠名」的施放观测账本**（侧别 + 名键）。
 *
 * 为什么要有它：`clusterCastSkillIds` 以簇号为键，可敌方 0x131a 池结构上不下发
 * （CORR-RECOG-061 / ADR-369）⇒ 敌 creature 未绑簇名时 `skillsFaceCluster = 0` ⇒
 * ADR-370 锚定**整局不触发**，f12 混合面原样上屏且观测技进不了面。名字是协议归属层
 * 已定案的事实（`who.pet`/`petFinal`），与簇是否可解无关 ⇒ 无簇时用它做锚定键。
 *
 * 只收 et=1 技能施放（特性不算携带面），随新对局清空（与其余簇账本同拍）。
 */
const castSkillIdsByPetName = new Map<string, Set<number>>();

/** 账本键：侧别 + 名归一（与 roster/白名单同口径）。 */
function castLedgerKey(side: 'my' | 'enemy', name: string): string {
  return `${side}|${nameKey(resolvePetNameForSide(name, side))}`;
}

/** 记一次「该宠施放了该技能」（幂等；名未知不记——空名会串所有无名施放）。 */
function noteCastSkillForPet(side: 'my' | 'enemy', name: string, skillId: number): void {
  if (!name || !(skillId > 0)) return;
  const key = castLedgerKey(side, name);
  const set = castSkillIdsByPetName.get(key) ?? new Set<number>();
  set.add(skillId);
  castSkillIdsByPetName.set(key, set);
}

/**
 * 取「该宠施放过的技能 id」（按首次施放序）——**精确名键优先，未命中再按同宠身份扫描**
 * （昵称↔物种、进化前后名用 `samePetIdentity` 桥，与其余身份判定同源）。
 */
function castSkillIdsForPetName(side: 'my' | 'enemy', name: string): number[] {
  if (!name) return [];
  const exact = castSkillIdsByPetName.get(castLedgerKey(side, name));
  if (exact) return [...exact];
  const prefix = `${side}|`;
  const out: number[] = [];
  for (const [key, set] of castSkillIdsByPetName) {
    if (!key.startsWith(prefix)) continue;
    const pet = key.slice(prefix.length);
    if (!pet || !samePetIdentity(pet, name)) continue;
    for (const id of set) if (!out.includes(id)) out.push(id);
  }
  return out;
}
/** 用户口径 2026-10-13：簇 → **携带 4 技**（0x131a f44 槽位 1..4 真值）——面板显示源；
 *  空 = 槽位信息缺席（旧帧）⇒ 显示回落全量学习面（不猜）。 */
const clusterEquippedIds = new Map<number, number[]>();
/**
 * 2026-11-10（用户报障：借用槽累积）：簇 → **最新变形结果技 id**（借用/复写/取念随机到的技）。
 * 变形槽语义 = 当前随机技**替换**变形技本体（每回合变，用户口径）；历史随机技不占槽。
 * 写入点：et=1 施放观测（携带面含变形技且施放技不在携带面 ⇒ 变形结果）。
 * 键 = 簇（与 equipped 同空间），新对局重置。
 */
const clusterMorphLatest = new Map<number, number>();

/**
 * ★ ADR-363（2026-11-19）：随机/变形技（借用/复写/取念/巧变）的**按侧启用状态与
 * 当前随机结果**——3×3 九格的两个交互格（随机范围/本回合）消费（三页重构 §3.2）。
 *
 * 两路证据（都不猜）：
 * - 携带面含变形技本体（`MORPH_SKILL_IDS`）⇒ 该侧有随机技机制；
 * - `clusterMorphLatest` 有该侧条目 ⇒ 已观测到随机结果（`currentRoll`）。
 * 旧壳无数据 ⇒ 全 false / null（交互格显示「未观测随机技」并禁用）。
 */
export function getMorphInfoBySide(): {
  my: { observed: boolean; currentRoll: string | null };
  enemy: { observed: boolean; currentRoll: string | null };
} {
  const out = {
    my: { observed: false, currentRoll: null as string | null },
    enemy: { observed: false, currentRoll: null as string | null },
  };
  for (const [cluster, ids] of clusterEquippedIds) {
    if (!ids.some((id) => MORPH_SKILL_IDS.has(id))) continue;
    const side = sideOfClusterTruth(cluster);
    if (side === 'my' || side === 'enemy') out[side].observed = true;
  }
  for (const [cluster, skillId] of clusterMorphLatest) {
    const side = sideOfClusterTruth(cluster);
    if (side === 'my' || side === 'enemy') {
      out[side].observed = true;
      out[side].currentRoll ??= skillById.get(skillId)?.name ?? PROTOCOL_BUILTIN_SKILL_NAMES[skillId] ?? null;
    }
  }
  return out;
}

/**
 * ★ ADR-377 G27-2（2026-11-21 用户报障「深蓝鲸带着裘卡的毒囊」·登记项证伪 + 呈现补丁）：
 * **该宠变形槽来源**（借用/复写/取念 → 本回合随机到的队友技能）。
 *
 * 数据侧无串宠：0x131a creature state 动态栏在**同一 slot** 同时下发变形技本体（state=5）
 * 与随机结果（实测 seq=262 深蓝鲸 slot3 = 借用(7020840) + 毒囊(7120090)；seq=273 同槽
 * 滚成 重金属粉尘(7120290)）——即「借用」按技能描述「每回合随机变成己方队伍中其他精灵
 * 的技能」合法抽到队友技（毒囊=裘卡携带、重金属粉尘=403 簇携带）。
 * 面板把该格当普通携带技上屏且无来源标注 ⇒ 用户读作串宠。本查询只提供**呈现标注**
 * 素材（零权级：不写任何真值字段，L1-020 同款纪律）。
 *
 * 返回 null = 该宠携带面无变形技 / 携带面未知（不猜，L1-019）。
 */
export interface ProtocolMorphSlotInfo {
  morphId: number;
  morphName: string;
  /** 本回合随机结果（动态栏最后一个非携带非变形技；null = 本帧未下发/未抽到）。 */
  rollId: number | null;
  rollName: string | null;
  /** 变形技技能表描述（呈现提示文案用；缺省空串——不编造规则文本）。 */
  ruleText: string;
}

export function getProtocolMorphSlotInfo(
  side: 'my' | 'enemy',
  pet: string,
): ProtocolMorphSlotInfo | null {
  if (!pet) return null;
  const carried = equippedIdsForPet(side, pet);
  if (!carried || carried.size === 0) return null;
  const dyn = activeDynamicSkills[side];
  // 动态栏按「侧 + 出战名」落账 ⇒ 只有当前出战宠有随机结果；替补/换人后旧栏不算（不猜）。
  const dynIds = dyn.name && samePetIdentity(dyn.name, pet) ? dyn.ids : [];
  const slot = morphSlotOf(dynIds, [...carried]);
  if (!slot) return null;
  const nameOf = (id: number): string =>
    PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? skillById.get(id)?.name ?? '';
  return {
    morphId: slot.morphId,
    morphName: nameOf(slot.morphId) || `#${slot.morphId}`,
    rollId: slot.rollId,
    rollName: slot.rollId != null ? nameOf(slot.rollId) || `#${slot.rollId}` : null,
    ruleText: skillById.get(slot.morphId)?.description ?? '',
  };
}
/**
 * 2026-10-20（用户反馈「赋予效果用技能是什么莫名其妙的技能」）：协议 7000012..7000139
 * 是**内部动作码**（赋予效果用技能/等待/逃跑/…），不是可携带技能；`skill_id_alias.json`
 * 把它们统一命名成「赋予效果用技能」后混进动态技能栏/引擎技能面（实机乌拉塔 5 技首行）。
 * 展示面统一剔除；7000010=聚能、7000140+ 才是真实通用技，保留。
 */
const INTERNAL_ACTION_SKILL_ID_MIN = 7000012;
const INTERNAL_ACTION_SKILL_ID_MAX = 7000139;
const PLACEHOLDER_SKILL_NAMES = new Set(['赋予效果用技能', '？？？', '文本待补充', '撞击']);
function isPlaceholderSkillDisplay(id: number): boolean {
  if (id >= INTERNAL_ACTION_SKILL_ID_MIN && id <= INTERNAL_ACTION_SKILL_ID_MAX) return true;
  const name = PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? skillById.get(id)?.name ?? '';
  return PLACEHOLDER_SKILL_NAMES.has(name);
}

/**
 * 2026-10-19：**展示面技能 id**（单一实现）——携带 4 技 ∪ 实际施放观测。
 * 全量池 `clusterSkillIds` 仅供归属判定，任何 UI/引擎技能面回写都走本函数。
 */
function displaySkillIdsForCluster(cluster: number): number[] {
  const equipped = (clusterEquippedIds.get(cluster) ?? []).filter((id) => !isPlaceholderSkillDisplay(id));
  const castObserved = [...(clusterCastSkillIds.get(cluster) ?? [])].filter(
    (id) => !isPlaceholderSkillDisplay(id),
  );
  // 2026-11-04（CORR-BATTLE-052）：**不再做「携带 ∪ 施放」并集**。
  // 携带面是确定的 ≤4 技；施放观测属行动史。旧并集会让面板技能区随战斗越长越多
  // （实机伊兰亚龙 4 携带 + 1 观测 = 5 技 → 用户报「没带的技能在显示」）。
  // 现口径：有携带面只给携带面（≤4）；携带面缺席才退回观测面（≤4）。
  // 例外见下方 evolved：进化形态 4+3=7 技是**运行时真实面**（F-146 用户口径），不在本约束内。
  // 2026-11-10（用户报障：借用槽恒占 + 随机技累积占槽）：携带面含变形技（借用/复写/取念）
  // ⇒ 变形槽展示**当前随机技**（clusterMorphLatest，施放观测写入）；未观测保留本体占位。
  // morphSkillSlots 单测锁定语义；非变形携带面不受影响。
  const equippedFace =
    equipped.length > 0 ? replaceMorphSlotInCarried(equipped.slice(0, 4), clusterMorphLatest.get(cluster)) : [];
  const merged = equippedFace.length > 0 ? equippedFace : castObserved.slice(0, 4);
  // 2026-10-20（F-146 用户口径）：**进化形态**在游戏内可用技能 = 携带 4 + 进化追加 3（实机 7 技）。
  // 旧口径只回写「携带 ∪ 施放」⇒ 进化后引擎技能面仍 4 技、面板「进化新增」整块消失
  //（实机：独角兽用进化之力后 7 技、我方技能仍 4 技）。未进化保持旧口径（学习面 7 技只作
  // 归属判定，不上屏——2026-10-19 用户口径）。顺序 = 携带 4（槽序在前）+ 池内追加。
  const name = clusterToName.get(cluster) ?? '';
  const sideOf = sideOfClusterTruth(cluster);
  const evolved =
    !!name
    && (sideOf === 'my' || sideOf === 'enemy')
    && petEvolutionOriginalNames(sideOf, name).length > 0;
  if (evolved) {
    const out = [...merged];
    for (const id of clusterSkillIds.get(cluster) ?? []) {
      if (out.length >= 7) break;
      if (isPlaceholderSkillDisplay(id)) continue;
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }
  return merged;
}
/** 簇 → 持有者 playerId（归属侧别）。 */
const clusterOwner = new Map<number, number>();
/** 精灵名 → 形态名（0x132c confId 反查；**跨帧累积**，供无 roster 分组的一侧也能带形态）。 */
const nameToFormAll = new Map<string, string>();
/** 图鉴特性展示名（键 `宠名|形态名` 精确 + 宠物名回落；2026-10-14 状态栏特性族，展示级）。 */
const traitByNameAll = new Map<string, string>();

/**
 * 镜像局同名键隔离（2026-10-14 实机批 item5/8/11 根因）：同名宠物可两侧共存（实机局
 * 双方各一只「加油蟹」），**裸名字键跨侧互相覆盖** ⇒ 敌方阵亡 hp=0 写穿我侧同名宠物
 * （场面/存活双双误判双亡）；`writeProtocolHp` 旧实现还显式把值写进两侧 DTO（泄漏放大器）。
 * 血量/形态两张表的键统一带侧前缀（`my|名` / `enemy|名`；侧别不可解时 `unknown|名`，
 * 读取侧回落——L1-019 不猜侧别）。energyByName/statBuffStacks/activeEffectsByPet 同类
 * 缺陷登记 DBT-PROTO-016（同批收口）。
 */
const sideNameKey = (side: 'my' | 'enemy' | 'unknown', name: string) => `${side}|${name}`;

/** 侧别限定读取：先精确侧，再 unknown 桶回落（解码缺席帧的旧写入）。 */
function sideScopedGet<T>(map: Map<string, T>, side: 'my' | 'enemy', name: string): T | undefined {
  return map.get(sideNameKey(side, name)) ?? map.get(sideNameKey('unknown', name));
}

/**
 * 2026-10-18（血量/能耗串侧兜底）：簇段侧别不可解时，若该名字在**一侧名单中唯一**
 * 则用该侧（名字是强键，不猜镜像同名——两侧都有则仍 unknown）。用于 HP/能量/效果
 * 写面与协议技能池侧别；镜像同名（双方乌拉塔）保持 unknown，不互相覆盖。
 */
function uniqueSideForName(name: string): 'my' | 'enemy' | 'unknown' {
  const key = nameKey(resolvePetName(name));
  if (!key) return 'unknown';
  const has = (side: ProtocolSideTruth | null): boolean =>
    (side?.rosterNames ?? []).some((n) => !!n && nameKey(resolvePetName(n)) === key);
  const inMy = has(truth.my);
  const inEnemy = has(truth.enemy);
  if (inMy && !inEnemy) return 'my';
  if (!inMy && inEnemy) return 'enemy';
  return 'unknown';
}

/** 侧别兜底：段解码优先，名字唯一侧次之，否则 unknown（L1-019 不猜）。 */
function resolveSideForName(
  side: 'my' | 'enemy' | 'unknown',
  name: string,
): 'my' | 'enemy' | 'unknown' {
  return side !== 'unknown' ? side : uniqueSideForName(name);
}
/* ══ ADR-260 P1：对局真相快照（Rust BattleTruth reducer 单源；TS 只读不推导）══ */
interface TruthActiveSnap {
  pet: string;
  confirmed: boolean;
  source: string;
  /** ADR-444 D1.4：名单槽 0..5（供给/随机/未锚定 ⇒ null）。 */
  slot?: number | null;
  entity?: number | null;
  cluster?: number | null;
  evidence?: string;
  atUsec?: number;
  reason?: string | null;
  nonMain?: boolean;
}
export interface TruthSnapshot {  /** ADR-452 S2-b：契约版本（3 = S2-b）。 */
  schemaVersion?: number;
  /** ADR-452 S2-b：真相版本化键（epoch+version+turn；派生缓存失效用）。 */
  inputHash?: string;
  /** ADR-452 S2-b：快照生成时刻（usec；0 = 未知）。 */
  snapshotAtUsec?: number;
  epoch: number;
  roster: Array<{
    name: string;
    form?: string;
    cluster?: number;
    entity?: number;
    side?: 'my' | 'enemy';
    slot?: number | null;
    role?: 'main' | 'supply' | 'random';
  }>;
  /** ADR-444 D1.2：每侧恒 6 槽视图（空槽 pet=null）。 */
  slots?: {
    my: Array<{ slot: number; pet: TruthSnapshot['roster'][number] | null }>;
    enemy: Array<{ slot: number; pet: TruthSnapshot['roster'][number] | null }>;
  };
  /** ADR-444 D1.2：未锚定行（slot=None；不进 SlotFact）。 */
  unanchored?: Array<{ side: 'my' | 'enemy'; name: string; entity?: number; cluster?: number; role?: string }>;
  active: {
    my: TruthActiveSnap;
    enemy: TruthActiveSnap;
  };
  deaths: Array<{ pet: string; side: 'my' | 'enemy'; kind: string; reviveSuspect?: boolean }>;
  hp: Array<{ side: 'my' | 'enemy'; pet: string; hp: number; hpMax: number }>;
  turns: Array<{ turn: number; firstSeenUsec: number; nextFirstSeenUsec?: number | null }>;
  currentTurn: number | null;
  /** ADR-454 D4：每条面带 side；旧快照（schemaVersion<4）无 side ⇒ 不可用（禁止按名回落）。 */
  skillFaces: Array<{ side?: 'my' | 'enemy'; pet: string; cluster: number; ids: number[]; source: string; confirmed: boolean }>;
  /** ADR-452 S1：视觉冲突账本（只读；不得据此改任何字段）。 */
  visionConflicts?: Array<{
    field: string;
    side: 'my' | 'enemy';
    proposed?: string;
    detail?: string;
    atUsec: number;
  }>;
  /** ADR-452 S2-a：死亡身份二义（只读；不进 deaths）。 */
  deathUnconfirmed?: Array<{
    myId: number;
    enemyId: number;
    ownerId?: number | null;
    targetSide?: number | null;
    atUsec: number;
  }>;
  /** ADR-444 D1.1/D1.2：身份/槽冲突留痕（机读）。 */
  conflicts?: string[];
  /** ADR-454 D9：每局侧别审计（身份来源/槽锚/同名碰撞/跨侧面拒绝）。 */
  sideAudit?: {
    myPlayerId: number | null;
    sideSource: string | null;
    mySlots: number;
    enemySlots: number;
    myUnanchored: number;
    enemyUnanchored: number;
    sameName: Array<{ name: string; mySlot: number; enemySlot: number }>;
    faceSideRejects: number;
    slotConflicts: number;
  };
}
let truthSnap: TruthSnapshot | null = null;
let truthSnapEpoch = -1;
/** ★ ADR-441 / C2：最近一次 Rust 真相快照读取时刻（ms；0 = 尚未读取）。 */
let truthSnapAt = 0;
/** ADR-452 S2-a：死亡二义留痕签名（变化才打，防 3s 轮询刷屏）。 */
let lastDeathUnconfirmedSig = '';

/** 出战名新鲜度合并用：Rust 真相快照的读取时刻（见 `activeTruthMerge.ts`）。 */
export function getTruthSnapshotAt(): number {
  return truthSnapAt;
}

/** ADR-452 S4：P 层快照身份（派生块 basedOn/stale 判定用；无快照 = epoch 0/空哈希）。 */
export interface TruthSnapshotIdentity {
  epoch: number;
  turn: number | null;
  inputHash: string;
  snapshotAtUsec: number | null;
}

/** 当前 P 层快照身份（只读；派生计算据此标 basedOn/stale）。 */
export function getTruthSnapshotIdentity(): TruthSnapshotIdentity {
  return {
    epoch: truthSnap?.epoch ?? 0,
    turn: truthSnap?.currentTurn ?? null,
    inputHash: truthSnap?.inputHash ?? '',
    snapshotAtUsec: typeof truthSnap?.snapshotAtUsec === 'number' ? truthSnap.snapshotAtUsec : null,
  };
}

/** 拉取 Rust 真相快照并在**单点**合并进既有消费面（死亡→protocolDeaths；HP→hpByNameAll）。 */
async function pollBattleTruthSnapshot(): Promise<void> {
  try {
    const raw = await invoke<string>('assistant_battle_truth_snapshot');
    if (!raw || raw === '{}') return;
    const snap = JSON.parse(raw) as TruthSnapshot;
    if (snap.epoch !== truthSnapEpoch) {
      truthSnapEpoch = snap.epoch;
      diagLog('proto-truth', `[真相快照] 新对局 epoch=${snap.epoch} roster=${snap.roster.length} 只`);
    }
    truthSnap = snap;
    // ★ ADR-441 / C2：记录读取时刻——TS 协议观察晚于它才允许压过 Rust 名。
    truthSnapAt = Date.now();
    // 死亡合并（Rust 终态 → 显示/注入同源）：death_atom 终态 + hp_zero 弱判均入册；
    // hp_zero 被 Rust 撤销（存活证据：化茧免死/退化、HP>0、出手、换人）后从快照消失，
    // 此处同步撤销 protocolDeaths 里的对应键。
    const snapDeathKeys = new Set<string>();
    for (const d of snap.deaths) {
      const key = sideNameKey(d.side, d.pet);
      snapDeathKeys.add(key);
      // 2026-12-02 黑匣子：死亡原子后观测 HP>0（`revive_suspect`）——假死/复活候选。
      // 死亡终态仍保留（不改行为）；本条只留痕，供黑匣子 diff 显性化。
      if (d.reviveSuspect && !deathHpConflictKeys.has(key)) {
        deathHpConflictKeys.add(key);
        deathHpConflicts += 1;
        diagLog(
          'proto-truth',
          `[death_hp_conflict] ${d.side === 'my' ? '我方' : '敌方'} ${d.pet}：death_atom 后观测 HP>0（假死/复活可疑；死亡登记保持终态）`,
        );
      }
      if (!protocolDeaths.has(key)) {
        protocolDeaths.add(key);
        snapshotDeathKeys.add(key);
        diagLog('proto-truth', `[真相快照·死亡] ${d.side === 'my' ? '我方' : '敌方'} ${d.pet}（${d.kind}${d.reviveSuspect ? '·revive_suspect' : ''}）`);
      }
    }
    for (const key of [...snapshotDeathKeys]) {
      if (snapDeathKeys.has(key)) continue;
      snapshotDeathKeys.delete(key);
      if (protocolDeaths.delete(key)) {
        const bar = key.indexOf('|');
        diagLog(
          'proto-truth',
          `[真相快照·死亡撤销] ${key.slice(0, bar) === 'my' ? '我方' : '敌方'} ${key.slice(bar + 1)}（hp_zero 弱判被存活证据撤销）`,
        );
      }
    }
    // HP 合并（battle_attr[1]/[25] 直读；死亡终态=0 已在 Rust 归零）。
    for (const h of snap.hp) {
      if (h.hpMax > 0) {
        const hpKey = sideNameKey(h.side, h.pet);
        const snapPrev = lastSnapshotHpByKey.get(hpKey);
        hpByNameAll.set(hpKey, { hp: h.hp, hpMax: h.hpMax });
        lastSnapshotHpByKey.set(hpKey, { hp: h.hp, hpMax: h.hpMax });
        // ADR-498 D2：快照 hp 相对**上一次快照值**变化（= 回合内新观测，含首轮 roundNo=0
        // 期间的快照独有路径）⇒ 开窗；首见（开局播种/初始校准）不入窗。
        // 不与 hpByNameAll 比：132c roster 每拍无条件回写 hpByNameAll，会让「每拍变更」
        // 误开窗并永不关闭。
        if (snapPrev && (snapPrev.hp !== h.hp || snapPrev.hpMax !== h.hpMax)) {
          markHpEnergyTruthChanged();
        }
      }
    }
    // ADR-452 S2-a：死亡二义只留痕（不写 protocolDeaths）；签名变化才打。
    const unconfirmed = snap.deathUnconfirmed ?? [];
    const unSig = unconfirmed
      .map((u) => `${u.myId}/${u.enemyId}/${u.ownerId ?? '-'}/${u.targetSide ?? '-'}`)
      .join('|');
    if (unSig !== lastDeathUnconfirmedSig) {
      lastDeathUnconfirmedSig = unSig;
      if (unconfirmed.length > 0) {
        diagLog(
          'proto-truth',
          `[death-unconfirmed] ${unconfirmed.length} 条（判别器不足/候选冲突，未写 deaths）：${unSig}`,
        );
      }
    }
  } catch {
    /* 旧壳无该命令：静默（快照消费是增量权威，缺席不阻断既有链） */
  }
}

/** 面板真值缺口（P2.3d）：来自 Rust `panel_snapshot/v1` 的 gaps（机读码）。 */
let panelSnapshotGaps: string[] = [];

/** 每槽技能面来源（`PanelSnapshot.skillsKind`；槽 1..6 → carried/pool/engine/assumed/none）。 */
let panelSkillsKind: { my: Record<number, string>; enemy: Record<number, string> } = { my: {}, enemy: {} };

function skillsKindOf(side: unknown): Record<number, string> {
  const out: Record<number, string> = {};
  const slots = (side as { slots?: Array<{ slot?: number; skillsKind?: string }> } | null)?.slots;
  if (!Array.isArray(slots)) return out;
  for (const row of slots) {
    const slot = Number(row?.slot);
    const kind = row?.skillsKind;
    if (Number.isInteger(slot) && slot >= 1 && slot <= 6 && typeof kind === 'string' && kind) {
      out[slot] = kind;
    }
  }
  return out;
}

/**
 * 拉取面板真值快照的缺口与技能面来源（每拍一次；失败/旧壳 ⇒ 清空，不阻断既有链）。
 *
 * 为什么只取这两项：完整快照的字段级渲染是 P2.3d 后续批次；**先把「为什么是未知」
 * 与「这面是不是推测」送到浮窗**——这是用户最常问、成本最低的一步。判定全在 Rust。
 */
async function pollPanelSnapshotGaps(): Promise<void> {
  try {
    const raw = await invoke<string>('assistant_panel_snapshot');
    if (!raw || raw === '{}') {
      panelSnapshotGaps = [];
      panelSkillsKind = { my: {}, enemy: {} };
      return;
    }
    const snap = JSON.parse(raw) as {
      gaps?: string[];
      my?: { slots?: Array<{ slot?: number; skillsKind?: string }> };
      enemy?: { slots?: Array<{ slot?: number; skillsKind?: string }> };
    };
    panelSnapshotGaps = Array.isArray(snap.gaps) ? snap.gaps : [];
    panelSkillsKind = { my: skillsKindOf(snap.my), enemy: skillsKindOf(snap.enemy) };
  } catch {
    /* 旧壳无该命令：静默（与 truth 快照同口径） */
  }
}

/** 面板缺口清单（浮窗渲染「数据缺口：…」用；空 = 全字段有证据）。 */
export function getPanelGaps(): string[] {
  // ★ ADR-356/358：Rust 快照缺口 + **TS 侧运行期缺口**（引擎停滞/审计发现等）合并上屏——
  // 旧实现只透传快照缺口，引擎卡住或审计命中时面板毫无提示。
  return [...panelSnapshotGaps, ...getLocalPanelGaps()];
}

// ADR-358：本地面板缺口叶模块（审计/视觉/轮询共用；见 panelGaps.ts 模块头）。
export { setLocalPanelGap } from './panelGaps';

/** 本地面板缺口变更 ⇒ 重推面板（面板缺口是用户可见状态，变了就该刷新）。 */
registerPanelGapListener();
function registerPanelGapListener(): void {
  setPanelGapChangeListener(() => {
    try {
      notify();
    } catch {
      /* 通知异常不影响数据面 */
    }
  });
}

/** 某侧每槽技能面来源（槽 1..6）；空表 = 本帧无快照/旧壳。 */
export function getPanelSkillsKind(side: 'my' | 'enemy'): Record<number, string> {
  return panelSkillsKind[side];
}

/** 快照出战（Rust 协议仲裁；仅 `confirmed=true` 可消费；视觉不再是证据）。null = 未确认/无快照。 */
export function getTruthActive(side: 'my' | 'enemy'): string | null {
  const a = truthSnap?.active[side];
  if (!a || !a.pet) return null;
  if (a.confirmed) return a.pet;
  return null;
}

/**
 * ADR-444 D1.3：出战槽位投影（Rust `BattleTruth.active.slot` 0 基）。
 *
 * `confirmed=false` 时仍返回槽（冲突降级沿用 last_confirmed），调用方必须同时看
 * `confirmed/reason` 决定是否当「确定」用；`slot=null` = 供给/随机/未锚定。
 */
export function getTruthActiveInfo(side: 'my' | 'enemy'): {
  pet: string;
  slot: number | null;
  cluster: number | null;
  confirmed: boolean;
  reason: string | null;
  source: string;
  evidence: string;
  atUsec: number;
  nonMain: boolean;
} | null {
  const a = truthSnap?.active[side];
  if (!a) return null;
  return {
    pet: a.pet ?? '',
    slot: typeof a.slot === 'number' && a.slot >= 0 && a.slot < 6 ? a.slot : null,
    cluster: typeof a.cluster === 'number' && a.cluster > 0 ? a.cluster : null,
    confirmed: a.confirmed === true,
    reason: a.reason ?? null,
    source: a.source ?? 'none',
    evidence: a.evidence ?? a.source ?? 'none',
    atUsec: typeof a.atUsec === 'number' ? a.atUsec : 0,
    nonMain: a.nonMain === true,
  };
}

/** ADR-444 D1.1：Rust 身份/槽位冲突留痕（有界 32 条；无快照 ⇒ []）。 */
export function getTruthConflicts(): string[] {
  const rows = truthSnap?.conflicts;
  return Array.isArray(rows) ? rows.slice() : [];
}

/** ADR-444 D1.2：Rust 6 槽视图（空槽 pet=null；无快照 ⇒ null）。 */
export function getTruthSlots(side: 'my' | 'enemy'): Array<{ slot: number; name: string } | null> | null {
  const slots = truthSnap?.slots?.[side];
  if (!Array.isArray(slots)) return null;
  return slots
    .slice()
    .sort((a, b) => a.slot - b.slot)
    .map((r) => (r?.pet?.name ? { slot: r.slot, name: r.pet.name } : null));
}

/** ADR-444 D1.2：未锚定行（训练/回放/诊断侧通道）。 */
export function getTruthUnanchored(
  side: 'my' | 'enemy',
): Array<{ name: string; entity?: number; cluster?: number; role?: string }> {
  return (truthSnap?.unanchored ?? []).filter((r) => r.side === side);
}

/** ADR-454 D9：每局侧别审计（无快照 ⇒ null；消费端只读）。 */
export function getTruthSideAudit(): TruthSnapshot['sideAudit'] | null {
  return truthSnap?.sideAudit ?? null;
}

/** 快照回合归位查询（晚到行主键；None = 未知不猜）。t 单位 ms。 */
export function truthTurnAtMs(tMs: number): number | null {
  const usec = tMs * 1000;
  const hit = truthSnap?.turns.find(
    (x) => usec >= x.firstSeenUsec && (x.nextFirstSeenUsec == null || usec < x.nextFirstSeenUsec),
  );
  return hit ? hit.turn : null;
}

/** 快照技能面（一宠一本账；confirmed 才给）。ADR-454 D4：只按 `(side, cluster)` 命中。 */
export function getTruthSkillFace(side: 'my' | 'enemy', cluster: number | null | undefined): number[] | null {
  const face = selectConfirmedSkillFace(truthSnap?.skillFaces, side, cluster);
  return face ? face.ids : null;
}

/** P3/L1-020：视觉技能栏证据上报（只记冲突，不写 active/任何字段）。 */
export function postVisionEvidence(side: 'my' | 'enemy', pet: string, matched: number, total: number): void {
  void invoke('assistant_battle_truth_vision_evidence', {
    json: JSON.stringify({ side, pet, matched, total, atMs: Date.now() }),
  }).catch(() => { /* 旧壳静默 */ });
}

/** 技能展示名 → 协议 id（先图鉴/内置名表；未收录 ⇒ null，不猜）。 */
function skillIdByDisplayName(name: string): number | null {
  const key = nameKey(name);
  if (!key) return null;
  for (const [idStr, n] of Object.entries(PROTOCOL_BUILTIN_SKILL_NAMES)) {
    if (nameKey(n) === key) return Number(idStr);
  }
  for (const [id, meta] of skillById) {
    if (nameKey(meta.name) === key) return id;
  }
  return null;
}

/**
 * ADR-452 S3：使用率/常见配装先验上报（`prior`）。
 *
 * 只填空：Rust `SkillFaceLedger` 的 observed/inferred 面优先，prior 不覆盖观测。
 * `cluster<=0`（身份未锚定）⇒ 不上报（键缺失不猜）。
 */
export function postSkillPrior(petName: string, cluster: number, names: string[]): void {
  if (!petName || cluster <= 0 || names.length === 0) return;
  const ids = [...new Set(names.map(skillIdByDisplayName).filter((id): id is number => id != null))];
  if (ids.length === 0) return;
  void invoke('assistant_battle_truth_skill_prior', {
    json: JSON.stringify({ cluster, pet: petName, ids }),
  }).catch(() => { /* 旧壳静默 */ });
}

/** 精灵名 → {hp, hpMax}（跨帧累积；血量真值）。 */
const hpByNameAll = new Map<string, { hp: number; hpMax: number }>();
/**
 * ADR-498 D2（2026-12-17）：「本回合内协议 hp/energy 真值有更新」窗口标志（v2 语义见下）。
 *
 * 1324 同步块（伤害 hp_after / 施放 energy_after）等观测在回合收束前就写进 hpByNameAll /
 * energyBySide；若此时全量真值注入把它写进引擎，收束驱动 step 又按同回合动作结算一次 ⇒
 * 双扣（实机局2 花衣蝶 372→230→372）。窗口内（收束前/step 前）注入一律降级 structural
 * （hp/hpMax/energy 让位，让 step 从引擎自己的上回合后状态起算）。
 *
 * ★ D2 v2（2026-12-17 实机复验后修订）：窗口在收束 step 收尾时**不再等「引擎==协议」对齐**
 * 才清（实机引擎伤害/状态模型每回合都可能与协议不同，等对齐会把真值回灌永久卡住 20/22 回合，
 * 军师在错误 hp/能量上下棋 ⇒「AI 很笨」）。改为 freshness 判据：
 * - 窗口开着（本回合有 hp/energy 真值更新 = fresh）⇒ 清窗 + **全量回灌真值**（把引擎校准到
 *   回合终态协议值）；
 * - 窗口关着（无真值更新，可能协议滞后/无变化）⇒ 保持 structural（防把滞后旧值覆写 step
 *   刚算出的值 ⇒ A→B→A 回跳）。
 * 清窗由 `noteEngineRoundStepped()` 完成（poller 的 `settlePostStepTruth` 调用）。
 */
let hpEnergyAheadOfStep = false;
/**
 * ADR-498 D2 v2：本回合（自上次收束收口以来）是否观测到 hp/energy 真值更新（fresh 判据）。
 * 与 hpEnergyAheadOfStep 的区别：ahead 是「注入降级开关」（窗口），dirty 是「本回合有新鲜
 * 观测」；non-fresh 收束后会保持 ahead=true（挡下一拍 ⑥ 的全量旧值覆写）但 dirty=false，
 * 直到下一次真值更新再开 dirty。
 */
let roundTruthDirty = false;
/**
 * ADR-498 D2：上一次快照 hp 值（键同 hpByNameAll）——按「快照自身上次值」判变化（首见不入窗）。
 * 不与 hpByNameAll 比较：132c roster 每拍重建无条件覆写 hpByNameAll，会让每拍都像变更
 * 而误开窗/窗口永不关闭。
 */
const lastSnapshotHpByKey = new Map<string, { hp: number; hpMax: number }>();
/** ADR-498 D2 v2：观测到 hp/energy 真值更新 ⇒ 开窗（注入降级）+ 标记本回合 fresh。 */
function markHpEnergyTruthChanged(): void {
  hpEnergyAheadOfStep = true;
  roundTruthDirty = true;
}
/** ADR-498 D2 v2：清窗（本回合真值已处理/step 已消费/失败兜底放行）——poller 收束尾 settle 调用。 */
export function noteEngineRoundStepped(): void {
  hpEnergyAheadOfStep = false;
  roundTruthDirty = false;
}
/** ADR-498 D2 v2：窗口是否开启（=当前 hp/energy 注入应让位）；测试/诊断只读。 */
export function isHpEnergyAheadOfStep(): boolean {
  return hpEnergyAheadOfStep;
}
/**
 * ADR-498 D2 v2：收束/banner step 后真值回灌收口（poller 在 step 完成后调用）。
 *
 * - `allowFresh=false`（同一批多个 finalize 的非末次收束）：不做 hp/energy 回灌——协议真值
 *   可能已含后续回合终态，提前写入会让后续 step 双扣；保留窗口，待本批**末次收束**统一收口。
 * - `allowFresh=true` 且 `roundTruthDirty`（本回合有 hp/energy 真值更新 = fresh）：清窗 +
 *   全量回灌真值（引擎校准到回合终态协议值；解决引擎自算与协议偏差导致军师看错状态）。
 * - 无真值更新（non-fresh）：structural 让路**并保持窗口开着**（defer 继续生效，挡下一拍 ⑥
 *   因 turn 合成键变化触发的全量旧值覆写 ⇒ A→B→A）；待后续真值更新再 fresh 校准。
 */
export function settlePostStepTruth(roundLabel: string, allowFresh = true): void {
  if (!allowFresh) {
    diagLog('proto-truth', `${roundLabel}：批内非末次收束 ⇒ 暂不收口（保留真值窗口，待本批末次收束统一校准）`);
    flushEngineTruthInjection(true, true);
    return;
  }
  if (roundTruthDirty) {
    hpEnergyAheadOfStep = false;
    roundTruthDirty = false;
    diagLog('proto-truth', `${roundLabel}：本回合 hp/energy 真值有更新（fresh）⇒ 清窗 + 全量回灌真值校准引擎`);
    flushEngineTruthInjection(true, false);
    return;
  }
  // non-fresh：保持 defer 窗口开着（挡下一拍 ⑥ 全量注入把滞后旧值写回 step 值）
  hpEnergyAheadOfStep = true;
  diagLog('proto-truth', `${roundLabel}：本回合无 hp/energy 真值更新 ⇒ structural 让路并保留窗口（待真值更新后 fresh 校准）`);
  flushEngineTruthInjection(true, true);
}
/**
 * ADR-338（2026-11-10）：协议等级真值表（`0x131a state.f91` 当前有效等级，键 =
 * `sideNameKey(side, petName||name)`，与 hpByNameAll 同键空间）。creature 帧到达即
 * 全量重建；真值注入行随 `level` 键带给 wasm 写 `level_truth`（伤害预估按实际等级——
 * 冥古龙降级逐档下移；普通精灵恒 60 无扰动）。
 */
const liveLevelByName = new Map<string, number>();
/**
 * 2026-10-19（用户口径）：回合末毒伤反推的**毒层合计**（`侧|宠` → 层数）。
 *
 * 协议 et=4 不直接给毒印记/中毒层数；引擎回合末公式为
 * `floor(maxHp×3%) × 属性克制 × 偏振减免`，印记与状态各自独立 tick。主窗对
 * 「非攻击伤害行」调用 `battle_poison_probe` 反推单行层数，同回合多条 tick 累加。
 * 仅展示用（不参与引擎计算）；与引擎 fieldState 的 Poison 层数并列呈现（互为校验）。
 */
const inferredPoisonByPet = new Map<string, number>();
let inferredPoisonRound = -1;
/**
 * 2026-10-20（F-144 实机 R5 定因）：毒层反推的**证据闸**——只有该宠协议账本里确实
 * 存在中毒状态/印记时才允许把「回合末无技能伤害」反推成毒层。
 * 反例：本局迪莫带 4 层冻结（滚雪球 2 + 默认 2），回合末 110 点冻结 tick 被旧实现
 * 反推成「22 层毒」上屏。其它 DoT（冻结/灼烧/寄生）同病——无中毒证据一律不推。
 */
const POISON_INFER_IDS = new Set<number>([20070010, 20070011, 20070012]);

/** 收一条结构化动作（去重 + 分桶；ADR-094：回合语义上报 Rust 决策机）。 */
function pushAction(
  key: string,
  bucket: 'magic' | 'switch' | 'trait' | 'skill' | 'faint' | 'buff',
  side: 'my' | 'enemy' | 'unknown',
  text: string,
  countsAsAction: boolean,
  meta?: { skillId?: number | null; pet?: string; damageLine?: boolean; damage?: number | null; hpAfter?: number | null; statusKind?: string | null; overflow?: number; effectId?: number | null; attrSource?: AttributionSource; attrConflict?: boolean; suspect?: string; endOfTurn?: boolean; switchToName?: string | null; forcedSwitch?: boolean },
): boolean {  if (actionSeen.has(key)) {
    // ADR-359：同一 cs: 行被去重拒绝 ⇒ 计丢行（同键重复产行属异常，不是静默允许）。
    if (key.startsWith('cs:')) perfParity.dropActionSeen += 1;
    return false;
  }
  actionSeen.add(key);
  const line: ProtocolActionLine = { side, kind: bucket, text, rowKey: key, t: Date.now(), ...(meta ?? {}) };
  // ★ ADR-358 换人因果链：技能行登记「声明脱离」期望；换人行满足期望（单点挂接，不漏路径）。
  if (bucket === 'skill' && meta?.skillId != null && !meta.damageLine) {
    noteForcedSwitchExpectation(side, meta.skillId);
  } else if (bucket === 'switch') {
    satisfyForcedSwitch(side);
    // 2026-12-24：我方换人行到达 = 脱离强制换人窗口关闭（候选决策已结束）。
    if (side === 'my') closeDetachWindow('换人行到达');
  }
  // 2026-10-18（用户实锤：食尘短绒「回合末偷印记」被排到回合前）——回合末特性行在协议里
  // 常晚于回合边界到达：①当前桶尚空（新回合还没动作）⇒ 归**上一已收束回合**尾；
  // ②同桶内 ⇒ 收束时统一排到回合尾（见 applyRoundDecisions 排序）。都不猜侧别/不改语义。
  if (meta?.endOfTurn) {
    const bucketEmpty = Object.values(roundBuckets).every((b) => b.length === 0);
    const lastRound = roundHistory[roundHistory.length - 1];
    if (bucketEmpty && lastRound && Date.now() - lastRoundClosedAt < 15_000) {
      lastRound.actions.push(line);
      if (truth.roundActions === lastRound.actions) {
        truth = { ...truth, roundActions: lastRound.actions };
      }
      diagLog(
        'proto-truth',
        `回合末特性行回溯归 R${lastRound.round}（协议晚于回合边界到达）：${text}`,
      );
      diagLog('panel', `动作行[${bucket}] ${text}`);
      return true;
    }
  }
  // 脱离类回溯（2026-11-04 用户口径，与 FFI 同一规则）：技能显式脱离（遁地/掩护/泡沫幻影/
  // 恶意逃离/击鼓传花…）的换人行常晚于回合边界到达 ⇒ 归到**该技能所在回合**。
  // 判据 = 上一已收束回合内同侧存在「脱离类施放」；**不设时间窗口**（换人是明确协议动作）。
  // 迅捷类不会命中：其上一回合末是同侧普通技能（先换人后技能属新回合）。
  if (bucket === 'switch') {
    const lastRound = roundHistory[roundHistory.length - 1];
    if (lastRound) {
      const sameSideDetachCast = [...lastRound.actions].reverse().find(
        (a) => a.kind === 'skill' && a.side === side && isDetachSkillId(a.skillId),
      );
      if (sameSideDetachCast) {
        lastRound.actions.push(line);
        if (truth.roundActions === lastRound.actions) {
          truth = { ...truth, roundActions: lastRound.actions };
        }
        diagLog(
          'proto-truth',
          `脱离类回溯：换人行归 R${lastRound.round}（上回合施放技能#${sameSideDetachCast.skillId ?? '?'}）：${text}`,
        );
        diagLog('panel', `动作行[${bucket}] ${text}`);
        return true;
      }
    }
  }
  // ADR-112 防线1：去重键随行冻结为 rowKey（观测台账撤回锚点——归属快照与行同生，
  // 任何消费端只读不重算）。
  roundBuckets[bucket].push(line);
  // ADR-094：动作上报 Rust 回合状态机（计数/侧别/应对标记——F-56④ 的「应对」行判据
  // 在推入时告知，Rust 不持文本）。actedThisRound/收束判定全在 Rust，本文件不再自持。
  // ADR-218 D5.1：counter 规则单源——桥提供 deriveCounter（wasm 新导出）时走
  // protocol-wire 同一实现（cast 行派生、特性排除）；旧 wasm / 无桥 ⇒ 回退旧文本判据。
  const counter = roundAssembler?.deriveCounter
    ? roundAssembler.deriveCounter(text, bucket, meta?.skillId ?? null)
    : text.includes('应对');
  // ADR-582 §5：countsAsAction 规则单源——桥可解析 canonical kind 时以 protocol-wire
  // `derive_round_action_input` 组合门为准（cast+isTrait / damage / 阵亡强制换人不计）；
  // 行级消歧事实（damage 行走 skill 桶 / 强制换人走 switch 桶）随 meta 传入。不可解析
  // （buff 桶 / magic 携带使用未分型 / 旧 wasm / 无桥）⇒ 回退调用点显式实参（行为不变，
  // wasm 产物重建后自动收敛到单源——债务收敛见 ADR-582 §5）。
  const bridgedCounts = roundAssembler?.deriveCountsAsAction
    ? roundAssembler.deriveCountsAsAction(text, bucket, meta?.skillId ?? null, {
        damageLine: meta?.damageLine === true,
        forcedSwitch: meta?.forcedSwitch === true,
      })
    : null;
  roundBridgeAction(side, bridgedCounts ?? countsAsAction, counter);
  // V52 面板事件日志（用户 2026-09-28 定调：面板上发生了什么必须落日志，对账不靠肉眼）：
  // 每条动作行成文即留痕——「浮窗显示了什么」从此可从日志逐行重建。
  diagLog('panel', `动作行[${bucket}] ${text}`);
  return true;
}

/** 侧别前缀（unknown = 无前缀；不猜）。 */
function sidePrefix(side: 'my' | 'enemy' | 'unknown'): string {
  return side === 'my' ? '我方' : side === 'enemy' ? '敌方' : '';
}

/**
 * ADR-094 · 回合状态机（2026-10-10 根治批）：**决策单源 = Rust**
 * `core/protocol-wire/src/round_assembly.rs`（经 wasm `round_assembly_*` 导出，黄金向量 +
 * legacy 属性对拍在该 crate 测试锁定）。本文件自此只做两件事：
 * 1. **上报**：`pushAction` 去重通过后把动作侧别/计数/应对标记经桥上报（`note_action`）；
 * 2. **执行**：`applyRoundDecisions` 按决策序列机械执行——桶拼序/roundActions/roundHistory
 *    追加（去重+上限 40）/清桶/剪 `actionSeen` 非 `mg:` 键/清 `castSeenKeys`/发对账日志
 *    （`回合收束 → …` / `回合号按协议推进 → …` 格式冻结：`tools/regression_panel.py`
 *    正则锚点）。
 *
 * 历史（F-72③→⑥ 四连修的土壤）：回合边界/编号/收束守卫原长在本文件的模块级散落单例
 * （`truth.roundNo`/`roundBuckets`/`actedThisRound`/`lastFinalizedRound`/`lastTurnHint`/
 * `castTurn` 六处状态 + 三个收束函数交织），每次修复都是无测试锚点的盲改。下沉后回合
 * 语义改动 = Rust 单点 + cargo 向量回归，不再改执行器。
 *
 * 决策驱动点（与原 TS poll 时序 1:1，动作归属不串轮）：
 * - **⑤ 位置**（动作推入**之前**）：`boundary(hint)` → F-43④ 边界强收（F-72⑦ 修订版：
 *   同一未收束回合内 hint 第 2 次变化才强收）/ F-56④ 应对跳过；
 * - **⑦ 位置**（全部动作推入**之后**）：`poll(hint)` → ⑦a 双方行动自然收束。
 *   F-72⑦（2026-10-10 用户裁定）：**回合号只由收束事件计数**（每次 +1），禁止任何
 *   hint→回合号数学映射（turnHint 是动作序号且每回合动作数可变）；TurnAdvance 决策
 *   已删除——hint 变化不再是回合边界信号。
 */
export interface RoundAssemblerBridge {
  /** 动作上报（pushAction 去重通过后）。 */
  action(side: 'my' | 'enemy' | 'unknown', countsAsAction: boolean, counter: boolean): void;
  /**
   * ADR-218 D5.1（可选）：`counter` 规则单源（protocol-wire 经 wasm；cast 行派生、
   * 特性排除——ADR-187 G17）。缺席（旧 wasm 产物 / 测试桩）⇒ 调用方回退旧文本判据
   * `text.includes('应对')`（行为不变，wasm 产物重建后自动收敛到单源）。
   * `kind` = pushAction 的桶名（skill/trait → cast；buff 无 canonical kind ⇒ 实现方回退）。
   */
  deriveCounter?(describe: string, kind: string, skillId: number | null): boolean;
  /**
   * ADR-582 §5（可选）：`countsAsAction` 规则单源（protocol-wire 经 wasm
   * `round_assembly_derive_action`——cast/switch/faint 计行动；damage / `cast+isTrait` /
   * 阵亡强制换人不计）。`facts` = 行级消歧事实：`damageLine`（damage 行走 skill 桶）、
   * `forcedSwitch`（阵亡强制换人走 switch 桶）。返回 null = canonical kind 不可解析
   * （buff 桶 / magic 携带使用未分型 / 旧 wasm 产物）⇒ 调用方回退该调用点显式实参
   * （行为不变，wasm 产物重建后自动收敛到单源）。
   */
  deriveCountsAsAction?(
    describe: string,
    kind: string,
    skillId: number | null,
    facts: { damageLine: boolean; forcedSwitch: boolean },
  ): boolean | null;
  /** ⑤ 位置边界判定（返回决策序列）。 */
  boundary(hint: number | null): RoundAssemblyDecision[];
  /** ⑦ 位置收束+推进判定（返回决策序列）。 */
  poll(hint: number | null): RoundAssemblyDecision[];
  /** 只读快照：双方行动标记（归属层「本回合尚未行动侧」收敛判据——单一真相源直读）。 */
  actedState(): { my: boolean; enemy: boolean };
  /** 跨局重置（全清含守卫——跨局残留守卫 = F-72⑤「回合 0」循环的结构土壤）。 */
  reset(): void;
}

let roundAssembler: RoundAssemblerBridge | null = null;
/** 桥缺失/抛错的留痕去重（同消息只打一条，对齐引擎注入 injectFailLogged 模式）。 */
const roundBridgeIssues = new Set<string>();

export function registerRoundAssemblerBridge(bridge: RoundAssemblerBridge | null): void {
  roundAssembler = bridge;
}

function logRoundBridgeIssue(msg: string): void {
  if (roundBridgeIssues.has(msg)) return;
  roundBridgeIssues.add(msg);
  diagLog('proto-truth', msg);
}

function roundBridgeAction(side: 'my' | 'enemy' | 'unknown', countsAsAction: boolean, counter: boolean): void {
  if (!roundAssembler) {
    // 主窗未注册 = mirror 未加载（异常，留痕）；浮窗等**非属主 webview 本就不注册**（F-39
    // 双实例架构，回合账本由主窗推进）——措辞窗口无关，两种情形都成立。
    logRoundBridgeIssue('回合状态机桥未注册（主窗由 mirror 注册；本实例回合记账暂停——ADR-094：不回退本地实现，双真相源=病灶）');
    return;
  }
  try {
    roundAssembler.action(side, countsAsAction, counter);
  } catch (e) {
    logRoundBridgeIssue(`回合状态机动作上报失败：${String(e)}`);
  }
}

/**
 * 双方行动标记只读（ADR-094 单一真相源直读——归属层跨侧歧义按「本回合尚未行动侧」
 * 收敛）。桥缺失/抛错 ⇒ 双 false（等效「无证据不猜」，不建本地第二份状态）。
 */
function roundActedState(): { my: boolean; enemy: boolean } {
  if (!roundAssembler) return { my: false, enemy: false };
  try {
    return roundAssembler.actedState();
  } catch (e) {
    logRoundBridgeIssue(`回合状态机快照读取失败：${String(e)}`);
    return { my: false, enemy: false };
  }
}

/** 桶按「魔法→换人→特性→技能→阵亡」拼序（显示顺序契约，与旧 finalize 一致）。 */
function mergeRoundBuckets(): ProtocolActionLine[] {
  return [
    ...roundBuckets.magic,
    ...roundBuckets.switch,
    ...roundBuckets.trait,
    ...roundBuckets.skill,
    ...roundBuckets.faint,
  ];
}

/**
 * 2026-10-20（F-155 用户口径）：**本回合进行中动作**（未收束桶快照）。
 * 浮窗「回合动态」需要实时看到本回合已发生的行——旧实现只读已收束 roundActions，
 * 本回合动作要等双方行动齐/下一帧到齐才出现，观感「慢一拍」（实机 R24 晒太阳在
 * 03:46:02 已到，但面板要到 03:46:32 收束后才显示）。
 * 顺序与收束同：魔法→换人→特性→技能→阵亡；buff 桶不在此列（由状态栏消费）。
 */
export function getRoundInProgressActions(): {
  round: number;
  actions: ProtocolActionLine[];
} {
  return { round: truth.roundNo + 1, actions: mergeRoundBuckets() };
}
/**
 * ADR-097 P4 · 自动先手观测推导（纯读，收束时于清桶前调用）。
 * 事件序 = 技能桶到达序（et=1 施放事件按序入桶）；首条技能行侧别 = 首动方。
 * 不满足门控 ⇒ null（不猜）。优先级非 0 / 技能无目录元数据 / 归属 unknown ⇒ 放弃。
 */
function deriveSpeedObservation(roundNo: number): { roundNo: number; enemyFirst: boolean } | null {
  // 2026-10-20（F-138 先手观测全史 0 触发根因）：**特性行不参与速度序**，旧门控把
  // `trait.length > 0` 也算「污染」——实战几乎每回合都有特性行（目空/夺目/翼轴…），
  // 于是先手观测整局 0 条、速度维永远不收窄。魔法/换人是独立行动段，保留排除。
  if (roundBuckets.magic.length > 0 || roundBuckets.switch.length > 0) {
    return null;
  }
  // ★ 2026-12-01（本局实机：整局只出 1 条先手观测，敌方性格 31 候选不坍缩）：
  // 伤害行也进 `skill` 桶（`pushAction(..., 'skill', { damageLine: true })`），旧判据
  // 要求桶长**恰好 2** ⇒ 凡有伤害的回合（实战绝大多数）先手观测恒 null。统计前剔除
  // 伤害行，只留真正的施放行；其余门控（异侧 / priority===0 / 目录元数据）不变。
  const skills = roundBuckets.skill.filter((row) => !row.damageLine);
  if (skills.length !== 2) return null;
  const [a, b] = skills;
  if (a.side === 'unknown' || b.side === 'unknown' || a.side === b.side) return null;
  if (a.skillId == null || b.skillId == null) return null;
  const pa = skillById.get(a.skillId);
  const pb = skillById.get(b.skillId);
  if (!pa || !pb) return null;
  // 严格 ===0：null（别名补条，元数据不齐）不作观测——未知迅捷技不可当 0 用
  if (pa.priority !== 0 || pb.priority !== 0) return null;
  return { roundNo, enemyFirst: a.side === 'enemy' };
}

/** 清回合累积（收束/推进共用）：清桶 + 剪 actionSeen 非 mg:（F-71）+ 清 castSeenKeys（F-44①）。 */
function clearRoundAccumulators(): void {
  for (const k of ['magic', 'switch', 'trait', 'skill', 'faint', 'buff'] as const) roundBuckets[k] = [];
  for (const key of [...actionSeen]) { if (!key.startsWith('mg:')) actionSeen.delete(key); }
  castSeenKeys.clear();
  // ADR-404 A5：防御技减伤仅本回合有效（引擎回合末清除）——回合收束同步清。
  lastDefenseCastByPet.clear();
}

/**
 * 决策执行器（ADR-094 D2：行文/历史/日志全在此，决策语义全在 Rust）。导出供
 * smoke 直接驱动（生产路径只经桥回调，smoke 用假桥验证执行器机械行为）。
 * 返回是否发生可见变化（供 notify）。
 */
/**
 * ADR-132 P1（2026-10-16）：**协议收束驱动引擎**钩子（引擎会话归 poller 所有——此处只发
 * 事件，禁反向依赖；注册模式同 `registerEngineInjector`）。
 *
 * 收束 = 「本回合双方动作对已确定」（round_assembly 决策单源产出，ADR-094）⇒ 由此驱动
 * 引擎 `battleStepBoth` 是**推进主通道**（横幅驱动降为协议缺席期兜底）。两态语义：
 * - `bothActed` = 正常收束（双方动作齐）；
 * - `boundaryForce` = 单侧缺失强制闭合；**桶空 = 整回合漏采 ⇒ 漏帧保底**（调用方仍保底
 *   推进 1 回合 + 尾部按 freshness 收口（fresh=全量校准 / non-fresh=structural 让路）+ 留痕
 *   ——占位从「常规纠偏路径」降级为纯保底，禁再累计降级）。
 */
export interface RoundCloseInfo {
  round: number;
  reason: 'bothActed' | 'boundaryForce';
  my: ProtocolActionLine[];
  enemy: ProtocolActionLine[];
  /**
   * ADR-498 D2 v2：本次 applyRoundDecisions 批内是否**最后一个** finalize（缺省 true）。
   * 批内非末次收束不得做 hp/energy fresh 回灌（协议真值可能已含后续回合终态 ⇒ 后续 step
   * 双扣）；poller 收尾据此传 `settlePostStepTruth(..., allowFresh=false)`。
   */
  batchLast?: boolean;
}
type RoundCloseDriver = (info: RoundCloseInfo) => void;
let roundCloseDriver: RoundCloseDriver | null = null;

/** ADR-460 D6：收束观察者（只读 info；与驱动槽并存，不推进引擎）。 */
type RoundCloseObserver = (info: RoundCloseInfo) => void;
const roundCloseObservers: RoundCloseObserver[] = [];

/** ADR-132 P1：注册收束驱动（poller 模块态注册；null 注销）。 */
export function registerRoundCloseDriver(fn: RoundCloseDriver | null): void {
  roundCloseDriver = fn;
}

/**
 * ADR-460 D6：订阅回合收束（偏好对 user_actual 来源）。
 *
 * 与 `registerRoundCloseDriver` 的单驱动槽并行——观察者在驱动**之前**收到同一份
 * `RoundCloseInfo`（此时决策点通常仍开着，先配对再让驱动推进 / 生成新决策点）。
 * 返回退订函数；观察者异常只留痕、不阻断收束链。
 */
export function subscribeRoundClose(fn: RoundCloseObserver): () => void {
  roundCloseObservers.push(fn);
  return () => {
    const i = roundCloseObservers.indexOf(fn);
    if (i >= 0) roundCloseObservers.splice(i, 1);
  };
}

/** 协议动作行 → 引擎动作语义入参（技能名/换人目标名；调用方做名字→索引映射）。 */
export interface RoundCloseRow {
  kind: ProtocolActionLine['kind'];
  skillName: string | null;
  switchToName: string | null;
}

/** 收束行 → 结构化取义（文本为自有格式器成文：`… 使用了【X】` / `… A → B（换人）`）。 */
export function rowToCloseInput(a: ProtocolActionLine): RoundCloseRow {
  if (a.kind === 'skill') {
    const m = a.text.match(/【(.+?)】/);
    return { kind: 'skill', skillName: m?.[1] ?? null, switchToName: null };
  }
  if (a.kind === 'switch') {
    // ★ ADR-356：结构化字段优先（et=37 补位等行文不走 `A → B（换人）` 格式）；
    // 缺失再按行文反解（既有主动换人行）。
    if (a.switchToName) return { kind: 'switch', skillName: null, switchToName: a.switchToName };
    const m = a.text.match(/→\s*(.+?)（换人/);
    return { kind: 'switch', skillName: null, switchToName: m?.[1]?.trim() ?? null };
  }
  return { kind: a.kind, skillName: null, switchToName: null };
}

// ── ADR-358 · 换人因果链审计（**声明式**效果索引，不猜规则） ──────────────────
//
// 数据来源：游戏 `SKILL_CONF` 描述里的官方语义 token（`<desc_id=1003>脱离</>`，
// 词表 `term_glossaries`：脱离 =「精灵离场，并选择队伍里一只其他精灵替换入场」）。
// 判据方向从描述前缀取（「敌方…脱离」= 强制对手换下；「我方/自身…脱离」= 自己离场）。
// 这是**官方声明**，不是我们推断的语义（L1-019 允许的「有据判据」）。
const declaredForcedSwitch = new Map<number, ForcedSwitchDirection>();
/**
 * ★ ADR-360：应对门控的技能（desc 引用应对 token）——其「脱离」只在**应对成功**时触发。
 * 没有可靠的应对成功事件源前，这些技能**不做无条件因果审计**（局21 实锤：【应对！吓退】
 * 没触发却被报「声明强制离场未见换人」）。
 */
const counterGatedForcedSwitch = new Set<number>();
/** 待验证的「声明脱离 ⇒ 应出现换人」期望。 */
const pendingForcedSwitch: Array<{
  skillId: number;
  skillName: string;
  casterSide: 'my' | 'enemy';
  targetSide: 'my' | 'enemy' | 'either';
  untilRound: number;
}> = [];

/**
 * 2026-12-24：协议「脱离强制换人」窗口（风隐 7150270 等施放帧即开）。
 *
 * 为什么需要：风隐/移花接木/吓退等技能造成强制离场时，游戏要等玩家选完替补
 * （实测窗口 24s）才下发换人行；旧链路只有阵亡信号会开换人窗口，技能脱离期间
 * 军师/面板完全无反应。施放帧按官方 SKILL_CONF 描述（desc_id=1003/1026）判定
 * 我方是否被迫离场，命中即开窗；注入载荷 `detachForced` 让引擎建 protocol_detach
 * pending（合法动作/军师/候选面板复用同一套），换人行到达 / 回合收束 / 新局自动关闭。
 */
let detachWindow: ProtocolDetachWindow | null = null;

/** 当前协议脱离强制换人窗口（只读；过期 / 我方出战已变更自动关闭后返回 null）。 */
export function getProtocolDetachWindow(): ProtocolDetachWindow | null {
  if (detachWindow) {
    if (isDetachWindowStale(detachWindow, Date.now())) {
      closeDetachWindow('TTL 超时');
    } else if (!isDetachWindowStillAwaiting(detachWindow, truth.my?.activeName ?? '', Date.now())) {
      closeDetachWindow('我方出战已变更');
    }
  }
  return detachWindow;
}

function openDetachWindow(win: ProtocolDetachWindow): void {
  const prev = detachWindow;
  detachWindow = win;
  if (
    prev
    && prev.reason === win.reason
    && prev.petName === win.petName
    && prev.bothSides === win.bothSides
  ) {
    return;
  }
  diagLog(
    'proto-truth',
    `脱离强制换人窗口开启：${win.reason}#${win.skillId ?? '?'}（我方「${win.petName || '?'}」被迫离场${win.bothSides ? '；双方均换人' : ''}）` +
      `——等待我方换人行（窗口内军师按 forced_switch 候选给出建议）`,
  );
}

function closeDetachWindow(why: string): void {
  if (!detachWindow) return;
  const w = detachWindow;
  detachWindow = null;
  diagLog(
    'proto-truth',
    `脱离强制换人窗口关闭（${why}）：${w.reason}（我方「${w.petName || '?'}」）`,
  );
}

/**
 * 协议施放行 → 脱离强制换人窗口判定（2026-12-24）。
 *
 * 只用协议真值判据：技能基础 id（应对变体回退 id-1）→ SKILL_CONF 描述方向
 * （declaredForcedSwitch，desc_id=1003/1026）+ 应对门控标志。视觉仲裁后的显示名
 * 不参与本判定（L1-020）。协议名取 PROTOCOL_BUILTIN_SKILL_NAMES / 图鉴名（非横幅）。
 */
function noteDetachSkillCast(args: {
  casterSide: 'my' | 'enemy' | 'unknown';
  casterPet: string;
  skillId: number | null;
  rawName: string;
  fromCounterBase: boolean;
}): void {
  if (args.casterSide === 'unknown' || !args.casterPet || args.skillId == null) return;
  const counterTriggered = args.fromCounterBase || /^应对！/.test(args.rawName);
  let baseId: number | null = args.fromCounterBase ? args.skillId - 1 : args.skillId;
  let direction = declaredForcedSwitch.get(baseId) ?? null;
  // 应对变体若未走 fromCounterBase（id 已在表/兜底链）→ 按「应对！基名」回查基础技能。
  if (!direction && /^应对！/.test(args.rawName)) {
    const baseName = args.rawName.replace(/^应对！/, '');
    for (const [id, d] of declaredForcedSwitch) {
      if (PROTOCOL_BUILTIN_SKILL_NAMES[id] === baseName || skillById.get(id)?.name === baseName) {
        baseId = id;
        direction = d;
        break;
      }
    }
  }
  if (!direction) return;
  const counterGated = counterGatedForcedSwitch.has(baseId);
  const protocolName =
    PROTOCOL_BUILTIN_SKILL_NAMES[baseId]
    ?? skillById.get(baseId)?.name
    ?? args.rawName.replace(/^应对！/, '');
  const myActiveName =
    activePetOverride.my
    || getProtocolSideTruth('my')?.activeName
    || '';
  const win = detachWindowFromCast({
    casterSide: args.casterSide,
    casterPet: args.casterPet,
    baseSkillId: baseId,
    skillName: protocolName,
    direction,
    counterGated,
    counterTriggered,
    myActiveName,
    nowMs: Date.now(),
  });
  if (win) openDetachWindow(win);
}
/** 宽限回合数：服务端把强制换人帧随下一回合动作一起下发（实测相隔 ≤2 回合）。 */
const FORCED_SWITCH_GRACE_ROUNDS = 2;

function noteForcedSwitchExpectation(side: 'my' | 'enemy' | 'unknown', skillId: number): void {
  const dir = declaredForcedSwitch.get(skillId);
  if (!dir || side === 'unknown') return;
  // ★ ADR-360：应对门控技能不登记期望（触发前提是应对成功，见集合注释）。
  if (counterGatedForcedSwitch.has(skillId)) return;
  const targetSide: 'my' | 'enemy' | 'either' =
    dir === 'opposite' ? (side === 'my' ? 'enemy' : 'my') : dir === 'self' ? side : 'either';
  // 同技能同侧已有未结期望 ⇒ 不重复登记（多段/重放）。
  if (pendingForcedSwitch.some((p) => p.skillId === skillId && p.casterSide === side)) return;
  pendingForcedSwitch.push({
    skillId,
    skillName: skillById.get(skillId)?.name ?? `技能#${skillId}`,
    casterSide: side,
    targetSide,
    untilRound: truth.roundNo + FORCED_SWITCH_GRACE_ROUNDS,
  });
}

function satisfyForcedSwitch(side: 'my' | 'enemy' | 'unknown'): void {
  if (side === 'unknown' || pendingForcedSwitch.length === 0) return;
  for (let i = pendingForcedSwitch.length - 1; i >= 0; i -= 1) {
    const p = pendingForcedSwitch[i];
    if (p.targetSide === side || p.targetSide === 'either') pendingForcedSwitch.splice(i, 1);
  }
}

/** 回合收束时结算期望：超过宽限仍未出现换人 ⇒ 审计告警（技能声明了强制离场却没发生）。 */
function expireForcedSwitch(round: number): void {
  for (let i = pendingForcedSwitch.length - 1; i >= 0; i -= 1) {
    const p = pendingForcedSwitch[i];
    if (p.untilRound >= round) continue;
    pendingForcedSwitch.splice(i, 1);
    noteAuditFinding({
      id: 'forced_switch_missing',
      severity: 'warn',
      round,
      message: `【${p.skillName}】声明强制离场（${p.targetSide === 'my' ? '我方' : p.targetSide === 'enemy' ? '敌方' : '任一侧'}），宽限 ${FORCED_SWITCH_GRACE_ROUNDS} 回合内未见换人`,
      detail: `skillId=${p.skillId} caster=${p.casterSide} untilR=${p.untilRound}`,
    });
  }
}

// ── ADR-358 · 数值自洽审计（协议内：伤害 ↔ HP 差分） ────────────────────────
//
// 判据（Rust `PetSyncInfo` 官方语义）：
// - 非击杀（overflow ≥ 0 / 缺省）：`damage === -hpChange`（实扣=伤害）；
// - 击杀（overflow < 0）：`damage === -hpChange - overflow`（多打的部分记在 overflow）。
// 不符 = 解析或字段语义漂移（协议自洽被破坏），属**可自动发现**的错误。
let syncInvariantChecks = 0;
let syncInvariantMisses = 0;
let syncInvariantSample = '';

function auditSyncInvariant(sync: ReadonlyArray<{ damage?: unknown; hpChange?: unknown; overflow?: unknown; target?: unknown }>): void {
  // ADR-358：**事件级**配对（damage 行与 hpChange 行同事件不同行，逐行永远采不到样本）。
  const { checks, mismatches } = auditSyncRows(sync);
  syncInvariantChecks += checks;
  if (mismatches.length === 0) return;
  syncInvariantMisses += mismatches.length;
  if (syncInvariantSample.length < 200) {
    syncInvariantSample += mismatches
      .slice(0, 2)
      .map((m) => `[t=${m.target ?? '-'} dmg=${m.damage} hpΔ=${m.hpChange} ovf=${m.overflow} 期望=${m.expect}]`)
      .join(' ');
  }
}

/** 回合收束时汇总数值自洽（每回合一次；比例过高才升级 warn）。 */
function reportSyncInvariant(round: number): void {
  if (syncInvariantChecks === 0) return;
  const ratio = syncInvariantMisses / syncInvariantChecks;
  const msg = `R${round} 伤害↔HP 自洽 ${syncInvariantChecks - syncInvariantMisses}/${syncInvariantChecks}（不符 ${syncInvariantMisses}）`;
  if (syncInvariantMisses > 0) {
    noteAuditFinding({
      id: 'damage_hp_invariant',
      severity: ratio >= 0.05 ? 'warn' : 'info',
      round,
      message: msg,
      detail: syncInvariantSample,
    });
  } else {
    clearAuditFinding('damage_hp_invariant');
  }
  syncInvariantChecks = 0;
  syncInvariantMisses = 0;
  syncInvariantSample = '';
}

/**
 * ★ ADR-357：**动作语义闭集审计**（用户侧自动发现「不是这几种动作里的任何一种」）。
 *
 * 判据（结构，不猜语义）：
 * - `kind='switch'` 的行必须形如 `…（换人）` / `…（补位上场）` / `…换上…`；
 * - `kind='skill'` 的行必须含 `【技能名】`；
 * 其余 kind（trait/buff/faint/magic/damage）不在此审（行文多样且无固定判据）。
 *
 * 违规 ⇒ 面板缺口（最多列 2 行样例）+ 留痕；零违规 ⇒ 自动清除缺口。
 * 本审计只诊断，不改任何行文/真值（L1-019）。
 */
function auditRoundActionShapes(actions: ProtocolActionLine[], round: number): void {
  // ADR-359/360：判据抽到纯函数（auditCompare.auditActionShapes，含**伤害行跳过**——
  // 局21 实机：伤害行 kind 也是 'skill'，不跳会把每条伤害报成语义可疑）。
  const bad = auditActionShapes(actions);
  if (bad.length > 0) {
    noteAuditFinding({
      id: 'action_shape',
      severity: 'warn',
      round,
      message: `R${round} 有 ${bad.length} 行动作语义可疑（不属任何已知动作形态）：${bad.slice(0, 2).join(' / ')}`,
      detail: bad.join(' || '),
    });
    diagLog('proto-truth', `[审计] R${round} 动作语义可疑 ${bad.length} 条：${bad.join(' || ')}`);
  } else {
    clearAuditFinding('action_shape');
  }
}

// ── ADR-359 · 逐回合六域语料（round_facts/v1） ───────────────────────────────
//
// 落点 = `assistant.log` 的 `[round-facts] <ledgerId>|<json>` 行（本包选零 Rust 方案；
// 提取器 `tools/verify/round_facts_from_log.py` 负责拆文件）。选日志而非账本侧车：
// 不引入 Rust 命令/重编，且门槛工具已读同一文件；代价是日志轮转后不可回溯（登记为债）。
let roundFactsEnricher: (() => { engineTurn: number | null; battleId?: string | null }) | null = null;
/** 引擎侧补全（engineTurn/battleId 只有 poller 拿得到）。 */
export function registerRoundFactsEnricher(
  fn: (() => { engineTurn: number | null; battleId?: string | null }) | null,
): void {
  roundFactsEnricher = fn;
}

let roundFactsLedgerId: string | null = null;
let roundFactsIdResolved = false;
let roundFactsResolving = false;
const roundFactsBuffer: string[] = [];

function roundFactsEmit(line: unknown): void {
  let json: string;
  try {
    json = JSON.stringify(line);
  } catch {
    return;
  }
  if (roundFactsIdResolved) {
    diagLog('round-facts', `${roundFactsLedgerId ?? 'unknown'}|${json}`);
    return;
  }
  // ledgerId 尚未就绪：先缓冲，取到后一次性补发（前几回合不会丢）。
  roundFactsBuffer.push(json);
  if (roundFactsBuffer.length > 600) roundFactsBuffer.shift();
  if (roundFactsResolving) return;
  roundFactsResolving = true;
  void (async () => {
    try {
      const raw = await invoke<string>('battle_ledger_info');
      const info = raw ? (JSON.parse(raw) as { ledgerId?: unknown }) : null;
      if (info && typeof info.ledgerId === 'string') roundFactsLedgerId = info.ledgerId;
    } catch {
      /* 旧壳/无账本：用 unknown 归组，提取器仍可读 */
    }
    roundFactsIdResolved = true;
    roundFactsResolving = false;
    const id = roundFactsLedgerId ?? 'unknown';
    for (const j of roundFactsBuffer.splice(0)) diagLog('round-facts', `${id}|${j}`);
  })();
}

function buildFaceSlots(side: 'my' | 'enemy'): RoundFactsFaceSlot[] {
  const out: RoundFactsFaceSlot[] = [];
  for (let slot = 0; slot < 6; slot += 1) {
    const f = getProtocolEquippedIdsForSlot(side, slot);
    out.push({
      slot,
      cluster: f.cluster,
      ids: [...f.ids],
      names: f.ids.map((id) => skillById.get(id)?.name ?? PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? ''),
      source: f.source,
      complete: f.ids.length > 0,
    });
  }
  return out;
}

function sideActive(side: 'my' | 'enemy'): { name: string; slot: number | null; confirmed: boolean } {
  const t = side === 'my' ? truth.my : truth.enemy;
  return {
    name: t?.activeName ?? '',
    slot: typeof t?.activeSlot === 'number' && t.activeSlot >= 0 ? t.activeSlot : null,
    confirmed: !!(t?.activeName ?? ''),
  };
}

/** 构建并落一行回合语料（收束时调用；结算时补末回合也走这里）。 */
function emitRoundFactsForRound(
  round: number,
  reason: string,
  ordered: ProtocolActionLine[],
): void {
  try {
    const enrich = roundFactsEnricher?.() ?? { engineTurn: null };
    const myTruth = truth.my;
    const enemyTruth = truth.enemy;
    const line = buildRoundFacts({
      ledgerId: roundFactsLedgerId,
      battleId: enrich.battleId ?? null,
      round,
      protoTurn: readTurnHintSafe(),
      engineTurn: enrich.engineTurn,
      reason,
      closedAtMs: Date.now(),
      hp: { my: { ...(myTruth?.hpByName ?? {}) }, enemy: { ...(enemyTruth?.hpByName ?? {}) } },
      energy: getProtocolEnergyWithRound(),
      level: getProtocolLevelWithRound(),
      active: { my: sideActive('my'), enemy: sideActive('enemy') },
      skillFace: { my: buildFaceSlots('my'), enemy: buildFaceSlots('enemy') },
      actions: ordered,
      parity: getPerformParityCounters(),
      gaps: [...getLocalPanelGaps()],
      result: null,
    });
    roundFactsEmit(line);
  } catch (e) {
    diagLog('round-facts', `[round-facts] 构建失败（不阻断）：${String(e)}`);
  }
}

/** 结算行（poller 在 settleBattle 调用；末尾补发未收束回合也由它先做）。 */
export function emitSettleFacts(input: SettleFactsInput): void {
  roundFactsEmit(buildSettleFacts(input));
}

/**
 * 结算边界：若末回合还没收束（`roundHistory` 里没有当前桶），补一行再收尾，
 * 避免最后 1~2 回合动作在语料里缺席（`roundHistory` 40 上限 + 结算不回读）。
 */
export function emitPendingRoundFactsIfAny(reason: string): void {
  try {
    const pending = getPendingRoundActions();
    if (pending.length === 0) return;
    emitRoundFactsForRound(truth.roundNo + 1, reason, pending);
  } catch {
    /* 不阻断结算 */
  }
}

function readTurnHintSafe(): number | null {
  try {
    return getProtocolSnapshot()?.turnHint ?? null;
  } catch {
    return null;
  }
}

export function applyRoundDecisions(decisions: RoundAssemblyDecision[]): boolean {  let changed = false;
  // ADR-498 D2 v2：同一批可能有多个 finalize（boundary 漏帧跳步连收 k 个）——只有末次收束
  // 允许 hp/energy fresh 回灌（见 RoundCloseInfo.batchLast 注释）。
  const finalizeTotal = decisions.filter((d) => d.type === 'finalize').length;
  let finalizeSeen = 0;
  for (const d of decisions) {
    if (d.type === 'finalize') {
      finalizeSeen += 1;
      // ADR-221 D2：回合收束 = 模式置信证据（收束 ≥2 且无 0x3bc/0x130b ⇒ spectate）。
      noteRoundClosed();
      const merged = mergeRoundBuckets();
      // 2026-10-18：回合末特性行统一排到回合尾（稳定排序，其余行序不动）。
      const ordered = merged
        .map((a, i) => ({ a, i }))
        .sort((x, y) => Number(!!x.a.endOfTurn) - Number(!!y.a.endOfTurn) || x.i - y.i)
        .map((x) => x.a);
      // ADR-097 P4 · 自动先手观测（收束时刻桶仍原始，clear 前推导）：
      // 门控 = 无魔法/换人/特性行 + 恰好两条技能行且分属两侧 + 双方技能 priority=0
      //（迅捷/先手技与额外行动段回合不作观测——速度序被污染）。
      const so = deriveSpeedObservation(d.roundNoAfterIncrement);
      // ★ ADR-357（2026-11-18 局20 用户「这个动作本身就很奇怪，不是这几种里的任何一种」）：
      // **动作语义闭集审计**——每条行动必须符合其 kind 的行文形态（switch ⇒ `（换人）/
      //（补位上场）/换上`；skill ⇒ `【技能名】`）。不符即「语义可疑」，上面板缺口 +
      // 留痕。旧实现让「…供给了【X】」以 kind=switch 静默混入，用户是唯一发现者。
      auditRoundActionShapes(ordered, d.roundNoAfterIncrement);
      // ADR-358：换人因果期望结算 + 数值自洽汇总（每回合一次，只诊断）。
      expireForcedSwitch(d.roundNoAfterIncrement);
      // 2026-12-25 keepalive：回合收束**不等于**换人完成——等待替补期间协议回合号可能
      // 先推进（阵亡局实证 17:06:59 收束 → 17:07:11 才选完）。旧实现此处无条件关闭 ⇒
      // 窗口丢失、引擎 pending 被清、退化为普通选行动（与 ADR-535 阵亡窗口同根）。
      // 改为协议态判活：只有我方出战名已翻/窗口过期才关；否则保留窗口继续随注入下发
      // detachForced（引擎 `protocol_detach` pending 保住）。窗口真正关闭由我方换人行
      // 到达 / 出战名变更 / 新局 / TTL 兜底负责（豁免场景由引擎侧 suppressed 防误建）。
      if (detachWindow && !isDetachWindowStillAwaiting(detachWindow, truth.my?.activeName ?? '', Date.now())) {
        closeDetachWindow('回合收束：我方出战已变更或窗口过期');
      }
      reportSyncInvariant(d.roundNoAfterIncrement);
      truth = {
        ...truth,
        roundNo: d.roundNoAfterIncrement,
        roundActions: ordered,
        pendingUnattributed: [...pendingUnattributed],
        speedObservation: so,
      };
      // F-51 B 段 / F-52：回合历史账本追加（**存对象引用** ⇒ correctRoundAction 的修正
      // 对历史/当前双可见）；F-72③：同回合号只存一次。
      if (!roundHistory.some((r) => r.round === d.roundNoAfterIncrement)) {
        roundHistory.push({ round: d.roundNoAfterIncrement, actions: ordered });
      }
      if (roundHistory.length > 40) roundHistory.shift();
      // ★ ADR-359：逐回合六域语料落盘（**收束时**落，不等结算回读——roundHistory 只留 40 回合）。
      // 放在 clearRoundAccumulators 之前：动作数组仍是本回合冻结内容。
      emitRoundFactsForRound(d.roundNoAfterIncrement, d.reason, ordered);
      clearRoundAccumulators();
      lastRoundClosedAt = Date.now();
      diagLog(
        'proto-truth',
        `回合收束 → 回合 ${d.roundNoAfterIncrement}（上回合动作 ${ordered.length} 条：${ordered.map((a) => a.text).join(' / ') || '-'}）`,
      );
      if (d.reason === 'boundaryForce') {
        diagLog('proto-truth', '回合收束（F-43④ 兜底：回合边界推进强制闭合——单侧行动缺失不囤积）');
      }
      // ADR-132 P1：**收束驱动引擎（推进主通道）**——双方动作对交 poller 转 battleStepBoth；
      // 空桶（整回合漏采）= 漏帧保底（poller 侧保底推进 + 尾部 structural 回灌 + 留痕；
      // hp/energy 不覆写，校准延后到下一次全量注入）。
      const closeInfo: RoundCloseInfo = {
        round: d.roundNoAfterIncrement,
        reason: d.reason,
        my: ordered.filter((a) => a.side === 'my'),
        enemy: ordered.filter((a) => a.side === 'enemy'),
        batchLast: finalizeSeen === finalizeTotal,
      };
      // ADR-460 D6：收束观察者**先于**驱动（此时决策点通常仍开着，先回填 user_actual，
      // 再让驱动推进 / 生成新决策点）。
      for (const observer of [...roundCloseObservers]) {
        try {
          observer(closeInfo);
        } catch (e) {
          diagLog('proto-truth', `回合收束观察者异常（不阻断记账）：${String(e)}`);
        }
      }
      if (roundCloseDriver) {
        try {
          roundCloseDriver(closeInfo);
        } catch (e) {
          diagLog('proto-truth', `收束驱动引擎钩子异常（不阻断记账）：${String(e)}`);
        }
      }
      changed = true;
    } else if (d.type === 'skipCounter') {
      diagLog('proto-truth', '回合收束跳过（F-56④：本回合含应对标记——应对子阶段不因边界劈开，等下一真实回合）');
    }
    // F-72⑦：TurnAdvance 决策已删除——回合号唯一推进途径 = 收束（每次 +1），
    // 禁止 hint→回合号数学映射（用户 2026-10-10 裁定：每回合动作数可变）。
  }
  return changed;
}

/** 桥驱动（⑤/⑦ 两位置共用）：调桥拿决策并执行，桥缺失/抛错留痕一次后跳过。 */function driveRoundMachine(phase: 'boundary' | 'poll', hint: number | null): boolean {
  if (!roundAssembler) {
    logRoundBridgeIssue(`回合状态机桥未注册——${phase} 阶段跳过（ADR-094：不回退本地实现）`);
    return false;
  }
  try {
    const decisions = phase === 'boundary' ? roundAssembler.boundary(hint) : roundAssembler.poll(hint);
    return applyRoundDecisions(decisions);
  } catch (e) {
    logRoundBridgeIssue(`回合状态机 ${phase} 驱动失败：${String(e)}`);
    return false;
  }
}

/**
 * F-51 B 段 · 监督台回合历史：每次回合收束把「回合号 + 动作行快照」追加进滚动账本
 * （上限 40 回合防膨胀）。监督台「回合」tab 的行动史数据源；跨局随 resetClusterMaps 清空。
 */
const roundHistory: Array<{ round: number; actions: ProtocolActionLine[] }> = [];
/** 最近一次回合收束时刻（2026-10-18：回合末特性行晚到回溯窗）。 */
let lastRoundClosedAt = 0;

export function getRoundHistory(): Array<{ round: number; actions: ProtocolActionLine[] }> {
  return [...roundHistory];
}

/**
 * 2026-10-18（用户口径「回合记录应包含悬浮助手的回合记录」）：**尚未收束**的当前回合动作快照。
 *
 * 结算帧（0x132c battle_settle）到达时，末回合往往还没被回合机收束（收束依赖 poll/边界），
 * 只读 `roundHistory` 会漏掉制胜回合。本函数按收束同一拼序（魔法→换人→特性→技能→阵亡 +
 * 回合末行排尾）读出当前桶，**纯读**：不清桶、不推进回合机、不改任何状态。
 * `buff` 桶与收束口径一致不并入（效果行由状态栏承载）。
 */
export function getPendingRoundActions(): ProtocolActionLine[] {
  const merged = mergeRoundBuckets();
  return merged
    .map((a, i) => ({ a, i }))
    .sort((x, y) => Number(!!x.a.endOfTurn) - Number(!!y.a.endOfTurn) || x.i - y.i)
    .map((x) => x.a);
}

/**
 * F-62（2026-10-09 实锤：本局敌方用低段(1-6)、我方用高段(401-406)——**每侧段位每局
 * 随机**（V46.1 同源），槽位直解硬编码「低=我」在半数对局整局侧别颠倒（本局 25 回合
 * 手动记录全错位）。修：**段位每局学习**——死讯 raw(敌id, 我id) 直接暴露双方段位，
 * 首个死讯定局；未学前沿用低=我旧缺省（半数对局仍对）。
 */
let mySideUsesLowSegment: boolean | null = null;

/** F-62：死讯喂段位（敌id/我id 同帧出现，谁 <400 谁在低段；幂等首例定局）。 */
export function noteSideSegment(enemyId: number, myId: number): void {
  const enemyLow = enemyId > 0 && enemyId < 400;
  const myLow = myId > 0 && myId < 400;
  if (enemyLow === myLow) return; // 同段异常：不学（L1-019）
  if (mySideUsesLowSegment === null) {
    mySideUsesLowSegment = myLow;
    diagLog('proto-truth', `段位学习（F-62）：${myLow ? '我方=低段1-6 / 敌方=401-406' : '敌方=低段1-6 / 我方=401-406'}（死讯 敌${enemyId}/我${myId} 定局）`);
    return;
  }
  // 2026-10-20（F-181）：**允许 ownerId 定侧后的纠正覆盖**——首条死讯若曾被 f1/f2
  // 顺序反喂会学反段基；后续以 ownerId 判死者的死讯是更强证据，必须能翻回来，
  // 否则整局施放归属/敌方槽位/配置推断全链保持翻侧（实机「两回合合一 / 海豹船长」）。
  if (mySideUsesLowSegment !== myLow) {
    mySideUsesLowSegment = myLow;
    diagLog(
      'proto-truth',
      `段位修正（F-181）：${myLow ? '我方=低段1-6 / 敌方=401-406' : '敌方=低段1-6 / 我方=401-406'}（死讯 敌${enemyId}/我${myId} 覆盖旧段基）`,
    );
  }
}

/**
 * ADR-393 规则 B：死讯反证身份（poller `consumeProtocolDeaths` 在按 ownerId 判死者之前调用）。
 *
 * 必须在「按 ownerId 定侧 + 喂段基」**之前**跑：一旦按错误身份把死者判成 enemy，
 * `noteSideSegment` 会把真我方段学成敌方，之后整局施放归属翻侧且无法自愈
 * （ledger_1795414351827：06:15:29 首次死讯起「我方迪莫阵亡变成敌方」）。
 *
 * 证据 = 死讯 owner 与死者簇簇主两条独立协议字段吻合，且 ≠ 当前判定（见 identityArbiter）。
 * 命中即改写身份并作废已学段基（段基依赖身份，身份变则段基必须重学）。
 *
 * @returns 是否发生了身份翻转（调用方据此用新身份重新判死者侧）。
 */
export function arbitrateIdentityOnDeath(ownerId: number | null | undefined, deadCluster: number): boolean {
  const known = new Set<number>(playerRoster.keys());
  for (const owner of clusterOwner.values()) if (owner > 0) known.add(owner);
  const verdict = deathIdentityVerdict({
    ownerId,
    deadCluster,
    currentMy: myPlayerId,
    knownPlayers: [...known],
    deadClusterOwner: clusterOwner.get(deadCluster),
  });
  if (verdict.action !== 'flip') return false;
  const old = myPlayerId;
  diagLog(
    'proto-truth',
    `⚠ 身份反证（ADR-393 规则 B）：死讯 owner=${ownerId} 与死者簇 ${deadCluster} 簇主吻合，但当前判定 myPlayerId=${old} ⇒ 改判我方=${verdict.myPlayerId}，段基作废重学`,
  );
  // 身份翻转 ⇒ 依赖它的段基必须重学；簇名/侧别相关的派生账本由后续轮询按新身份重建。
  mySideUsesLowSegment = null;
  myPlayerId = null;
  try {
    localStorage.removeItem('loyshowdown_desktop_assistant.myPlayerId');
  } catch {
    /* 存储不可用 */
  }
  setMyPlayerId(verdict.myPlayerId, '死讯反证（ADR-393 规则 B）');
  return true;
}

/**
 * F-71（2026-10-10）：阵亡行动行直接推回合桶——dead_info 通道的阵亡此前只进
 * `appendTurnEchoAction`（对局动态区）不进 `pushAction`（回合行动区），导致回合里
 * 看不到阵亡信息（用户实锤「回合中没有阵亡」）。此函数供 poller 的
 * `consumeProtocolDeaths` 调用，直接推入回合桶。
 */
export function pushFaintAction(side: 'my' | 'enemy', petName: string): void {
  const text = `${sidePrefix(side)}${petName} 阵亡`;
  if (pushAction(`dt:${petName}`, 'faint', side, text, true)) {
    lastFaintBySide[side] = petName;
    diagLog('proto-truth', `阵亡行动行（F-71）：${text}`);
  }
}

/** F-85 晚批 #1（2026-10-16 用户口径固化「阵亡必伴本回合换人＝回合制底层规则」）：**按侧**
 *  的最近阵亡记录——et=13 换人「换下者=该侧刚阵亡宠」的强制换人铁证锚（自愈归阵亡回合；
 *  旧实现单全局且不记侧别，跨侧同名会误锚）。玩家主动换人换下存活宠不命中。 */
const lastFaintBySide: Record<'my' | 'enemy', string> = { my: '', enemy: '' };
/** F-85 晚批 #1：技能退场（击鼓传花类）回溯的"新鲜度"窗——退场换人帧与技能行同批到达
 *（主动换人相隔完整选招期）；超窗不回溯（默认归当前回合，可人工拖）。L1-019 近似判据。 */
const FORCED_SWITCH_BACKTRACK_MS = 6000;
/** F-85 晚批 #2：creature 形态级名单签名（变化 ⇒ notify → 面板在屏重推真身名）。 */
let battleCreaturesSig = '';

/** 已入列的技能施放去重键（随回合清空）。 */
const castSeenKeys = new Set<string>();
/**
 * 2026-10-20（F-183）：**归属未定的表演事件重试队列**（TS 内存）。
 * Rust 侧已改为 drain 消费，事件不会在后续轮询重放；若某帧因簇名/侧别未就绪归属
 * unknown，必须留在本队列下一轮重试，否则该动作永久丢失（回合机等不到对侧行动 ⇒
 * 两个回合并进一个回合）。随新局清空。
 */
const pendingPerformRows: PerformEventRow[] = [];
/** F-83：施放身份时间窗（同施放者槽位+技能 → 最近到达时刻；防多帧重放开局爆发重复行）。 */
const CAST_REPLAY_WINDOW_MS = 6000;
const castReplayLastAt = new Map<string, number>();
/** ADR-350 D（2026-11-17 局17）：归属重试预算（事件键 → 已重试拍数；随新局清）。 */
const castRetryAttempts = new Map<string, number>();

/**
 * ★ ADR-359（2026-11-18）：**施放事件→动作行 对拍计数**（perform parity）。
 *
 * 为什么需要：`perform` 事件是滚动缓存 + drain 消费，链路上有十来处 `continue`/`return`
 * 会静默不产行（去重、重放窗、归属未定、目录未就绪、批次异常…）。没有计数时，
 * 「本回合少了一条动作」只能靠用户发现。本对象让「事件数 − 行数 = 各类丢弃之和」可机判。
 *
 * 口径：只统计 **et=1**（技能/特性施放）——其他 et（伤害/效果/换人/阵亡）另有账本，
 * 不并入本对拍分母（避免把同步块当施放）。
 */
const perfParity = {
  /** 本局 drain 到的 et=1 原始条数（含重放）。 */
  rawEt1: 0,
  /** 通过 seenCastKeys（packet 级去重）后的条数。 */
  keyEt1: 0,
  /** 通过 6s 重放窗（施放者+技能级去重）后的条数 = 应产行上限。 */
  logicalEt1: 0,
  /** 实际产出的 cs: 行数（成功 push，含 trait 行）。 */
  csRows: 0,
  /** 目录未就绪（catalogsReady=false）被整批丢弃的事件数。 */
  dropCatalogsNotReady: 0,
  /** 整批解析/处理异常（外层 catch）时该批未处理完的条数（保守记 1 批）。 */
  dropBatchException: 0,
  /** 结算/清缓存时仍卡在重试队列的事件数（永久丢失）。 */
  dropRetryPendingAtEnd: 0,
  /** 重试预算（12 拍）耗尽被丢弃的事件数。 */
  dropRetryBudgetExceeded: 0,
  /** 重试队列上限（200）溢出被丢最旧的条数。 */
  dropRetryQueueOverflow: 0,
  /** pushAction 的 actionSeen 去重拒绝（同一行已存在）。 */
  dropActionSeen: 0,
  /** et=1 但 skillId 为空（本就不产行；单列以便区分「协议缺字段」与「我们丢了」）。 */
  et1NullSkill: 0,
  /** seenCastKeys 命中去重（同帧跨 poll 重读）。 */
  dedupSeenKey: 0,
  /** 6s 重放窗命中（多帧重放）。 */
  dedupReplayWindow: 0,
  /** 结算前主动 drain 时仍晚到的事件数（尽量补处理；补不了计此）。 */
  tailFlushLoss: 0,
};

/** ADR-359：只读快照（审计/门槛/测试用；返回副本，外加当前重试队列长度）。 */
export function getPerformParityCounters(): typeof perfParity & { pendingRetry: number } {
  return { ...perfParity, pendingRetry: pendingPerformRows.length };
}

/**
 * ADR-359：**施放↔动作行对拍结算**（局级）。闭合等式见 `auditCompare.classifyPerformParity`。
 *
 * 触发点：结算收尾（已先 `flushPerformEventsBeforeSettle`）。发现未归因差额 ⇒ warn
 * （说明还有未计数的丢行点，属审计要抓的洞）；全部归因且无丢 ⇒ 清掉旧发现。
 */
export function reportPerformParityAudit(): ReturnType<typeof classifyPerformParity> {
  const c = getPerformParityCounters();
  const cls = classifyPerformParity(c);
  const msg =
    `施放↔行 应成行 ${cls.expectedRows} / 实际 ${cls.rows} / 已归因丢 ${cls.attributedDrops}`
    + ` / 未归因 ${cls.unexplained}（丢失率 ${(cls.lossRatio * 100).toFixed(1)}%）`;
  if (cls.unexplained > 0 || cls.attributedDrops > 0 || cls.investigate) {
    noteAuditFinding({
      id: 'cast_row_parity',
      severity: cls.warn ? 'warn' : 'info',
      message: msg,
      detail: JSON.stringify(c),
    });
  } else {
    clearAuditFinding('cast_row_parity');
    diagLog('proto-truth', `[audit] cast_row_parity 闭合：${msg}`);
  }
  return cls;
}

/** ADR-359：新局清零（含重试队列）。 */
function resetPerformParity(): void {
  for (const k of Object.keys(perfParity) as Array<keyof typeof perfParity>) {
    perfParity[k] = 0;
  }
}

/**
 * ★ ADR-359：**最新池帧元信息**（0x131a `skill_pools`）。
 *
 * 审计用于区分三类「协议面缺席」：
 * ①池里根本没这个簇（`clusters` 不含）→ 协议未下发；
 * ②池有该簇但 `equippedIds` 空（`equippedCoverage` 不足）→ 协议缺字段；
 * ③池有面、槽→簇没解出（`getProtocolEquippedIdsForSlot` 返回 source='none'）→ 我们的映射问题。
 * 三者处置完全不同，合并成「协议[-]」会让排查走错方向。
 */
const poolFrameMeta: {
  receivedAtMs: number;
  clusters: number[];
  playerIds: number[];
  equippedCoverage: number;
} = { receivedAtMs: 0, clusters: [], playerIds: [], equippedCoverage: 0 };

/** ADR-359：池帧元信息只读快照。 */
export function getProtocolPoolFrameMeta(): {
  receivedAtMs: number;
  clusters: number[];
  playerIds: number[];
  equippedCoverage: number;
} {
  return {
    receivedAtMs: poolFrameMeta.receivedAtMs,
    clusters: [...poolFrameMeta.clusters],
    playerIds: [...poolFrameMeta.playerIds],
    equippedCoverage: poolFrameMeta.equippedCoverage,
  };
}

/**
 * ADR-359：**结算前收尾**——主动 drain 一次，把「结算窗口内晚到但未消费」的施放事件
 * 计入 `tailFlushLoss`；仍卡在重试队列的计入 `dropRetryPendingAtEnd` 并清空。
 *
 * 为什么不在结算后再补行：对局已结束，补行没有消费者；这里只需把「丢了多少」如实记账，
 * 让对拍等式闭合（rawEt1 = 行 + 各类丢弃之和）。
 */
export async function flushPerformEventsBeforeSettle(): Promise<void> {
  try {
    const raw = await invoke<string>('assistant_protocol_perform_events_drain');
    if (raw && raw !== '[]') {
      try {
        const rows = JSON.parse(raw) as Array<PerformEventRow>;
        perfParity.tailFlushLoss += rows.filter((r) => r.et === 1 && r.skillId != null).length;
      } catch {
        perfParity.dropBatchException += 1;
      }
    }
  } catch {
    /* 旧壳无 drain：不阻断结算 */
  }
  perfParity.dropRetryPendingAtEnd += pendingPerformRows.length;
  pendingPerformRows.length = 0;
}
/** 第 2 条（2026-10-13）：skillId → 最近施放时刻——多施放同窗（≥2 个不同 id）时横幅
 *  归属不明，F-43① 视觉覆盖与自动投票双闸（防应对场景对方技能名串行/入矿）。
 *  2026-11-04（ADR-276 D4/T3）：改为**按侧**记账——横幅本身带侧别（`ally_/enemy_skill_banner`
 *  区域决定），旧实现用全局集合 ⇒ 双方各出一招（每回合常态）即判「归属不明」，仲裁被
 *  整条关闭（实机 23/1166 = 2.0%）。按侧后只有**同一侧**近窗出现 ≥2 个不同 id 才弃配。 */
const recentCastIdAtBySide: Record<'my' | 'enemy' | 'unknown', Map<number, number>> = {
  my: new Map(),
  enemy: new Map(),
  unknown: new Map(),
};

/** 该侧近窗内不同施放 id 数（用于归属不明闸）。 */
function recentDistinctCastCount(side: 'my' | 'enemy' | 'unknown', windowMs = 6000): number {
  const now = Date.now();
  const map = recentCastIdAtBySide[side];
  let n = 0;
  for (const t of map.values()) if (now - t < windowMs) n += 1;
  return n;
}
/** F-83：重放拦截留痕一次（窗口内多次只打一条）。 */
let castReplayLogged = false;

/**
 * F-52 · 行动修正（半手动的正主，用户口径 2026-10-08：「我修正发生了什么，引擎按规则
 * 推断结果」）。修正一条**已成文的回合行动**：技能名/归属就地重建 + 自愈表沉淀 +
 * 语料留痕（协议 id 对表 + 横幅近值=视觉对账样本）。回合历史与 roundActions 同对象
 * 引用 ⇒ 修正即刻可见。
 */
const manualSkillNameOverrides = new Map<number, string>();

/**
 * F-76a（2026-10-11）：人工修正表装载/写盘（Rust `manual_corrections*` 命令）。
 * 此前 `manualSkillNameOverrides`/`manualAttribution` 均为窗口内存态——跨局存活但
 * **重启即丢**，用户修过的技能名/归属每局重修。落盘后跨重启存活，且这张表就是
 * 协议名表清洗的金标准原材料（id→正确名 逐条积累）。旧壳无命令 ⇒ 静默降级。
 */
let manualCorrectionsLoaded = false;
async function ensureManualCorrectionsLoaded(): Promise<void> {
  if (manualCorrectionsLoaded) return;
  manualCorrectionsLoaded = true; // 先置位：失败不重试轰炸（旧壳每次都错）
  try {
    const raw = await invoke<string>('manual_corrections_get');
    const j = JSON.parse(raw) as {
      skillNames?: Record<string, string>;
      attributions?: Record<string, { side?: string; pet?: string }>;
    };
    let nName = 0;
    for (const [k, v] of Object.entries(j.skillNames ?? {})) {
      const id = Number(k);
      if (id > 0 && typeof v === 'string' && v.trim()) {
        manualSkillNameOverrides.set(id, v.trim());
        nName += 1;
      }
    }
    let nAttr = 0;
    for (const [k, v] of Object.entries(j.attributions ?? {})) {
      const id = Number(k);
      if (id > 0 && v && (v.side === 'my' || v.side === 'enemy')) {
        manualAttribution.set(id, { side: v.side, pet: typeof v.pet === 'string' ? v.pet : '' });
        nAttr += 1;
      }
    }
    if (nName + nAttr > 0) {
      diagLog('proto-truth', `人工修正表装载：技能名 ${nName} 条 / 归属 ${nAttr} 条（F-76a 落盘，跨重启存活）`);
    }
    // CORR-RECOG-020（2026-10-12 用户口径「修正回写数据源，774 条随使用收敛」）：
    // 人工名字修正并入 skillById（id→名运行时缓存）——被 V48 unresolved 拦截的 id
    // 一旦人工定案即解除拦截（用户修正=表完整性认定，高于"待人工认定"状态）。
    applyManualNamesToSkillById();
  } catch {
    /* 旧壳无命令：维持内存态（同旧行为） */
  }
}

/**
 * ADR-120 P4 v1（2026-10-15）：**自愈层统一重放入口**——全部修正持久化形态（技能名/
 * 归属〔Rust manual_corrections 存储〕+ 精灵别名〔localStorage〕+ 我方锚〔localStorage〕）
 * 一次重放、一条留账。语义定位（ADR-120 §2.4）：这些表 = **S1 修正的持久化形态**——
 * 写入 = 登记一条 S1 修正；读取 = 重放应用。协议解析全准后修正自然稀少，本机制退化为
 * 无害管道（用户 2026-10-15 裁定）。存储统一（单一修正日志）留 P4 v2。
 */
export async function replayPersistedCorrections(): Promise<void> {
  await ensureManualCorrectionsLoaded();
  // 一次留账（轮询调用点幂等——每局/每次会话只记一条，防日志刷屏）。
  if (correctionsReplayLogged) return;
  correctionsReplayLogged = true;
  const aliases = petNameAliases.size;
  let ownAnchor = 0;
  try {
    if (typeof window !== 'undefined' && window.localStorage.getItem('loyshowdown_desktop_assistant.myPlayerId')) {
      ownAnchor = 1;
    }
  } catch {
    /* 存储不可用 */
  }
  diagLog(
    'proto-truth',
    `[修正重放] 自愈层就绪：技能名 ${manualSkillNameOverrides.size} 条 / 归属 ${manualAttribution.size} 条 / 别名 ${aliases} 条 / 我方锚 ${ownAnchor ? '已恢复' : '无'}（S1 修正持久化形态，跨重启存活）`,
  );
}
let correctionsReplayLogged = false;

/**
 * CORR-RECOG-020：人工名字修正并入 skillById（幂等，装载/别名填充后皆可调）。
 * 修正名覆盖已有条目的 name（人工裁决唯一真值）；新 id 补元数据空条（同别名补条口径）。
 */
function applyManualNamesToSkillById(): void {
  for (const [id, name] of manualSkillNameOverrides) {
    const prev = skillById.get(id);
    skillById.set(id, {
      name,
      type: prev?.type ?? '',
      power: prev?.power ?? 0,
      energyCost: prev?.energyCost ?? 0,
      priority: prev?.priority ?? null,
    });
  }
}

/** F-76a：修正写盘（fire-and-forget；失败仅留痕，不阻断 UI 修正流）。
 *
 * ADR-210：`evidence` = 该行推入时冻结的横幅证据（未收录 id 的名字来源）。随修正落盘后，
 * Rust 侧用 `skill_name_evidence_match(尾段, 名字)` 派生 tier（evidence / manual）——
 * **不是**用 OCR 名直填，而是给"人给的名字"配一条可复核的来源。
 */
function persistSkillNameCorrection(
  skillId: number,
  name: string,
  evidence?: BannerCastEvidence,
): void {
  void (async () => {
    try {
      await invoke('manual_correction_set_skill_name', {
        skillId,
        name,
        // 显式 null（缺省键在旧壳/严格反序列化下语义不清）：无证据 = null。
        evidenceJson: evidence
          ? JSON.stringify({ tail: evidence.tail, raw: evidence.raw, observedAt: evidence.at })
          : null,
      });
    } catch (e) {
      diagLog('proto-truth', `技能名修正落盘失败（旧壳或磁盘）：#${skillId} ${String(e)}`);
    }
  })();
}

function persistAttributionCorrection(skillId: number, side: 'my' | 'enemy', pet: string): void {
  void (async () => {
    try {
      await invoke('manual_correction_set_attribution', { skillId, side, pet });
    } catch (e) {
      diagLog('proto-truth', `归属修正落盘失败（旧壳或磁盘）：#${skillId} ${String(e)}`);
    }
  })();
}

/** 从行文提取【】内的名字（无正则）。 */
function bracketNameOf(text: string): string {
  const open = text.indexOf('【');
  const close = text.indexOf('】', open + 1);
  return open >= 0 && close > open ? text.slice(open + 1, close) : '';
}

/** 剥离行文侧别前缀（无正则）。 */
function stripSidePrefixOf(text: string): string {
  if (text.startsWith('我方')) return text.slice(2);
  if (text.startsWith('敌方')) return text.slice(2);
  return text;
}

/** 提取魔法行名字（「携带共鸣魔法：X」取冒号后 / 【X】取括号内）。 */
function magicNameOf(text: string): string {
  const br = bracketNameOf(text);
  if (br) return br;
  const idx = text.indexOf('：');
  return idx >= 0 ? text.slice(idx + 1).trim() : '';
}

/**
 * CORR-RECOG-020（2026-10-12 用户口径「同时改 4 个单位怎么判归属？缩小范围」）：
 * 归属自愈**传播闸**——人工归属修正只在「恰一候选」时全局套用：
 * - 该 skillId 在本局双方 roster 内恰一可学者（闭集唯一，如全队只有玳塔能学某技）⇒ 传播；
 * - 共享技能（聚能/多只可学）⇒ **永不传播**，修正只活在被改的那一行（行级精确落行）；
 * - 图鉴学习面缺席（未收录技/别名技无学习面数据）⇒ 视为共享，不传播（宁缺勿错）。
 * 判断依据不是「用户改过」而是闭集唯一性——修一处就是一处，不污染未来行。
 */
function attributionPropagatable(skillId: number, side: 'my' | 'enemy', pet: string): boolean {
  const owners = skillOwnerIndex.get(skillId);
  if (!owners || owners.size === 0) return false;
  const cands: string[] = [];
  for (const rs of ['my', 'enemy'] as const) {
    for (const nm of truth[rs]?.rosterNames ?? []) {
      if (nm && owners.has(nameKey(nm)) && !cands.includes(nm)) cands.push(nm);
    }
  }
  if (cands.length !== 1) return false; // 共享/歧义 ⇒ 行级止步
  // 唯一候选须与修正一致（防用错值污染）；侧别以 roster 实际所在侧校验。
  if (nameKey(cands[0]) !== nameKey(pet)) return false;
  for (const rs of ['my', 'enemy'] as const) {
    if ((truth[rs]?.rosterNames ?? []).some((nm) => nm && nameKey(nm) === nameKey(pet))) {
      return rs === side;
    }
  }
  return false;
}

export function correctRoundAction(
  round: number,
  index: number,
  patch: {
    name?: string;
    side?: 'my' | 'enemy';
    pet?: string;
    petTo?: string;
    hp?: number;
    damage?: number;
    /** 2026-10-14 修正交互全套（用户口径「支持删除/改事件类型」）：del=删行；kind=改行类型（行文按类型重建）。 */
    del?: boolean;
    kind?: ProtocolActionLine['kind'];
  },
): boolean {
  const entry = roundHistory.find((r) => r.round === round);
  const line = entry?.actions[index] ?? null;
  if (!line) return false;
  // 删除行（2026-10-14）：假行/多余行一键删除——用户此前只能改不能删。
  if (patch.del) {
    entry!.actions.splice(index, 1);
    // ADR-120 P3 修正传导（2026-10-15 用户口径「我修正了之后，面板的增益减益就应该
    // 相应改变」）：增益/效果行删除 ⇒ 状态源同步撤该条（S1 修正 → 状态栏投影重导）。
    if (line.kind === 'buff' && line.effectId != null && line.pet) {
      dropStatusSource(line.side, line.pet, line.effectId);
    }
    truth = { ...truth, roundActions: [...(truth.roundActions ?? [])] };
    rebuildStatStagesTruth();
    notify();
    diagLog('proto-truth', `[修正·删除] R${round} #${index}：「${line.text}」已删除${line.kind === 'buff' ? '（状态源同步撤）' : ''}`);
    return true;
  }
  const oldText = line.text;
  // 改事件类型（2026-10-14 修正交互全套）：先落 kind 并清 damageLine 专用标志，
  // 行文重建交下方既有 kind 分支（skill/trait/switch… 各自格式，子单位沿用）。
  if (patch.kind && patch.kind !== line.kind) {
    // ADR-120 P3 修正传导：增益行改型 = 用户裁定该增益不存在 ⇒ 状态源同步撤。
    if (line.kind === 'buff' && line.effectId != null && line.pet) {
      dropStatusSource(line.side, line.pet, line.effectId);
    }
    line.kind = patch.kind;
    line.damageLine = false;
  }
  let side = line.side;
  let pet = line.pet ?? '';
  if (patch.side && patch.side !== line.side) side = patch.side;
  if (patch.pet) {
    // 修正语义二分（2026-10-13 实机级联污染事故定案）：
    // ① **行动归属重指**（主语义）：目标名已存在于任一侧 roster ⇒ 用户在说「这条行动
    //    是那只已有精灵做的」——只改本行归属，**禁止**走 ADR-105 改名链。此前无条件
    //    setPetNameAlias 把整只精灵全局改名（实机巨噬针鼹→帅帅魔偶→加油蟹 互相吞并、
    //    侧别乱/重复精灵/换人误判/下回合全要重改的总根因）。
    // ② **改名修正**（窄语义）：目标名不在任何 roster ⇒ 识别把名字读错、或这只精灵
    //    真名就是目标名 ⇒ 才走别名表 + 全图传播（ADR-105 原语义，跨局归一）。
    const oldName = pet;
    if (oldName && oldName !== patch.pet) {
      const target = patch.pet;
      const targetKnown = (['my', 'enemy'] as const).some((rs) =>
        (truth[rs]?.rosterNames ?? []).some((nm) => nm && nameKey(nm) === nameKey(target)),
      );
      if (targetKnown) {
        diagLog(
          'proto-truth',
          `[修正·归属重指] R${round}#${index} 「${oldName}」→「${target}」（目标在 roster：仅改本行动归属，不动名字源）`,
        );
      } else {
        setPetNameAlias(oldName, target);
      }
    }
    pet = patch.pet;
  }
  // ADR-104：伤害行（元数据驱动重建，免正则反解）——伤害数/剩余血量/精灵名/侧别可修。
  // hp 修正 ⇒ 回写真值链（与协议刷新同路径）；对账留痕（「协议说 X、用户改 Y」=新可
  // 解析内容的对表素材面）。溢出段修正后不再重算（未知即省略）。
  if (line.damageLine) {
    if (patch.pet) line.pet = pet;
    if (typeof patch.damage === 'number' && patch.damage >= 0) line.damage = Math.round(patch.damage);
    if (typeof patch.hp === 'number' && patch.hp >= 0) {
      line.hpAfter = Math.min(99_999, Math.round(patch.hp));
      // 修正行自带侧别 ⇒ 归属侧单写（镜像局同名隔离，2026-10-14）。
      if (pet) {
        writeProtocolHp(side, pet, line.hpAfter);
        markHpEnergyTruthChanged(); // ADR-498 D2 v2：人工修正 hp 同样算本回合真值更新（fresh）
      }
    }
    line.text = `${sidePrefix(side)}${pet || '（点选精灵）'} 受到 ${line.damage ?? '?'} 伤害${line.hpAfter != null ? `（剩 ${line.hpAfter}）` : ''}`;
    diagLog(
      'proto-truth',
      `[修正·伤害] R${round}#${index} ${pet || '-'} 伤害=${line.damage ?? '-'} 剩=${line.hpAfter ?? '-'}（原文「${oldText}」——对表素材：协议值与人工值的偏差点）`,
    );
    return true;
  }
  // ADR-104：buff 行——效果名修正沉淀 effectNameOverrides（跨局存活）+ 行文/面板重建。
  if (line.kind === 'buff') {
    if (patch.pet) {
      line.pet = pet;
    }
    if (patch.side) line.text = `${sidePrefix(side)}${stripSidePrefixOf(line.text)}`;
    const name = patch.name?.trim();
    const verbMatch = line.text.match(/(获得效果|效果变化)/);
    const verb = verbMatch?.[1] ?? '获得效果';
    if (name && typeof line.effectId === 'number') {
      setEffectNameOverride(line.effectId, name);
      line.text = `${sidePrefix(side)}${pet} ${verb}【${name}】`;
      rebuildStatStagesTruth();
    }
    return true;
  }
  // CORR-RECOG-019（2026-10-12 用户实锤「换人行/魔法行/阵亡行都改不了」）：
  // 全 kind 重建——每类子单位（精灵/技能/特性/魔法名）都有确定的重建格式。
  // ADR-102：伤害行（damageLine）已在上方独立分支处理。
  if (line.kind === 'skill' || line.kind === 'trait') {
    const curName = bracketNameOf(line.text);
    const name = patch.name?.trim() || curName;
    const verb = line.kind === 'trait' ? '触发特性' : '使用了';
    line.text = `${sidePrefix(side)}${pet ? `${pet} ` : ' '}${verb}【${name}】`;
  } else if (line.kind === 'switch') {
    // 行文 `我方 A → B（换人）`：patch.pet=换出（A）、patch.petTo=换上（B），双子单位皆可改。
    const body = stripSidePrefixOf(line.text).replace(/（换人）$/, '').trim();
    const arrow = body.indexOf('→');
    let from = arrow >= 0 ? body.slice(0, arrow).trim() : body;
    let to = arrow >= 0 ? body.slice(arrow + 1).trim() : '';
    if (patch.pet) from = patch.pet;
    if (patch.petTo) to = patch.petTo;
    line.text = `${sidePrefix(side)} ${from} → ${to}（换人）`;
    pet = to;
    // ADR-120 P3 状态联锁（引擎规则镜像）：换人 = 换下场宠能力等级清零。
    if (from) clearStatStagesFor(from, side);
  } else if (line.kind === 'faint') {
    const name = patch.pet?.trim() || pet || stripSidePrefixOf(line.text).replace(/\s*阵亡$/, '').trim();
    line.text = `${sidePrefix(side)}${name} 阵亡`;
    pet = name;
    // ADR-120 P3 状态联锁（引擎规则镜像）：阵亡 = 在场效果全撤（增益随阵亡清）。
    if (name) clearEffectsForPet(name, side);
  } else if (line.kind === 'magic') {
    const name = patch.name?.trim();
    if (name) {
      const old = magicNameOf(line.text);
      if (old) line.text = line.text.split(old).join(name);
    }
    if (patch.side) line.text = `${sidePrefix(side)}${stripSidePrefixOf(line.text)}`;
  } else if (patch.side) {
    line.text = `${sidePrefix(side)}${stripSidePrefixOf(line.text)}`;
  }
  line.side = side;
  if (patch.pet || line.kind === 'switch' || line.kind === 'faint') line.pet = pet;
  if (patch.name?.trim() && line.skillId != null) {
    manualSkillNameOverrides.set(line.skillId, patch.name.trim());
    applyManualNamesToSkillById(); // CORR-RECOG-020：即时并入 id→名缓存（下次同 id 施放即用定案名）
    // ADR-210：证据只取该行推入时冻结的那条（`line.bannerEvidence`）——绝不回落到"近窗任意
    // 未匹配证据"，否则改一个已知技能名会把隔壁未收录施放的横幅挂上来。
    persistSkillNameCorrection(line.skillId, patch.name.trim(), line.bannerEvidence); // F-76a 落盘 + 别名表 provenance 回写
    // ADR-114 A3（用户口径「手动修改了夺目之后，他应该也能推断出来」）：特性名修正后
    // 立即重探进化（浪潮→夺目 类修正正是推断触发点）。
    if (line.kind === 'trait') {
      inferEvolutionFromTrait(line.pet ?? pet, patch.name.trim(), side, round);
    }
    const bannerNear = recentBannerSkillName(60_000);
    const ev = line.bannerEvidence;
    diagLog(
      'proto-truth',
      `[修正·行动] R${round} #${index}：「${oldText}」→「${line.text}」｜skill_id=${line.skillId} 名修正沉淀（未来自愈）｜横幅近值=${bannerNear ?? '无'}${ev ? `｜证据尾段=「${ev.tail}」（随修正落盘，tier 由写侧派生）` : '｜证据=无（tier=manual）'}`,
    );
  } else {
    diagLog('proto-truth', `[修正·行动] R${round} #${index}：「${oldText}」→「${line.text}」`);
  }
  if (line.skillId != null && (patch.side || patch.pet)) {
    manualAttribution.set(line.skillId, { side: side === 'unknown' ? 'my' : side, pet });
    persistAttributionCorrection(line.skillId, side === 'unknown' ? 'my' : side, pet); // F-76a
  }
  truth = { ...truth, roundActions: [...(truth.roundActions ?? [])] };
  // ADR-120 P3：任何修正统一重导状态栏投影（幂等、廉价）——「修正即全链生效」。
  rebuildStatStagesTruth();
  notify();
  return true;
}

/** 2026-10-14 修正交互全套：行内拖动排序（同回合内）。 */
export function reorderRoundAction(round: number, from: number, to: number): boolean {
  const entry = roundHistory.find((r) => r.round === round);
  if (!entry) return false;
  const n = entry.actions.length;
  if (from === to || from < 0 || from >= n || to < 0 || to >= n) return false;
  const [moved] = entry.actions.splice(from, 1);
  entry.actions.splice(to, 0, moved);
  truth = { ...truth, roundActions: [...(truth.roundActions ?? [])] };
  notify();
  diagLog('proto-truth', `[修正·排序] R${round}：#${from} → #${to}「${moved.text}」`);
  return true;
}

/**
 * 2026-10-14 实机批 item2（用户口径「把行动直接拖到下一回合，这样更直观」）：
 * **跨回合拖动归置**——行归属改判到目标回合。
 *
 * 语义边界（不越 ADR-094）：本修正只改**回放账本的行归置**（F-52「修正发生了什么」家族，
 * 显示层真值），不动引擎回合状态机（decision 单源仍在 Rust round_assembly）；典型用例 =
 * 换人行归阵亡回合 / 晚一拍的行动归上一回合（item7 恐吓归回合9类）。目标回合无账本
 * 条目（拖向未收束回合）⇒ 建条目承接（round 序插入，升序保持）。
 */
export function moveActionToRound(
  fromRound: number,
  from: number,
  toRound: number,
  toIndex?: number,
): boolean {
  if (fromRound === toRound) return reorderRoundAction(fromRound, from, toIndex ?? from);
  const src = roundHistory.find((r) => r.round === fromRound);
  if (!src || from < 0 || from >= src.actions.length) return false;
  const [moved] = src.actions.splice(from, 1);
  let dst = roundHistory.find((r) => r.round === toRound);
  if (!dst) {
    dst = { round: toRound, actions: [] };
    // 保持 round 升序插入（账本遍历序 = 回放序）。
    const at = roundHistory.findIndex((r) => r.round > toRound);
    if (at === -1) roundHistory.push(dst);
    else roundHistory.splice(at, 0, dst);
  }
  const idx = toIndex == null ? dst.actions.length : Math.max(0, Math.min(dst.actions.length, toIndex));
  dst.actions.splice(idx, 0, moved);
  truth = { ...truth, roundActions: [...(truth.roundActions ?? [])] };
  notify();
  diagLog('proto-truth', `[修正·跨回合归置] R${fromRound}#${from} → R${toRound}#${idx}「${moved.text}」`);
  return true;
}

/** 2026-10-14 修正交互全套：手动补录动作行（对齐手动记录面板语义；插入到该回合行尾）。 */
export function insertRoundAction(round: number, line: ProtocolActionLine): boolean {
  const entry = roundHistory.find((r) => r.round === round);
  if (!entry) return false;
  entry.actions.push(line);
  truth = { ...truth, roundActions: [...(truth.roundActions ?? [])] };
  // ADR-120 P3：补录即入账——增益行经账本投影直接进状态栏（零额外状态面）。
  rebuildStatStagesTruth();
  notify();
  diagLog('proto-truth', `[修正·补录] R${round}：「${line.text}」`);
  return true;
}

/**
 * F-43④（2026-10-07 实锤：16 回合只闭合 10 次——敌方行缺失的回合「双方都行动过」条件
 * 永不满足，事件跨回合囤积在「本回合」区）：回合边界（协议 turnHint）推进即**强制收束**
 * 当前累积桶——把未标记侧视作已行动收口，事件不再滞留。
 * **ADR-094（2026-10-10）**：判定语义已下沉 Rust（`boundary` 决策），本函数只剩 ⑤ 位置
 * 的驱动入口（名字保留 = poll 调用点可读）。
 */
function forceFinalizeRoundAtBoundary(hint: number | null): void {
  driveRoundMachine('boundary', hint);
}

/**
 * 共鸣魔法名表（**三编码空间合并**，2026-09-24）：协议 magicId 段（100002=愿力强化 等，
 * 源=初版内置表）＋种子表 item_id（104XXX）＋种子表 skill_id（7010XXX）。未知名 ⇒ `魔法{id}`
 * 如实显示（100255/100286 待下一局对认定名，禁猜）。
 */
let MAGIC_NAMES: Record<number, string> | null = null;
/** V48：每玩家本局出现过的 magicId 集合（「一局一种」规则的校验依据）。 */
const magicIdsByPlayer = new Map<number, Set<number>>();
/** 违规留痕去重（同玩家只打一条）。 */
const magicViolationLogged = new Set<number>();
/** F-77：resonance（0x132c f35）skillId 名表未命中的留痕去重（同 id 只打一条）。 */
const resonanceUnknownLogged = new Set<number>();
/**
 * 2026-11-04：本局协议给出的共鸣魔法名（0x132c f35 → MAGIC_NAMES）。
 *
 * 用途 = 引擎播种的**协议回退源**：未导入队伍时 `getImportedResonanceMagic()` 为空，
 * 引擎 `has_resonance_magic()` 恒 false ⇒ 合法动作里永远没有愿力（实机用户报障）。
 * 协议已给出真值，就不该让引擎靠导入配置猜。`null` = 尚未观测到（不猜）。
 */
let protocolResonanceName: string | null = null;

/** 读本局协议共鸣魔法名（未观测 ⇒ null）。 */
export function getProtocolResonanceName(): string | null {
  return protocolResonanceName;
}

/**
 * 愿力强化共鸣的 skill_id（种子表 `resonance_magics.json` skill_id 空间；与 `0x132c f35`
 * resonance 的 `skillId` 同空间：7010010=光合治愈 / 7010020=愿力强化 / 7010070=进化之力）。
 */
export const WISH_RESONANCE_SKILL_ID = 7010020;

/**
 * 观测到的共鸣魔法**施放**（`et=29` 角色技 `BPT_ROLE_SKILL_CAST`）按侧记录——一队一种
 * 共鸣魔法 ⇒ 观测到该侧施放的不是愿力强化（如光合治愈 / 进化之力）即可排除该侧携带
 * 愿力强化（ADR-313 D4；2026-12-15 实机：敌方使用光合治愈后仍显示愿力冲击）。
 * `null` = 尚未观测到（不猜）。新局清空。
 */
const observedResonanceBySide: {
  my: { skillId: number; name: string } | null;
  enemy: { skillId: number; name: string } | null;
} = { my: null, enemy: null };

/** 读某侧已观测到的共鸣魔法施放（未观测 ⇒ null）。 */
export function getObservedResonanceMagic(
  side: 'my' | 'enemy',
): { skillId: number; name: string } | null {
  return observedResonanceBySide[side];
}

/**
 * ADR-405 D4：按**簇号**读本局已收的协议技能栏（et=35/20；`petId` = 簇空间）。
 *
 * 用途 = 结算快照给敌方逐只补 4 技（快照装配发生在清缓存前，此时本表仍在）。
 * 返回只读快照副本（调用方不得改写内部账本）。
 */
export function getProtocolSkillBarByCluster(): Map<number, number[]> {
  return new Map(skillBarByCluster);
}

/**
 * ADR-473 诊断批：协议技能 id → 名（**内置表优先**，回落图鉴；查不到 = null）。
 * 回落顺序与 `getProtocolSkillMeta`（动态栏补行的名源）逐字对齐——两表异名的 id
 * （如 7130330 图鉴「虫蛊」vs 内置「振翅」）顺序不一致时，补行名会落不进真值名集合
 * ⇒ 窄类误报（复核 low）。供黑匣子「无 id 行」名比较把**已清洗协议通道**
 * （簇技能栏 / 动态栏）的 id 解成名并进真值名集合。
 */
export function getProtocolSkillNameById(id: number): string | null {
  if (!Number.isFinite(id) || id <= 0) return null;
  return PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? skillById.get(id)?.name ?? null;
}

const FALLBACK_MAGIC_NAMES: Record<number, string> = {
  100001: '光合治愈', 100002: '愿力强化', 100003: '闪焰爆发',
  100004: '节流术', 100005: '遁逃术', 100006: '噩梦纠缠', 100007: '进化之力',
};
/**
 * ★ ADR-357：游戏 `SKILL_CONF` 的技能名（名称权威，ADR-349）——技能 id → 名。
 * 用途：别名表「正名」步必须让它；名字冲突时审计留痕并保留 SKILL_CONF 名。
 */
const gameConfNameById = new Map<number, string>();
/** 技能 id → 图鉴条目（懒加载）。ADR-105：增 description（效果命名推断素材）。 */
const skillById = new Map<
  number,
  {
    name: string;
    type: string;
    power: number;
    energyCost: number;
    priority: number | null;
    /** 物理/魔法/状态/防御（2026-11-14：引擎技能面快照 `category` 按 id 取，不再靠名字猜） */
    category?: string;
    description?: string;
  }
>();

/**
 * 图鉴名在册判定（2026-12-28，bannerBackfillGate ① 采信门的数据源）：
 * 名字集合按 `skillById` 当前规模惰性缓存（懒加载完成后重建一次）。
 * 用途：横幅「已对齐名」必须在册才可信——零候选透传的 OCR 原文不在册 ⇒ 拒采信。
 */
let dexSkillNameCache: { size: number; names: Set<string> } | null = null;
function dexHasSkillName(name: string): boolean {
  if (!dexSkillNameCache || dexSkillNameCache.size !== skillById.size) {
    const names = new Set<string>();
    for (const meta of skillById.values()) {
      if (meta.name) names.add(meta.name);
    }
    dexSkillNameCache = { size: skillById.size, names };
  }
  return dexSkillNameCache.names.has(name);
}
/**
 * F-41（2026-10-07）：图鉴反查索引——物种名（nameKey，形态后缀已剥）→ 该物种**学习面**
 * 技能 id 集 + 特性名集（含首领分支特性 leaderTraitName）。`ownerOfSkill` 池零命中时的
 * 第二证据层：协议名单 12 只内反查「谁可能带这个技能/特性」。学习面 ≠ 本局携带 ⇒ 证据
 * 弱于 0x131a 池，只采唯一/单侧裁定（见 `attributeByCatalog`）。
 */
const formsBySpeciesKey = new Map<string, { skillIds: Set<number>; traitNames: Set<string> }>();
/** CORR-RECOG-019：特性归属闭集反查（特性名 key → 拥有者物种名 key 集）。 */
const traitOwnerIndex = new Map<string, Set<string>>();
/** 2026-10-15 进化推断（ADR-114 A3）：特性名 → 拥有该特性的形态（宠名+家族）。
 *  判据（用户口径）：**特性随形态变**——触发了属于另一形态的特性 ⇒ 该回合已用进化之力。 */
const traitToForms = new Map<
  string,
  Array<{ petName: string; family: string; isLord?: boolean }>
>();
/** 宠物名（nameKey）→ 家族名（进化推断的同族判据）。 */
const petFamilyByName = new Map<string, string>();
/** 进化推断去重（同宠同判一局一次；防重复触发/重放刷屏）。 */
const evolutionInferred = new Set<string>();
/** 特性名全集（面板特性修正候选——类别正确的候选源，不混技能）。 */
const traitNameSet = new Set<string>();
/** CORR-RECOG-020：技能归属闭集反查（skillId → 可学者物种名 key 集）。 */
const skillOwnerIndex = new Map<number, Set<string>>();
/** F-41：图鉴反查归属留痕去重（同 skillId 只记一条，防逐回合刷屏）。 */
const learnsetAttributionLogged = new Set<number>();
// V61b/V65：协议段技能名表（权威覆盖图鉴名）——抽共享数据文件（protocolTruthFeed 与
// Overlay 修正弹层共用，L1-016 单一来源）。
import { PROTOCOL_BUILTIN_SKILL_NAMES, isCounterVariantSkillName, protocolSkillNameToEngine } from '../data/protocolBuiltinSkills';
import { BUFF_EFFECT_ICON } from '@web/data/effectIconMap.generated';
/** V48：特性 id 集合（200xxx 段，payload.type=2 被动）——施放行文用「触发特性」而非「使用技能」。 */
const traitIds = new Set<number>();
/**
 * 特性 id → 名（权威表 `skill_id_alias.traits`，2026-11-10 补接）。
 *
 * 现状缺口：`skillById` 只由图鉴 `skills.json` 填充，**不含特性名**，而 traits 表此前只被
 * 读成 id 集合（`traitIds`）——名字被丢掉 ⇒ 实机 64「敌方龙棋士 触发特性【特性（未收录#200316）】」
 * （服务端表里 200316 = 冷光源，引擎亦有 `leng_guang_yuan_trait.rs`）。
 * 显示链路只有 `isTrait` 分类，没有名字源；此处补上名字查表（不动 skillById，防特性被
 * 当技能参与技能面统计）。
 */
const traitNameById = new Map<number, string>();
/**
 * F-79（2026-10-11 实机 #280030 错通道）：**2xxxxx 六位段 = 特性 id 段**——200xxx 装备特性
 * （V48 定案）+ 280xxx 裁决特性（CORR-RECOG-016 用户定案「280xxx=特性 id 段，裁决 280025
 * 同段」）。id 空间事实非猜测（L1-019 安全）：精选 traitIds 表未覆盖的该段 id 一律按特性
 * 路由——防「敌方 使用了【技能（未收录#280030）】」把特性当技能上屏/参与侧别推断。
 *
 * ADR-218 D5.1：导出供 mirror 的 `deriveCounter` 桥实现使用（counter 单源的 is_trait 谓词）。
 */
export function isTraitId(id: number | null | undefined): boolean {
  if (id == null || id <= 0) return false;
  // ADR-217：图鉴 trait id 全集（含 300xxx 段 69 个——`skill_id_alias.traits` 与 Rust 名字表
  // 都不含它们，旧判据会把「旧玩具 300068」这类特性当技能路由）。
  return traitIds.has(id) || (id >= 200000 && id < 300000) || catalogTraitIds.has(id);
}
/**
 * ADR-217：图鉴特性 id 全集（`pets.json` 各形态 `trait.id`）。
 *
 * 为什么需要：id 段不是只有 200xxx / 280xxx——图鉴 246 个 trait id 里 **69 个在 300xxx**
 * （刺肤 300005 / 虫群鼓舞 300047 / 旧玩具 300068…）。名字表（aliasDoc.traits、Rust
 * `skill_name_extra` / `effect_name`）都不含该段 ⇒ 旧 `isTraitId` 把它们当技能：
 * 行文写成「使用了【旧玩具】」、进施放账本、进化推断不跑。图鉴是唯一能补齐的来源。
 */
const catalogTraitIds = new Set<number>();
/** ADR-217：图鉴 trait id → 特性名（并入 `skillById` 的原料，见 catalog 装载段）。 */
const catalogTraitNameById = new Map<number, string>();
/** confId → 精灵名（名单映射）。 */
const confToName = new Map<number, string>();
/** confId → 形态名（`game_base_conf_id` 是 form 级 id；空串形态不入表）。 */
const confToForm = new Map<number, string>();
/** 簇 id → 精灵名（0x132c roster 映射，每次轮询重建）。 */
const clusterToName = new Map<number, string>();
/** ADR-178（2026-10-22）：簇 → 协议实例锚（0x132c roster 行 `entity`，与 0x1316/0x131a
 * creature `f1` 同空间，ADR-114 实测绑定 100%）。随 0x132c 摄取建、随簇表同点清。
 * 引擎写路径（技能池回写/注入行/播种定位）的**身份键**——名字降级为显示层。 */
const clusterToEntity = new Map<number, number>();
/** 玩家 id → 簇升序名单（`formConfId` = 0x132c f11 原值；ADR-293 随机位判据原料）。 */
const playerRoster = new Map<
  number,
  Array<{
    cluster: number;
    name: string;
    form: string;
    hp: number;
    hpMax: number;
    /** 0x132c f12 物种/形态级 conf（`game_base_conf_id` 同空间；玩家改不了 ⇒ 结构键）。 */
    confId?: number;
    formConfId?: number;
  }>
>();

/**
 * ★ 2026-11-14 供给区（用户问「机幕方舟随机 3 只为何 789 区看不到」）：
 * 0x132c roster 的 `displayOnly` 行（簇 7-9 我方 / 407+ 敌方接段）= 生成候选展示位，
 * 协议完整给出（conf + HP；账本实锤：炮米花 385/385、游蛇魔使 362/362、深渊蛙 0/413）。
 * 旧闸（ADR-302 D13）**整行丢弃** ⇒ 面板 789 槽永远无数据源。现改为**分流收集**：
 * 仍不进 playerRoster/clusterToName/nameToFormAll/hpByNameAll/judgeMyPlayerId
 * （D13 防污染初衷不变），只经 [`getProtocolSupplyPets`] 供面板 7+ 槽渲染。
 */
export interface ProtocolSupplyPet {
  /** 供给簇（我方 7-9 / 敌方 407+ 接段；展示位编码，非战斗簇）。 */
  cluster: number;
  /** 图鉴物种名（conf→名；无名 conf 跳过不造名）。 */
  name: string;
  hp: number;
  hpMax: number;
  formConfId?: number;
  /**
   * ★ 2026-11-14 用户追问「这三只的性格/技能拿不到吗」——**拿得到**：
   * nature = creature 块 `nature`（f7 原始值）；skillIds = creature `dynamicSkills`
   * ∪ 0x131a 簇池（簇 7-9 每回合 100% 下发）；level/liveLevel 同源。
   * 个体值协议不下发（只能靠实战观测反推）——数据边界，不在此呈现。
   */
  nature?: number | null;
  /** 2026-12-14：有效性格 id（nature + f56/f57 覆盖；三字段齐才给值，敌侧/缺字段 = null）。 */
  effectiveNature?: number | null;
  skillIds?: number[];
  /** 该供给宠当前是否在场（creature `onField`；机幕方舟用 et=13 换入换出）。 */
  onField?: boolean;
  /** 数据来源：creature（局中早源，开局第 1-3 拍即达）/ roster（0x132c 结算帧补 HP+簇）。 */
  sources?: string[];
  /** 图鉴 conf（creature 侧 join 键——实测 creature 无 clusterId，conf 是唯一稳定身份）。 */
  confId?: number;
}
const supplyPets: { my: ProtocolSupplyPet[]; enemy: ProtocolSupplyPet[] } = { my: [], enemy: [] };

// ── ★ ADR-423 D1/D2：实际伤害账 + 能力矩阵（Rust 单源产物的 TS 消费面）─────────────

/**
 * 一条协议观测的实际伤害（本局某技能**最近一次施放**的合计）。
 *
 * 数据源 = `assistant_protocol_damage_ledger`（Rust `damage_ledger` 单源聚合，
 * 与 Android 同源）。`damage` = 未截断真伤害（≠ 实扣血，击杀段有溢出）。
 */
export interface ProtocolObservedDamage {
  skillId: number;
  actorSlot: number | null;
  targetCluster: number | null;
  round: number | null;
  damage: number;
  hpAfter: number | null;
  hits: number;
  packetIndex: number;
  atMs: number | null;
  // ── ADR-444 D4.1：BattleTruth join 的身份/存活标签（旧壳缺省 = null/undefined）──
  actorEntity?: number | null;
  actorName?: string | null;
  actorRosterSlot?: number | null;
  targetEntity?: number | null;
  targetName?: string | null;
  targetRosterSlot?: number | null;
  actorAliveAtCast?: boolean | null;
  targetAliveAtCast?: boolean | null;
  skillEffectivePower?: number | null;
  defenseSkillId?: number | null;
  defenseUsed?: boolean | null;
  defenseMatched?: boolean | null;
  defenseTriggered?: boolean | null;
  defenseReduction?: number | null;
}

/** 能力矩阵（ADR-423 D2）：模式 + 单一结论码 + 逐功能三态。 */
export interface ProtocolCapability {
  mode: 'ladder' | 'friend' | 'pve' | 'spectate' | 'local_sim' | 'unknown';
  conclusion:
    | 'turn_stream_active'
    | 'local_simulation'
    | 'waiting_turn_stream'
    | 'no_session_key'
    | 'stream_stalled';
  rows: Array<{ feature: string; status: 'available' | 'conditional' | 'unsupported' }>;
  facts?: {
    battleConfId?: number | null;
    keyReady?: boolean;
    supplyPresent?: boolean;
    turnFrames?: number;
    performFrames?: number;
    settleSeen?: boolean;
    elapsedMs?: number | null;
    sinceLastTurnMs?: number | null;
  };
}

let damageLedgerTotal = 0;
/** 技能 id → 最新一条实际伤害（Rust `latest` 列表）。 */
const damageLedgerLatest = new Map<number, ProtocolObservedDamage>();
/** ADR-444 D4.2：按「攻方 → 受方 → 技能」的最新实测（Rust `latestByActorTargetSkill`）。 */
let damageLedgerPairs: ProtocolObservedDamage[] = [];
/** 技能 id → 展示名（懒解析缓存；名表随数据包更新时随局清空）。 */
const damageLedgerResolvedNames = new Map<number, string>();
let protocolCapability: ProtocolCapability | null = null;
let protocolCapabilityKey = '';

function normObsName(n: string): string {
  return (n || '').replace(/[[\u200b-\u200d\ufeff]]/g, '').replace(/\s+/g, '');
}

/**
 * 取某技能的「上回合实际」（ADR-423 D1 技能格数据源）。
 *
 * 匹配顺序：技能 id 直查 → 名（规范名归一）比对。都miss ⇒ `null`（不猜）。
 * 调用方（镜像/DTO）只做呈现，不得自行从 `sync[]` 二次聚合（L1-016）。
 */
export function getProtocolObservedDamageForSkill(
  skillId?: number | null,
  skillName?: string | null,
): ProtocolObservedDamage | null {
  if (typeof skillId === 'number' && skillId > 0) {
    const hit = damageLedgerLatest.get(skillId);
    if (hit) return hit;
  }
  const want = normObsName(skillName ?? '');
  if (!want) return null;
  for (const [id, row] of damageLedgerLatest) {
    let nm = damageLedgerResolvedNames.get(id);
    if (nm === undefined) {
      nm = protocolSkillNameOf(id) ?? '';
      damageLedgerResolvedNames.set(id, nm);
    }
    if (nm && normObsName(nm) === want) return row;
  }
  return null;
}

/**
 * ADR-444 D4.2：取「攻方 → 受方 → 技能」最近一次实测（对位匹配键，不含 round/HP）。
 *
 * - 槽位 = **协议名单槽（0..5）**；`actorSide/targetSide` = 协议侧别（my/enemy）。
 * - 行内 `actorRosterSlot/targetRosterSlot` 优先（BattleTruth join），旧壳用 actorSlot/
 *   targetCluster 解（1..6 / 401..406）。
 * - 槽位未知时按名字（规范名）匹配；仍不中 ⇒ null（不猜）。
 * - 存活标签不在此过滤（调用方按 `actorAliveAtCast/targetAliveAtCast` 决定是否作主值）。
 */
export interface ObservedPairQuery {
  actorSide: 'my' | 'enemy' | null;
  actorSlot: number | null;
  actorName?: string | null;
  targetSide: 'my' | 'enemy' | null;
  targetSlot: number | null;
  targetName?: string | null;
  skillId?: number | null;
  skillName?: string | null;
}

/** 实测对位匹配失败原因（诊断/黑匣子；不改变匹配语义）。 */
export type ObservedPairMissReason =
  | 'ok'
  | 'skill_id_mismatch'
  | 'skill_name_unknown'
  | 'skill_name_mismatch'
  | 'actor_side_mismatch'
  | 'actor_side_unresolved'
  | 'actor_slot_mismatch'
  | 'actor_slot_unresolved'
  | 'actor_name_mismatch'
  | 'target_side_mismatch'
  | 'target_side_unresolved'
  | 'target_slot_mismatch'
  | 'target_slot_unresolved'
  | 'target_name_mismatch';

interface NormalizedPairQuery {
  actorSide: 'my' | 'enemy' | null;
  actorSlot: number | null;
  actorName: string;
  targetSide: 'my' | 'enemy' | null;
  targetSlot: number | null;
  targetName: string;
  skillId: number | null;
  skillName: string;
}

function normalizePairQuery(args: ObservedPairQuery): NormalizedPairQuery {
  return {
    actorSide: args.actorSide,
    actorSlot: args.actorSlot,
    actorName: normObsName(args.actorName ?? ''),
    targetSide: args.targetSide,
    targetSlot: args.targetSlot,
    targetName: normObsName(args.targetName ?? ''),
    skillId:
      typeof args.skillId === 'number' && args.skillId > 0 ? args.skillId : null,
    skillName: normObsName(args.skillName ?? ''),
  };
}

/** 技能 id → 展示名（懒解析缓存；与 getProtocolObservedDamageForPair 共用单点）。 */
function observedSkillNameOf(id: number): string {
  let nm = damageLedgerResolvedNames.get(id);
  if (nm === undefined) {
    nm = protocolSkillNameOf(id) ?? '';
    damageLedgerResolvedNames.set(id, nm);
  }
  return nm;
}

/** 簇 id →（侧别,槽位）；base 由 `decodeClusterSlot` 单点取本局我方段基。 */
function decodedClusterOf(
  cluster: number | null | undefined,
): { side: 'my' | 'enemy'; slot: number } | null {
  return typeof cluster === 'number' && cluster > 0 ? decodeClusterSlot(cluster) : null;
}

/**
 * 实测行与查询的匹配判定（**唯一判定口**；`getProtocolObservedDamageForPair` 与审计共用）。
 *
 * 侧别/槽位只走 `decodeClusterSlot`（基感知）——旧实现硬编码 `1..6=my / 401..406=enemy`，
 * 在我方 base=401 的局里把 actor=406 的实测整条拒掉（实机 286 未上屏）。
 */
function matchObservedDamageRow(
  r: ProtocolObservedDamage,
  q: NormalizedPairQuery,
): ObservedPairMissReason {
  if (q.skillId != null && r.skillId !== q.skillId) return 'skill_id_mismatch';
  if (q.skillId == null && q.skillName) {
    const nm = observedSkillNameOf(r.skillId);
    if (!nm) return 'skill_name_unknown';
    if (normObsName(nm) !== q.skillName) return 'skill_name_mismatch';
  }
  const rActor = decodedClusterOf(r.actorSlot);
  const rActorSide = rActor?.side ?? null;
  const rActorSlot =
    typeof r.actorRosterSlot === 'number' ? r.actorRosterSlot : rActor?.slot ?? null;
  if (q.actorSide && rActorSide && rActorSide !== q.actorSide) return 'actor_side_mismatch';
  if (q.actorSide && !rActorSide && (!q.actorName || normObsName(r.actorName ?? '') !== q.actorName)) {
    return 'actor_side_unresolved';
  }
  if (q.actorSlot != null) {
    if (rActorSlot != null && rActorSlot !== q.actorSlot) return 'actor_slot_mismatch';
    if (rActorSlot == null && (!q.actorName || normObsName(r.actorName ?? '') !== q.actorName)) {
      return 'actor_slot_unresolved';
    }
  } else if (q.actorName && normObsName(r.actorName ?? '') !== q.actorName) {
    return 'actor_name_mismatch';
  }
  const rTarget = decodedClusterOf(r.targetCluster);
  const rTargetSide = rTarget?.side ?? null;
  const rTargetSlot =
    typeof r.targetRosterSlot === 'number' ? r.targetRosterSlot : rTarget?.slot ?? null;
  if (q.targetSide && rTargetSide && rTargetSide !== q.targetSide) return 'target_side_mismatch';
  if (q.targetSide && !rTargetSide && (!q.targetName || normObsName(r.targetName ?? '') !== q.targetName)) {
    return 'target_side_unresolved';
  }
  if (q.targetSlot != null) {
    if (rTargetSlot != null && rTargetSlot !== q.targetSlot) return 'target_slot_mismatch';
    if (rTargetSlot == null && (!q.targetName || normObsName(r.targetName ?? '') !== q.targetName)) {
      return 'target_slot_unresolved';
    }
  } else if (q.targetName && normObsName(r.targetName ?? '') !== q.targetName) {
    return 'target_name_mismatch';
  }
  return 'ok';
}

export function getProtocolObservedDamageForPair(
  args: ObservedPairQuery,
): ProtocolObservedDamage | null {
  const rows = damageLedgerPairs.length > 0 ? damageLedgerPairs : [...damageLedgerLatest.values()];
  if (rows.length === 0) return null;
  const q = normalizePairQuery(args);
  // 技能身份不可判 ⇒ 不猜（否则会把任意技能的实测挂到该行）。
  if (q.skillId == null && !q.skillName) return null;
  let best: ProtocolObservedDamage | null = null;
  for (const r of rows) {
    if (matchObservedDamageRow(r, q) !== 'ok') continue;
    if (!best) {
      best = r;
      continue;
    }
    const newer = (r.round ?? -1) !== (best.round ?? -1)
      ? (r.round ?? -1) > (best.round ?? -1)
      : (r.atMs ?? 0) >= (best.atMs ?? 0);
    if (newer) best = r;
  }
  return best;
}

/**
 * 实测对位匹配审计（2026-12-02）：返回账行数 / 各失败原因计数 / 前 3 条反例。
 *
 * 只读诊断；用于 `[实测·对位] 未命中` 日志与黑匣子，回答「为什么这条实测没上屏」。
 */
export function auditProtocolObservedDamageForPair(args: ObservedPairQuery): {
  rows: number;
  reasons: Record<string, number>;
  sample: Array<{
    reason: string;
    skillId: number;
    actorSlot: number | null;
    targetCluster: number | null;
    actorRosterSlot?: number | null;
    targetRosterSlot?: number | null;
    actorName?: string | null;
    targetName?: string | null;
  }>;
} {
  const rows = damageLedgerPairs.length > 0 ? damageLedgerPairs : [...damageLedgerLatest.values()];
  const q = normalizePairQuery(args);
  const reasons: Record<string, number> = {};
  const sample: Array<{
    reason: string;
    skillId: number;
    actorSlot: number | null;
    targetCluster: number | null;
    actorRosterSlot?: number | null;
    targetRosterSlot?: number | null;
    actorName?: string | null;
    targetName?: string | null;
  }> = [];
  for (const r of rows) {
    const reason = matchObservedDamageRow(r, q);
    reasons[reason] = (reasons[reason] ?? 0) + 1;
    if (reason !== 'ok' && sample.length < 3) {
      sample.push({
        reason,
        skillId: r.skillId,
        actorSlot: r.actorSlot,
        targetCluster: r.targetCluster,
        actorRosterSlot: r.actorRosterSlot,
        targetRosterSlot: r.targetRosterSlot,
        actorName: r.actorName,
        targetName: r.targetName,
      });
    }
  }
  return { rows: rows.length, reasons, sample };
}

/** 能力矩阵快照（null = 未采/旧壳；消费端按「未知」处理，不得当「全部可用」）。 */
export function getProtocolCapability(): ProtocolCapability | null {
  return protocolCapability;
}

/** 能力矩阵某功能状态；矩阵缺席 ⇒ `null`（未知，不等于可用）。 */
export function getCapabilityStatus(feature: string): 'available' | 'conditional' | 'unsupported' | null {
  return protocolCapability?.rows.find((r) => r.feature === feature)?.status ?? null;
}
/** 供给簇→名（et=37 供给动作行 / 施放归属的名字解析；与战斗簇表隔离，防 7-9 簇混入六槽归属链）。 */
const supplyClusterToName = new Map<number, string>();
/** 供给 confId→簇（学习表：0x132c displayOnly 行 + et=13 换入事件；creature 无 clusterId 时的桥）。 */
const supplyClusterByConf = new Map<number, number>();

/**
 * 供给簇结构绑定（技能集交集联立）：creature 侧给 name/conf/nature/skills，池侧给
 * cluster/equippedIds，两边同源（0x131a）但无共同键 ⇒ 用**技能集合**做结构键。
 * 交集 ≥3 且唯一最大者才绑（并列/不足 = 不猜，L1-019）。
 */
function bindSupplyClustersBySkills(): void {
  const base = myClusterBase();
  const enemyBase = base === 401 ? 1 : 401;
  for (const side of ['my', 'enemy'] as const) {
    const lo = (side === 'my' ? base : enemyBase) + 6;
    const clusters: number[] = [lo, lo + 1, lo + 2];
    for (const pet of supplyFromCreatures[side]) {
      if (pet.cluster > 0) continue;
      const mine = new Set(pet.skillIds ?? []);
      if (mine.size < 3) continue;
      let best = 0;
      let bestCluster = 0;
      let tie = false;
      for (const c of clusters) {
        if (supplyClusterToName.has(c)) continue; // 已绑给别的供给宠
        const pool = clusterEquippedIds.get(c) ?? [];
        if (pool.length === 0) continue;
        const hit = pool.filter((id) => mine.has(id)).length;
        if (hit > best) { best = hit; bestCluster = c; tie = false; }
        else if (hit === best && hit > 0) { tie = true; }
      }
      if (best >= 3 && !tie && bestCluster > 0) {
        pet.cluster = bestCluster;
        if (pet.confId != null) supplyClusterByConf.set(pet.confId, bestCluster);
        clusterToName.set(bestCluster, pet.name);
        supplyClusterToName.set(bestCluster, pet.name);
        diagLog(
          'proto-truth',
          `供给簇绑定（技能集联立）：簇${bestCluster} = ${pet.name}（交集 ${best}/5；conf=${pet.confId ?? '-'}）`,
        );
      }
    }
    supplyFromCreatures[side].sort((a, b) => (a.cluster || 99) - (b.cluster || 99));
  }
}

/** 供给侧内**槽位解码**（我方 base+6..base+8 / 敌方 enemyBase+6..enemyBase+8）——
 * 与 [`decodeClusterSlot`]（六战斗槽）分离：供给位不是战斗位，不得混入 6 槽语义。 */
export function decodeSupplyCluster(cluster: number): { side: 'my' | 'enemy'; index: number } | null {
  const base = myClusterBase();
  const enemyBase = base === 401 ? 1 : 401;
  if (cluster >= base + 6 && cluster <= base + 8) return { side: 'my', index: cluster - base - 6 };
  if (cluster >= enemyBase + 6 && cluster <= enemyBase + 8) {
    return { side: 'enemy', index: cluster - enemyBase - 6 };
  }
  return null;
}

/**
 * 供给区合并（creature 早源 + roster HP）——返回按簇升序。
 *
 * 2026-11-14 用户口径：「随机到的 3 只应直接在 789 三槽呈现，不是上场了才呈现」。
 * 旧实现只吃 0x132c（结算帧）⇒ 局中 789 恒空。现主源 = 0x131a creature（开局即达，
 * 带 name/conf/nature/dynamicSkills/clusterId），roster 只补 HP。
 */
export function getProtocolSupplyPets(side: 'my' | 'enemy'): ProtocolSupplyPet[] {
  const fromCreatures = supplyFromCreatures[side] ?? [];
  const fromRoster = supplyPets[side];
  const out: ProtocolSupplyPet[] = [];
  const usedRoster = new Set<number>();
  // ① creature 早源（名/性格/技能/在场）；簇未知时置 0，由 roster conf join 补。
  for (const c of fromCreatures) {
    const rosterCluster = c.confId != null ? supplyClusterByConf.get(c.confId) : undefined;
    const cluster = c.cluster > 0 ? c.cluster : (rosterCluster ?? 0);
    out.push({ ...c, cluster, sources: ['creature'] });
    if (rosterCluster != null) usedRoster.add(rosterCluster);
  }
  // ② roster 补齐（HP/形态/簇）——按 conf 合并，避免同一只出现两次。
  for (const r of fromRoster) {
    const hit = out.find(
      (c) => (c.confId != null && r.confId != null && c.confId === r.confId) || (r.cluster > 0 && c.cluster === r.cluster),
    );
    if (hit) {
      hit.hp = r.hp;
      hit.hpMax = r.hpMax;
      hit.formConfId = hit.formConfId ?? r.formConfId;
      hit.cluster = r.cluster > 0 ? r.cluster : hit.cluster;
      hit.confId = hit.confId ?? r.confId;
      hit.sources = [...(hit.sources ?? []), 'roster'];
    } else if (!usedRoster.has(r.cluster)) {
      out.push({ ...r, sources: ['roster'] });
    }
  }
  // 排序：已知簇按簇升序在前，未知簇按名稳定在后（不猜顺序但保证不抖动）。
  return out.sort((a, b) => {
    if (a.cluster > 0 && b.cluster > 0) return a.cluster - b.cluster;
    if (a.cluster > 0) return -1;
    if (b.cluster > 0) return 1;
    return a.name.localeCompare(b.name);
  });
}

/** creature 早源供给区（每帧 creature 到达时重建）。 */
const supplyFromCreatures: { my: ProtocolSupplyPet[]; enemy: ProtocolSupplyPet[] } = { my: [], enemy: [] };

/** displayOnly 行入供给区（侧别 = playerId 优先，段基解码兜底，unknown 丢弃不猜）。 */
function noteSupplyRow(r: {
  cluster: number;
  confId: number;
  formConfId?: number;
  playerId: number;
  hp?: number;
  hpMax?: number;
}): void {
  const nm = resolvePetName(confToName.get(r.confId) ?? '');
  if (!nm) return; // 图鉴无此 conf ⇒ 不造名（789 槽留空可判，L1-019）
  const side =
    sideOfPlayer(r.playerId) !== 'unknown'
      ? sideOfPlayer(r.playerId)
      : decodeClusterSlot(r.cluster)?.side ?? 'unknown';
  if (side === 'unknown') return;
  const row: ProtocolSupplyPet = {
    cluster: r.cluster,
    name: nm,
    hp: typeof r.hp === 'number' ? r.hp : -1,
    hpMax: typeof r.hpMax === 'number' ? r.hpMax : -1,
    ...(typeof r.formConfId === 'number' && r.formConfId > 0 ? { formConfId: r.formConfId } : {}),
    ...(typeof r.confId === 'number' && r.confId > 0 ? { confId: r.confId } : {}),
  };
  // conf→簇学习（creature 侧无 clusterId，实测 0/165；此表是两者唯一桥）。
  if (typeof r.confId === 'number' && r.confId > 0) supplyClusterByConf.set(r.confId, r.cluster);
  const arr = supplyPets[side];
  const i = arr.findIndex((x) => x.cluster === r.cluster);
  if (i >= 0) arr[i] = row;
  else arr.push(row);
  arr.sort((a, b) => a.cluster - b.cluster);
  supplyClusterToName.set(r.cluster, nm);
}
/**
 * 首发名单（0x3bc/0x1316 → Rust `SEED_CACHE`，invoke `assistant_protocol_seed` 读面）。
 *
 * **为什么不用接缝白名单**（2026-09-23 实机定音）：首发识别链（`assistantLineupFlow`）跑在
 * **浮窗窗口**（OverlayRoot 挂载即启动，见其模块头「6A-1 热键闭环」），而协议帧事件
 * （`assistant://protocol-feed`）只由**主窗**订阅 ⇒ 浮窗的接缝白名单**恒空**：
 * ①面板 `protocolMyNames` 恒空（症状：12 槽全「视觉」）；②浮窗侧侧别判定无从进行。
 * Rust 缓存是**进程级单一真相源**，任何窗口读到的都一致（且随换钥按局清）。
 */
let starterNames: { my: string[]; enemy: string[] } = { my: [], enemy: [] };

/**
 * 2026-10-21（beta 实机跨局名单）：**本局纪元**（Rust 每次 0x3bc 自增）。
 *
 * 0x3bc 事件是主窗唯一的新局边界触发点；点球晚于 0x3bc（或事件通道掉帧）时事件已错过
 * ⇒ 真值/簇名/引擎身份整局停在上一局（实机：我方名字=上一局队伍、技能=本局真值）。
 * 现每轮轮询比对纪元，变化即**同源复位**（与 0x3bc 事件路径等效，幂等）。
 */
let seedEpoch = 0;
/** 本局开局敌方名单是否不可见（大师以下；0x3bc 敌方 < 6 只）。 */
let enemyHiddenAtStart = false;
/** 本局纪元（消费端：引擎播种/带入队校验用；0 = 尚未见任何 0x3bc）。 */
export function getProtocolBattleEpoch(): number {
  return seedEpoch;
}
/**
 * 本局是否「开局敌方不可见」（大师以下）。
 *
 * 2026-10-21 用户口径：开局拿不到敌方 6 只 ⇒ **走另一条路径**——引擎敌侧只上占位，
 * 不代入任何历史/先验/视觉名单；0x132c/0x131a 揭示一只填一只，技能随施放观测累积。
 * 大师以上（0x3bc 敌方 6 只可见）走常规路径。
 */
export function isEnemyLineupHiddenAtStart(): boolean {
  return enemyHiddenAtStart;
}

/**
 * 纪元变更处理（**0x3bc 事件漏接自愈**；返回是否发生了跨局复位）。
 *
 * 轮询与主窗事件路径共用：任一路径先看到新纪元都执行同一复位（幂等）。
 */
export function noteProtocolBattleEpoch(epochNow: number): boolean {
  if (!(epochNow > 0) || epochNow === seedEpoch) return false;
  const prev = seedEpoch;
  seedEpoch = epochNow;
  if (prev === 0) {
    diagLog('proto-truth', `本局纪元就绪 epoch=${epochNow}（进程内首见 0x3bc）`);
    return false;
  }
  resetProtocolTruthForNewGame();
  resetClusterMaps();
  diagLog(
    'proto-truth',
    `新局纪元 ${prev}→${epochNow}（0x3bc 事件漏接自愈）⇒ 真值/簇名/阵亡/出战覆盖全量复位`,
  );
  return true;
}

/**
 * 2026-10-20（F-135 稳定器）：**同一套名字的顺序以首帧为准**。
 *
 * 实机铁证：本局敌方名单 00:38:07 读作 `[白发路路、椰浆布丁…]`，00:38:28 同一对局又读作
 * `[椰浆布丁、白发路路…]`——0x3bc 帧内顺序并**不是**稳定的首发槽序，按位置映射会让
 * 名字/HP/技能在中途整体错位（用户「手动修正后又被翻回去」）。无法判定哪一帧是「真槽序」时，
 * 选择**稳定优先**：名字集合相同 ⇒ 保留已生效顺序，只留痕不翻名；集合变化（新对局/换阵容）
 * ⇒ 接受新顺序。真正的槽序来源留待身份系统（ADR-150 待立）。
 */
const starterOrderDriftLogged = new Set<string>();
/** 名单装配来源留痕去重（2026-10-21；每侧仅在装配结果变化时记一条）。 */
const lastRosterAssemblySig = new Map<'my' | 'enemy', string>();
/** ADR-448 L0：技能面选源审计去重（按侧；变化才记）。 */
const lastSkillFaceAuditSig = new Map<'my' | 'enemy', string>();
/** ADR-448 L0：身份键碰撞留痕（去重；同一碰撞只记一次）。 */
const seenIdentityCollisions = new Set<string>();
/** ADR-454 D6：技能面选簇被跨侧拒绝的次数（本局；P2-B 黑匣子归因读）。 */
let skillFaceSideRejects = 0;
export function getSkillFaceSideRejects(): number {
  return skillFaceSideRejects;
}
/** ADR-448 L0.1：协议池 entry 的 name/ids/owner/side 是否同源（按簇去重，变化才记）。 */
const lastPoolKeyAudit = new Map<number, string>();
function sameNameSet(a: string[], b: string[]): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  // 2026-10-20（F-177 实机「白发路路/椰浆布丁首发顺序被翻」）：0x3bc 重发时同一只宠
  // 可能带零宽/别名差异 ⇒ 精确串比较判成「不同集合」而放弃稳定器。按 nameKey 归一比较。
  const key = (n: string): string => nameKey(resolvePetName(n));
  const s = a.map(key).sort();
  const t = b.map(key).sort();
  return s.every((n, i) => n === t[i]);
}
function keepStableStarterOrder(next: string[], prev: string[], label: string): string[] {
  if (!sameNameSet(next, prev) || next.join('|') === prev.join('|')) return next;
  const key = `${label}|${[...next].sort().join('|')}`;
  if (!starterOrderDriftLogged.has(key)) {
    starterOrderDriftLogged.add(key);
    diagLog(
      'proto-truth',
      `首发名单顺序漂移（${label}）：[${prev.join('、')}] → [${next.join('、')}]——同一套名字不同顺序，保留首帧顺序（防局中翻名；F-135）`,
    );
  }
  return prev;
}

// ── ADR-114 P3：对局 creature 形态级身份（开局即达；entity 锚 + form_conf 种子标签）──
/** 单只对局 creature（Rust `assistant_protocol_battle_creatures` 契约同形）。 */
export interface ProtocolBattleCreature {
  entityId: number;
  /** 形态级配置 id（= 132c f11 空间；多义占位值经种子侧排除 ⇒ 查不到即回落名字）。 */
  formConf: number;
  /**
   * ADR-217：图鉴 conf（creature `.15` = 132c `f12` 空间 = pets.json `game_base_conf_id`）。
   * **改名改不掉**、双方 0x1316 开局即带 ⇒ 命名链第一优先（`confToName/confToForm`）。
   * 可选：旧壳/旧帧无该字段 ⇒ undefined（回落 `petName/formName` 种子 → 帧内名字）。
   */
  confId?: number | null;
  /** 帧内名字（画面呈现昵称——视觉校准真值，D3 口径长期保留）。 */
  name: string;
  level: number | null;
  /**
   * ADR-338（2026-11-10）：**当前有效等级**（`state.f91`，战斗内等级真值——冥古龙降级
   * 逐档下移、普通精灵恒 60）。`level`（f10）是基础等级，开局后不随战斗内变化。
   * 可选：旧壳/帧内无该字段 ⇒ undefined（真值注入不带 level 键，回落引擎规则通道）。
   */
  liveLevel?: number | null;
  types: number[];
  /** 种子联立物种名（form_conf → f12 → pets.json）；null = 种子未命中。 */
  petName: string | null;
  /** 种子联立形态名（仅多形态家族非 null）。 */
  formName: string | null;
  /** state.f35 `charging_skill_id`（蓄力技能 id；0/null = 未蓄力；undefined = 旧壳未带）。 */
  chargingSkillId?: number | null;
  /** 动态技能栏（愿力冲击变体 77000xx 命中此栏；P1 实测可见）。 */
  dynamicSkills: Array<{
    skillId: number;
    slot: number | null;
    /**
     * ★ ADR-357（2026-11-18 局20 用户「冲撞能耗一直 7 不会自己减」）：协议给出的
     * **当前能耗**（`PetSkillRoundData.f9 cost_energy`，「已计修正后的值」）。
     * 这是唯一不需要在客户端复刻规则就能拿到的能耗真值（L1-018：规则不前端化）。
     * 缺省 = 旧壳/帧内无该字段 ⇒ 面板回落引擎 effective 值。
     */
    costEnergy?: number | null;
    /** `f2 state`（SkillState 枚举原值，不解释；透传备用）。 */
    state?: number | null;
    /** `f28 cd_round`（剩余冷却回合）。 */
    cdRound?: number | null;
    /** `f4 cast_cnt`（本场使用次数）。 */
    castCnt?: number | null;
  }>;
  /**
   * 2026-10-20（F-185）：wrapper state f2 在场标记（1=场上 / -1=场下）。
   * 可选：旧壳载荷无该字段 ⇒ undefined（回落既有启发式，不猜）。
   */
  onField?: boolean;
  /**
   * ADR-258（2026-11-02 实机）：`state.f70 is_entered` 字段是否存在。
   * `true` = 官方在场布尔位有效（`onField` 只认它）；`false/undefined` = 旧帧，
   * `onField` 才允许 `pos==1` 兜底。**禁止再把 `pos==1` 当在场**（队伍首发位 ≠ 在场）。
   */
  isEnteredKnown?: boolean;
  /** `state.f27` 入场顺序；多只在场时取最大者（最近入场）为当前出战。 */
  enterIndex?: number | null;
  /**
   * 2026-11-02：**该宠自己的携带技能 id**（协议 `state.f12 PetSkillInfo.skill_data` 里
   * `is_equipped=true`，按 pos 序；官方 schema 实锤）。这是「按这一只」的技能面真值，
   * 用它替掉「按簇/名字匹配推断」即可根治「B 的技能附加到 A」（用户实机报障）。
   * 缺省/空 = 帧内无该字段 ⇒ 回落既有簇面推断（不猜）。
   */
  carriedSkillIds?: number[];
  /**
   * 2026-11-02：`state.f6 battle_attr` 原始数组——**[1]=最大HP、[25]=当前HP 已实测钉死**
   * （07:0x 局：开局两帧 [25]==[1]，掉血后 [25] 同步下降）。
   * 2026-12-14 补充实测：**己侧** `[2..=6]` = 战斗内五维 `[atk, ma, def, md, speed]`
   * （含有效性格 ± 与部分战斗内修正；与 f14 total+有效性格 对拍 930/930=100%）；**敌侧**
   * 单视角 `[2..=6]` 恒 0（只有 `[1]` HP 上限）。消费端：血能区 HP 直读（[1]/[25]）；
   * 其余下标暂仍不消费。
   */
  battleAttr?: number[];
  /**
   * ★ 2026-11-14：簇号（`state.f1`；Rust `clusterId` 已导出）。供给簇 7-9 / 407-409 的
   * **唯一结构身份键**（entityId 是合成实体 200xxxx，不在簇空间）。缺省 = 旧壳。
   */
  clusterId?: number | null;
  /** ★ 2026-11-14：性格原始值（`state.f7`；供给区「这三只性格」的协议源）。 */
  nature?: number | null;
  /**
   * 2026-12-14：性格修改道具覆盖 ±（`PetData.f56/f57` = changed_nature_pos/neg_attr_type，
   * 非 PERCENT 1..=6，0=无覆盖；**只己侧带**，敌侧缺 ⇒ null/undefined）。
   */
  naturePosAttr?: number | null;
  natureNegAttr?: number | null;
  /**
   * 2026-12-14：**有效性格 id** = `nature + f56/f57` 覆盖（三字段齐才给值；语义单源
   * lineup-code `resolve_effective_nature_id`）。敌侧/缺字段 = null ⇒ 只能回退 nature 原文。
   */
  effectiveNature?: number | null;
  /**
   * ADR-405 D2：血脉 id（creature `f47`，双方每只每帧 100% 实测）。
   * ⚠ 敌方血脉「可观测 ≠ 可呈现」（ADR-313 D5）：只许进统计/语料/快照留痕，禁止上屏。
   */
  bloodId?: number | null;
  /** ADR-405 D2：血脉 → 系别英文名（Rust `lineup_code::tables` 单一真相源）。 */
  bloodElement?: string | null;
  /** ADR-405 D2：技能表全量（含未装备；首发帧技能池口径）。 */
  skillPoolIds?: number[];
  /**
   * ADR-405 D2：六维块（`f14`；我方实测带、敌侧不带）。
   * `talent` = 个体值/天赋（协议真值入口）；`talentAdd` 可为负。
   */
  stats?: Array<{
    base: number;
    calc: number;
    bonus: number;
    total: number;
    talent: number;
    talentAdd: number;
  }> | null;
}

let battleCreatures: {
  my: ProtocolBattleCreature[];
  enemy: ProtocolBattleCreature[];
  myOnField: ProtocolBattleCreature[];
  /** A3 形态变更台账（entity 锚不变、form_conf 变化按序追加；D2 口径）。 */
  formChanges: Array<{
    entityId: number;
    fromFormConf: number;
    toFormConf: number;
    petName: string | null;
    formName: string | null;
    tWallUsec: number | null;
  }>;
} | null = null;

/** 本局 creature 形态级身份（消费端：归属链 entity 锚 / 愿力变体呈现 / 进化跟随）；未达 = null。 */
export function getProtocolBattleCreatures() {
  return battleCreatures;
}

/**
 * ADR-459 P2-1：把本侧某宠的协议技能回合态装配成真值行 `skillRuntime`。
 *
 * 来源 = `0x131a` creature 动态技能栏（`state` 官方 SkillState 枚举 / `cdRound` 仅留痕）
 * + `state.f35 chargingSkillId`。技能 id → 引擎名走现有 `protocolSkillNameOf` 单点；
 * 解析不到名字时**不带 name 键**（Rust 侧记 incomplete，不猜）。未观测到动态技能栏
 * （如旧壳 / 场下我方无动态栏）返回 undefined ⇒ Rust 按未观测处理。
 *
 * **仅己方视角**（`buildSkillRuntimePayloadForSide` 单点守卫）：敌方动态栏是已揭示子集
 * 且 state 恒 0/缺 f35（ADR-349 §4 + 2026-12-23 实机）⇒ 不可当回合态真值。
 */
function skillRuntimeForRow(
  side: 'my' | 'enemy',
  petName: string,
): Record<string, unknown> | undefined {
  if (side !== 'my') return undefined;
  const lists = [...(battleCreatures?.myOnField ?? []), ...(battleCreatures?.my ?? [])];
  for (const c of lists) {
    const nm = c.petName || c.name || '';
    if (!nm) continue;
    if (!samePetIdentity(nm, petName) && !samePetIdentity(c.name || '', petName)) continue;
    const payload = buildSkillRuntimePayloadForSide(side, c, (id) => protocolSkillNameOf(id));
    if (payload) return payload;
  }
  return undefined;
}

// ── ADR-364（2026-11-19 局25）：号位/物种解析助手（协议 f25 槽位表 + 昵称/形态名→物种） ──

/**
 * ★ ADR-364：该宠动态技能栏的「技能 id → 游戏真实号位（f25 槽）」表。
 *
 * 为什么需要：引擎号位板（`battle_skill_board`）的行序/行内 `slot` 来自**传动模型**
 * （pre_turn_phase_resolver 推演），与游戏实际 f25 槽值可以不一致——局25 实证：
 * 机幕方舟协议 f25 = 齿轮切开(1) 轴承支撑(2) 过山车(3) 等价交换(4)，引擎板却显
 * 「1号位过山车」。**号位是游戏界面上的事实**，只能读协议，不能让引擎猜（L1-018/L1-019）。
 *
 * 语义：`dynamicSkills` 表按追加序增长（变形槽每回合追加当前随机技）⇒ 同一技能多条时
 * **后者 = 最新槽位**（与 morphSkillSlots 同源的结构性事实，不是猜测）。
 * 查不到该宠 ⇒ null（调用方回落引擎序，不猜）。
 */
export function getDynamicSkillSlotsForPet(
  side: 'my' | 'enemy',
  name: string,
): Map<number, number> | null {
  if (!name) return null;
  const lists: ProtocolBattleCreature[] =
    side === 'my'
      ? [...(battleCreatures?.myOnField ?? []), ...(battleCreatures?.my ?? [])]
      : battleCreatures?.enemy ?? [];
  for (const c of lists) {
    const nm = c.petName || c.name;
    if (!nm) continue;
    if (!samePetIdentity(nm, name) && !samePetIdentity(c.name || '', name)) continue;
    return pickLatestSlotPerSkill(
      (c.dynamicSkills ?? []).map((d) => ({
        skillId: Number(d.skillId),
        slot: typeof d.slot === 'number' ? d.slot : null,
      })),
    );
  }
  return null;
}

/**
 * ★ ADR-364：昵称 / 形态名 → **物种名**（查表键归一）。
 *
 * 为什么需要：协议显示名可能是昵称（f3，如「罗隐」是翠顶夫人的昵称）或形态名
 * （如「单只海葵的样子」是加油蟹的形态名）；头像/使用率/图鉴查表键是**物种名**，
 * 直接拿显示名查必落空（局25：敌 0 只使用率面、已观测宠无小头像）。
 * 只用于**查表键**，不改显示（显示维持用户看到的名字）。查不到 ⇒ 原样返回（不猜）。
 */
export function resolveSpeciesName(name: string): string {
  const clean = (name ?? '').trim();
  if (!clean) return clean;
  const lists = [
    ...(battleCreatures?.myOnField ?? []),
    ...(battleCreatures?.my ?? []),
    ...(battleCreatures?.enemy ?? []),
  ];
  for (const c of lists) {
    const nick = (c.name ?? '').trim();
    const form = (c.formName ?? '').trim();
    const pet = (c.petName ?? '').trim();
    const species = pet || (c.confId ? (confToName.get(c.confId) ?? '').trim() : '');
    if (!species || species === clean) continue;
    if ((nick && samePetIdentity(nick, clean)) || (form && samePetIdentity(form, clean))) {
      return species;
    }
  }
  return clean;
}

/**
 * ★ ADR-364：名字（含昵称/形态名）→ 图鉴 `game_base_conf_id`（使用率/图鉴结构键）。
 * 命中 creature 身份链才给；查不到 ⇒ null（不猜）。
 */
export function getConfIdForPetName(name: string): number | null {
  const clean = (name ?? '').trim();
  if (!clean) return null;
  const lists = [
    ...(battleCreatures?.myOnField ?? []),
    ...(battleCreatures?.my ?? []),
    ...(battleCreatures?.enemy ?? []),
  ];
  for (const c of lists) {
    const nm = c.petName || c.name;
    if (!nm) continue;
    if (!samePetIdentity(nm, clean) && !samePetIdentity(c.name || '', clean)) continue;
    const cid = typeof c.confId === 'number' ? c.confId : 0;
    return cid > 0 ? cid : null;
  }
  return null;
}

/**
 * ★ ADR-357（2026-11-18 局20）：**协议给的当前能耗**（0x131a 动态技能栏 `f9 cost_energy`）。
 *
 * 为什么需要：冲撞的说明是「回合结束时本技能能耗永久-1」，但引擎只对「天洪/水刃」类
 * 应对减耗建模（`CounterPermanentCostReductionSkillEffect`），冲撞这类**未注册** ⇒
 * 号位板 `effectiveEnergyCost` 恒为基础值 7，用户看到「能耗一直 7 不会自己减」。
 * 协议每帧下发「已计修正后的能耗」⇒ **直接读真值**，不在前端复刻规则（L1-018）。
 *
 * 语义：按**精灵身份 + 技能 id** 命中；查不到/无该字段 ⇒ null（调用方回落引擎值，不猜）。
 */
export function getProtocolSkillCost(
  side: 'my' | 'enemy',
  petName: string,
  skillId: number,
): number | null {
  if (!petName || !(skillId > 0)) return null;
  const lists: ProtocolBattleCreature[] =
    side === 'my'
      ? [...(battleCreatures?.myOnField ?? []), ...(battleCreatures?.my ?? [])]
      : battleCreatures?.enemy ?? [];
  for (const c of lists) {
    const nm = c.petName || c.name;
    if (!nm) continue;
    if (!samePetIdentity(nm, petName) && !samePetIdentity(c.name || '', petName)) continue;
    const hit = (c.dynamicSkills ?? []).find((d) => Number(d.skillId) === skillId);
    if (hit && typeof hit.costEnergy === 'number' && hit.costEnergy >= 0) return hit.costEnergy;
  }
  return null;
}

/**
 * ADR-258（2026-11-02 实机）：**出战身份是否未确认**。
 *
 * 判据（纯协议，不猜）：
 * - 0x131a `myOnField`/`enemy` 中 `onField=true` **恰好 1 只** ⇒ 已确认；
 * - 多只 onField：仅当 `enterIndex` 唯一最大（最近入场）⇒ 已确认，否则未确认；
 * - 0 只 onField / 无 creature / 旧壳整队无 onField ⇒ 未确认。
 *
 * 未确认时消费端必须**不展示**「场上技能/伤害/军师合法动作」——错误身份比没有更伤
 * （实机：实际在场溯源钟，面板把迪莫/罗隐当场上，技能/伤害/军师全链错位）。
 */
export function isProtocolActiveUnconfirmed(side: 'my' | 'enemy'): boolean {
  // ADR-452 S1（L1-020）：视觉不再是身份证据——只看协议 creature/0x1316。
  const list = side === 'my' ? battleCreatures?.myOnField : battleCreatures?.enemy;
  if (!list || list.length === 0) {
    // ★ 2026-11-14 局12：creature 整侧为空时，**0x1316 开局阵容的 pos** 是协议给出的
    // 出战位（唯一即确认，多只仍视为未确认）。此前这里直接 return true ⇒ 出战永远
    // 「未判定」⇒ 技能面/军师/号位全线停摆（实机：onField 非恰好 1 只）。
    // ★ 2026-11-18 局18（ADR-354 F2）：不再要求 `r.name`——大师以下敌名隐藏（局18 敌 401
    // pos=1 名空），pos 本身就是出战位事实，拿名字当门槛 ⇒ 整侧永远「未确认」。
    const enter = getEnterLineup();
    const rows = enter ? (side === 'my' ? enter.my : enter.enemy) : [];
    const on = rows.filter((r) => r.pos != null);
    return on.length !== 1;
  }
  const on = list.filter((c) => c.onField === true);
  if (on.length === 0) {
    const enter = getEnterLineup();
    const rows = enter ? (side === 'my' ? enter.my : enter.enemy) : [];
    const enterOn = rows.filter((r) => r.pos != null);
    return enterOn.length !== 1;
  }
  if (on.length === 1) return false;
  if (on.length > 1) {
    // ★ ADR-367（局26 实机：机幕方舟明明在场却报「我方出战未判定」⇒ 伤害预估整段停摆）：
    // 多只 onField 先做**同簇去重 + 死者剔除**再仲裁。污染源实证：
    // ① 0x131a 每帧重发敌方整队 / 供给宠换入换出后 `is_entered` 标记滞留一帧；
    // ② 阵亡宠的 onField 位残留（协议已判死的名字仍带 is_entered=true）；
    // ③ 同一簇的多块（wrapper 分段）各带一次 onField。
    // 旧实现把滞留块直接算进「多只」⇒ enterIndex 缺失即判未确认。去重后仍多只 ⇒
    // enterIndex 仲裁；再失败 ⇒ 用 Rust BattleTruth 出战（独立协议仲裁源）互证。
    const alive = on.filter((c) => {
      const nm = (c.petName || c.name || '').trim();
      return !(nm && isProtocolPetDead(side, nm));
    });
    const byCluster = new Map<number, ProtocolBattleCreature>();
    const unkeyed: ProtocolBattleCreature[] = [];
    for (const c of alive) {
      const cid = typeof c.clusterId === 'number' && c.clusterId > 0 ? c.clusterId : 0;
      if (cid > 0) byCluster.set(cid, c); // 同簇后者覆盖（帧内最新块）
      else unkeyed.push(c);
    }
    const uniq = [...byCluster.values(), ...unkeyed];
    if (uniq.length === 0) {
      const enter = getEnterLineup();
      const rows = enter ? (side === 'my' ? enter.my : enter.enemy) : [];
      return rows.filter((r) => r.pos != null).length !== 1;
    }
    if (uniq.length === 1) return false;
    const max = Math.max(...uniq.map((c) => c.enterIndex ?? -1));
    if (max >= 0) return uniq.filter((c) => (c.enterIndex ?? -1) === max).length !== 1;
    // enterIndex 全缺 ⇒ 与 BattleTruth 出战互证（同名或同 conf 的唯一命中即确认）。
    const truthActive = getTruthActive(side);
    if (truthActive) {
      const hits = uniq.filter((c) => {
        const nm = (c.petName || c.name || '').trim();
        if (!nm) return false;
        if (nm === truthActive) return true;
        const conf = typeof c.confId === 'number' && c.confId > 0 ? confToName.get(c.confId) : undefined;
        return !!conf && conf === truthActive;
      });
      if (hits.length === 1) return false;
    }
    return true;
  }
  return true;
}

/**
 * 2026-10-19（用户口径：首发优先协议/引擎，不依赖视觉）：由 0x131a creature 读面直接观测
 * 双方**当前出战**——我方 = `myOnField[0]`（帧内明确出战 wrapper）；敌方 = 6 只中
 * **带动态技能栏**（wrapper state f8/f73，只有场上宠有）的那只。名字/槽位按 0x3bc 名单
 * 归一匹配；匹配不到槽位时保留名字（不猜槽位）。
 */
/**
 * 2026-10-20（F-162）：出战宠的**协议动态技能栏**（0x131a creature f8/f73）——这是游戏战斗界面
 * 里真实可用的技能面（进化之力后 7 技就是由它下发的）。旧实现只用它**数数**（“动态技7”），
 * 技能面仍按「携带 4 ∪ 施放观测」推断 ⇒ 进化追加的 3 技永远看不到、只能等实际施放。
 * 现在按「侧 + 出战名」落账：名字匹配当前出战才采用（防换人后旧动态栏张冠李戴）。
 */
const activeDynamicSkills: {
  my: { name: string; ids: number[] };
  enemy: { name: string; ids: number[] };
} = {
  my: { name: '', ids: [] },
  enemy: { name: '', ids: [] },
};
/** 读出战宠动态技能栏（poller 技能面回写/进化新增区消费）。 */
export function getProtocolActiveDynamicSkills(side: 'my' | 'enemy'): { name: string; ids: number[] } {
  return activeDynamicSkills[side];
}

/**
 * 簇 → 协议技能栏（2026-10-20 F-166：协议技能栏更新——进化瞬间下发的就是新技能栏，含进化
 * 追加的 3 技；数据更新是增量通道）。**键 = 簇 id**（技能栏更新事件自带的宠 id），与
 * `getProtocolSkillBarByCluster` 同空间。
 *
 * ADR-473 链路 A：本表只按簇 id 存取。旧名按「实体」命名，名实不符——写入是簇 id，
 * 读取却有一处拿实体 id（每侧各自编号）去查，同号即取到别侧的宠。取栏统一走
 * `noteSkillBarUpdate`（簇 id 直取）或 `clusterOfEntityOnSide`（出战实体先兑成簇）。
 */
const skillBarByCluster = new Map<number, number[]>();
/**
 * ADR-473 诊断批（2026-12-13）：簇 → **原始**技能栏 slots（含 pos，**未 sanitize**）——
 * 只供诊断日志与黑匣子对拍（展示面 ⊆ 真值面判据），不参与任何判定。残面也留档，
 * 后到覆盖先到；随新局 / 会话重置清。
 */
const skillBarRawSlotsByCluster = new Map<
  number,
  Array<{ skillId: number; pos: number | null }>
>();
/** `[技能栏·实体未兑簇]` 留痕去重（键 = 侧:实体；随新局 / 会话重置清）。 */
const skillBarEntityUnresolvedLogged = new Set<string>();
const activeCreatureEntity: { my: number | null; enemy: number | null } = { my: null, enemy: null };

/** 消费协议技能栏更新；命中当前出战宠即刻刷新技能面。返回是否有可见变化。 */
export function noteSkillBarUpdate(
  petId: number,
  slots: Array<{ skillId: number; pos: number | null }>,
): boolean {
  if (!petId || slots.length === 0) return false;
  // ADR-473 诊断批：原始 slots（含 pos、未 sanitize）先留档——残面也存，后到覆盖先到。
  // 只供诊断查询（getSkillBarRawSlotsByCluster），不参与归属/展示判定。
  skillBarRawSlotsByCluster.set(
    petId,
    slots.map((s) => ({ skillId: s.skillId, pos: s.pos })),
  );
  const ids = sanitizeDynamicSkillIds(slots.map((s) => ({ skillId: s.skillId, slot: s.pos })));
  if (ids.length === 0) return false;
  // 2026-12-23：特性格（pos=12）携带特性 id（8 位 = 6 位×100，如 20015100=不死鸟）——
  // 残面/完整面都登记（特性宣告不依赖 4 技完整门），petId 即簇空间。
  for (const s of slots) {
    if (s.pos === 12 && s.skillId != null) noteDeclaredTrait(petId, s.skillId);
  }
  // ADR-258：正常携带面 = 4 技（进化 7 技）；<4 是残面/占位（实机敌方动态栏 3 技 =
  // 洗礼/水泡盾/气泡，缺 水波术/寒风吹；旧实现用它整面覆盖 ⇒ 面板缺技）。
  // 残面只留档（skillBarByCluster）不覆盖展示面；等完整 4 技/视觉 4 技到达。
  if (ids.length < 4) {
    skillBarByCluster.set(petId, ids);
    diagLog(
      'proto-truth',
      `[技能栏·残面] petId=${petId} 仅 ${ids.length} 技（${ids
        .map((id) => skillById.get(id)?.name ?? `#${id}`)
        .join('、')}）⇒ 不覆盖展示面`,
    );
    return false;
  }
  skillBarByCluster.set(petId, ids);
  // ADR-473 诊断批：完整面（4 技/进化 7 技）补一条**结构日志**——格位序列、同格多 id
  //（协议 pos 重复/格位漂移）、特性格（pos=12）是否出现。残面已有专门日志，不在此打。
  {
    const positions = slots.map((s) => s.pos ?? '-');
    const idsByPos = new Map<number, Set<number>>();
    for (const s of slots) {
      if (s.pos == null) continue;
      const set = idsByPos.get(s.pos) ?? new Set<number>();
      set.add(s.skillId);
      idsByPos.set(s.pos, set);
    }
    const sameSlotMulti = [...idsByPos.values()].filter((set) => set.size > 1).length;
    const isTraitSlot = slots.some((s) => s.pos === 12);
    diagLog(
      'proto-truth',
      `[技能栏·结构] 簇 ${petId} ${ids.length} 技 pos=[${positions.join(',')}] 同格=${sameSlotMulti || '-'} 特性格=${isTraitSlot ? '12' : '-'}`,
    );
  }
  // 归属判定（skillBarOwner.ts，纯函数）：`petId` 是簇 id ⇒ 先定它属于哪一侧，「是不是当前
  // 出战」只在这一侧内判——已确认出战簇 ↔ 簇 id、出战实体 ↔ 本簇实体，两套编号各比各的。
  // 2026-12-13 实机（一局 6 次，ADR-473 链路 A）：旧实现写的是「出战实体 === petId 或
  // 出战簇 === petId」且两侧都试，对侧出战实体与簇号数值相同时，面被写到对侧出战宠头上。
  const side = sideOfClusterTruth(petId);
  const owner: 'my' | 'enemy' | null = side === 'my' || side === 'enemy' ? side : null;
  const name = owner ? currentActiveNameOf(owner) : '';
  // ADR-454 D6：出战簇只读 Rust 已确认 `active.cluster`（删除按名扫簇——同名双宠会串侧）。
  const activeClusterOf = (target: 'my' | 'enemy', activeName: string): number => {
    const info = getTruthActiveInfo(target);
    if (!info?.confirmed || !info.pet || info.cluster == null) return 0;
    const same =
      nameKey(resolvePetNameForSide(info.pet, target)) === nameKey(resolvePetNameForSide(activeName, target));
    return same ? info.cluster : 0;
  };
  // 实体路径只认「玩家身份证据」判出的侧别（`sideConfirmedByPlayer`）：侧别仅由段基解码得出时
  // 不启用——段基被污染翻转后，对侧出战实体与簇号数值相同就会跨侧写面。
  const playerSide = clusterSideByPlayerIdentity(petId);
  const activeCluster = owner && name ? activeClusterOf(owner, name) || null : null;
  const entity = entityOfCluster(petId);
  const verdict = judgeSkillBarOwner({
    cluster: petId,
    side,
    sideConfirmedByPlayer: playerSide != null && playerSide === owner,
    activeCluster,
    entity,
    activeEntity: owner ? activeCreatureEntity[owner] : null,
  });
  if (!verdict.owned) {
    if (verdict.reason === 'bad-cluster') {
      diagLog(
        'proto-truth',
        `[技能栏·键空间错配] 簇 ${petId} 判不出侧别 ⇒ 只留档不写面（${ids.length} 技）`,
      );
    } else {
      const label = owner === 'my' ? '我' : '敌';
      if (owner && activeCreatureEntity[owner === 'my' ? 'enemy' : 'my'] === petId) {
        // 对侧出战实体与本簇号数值相同 = 旧实现把面写到对侧的那条路 ⇒ 留痕（实机靠它确认修复生效）。
        diagLog(
          'proto-truth',
          `[技能栏·键空间错配] ${label}方簇 ${petId} 的技能栏（${ids.length} 技）不写面：对侧出战实体同为 ${petId}（同号不同空间）`,
        );
      } else if (owner && activeCluster == null) {
        // 出战簇未确认 ⇒ 本该走实体路径；走不通的每一种原因都留痕——证据不全窗内正确技能栏
        // 被丢弃时，日志里必须查得到（技能栏事件取走即清，之后不会重放）。
        const activeEntity = activeCreatureEntity[owner];
        let why = '';
        if (entity == null) why = '名单未到（簇兑不出实体）';
        else if (activeEntity == null) why = '出战实体未观测';
        else if (playerSide == null) why = '簇归属侧没有玩家身份证据（仅段基解码）';
        else if (playerSide !== owner) why = `簇归属侧身份证据是${playerSide === 'my' ? '我' : '敌'}方，与判定的${label}方不一致`;
        else {
          // 实体路径两侧都有值但不相等：正常 = 后备宠的栏，不留痕。例外（复核 R7）：
          // 引擎出战簇正是本簇、只是「引擎出战名 vs TS 出战名」不一致（改名 / 进化 / 识别更正
          // 窗）把名门卡掉了——这个窗口里正确技能栏被丢弃必须留痕，不能并进「后备宠」的静默。
          // 引擎侧拿不到出战簇号（confirmed 但 cluster 为 null）时，退而用「本簇名单名与
          // TS 出战名同身」自证（samePetIdentity 带别名归一）。
          const info = getTruthActiveInfo(owner);
          if (
            (info?.confirmed && info.pet && info.cluster === petId)
            || samePetIdentity(clusterToName.get(petId) ?? '', name)
          ) {
            why = `引擎出战簇即本簇（或名单名与出战名同身），但名门未认出（引擎「${info?.pet ?? '-'}」vs TS「${name}」）⇒ 技能栏被丢弃`;
          }
        }
        if (why) {
          diagLog(
            'proto-truth',
            `[技能栏·证据不足] ${label}方簇 ${petId} 的技能栏（${ids.length} 技）不写面：出战簇未确认，且${why}——只留档`,
          );
        }
        // why 为空 = 本簇实体与出战实体确实不是同一只（后备宠的栏），正常情况，不留痕。
      }
    }
    return false;
  }
  if (!owner || !name) return false;
  if (!isActivePetOfSide(owner, name)) {
    diagLog(
      'proto-truth',
      `[技能栏·拒收] petId=${petId}「${name}」不是当前出战（出战=${currentActiveNameOf(owner) || '未知'}）——防跨宠技能面污染`,
    );
    return false;
  }
  // 名单名按**簇**取（`clusterToName`，随改名传播同步）。旧实现拿簇 id 查实体表
  // `entityToPet`——那张表按实体 id 建、两侧会撞号，查到的可能是对侧的同号宠。
  const rosterName = clusterToName.get(petId) ?? '';
  if (rosterName && !samePetIdentity(rosterName, name)) {
    diagLog(
      'proto-truth',
      `[技能栏·拒收] petId=${petId} 名单名「${rosterName}」≠ 出战名「${name}」（同步滞后/错配）——不写入技能面`,
    );
    return false;
  }
  const prevIds = activeDynamicSkills[owner].ids.join(',');
  activeDynamicSkills[owner] = { name, ids };
  reconcileVisionSevenSkill(name, ids);
  if (prevIds !== ids.join(',')) {
    diagLog(
      'proto-truth',
      `[技能栏更新] ${owner === 'my' ? '我' : '敌'}「${name}」${ids.length} 技：${ids
        .map((id) => skillById.get(id)?.name ?? `#${id}`)
        .join('、')}`,
    );
  }
  notify();
  return true;
}

/**
 * ADR-473 诊断批：簇 → 该簇**原始**技能栏 slots（含 `pos`，未 sanitize）的只读快照。
 * `null` = 从未收到该簇的技能栏更新。只供诊断/黑匣子对拍，消费方禁止据此写任何状态。
 */
export function getSkillBarRawSlotsByCluster(
  cluster: number,
): ReadonlyArray<{ skillId: number; pos: number | null }> | null {
  const raw = skillBarRawSlotsByCluster.get(cluster);
  return raw ? raw.map((s) => ({ skillId: s.skillId, pos: s.pos })) : null;
}

/**
 * 2026-10-20（F-167）：**视觉 7 技窗口 ↔ 协议技能栏对账**。
 *
 * 视觉在进化窗口读到的 7 技（ADR-163）先落一份「claim」；协议技能栏（F-166）到达后，
 * 按技能 id 集合比对：一致 ⇒ 计一次命中；不一致 ⇒ 留痕「仅视觉 / 仅协议」并以协议为准
 * （引擎技能面由 restoreMyActiveSkillsFromTruth 重写）。对账一次即清 claim。
 */
let visionSevenSkillClaim: { name: string; ids: number[]; at: number } | null = null;
const sevenSkillReconcileStats = { matches: 0, mismatches: 0 };

/** 视觉 7 技窗口写入技能面时登记（poller 调用；用于后续与协议对账）。 */
export function noteVisionSevenSkillClaim(petName: string, ids: number[]): void {
  const clean = ids.filter((n) => Number.isFinite(n) && n > 0);
  if (!petName || clean.length === 0) return;
  visionSevenSkillClaim = { name: petName, ids: clean, at: Date.now() };
  diagLog(
    'proto-truth',
    `[7技窗口] 视觉结果登记待对账：${petName} ${clean.length} 技（${clean
      .map((id) => skillById.get(id)?.name ?? `#${id}`)
      .join('、')}）`,
  );
}

function reconcileVisionSevenSkill(petName: string, protocolIds: number[]): void {
  const claim = visionSevenSkillClaim;
  if (!claim || !petName) return;
  if (!samePetIdentity(claim.name, petName)) return;
  const proto = new Set(protocolIds);
  const vision = new Set(claim.ids);
  const onlyVision = claim.ids.filter((id) => !proto.has(id));
  const onlyProtocol = protocolIds.filter((id) => !vision.has(id));
  const label = (ids: number[]) => ids.map((id) => skillById.get(id)?.name ?? `#${id}`).join('、');
  if (onlyVision.length === 0 && onlyProtocol.length === 0) {
    sevenSkillReconcileStats.matches += 1;
    diagLog(
      'proto-truth',
      `[7技对账] 一致：${petName}（视觉 ${claim.ids.length} 技 = 协议 ${protocolIds.length} 技；累计 一致 ${sevenSkillReconcileStats.matches} / 差异 ${sevenSkillReconcileStats.mismatches}）`,
    );
  } else {
    sevenSkillReconcileStats.mismatches += 1;
    diagLog(
      'proto-truth',
      `[7技对账] 差异：${petName}｜仅视觉=[${label(onlyVision)}]｜仅协议=[${label(onlyProtocol)}]｜协议优先（视觉结果被修正；累计 一致 ${sevenSkillReconcileStats.matches} / 差异 ${sevenSkillReconcileStats.mismatches}）`,
    );
  }
  visionSevenSkillClaim = null;
}

/**
 * 2026-10-20（实机定因）：**动态技能栏清洗**——0x131a 的 dynamicSkills 会混入非技能项
 * （特性/被动，id 不在技能表）与重复项（同一技能多个 pos），实机进化后出现 12 项
 * （夺目、聚能、赋予效果用技能、聚能、…）。规则：①只保留技能表已知 id；②同 id 去重；
 * ③pos>7 剔除（pos 12/13 = 被动/额外位）；④按 pos 排序，最多 7 个。
 */
/** 2026-10-20：同一只宠的身份判定（含进化形态名/别名双向归一）——进化后协议名与
 *  视觉读到的旧形态名必须视为同一只，否则技能面锁定与动态技匹配都会失效。 */
/** 宠身份匹配（别名/昵称/物种名收敛；2026-12-30 导出供消费端等级账对齐——
 *  RM-TRUTH-003 关联：我方簇名表可能混玩家昵称（creature 快照帧 `name` 字段），
 *  引擎宠名是物种名 ⇒ 严格字串相等会把「力量增效 ×10 层」静默查成 0，
 *  薄预估/快照类读取必须走身份匹配（与 statStageSnapshotByPet 同口径）。 */
export function samePetIdentity(a: string, b: string): boolean {  if (!a || !b) return false;
  const keys = (n: string): Set<string> =>
    new Set([n, ...petAliasCandidatesFor(n)].map((x) => nameKey(resolvePetName(x))));
  const ka = keys(a);
  for (const k of keys(b)) if (ka.has(k)) return true;
  return false;
}

/** 2026-10-20（实机 R3 回归）：同一换人已由旧通道产出时，出战位派生通道不再重复产行。
 *  旧实现按 `from>to` 去重——换人前后名字可能一边是进化名（彩虹）一边是旧名（白金），键不同 ⇒
 *  面板出现两行「彩虹→加油蟹」「白金→加油蟹」。改为按**目标宠身份**去重（本轮桶 + 上回合已收束）。
 */
function hasSwitchRowTo(side: 'my' | 'enemy', targetName: string): boolean {
  const now = Date.now();
  // 2026-10-20（F-170 修订）：去重只看**近期**换人行（≤20s）——同一目标宠可以在一局内
  // 多次合法换入（换走再换回），旧实现全历史扫描会把后续真实换人整条吞掉（实机「强制
  // 换人完全不显示」）。20s 覆盖 et=13/观察通道的迟到重放窗，远小于两次真实换人间隔。
  const SWITCH_DUP_WINDOW_MS = 20_000;
  const hit = (a: ProtocolActionLine): boolean => {
    if (a.kind !== 'switch' || a.side !== side) return false;
    if (typeof a.t === 'number' && now - a.t > SWITCH_DUP_WINDOW_MS) return false;
    const m = a.text.match(/→\s*(.+?)（/);
    const to = (m?.[1] ?? '').trim();
    return !!to && samePetIdentity(to, targetName);
  };
  if (roundBuckets.switch.some(hit)) return true;
  if ((truth.roundActions ?? []).some(hit)) return true;
  // 2026-10-20（F-170）：迟到事件可能在**更早**的已收束回合里已产过同一换人行
  //（R4 已冻结后，R3 又被迟到的 et=13 插一条）——近期窗口内全账本扫描，避免跨回合重复。
  return roundHistory.some((r) => r.actions.some(hit));
}

/**
 * ADR-260 P0-2（2026-11-02，08:15 局双换人行）：同一死者**只能有一条强制换人行**。
 * 旧去重只查目标（`hasSwitchRowTo`）——派生通道先产 千棘盔→流明坎德拉，13s 后兜底
 * 通道又产 千棘盔→迪莫（目标不同，双双重叠入账，回合动态两条换人打架）。改为
 * 「阵亡锚近期已有**任一**换出行的，不再为同一死者产行」。
 */
function hasSwitchRowFrom(side: 'my' | 'enemy', fromName: string): boolean {
  if (!fromName) return false;
  const now = Date.now();
  const SWITCH_DUP_WINDOW_MS = 20_000;
  const hit = (a: ProtocolActionLine): boolean => {
    if (a.kind !== 'switch' || a.side !== side) return false;
    if (typeof a.t === 'number' && now - a.t > SWITCH_DUP_WINDOW_MS) return false;
    return a.pet === fromName || a.text.includes(fromName);
  };
  if (roundBuckets.switch.some(hit)) return true;
  if ((truth.roundActions ?? []).some(hit)) return true;
  return roundHistory.some((r) => r.actions.some(hit));
}

/**
 * 2026-10-20（F-179 实机 R6/R17 根因）：**阵亡强制换人行的兜底产出**。
 *
 * 协议在强制换人时可能发 `fromCluster === toCluster` 的自换帧（实机 R6 et=13
 * 403→403），或干脆不发 et=13（实机 R17 只有新宠特性「安可」）。旧实现把自换帧当
 * 垃圾拒收、特性行又不参与换人派生 ⇒ 强制换人行完全不显示；新宠的伤害还会继续
 * 落到已阵亡的旧名上（R18「翠顶夫人 受到 129 伤害」）。
 *
 * 锚 = `lastFaintBySide[side]`（阵亡行已登记）且新宠 ≠ 阵亡宠：
 * - 产 `阵亡宠 → 新宠（换人·阵亡强制）`；
 * - 当前桶有阵亡行 ⇒ 放进 faint 桶尾（merge 顺序 …→阵亡，叙事「阵亡→换人」）；
 * - 阵亡行已冻结 ⇒ 插到该回合阵亡行之后（recentRounds 可见）；
 * - **不计本回合行动**（换上宠同回合仍要出招）；
 * - 成功后清阵亡锚（一局一次），防后续 trait/skill 重复派生。
 */
function ensureForcedSwitchRow(side: 'my' | 'enemy', newName: string): boolean {
  const deadName = lastFaintBySide[side];
  if (!deadName || !newName) return false;
  if (samePetIdentity(deadName, newName)) return false;
  // ADR-260 P0-2：同一死者只产一条强制换人行（按来源去重）——派生通道已产过任何
  // 「deadName → X」行时，兜底通道不得再产第二条（08:15 局 千棘盔→流明坎德拉 /
  // 千棘盔→迪莫 双行打架）。
  if (hasSwitchRowTo(side, newName) || hasSwitchRowFrom(side, deadName)) {
    lastFaintBySide[side] = '';
    return false;
  }
  const pre = sidePrefix(side);
  const line: ProtocolActionLine = {
    side,
    kind: 'switch',
    text: `${pre} ${deadName} → ${newName}（换人·阵亡强制）`,
    pet: deadName,
    t: Date.now(),
  };
  const bucketFaintIdx = roundBuckets.faint.findIndex(
    (a) => a.kind === 'faint' && (a.text.includes(deadName) || a.text.includes(newName)),
  );
  if (bucketFaintIdx >= 0) {
    // 当前桶：放进 faint 桶尾 ⇒ merge 后显示在阵亡行之后。
    roundBuckets.faint.push(line);
  } else {
    const frozen = [...roundHistory]
      .reverse()
      .find((r) =>
        r.actions.some(
          (a) =>
            a.kind === 'faint'
            && (a.text.includes(deadName) || a.text.includes(newName)),
        ),
      );
    if (frozen) {
      let afterIdx = -1;
      frozen.actions.forEach((a, i) => {
        if (a.kind === 'faint' && (a.text.includes(deadName) || a.text.includes(newName))) {
          afterIdx = i;
        }
      });
      frozen.actions.splice(afterIdx + 1, 0, line);
    } else {
      roundBuckets.switch.push(line);
    }
  }
  actionSeen.add(`sw:${side}:${deadName}>${newName}`);
  roundBridgeAction(side, false, false);
  lastFaintBySide[side] = '';
  // 2026-10-20（F-179）：强制换人是**最新出战证据**——立即回写出战位/施放账本并注入引擎，
  // 否则后续伤害/特性仍按阵亡旧名归属（实机 R18「阵亡的翠顶夫人继续掉血」）。
  lastCastPetBySide[side] = newName;
  setActivePetOverride(side, newName);
  noteActivePet(side, newName);
  flushEngineTruthInjection();
  diagLog('panel', `动作行[switch] ${line.text}`);
  diagLog(
    'proto-truth',
    `阵亡强制换人行兜底产出：${pre} ${deadName} → ${newName}（阵亡锚；不计本回合行动）`,
  );
  return true;
}

/** 2026-11-04：动态栏「表里没有的 id」留痕去重（同 id 只记一条，跨局不清——补表才复位）。 */
const unknownDynamicSkillLogged = new Set<number>();

function sanitizeDynamicSkillIds(
  slots: Array<{ skillId: number; slot?: number | null }>,
): number[] {
  const ordered = [...slots].sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99));
  const seen = new Set<number>();
  const out: number[] = [];
  for (const s of ordered) {
    if (!Number.isFinite(s.skillId) || s.skillId <= 0) continue;
    // 2026-10-20（用户口径实机定音）：20xxx-xx 段是**特性/效果**（目空=特性 20014600），
    // 不是技能——动态栏会把它混进来，必须按 id 段剔除。
    if (s.skillId >= 20_000_000 && s.skillId < 30_000_000) continue;
    // ★ 2026-11-14（局14 取证）：**槽 0 不是携带槽**。0x131a creature 的 dynamicSkills
    // 对每只宠恒带一条 `slot=0`（本局 4/4 都是 7000030「聚能」，与 slot13 的 7000010 同义，
    // 属通用/内部项）。旧实现只滤 `slot > 7`，slot0 被当成第 1 槽 ⇒ 面被顶掉一位
    // （实测机幕方舟真面 = 槽1..4 齿轮切开/轴承支撑/过山车/等价交换，面板却显示
    // 齿轮切开/水1/过山车/…）。携带/7 技栏 = 槽 1..7，其余一律不进面。
    if (typeof s.slot === 'number' && (s.slot < 1 || s.slot > 7)) continue;
    if (!skillById.has(s.skillId)) {
      // 2026-11-04（用户报「迪莫带借用，试飞不呈现」）：**缺表不能静默**。
      // 协议会给出表里没有的 id（借用/复制得到的新技能，例：#7150360「试飞」，
      // pak 里同名技能是 7999146，两套 id 空间未打通）——旧实现直接 continue，
      // 玩家只看到「少了一个技能」，日志里也查不到。这里留痕（同 id 一次），
      // 补录素材 = 该 id + 横幅尾段；补表后自动恢复上屏。
      if (!unknownDynamicSkillLogged.has(s.skillId)) {
        unknownDynamicSkillLogged.add(s.skillId);
        diagLog(
          'proto-truth',
          `[技能面·未收录] 动态栏技能 #${s.skillId} 不在技能表（图鉴无行）⇒ 本局不上屏（补录素材：id + 横幅尾段）`,
        );
      }
      continue;
    }
    // 2026-10-20：内部动作码/占位名（赋予效果用技能等）不是真实技能，不进技能面。
    if (isPlaceholderSkillDisplay(s.skillId)) continue;
    if (seen.has(s.skillId)) continue;
    seen.add(s.skillId);
    out.push(s.skillId);
    if (out.length >= 7) break;
  }
  return out;
}

/**
 * 2026-10-20（用户口径实机定音）：**视觉 7 技面锁定**。
 *
 * 实机：白金独角兽进化当回合，协议 0x131a 动态栏给的是「4 个真实携带 + 目空(特性) + 聚能(通用)
 * + 赋予效果用技能(占位)」，而视觉 7 技窗口读到的是真实 7 格（含进化追加的 倾泻/速冻/超导）。
 *
 * ★ ADR-452 S1（L1-020）**废止锁面**：视觉 7 技不再写技能面、不再压制协议列表；
 * 旧导出保留为冲突记录（防旧调用点断裂），技能面唯一来源 = 协议观测/账本。
 */
export function noteVisionSevenSkillFace(petName: string, ids: number[]): void {
  const clean = ids.filter((n) => Number.isFinite(n) && n > 0);
  if (!petName || clean.length === 0) return;
  recordVisionConflict('my', 'skill_face_7', petName, `ids=${clean.join('/')}`);
}

export interface ProtocolCreatureActive {
  name: string;
  slot: number | null;
  source: 'creature';
}
const creatureActive: { my?: ProtocolCreatureActive; enemy?: ProtocolCreatureActive } = {};
let enemyActiveMissingLogged = false;
export function getProtocolCreatureActive(side: 'my' | 'enemy'): ProtocolCreatureActive | null {
  const ca = creatureActive[side];
  if (!ca) return null;
  // ADR-444 D1.3：槽位只读 Rust 仲裁（名字一致才采用；否则 null 不猜）。
  const info = getTruthActiveInfo(side);
  const same =
    !!info?.pet &&
    !!ca.name &&
    nameKey(resolvePetNameForSide(info.pet, side)) === nameKey(resolvePetNameForSide(ca.name, side));
  return { ...ca, slot: same && info?.slot != null ? info.slot : null };
}
function observeCreatureActive(
  side: 'my' | 'enemy',
  creature: ProtocolBattleCreature,
  _list: ProtocolBattleCreature[],
): boolean {
  // ADR-258：明确不在场（f70=false）的 creature 不得成为出战证据。
  // 旧壳 undefined 放行（无该字段 ≠ 不在场）。
  if (creature.onField === false) {
    diagLog(
      'proto-truth',
      `出战位观察拒绝（ADR-258）：${creature.petName ?? creature.name ?? '?'} onField=false（isEnteredKnown=${creature.isEnteredKnown ?? '-'}）`,
    );
    return false;
  }
  // 用户口径 2026-11-03（协议 > 视觉）：ADR-258 的「视觉优先拒协议」否决**作废**——
  // 那是协议 f70 解析有 pos==1 bug 期的临时反证；bug 已修（is_entered_known 收口），
  // 协议 creature 观测恢复最高真值，视觉证据只在 Rust reducer 内作缺口填补。
  // ADR-444 D1.3：**槽位不再由 TS 计算**（旧实现用 0x3bc 局部名单 indexOf ⇒ 错槽）。
  // 这里只产出出战**名字**；槽位统一读 Rust BattleTruth `active.slot`（getProtocolCreatureActive 投影）。
  const lineup = starterNames[side];
  const candidates = [creature.petName, creature.name]
    .filter((n): n is string => typeof n === 'string' && n.length > 0)
    .map((n) => resolvePetNameForSide(n, side));
  const lineupNorm = lineup.map((n) => nameKey(resolvePetNameForSide(n, side)));
  const name = candidates.find((n) => lineupNorm.includes(nameKey(n))) ?? candidates[0] ?? '';
  if (!name) return false;
  // 2026-10-20（F-166）：记录出战实例 id（协议技能栏更新按 pet_id 回指）。
  activeCreatureEntity[side] = creature.entityId;
  // 先把已收到的协议技能栏（et=20/35）落到本宠——进化瞬间的 7 技真值，优先于视觉推断。
  {
    // 技能栏缓存按簇存 ⇒ 出战实体先兑成**本侧**的簇再取（实体 id 每侧各自编号；旧实现直接
    // 拿实体 id 查簇键表，同号即取到别侧的宠——ADR-473 链路 A）。兑不出（名单未到）就不取，
    // 不按名兜底。
    const cluster = clusterOfEntityOnSide(side, creature.entityId);
    // 实体兑不出本侧的簇 ⇒ 留痕一次（每帧都会走到这里，按「侧:实体」去重），然后不取。
    if (cluster == null) {
      const unresolvedKey = `${side}:${creature.entityId}`;
      if (!skillBarEntityUnresolvedLogged.has(unresolvedKey)) {
        skillBarEntityUnresolvedLogged.add(unresolvedKey);
        diagLog(
          'proto-truth',
          `[技能栏·实体未兑簇] ${side === 'my' ? '我' : '敌'}方出战实体 ${creature.entityId} 在本侧名单里找不到对应簇 ⇒ 不取待落技能栏（名单未到或同侧二义，不按名兜底）`,
        );
      }
    }
    // ADR-258：残面（<4 技）只留档、不覆盖展示面——与 noteSkillBarUpdate 同一口径。
    const archived = cluster != null ? skillBarByCluster.get(cluster) : undefined;
    const pending = archived && archived.length >= 4 ? archived : undefined;
    if (pending && pending.length > 0) {
      const prevIds = activeDynamicSkills[side].ids.join(',');
      activeDynamicSkills[side] = { name, ids: pending };
      reconcileVisionSevenSkill(name, pending);
      if (prevIds !== pending.join(',')) {
        diagLog(
          'proto-truth',
          `[技能栏·协议] ${side === 'my' ? '我' : '敌'}「${name}」${pending.length} 技：${pending
            .map((id) => skillById.get(id)?.name ?? `#${id}`)
            .join('、')}`,
        );
      }
    }
  }
  // 2026-10-20（F-162）：动态技能栏先落账（进化后名字变化也照样刷新；早退前处理）。
  {
    const dynIds = sanitizeDynamicSkillIds(creature.dynamicSkills ?? []);
    // 2026-11-10（借用槽累积报障）：creature 动态栏会**随战斗增长**（历史随机技都留在
    // wire 列表往下占槽）。携带面含变形技（借用/复写/取念）⇒ 折叠回「固定技 + 当前随机技
    // 占变形槽」（morphSkillSlots；携带面缺席不折，不猜）。非变形宠 dynIds 原样穿透。
    const carriedFace = equippedIdsForPet(side, name);
    const collapsed = collapseMorphSkillList(dynIds, carriedFace ? [...carriedFace] : null);
    const faceIds = collapsed;
    if (dynIds.length >= 4) {
      const prevIds = activeDynamicSkills[side].ids.join(',');
      activeDynamicSkills[side] = { name, ids: faceIds };
      reconcileVisionSevenSkill(name, faceIds);
      // 2026-10-20（F-165）：动态技能栏**变化**留痕（带技能名）——与视觉 `[7技窗口]` 日志
      // 对时间轴，即可验证「协议 7 技」与「视觉 7 技栏」的先后窗口。
      if (prevIds !== faceIds.join(',')) {
        const names = faceIds
          .map((id) => skillById.get(id)?.name ?? `#${id}`)
          .join('、');
        diagLog(
          'proto-truth',
          `[动态技] ${side === 'my' ? '我' : '敌'}「${name}」${faceIds.length} 技（折叠自 ${dynIds.length}/${creature.dynamicSkills?.length ?? 0}）：${names}`,
        );
      }
    } else if (dynIds.length > 0) {
      // ADR-258：动态栏残面（<4 技）不覆盖展示面（实机敌方水灵 3 技缺 2 技）。
      diagLog(
        'proto-truth',
        `[动态技·残面] ${side === 'my' ? '我' : '敌'}「${name}」仅 ${dynIds.length} 技（原始 ${creature.dynamicSkills?.length ?? 0}）⇒ 保留旧面`,
      );
    } else if (activeDynamicSkills[side].name !== name) {
      // 未带动态栏（非常态，例如敌方无动态栏）且出战已变 ⇒ 清掉旧账，防张冠李戴。
      activeDynamicSkills[side] = { name, ids: [] };
    }
  }
  const prev = creatureActive[side];
  if (prev && prev.name === name) return false;
  creatureActive[side] = { name, slot: null, source: 'creature' };
  diagLog(
    'proto-truth',
    `出战位观察（${side === 'my' ? '我' : '敌'}）：${name}（0x131a creature 槽待 Rust 仲裁；动态技${creature.dynamicSkills?.length ?? 0}）`,
  );
  return true;
}
let catalogsReady = false;
let started = false;
let timer: ReturnType<typeof setInterval> | null = null;
/** ADR-452 S2-b：事件驱动快照刷新的合并窗 / 反注册钩子。 */
let truthRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let truthUnlisten: (() => void) | null = null;
/** 我方 playerId（roster∩白名单判定；null = 未判定）。 */
let myPlayerId: number | null = null;
/** V46.4：跨局持久化只恢复一次（防每轮 poll 重读）。 */
let myPlayerIdRestored = false;
/** ADR-080 手动身份锚点（Rust `assistant_own_identity.json` 读面；null = 未配置）。
 *  判定优先级最高：与 roster 分组直接判等，命中即定我方（0x132c f13 恰两组同组同值，
 *  另一组取反即敌——对称消除，无需敌方 id）。未命中 ⇒ 显式告警 + 回退启发式（L1-019）。
 *  ★ ADR-392：`stale` = 锚点 mtime 距今超 `ANCHOR_STALE_AFTER_SECS`（阈值单源在 Rust，
 *  load 回传）——**陈旧锚点不再享受最高优先**：自己两号互打的局里陈旧锚点必然命中
 *  roster，会压制角标复核并把整局侧别判反（2026-11-23 好友对战实锤）。 */
let manualOwnIdentity: { name: string; playerId: number; stale: boolean } | null = null;
/** 锚点原始串（变化检测：记录窗保存后本窗 3s 内生效并留痕一次）。 */
let manualOwnIdentityRaw = '';
/** 手动锚点未命中告警去重（roster 签名变化时复位——每局至多一条）。 */
let manualAnchorMissWarned = false;
/** ADR-392：陈旧锚点跳过告警去重（每局至多一条）。 */
let manualAnchorStaleWarned = false;

/**
 * 我方 playerId 读面（V46.1）：死讯帧的 `ownerId` 判别器需要与它比对定「谁是阵亡者」
 * （f1/f2 = 敌方/我方参与宠，死谁由归属玩家定）。未判定（白名单交集未收敛）⇒ null。
 */
export function getMyPlayerId(): number | null {
  return myPlayerId;
}

/**
 * ADR-220 AD-3（2026-10-29）：结算统计上传闸——上传时点**直读 Rust roster 缓存**比对，
 * 不吃本模块 `playerRoster` 快照（结算瞬间 3s 轮询可能尚未吃到本局结算帧，上一局残留
 * 分组会把观战局误判参战）。返回：
 * - `true`：我方 playerId 命中本局 roster 某侧（参战，可上传）；
 * - `false`：roster 就绪但本人不在场（观战/未归属，跳过）；
 * - `null`：roster 缺席 / 身份未判 / 命令失败（不猜，跳过并如实留痕——宁少勿错）。
 */
export async function myIdentityAttributedInRosterNow(): Promise<boolean | null> {
  const me = getMyPlayerId();
  if (me === null || me <= 0) return null;
  try {
    const raw = await invoke<string>('assistant_protocol_roster');
    if (!raw || raw === '[]') return null;
    const rows = JSON.parse(raw) as Array<{ playerId?: number }>;
    const pids = new Set<number>();
    for (const r of rows) {
      if (typeof r.playerId === 'number' && r.playerId > 0) pids.add(r.playerId);
    }
    if (pids.size === 0) return null;
    return pids.has(me);
  } catch {
    return null;
  }
}

/**
 * V47 跨局清理（2026-09-27 实机：第三局浮窗出现「我方花衣蝶 使用了【升龙咆哮】」——
 * 花衣蝶是前两局的**敌方**宠，本局根本不存在）。
 *
 * 根因：`clusterSkillIds`/`clusterToName`/`clusterOwner` 是**模块级 Map**，跨局不清 ⇒
 * 新局的施放 id 命中上一局簇的技能集合时，按旧簇归属 + 旧名上屏（幻影行）。
 * 会话边界（新对局 / 循环停止）必须清空，且清 `lastActiveCluster`/`pendingCluster`
 * 防换人跟随跨局错位。
 */
export function resetClusterMaps(): void {
  clusterSkillIds.clear();
  clusterCastSkillIds.clear();
  // ADR-379：按宠名的施放账本随会话重置（跨局残留会让新局首帧锚定到上一局的观测技）。
  castSkillIdsByPetName.clear();
  inferredPoisonByPet.clear();
  inferredPoisonRound = -1;
  clusterEquippedIds.clear();
  clusterMorphLatest.clear(); // 2026-11-10：变形槽最新随机技随会话重置（跨局不残留）
  clusterToName.clear();
  clusterToEntity.clear();
  clusterOwner.clear();
  // V53：出战位/施放账本随会话重置（替代旧 lastActiveCluster/pendingCluster）。
  delete lastCasterCluster.my;
  delete lastCasterCluster.enemy;
  observedCasts.clear();
  magicIdsByPlayer.clear();
  magicViolationLogged.clear();
  // ADR-404 A5：防御技施放记录随会话重置（上一局的「风墙」不能带进新局）。
  lastDefenseCastByPet.clear();
  // 2026-12-25：DoT 观测环随局清（防跨局残留）。
  protocolDotQueue.length = 0;
  // 2026-11-04：协议共鸣魔法名随局重置（上一局的愿力强化不能带进新局；L1-019 不猜）。
  protocolResonanceName = null;
  // 2026-12-15：观测到的共鸣魔法施放随局重置（一队一种，只反映本局；防上局残留）。
  observedResonanceBySide.my = null;
  observedResonanceBySide.enemy = null;
  // F-41：图鉴反查留痕去重随会话重置（新局名单换了，同 id 重新留痕）。
  learnsetAttributionLogged.clear();
  // F-43③b：击杀关系随会话重置（不跨局）。
  killerClusterByVictim.clear();
  // F-44：出战位观察/施放账本/首发修正随会话重置。
  clearActivePetOverride('my');
  clearActivePetOverride('enemy');
  skillBarEntityUnresolvedLogged.clear();
  // ADR-473 诊断批：原始技能栏 slots 随新局 / 会话重置清（与技能栏账本同生命周期）。
  skillBarRawSlotsByCluster.clear();
  delete lastCastPetBySide.my;
  delete lastCastPetBySide.enemy;
  recentSwitchAt.clear();
  starterNameOverrides.my = new Array(6).fill(null);
  starterNameOverrides.enemy = new Array(6).fill(null);
  starterFormOverrides.my = new Array(6).fill(null);
  starterFormOverrides.enemy = new Array(6).fill(null);
  // F-46⑥：敌方观测技能队列随会话重置。
  enemyObservedSkillQueue.length = 0;
  // F-62：段位学习随会话重置（每局随机重新学）。
  mySideUsesLowSegment = null;
  protocolDeaths.clear();
  snapshotDeathKeys.clear();
  // 2026-12-25：阵亡等换人 keepalive 锚随局清（上局亡宠不再驱动新局 keepalive）。
  awaitingFaintSwitch.my = undefined;
  awaitingFaintSwitch.enemy = undefined;
  // 2026-12-02：假阵亡黑匣子计数随局清（I1/I2/death_hp_conflict）。
  invariantDeadActing = 0;
  invariantDeadDamaged = 0;
  deathHpConflicts = 0;
  deathHpConflictKeys.clear();
  enemyObservedLog.length = 0;
  // F-51 B 段：回合历史随会话清空。
  roundHistory.length = 0;
  lastRoundClosedAt = 0;
  // V50：名单回退留痕标记随会话重置（新局首填再留痕一次）。
  clusterNameFallbackLogged = false;
  // ADR-102：伤害观测环 + 同步块重放去重随会话重置（同簇技能/同 ordinal 不跨局）。
  protocolDamageQueue.length = 0;
  seenSyncKeys.clear();
  // ADR-112 防线3：方向不可定留痕标记随会话重置（新局首现再留痕一次）。
  protocolDamageDirUnknownLogged = false;
  // ADR-112 批：totals 观测队列 + 去重随会话重置（hpMax 不跨局复用）。
  protocolTotalsQueue.length = 0;
  seenTotalsKeys.clear();
  // ADR-104：在场效果随会话重置（effectNameOverrides **不清**——人工命名跨局存活）。
  activeEffectsByPet.clear();
  seenEffectKeys.clear();
  // 用户口径 2026-10-13：能力等级状态栏随会话重置（换人清零/新局清零，引擎规则一致）。
  statBuffStacks.clear();
  // ADR-105：能量逐伤值随会话重置（petNameAliases **不清**——改名跨局存活）。
  energyBySide.clear();
  // ADR-359：观测回合标注随会话重置（否则上局回合号会污染本局语料新鲜度）。
  energyAtRound.clear();
  // 2026-10-14 实机批：血量/形态键表随会话重置（hpMax 与形态不跨局复用——旧局残留
  // 会把上局血量/形态带回新局；键含侧前缀，整表清）。此前漏清 = 跨局残留源。
  hpByNameAll.clear();
  noteEngineRoundStepped(); // ADR-498 D2 v2：窗口/新鲜标记随局/会话清
  lastSnapshotHpByKey.clear(); // ADR-498 D2：快照 hp 对比基线随局/会话清
  nameToFormAll.clear();
  // 2026-12-23：协议宣告特性表随会话重置（跨局残留同 HP/形态同理——特性归属不跨局）。
  declaredTraitByPet.clear();
  // ADR-338：协议等级真值表随会话重置（跨局残留会把旧局等级带进新局，与 HP 同理）。
  liveLevelByName.clear();
  levelAtRound.clear();
  truth = { ...truth, statStages: { my: [], enemy: [] }, statusBoard: { my: [], enemy: [] } };
}

// ═══ ADR-102：0x1324 同步块（伤害/血量/能量）消费（2026-10-12）════════════════
// 字段语义 25 帧离线对表定案（伤害逐段下发 / 块内 f1=目标簇 id / overflow=剩余血−伤害，
// 见 docs/adr/ADR-102 §2）。血量上屏与观测环**仅 et=4**（已对表）；其余 et 的同步块只留痕
//（et=5 血量快照语义未对表，不采信不猜——L1-019）。

/** et=4 单段同步块（faint.rs PetSyncInfo 的 JSON 同形；null = 不可得）。 */
interface PerformSyncBlock {
  target: number | null;
  hpChange: number | null;
  hpAfter: number | null;
  damage: number | null;
  overflow: number | null;
  energyDelta: number | null;
  energyAfter: number | null;
  /** ADR-105：et=2 效果同步块——buff id / 层数变化 / 层数结果。 */
  buffId: number | null;
  stackChange: number | null;
  stackResult: number | null;
}

/** 0x1324 表演事件行（assistant_protocol_perform_events 载荷；ADR-102 增 sync 数组）。 */
interface PerformEventRow {
  et: number;
  index: number;
  ordinal: number;
  packetIndex?: number;
  skillId: number | null;
  actorSlot?: number | null;
  actorIndex?: number | null;
  actorSide?: number | null;
  /** ★ 2026-11-12 局4：施放者 playerId（Rust perform `f37.f1`）——P0 判侧用。 */
  actorPlayerId?: number | null;
  targetSide?: number | null;
  targetClusterId?: number | null;
  deadCasterId?: number | null;
  deadActorSide?: number | null;
  deadTargetSide?: number | null;
  deadOwnerId?: number | null;
  sync?: PerformSyncBlock[] | null;
  /** ADR-104：效果事件（et=2/3/10）；null/缺失 = 非效果条目。 */
  effect?: {
    effectId: number;
    changeType: number | null;
    effectBase: number | null;
    actor: number | null;
    target: number | null;
  } | null;
  /** 2026-10-20（F-166）：技能栏更新所属宠物（et=20 进化 / et=35 数据更新）。 */
  petId?: number | null;
  /** 2026-10-20（F-166）：技能栏条目（id + 槽位）；空 = 非技能栏条目。 */
  skillBar?: Array<{ skillId: number; pos: number | null }> | null;
  /** ADR-105：换人事件（et=13）；null/缺失 = 非换人条目。 */
  change?: {
    playerId: number;
    fromCluster: number | null;
    toCluster: number | null;
    arg5: number | null;
  } | null;
  /** ★ 2026-11-14：补给/强制换入（et=37 f45；官方 `BattleSupplyPetPlayerInfo`，Rust 已解析）。 */
  supply?: {
    playerId: number | null;
    pets: Array<{ petId: number | null; petPos: number | null }>;
  } | null;
  /** ADR-405 D7：共鸣魔法使用（et=50 f51；官方 `BattleFeatureResonance{f1 pet_id}`）。 */
  resonance?: {
    petId: number | null;
  } | null;
}

/** et=4 单段伤害观测（镜像层敌方配置信念自动观测的输入；ADR-097 观测链的自动源）。 */
export interface ProtocolDamageObs {
  atMs: number;
  /** 施放者槽位编码（1..6 我方 / 401..406 敌方；F-80 v3 同源）。 */
  actorSlot: number | null;
  /** 目标簇 id（块内 f1，缺席回落事件层 targetClusterId）。 */
  targetCluster: number;
  skillId: number;
  skillName: string;
  /** 未截断单段真伤害（观测口径 hit_count=1，ADR-102 §3.1）。 */
  damage: number;
  /** 溢出（击杀时负；追打 0 血尸体段 = −damage）。 */
  overflow: number | null;
  hpAfter: number | null;
  /** ADR-112 防线1：观测所属行的稳定键（撤回台账锚点——修正/删行按此撤回重放）。 */
  rowKey: string;
  /** ADR-112 防线1：**采集时刻冻结**的敌方槽位（0..5）——消费端只读，禁 current_idx
   *  现算（换人/时序漂移错归的结构根因）。null = 采集时无任何槽位证据（不猜）。 */
  enemySlot: number | null;
  /** ADR-112 防线1：敌方槽位证据来源——cluster=簇号直解(P1 协议证据) /
   *  fallback=采集时刻出战位回落(P3 推断补缺，随观测留痕可对表)。 */
  slotSource: 'cluster' | 'fallback';
  /** ADR-112 防线1：方向随采集冻结（enemyCast 判定依赖簇段解码——同一时刻定死）。 */
  direction: 'attacker' | 'defender';
  /** ADR-404：本次施放是否走**应对触发通道**（= 按应对成功结算；采集时刻冻结，同方向口径）。
   *  判据 = `counterPairs`（结构化：应对 id → 基础 id）∪ 游戏原名带「应对！」前缀。
   *  信念正向模型据此走应对威力分支——旧模型只认回合结算期的瞬时相位，事后喂入的观测
   *  一律按基础威力建模（实机「应对！闪燃 681」被模型 246~361 判矛盾）。 */
  counterChannel: boolean;
  /** ADR-404 A5：受击精灵**本回合被击前最后一次防御技施放**（引擎名；采集时刻冻结）。
   *  null = 本回合未放过防御技 / 受击方不可定。防御技减伤是回合内状态（回合末清除），
   *  事后喂入的观测在引擎里读不到（实机「风墙」减伤未入模，日志显示「减伤×1.00」）⇒
   *  随观测把这一协议事实带进去，由共享信念模型在状态副本上重放引擎自己的防御技效果。 */
  defenderDefenseSkill: string | null;
  /** ★ ADR-433 D3：**连击/多段技的后续段**（目标已死 = 打尸体）。
   *
   *  判据 = 带符号域 `damage + overflow ≤ 0`（`overflow` = 剩余血 − 伤害，击杀后剩余 0
   *  ⇒ overflow = −damage）。这类段的 `damage` 是「若目标仍在」的名义值，对受击方六维
   *  反解**没有新约束**（首段已约束），只入 trace 留痕、不喂信念——否则一次 5 段施放会被
   *  计成 5 条观测/5 次矛盾（事故局：虫群一次施放 5~7 段，6 条矛盾实为 2 次施放）。 */
  comboFollowup: boolean;
  /** 2026-12-25：采集时刻冻结的我方出战名（引擎按名定位，防引擎槽位旋转/换人滞后错宠）。 */
  ourPetName: string | null;
  /** RM-TRUTH-003 D1（2026-12-29 #104/#109 定因）：**受击宠名**（协议 target 簇解，采集时刻冻结）。
   *  敌攻我时防守方 = 受击宠本身——换入首回合被击（R13 卡瓦重：换人 → 同回合俯冲猛击 1035）
   *  时旧 `ourPetName` = 换人前出战宠（恶魔狼，恶系）⇒ 引擎按旧宠属性算克制（翼→恶 ×1），
   *  而真受击宠卡瓦重（草）翼克草应 ×2 ⇒ 观测 1035 落模型区间外判假矛盾。
   *  2026-12-25 的 ourPetName 机制保留（defender 方向我方是攻方仍用出战名；target 名缺席回落）。 */
  targetPetName: string | null;
  /** 2026-12-25：采集时刻冻结的敌方能力等级（key=attack/magic_attack/defense/magic_defense；
   *  消费端可能已过回合/阶段变化 ⇒ 必须以采集时刻为准）。 */
  enemyStages?: Record<string, number>;
  /** 2026-12-25：采集时刻冻结的攻方效果账（协议 et=2 原值；威力增幅族由 Rust 模型消费）。 */
  attackerEffects?: Array<{ id: number; stacks: number }>;
}

/** 伤害观测环（poller 每轮 drain 消费；新局 resetClusterMaps 清）。 */
const protocolDamageQueue: ProtocolDamageObs[] = [];
const PROTOCOL_DAMAGE_QUEUE_MAX = 64;

/**
 * 2026-12-25：DoT tick 观测（敌方身上的中毒/灼烧/寄生回合末伤害 → HP 维候选）。
 * 只投递敌方目标（我方目标 maxHp 已知，不携带敌方配置信息）。层数取协议效果账/毒层推断；
 * 缺层数或伤害非正不投递（不猜，L1-019）。
 */
export interface ProtocolDotObs {
  atMs: number;
  rowKey: string;
  enemySlot: number;
  kind: 'poison' | 'burn' | 'parasite';
  stacks: number;
  observedDamage: number;
}
const protocolDotQueue: ProtocolDotObs[] = [];
const PROTOCOL_DOT_QUEUE_MAX = 64;

/** 镜像层消费口：取走全部未消费 DoT 观测（drain 语义，同 drainProtocolDamages）。 */
export function drainProtocolDots(): ProtocolDotObs[] {
  return protocolDotQueue.splice(0, protocolDotQueue.length);
}
/** ADR-404：应对触发通道 id 集（`skill_id_alias.counterPairs` 的键；别名装载时整表重建）。 */
const counterSkillIds = new Set<number>();
/**
 * ADR-404 A5：本回合每只精灵**最后一次**防御技施放（引擎名），键 = `sideNameKey(side, pet)`。
 * 引擎语义 = 防御技覆盖写 `incoming_damage_multiplier_this_turn`（后者覆盖前者）、回合末清除。
 * 伤害观测采集时按**受击精灵**取用（新上场的精灵自然取不到旧精灵的防御技，无需挂钩换人）。
 * 只记**协议名**（不走横幅仲裁名——这条记录进数值链路，L1-020 视觉零权级）。
 * 清空点：回合收束（`clearRoundAccumulators`）/ 新局（`resetClusterMaps`）。
 */
const lastDefenseCastByPet = new Map<string, string>();
/** 同步块跨帧重放去重（F-83 同病：同一 hit 在后续帧重放、packetIndex 不同 ⇒ 键含 ordinal+值签名）。 */
const seenSyncKeys = new Set<string>();
/** 观测门禁拦截留痕只发一次（特性段/未收录/无威力的固定伤害族不入信念链）。 */
let protocolDamageGateLogged = false;
/** ADR-112 防线3：方向不可定丢弃留痕只发一次（施放/受击簇均无段证据——不猜）。 */
let protocolDamageDirUnknownLogged = false;

/** ADR-112 批：roster hpMax → totals 单维观测（「生命加点固定」链——HP total 真值反解
 *  HP 个体×性格候选，性格收窄后防御段歧义大减）。镜像层 drain 后走信念台账推 wasm。 */
export interface ProtocolTotalsObs {
  /** 观测台账锚点（撤回/替换用；同簇同 hpMax 唯一）。 */
  rowKey: string;
  /** 敌方槽位（名单循环处 decodeClusterSlot 冻结——防线1 同款）。 */
  enemySlot: number;
  /** HP 维 total（= roster hpMax 真值）。 */
  hpTotal: number;
}
const protocolTotalsQueue: ProtocolTotalsObs[] = [];
const PROTOCOL_TOTALS_QUEUE_MAX = 32;
/** 同 (簇,hpMax) 每局只入一次（名单帧 3s 重放去重；新局清）。 */
const seenTotalsKeys = new Set<string>();

/** 镜像层消费口：取走全部未消费 totals 观测（drain 语义，同 drainProtocolDamages）。 */
export function drainProtocolTotals(): ProtocolTotalsObs[] {
  return protocolTotalsQueue.splice(0, protocolTotalsQueue.length);
}

/** 镜像层消费口：取走全部未消费伤害观测（drain 语义）。 */
export function drainProtocolDamages(): ProtocolDamageObs[] {
  return protocolDamageQueue.splice(0, protocolDamageQueue.length);
}

// ═══ ADR-105：精灵名别名（修正回写 + 全图传播 + 跨局持久）═══════════════════
// 根因（实机三问题同源）：名字修正只改单行行文，不回写名字源 ⇒ clusterToName 每轮
// 重建回旧名（每回合重改）、跨局不生效（0x3bc 每局重发昵称）。修 = 显示名→规范名
// 别名表：修正即入表 + 全图改名传播；名字入口统一过 resolvePetName（新名字自动归一）。

const petNameAliases = new Map<string, string>();
/**
 * 进化显示覆盖（2026-10-15 用户猜测加固：「游戏内代码可能仍按原始精灵推以确保对应上，
 * 形态变化只是客户端表现」）——**身份锚不动、显示层覆盖**：
 * - 不再全局改名（renamePetEverywhere 会把身份一起改，协议后续帧若仍报原名会来回翻）；
 * - 本表把「原名 → 进化显示名」在名字入口统一覆盖（resolvePetName），小头像/状态栏/
 *   名单/账本等全部影子消费经此入口自动跟随（点 1：小头像等一起变动）；
 * - 会话级（新局清）：进化是本局形态表现，不是跨局改名（不入别名表）。
 *
 * 2026-10-18（实机「我方独角兽掉血」根因）：**必须带侧**——镜像局双方同名（白金独角兽）
 * 时，敌方进化若按全局名覆盖/改名，会把**我方同名的未上场宠一起改名**（引擎我方出战
 * 变彩虹独角兽、HP/预估/状态全串）。键 = `${side}|${name}`，消费走 `resolvePetNameForSide`。
 */
const evolvedDisplayNames = new Map<string, string>();
// v2（2026-10-13）：旧 key 的别名表被修正语义缺陷污染（归属重指被当改名持久化：
// 巨噬针鼹→帅帅魔偶→加油蟹 链式吞并）——升 key 版本整体淘汰，真正的改名修正会
// 重新沉淀进 v2；丢失的旧条目本就是错的，无损。
const PET_NAME_ALIASES_KEY = 'loyshowdown_desktop_assistant.petNameAliases.v2';
try {
  const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(PET_NAME_ALIASES_KEY) : null;
  const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : null;
  if (parsed && typeof parsed === 'object') {
    for (const [k, v] of Object.entries(parsed)) {
      if (k.trim() && typeof v === 'string' && v.trim()) petNameAliases.set(k, v.trim());
    }
  }
} catch {
  /* 存储不可用 = 本会话内存生效 */
}
function persistPetNameAliases(): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(PET_NAME_ALIASES_KEY, JSON.stringify(Object.fromEntries(petNameAliases)));
    }
  } catch {
    /* 存储不可用 = 本会话内存生效 */
  }
}

/** 名字入口归一（parseSeedNames / 0x132c 填充等统一过此函数）。 */
function resolvePetName(name: string): string {
  if (!name) return name;
  // 2026-10-14：入站先剥零宽/不间断空白再过别名——协议名单实测混入 U+200B
  // （「​霹雳迪迪」），不归一则别名表与下游头像/形态查表键全部落空。
  const clean = name.replace(/[\u200b-\u200d\ufeff ]/g, '').trim();
  // 2026-12-14（实机：敌方翠顶夫人被显示成罗隐）：**图鉴物种名不接受别名归一**——
  // 别名表语义 = 昵称→物种名；键本身是图鉴物种名的条目必为脏登记（2026-11-13 一次
  // 人工修正误把物种名当昵称写进跨局别名表：翠顶夫人→罗隐，此后所有真·翠顶夫人局
  // 都被改名）。物种名命中图鉴闭集即原样返回：挡存量脏条目 + 作 setPetNameAlias 守卫的运行时回退。
  if (catalogSpeciesNames.has(nameKey(clean))) return clean;
  // 2026-10-18：进化显示覆盖**带侧**（见 evolvedDisplayNames 注释）——本入口只做
  // 全局别名；侧别消费走 `resolvePetNameForSide`（镜像同名不再互相污染）。
  return petNameAliases.get(clean) ?? clean;
}

/** 2026-10-18：侧别感知名字归一（进化覆盖只作用于本侧；其余回落全局别名）。 */
function resolvePetNameForSide(
  name: string,
  side: 'my' | 'enemy' | 'unknown',
): string {
  if (!name) return name;
  const clean = name.replace(/[\u200b-\u200d\ufeff ]/g, '').trim();
  if (side === 'my' || side === 'enemy') {
    const ev = evolvedDisplayNames.get(`${side}|${clean}`);
    if (ev) {
      logIfNameOutOfRoster(side, clean, ev);
      return ev;
    }
    // ADR-260 P0-1（2026-11-02，07:06 局 714 条差异根因收口）：**名单短接优先于别名表**。
    // 该名本身就是本侧名单成员时，禁止再套别名——存量脏别名（星星眼→怖哭菇类，登记守卫
    // 1f6b345cc 只挡新增、挡不住历史已持久化条目）会把名单宠改名成另一只，污染
    // 名单装配/归属/回合动态全线。名单是本局最强闭集，命中即真身。
    const roster = side === 'my' ? (truth.my?.rosterNames ?? []) : (truth.enemy?.rosterNames ?? []);
    if (roster.length > 0) {
      const k = nameKey(clean);
      const direct = roster.find((n) => n && nameKey(String(n)) === k);
      if (direct) return direct;
    }
  }
  return resolvePetName(clean);
}

/**
 * 越界名字留痕（2026-11-13 局5 观测闸）。
 *
 * 用户报「嘟嘟锅的特性/技能变成巨鼓象的」——局4 账本里 `巨鼓象` 出现 0 次，说明面板上的
 * 那个名字**不是本局协议给的**（来自改名/别名/推断链）。不猜根因，先把事实落成可定位日志：
 * 任何最终显示名若**不在本局两侧 roster 闭集内**（roster 非空时），打一行带来源的告警，
 * 下次复现即可直接指认是哪条链把名字换掉的。同 (侧,名字) 每局只记一次。
 */
const outOfRosterLogged = new Set<string>();
function logIfNameOutOfRoster(
  side: 'my' | 'enemy' | 'unknown',
  from: string,
  to: string,
): void {
  if (side === 'unknown' || !to) return;
  const roster = side === 'my' ? (truth.my?.rosterNames ?? []) : (truth.enemy?.rosterNames ?? []);
  if (roster.length === 0) return; // 本局名单未就绪：无从判越界（不是证据）
  const k = nameKey(to);
  if (roster.some((n) => n && nameKey(resolvePetName(String(n))) === k)) return;
  const dedupe = `${side}|${k}`;
  if (outOfRosterLogged.has(dedupe)) return;
  outOfRosterLogged.add(dedupe);
  diagLog(
    'proto-truth',
    `[名字·越界] ${from} →「${to}」（${side}）不在本局名单 [${roster.filter(Boolean).join('、')}] 内 ⇒ 名字来源可疑（改名/别名/推断链），按该名查图鉴会串到别的精灵`,
  );
}

/**
 * ADR-132 P0-①（2026-10-16）：OCR/横幅名匹配归一出口——战场识别链（battleFieldRecognition
 * `matchPetIndex`）与横幅主语反查消费；口径 = `resolvePetName`（昵称/进化显示名 → 规范名）。
 * F-97 半边根因：场内 OCR 读昵称「青霜」而名单已修正为物种名「翠顶夫人」⇒ 不经本归一
 * 场名 → 槽位索引恒失配（校准链/错位探针/纠错链整片退化）。
 */
export function resolvePetNameForMatch(name: string): string {
  return resolvePetName(name);
}

/** ADR-132 P0-①：图鉴物种名闭集（`nameKey` 口径；别名登记守卫消费，随图鉴装载填齐）。 */
const catalogSpeciesNames = new Set<string>();

/**
 * ADR-132 P0-①：规范名 → 历史旧名候选（横幅主语反查补充候选：名单「翠顶夫人」补出
 * 「青霜」——横幅按游戏内显示名（昵称）成文时主语反查不再落空）。
 * 表规模 ≤ 百条，线性扫描即可（无索引维护失真面）。
 */
export function petAliasCandidatesFor(canonical: string): string[] {
  const key = nameKey(canonical);
  const out = new Set<string>();
  for (const [oldN, newN] of petNameAliases) {
    if (oldN !== canonical && nameKey(newN) === key) out.add(oldN);
  }
  for (const [oldKey, newN] of evolvedDisplayNames) {
    // 2026-10-18：键带侧前缀（`side|name`）——别名候选取原名部分。
    const oldN = oldKey.slice(oldKey.indexOf('|') + 1);
    if (oldN !== canonical && nameKey(newN) === key) out.add(oldN);
  }
  return [...out];
}

/**
 * 2026-10-19（用户实机：翠顶夫人被误显示「进化形态新增技能」）：**仅进化**旧名候选
 * （不含昵称修正别名）。普通改名/昵称（青霜→翠顶夫人）不得触发进化形态技能区。
 */
export function petEvolutionOriginalNames(
  side: 'my' | 'enemy',
  currentName: string,
): string[] {
  const key = nameKey(currentName);
  if (!key) return [];
  const out = new Set<string>();
  for (const [oldKey, newN] of evolvedDisplayNames) {
    if (!oldKey.startsWith(`${side}|`)) continue;
    if (nameKey(newN) !== key) continue;
    const oldName = oldKey.slice(oldKey.indexOf('|') + 1);
    if (oldName && oldName !== currentName) out.add(oldName);
  }
  return [...out];
}

/**
 * ADR-132 P0-①：改名修正的**别名登记**（昵称 → 物种名；跨局持久，ADR-105 别名表复用）。
 *
 * 守卫（防污染别名表——v2 表曾因「归属重指被当改名持久化」整表淘汰）：
 * - 旧名是**图鉴物种名** ⇒ 属「识别更正」（改错了标签）而非改名，**不登记**；
 * - 新名**非图鉴名** ⇒ 无物种可归（可能是另一个昵称），不登记；
 * - 图鉴名录未就绪 ⇒ 跳过登记（本局改名传播已生效；留痕不静默）。
 * 本局改名传播（renamePetEverywhere）不受守卫影响——守卫只管**跨局归一**的沉淀。
 */
function maybeRegisterPetNameAlias(oldName: string, newName: string): void {
  if (!oldName || !newName || oldName === newName) return;
  if (petNameAliases.get(oldName) === newName) return;
  if (catalogSpeciesNames.size === 0) {
    diagLog('proto-truth', `别名登记跳过（图鉴名录未就绪）：${oldName} → ${newName}（本局改名传播已生效）`);
    return;
  }
  // 2026-11-02 实机（R9/R22「怖哭菇」被误标成「星星眼」）：**新名守卫补强**——若 newName
  // 是**本局另一只在场宠的物种名**（该宠还活着、且不是同一只），则 old→new 极可能是
  // 「把 A 宠错认成名单里另一只 B」的识别错，而不是「昵称→它的物种名」；此时**禁止登记**，
  // 否则别名表会把 B 的名字永久绑到 A 身上（回合动态/归属全线用错名）。
  {
    const newNameKey = nameKey(newName);
    const conflict =
      (truth.my?.rosterNames ?? []).some(
        (n) =>
          n
          && nameKey(resolvePetNameForSide(n, 'my')) === newNameKey
          && !nameKey(resolvePetNameForSide(n, 'my')).startsWith(nameKey(oldName))
          && isProtocolPetDead('my', n) !== true,
      ) ||
      (truth.enemy?.rosterNames ?? []).some(
        (n) =>
          n
          && nameKey(resolvePetNameForSide(n, 'enemy')) === newNameKey
          && !samePetIdentity(String(n), oldName)
          && isProtocolPetDead('enemy', n) !== true,
      );
    if (conflict && !catalogSpeciesNames.has(nameKey(oldName))) {
      diagLog(
        'proto-truth',
        `别名登记拒收（新名「${newName}」是本局另一只在场宠的名字 ⇒ 疑识别错位而非改名）：${oldName} → ${newName}`,
      );
      return;
    }
  }
  const oldIsSpecies = catalogSpeciesNames.has(nameKey(oldName));
  const newIsSpecies = catalogSpeciesNames.has(nameKey(newName));
  if (oldIsSpecies) {
    diagLog('proto-truth', `别名登记跳过（旧名「${oldName}」为图鉴物种名 ⇒ 属识别更正而非改名）：→ ${newName}`);
    return;
  }
  if (!newIsSpecies) {
    diagLog('proto-truth', `别名登记跳过（新名「${newName}」非图鉴名）：${oldName} → ${newName}`);
    return;
  }
  petNameAliases.set(oldName, newName);
  persistPetNameAliases();
  diagLog('proto-truth', `别名登记（昵称→物种名，跨局生效）：${oldName} → ${newName}`);
}

/** ADR-105：改名传播——名字源全图改写（下轮 poll 重建 truth 自动生效 + 当前态立即可见）。
 *  ADR-132 P0-①：新增 `opts.skipStarterSources`——首发修正链（noteStarterCorrection）用：
 *  该链的槽级覆盖（starterNameOverrides）本已精确到槽，全局改写 starter 名字源会误伤
 *  「同昵称多槽」（两队同名昵称）的另一槽；昵称→物种名的归一由**别名表**（resolvePetName
 *  名字入口）承担，starter 侧不需要物理改写。 */
function renamePetEverywhere(
  oldName: string,
  newName: string,
  opts?: { skipStarterSources?: boolean; side?: 'my' | 'enemy' },
): void {
  const restrict = opts?.side;
  const sideMatches = (s: 'my' | 'enemy' | 'unknown'): boolean => !restrict || s === restrict;
  // 2026-10-18：带侧改名（进化/修正）——簇名、账本、名单、HP/能量/效果、出战账本
  // **只改本侧**；镜像局双方同名宠（如白金独角兽）不再互相改名/串血。
  const clusterMatches = (c: number): boolean => !restrict || sideOfClusterTruth(c) === restrict;
  for (const [c, n] of clusterToName) {
    if (n === oldName && clusterMatches(c)) clusterToName.set(c, newName);
  }
  for (const s of ['my', 'enemy', 'unknown'] as const) {
    if (!sideMatches(s)) continue;
    const hpv = hpByNameAll.get(sideNameKey(s, oldName));
    if (hpv) {
      hpByNameAll.delete(sideNameKey(s, oldName));
      hpByNameAll.set(sideNameKey(s, newName), hpv);
    }
    const fx0 = nameToFormAll.get(sideNameKey(s, oldName));
    if (fx0 !== undefined) {
      nameToFormAll.delete(sideNameKey(s, oldName));
      nameToFormAll.set(sideNameKey(s, newName), fx0);
    }
    // 2026-12-23：协议宣告特性随改名迁移（同 hp/形态索引口径）。
    const dt0 = declaredTraitByPet.get(sideNameKey(s, oldName));
    if (dt0 !== undefined) {
      declaredTraitByPet.delete(sideNameKey(s, oldName));
      declaredTraitByPet.set(sideNameKey(s, newName), dt0);
    }
    const fx = activeEffectsByPet.get(sideNameKey(s, oldName));
    if (fx) {
      activeEffectsByPet.delete(sideNameKey(s, oldName));
      activeEffectsByPet.set(sideNameKey(s, newName), fx);
    }
    const st = statBuffStacks.get(sideNameKey(s, oldName));
    if (st) {
      statBuffStacks.delete(sideNameKey(s, oldName));
      statBuffStacks.set(sideNameKey(s, newName), st);
    }
    const dk = sideNameKey(s, oldName);
    // ★ 2026-12-01（实机 12:18:30 恶魔狼阵亡后进化成恶魔狼王）：死亡是**终态**，改名
    // 保留旧键并补登新名。旧实现 delete+add 把死亡键迁到新名，而引擎/显示名还停在旧名
    // 的那一拍 `deadOrEmpty(旧名)` 判活 ⇒ 面板把尸体继续当出战、薄预估同拍恢复。
    if (protocolDeaths.has(dk)) protocolDeaths.add(sideNameKey(s, newName));
    const kc = killerClusterByVictim.get(dk);
    if (kc !== undefined) {
      killerClusterByVictim.delete(dk);
      killerClusterByVictim.set(sideNameKey(s, newName), kc);
    }
  }
  for (const s of ['my', 'enemy'] as const) {
    if (!sideMatches(s)) continue;
    const en = energyBySide.get(sideNameKey(s, oldName));
    if (en !== undefined) {
      energyBySide.delete(sideNameKey(s, oldName));
      energyBySide.set(sideNameKey(s, newName), en);
    }
  }
  if (!opts?.skipStarterSources) {
    const sides: Array<'my' | 'enemy'> = restrict ? [restrict] : ['my', 'enemy'];
    for (const s of sides) {
      const arr = starterNames[s];
      for (let i = 0; i < arr.length; i += 1) if (arr[i] === oldName) arr[i] = newName;
      const ov = starterNameOverrides[s];
      for (let i = 0; i < ov.length; i += 1) if (ov[i] === oldName) ov[i] = newName;
    }
  }
  const castSides: Array<'my' | 'enemy'> = restrict ? [restrict] : ['my', 'enemy'];
  for (const k of castSides) {
    if (lastCastPetBySide[k] === oldName) lastCastPetBySide[k] = newName;
    if (activePetOverride[k] === oldName) renameActivePetOverride(k, newName);
  }
  // 名单行按**本侧 playerId** 限定（restrict 且 pid 未知 ⇒ 不改，避免全局误伤）。
  const sidePid = restrict
    ? restrict === 'my'
      ? truth.my?.playerId
      : truth.enemy?.playerId
    : null;
  for (const [pid, rows] of playerRoster) {
    if (restrict && pid !== sidePid) continue;
    for (const r of rows) if (r.name === oldName) r.name = newName;
  }
  // 2026-11-10：行动行文本也要跟着改（此前只改簇名/HP/效果，回合动态历史行仍留旧名）。
  rewriteActionNames(oldName, newName, restrict ?? 'unknown');
  rebuildStatStagesTruth();
  // 2026-10-15 实机批 #2：改名即时生效——立即注入引擎（引擎会话宠物名同步改），
  // 显示层全链同帧翻转（旧实现等下一轮注入 ≤3s，用户实测「先显示旧名过一会才变」）。
  flushEngineTruthInjection();
}

/** 把已上屏的行动行里的旧精灵名改成新名（按侧限制，避免镜像同名误改）。 */
function rewriteActionNames(
  oldName: string,
  newName: string,
  side: 'my' | 'enemy' | 'unknown',
): void {
  if (!oldName || !newName || oldName === newName) return;
  const prefixes =
    side === 'my' ? ['我方', '观战目标方'] : side === 'enemy' ? ['敌方', '对手方'] : [];
  const rewrite = (line: ProtocolActionLine): void => {
    const textHasPrefix = prefixes.length === 0 || prefixes.some((p) => line.text.startsWith(p));
    if (line.pet === oldName && (side === 'unknown' || line.side === side || textHasPrefix)) {
      line.pet = newName;
      line.text = line.text.split(oldName).join(newName);
      return;
    }
    if (textHasPrefix && line.text.includes(oldName)) {
      line.text = line.text.split(oldName).join(newName);
    }
  };
  (truth.roundActions ?? []).forEach(rewrite);
  for (const r of roundHistory) r.actions.forEach(rewrite);
}

/**
 * 进化推断自动补行（ADR-114 A3；2026-10-15 用户口径「触发了另一形态的特性 ⇒ 该回合
 * 已使用进化之力，应自动补进回合动态，不用我手动补；手动改特性名后也应能推断」）。
 *
 * 判据：特性名归属**同族另一形态**（traitToForms + petFamilyByName，图鉴静态联立）。
 * 动作：①显示名切换（renamePetEverywhere——纯本局展示，**不入别名表**：进化是形态变化
 * 不是改名，下一局回归本形态）②账本自动补行「X 使用了【进化之力】，进化为 Y」。
 * 不满足判据（特性属当前形态/非同族/映射缺席）⇒ 不动不猜（L1-019）。
 */
function inferEvolutionFromTrait(
  pet: string,
  traitName: string,
  side: 'my' | 'enemy' | 'unknown',
  round: number,
  /** F-85 晚批 #3：'pending' = 触发行刚推入**未收束桶**（实时链，插在触发行之前——「目空 →
   *  进化 → 夺目」叙事序）；'frozen' = 修正链重探（目标行已在已冻结回合，插该回合行尾）。 */
  target: 'pending' | 'frozen' = 'frozen',
): void {
  const cleanPet = (pet ?? '').trim();
  const cleanTrait = (traitName ?? '').trim();
  if (!cleanPet || !cleanTrait) return;
  const dedupeKey = `${cleanPet}>${cleanTrait}`;
  if (evolutionInferred.has(dedupeKey)) return;
  // 2026-11-02 用户口径：**进化之力一局只能一次**——该宠已在本局进化过（display 已切换）
  // ⇒ 不再重复推断（防止重放/修正链再次触发补行）。
  if (evolvedDisplayNames.has(`${side === 'unknown' ? 'my' : side}|${cleanPet}`)) {
    diagLog(
      'proto-truth',
      `[进化推断跳过] ${cleanPet} 本局已进化过（进化之力一局一次）：触发【${cleanTrait}】不补行`,
    );
    return;
  }
  const cands = traitToForms.get(nameKey(cleanTrait));
  if (!cands || cands.length === 0) return;
  const fam = petFamilyByName.get(nameKey(cleanPet));
  // 2026-11-02 实机（雪影冰灵=首领化形态，触发了「抓到你了」仍被补行「使用了进化之力」）：
  // **进化之力一局一次、且首领形态是进化终点**。两个闸：
  // ①当前宠名对应形态已是首领（isLord）⇒ 该特性本就是它自己的/同族的，不可能再进化；
  // ②候选目标全是首领形态 ⇒ 无可进化目标。
  const selfForms = cands.filter((c) => nameKey(c.petName) === nameKey(cleanPet));
  if (selfForms.some((c) => c.isLord)) {
    diagLog(
      'proto-truth',
      `[进化推断跳过] ${cleanPet} 已是首领化形态（进化终点，进化之力一局一次且无法再进化）：触发【${cleanTrait}】不补行`,
    );
    return;
  }
  const hit = cands.find((c) => nameKey(c.petName) !== nameKey(cleanPet) && c.family === fam);
  if (!hit) return;
  if (hit.isLord === true) {
    // 目标是首领形态：仍允许补行（首领化正是用进化之力触发的），但一局一次由 dedupe 保证。
    diagLog('proto-truth', `[进化推断] 目标 ${hit.petName} 为首领形态（首领化路径）`);
  }
  evolutionInferred.add(dedupeKey);
  const s: 'my' | 'enemy' = side === 'unknown' ? 'my' : side;
  if (hit.isLord === true) {
    // ADR-485：协议观测首领化挂起一项修复自验（等 truth 注入后的引擎快照回读
    // is_leader_transformed / 面板；未确认不判 pass）。
    queueFixPending(
      'leader_form_panel',
      `${s}:${cleanPet}->${hit.petName}:${cleanTrait}`,
      `${s}「${cleanPet}」特性【${cleanTrait}】→首领形态「${hit.petName}」，待引擎快照回读`,
      round,
      { side: s, fromName: cleanPet, toName: hit.petName, traitName: cleanTrait },
    );
  }
  diagLog(
    'proto-truth',
    `[进化推断] ${cleanPet} 触发特性【${cleanTrait}】⇒ 同族形态「${hit.petName}」特性 ⇒ 判定本回合使用进化之力（ADR-114 A3 自动补行）`,
  );
  // 身份不动、显示覆盖（用户猜测加固）：①入口级覆盖（后续帧/重进组报原名也不回翻）
  // ②既有缓存即时改名（当前态立刻可见）③引擎注入即改（flush 内含）。
  // 2026-10-18：**带侧**——镜像局双方同名宠时，敌方进化不得改到我方（实机独角兽串血根因）。
  evolvedDisplayNames.set(`${s}|${cleanPet}`, hit.petName);
  renamePetEverywhere(cleanPet, hit.petName, { side: s });
  // ADR-452 S2-c：不再原地回写 `truth[side]` 的 rosterNames/activeName。进化后的显示名
  // 由 `evolvedDisplayNames` 在名字入口归一（resolvePetNameForSide），名单实体由 Rust
  // 快照持有；本处只更新 creature 出战观察与 override。
  {
    const ca = creatureActive[s];
    if (ca && nameKey(resolvePetNameForSide(ca.name, s)) === nameKey(cleanPet)) {
      creatureActive[s] = { ...ca, name: hit.petName };
    }
    if (!activePetOverride[s] || nameKey(resolvePetNameForSide(activePetOverride[s]!, s)) === nameKey(cleanPet)) {
      setActivePetOverride(s, hit.petName);
    }
    notify();
  }
  // F-85 晚批 #3（2026-10-16 实机 R18/R19 错位铁证）：旧实现 kind:'magic' + insertRoundAction
  // （已冻结回合行尾）⇒ 补行回合错一位（`truth.roundNo` = 最后已收束回合）且位置在触发行之后。
  // 新实现：kind='trait' 入 trait 桶（桶拼序 magic→switch→trait→skill→faint 下才能落在
  // 「目空」「夺目」两条特性行之间）+ 实时链插**触发行之前**（pending 桶，随本回合收束冻结）。
  const evoLine: ProtocolActionLine = {
    side: s,
    kind: 'trait',
    text: `${sidePrefix(s)}${cleanPet} 使用了【进化之力】，进化为 ${hit.petName}`,
    pet: hit.petName,
    t: Date.now(),
  };
  if (target === 'pending') {
    const bucket = roundBuckets.trait;
    let at = -1;
    for (let i = bucket.length - 1; i >= 0; i -= 1) {
      if (bucket[i].side === s && bucket[i].text.includes(cleanTrait)) {
        at = i;
        break;
      }
    }
    if (at >= 0) bucket.splice(at, 0, evoLine);
    else bucket.push(evoLine);
    diagLog('proto-truth', `[进化推断·补行] 当前回合未收束桶（置于「${cleanTrait}」行之前）：「${evoLine.text}」`);
  } else if (insertRoundAction(round, evoLine)) {
    diagLog('proto-truth', `[进化推断·补行] R${round}：「${evoLine.text}」`);
  }
}

/** ADR-105：记录名字修正（显示名→规范名）并传播 + 持久（跨局存活）。 */
export function setPetNameAlias(from: string, to: string): void {
  const f = from.trim();
  const t = to.trim();
  if (!f || !t || f === t) return;
  // 2026-12-14（实机：敌方翠顶夫人被显示成罗隐）：与 `maybeRegisterPetNameAlias` 同口径——
  // 别名表语义 = 昵称→物种名；**旧名是图鉴物种名 ⇒ 属「识别更正」（改错标签）而非改名**，
  // 禁止写入跨局别名表（2026-11-13 一次 `sendCorrect` 把「翠顶夫人→罗隐」持久化，此后
  // 所有真·翠顶夫人局都被归一成罗隐）。本次修正的改行由调用方直接改行文，不受影响。
  if (catalogSpeciesNames.has(nameKey(f))) {
    diagLog(
      'proto-truth',
      `[名字·别名跳过] 「${f}」是图鉴物种名 ⇒ 属识别更正而非改名，不登记别名（目标「${t}」不改名字源）`,
    );
    return;
  }
  petNameAliases.set(f, t);
  persistPetNameAliases();
  renamePetEverywhere(f, t);
  diagLog('proto-truth', `[名字·别名] 「${f}」→「${t}」（已持久化 + 全图传播——同名后续自动归一）`);
}

/** ADR-105：能量读面（petCard 协议叠加用；精灵名→et=1 能量终值）。
 *  @deprecated 2026-10-18：镜像局同名会互相覆盖——新消费方用 `getProtocolEnergyBySide`。 */
export function getProtocolEnergyByName(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, en] of energyBySide) {
    const name = key.slice(key.indexOf('|') + 1);
    out[name] = en;
  }
  return out;
}

/** ADR-105（2026-10-18 镜像局隔离）：侧限定能量读面——`{my:{名→能量}, enemy:{…}}`。 */
export function getProtocolEnergyBySide(): { my: Record<string, number>; enemy: Record<string, number> } {
  const my: Record<string, number> = {};
  const enemy: Record<string, number> = {};
  for (const [key, en] of energyBySide) {
    const sep = key.indexOf('|');
    const side = key.slice(0, sep);
    const name = key.slice(sep + 1);
    if (side === 'my') my[name] = en;
    else if (side === 'enemy') enemy[name] = en;
  }
  return { my, enemy };
}

/**
 * 血量真值回写（协议刷新与 ADR-104 人工修正共用）：写 `hpByNameAll` + 直接写**归属侧**
 * DTO（build 本轮已跑过，直接写免重建——回合制秒级节奏不等下一拍；名字不在归属侧
 * 名单 ⇒ 只落 hpByNameAll 等下轮 build）。hpMax 取既有值抬升（快照缺席时兜底）。
 *
 * 2026-10-14 实机批修（item5/8/11 根因）：旧实现把值写进**两侧** DTO（`for (const
 * sideTruth of [truth.my, truth.enemy])`）——镜像局同名宠物（双方加油蟹）互相污染，
 * 敌亡写穿我侧 ⇒ 双亡误判。现按归属侧单写 + 侧别限定键。
 *
 * ADR-112 批 · hpMax 锚定（用户「伤害+掉血定血量」方案的协议链形态）：`hpFloor` =
 * 击前血量（hpAfter + damage + overflow）——受击瞬间的血量是 hpMax 的**紧下界**，
 * 敌首击满血时**恰等于上限**（击前=满血）。旧写法只抬 hpAfter ⇒ 敌半血入场/首击后
 * hpMax 低估（0x132c 名单帧常到局末才发，局中全靠此兜底）。
 */
function writeProtocolHp(side: 'my' | 'enemy' | 'unknown', name: string, hpAfter: number, hpFloor?: number): void {
  const key = sideNameKey(side, name);
  const prev = hpByNameAll.get(key);
  const hpMax = Math.max(prev?.hpMax ?? 0, hpAfter, hpFloor ?? 0);
  hpByNameAll.set(key, { hp: hpAfter, hpMax });
  // ADR-452 S2-c：不再回写 `truth.*.hpByName`（显示统一读 Rust 快照 HP；
  // 0x1324 的 hp_after 已由宿主 pipeline 喂 reducer）。
}

/**
 * 同步块消费（rows 循环内、行去重之后调用）。返回是否刷新了血量（⇒ 调用方置 changed）。
 *
 * ① 血量：`hpAfter` 写 `hpByNameAll` + 直接写 `truth.*.hpByName`（build 在本轮已跑过，
 *   直接写 DTO 免重建——回合制秒级节奏不等下一拍）；hpMax 取既有值抬升（快照缺席时兜底）。
 * ② 伤害行：kind='skill'、**countsAsAction=false**（行动计数已由 et=1 施放行承担，
 *   防回合状态机动作数翻倍）。
 * ③ 观测环：damage>0 且图鉴已知 + 非特性段 + 有威力（T6：特性固定伤害族不走技能公式）。
 */
/**
 * ADR-454 后续（2026-12-04 用户「中毒/灼烧伤害怎么展示」）：状态 tick 家族 →
 * 伤害行来源标签。协议帧内顺序 = `et=3`（tick，带 buffbase 家族 id）先于
 * `et=4`（伤害行，skillId=200700，家族子型已被 /100 截断）⇒ 用前一条 tick 补来源。
 */
let pendingStatusDamage: { name: string; target: number } | null = null;

/**
 * 2026-12-25：采集时刻敌方能力等级快照（statStages 净层数 → Rust enemy_stages key）。
 * 名字匹配走 samePetIdentity / nameKey（与状态栏重建同口径）。
 * ADR-588 §3：导出供 assistantBattleMirror 先手观测随行带 speed 层（同源单点）。
 */
export function statStageSnapshotByPet(
  side: 'my' | 'enemy',
  petName: string,
): Record<string, number> | undefined {
  if (!petName) return undefined;
  const rows = truth.statStages[side].filter(
    (r) =>
      !!r.pet &&
      (r.pet === petName ||
        samePetIdentity(r.pet, petName) ||
        nameKey(r.pet) === nameKey(petName)),
  );
  const out: Record<string, number> = {};
  for (const r of rows) {
    const key =
      r.stat === '物攻' ? 'attack'
      : r.stat === '魔攻' ? 'magic_attack'
      : r.stat === '物防' ? 'defense'
      : r.stat === '魔防' ? 'magic_defense'
      : r.stat === '速度' ? 'speed'
      : '';
    if (key && Number.isFinite(r.value)) out[key] = (out[key] ?? 0) + r.value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function applyPerformSync(e: PerformEventRow): boolean {
  if (e.et !== 4) {
    // et=1 施放能量块（ADR-105：f26 终值入 energyByName——petCard 协议叠加）；
    // et=6 回能块（聚能等：实机 0x1324 `{et:6, sync:[{energyDelta:5, energyAfter:7, target:403}]}`，
    //   不带 skillId/actorSlot，只有 target——旧实现只认 et=1 ⇒ 聚能 +5 永不入账，
    //   回合末 fresh 全量回灌又用陈旧协议能量覆盖引擎已算对的值，形成「能量只看得到 2」）。
    // 其余 et 同步块语义未对表——留痕不采信。
    if (e.et === 1 || e.et === 6) {
      const en = (e.sync ?? []).find((s) => s.energyDelta != null || s.energyAfter != null);
      if (en) {
        diagLog('proto-truth', `[能量] et=${e.et} 真值 skill=${e.skillId ?? '-'}：${en.energyDelta ?? '-'} → ${en.energyAfter ?? '-'}`);
        if (typeof en.energyAfter === 'number') {
          // 能量归属 = 施放者（et=1 块 target=施放簇，缺席回落 actorSlot——槽位即簇号）。
          const cluster = typeof en.target === 'number' && en.target > 0
            ? en.target
            : typeof e.actorSlot === 'number' ? e.actorSlot : 0;
          const name = cluster > 0 ? clusterToName.get(cluster) ?? '' : '';
          // 2026-10-18：侧别由簇段解码（镜像局同名隔离）；段不可解时按**名字唯一侧**
          // 兜底（名字是强键；两侧同名仍不写，不猜）。
          const enSide = resolveSideForName(
            cluster > 0 ? sideOfClusterTruth(cluster) : 'unknown',
            name,
          );
          if (name && enSide !== 'unknown') {
            energyBySide.set(sideNameKey(enSide, name), en.energyAfter);
            markHpEnergyTruthChanged(); // ADR-498 D2 v2：本回合 energy 真值更新（fresh）
            // ADR-359：记录该观测落在哪一回合（逐回合语料必须区分「本回合值」与「旧值」）。
            energyAtRound.set(sideNameKey(enSide, name), truth.roundNo);
            diagLog(
              'proto-truth',
              `[能量] 写入 ${enSide === 'my' ? '我' : '敌'}「${name}」= ${en.energyAfter}（skill=${e.skillId ?? '-'}）`,
            );
            return true;
          }
        }
      }
    }
    return false;
  }
  let hpUpdated = false;
  const actorSlot = typeof e.actorSlot === 'number' ? e.actorSlot : null;
  const eventTarget = typeof e.targetClusterId === 'number' ? e.targetClusterId : 0;
  // F-102（2026-10-16 实机二批定因）：同步块**列式下发**——伤害行（f11/f12）与 hp_after 行
  // （f3）实测分属**两条 block**（本局 20 条伤害行 0 条带「剩 N」= hpAfter 恒在兄弟行），
  // 且 hp_after 行常不带 f1 ⇒ 旧逐行 `s.target ?? eventTarget` 归属必落空
  // ⇒ **逐伤血量刷新整局 0 次写入**（petCard 血量只剩开局快照/仿真值 = 用户「血量不变化」）。
  // 修 = **事件级行合并**：目标簇取事件内首个正值（f1 实测每块常带；缺失落事件级）；
  // 伤害行的「剩 N」用兄弟行 hpAfter 补齐（多段命中各块自带 hpAfter，互不干扰）。
  const syncRows = e.sync ?? [];
  const eventResolvedTarget = (() => {
    for (const s of syncRows) {
      if (typeof s.target === 'number' && s.target > 0) return s.target;
    }
    return eventTarget;
  })();
  const eventHpAfter = (() => {
    for (const s of syncRows) {
      if (typeof s.hpAfter === 'number' && s.hpAfter >= 0 && s.hpAfter <= 99_999) return s.hpAfter;
    }
    return undefined;
  })();
  // 2026-10-20（F-169 实机「满血变成剩余血量」根因）：0x1324 同步块把伤害行与
  // hp_after 行拆成两条 block（伤害行 `hpAfter=null`，hp 行 `damage=null`，但 hp 行带
  // `hpChange=-N`）。旧实现逐行算 `hpFloor`：hp 行没有 damage ⇒ 只按 hpAfter 抬上限
  // ⇒ 乌拉塔首击 493→337 后 hpMax 被写成 337，卡面显示 337/337「满血」，第二击又变
  // 181/337。修：
  // ① 优先用本行 `hpChange`（击前血量 = hpAfter − hpChange，最贴近该行且不依赖兄弟行）；
  // ② 本行无 hpChange 时用「事件级唯一伤害+溢出」补齐（同事件多条不同伤害 = 多段命中，
  //    无法唯一配对 ⇒ 不猜，保留既有上限）；
  // ③ hpMax 仍只抬不降（writeProtocolHp 内 max）。
  const distinctEventDamage = new Set(
    syncRows
      .filter((s) => typeof s.damage === 'number' && s.damage > 0)
      .map((s) => s.damage as number),
  );
  const eventDamage = distinctEventDamage.size === 1 ? [...distinctEventDamage][0] : undefined;
  const distinctEventOverflow = new Set(
    syncRows
      .filter((s) => typeof s.overflow === 'number')
      .map((s) => s.overflow as number),
  );
  const eventOverflow = distinctEventOverflow.size === 1 ? [...distinctEventOverflow][0] : undefined;
  for (const s of syncRows) {
    const target =
      typeof s.target === 'number' && s.target > 0
        ? s.target
        : eventResolvedTarget > 0
          ? eventResolvedTarget
          : 0;
    const sig = `${e.ordinal}:${e.skillId ?? 's'}:${s.damage ?? '-'}:${s.hpAfter ?? '-'}`;
    if (seenSyncKeys.has(sig)) continue;
    seenSyncKeys.add(sig);
    const name = target > 0 ? clusterToName.get(target) ?? '' : '';
    // ① 血量真值刷新（仅 et=4 已对表；范围闸 0..99999）。侧别由目标簇段解码（镜像局
    // 同名隔离，2026-10-14；段基不可解 = unknown 桶，不猜侧别）。
    if (typeof s.hpAfter === 'number' && s.hpAfter >= 0 && s.hpAfter <= 99_999 && name) {
      const hpSide = resolveSideForName(target > 0 ? sideOfClusterTruth(target) : 'unknown', name);
      const prev =
        hpSide === 'unknown'
          ? hpByNameAll.get(sideNameKey('unknown', name))
          : sideScopedGet(hpByNameAll, hpSide, name);
      if (prev && prev.hp > 0 && typeof s.damage === 'number' && typeof s.overflow === 'number') {
        // 一致性校验（ADR-102 §2 T3/T4）：prev − damage − overflow ≈ hpAfter。偏差只留痕、
        // 协议真值照采信（prev 可能过期：治疗/上一段晚到/快照初值）。重伤换算校验面。
        const expect = prev.hp - s.damage - s.overflow;
        if (Math.abs(expect - s.hpAfter) > 1) {
          diagLog(
            'proto-truth',
            `[伤害] 一致性偏差 ${name}：${prev.hp}−${s.damage}−${s.overflow}=${expect} ≠ hpAfter=${s.hpAfter}（照采信，prev 疑过期）`,
          );
        }
        // ADR-112 防线5 I4：伤害同步块内血量异常回升（治疗/换人不走 et=4 伤害块）⇒ 违规留痕。
        if (s.hpAfter > prev.hp) {
          diagLog('proto-truth', `[不变量] I4 伤害块内血量回升 ${name}：${prev.hp} → ${s.hpAfter}（治疗/换人不走本通道，疑串档/错归属）`);
        }
      }
      // ADR-112 批：击前血量锚定（hpAfter + damage + overflow = 受击前血量，hpMax 紧下界
      // ——首击满血时恰等于上限）。damage/overflow 缺席时按 hpAfter 锚（旧口径）。
      // 2026-10-20（F-169）：优先本行 hpChange（hp 行自带击前语义）；否则用事件级唯一
      // damage/overflow 补齐；多段/缺证据不猜（不把剩余血量写成上限）。
      const hpFloor = (() => {
        if (typeof s.hpChange === 'number' && s.hpChange < 0) {
          return Math.max(0, s.hpAfter - s.hpChange);
        }
        const damage = typeof s.damage === 'number' ? s.damage : eventDamage;
        if (typeof damage !== 'number') return undefined;
        const overflow = typeof s.overflow === 'number' ? s.overflow : eventOverflow ?? 0;
        return Math.max(0, s.hpAfter + damage + overflow);
      })();
      writeProtocolHp(hpSide, name, s.hpAfter, hpFloor);
      markHpEnergyTruthChanged(); // ADR-498 D2 v2：本回合 hp 真值更新（fresh）
      hpUpdated = true;
    }
    // ② 伤害行上屏 + ③ 观测环。
    if (typeof s.damage === 'number' && s.damage > 0) {
      const meta = e.skillId != null ? skillById.get(e.skillId) : undefined;
      const rawName = meta?.name ?? '';
      // 受击侧 = 目标簇的段侧（2026-10-13 基感知）；旧「target<400='my'」写死兜底
      // 同款段基 bug（敌先手局翻侧）已删——无段证据 = unknown 裸行文（L1-019 不猜）。
      const side: 'my' | 'enemy' | 'unknown' = resolveSideForName(sideOfCluster(target), name);
      const ovText = typeof s.overflow === 'number' && s.overflow < 0 ? ` 溢出${-s.overflow}` : '';
      // F-102：列式同步块——伤害行自带 hpAfter 缺失时用**兄弟行**补齐「剩 N」（多段命中
      // 每块自带 hpAfter ⇒ 原值优先，不受影响）。
      const hpAfterShown = typeof s.hpAfter === 'number' ? s.hpAfter : eventHpAfter;
      const hpText = typeof hpAfterShown === 'number' ? `（剩 ${hpAfterShown}${ovText}）` : '';
      // 2026-11-10（用户口径）：未揭示槽**禁止把原始簇号上屏**——按段侧退化为
      // 「敌方2（未揭示）/我方3（未揭示）」，簇号只留在日志/诊断面。
      // ADR-453 D2：未揭示标签也按本局段基解（旧实现固定 401..406=敌/1..9=我，
      // 后手局会把未揭示目标标反）。base 由 `decodeClusterSlot` 单点取。
      const unknownDec = target > 0 ? decodeClusterSlot(target) : null;
      const targetLabel = name
        ? `${sidePrefix(side)}${name}`
        : unknownDec
          ? `${sidePrefix(unknownDec.side)}${unknownDec.slot + 1}（未揭示）`
          : '未知目标';
      // ADR-454 后续：状态伤害来源标签（中毒/灼烧/冻结）；家族未对上时用通用「状态伤害」，
      // 不把无来源的 200700 伤害行当普通技能伤害（用户 2026-12-04 报障）。
      const statusName =
        pendingStatusDamage
        && (pendingStatusDamage.target === target || pendingStatusDamage.target === 0)
          ? pendingStatusDamage.name
          : e.skillId === 200700
            ? '状态伤害'
            : '';
      const statusText = statusName ? `（${statusName}）` : '';
      const text = `${targetLabel} 受到 ${s.damage} 伤害${statusText}${hpText}`;
      // ADR-112 防线5 I2：受击目标已阵亡且非追打尸体段（overflow<0 合法）⇒ 违规留痕。
      const suspect =
        name && isDeadPet(name) && !(typeof s.overflow === 'number' && s.overflow < 0)
          ? `I2 阵亡后受伤（${name} 已在死亡登记，本段 overflow≥0）`
          : undefined;
      if (suspect) invariantDeadDamaged += 1;
      pushAction(`dmg:${sig}`, 'skill', side, text, false, {
        skillId: e.skillId ?? null,
        pet: name,
        damageLine: true,
        damage: s.damage,
        hpAfter: typeof s.hpAfter === 'number' ? s.hpAfter : null,
        // ADR-456：状态来源结构化（渲染器直接出 chip；无来源不写键）。
        statusKind: statusName || undefined,
        // ADR-351 B6：溢出量结构化留存（协议原值取反；无/非击杀段不带键）。
        overflow: typeof s.overflow === 'number' && s.overflow < 0 ? -s.overflow : undefined,
        suspect,
      });
      if (suspect) diagLog('proto-truth', `[不变量] ${suspect}｜rowKey=dmg:${sig}`);
      // 2026-10-19（用户口径）：回合末毒伤 → 毒层反推。只处理**非攻击伤害行**
      //（无 skillId / skillId 非攻击技）——普通攻击伤害有明确技能，不参与。
      // 公式探针走引擎（maxHp/克制/偏振/额外 tick 全同式），反推单行层数；同回合
      // 印记 + 状态两条 tick 累加。仅展示用，不写引擎状态（L1-019 边界）。
      if (name && side !== 'unknown') {
        const attackMeta = e.skillId != null ? skillById.get(e.skillId) : undefined;
        const likelyStatusTick = e.skillId == null || !attackMeta || (attackMeta.power ?? 0) <= 0;
        const activeName = side === 'my' ? truth.my?.activeName : truth.enemy?.activeName;
        const targetsActive = !activeName || nameKey(activeName) === nameKey(name);
        // 2026-10-20（F-144）：无中毒证据不推毒层（见 POISON_INFER_IDS 注释）。
        const poisonEv = name ? activeEffectsByPet.get(sideNameKey(side, name)) : undefined;
        const hasPoisonEvidence =
          !!poisonEv
          && [...poisonEv.entries()].some(([id, st]) => st > 0 && POISON_INFER_IDS.has(id));
        if (likelyStatusTick && targetsActive && hasPoisonEvidence) {
          const probed = poisonProbeFn ? poisonProbeFn(side, s.damage) : null;
          if (probed) {
            try {
              const p = JSON.parse(probed) as {
                perLayerDamage?: number;
                totalTicks?: number;
                inferredLayers?: number;
              };
              const layers = Math.max(0, Math.round(p.inferredLayers ?? 0));
              const per = Math.max(0, Math.round(p.perLayerDamage ?? 0));
              const ticks = Math.max(1, Math.round(p.totalTicks ?? 1));
              const expected = per * ticks * layers;
              const tol = Math.max(2, per * ticks * 0.15);
              if (layers > 0 && Math.abs(s.damage - expected) <= tol) {
                const key = sideNameKey(side, name);
                if (inferredPoisonRound !== truth.roundNo) {
                  inferredPoisonRound = truth.roundNo;
                  inferredPoisonByPet.clear();
                }
                inferredPoisonByPet.set(key, (inferredPoisonByPet.get(key) ?? 0) + layers);
                rebuildStatStagesTruth();
                diagLog(
                  'proto-truth',
                  `[毒层推断] ${side === 'my' ? '我' : '敌'}${name} 毒伤 ${s.damage} → ${layers} 层（单层 ${per}×tick ${ticks}；毒印记+中毒合计）`,
                );
                // 2026-12-25：敌方中毒 tick → DoT 观测（层数=推断总层数；HP 特性反解）。
                if (side === 'enemy' && layers > 0 && s.damage > 0) {
                  const dec = target > 0 ? decodeClusterSlot(target) : null;
                  if (dec && dec.side === 'enemy') {
                    if (protocolDotQueue.length >= PROTOCOL_DOT_QUEUE_MAX) protocolDotQueue.shift();
                    protocolDotQueue.push({
                      atMs: Date.now(),
                      rowKey: `dot:${sig}`,
                      enemySlot: dec.slot,
                      kind: 'poison',
                      stacks: layers,
                      observedDamage: s.damage,
                    });
                  }
                }
              }
            } catch {
              /* 探针载荷异常不阻断 */
            }
          }
          // 2026-12-25：灼烧 tick（敌方）→ DoT 观测；层数取协议效果账 20070020。
          if (
            side === 'enemy' && name && likelyStatusTick && statusName === '灼烧' && s.damage > 0
          ) {
            const burnStacks =
              activeEffectsByPet.get(sideNameKey('enemy', name))?.get(20070020) ?? 0;
            const dec = target > 0 ? decodeClusterSlot(target) : null;
            if (burnStacks > 0 && dec && dec.side === 'enemy') {
              if (protocolDotQueue.length >= PROTOCOL_DOT_QUEUE_MAX) protocolDotQueue.shift();
              protocolDotQueue.push({
                atMs: Date.now(),
                rowKey: `dot:${sig}`,
                enemySlot: dec.slot,
                kind: 'burn',
                stacks: burnStacks,
                observedDamage: s.damage,
              });
            }
          }
        }
      }
      if (
        e.skillId != null && !isTraitId(e.skillId) &&
        rawName !== '' && rawName !== '？？？' && (meta?.power ?? 0) > 0
      ) {
        // ADR-112 防线1：归属随观测**采集时刻冻结**（簇映射最新鲜）——敌方槽位/方向
        // 此处定死入本体，消费端只读；禁消费时 current_idx 现算（换人时序错归根因）。
        // 方向判定（P0 簇证据，无启发式）：敌簇施放 → attacker（约束敌进攻维）；
        // 我簇施放 → defender（约束敌防御维）；施放簇不可解时按**受击簇侧**定（敌被击
        // ⇒ defender / 我被击 ⇒ attacker）；两侧都不可解 ⇒ 丢弃留痕（不猜，防线3）。
        const actorDec = actorSlot != null && actorSlot > 0 ? decodeClusterSlot(actorSlot) : null;
        const targetDec = target > 0 ? decodeClusterSlot(target) : null;
        let direction: 'attacker' | 'defender' | null = null;
        if (actorDec) {
          direction = actorDec.side === 'enemy' ? 'attacker' : 'defender';
        } else if (targetDec) {
          direction = targetDec.side === 'enemy' ? 'defender' : 'attacker';
        }
        if (direction == null) {
          if (!protocolDamageDirUnknownLogged) {
            protocolDamageDirUnknownLogged = true;
            diagLog('proto-truth', `[伤害] 方向不可定（施放/受击簇均无段证据）丢弃留痕：skill=${e.skillId} actor=${actorSlot ?? '-'} target=${target || '-'}（后续同类只计数）`);
          }
        } else {
          const enemyCluster = direction === 'attacker' ? actorSlot : target;
          const enemyDec = enemyCluster != null && enemyCluster > 0 ? decodeClusterSlot(enemyCluster) : null;
          let enemySlot: number | null = null;
          let slotSource: 'cluster' | 'fallback' = 'cluster';
          if (enemyDec && enemyDec.side === 'enemy') {
            enemySlot = enemyDec.slot;
          } else {
            // 簇号缺席 ⇒ 采集时刻出战位回落（P3 补缺，随观测留痕可对表）。
            slotSource = 'fallback';
            const fb = lastCasterCluster.enemy;
            const fbDec = typeof fb === 'number' ? decodeClusterSlot(fb) : null;
            if (fbDec && fbDec.side === 'enemy') enemySlot = fbDec.slot;
          }
          if (protocolDamageQueue.length >= PROTOCOL_DAMAGE_QUEUE_MAX) protocolDamageQueue.shift();
          const overflowValue = typeof s.overflow === 'number' ? s.overflow : null;
          // ★ ADR-433 D3：击杀后的后续段（打尸体）= 带符号域 damage + overflow ≤ 0。
          // 只有**已死目标**的段满足（击杀瞬间剩余血 > 0 ⇒ 和为正）；damage 仍按协议
          // 语义（未截断真伤害）保留，不做截断校正。
          const comboFollowup = isComboFollowup(s.damage, overflowValue);
          // 2026-12-25：采集时刻冻结我方出战名 / 敌方能力等级 / 攻方威力增幅效果账。
          // 事后 drain 可能已换人/过回合/效果清除，现算会错配。
          const actorNameAtCast =
            actorSlot != null && actorSlot > 0 ? clusterToName.get(actorSlot) ?? '' : '';
          const myNameAtCast =
            (truth.my?.activeName ?? '') ||
            (direction === 'defender' ? actorNameAtCast : name) ||
            '';
          const enemyPetNameAtCast = direction === 'attacker' ? actorNameAtCast : name;
          const enemyStages = statStageSnapshotByPet('enemy', enemyPetNameAtCast);
          const attackerSide: 'my' | 'enemy' = direction === 'attacker' ? 'enemy' : 'my';
          const attackerName = direction === 'attacker' ? enemyPetNameAtCast : myNameAtCast;
          const attackerFx = attackerName
            ? activeEffectsByPet.get(sideNameKey(attackerSide, attackerName))
            : undefined;
          const attackerEffects = attackerFx
            ? [...attackerFx.entries()]
                .filter(([, st]) => st > 0)
                .map(([id, stacks]) => ({ id, stacks }))
            : undefined;
          protocolDamageQueue.push({
            atMs: Date.now(),
            actorSlot,
            targetCluster: target,
            skillId: e.skillId,
            skillName: rawName,
            damage: s.damage,
            overflow: overflowValue,
            hpAfter: typeof s.hpAfter === 'number' ? s.hpAfter : null,
            rowKey: `dmg:${sig}`,
            enemySlot,
            slotSource,
            direction,
            counterChannel: counterSkillIds.has(e.skillId) || isCounterVariantSkillName(rawName),
            // ADR-404 A5：受击精灵本回合被击前最后一次防御技（采集时刻冻结；受击方不可定 = null）。
            defenderDefenseSkill:
              side === 'unknown' || !name ? null : (lastDefenseCastByPet.get(sideNameKey(side, name)) ?? null),
            comboFollowup,
            ourPetName: myNameAtCast || null,
            // RM-TRUTH-003 D1：受击宠名随采集冻结（消费端敌攻我时按它定位防守方）。
            targetPetName: name || null,
            ...(enemyStages ? { enemyStages } : {}),
            ...(attackerEffects && attackerEffects.length > 0 ? { attackerEffects } : {}),
          });
        }
      } else if (!protocolDamageGateLogged) {
        protocolDamageGateLogged = true;
        diagLog(
          'proto-truth',
          `[伤害] 观测门禁拦下示例：skill=${e.skillId ?? '-'}（特性段/未收录/无威力——固定伤害族不入信念链，后续同类只计数）`,
        );
      }
    }
  }
  return hpUpdated;
}

// ═══ ADR-104：协议增益链 v1（et=2/3 效果事件 → 行动行 + 在场效果面板 + 自服务命名）═══
// 字段语义见 docs/adr/ADR-104 §2（et=2 f4 三态/簇空间/et=3 buffbase 家族变体）。
// 噪音定策（E4）：仅 et=2 ADD/CHANGE 出行动行；REMOVE 只更新在场状态不出行（局末清理
// 串刷屏）；et=3 只留诊断日志（tick 重复）；目标簇→名缺席 ⇒ 只留日志不上屏（不猜）。

/** effect_id → 效果名（人工修正沉淀；localStorage 持久化**跨局存活**=学到的知识）。 */
const effectNameOverrides = new Map<number, string>();
const EFFECT_NAME_OVERRIDES_KEY = 'loyshowdown_desktop_assistant.effectNameOverrides';
try {
  const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(EFFECT_NAME_OVERRIDES_KEY) : null;
  const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : null;
  if (parsed && typeof parsed === 'object') {
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.trim()) effectNameOverrides.set(Number(k), v.trim());
    }
  }
} catch {
  /* 存储不可用 = 本会话内存生效 */
}
function persistEffectNameOverrides(): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(
        EFFECT_NAME_OVERRIDES_KEY,
        JSON.stringify(Object.fromEntries(effectNameOverrides)),
      );
    }
  } catch {
    /* 存储不可用 = 本会话内存生效 */
  }
}

/** ADR-104：效果名修正（行动行/在场面板即时重建；跨局存活）。 */
export function setEffectNameOverride(effectId: number, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  effectNameOverrides.set(effectId, trimmed);
  persistEffectNameOverrides();
  diagLog('proto-truth', `[效果·命名] #${effectId} → 「${trimmed}」（已持久化，跨局生效）`);
}

/** 游戏配置 buff 表查名（客观配置事实；无 = null 不猜）。ADR-104 命名链 v2。 */
function tableEffectName(id: number): string | null {
  const name = EFFECT_NAMES.get(id)?.name;
  return typeof name === 'string' && name.trim() ? name : null;
}

/** 效果显示名（人工修正 > 游戏配置表 > 未收录占位；V61b 同型自服务通道）。 */
/** 2026-11-10：显示策略已抽到零依赖叶模块 `statusDisplayPolicy.ts`（可单测，防回归）。 */
/** 隐藏条目签名（值级去重：同内容不重复写日志）。 */
let hiddenStatusSig = '';

function effectDisplayName(id: number): string {
  return effectNameOverrides.get(id) ?? tableEffectName(id) ?? `效果#${id}`;
}

/** 在场效果状态：精灵名 → (effect_id → f16 层数现值)（ADD/CHANGE 挂载，REMOVE/阵亡/换人/新局卸下）。 */
const activeEffectsByPet = new Map<string, Map<number, number>>();

/**
 * ADR-198：**协议 buff 状态账**（Rust `protocol_buffs_json`）——buff / 减益 / 印记 / 特性的真值。
 *
 * 与 `activeEffectsByPet`（et=2 事件账）的分工：本账由 Rust 跨帧持久，带
 * **层数 / 剩余回合 / 分类（buff_type） / 隐藏位**，且以 `battle_inside_pet_info.buffs`
 * 全量快照为准（卸下 / 驱散 / 偷取后的真实状态）；事件账退为兜底。
 */
export interface ProtocolBuffEntry {
  buffId: number;
  name?: string;
  /** `stat_buff | debuff | buff | mark | special_stack | unknown`（协议 buff_type 映射）。 */
  category: string;
  stacks: number;
  leftRound?: number;
  hidden?: boolean;
}

/** 一只精灵的协议状态（簇 id 为键；侧别/名字在重建时经 roster 解析）。 */
export interface ProtocolBuffPet {
  petId: number;
  traitId?: number;
  traitName?: string;
  buffs: ProtocolBuffEntry[];
}

let protocolBuffPets: ProtocolBuffPet[] = [];
/** 上次采信的原始 JSON（值级去重：同内容不重建、不误报 changed）。 */
let protocolBuffsRaw = '';

/** ADR-429 批3：账本 weather 块 → 引擎真值载荷片段（`{weather:{key,expireRound}}`）。
 *  key 缺席/非字符串 = 本局未观测（返回空对象，不带键——不猜）。每次注入时从
 *  `protocolBuffsRaw` 现解析（账本已值级去重，parse 成本可忽略；避免再养一份缓存态）。 */
function protocolWeatherTruth(): { weather?: { key: string; expireRound?: number } } {
  try {
    const wx = protocolBuffsRaw
      ? (JSON.parse(protocolBuffsRaw) as { weather?: { key?: unknown; expireRound?: unknown } }).weather
      : null;
    if (wx && typeof wx.key === 'string' && wx.key) {
      return {
        weather: {
          key: wx.key,
          ...(typeof wx.expireRound === 'number' ? { expireRound: wx.expireRound } : {}),
        },
      };
    }
  } catch {
    /* 旧载荷无天气 = 不带键 */
  }
  return {};
}

/** ADR-452 D10/S4：协议天气键（账本 weather 块；未观测 = null，不猜）。 */
export function getProtocolWeatherKey(): string | null {
  return protocolWeatherTruth().weather?.key ?? null;
}

/** 只读快照（军师/诊断消费；勿改）。 */
export function getProtocolBuffPets(): ReadonlyArray<ProtocolBuffPet> {
  return protocolBuffPets;
}
/** 用户口径 2026-10-13：能力等级族 buff 现值（pet → buffId → f16 层数真值）——状态栏唯一数据源。
 *  显示「物攻10」= Σ(提升变体 stack) − Σ(降低变体 stack)；换人/阵亡清零（引擎规则一致）。 */
const statBuffStacks = new Map<string, Map<number, number>>();
/** ADR-105：精灵名 → 能量（et=1 sync f26 energy_after 逐次刷新；petCard 协议叠加用）。
 *  2026-10-18 镜像局铁证（双方同形态乌拉塔「能量一起扣」）：旧实现**单张 name 键表**，
 *  两侧同名写同一键（后写覆盖）⇒ 侧别不可分。改为 `sideNameKey` 侧限定键（与
 *  hpByNameAll/statBuffStacks 同口径）——读取一律带侧（L1-019 不猜侧别）。 */
const energyBySide = new Map<string, number>();
/** ADR-359：能量观测落在哪一回合（键同 energyBySide；逐回合语料标注新鲜度用）。 */
const energyAtRound = new Map<string, number>();
/** ADR-359：等级（f91）观测落在哪一回合（键同 liveLevelByName）。 */
const levelAtRound = new Map<string, number>();

/** ADR-359：能量读面（带观测回合）——逐回合语料用；缺席 = 本局未观测过。 */
export function getProtocolEnergyWithRound(): {
  my: Record<string, { value: number; lastUpdatedRound: number | null }>;
  enemy: Record<string, { value: number; lastUpdatedRound: number | null }>;
} {
  const my: Record<string, { value: number; lastUpdatedRound: number | null }> = {};
  const enemy: Record<string, { value: number; lastUpdatedRound: number | null }> = {};
  for (const [key, value] of energyBySide) {
    const sep = key.indexOf('|');
    const side = key.slice(0, sep);
    const name = key.slice(sep + 1);
    const entry = { value, lastUpdatedRound: energyAtRound.get(key) ?? null };
    if (side === 'my') my[name] = entry;
    else if (side === 'enemy') enemy[name] = entry;
  }
  return { my, enemy };
}

/** ADR-359：等级读面（带观测回合）——逐回合语料用；缺席 = 本局未观测过。 */
export function getProtocolLevelWithRound(): {
  my: Record<string, { value: number; lastUpdatedRound: number | null }>;
  enemy: Record<string, { value: number; lastUpdatedRound: number | null }>;
} {
  const my: Record<string, { value: number; lastUpdatedRound: number | null }> = {};
  const enemy: Record<string, { value: number; lastUpdatedRound: number | null }> = {};
  for (const [key, value] of liveLevelByName) {
    const sep = key.indexOf('|');
    const side = key.slice(0, sep);
    const name = key.slice(sep + 1);
    const entry = { value, lastUpdatedRound: levelAtRound.get(key) ?? null };
    if (side === 'my') my[name] = entry;
    else if (side === 'enemy') enemy[name] = entry;
  }
  return { my, enemy };
}
/** 效果事件跨帧重放去重（F-83 同病：同一事件在后续帧重放、packetIndex 不同）。 */
const seenEffectKeys = new Set<string>();

/**
 * 当前出战宠名（协议优先：换人覆盖 > 0x131a creature > 名单出战名）。
 * 2026-10-20（F-171）：能力等级类效果只允许落在当前出战宠——引擎规则「换下清零」，
 * 迟到的 et=2 效果若指向已换下的旧宠，旧实现仍会挂进 statBuffStacks ⇒ 状态栏/换回
 * 上场时残留（实机「霹雳迪迪已换下仍有魔防-50」）。
 */
function currentActiveNameOf(side: 'my' | 'enemy'): string {
  return activePetOverride[side] || creatureActive[side]?.name || truth[side]?.activeName || '';
}

/** 该宠是否为该侧当前出战（名字归一/形态名包含；未知 = 不猜，返回 false）。 */
function isActivePetOfSide(side: 'my' | 'enemy' | 'unknown', pet: string): boolean {
  if (side === 'unknown' || !pet) return false;
  const active = currentActiveNameOf(side);
  const latestActor = lastCastPetBySide[side] || '';
  // 换人同批到达时 active 覆盖可能还没写：最近施放者也是「刚上场」的强证据。
  const same = (n: string): boolean =>
    !!n
    && (samePetIdentity(n, pet)
      || nameKey(resolvePetNameForSide(n, side)) === nameKey(resolvePetNameForSide(pet, side)));
  return same(active) || same(latestActor);
}

/** 重建 truth.statStages 快照（能力等级净层数；按精灵所在侧分组）。 */
function rebuildStatStagesTruth(): void {  const my: ProtocolStatStage[] = [];
  const enemy: ProtocolStatStage[] = [];
  const boardMy: ProtocolStatusEntry[] = [];
  const boardEnemy: ProtocolStatusEntry[] = [];
  const petsOnBoard = new Set<string>();
  // ── S1 账本层（ADR-120 P3 余项 2026-10-15）：人工补录/修正的增益行 = 账本数据，
  // 投影直接从账本重导 ⇒ 插入/删除/修改**自动传导**（无 effectId 的 buff 行；带 effectId
  // 的协议行走下方 statBuffStacks 真值层）。闭词表解析（8 个官方属性名 + 有符号整数），
  // 解析不出 = 纯叙事行不上状态栏（不猜，L1-019）。行删即项消——零额外状态面。
  const manualNet = new Map<string, Map<string, number>>(); // `侧|宠` → 属性 → 净层数
  for (const r of roundHistory) {
    for (const a of r.actions) {
      if (a.kind !== 'buff' || a.effectId != null || !a.pet) continue;
      const m = a.text.match(/(物攻|魔攻|物防|魔防|速度|命中|闪避|暴击)\s*([+-]?\d+)/);
      if (!m) continue;
      const value = parseInt(m[2], 10);
      if (!Number.isFinite(value) || value === 0) continue;
      const key = sideNameKey(a.side, a.pet);
      const byStat = manualNet.get(key) ?? new Map<string, number>();
      byStat.set(m[1], (byStat.get(m[1]) ?? 0) + value);
      manualNet.set(key, byStat);
    }
  }
  // ── S2/协议真值层：statBuffStacks（et=2 能力等级族净层数）+ 人工层合并。
  const allKeys = new Set<string>([...statBuffStacks.keys(), ...manualNet.keys()]);
  for (const key of allKeys) {
    // 键 = `侧|宠名`（2026-10-14 侧别隔离；旧名键推断已废——镜像局同名曾互染）。
    const bar = key.indexOf('|');
    const side = key.slice(0, bar);
    const pet = key.slice(bar + 1);
    // 同属性家族变体（20010010/13/17…同名「物攻等级提升」）合并净层数（Σ提升−Σ降低）。
    const net = new Map<string, number>();
    for (const [id, stack] of statBuffStacks.get(key) ?? []) {
      const st = STAT_STAGE_MAP.get(id);
      if (!st || !stack) continue;
      net.set(st.stat, (net.get(st.stat) ?? 0) + st.dir * stack);
    }
    for (const [stat, value] of manualNet.get(key) ?? []) {
      net.set(stat, (net.get(stat) ?? 0) + value);
    }
    for (const [stat, value] of net) {
      if (value === 0) continue;
      const row: ProtocolStatStage = { pet, stat, value };
      const entry: ProtocolStatusEntry = {
        pet,
        kind: value >= 0 ? 'buff' : 'debuff',
        label: stat,
        stacks: Math.abs(value),
      };
      if (side === 'enemy') {
        enemy.push(row);
        boardEnemy.push(entry);
      } else {
        my.push(row);
        boardMy.push(entry);
      }
      petsOnBoard.add(`${side}|${pet}`);
    }
  }
  // 2026-10-15 用户口径回滚（「依据操作和引擎推出，不要协议解出来的乱七八糟」）：
  // activeEffectsByPet 的协议**裸 id/无语义占位**效果不上屏——状态栏效果族主要仍由
  // 引擎 fieldState buffs 供给（见 OverlayRoot 状态栏渲染处合并），能力等级族与特性族
  // 由本函数供给。
  // 2026-10-20 修订（用户反馈：冻结/最好的伙伴不显示）：有配置名/人工命名的效果**上屏**
  // （见下方 namedEffectByKey）；「不上屏」只保留给 `效果#id` 占位与重复噪音。
  // 2026-10-19（用户口径：毒印记 + 毒debuff 是信息）：协议 et=2 效果账本里的**毒族**
  // 直接上状态栏（20070010=中毒状态 / 20070011|12=中毒印记）——层数来自 stack_result，
  // 是协议真值；与下方「毒层（伤害折算）」并列（协议缺帧时才靠伤害反推）。
  const POISON_STATUS_IDS = new Set([20070010]);
  const POISON_MARK_IDS = new Set([20070011, 20070012]);
  for (const [key, fx] of activeEffectsByPet) {
    let status = 0;
    let mark = 0;
    for (const [id, stacks] of fx) {
      if (POISON_STATUS_IDS.has(id)) status += stacks;
      else if (POISON_MARK_IDS.has(id)) mark += stacks;
    }
    if (status <= 0 && mark <= 0) continue;
    const bar = key.indexOf('|');
    const side = key.slice(0, bar);
    const pet = key.slice(bar + 1);
    if (!pet) continue;
    if (status > 0) {
      const entry: ProtocolStatusEntry = { pet, kind: 'debuff', label: '中毒', stacks: status, icon: BUFF_EFFECT_ICON.get(20070010) };
      if (side === 'enemy') boardEnemy.push(entry);
      else boardMy.push(entry);
    }
    if (mark > 0) {
      const entry: ProtocolStatusEntry = { pet, kind: 'debuff', label: '中毒印记', stacks: mark, icon: BUFF_EFFECT_ICON.get(20070011) ?? BUFF_EFFECT_ICON.get(20070012) };
      if (side === 'enemy') boardEnemy.push(entry);
      else boardMy.push(entry);
    }
    petsOnBoard.add(key);
  }
  // 2026-10-20（用户反馈 #9：敌方迪莫的冻结 / 3 层最好的伙伴不显示）：协议 et=2 里
  // **有配置名/人工命名**的在场效果上状态栏。2026-10-15 的「协议原始效果不上屏」只针对
  // 裸 `效果#id` 占位与无语义重复条；有真名的状态（冻结/冰冻结/最好的伙伴/印记…）是
  // 信息，引擎 fieldState 未映射时（effectsUnmapped）不能整片吞掉。
  // 同名多 id（最好的伙伴 20350800/20010011 等）合并取**最大层数**（同一效果的变体 id，
  // 层数不是相加——协议 stack_result 已是该变体的总层数）。
  const namedEffectByKey = new Map<string, Map<string, number>>();
  // 白名单显示名 → 首个命中 id（图标按 id 取官方帧）。
  const nameToId = new Map<string, number>();
  for (const [key, fx] of activeEffectsByPet) {
    const bar = key.indexOf('|');
    const pet = key.slice(bar + 1);
    if (!pet) continue;
    const byName = namedEffectByKey.get(key) ?? new Map<string, number>();
    for (const [id, stacks] of fx) {
      if (!stacks || stacks <= 0) continue;
      if (STAT_STAGE_MAP.has(id)) continue; // 能力等级族已在上方净层数单列
      if (POISON_STATUS_IDS.has(id) || POISON_MARK_IDS.has(id)) continue; // 毒族已单列
      const name = effectDisplayName(id);
      if (!name || name.startsWith('效果#')) continue; // 占位名不上屏（L1-019）
      // 2026-10-31 用户口径（对齐同类工具状态栏语义，推翻 10-20「有名即显」）：
      // 协议 et=2 的有名效果**默认不上屏**——元素印记（草/火/水系标记）、免疫（次数）、
      // 诈死（阵亡才触发的特性）、场效（浪潮）、内部计数（光/萌化用）都不是玩家要盯的
      // 状态。仅白名单放行「持续影响机制的特性效果」：浸润（影响能耗层数）、最好的伙伴。
      // 状态异常/能力等级/毒族走各自专路，不经此；白名单随实机确认增补。
      if (!TRAIT_EFFECT_ALLOWLIST.has(name)) continue;
      byName.set(name, Math.max(byName.get(name) ?? 0, stacks));
      if (!nameToId.has(name)) nameToId.set(name, id);
    }
    if (byName.size > 0) namedEffectByKey.set(key, byName);
  }
  for (const [key, byName] of namedEffectByKey) {
    const bar = key.indexOf('|');
    const side = key.slice(0, bar);
    const pet = key.slice(bar + 1);
    for (const [name, stacks] of byName) {
      // 2026-10-31：白名单效果按 id 带官方图标（浸润/最好的伙伴…）；层数显示、
      // 剩余回合**不显示**（协议 leftRound≈999 系官方模拟永久，无信息量——
      // 用户 2026-10-31 裁定，与 CORR-BATTLE-031 同口径）。
      const iconId = nameToId.get(name);
      const entry: ProtocolStatusEntry = { pet, kind: 'effect', label: name, stacks, ...(iconId != null ? { icon: BUFF_EFFECT_ICON.get(iconId) } : {}) };
      if (side === 'enemy') boardEnemy.push(entry);
      else boardMy.push(entry);
    }
    petsOnBoard.add(key);
  }
  // 2026-10-19：毒层推断（回合末毒伤反推「毒印记 + 中毒」合计）。
  // ADR-199 D2（用户口径 2026-10-26）：「推算/修正类」信息**不上状态栏**——协议现已直读
  // 层数（`buff_info.f4`），推断值只进日志作为对账线索（面板只显示真值）。
  if (inferredPoisonByPet.size > 0) {
    const pairs = [...inferredPoisonByPet.entries()]
      .filter(([, layers]) => layers > 0)
      .map(([key, layers]) => `${key}=${layers}`);
    if (pairs.length > 0) {
      diagLog('proto-truth', `[诊断·毒层推算] ${pairs.join(' / ')}（仅日志，不上屏）`);
    }
  }
  // ── ADR-198：协议 buff 账（Rust 真值层）——分类 / 层数 / 剩余回合 / 隐藏全部来自帧，
  //    且以 `battle_inside_pet_info.buffs` 全量快照为准（卸下 / 驱散 / 偷取后的真值）。
  //    与上面的 et=2 事件账互补：**同名行先入即胜**（事件账在前 = 不重复叠加），
  //    本层负责补齐「有名字但事件账没记到 / 层数不同 / 已卸下」的差异。
  const protoTraitByPet = new Map<string, string>();
  const hiddenStatusNames: string[] = [];
  {
    const seenRow = new Set<string>();
    for (const entry of [...boardMy, ...boardEnemy]) seenRow.add(`${entry.pet}|${entry.label}`);
    for (const pet of protocolBuffPets) {
      const cluster = pet.petId;
      const side = sideOfClusterTruth(cluster);
      if (side === 'unknown') continue; // 侧别不可判 ⇒ 不猜（L1-019）
      const petName = clusterToName.get(cluster) ?? '';
      if (!petName) continue; // 名字未就绪：下一轮重建再上（不填占位名）
      const key = sideNameKey(side, petName);
      if (pet.traitName) protoTraitByPet.set(key, pet.traitName);
      for (const buff of pet.buffs) {
        if (buff.hidden) continue; // 协议声明「不对外展示」的隐藏位不上屏（结构事实，非近似）
        // 能力等级族（stat_buff）由上方净层数单列；此处再上一份会与「物攻3」重复。
        if (buff.category === 'stat_buff') continue;
        // 2026-11-04（用户实机「迪莫没有任何 buff 却显示 ×1」）：**层数 0 不是状态**。
        // et=2 事件账那一路早已有 `stacks <= 0 ⇒ 跳过`，ADR-198 协议账这一路漏了 ⇒
        // 快照里残留的 0 层条目被渲染成 ×1（实机：随机 ×1 / eff49表演用buff ×1）。
        if (!(buff.stacks > 0)) continue;
        const label = buff.name && !buff.name.startsWith('效果#') ? buff.name : '';
        if (!label) continue; // 无配置名 = 不上屏（旧口径：不显示裸「效果#id」）
        // 2026-10-31（用户裁定）：**显示策略单源**——白名单特性效果 + 状态异常(debuff)
        // 之外一律不上屏（元素印记/免疫/助燃/浪潮/技能同名印记/内部跟踪器）。
        // 旧实现此处无策略 = 状态栏噪音的真凶。
        if (!isDisplayableStatus(label, buff.category)) {
          hiddenStatusNames.push(`${label}(${buff.category})`);
          continue;
        }
        const kind: ProtocolStatusEntry['kind'] =
          buff.category === 'debuff' ? 'debuff'
          : buff.category === 'mark' || buff.category === 'special_stack' ? 'effect'
          : 'buff';
        const rowKey = `${petName}|${label}`;
        if (seenRow.has(rowKey)) continue;
        seenRow.add(rowKey);
        const entry: ProtocolStatusEntry = { pet: petName, kind, label, stacks: buff.stacks };
        if (side === 'enemy') boardEnemy.push(entry);
        else boardMy.push(entry);
      }
      petsOnBoard.add(key);
    }
  }

  // 特性族（图鉴静态联立——有状态条目的宠补其特性；展示级，见 traitByNameAll）。
  // ADR-198：协议给出的特性名优先（`skill_round_data` type=2/pos=12 的 skill_id 真值）。
  for (const key of petsOnBoard) {
    const bar = key.indexOf('|');
    const side = key.slice(0, bar);
    const pet = key.slice(bar + 1);
    const traitName = protoTraitByPet.get(key) ?? traitFor(pet);
    if (!traitName) continue;
    // 2026-10-31 用户裁定：「除了浸润其他都不应该显示」同样约束**特性族**——「助燃」
    // （火神）「诈死」（阵亡才触发）这类只在触发瞬间有意义的特性挂在状态栏上是噪音；
    // 放行名单与效果族同源（浸润 = 影响能耗层数 / 最好的伙伴）。
    if (!TRAIT_EFFECT_ALLOWLIST.has(traitName.trim())) {
      hiddenStatusNames.push(`${traitName}(trait)`);
      continue;
    }
    const entry: ProtocolStatusEntry = { pet, kind: 'trait', label: traitName };
    if (side === 'enemy') boardEnemy.push(entry);
    else boardMy.push(entry);
  }
  if (hiddenStatusNames.length > 0) {
    const sig = [...new Set(hiddenStatusNames)].sort().join(',');
    if (sig !== hiddenStatusSig) {
      hiddenStatusSig = sig;
      diagLog('proto-truth', `[状态栏·已隐藏] ${sig}（显式策略 isDisplayableStatus / 特性白名单；要显示请告知）`);
    }
  } else if (hiddenStatusSig) {
    hiddenStatusSig = '';
  }
  truth = { ...truth, statStages: { my, enemy }, statusBoard: { my: boardMy, enemy: boardEnemy } };
}

/** 特性展示名（`宠名|形态名` 精确 → 宠物名回落；图鉴未标注 = null 不猜）。 */
function traitFor(pet: string): string | null {
  const form = nameToFormAll.get(sideNameKey('my', pet)) ?? nameToFormAll.get(sideNameKey('enemy', pet)) ?? '';
  return traitByNameAll.get(`${pet}|${form}`) ?? traitByNameAll.get(pet) ?? null;
}

/**
 * 协议宣告特性表（`sideNameKey(侧, 宠名)` → 特性名）。
 *
 * 2026-12-23 实机定因（局 ledger_1797974056429：回合 11「聚能」反被锁血反杀）：敌方火羽
 * 特性「不死鸟」引擎实现完整存在（`bu_si_niao_trait.rs`），但 roster 行只走 `traitFor`
 * 图鉴静态反查 ⇒ 图鉴联立缺失/键失配时 `traitName` 为空，引擎特性从未挂载 ⇒ MCTS 仿真
 * 把「致命伤保留 1 血」的宠直接判死，推演系统性偏乐观。协议在宠上场时会以 **et=7/et=1
 * 施放 200xxx 段 trait 伪技能**宣告特性（如 200151=不死鸟）、技能栏 et=35 特性格（pos=12，
 * 8 位 = 特性 id×100）也携带同一信息——本表把这两路协议观测登记下来，roster 行注入时
 * **协议宣告 > 图鉴反查**（L1-020 权级：协议帧是真值源）。
 */
const declaredTraitByPet = new Map<string, string>();

/**
 * 登记协议观测到的特性宣告（`cluster` = 簇空间：我方 401..406 / 敌方 1..6）。
 * 名字未就绪 / 侧别不可判 / 名字查不到（`效果#` 占位）时静默跳过——下一轮重建再试，不猜。
 */
function noteDeclaredTrait(cluster: number | null | undefined, traitIdRaw: number): void {
  if (cluster == null || !Number.isFinite(traitIdRaw)) return;
  const traitId = normalizeTraitBarId(traitIdRaw);
  // 2026-12-25：特性 id 段不止 200xxx/280xxx——首领形态特性在 300xxx 段
  //（深层侵蚀 300071 / 恶龙的奢望 300073 等，图鉴 traits 表唯一名字来源）。
  // 旧实现 `< 300000` + 只查 effectNames ⇒ 首领特性宣告被整段丢弃：
  // 昵称/改名滞后时 roster traitFor 失配 ⇒ 引擎留在基础形态特性（如水母停在
  // 扩散侵蚀而非深层侵蚀），「不可接触 + 首领水母」联动在推演里不成立。
  if (traitId < 200000 || traitId >= 400000) return;
  let nm = effectDisplayName(traitId);
  if (!nm || nm.startsWith('效果#')) {
    nm = traitNameById.get(traitId) ?? catalogTraitNameById.get(traitId) ?? '';
  }
  if (!nm) return;
  const side = sideOfClusterTruth(cluster);
  if (side === 'unknown') return;
  const petName = clusterToName.get(cluster) ?? '';
  if (!petName) return;
  const key = sideNameKey(side, petName);
  if (declaredTraitByPet.get(key) === nm) return;
  declaredTraitByPet.set(key, nm);
  diagLog(
    'proto-truth',
    `[特性·宣告] ${side === 'enemy' ? '敌' : '我'}方「${petName}」${nm}（协议特性段，#${traitId}）→ 随行引擎特性`,
  );
}

/** 换人/阵亡清零（引擎规则：能力等级随换人清除）——按宠卸下全部等级 buff。
 *  `side` 缺省 = 三桶同清（旧名键语义兼容；带侧则只清归属侧——镜像局同名隔离）。 */
/**
 * 2026-10-20（F-156 用户口径）：「晒太阳」= 驱散敌方所有增益（图鉴文本）。
 * 协议一般**不补发清零**的 et=2 ⇒ 状态栏增益残留。这里按技能语义在真值账本上执行
 * 规则镜像清除（只清正面层，减益保留），再重建 statStages 投影。
 * 归属：施放者的**对侧当前出战**（有覆盖名用覆盖名，否则协议出战名）。
 */
function clearPositiveStatStagesFor(pet: string, side: 'my' | 'enemy'): void {
  const map = statBuffStacks.get(sideNameKey(side, pet));
  if (!map) return;
  let removed = 0;
  for (const [id, stack] of [...map.entries()]) {
    const st = STAT_STAGE_MAP.get(id);
    if (!st || st.dir <= 0) continue;
    if (stack) removed += stack;
    map.delete(id);
  }
  if (removed > 0) {
    rebuildStatStagesTruth();
    diagLog(
      'proto-truth',
      `[规则镜像] 晒太阳：清除${side === 'my' ? '我' : '敌'}方「${pet}」正面能力等级 ${removed} 层（协议无清零帧）`,
    );
  }
}
function clearStatStagesFor(pet: string, side?: 'my' | 'enemy' | 'unknown'): void {
  const buckets = side ? [side] : (['my', 'enemy', 'unknown'] as const);
  let hit = false;
  for (const s of buckets) {
    if (statBuffStacks.delete(sideNameKey(s, pet))) hit = true;
  }
  if (hit) rebuildStatStagesTruth();
}

/** ADR-120 P3 修正传导：撤单条状态源（能力等级族 + 效果族留痕）——增益/效果行被
 *  删除或改型时调用，状态栏投影随 rebuildStatStagesTruth 重导（「修正即全链生效」）。 */
function dropStatusSource(side: 'my' | 'enemy' | 'unknown', pet: string, effectId: number): void {
  const key = sideNameKey(side, pet);
  const ids = statBuffStacks.get(key);
  if (ids?.delete(effectId)) {
    if (ids.size === 0) statBuffStacks.delete(key);
    diagLog('proto-truth', `[修正传导] 状态源撤除：${pet} #${effectId}（能力等级族）`);
  }
  const fx = activeEffectsByPet.get(key);
  if (fx?.delete(effectId)) {
    if (fx.size === 0) activeEffectsByPet.delete(key);
    diagLog('proto-truth', `[修正传导] 状态源撤除：${pet} #${effectId}（效果族留痕）`);
  }
}

/** ADR-104：技能 id → 图鉴名（伤害行人工重观测的技能名解析；未知 = null 不猜）。 */
export function protocolSkillNameOf(skillId: number | null | undefined): string | null {
  if (skillId == null) return null;
  const meta = skillById.get(skillId);
  const raw = meta?.name ?? '';
  return raw !== '' && raw !== '？？？' ? raw : null;
}

/**
 * ★ 2026-11-20（局26 实机「号位板过山车 / 技能格相位移动」两名漂移）：
 * **技能名旧名 → 正名** 反向索引（装载期构建，名字级正名的单一实现）。
 *
 * 现有正名只有 id 级（`skillBoardsForSnapshot` 用 protocolSkillNameOf）——但技能格的
 * 名字来自多源（带入配置 teams.json / 使用率统计名 / 引擎预填面），这些源只有名字、
 * 没有 id，且历史上存的是旧名（7070290：图鉴旧名「相位移动」= 现名「过山车」）。
 * 按名查表/按名匹配预估全部 miss ⇒ 该格无伤害预估 + 板上板下两名并存。
 *
 * 本索引在技能表装载完成后构建：图鉴原名称、别名表冲突名 → 正名
 *（`PROTOCOL_BUILTIN_SKILL_NAMES` 官方基线 ?? 合并后 SKILL_CONF 名）。
 * 未知名原样返回（不猜）。
 */
const skillCanonByAlias = new Map<string, string>();
/** 装载期收集的候选别名（旧名, 正名）——收尾统一过「同名歧义防护」再入表。 */
const pendingNameAliases: Array<[string, string]> = [];

/** 名字级正名（旧名/别名 → 正名；未知名原样返回）。 */
export function canonSkillName(name: string): string {
  const clean = (name ?? '').trim();
  if (!clean) return clean;
  return skillCanonByAlias.get(nameKey(clean)) ?? clean;
}

/**
 * ★ 2026-11-20（局26 实机「蝙蝠/火云车/极限撕裂等攻击技显示『变化』」）：
 * **技能名 → 战斗元数据**（category/type/power/能耗）。此前只有 id 级
 * （getProtocolSkillMeta），名字来源的使用率/威胁候选只能硬编码 category='status'。
 * 名字先经 canonSkillName 正名再查。未知 = null（调用方显「—」，不冒充「变化」）。
 */
let skillMetaByNameCache: Map<string, SkillCombatMeta> | null = null;
export function getSkillMetaByName(name: string): SkillCombatMeta | null {
  const canon = canonSkillName(name);
  if (!canon) return null;
  if (!skillMetaByNameCache) {
    const idx = new Map<string, SkillCombatMeta>();
    for (const [id, meta] of skillById) {
      const display = PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? meta.name;
      const k = nameKey(display);
      if (k && k !== '？？？' && !idx.has(k)) idx.set(k, meta);
    }
    skillMetaByNameCache = idx;
  }
  return skillMetaByNameCache.get(nameKey(canon)) ?? null;
}

/**
 * 协议侧技能战斗元数据（**按 id**，含游戏 SKILL_CONF 补全/校正后的值）。
 *
 * 2026-11-14（局14）：引擎技能面快照此前**按名字**查图鉴目录 ⇒ 名字对不上（研发代号/
 * 「应对！」前缀/别名新名）即 power=0、type='' ⇒ 该槽没有伤害预估。改为按协议 id 取本表。
 */
export function getProtocolSkillMeta(
  skillId: number | null | undefined,
): { name: string; type: string; power: number; energyCost: number; priority: number | null; category?: string } | null {
  if (skillId == null || !Number.isFinite(skillId)) return null;
  const meta = skillById.get(skillId);
  if (!meta) return null;
  return {
    // 显示名优先官方别名基线（与 protocolSkillNameOf 同口径）
    name: PROTOCOL_BUILTIN_SKILL_NAMES[skillId] ?? meta.name,
    type: meta.type,
    power: meta.power,
    energyCost: meta.energyCost,
    priority: meta.priority,
    category: meta.category,
  };
}

/**
 * 2026-10-15 用户口径（「点击某只精灵，敌方技能伤害预估也切换到那只」）：
 * 逐宠已知技能面（0x131a 池 簇→名 + id→图鉴元数据）——替补/候补宠的技能列表由此供给
 * （无引擎预估 = 如实显功率/能耗，不冒充预估；场上宠预估仍走引擎通道）。
 */
export function protocolSkillsByPet(): Record<string, ProtocolSkill[]> {
  const out: Record<string, ProtocolSkill[]> = {};
  const clusters = new Set<number>([...clusterEquippedIds.keys(), ...clusterCastSkillIds.keys()]);
  for (const cluster of clusters) {
    const ids = displaySkillIdsForCluster(cluster);
    const name = clusterToName.get(cluster);
    if (!name || ids.length === 0) continue;
    const arr: ProtocolSkill[] = [];
    for (const id of ids) {
      const m = skillById.get(id);
      if (!m || !m.name || m.name === '？？？') continue;
      arr.push({ id, name: m.name, type: m.type, power: m.power, energyCost: m.energyCost });
    }
    if (arr.length > 0) out[name] = arr;
  }
  return out;
}

/**
 * 2026-10-19（镜像同名隔离）：**按侧**逐宠技能面。
 *
 * 旧 `protocolSkillsByPet` 以名字为键，镜像局两侧同名宠会互相覆盖；技能区按侧取池，
 * 避免「点我方卡瓦重看到敌方卡瓦重的技能」。侧别不可解（unknown）→ 不写入（不猜）。
 */
export function protocolSkillsByPetBySide(): {
  my: Record<string, ProtocolSkill[]>;
  enemy: Record<string, ProtocolSkill[]>;
} {
  const out = { my: {} as Record<string, ProtocolSkill[]>, enemy: {} as Record<string, ProtocolSkill[]> };
  const clusters = new Set<number>([...clusterEquippedIds.keys(), ...clusterCastSkillIds.keys()]);
  for (const cluster of clusters) {
    const ids = displaySkillIdsForCluster(cluster);
    const name = clusterToName.get(cluster);
    if (!name || ids.length === 0) continue;
    const side = resolveSideForName(sideOfClusterTruth(cluster), name);
    if (side === 'unknown') continue;
    const arr: ProtocolSkill[] = [];
    for (const id of ids) {
      const m = skillById.get(id);
      if (!m || !m.name || m.name === '？？？') continue;
      arr.push({ id, name: m.name, type: m.type, power: m.power, energyCost: m.energyCost });
    }
    if (arr.length > 0) out[side][name] = arr;
  }
  return out;
}

/**
 * ADR-257 D1（2026-11-02）：**逐只协议携带面**（`PetData.f12 PetSkillInfo.skill_data[]`
 * 里 `is_equipped=true`，按 `pos` 排序）——「这一只」的真值，天然无跨宠污染。
 *
 * 与 `protocolSkillsByPetBySide`（簇携带 ∪ 施放观测）的关系：本函数是**更高优先级**的
 * 携带证据；簇面只在 f12 缺席时回落。只接受 ≥2 条已知技能（1 条多为内部「赋予效果用
 * 技能」类占位，不足以上屏）；空 = 帧内无该字段（消费端回落，不猜）。
 *
 * 键同时写 `petName`（物种名）与 `name`（帧内昵称）——面板焦点名可能是昵称/形态名。
 */
export function protocolCarriedSkillsByPetBySide(): {
  my: Record<string, ProtocolSkill[]>;
  enemy: Record<string, ProtocolSkill[]>;
} {
  const out = { my: {} as Record<string, ProtocolSkill[]>, enemy: {} as Record<string, ProtocolSkill[]> };
  if (!battleCreatures) return out;
  const addSide = (side: 'my' | 'enemy', list: ProtocolBattleCreature[]): void => {
    for (const c of list) {
      const ids = (c.carriedSkillIds ?? []).filter((id) => {
        const m = skillById.get(id);
        return !!m && !!m.name && m.name !== '？？？';
      });
      if (ids.length < 2) continue;
      const arr: ProtocolSkill[] = [];
      for (const id of ids) {
        const m = skillById.get(id);
        if (!m || !m.name || m.name === '？？？') continue;
        arr.push({ id, name: m.name, type: m.type, power: m.power, energyCost: m.energyCost });
      }
      if (arr.length < 2) continue;
      for (const rawKey of [c.petName, c.name]) {
        const key = typeof rawKey === 'string' ? rawKey.trim() : '';
        if (!key) continue;
        const prev = out[side][key];
        // 同名多形态/昵称撞名：保留更长面（不覆盖成更短的残面）。
        if (!prev || prev.length < arr.length) out[side][key] = arr;
      }
    }
  };
  addSide('my', battleCreatures.my ?? []);
  addSide('my', battleCreatures.myOnField ?? []);
  addSide('enemy', battleCreatures.enemy ?? []);
  return out;
}

/**
 * 2026-10-18（F-110 续 / 镜像同名隔离）：**按侧**逐宠协议技能池（簇原生键）。
 * 引擎技能面同步用。
 *
 * ADR-178（2026-10-22）：返回值从 `Record<名字, ids>` 升级为**簇条目数组**
 * `{cluster, entity, name, ids}`——同侧同名两只各持各的簇/实体（旧名字键会互相
 * 覆盖、后写者赢，正是「板凳技能写进出战技能面」的结构性土壤）。`entity` 为
 * 0x132c 实例锚；null = 该簇实体缺席（降级全等名字键，见 DBT-PROTO-019）。
 */
export interface ProtocolPoolEntry {
  cluster: number;
  /** 协议实例锚（0x132c `entity`；null = 缺席——消费方降级全等名字键且要求唯一命中，DBT-PROTO-019）。 */
  entity: number | null;
  name: string;
  ids: number[];
}

/** ADR-178：簇 → 实例锚（0x132c 缺席 = null，不猜）。 */
export function entityOfCluster(cluster: number | null | undefined): number | null {
  if (cluster == null) return null;
  const e = clusterToEntity.get(cluster);
  return typeof e === 'number' ? e : null;
}

/**
 * 簇归属侧的**玩家身份证据**（强证据）：池 owner 的 playerId，或名单行所属玩家的 playerId。
 * 没有身份证据 ⇒ null——此时 `sideOfClusterTruth` 会回落段基解码，而段基可能被污染翻转。
 * 凡是「实体只和实体比」这类靠数值相等的判定，必须有这份强证据才允许（ADR-473 链路 A 复核）。
 */
function clusterSideByPlayerIdentity(cluster: number): 'my' | 'enemy' | null {
  const owner = clusterOwner.get(cluster);
  if (owner != null) {
    const s = sideOfPlayer(owner);
    if (s !== 'unknown') return s;
  }
  for (const [pid, arr] of playerRoster) {
    if (arr.some((x) => x.cluster === cluster)) {
      const s = sideOfPlayer(pid);
      if (s !== 'unknown') return s;
    }
  }
  return null;
}

/** 簇 → 侧（unknown 归一为 null；给纯函数当回调，模块级定义避免每帧新建闭包）。 */
function knownClusterSide(cluster: number): 'my' | 'enemy' | null {
  const s = sideOfClusterTruth(cluster);
  return s === 'my' || s === 'enemy' ? s : null;
}

/** 反查用的侧别：玩家身份证据优先，没有才回落解码侧别（名单行都带 playerId，正常都有强证据）。 */
function clusterSideForLookup(cluster: number): 'my' | 'enemy' | null {
  return clusterSideByPlayerIdentity(cluster) ?? knownClusterSide(cluster);
}

/** ADR-473 链路 A：出战实体 → **本侧**的簇（名单未到 / 对侧同号 / 同侧二义 ⇒ null，不按名兜底）。 */
function clusterOfEntityOnSide(side: 'my' | 'enemy', entity: number | null): number | null {
  return findClusterOfEntity(side, entity, clusterToEntity, clusterSideForLookup);
}

/** ADR-178：名单槽位 → 实例锚（簇段解码 base+slot；该槽无 0x132c 行 = null）。
 * 播种挂锚/注入行实体随行消费。 */
export function getRosterEntityBySlot(side: 'my' | 'enemy', slot: number): number | null {
  if (slot < 0 || slot > 5) return null;
  for (const [c, e] of clusterToEntity) {
    const dec = decodeClusterSlot(c);
    if (dec && dec.side === side && dec.slot === slot) return e;
  }
  return null;
}

/** ADR-178：0x131a creature 出战实例锚（F-166 `activeCreatureEntity`；null = 未观测）。
 * 引擎注入 `activeEntities` 与写入闸（出战分叉防线）消费。 */
export function getActiveCreatureEntity(side: 'my' | 'enemy'): number | null {
  return activeCreatureEntity[side] ?? null;
}

export function getProtocolSkillPoolBySide(): {
  my: ProtocolPoolEntry[];
  enemy: ProtocolPoolEntry[];
} {
  const my: ProtocolPoolEntry[] = [];
  const enemy: ProtocolPoolEntry[] = [];
  const clusters = new Set<number>([...clusterEquippedIds.keys(), ...clusterCastSkillIds.keys()]);
  for (const cluster of clusters) {
    const ids = displaySkillIdsForCluster(cluster);
    const name = clusterToName.get(cluster);
    if (!name || ids.length === 0) continue;
    const side = resolveSideForName(sideOfClusterTruth(cluster), name);
    if (side === 'unknown') continue;
    // ADR-448 L0.1：同一数字 cluster 的 name / ids / owner / side 是否同源。
    // 只记变化，避免每拍刷屏；冲突行是本局串面的直接证据（名字来自 A 侧、携带面来自 B 侧）。
    const idsOwner = clusterOwner.get(cluster);
    const idsOwnerSide = idsOwner != null ? sideOfPlayer(idsOwner) : 'unknown';
    const keySig = `${name}|${ids.join(',')}|${idsOwner ?? '-'}|${idsOwnerSide}|${side}`;
    if (lastPoolKeyAudit.get(cluster) !== keySig) {
      lastPoolKeyAudit.set(cluster, keySig);
      const base = cluster >= 401 ? 401 : 1;
      diagLog(
        'proto-truth',
        `[技能池·键] cluster=${cluster} base=${base} name=${name} nameSide=${side}` +
          ` ids=[${ids.join('/')}] idsOwner=${idsOwner ?? '-'} idsOwnerSide=${idsOwnerSide}`,
      );
      if (idsOwnerSide !== 'unknown' && idsOwnerSide !== side) {
        diagLog(
          'proto-truth',
          `[技能池·键冲突] cluster=${cluster} name=${name} nameSide=${side}` +
            ` idsOwner=${idsOwner} idsOwnerSide=${idsOwnerSide}` +
            ' —— 同一簇的名字与携带面来自不同玩家/侧，entry 不可信',
        );
      }
    }
    (side === 'my' ? my : enemy).push({ cluster, entity: entityOfCluster(cluster), name, ids });
  }
  // 2026-10-20（F-162）：出战宠用**动态技能栏**覆盖（进化后 7 技的真实来源）。
  // ADR-178：覆盖定位改实体优先（activeCreatureEntity），名字全等回落。
  const applyActiveDynamic = (target: ProtocolPoolEntry[], side: 'my' | 'enemy'): void => {
    const dyn = activeDynamicSkills[side];
    const activeName = activePetOverride[side] || creatureActive[side]?.name || '';
    if (dyn.ids.length === 0 || !activeName || !dyn.name) return;
    if (nameKey(resolvePetNameForSide(dyn.name, side)) !== nameKey(resolvePetNameForSide(activeName, side))) return;
    const activeEntity = getActiveCreatureEntity(side);
    const hit = target.find(
      (t) =>
        (activeEntity != null && t.entity === activeEntity)
        || nameKey(resolvePetNameForSide(t.name, side)) === nameKey(resolvePetNameForSide(activeName, side)),
    );
    if (hit) {
      hit.ids = [...dyn.ids];
    } else {
      target.push({ cluster: 0, entity: activeEntity, name: activeName, ids: [...dyn.ids] });
    }
  };
  applyActiveDynamic(my, 'my');
  applyActiveDynamic(enemy, 'enemy');
  return { my, enemy };
}

/**
 * 效果事件消费（rows 循环内、行去重之后调用）。返回是否更新了状态栏（⇒ 调用方置
 * changed + rebuildStatStagesTruth）。et=2 三态；et=3/10 只留痕。
 *
 * 用户口径 2026-10-13（v2 覆盖 ADR-104/105 印记清单）：**只有能力等级族**（STAT_STAGE_MAP，
 * buff.name=「X等级提升|降低」官方命名）上屏出行，显示「物攻10」净层数；印记类（毒丝/
 * 星陨印记/虫茧等）**纯留痕不上屏不出行**——状态栏是左右互搏式属性等级面板，不是 buff 印记清单。
 */
function applyPerformEffect(e: PerformEventRow): boolean {
  const f = e.effect;
  if (!f || typeof f.effectId !== 'number') return false;
  const sig = `${e.et}:${e.ordinal}:${f.effectId}:${f.changeType ?? '-'}`;
  if (seenEffectKeys.has(sig)) return false;
  seenEffectKeys.add(sig);
  if (e.et === 3 || e.et === 10) {
    // et=3 = 触发 tick（带 buffbase 家族 id）；et=10 = 飘字——均只留痕（ADR-104 §3.2）。
    const baseName = f.effectBase != null ? BUFF_BASE_NAMES.get(f.effectBase) : undefined;
    // ADR-454 后续：状态 tick 记下家族名，供紧随的 et=4 伤害行标来源（毒/灼烧/冻结）。
    if (e.et === 3) {
      const family = statusFamilyName(f.effectBase);
      if (family) {
        pendingStatusDamage = {
          name: family,
          target: typeof f.target === 'number' ? f.target : 0,
        };
      }
    }
    diagLog(
      'proto-truth',
      `[效果] et=${e.et} #${f.effectId}${f.effectBase != null ? `（buffbase ${f.effectBase}${baseName ? `=${baseName}` : ''}）` : ''} actor=${f.actor ?? '-'} target=${f.target ?? '-'}（tick/飘字，不上屏）`,
    );
    return false;
  }
  if (e.et !== 2) return false;
  const targetCluster = typeof f.target === 'number' && f.target > 0 ? f.target : 0;
  const pet = targetCluster > 0 ? clusterToName.get(targetCluster) ?? '' : '';
  if (!pet) {
    diagLog('proto-truth', `[效果] 承受方簇 ${targetCluster || '?'} 未知名 ⇒ 不上屏（roster 未到/名字缺席，不猜）`);
    return false;
  }
  // ADR-105：层数（et=2 sync 块 f16 stack_result；无 = null 不猜）。
  const stackRow = (e.sync ?? []).find(
    (s) => s.buffId != null && s.buffId === f.effectId && s.stackResult != null,
  ) ?? (e.sync ?? []).find((s) => s.stackResult != null);
  const stack = typeof stackRow?.stackResult === 'number' ? stackRow.stackResult : null;
  const change = typeof f.changeType === 'number' ? f.changeType : 0;
  const statEntry = STAT_STAGE_MAP.get(f.effectId);

  if (!statEntry) {
    // ── 印记族（非能力等级）：纯留痕（2026-10-14 用户口径升级：进状态栏「效果/印记」族）──
    const effSide = resolveSideForName(sideOfClusterTruth(targetCluster), pet);
    const eKey = sideNameKey(effSide, pet);
    const ids = activeEffectsByPet.get(eKey) ?? new Map<number, number>();
    if (change === 3) {
      ids.delete(f.effectId);
      if (ids.size === 0) activeEffectsByPet.delete(eKey);
      else activeEffectsByPet.set(eKey, ids);
    } else {
      ids.set(f.effectId, stack ?? ids.get(f.effectId) ?? 0);
      activeEffectsByPet.set(eKey, ids);
    }
    diagLog('proto-truth', `[效果·印记] ${pet} #${f.effectId} ${effectDisplayName(f.effectId)} type=${change} stack=${stack ?? '-'}（状态栏效果/印记族）`);
    return false;
  }

  // ── 能力等级族：状态栏真值（净层数由 rebuildStatStagesTruth 合并）──
  const statSide = resolveSideForName(sideOfClusterTruth(targetCluster), pet);
  const sKey = sideNameKey(statSide, pet);
  const ids = statBuffStacks.get(sKey) ?? new Map<number, number>();
  if (change === 3) {
    // REMOVE：能力等级回落（换人清除/回合末消退的官方信号）——静默清，不出行（局末串刷屏）。
    ids.delete(f.effectId);
    if (ids.size === 0) statBuffStacks.delete(sKey);
    else statBuffStacks.set(sKey, ids);
    diagLog('proto-truth', `[状态栏] ${pet} 卸下 #${f.effectId} ${statEntry.stat}等级（REMOVE）`);
    return true;
  }
  // 2026-10-20（F-171）：能力等级是**在场态**，只挂当前出战宠。迟到的 ADD/CHANGE 指向
  // 已换下宠 ⇒ 丢弃并留痕（否则换下宠的减益在状态栏/换回时残留）。
  if (!isActivePetOfSide(statSide, pet)) {
    const activeLabel = statSide === 'unknown' ? '侧别未知' : (currentActiveNameOf(statSide) || '未知');
    diagLog(
      'proto-truth',
      `[状态栏·拒收] ${pet} #${f.effectId} ${statEntry.stat}等级：目标不是当前出战（出战=${activeLabel}）——能力等级随换下清零`,
    );
    return false;
  }
  // ADD(1)/CHANGE(2)（其他值如实按挂载处理——不猜语义只透传观测）。
  ids.set(f.effectId, stack ?? ids.get(f.effectId) ?? 0);
  statBuffStacks.set(sKey, ids);
  // 出行：「我方X 物攻10」（net 层级现值；用户例句口径）。
  const net = new Map<string, number>();
  for (const [id, s] of ids) {
    const st = STAT_STAGE_MAP.get(id);
    if (st && s) net.set(st.stat, (net.get(st.stat) ?? 0) + st.dir * s);
  }
  const value = net.get(statEntry.stat) ?? 0;
  // 侧别口径 = 上面的 `statSide`（簇→侧别证据链），不得再按名字查 roster ——
  // 2026-12-16 实机：双方同名精灵（我方/敌方都有「铠甲虫」「花衣蝶」）时，按名查表
  // 先命中我方花名册，敌方铠甲虫的「魔防-5」被写成「我方铠甲虫 魔防-5」。
  const text = `${sidePrefix(statSide)}${pet} ${statEntry.stat}${value}`;
  pushAction(`st:${sig}`, 'buff', statSide, text, false, { pet, effectId: f.effectId });
  diagLog('proto-truth', `[状态栏] ${pet} ${statEntry.stat}${value}（#${f.effectId} stack=${stack ?? '-'}）`);
  return true;
}

/** ADR-104：阵亡卸下该精灵全部在场效果（noteProtocolKill 权威路径调用）。用户口径
 *  2026-10-13：能力等级一并清零（阵亡/换人清零，引擎规则一致）。 */
function clearEffectsForPet(pet: string, side?: 'my' | 'enemy' | 'unknown'): void {
  const buckets = side ? [side] : (['my', 'enemy', 'unknown'] as const);
  let hadFx = false;
  let hadStat = false;
  for (const s of buckets) {
    if (activeEffectsByPet.delete(sideNameKey(s, pet))) hadFx = true;
    if (statBuffStacks.delete(sideNameKey(s, pet))) hadStat = true;
  }
  if (hadFx || hadStat) {
    rebuildStatStagesTruth();
  }
}

/**
 * 2026-10-18（用户口径 + CORR-BATTLE-020/021）：**换下清除**按游戏规则分类，不整清：
 * - 清除：默认 buffs（能力等级）、多数状态、能耗修正、瞬态效果/吸血；
 * - **保留/转移**：**印记**（队伍级，换人常驻——旧宠持有的印记转移到新上场宠的账本，
 *   保证侧级 mark 不被注入清掉；被偷/消耗仍按协议事件更新）；
 * - 冻结/眩晕/萌化/永久类由**引擎自身**保留（fieldState 权威；协议账本不承载其状态，
 *   清掉账本不影响引擎；引擎实现见 `clear_switch_clearable_statuses` retain Freeze|Stun
 *   + `moe_stacks` + permanent_buffs/trait_buffs）。
 */
function clearEffectsOnSwitch(
  fromName: string,
  toName: string | undefined,
  side: 'my' | 'enemy',
): void {
  const oldKey = sideNameKey(side, fromName);
  const fx = activeEffectsByPet.get(oldKey);
  let changed = false;
  if (fx) {
    const marks = new Map<number, number>();
    for (const [id, st] of [...fx.entries()]) {
      // 印记族（湿润/龙噬/…）：队伍级常驻，换人不消失。
      if (effectDisplayName(id).includes('印记')) {
        marks.set(id, st);
        fx.delete(id);
        changed = true;
      }
    }
    if (fx.size === 0) activeEffectsByPet.delete(oldKey);
    else activeEffectsByPet.set(oldKey, fx);
    if (marks.size > 0 && toName) {
      const newKey = sideNameKey(side, toName);
      const nf = activeEffectsByPet.get(newKey) ?? new Map<number, number>();
      for (const [id, st] of marks) nf.set(id, st);
      activeEffectsByPet.set(newKey, nf);
      changed = true;
      diagLog(
        'proto-truth',
        `[换人·印记转移] ${side === 'my' ? '我' : '敌'} ${fromName} → ${toName}：${[...marks.keys()].map((id) => effectDisplayName(id)).join('、')}（队伍印记换人常驻）`,
      );
    }
  }
  if (statBuffStacks.delete(oldKey)) changed = true;
  if (changed) rebuildStatStagesTruth();
}

/**
 * V53：簇段基值（我方侧 1 还是 401）——clusterOwner 键的段多数派裁定（池 playerId 只覆盖
 * 我方簇；两局金标准：每侧独立段 1..6 / 401..406，每局随机）。无键 = null（不猜）。
 */
function clusterSegmentBase(): number | null {
  let low = 0;
  let high = 0;
  for (const c of clusterOwner.keys()) {
    if (c >= 1 && c <= 6) low += 1;
    else if (c >= 401 && c <= 406) high += 1;
  }
  if (low === 0 && high === 0) return null;
  return high > low ? 401 : 1;
}

// ── 簇段基（2026-10-13 字节级对表定案）──────────────────────────────────────
// 0x1324 帧解码实证（用户裁决「防过载保护=敌方荆棘电环自己触发」+ et=13 换人簇号
// out2→in6=火神→荆棘电环 ⇒ 敌方占低段 1..6、我方 401..406）：**actorSlot=f3.f1=
// 簇 id（段空间），每局随机哪侧占低段（低簇=先手方）**。F-80 v3「<400=我方」写死
// ⇒ 敌先手局全侧翻转（假换人/侧别乱/操作挂错名的总根因）。证据序：0x132c 名单
// 簇段（装配即得，最权威）> clusterOwner 段多数派 > 缺省 1（=旧口径，smoke 向量
// 锁定；名单簇段到达即覆盖，事件流在对局中才发生 ⇒ 实际总以真基解码）。
const rosterSegmentBase: { my: number | null; enemy: number | null } = { my: null, enemy: null };

/** 我方簇段基（1 或 401）；无任何证据时缺省 1（兼容旧口径/smoke）。
 *
 * 2026-10-15 根修（实机反例：`f2=2 段侧=enemy owner=我方pid`——段基学习被早期误判
 * 污染后整体翻转 ⇒ 槽位直解/侧别键全线串侧，面板精灵/技能/状态栏/归属成片错乱）：
 * **玩家身份自证优先**——`clusterOwner`（0x131a 池 playerId）有证据时，按「我方拥有的
 * 最小簇 id 落段」反推段基（每局段位随机但同段连续，min 落 1..6 ⇒ 我方=1 基）；
 * 无证据才回落旧学习链（死讯首例/名单段）。段基自证后 decodeClusterSlot 全线免疫翻转。 */
function myClusterBase(): number {
  let minMine: number | null = null;
  for (const [cluster, owner] of clusterOwner) {
    if (sideOfPlayer(owner) === 'my' && (minMine === null || cluster < minMine)) {
      minMine = cluster;
    }
  }
  if (minMine != null) return minMine < 400 ? 1 : 401;
  return rosterSegmentBase.my ?? clusterSegmentBase() ?? 1;
}

/** 侧别真值判据（2026-10-15 根修）：**玩家身份优先**（owner playerId vs 我方 pid），
 * 段基解码仅作玩家身份缺席时的回落——段基可被学习链污染翻转（见 myClusterBase 注）。 */
function sideOfClusterTruth(cluster: number): 'my' | 'enemy' | 'unknown' {
  const owner = clusterOwner.get(cluster);
  if (owner != null) {
    const s = sideOfPlayer(owner);
    if (s !== 'unknown') return s;
  }
  // ★ 2026-11-14：供给簇（7-9 / 407-409）先判侧——它们不在六战斗槽段内，
  // 旧 `decodeClusterSlot` 一律 null ⇒ 供给宠的施放/阵亡/换人行全部无侧别被丢。
  const supply = decodeSupplyCluster(cluster);
  if (supply) return supply.side;
  return decodeClusterSlot(cluster)?.side ?? 'unknown';
}

/**
 * 簇 id → （侧别，侧内槽位 0 基）——F-80 槽位直解的唯一解码口（2026-10-13 基感知）。
 * 段外簇 id ⇒ null（不猜，L1-019）。
 */
export function decodeClusterSlot(cluster: number): { side: 'my' | 'enemy'; slot: number } | null {
  return decodeClusterSlotWithBase(cluster, normalizeClusterBase(myClusterBase()));
}

/** V53：簇 → 侧别（段判定；不在两侧段内 = unknown；**无段证据 = unknown 不猜**，
 *  与 decodeClusterSlot 的缺省 1 兼容口径有意区分——本函数供显示侧判定，宁缺勿错）。 */
export function sideOfCluster(cluster: number): 'my' | 'enemy' | 'unknown' {
  const base = rosterSegmentBase.my ?? clusterSegmentBase();
  if (base === null) return 'unknown';
  const supply = decodeSupplyCluster(cluster);
  if (supply) return supply.side;
  return decodeClusterSlot(cluster)?.side ?? 'unknown';
}

/**
 * ADR-433 D1：观战闸**暂缓**的我方 playerId（正证位尚未到达）。
 *
 * 事故链（`ledger_1796024449507_925548_1`）：角标误读判 spectate 先到 ⇒ 本闸拦截
 * `setMyPlayerId` ⇒ 随后 `0x3bc` 正证把显示层升为 participate，但被拦的 id **没有重放
 * 入口** ⇒ 整局 `myPlayerId=null`。暂缓 = 正证到达后由 `judgeMyPlayerId` 补写。
 */
let pendingMyPlayerId: { pid: number; via: string } | null = null;

/** V46.4：我方 playerId 统一设置口（判明即持久化；账号级稳定值跨局复用）。 */
function setMyPlayerId(pid: number, via: string): void {
  if (!(pid > 0) || pid === myPlayerId) return;
  // ADR-221 D3/D5（观战身份闸）+ ADR-433 D1（闸前判正证位）：只有「无任何参战正证」时
  // 才拦；`0x3bc`/`0x130b` 任一命中 = 我在打这局，身份判定的 spectate 不得否决本次写入。
  // 未到正证 ⇒ 暂缓（不是丢弃），正证到达后由 judgeMyPlayerId 补写。
  if (getViewMode() === 'spectate' && !hasParticipationPositiveEvidence()) {
    pendingMyPlayerId = { pid, via };
    diagLog(
      'proto-truth',
      `观战闸暂缓（ADR-433 D1：无参战正证）：playerId=${pid}（${via}）——正证到达即补写`,
    );
    return;
  }
  myPlayerId = pid;
  pendingMyPlayerId = null;
  if (getViewMode() === 'participate') {
    try {
      localStorage.setItem('loyshowdown_desktop_assistant.myPlayerId', String(pid));
    } catch { /* 存储不可用 */ }
  }
  diagLog('proto-truth', `我方判定 playerId=${pid}（${via}${getViewMode() === 'participate' ? '' : '；模式未定，暂不持久化'}）`);
}
const listeners = new Set<() => void>();

// ADR-392：角标裁决 → 真值链回写（probe 模块经注册口调用；模块装载时注册一次）。
// 参战裁决的本机登录账号即当前操作主体——setMyPlayerId 内含观战闸 + participate 持久化，
// 陈旧锚点/被污染恢复值由此自愈（下一局开局恢复即正确）。
registerBadgeIdentityApplier((pid) => setMyPlayerId(pid, '角标裁决刷新（ADR-392 新鲜度门）'));
/** 已落痕的判定/名单签名（防每 3s 刷屏，仅变化时打一行）。 */
let lastRosterSignature = '';
/** V52：技能池累积摘要签名（变化才记）。 */
let lastPoolDigest = '';
/** 供给区变更留痕去重（creature 每帧到达，只在构成变化时打一行）。 */
let lastSupplyDigest = '';
/** V52：双方真值构建摘要签名（变化才记）。 */
let lastTruthDigest = '';
/** V52：注入失败留痕去重（同消息只记一次）。 */
const injectFailLogged = new Set<string>();

/**
 * V53：引擎注入器注册口（依赖倒置）——feed 不能反向 import mirror（mirror→feed 单向，
 * 防循环）；由 mirror 在模块加载时注入 wasm 真函数（静态导入 `battleApplyProtocolTruth`，
 * V52 实机定案：feed 动态 import '@web/wasm/battleCore' 拿到的是**门面模块**，旧版门面
 * 漏转发 battle_apply_protocol_truth ⇒ 注入从上线起从未执行）。未注册 = wasm 属主窗口未加载。
 */
let engineInjector: ((payloadJson: string) => string) | null = null;
export function registerEngineInjector(fn: ((payloadJson: string) => string) | null): void {
  engineInjector = fn;
}
/** 注入后刷新引擎视图（`battle_current_snapshot`）——真值注入只改会话内部态、不产快照，
 *  旧实现注入后 `engineSnapshot` 仍是注入前视图 ⇒ 面板阵亡/HP 漏显（2026-10-18 实机）。 */
let engineSnapshotRefresher: (() => void) | null = null;
export function registerEngineSnapshotRefresher(fn: (() => void) | null): void {
  engineSnapshotRefresher = fn;
}
/** 出招累计的去重键（`index:ordinal:skillId`；回合切换清空）。 */
const seenCastKeys = new Set<string>();

/** V50：未收录技能 id 的屏显外留痕（每 id 一次；习得表补录素材面）。 */
const unknownSkillIdsLogged = new Set<number>();
function logUnknownSkillIdOnce(id: number): void {
  if (unknownSkillIdsLogged.has(id)) return;
  unknownSkillIdsLogged.add(id);
  diagLog('proto-truth', `技能 id ${id} 未收录于习得表/图鉴（屏显已收敛为「技能（未收录）」；此行 = 补录素材）`);
}
/** 出招累计所属回合（`turnHint` 变化即视为新回合，清空）。 */
let castTurn: number | null = null;

/** ADR-452 S2-c：旧壳/无快照时的空侧真值（字段完整、全部 unknown）。 */
function emptySideTruth(): ProtocolSideTruth {
  return {
    activeCluster: 0,
    activeName: '',
    skillNames: [],
    skills: [],
    playerId: 0,
    rosterNames: [],
    rosterForms: [],
    activeSlot: -1,
    activeForm: '',
    formByName: {},
    hpByName: {},
    levelByName: {},
  };
}

/**
 * ADR-452 S2-c：**Rust 快照 → 消费面投影**（名单/出战/阵亡/HP 的唯一读路径）。
 *
 * 技能面仍沿用 TS 账本（S3 再下沉）；这里只覆盖 P 层字段，保证消费方不再读
 * `truth.*` 的事件账本仲裁结果。无快照（旧壳/回放 harness）⇒ 返回 legacy `truth`。
 */
export function projectSideTruth(
  snap: TruthSnapshot,
  base: ProtocolSideTruth | null,
  side: 'my' | 'enemy',
  disp: (n: string) => string,
): ProtocolSideTruth {
  const slots = snap.slots?.[side] ?? [];
  const useSnapRoster = slots.some((r) => !!r?.pet?.name);
  const rosterNames = useSnapRoster
    ? Array.from({ length: 6 }, (_, i) => disp(slots[i]?.pet?.name ?? ''))
    : (base?.rosterNames ?? []);
  const rosterForms = useSnapRoster
    ? Array.from({ length: 6 }, (_, i) => (slots[i]?.pet?.form ?? '').trim())
    : (base?.rosterForms ?? []);
  const active = snap.active[side];
  const activeName = active?.confirmed ? disp(active.pet ?? '') : '';
  const activeSlot =
    active?.confirmed && typeof active.slot === 'number' && active.slot >= 0
      ? active.slot
      : -1;
  const activeCluster = active?.confirmed ? active.cluster ?? 0 : 0;
  const formByName: Record<string, string> = {};
  // ★ CORR-RECOG-003（多形态同名 4×卡瓦重）：本侧名单同名 >1 时按名入表会互相
  // 覆盖（末写代表全部 ⇒ 形态显示随写入序跳变）——歧义名不入 name 单值表；
  // `rosterForms` 逐槽数组原样保留（同源同索引配对，有槽上下文的消费端可用）。
  // 名字唯一时行为与旧版一致。
  const rosterNameCount = new Map<string, number>();
  for (const n of rosterNames) {
    if (n) rosterNameCount.set(n, (rosterNameCount.get(n) ?? 0) + 1);
  }
  for (let i = 0; i < 6; i += 1) {
    const n = rosterNames[i];
    const f = rosterForms[i];
    if (n && f && (rosterNameCount.get(n) ?? 0) === 1) formByName[n] = f;
  }
  const hpByName: Record<string, { hp: number; hpMax: number }> = {};
  for (const h of snap.hp) {
    if (h.side !== side || !(h.hpMax > 0)) continue;
    const n = disp(h.pet);
    if (n) hpByName[n] = { hp: h.hp, hpMax: h.hpMax };
  }
  const hasSnapHp = Object.keys(hpByName).length > 0;
  // ADR-452 S3：已确认技能面（Rust SkillFaceLedger）优先；prior/inferred 不覆盖。
  // ADR-454 D4/D6：只按 `(side, activeCluster)` 命中——同名双宠不再串面，cluster 未知即无面。
  const face = activeCluster > 0 ? selectConfirmedSkillFace(snap.skillFaces, side, activeCluster) : null;
  /**
   * ★ ADR-544 D3（2026-12-25 实机）：协议技能栏快照 `face.ids` 混入**非技能栏条目**——
   * 特性（20xxx-xx / 20031400）、通用动作 聚能(7000010)/撞击(7000030)、内部动作码。
   * 旧实现按原 id 透出：展示名变成 `技能#20031400` / `聚能`，且把「4 真实技 + 3 非技能」
   * 计成 7 技面（`[face·source] 簇 6 7 技`）⇒ 观察面虚高、使用率补位被判「面已完整」。
   * 与展示面同一口径剔除后再判完整面（≥4 真实技）。
   */
  const faceSkillIds = face
    ? face.ids.filter((id) => {
        if (id >= 20_000_000 && id < 30_000_000) return false;
        if (id === 7000010) return false; // 聚能（通用动作）
        if (isPlaceholderSkillDisplay(id)) return false;
        const nm = PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? skillById.get(id)?.name ?? '';
        return nm !== '聚能';
      })
    : [];
  const snapSkills: ProtocolSkill[] | null = face && faceSkillIds.length >= 4
    ? faceSkillIds.map((id) => {
        const meta = skillById.get(id);
        const rawName = PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? meta?.name ?? '';
        const name = rawName && rawName !== '？？？' ? rawName : `技能#${id}`;
        return {
          id,
          name,
          type: meta?.type ?? '',
          power: meta?.power ?? 0,
          energyCost: meta?.energyCost ?? 0,
        };
      })
    : null;
  return {
    ...(base ?? emptySideTruth()),
    rosterNames,
    rosterForms,
    rosterFromStarter: new Array(6).fill(false),
    formByName: Object.keys(formByName).length > 0 ? formByName : (base?.formByName ?? {}),
    hpByName: hasSnapHp ? hpByName : (base?.hpByName ?? {}),
    ...(snapSkills
      ? { skills: snapSkills, skillNames: snapSkills.map((s) => s.name) }
      : {}),
    activeName,
    activeSlot,
    activeCluster,
    activeForm: activeName
      ? (formByName[activeName] ?? base?.formByName?.[activeName] ?? '')
      : '',
    activeSource: active?.source ?? 'none',
    activeReason: active?.reason ?? null,
    activeObservedAt:
      active && typeof active.atUsec === 'number' && active.atUsec > 0
        ? Math.round(active.atUsec / 1000)
        : 0,
  };
}

/** 有快照 ⇒ 快照投影；无快照（旧壳/回放 harness）⇒ legacy `truth`。 */
function projectSideTruthFromSnapshot(side: 'my' | 'enemy'): ProtocolSideTruth | null {
  const base = side === 'my' ? truth.my : truth.enemy;
  const snap = truthSnap;
  if (!snap) return base;
  return projectSideTruth(snap, base, side, (n) =>
    n ? resolvePetNameForSide(n, side) : '',
  );
}

/** 读取（mirror/浮窗消费面；ADR-452 S2-c：有快照时读快照投影）。 */
export function getProtocolSideTruth(side: 'my' | 'enemy'): ProtocolSideTruth | null {
  return projectSideTruthFromSnapshot(side);
}

/** 读取全量（操作区/魔法提示用）。 */
export function getProtocolTruth(): Readonly<ProtocolTruth> {
  return truth;
}

/**
 * ADR-099（2026-10-12）：横幅闭集对齐候选集——双方协议技能池 + 敌方观测技，
 * 滤「未收录」回落名（非真实候选，混入拉低对齐质量）。横幅解析层
 * （battleFieldRecognition / bannerWatch）注入 parseBannerText 供技能段最近邻收敛。
 */
export function getBannerSkillCandidates(): string[] {
  const pools: string[][] = [truth.my?.skillNames ?? [], truth.enemy?.skillNames ?? []];
  if (enemyObservedLog.length > 0) pools.push(enemyObservedLog.map((o) => o.name));
  return collectBannerSkillCandidates(pools);
}

/**
 * CORR-RECOG-019（2026-10-12 用户实锤「特性行备选全是技能、特性归属错无法修正」）：
 * 面板修正候选的类别正确源——特性候选（不混技能）+ 魔法候选 + 特性归属收窄。
 */
export function getTraitNameCandidates(): string[] {
  return [...traitNameSet];
}

/** 特性归属收窄：该特性在双方 roster 内的拥有者精灵名（闭集；空 = 无约束退回全名单）。 */
export function getTraitOwnerPets(traitName: string): string[] {
  const owners = traitOwnerIndex.get(nameKey(traitName));
  if (!owners || owners.size === 0) return [];
  const out: string[] = [];
  for (const side of ['my', 'enemy'] as const) {
    for (const nm of truth[side]?.rosterNames ?? []) {
      if (nm && owners.has(nameKey(nm)) && !out.includes(nm)) out.push(nm);
    }
  }
  return out;
}

/** 共鸣魔法名候选（面板魔法行修正——类别正确）。 */
export function getMagicNameCandidates(): string[] {
  return [...new Set(Object.values(MAGIC_NAMES ?? {}))];
}

/**
 * V60（F-30 上局残留根治）：新对局信号（0x3bc）⇒ 真相层整体重置——回合号归 0、
 * 本回合动作桶/已收束动作/施法列表清空、换人交叉状态清空。上一局自动收局只停循环
 * 不重置真相层 ⇒ 新局开局显示上局「回合 16」/旧军师/旧动作（实锤）。由 autoPoller
 * 生命周期监听在每帧 0x3bc 时调用（幂等，跨局触发一次）。
 */
export function resetProtocolTruthForNewGame(): void {
  noteEngineRoundStepped(); // ADR-498 D2 v2：窗口/新鲜标记不跨局
  lastSnapshotHpByKey.clear(); // ADR-498 D2：快照 hp 对比基线不跨局
  // ADR-358：审计发现与待验证期望不跨局（面板缺口随 panelGaps 一并清空）。
  resetPanelSelfAudit();
  // ADR-485：修复自验 verdict/挂起项不跨局。
  resetFixVerification();
  // ADR-359：施放对拍计数随局清零（局级口径，不累计历史）。
  resetPerformParity();
  // ADR-359：逐回合语料的账本归组随局重置（否则新局前几回合会记到上一局 ledgerId）。
  roundFactsLedgerId = null;
  roundFactsIdResolved = false;
  roundFactsResolving = false;
  roundFactsBuffer.length = 0;
  pendingForcedSwitch.length = 0;
  detachWindow = null;
  lastInjectDetachActive = false;
  syncInvariantChecks = 0;
  syncInvariantMisses = 0;
  syncInvariantSample = '';
  // ADR-221 D2：模式三态机随局复位（证据 + 手动锁定都只对本局有效）。
  resetViewModeForNewBattle();
  // ADR-225 S-P1-b：角标探测配额与上局判定随新局清（每局至多一次裁决）。
  resetIdentityProbeForNewBattle();
  truth = { ...truth, roundNo: 0, roundActions: [], casts: [], pendingUnattributed: [], speedObservation: null, statStages: { my: [], enemy: [] } };
  // ★ 2026-11-14（ADR-345 回放闸·连局污染实锤）：**名单层随局清空**——`truth.my/enemy`
  //（rosterNames/skillNames/出战位）与 `starterNames` 旧值跨局存活，在新局 roster/seed
  // 到达前的窗口被读取 ⇒ 上一局队伍泄进本局面板（回放连续多局复现 crossSide 69 条、
  // 单局 0 条；实机同进程连打多局同样暴露）。名单本就该每局从空重建（0x3bc/0x1316
  // 到达即填），清空与「开局态」一致；消费端对 null/空名单已有 creature/seam 兜底链。
  truth.my = null;
  truth.enemy = null;
  starterNames = { my: [], enemy: [] };
  // ADR-448 L0：技能面选源/身份碰撞审计去重随新局清（同一碰撞在新局可再取证一次）。
  lastSkillFaceAuditSig.clear();
  seenIdentityCollisions.clear();
  skillFaceSideRejects = 0;
  lastPoolKeyAudit.clear();
  // 供给区随局清（displayOnly 行是本局 roster 专属；跨局存活=名单串档同族）。
  supplyPets.my = [];
  supplyPets.enemy = [];
  supplyFromCreatures.my = [];
  supplyFromCreatures.enemy = [];
  lastSupplyDigest = '';
  supplyClusterToName.clear();
  // ★ ADR-423 D1/D2：实际伤害账 / 能力矩阵随局清（本局事实；Rust 侧同口径清，防轮询间隙残留）。
  damageLedgerTotal = 0;
  damageLedgerLatest.clear();
  damageLedgerPairs = [];
  damageLedgerResolvedNames.clear();
  protocolCapability = null;
  protocolCapabilityKey = '';
  // ★同批第二根（连局把「我方组判成敌方」的机制）：`myPlayerIdRestored` 是**进程级 once**
  //——第一局恢复过锚后，后续局不再走「跨局持久化恢复」分支 ⇒ 每局只靠白名单交集判定，
  // 在多组 roster（两个对手 id + pid0 组）且首个到达组非我方时选错组 ⇒ 敌名单=我方队
  //（回放第 4 局实锤 [机幕方舟…利灯鱼]）。每局重置判定态：锚仍在 localStorage，
  // 恢复分支会在本局首个 roster 到达时立即读回正确值（每局幂等）。
  myPlayerId = null;
  myPlayerIdRestored = false;
  // ADR-433 D1：暂缓的写入随局失效（迟到的上局正证不得把 id 补进新局）。
  pendingMyPlayerId = null;
  statBuffStacks.clear();
  activeEffectsByPet.clear();
  // ADR-198：协议 buff 账随新局清（Rust 侧同口径 reset；此处防两端轮询间隙残留）。
  protocolBuffPets = [];
  protocolBuffsRaw = '';
  // ADR-171：机制缺口台账只反映本局（新局重新累积，避免旧局 id 污染覆盖率）。
  unmappedEffectLedger.clear();
  lastFaintBySide.my = '';
  lastFaintBySide.enemy = '';
  // 2026-10-20（F-166）：技能栏/出战实例映射随新局清（跨局 pet_id 不复用，防张冠李戴）。
  skillBarByCluster.clear();
  skillBarEntityUnresolvedLogged.clear();
  // ADR-473 诊断批：原始技能栏 slots 随新局 / 会话重置清（与技能栏账本同生命周期）。
  skillBarRawSlotsByCluster.clear();
  visionSevenSkillClaim = null;
  lastDeathUnconfirmedSig = '';
  activeCreatureEntity.my = null;
  activeCreatureEntity.enemy = null;
  activeDynamicSkills.my = { name: '', ids: [] };
  activeDynamicSkills.enemy = { name: '', ids: [] };
  // 出战名覆盖值随新局清（旧实现只清技能栏 / 出战实例，浮窗实例的覆盖值会跨局残留）。
  clearActivePetOverride('my');
  clearActivePetOverride('enemy');
  battleCreaturesSig = '';
  // 2026-10-15 进化显示覆盖随会话清（进化是本局形态表现，不跨局；别名表仍跨局存活）。
  evolvedDisplayNames.clear();
  evolutionInferred.clear();
  for (const k of ['magic', 'switch', 'trait', 'skill', 'faint', 'buff'] as const) roundBuckets[k] = [];
  // ADR-094：Rust 回合状态机一并重置（全清含守卫与 hint 追踪——TS 旧实现跨局残留
  // lastFinalizedRound/lastTurnHint 是 F-72⑤「回合 0」循环的结构土壤，此处根治）。
  if (roundAssembler) {
    try {
      roundAssembler.reset();
    } catch (e) {
      logRoundBridgeIssue(`回合状态机重置失败：${String(e)}`);
    }
  }
  for (const key of [...actionSeen]) { if (!key.startsWith("mg:")) actionSeen.delete(key); } // F-71: magic去重键跨回合保留
  castSeenKeys.clear();
  seenCastKeys.clear();
  // ADR-210：横幅证据只对本局有意义（跨局复用会把上一局横幅挂到新局行上）。
  resetBannerEvidence();
  pendingPerformRows.length = 0; // F-183：归属重试队列不跨局
  castReplayLastAt.clear(); // F-83：重放窗口随新局清（开局爆发期是主战场）
  castRetryAttempts.clear(); // ADR-350 D：重试预算随新局清
  recentCastIdAtBySide.my.clear();
  recentCastIdAtBySide.enemy.clear();
  recentCastIdAtBySide.unknown.clear();
  castReplayLogged = false;
  lastCastPetBySide.my = undefined;
  lastCastPetBySide.enemy = undefined;
  // V64：簇名映射一并清——簇号区间(1-6/401-406)每局复用，旧局昵称/种名不得跨局存活
  //（昵称优先级翻转依赖 prevNames，不清这里会把上局名字带进新局）。
  clusterToName.clear();
  // ADR-178：实例锚随簇表一并清（簇号区间每局复用，禁跨局残留）。
  clusterToEntity.clear();
  // 2026-11-06 实机（迪莫第 4 技「寒风吹」被写成上一局的「气泡」）：**簇级技能面三表
  // 也必须随新局清**。`clusterEquippedIds`（f25 槽 1..4）以簇号 1..6 为键、簇号每局复用，
  // 不清 ⇒ 新局首帧在「本局 f25 尚未到达」的窗口里读到的仍是上一局的 4 技，
  // 而它会被当作「协议携带面」（长度 ≥4 即通行）整面写进引擎，覆盖掉本局正确面。
  // 取证：该局全部 raw 帧里 7050180（气泡）出现 0 次、7090290（寒风吹）出现 15 次；
  // 而 7050180 在**上一局**的 raw 里出现 7 次 ⇒ 跨局残留实锤。
  // `noteProtocolBattleEpoch` 的复位依赖「epoch 变化」，而 epoch 在每个采集会话内从 1
  // 起算 ⇒ 相邻两局同为 1 时该路径不触发，本函数是唯一可靠的新局边界。
  clusterSkillIds.clear();
  clusterCastSkillIds.clear();
  // ADR-379：按宠名的施放账本随新对局清（与簇账本同一边界）。
  castSkillIdsByPetName.clear();
  clusterEquippedIds.clear();
  // ADR-359：池帧元信息随局清（否则审计会把上局的池当成「本局协议未下发」的反证）。
  poolFrameMeta.receivedAtMs = 0;
  poolFrameMeta.clusters = [];
  poolFrameMeta.playerIds = [];
  poolFrameMeta.equippedCoverage = 0;
  // ADR-114：creature 形态级身份一并清（entity/form_conf 每局全新；Rust 缓存同步清）。
  battleCreatures = null;
  delete creatureActive.my;
  delete creatureActive.enemy;
  enemyActiveMissingLogged = false;
  starterNames = { my: [], enemy: [] };
  // ADR-132 P0-①：引擎播种槽位映射随局清（播种方（poller）下局重新登记）。
  engineSlotMap = { my: null, enemy: null };
  diagLog('proto-truth', '新对局真相重置（0x3bc）⇒ 回合归 0 / 动作桶 / 施法 / 换人观察 / 簇名映射清空');
}

// ── V64（F-39 正修）：跨窗新对局重置 ────────────────────────────────────────
// 根因（录屏逐帧实证：第二局标题 T4 而浮窗大字「回合13/14」）：主窗与浮窗是**两个
// 独立 webview**，本模块在两侧各有一个实例——V60 的重置只发生在主窗实例（生命周期
// 监听所在），浮窗实例的 truth.roundNo 沿用上一局死值（跨窗模块态不互通，文档第三次）。
// 修法 = 主窗在 0x3bc 时广播 `loy:protocol:new-game`，**每个加载本模块的 webview 实例
// 自行监听并重置自己的本地状态**（幂等；主窗双重重置无害）。
if (typeof window !== 'undefined') {
  void (async () => {
    const { listen } = await import('@tauri-apps/api/event');
    await listen('loy:protocol:new-game', () => {
      resetProtocolTruthForNewGame();
      // ADR-473 复核（2026-12-13）：跨窗路径原先漏了这一步——浮窗实例的簇映射
      // （clusterToEntity / clusterToName / clusterOwner 等）跨局残留到新局名单帧重建；
      // 主窗边界漏斗（applyGameBoundaryCommon）本就调它，这里对齐（幂等，主窗双重重置无害）。
      resetClusterMaps();
    });
  })().catch(() => {
    /* 非 Tauri 环境（纯浏览器 dev）：无跨窗通道，本地重置仍由主窗监听承担 */
  });
}

/**
 * ADR-217：creature 的**身份名**（形态级、改名无关）。
 *
 * 链：`confId`（creature `.15` = 132c f12）→ 图鉴 `confToName` **优先**；
 * 查不到再退 `petName`（`form_conf` 32 条种子联立）；都空 ⇒ 空串（调用方继续往下回落）。
 * 为什么必须这条链：玩家改名只改帧内 `name`，`.15` 改不掉；而种子只有 32 条（覆盖 5.6%），
 * 旧实现未命中就回落昵称 = 「改名只能首发手改」的机制性根因（ADR-217 §2.2）。
 */
function creatureIdentityName(c: ProtocolBattleCreature | undefined | null): string {
  if (!c) return '';
  const confId = typeof c.confId === 'number' ? c.confId : 0;
  if (confId > 0) {
    const fromConf = confToName.get(confId);
    if (fromConf) return fromConf;
  }
  return (c.petName ?? '').trim();
}

/** ADR-217：creature 的**形态名**（conf 优先，种子 `formName` 兜底；空串 = 未知/单形态）。 */
function creatureFormName(c: ProtocolBattleCreature | undefined | null): string {
  if (!c) return '';
  const confId = typeof c.confId === 'number' ? c.confId : 0;
  if (confId > 0) {
    const fromConf = confToForm.get(confId);
    if (fromConf) return fromConf;
  }
  return (c.formName ?? '').trim();
}

/**
 * 本局协议名单（首发浮窗槽位口径；槽序 = 簇升序）。
 * 优先 0x132c 全量名单（12 只，含敌方），退回 0x3bc 白名单（我方 6 只，敌方常缺——
 * CORR-RECOG-001 大师以下敌方不可见）。两源皆空 ⇒ 空数组（消费端走视觉兜底）。
 */
export function getProtocolLineupNames(side: 'my' | 'enemy'): string[] {
  // ADR-452 S2-c：显示/播种名单的唯一源 = Rust 快照 slots（槽位已由 reducer 仲裁）。
  // TS 事件账本只在旧壳无快照时兜底（显式 legacy）。
  const snapSlots = truthSnap?.slots?.[side];
  if (snapSlots && snapSlots.some((r) => !!r?.pet?.name)) {
    return snapSlots.map((r) =>
      r?.pet?.name ? resolvePetNameForSide(r.pet.name, side) : '',
    );
  }
  const t = side === 'my' ? truth.my : truth.enemy;
  const roster = t?.rosterNames ?? [];
  const starter = side === 'my' ? starterNames.my : starterNames.enemy;
  // 接缝白名单仅作**末位兜底**（浮窗链路上恒空，见 starterNames 注释）。
  const wl = side === 'my' ? getRecognitionWhitelist().my : getRecognitionWhitelist().enemy;
  const fromSeam = (wl ?? []).map((pair) => pair[0]).filter(Boolean);
  // V42c（2026-09-23 实机「首发 12 只都有，浮窗还显示 3 个未知」）：补足口径 = 槽位
  // 全覆盖优先（任何窗口可读）。**2026-10-13 用户拍板反转名字优先级**：0x132c 物种/
  // 形态名优先、0x3bc 昵称仅兜底（见下）——昵称优先是「显青霜≠真翠顶夫人」/名字来回
  // 跳的根源；形态变更后物种名随 confId 自动跟上。
  const out: string[] = [];
  // 2026-10-13 用户拍板「显示按照实际的精灵名称显示而不是昵称」：**0x132c 物种/形态
  // 名优先**（形态变更后 confId→图鉴名自动跟上），昵称仅逐槽兜底（保 6 格覆盖）。
  // 同时改逐槽对齐（旧「去重集合」会挤位——面板槽位错格家族来源之一）。
  // 反 V42c 旧口径（0x3bc 昵称优先）——昵称与形态名双源混用正是「显青霜≠真翠顶夫人」
  // 与回合行名字来回跳的根源。
  // ADR-114 P3（2026-10-14）：creature 形态级身份插队——种子物种名（form_conf 联立）
  // 与 132c 同级优先（开局即达，不等结算帧），帧内昵称退居 0x3bc 之前；逐槽对齐
  //（creature 数组序 = 簇序，P0 三局实测）。
  const creatures = side === 'my' ? battleCreatures?.my : battleCreatures?.enemy;
  // 2026-10-21（beta 实机「我方整局变成上一局队伍」护栏）：creature 缓存与当前 0x3bc 名单
  // **零交集** ⇒ 判为上一局残留（或侧别错位），整份不采信，回落本局 roster/首发名。
  // 允许部分交集：进化/改名会让个别槽换名，但同队其余槽仍能对上。
  // 为什么需要：0x132c 未到 / 名单槽为昵称弱源时，本函数会优先取 creature 形态名——
  // 旧实现只要缓存非空就一直采信 ⇒ 上一局 6 只形态名被当成本局名单播种/上屏。
  const starterKeySet = new Set(
    starter
      .map((n) => (n ? nameKey(resolvePetNameForSide(n, side)) : ''))
      .filter(Boolean),
  );
  // ADR-217：交集判据取 **conf 图鉴名 ∪ 帧内名**——改名宠的 conf 名与 0x3bc 昵称必然不交集，
  // 若只用 conf 名会把「本局」误判成「上一局残留」整份丢弃（改名场景恰好全灭）；
  // 帧内名（= 同一玩家昵称）仍是「是否本局」的有效锚，两者任一命中即采信。
  const creatureNameKeys = (creatures ?? [])
    .flatMap((c) => [
      nameKey(resolvePetNameForSide(creatureIdentityName(c).trim(), side)),
      nameKey(resolvePetNameForSide((c?.name ?? '').trim(), side)),
    ])
    .filter(Boolean);
  const creaturesTrusted =
    starterKeySet.size === 0 || creatureNameKeys.some((k) => starterKeySet.has(k));
  if (!creaturesTrusted && creatureNameKeys.length > 0) {
    diagLog(
      'proto-truth',
      `creature 名单丢弃（${side}）：与 0x3bc 名单零交集（缓存=【${((creatures ?? []).map((c) => creatureIdentityName(c) || c?.name || '').filter(Boolean)).slice(0, 6).join('、')}】）——疑上一局残留`,
    );
  }
  // 2026-10-19（进化后名单仍旧名）：出战槽以 **creature 当前形态名** 优先——0x132c 名单在
  // 局中不会因进化重发，roster 物种名是开局形态；creature wrapper 的 form_conf/ petName 才是
  // 进化后的当前形态。旧实现让非 weak 的 roster 名压过 creature 名 ⇒ 名单/头像/技能键全旧。
  const activeSlotNow = t?.activeSlot ?? getTruthActiveInfo(side)?.slot ?? -1; // ADR-444 D1.3：Rust 投影
  // ★ ADR-364：槽位自证取块（揭示序数组 ≠ 槽序，见 creatureSlotLookup）。
  const creatureAt = creatureSlotLookup(creatures).at;
  // ★ 2026-11-14 局12：**开局阵容（0x1316）优先**——协议自带游戏真名。
  // 本版本协议没有 0x132c 名单帧（局12 整局缺失），旧链条只能 conf→图鉴名反查：
  // 实锤把协议明写的「双光马」（conf 3062003/图鉴 3063）显示成图鉴名「白金独角兽」。
  // 真名是协议事实，优先级高于一切反查；仍过 resolvePetNameForSide 让用户手动修正生效。
  const enterRows = (() => {
    const enter = getEnterLineup();
    if (!enter) return [] as Array<{ petId: number | null; name: string; confId: number | null }>;
    return side === 'my' ? enter.my : enter.enemy;
  })();
  // ★ 2026-12-25（实机「春岚鸟开局识别错 ⇒ 后续全乱」）：0x3bc/接缝白名单是**位置序**
  // 不是槽序——敌方名单只拿到部分名字（本局仅 1 名[岚鸟]，用户确认**并非隐藏局**）时，
  // 必须经 enter 行 petId 归槽；旧链 `starter[i]` 把唯一名字读给槽 0，再叠上 creature
  // 归位的槽 5 ⇒ 同一只岚鸟占两槽、引擎播种两只同名。
  const starterBySlot = starterNamesBySlot(starter, enterRows);
  // ★ ADR-364：enter 行按 petId 段地板定槽（行序 = 揭示序 ≠ 槽序；局25 敌方 enter 仅
  // 1 行 petId=403 ⇒ 旧 `enterRows[i]` 把 2 号槽的名字读给 0 号槽）。
  const enterAtSlot = (i: number) =>
    enterRows.find((r) => {
      const pid = typeof (r as { petId?: number }).petId === 'number' ? (r as { petId?: number }).petId as number : 0;
      return pid > 0 && pid - (pid < 400 ? 1 : 401) === i;
    });
  for (let i = 0; i < 6; i += 1) {
    // 2026-10-14 实机批 item1（「手动改青霜→翠顶夫人，开局仍显青霜，回合1-2 才恢复」）：
    // 名字入口统一过 resolvePetName（ADR-105 既定口径）——开局 132c 未到时 creature/昵称
    // 兜底位是**裸帧名**，未过别名 ⇒ 手动修正开局不生效、等 clusterToName 链接管才恢复。
    const species = resolvePetNameForSide(roster[i] ?? '', side).trim();
    // F-85 晚批 #2（2026-10-16 实机「首发面板还是昵称青霜」定因）：0x132c 缺席期 rosterNames
    // 被 0x3bc 昵称兜底占位（build().rosterFromStarter），旧链条让昵称短路 creature 形态级
    // ⇒ 2026-10-13「物种名优先」拍板在局中实际失效。昵称槽降为弱源：让位 creature 形态级
    //（0x1316 首发确认帧即达 6 只 / 131a 每帧含我场上 1 只），仍作末位兜底保 6 格覆盖。
    const speciesWeak = t?.rosterFromStarter?.[i] === true;
    // ADR-217：命名链第一优先 = creature `.15`（图鉴 conf）→ 图鉴名——改名改不掉、开局即达。
    // 种子联立 `petName`（32 条 form_conf）降为第二优先，帧内昵称退到末位。
    // ★ ADR-364：取块按 clusterId 槽位自证（`creatures[i]` 数组下标 = 揭示序 ⇒ 串位/重复）。
    const slotCreature = creatureAt(i);
    const creatureSpecies = creaturesTrusted
      ? resolvePetNameForSide(creatureIdentityName(slotCreature) ?? '', side).trim()
      : '';
    const creatureNick = creaturesTrusted
      ? resolvePetNameForSide(slotCreature?.name ?? '', side).trim()
      : '';
    const nick = resolvePetNameForSide(starterBySlot[i] ?? '', side).trim();
    const preferCreature = i === activeSlotNow && creatureSpecies !== '';
    // 开局阵容真名（0x1316）压过所有反查；缺席该槽才走旧链。
    const enterName = resolvePetNameForSide(enterAtSlot(i)?.name ?? '', side).trim();
    // ★ 2026-11-14 局12 修正（用户截图实证）：**图鉴/conf 名优先于协议 name 字段**。
    // 证据：conf 3063 协议 `0x1316.name` = 「双光马」，而游戏内精灵卡标题是「白金独角兽」
    // ——姓名/形态名与物种名是两回事，玩家看到的、要核对的是**物种名**（图鉴名）。
    // 上一批把 `enterName` 放首位导致面板显示「双光马」、与游戏卡不符（用户判「精灵错」）。
    // 现口径：species(conf→图鉴) 优先；协议 name 仅在 conf 缺失（未知宠/新宠无图鉴条目）时兜底。
    // ★ ADR-364（局25 实机「敌方的精灵都变成罗隐了」定因二）：弱源昵称**让位** creature
    // 形态名——旧链 `… || species || creatureSpecies || …` 让 speciesWeak 槽的昵称在
    // 第二跳就复活（「罗隐」其实是翠顶夫人的玩家昵称，按 2026-10-13「显示实际精灵名称
    // 而不是昵称」拍板应显图鉴物种名）。现序：出战槽 creature 当前形态 → 强源名单名 →
    // creature 形态名 → 0x1316 真名 → creature 帧内昵称 → 弱源昵称兜底 → 0x3bc 昵称。
    out.push(
      (preferCreature ? creatureSpecies : speciesWeak ? '' : species)
        || creatureSpecies
        || enterName
        || creatureNick
        || species
        || nick,
    );
  }
  if (out.every((n) => !n)) {
    // 无任何名单线索：白名单是位置序（尤其敌方仅 1 名），无 enter 槽位证据时留空
    // （未揭示不猜，L1-019）；有 0x1316 enter 行时按真实槽位落位。
    return mergeSeamNamesBySlot(out, fromSeam, enterRows);
  }
  // 缺格（名单未齐）最后用接缝白名单按**真实槽位**补（只补空槽，不按数组下标）。
  return mergeSeamNamesBySlot(out, fromSeam, enterRows);
}

/**
 * 本局协议名单的**形态名**（与 [`getProtocolLineupNames`] **逐槽对齐**，空串 = 该槽形态未知）。
 *
 * 用途（用户口径 2026-09-23）：首发面板 12 槽显示「小头像 + 精灵名 + 形态名」，
 * 多形态精灵可点击改形态 ⇒ 开局即带入**形态级**阵容（引擎播种/样本标签同为形态级）。
 * 形态源 = 0x132c confId 反查（局中快照；首发窗口内可能尚未到 ⇒ 该槽为空，消费端可手选）。
 */
export function getProtocolLineupForms(side: 'my' | 'enemy'): string[] {
  // ADR-452 S2-c：形态名单读 Rust 快照 slots（与名字逐槽同源；簇/实体键控 ⇒
  // 同名多形态逐槽保真，是多形态局的首选路径）。
  const snapSlots = truthSnap?.slots?.[side];
  if (snapSlots && snapSlots.some((r) => !!r?.pet)) {
    return snapSlots.map((r) => (r?.pet?.form ?? '').trim());
  }
  const t = side === 'my' ? truth.my : truth.enemy;
  const byName = t?.formByName ?? {};
  // ADR-114 P3：creature 逐槽形态名（种子联立 form_conf → 多形态家族才有值）补 132c
  // 未到前的开局窗口——槽序与名单一致（簇序）；132c 已到的槽以既有 byName 为准。
  // ADR-217：creature 侧形态名改由 **conf（.15）→ 图鉴 formName** 优先，种子 `formName` 兜底。
  const creatures = side === 'my' ? battleCreatures?.my : battleCreatures?.enemy;
  // ★ ADR-364：形态取块同样按 clusterId 槽位自证（数组下标 = 揭示序 ⇒ 形态串位）。
  const creatureAt = creatureSlotLookup(creatures).at;
  // 2026-11-14 局12：开局阵容（0x1316 f21 形态级 conf）→ 图鉴 formName 优先（结构键，免疫名字漂移）。
  const enter = getEnterLineup();
  const enterRows = enter ? (side === 'my' ? enter.my : enter.enemy) : [];
  const names = getProtocolLineupNames(side);
  // ★ CORR-RECOG-003（多形态同名 4×卡瓦重）：`formByName` 是「名 → 形态」单值表，
  // 同名多形态互相覆盖（写入序末者代表全部）⇒ 按名取形态对多形态**必错**。
  // 判据：该名在本侧名单出现 >1 次 ⇒ 按名不可定形态，跳过 byName（留空由消费端
  // 手选/走逐槽源），只在名字唯一时采信（单形态名行为与旧版逐字节一致）。
  const nameCount = new Map<string, number>();
  for (const n of names) {
    if (n) nameCount.set(n, (nameCount.get(n) ?? 0) + 1);
  }
  let ambiguousLogged = '';
  return names.map((n, i) => {
    // ★ ADR-364：enter 行按 petId 段地板定槽（同 getProtocolConfForSlot 口径）。
    const row = enterRows.find((r) => {
      const pid = typeof (r as { petId?: number }).petId === 'number' ? (r as { petId?: number }).petId as number : 0;
      return pid > 0 && pid - (pid < 400 ? 1 : 401) === i;
    });
    const conf = row?.confId ?? null;
    const fromEnter = conf != null ? confToForm.get(conf) ?? '' : '';
    if (fromEnter) return fromEnter;
    if (n && (nameCount.get(n) ?? 0) > 1) {
      // 同名多形：byName 不可用；逐槽 creature 源仍可定形态，缺席则如实留空（L1-019）。
      const fromCreatureAmb = creatureFormName(creatureAt(i));
      if (!fromCreatureAmb && ambiguousLogged !== `${side}:${n}`) {
        ambiguousLogged = `${side}:${n}`;
        diagLog('proto-truth', `形态按名不可定（${side}）：「${n}」本侧同名多形态 ×${nameCount.get(n)}——跳过名映射，逐槽源缺席留空（可手选）`);
      }
      return fromCreatureAmb;
    }
    return byName[n] || creatureFormName(creatureAt(i)) || '';
  });
}

/**
 * ADR-293：该侧 6 槽的**随机位标记**（与 [`getProtocolLineupNames`] 同序同长）。
 *
 * 判据 = `0x132c` 名单行 `formConfId`(f11) == 20000000 哨兵（`isRandomFormConf` 单点）；
 * `0x132c` 没有 `pet_type`，故本函数**不推断属性**（属性由 0x1316 randomSlots 单独上报）。
 * 槽序取簇内序号（`decodeClusterSlot`），侧别取玩家身份（`sideOfPlayer`，优先于簇段）。
 *
 * 只有展示消费（结算快照 → 战报卡角标）；**不参与**统计口径（ADR-233 聚合在服务端）。
 */
export function getProtocolLineupRandomFlags(side: 'my' | 'enemy'): boolean[] {
  const flags: boolean[] = [false, false, false, false, false, false];
  for (const [playerId, rows] of playerRoster) {
    if (sideOfPlayer(playerId) !== side) continue;
    for (const row of rows) {
      const slot = decodeClusterSlot(row.cluster)?.slot;
      if (typeof slot !== 'number' || slot < 0 || slot >= flags.length) continue;
      if (isRandomFormConf(row.formConfId)) flags[slot] = true;
    }
  }
  return flags;
}

/**
 * ADR-302 D1：我方随机位**属性**（0x1316 `PetData.pet_type`=3 随机 → `param`=unitType）。
 *
 * 与 [`getProtocolLineupRandomFlags`]（0x132c 哨兵 = 槽序真值）互补：属性只在局内缓存
 * （0x1316 init slots）里有，结算帧没有 ⇒ 缺席 = null（不猜）。**协议源**（L1-020 红线）。
 * 返回 `slot → unitType`（空 Map = 未观测到 0x1316 / 旧壳命令缺席，不上报不猜测）。
 */
export async function fetchMyRandomSlotUnitTypes(): Promise<Map<number, number | null>> {
  const out = new Map<number, number | null>();
  try {
    const raw = await invoke<string>('assistant_protocol_battle_init_slots');
    if (!raw) return out;
    const parsed = JSON.parse(raw) as { my?: unknown };
    if (!Array.isArray(parsed?.my)) return out;
    for (const item of parsed.my) {
      const o = item as { slot?: unknown; confId?: unknown; petType?: unknown; unitType?: unknown };
      const isRandom = o?.petType === 3 || isRandomFormConf(o?.confId);
      if (!isRandom) continue;
      const slot = typeof o?.slot === 'number' ? o.slot : null;
      if (slot === null || slot < 0 || slot > 5) continue;
      out.set(slot, typeof o?.unitType === 'number' ? o.unitType : null);
    }
  } catch {
    // 命令缺席（旧壳）/ 未观测到 0x1316 ⇒ 属性未知，不上报不猜测（L1-019）。
  }
  return out;
}

/**
 * **confId 确证名单**（V42k）：`0x132c` 的 `confId` 是**物种/形态级** id，玩家改不了它；
 * 而 `0x3bc` 的 name 是**显示名（可被玩家任意改）**——玩家把 A 改成 B 的名字时，
 * 只看名字会**静默判错**（还会带错队伍配置）。故：
 * - 返回该侧 confId 反查出的名字集合（**可确证的真值**；roster 未到 ⇒ 空 = 无法确证）；
 * - 消费端用它做「名字是否可疑」的判据：名字不在集合里 ⇒ 名字不可信（以 confId 名称为准）。
 */
/**
 * 同一进化族判定（2026-11-14 局12）。
 *
 * 用途：出战名与名单名不一致但其实是**同一只的不同形态/阶段**时（如「小独角兽」→
 * 「白金独角兽」、改名宠、随机位实形态），消费端不得把它当成「名单外的另一只」再追加一格
 * （实机：敌方同时出现小独角兽与白金独角兽，且白金独角兽被塞到第 7 格）。
 *
 * 判据（只认图鉴静态联立，不猜）：两个名字都命中 petFamilyByName 且 family 相同 ⇒ true；
 * 任一未收录/空 ⇒ false（不会因此误合并不同宠）。
 */
export function samePetFamily(a: string, b: string): boolean {
  const ka = nameKey(a);
  const kb = nameKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const fa = petFamilyByName.get(ka);
  const fb = petFamilyByName.get(kb);
  return !!fa && !!fb && fa === fb;
}

export function getProtocolConfirmedNames(side: 'my' | 'enemy'): string[] {
  const t = side === 'my' ? truth.my : truth.enemy;
  const rosterNames = t?.rosterNames ?? [];
  // 2026-11-14 局12：0x132c 缺席时（本版本常态，局12 整局无该帧）用 **0x1316 开局阵容真名**
  // 兜底——它是协议事实（不是昵称、不是图鉴反查），足以支撑「名单是否可信 / 引擎播种」判据。
  if (rosterNames.every((n) => !n)) {
    const enter = getEnterLineup();
    const rows = enter ? (side === 'my' ? enter.my : enter.enemy) : [];
    const names = rows.map((r) => r.name).filter(Boolean);
    if (names.length > 0) return names;
  }
  return rosterNames;
}

/** 订阅真值更新（返回退订）。 */
export function onProtocolTruthUpdated(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/**
 * 确保轮询已启动（幂等；**任意窗口可调**——overlay 是独立 webview，其模块态与主窗不互通，
 * 浮窗自身也要启一次，否则 `getProtocolTruth()` 恒空）。
 */
export function ensureProtocolTruthFeed(): void {
  startProtocolTruthFeed();
}

/** 启动轮询（幂等）。 */
export function startProtocolTruthFeed(): void {
  if (started) return;
  started = true;
  void (async () => {
    try {
      const [skills, catalog] = await Promise.all([loadSkillCatalog(), loadPetCatalog()]);
      // ★ ADR-367：图鉴原名快照——装载末尾据此构建「旧名 → 正名」反向索引
      //（7050 段图鉴错位重名/旧名在带入配置与使用率统计里仍在流通，见 canonSkillName）。
      const catalogNameById = new Map<number, string>();
      for (const s of skills) {
        if (typeof s.id === 'number' && s.name) catalogNameById.set(s.id, s.name);
      }
      for (const s of skills) {
        if (typeof s.id === 'number' && s.name) {
          skillById.set(s.id, {
            name: s.name,
            type: s.type ?? '',
            power: typeof s.power === 'number' ? s.power : 0,
            energyCost: typeof s.costBase === 'number' ? s.costBase : 0,
            // P4（ADR-097）：先手观测门控用——迅捷/先手技回合不得作速度观测
            priority: typeof s.priority === 'number' ? s.priority : 0,
            category: typeof s.category === 'string' ? s.category : undefined,
            // ADR-105：效果命名推断素材（「自己获得物攻+100%」→物攻提升）
            description: s.description ?? '',
          });
        }
      }
      // ★ 2026-11-14（局14 实机取证）：我方 1248 个携带槽里 **66 槽（5.3%）图鉴没有行**
      // （聚能/狂欢开始/取念/羽化加速…）、**29 槽（2.3%）名称口径不一致**（7070290 官方
      // 「过山车」vs 图鉴「相位移动」）。下游按「表里有行」与**名字**判真 ⇒ 这些槽被丢出
      // 技能面或 power=0 ⇒ 「技能不对 / 这一槽没有伤害预估」。
      // 这里补上**游戏自身**的战斗表（`SKILL_CONF` 导出，1988 行）：缺行补齐，已有行的
      // 威力/属性/能耗/先手以游戏当前配置为准（图鉴导出可能落后一个版本）。
      // ⚠️ 名称不在此覆盖：显示名仍走 `PROTOCOL_BUILTIN_SKILL_NAMES`（官方名基线 + 占位过滤）。
      try {
        const gameConf = await seedDataSource.loadGameSkillConf();
        const stats = mergeGameSkillConf(skillById, gameConf);
        // ★ ADR-357：记下 SKILL_CONF 的**名称权威**（ADR-349 单一真相源）——后续别名表
        // 「正名」步必须让它；名字不一致即审计留痕（局20 旧热更表把 7020420 映成
        // 「噩梦纠缠」而 SKILL_CONF=「冲撞」就是这条缺口的实锤）。
        if (gameConf?.skills) {
          for (const [idStr, row] of Object.entries(gameConf.skills)) {
            const id = Number(idStr);
            const nm = typeof row?.name === 'string' ? row.name.trim() : '';
            if (Number.isFinite(id) && id > 0 && nm) {
              gameConfNameById.set(id, nm);
              // ★ 2026-11-20（用户「振翅从十个版本前就在提，为什么又犯」）：**协议 id 空间
              // 的显示名一律以当前版本 SKILL_CONF 为准**。旧实现只让别名表里出现过的 id
              // 改名，图鉴 skills.json 的错名（7130330=虫蛊、7070290=相位移动、7120270=腐化、
              // 7200001=大爆炸）只要没进别名表就原样上屏。这里在装载单点覆盖并登记旧名别名；
              // `7999xxx` 是本地配置 id 空间（研发代号/调试名），显式排除（沿用 V48 口径）。
              const LOCAL_ID_SPACE_FLOOR = 7_999_000;
              const cur = skillById.get(id);
              if (id < LOCAL_ID_SPACE_FLOOR && cur && cur.name && cur.name !== nm) {
                skillById.set(id, { ...cur, name: nm });
                pendingNameAliases.push([cur.name, nm]);
              }
            }
            // ADR-358：**声明式强制离场索引**——官方 desc 引用 `desc_id=1003`（脱离：
            // 「精灵离场，并选择队伍里一只其他精灵替换入场」）。方向解析在纯函数里（可单测）。
            const desc = typeof row?.desc === 'string' ? row.desc : '';
            const dir = parseForcedSwitchDirection(desc);
            if (dir && Number.isFinite(id) && id > 0) {
              declaredForcedSwitch.set(id, dir);
              if (isCounterGated(desc)) counterGatedForcedSwitch.add(id);
            }
          }
        }
        if (stats.total > 0) {
          diagLog(
            'proto-truth',
            `技能战斗表（游戏 SKILL_CONF）载入：总 ${stats.total} / 补全 ${stats.filled} / 校正 ${stats.overridden}`,
          );
        } else {
          diagLog('proto-truth', '技能战斗表（游戏 SKILL_CONF）缺失 ⇒ 仅图鉴表（旧部署/未同步）');
        }
      } catch (e) {
        diagLog('proto-truth', `技能战斗表载入失败（忽略，回落图鉴表）：${String(e)}`);
      }
      // V47：技能 id 习得表（协议 77xxxxx 共鸣衍生段 / 200xxx 装备段——图鉴 584 条外）。
      // 仅补图鉴**未收录**的 id（图鉴为准，别名只填空）；数据由实机记录对账产出，
      // 维护见 docs/data/skill_id_alias.md。加载失败静默（回退【技能{id}】编号显示）。
      try {
        // ADR-212：改走 seedDataSource——覆盖层优先（ADR-207 热更缓存），失败回退
        // `/data/` 打包副本。桌面与 Android **共读同一份** id→名权威表，不再各存一套。
        const aliasDoc = await seedDataSource.loadSkillIdAlias();
        if (aliasDoc) {
          // ADR-404：应对触发通道的**结构化**来源（`_policy` ④：显示按游戏原名含「应对！X」，
          // 归属按 `counterPairs` 归一到基础技能）。与原名前缀判据取并集冻结进伤害观测行。
          counterSkillIds.clear();
          for (const idStr of Object.keys(aliasDoc.counterPairs ?? {})) {
            const id = Number(idStr);
            if (Number.isFinite(id) && id > 0) counterSkillIds.add(id);
          }
          // 特性 id→名：既入分类集合，也入名字表（2026-11-10 报错 64：名字此前被丢弃，
          // 特性行只能显示「特性（未收录#id）」）。候选集合同步补名字供修正弹层使用。
          let traitFilled = 0;
          for (const [idStr, name] of Object.entries(aliasDoc.traits ?? {})) {
            const id = Number(idStr);
            if (!Number.isFinite(id) || id <= 0) continue;
            traitIds.add(id);
            const clean = typeof name === 'string' ? name.trim() : '';
            if (clean) {
              traitNameById.set(id, clean);
              traitNameSet.add(clean);
              traitFilled += 1;
            }
          }
          if (traitFilled > 0) {
            diagLog('proto-truth', `特性名表就绪：${traitFilled} 条 id→名（未收录特性行不再降级为编号）`);
          }
          // ADR-277（2026-11-04）：**同名自动桥**——协议 id 与图鉴 id 是两套空间
          // （实证：协议 `7150360`「试飞」 vs 图鉴 `7999146`「试飞」），别名表只给了名字、
          // 没给数值 ⇒ 上屏后威力/能耗恒 0，伤害预估按名匹配才勉强能算。
          // 规则：别名补的 id 若与**图鉴某条同名**，直接复用该条元数据（type/power/cost/
          // priority/description）；找不到同名才落空壳。新赛季新增同类无需手工填数值。
          const metaByName = new Map<
            string,
            { name: string; type: string; power: number; energyCost: number; priority: number | null; description?: string }
          >();
          for (const m of skillById.values()) {
            const k = skillNameKey(m.name);
            if (!k || k === '？？？' || metaByName.has(k)) continue;
            metaByName.set(k, m);
          }
          // V48 表完整性闸（用户 2026-09-27 纠偏「一个 id 只能对应一个名」）：凡出现在
          // `unresolved`（冲突/未确证）的 id **一律不采纳**——即使同时被写进 aliases 也
          // 以 unresolved 为准（防用猜测污染显示）。表内自身冲突在此被结构性拦下。
          const blocked = new Set(Object.keys(aliasDoc.unresolved ?? {}));
          // ★ 2026-11-14 局12（用户「过山车纠正多少次还识别成相位移动」）：**官方名接管**。
          //
          // `_policy` ① 早已拍板：唯一名字基线 = 当前版本 pak SKILL_CONF（协议 id 空间），
          // 但本模块旧注释仍写「图鉴为准，别名只填空」——代码落后于政策，后果实锤：
          // 图鉴 skills.json 在 7070xx 段错位重名（7070250=铁蒺藜 实为 7070240；
          // 7070280=排气 实为 7070260；**7070290 与 7070270 都叫「相位移动」**，
          // 而 SKILL_CONF 的 7070290 = 过山车、7070270 = 相位移动）⇒ 协议帧发 7070290
          // 时面板把「过山车」显示成「相位移动」，且 7999184（我方配置 id 空间）根本对不上。
          //
          // 口径：**只对协议 id 空间（< 7_999_000）**用 SKILL_CONF 名覆盖图鉴名；
          // `7999xxx` = 本地配置 id 空间（teams.json 用），别名表在该段混入内部调试名，
          // 覆盖会引入「加尔临时用」这类脏名 ⇒ 显式排除。数值（威力/能耗/系别）仍取图鉴，
          // 本步只正名（L1-019：名与值分源，各取权威表）。
          const LOCAL_ID_SPACE_FLOOR = 7_999_000;
          let renamed = 0;
          const renamedSample: string[] = [];
          // ★ ADR-357：**SKILL_CONF 名是权威**（ADR-349）——别名表与它冲突时以 SKILL_CONF
          // 为准并审计留痕（旧实现别名无条件覆盖 ⇒ 局20 「噩梦纠缠」压住「冲撞」）。
          let confConflicts = 0;
          const confConflictSample: string[] = [];
          for (const [idStr, name] of Object.entries(aliasDoc.aliases ?? {})) {
            const id = Number(idStr);
            if (!Number.isFinite(id) || id <= 0 || id >= LOCAL_ID_SPACE_FLOOR) continue;
            const clean = typeof name === 'string' ? name.trim() : '';
            if (!clean || clean === '？？？') continue;
            const canon = gameConfNameById.get(id);
            if (canon && canon !== clean) {
              confConflicts += 1;
              if (confConflictSample.length < 6) confConflictSample.push(`${id}:别名「${clean}」vs SKILL_CONF「${canon}」`);
              // ★ ADR-367：冲突别名即「旧名」——暂存，收尾过同名歧义防护后入反向索引。
              pendingNameAliases.push([clean, canon]);
              continue; // 保留 SKILL_CONF 名
            }
            const cur = skillById.get(id);
            if (!cur || cur.name === clean) continue;
            skillById.set(id, { ...cur, name: clean });
            renamed += 1;
            if (renamedSample.length < 6) renamedSample.push(`${id}:${cur.name}→${clean}`);
          }
          if (confConflicts > 0) {
            diagLog(
              'proto-truth',
              `技能名权威冲突 ${confConflicts} 条：以 SKILL_CONF 为准、别名不覆盖（${confConflictSample.join(' / ')}）`,
            );
          }
          if (renamed > 0) {
            diagLog(
              'proto-truth',
              `技能名按 SKILL_CONF 正名 ${renamed} 条（协议 id 空间；示例 ${renamedSample.join(' / ')}）`,
            );
          }
          let filled = 0;
          let skipped = 0;
          let bridged = 0;
          for (const [idStr, name] of Object.entries(aliasDoc.aliases ?? {})) {
            const id = Number(idStr);
            if (blocked.has(idStr)) {
              skipped += 1;
              continue;
            }
            if (Number.isFinite(id) && id > 0 && name && !skillById.has(id)) {
              // 别名补条：优先复用同名图鉴元数据；否则 priority = null（未知，元数据不齐）
              // ——先手观测门控按严格 ===0 判，null 视为不可观测（未知迅捷技不可当 0 用）。
              const twin = metaByName.get(skillNameKey(String(name)));
              if (twin) {
                skillById.set(id, { ...twin, name: String(name) });
                bridged += 1;
              } else {
                skillById.set(id, { name, type: '', power: 0, energyCost: 0, priority: null });
              }
              filled += 1;
            }
          }
          // **人工认定覆盖层**（_policy ③：overrides 覆盖 aliases/pak 并留痕）——最后应用，
          // 优先级最高。2026-10-31 用户实机「眩晕回合显示【赋予效果用技能】」：aliases 把
          // 7000012..7000139 统一折成占位名，而 7000012 其实是真实技能「等待」，只能由
          // overrides 逐条翻案（旧实现只读 aliases、overrides 从未被消费）。
          // ADR-277：覆盖名同样走同名桥（prev 无元数据时补数值）。
          //
          // **2026-11-10 收口（「先发制人显示成假寐」根因）**：overrides 与图鉴是**两套
          // id 空间**（refimpl/pak 基线 vs 图鉴），数值撞号的 id 含义不同。旧实现无条件覆盖
          // 图鉴名 ⇒ id 7020970（图鉴=先发制人，威力 55）被改名为「假寐」，而数值仍留
          // 55，面板出现「假寐 + 基础 55」的混合行（15 条实锤）。现口径与 aliases 对齐：
          // **只填空（图鉴无此 id）**；图鉴已有的 id 冲突进 conflicts 留痕、不改名。
          let overridden = 0;
          let overrideBlocked = 0;
          for (const [idStr, name] of Object.entries(aliasDoc.overrides ?? {})) {
            const id = Number(idStr);
            if (!Number.isFinite(id) || id <= 0 || !name) continue;
            // 只填空：图鉴已有该 id ⇒ 图鉴是数值与名字的单一真相源，别名表不得改写
            //（冲突不是"更准的人工认定"，而是两套 id 空间撞号，见上）。
            if (skillById.has(id)) {
              overrideBlocked += 1;
              continue;
            }
            const nextName = String(name).trim();
            if (!nextName) continue;
            const twin = metaByName.get(skillNameKey(nextName));
            skillById.set(
              id,
              twin ? { ...twin, name: nextName } : { name: nextName, type: '', power: 0, energyCost: 0, priority: null },
            );
            overridden += 1;
          }

          diagLog(
            'proto-truth',
            `技能习得表就绪：补 ${filled} 条图鉴外技能名（其中 ${bridged} 条经**同名桥**取到图鉴数值）`
              + `${skipped > 0 ? `（另有 ${skipped} 条因冲突/未确证未采纳）` : ''}`
              + `；人工认定覆盖 ${overridden} 条（overrides）`
              + `${overrideBlocked > 0 ? `；**${overrideBlocked} 条 overrides 与图鉴 id 撞号已忽略**（两套 id 空间，图鉴为准）` : ''}`,
          );
        }
      } catch { /* 表缺失/解析失败：静默回退编号显示 */ }
      // ★ ADR-367：名字级正名反向索引收尾——图鉴原名/最终行名与正名不一致的全部入表
      //（实锤：7070290 图鉴「相位移动」→ SKILL_CONF「过山车」；官方基线名优先）。
      // **同名歧义防护（L1-019）**：旧名若本身是某 id 的正名（7070270 真名就叫
      // 「相位移动」），按名映射会把另一只真技能改错名 ⇒ 该名字不映射、原样保留。
      skillMetaByNameCache = null;
      const canonNames = new Set<string>();
      for (const [id, meta] of skillById) {
        const canon = PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? meta.name;
        if (canon) canonNames.add(nameKey(canon));
      }
      const applyAlias = (oldName: string, canon: string): void => {
        const k = nameKey(oldName);
        if (!k || k === nameKey(canon)) return;
        if (canonNames.has(k)) return; // 同名歧义：不映射
        if (!skillCanonByAlias.has(k)) skillCanonByAlias.set(k, canon);
      };
      for (const [oldName, canon] of pendingNameAliases) applyAlias(oldName, canon);
      for (const [id, meta] of skillById) {
        const canon = PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? meta.name;
        if (!canon) continue;
        const catalogOld = catalogNameById.get(id);
        if (catalogOld && catalogOld !== canon) applyAlias(catalogOld, canon);
        if (meta.name && meta.name !== canon) applyAlias(meta.name, canon);
      }
      for (const fam of catalog) {
        for (const fm of fam.forms) {
          if (fm.gameBaseConfId != null) {
            if (!confToName.has(fm.gameBaseConfId)) confToName.set(fm.gameBaseConfId, fm.petName);
            if (fm.formName && !confToForm.has(fm.gameBaseConfId)) {
              confToForm.set(fm.gameBaseConfId, fm.formName);
            }
          }
          // F-41：学习面/特性面并集入反查索引（同物种多形态取并集——候选面放宽只降精度，
          // 唯一/单侧闸门仍兜底；物种名缺形态后缀 = nameKey 口径）。
          const spKey = nameKey(fm.petName || fam.name);
          // ADR-132 P0-①：图鉴物种名闭集（改名别名登记守卫消费——旧名是物种名则不登记）。
          if (fm.petName) catalogSpeciesNames.add(nameKey(fm.petName));
          if (spKey) {
            const entry = formsBySpeciesKey.get(spKey) ?? { skillIds: new Set<number>(), traitNames: new Set<string>() };
            for (const link of fm.skills ?? []) {
              entry.skillIds.add(link.skillId);
              // CORR-RECOG-020：技能归属闭集反查（skillId → 可学者物种集）。
              const owners = skillOwnerIndex.get(link.skillId) ?? new Set<string>();
              owners.add(spKey);
              skillOwnerIndex.set(link.skillId, owners);
            }
            if (fm.trait?.name) entry.traitNames.add(nameKey(fm.trait.name));
            if (fm.leaderTraitName) entry.traitNames.add(nameKey(fm.leaderTraitName));
            // 2026-10-14 状态栏特性族：展示名联立（`宠名|形态名` 精确 + 宠物名回落；
            // 同名多形态特性不同时取首形态——展示级近似，登记状态栏口径注）。
            if (fm.trait?.name && fm.petName) {
              const tKey = `${fm.petName}|${fm.formName ?? ''}`;
              if (!traitByNameAll.has(tKey)) traitByNameAll.set(tKey, fm.trait.name);
              if (!traitByNameAll.has(fm.petName)) traitByNameAll.set(fm.petName, fm.trait.name);
            }
            // ADR-217：图鉴 trait id 全集 + id→名（300xxx 段唯一名字来源；见 catalogTraitIds）。
            // 2026-12-25：同步补 traitNameById（别名表 traits 无 300xxx 段）——cast 展示与
            // 进化推断（inferEvolutionFromTrait）读它出特性名。
            if (fm.trait?.id) {
              catalogTraitIds.add(fm.trait.id);
              if (fm.trait.name && !catalogTraitNameById.has(fm.trait.id)) {
                catalogTraitNameById.set(fm.trait.id, fm.trait.name);
              }
              if (fm.trait.name && !traitNameById.has(fm.trait.id)) {
                traitNameById.set(fm.trait.id, fm.trait.name);
              }
            }
            formsBySpeciesKey.set(spKey, entry);
            // CORR-RECOG-019（2026-10-12）：特性归属闭集反查——特性名 → 拥有者物种集。
            // 用户口径「特性的归属通常只会是那几只精灵」⇒ 明显归属错在生成侧自动纠正
            //（恰一候选时）/修正候选按拥有者收窄，不再呈现离谱归属。
            for (const tn of [fm.trait?.name, fm.leaderTraitName]) {
              if (!tn) continue;
              const tKey = nameKey(tn);
              const owners = traitOwnerIndex.get(tKey) ?? new Set<string>();
              owners.add(spKey);
              traitOwnerIndex.set(tKey, owners);
              traitNameSet.add(tn.trim());
              // 2026-10-15 进化推断（ADR-114 A3）：特性→形态映射 + 宠→家族。
              const arr = traitToForms.get(tKey) ?? [];
              if (fm.petName && !arr.some((x) => x.petName === fm.petName)) {
                arr.push({
                  petName: fm.petName,
                  family: fam.name,
                  // 2026-11-02：首领形态标记——进化链顶点，**不可再被进化之力进化**
                  //（用户实机：雪影冰灵已是首领化形态，仍被补行「使用了进化之力」）。
                  isLord: fm.formType === 'leader',
                });
                traitToForms.set(tKey, arr);
              }
            }
            if (fm.petName) petFamilyByName.set(nameKey(fm.petName), fam.name);
          }
        }
      }
      // 2026-12-14（实机：敌方翠顶夫人被显示成罗隐）：**别名表自愈**——图鉴物种名闭集就绪后，
      // 逐条剔除「键本身是图鉴物种名」的脏别名（别名语义 = 昵称→物种名；物种名→物种名来自
      // 人工修正缺守卫的旧写入，如 2026-11-13「翠顶夫人→罗隐」）。清完落盘，存量污染自动失效。
      {
        let prunedAliases = 0;
        for (const [k, v] of [...petNameAliases]) {
          if (!catalogSpeciesNames.has(nameKey(k))) continue;
          if (nameKey(k) === nameKey(v)) continue;
          petNameAliases.delete(k);
          prunedAliases += 1;
          diagLog(
            'proto-truth',
            `别名表自愈：剔除脏别名「${k}」→「${v}」（键是图鉴物种名 ⇒ 非昵称，不参与归一）`,
          );
        }
        if (prunedAliases > 0) persistPetNameAliases();
      }
      // 2026-10-15 实机批（280009 显示「浪潮」真因定案）：特性/效果 id（200xxx/280xxx 段）
      // 的权威名在 effectNames.generated——旧显示链（skillById/别名）**不查它** ⇒ 表里
      // 明明是「夺目」却显示成别名表的错误自动名「浪潮」。基名并入 skillById（仅补未收录），
      // 别名观测的 CORR-RECOG-021 异名闸自此可见基名（坏自动名被拦）；人工定案仍最高。
      for (const [id, entry] of EFFECT_NAMES) {
        if (!skillById.has(id) && entry.name) {
          skillById.set(id, { name: entry.name, type: '', power: 0, energyCost: 0, priority: 0, description: '' });
        }
      }
      // ADR-217：图鉴特性名并入（含 300xxx 段 69 个——effect_names / 别名表都没有它们）。
      // 只补未收录：已在 skillById / EFFECT_NAMES 的 id 以既有权威名为准（人工定案最高）。
      for (const [id, name] of catalogTraitNameById) {
        if (!skillById.has(id) && name) {
          skillById.set(id, { name, type: '', power: 0, energyCost: 0, priority: 0, description: '' });
        }
      }
      // CORR-RECOG-020：别名填充后再并入人工定案名（顺序无关——装载/填充谁先谁后都收敛；
      // 人工裁决覆盖别名与图鉴名，V48 unresolved 拦截对已定案 id 解除）。
      applyManualNamesToSkillById();
      catalogsReady = true;
    } catch (e) {
      diagLog('proto-truth', `图鉴/技能表载入失败：${String(e)}`);
    }
    timer = setInterval(() => void poll(), 3000);
    // ADR-452 S2-b：真相变更事件 → 立即拉快照（50ms 合并窗防一帧多事件）；
    // 3s 轮询保留为兜底（事件缺席/旧壳/非 Tauri）。
    void (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        truthUnlisten = await listen('loy:protocol:truth-updated', () => {
          if (truthRefreshTimer !== null) clearTimeout(truthRefreshTimer);
          truthRefreshTimer = setTimeout(() => {
            truthRefreshTimer = null;
            void pollBattleTruthSnapshot();
          }, 50);
        });
      } catch {
        /* 非 Tauri / 旧壳：轮询兜底 */
      }
    })();
    void poll();
    diagLog('proto-truth', '协议真值馈送 V42 启动（名单/技能池/出战/动作/魔法全量轮询）');
  })();
}

export function stopProtocolTruthFeed(): void {
  if (timer !== null) clearInterval(timer);
  timer = null;
  if (truthRefreshTimer !== null) clearTimeout(truthRefreshTimer);
  truthRefreshTimer = null;
  truthUnlisten?.();
  truthUnlisten = null;
  started = false;
}

/**
 * 立即跑一轮协议真值轮询（2026-10-21）。
 *
 * 用途：点球启动主循环时常晚于 0x3bc（事件已错过）——先跑一轮把首发名单/簇名落地，
 * 再让首个引擎播种 tick 取名单，避免「首发名单还没读到就播种、engineSeedAttempted 置位
 * 后整局不再重试」。与定时轮询并发安全：各段读取/状态重建均幂等。
 */
export async function pollProtocolTruthNow(): Promise<void> {
  try {
    await poll();
  } catch {
    /* 单轮失败交给下次定时轮询（不阻断启动） */
  }
}

function notify(): void {
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      /* 订阅者异常不影响主链路 */
    }
  }
}

/** 某 playerId 当前出战精灵名（簇 → 名单名；未知 = 空串）。 */
function activeNameOfPlayer(pid: number): string {
  const t = pid === myPlayerId ? truth.my : truth.enemy;
  if (t?.activeName) return t.activeName;
  for (const [cluster, owner] of clusterOwner) {
    if (owner === pid) return clusterToName.get(cluster) ?? '';
  }
  return '';
}

/**
 * F-41（2026-10-07）：图鉴反查归属（**纯函数**，供 smoke 直测）。
 *
 * 池（0x131a）零命中的技能/特性——敌方首放技能（敌池只随施放累积）与特性段（200xxx
 * 不入池）是常态——在此用「协议名单 12 只 × 图鉴学习面/特性面」反查施放者。证据弱于池
 * （学习面 ≠ 本局携带）⇒ 只采保守裁定：
 * - 唯一命中 ⇒ 精确到精灵；
 * - 多命中但**同侧** ⇒ 只定侧别（pet=''，行文补「我方/敌方」前缀——F-41 主诉）；
 * - **跨侧**歧义 ⇒ 返回 `crossSide=true` 交调用方按回合行动收敛，本函数不猜。
 */
export function attributeByCatalog(
  skillId: number,
  isTrait: boolean,
  traitName: string,
  rosterSides: Array<{ side: 'my' | 'enemy'; names: string[] }>,
  index: Map<string, { skillIds: Set<number>; traitNames: Set<string> }>,
): { side: 'my' | 'enemy' | 'unknown'; pet: string; candidates: number; crossSide: boolean } {
  const tKey = traitName ? nameKey(traitName) : '';
  const candidates: Array<{ side: 'my' | 'enemy'; pet: string }> = [];
  for (const rs of rosterSides) {
    for (const nm of rs.names) {
      if (!nm) continue;
      const entry = index.get(nameKey(nm));
      if (!entry) continue;
      const hit = isTrait
        ? tKey !== '' && [...entry.traitNames].some((t) => t === tKey || t.includes(tKey) || tKey.includes(t))
        : entry.skillIds.has(skillId);
      if (hit) candidates.push({ side: rs.side, pet: nm });
    }
  }
  if (candidates.length === 0) {
    return { side: 'unknown', pet: '', candidates: 0, crossSide: false };
  }
  const sides = new Set(candidates.map((c) => c.side));
  if (sides.size > 1) {
    return { side: 'unknown', pet: '', candidates: candidates.length, crossSide: true };
  }
  const side = [...sides][0];
  const pets = [...new Set(candidates.filter((c) => c.side === side).map((c) => c.pet))];
  return { side, pet: pets.length === 1 ? pets[0] : '', candidates: candidates.length, crossSide: false };
}

/** F-41：图鉴反查裁定留痕（同 skillId 一次；多源对账的「图鉴」票）。 */
function logLearnsetAttributionOnce(
  skillId: number,
  side: 'my' | 'enemy',
  pet: string,
  candidates: number,
): void {
  if (learnsetAttributionLogged.has(skillId)) return;
  learnsetAttributionLogged.add(skillId);
  const name = skillById.get(skillId)?.name ?? `技能${skillId}`;
  diagLog(
    'proto-truth',
    `图鉴反查归属：${isTraitId(skillId) ? '特性' : '技能'}【${name}】#${skillId} → ${side === 'my' ? '我方' : '敌方'}${pet ? ` ${pet}` : ''}（候选 ${candidates}；池零命中）`,
  );
}

/**
 * F-43①（2026-10-07 用户裁定口径）：协议×视觉技能名仲裁。
 *
 * 口径原文：协议的真值在 id，但 id→名之间还有**映射**这一步；映射错了，协议"真值"反而
 * 变成"必假值"。**视觉 OCR 无误时，以视觉为真值**——这正是协议与视觉配合的意义。
 *（实证：机幕方舟放「过山车」，协议 id 7070290 被映射成「相位移动」，两局复现。）
 *
 * 实现：横幅文本经 [`noteBannerCastText`] 提取「使出了X」尾段技能名（容忍 OCR 前缀噪声，
 * 取与图鉴名表**后缀匹配**的最长名）；渲染行动行时若 id 映射名与近 6s 的横幅名**不同** ⇒
 * 以横幅名显示并留痕仲裁行。不改 id 表本身（映射数据修正待对表样本定案后落数据源）。
 */
/**
 * 记录一条横幅施放文本（poller / bannerWatcher 横幅事件驱动）。
 *
 * ADR-210（2026-10-28）：**未匹配到图鉴在册名也留存证据**（`bannerEvidence` 模块）。
 * 旧实现 `if (!best) return` ⇒ 未收录 id 的横幅原文（唯一名字来源）直接丢弃，用户改名时
 * 无从复核。现在 `best=''` 也落证据，供未收录行冻结 + 修正载荷携带；显示侧口径不变
 * （`recentBannerSkillName` 仍只返回在册名——视觉不直填未收录名）。
 *
 * 2026-11-04 修正（横幅证据链三处断裂，见 ADR-276）：
 * 1. **优先吃已对齐名**：横幅解析器（`battleBannerParser.alignSkillName`）已用 ADR-099 闭集
 *    把 OCR 残串收敛到候选名（`会13飞` → `试飞`）。旧实现只用 raw 原文做后缀匹配，
 *    **绕过了自家纠错层** ⇒ 收敛成果白丢。现在 `alignedName` 命中即直接采信。
 * 2. **后缀精确 → 闭集最近邻兜底**：OCR 常把技能名首字吃掉（`会13飞` 不以 `试飞` 结尾），
 *    纯 `endsWith` 必然失配。改为「后缀精确优先 → `fuzzyMatchBest(全量图鉴名)`」，
 *    阈值沿用 ADR-099（0.55 + 领先 0.15），宁缺勿错。
 * 3. **尾段长度上限 12 → 16**：图鉴技能名上限 14 字（生成器 MAX_NAME_LEN），旧上限
 *    会把长名整条丢弃。
 */
export function noteBannerCastText(
  text: string,
  alignedName?: string | null,
  side?: 'my' | 'enemy',
): void {
  const t = text.trim();
  const marker = t.lastIndexOf('使出了');
  if (marker < 0) return;
  let tail = t.slice(marker + 3);
  while (tail.length > 0 && (tail.endsWith('!') || tail.endsWith('！') || tail.endsWith('。'))) {
    tail = tail.slice(0, -1);
  }
  let best = '';
  let tier: BannerNameTier | null = null;
  // ① 解析器已对齐（最可信：候选来自协议当局池 + 闭集最近邻）。
  // 2026-12-28 加门（bannerBackfillGate）：零候选/未命中时解析器会「保持原文」透传——
  // 原文 ≠ 对齐成功。aligned 必须**图鉴在册**才采信（实机反例：OCR 噪声「有1风阳」
  // 覆盖了协议正确名「风隐」，彼时敌方技能面全空、对齐零候选）。
  const aligned = (alignedName ?? '').trim();
  if (alignedNameIsTrusted(aligned, dexHasSkillName(aligned))) {
    best = aligned;
    tier = 'aligned';
  }
  // ② 后缀精确（图鉴全量，取最长名）
  if (!best && tail.length > 0 && tail.length <= 16) {
    for (const meta of skillById.values()) {
      const name = meta.name;
      if (!name || name === '？？？') continue;
      if (tail.endsWith(name) && name.length > best.length) {
        best = name;
        tier = 'exact';
      }
    }
  }
  // ③ 闭集最近邻兜底（首字被吃掉 / 形近误读）：候选 = 图鉴全量在册名。
  if (!best && tail.length >= 2) {
    const pool: string[] = [];
    for (const meta of skillById.values()) {
      const name = meta.name;
      if (name && name !== '？？？' && name.length >= 2) pool.push(name);
    }
    const hit = fuzzyMatchBest(tail, pool);
    if (hit) {
      best = hit.name;
      tier = 'fuzzy';
    }
  }
  // 证据留存无条件执行（提取失败由模块内部判空；tail>16 也照存——名字候选面靠它）。
  // ADR-276 T3：按侧分槽（双方同回合各出一招时互不覆盖）。
  noteBannerEvidence(t, best, side);
  // ④ 行动行**回填**（横幅晚于协议行是物理必然：协议在动画前下发、横幅在动画中显现）。
  // 2026-12-28：回填带证据档位（bannerBackfillGate）——fuzzy 只许给未收录占位行命名。
  if (best && tier) tryPatchRecentSkillRow(best, tail, tier);
}

/**
 * 近窗视觉改名回填（ADR-276 D2）——解决「协议行先推、横幅后到，行文本已冻结」。
 *
 * 为什么必须回填：`pushAction` 首行 `actionSeen.has(key)` 幂等 ⇒ 行一旦推入永不重算，
 * 而 `displayFinal` 只在**推入瞬间**求值。实机证据：1166 条技能行动行仅 23 条进过仲裁，
 * 绝大多数是「协议先到、横幅 0.5~2s 后才出现」的时序缺口。
 *
 * 作用域：仅**未收束的当前回合桶** + **最近 30s 内收束的回合**（更早的行视觉已无证据）。
 * 仅改显示文本（`【旧名】` → `【新名】`），不改 id / 归属 / 统计——与 F-43① 同边界。
 * 每行只回填一次（`visionRecovered` 标记），防后续噪声反复覆盖人工修正。
 *
 * 2026-12-28 加门（bannerBackfillGate.backfillRankOf）：证据分档——fuzzy 兜底命中
 * **只许给未收录占位行命名**，禁止覆盖协议已知名（实机反例：噪声「有1风阳」打穿
 * 「风隐」；同局「2泡的」×2、「合」）。已知名覆盖仅限强证据（aligned/exact）。
 */
function tryPatchRecentSkillRow(name: string, tail: string, tier: BannerNameTier): void {
  const curOf = (line: ProtocolActionLine): string => line.text.match(/【([^】]*)】/)?.[1] ?? '';
  /** 待回填优先级（数值越小越优先；-1 = 不处理）。 */
  const rankOf = (line: ProtocolActionLine): number =>
    backfillRankOf({
      kind: line.kind,
      visionRecovered: line.visionRecovered,
      skillId: line.skillId,
      cur: curOf(line),
      name,
      tier,
    });
  // 候选池 = 当前回合桶 + 最近一个已收束回合（横幅晚于协议行 0.5~2s，此时回合刚收束；
  // 更早的行视觉已无证据，强行回填会拿当前横幅改历史行 —— 归属必错）。
  const candidates: ProtocolActionLine[] = [];
  for (const bucket of Object.values(roundBuckets)) candidates.push(...bucket);
  const lastRound = roundHistory[roundHistory.length - 1];
  if (lastRound) candidates.push(...lastRound.actions);
  if (candidates.length === 0) return;

  // 每次证据只落**一条**（最近的优先）：同批两条横幅若都改，会把 A 的名字写到 B 行。
  const tOf = (line: ProtocolActionLine): number => (typeof line.t === 'number' ? line.t : 0);
  let target: ProtocolActionLine | null = null;
  let targetRank = Number.POSITIVE_INFINITY;
  let targetT = -1;
  for (const line of candidates) {
    const r = rankOf(line);
    if (r < 0) continue;
    const t = tOf(line);
    if (r < targetRank || (r === targetRank && t > targetT)) {
      target = line;
      targetRank = r;
      targetT = t;
    }
  }
  if (!target) return;

  const cur = curOf(target);
  const next = target.text.replace(/【[^】]*】/, `【${name}】`);
  if (next === target.text) return;
  target.text = next;
  target.visionRecovered = true;
  diagLog(
    'proto-truth',
    `视觉回填：rowKey=${target.rowKey} 技能#${target.skillId} 「${cur || '?'}」→「${name}」（尾段「${tail}」）`,
  );
  diagLog('panel', `动作行回填[skill] ${next}`);
  notify();
}

/**
 * F-43①：仲裁查询——近 `ttlMs` 内的横幅**在册**技能名（未匹配/过期 = null）。
 *
 * ADR-276 T3：`side` 给出时只读该侧证据（不回落另一侧——回落 = 拿敌方横幅改我方行）。
 */
function recentBannerSkillName(ttlMs = 6000, side?: 'my' | 'enemy'): string | null {
  const ev = getBannerEvidence(ttlMs, Date.now(), side);
  if (ev === null || ev.name === '') return null;
  return ev.name;
}

/**
 * F-80 · 归属 v5：actor 槽位直解（决策纯函数，smoke 向量锁定）。
 * **v4（2026-10-13 字节级对表定案，推翻 v3）**：0x1324 `f3.f1` = **施放者簇 id**（段空间
 * 1..6/401..406，**每局随机哪侧占低段**，低簇=先手方——0x1324 帧解码 + 用户裁决
 * 「防过载保护=敌方荆棘电环」+ et=13 换人簇号 2→6=火神→荆棘电环（敌方低段）实证）。
 * v3「1..6=我方 / 401..406=敌方」写死侧别 ⇒ **敌先手局全侧翻转**（假换人/侧别乱/
 * 操作挂错名总根因；55 样本零反例因两局恰为我方低段）。解码走 decodeClusterSlot
 * （段基感知：名单簇段 > 段多数派 > 缺省 1=旧口径兼容）。段命中 ⇒ 侧别+宠名同出；
 * 名单缺席/槽名空 ⇒ 侧别仍由段裁定、宠名留空（裸侧别行文）。
 */
export function resolveActorAttribution(
  actorSlot: number | null,
  actorSide: number | null,
  myRoster: string[],
  enemyRoster: string[],
  /** ★ 2026-11-12 局4：施放者 playerId（Rust `f37.f1` 新抽取，>1e8 无歧义）。 */
  actorPlayerId?: number | null,
): { side: 'my' | 'enemy' | 'unknown'; pet: string; source: 'slot' | 'enum' | 'player' | 'none' } {
  // ★ P0（2026-11-12 局4）：**playerId 判侧**——两军对局只有两个 playerId，与 myPlayerId
  // 比对即得侧别，不依赖「簇段空间哪侧占低段」的随机性，是比槽位段解更强的证据。
  // 局4 实测：actorSlot 仅 8.8% 填充、枚举 1/401 更少，而 f37 带 playerId ⇒ 用它能救回大量归属。
  // 只在 myPlayerId 已知时启用（未知则继续走槽位/枚举，保持原行为）。
  if (typeof actorPlayerId === 'number' && actorPlayerId > 0) {
    // 单一实现 = sideByPlayerId（纯函数，单测锁定）；本处只补宠物名。
    const side = sideByPlayerId(actorPlayerId, getMyPlayerId());
    if (side) {
      // 侧别由 playerId 定死；若同帧还带槽位，且槽位解出的侧别一致 ⇒ 用它补宠名。
      let pet = '';
      if (typeof actorSlot === 'number') {
        const dec = decodeClusterSlot(actorSlot);
        if (dec && dec.side === side) {
          const roster = side === 'my' ? myRoster : enemyRoster;
          pet = (roster[dec.slot] ?? '').trim();
        }
      }
      return { side, pet, source: 'player' };
    }
  }
  // 2026-10-13 字节级对表定案（推翻 F-80 v3「1..6=我方/401..406=敌方」写死口径）：
  // actorSlot=簇 id（段空间），每局随机哪侧占低段（低簇=先手方）——敌先手局写死口径
  // 全侧翻转（实机假换人/侧别乱/操作挂错名总根因）。改走 decodeClusterSlot（段基感知）。
  if (typeof actorSlot === 'number') {
    const dec = decodeClusterSlot(actorSlot);
    if (dec) {
      const roster = dec.side === 'my' ? myRoster : enemyRoster;
      return { side: dec.side, pet: (roster[dec.slot] ?? '').trim(), source: 'slot' };
    }
  }
  // 槽位段外（字段路径未命中/异常值）→ 枚举兜底（F-64：1/401 亦为段空间段码——
  // 1=低段侧/401=高段侧，按段基映射侧别；缺省基 1 与旧口径同）。
  if (actorSide === 1 || actorSide === 401) {
    return { side: actorSide === myClusterBase() ? 'my' : 'enemy', pet: '', source: 'enum' };
  }
  return { side: 'unknown', pet: '', source: 'none' };
}

/**
 * ADR-112 防线2 · **归属单点仲裁器**（CORR-RECOG-025 金字塔的归属投影，唯一决策口）。
 *
 * 仲裁序（自高至低，下层禁止覆盖上层，分歧显性化禁静默翻转）：
 * - **P1 `slot`**：actorSlot 槽位直解（协议原始证据）——侧别+宠名定死；
 * - **P4 `manual`**：人工修正——显示层最高、**不动身份**：与 P1 冲突 ⇒ 身份（侧别+宠名）
 *   整体按协议、`conflict=true` 双主张留痕对表；P1 缺席时全量生效（CORR-RECOG-020
 *   传播闸：闭集唯一才全局套用）；
 * - **P3 `pool`/`catalog`/`infer`**：技能池→图鉴反查→侧别推断，仅 P1/P4 缺席时补缺；
 * - **`none`**：挂起 pendingUnattributed（不猜，L1-019）。
 *
 * 决策**纯读**：归属证据与冲突判定集中于此，调用侧只消费结果（禁再散落第二套仲裁序）。
 */
export function resolveAttribution(
  skillId: number,
  seqIndex: number,
  actorSlot: number | null,
  actorSide: number | null,
  myRoster: string[],
  enemyRoster: string[],
  /** ★ 2026-11-12 局4：施放者 playerId（P0 判侧，见 resolveActorAttribution）。 */
  actorPlayerId?: number | null,
): { side: 'my' | 'enemy' | 'unknown'; pet: string; source: AttributionSource; conflict: boolean } {
  const actor = resolveActorAttribution(actorSlot, actorSide, myRoster, enemyRoster, actorPlayerId);
  // ADR-452 S1（L1-020）：视觉零权级——不再用视觉出战名给归属补缺/写 clusterToName。
  const manual = skillId != null ? manualAttribution.get(skillId) : undefined;
  const manualOk = manual != null && attributionPropagatable(skillId, manual.side, manual.pet);
  const decided = arbitrateSlotVsManual(actor, manualOk ? manual : undefined);
  if (decided) return decided;
  // P3 推断链（ownerOfSkill：池→图鉴反查→侧别推断→挂起）。
  const who = ownerOfSkill(skillId, seqIndex);
  return {
    side: who.side,
    pet: who.pet,
    source: who.source ?? (who.side === 'unknown' ? 'none' : 'infer'),
    conflict: false,
  };
}

/**
 * ADR-112 防线2 核心决策（纯函数，smoke 向量锁定）：P1 协议槽位证据 × P4 人工修正的合并。
 *
 * - P1 命中且无有效 P4 ⇒ 按协议（`slot`）；
 * - P1 命中且 P4 一致 ⇒ 协议身份 + 人工补宠名缺席（`slot`）；
 * - P1 命中且 P4 分歧（侧别不一致 / 双方宠名俱在且不同）⇒ **身份整体按协议**、
 *   `conflict=true` 显性化（CORR-RECOG-025：P4 显示层最高但不动身份、禁止静默翻转）；
 * - P1 缺席且 P4 有效 ⇒ 人工全量生效（`manual`）；
 * - 双缺席 ⇒ null（调用侧走 P3 推断链）。
 */
export function arbitrateSlotVsManual(
  actor: { side: 'my' | 'enemy' | 'unknown'; pet: string },
  manual?: { side: 'my' | 'enemy'; pet: string },
): { side: 'my' | 'enemy' | 'unknown'; pet: string; source: AttributionSource; conflict: boolean } | null {
  if (actor.side !== 'unknown') {
    if (!manual) {
      return { side: actor.side, pet: actor.pet, source: 'slot', conflict: false };
    }
    // P4 与 P1 分歧判定：侧别不一致 = 分歧；同侧但双方都有宠名且不同 = 分歧。
    const petClash = !!(manual.pet && actor.pet && manual.pet !== actor.pet);
    if (manual.side !== actor.side || petClash) {
      return { side: actor.side, pet: actor.pet, source: 'slot', conflict: true };
    }
    // 一致：人工可补宠名缺席（显示层补缺，不改身份方向）。
    return { side: actor.side, pet: actor.pet || manual.pet, source: 'slot', conflict: false };
  }
  // P1 缺席 ⇒ P4 人工补缺（传播闸内全量生效）。
  if (manual) {
    return { side: manual.side, pet: manual.pet, source: 'manual', conflict: false };
  }
  return null;
}

/**
 * ADR-257 D4：某只宠**已确认的携带面 id 集**（逐只 f12 优先；否则簇 f25 1..4）。
 * null = 无确认面（调用方不得据此否决归属，保持旧证据链）。
 */
/** ADR-257 D4：变形技（取念/复写/借用）id → 显示名。 */
const SKILL_MORPH_NAMES: ReadonlyMap<number, string> = new Map([
  [7020850, '取念'],
  [7020860, '复写'],
  [7020840, '借用'],
]);

/**
 * ADR-257 D4：施放行变形标注。
 *
 * 判据 = 施放者**已确认携带面**（f25 1..4）包含取念/复写/借用，且本次 skillId 不在该面内
 * （协议报的是变形后的最终技能）。只做显示标注，不改协议真值/引擎/账本/统计/训练。
 * 携带面缺失 / 本次 id 就是变形技 / 特性段 ⇒ 不标注（不猜）。
 */
function morphNoteForCast(skillId: number | null | undefined, actorSlot: number | null | undefined): string {
  if (typeof skillId !== 'number' || typeof actorSlot !== 'number' || actorSlot <= 0) return '';
  const equipped = clusterEquippedIds.get(actorSlot) ?? [];
  if (equipped.length < 2) return '';
  // 2026-11-21（ADR-377 G27-2 附带根修）：`应对！X` = X 的应对触发形态（id = X.id+1），
  // 它**属于携带面里的 X**，不是变形技结果。旧实现只比 id 全等 ⇒ 实机 R15 深蓝鲸
  // 「应对！等价交换(7180211)」被误标「（借用变形）」，而 7180210 就在携带面里。
  const skillNameOf = (id: number): string =>
    PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? skillById.get(id)?.name ?? '';
  if (castMatchesCarried(equipped, skillId, skillNameOf)) return '';
  const morphs = [...new Set(equipped.map((id) => SKILL_MORPH_NAMES.get(id)).filter((n): n is string => !!n))];
  if (morphs.length === 0) return '';
  return `（${morphs.join('/')}变形）`;
}

function equippedIdsForPet(side: 'my' | 'enemy', pet: string): Set<number> | null {
  if (!pet) return null;
  const key = nameKey(resolvePetNameForSide(pet, side));
  const creatures = side === 'my' ? battleCreatures?.my : battleCreatures?.enemy;
  for (const c of creatures ?? []) {
    const keys = [c.petName, c.name].filter((n): n is string => !!n).map((n) => nameKey(resolvePetNameForSide(n, side)));
    if (!keys.includes(key)) continue;
    const ids = (c.carriedSkillIds ?? []).filter((id) => skillById.has(id));
    if (ids.length >= 2) return new Set(ids);
  }
  for (const [cluster, name] of clusterToName) {
    if (nameKey(resolvePetNameForSide(name, side)) !== key) continue;
    const ids = clusterEquippedIds.get(cluster) ?? [];
    if (ids.length >= 2) return new Set(ids);
  }
  return null;
}

/**
 * 技能施放归属：**由「谁带这个技能」反查施放者**（0x131a 池 = 各侧出战精灵的实际技能）。
 * 先查当帧池（= 双方当前出战），再查跨帧累积集（唯一命中才算，多条命中且同侧 = 只定侧别）。
 * 无证据 ⇒ unknown（不猜，L1-019）。F-80 起降为**回落层**（actor 槽位缺席时才走）。
 *
 * ADR-257 D4（2026-11-02）：池命中必须过**携带面**闸——池 `clusterSkillIds` 含 7 技学习面，
 * 学习面内但本局未携带的技能不得当「拥有者」证据（取念/复写/借用变形会命中原持有者的
 * 学习面，旧实现把施放归到原持有者）。已确认携带面（f12/f25）不含该技 ⇒ 跳过该簇；
 * 图鉴反查同理，命中宠携带面不含该技 ⇒ 不具名（只留侧别/挂起）。
 */
function ownerOfSkill(
  skillId: number,
  seqIndex: number,
): {
  side: 'my' | 'enemy' | 'unknown';
  pet: string;
  /** ADR-112 防线2：证据等级（pool=技能池唯一命中 / catalog=图鉴反查 / infer=侧别推断）。 */
  source?: 'pool' | 'catalog' | 'infer';
} {
  // ① 人工归属自愈缓存（用户点过就以用户为准——但 CORR-RECOG-020 传播闸：
  // 仅闭集唯一时全局套用；共享技能（聚能等）修正只活在被改行，不污染未来行）。
  const manual = manualAttribution.get(skillId);
  if (manual && attributionPropagatable(skillId, manual.side, manual.pet)) {
    attributionSelfHealHits += 1;
    return { side: manual.side, pet: manual.pet };
  }
  // ② V53 三修：casterId 快路径**已移除**——f2 语义被用户手动记录证伪（晒太阳/飞羽两例），
  // 派生挂起待 0x1324 滚动帧离线对表。敌方施放 → unknown ⇒ 进待点选队列（用户点一次自愈）。
  const hits: number[] = [];
  for (const [cluster, set] of clusterSkillIds) {
    if (!set.has(skillId)) continue;
    // ADR-257 D4：池含学习面 7 技；已确认携带面不含该技 ⇒ 不作为「拥有者」证据。
    const equipped = clusterEquippedIds.get(cluster);
    if (equipped && equipped.length >= 2 && !equipped.includes(skillId)) {
      continue;
    }
    hits.push(cluster);
  }
  if (hits.length === 0) {
    // F-41（2026-10-07）第二证据层：图鉴学习面/特性面 × 协议名单 12 只反查——敌池随施放
    // 才累积、特性段不入池，池零命中是常态而非例外。唯一/单侧才采信；跨侧歧义沿池路径
    // 同款「本回合尚未行动的一侧」收敛；都无证据才挂起用户点选（不猜，L1-019）。
    if (catalogsReady) {
      const rosterSides = [
        { side: 'my' as const, names: (truth.my?.rosterNames ?? []).map((n) => n.trim()).filter(Boolean) },
        { side: 'enemy' as const, names: (truth.enemy?.rosterNames ?? []).map((n) => n.trim()).filter(Boolean) },
      ];
      if (rosterSides.some((r) => r.names.length > 0)) {
        const isTrait = isTraitId(skillId);
        const attr = attributeByCatalog(
          skillId,
          isTrait,
          skillById.get(skillId)?.name ?? '',
          rosterSides,
          formsBySpeciesKey,
        );
        if (attr.side !== 'unknown') {
          // ADR-257 D4：图鉴反查只证明「学习面里有」，不证明「本局携带」。
          // 命中宠有已确认携带面且不含该技 ⇒ 不具名（变形/复制技防误归原持有者）。
          const equipped = attr.pet ? equippedIdsForPet(attr.side, attr.pet) : null;
          if (equipped && equipped.size >= 2 && !equipped.has(skillId)) {
            if (!learnsetAttributionLogged.has(skillId)) {
              learnsetAttributionLogged.add(skillId);
              diagLog(
                'proto-truth',
                `图鉴反查否决（ADR-257）：技能 #${skillId} 学习面命中 ${attr.side === 'my' ? '我方' : '敌方'} ${attr.pet}，但其携带面不含该技（可能为取念/复写/借用变形）⇒ 只留侧别`,
              );
            }
            return { side: attr.side, pet: '', source: 'catalog' };
          }
          logLearnsetAttributionOnce(skillId, attr.side, attr.pet, attr.candidates);
          return { side: attr.side, pet: attr.pet, source: 'catalog' };
        }
        if (attr.crossSide) {
          // ADR-094：acted 标记直读 Rust 快照（单一真相源；TS 不再自持副本）。
          const acted = roundActedState();
          if (!acted.my && acted.enemy) {
            logLearnsetAttributionOnce(skillId, 'my', '', attr.candidates);
            return { side: 'my', pet: activeNameOfPlayer(myPlayerId ?? -1), source: 'catalog' };
          }
          if (acted.my && !acted.enemy) {
            logLearnsetAttributionOnce(skillId, 'enemy', '', attr.candidates);
            return { side: 'enemy', pet: '', source: 'catalog' };
          }
        }
      }
      // F-43②（2026-10-07 用户裁定：协议×视觉配合口径）：0x131a 池 = 我方全队技能集
      //（V53 两局实锤）⇒ 我方池就绪时，**非特性技**的池零命中只可能是敌方施放（敌池随
      // 施放才累积；特性段 200xxx 不入池故不适用本推断——我方特性触发同样零命中）。
      // 敌方首放技能从此带「敌方」前缀并计入行动标记（回合闭合不再被卡死 = F-43④ 半边）。
      if (!isTraitId(skillId) && mySidePoolReady()) {
        if (!learnsetAttributionLogged.has(skillId)) {
          learnsetAttributionLogged.add(skillId);
          const nm = skillById.get(skillId)?.name ?? `技能${skillId}`;
          diagLog('proto-truth', `池就绪侧别推断（F-43②）：技能【${nm}】#${skillId} → 敌方（我方全队池在册未含 ⇒ 敌方施放）`);
        }
        return { side: 'enemy', pet: '', source: 'infer' };
      }
    }
    // 协议/池都给不出归属 ⇒ **挂起给用户点选**（不猜；用户选完自愈）
    if (!pendingUnattributed.some((p) => p.skillId === skillId)) {
      pendingUnattributed.push({
        skillId,
        name: skillById.get(skillId)?.name ?? `技能${skillId}`,
      });
    }
    return { side: 'unknown', pet: '' };
  }
  const sides = new Set(hits.map((c) => sideOfPlayer(clusterOwner.get(c) ?? -1)));
  // 唯一簇 ⇒ 精确到精灵；多簇同侧 ⇒ 只定侧别（精灵名按该侧出战名给，无则空）
  if (hits.length === 1) {
    const c = hits[0];
    const side = sideOfPlayer(clusterOwner.get(c) ?? -1);
    return { side, pet: clusterToName.get(c) ?? '', source: 'pool' };
  }
  if (sides.size === 1) {
    const side = [...sides][0];
    const owner = [...clusterOwner.entries()].find(([, pid]) => sideOfPlayer(pid) === side)?.[1];
    return { side, pet: owner !== undefined ? activeNameOfPlayer(owner) : '', source: 'pool' };
  }
  // 两侧都可能（同技能跨侧）⇒ 按「本回合尚未行动的一侧」收敛，否则不猜
  void seqIndex;
  // ADR-094：acted 标记直读 Rust 快照（单一真相源；TS 不再自持副本）。
  const actedCross = roundActedState();
  if (!actedCross.my && actedCross.enemy) return { side: 'my', pet: activeNameOfPlayer(myPlayerId ?? -1), source: 'infer' };
  if (actedCross.my && !actedCross.enemy) return { side: 'enemy', pet: '', source: 'infer' };
  return { side: 'unknown', pet: '' };
}

/** playerId → 侧别（未判定 = unknown；不猜）。 */
function sideOfPlayer(pid: number): 'my' | 'enemy' | 'unknown' {
  if (myPlayerId === null) return 'unknown';
  return pid === myPlayerId ? 'my' : 'enemy';
}

/**
 * F-43②：我方池就绪判定——我方玩家名下 ≥3 簇带非空技能集（0x131a 池 = 我方全队口径，
 * V53 两局实锤）。就绪 ⇒ 非特性技的池零命中可断为敌方施放（唯一剩余来源）。
 */
function mySidePoolReady(): boolean {
  let owned = 0;
  for (const [cluster, skills] of clusterSkillIds) {
    if (skills.size > 0 && sideOfPlayer(clusterOwner.get(cluster) ?? -1) === 'my') {
      owned += 1;
      if (owned >= 3) return true;
    }
  }
  return false;
}

/**
 * V50 名单回退：0x132c 缺席时以 0x3bc 首发名单 + 簇槽序数学填 `clusterToName`。
 * 只填缺失簇（0x132c 物种名优先）；首名/后名均为玩家昵称口径（V42j），如实兜底。
 * 首次生效留痕一次（诊断面：掉线局/局末局的名单来源可判）。
 */
let clusterNameFallbackLogged = false;
function fillClusterNamesFromStarter(): number {
  if (starterNames.my.length === 0 && starterNames.enemy.length === 0) return 0;
  // ADR-217：簇名兜底必须与名单链同源——**creature conf 名优先**，昵称末位。
  // 为什么：`getProtocolLineupNames` 已改显示 conf 真名，若簇名仍填昵称，则血量/能量/
  // 阵亡/施放归属全按昵称建键、名单行按真名建键 ⇒ 改名对局出现「面板真名 / 回合行动昵称」
  // 的键分裂（HP 也挂不到名册行）。两侧同源 = 改名后整链一致。
  const identityOf = (side: 'my' | 'enemy', slot: number): string => {
    const creatures = side === 'my' ? battleCreatures?.my : battleCreatures?.enemy;
    // ★ ADR-364：簇名回填同按 clusterId 槽位自证（数组下标 = 揭示序 ⇒ 簇名串位）。
    const fromConf = creatureIdentityName(creatureSlotLookup(creatures).at(slot)).trim();
    if (fromConf) return nameKey(resolvePetName(fromConf));
    const raw = (side === 'my' ? starterNames.my : starterNames.enemy)[slot];
    return raw ? nameKey(resolvePetName(raw)) : '';
  };
  let filled = 0;
  for (const [cluster, pid] of clusterOwner) {
    if (clusterToName.has(cluster)) continue;
    const slot = cluster >= 401 ? cluster - 401 : cluster - 1;
    if (slot < 0 || slot > 5) continue;
    const side = sideOfPlayer(pid);
    if (side === 'unknown') continue;
    // ADR-132 P0-①：名字入口统一过 resolvePetName（昵称/旧名 → 规范名）——首发修正别名
    // 登记后，本兜底填簇不再把裸昵称（青霜）写进簇名表（「动作行=翠顶夫人 / 印记=青霜」
    // 分裂的半面色源）。
    const nm = identityOf(side, slot);
    if (nm) {
      clusterToName.set(cluster, nm);
      filled += 1;
    }
  }
  // V53：**双侧全段**按段槽序回退填名——此前只填 clusterOwner 键（池帧缺个别簇 ⇒ 那个簇
  // 永远无名，实锤「我方 使用了【腐蚀酸液】」无精灵名行）；敌方段同理。段基 = clusterOwner
  // 多数派；无键（池未到）不填（不猜）。0x132c 到达后以物种名覆盖。
  const base = clusterSegmentBase();
  if (base !== null) {
    const enemyBase = base === 401 ? 1 : 401;
    for (let slot = 0; slot < 6; slot += 1) {
      const myCluster = base + slot;
      if (!clusterToName.has(myCluster)) {
        // ADR-132 P0-①：resolvePetName 过表（同上——昵称不落簇名）；ADR-217：conf 真名优先。
        const nm = identityOf('my', slot);
        if (nm) {
          clusterToName.set(myCluster, nm);
          filled += 1;
        }
      }
      const enemyCluster = enemyBase + slot;
      if (!clusterToName.has(enemyCluster)) {
        const nm = identityOf('enemy', slot);
        if (nm) {
          clusterToName.set(enemyCluster, nm);
          filled += 1;
        }
      }
    }
  }
  if (filled > 0 && !clusterNameFallbackLogged) {
    clusterNameFallbackLogged = true;
    diagLog(
      'proto-truth',
      `名单回退生效：0x132c 缺席，以 0x3bc 首发名单+簇槽序填簇名 ${filled} 只（0x132c 到达后以物种名覆盖；名字可能为玩家昵称）`,
    );
  }
  return filled;
}

/** 技能名归一（ADR-277 同名桥用：去零宽/空白；**不剥括号**——技能名里的括注是名字一部分）。 */
function skillNameKey(n: string): string {
  return (n ?? '').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, '').trim();
}

/** 名字归一（白名单/roster 比对：去形态后缀括号与空白）。 */
function nameKey(n: string): string {
  // 2026-10-13：清零宽字符（U+200B~U+200D/U+FEFF——协议名单实测混入 U+200B，
  // 「​​霹雳迪迪」与「霹雳迪迪」key 不同 ⇒ 头像/roster/带入全匹配不上）；\s 不含零宽。
  return n
    .replace(/[​-‍﻿]/g, '')
    .replace(/（.*）$/, '')
    .replace(/\s+/g, '')
    .trim();
}

/**
 * CORR-RECOG-019（2026-10-12 用户口径「特性的归属通常只会是那几只精灵，明显的特性归属
 * 错误不该呈现」）：特性归属闭集校正——特性名反查拥有者集，claimed 已是拥有者则原样；
 * 否则在双方 roster 内**恰一**拥有者 ⇒ 直接归位（含 claimed 为空的补全）；多候选/无
 * 候选不动（歧义交人工修正，不猜）。
 *
 * **2026-10-13 口径收窄（P3 不覆盖 P0）**：用户定案「协议是准确的不会出错的，如果协议
 * 有条件变成真值一定是以协议为准」+ 领域事实（特性可在其他精灵的回合触发、银月狼王可
 * 偷对手特性）⇒ 协议槽位给出的触发者是真值，**闭集拥有者≠触发者**，两者不是一回事。
 * 本函数降为**仅补缺**：claimed 缺失时才归位，claimed 非缺失一律原样（调用侧保证）。
 */
function correctTraitOwner(traitName: string, claimed: string): string {
  const owners = traitOwnerIndex.get(nameKey(traitName));
  if (!owners || owners.size === 0) return claimed;
  if (claimed && owners.has(nameKey(claimed))) return claimed;
  const cands: string[] = [];
  for (const side of ['my', 'enemy'] as const) {
    for (const nm of truth[side]?.rosterNames ?? []) {
      if (nm && owners.has(nameKey(nm)) && !cands.includes(nm)) cands.push(nm);
    }
  }
  return cands.length === 1 ? cands[0] : claimed;
}

/**
 * 侧别判定（我方 playerId）：**ADR-080 手动 ID 锚点（最高优先）** > 跨局持久化恢复 >
 * 白名单我方 ∩ roster 玩家分组（主判）> 敌方白名单命中取反（副判）。
 * **无证据即返回 null**（不猜，L1-019）；手动锚点未命中 = 显式告警后照走启发式。
 */
/**
 * 2026-11-20（用户「敌方的场上精灵总是滞后」）：**已判身份必须随本局证据复核**。
 *
 * 实机账本 `ledger_1795162710631_191992_1`：`assistant_own_identity.json` 残留
 * `907128850`（另一账号），本局实际两组 = 604988215 / 738627582。旧实现「roster 未到先
 * 采用持久化值」后，`judgeMyPlayerId` 顶部 `myPlayerId !== null` 直接 return，整局不再
 * 复核 ⇒ 我方 604988215 的换人/补位全被判成敌方 ⇒ 敌方出战位被写成我方宠名、滞后。
 *
 * 判据：有 **2 组以上**证据（0x132c roster 或 0x131a clusterOwner）时，当前 id 必须属于
 * 其中一组；证据不足（只有一组/还没到）时保留现状，不猜。
 */
function currentIdentityStillValid(): boolean {
  if (myPlayerId === null) return true;
  if (playerRoster.size >= 2) return playerRoster.has(myPlayerId);
  const owners = new Set<number>();
  for (const owner of clusterOwner.values()) {
    if (owner > 0) owners.add(owner);
  }
  // 只有一组 owner 时也能判：用 starter 我方名单与该 owner 名下簇名求交集（≥2 才认）。
  // 实机账本里先到的就是本局唯一 owner 604988215，若不这样判，残留 907128850 会撑到结算帧。
  if (owners.size >= 1 && starterNames.my.length >= 2) {
    const byNames = judgeByClusterOwnerNames(starterNames.my);
    if (byNames != null) return byNames === myPlayerId;
  }
  if (owners.size >= 2) return owners.has(myPlayerId);
  return true;
}

/**
 * 2026-11-20（roster=0x132c 局末才到）：用 **0x131a clusterOwner + 簇名** 判我方。
 *
 * 每回合池簇都带 playerId（`clusterOwner`），簇名由 0x3bc/0x1316 名单兜底填好；把
 * starter 我方名单逐名与「owner 名下的簇名」求交集，唯一最大且 ≥2 命中才采纳。
 * 这是 roster 缺席时的**结构性证据**，不是按出现顺序猜。
 */
function judgeByClusterOwnerNames(names: string[]): number | null {
  const wanted = new Set(names.map((n) => nameKey(resolvePetName(n))));
  const hits = new Map<number, number>();
  for (const [cluster, owner] of clusterOwner) {
    if (owner <= 0) continue;
    const nm = clusterToName.get(cluster);
    if (!nm) continue;
    if (wanted.has(nameKey(resolvePetName(nm)))) {
      hits.set(owner, (hits.get(owner) ?? 0) + 1);
    }
  }
  let bestPid = 0;
  let best = 0;
  let tie = false;
  for (const [pid, hit] of hits) {
    if (hit > best) {
      best = hit;
      bestPid = pid;
      tie = false;
    } else if (hit === best && hit > 0) {
      tie = true;
    }
  }
  return best >= 2 && !tie ? bestPid : null;
}

function judgeMyPlayerId(): void {
  // ADR-433 D1：观战闸暂缓的 playerId——参战正证（0x3bc/0x130b）到达即补写。
  // 必须排在所有早退之前（无 roster/owner 时也要补：正证本身已足够重放这次写入）。
  if (pendingMyPlayerId && hasParticipationPositiveEvidence()) {
    const { pid, via } = pendingMyPlayerId;
    pendingMyPlayerId = null;
    setMyPlayerId(pid, `${via}·正证补写（ADR-433 D1）`);
  }
  // ★ 2026-11-14：门槛从「必须有 roster（=0x132c 结算帧）」放宽为「有任一 playerId 证据」。
  // 0x132c 是 FinishNotify（局末才到）⇒ 旧门槛使整局 myPlayerId 恒 null ⇒
  // sideOfPlayer 全 unknown ⇒ 换人/供给/0x1322 行全部「侧别缺席」被丢（用户实测局）。
  // 现在：池簇自带 playerId（0x131a 每回合 100%）即可先判（锚优先，见下恢复分支）。
  if (playerRoster.size < 1 && clusterOwner.size < 1) return;
  // ★ ADR-393 规则 A（唯一簇主 = 我方）：对局中**我方全队**每回合随 0x131a 下发，敌方池
  // 结构上不下发（ADR-369；2026-11-23 全日 47 次池写入均为单段）。故「簇主只有一组」时
  // 该组即我方——**不依赖 starter 名单**。
  // ★ 必须排在下方「已判身份复核」之前：连打且双方队伍不变时 0x3bc/0x1316 去重吞掉新局
  // ⇒ starter 名单为空 ⇒ `currentIdentityStillValid` 的唯一 owner 分支放行并 return ⇒
  // 陈旧判定（另一账号）整局不被复核（ledger_1795414351827：我方迪莫阵亡被判成敌方）。
  // 观战局不写身份（ADR-221 D3 同闸）；两组 owner ⇒ 不判（只漏不错）；一致 ⇒ 零副作用。
  if (getViewMode() !== 'spectate') {
    const owners = [...clusterOwner.values()];
    const sole = soleOwnerIdentity(owners, myPlayerId);
    if (sole !== null) {
      if (myPlayerId !== null) {
        diagLog(
          'proto-truth',
          `我方 playerId=${myPlayerId} 与唯一簇主证据不符（簇主仅 ${sole} 一组）⇒ 作废改判（ADR-393 规则 A）`,
        );
        try {
          localStorage.removeItem('loyshowdown_desktop_assistant.myPlayerId');
        } catch {
          /* 存储不可用 */
        }
        myPlayerId = null;
        // 身份变了 ⇒ 依赖它的段基必须重学（否则 myClusterBase 仍按旧身份给簇主判侧）。
        mySideUsesLowSegment = null;
      }
      setMyPlayerId(sole, '唯一簇主（0x131a 池仅我方下发，ADR-393 规则 A）');
      return;
    }
  }
  // ★ 2026-11-20：先复核已判身份（见 currentIdentityStillValid 注释），失效则作废重判。
  if (myPlayerId !== null) {
    if (currentIdentityStillValid()) return;
    const owners = [...new Set([...clusterOwner.values()].filter((v) => v > 0))];
    diagLog(
      'proto-truth',
      `我方 playerId=${myPlayerId} 与本局证据不符（roster=[${[...playerRoster.keys()].join(' / ')}] owners=[${owners.join(' / ')}]）⇒ 作废重判`,
    );
    myPlayerId = null;
    try {
      localStorage.removeItem('loyshowdown_desktop_assistant.myPlayerId');
    } catch {
      /* 存储不可用 */
    }
  }
  // ADR-221 D3：观战局不做身份判定——无「我」可判，任何启发式（白名单交集/回放多数派）
  // 在观战局都会把某个旁观对象错认成我方并翻转整局侧别（反馈 42 根因链第二环）。
  if (getViewMode() === 'spectate') return;
  // ADR-080 手动锚点：我方玩家 ID 与 roster 分组直接判等（0x132c f13 恰两组、
  // 同组同值——命中即定，另一组取反即敌）。未命中不猜：告警一次（每局去重）后回退。
  // ★ ADR-392 新鲜度门：陈旧锚点（mtime > 12h，load 回传 stale）不再享受最高优先——
  // 自己两号互打的局里陈旧锚点必然命中 roster，会压制角标复核并判反整局
  // （2026-11-23 好友对战实锤）。陈旧 ⇒ 跳过本分支走启发式链；角标复核（二义时）
  // 会刷新锚点文件，新鲜后自动恢复最高优先。
  const manualId = manualOwnIdentity?.playerId ?? 0;
  if (manualId > 0 && manualOwnIdentity?.stale) {
    if (!manualAnchorStaleWarned) {
      manualAnchorStaleWarned = true;
      diagLog(
        'proto-truth',
        `⚠ 身份锚点 playerId=${manualId} 已陈旧（>12h 未刷新，ADR-392 新鲜度门）⇒ 本局不作最高优先，改走启发式链；角标复核会刷新它`,
      );
    }
  } else if (manualId > 0) {
    if (playerRoster.has(manualId)) {
      setMyPlayerId(manualId, '手动ID锚点（roster 直接命中）');
      return;
    }
    if (playerRoster.size >= 2 && !manualAnchorMissWarned) {
      manualAnchorMissWarned = true;
      diagLog(
        'proto-truth',
        `⚠ 手动ID锚点未命中（id=${manualId}，本局两组=[${[...playerRoster.keys()].join(' / ')}]）` +
          '——id 打错/换账号/代打？回退启发式判定（L1-019 不猜）',
      );
    }
  }
  // V46.4 兜底①（跨局持久化）：playerId 是**账号级稳定值**——上一局判过的本局直接恢复
  // （0x132c 缺席局不再失明，实测两局死亡帧都因此卡判）。
  //
  // ★ 2026-11-13 局5 修正：**恢复值必须校验属于本局 roster 两组之一**。
  // 反例（局4 账本实锤）：本局两组 = {336776592, 907128850}，而 localStorage 里残留的是
  // 上一局/另一账号的 id ⇒ 两侧 `sideOfPlayer` 都判不出 ⇒ 敌方名单整列「未」、
  // perform 归属全空（面板「未知目标」）。旧实现无条件信任持久化值 ⇒ 一错整局。
  // 现规则：roster 已有 ≥1 组时，恢复值不在其中即**丢弃并留痕**，继续走后面的启发式。
  if (!myPlayerIdRestored) {
    myPlayerIdRestored = true;
    try {
      const v = localStorage.getItem('loyshowdown_desktop_assistant.myPlayerId');
      if (v && /^\d+$/.test(v)) {
        const restored = Number(v);
        // ★ 2026-11-14（供给侧取证连带根）：**roster 未到时允许先信锚**。
        // 0x132c = 结算帧（局末才到）⇒ 旧判据「锚必须 ∈ 本局 roster」使整局按 playerId
        // 判侧全空（换人/供给/0x1322 行全部「侧别缺席」被丢）。锚是账号级稳定值，
        // 局中无相反证据时先采用；roster 到达后若确实不在两组内，下面会重新判定并覆盖。
        const inRoster = playerRoster.has(restored);
        // ★ 2026-11-20：roster 未到时也不能无条件信持久化值——0x131a clusterOwner 已经
        // 有 2 组时，恢复值必须属于其中一组（否则就是另一账号残留，见 currentIdentityStillValid）。
        const owners = new Set([...clusterOwner.values()].filter((v) => v > 0));
        const canAdoptWithoutRoster =
          playerRoster.size === 0 && (owners.size < 2 || owners.has(restored));
        if (inRoster || canAdoptWithoutRoster) {
          setMyPlayerId(restored, inRoster ? '跨局持久化恢复' : '跨局持久化恢复（roster 未到，先采用）');
          return;
        }
        diagLog(
          'proto-truth',
          `跨局持久化 myPlayerId=${restored} 不属于本局证据（roster=[${[...playerRoster.keys()].join(' / ')}] owners=[${[...owners].join(' / ')}]）⇒ 丢弃，改走名单交集判定（局5 修）`,
        );
      }
    } catch { /* 存储不可用 */ }
  }
  const wl = getRecognitionWhitelist();
  // 名字源：Rust 首发名单优先（任何窗口一致）；接缝白名单兜底（主窗链路）。
  const myNames =
    starterNames.my.length > 0
      ? starterNames.my
      : (wl.my ?? []).map((p) => p[0]).filter(Boolean);
  if (myNames.length > 0) {
    const wanted = new Set(myNames.map(nameKey));
    let best = 0;
    let bestPid = 0;
    for (const [pid, rows] of playerRoster) {
      const hit = rows.filter((r) => wanted.has(nameKey(r.name))).length;
      if (hit > best) {
        best = hit;
        bestPid = pid;
      }
    }
    if (bestPid !== 0) {
      setMyPlayerId(bestPid, `白名单交集 ${best}/${myNames.length}`);
      return;
    }
    // 2026-11-20：roster（0x132c）局末才到 ⇒ 用 0x131a clusterOwner + 簇名兜底判侧。
    const byCluster = judgeByClusterOwnerNames(myNames);
    if (byCluster != null) {
      setMyPlayerId(byCluster, `簇名交集（0x131a owner，roster 未到）`);
      return;
    }
  }
  const enemyNames =
    starterNames.enemy.length > 0
      ? starterNames.enemy
      : (wl.enemy ?? []).map((p) => p[0]).filter(Boolean);
  if (enemyNames.length > 0 && playerRoster.size >= 2) {
    const wanted = new Set(enemyNames.map(nameKey));
    for (const [pid, rows] of playerRoster) {
      if (rows.some((r) => wanted.has(nameKey(r.name)))) {
        // 命中者 = 敌方 ⇒ 我方 = 另一玩家
        for (const other of playerRoster.keys()) {
          if (other !== pid) {
            setMyPlayerId(other, `敌方白名单「${[...wanted].join('、')}」命中 ${pid} ⇒ 取反`);
            return;
          }
        }
      }
    }
  }
}

/** 白名单 JSON（`[["名","形态"],...]`）→ 名字数组（形态不符逐条丢弃，不猜）。 */
function parseSeedNames(json: string | undefined): string[] {
  if (!json) return [];
  try {
    const rows = JSON.parse(json) as unknown;
    if (!Array.isArray(rows)) return [];
    const out: string[] = [];
    for (const r of rows) {
      // ADR-105：首发名单（0x3bc 昵称）过别名——修正过的昵称跨局自动归一。
      if (Array.isArray(r) && typeof r[0] === 'string' && r[0]) out.push(resolvePetName(r[0]));
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 回合计数读面（**跨窗 Rust 读面**，2026-09-24 实机：浮窗回合头恒 0）：
 * `turnHint` 旧读法 = seam 窗口本地模块态（其事件监听只在主窗挂载）⇒ 浮窗馈送恒 null、
 * 回合头永远「回合 0」——「跨窗判定必须落 Rust 缓存」教训第三次踩中。
 * 现改 invoke `assistant_protocol_turn_hint`（进程级缓存，任意窗口一致）；命令缺失（旧壳）回落 seam。
 */
async function readTurnHint(): Promise<number | null> {
  try {
    const raw = await invoke<string>('assistant_protocol_turn_hint');
    const parsed = JSON.parse(raw) as { turn: number | null };
    if (parsed && typeof parsed.turn === 'number') return parsed.turn;
  } catch {
    /* 命令缺失（旧壳）→ 回落 seam 模块态 */
  }
  return getProtocolSnapshot().turnHint;
}

/** 2026-10-20（实机 0x1316 脏名单）：精灵名形态判据（2–5 个汉字、无标点）。
 *  实机首帧名单出现「即使圣城坠毁」「虫群永不灭绝」（6 字，是特性/技能描述串），被稳定器
 *  冻结成名单 ⇒ 敌方槽位/首发全错（面板锤头鹳 vs 真实铠甲虫）。协议后续 0x132c 给出正确
 *  名单时，必须允许**纠正覆盖**（仅当旧名单含非精灵名时）。
 */
function looksLikePetName(name: string): boolean {
  const s = (name ?? '').trim();
  if (!s) return false;
  if (s.length > 5) return false;
  if (/[，。！？、,.!?]/.test(s)) return false;
  return true;
}

function adoptCorrectedRoster(
  incoming: string[],
  current: string[],
  label: string,
): string[] {
  const bad = (n: string): boolean => !!n && !looksLikePetName(n);
  const currentBad = current.filter(bad);
  const incomingBad = incoming.filter(bad);
  if (currentBad.length > 0 && incomingBad.length === 0 && incoming.length > 0) {
    diagLog(
      'proto-truth',
      `首发名单纠正（${label}）：旧名单含非精灵名（${currentBad.join('、')}）→ 采用协议新名单（${incoming.slice(0, 6).join('、')}）`,
    );
    return incoming;
  }
  return keepStableStarterOrder(incoming, current, label);
}

async function poll(): Promise<void> {
  let changed = false;

  // ⓪″ F-76a（2026-10-11）：人工修正表装载（技能名/归属——Rust 落盘，跨局+跨重启
  // 存活；此前两表均为窗口内存态，重启即丢，用户修过的名字每局重修）。装载一次即
  // 幂等跳过；旧壳无命令 ⇒ 静默降级为内存态（同旧行为）。ADR-120 P4：统一重放入口。
  await replayPersistedCorrections();

  // ⓪′ ADR-080：手动身份锚点（Rust 读面——记录窗保存后本窗 3s 内生效，跨窗同源）。
  try {
    const raw = await invoke<string | null>('load_assistant_own_identity');
    if (raw !== manualOwnIdentityRaw) {
      manualOwnIdentityRaw = raw ?? '';
      manualOwnIdentity = null;
      if (raw) {
        const obj = JSON.parse(raw) as { name?: unknown; playerId?: unknown; stale?: unknown };
        if (typeof obj.playerId === 'number' && obj.playerId > 0) {
          manualOwnIdentity = {
            name: typeof obj.name === 'string' ? obj.name : '',
            playerId: obj.playerId,
            // ADR-392：新鲜度随 load 回传（旧壳无该键 = 不判陈旧，保持旧行为）。
            stale: obj.stale === true,
          };
        }
      }
      diagLog(
        'proto-truth',
        manualOwnIdentity
          ? `手动身份锚点就绪：${manualOwnIdentity.name || '(未填名)'} playerId=${manualOwnIdentity.playerId}`
          : '手动身份锚点未配置（侧别判定走启发式链）',
      );
    }
  } catch {
    /* 命令缺席 = 旧壳 */
  }

  // ⓪ 首发名单（0x3bc → Rust SEED_CACHE；**任何窗口可读**，浮窗链路的唯一名单源）。
  try {
    const raw = await invoke<string>('assistant_protocol_seed');
    if (raw && raw !== '{}') {
      const obj = JSON.parse(raw) as {
        my?: string;
        enemy?: string;
        epoch?: number;
        epochSource?: string;
        enemyHidden?: boolean;
      };
      // 2026-10-21（beta 实机「我方整局=上一局队伍、技能却正确」）：
      // 纪元变化 = 本局 0x3bc 已发生而**主窗事件漏接**（点球晚于首发帧/通道掉帧）。
      // 与事件路径同源复位：不清 ⇒ starterNames/簇名/阵亡/首发修正/出战覆盖全部停在
      // 上一局，而技能面按本局簇号从协议池取 ⇒ 名字旧、技能新的错配。
      const epochNow = typeof obj.epoch === 'number' ? obj.epoch : 0;
      if (noteProtocolBattleEpoch(epochNow)) changed = true;
      // ADR-221 D2 + ADR-468 D1：纪元上报给模式三态机——**仅 `source==='starter'`（0x3bc）
      // 抬参战水位/记参证**；fallback_1316 / turn_regression 的纪元上涨是显示会话边界，
      // 不是参战证据（观战流同样下发 0x1316，ADR-433 雪崩防复发）。旧壳无 `epochSource`
      // 字段 ⇒ 按 'none'（不记参证，诚实降级；「新 TS + 旧壳 + 官方恢复 0x3bc」的混合
      // 窄窗会丢参证，由 0x130b 锁招兜底升 participate）。
      noteEpochForViewMode(epochNow, typeof obj.epochSource === 'string' ? obj.epochSource : 'none');
      // 大师以下开局敌方不可见（0x3bc 敌 <6 只）⇒ 播种走「占位 + 逐只揭示」路径。
      enemyHiddenAtStart = obj.enemyHidden === true;
      const myRaw = parseSeedNames(obj.my);
      const enemyRaw = parseSeedNames(obj.enemy);
      // F-135 稳定器：同集合不同顺序 ⇒ 保留已生效顺序（见 keepStableStarterOrder 注释）。
      const my = adoptCorrectedRoster(myRaw, starterNames.my, '我方');
      const enemy = adoptCorrectedRoster(enemyRaw, starterNames.enemy, '敌方');
      if (JSON.stringify(my) !== JSON.stringify(starterNames.my) ||
          JSON.stringify(enemy) !== JSON.stringify(starterNames.enemy)) {
        starterNames = { my, enemy };
        diagLog('proto-truth', `首发名单就绪（0x3bc·Rust 读面 epoch=${seedEpoch}）：我方 ${my.length} 只[${my.slice(0, 6).join('、')}] / 敌方 ${enemy.length} 只[${enemy.slice(0, 6).join('、')}]`);
        changed = true;
      }
    }
  } catch {
    /* 命令缺席 = 旧壳 */
  }

  // ⓪‴ ADR-198：协议 buff 状态账（Rust 侧 BuffLedger → JSON）。**先于状态栏重建**采信，
  // 这样名/侧解析（① 的 clusterToName）在本轮稍后重建时已就绪。
  try {
    const raw = await invoke<string>('assistant_protocol_buffs');
    if (raw && raw !== protocolBuffsRaw) {
      protocolBuffsRaw = raw;
      const obj = JSON.parse(raw) as {
        pets?: Array<{
          petId?: unknown;
          traitId?: unknown;
          traitName?: unknown;
          buffs?: Array<{
            buffId?: unknown;
            name?: unknown;
            category?: unknown;
            stacks?: unknown;
            leftRound?: unknown;
            hidden?: unknown;
          }>;
        }>;
      };
      const next: ProtocolBuffPet[] = [];
      for (const p of obj.pets ?? []) {
        if (typeof p.petId !== 'number' || p.petId <= 0) continue;
        const buffs: ProtocolBuffEntry[] = [];
        for (const b of p.buffs ?? []) {
          if (typeof b.buffId !== 'number' || b.buffId <= 0) continue;
          buffs.push({
            buffId: b.buffId,
            ...(typeof b.name === 'string' && b.name ? { name: b.name } : {}),
            category: typeof b.category === 'string' ? b.category : 'unknown',
            stacks: typeof b.stacks === 'number' ? b.stacks : 1,
            ...(typeof b.leftRound === 'number' ? { leftRound: b.leftRound } : {}),
            ...(b.hidden === true ? { hidden: true } : {}),
          });
        }
        next.push({
          petId: p.petId,
          ...(typeof p.traitId === 'number' ? { traitId: p.traitId } : {}),
          ...(typeof p.traitName === 'string' && p.traitName ? { traitName: p.traitName } : {}),
          buffs,
        });
      }
      protocolBuffPets = next;
      diagLog('proto-truth', `协议 buff 账就绪（Rust 真值）：${next.length} 只有状态，共 ${next.reduce((n, p) => n + p.buffs.length, 0)} 条 buff`);
      // ADR-199：归一诊断只进日志（用户口径：面板不铺推算/映射信息）。
      const diag = (obj as { diagnostics?: { unmappedCount?: unknown; unmappedIds?: unknown } })
        .diagnostics;
      if (diag && typeof diag.unmappedCount === 'number' && diag.unmappedCount > 0) {
        const ids = Array.isArray(diag.unmappedIds) ? diag.unmappedIds.join(',') : '';
        diagLog(
          'proto-truth',
          `[诊断·未归一 buff] ${diag.unmappedCount} 个（引擎无对应；仅日志）：${ids}`,
        );
        // ADR-199 §4.4：自动汇总（同指纹 5 分钟去重；服务端按 fingerprint 聚合）。
        reportDiagnostic({
          event: 'protocol_buff_unmapped',
          level: 'warning',
          summary: `未归一 buff ${diag.unmappedCount} 个：${ids}`,
          context: {
            unmapped_count: diag.unmappedCount,
            unmapped_ids: ids,
          },
        });
      }
      const wx = (obj as { weather?: { id?: unknown; key?: unknown; expireRound?: unknown } })
        .weather;
      if (wx && typeof wx.id === 'number') {
        diagLog(
          'proto-truth',
          `[诊断·协议天气] id=${wx.id} key=${String(wx.key ?? '-')} 到期回合=${String(wx.expireRound ?? '-')}`,
        );
        // 只上报「未建模的 WeatherType」（正常天气不是问题，不进汇总）。
        if (wx.key == null) {
          reportDiagnostic({
            event: 'protocol_weather_unmapped',
            level: 'info',
            summary: `未建模天气 id=${wx.id}`,
            context: { weather_id: wx.id, expire_round: wx.expireRound ?? null },
          });
        }
      }
      changed = true;
    }
  } catch {
    /* 命令缺席 = 旧壳 */
  }

  // ① 0x132c 名单（簇→名 + 玩家分组 + 我方判定）。
  try {
    const raw = await invoke<string>('assistant_protocol_roster');
    if (raw && raw !== '[]' && catalogsReady) {
      const rows = JSON.parse(raw) as Array<{
        cluster: number;
        entity?: number;
        confId: number;
        /** ADR-293：0x132c f11 形态 conf（随机位 = 20000000 哨兵；旧壳可能缺席）。 */
        formConfId?: number;
        /** ADR-302 D13：机幕方舟类生成候选标记（`entity == formConfId` 合成实体，Rust `is_display_only()` 单点产出）。 */
        displayOnly?: boolean;
        playerId: number;
        hp?: number;
        hpMax?: number;
      }>;
      // V64b（方向再修正，用户 2026-10-04 澄清）：帝皇/紫陌等 = 对手设置的**昵称**（游戏
      // 战斗盘显示用），战斗语义全在**形态级种名**（棋绮后白子/银月狼王…，用户手动记录
      // 修正的正是种名）。0x3bc f29.f29 实测装的是昵称 ⇒ **不能**作显示主源（V64 首版
      // 昵称优先撤销）；clusterToName = 0x132c confId 物种名（形态级由视觉小头像补齐）。
      // 2026-11-10：先记旧名，0x132c 物种名到达后重写已上屏的历史行动行（回合动态真名）。
      const oldClusterNames = new Map(clusterToName);
      clusterToName.clear();
      playerRoster.clear();
      entityToPet.clear();
      clusterToEntity.clear();
      // 供给区随 roster 帧整体重建（displayOnly 行分流的唯一入口；见 supplyPets 注释）。
      supplyPets.my = [];
      supplyPets.enemy = [];
      supplyClusterToName.clear();
      for (const r of rows) {
        // ADR-302 D13：**展示位入口闸**——生成候选（displayOnly，簇 7-9/407+ 接段）不是
        // 战斗位，**分流进供给区**（2026-11-14 起不再整行丢弃；仍不进
        // playerRoster/clusterToName/nameToFormAll/hpByNameAll/judgeMyPlayerId，
        // 防污染初衷不变——面板 789 槽改经 getProtocolSupplyPets 消费）。
        if (r.displayOnly) {
          noteSupplyRow(r);
          continue;
        }
        // ADR-105：名字入口过别名（修正过的名字跨局/跨轮自动归一）。
        const nm = resolvePetName(confToName.get(r.confId) ?? '');
        if (!nm) continue;
        clusterToName.set(r.cluster, nm);
        // 侧别限定键（镜像局同名隔离，2026-10-14）：**玩家身份优先**（2026-10-15 根修——
        // 段基学习可翻转，行 playerId 是真值锚）；身份缺席回落段基解码；再缺 = unknown 桶。
        const rSide: 'my' | 'enemy' | 'unknown' =
          sideOfPlayer(r.playerId) !== 'unknown'
            ? sideOfPlayer(r.playerId)
            : decodeClusterSlot(r.cluster)?.side ?? 'unknown';
        // 0x132c 物种真名与旧行名不同 ⇒ 重写已上屏历史行（昵称→真名）。
        const oldNm = oldClusterNames.get(r.cluster);
        if (oldNm && oldNm !== nm) rewriteActionNames(oldNm, nm, rSide);
        const fm = confToForm.get(r.confId);
        if (fm) nameToFormAll.set(sideNameKey(rSide, nm), fm);
        if (typeof r.hp === 'number' && typeof r.hpMax === 'number' && r.hpMax > 0) {
          hpByNameAll.set(sideNameKey(rSide, nm), { hp: r.hp, hpMax: r.hpMax });
          // ADR-112 批 · 「生命加点固定」链（用户方案 2026-10-14）：敌方 roster hpMax
          // = HP 维 total 真值 → 入 totals 观测队列（单维 `{hp}`，Rust 端部分字段已支持）
          // ⇒ 反解 HP 个体×性格候选——生命维先钉死，性格（全维共享）随之收窄，防御段
          // 个体分解歧义大减（用户口径「血量定了再做防御段推断就简单」）。
          // 仅敌方侧（信念链只推敌方配置）；同 (簇,hpMax) 每局只入一次（名单帧3s 重放）。
          const dec = decodeClusterSlot(r.cluster);
          if (dec && dec.side === 'enemy') {
            const tKey = `t:${r.cluster}:${r.hpMax}`;
            if (!seenTotalsKeys.has(tKey)) {
              seenTotalsKeys.add(tKey);
              if (protocolTotalsQueue.length >= PROTOCOL_TOTALS_QUEUE_MAX) protocolTotalsQueue.shift();
              protocolTotalsQueue.push({
                rowKey: `totals:hp:${r.cluster}`,
                enemySlot: dec.slot,
                hpTotal: r.hpMax,
              });
            }
          }
        }
        if (typeof r.entity === 'number') {
          entityToPet.set(r.entity, { name: nm, playerId: r.playerId });
          // ADR-178：簇 → 实例锚（身份键；同侧同名两簇各持各的实体，天然分键）。
          clusterToEntity.set(r.cluster, r.entity);
        }
        const arr = playerRoster.get(r.playerId) ?? [];
        if (!arr.some((x) => x.cluster === r.cluster)) {
          arr.push({
            cluster: r.cluster,
            name: nm,
            form: confToForm.get(r.confId) ?? '',
            hp: typeof r.hp === 'number' ? r.hp : -1,
            hpMax: typeof r.hpMax === 'number' ? r.hpMax : -1,
            // 2026-11-13 局11：confId 入行（使用率面按结构键查表，免疫名字漂移/未命名）。
            ...(typeof r.confId === 'number' && r.confId > 0 ? { confId: r.confId } : {}),
            // ADR-293：随机位判据原料（f11；缺席 = undefined 不猜）。
            ...(typeof r.formConfId === 'number' && r.formConfId > 0
              ? { formConfId: r.formConfId }
              : {}),
          });
        }
        playerRoster.set(r.playerId, arr);
      }
      // 槽序 = 同侧簇升序（簇段每局随机：1-6 / 401-406，各自升序即槽位序）
      for (const arr of playerRoster.values()) arr.sort((a, b) => a.cluster - b.cluster);
      judgeMyPlayerId();
      const signature = [...playerRoster.entries()]
        .map(([pid, rows]) => `${pid}:${rows.map((r) => r.name).join(',')}`)
        .join(' | ');
      if (signature && signature !== lastRosterSignature) {
        lastRosterSignature = signature;
        manualAnchorMissWarned = false; // ADR-080：换局（名单变化）重置告警去重
        manualAnchorStaleWarned = false; // ADR-392：同上（陈旧锚点跳过告警每局一条）
        diagLog(
          'proto-truth',
          `协议名单就绪（${clusterToName.size} 只）：${[...playerRoster.entries()]
            .map(([pid, rows]) => `${pid}=[${rows.map((r) => r.name).join('、')}]`)
            .join('；')}`,
        );
        changed = true;
      }
    } else if ((raw === '' || raw === '[]') && lastRosterSignature !== '' && catalogsReady) {
      // V50 新对局信号同步清理：Rust 侧在「新钥后首个 0x3bc」判定换局时清 roster 缓存
      // （簇 id 每局随机重排，旧簇名跨局沿用必错）。此前端从「有名单 → 空」跃迁时同步清
      // 簇名/玩家分组/实体映射（初始态签名恒 ''，不会误触发）。
      clusterToName.clear();
      playerRoster.clear();
      entityToPet.clear();
      clusterToEntity.clear();
      lastRosterSignature = '';
      manualAnchorMissWarned = false; // ADR-080：名单清空（新对局）重置告警去重
      manualAnchorStaleWarned = false; // ADR-392：同上（陈旧锚点跳过告警每局一条）
      diagLog('proto-truth', '协议名单缓存被清（新对局 0x3bc 信号）⇒ 簇名/玩家分组/实体映射同步清理');
      changed = true;
    }
  } catch {
    /* 命令缺席 = 旧壳 */
  }

  // ② 0x131a 技能池 → **与名单合成双方真值**。
  //
  // V42 修正（2026-09-23 实机「首发看得到双方 12 只，进了战斗又全变未知」）：旧实现
  // `truth.side` **只在技能池存在时**构造 ⇒ 技能池缺帧 / 只到一侧的局里，双方真值双双为 null，
  // 镜像整层回落引擎（症状 = 引擎占位名「未知精灵2..6」+ 错误带入队的错名）。
  // 现行口径（L1-016 单一真相源）：**名单（0x132c）为基**，技能池只做**富化**（出战簇/技能/形态）；
  // 名单无而池有 ⇒ 也构造（出战簇与技能仍是真值）；两者皆无 ⇒ null（消费端走引擎，不猜）。
  let pools: Array<{ cluster: number; playerId?: number; skillIds: number[]; equippedIds?: number[] }> = [];
  try {
    const raw = await invoke<string>('assistant_protocol_skills');
    if (raw && raw !== '[]') pools = JSON.parse(raw) as typeof pools;
  } catch {
    /* 旧壳 */
  }
  // ADR-260 P1：真相快照拉取（Rust 单源；死亡/HP 单点合并）。
  await pollBattleTruthSnapshot();
  await pollPanelSnapshotGaps();
  // ADR-114 P3：creature 形态级身份（0x1316/0x131a → Rust 合并缓存；开局即达的敌方
  // 形态级阵容 + entity 锚 + 动态技能栏）。空态/旧壳保持 null（不猜）。
  try {
    const raw = await invoke<string>('assistant_protocol_battle_creatures');
    if (raw && raw !== '{}') {
      const parsed = JSON.parse(raw) as {
        my?: ProtocolBattleCreature[];
        enemy?: ProtocolBattleCreature[];
        myOnField?: ProtocolBattleCreature[];
        formChanges?: NonNullable<typeof battleCreatures>['formChanges'];
      };
      if ((parsed.my?.length ?? 0) + (parsed.enemy?.length ?? 0) + (parsed.myOnField?.length ?? 0) > 0) {
        const prevChanges = battleCreatures?.formChanges?.length ?? 0;
        if ((parsed.formChanges?.length ?? 0) > prevChanges) {
          diagLog('proto-truth', `creature 形态变更（A3 台账）：${parsed.formChanges?.length} 条`);
        }
        // F-85 晚批 #2：形态级名单变化 ⇒ 置 changed（notify → 面板在屏重推真身名——
        // 旧实现只 diagLog 不置位，creature 后到永不触发 repush，面板/回合行不会刷新）。
        const sig = `${(parsed.my ?? []).map((c) => `${c.petName}/${c.formName}`).join(',')}|${(parsed.enemy ?? []).map((c) => `${c.petName}/${c.formName}`).join(',')}|${(parsed.myOnField ?? []).map((c) => c.petName).join(',')}`;
        if (sig !== battleCreaturesSig) {
          battleCreaturesSig = sig;
          changed = true;
        }
        battleCreatures = {
          my: parsed.my ?? [],
          enemy: parsed.enemy ?? [],
          myOnField: parsed.myOnField ?? [],
          formChanges: parsed.formChanges ?? [],
        };
        // ★ 2026-11-14 局12（用户：「敌方精灵判定错」，并指出罗隐确实被击杀）：
        // **簇名从 creature 回填**。本版本 0x132c 是结算帧（ZoneBattleFinishNotify）不是名单帧
        // ⇒ `clusterToName` 整局全靠 0x132c 时恒空，敌方阵亡只能挂到「未知」或上一局残名。
        // 而 0x131a 每帧都下发双侧 creature（`entityId` 就在簇空间 1..6 / 401..406，
        // 敌侧实测逐回合揭示：局12 第 8 回合起出现「罗隐」）。簇名一旦可回填，
        // 阵亡/施放/HP 全部按簇归属，不再猜。
        // 只填空（0x132c/已有值为准），且 entity 必须落在本局两侧簇段内（越界不猜）。
        {
          // ★ 2026-11-17 局17（ADR-350 B）：回填主锚改 **clusterId（state.f1）**——敌方
          // creature 的 entityId 是裸实例 id（局17 实测 31655/5814/312/1），永不落在
          // 401..406 簇段 ⇒ 旧门整局跳过 ⇒ 面板「未知精灵2~6」而协议明明已揭示
          // （黑猫巫师/龙息帕尔/魔力猫/迪莫逐回合全在帧里）。clusterId 与 buff 账本同
          // 键空间，creature 侧稳定下发（局17 敌 5/6 只簇号齐全）。entityId 段判定降为
          // **容器侧一致**的兜底——敌 entity=1 会撞我方段（局17 魔力猫），跨侧一律不收。
          const base = myClusterBase();
          const enemyBase = base === 401 ? 1 : 401;
          const inRange = (id: number, lo: number, span: number): boolean => id >= lo && id <= lo + span;
          let filled = 0;
          const containers: Array<['my' | 'enemy', NonNullable<typeof parsed.enemy>]> = [
            ['my', [...(parsed.my ?? []), ...(parsed.myOnField ?? [])] as NonNullable<typeof parsed.enemy>],
            ['enemy', parsed.enemy ?? []],
          ];
          for (const [containerSide, list] of containers) {
            const lo = containerSide === 'my' ? base : enemyBase;
            for (const c of list) {
              const nm = resolvePetNameForSide(c.petName || c.name || '', containerSide);
              if (!nm) continue;
              // 主锚：clusterId（我方 1..9 / 敌方 401..409，含供给簇；越界丢弃不猜）。
              let cluster = 0;
              if (typeof c.clusterId === 'number' && c.clusterId > 0 && inRange(c.clusterId, lo, 8)) {
                cluster = c.clusterId;
              } else if (
                typeof c.entityId === 'number'
                && c.entityId > 0
                && inRange(c.entityId, lo, 5)
              ) {
                // 兜底：仅容器侧自己的主簇段（跨侧段一律不收，堵敌 entity=1 撞我方段）。
                cluster = c.entityId;
              }
              if (!(cluster > 0)) continue;
              // 簇主否决（ADR-350 B 防串侧）：该簇已按 0x131a 池 playerId 归对侧 ⇒
              // 容器侧与簇主矛盾，证据优先不绑（局 312196_0 类段基翻转的纵深防线）。
              const owner = clusterOwner.get(cluster);
              if (owner != null && sideOfPlayer(owner) !== containerSide) continue;
              if (clusterToName.get(cluster)) continue;
              clusterToName.set(cluster, nm);
              filled += 1;
            }
          }
          if (filled > 0) {
            diagLog('proto-truth', `簇名按 creature 回填 ${filled} 条（clusterId 主锚；0x132c=结算帧，名单不再依赖它）`);
          }
        }
        // ★ 2026-11-14（用户「随机 3 只应直接在 789 呈现」+「它们用了技能不记录」）：
        // **供给簇（7-9 / 407-409）一等公民**。creature 块自带 `clusterId`（state.f1）+
        // name/confId/nature/dynamicSkills，开局第 1-3 拍即达（账本实锤：t3 三只全在，
        // pos=-1 明确场下）——旧实现只按 entityId 认 1-6/401-406，供给簇整类漏掉 ⇒
        // 789 槽局中恒空、供给宠施放无归属、技能面无携带池。
        {
          const reg: { my: ProtocolSupplyPet[]; enemy: ProtocolSupplyPet[] } = { my: [], enemy: [] };
          let registered = 0;
          const seen = new Set<number>();
          let rosterConfVetoed = 0;
          /**
           * ★ ADR-423 D3：**本局名单 conf 集**（0x1316 `enter_lineup` 双侧全量：form conf +
           * 图鉴 base conf）。供给判据的**硬否决键**——比名字可靠：
           * 旧实现只比首发名单名（`resolvePetNameForSide` 后仍可能昵称 vs 物种名不同串），
           * 已揭示/已上场的名单宠被误登记成供给 ⇒ 面板出现「7 号位与场上重复」
           * （2026-11-27 机幕方舟局问题 1 的直接根因）。
           */
          const rosterConfs: Record<'my' | 'enemy', Set<number>> = { my: new Set(), enemy: new Set() };
          {
            const enter = getEnterLineup();
            for (const side of ['my', 'enemy'] as const) {
              for (const r of (side === 'my' ? enter?.my : enter?.enemy) ?? []) {
                // 只认**六槽名单行**（petId 1..6 / 401..406）——供给位自身（7-9/407-409）
                // 若也被 enter 携带，不能当成「名单 conf」把供给候选全否决掉。
                const pid = typeof r.petId === 'number' ? r.petId : 0;
                const slot = pid > 0 ? pid - (pid < 400 ? 1 : 401) : -1;
                if (slot < 0 || slot > 5) continue;
                if (typeof r.confId === 'number' && r.confId > 0) rosterConfs[side].add(r.confId);
                if (typeof r.baseConfId === 'number' && r.baseConfId > 0) rosterConfs[side].add(r.baseConfId);
              }
            }
          }
          const containers: Array<['my' | 'enemy', ProtocolBattleCreature[]]> = [
            ['my', [...(parsed.my ?? []), ...(parsed.myOnField ?? [])]],
            ['enemy', parsed.enemy ?? []],
          ];
          for (const [containerSide, list] of containers) {
            for (const c of list) {
              // ★ 供给宠识别：creature 实测**无 clusterId**（0/165），但 confId 稳定；
              // 判据 = 该 conf 已知为供给位（supplyClusterByConf / 0x132c displayOnly）
              // 或 conf 不在本局六槽名单 conf 集内且 entity 是合成实体（2000000+conf）。
              const conf = typeof c.confId === 'number' && c.confId > 0 ? c.confId : 0;
              if (!conf) continue;
              const learnedCluster = supplyClusterByConf.get(conf);
              const synthetic = typeof c.entityId === 'number' && c.entityId >= 2_000_000;
              // ★ ADR-423 D3：conf 硬否决（名单宠永不进供给区）——form conf 与 base conf 同查。
              const formConf = typeof c.formConf === 'number' && c.formConf > 0 ? c.formConf : 0;
              if (rosterConfs[containerSide].has(conf) || (formConf > 0 && rosterConfs[containerSide].has(formConf))) {
                rosterConfVetoed += 1;
                continue;
              }
              // ★ 供给宠判据（2026-11-14 两轮实测修正）：大 entityId 也会出现在**名单宠**上
              //（机幕方舟 2181039219）⇒ 必须再排掉「本局名单名/首发名里的宠」。名单 conf 在
              // 0x132c（结算帧）才齐，故用**首发名单名**做早期判据（t2 即达、最可靠）。
              const nmEarly = resolvePetNameForSide(c.petName || c.name || '', containerSide);
              const starterKeyed = new Set(
                (containerSide === 'my' ? starterNames.my : starterNames.enemy)
                  .map((n) => nameKey(resolvePetNameForSide(n, containerSide)))
                  .filter(Boolean),
              );
              if (learnedCluster == null && (!synthetic || !nmEarly || starterKeyed.has(nameKey(nmEarly)))) continue;
              if (seen.has(conf)) continue;
              const side: 'my' | 'enemy' =
                learnedCluster != null ? (decodeSupplyCluster(learnedCluster)?.side ?? containerSide) : containerSide;
              const nm = resolvePetNameForSide(c.petName || c.name || '', side);
              if (!nm) continue;
              seen.add(conf);
              const skills = (c.dynamicSkills ?? [])
                .filter((s) => typeof s.skillId === 'number' && s.skillId > 0 && (s.slot == null || s.slot <= 4))
                .map((s) => s.skillId);
              const pool = learnedCluster != null ? (clusterEquippedIds.get(learnedCluster) ?? []) : [];
              reg[side].push({
                cluster: learnedCluster ?? 0,
                name: nm,
                hp: -1,
                hpMax: -1,
                ...(typeof c.formConf === 'number' && c.formConf > 0 ? { formConfId: c.formConf } : {}),
                nature: typeof c.nature === 'number' ? c.nature : null,
                ...(typeof c.effectiveNature === 'number' ? { effectiveNature: c.effectiveNature } : {}),
                skillIds: [...new Set([...pool, ...skills])],
                onField: c.onField === true,
                confId: conf,
              });
              if (learnedCluster != null) {
                if (!clusterToName.get(learnedCluster)) clusterToName.set(learnedCluster, nm);
                supplyClusterToName.set(learnedCluster, nm);
              }
              registered += 1;
            }
          }
          for (const side of ['my', 'enemy'] as const) reg[side].sort((a, b) => a.cluster - b.cluster);
          // ★ 跨帧累积（2026-11-14）：0x131a 每帧只给「本帧相关」的 creature（实测部分帧
          // 只剩在场那只）⇒ 整份替换会让 789 槽闪烁/只剩 1 只。按 conf 合并：新帧更新
          // onField/技能，历史帧的供给宠保留（本局 roster 单源，随局清）。
          for (const side of ['my', 'enemy'] as const) {
            const prev = supplyFromCreatures[side];
            const byConf = new Map<number, ProtocolSupplyPet>();
            for (const p of prev) if (p.confId != null) byConf.set(p.confId, { ...p, onField: false });
            for (const p of reg[side]) {
              const old = p.confId != null ? byConf.get(p.confId) : undefined;
              byConf.set(p.confId ?? p.cluster, { ...(old ?? p), ...p });
            }
            supplyFromCreatures[side] = [...byConf.values()]
              .sort((a, b) => (a.cluster || 99) - (b.cluster || 99));
          }
          if (registered > 0) {
            const brief = (arr: ProtocolSupplyPet[]) => arr.map((p) => `${p.name}@${p.cluster}${p.onField ? '(场上)' : ''}`).join('、');
            const digest = `供给区(creature)：我[${brief(reg.my)}] 敌[${brief(reg.enemy)}]`;
            if (digest !== lastSupplyDigest) {
              lastSupplyDigest = digest;
              diagLog('proto-truth', digest);
            }
          }
          // ★ ADR-423 D3：名单 conf 否决留痕（供给区不再收已揭示的名单宠；问题 1「7 号位重复」）。
          if (rosterConfVetoed > 0) {
            diagLog(
              'proto-truth',
              `供给判据：${rosterConfVetoed} 只名单 conf 命中（0x1316 enter_lineup）⇒ 不入供给区（防与场上/名单重复）`,
            );
          }
        }
        // ★ ADR-498 D1（2026-12-17）：**退役「0x131a battleAttr 直读」hp 写者**。
        // 旧实现每次 poll 用 `parsed.myOnField/enemy` 的 `battleAttr[1]/[25]` 写
        // `hpByNameAll`——它是**最近一次 0x131a 的缓存快照**（无时序比较），会在
        // 0x1324 hp_after 已把新值写入之后把旧值盖回去（实机例：死亡 hp_after=0 →
        // 旧 attr[25]=83 → 0↔83 每 3s 回跳；见 docs/verify/evidence/V-WIN-183-193-93d09e8-20261217.md
        // 「根因追加」机制 B）。
        // 收口后 hp 写者：① `writeProtocolHp`（0x1324 同步块 hp_after，即时）；
        // ② `pollBattleTruthSnapshot` 合并（Rust reducer `BattleTruth::hp`：0x131a
        // `on_round_creatures` note_hp + 0x1324 `on_hp_observed` + 死亡 `push_death` 归零，
        // last-write-wins）；③ 既有 0x132c roster 终值 hp、阵亡归零、改名迁移（均为终值/事件写，
        // 非「每 poll 重放旧缓存」形态）——与 ADR-452 S2-c「切快照读」同向。
        // ADR-338（2026-11-10）：**协议等级真值**（state.f91 当前有效等级）写表——
        // 与 HP 同键空间（petName||name）。我方先写 0x1316 名单再写 0x131a 整队
        //（新帧覆盖）；敌方用 0x131a 完整 6 只。帧内无该字段不写（保留上次观测，
        // 场下精灵 f91 协议本身即保持末值）。真值注入行随 `level` 键带给引擎。
        {
          const feedLevels = (side: 'my' | 'enemy', list: ProtocolBattleCreature[] | undefined): void => {
            for (const c of list ?? []) {
              const nm = c.petName || c.name;
              if (!nm) continue;
              if (typeof c.liveLevel === 'number' && c.liveLevel > 0) {
                liveLevelByName.set(sideNameKey(side, nm), c.liveLevel);
                // ADR-359：等级观测回合（同能量口径，供逐回合语料标注新鲜度）。
                levelAtRound.set(sideNameKey(side, nm), truth.roundNo);
              }
            }
          };
          feedLevels('my', parsed.my);
          feedLevels('my', parsed.myOnField);
          feedLevels('enemy', parsed.enemy);
        }
        // 2026-10-19：协议出战位（0x131a creature）——引擎/面板首发不再依赖视觉。
        // ADR-258（2026-11-02 实机）：**0x131a 的 myOnField 是整队列表，不是「出战一只」**。
        // 旧实现取 [0] ⇒ 把队伍首发位（pos=1 但 is_entered=false）当场上（实机：迪莫/罗隐
        // 顶替了实际在场的溯源钟）。现在：只认 `onField===true`；多只同时为 true 时取
        // `enterIndex` 最大（最近入场）；全部无 onField（旧壳）才回落 [0]。
        {
          const list = parsed.myOnField ?? [];
          const known = list.filter((c) => typeof c.onField === 'boolean');
          // 旧壳（无 onField 字段）只有**恰好一只**时才可当出战；整队列表禁止取 [0]。
          const onList = known.length > 0
            ? known.filter((c) => c.onField === true)
            : (list.length === 1 ? list : []);
          const myOn = onList
            .slice()
            .sort((a, b) => (b.enterIndex ?? -1) - (a.enterIndex ?? -1))[0];
          if (myOn && observeCreatureActive('my', myOn, parsed.my ?? [])) changed = true;
          if (onList.length > 1) {
            diagLog(
              'proto-truth',
              `我方 0x131a 多只 onField（${onList.map((c) => `${c.petName ?? c.name}#${c.enterIndex ?? '-'}`).join('、')}）⇒ 取最近入场 ${myOn?.petName ?? myOn?.name ?? '-'}`,
            );
          }
        }
        // 2026-10-20（F-185）：**首选 wrapper state.f2 在场标记**（场上=1 / 场下=-1）。
        // 这是第 0 回合也存在的协议信号；动态技能栏在开场常缺席，不能作主判据。
        const onFieldEnemy = (parsed.enemy ?? []).find((c) => c.onField === true);
        const knownEnemyActive = activePetOverride.enemy || lastCastPetBySide.enemy || truth.enemy?.activeName || '';
        const knownHit = knownEnemyActive
          ? (parsed.enemy ?? []).find((c) =>
              samePetIdentity(c.petName ?? c.name ?? '', knownEnemyActive),
            )
          : undefined;
        const enemyCandidates = (parsed.enemy ?? []).filter(
          (c) => (c.dynamicSkills?.length ?? 0) > 0,
        );
        const enemyOn = onFieldEnemy
          ?? knownHit
          ?? enemyCandidates.sort(
            (a, b) => (b.dynamicSkills?.length ?? 0) - (a.dynamicSkills?.length ?? 0),
          )[0];
        if (enemyOn && observeCreatureActive('enemy', enemyOn, parsed.enemy ?? [])) {
          changed = true;
        } else if (
          !enemyOn
          && (parsed.enemy?.length ?? 0) > 0
          && !enemyActiveMissingLogged
        ) {
          enemyActiveMissingLogged = true;
          diagLog(
            'proto-truth',
            `敌方出战位未从 creature 解出（${parsed.enemy?.length ?? 0} 只均无 onField/动态技能栏；暂不猜）`,
          );
        }
      }
    }
  } catch {
    /* 旧壳 */
  }
  // V42c：累积「簇 → 技能集合」（跨帧记忆；施放归属用）。
  if (pools.length > 0) {
    // ADR-359：池帧元信息（审计判「协议面缺席」还是「槽→簇没解出」用）。
    poolFrameMeta.receivedAtMs = Date.now();
    poolFrameMeta.clusters = pools.map((p) => p.cluster).filter((c) => c > 0);
    poolFrameMeta.playerIds = [...new Set(pools.map((p) => p.playerId).filter((x): x is number => typeof x === 'number'))];
    poolFrameMeta.equippedCoverage = pools.filter((p) => Array.isArray(p.equippedIds) && p.equippedIds.length > 0).length;
  }
  for (const p of pools) {
    if (!(p.cluster > 0)) continue;
    const set = clusterSkillIds.get(p.cluster) ?? new Set<number>();
    for (const id of p.skillIds ?? []) set.add(id);
    clusterSkillIds.set(p.cluster, set);
    // 用户口径 2026-10-13：携带 4 技（f25 槽 1..4 真值）——面板显示用；全量仍供归属判定。
    if (Array.isArray(p.equippedIds) && p.equippedIds.length > 0) {
      clusterEquippedIds.set(p.cluster, [...new Set(p.equippedIds)]);
    }
    if (typeof p.playerId === 'number') clusterOwner.set(p.cluster, p.playerId);
  }
  // V53 语义修正（2026-10-01 两局实锤）：0x131a 池 = **我方全队**技能集（6 簇×7 技，非
  // 「当前出战对」）——旧实现把池簇当出战簇 ⇒「出战=椰浆布丁（从未上场）」幻影 + 池簇变化
  // 假换人。出战位真源改 = **0x1324 et=1 施放者簇 id**（f3.f2，Rust V53 新抽取；
  // 见 observeCasters）。池只保留「簇→技能集」累积职责（我方立即全量、敌方随施放累积）。
  // V50 名单回退（2026-09-28 掉线局实锤：0x132c 常到局末才发/掉线重连被清 ⇒ 簇→名整局空，
  // 施放行无精灵名、死亡行无法附名）：**0x3bc 首发名单 + 簇槽序数学**兜底填 clusterToName。
  // 依据（V46.1 两局金标准）：每侧独立簇空间 1..6 / 401..406，同侧升序即槽序；
  // clusterOwner（0x131a 池 playerId）+ myPlayerId 定侧 ⇒ 槽 = id-1 / id-401 ⇒ 首发名单按槽取名。
  // 名字源 = 0x3bc 协议真值（可能是玩家昵称，V42j 口径），0x132c 到达即被物种名覆盖；
  // 槽位映射 = 结构事实，非猜测（每轮幂等：只填缺失，0x132c 覆盖后不再改写）。
  // V53：条件放宽为 clusterOwner 非空（敌方段回退不依赖 myPlayerId）。
  if (clusterOwner.size > 0) fillClusterNamesFromStarter();
  // ★ 2026-11-14：**身份尽早判**（roster=结算帧，等到局末就整局按 playerId 判侧全空）。
  // 0x131a 池到达即给 clusterOwner（playerId 真值）；有锚就先采用锚（judgeMyPlayerId 内
  // 「roster 未到先信锚」分支），无锚则走池/白名单交集。
  if (myPlayerId === null && clusterOwner.size > 0) {
    judgeMyPlayerId();
  }
  // V52 面板事件日志：技能池累积摘要（变化才记）——「施放行无精灵名」从此可判
  // 「池缺簇/缺技能」（上游 0x131a f44 抽取面）还是「消费断链」（归因/上屏）。
  {
    const poolDigest = [...clusterSkillIds.entries()]
      .map(([c, s]) => `${c}:${s.size}`)
      .join(',');
    if (poolDigest !== lastPoolDigest) {
      lastPoolDigest = poolDigest;
      diagLog('proto-truth', `技能池累积：${clusterSkillIds.size} 簇（${poolDigest || '-'}）`);
    }
  }
  // ★ 2026-11-14 供给簇结构绑定（creature 无 clusterId + roster=结算帧 ⇒ 唯一局中证据 =
  // **技能集交集**）：供给宠 creature `dynamicSkills`（槽 ≤4）与 0x131a 簇池 equippedIds
  // 是同一份携带面 ⇒ 交集 ≥3 且唯一最大者即该簇（结构性联立，不是猜；并列则放弃不绑）。
  bindSupplyClustersBySkills();
  // V53 三修（2026-10-01 用户手动记录证伪两代模型）：晒太阳=我方花衣蝶（曾归敌方粉耳星兔）、
  // 飞羽=我方飞飞钥（曾归敌方嘟嘟锅）——f2=caster 与 f2=target 均解释不通全部样本，
  // **施放者/出战位/换人的派生全部挂起**。现仅落原始观测（actorIndex/targetCluster/skillId）
  // 供离线对表定案：0x1324 已改 60 帧滚动落盘，与用户手动记录（金标准）逐条核对后
  // 才恢复派生（L1-019：模型未证实前，错误名字比没有名字更伤）。
  try {
    const raw = await invoke<string>('assistant_protocol_perform_events');
    if (raw && raw !== '[]') {
      const rows = JSON.parse(raw) as Array<{
        et: number;
        ordinal: number;
        packetIndex?: number;
        skillId: number | null;
        actorSlot?: number | null;
        targetClusterId?: number | null;
      }>;
      for (const e of rows) {
        // 2026-12-23：et=7（上场特性宣告，如 200151=不死鸟）也是特性观测源——
        // 与 et=1 触发共用 200xxx 段登记；原始观测日志仍只记 et=1（保持旧口径）。
        if (e.et === 7 && e.skillId != null) {
          noteDeclaredTrait(e.actorSlot ?? null, e.skillId);
          continue;
        }
        if (e.et !== 1) continue;
        // 2026-12-25：特性段含 200xxx / 280xxx / 300xxx（首领形态特性 300071 深层侵蚀等）。
        if (e.skillId != null && e.skillId >= 200000 && e.skillId < 400000) {
          noteDeclaredTrait(e.actorSlot ?? null, e.skillId);
        }
        // F-75b：观测键并入 packetIndex（旧键 ordinal 维度撞车 ⇒ recast 观测被吞，对表语料缺行）。
        const key = `ob:${e.packetIndex ?? 'p'}:${e.ordinal}:${e.actorSlot ?? '-'}:${e.targetClusterId ?? '-'}:${e.skillId ?? '-'}`;
        if (observedCasts.has(key)) continue;
        observedCasts.add(key);
        diagLog(
          'proto-truth',
          `施放原始观测：skill=${e.skillId ?? '-'} actorSlot=${e.actorSlot ?? '-'} target=?（F-80：槽位直解在 ⑤ 消费）`,
        );
      }
    }
  } catch {
    /* 旧壳 */
  }
  if (catalogsReady) {
    /**
     * 组装单侧真值。**名单以首发名单（0x3bc）为基**——它恒 6 只、槽序、开局即得；
     * roster（0x132c）只用来补形态/出战簇/技能池（局中快照可能只含一侧，实测「敌 0 只」）。
     * 这修掉了「我方 6 只有名、敌方 5 格全『未』」：敌方真值不再依赖 roster 是否含敌方分组。
     */
    const build = (side: 'my' | 'enemy', playerId: number | null): ProtocolSideTruth | null => {
      // ADR-444 D1.3：重建时保留协议观察时间戳（chooseActiveName 新鲜度合并用；
      // 旧实现在 build 返回对象里丢掉该字段 ⇒ 每次轮询后时间戳归零 ⇒ 面板退回旧名）。
      const prevSideTruth = side === 'my' ? truth.my : truth.enemy;
      const rows = playerId !== null ? playerRoster.get(playerId) ?? [] : [];
      // ★ ADR-361（局22 实机「敌方第一只出现在两个格子」）：首发名**必须按 petId 归槽**。
      // 大师以下敌白名单只有 1 个名字，它只是位置序而不是槽序；0x1316 enter 行带 petId=3
      // （= 第 3 槽）⇒ 真身应落槽 2。旧实现把它放进 starter[0] ⇒ 同一只填进槽 0 和槽 2。
      const enterRowsForSide = (() => {
        const enter = getEnterLineup();
        return enter ? (side === 'my' ? enter.my : enter.enemy) : [];
      })();
      const starter = starterNamesBySlot(
        side === 'my' ? starterNames.my : starterNames.enemy,
        enterRowsForSide,
      );
      // V42j（用户口径 2026-09-23「玩家自定义精灵名」实证）：0x3bc 的名单是**玩家自定义昵称**
      // （实机：水母鸭吉吉 = 琉璃水母、放哨小狐獴 = 绒光优优、闪光肥大 = 翼龙），
      // 而 0x132c 的 confId → 图鉴 `petName` 才是**物种真名**。
      // ⇒ 装配口径：**按簇定位槽位**（簇段 1-6 / 401-406 ⇒ 槽序），该槽有 roster ⇒ 用物种名；
      //    没有（快照可能只含部分宠物）⇒ 用首发名兜底（并如实当作"可能是昵称"）。
      const hasLowCluster = rows.some((r) => r.cluster < 400);
      const clusterBase = hasLowCluster ? 1 : 401;
      // 2026-10-13：记录本侧簇段基（decodeClusterSlot 的最权威证据源）——两侧段互补
      //（一侧 1..6、另一侧 401..406，每局随机），任一侧名单到达即得双侧基。
      // ADR-221 D3：观战局禁学段基——侧别语义不成立，学了就是把「某一侧」错固化为
      // 我/敌（反馈 42 根因链第四环：段基反学 ⇒ decodeClusterSlot 全线反解）。
      if (rows.length > 0 && getViewMode() !== 'spectate') {
        const other = side === 'my' ? ('enemy' as const) : ('my' as const);
        rosterSegmentBase[side] = clusterBase;
        rosterSegmentBase[other] = clusterBase === 401 ? 1 : 401;
      }
      // ── ADR-132 P1c / F-109（2026-10-16 对表定案）：名册数组按**首发界面槽序（0x3bc）**装配 ──
      // 簇序 ≠ 槽序（敌侧实证：协议线序 [恶魔狼…巨噬针鼹…] vs 槽序 [巨噬针鼹…]，用户确认开局
      // 出场=巨噬针鼹）——显示/播种/修正/名册下标统一吃「玩家可见槽序」；clusterToName 保持
      // 协议序不动（归因走簇号，本就正确）。对齐 = 首发名→协议行名按归一名字配对
      //（nameKey+resolvePetName，昵称/进化名互通）；未配对留「剩余行序」兜底（旧行为）。
      const names: string[] = new Array(6).fill('');
      // F-85 晚批 #2：逐槽记录「名字是否 0x3bc 昵称兜底」——名称链据此让位 creature 形态级
      //（0x132c 物种名 / 用户首发修正 = 强源；昵称槽弱源）。
      const rosterFromStarter: boolean[] = new Array(6).fill(false);
      {
        const rowNameByKey = new Map<string, string>();
        for (const r of rows) {
          const idx = r.cluster - clusterBase;
          if (idx >= 0 && idx < 6 && r.name) {
            // 2026-10-18：**侧别感知**名字归一（进化显示覆盖仅作用于本侧；镜像同名不再互染）。
            const resolved = resolvePetNameForSide(r.name, side);
            rowNameByKey.set(nameKey(resolved), resolved);
          }
        }
        const restNames = [...rowNameByKey.values()];
        const usedKeys = new Set<string>();
        let restCursor = 0;
        for (let i = 0; i < 6; i += 1) {
          const rawStarter = (starter[i] ?? '').trim();
          const sKey = rawStarter ? nameKey(resolvePetNameForSide(rawStarter, side)) : '';
          const hit = sKey ? rowNameByKey.get(sKey) : undefined;
          if (hit) {
            names[i] = hit; // 对齐命中：该槽 = 首发第 i 名对应协议行（行名=权威名）
            usedKeys.add(sKey);
          } else if (rawStarter) {
            // 协议行缺席 ⇒ 首发名兜底（可能为昵称，弱源）；仍走本侧名字归一。
            names[i] = resolvePetNameForSide(rawStarter, side);
            rosterFromStarter[i] = true;
          } else {
            while (
              restCursor < restNames.length &&
              usedKeys.has(nameKey(resolvePetNameForSide(restNames[restCursor], side)))
            ) {
              restCursor += 1;
            }
            if (restCursor < restNames.length) {
              names[i] = restNames[restCursor];
              usedKeys.add(nameKey(resolvePetNameForSide(restNames[restCursor], side)));
              restCursor += 1;
            }
          }
          // F-44③：用户首发修正（金标准）按槽覆盖（槽序=首发界面序，天然正确）
          const corrected = starterNameOverrides[side][i];
          if (corrected) {
            names[i] = corrected;
            rosterFromStarter[i] = false;
          }
        }
        // ★ 2026-11-17 局17（ADR-350 B）：creature 揭示并入空槽——大师以下敌白名单空 +
        // 0x132c 结算才到 ⇒ 整局 6 空槽「未知精灵」。数据源 = **本侧容器 creature**
        //（0x131a 敌 wrapper / 我方整队——协议自己声明侧别，不依赖可学错的段基）；
        // 槽位 = clusterId 段地板（1..9 ⇒ 1；401..409 ⇒ 401）自证算术（ADR-132 P1c
        // 簇升序=槽序口径）；簇主否决（0x131a 池 playerId 归对侧 ⇒ 不并入）。
        // fixture 局 312196_0 实锤教训：读全局 clusterToName + 猜段基 ⇒ 我方空槽并入
        // 敌名 5 条串侧；只填空，不覆盖首发/0x132c/用户修正任何源。
        {
          const list =
            side === 'enemy'
              ? battleCreatures?.enemy ?? []
              : [...(battleCreatures?.my ?? []), ...(battleCreatures?.myOnField ?? [])];
          let revealed = 0;
          let ownerVetoed = 0;
          let unmapped = 0;
          // ★ ADR-360（局21 实机）：**缺 clusterId 的块必须单列**——旧代码只数「有簇但无名」，
          // 而契约漏字段（Tauri `BattleCreatureEntry` 曾无 clusterId）时 cid=0 ⇒ 整类静默跳过，
          // 揭示链整局空转却零告警。这条计数就是「契约漏字段」的探针。
          let noAnchor = 0;
          for (const c of list) {
            // ★ 2026-11-18 局18（ADR-354 F1b）：帧内名字为空（大师以下敌名不可见）时，
            // creature `.15` conf（= pets.json game_base_conf_id 同空间，ADR-217）兑物种名——
            // 名字可以藏，conf 藏不了（局18：敌 401 整局名空，conf→冥古龙 在手却没接）。
            const nm = resolvePetNameForSide(
              c.petName || c.name || (c.confId ? confToName.get(c.confId) ?? '' : ''),
              side,
            );
            const cid = typeof c.clusterId === 'number' ? c.clusterId : 0;
            if (!(cid > 0)) {
              noAnchor += 1;
              continue;
            }
            if (!nm) {
              // ★ ADR-356：名字与 conf 都兑不出（既无 f3 名、也无 .15 conf）⇒ 该只保持
              // 「未揭示」，但**必须留痕**（用户「已揭示4只但只呈现2只」类问题不再静默）。
              unmapped += 1;
              continue;
            }
            const slot = cid - (cid < 400 ? 1 : 401);
            if (slot < 0 || slot > 5) continue; // 供给簇（7-9/407-409）不进名单槽
            const owner = clusterOwner.get(cid);
            if (owner != null && sideOfPlayer(owner) !== side) {
              ownerVetoed += 1;
              continue;
            }
            if (names[slot]) continue;
            names[slot] = nm;
            revealed += 1;
          }
          // ★ 2026-11-18 局18（ADR-354 F1a）：**enter_lineup 行 conf 兑名**——0x1316 敌行
          // petId=簇、baseConfId 在手而 name 空（局18 敌 401 = baseConfId 3798=冥古龙、
          // 整局面板「未识别」）。槽位 = petId 段地板（与容器同算术），只填空。
          {
            const enter = getEnterLineup();
            const rows = enter ? (side === 'my' ? enter.my : enter.enemy) : [];
            let fromConf = 0;
            for (const r of rows) {
              const pid = typeof r.petId === 'number' ? r.petId : 0;
              if (!(pid > 0)) continue;
              const slot = pid - (pid < 400 ? 1 : 401);
              if (slot < 0 || slot > 5) continue;
              const owner = clusterOwner.get(pid);
              if (owner != null && sideOfPlayer(owner) !== side) continue;
              if (names[slot]) continue;
              const nm = r.name || (r.baseConfId ? confToName.get(r.baseConfId) ?? '' : '');
              if (!nm) continue;
              names[slot] = resolvePetNameForSide(nm, side);
              fromConf += 1;
            }
            if (fromConf > 0) {
              revealed += fromConf;
              diagLog(
                'proto-truth',
                `名单装配（${side}）：enter 行 conf 兑名并入 ${fromConf} 个空槽（baseConfId→图鉴物种名；名字可藏 conf 藏不了）`,
              );
            }
          }
          if (revealed > 0 || ownerVetoed > 0) {
            diagLog(
              'proto-truth',
              `名单装配（${side}）：creature 揭示并入 ${revealed} 个空槽（容器 clusterId 段地板定槽${ownerVetoed ? `；簇主矛盾跳过 ${ownerVetoed} 条` : ''}；随 0x131a 逐回合到达）`,
            );
          }
          // ★ ADR-356/360：有簇但名/conf 兑不出 / 缺 clusterId ⇒ 面板缺口显式留痕（不再静默）。
          if (side === 'enemy') {
            setLocalPanelGap(
              'enemy_reveal_unmapped',
              unmapped > 0 ? `敌方 ${unmapped} 只已上场但名字与 conf 都不可用（保持未揭示）` : null,
            );
            setLocalPanelGap(
              'enemy_reveal_unanchored',
              noAnchor > 0
                ? `敌方 ${noAnchor} 只 creature 缺 clusterId（契约可能漏字段——揭示链无法绑定）`
                : null,
            );
          }
        }
        // ── 2026-10-30（实机「敌方改名精灵整局显昵称」根因修复）：creature 物种随到随并 ──
        // 0x132c 只在结算发——战斗期敌方 roster 一直是 0x3bc 昵称弱源；creature 形态名
        //（0x1316/0x131a，改名改不掉、开局即达）此前只在 getProtocolLineupNames（首发
        // 面板链）插队，战斗链（镜像/预估/携带率先验）直读 rosterNames 全拿昵称 ⇒
        // 先验无候选、伤害预估按占位模板算出荒谬百分比。修法（敌方侧；我方带入队名
        // 是有意命名不动）：
        // ①登记别名 昵称→物种（maybeRegisterPetNameAlias 自带守卫：昵称非图鉴名、
        //   物种必是图鉴名；跨局沉淀，ADR-132 口径）；
        // ②renamePetEverywhere 迁移 HP/效果/阵亡/能量/簇名等按名键（skipStarterSources：
        //   0x3bc 源不物理改写，归一由别名表在名字入口承担）；
        // ③弱源槽 roster 直接置物种（弱源位转 creature 强源）。
        // ★ 2026-11-14（用户：「白金独角兽明明知道了为什么还呈现双光马这个我改的昵称」）：
        // 物种并入**双侧执行**——旧实现只跑敌方（当时理由「我方带入队名是有意命名」），
        // 但用户改名（双光马）后 rosterNames 整局显示昵称。现我方同口径：弱源槽（昵称兜底）
        // 的 creature conf 物种名并入 + 别名登记；0x1316/0x132c 行名不受影响（skipStarterSources）。
        if (side === 'enemy' || side === 'my') {
          const creatures = side === 'enemy' ? battleCreatures?.enemy : battleCreatures?.my;
          if (creatures && creatures.length > 0) {
            const starterKeySet = new Set(
              starter
                .map((n) => (n ? nameKey(resolvePetNameForSide(n, side)) : ''))
                .filter(Boolean),
            );
            const creatureKeySet = new Set(
              creatures
                .flatMap((c) => [creatureIdentityName(c) ?? '', (c?.name ?? '').trim()])
                .map((n) => (n ? nameKey(resolvePetNameForSide(n, side)) : ''))
                .filter(Boolean),
            );
            // ADR-217 同款信任判据：conf 名 ∪ 帧内名 任一命中 0x3bc 名单即本局
            //（只用 conf 名会把全改名的本局误判成上一局残留整份丢弃）。
            const trusted =
              starterKeySet.size === 0 || [...starterKeySet].some((k) => creatureKeySet.has(k));
            if (trusted) {
              let upgraded = 0;
              // ★ ADR-364：物种并入同按 clusterId 槽位自证取块（数组下标 = 揭示序；
              // 报错 64 的「creature 顺序 ≠ 名单槽序」错位守卫保留作纵深防线）。
              const creatureAt = creatureSlotLookup(creatures).at;
              for (let i = 0; i < 6; i += 1) {
                if (!rosterFromStarter[i] || !names[i]) continue;
                const species = resolvePetNameForSide(
                  (creatureIdentityName(creatureAt(i)) ?? '').trim(),
                  side,
                );
                if (!species || nameKey(species) === nameKey(names[i])) continue;
                // 2026-11-10（报错 64）：**名单名已是图鉴物种名 ⇒ 这不是「昵称→物种」改名，
                // 而是第 i 只 creature 与第 i 个名单槽不是同一只**。
                //
                // 0x1316 的 creature 顺序 ≠ 名单槽序（实机 slotMap `enemy:[1,0,...]` 即证据），
                // 下标硬对会走改名分支把 A 的血/效果搬到 B：龙棋士(14/715) 的剩余血量被
                // 搬到新月鹭名下，面板就出现「701 伤害后仍满血 141/141」的串位。
                // 名字已是物种名时只可能是错位——**不猜、不搬**（L1-019），跳过该槽。
                if (catalogSpeciesNames.has(nameKey(names[i]))) {
                  diagLog(
                    'proto-truth',
                    `creature 物种并入跳过（${side} 槽${i}）：「${names[i]}」已是物种名，`
                      + `与第 ${i} 只 creature「${species}」疑为错位而非改名（不搬血/效果）`,
                  );
                  continue;
                }
                maybeRegisterPetNameAlias(names[i], species);
                renamePetEverywhere(names[i], species, {
                  side,
                  skipStarterSources: true,
                });
                names[i] = species;
                rosterFromStarter[i] = false;
                upgraded += 1;
              }
              if (upgraded > 0) {
                diagLog(
                  'proto-truth',
                  `creature 物种并入（enemy）：${upgraded} 槽昵称→物种（先验/预估链随之恢复；明细见别名登记行）`,
                );
              }
            }
          }
        }
        // 2026-10-21（beta 实机名单错配取证面）：名单装配来源留痕（每侧每次变化一条）——
        // 报错快照里「名字从哪来」不再靠推断：首发名 vs 0x132c 行名 vs 用户修正。
        const assemblySig = `${side}|${starter.slice(0, 6).join('|')}|${names.join('|')}|${rows.length}`;
        if (lastRosterAssemblySig.get(side) !== assemblySig) {
          lastRosterAssemblySig.set(side, assemblySig);
          diagLog(
            'proto-truth',
            `名单装配（${side}）：首发[${starter.slice(0, 6).join('、') || '-'}] + 0x132c ${rows.length} 行 ⇒ 生效[${names.join('、') || '-'}]`,
          );
        }
      }
      const nonEmpty = names.filter(Boolean);
      // V53：出战位 = 该侧最近施放簇（**派生挂起中**——字段语义待帧对表，当前恒 ''=诚实，
      // 不再用池簇猜——池=全队语义已证伪）。技能 = 出战簇的技能账本（我方=池全量，敌方=随
      // 施放累积的已观测集），双侧统一从 clusterSkillIds 取。
      // F-44 钥匙扣（2026-10-07 晚验收）：出战位激活。V53 施放簇派生挂起后 activeName
      // 恒空 ⇒ 引擎 current 恒 pets[0]——预估不随换人走（用户 2026-09-24 定音被悬空）+
      // 敌方技能区恒首局内容 + 错位探针反复降级（11:45 起 115 次降级的级联根因）。
      // 改**观察驱动双源**：①noteActivePet（dead_info 阵亡时刻双出战位，poller 喂入）
      // ②lastCastPetBySide（V60b 已归属施放宠账本）。均无 ⇒ 诚实空（不猜）。
      // 2026-10-19（用户口径：首发优先协议/引擎，视觉不可靠）：0x131a creature 的
      // `myOnField`（我方）/ 带动态技能栏的敌方 wrapper 是**当前出战**的直接观测 ⇒
      // 优先级最高；其次才是 dead_info 观察 / 施放账本。均无 ⇒ 诚实空（不猜）。
      // ADR-260 P1：Rust 真相快照出战 = 最高优先（证据加权仲裁在 reducer 单点完成）。
      // ADR-452 S1（L1-020）：视觉只记 `visionConflicts`，不再参与任何出战仲裁。
      // ADR-444 D1.3：槽位只读 Rust `active.slot`（0 基），TS 不再用任何名单 indexOf 造槽。
      const truthInfo = getTruthActiveInfo(side);
      const truthActive = truthInfo?.confirmed ? truthInfo.pet : null;
      const overrideActive = overrideActiveFor(side) ?? truthActive ?? '';
      const creatureNow = creatureActive[side];
      // 2026-10-19（实机「烟花伯爵 0/383 仍显示在场/换人后不更新」）：出战名优先链
      // 必须**过滤已阵亡名**——死亡事件可能缺帧（0x1324 et=7 整局不发），协议 hp=0 是
      // 同一事实的兜底证据；旧实现仅看 death 集合，0 血旧出战会长期压住新出战。
      const hpStateOf = (name: string): { hp: number; hpMax: number } | undefined => {
        if (!name) return undefined;
        const resolved = resolvePetNameForSide(name, side);
        return hpByNameAll.get(sideNameKey(side, resolved)) ?? hpByNameAll.get(sideNameKey(side, name));
      };
      const defeatedForActive = (name: string): boolean => {
        if (!name) return false;
        if (isProtocolPetDead(side, name)) return true;
        const hp = hpStateOf(name);
        return !!hp && hp.hpMax > 0 && hp.hp <= 0;
      };
      const overrideDead = defeatedForActive(overrideActive);
      const creatureDead = creatureNow?.name ? defeatedForActive(creatureNow.name) : false;
      const lastCast = lastCastPetBySide[side] ?? '';
      const lastCastDead = lastCast ? defeatedForActive(lastCast) : false;
      // ★ 2026-11-14 局12（用户「我方出战未判定」导致技能面/军师/号位全线停摆）：
      // **0x1316 开局阵容的 `pos` 就是出战位**——`pos != null` 即「已入场」（实测：机幕方舟
      // pos=1，其余为 null）。creature 链（onField/动态栏）在部分对局整侧为空时，此前
      // activeName 直接落空 ⇒ 面板判定「未判定」⇒ 一切停摆。
      // 现口径：creature 缺席时用**协议阵容 pos** 兜底（协议事实，不是推断）；
      // 多个 pos 只取第一个并留痕一次（多只为异常，不静默选一个当确定值）。
      const enterActive = (() => {
        const enter = getEnterLineup();
        const rows = enter ? (side === 'my' ? enter.my : enter.enemy) : [];
        const on = rows.filter((r) => r.pos != null && r.name);
        if (on.length === 0) return '';
        if (on.length > 1) {
          const k = `enter-active-multi:${side}:${on.map((r) => r.name).join('|')}`;
          if (k !== lastEnterActiveLogged) {
            lastEnterActiveLogged = k;
            diagLog('proto-truth', `开局阵容出现 ${on.length} 个出战位（${side}）——取首个并标推定`);
          }
        }
        // 2026-12-23：首发兜底同样必须过滤已阵亡——阵亡后 active 清空/换人观测未到时，
        // 旧实现把死首发重新当出战（实机 罗隐/龙息帕尔阵亡后 truth/engine 回退到死咔咔鸟）。
        const lead = on[0].name;
        return defeatedForActive(lead) ? '' : lead;
      })();
      const activeName = resolvePetNameForSide(
        (overrideActive && !overrideDead ? overrideActive : '')
          || (creatureNow?.name && !creatureDead ? creatureNow.name : '')
          || enterActive
          || (lastCast && !lastCastDead ? lastCast : '')
          || '',
        side,
      );
      const activeKey = activeName ? nameKey(resolvePetNameForSide(activeName, side)) : '';
      // ADR-444 D1.3：名字兜底必须**唯一命中**（多匹配 ⇒ -1，不猜）。
      const slotByName = (() => {
        if (!activeKey) return -1;
        const hits: number[] = [];
        names.forEach((n, i) => {
          if (n && nameKey(resolvePetNameForSide(n, side)) === activeKey) hits.push(i);
        });
        return hits.length === 1 ? hits[0] : -1;
      })();
      const activeSlot = (() => {
        // ADR-444 D1.3：Rust 投影优先；名字一致才用其槽（覆盖观察可能比 Rust 新）。
        if (truthInfo && truthInfo.pet && !truthInfo.nonMain && activeKey) {
          const samePet =
            nameKey(resolvePetNameForSide(truthInfo.pet, side)) === activeKey;
          if (samePet && truthInfo.slot != null) return truthInfo.slot;
          if (samePet) return slotByName; // slot_unassigned：身份已确认，槽未锚定
        }
        return slotByName;
      })();
      // 出战簇：**只认 Rust 已确认 active.cluster**（ADR-454 D6：删除按名扫簇）。
      // Rust 未确认/无簇 ⇒ 才允许「本侧最近施放簇」兜底，且必须同名 + 侧别自证；
      // 仍无 ⇒ 0（面不可用，显式降级，不用名字猜）。
      const activeCluster = (() => {
        if (truthInfo && truthInfo.confirmed && truthInfo.pet && !truthInfo.nonMain && activeKey) {
          const samePet =
            nameKey(resolvePetNameForSide(truthInfo.pet, side)) === activeKey;
          if (samePet && typeof truthInfo.cluster === 'number' && truthInfo.cluster > 0) {
            return truthInfo.cluster;
          }
        }
        const lastCast = lastCasterCluster[side] ?? 0;
        if (lastCast > 0) {
          const lastCastName = clusterToName.get(lastCast);
          const samePet =
            activeKey !== '' &&
            !!lastCastName &&
            nameKey(resolvePetNameForSide(lastCastName, side)) === activeKey;
          if (samePet && sideOfClusterTruth(lastCast) === side) return lastCast;
        }
        return 0;
      })();
      if (nonEmpty.length === 0 && activeCluster === 0) return null;
      const formByName: Record<string, string> = {};
      const hpByName: Record<string, { hp: number; hpMax: number }> = {};
      // ADR-350 C（2026-11-17 局17）：f91 等级真值随名单上面板消费面（镜像 Lv 回落源）。
      const levelByName: Record<string, number> = {};
      // ★ CORR-RECOG-003（多形态同名 4×卡瓦重）：`rows.find(r => r.name === n)` 首个
      // 命中会让全部同名槽拿到**同一只**的形态（互相覆盖、显示随写入序跳变）。
      // 同名行 >1 或名单同名 >1 ⇒ 按名不可定形态 ⇒ 不入表（留空 = 未知，消费端走
      // 逐槽源/手选；L1-019 不猜）。名字唯一时行为与旧版一致。
      const nameCount = new Map<string, number>();
      for (const n of names) {
        if (n) nameCount.set(n, (nameCount.get(n) ?? 0) + 1);
      }
      for (const n of names) {
        if (!n) continue;
        const rowHits = rows.filter((r) => r.name === n);
        const ambiguous = rowHits.length > 1 || (nameCount.get(n) ?? 0) > 1;
        const f = ambiguous ? '' : (rowHits[0]?.form ?? sideScopedGet(nameToFormAll, side, n) ?? '');
        if (f) formByName[n] = f;
        const hp = sideScopedGet(hpByNameAll, side, n);
        if (hp) hpByName[n] = hp;
        const lv = sideScopedGet(liveLevelByName, side, n);
        if (typeof lv === 'number' && lv > 0) levelByName[n] = lv;
      }
      // ★ ADR-370（局26 直后实证：敌「只放 1 技却显示 4 个协议技」）：下方 IIFE 记录本次
      // 面簇，供「敌方面观测锚定」消费（见 faceIds 之后的后处理）。
      let skillsFaceCluster = 0;
      const faceIds: number[] = (() => {
        // ★ 2026-11-18 局19（ADR-354 续批）：面源优先级重排——**服务器池面第一**。
        // 局19 实锤：creature f12/动态栏给出**混合面**（厉毒修萝 = 吹炎/趁火打劫/先发制人/
        // 缠丝劲，2 真 2 假），把引擎里**本来就正确的面**（带入配置 = 服务器池面
        // 感染病/趁火打劫/连续毒针/缠丝劲）覆盖掉 ⇒ 用户「还是不对」。0x131a 池
        // `equippedIds` 是服务端逐回合下发的**这一只现在实际带哪 4 技**（模块头：唯一真值），
        // 簇身份经三重校验（槽位直取/名字校验/簇主否决）后可信度高于客户端侧 f12/动态栏。
        // f12/动态栏降为**池面缺席时的兜底**（它们各自修过的串宠/进化问题仍由校验承担）。
        let faceCluster = 0;
        {
          const slotCluster = getProtocolClusterForSlot(side, activeSlot);
          if (slotCluster != null && slotCluster > 0) faceCluster = slotCluster;
        }
        if (faceCluster <= 0) faceCluster = activeCluster;
        // 簇↔名已知时校验：名字对不上 ⇒ 该簇不是这只宠（防换人滞后/错配）。
        if (faceCluster > 0 && activeName) {
          const clusterName = clusterToName.get(faceCluster);
          if (clusterName && !samePetIdentity(clusterName, activeName)) {
            faceCluster = 0;
          }
        }
        // ADR-454 D6：跨侧守卫**前移并真拒绝**（旧实现只 diagLog、面已消费）。
        // 判据：簇主 playerId 优先；缺席才用段基解码。已知归属 != 本侧 ⇒ 面簇清零，
        // 不读该簇的池面/携带面；计数供黑匣子归因。
        if (faceCluster > 0) {
          const owner = clusterOwner.get(faceCluster);
          const known = owner != null ? sideOfPlayer(owner) : sideOfClusterTruth(faceCluster);
          if (known !== 'unknown' && known !== side) {
            skillFaceSideRejects += 1;
            diagLog(
              'proto-truth',
              `[identity·键碰撞] ${side} 面簇 ${faceCluster} 实际侧=${known}（簇主/段解码）` +
                `——面源跨侧，已拒绝（faceCluster=0，不计入本侧携带面）`,
            );
            faceCluster = 0;
          }
        }
        // ADR-370：面簇交棒给「敌方面观测锚定」后处理。
        skillsFaceCluster = faceCluster;
        // ① 服务器池面：恰好 4 技（完整携带面）才直接采用；残缺（<4）不截断着用。
        if (faceCluster > 0) {
          const equipped = clusterEquippedIds.get(faceCluster) ?? [];
          if (equipped.length === 4) return equipped.slice(0, 4);
        }
        // ② creature f12 携带表（2026-11-02 引入，修 B 的技能被附给 A）；≥2 条才够上屏。
        {
          // ADR-258：不再取 myOnField[0]（整队列表）；只认 onField=true，多只取最近入场。
          const onList = side === 'my'
            ? (battleCreatures?.myOnField ?? []).filter((c) => c.onField === true)
            : (battleCreatures?.enemy ?? []).filter((c) => c.onField === true);
          const creature = onList
            .slice()
            .sort((a, b) => (b.enterIndex ?? -1) - (a.enterIndex ?? -1))[0];
          const carried = creature?.carriedSkillIds ?? [];
          if (carried.length >= 2) return carried;
        }
        // ③ 动态技能栏（进化后 7 技；仅当所属宠名与当前出战一致时采用）。
        {
          const dyn = activeDynamicSkills[side];
          const dynMatch =
            dyn.ids.length > 0
            && !!dyn.name
            && !!activeName
            && samePetIdentity(dyn.name, activeName);
          if (dynMatch) return dyn.ids;
        }
        if (faceCluster <= 0) return [];
        // ④ 池面残缺时退回：池面部分（≤4）→ 施放观测（≤4）。
        //（并集口径 2026-11-04 已废止 CORR-BATTLE-052：携带面与行动史不混。）
        const equipped = clusterEquippedIds.get(faceCluster) ?? [];
        const castObserved = [...(clusterCastSkillIds.get(faceCluster) ?? [])];
        if (equipped.length > 0) return equipped.slice(0, 4);
        if (castObserved.length > 0) return castObserved.slice(0, 4);
        // ADR-452 S1（L1-020）：视觉技能栏不再兜底——协议面全缺席 = 空面（诚实降级）。
        return [];
      })();
      // ★ ADR-370（局26 直后实证，黑匣子同日抓到同一现象）：**敌方面观测锚定**。
      // 证据：2026-11-19 05:23 镜像局——敌方「古卷执政官」观测只有 1 技（应对！斩断），
      // 面板却显示 4 技[折射|棘突|气泡|闪燃]（黑匣子差异行原文「敌技 显[4] 观测[1]」，
      // 与观测**零交集**）。敌方无池面（ADR-369），面源退到 creature f12/动态栏时是
      // 已知混合面（ADR-354「2 真 2 假」）。规则（证据赢猜测，L1-019）：
      // ①观测量 > 0 时，**观测技优先进入面**；面里多余项从尾裁掉（上限 4）；
      // ②面与观测零交集 ⇒ 全部改用观测面（拒收 f12/动态栏混合面）并留痕。
      // 只对敌方生效：我方池面是国家队级真值（ADR-354 续批口径），不动。
      // ★ ADR-379（局27 G27-3/G27-8）：锚定门控**去掉 `skillsFaceCluster > 0` 硬依赖**——
      // 敌方池结构上不下发（ADR-369）⇒ 敌 creature 未绑簇时面簇恒 0，旧门控让锚定整局
      // 不触发（f12 混合面原样上屏、观测技进不了面）。观测来源改走三档降级
      //（面簇 → 出战名账本 → 本侧最近施放簇），判定在纯函数 `selectObservedIds`。
      const anchoredIds: number[] = (() => {
        if (side !== 'enemy') return faceIds;
        const clusterCasts = (cluster: number): number[] =>
          cluster > 0 ? [...(clusterCastSkillIds.get(cluster) ?? [])] : [];
        const lastCaster = lastCasterCluster.enemy ?? 0;
        const sel = selectObservedIds({
          faceCluster: skillsFaceCluster,
          clusterCasts: clusterCasts(skillsFaceCluster),
          activeNameKnown: !!activeName,
          nameCasts: activeName ? castSkillIdsForPetName('enemy', activeName) : null,
          // 名字与簇双缺席：只允许「本侧最近施放簇」兜底（F-137 同款——此时无身份可比，
          // 但也只有这一只可能刚行动；有名字时一律按名字，绝不串到别的宠）。
          lastCasterCasts:
            !activeName ? clusterCasts(lastCaster) : null,
        });
        if (sel.ids.length === 0) return faceIds;
        const res = anchorEnemyFace({
          faceIds,
          observedIds: sel.ids,
          nameOf: (id) => PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? skillById.get(id)?.name ?? '',
          // 应对变体归一：施放观测常是「应对！斩断」（7140091），面里是基础「斩断」
          // （7140090）——按 id 比对会误判零交集，按**去前缀名**比对（同一技能的两种形态）。
          normalize: (n) => nameKey(n.replace(/^应对！/, '')),
        });
        if (res.action !== 'unchanged') {
          const nm = (ids: number[]): string =>
            ids.map((id) => PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? skillById.get(id)?.name ?? `#${id}`).join('/');
          diagLog(
            'proto-truth',
            `${res.action === 'merged' ? '敌方面并入观测' : '敌方面拒收（与观测零交集）'}`
              + `（源=${sel.source === 'face-cluster' ? '面簇' : sel.source === 'pet-name' ? '出战名' : '最近施放'}）：`
              + `面[${nm(faceIds)}] 观测[${nm(sel.ids)}] ⇒ [${nm(res.ids)}]`,
          );
        }
        return res.ids;
      })();
      const skills: ProtocolSkill[] = anchoredIds.map((id) => {
        const meta = skillById.get(id);
        // 第 4 条（2026-10-13 用户反馈）：技能面板名同走协议权威表（7130330 图鉴错名
        // 「虫蛊」实为振翅——此前此处直用图鉴名，面板显示脏名）。
        const rawName = PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? meta?.name ?? '';
        // V53：图鉴占位名「？？？」同未收录口径（不把占位当真名上屏）。
        const known = rawName !== '' && rawName !== '？？？';
        return {
          id,
          name: known ? rawName : '技能（未收录）',
          type: meta?.type ?? '',
          power: meta?.power ?? 0,
          energyCost: meta?.energyCost ?? 0,
        };
      });
      // ADR-448 L0（纯日志）：技能面选源审计 + 身份键碰撞。回答「这只的技能面从哪个簇/
      // 实体/名字来、为什么串到别只」——变化才打，不刷屏。
      {
        const nm = (ids: number[]): string =>
          ids
            .map((id) => PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? skillById.get(id)?.name ?? `#${id}`)
            .join('/') || '-';
        const faceName = skillsFaceCluster > 0 ? clusterToName.get(skillsFaceCluster) ?? '' : '';
        const faceOwner = skillsFaceCluster > 0 ? clusterOwner.get(skillsFaceCluster) : undefined;
        const faceSide = skillsFaceCluster > 0 ? sideOfClusterTruth(skillsFaceCluster) : 'unknown';
        const faceEntity = skillsFaceCluster > 0 ? entityOfCluster(skillsFaceCluster) : null;
        const composed = nm(anchoredIds);
        const sig =
          `${activeName}|${activeSlot}|${skillsFaceCluster}|${faceEntity ?? '-'}|${faceName}|` +
          `${faceSide}|${faceOwner ?? '-'}|${nm(faceIds)}|${composed}`;
        if (lastSkillFaceAuditSig.get(side) !== sig) {
          lastSkillFaceAuditSig.set(side, sig);
          diagLog(
            'proto-truth',
            `[skill-face] side=${side} active=${activeName || '-'} slot=${activeSlot}` +
              ` faceCluster=${skillsFaceCluster} faceName=${faceName || '-'} faceSide=${faceSide}` +
              ` faceOwner=${faceOwner ?? '-'} faceEntity=${faceEntity ?? '-'}` +
              ` face=[${nm(faceIds)}] composed=[${composed}] activeCluster=${activeCluster}`,
          );
        }
        // 典型串宠形态：面簇的 entity 恰好等于另一簇 id，且两簇名字不同。
        if (faceEntity != null && faceEntity !== skillsFaceCluster) {
          const entityClusterName = clusterToName.get(faceEntity) ?? '';
          if (entityClusterName && nameKey(entityClusterName) !== nameKey(faceName)) {
            const key = `entity-as-cluster:${skillsFaceCluster}:${faceEntity}:${faceName}:${entityClusterName}`;
            if (!seenIdentityCollisions.has(key)) {
              seenIdentityCollisions.add(key);
              diagLog(
                'proto-truth',
                `[identity·键碰撞] ${side} 面簇 ${skillsFaceCluster}（${faceName || '-'}）的 entity=${faceEntity}` +
                  ` 同时是另一簇 ${faceEntity}（${entityClusterName}）——entity/cluster 键空间混用，技能面可能串宠`,
              );
            }
          }
        }
      }
      return {
        activeCluster,
        activeName,
        skillNames: skills.map((sk) => sk.name),
        skills,
        playerId: playerId ?? 0,
        rosterNames: names,
        rosterFromStarter,
        rosterForms: names.map((n) => formByName[n] ?? ''),
        activeSlot,
        activeSlotBase: 0,
        activeSource: truthInfo?.source ?? 'none',
        activeReason: truthInfo?.reason ?? null,
        ...(prevSideTruth?.activeObservedAt ? { activeObservedAt: prevSideTruth.activeObservedAt } : {}),
        activeForm: activeSlot >= 0 ? formByName[names[activeSlot]] ?? '' : '',
        formByName,
        hpByName,
        levelByName,
      };
    };
    // V50：roster（0x132c）缺席时从 0x131a 池的 playerId 集合取敌方 pid——掉线局/局末局
    // roster 空导致旧实现 enemyPid=null ⇒ truth.enemy=null ⇒ 敌方整层回落引擎占位
    // （「敌方预估暂无可用/敌方配置只剩名」的根因之一）。池 playerId = 协议真值，非猜。
    const enemyPid = myPlayerId !== null
      ? ([...playerRoster.keys()].find((pid) => pid !== myPlayerId) ??
         [...clusterOwner.values()].find((pid) => pid !== myPlayerId) ??
         null)
      : null;
    const my = build('my', myPlayerId);
    if (JSON.stringify(my) !== JSON.stringify(truth.my)) {
      truth = { ...truth, my };
      changed = true;
    }
    const enemy = build('enemy', enemyPid);
    if (JSON.stringify(enemy) !== JSON.stringify(truth.enemy)) {
      truth = { ...truth, enemy };
      changed = true;
    }
    // V52 面板事件日志：双方真值构建摘要（变化才记）——敌方预估/配置「暂无」从此可判
    // 是 truth.enemy=null（名单/池缺失）还是下游消费断链。
    {
      const fmt = (t: ProtocolSideTruth | null) =>
        t
          ? `${t.rosterNames.filter(Boolean).length}名/出战=${t.activeName || '-'}/技${t.skills.length}`
          : 'null';
      const digest = `my(${fmt(my)}) enemy(${fmt(enemy)})`;
      if (digest !== lastTruthDigest) {
        lastTruthDigest = digest;
        diagLog('proto-truth', `双方真值构建：${digest}`);
      }
    }
  }

  // ③ 0x1322 宣告动作（技能/特殊动作）→ 操作区素材。
  try {
    const raw = await invoke<string>('assistant_protocol_battle_action');
    if (raw && raw !== '{}') {
      const act = JSON.parse(raw) as {
        describe?: string;
        skillId?: number | null;
        special?: string | null;
        msgType?: string | null;
      };
      // ADR-221 D2：0x130b = 本机锁招（我出的手）——「我参战了」的最硬证据
      //（观战局恒 0 命中，反馈 42 会话 386KB 日志零次）。msgType 原文形如 '0x130b'。
      if (act.msgType === '0x130b') noteEvidence0x130b();
      const desc =
        act.special ?? (act.skillId != null ? skillById.get(act.skillId)?.name ?? null : null);
      // V60b：0x1322 宣告只留痕（不再参与换人行判定——单值缓存错过率高，见模块注释）。
      if (act.special === '换人') {
        diagLog('proto-truth', '0x1322 换人宣告（观察侧待施放变化产出换人行，V60b）');
      }
      if (desc && desc !== truth.lastAction) {
        truth = { ...truth, lastAction: desc };
        changed = true;
      }
    }
  } catch {
    /* 旧壳 */
  }

  // ③b 批 1（ADR-353）：实时决策采样 tick——观测快照 + 指令环 drain + 样本落盘。
  // 挂在本脉冲流里（RM-REC 口径：新数据面并入 watcher 脉冲，不另起轮询）；采样器
  // 自吞异常，任何失败不影响本函数。myPlayerId / 我方名单就地取（防 import 环）。
  try {
    decisionSamplerTick(getMyPlayerId(), truth.my?.rosterNames ?? undefined);
  } catch {
    /* 采样失败不影响真值链 */
  }

  // ④ 共鸣魔法使用（0x131a f44.f8）→ 操作区提示。
  try {
    const raw = await invoke<string>('assistant_protocol_magic_usage');
    if (raw && raw !== '[]') {
      const rows = JSON.parse(raw) as Array<{
        playerId: number;
        targetEntityId: number;
        magicId: number;
      }>;
      // 魔法名**双表合并**（2026-09-24 二次修正）：协议 magicId（100002=愿力强化…1000XX 段）
      // 与种子表 item_id（104001~104007）/skill_id（7010XXX）是**三套编码空间**——上一轮误把
      // 种子表当协议空间替换原表，反而全失配（愿力强化 100002 显示数字）。协议段表为，
      // 种子表并入作 104XXX/7010XXX 补充键；未知名继续 `魔法{id}`（不猜，如实登记）。
      if (MAGIC_NAMES === null) {
        MAGIC_NAMES = { ...FALLBACK_MAGIC_NAMES };
        try {
          const mod = await import('@web/data/seedDataSource');
          const data = await mod.seedDataSource.loadResonanceMagics();
          for (const m of data.resonance_magics ?? []) {
            if (!m) continue;
            if (typeof m.item_id === 'number' && m.name) MAGIC_NAMES[m.item_id] = m.name;
            if (typeof m.skill_id === 'number' && m.name) MAGIC_NAMES[m.skill_id] = m.name;
          }
          diagLog('proto-truth', `共鸣魔法名表就绪 ${Object.keys(MAGIC_NAMES).length} 键（协议段+种子双空间）`);
        } catch {
          diagLog('proto-truth', '共鸣魔法种子表加载失败，退回协议段内置表');
        }
      }
      // V46.4 兜底②（行动回放多数派）：0x131a 回放是我方视角，pet_state.f1 = 参与宠的
      // 归属玩家 ⇒ 多数派 = 我方 playerId。0x132c 缺席局（镜像局实测两连）由此解盲，
      // 死讯帧的 ownerId 判别器随即可用。
      // ADR-080：手动锚点优先于多数派（直接判等——消除「回放是我方视角」的视角启发式）。
      // ★ ADR-392：陈旧锚点不享受该优先（自己两号互打时它会压过多数派判反侧别）；
      // 多数派本身 = 录制端当前登录账号的视角，恰是换号后的正确主体。
      if (myPlayerId === null && rows.length > 0) {
        const manualId = manualOwnIdentity && !manualOwnIdentity.stale ? manualOwnIdentity.playerId : 0;
        if (manualId > 0 && rows.some((r) => r.playerId === manualId)) {
          setMyPlayerId(manualId, '行动回放手动锚点命中');
        }
      }
      if (myPlayerId === null && rows.length > 0) {
        const votes = new Map<number, number>();
        for (const r of rows) votes.set(r.playerId, (votes.get(r.playerId) ?? 0) + 1);
        let bestPid = 0;
        let bestN = 0;
        for (const [pid, n] of votes) {
          if (n > bestN) { bestPid = pid; bestN = n; }
        }
        if (bestPid > 0) setMyPlayerId(bestPid, `行动回放多数派 ${bestN}/${rows.length}`);
      }
      // V48 **规则级校验**（2026-09-27 用户金标准）：共鸣魔法一局只能携带一种。因此
      // 「同一玩家一局内出现 ≥2 个不同 magicId」即**证伪**「该字段=携带的共鸣魔法」。
      // F-77（2026-10-11 用户实锤「游戏未上线闪焰爆发」——数据真实性红线）**撤回 F-70
      // 的降级**（多 id 时 ⚠ 标注后照显）并加码：本通道（0x131a f44.f8）**永不渲染**。
      // 本局实证：我方真实携带=愿力强化（100002，0x132c f35 + 手动记录双证），本通道
      // 却投递 280001（280xxx=**特性 id 段**，裁决 280025 同段）与 100003（名表映射到
      // **未上线**的闪焰爆发）——即使单 id 恰命中名表也照样是假数据。魔法显示唯一
      // 权威源 = 0x132c f35 resonance（见下方 ①′）；本通道只留证伪/原始观测日志。
      for (const r of rows) {
        const seen = magicIdsByPlayer.get(r.playerId) ?? new Set<number>();
        seen.add(r.magicId);
        magicIdsByPlayer.set(r.playerId, seen);
      }
      for (const [pid, ids] of magicIdsByPlayer) {
        if (ids.size >= 2 && !magicViolationLogged.has(pid)) {
          magicViolationLogged.add(pid);
          diagLog(
            'proto-truth',
            `共鸣魔法字段证伪：player=${pid} 一局内出现 ${ids.size} 个不同 magicId（${[...ids].join(',')}）——违反「一局一种」规则，本通道**不予采信**（F-77：永不渲染；魔法显示走 0x132c f35）`,
          );
        }
      }

      // ①′ F-77：携带共鸣魔法显示（权威源 = 0x132c f35 resonance——客户端玩家 = 我方；
      // 名字经 skill_id 空间解析：种子表 7010020→愿力强化，本局与手动记录一致判对）。
      // 队伍级事实 ⇒ 无精灵名、不写「使用」（V48 口径：携带≠使用）。键稳定 per skillId
      // （mg: 前缀跨回合存活，一局恰一条；F-75a 同款禁时间桶）。
      try {
        const rmRaw = await invoke<string>('assistant_protocol_resonance');
        if (rmRaw && rmRaw !== 'null') {
          const rm = JSON.parse(rmRaw) as { skillId?: number | null };
          if (typeof rm.skillId === 'number' && rm.skillId > 0) {
            const name = MAGIC_NAMES[rm.skillId];
            if (name) {
              // 2026-11-04：协议共鸣魔法名对外可见（引擎播种用 —— 未导入队伍时
              // `getImportedResonanceMagic()` 为空 ⇒ 引擎 has_resonance_magic() 恒 false
              // ⇒ 合法动作里没有愿力；协议已给出就该用它，而不是让引擎瞎猜）。
              protocolResonanceName = name;
              if (pushAction(`mg:res:${rm.skillId}`, 'magic', 'my', `我方 携带共鸣魔法：${name}`, false)) {
                changed = true;
              }
            } else if (!resonanceUnknownLogged.has(rm.skillId)) {
              resonanceUnknownLogged.add(rm.skillId);
              diagLog('proto-truth', `携带共鸣魔法 skillId=${rm.skillId} 名表未命中（原始观测留痕，不上屏——L1-019）`);
            }
          }
        }
      } catch {
        /* 旧壳 */
      }
    }
  } catch {
    /* 旧壳 */
  }

  // ④′ 2026-11-10（用户口径「共鸣的动作作为独立的一个操作」）：**共鸣使用**独立成行。
  //
  // 数据源 = `0x130c` 的 `magic_op_info`（`BattleRoleMagicOpInfo{state,pet,skill,upPet}`）——
  // 「这一回合真的用了共鸣」的**动作真值**。与三者严格区分：
  //   · 携带（`0x132c f35`，上面 `mg:res:` 行）——队伍级事实；
  //   · 回放观测（`0x131a f44.f8`）——F-77 已判**永不渲染**（曾投递假 magicId）；
  //   · 本通道（`0x130c`）——动作，`countsAsAction = true`。
  try {
    const opsRaw = await invoke<string>('assistant_protocol_resonance_ops');
    if (opsRaw && opsRaw !== '[]') {
      const ops = JSON.parse(opsRaw) as Array<{
        state?: number | null;
        petId?: number | null;
        skillId?: number | null;
        upPetId?: number | null;
        source?: string | null;
      }>;
      for (const op of ops) {
        const sid = typeof op.skillId === 'number' ? op.skillId : 0;
        if (sid <= 0) continue; // 无技能 id ⇒ 无可呈现的共鸣动作（不猜）
        const name = MAGIC_NAMES?.[sid] ?? `魔法${sid}`;
        const up =
          typeof op.upPetId === 'number' && op.upPetId > 0 ? `（上阵 ${op.upPetId}）` : '';
        // 只写「使用」；键用 skillId+pet+state（同一动作回显幂等）。
        if (
          pushAction(
            `mg:use:${sid}:${op.petId ?? 0}:${op.state ?? -1}`,
            'magic',
            'my',
            `我方 使用共鸣魔法：${name}${up}`,
            true,
            { skillId: sid },
          )
        ) {
          changed = true;
        }
      }
    }
  } catch {
    /* 旧壳 */
  }

  // ⑤ 0x1324 表演流 et=1（本回合实际施放技能；回合切换清空）→ 对局动态"出招"真值。
  try {
    const turn = await readTurnHint();
    if (turn !== null && turn !== castTurn) {
      castTurn = turn;
      // F-43④：回合边界推进 ⇒ 先强制收束上一回合累积桶（防敌方行缺失回合永不闭合）。
      // ADR-094：判定在 Rust（boundary 决策），此处 ⑤ 位置驱动（动作推入之前，不串轮）。
      forceFinalizeRoundAtBoundary(turn);
      if (truth.casts.length > 0) {
        truth = { ...truth, casts: [] };
        changed = true;
      }
      // F-44①（2026-10-07 晚实锤「前 2 回合操作混在一起」）：**不再清 seenCastKeys**——
      // Rust 侧 0x1324 是滚动 60 帧缓冲，回合切换后旧事件仍在窗口内重放；此前随回合
      // 清空去重键 ⇒ 旧回合事件（同 ordinal 同键）被当新事件重新入列，跨回合混显。
      // 去重键改为整局存活（新对局 resetClusterMaps 清），滚动重放全部被去重拦下。
    }
    // 2026-10-20（F-183）：主消费口 = **取走并清空**（Rust 缓存改为跨帧滚动累积，
    // 3s 轮询间隔内的事件不再被后一帧整串覆盖丢失；消费后清空防旧事件跨回合重放）。
    // 旧壳无该命令 ⇒ 回落旧读口（行为与之前一致，仅新壳获得防丢能力）。
    let raw: string;
    try {
      raw = await invoke<string>('assistant_protocol_perform_events_drain');
    } catch {
      raw = await invoke<string>('assistant_protocol_perform_events');
    }
    // ★ ADR-359：解析与目录门控分开处理——
    // ①解析失败计 dropBatchException（旧实现静默吞掉整批）；
    // ②目录未就绪时**先计数再丢弃**（drain 已清 Rust 缓存，事件不会再来）；
    // ③**重试队列与本次是否有新事件无关**（旧实现把重试塞进 `raw !== '[]'` 分支 ⇒
    //   静默期那拍永不重试，归属迟到的事件会永久滞留到结算清缓存）。
    let incomingRows: Array<PerformEventRow> = [];
    if (raw && raw !== '[]') {
      try {
        incomingRows = JSON.parse(raw) as Array<PerformEventRow>;
        // ADR-359：分母 = 本次新到的 et=1 施放事件（不含重试重放，避免重复计数）。
        perfParity.rawEt1 += incomingRows.filter((r) => r.et === 1 && r.skillId != null).length;
      } catch {
        perfParity.dropBatchException += 1;
      }
    }
    if (!catalogsReady && incomingRows.length > 0) {
      perfParity.dropCatalogsNotReady += incomingRows.length;
      incomingRows = [];
    }
    // ★ 2026-11-14：表演流处理前再判一次身份（池可能在本节之后才处理；锚已持久化时
    // 这里就能定侧 ⇒ 换人/供给行不再「侧别缺席」）。幂等且便宜。
    if (incomingRows.length > 0 && myPlayerId === null) judgeMyPlayerId();
    {
      // 2026-10-20（F-183）：先重试上一轮归属未定的事件（Rust 已 drain，不能依赖重放）。
      const retriedRows = pendingPerformRows.length > 0 ? pendingPerformRows.splice(0) : [];
      const rows = retriedRows.length > 0 ? [...retriedRows, ...incomingRows] : incomingRows;
      /** ADR-359：重试行不计入 raw/key/logical 分母（否则同一事件被反复计）。 */
      const fromRetry = new Set<PerformEventRow>(retriedRows);
      const next = [...truth.casts];
      let grew = false;
      // 2026-10-19（实机「敌方水泡盾被显示成滚雪球」）：本批全部施放 id 预扫——横幅
      // 仲裁的歧义闸不能只看“已处理过”的施放（同批先处理的敌方 7050271 会被后处理的我方
      // 滚雪球横幅覆盖）。**按侧**统计：只有同一侧同批 ≥2 个不同 id 才算归属不明（ADR-276 T3）。
      const batchCastIdsBySide: Record<'my' | 'enemy' | 'unknown', Set<number>> = {
        my: new Set(),
        enemy: new Set(),
        unknown: new Set(),
      };
      const clusterSideOf = (r: PerformEventRow): 'my' | 'enemy' | 'unknown' =>
        typeof r.actorSlot === 'number' ? (decodeClusterSlot(r.actorSlot)?.side ?? 'unknown') : 'unknown';
      for (const r of rows) {
        if (r.et === 1 && r.skillId != null) batchCastIdsBySide[clusterSideOf(r)].add(r.skillId);
      }
      // 2026-12-25：同批**预扫防御技**（顺序无关）——协议 perform 事件块可按玩家分块排列，
      // 受击方防御技施放（吓退 60% / 等价交换 90% / 虫结阵 80% / 泡沫幻影 80%）常排在敌方
      // 伤害块之后 ⇒ 主循环里 damage 采集时 `lastDefenseCastByPet` 尚为空（实机观测 47 vs
      // 模型 110~162 的矛盾根因）。本批全部 et=1 防御技先登记，伤害再按同回合防御技取用。
      for (const r of rows) {
        if (r.et !== 1 || r.skillId == null || typeof r.actorSlot !== 'number') continue;
        const meta = skillById.get(r.skillId);
        if (!meta || meta.category !== 'defense') continue;
        const dec = decodeClusterSlot(r.actorSlot);
        const petName = clusterToName.get(r.actorSlot) ?? '';
        if (!dec || !petName) continue;
        const rawName = meta.name || '';
        if (rawName) {
          lastDefenseCastByPet.set(sideNameKey(dec.side, petName), protocolSkillNameToEngine(rawName));
        }
      }
      for (const e of rows) {
        // ADR-102：skillId=null 的行不再整行丢弃（伤害段可无技能引用）；去重键并入 et——
        // 旧键（pkt:index:ordinal:skillId）下同帧 et=4 伤害行与 et=1 施放行同键（施放行
        // 先到把伤害行 continue 掉），同步块永远进不了消费链。
        // F-75b（2026-10-11 实锤「敌技缺[聚能]×N / 愿力冲击两次施放只显一次」）：
        // (index, ordinal, skillId) 三元组**跨施放撞车**——60 帧落盘实证聚能每次施放恒
        // (1,1)、愿力冲击恒 (1,1)，而容器 f5=packetIndex 56/56 帧全唯一。键并入
        // packetIndex：同帧跨 poll 重读 = 同键（F-44① 拦重放初衷不变），新帧新施放 =
        // 新键（recast 不再被整局吞没）。旧壳无该字段 ⇒ 'p' 回退（与旧键同防重效果）。
        const key = `${e.packetIndex ?? 'p'}:${e.et}:${e.index}:${e.ordinal}:${e.skillId ?? 's'}`;
        const counted = !fromRetry.has(e);
        const isCast = e.et === 1 && e.skillId != null;
        if (seenCastKeys.has(key)) {
          if (counted && isCast) perfParity.dedupSeenKey += 1;
          continue;
        }
        if (counted && isCast) perfParity.keyEt1 += 1;
        // F-83（2026-10-11 第六局实锤：开局前 4 回合成对重复动作行）：F-75b 的「新帧=新施放」
        // 假设被证伪——同一次施放会在**多个帧**里重放（packetIndex 不同 ⇒ F-75b 键全部放行），
        // 开局缓冲爆发期一回合内同文本重复入列。修 = **施放身份时间窗**：同（施放者槽位+技能）
        // 在窗口内再次到达 ⇒ 判重放丢弃。窗口 6s 覆盖两个轮询周期；真 recast（聚能等）跨回合
        // ≥10s 且同宠追击必为不同 skillId ⇒ 不误伤（先例：F-72 续 resonance 3s 窗同型）。
        if (e.et === 1) {
          const castIdent = `${typeof e.actorSlot === 'number' ? e.actorSlot : `p${e.index}:${e.ordinal}`}:${e.skillId}`;
          const nowMs = Date.now();
          const lastMs = castReplayLastAt.get(castIdent);
          if (lastMs !== undefined && nowMs - lastMs < CAST_REPLAY_WINDOW_MS) {
            if (counted && isCast) perfParity.dedupReplayWindow += 1;
            if (!castReplayLogged) {
              castReplayLogged = true;
              diagLog('proto-truth', `施放重放拦截（F-83）：同（施放者+技能）${CAST_REPLAY_WINDOW_MS}ms 内再次到达 ⇒ 丢弃（多帧重放，非新施放）`);
            }
            continue;
          }
          castReplayLastAt.set(castIdent, nowMs);
          // ADR-359：通过两级去重 ⇒ 这事件**应当**产出一条 cs 行（口径分母）。
          if (counted && isCast) perfParity.logicalEt1 += 1;
        } else if (counted && e.et === 1) {
          // et=1 但无技能 id：本就不产行（协议缺字段），单列以免与「我们丢了」混淆。
          perfParity.et1NullSkill += 1;
        }
        seenCastKeys.add(key);
        // ADR-276 T3：施放记账**按侧**（同侧多施放才弃配；双方各出一招是常态，不是歧义）。
        if (e.skillId != null) {
          recentCastIdAtBySide[clusterSideOf(e)].set(e.skillId, Date.now());
        }
        // ADR-454 后续：新施放动作（et=1）⇒ 上一条状态 tick 的来源标签作废。
        if (e.et === 1) pendingStatusDamage = null;
        // ADR-102：同步块消费（行去重之后 ⇒ 同帧重放不重复观测；跨帧重放由
        // seenSyncKeys（ordinal+值签名）二次拦截——F-83 同病不同键）。
        if (Array.isArray(e.sync) && e.sync.length > 0) {
          // ADR-358：协议内数值自洽（伤害 ↔ HP 差分），逐行检查、回合末汇总。
          auditSyncInvariant(e.sync);
          if (applyPerformSync(e)) changed = true;
        }
        // 2026-10-20（F-166）：进化/数据更新技能栏（et=20/35）→ 出战宠技能面真值。
        if (e.petId != null && Array.isArray(e.skillBar) && e.skillBar.length > 0) {
          if (noteSkillBarUpdate(e.petId, e.skillBar)) changed = true;
        }
        // ADR-104：效果事件消费（同位次序；状态栏变化 ⇒ 重建快照）。
        if (e.effect) {
          if (applyPerformEffect(e)) {
            rebuildStatStagesTruth();
            changed = true;
          }
        }
        // ADR-105 P2：et=13 换人事件——**归阵亡回合**（事件先于下一回合 0x131a 到达，
        // 回合桶天然正确；旧 V60b「下一只施放宠变了才反推」晚一拍归下一回合是派生缺陷）。
        // 行文与 V60b 同键（sw:）⇒ 派生行自动去重让位。
        if (e.change && typeof e.change.toCluster === 'number') {
          const fromC = typeof e.change.fromCluster === 'number' ? e.change.fromCluster : 0;
          const toC = e.change.toCluster;
          // ★ 2026-11-14 供给簇绑定（机幕方舟 et=13：1→9 / 9→1 / 1→8 / 8→1 实测）：
          // creature 无 clusterId ⇒ 换入事件是「供给簇 ↔ 具体哪只」的唯一局中证据。
          // 换入目标在供给段且名字未知名：取本侧 creature 里 onField=true 的供给宠绑定。
          {
            const supplyDec = decodeSupplyCluster(toC);
            if (supplyDec && !supplyClusterToName.get(toC)) {
              const cand = supplyFromCreatures[supplyDec.side].find((p) => p.onField === true)
                ?? supplyFromCreatures[supplyDec.side].find((p) => p.confId != null && supplyClusterByConf.get(p.confId) === toC);
              if (cand) {
                if (!clusterToName.get(toC)) clusterToName.set(toC, cand.name);
                supplyClusterToName.set(toC, cand.name);
                if (cand.confId != null) supplyClusterByConf.set(cand.confId, toC);
                diagLog(
                  'proto-truth',
                  `供给簇绑定：簇${toC} = ${cand.name}（et=13 换入；conf=${cand.confId ?? '-'}）`,
                );
              }
            }
          }
          const fromName = fromC > 0
            ? resolvePetNameForSide(clusterToName.get(fromC) ?? '', sideOfClusterTruth(fromC))
            : '';
          const toName = resolvePetNameForSide(
            clusterToName.get(toC) ?? '',
            sideOfClusterTruth(toC),
          );
          const side: 'my' | 'enemy' | 'unknown' =
            typeof e.change.playerId === 'number' ? sideOfPlayer(e.change.playerId) : 'unknown';
          if (side !== 'unknown' && (fromName || toName)) {
            const pre = sidePrefix(side);
            // 2026-10-20（F-179）：强制换人帧可能是 from=to 的自换（403→403）或 from 已滞后
            // 成新宠；先按阵亡锚产出「阵亡宠 → 新宠」，不依赖协议 from 字段。
            const faintSource = lastFaintBySide[side];
            const forcedAdded =
              !!toName
              && !!faintSource
              && !samePetIdentity(faintSource, toName)
              && ensureForcedSwitchRow(side, toName);
            if (forcedAdded) changed = true;
            const swKey = `sw:${side}:${fromName}>${toName}`;
            // 用户口径 2026-10-13：换人清除能力等级（引擎规则一致）——换下/换上双清。
            if (fromName) clearStatStagesFor(fromName, side);
            if (toName) clearStatStagesFor(toName, side);
            // F-85 晚批 #1（2026-10-16 用户口径固化）：归属两向收紧——
            //  ① 迟向（用户点名「阵亡必伴本回合换人」）：阵亡换人跨帧落进下一桶 ⇒ **自愈
            //     回阵亡回合**。锚 = 该侧最近阵亡记录（lastFaintBySide，F-71/et=7 双通道
            //     写入），换下者归一化同名 ⇒ 铁证；插在阵亡行之后（叙事序：阵亡 → 换人）。
            //  ② 早向（本局 188100/190259/191680 自动回溯全被用户手动拖回=过度回溯）：旧判据
            //     「fromName 在近 2 回合有任何行动行」对普通主动换人近乎恒真。收紧为「技能
            //     退场」窄支：仅看**最近一个已收束回合**、命中行是本回合内 fromName 的行、
            //     且推入时刻 ≤ FORCED_SWITCH_BACKTRACK_MS（击鼓传花类退场与换人帧同批到达；
            //     主动换人相隔完整选招期）。
            // 两向均不命中 ⇒ 归当前桶（默认正确路径）；换下=换上同名 ⇒ 拒收垃圾行。
            const normNameOf = (s: string): string => nameKey(resolvePetName(s ?? '')) || nameKey(s ?? '');
            const fromKey = fromName ? normNameOf(fromName) : '';
            const faintRec = side === 'my' || side === 'enemy' ? lastFaintBySide[side] : '';
            // 2026-10-20（F-170 实机 R4 根因）：阵亡强制换人**不是该侧本回合的行动**——
            // 换上新宠后同一回合仍要出招（用户口径：「换上迪莫，热砂是第 4 回合的」）。
            // 旧实现把强制换人按 countsAsAction=true 上报 ⇒ 双方一换人回合就收束，
            // 真正的第 4 回合技能（热砂）被切进第 5 回合，并与第 5 回合的棘突堆成一回合两技。
            const forcedSwitch = !!fromKey && !!faintRec && normNameOf(faintRec) === fromKey;
            let forcedRound: { round: number; actions: ProtocolActionLine[] } | null = null;
            let forcedReason = '';
            if (fromName && fromKey) {
              if (faintRec && normNameOf(faintRec) === fromKey) {
                // ① 阵亡锚：阵亡行已冻结 ⇒ 回溯归阵亡回合；阵亡行在当前未收束桶 ⇒ 不回溯
                //（本回合天然正确，走下方默认 push）。
                const frozen = [...roundHistory]
                  .reverse()
                  .find((r) =>
                    r.actions.some(
                      (a) => a.kind === 'faint' && (a.text.includes(faintRec) || a.text.includes(fromName)),
                    ),
                  );
                if (frozen) {
                  forcedRound = frozen;
                  forcedReason = `阵亡锚·归阵亡回合 R${frozen.round}`;
                }
              }
              if (!forcedRound) {
                // ★ ②b 威吓迫使换人（2026-11-18 局20 用户实报「吓退应对成功之后换人应该是
                // 回合中的，为什么归到下个回合」）：【应对！吓退】类技能的唯一效果就是
                // **强制对手换下**，而服务端把该换人帧随**下一回合**动作帧一起下发（实测
                // R3 吓退 → 换人帧 43s 后才到，②的 15s 新鲜度窗装不下 ⇒ 整行落进 R4）。
                // 锚 = 上一收束回合里**对侧**的「吓退」技能行（铁证语义，不是猜）；该侧
                // 此后尚无换人行才回溯（普通主动换人不吞）。
                const last = roundHistory[roundHistory.length - 1];
                const otherSide = side === 'my' ? 'enemy' : 'my';
                const roarRow = last?.actions.find(
                  (a) => a.kind === 'skill' && a.side === otherSide && a.text.includes('吓退'),
                );
                const sideAlreadySwitched = !!last?.actions.some((a) => a.kind === 'switch' && a.side === side);
                if (last && roarRow && !sideAlreadySwitched) {
                  forcedRound = last;
                  forcedReason = `威吓强制换人锚（对侧【吓退】·归 R${last.round}）`;
                }
              }
              if (!forcedRound) {
                // ② 技能退场窄支（新鲜度窗内才回溯；窗外=普通主动换人，不回溯）。
                const last = roundHistory[roundHistory.length - 1];
                const newest = last?.actions.filter((a) => a.text.includes(fromName)).pop();
                if (last && newest && typeof newest.t === 'number' && Date.now() - newest.t <= FORCED_SWITCH_BACKTRACK_MS) {
                  forcedRound = last;
                  forcedReason = `技能退场锚（新鲜度 ≤${FORCED_SWITCH_BACKTRACK_MS}ms）·归 R${last.round}`;
                }
                // ③ 2026-11-02 实机（轮转队：闪击折返/高温回火 之后的换人被归到下一回合，
                //    且排在该回合动作**开头**）：带退场换人的技能，换人帧常晚于回合边界到达，
                //    且 fromName 可能缺失/形态名不一致 ⇒ ② 的 fromName 判据落空。
                //    补一条**弱判据**：本回合桶尚空（换人是这回合第一条）+ 上一收束回合末行动是
                //    技能 ⇒ 判为「技能退场换人」，回填上一回合末（叙事序：技能 → 换人）。
                if (last && last.actions.length > 0) {
                  const curEmpty = mergeRoundBuckets().length === 0;
                  const tail = last.actions[last.actions.length - 1];
                  const tailFresh =
                    typeof tail.t === 'number' && Date.now() - tail.t <= FORCED_SWITCH_BACKTRACK_MS;
                  if (!fromName && curEmpty && tailFresh && (tail.kind === 'skill' || tail.kind === 'magic')) {
                    forcedRound = last;
                    forcedReason = `轮转退场弱判据（无 fromName·本回合桶空·上回合末为技能）·归 R${last.round}`;
                  }
                }
              }
            }
            // 2026-10-20（F-170 实机重复换人行）：同一换人已由 et=13/观察通道产出并冻结进
            // 某回合后，迟到的同事件不得再往更早回合插一条（R4 已含「魔力猫→迪莫」，旧实现
            // 07:14:55 又往 R3 插一条）。去重按**目标宠身份**跨当前桶/已收束回合判。
            const switchAlreadyShown = !!toName && hasSwitchRowTo(side, toName);
            if (forcedRound) {
              if (switchAlreadyShown) {
                diagLog(
                  'proto-truth',
                  `强制换人行去重（${forcedReason}）：${pre} ${fromName} → ${toName} 已在账本中，跳过重复插入`,
                );
              } else {
                const hist = forcedRound;
                const line: ProtocolActionLine = {
                  side, kind: 'switch', text: `${pre} ${fromName || '？'} → ${toName || '？'}（换人）`, pet: fromName, t: Date.now(),
                };
                // 插到该宠最后一条行动之后（叙事序：行动/阵亡 → 换人）。
                let afterIdx = -1;
                hist.actions.forEach((a, i) => {
                  if (a.text.includes(fromName)) afterIdx = i;
                });
                hist.actions.splice(afterIdx + 1, 0, line);
                actionSeen.add(swKey);
                // 回溯插入的是**已收束回合**的行：不得计入当前回合行动标记（否则会把
                // 当前回合提前判成「该侧已行动」）。
                roundBridgeAction(side, false, false);
                diagLog('panel', `动作行[switch] ${line.text}`);
                diagLog('proto-truth', `强制换人行产出（${forcedReason} 回溯）：${pre} ${fromName} → ${toName}`);
                changed = true;
              }
            } else if (switchAlreadyShown) {
              diagLog(
                'proto-truth',
                `换人行去重（et=13）：${pre} ${fromName || '？'} → ${toName || '？'} 已在账本中（不重复产行）`,
              );
            } else if (fromName && toName && normNameOf(fromName) === normNameOf(toName)) {
              // F-85 晚批 #1：换下=换上同名 = 垃圾行（本局 192214/192819 实锤），拒收留痕。
              diagLog('proto-truth', `换人事件（et=13）换下=换上同名（${fromName}）⇒ 拒收垃圾行（F-85 晚批）`);
            } else if (pushAction(swKey, 'switch', side, `${pre} ${fromName || '？'} → ${toName || '？'}（换人）`, !forcedSwitch, { switchToName: toName, ...(forcedSwitch ? { forcedSwitch: true } : {}) })) {
              diagLog(
                'proto-truth',
                `换人行产出（et=13 协议事件·归当前回合${forcedSwitch ? '·阵亡强制不计本回合行动' : ''}）：${pre} ${fromName} → ${toName}`,
              );
              changed = true;
            }
            // 2026-10-18（换下场旧宠状态不消失）：状态与能力等级按**精灵**记账，换人
            // 不会自动转移——旧实现只在阵亡/新局清，换下的宠 buff/印记层一直挂到局末。
            // 按 CORR-BATTLE-020/021：默认 buffs/状态/能耗清；印记（队伍级）转移到新宠；
            // 冻结/眩晕/萌化/永久类由引擎自身保留（fieldState 权威）。
            // 2026-10-20（F-179）：强制换人帧的 from 可能是滞后新宠/空；清账用阵亡锚名的旧宠。
            const clearFrom = forcedAdded ? faintSource : fromName;
            if (clearFrom) {
              clearEffectsOnSwitch(clearFrom, toName, side);
            }
            // 同步施放账本（V60b 派生判断基准）——新宠即当前出战，衍生行不再触发。
            // ADR-132 P0-②：换人（含阵亡强制）即注入引擎出战位（同帧 current_idx 切）。
            if (toName) {
              lastCastPetBySide[side] = toName;
              // 2026-10-19（实机「R6 敌方换人后仍显烟花伯爵」）：换人是**最新**出战证据，
              // 必须覆盖可能滞后的 creature wrapper/击杀者观察——旧实现 delete override
              // 后由 creature 旧名继续胜出。noteActivePet 同步 truth + notify + 注入。
              noteActivePet(side, toName);
              setActivePetOverride(side, toName);
              flushEngineTruthInjection();
            }
            // 第 4 条（2026-10-13 用户反馈）：出战簇随换人回写——lastCasterCluster 此前只在
            // 施放时回写，换人（尤其阵亡强制换人后不用攻击技）后技能面板/预估恒显旧宠（首发）。
            lastCasterCluster[side] = toC;
          } else {
            diagLog('proto-truth', `换人事件（et=13）侧别/名字缺席 ⇒ 留痕不猜：player=${e.change.playerId} ${fromC}→${toC}`);
          }
        }
        // ★ 2026-11-18 et=37 补给/强制换入（官方 `BattleSupplyPetPlayerInfo` —— 语义 =
        // **补位/换入上场**，不是「供给区派宠」；局20 实机用户明确指出「这不是特性/技能/
        // 换人/共鸣/阵亡中的任何一种」，我们看到的是**换上**动作）。名字解析链：
        // 供给簇表 → 战斗簇表 → 实体锚；全缺 ⇒ 按数量成行不造名。
        // 行文必须走 `A → B（换人）` 格式：`rowToCloseInput` 据此取 switchToName 喂引擎
        // （旧文「…供给了【X】」匹配不到 ⇒ 引擎 pending=switch 空转 ⇒ **引擎回合永久卡住**
        //（局20 实测 R3 起 3→3，后 16 回合军师全按 turn3 旧态算，最终「暂无引擎建议」）。
        // 另：该动作是**本回合内**的补位（吓退/阵亡强制换人），行序归回合尾。
        if (e.et === 37 && e.supply && e.supply.pets.length > 0) {
          const pid = typeof e.supply.playerId === 'number' ? e.supply.playerId : null;
          // ★ petId 实测 = 战斗簇（401 段等）——playerId 是战斗内小序号空间（实测 4，
          // 非 roster playerId），sideOfPlayer 判不出时按首个可解码 petId 的簇段判侧。
          let supplySide: 'my' | 'enemy' | 'unknown' = pid != null ? sideOfPlayer(pid) : 'unknown';
          if (supplySide === 'unknown') {
            for (const p of e.supply.pets) {
              // decodeClusterSlot 的 side 恒为 'my'|'enemy'（类型层无 unknown）。
              const dec = p.petId != null ? decodeClusterSlot(p.petId) : null;
              if (dec) {
                supplySide = dec.side;
                break;
              }
            }
          }
          const names = e.supply.pets
            .map((p) => supplyClusterToName.get(p.petId ?? -1) ?? clusterToName.get(p.petId ?? -1))
            .filter((n): n is string => !!n);
          const pre = supplySide === 'my' ? '我方' : supplySide === 'enemy' ? '敌方' : '';
          const incoming = names.length > 0 ? names.join('、') : '';
          // 换下者 = 该侧当前出战（若已知且不是换入者自己）。
          const outgoing = supplySide === 'unknown'
            ? ''
            : supplySide === 'my'
              ? (myPlayerId != null ? activeNameOfPlayer(myPlayerId) : '')
              : (truth.enemy?.activeName ?? '');
          const outgoingClean =
            outgoing && (!incoming || !samePetIdentity(outgoing, incoming)) ? outgoing : '';
          const text = incoming
            ? `${pre}${outgoingClean ? ` ${outgoingClean} → ${incoming}（换人）` : ` 换上【${incoming}】（补位上场）`}`
            : `${pre} 换上 ${e.supply.pets.length} 只精灵（名字未知）`;
          if (pushAction(
            `sp:${e.packetIndex ?? 'p'}:${e.index}:${e.ordinal}:${e.supply.pets.map((p) => p.petId ?? '-').join('/')}`,
            'switch',
            supplySide,
            text,
            true,
            {
              ...(incoming ? { switchToName: incoming } : {}),
              // 本回合内的补位（吓退强制换下 / 阵亡强制换人）：行序归回合尾，不占下一回合开头。
              endOfTurn: true,
            },
          )) {
            grew = true;
          }
          diagLog(
            'proto-truth',
            `[补位] et=37 playerId=${pid ?? '-'} pets=[${e.supply.pets.map((p) => `${p.petId ?? '?'}@${p.petPos ?? '?'}`).join(' ')}] ⇒ ${names.join('、') || '名字未知'}`,
          );
        }
        // ADR-405 D7：et=50 共鸣魔法**使用**（官方 `BattleFeatureResonance{f1 pet_id}`）。
        // 口径：这是「用了共鸣」的动作真值，不是「带了什么」（携带只认 0x132c f35）。
        // 侧别按 petId 簇段判定（1..6 / 401..406，与 et=13/37 同一空间）。
        if (e.et === 50 && e.resonance?.petId != null) {
          const petId = e.resonance.petId;
          const dec = decodeClusterSlot(petId);
          // 簇段判不出侧别 ⇒ 'unknown'（与 et=13/37 同口径，不猜）。
          const resoSide: 'my' | 'enemy' | 'unknown' = dec?.side ?? 'unknown';
          // 名字只按簇取：petId 是簇 id，拿它查实体表是键空间混用（ADR-473 链路 A 同病，已清）。
          const resoName = clusterToName.get(petId) ?? supplyClusterToName.get(petId) ?? '';
          const pre = resoSide === 'my' ? '我方' : resoSide === 'enemy' ? '敌方' : '';
          const text = resoName
            ? `${pre}「${resoName}」使用共鸣魔法`
            : `${pre} 使用共鸣魔法（发动者未知）`;
          if (pushAction(
            `mg:et50:${e.packetIndex ?? 'p'}:${e.index}:${e.ordinal}:${petId}`,
            'magic',
            resoSide,
            text,
            true,
            { skillId: 0 },
          )) {
            grew = true;
          }
          diagLog('proto-truth', `[共鸣] et=50 petId=${petId}（${resoSide}）⇒ ${text}`);
        }
        // ★ 2026-12-15（实机：敌方使用光合治愈后仍显示愿力冲击）：`et=29` 角色技
        // （`BPT_ROLE_SKILL_CAST`）是**共鸣魔法施放**的协议真值（ADR-473：7010070=进化之力；
        // 本局 7010010=光合治愈）。一队一种共鸣魔法 ⇒ 观测到该侧施放的不是愿力强化即可
        // 排除该侧携带愿力强化（ADR-313 D4）——记录供呈现层（敌方愿力格）使用；
        // 只采集不产行动行（不扰动回合收束/引擎推进的双方动作对）。
        if (e.et === 29 && e.skillId != null) {
          // 侧别：playerId 与 myPlayerId 比对优先（identity 未判时回落 actorSlot 簇段解码）。
          const byPid: 'my' | 'enemy' | 'unknown' =
            typeof e.actorPlayerId === 'number' ? sideOfPlayer(e.actorPlayerId) : 'unknown';
          const resoSide: 'my' | 'enemy' | 'unknown' =
            byPid !== 'unknown'
              ? byPid
              : typeof e.actorSlot === 'number'
                ? (decodeClusterSlot(e.actorSlot)?.side ?? 'unknown')
                : 'unknown';
          if (resoSide === 'unknown') {
            diagLog(
              'proto-truth',
              `[共鸣] et=29 侧别未定（skillId=${e.skillId} actorSlot=${e.actorSlot ?? '-'} actorPlayerId=${e.actorPlayerId ?? '-'}）⇒ 只留痕不采信`,
            );
          } else {
            const resoName = MAGIC_NAMES?.[e.skillId] ?? `魔法${e.skillId}`;
            const prev = observedResonanceBySide[resoSide];
            if (!prev || prev.skillId !== e.skillId) {
              observedResonanceBySide[resoSide] = { skillId: e.skillId, name: resoName };
              changed = true;
              diagLog(
                'proto-truth',
                `[共鸣] et=29 ${resoSide === 'my' ? '我方' : '敌方'} 施放共鸣魔法：${resoName}（skillId=${e.skillId}）`,
              );
            }
          }
        }
        if (e.skillId == null) continue;
        // et=1 技能施放 → 结构化行（归属：施放者所在侧 + 精灵名；图鉴缺名仍计入行动次数）
        if (e.et === 1) {
          const meta = skillById.get(e.skillId);
          // ADR-112 防线2：**归属单点仲裁**（CORR-RECOG-025 金字塔投影，唯一决策口——
          // 旧「manual 无条件优先于 slot」序已废：人工修正显示层最高但**不动身份**，
          // 与协议槽位直解分歧时身份按协议 + attrConflict 显性化留痕，禁止静默翻转）。
          // 仲裁序：P1 槽位直解 > P4 人工（传播闸内）> P3 池/图鉴/侧别推断 > 挂起。
          const attr = resolveAttribution(
            e.skillId,
            e.index,
            typeof e.actorSlot === 'number' ? e.actorSlot : null,
            typeof e.actorSide === 'number' ? e.actorSide : null,
            truth.my?.rosterNames ?? [],
            truth.enemy?.rosterNames ?? [],
            // ★ 局4：P0 判侧（playerId 与 myPlayerId 比对，无歧义）。
            typeof e.actorPlayerId === 'number' ? e.actorPlayerId : null,
          );
          const who = { side: attr.side, pet: attr.pet };
          // 2026-10-20（F-183 实机「敌方第一个动作丢失，两个回合并进一个回合」）：
          // 事件在**归属未定**时若先被 `seenCastKeys`/重放窗标记为已消费，后续重放会被
          // 当重复丢弃 ⇒ 该动作永久缺席、回合机等不到对侧行动，把下一回合并进来。
          // 归属 unknown（簇名/侧别尚未就绪）⇒ 撤销去重键，留待下一帧重放再试。
          if (attr.side === 'unknown') {
            seenCastKeys.delete(key);
            if (typeof e.actorSlot === 'number') castReplayLastAt.delete(`${e.actorSlot}:${e.skillId}`);
            // ★ ADR-350 D（2026-11-17 局17）：**重试预算**——同一事件最多重试 12 拍
            //（约一个回合窗；局17 实测 actorSlot=9 供给位整局打转，每数秒一条日志直到
            // 局终）。超限丢弃并留一条诊断，不静默（L1-019）；供给簇名揭示（ADR-350 B）
            // 后同类新事件自然归属。
            const retryKey = `r:${e.packetIndex ?? 'p'}:${e.index}:${e.ordinal}:${e.actorSlot ?? '-'}:${e.skillId ?? '-'}`;
            const tries = (castRetryAttempts.get(retryKey) ?? 0) + 1;
            if (tries > 12) {
              castRetryAttempts.delete(retryKey);
              perfParity.dropRetryBudgetExceeded += 1;
              diagLog(
                'proto-truth',
                `施放归属放弃：skill=${e.skillId ?? '-'} actorSlot=${e.actorSlot ?? '-'} 连续 12 拍未定（簇名/侧别未就绪）⇒ 丢弃留痕`,
              );
              continue;
            }
            castRetryAttempts.set(retryKey, tries);
            if (pendingPerformRows.length >= 200) {
              pendingPerformRows.shift();
              perfParity.dropRetryQueueOverflow += 1;
            }
            pendingPerformRows.push(e);
            diagLog(
              'proto-truth',
              `施放归属未定（入重试队列）：skill=${e.skillId ?? '-'} actorSlot=${e.actorSlot ?? '-'}（簇名/侧别未就绪，不消费该事件；队列 ${pendingPerformRows.length}）`,
            );
            continue;
          }
          if (attr.conflict) {
            // CORR-RECOG-025「分歧显性化」：双主张留痕给对表（协议=身份真值 / 人工=显示主张）。
            const manualAttr = manualAttribution.get(e.skillId);
            diagLog(
              'proto-truth',
              `[归属·分歧存疑] skill=${e.skillId} 协议槽位 → ${attr.side === 'my' ? '我方' : '敌方'}${attr.pet || '（无名）'}｜人工主张 → ${manualAttr?.side === 'my' ? '我方' : '敌方'}${manualAttr?.pet || '（无名）'}（P4 不动身份：按协议行文，分歧对表）`,
            );
          }
          if (attr.source === 'slot') {
            // F-82：出战簇追踪回写（V53 出生缺陷——lastCasterCluster 只被 buildSide 读取、
            // 从无写入点 ⇒ 技能面板中局恒空「切宠后技能不显示」10 天根因）。actor 槽位与
            // 0x131a 池簇同号空间（1..6/401..406，F-62 同源）⇒ 槽位即簇号直写。
            if (typeof e.actorSlot === 'number') {
              lastCasterCluster[attr.side] = e.actorSlot;
            }
            diagLog(
              'proto-truth',
              `[归属v5·槽位直解] skill=${e.skillId} actorSlot=${e.actorSlot ?? '-'} → ${attr.side === 'my' ? '我方' : '敌方'} ${attr.pet || '（宠名缺席=名单未到/随机精灵，裸侧别）'}`,
            );
            // F-67② 辅助层（仅留痕不裁定）：侧别已定但宠名空 ⇒ 图鉴反查在该侧名单内
            // 找唯一能学此技能的精灵（随机技能机制下唯一命中≠正确，只作诊断线索）。
            if (!who.pet) {
              const roster = attr.side === 'my' ? truth.my?.rosterNames ?? [] : truth.enemy?.rosterNames ?? [];
              if (roster.length > 0) {
                const cattr = attributeByCatalog(
                  e.skillId,
                  false,
                  skillById.get(e.skillId)?.name ?? '',
                  [{ side: attr.side, names: roster }],
                  formsBySpeciesKey,
                );
                if (cattr.side !== 'unknown' && cattr.pet) {
                  diagLog('proto-truth', `[辅助·侧内反查] skill=${e.skillId} 可能是 ${attr.side === 'my' ? '我' : '敌'} ${cattr.pet}（名单内唯一命中，随机技风险不直接裁定）`);
                }
              }
            }
          }
          const pre = sidePrefix(who.side);
          // V48/F-79：2xxxxx 特性段（含 280xxx 裁决段）⇒ 行文「触发特性」而非「使用技能」。
          // 2026-10-13 前置至此：换人账本门禁要用（特性不进账本，见下）。
          const isTrait = isTraitId(e.skillId);
          // 2026-10-19（用户实机：敌方防御技已揭示但技能区只显聚能）：**施放观测并入簇技能集**。
          // 0x131a 池实测常只含我方全队（日志「技能池累积 5 簇 1..6」无 401+）⇒ 敌方协议
          // 展示面（activeCluster → clusterEquippedIds/clusterSkillIds）永远拿不到已观测技。
          // 把施放 skillId 落进簇集后，build() 的「携带 4 技 ∪ 已观测集」即可让防御/状态技
          // 固定在敌方技能槽（攻击技此前也只是恰好由引擎回写才显示）。
          if (
            e.et === 1
            && !isTrait
            && e.skillId != null
            && typeof e.actorSlot === 'number'
            && e.actorSlot > 0
          ) {
            // 归属判定集（全量池）：既有语义不变。
            const seen = clusterSkillIds.get(e.actorSlot) ?? new Set<number>();
            seen.add(e.skillId);
            clusterSkillIds.set(e.actorSlot, seen);
            // 展示观测集（2026-10-19）：只收**实际施放**过的技能——携带 4 技之外的
            // 学习面不因池下发而上屏；敌方防御/状态技靠这里固定到技能区。
            const castSeen = clusterCastSkillIds.get(e.actorSlot) ?? new Set<number>();
            castSeen.add(e.skillId);
            clusterCastSkillIds.set(e.actorSlot, castSeen);
            // 2026-11-10（借用槽累积报障）：携带面含变形技（借用/复写/取念）且施放技
            // 不在携带面 ⇒ 这就是**当前随机到的变形结果**——记为该簇最新变形技，
            // 展示层用它替换变形槽（morphSkillSlots 语义）。
            const morphEquipped = clusterEquippedIds.get(e.actorSlot) ?? [];
            if (
              morphEquipped.some((id) => id === 7020840 || id === 7020860 || id === 7020850)
              && !morphEquipped.includes(e.skillId)
            ) {
              clusterMorphLatest.set(e.actorSlot, e.skillId);
            }
          }
          // V60b（F-28）：换人行 = 观察驱动——该侧已归属**技能施放者**变化即「旧→新（换人）」
          //（宣告不参与判定；首次施放无 prev 不出 = 开局首发不算换人）。
          // 2026-10-13 两道口径闸（用户定案「协议为准 + 施放台账仅参照」）：
          // ① **特性事件不进账本、不产换人行**——特性可在其他精灵的回合触发、可被偷
          //    （银月狼王），「触发者」≠出战位（实机假换人行全由特性事件驱动账本跳变）；
          // ② 回摆抑制：技能施放者 A→B 产行后同侧 B→A 在抑制窗内 = 来源抖动特征，
          //    只更新账本不产行。真实换人主源 = et=13 协议事件（独立产行，协议为准）。
          if (!isTrait && who.side !== 'unknown' && who.pet) {
            // 2026-10-20（F-179）：阵亡后新宠首个技能 = 强制换人证据（et=13 缺失/自换帧
            // 时唯一可靠锚）。先产「阵亡宠→新宠」，本轮不再走 prev 比对（防错名派生）。
            const forcedSwitchAdded = ensureForcedSwitchRow(who.side, who.pet);
            if (forcedSwitchAdded) changed = true;
            const prev = lastCastPetBySide[who.side];
            if (!forcedSwitchAdded && prev && prev !== who.pet) {
              const swKey = `sw:${who.side}:${prev}>${who.pet}`;
              const reverseKey = `sw:${who.side}:${who.pet}>${prev}`;
              const nowMs = Date.now();
              const reverseAt = recentSwitchAt.get(reverseKey);
              const reversing = reverseAt != null && nowMs - reverseAt < SWITCH_REVERSE_SUPPRESS_MS;
              if (reversing) {
                diagLog(
                  'proto-truth',
                  `换人行抑制（回摆 ${prev}↔${who.pet}，${Math.round((nowMs - (reverseAt ?? 0)) / 1000)}s 内对摆=来源抖动特征）：${pre} ${prev} → ${who.pet}`,
                );
              } else {
                // ADR-132 P0-②b（2026-10-16 实机 R11「迪莫阵亡→棋祈督」换人行缺失根修）：
                // **阵亡强制换人例外**——换下者已登记为该侧**最近阵亡** ⇒「同回合换人+施放
                // 不可能」不适用（阵亡强制换人是合法同回合流程；旧实现只给 et=13 通道此例外，
                // 观察驱动通道被规则⑩误抑制 ⇒ 换人行永不出，实机 212114 铁证）。行**归阵亡
                // 回合**（ADR-105）：插到该侧阵亡行之后（已冻结回合优先，否则当前未收束桶）。
                const prevNorm = nameKey(resolvePetName(prev));
                const prevDead =
                  lastFaintBySide[who.side] !== '' &&
                  nameKey(resolvePetName(lastFaintBySide[who.side])) === prevNorm;
                if (prevDead) {
                  const prevShow = resolvePetName(prev);
                  const deadRound = [...roundHistory]
                    .reverse()
                    .find((r) =>
                      r.actions.some(
                        (a) => a.kind === 'faint' && nameKey(resolvePetName(a.text.replace(/^(我方|敌方)/, '').replace(/ 阵亡.*$/, ''))) === prevNorm,
                      ),
                    );
                  // 2026-10-20（F-170）：同一强制换人已由 et=13 通道产出 ⇒ 不再重复插行。
                  // ADR-260 P0-2：加**来源去重**——同一死者已有任一换出行即不再产（防双行打架）。
                  const alreadyShown = hasSwitchRowTo(who.side, who.pet) || hasSwitchRowFrom(who.side, prev);
                  if (alreadyShown) {
                    diagLog(
                      'proto-truth',
                      `阵亡强制换人行去重（观察驱动）：${pre} ${prev} → ${who.pet} 已在账本中，跳过重复产行`,
                    );
                  } else if (deadRound && !actionSeen.has(swKey)) {
                    const line: ProtocolActionLine = {
                      side: who.side, kind: 'switch', text: `${pre} ${prevShow} → ${resolvePetName(who.pet)}（换人）`, pet: prev, t: Date.now(),
                    };
                    let afterIdx = -1;
                    deadRound.actions.forEach((a, i) => {
                      if (a.kind === 'faint' && a.text.includes(prev)) afterIdx = i;
                    });
                    deadRound.actions.splice(afterIdx + 1, 0, line);
                    actionSeen.add(swKey);
                    // 回溯插入已收束回合：不得把当前回合标记成「该侧已行动」。
                    roundBridgeAction(who.side, false, false);
                    recentSwitchAt.set(swKey, Date.now());
                    diagLog('panel', `动作行[switch] ${line.text}`);
                    diagLog('proto-truth', `阵亡强制换人行产出（观察驱动·归阵亡回合 R${deadRound.round}）：${pre} ${prev} → ${who.pet}`);
                    changed = true;
                  } else if (!deadRound && pushAction(swKey, 'switch', who.side, `${pre} ${prev} → ${who.pet}（换人·阵亡强制）`, false, { forcedSwitch: true })) {
                    recentSwitchAt.set(swKey, Date.now());
                    diagLog('proto-truth', `阵亡强制换人行产出（观察驱动·当前回合·不计本回合行动）：${pre} ${prev} → ${who.pet}`);
                    changed = true;
                  }
                } else {
                // CORR-BATTLE-0XX 规则⑩（2026-10-14 用户口径）：除非迅捷/阵亡强制/技能
                // 效果退场，**同回合一方不可能既换人又使用技能**——同回合该侧已有技能/
                // 特性行再出现「施放者变化」⇒ 观察来源抖动的伪造换人，抑制不产行
                //（技能效果退场由 et=13 通道回溯归位，不走本派生道）。
                const cur = roundHistory[roundHistory.length - 1];
                const sameRoundCast = (cur?.actions ?? []).some(
                  (a) => a.side === who.side && (a.kind === 'skill' || a.kind === 'trait'),
                );
                if (sameRoundCast) {
                  diagLog(
                    'proto-truth',
                    `换人行抑制（规则⑩：同回合${who.side === 'my' ? '我' : '敌'}方已有技能/特性行，换人+施放同回合不可能=伪造）：${pre} ${prev} → ${who.pet}`,
                  );
                } else if (pushAction(swKey, 'switch', who.side, `${pre} ${prev} → ${who.pet}（换人）`, true)) {
                  recentSwitchAt.set(swKey, nowMs);
                  diagLog('proto-truth', `换人行产出（观察驱动）：${pre} ${prev} → ${who.pet}`);
                }
                }
              }
            }
            // 2026-10-20（F-171 续）：观察驱动换人（et=13 缺帧时）同样必须执行换下清账——
            // 旧实现只有 et=13 支清 buff/能力等级，观察支只产行；换下宠的减益/能力等级
            // 残留到返场（用户「换下后仍有魔防-50、换上场还带着」的另一条通道）。
            if (prev && prev !== who.pet) {
              clearEffectsOnSwitch(prev, who.pet, who.side);
            }
            lastCastPetBySide[who.side] = who.pet;
            // 2026-10-19：施放者变化是最新的出战位证据——用新宠**覆盖**旧覆盖值，
            // 不得 delete 后让滞后的 creature wrapper 旧名重新胜出（实机 R6 换人后仍旧）。
            // 走写入口（打时间戳）：直写会让时间戳缺失，读取时被当成「已超时」立刻清除。
            setActivePetOverride(who.side, who.pet);
            // ADR-132 P0-②：施放者变化（观察驱动换人/阵亡后替补首动）即注入出战位——
            // 引擎 current_idx 同帧跟随（名字失配时由改名台账兜底解析）。
            flushEngineTruthInjection();
          }
          // V50/V53：未收录 id 与图鉴占位名（catalog 内 name='？？？' 的条目，实锤
          // 「使用了【？？？】」）一律屏显「技能（未收录）」，id 落诊断日志（补录素材面）。
          // V63：协议段权威名**优先于**图鉴（覆盖语义——7130330 图鉴错名「虫蛊」实为振翅）。
          // 2026-10-19（CORR-BATTLE-015 应对通道 = 原 id+1）：图鉴/别名表未收录的 `id`
          // 先查 `id-1` 基名，命中即显示「应对！基名」——实机 7050271（应对！水泡盾）
          // 被横幅串成「滚雪球」的根因。应对变体名不再让横幅覆盖。
          const counterBaseName = e.skillId != null
            ? (skillById.get(e.skillId - 1)?.name ?? PROTOCOL_BUILTIN_SKILL_NAMES[e.skillId - 1] ?? '')
            : '';
          const fromCounterBase =
            e.skillId != null
            && !PROTOCOL_BUILTIN_SKILL_NAMES[e.skillId]
            && !meta
            && counterBaseName !== '';
          // 2026-11-10（报错 64）：特性段**先查特性名表**（`skill_id_alias.traits`）——
          // 图鉴 skills.json 不含特性名，旧实现只查 skillById ⇒ 实机「特性（未收录#200316）」
          // （200316 = 冷光源，服务端表与引擎 trait 实现都有）。
          const traitName = isTrait && e.skillId != null
            ? (traitNameById.get(e.skillId) ?? '')
            : '';
          // TS5076：`||` 与 `??` 不能裸混用（语义也不同）——显式括号表达
          // 「空串/未命中 ⇒ 内置名 ⇒ 图鉴名 ⇒ 应对兜底」的先后。
          const rawName =
            traitName
            || (PROTOCOL_BUILTIN_SKILL_NAMES[e.skillId]
              ?? meta?.name
              ?? (fromCounterBase ? `应对！${counterBaseName}` : ''));
          const known = rawName !== '' && rawName !== '？？？';
          if (!known) logUnknownSkillIdOnce(e.skillId);
          // ★ 2026-11-14 局12：**pak 占位代号名不上屏**（`水1`/`S3流明坎德拉B` 等研发占位名）。
          // 这类名字会让回合动态出现「敌方使用了【S3卯山咪钥B】」——玩家读不懂且不是真名。
          // 结构判据（不改数据）：ASCII 前缀+数字 / 水N / 含「测试用」⇒ 按未收录口径显示 id。
          const codenameLike = /^[A-Za-z]\d/.test(rawName) || /^水(星)?\d+$/.test(rawName) || /测试用/.test(rawName);
          // 引擎空槽默认动作（撞击/赋予效果用技能/…）也不是真技能名——同样按未收录口径。
          const enginePlaceholder = /^(撞击|赋予效果用技能|文本待补充)$/.test(rawName.trim());
          // V61b：未收录显示带 id（用户可从面板直接读出 id 报数——id→名字对表的
          // 自服务通道；此前只显「技能（未收录）」无法分辨是哪个技能）。
          // F-79：特性段未收录 id 用「特性（未收录#id）」措辞（不再混「技能」字样错通道）。
          const displayName = known && !codenameLike && !enginePlaceholder ? rawName : (isTrait ? `特性（未收录#${e.skillId}）` : `技能（未收录#${e.skillId}）`);
          // F-43① 协议×视觉仲裁（用户口径 2026-10-07：视觉 OCR 无误时为真值）：近 6s 横幅
          // 读到**另一个**图鉴在册技能名 ⇒ 以横幅名为准显示（id 映射链可能脏——映射错则
          // 协议"真值"成"必假值"）。逐条留痕，供 id 表对表定案后回修数据源。
          //
          // ADR-276 T3（2026-11-04）：**按侧取证据**。横幅区域天然带侧别
          // （`ally_skill_banner` / `enemy_skill_banner`），旧实现用全局单槽 + 全局施放集合
          // ⇒ 双方各出一招（每回合常态）即判「归属不明」，仲裁被整条关闭（实机 23/1166）。
          // 现口径：我方行只取我方横幅、敌方行只取敌方横幅；只有**同一侧**近窗出现
          // ≥2 个不同 skillId（迅捷/连击/重放等异常）才弃配。
          let displayFinal = displayName;
          // F-52（2026-10-08 用户口径「半手动=修正发生了什么」）：人工技能名修正**最高优先**
          //（修正 > 视觉仲裁 > id 映射——人工裁决唯一真值，设计稿 §一.2）。
          const manualSkill = e.skillId != null ? manualSkillNameOverrides.get(e.skillId) : undefined;
          if (manualSkill && manualSkill !== displayFinal) {
            displayFinal = manualSkill;
            diagLog('proto-truth', `人工技能名自愈：#${e.skillId} → 「${manualSkill}」（修正表命中）`);
          }
          const bannerSide: 'my' | 'enemy' | null =
            who.side === 'my' || who.side === 'enemy' ? who.side : null;
          const bannerName = bannerSide ? recentBannerSkillName(6000, bannerSide) : null;
          // 同侧多施放闸：近窗该侧 ≥2 个不同 skillId，或本批该侧 ≥2 个 ⇒ 归属不明（不猜）。
          const sideRecentCasts = bannerSide ? recentDistinctCastCount(bannerSide) : 0;
          const sideBatchCasts = bannerSide ? (batchCastIdsBySide[bannerSide]?.size ?? 0) : 0;
          const bannerAmbiguous = sideRecentCasts >= 2 || sideBatchCasts >= 2;
          if (!manualSkill && !fromCounterBase && bannerName && bannerName !== displayName && bannerName !== rawName) {
            if (bannerAmbiguous) {
              diagLog(
                'proto-truth',
                `协议×视觉仲裁（F-43① 修正）：${bannerSide === 'my' ? '我方' : '敌方'}近窗 ${sideRecentCasts} 个不同施放/本批 ${sideBatchCasts} 个 ⇒ 横幅「${bannerName}」归属不明，保留协议名「${displayName}」（不猜）`,
              );
            } else {
              displayFinal = bannerName;
              diagLog(
                'proto-truth',
                `协议×视觉仲裁（F-43①）：#${e.skillId} 映射「${rawName}」≠ ${bannerSide === 'my' ? '我方' : '敌方'}横幅「${bannerName}」→ 以视觉为准显示（对表样本已留痕）`,
              );
            }
          }
          // 2026-10-20（F-156 用户口径）：晒太阳（#7021100）＝驱散敌方所有增益。协议不补发
          // 清零帧 ⇒ 状态栏增益残留；看到施放即在真值账本上做规则镜像清除（对侧当前出战）。
          if (e.skillId === 7021100 || rawName === '晒太阳') {
            const targetSide = who.side === 'my' ? 'enemy' : 'my';
            const targetPet =
              activePetOverride[targetSide]
              || getProtocolSideTruth(targetSide)?.activeName
              || '';
            if (targetPet) clearPositiveStatStagesFor(targetPet, targetSide);
            else diagLog('proto-truth', '[规则镜像] 晒太阳：对侧出战名未知，未清除（留痕）');
          }
          // CORR-RECOG-021 自动挖掘·源①（2026-10-12）：横幅×施放**同刻共现投票**——
          // 横幅名（即便是同名确认票）与 skillId 天然对位，观测源 auto（写侧闸在
          // Rust：缺口可填/异名拒绝）。已有人工修正名时不投票（人工链已定案）。
          // 第 2 条同款闸（2026-10-13）：多施放同窗横幅归属不明 ⇒ 不投票（防脏名入矿
          // ——「截拳」被投给聚能 7000010 即此类）。
          if (bannerName && !manualSkill && !fromCounterBase && !bannerAmbiguous) {
            voteSkillName(e.skillId, bannerName, 'auto');
          }
          // CORR-RECOG-019 + 2026-10-13 口径收窄（P3 不覆盖 P0）：协议槽位给出的触发者
          // 是真值（特性可在他人回合触发/可被偷——银月狼王），闭集「拥有者」≠触发者；
          // 仅当协议缺席（who.pet 空）才用闭集补缺，有触发者一律原样。
          const petFinal = isTrait && !(who.pet ?? '').trim()
            ? correctTraitOwner(displayFinal, who.pet ?? '')
            : (who.pet ?? '');
          if (isTrait && petFinal !== (who.pet ?? '')) {
            diagLog('proto-truth', `特性归属闭集补缺：「${displayFinal}」 ${who.pet || '（空）'} → ${petFinal}（协议触发者缺席·拥有者恰一）`);
          }
          // 2026-10-20（F-179）：阵亡后新宠的**特性触发**也是强制换人证据（实机 R17
          // 「霹雳迪迪 触发特性【安可】」= 阵亡换入后的第一行；et=13 未发 ⇒ 换人行缺失）。
          if (isTrait && who.side !== 'unknown' && petFinal && !isDeadPet(petFinal)) {
            if (ensureForcedSwitchRow(who.side, petFinal)) changed = true;
          }
          // 2026-12-24（风隐实机）：脱离类技能施放 ⇒ 若我方会被迫离场，施放帧即开
          // 强制换人窗口（不等换人行到达；判定只用协议 id/官方描述，视觉零权级）。
          // 2026-12-25：特性触发的脱离同样要开窗——警惕/奔波命/防过载保护/哨兵/闪电脱离
          // 等特性在 SKILL_CONF 同表带 desc_id=1003 token（协议特性行 isTrait=true，如
          // 「哨兵」实机 2026-12-15 17:22:06 触发 → 17:23:12 才等到换人行）；旧条件
          // `!isTrait` 把整类特性脱离静默跳过。是否脱离仍由 declaredForcedSwitch（SKILL_CONF
          // desc 单源）裁定，未声明脱离的特性在 noteDetachSkillCast 首行即返回。
          if (e.skillId != null && (!isTrait || declaredForcedSwitch.has(e.skillId))) {
            noteDetachSkillCast({
              casterSide: who.side,
              casterPet: petFinal,
              skillId: e.skillId,
              rawName,
              fromCounterBase: isTrait ? false : fromCounterBase,
            });
          }
          // 2026-10-19：手动记录窗退役 ⇒ 不再维护「手动对位施放环」原料；
          // 横幅×施放自动投票（上方 voteSkillName auto）保留。
          // ADR-257 D4：变形技显示标注（只改显示，不改真值/归属/统计）。
          const morphNote = isTrait ? '' : morphNoteForCast(e.skillId, e.actorSlot);
          // ADR-404 A5：受击方同回合防御技减伤——记下本回合每只精灵**最后一次**防御技施放
          //（引擎语义 = 覆盖写减伤倍率、回合末清除）。只记**协议名**（归一到引擎基础名），
          // 不用横幅仲裁后的显示名（进数值链路，L1-020）。伤害观测采集时按受击精灵取用。
          if (
            !isTrait && who.side !== 'unknown' && petFinal &&
            meta?.category === 'defense' && rawName
          ) {
            lastDefenseCastByPet.set(
              sideNameKey(who.side, petFinal),
              protocolSkillNameToEngine(rawName),
            );
          }
          if (morphNote && e.skillId != null) {
            diagLog(
              'proto-truth',
              `[变形] skill=${e.skillId}（${displayFinal}）actorSlot=${e.actorSlot ?? '-'} 携带面含变形技 ⇒ 行文标注 ${morphNote}`,
            );
          }
          const text = `${pre}${petFinal ? `${petFinal} ` : ' '}${isTrait ? '触发特性' : '使用了'}【${displayFinal}】${morphNote}`;
          // ★ 2026-11-14 局12（用户「敌方已用过的技能还记录错，到底是协议错还是哪里错」）：
          // **每次施放都打一行带 id 与归属证据的留痕**，这是区分两类错的唯一办法：
          //   ①id→名映射错（技能 id 对、名字错）⇒ 行内 name 与 id 在任何名表里对不上；
          //   ②簇→宠归属错（技能对、宠物错）⇒ id 与该宠携带面（0x131a equippedIds）不相交。
          // 没这行日志时只能靠肉眼猜，永远定不了根因（这轮反复的根源）。
          if (!isTrait && e.skillId != null) {
            diagLog(
              'proto-truth',
              `[施放留痕] R${truth.roundNo} ${who.side}/${petFinal || '?'} id=${e.skillId} name=${displayFinal}` +
                ` actorSlot=${e.actorSlot ?? '-'} actorPlayerId=${e.actorPlayerId ?? '-'} 归属=${attr.source}${attr.conflict ? '(冲突)' : ''}`,
            );
          }
          // ADR-112 防线5 I1：阵亡者不再行动——该宠已在协议阵亡登记仍出技能/特性行 ⇒
          // 违规留痕（归属错/死讯错/复活类效果，存疑标记不自动纠正）。
          const suspect = petFinal && isDeadPet(petFinal) ? `I1 阵亡后行动（${petFinal} 已在死亡登记）` : undefined;
          if (suspect) invariantDeadActing += 1;
          if (suspect) diagLog('proto-truth', `[不变量] ${suspect}｜rowKey=cs:${key}`);
          // V53（用户 2026-09-29：特性行前缀不得再挂「技能」类）：200xxx 特性独立成第五类。
          // ADR-112：归属证据等级与分歧标记随行冻结（消费端只读——防线1/2）。
          // ADR-210：未收录技能行的横幅证据冻结——用户可能数秒后才点开行内技能名改名，
          // 那时横幅已被下一帧覆盖。只在 id 未收录（`!known`）且近窗证据**未匹配在册名**
          // 时挂载：匹配到在册名的文本走 F-43① 显示仲裁，不需要候选语义。
          const bannerEvidence = !known && !isTrait && e.skillId != null
            ? (getUnmatchedBannerEvidence(6000, Date.now(), bannerSide ?? undefined) ?? undefined)
            : undefined;
          // ADR-582（2026-12-28）：et=1 特性行**不计行动**——与 protocol-wire
          // `derive_round_action_input` 组合门（Cast+is_trait ⇒ counts=false）镜像。
          // 旧值恒 true：开局双方入场特性即凑齐 bothActed ⇒ 收束出只含特性行的幽灵
          // 回合 1，真实回合 1 被 F-72③ 守卫挡住整包滚入回合 2，整局 +1 错位。
          // ★桥级单源（deriveCountsAsAction）未建前此值为手工镜像——改规则须与 Rust
          // 单源双改并跑 RTR 对拍（债务登记见 ADR-582 §5）。
          if (pushAction(`cs:${key}`, isTrait ? 'trait' : 'skill', who.side, text, !isTrait, { skillId: e.skillId, pet: petFinal, attrSource: attr.source, ...(attr.conflict ? { attrConflict: true } : {}), ...(suspect ? { suspect } : {}), ...(isTrait && e.skillId != null && END_OF_TURN_TRAIT_IDS.has(e.skillId) ? { endOfTurn: true } : {}), ...(bannerEvidence ? { bannerEvidence } : {}) })) {
            // ADR-359：产行成功计数（对拍分母的分子；含 trait 行——特性也是 et=1 施放）。
            perfParity.csRows += 1;
            changed = true;
            // ADR-210 §3.5：候选素材计数面（未收录 id × 近窗横幅原文，按 (id,tail) 去重）。
            // 只作度量与离线挖掘原料，**不参与显示/生效**（视觉只做辅助）。
            if (bannerEvidence && e.skillId != null) {
              diagLog(
                'proto-truth',
                `[对表素材] #${e.skillId} 横幅尾段=「${bannerEvidence.tail}」原文=「${bannerEvidence.raw}」（行内改名定案；证据随修正落盘）`,
              );
              void invoke('manual_correction_note_observation', {
                skillId: e.skillId,
                tail: bannerEvidence.tail,
                raw: bannerEvidence.raw,
                round: truth.roundNo,
              }).catch(() => {
                /* 旧壳无该命令：静默（证据仍在行对象上，修正时照常携带） */
              });
            }
          }
          // ADR-114 A3 进化推断：特性触发即探（特性随形态变——触发他形态特性=已用进化之力）。
          if (isTrait) inferEvolutionFromTrait(petFinal, displayFinal, who.side, truth.roundNo, 'pending');
          // ★ ADR-379：按宠名的施放账本（**特性不算携带面**；与簇账本同口径只在 et=1 技能行写）。
          // 用途 = 敌方无池簇时 ADR-370 锚定的观测来源（簇号不可解，名字可解）。
          if (!isTrait && e.skillId != null && who.side !== 'unknown' && petFinal) {
            noteCastSkillForPet(who.side, petFinal, e.skillId);
          }
          next.push({ skill: displayFinal });
          // F-46⑥：敌方非特性施放且图鉴在册 ⇒ 入观测队列（poller 回写引擎敌宠技能槽）。
          if (who.side === 'enemy' && !isTrait && known) {
            enemyObservedSkillQueue.push({ pet: who.pet, skillId: e.skillId, name: rawName });
            enemyObservedLog.push({ pet: who.pet || '出战', name: rawName });
          }
          grew = true;
        } else if (e.et === 7) {
          // et=7 阵亡（f9 dead_info；F-72 参考口径 对齐）。
          // deadTargetSide（1/401）= 阵亡方侧别枚举——参考口径 `SIDE_NAMES` 同源；
          // deadActorSide（1/401）= 击杀方侧别枚举。
          // ★ ADR-453 D4 + ADR-473 复核（2026-12-13）：`deadCasterId` = dead_info 的 f1 =
          // **击杀者** id，取值在簇段空间（1..6 / 401..406）。旧实现拿它查 `entityToPet`
          // （实体表、每侧各自编号）是键空间混用——命中是「同号的别的宠」，且会把击杀者名
          // 写成死者名。（Rust `perform_events_json` 其实输出了 f2 死者 id `deadId`，只是
          // 本文件行类型未声明；即便补上，et=7 也不自行造行——阵亡真值单走
          // pendingDeaths → noteProtocolKill 一条权威通道，防双通道重复登记；
          // ADR-104 的效果卸下也已移到该路径上。）这里只留痕。
          diagLog(
            'proto-truth',
            `[阵亡·跳过] et=7 本通道无法定位到具体精灵（deadCasterId=${e.deadCasterId ?? 'null'} 是击杀者 id；TS 载荷无死者 id）⇒ 不造阵亡行`,
          );
        }
      }
      if (grew) {
        truth = { ...truth, casts: next.slice(-8) };
        changed = true;
      }
    }
  } catch {
    // ADR-359：整批异常（旧实现完全静默）——至少计数，让「事件数 vs 行数」的差额可解释。
    perfParity.dropBatchException += 1;
  }

  // ⑥ 引擎真值注入（V42h）：把协议确认的 名字/HP/HP上限/阵亡 写入 wasm 会话状态，
  // 让伤害预估与军师（命数/胜率）基于真值而非影子推演。内容不变则不重复注入（L1-015）；
  // wasm 未就绪 / 无会话 ⇒ 静默跳过（不阻断协议链路，下次轮询再试）。
  flushEngineTruthInjection();

  // ⑦ 回合收束。**回合号唯一推进途径 = 收束事件**（每次 +1，F-72⑦ 用户裁定
  // 2026-10-10：turnHint 是动作序号且每回合动作数可变——应对/换人/共鸣都加动作，
  // 禁止 hint→回合号数学映射；hint-1 / hint/2 两代公式均已被实锤否决）。
  // **ADR-094（2026-10-10）**：⑦a 收束判定 + ⑤ 边界强收（同回合 hint 第 2 次变化的
  // 归因缺口兜底）语义已下沉 Rust（core/protocol-wire round_assembly，黄金向量 +
  // 300 局真值 oracle 属性测试锁定）；此处 ⑦ 位置（全部动作推入之后）驱动决策并机械执行。
  const hint = await readTurnHint();
  if (driveRoundMachine('poll', typeof hint === 'number' ? hint : null)) changed = true;

  // ADR-198：状态栏重建放在 poll 末尾——协议 buff 账的**名字/侧别**依赖本轮 ① 的
  // `clusterToName`（若在采信处立即重建，首轮 roster 未到时会被跳过，且下轮 JSON 未变
  // 就不再重建）。rebuild 幂等，事件路径已重建过也不重复产生副作用。
  //
  // ⑧ ★ ADR-423 D1：**实际伤害账**（协议 et=4 直读）——技能格「上回合实际」唯一数据源。
  // 为什么独立于 ⑤ 表演流：⑤ 只把伤害写成**动作文字**（回合记录），技能格拿不到结构化值；
  // 该账由 Rust `damage_ledger` 按 (技能, 攻方, 目标) 聚合（连击合计），消费端零加工。
  try {
    const raw = await invoke<string>('assistant_protocol_damage_ledger');
    if (raw && raw !== 'null') {
      const parsed = JSON.parse(raw) as {
        total?: number;
        latest?: ProtocolObservedDamage[];
        latestByActorTargetSkill?: ProtocolObservedDamage[];
      };
      const total = typeof parsed.total === 'number' ? parsed.total : 0;
      if (total !== damageLedgerTotal) {
        damageLedgerTotal = total;
        damageLedgerLatest.clear();
        damageLedgerPairs = [];
        damageLedgerResolvedNames.clear();
        for (const row of parsed.latest ?? []) {
          if (typeof row?.skillId === 'number' && row.skillId > 0) damageLedgerLatest.set(row.skillId, row);
        }
        damageLedgerPairs = Array.isArray(parsed.latestByActorTargetSkill)
          ? parsed.latestByActorTargetSkill.filter((r) => typeof r?.skillId === 'number' && r.skillId > 0)
          : [];
        diagLog(
          'proto-truth',
          `实际伤害账：${total} 行 / 技能 ${damageLedgerLatest.size} 个 / 对位 ${damageLedgerPairs.length} 条（协议 et=4 直读；技能格「实际」数据源）`,
        );
        changed = true;
      }
    }
  } catch {
    /* 旧壳 */
  }

  // ⑨ ★ ADR-423 D2：**能力矩阵**（模式 × 功能可用性 + 单一结论码）。
  // 判定单源在 Rust（`protocol_wire::capability`）；此处只缓存快照，供镜像 DTO 携带与
  // 军师证据门槛使用（本地模拟模式不得照发胜率——用户 2026-11-27 实机问题 4）。
  try {
    const raw = await invoke<string>('assistant_protocol_capability');
    if (raw && raw !== 'null') {
      const next = JSON.parse(raw) as ProtocolCapability;
      const key = `${next.mode}|${next.conclusion}|${
        next.rows?.map((r) => `${r.feature}:${r.status}`).join(',') ?? ''
      }`;
      if (key !== protocolCapabilityKey) {
        protocolCapabilityKey = key;
        protocolCapability = next;
        diagLog(
          'proto-truth',
          `能力矩阵：模式=${next.mode} 结论=${next.conclusion} ${
            next.rows?.map((r) => `${r.feature}=${r.status}`).join(' ') ?? ''
          }`,
        );
        changed = true;
      }
    }
  } catch {
    /* 旧壳 */
  }

  if (changed) rebuildStatStagesTruth();
  if (changed) notify();
}

/**
 * F-69（2026-10-10 用户质疑「黑匣子/100M日志没效果」）：**一键全量状态dump**——
 * 把所有 store 的当前值一次性写入一条日志。用户看到面板不对时按「🔍」按钮（或
 * 自动触发），我们拿到这一条就能定位问题，不需要翻 8 万行日志。
 *
 * 捕获内容：truth 全量/seam 快照/白名单/名单/形态/修正表/回合史/死亡/观测/段位。
 * 输出为单行 JSON（`[全量dump]` 前缀），可直接 grep 定位。
 */
export function dumpAllState(): string {
  const my = getProtocolSideTruth('my');
  const enemy = getProtocolSideTruth('enemy');
  const snapshot = getProtocolSnapshot();
  const dump = {
    ts: new Date().toISOString(),
    truth: {
      roundNo: truth.roundNo,
      myActive: my?.activeName ?? null,
      enemyActive: enemy?.activeName ?? null,
      myRoster: my?.rosterNames ?? [],
      enemyRoster: enemy?.rosterNames ?? [],
      myForms: my?.formByName ?? {},
      enemyForms: enemy?.formByName ?? {},
    },
    seam: {
      turnHint: snapshot.turnHint,
      status: snapshot.status,
      degraded: snapshot.degradedReason,
    },
    whitelist: {
      my: (getRecognitionWhitelist().my ?? []).map((p) => p[0]),
      enemy: (getRecognitionWhitelist().enemy ?? []).map((p) => p[0]),
    },
    lineup: {
      my: getProtocolLineupNames('my'),
      enemy: getProtocolLineupNames('enemy'),
    },
    confirmed: {
      my: getProtocolConfirmedNames('my'),
      enemy: getProtocolConfirmedNames('enemy'),
    },
    resolvedForms: {
      my: getResolvedSlotForms('my'),
      enemy: getResolvedSlotForms('enemy'),
    },
    corrections: {
      names: {
        my: starterNameOverrides.my,
        enemy: starterNameOverrides.enemy,
      },
      forms: {
        my: starterFormOverrides.my,
        enemy: starterFormOverrides.enemy,
      },
    },
    rounds: getRoundHistory().slice(-3).map((r) => ({
      round: r.round,
      actions: r.actions.map((a) => `${a.side}|${a.kind}|${a.text}`).join(' ;; '),
    })),
    // 2026-10-31：带侧别（旧口径 = 纯名字，双方同名精灵时会串侧；诊断/复盘按 side 消费）。
    deaths: getProtocolDeathEntries(),
    observed: getEnemyObservedLog().slice(-8),
    segment: mySideUsesLowSegment,
  };
  return JSON.stringify(dump);
}
