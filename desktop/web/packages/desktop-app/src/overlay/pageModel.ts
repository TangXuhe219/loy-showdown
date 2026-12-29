// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * ADR-206 页模型契约（v1 冻结）——三页纯组件的唯一数据入口。
 *
 * 规则（ADR-206 §3 / D7）：
 * - 字段名与 Android 侧 `android/app/.../overlay/PageModels.kt` 逐字一致，以 ADR-206 §3 为准；
 * - 浮窗（overlay.html）保持纯视图（ADR-095）：只消费本模型，不 import wasm、不读 store；
 * - 装配 = 浮窗内 `buildInferenceModelFromView`（OverlayRoot.tsx，吃 BattleStateView DTO）；
 *   主窗装配器 `lib/assistantPageModel.ts` 为零调用死代码，已随 ADR-351 P1 删除；
 * - 模型按页切分，回合账本等重数据不进 Inference/Speed/Advisor 模型（进验证面模型，另批）。
 *
 * 本文件是**零运行时依赖**的叶子模块（`npm test` 不带解析钩子）：只允许 `import type`。
 */

import type { DevotionConsumerRule } from '@web/wasm/battleCore';
import type { SkillCellStarfall } from '../lib/starfallCell';
import type { StatusDelta } from '../lib/skillStatusDelta';
import type { StatusSettlementView } from '../lib/statusSettlement';
import type {
  CandidateThreat,
  RandomCandidateDto,
  RandomSkillDto,
  WishThreatDto,
} from '../lib/morphRandomCandidates';

/** 状态 JSON `first_move_rule`（E5 导出）；客户端禁止自判天气反转（L1-018）。
 *  ADR-452 S4：`unknown` = 规则导出/DTO 缺席（诚实降级，不冒充 normal）。 */
export type FirstMoveRule = 'normal' | 'reversed' | 'unknown';

export type WeatherKey = 'none' | 'snow' | 'sandstorm' | 'rain' | 'thunder' | 'dreamland';

/**
 * E1 三场景请求的回包（ADR-404 F）。旧契约只回 `preview | null`，拒算原因在包装层被丢掉
 * ⇒ 弹层只能显示一句笼统的「wasm 未就绪或无会话」；而实机最常见的拒因其实是**阵亡换人
 * 间隙**（任一侧出战位不可战），与 wasm 就绪与否无关。
 */
export interface VariantsResponse<T = unknown> {
  preview: T | null;
  /** 拒算原因码；有 preview 时为 null。 */
  reason: string | null;
}

/**
 * 拒算原因 → 人话（ADR-404 F「文案如实」）。
 *
 * 原因码 = 引擎 `reason` **原样透传**（`active pet not combatant` / `no active pet`）
 * + 链路码（`timeout` / `emit_failed` / `wasm_unavailable` / `empty_response` /
 * `engine_rejected`）。未知原因不编造，如实说未知。纯函数，可单测。
 */
export function variantsUnavailableText(reason: string | null | undefined): string {
  switch (reason) {
    case 'active pet not combatant':
      return '出战位处于阵亡换人间隙，暂无演算——换人完成后自动恢复';
    case 'no active pet':
      return '出战位未就绪（名单 / 出战位尚未确定）';
    case 'timeout':
      return '主窗未在 4 秒内回包（可能正忙），请稍后重试';
    case 'emit_failed':
      return '请求未能送达主窗';
    case 'wasm_unavailable':
      return '演算引擎未就绪（wasm 未加载或无对局会话）';
    case 'empty_response':
      return '引擎返回空结果';
    case 'engine_rejected':
      return '引擎拒绝演算（未给出原因）';
    case 'defense_meta_unavailable':
      return '防御技减伤率表未加载（离线数据缺失），无法演算被挡伤害';
    case 'defense_bench_unsupported':
      return '防御技场景只演算场上双方；请选中该侧当前出战精灵再点';
    case 'no_board':
      return '对方技能面尚未就绪（号位板未生成），暂不能演算被挡伤害';
    case 'board_parse_error':
      return '对方号位板解析失败（数据异常）';
    default:
      return '暂无演算数据（原因未知）';
  }
}

/** 证据分级：已观测（协议/视觉）> 本服统计 > BWIKI 先验 > 学习面。 */
export type SkillEvidence = 'observed' | 'server' | 'prior' | 'learnset';

/** 技能格角标（图标化，ADR-206 D2）：✓ 已确认 / ? 未观测 / ! 威胁 / ↻ 随机 / ＋ 额外。 */
export type SkillMarker = 'confirmed' | 'unknown' | 'threat' | 'random' | 'extra';

/** 伤害展示的最小形状（普通值与应对值同构，`formatSkillDamage` 对两者同一口径）。 */
export interface SkillDamageLike {
  /** 最可能伤害（含连击总数，**绝对值**）。 */
  typical: number;
  /** 最可能伤害占受击方当前 HP 的百分比（主值统一口径）。 */
  pct: number;
  pctMin?: number;
  pctMax?: number;
}

/** ★ ADR-404 B：应对成功时的伤害（引擎 `one_skill` 同次产出）。字段与普通值同构。 */
export interface SkillCellCounterDamage extends SkillDamageLike {
  /** ADR-457：应对成功视图的星陨构成（引擎 preview v2 行；缺省 = 无应对分支）。 */
  starfall?: SkillCellStarfall;
}

export interface SkillCellDamage extends SkillDamageLike {
  /**
   * ★ ADR-367（局26 实机「50（12.1~12.6）」「341（87.8~124.8）」单位错位）：
   * **HP% 区间**（wasm `hp_percent_min/max`，百分比而非绝对值）。只在区间确证
   * （两者 >0）时携带；渲染必须与 pct 配对（区间跟着百分比走），不得挂在绝对值旁。
   * 旧实现 `min: sk.min || sk.mostLikely` 在无 pv 时把绝对值塞进百分比区间。
   */
  pctMin?: number;
  pctMax?: number;
  /**
   * ★ ADR-404 B（用户口径 2026-11-24 调整）：应对成功伤害。有它 ⇒ 技能格**默认呈现应对值**
   * （「既然是威胁，那肯定是按照伤害高的保守算」），未应对值悬停 / 聚焦才呈现。
   * 缺席 = 无应对形态或应对值不可用 ⇒ 照旧只呈现未应对值。
   */
  counter?: SkillCellCounterDamage;
  /** ADR-457：星陨构成/所需层数（旧 wasm / 无星陨层 ⇒ 缺省，不出层数块）。 */
  starfall?: SkillCellStarfall;
}

/**
 * ★ ADR-404 B：技能格**默认呈现**的伤害视图——应对值可用则取应对值，否则取普通值。
 *
 * 口径（用户 2026-11-24 拍板，取代旧「默认未应对」）：威胁按保守（伤害高）算。应对值
 * 只有百分比没有绝对值（或反之）时同样算可用——与 `hasSkillDamage` 同判据，不退回。
 */
export function defaultDamageView(dmg: SkillCellDamage): SkillDamageLike {
  return counterDamageOf(dmg) ?? dmg;
}

/** 应对值视图；不可用（无应对形态 / 两者皆 0）⇒ `undefined`。 */
export function counterDamageOf(dmg: SkillCellDamage): SkillCellCounterDamage | undefined {
  const counter = dmg.counter;
  return counter && (counter.typical > 0 || counter.pct > 0) ? counter : undefined;
}

/** 应对伤害的来源形状（实时预览的技能视图 / 愿力视图 / 替补预估行映射后共用）。 */
export interface CounterDamageSource {
  counterDamage?: number;
  counterHpPct?: number;
  counterHpPctMin?: number;
  counterHpPctMax?: number;
  /** 是否有应对形态；缺席按「无」处理（愿力冲击等恒有应对形态的由调用方显式置 true）。 */
  counterCapable?: boolean;
  /** ADR-457：应对成功视图的星陨构成（缺省 = 无应对分支/旧 wasm）。 */
  counterStarfall?: SkillCellStarfall;
}

/**
 * ★ ADR-404 B：给技能格的伤害对象补 `counter` 键——**判据单点**（实时预览 / 愿力 / 替补行共用）。
 *
 * 只在「有应对形态 **且** 应对值确实更高」时才带键：
 * - 应对不改变伤害的技能（如只打断的「斩断」）不挂「应对」标签，避免同值双标签噪声；
 * - 应对值两者皆 0 同样不带（不冒充，L1-019）；
 * - 百分比区间只在两端 >0 时携带（与 `SkillCellDamage.pctMin/pctMax` 同口径）。
 */
export function counterDamageKey(
  src: CounterDamageSource,
  base: { typical: number; pct: number },
): { counter?: SkillCellCounterDamage } {
  const typical = src.counterDamage ?? 0;
  const pct = src.counterHpPct ?? 0;
  if (!src.counterCapable) return {};
  if (!(typical > 0 || pct > 0)) return {};
  if (!(typical > base.typical || pct > base.pct)) return {};
  const pctMin = src.counterHpPctMin ?? 0;
  const pctMax = src.counterHpPctMax ?? 0;
  return {
    counter: {
      typical,
      pct,
      ...(pctMin > 0 && pctMax > 0 ? { pctMin, pctMax } : {}),
      ...(src.counterStarfall ? { starfall: src.counterStarfall } : {}),
    },
  };
}

/**
 * ★ ADR-404 B：替补预估行 → 技能格伤害对象。应对键走 `counterDamageKey` 单点；
 * 旧 wasm 产物无应对字段 ⇒ 只有普通值。
 */
export function benchRowDamage(row: BenchEntrySkillView): SkillCellDamage {
  return {
    typical: row.damage,
    pct: row.hp_percent,
    ...counterDamageKey(
      {
        counterDamage: row.counter_damage,
        counterHpPct: row.counter_hp_percent,
        counterCapable: row.counter_capable,
      },
      { typical: row.damage, pct: row.hp_percent },
    ),
  };
}

export interface SkillCellDefense {
  /** 减伤比例 0~1（E1 after_defense 场景落到引擎，前端不再乘静态表）。 */
  reduction: number;
}

/**
 * ★ ADR-367（局26 实机「蝙蝠/火云车/极限撕裂等攻击技显示『变化』」）：技能类别归一
 * 单点——引擎/目录的 physical/magical 归 attack；defense/status 原样；
 * 其余/缺失 = undefined（渲染「—」，**不冒充「变化」**）。纯函数可单测。
 */
export function normalizeSkillCategory(
  v: string | undefined | null,
): SkillCell['category'] | undefined {
  const c = (v ?? '').toLowerCase();
  if (c === 'physical' || c === 'magical' || c === 'attack') return 'attack';
  if (c === 'defense') return 'defense';
  if (c === 'status') return 'status';
  return undefined;
}

/**
 * ★ ADR-367（局26 实机「50（12.1~12.6）」「341（87.8~124.8）」单位错位）：技能伤害
 * 展示口径单点——主/副值 + **HP% 区间只与百分比配对**：
 * - my（我方打敌方）：主 = 百分比（含 % 区间），副 = 绝对值；
 * - enemy（敌方打我）：主 = 绝对值，副 = 百分比（含 % 区间）。
 * 区间（pctMin/pctMax）缺失或相等时不显示。纯函数可单测。
 */
export function formatSkillDamage(
  dmg: SkillDamageLike,
  direction: 'my' | 'enemy',
): { main: string; sub: string } {
  const pctRange =
    dmg.pctMin != null && dmg.pctMax != null && dmg.pctMin !== dmg.pctMax
      ? `（${dmg.pctMin}~${dmg.pctMax}）`
      : '';
  if (direction === 'my' && dmg.pct > 0) {
    return {
      main: `${Math.round(dmg.pct)}%${pctRange}`,
      // 绝对值缺失（愿力冲击等只有 % 的预览）⇒ 副行留空，不显示假 0
      sub: dmg.typical > 0 ? `${dmg.typical}` : '',
    };
  }
  return { main: `${dmg.typical}`, sub: dmg.pct > 0 ? `${Math.round(dmg.pct)}%${pctRange}` : '' };
}

export interface SkillCell {
  /** 稳定键（name+slot 去重后），React key 用。 */
  key: string;
  name: string;
  iconKey: string;
  type: string;
  /**
   * 技能威力（0 = 变化技 / 未知）。
   *
   * 2026-11-03 新增：Kotlin `skillCellOf` 一直收着 power 却因契约缺字段被丢弃，
   * 技能格只能显示伤害值。与 `android/.../overlay/PageModels.kt` 同名同义（L1-012）；
   * 缺省/0 = 变化技或未知（旧载荷无该键 ⇒ 不渲染威力）。
   */
  power?: number;
  /** ★ ADR-367：等级；undefined = 未知（渲染「—」，不冒充「变化」——旧实现
   *  bareCell/wishCell 硬编码 'status' ⇒ 蝙蝠/火云车/极限撕裂等攻击技全显「变化」）。 */
  category?: 'attack' | 'defense' | 'status';
  /** ★ ADR-367：能耗；undefined = 未知（不渲染能耗徽章——旧实现 0 冒充已知）。 */
  energyCost?: number;
  /** ★ ADR-367：「＋N 更多」折叠格——中性渲染（无来源短签/无能耗/无「变化」）。 */
  collapsed?: boolean;
  marker: SkillMarker;
  evidence: SkillEvidence;
  /** 使用率展示串（如「41%」），未达阈值时为空（ADR-206 D6）。 */
  shareText?: string;
  /** 来源说明（如「本服统计」「参考先验」「学习面 · 威胁」）。 */
  sourceText?: string;
  /** ★ ADR-451 D3：剩余冷却回合（引擎 `skill_cooldowns` 直出；>0 ⇒ 灰显+角标，缺省=无）。 */
  cooldown?: number;
  /**
   * ★ ADR-442（2026-12-01）：不可算的**可读原因**（如「目标已阵亡」）——渲染在伤害位，
   * 替代裸「—」。只对无伤害的攻击格生效（变化/防御格不占位）。
   */
  damageNote?: string;
  /**
   * ★ ADR-377 G27-2（2026-11-21）：**变形槽来源短签**（借用/复写/取念）。
   *
   * 该格 = 变形技本回合随机到的技能（如深蓝鲸「借用」抽到裘卡的毒囊）——不是串宠。
   * 有值时右下角来源短签优先显示它（技能格会把「借用→毒囊」读成串档的原因写清）。
   */
  morphTag?: string;
  /**
   * 2026-11-20：引擎技能槽下标（`SkillView.index`）——号位板按它对齐伤害预览，
   * 免疫「板行名 vs 引擎名」不一致（振翅/虫蛊）导致的整格无预估。
   */
  skillIndex?: number;
  /**
   * ★ ADR-377 G27-6（局27 实机「愿力冲击伤害没有呈现」）：**决策期授予技**标记。
   *
   * 愿力冲击（共鸣「愿力强化」+ 系别血脉）不在 `carried_skills()` 里 ⇒ 号位板
   * （`skill_board`）永远没有这一行；而 B 页技能格自 45ef984c8 起「板存在就只渲染板行」
   * ⇒ 旧实现下这一格**永远不会出现在技能格**（拼装面 `mySkills/enemySkills` 只作 board
   * 缺席时的兜底）。此标记让技能格在板行之后**追加**这一格（恒占最后一格，11-12 裁定），
   * 同时避免按名字猜（愿力冲击会被「（X系）」后缀/别名改写）。
   */
  isWishStrike?: true;
  damage?: SkillCellDamage;
  /**
   * ★ ADR-423 P0.5：本格是**估算**（薄路径，非引擎真值）——呈现必须与「预估」区分
   * （标「估算」+ 悬停列假设）。数值来自 Rust `battle_quick_damage`，只读展示。
   */
  estimated?: true;
  /** 估算假设清单（悬停展示；空 = 无）。 */
  estimateAssumptions?: string[];
  defense?: SkillCellDefense;
  /** 变化技效果文案（如「速度 −1 · 3 回合」）；与 Kotlin 扁平字段同名。 */
  statusEffectText?: string;
  /**
   * ADR-456 P0：本技能本次施放新增异常层数（官方文案解析；基础/应对两分支）。
   * 缺省 = 文案无「获得N层」或解析不到（技能格标「未计入」，不编数字）。
   */
  statusDelta?: { base: StatusDelta; counter?: StatusDelta };
}

export interface InferencePet {
  slot: number;
  name: string;
  /** ★ ADR-390 后续批：战斗内当前等级（协议 f91 / 引擎三通道；空 = 未知，角标显 —）。 */
  level?: number;
  /** 2026-11-10：战斗显示名（形态/物种真名优先，昵称兜底）——`name` 仍是键，禁止替换。 */
  displayName?: string;
  /** ★ ADR-364：物种桥（昵称/形态名 → 图鉴物种名；主窗解析、DTO 携带）——
   *  头像回落查找（「单只海葵的样子」→「加油蟹」）与「同一只」匹配（7 槽位根因）用。 */
  speciesName?: string;
  formUid?: string;
  types: string[];
  onField: boolean;
  fainted: boolean;
  /** 敌方未揭示槽时为 null（显示 ?）。 */
  traitName: string | null;
  natureKnown: boolean;
  natureText?: string;
  ivText?: string;
  speedKnown: boolean;
  speed?: number;
  /** 敌方特有：按形态补全的特性名（E9）与观测依据（如「R2 先手观测」）。 */
  traitNameByForm?: string | null;
  obsBasis?: string;
  /**
   * 形态名 / 形态类型（2026-11-03）：头像图按「名|形态类型|形态名」三维查表用。
   * 空 = 未知（回退 default 形态 → 立绘 → 灰爪，不猜）。
   */
  formName?: string | null;
  formType?: string | null;
  /**
   * 敌方推算计数（2026-11-12 局3 #8/#9：B 补齐 A 的「敌方配置推算」区块）。
   * 数据源 = `beliefsBySlot`（Rust battle_enemy_belief_summary 单点），本层只透传不重算。
   * 全 0 / 缺省 = 该槽无推算（如实显示「无推算」，不冒充「推断中」）。
   */
  beliefSolutions?: number;
  beliefApplied?: number;
  beliefContradictions?: number;
  beliefRejected?: number;
}

/** 嵌套块提升为顶层（与 Kotlin 内层类同名，契约测试按名对拍）。 */
export interface Side {
  pets: InferencePet[];
  /**
   * ★ 2026-11-28（用户「敌方精灵换上场之后为什么不跟随」）：**出战槽（0 基）**。
   * 协议真值随 DTO 下发（`ProtocolSideTruth.activeSlot`）；-1/缺省 = 未判定，页内回落
   * 「按 onField 找第一只」。旧实现只靠名字匹配 → 昵称/物种名不同串时恒判不出。
   */
  activeSlot?: number;
  /**
   * ★ ADR-423 P0.5：薄预估（键 = 名单槽 0 基 → skillId → 估算行）。
   * 技能格在引擎真值预估缺席时按 skillId 取它兜底，呈现必须标「估算」。
   */
  quickDamage?: Record<
    string,
    {
      byId?: Record<string, { totalDamage: number; hpPercent: number; assumptions?: string[] }>;
      byName?: Record<string, { totalDamage: number; hpPercent: number; assumptions?: string[] }>;
    }
  >;
  /**
   * ADR-390：队伍级奉献累计（协议 0x1324 → 引擎 → 快照）。
   * 键 = `power/combo/poison/energy/lifesteal`；缺省/空 = 本局未见（不显示、不补 0）。
   */
  devotions?: Record<string, number>;
  /**
   * ★ ADR-404 D（用户口径 2026-11-24）：该侧队伍是否与奉献相关——「只有队伍里的精灵有奉献
   * 相关的特性或技能（观测或可能携带都算）才呈现奉献的层数统计面板」。相关 ⇒ 五类全列
   *（含 0 层）；不相关 ⇒ 该侧不画。判据在主窗镜像层（引擎名单 × 图鉴），浮窗只消费。
   */
  devotionRelevant?: boolean;
  /** 相关性证据文案（如「特性「振奋虫心」」，tooltip 用）。 */
  devotionSource?: string | null;
}

export interface InferencePageModel {
  turn: number;
  weather: WeatherKey;
  /**
   * ADR-456 P0：双方在场精灵的本回合末状态结算（主窗 Rust 单点；只读）。
   * B 面板每列的**受方**取对侧：我方列用 `enemy`，敌方列用 `my`。缺省 = 旧 DTO/无会话。
   */
  statusSettlement?: { my: StatusSettlementView | null; enemy: StatusSettlementView | null };
  firstMoveRule: FirstMoveRule;
  mySide: Side;
  enemySide: Side;
  /**
   * ★ ADR-450 D2（2026-12-03）：阵亡强制换人窗口（数据源 = ADR-244 `forcedSwitch`，
   * 引擎 `sessionSwitchOptions` 的换人候选，已按价值网/未排序）。阵亡间隙页内焦点
   * **直接落到 candidates[0]**（军师/价值网首选），无候选才保持原选中——用户口径
   * 「阵亡时直接选择军师推荐的，没有就伤害最高兜底」。
   */
  forcedSwitch?: {
    active: boolean;
    deadPet: string;
    rankSource: 'value_net' | 'unranked' | 'pending';
    candidates: Array<{ pet: string; petIndex: number; winRate: number | null }>;
  } | null;
  /**
   * 双方 7 格拼装面（ADR-404 G+H，用户 2026-11-25：每侧**最多 7 格**）：
   * ① 携带（协议 / 带入 / 观测）→ ② 愿力冲击 → ③ 随机（变形技可能变成的威胁最高一技）→
   * ④ 使用率 / 威胁参考补位。有号位板时由 `buildCells` 按**同一顺序**拼「板行 + 愿力 + 候选」，
   * 本面只供候选格与板缺席时回落。
   */
  mySkills: SkillCell[];
  enemySkills: SkillCell[];
  /**
   * ★ ADR-404 G+H：随机技格数据（主窗镜像按协议 / 图鉴 / 使用率 / 引擎装配，针对**当前选中的
   * 精灵**）。`null` = 该精灵的已知 / 推断面里没有变形技（不占格）。
   */
  myRandomSkill: RandomSkillView | null;
  enemyRandomSkill: RandomSkillView | null;
  /**
   * ★ ADR-404 G+H：主窗回显——`myRandomSkill` / `enemyRandomSkill` / 敌方愿力威胁格是按该侧哪个名单槽
   * （0 基）算的；null = 跟随场上。页内只在它与当前选中槽一致时使用这几类格：回流是异步的，
   * 点选场下精灵后到重算回包之间（或回流事件丢失时）不能显示按别的精灵算出来的数。
   */
  stripFocusSlot: { my: number | null; enemy: number | null };
  /**
   * ★ ADR-404 G+H：引擎导出的「受奉献加成技能」规则（啃咬 / 虫群等 + 每层威力 / 连击 / 能耗）。
   * `null` = 引擎未就绪 / 旧包缺导出 ⇒ 技能格不做奉献标注（不回退自备名单，L1-018）。
   */
  devotionConsumers: DevotionConsumerRule[] | null;
  /**
   * ★ 2026-11-26（实机「我方伤害没呈现」「点后备精灵伤害不跟随」）：选中对的逐技预估。
   * 攻方 = 本侧**当前选中**精灵、受方 = 对侧当前选中精灵；`rows` 与板行同序（按 slot 升序）。
   * 页内仅在两侧回显槽位与当前选中一致时使用（`stripFocusSlot` 闸门），对不上就不用——
   * 宁可先不出数，也不显示按别的精灵算出来的数。
   */
  mySelectionPreview: SelectionPreviewView | null;
  enemySelectionPreview: SelectionPreviewView | null;
  /**
   * ★ 2026-11-26（用户口径）：「视角自动跟随」开关（设置页写入，主窗随 DTO 下发）。
   * `true` = 任一侧换人后选中视角回到该侧场上精灵；`false` = 保持用户点选的精灵
   *（只有被点选那只阵亡/不在场才回场上）。
   */
  focusAutoFollow: boolean;
  /**
   * ★ ADR-363：每槽技能面来源（PanelSnapshot.skillsKind；槽 1..6 **字符串键**，JSON 轮转后
   * 键恒为字符串 → carried/pool/engine/assumed/none）——板行证据分级用：carried/pool =
   * 协议/带入确认（✓），engine/assumed/none = 推断（?，不冒充携带，CORR-RECOG-035）。
   */
  panelSkillsKind?: { my?: Record<string, string>; enemy?: Record<string, string> };
  /**
   * ★ ADR-379（局27 G27-3）：**每侧协议技能面名**（ADR-370 锚定后的面，随 DTO 下发）。
   *
   * 板行证据分级的**精确一级**：桌面 Rust 适配层从不装配 `skillsKind`（`panel_truth_state.rs`
   * 头注「v1 已知缺口」⇒ 快照每槽恒 `none`）⇒ 只按 `panelSkillsKind` 判会把协议已携带/
   * 已观测的技也标「参考」。有面名时逐行按名成员判定（行在面里 = 已携带），无面名才回落
   * `panelSkillsKind`（旧口径）。空数组 = 本帧无协议面证据（引擎面/先验面不得冒充）。
   */
  skillFaceNames?: { my?: string[]; enemy?: string[] };
  /**
   * 受击威胁条（ADR-316 D3，2026-11-08 新增）。
   *
   * **Rust 单点直出**：`boundary_common::panel_content::threat_ko_rows`
   * （wasm `battle_threat_ko_rows` / FFI `threat_ko_rows_json`），已按最可能伤害降序
   * 截断前 4。渲染层**禁止**再排序 / 截断 / 换单位（L1-016）。
   *
   * 缺省或空数组 ⇒ 不渲染整条（不补 0、不猜）；`koTurns=null` ⇒ 显示 `?`（L1-019）。
   * 与军师用的 `rank_threat`（三段威胁分）语义不同，禁止互相替代。
   */
  threatRows?: ThreatKoRow[];
  /**
   * 号位/传动板（ADR-316 D4，2026-11-08 新增）——**按侧分组**，内层键 = 槽位号字符串
   * （`"0"`..`"5"`；两侧同号会撞，故必须分侧）。
   *
   * **Rust 单点直出**：`boundary_common::skill_board`（wasm `battle_skill_board` /
   * FFI `skill_board_json`）。挂在**头像**二级窗（点技能格 = 三场景伤害，点头像 = 号位板）。
   * 缺省 ⇒ 该头像点开不出现号位段（只出配置详情），不画空板。
   */
  skillBoards?: SkillBoards;
  /** ADR-383：替补入场预估（按侧/槽；仅 bench 且有入场变化时渲染）。 */
  benchEntryPreviews?: BenchEntryPreviews;
}

/** 号位板容器：按侧分组（两侧槽位号相同，不能平铺一个 Record）。 */
export interface SkillBoards {
  my?: Record<string, SkillBoardView>;
  enemy?: Record<string, SkillBoardView>;
}

/** ADR-383：替补入场预估单技能行（引擎 `bench_entry_preview` 直出）。 */
export interface BenchEntrySkillView {
  index: number;
  name: string;
  power: number;
  type: string;
  category: string;
  energy_cost: number;
  damage: number;
  hp_percent: number;
  hit_count: number;
  /** ★ ADR-404 B：应对成功伤害 / 占 HP% / 是否有应对形态（引擎 `one_skill` 同次产出；
   *  旧 wasm 产物无这些键 ⇒ 可选）。 */
  counter_damage?: number;
  counter_hp_percent?: number;
  counter_capable?: boolean;
}

/** ADR-383：替补入场预估（引擎克隆状态演算；不写真实对局）。 */
export interface BenchEntryPreviewView {
  supported: boolean;
  reason: string | null;
  projected_level: number;
  base_level: number;
  trait_name: string | null;
  original_trait_name: string | null;
  changed: boolean;
  assumed_evolution: boolean;
  branch_pending: boolean;
  incoming_multiplier: number;
  rows: BenchEntrySkillView[];
}

export interface BenchEntryPreviews {
  my?: Record<string, BenchEntryPreviewView>;
  enemy?: Record<string, BenchEntryPreviewView>;
}

/** 受击威胁条一行（Rust `panel_content::threat_ko_rows` 直出，字段一一对应）。 */
export interface ThreatKoRow {
  name: string;
  /** 最可能伤害（整数）。 */
  damage: number;
  /** 绝对伤害区间（HP 未知时两端都回落 `damage`，不发明区间）。 */
  min: number;
  max: number;
  /** 占受击方当前 HP 百分比区间（保留 1 位小数）。 */
  hpPctMin: number;
  hpPctMax: number;
  /** 按最可能伤害估的击杀回合数；HP 未知或伤害 0 ⇒ null（显示 `?`）。 */
  koTurns: number | null;
}

/** 号位板单个号位上的技能（Rust `battle_skill_board` 直出）。 */
export interface SkillBoardSkillView {
  slot: number;
  skillIndex: number;
  /** 引擎技能 id（Rust `SkillBoardRow.skillId`）——显示名按 id 正名，免疫图鉴旧名。 */
  skillId?: string;
  name: string;
  type: string;
  category: string;
  power: number;
  energyCost: number;
  transmission: number;
  positionPowerBonus: number;
  permanentPowerDelta: number;
  effectivePower: number;
  positionCostDelta: number;
  permanentCostDelta: number;
  effectiveEnergyCost: number;
  /**
   * ★ ADR-377 G27-2（2026-11-21）：变形槽来源短签（借用/复写/取念）。
   * 该行 = 变形技本回合随机到的队友技能（如深蓝鲸「借用」抽到毒囊），不是串宠；
   * 有值时行尾追加「（借用变形）」标注。
   */
  morphTag?: string;
}

/**
 * 号位/传动板（Rust `battle_skill_board` 直出；含替补）。
 *
 * 挂载位置 = 推断页**头像**二级窗（ADR-316 D4）。字段语义见
 * `core/boundary-common/src/skill_board.rs`；渲染层禁止重算号位顺序/传动预览。
 */
export interface SkillBoardView {
  side: 'my' | 'enemy';
  petIndex: number;
  petName: string;
  isActive: boolean;
  order: number[];
  skills: SkillBoardSkillView[];
  previewOrders: number[][];
  previewNames: string[][];
  /** 本回合实际号位校准信息。 */
  turn?: number;
  /** 场下号位冻结（引擎只对 current_pet 执行传动阶段）。 */
  slotOrderFrozen?: boolean;
  lastTransmissionChanges?: string[];
  transmissionConsumed?: number;
  extraTransmissionThisTurn?: number;
  extraTransmissionPosition?: number;
}

export interface SpeedRow {
  myIdx: number;
  enemyIdx: number;
  myName: string;
  enemyName: string;
  /** 区间与对方速度重叠 ⇒ 先手不确定（默认排序置顶，ADR-206 D3）。 */
  uncertain: boolean;
  mySpeed?: number;
  enemyTheoryMin: number;
  enemyTheoryMax: number;
  enemyObsMin?: number;
  enemyObsMax?: number;
  obsBasis?: string;
  /**
   * ★ 2026-12-01（ADR-441 / E2）：特性速度加成（引擎单点 `trait_speed_bonus_preview`，
   * 禁止客户端另建静态表）。`*Effective` = 含特性的排序值——速度线按它排先后手；
   * 主值仍是配置速度（显示「主值 +N」两段，一眼看出特性带来的变化）。
   */
  myTraitName?: string;
  mySpeedBonus?: number;
  mySpeedEffective?: number;
  enemyTraitName?: string;
  enemyTraitBonusText?: string;
  enemyTheoryMinEffective?: number;
  enemyTheoryMaxEffective?: number;
  enemyObsMinEffective?: number;
  enemyObsMaxEffective?: number;
  /**
   * ★ 2026-12-23 速度线小修批：槽位**已阵亡**（协议阵亡名单 ∪ 引擎 fainted）⇒
   * 鱼骨行置灰沉底、不再参与区间配对（阵亡宠无法出手，速度序里占位只会误导）。
   */
  myFainted?: boolean;
  enemyFainted?: boolean;
  /**
   * RM-UI-030：协议形态名（我方/敌方各自随行；速度线页头像先走
   * `petHeadUrlByPetNameForm(物种名, 形态名)` 精确解析，缺省回落名字链）。
   * 配对行同时含我/敌两侧 ⇒ 分侧字段，避免一侧形态串到另一侧。
   */
  myForm?: string;
  enemyForm?: string;
}

export interface SpeedPageModel {
  rows: SpeedRow[];
  dreamland: boolean;
  sortMode: 'uncertain' | 'speed';
}

export interface AdvisorActionRow {
  /** 唯一主键（use_skill:i[:light|dark][+resonance] / switch_pet:i / resonance_only / wait）。 */
  actionId: string;
  label: string;
  /** 我方胜率（两列同视角；敌方列 = 「若敌方这么做，我方胜率」）。 */
  winRate: number | null;
  deltaVsBaseline?: number;
  visits?: number;
  /** 敌方列 E4 未就位时：estimated=true，只给概率/威胁（禁止用我方动作表反推）。 */
  estimated?: boolean;
  probability?: number;
  threatLevel?: number;
  /** E4：若敌方这么做，我方最优应对动作展示名（null/缺省 = 无价值表或我方无动作）。 */
  bestResponseLabel?: string | null;
}

export interface Briefing {
  conclusion: string;
  /** 每条倾向必须带本局证据锚点（R2 换人 / 近 3 回合 2 次防御应对）。 */
  enemyTendencies: Tendency[];
  risk?: string;
}

export interface Tendency {
  text: string;
  evidence: string[];
}

export interface AdvisorPageModel {
  myActions: AdvisorActionRow[];
  enemyActions: AdvisorActionRow[];
  enemyEstimated: boolean;
  briefing: Briefing;
  mode: 'analysis' | 'command';
  /**
   * 讲解块可用性（ADR-316 D5，2026-11-08 新增）——**端能力位**，不是开关。
   *
   * `false`（或缺省）⇒ 军师页**整块不渲染**，连按钮都不留（渲染禁用态按钮 = 假开关，L1-019）。
   * `true` ⇒ 渲染折叠区「讲解（BYOK）」：折叠态不自动触发（省 token），展开态恢复
   * 既有行为（回合推进防抖自动生成 + 手动按钮 + 深档开关）。
   */
  explainAvailable?: boolean;
  /**
   * ★ ADR-369（用户拍板：开局生成 + 军师 tab 常驻呈现 + 对局后保留可回看）：
   * 本局战前分析（开局时的先验分析留存；含历史摘要）。null/缺省 = 尚无分析。
   * 内容是**先验假设**（L1-019，来源随附 dataNotes），不是真值。
   */
  starterAnalysis?: {
    at: number;
    mySummary: string;
    enemySummary: string;
    recommendedSlot: number | null;
    text: string;
    dataNotes: string[];
    sections: Array<{ title: string; lines: string[] }>;
    history: Array<{ at: number; mySummary: string; enemySummary: string; recommendedSlot: number | null }>;
  } | null;
  /**
   * ★ ADR-423 D2：**能力矩阵停发**（模式级门槛命中时）。
   *
   * 有值时军师页只呈现这一句结论，**不渲染双列价值表**（我方建议与敌方 E4 价值表都会
   * 带胜率数字——本地模拟态给数字即用户 2026-11-27 问题 4 的「照发 87%」）。null/缺省 =
   * 正常军师页。
   */
  blocked?: { conclusion: string } | null;
  /**
   * ADR-460 D4：主卡胜率位文本——推荐动作的可展示胜率（`62%`），或搜索进度
   * （`推演中（N 次）` / `—（样本不足 N 次）`）。可展示性与充分性由 Rust 判定，浮窗只显示。
   * 缺省 = 无推荐（停发 / 尚未出建议）。
   */
  rateText?: string;
  /**
   * ADR-474 D2：建议未就绪（`recommendation_ready === false`，新载荷）——主卡标题与
   * 胜率位都不发布占位首选（那只是按优先级兜底的行，随后会被换掉 ⇒「推荐乱跳」）；
   * 结论句显示推演中文案。缺省 / false = 旧行为。
   */
  actionPending?: boolean;
  /**
   * 2026-12-23 深度档直接接管：推荐来源（`'llm'` = LLM 选招写回主卡，徽标 + 前缀
   * 「LLM 选招」；缺省 = 引擎）。`enginePickLabel` = 引擎原建议（并列小字呈现，
   * 两源对照）。缺省 = 纯引擎（其余两档恒为此态）。
   */
  pickedBy?: 'engine' | 'llm';
  enginePickLabel?: string | null;
  /**
   * 2026-12-23（用户预览反馈）：当前军师档位（与设置联动、对局中只展示不可改）——
   * 主卡顶部小字标，让用户知道「呈现的结果怎么来的」。缺省 = 旧载荷不显示。
   */
  advisorModeTag?: 'local' | 'explain' | 'deep';
}

// ── ADR-377 G27-6：技能格「号位板行 + 决策期愿力格」组合（纯函数，可单测） ──────────

/**
 * ★ ADR-377 G27-6：「有没有可呈现的伤害预估」单点判据。
 *
 * 旧实现在渲染处/板行处各写 `typical > 0`；愿力冲击预览可能**只有百分比**（无绝对值）
 * ⇒ 整格退回「—」（9338ebb16 修过一次，又被 40284345b 误扫回退）。判据收敛到这里，
 * 任一非零即算有预估；两者都缺 = 无（不显示假 0）。
 */
export function hasSkillDamage(dmg: SkillDamageLike | undefined): dmg is SkillDamageLike {
  return !!dmg && (dmg.typical > 0 || dmg.pct > 0);
}

/**
 * ★ CORR-RECOG-065 §4（2026-11-21 用户裁定）：愿力格**保留条件**。
 *
 * 愿力强化用满 2 次（引擎 `resonance_uses_left === 0`）⇒ 该格**不画**（不是灰显占位）。
 * `usesLeft` 缺省（旧载荷/旧 wasm）⇒ 按「仍可能」处理（行为不变，不猜）。冷却中
 * （usesLeft>0 但不可用）仍保留该格——ADR-313「保留行防跳变」口径不变。
 */
export function isWishCellPossible(
  wish: { usesLeft?: number } | null | undefined,
): boolean {
  if (!wish) return false;
  return typeof wish.usesLeft !== 'number' || wish.usesLeft > 0;
}

/**
 * 技能格最终 cell 序列 = 号位板行（真携带面）+ **决策期授予技格**（愿力冲击）。
 *
 * 背景（局27 实机「愿力冲击伤害没有呈现」）：
 * - 45ef984c8 起 B 页技能格「板存在就只渲染板行」——板行 = `carried_skills()`（号位/传动
 *   同源），愿力冲击是决策期授予技、**不在携带面** ⇒ 旧实现下该格/其伤害预估无任何出口
 *   （`mySkills/enemySkills` 只在板缺席时兜底）；
 * - 11-12 裁定「愿力冲击恒占最后一格」+ ADR-363 全展口径要求它作为第 5 格呈现（4 携带 +
 *   愿力 + 2 交互格）。
 * - ★ ADR-404 G+H（用户 2026-11-25）：技能区已是单列逐行 + 块内滚动，「最后一格」= 滚到最下面
 *   才看得到。位置改为**紧随板行之后**（4 携带 ⇒ 第 5 行），参考候选排在它后面——调用方先调
 *   本函数、再 `appendComposedCandidateCells`。
 *
 * 纪律：只从 fallback（拼装面）取**带 `isWishStrike` 标记**的显式格；不按名字猜、不补
 * 使用率/威胁候选（那是上层组合 / Session B 的职责）。愿力格已在板行（保险去重）或
 * fallback 无此格（共鸣未配置/旧载荷）⇒ 原样返回，不造空格。
 */
export function appendWishStrikeCell(
  cells: readonly SkillCell[],
  fallback: readonly SkillCell[],
): SkillCell[] {
  const out = cells.slice();
  const wish = fallback.find((c) => c.isWishStrike === true);
  if (!wish) return out;
  if (out.some((c) => c.isWishStrike === true || c.name === wish.name)) return out;
  out.push(wish);
  return out;
}

// ── ADR-404 G+H：随机技格 / 敌方愿力「威胁最高」格 / 奉献标注（纯函数，可单测）──────────
//
// 用户 2026-11-25 拍板：每侧最多 7 格（携带 → 愿力 → 随机 → 参考补位）；随机技不呈现变形技本体，
// 呈现它可能变成的威胁最高一技（点击看候选列表）；任何敌方出战精灵恒占一格愿力（血脉不可见 ⇒
// 威胁最高 + 标注）；受奉献加成的技能（啃咬 / 虫群）把加成标出来。数据全部来自主窗 DTO，本层只解析与排版。

export type RandomCandidateView = RandomCandidateDto;
export type RandomSkillView = RandomSkillDto;
export type WishThreatView = WishThreatDto;

/**
 * ★ 2026-11-26（实机「我方伤害没呈现」「点后备精灵虫群伤害没变化」）：选中对（攻方 × 受方）
 * 的逐技预估。`rows` 与板行**同序**（按 slot 升序；下标对齐，免疫名字分叉）。
 */
export interface SelectionPreviewRowView {
  skillId: number;
  name: string;
  damage: number;
  hp_percent: number;
  counter_damage: number;
  counter_hp_percent: number;
  counter_capable: boolean;
  hit_count: number;
}

export interface SelectionPreviewView {
  attackerIdx: number;
  targetIdx: number;
  attackerName: string;
  targetName: string;
  state: 'ok' | 'partial' | 'unavailable';
  reason?: string;
  rows: SelectionPreviewRowView[];
}

const finiteNum = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const nonEmptyStr = (v: unknown): string | undefined =>
  typeof v === 'string' && v ? v : undefined;

/** 根字段 `devotionConsumers` 解析（非数组 / 旧载荷 ⇒ null = 不做奉献标注）。 */
export function parseDevotionConsumers(raw: unknown): DevotionConsumerRule[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((c) => {
    if (!c || typeof c !== 'object') return [];
    const r = c as Record<string, unknown>;
    const name = nonEmptyStr(r.name);
    return name
      ? [{
          name,
          power_per_stack: finiteNum(r.power_per_stack) ?? 0,
          hits_per_stack: finiteNum(r.hits_per_stack) ?? 0,
          cost_per_stack: finiteNum(r.cost_per_stack) ?? 0,
        }]
      : [];
  });
}

/** 侧字段 `randomSkill` 解析（形状损坏 ⇒ null = 当作无变形技，不半解析上屏）。 */
export function parseRandomSkill(raw: unknown): RandomSkillView | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const morphName = nonEmptyStr(o.morphName);
  if (!morphName) return null;
  const candidates: RandomCandidateView[] = (Array.isArray(o.candidates) ? o.candidates : []).flatMap((c) => {
    if (!c || typeof c !== 'object') return [];
    const r = c as Record<string, unknown>;
    const name = nonEmptyStr(r.name);
    if (!name) return [];
    const t = r.threat && typeof r.threat === 'object' ? (r.threat as Record<string, unknown>) : null;
    const damage = t ? finiteNum(t.damage) : undefined;
    const hpPercent = t ? finiteNum(t.hp_percent) : undefined;
    return [{
      name,
      owner: nonEmptyStr(r.owner) ?? '',
      origin: r.origin === 'protocol' ? ('protocol' as const) : ('usage' as const),
      usage: finiteNum(r.usage) ?? null,
      power: finiteNum(r.power) ?? 0,
      type: nonEmptyStr(r.type) ?? 'normal',
      category: nonEmptyStr(r.category) ?? 'physical',
      rank: finiteNum(r.rank) ?? 0,
      threat: damage != null && hpPercent != null
        ? {
            damage,
            hp_percent: hpPercent,
            counter_damage: finiteNum(t?.counter_damage) ?? 0,
            counter_hp_percent: finiteNum(t?.counter_hp_percent) ?? 0,
            counter_capable: t?.counter_capable === true,
          }
        : null,
    }];
  });
  const state =
    o.previewState === 'ok' || o.previewState === 'partial' || o.previewState === 'no_candidates'
      ? o.previewState
      : 'unavailable';
  const reason = nonEmptyStr(o.reason);
  return {
    morphName,
    morphEvidence: o.morphEvidence === 'confirmed' || o.morphEvidence === 'observed' ? o.morphEvidence : 'inferred',
    candidates,
    targetName: nonEmptyStr(o.targetName) ?? '',
    previewState: state,
    unresolved: finiteNum(o.unresolved) ?? 0,
    ...(reason ? { reason } : {}),
  };
}

/** 侧字段 `wishThreat` 解析（形状损坏 ⇒ null）。 */
export function parseWishThreat(raw: unknown): WishThreatView | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const state = o.state === 'ok' || o.state === 'not_granted' ? o.state : 'unavailable';
  const element = nonEmptyStr(o.element);
  const damage = finiteNum(o.damage);
  const hpPercent = finiteNum(o.hp_percent);
  const counterDamage = finiteNum(o.counter_damage);
  const counterHpPercent = finiteNum(o.counter_hp_percent);
  const reason = nonEmptyStr(o.reason);
  return {
    state,
    ...(element ? { element } : {}),
    ...(damage != null ? { damage } : {}),
    ...(hpPercent != null ? { hp_percent: hpPercent } : {}),
    ...(counterDamage != null ? { counter_damage: counterDamage } : {}),
    ...(counterHpPercent != null ? { counter_hp_percent: counterHpPercent } : {}),
    targetName: nonEmptyStr(o.targetName) ?? '',
    ...(reason ? { reason } : {}),
  };
}

/** 侧字段 `selectionPreview` 解析（形状损坏 ⇒ null：不做选中对预估，回落旧链路）。 */
export function parseSelectionPreview(raw: unknown): SelectionPreviewView | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const rows: SelectionPreviewRowView[] = (Array.isArray(o.rows) ? o.rows : []).flatMap((r) => {
    if (!r || typeof r !== 'object') return [];
    const x = r as Record<string, unknown>;
    const skillId = finiteNum(x.skillId);
    if (skillId == null || skillId <= 0) return [];
    return [{
      skillId,
      name: nonEmptyStr(x.name) ?? '',
      damage: finiteNum(x.damage) ?? 0,
      hp_percent: finiteNum(x.hp_percent) ?? 0,
      counter_damage: finiteNum(x.counter_damage) ?? 0,
      counter_hp_percent: finiteNum(x.counter_hp_percent) ?? 0,
      counter_capable: x.counter_capable === true,
      hit_count: finiteNum(x.hit_count) ?? 1,
    }];
  });
  const state = o.state === 'ok' || o.state === 'partial' ? o.state : 'unavailable';
  const reason = nonEmptyStr(o.reason);
  return {
    attackerIdx: finiteNum(o.attackerIdx) ?? -1,
    targetIdx: finiteNum(o.targetIdx) ?? -1,
    attackerName: nonEmptyStr(o.attackerName) ?? '',
    targetName: nonEmptyStr(o.targetName) ?? '',
    state,
    ...(reason ? { reason } : {}),
    rows,
  };
}

/** 选中对预估行 → 技能格伤害（应对键走 `counterDamageKey` 单点；两者皆 0 ⇒ undefined）。 */
export function selectionRowDamage(row: SelectionPreviewRowView): SkillCellDamage | undefined {
  const base = { typical: row.damage, pct: row.hp_percent };
  const damage: SkillCellDamage = {
    ...base,
    ...counterDamageKey(
      {
        counterDamage: row.counter_damage,
        counterHpPct: row.counter_hp_percent,
        counterCapable: row.counter_capable,
      },
      base,
    ),
  };
  return hasSkillDamage(damage) ? damage : undefined;
}

/** 候选 / 愿力威胁的预估 → 技能格伤害（应对键走 `counterDamageKey` 单点；两者皆 0 ⇒ undefined）。 */
export function threatCellDamage(threat: CandidateThreat | null | undefined): SkillCellDamage | undefined {
  if (!threat) return undefined;
  const base = { typical: threat.damage, pct: threat.hp_percent };
  const damage: SkillCellDamage = {
    ...base,
    ...counterDamageKey(
      {
        counterDamage: threat.counter_damage,
        counterHpPct: threat.counter_hp_percent,
        counterCapable: threat.counter_capable,
      },
      base,
    ),
  };
  return hasSkillDamage(damage) ? damage : undefined;
}

/** 候选的证据文案（二级卡与技能格 title 用）：协议确证 / 使用率样本 / 可学未观测。 */
export function candidateEvidence(c: RandomCandidateView): string {
  if (c.origin === 'protocol') return `协议确证携带 · 来自${c.owner}`;
  if ((c.usage ?? 0) > 0) return `携带样本 ${c.usage} · 来自${c.owner}（携带面未揭示）`;
  return `可学未观测 · 来自${c.owner}（携带面未揭示）`;
}

/**
 * 随机技格：显示候选里**威胁最高**且尚未在本技能条出现的一技（变形技本体不呈现）。
 * 候选全部已占格 / 无候选 ⇒ `null`（调用方按需用 [`randomSkillPlaceholder`] 占位）。
 */
export function randomTopCell(
  random: RandomSkillView,
  isShown: (name: string) => boolean,
): SkillCell | null {
  const top = random.candidates.find((c) => !isShown(c.name));
  if (!top) return null;
  const evidenceText = candidateEvidence(top);
  const stateText =
    random.previewState === 'unavailable'
      ? ` · 暂不可算（${random.reason ?? '原因未知'}）`
      : random.previewState === 'partial'
        ? ` · 部分候选未演算（图鉴缺条目 ${random.unresolved}）`
        : '';
  return {
    key: `random|${random.morphName}|${top.name}`,
    name: top.name,
    iconKey: top.name,
    type: top.type || 'normal',
    category: normalizeSkillCategory(top.category) ?? 'attack',
    marker: 'random',
    // 证据等级只到「参考」：格内 ↻ 标记 + title 已说明是随机候选；协议确证与否写在证据文案里。
    evidence: 'prior',
    sourceText: `「${random.morphName}」可能变成 · 威胁最高（${evidenceText}）${stateText}`,
    ...(top.power > 0 ? { power: top.power } : {}),
    shareText: undefined,
    damage: threatCellDamage(top.threat),
  };
}

/** 有变形技但候选池为空时的占位格（如实写「候选未知」，不冒充有候选）。 */
export function randomSkillPlaceholder(random: RandomSkillView): SkillCell | null {
  if (random.candidates.length > 0) return null;
  return {
    key: `random|${random.morphName}|empty`,
    name: `${random.morphName}（候选未知）`,
    iconKey: random.morphName,
    type: '',
    marker: 'random',
    evidence: 'prior',
    sourceText: `「${random.morphName}」可能变成的技能暂无候选（协议 / 图鉴数据未就绪）`,
    shareText: undefined,
    damage: undefined,
  };
}

/**
 * 随机技格的格列表（出战宠的拼装面与钉选场下精灵的技能条共用同一装配）：
 * 优先「威胁最高且尚未上屏」的候选一技；有变形技但候选全已占格 / 池为空 ⇒ 不占格或「候选未知」占位；
 * 无变形技 ⇒ 空。调用方若需要让同名参考技让位，自行把首个格的名字记入去重集。
 */
export function randomSkillCells(
  random: RandomSkillView | null | undefined,
  isShown: (name: string) => boolean,
): SkillCell[] {
  if (!random) return [];
  const top = randomTopCell(random, isShown);
  if (top) return [top];
  const placeholder = randomSkillPlaceholder(random);
  return placeholder ? [placeholder] : [];
}

/** 敌方愿力「威胁最高」的伤害（愿力冲击恒有应对形态 +150% ⇒ 恒按有应对算）。 */
export function wishThreatCellDamage(threat: WishThreatView): SkillCellDamage | undefined {
  if (threat.damage == null || threat.hp_percent == null) return undefined;
  const base = { typical: threat.damage, pct: threat.hp_percent };
  const damage: SkillCellDamage = {
    ...base,
    ...counterDamageKey(
      {
        counterDamage: threat.counter_damage,
        counterHpPct: threat.counter_hp_percent,
        counterCapable: true,
      },
      base,
    ),
  };
  return hasSkillDamage(damage) ? damage : undefined;
}

/**
 * 敌方愿力冲击「威胁最高」格（用户口径：任何敌方出战精灵恒占一格；敌方血脉游戏内不可见 ⇒
 * 不读取，按全属性里威胁最高的那个算并标注属性）。未算出 ⇒ `null`（调用方放占位格）。
 */
export function wishThreatCell(
  threat: WishThreatView,
  elementLabel: (element: string) => string,
): SkillCell | null {
  if (threat.state !== 'ok' || !threat.element) return null;
  const label = elementLabel(threat.element);
  return {
    key: 'wish|threat',
    name: '愿力冲击',
    iconKey: '愿力冲击',
    type: threat.element,
    category: 'attack',
    marker: 'extra',
    isWishStrike: true,
    evidence: 'prior',
    sourceText: `愿力强化 · 威胁最高（${label}系 · 敌方血脉未揭示）`,
    shareText: undefined,
    damage: wishThreatCellDamage(threat),
  };
}

/** 奉献层数语义键与展示顺序（沿用推断页奉献面板：威力 / 连击 / 中毒 / 能耗 / 吸血）。 */
export const DEVOTION_ORDER = ['power', 'combo', 'poison', 'energy', 'lifesteal'] as const;
export const DEVOTION_LABELS: Record<(typeof DEVOTION_ORDER)[number], string> = {
  power: '威力',
  combo: '连击',
  poison: '中毒',
  energy: '能耗',
  lifesteal: '吸血',
};
/** 历史别名 / 旧快照键 → 语义键（fly_cut = 威力、swarm = 连击、doze = 能耗、bind = 中毒、cocoon = 吸血）。 */
const DEVOTION_LEGACY_KEY: Record<string, (typeof DEVOTION_ORDER)[number]> = {
  fly_cut: 'power',
  swarm: 'combo',
  doze: 'energy',
  bind: 'poison',
  cocoon: 'lifesteal',
};

/** 奉献层数按语义键归并（只保留正数；别名与语义键同时出现时相加，不出两枚）。 */
export function mergedDevotionStacks(devotions: Record<string, number> | undefined): Record<string, number> {
  const merged: Record<string, number> = {};
  for (const [k, v] of Object.entries(devotions ?? {})) {
    if (typeof v !== 'number' || !(v > 0)) continue;
    const canon = DEVOTION_LEGACY_KEY[k] ?? k;
    merged[canon] = (merged[canon] ?? 0) + v;
  }
  return merged;
}

/**
 * 受奉献加成技能的标注明细（ADR-439 D6：用户 2026-12-01「技能标一个奉献就可以了，因为顶部
 * 有具体的奉献项目了，重复标有点没必要」——明细不再上格，改入 title/hover）。
 *
 * 返回「层数 × 引擎导出的每层规则值」的可读明细（如 `威力+80·连击+7·能耗−2`）；
 * 三类都 0 层 ⇒ `null`。
 */
export function devotionBonusParts(
  rule: DevotionConsumerRule,
  devotions: Record<string, number> | undefined,
): string | null {
  const stacks = mergedDevotionStacks(devotions);
  const parts: string[] = [];
  const power = (stacks.power ?? 0) * rule.power_per_stack;
  if (power > 0) parts.push(`威力+${power}`);
  const hits = (stacks.combo ?? 0) * rule.hits_per_stack;
  if (hits > 0) parts.push(`连击+${hits}`);
  const cost = (stacks.energy ?? 0) * rule.cost_per_stack;
  if (cost > 0) parts.push(`能耗−${cost}`);
  return parts.length > 0 ? parts.join('·') : null;
}

/**
 * 技能格上的奉献标记（ADR-439 D6）：有加成时只返回「奉献」二字（明细见
 * [`devotionBonusParts`]，消费点放 title）；0 层 ⇒ `null`（不挂空标注）。
 */
export function devotionBonusText(
  rule: DevotionConsumerRule,
  devotions: Record<string, number> | undefined,
): string | null {
  return devotionBonusParts(rule, devotions) ? '奉献' : null;
}
