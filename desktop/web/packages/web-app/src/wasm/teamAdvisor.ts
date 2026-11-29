/**
 * 队伍编辑建议桥（ADR-040 · R4 第二步 · Web 端 WASM 消费）
 *
 * 模式对齐 `wasm/damageCore.ts`：initWasm() 一次性加载 → 之后同步调用；加载失败静默降级
 * （本模块降级 = 返回 null，调用方隐藏「AI 完善」入口——引擎无 TS 兜底实现，D8 清债方向是
 * 旧 recommendOne 切入本桥，反向兜底不存在）。
 *
 * 数据契约 = core/team-advisor（ADR-040 §2.1）：
 * - 属性名口径 = 引擎英文小写（cute/phantom/machine/light…）——由调用方（TeamEditPage）
 *   从 petCatalog/skillCatalog 装配时完成目录口径 → 引擎口径映射；
 * - 提案 ops 首期仅 set_slot_pet；slot 由客户端按空槽状态写入。
 *
 * ✅ 符合 L1-003（打分下沉 Core）/ L1-012（WASM 边界集中）/ L1-016（三端同源打分）
 */

import { loadWasmModule } from './loader';
import type { LoadCallbacks } from './loader';

/** 引擎 18 属性（英文小写，ADR-040 §2.1 口径）——目录名 → 引擎名映射表由页面层持有 */
export const ENGINE_ALL_TYPES = [
  'normal', 'grass', 'fire', 'water', 'light', 'ground', 'ice', 'dragon',
  'electric', 'poison', 'bug', 'fighting', 'flying', 'cute', 'ghost', 'dark',
  'machine', 'phantom',
] as const;

/** 编辑意图（ADR-040 D6） */
export type EditIntent =
  | { kind: 'fill_empty_slot' }
  | { kind: 'optimize_vs_type'; target_type: string };

/** 阵容成员属性摘要 */
export interface MemberInput {
  defensive_types: string[];
  attack_skill_types: string[];
}

/** 候选池条目（家族级） */
export interface CandidateInput {
  family_id: number;
  attack_skill_types: string[];
}

/** 引擎输入 */
export interface AdvisorInput {
  members: MemberInput[];
  candidates: CandidateInput[];
  exclude_family_ids: number[];
  rotate_family_ids: number[];
  intent: EditIntent;
}

/** 提案操作（首期仅 set_slot_pet） */
export interface ProposalOp {
  op: string;
  family_id: number;
  score: number;
  super_effective: string[];
  reason: string;
}

/** 编辑提案（core/team-advisor 契约真相源的同名 TS 投影） */
export interface EditProposal {
  version: number;
  intent: string;
  basis: string;
  uncovered: string[];
  ops: ProposalOp[];
}

/** WASM 导出签名（ADR-060 M4 + v2.0 综合威胁/伤害实证） */
interface WasmExports {
  suggest_team_edit?: (input: unknown) => unknown;
  suggest_counter_pick?: (input: unknown) => unknown;
  threat_cross_view?: (members: unknown, offenders: unknown) => unknown;
  derive_threats?: (input: unknown) => unknown;
  suggest_counter_pick_v2?: (input: unknown) => unknown;
  suggest_lead?: (my_team: unknown, enemy_team: unknown) => unknown;
  /** ADR-368：配队分析（整队打法 + 字段级建议） */
  lineup_analyze?: (input: unknown) => unknown;
  lineup_evaluate_patch?: (input: unknown, patch: unknown) => unknown;
}

let wasmExports: WasmExports | null = null;
let wasmReady = false;

/** WASM 是否已就绪（未就绪时调用方隐藏 AI 完善入口，降级为无此功能） */
export function isTeamAdvisorReady(): boolean {
  return wasmReady;
}

/** 初始化（复用 damage-core 模块产物——suggest_team_edit 在同一 crate 导出） */
export async function initTeamAdvisor(callbacks?: LoadCallbacks): Promise<boolean> {
  if (wasmReady) return true;
  try {
    wasmExports = (await loadWasmModule('damage-core', callbacks)) as WasmExports;
    wasmReady = typeof wasmExports.suggest_team_edit === 'function';
    return wasmReady;
  } catch {
    wasmExports = null;
    wasmReady = false;
    return false;
  }
}

/**
 * 求编辑提案（同步；未就绪 / 引擎抛错 → null）。
 * 纯本地计算、零计费；ops 首期 ≤1，空 ops = 无建议（basis 含原因）。
 */
export function suggestTeamEdit(input: AdvisorInput): EditProposal | null {
  const fn = wasmExports?.suggest_team_edit;
  if (!fn) return null;
  try {
    return fn(input) as EditProposal;
  } catch (e) {
    if (import.meta.env.DEV) console.debug('[team-advisor] suggest_team_edit 失败:', e);
    return null;
  }
}

// ──────────────────────────────────────────────
// ADR-060 M4：反制推荐 + 弱点×热门交叉视图（同一 wasm 产物导出）
// ──────────────────────────────────────────────

/** 威胁精灵输入（core/team-advisor OffenderInput 投影，属性名 = 引擎英文小写） */
export interface OffenderInput {
  family_id: number;
  pet_name: string;
  defensive_types: string[];
  attack_types: string[];
  magic_defense: number;
  defense: number;
  threat_weight: number;
}

/** 反制候选输入（家族级属性摘要） */
export interface CounterCandidateInput {
  family_id: number;
  pet_name: string;
  attack_skill_types: string[];
  magical_attack_types: string[];
  physical_attack_types: string[];
  defensive_types: string[];
  magic_attack: number;
  attack: number;
}

/** 反制推荐输入 */
export interface CounterPickInput {
  members: MemberInput[];
  offenders: OffenderInput[];
  candidates: CounterCandidateInput[];
  exclude_family_ids: number[];
  top_n: number;
  offenders_source: string;
}

/** 反制候选结果（分维得分 + 克制链理由） */
export interface CounterPickOp {
  family_id: number;
  pet_name: string;
  score: number;
  offensive: number;
  defensive: number;
  stat_side: number;
  coverage: number;
  reasons: string[];
  beats: string[];
}

/** 反制推荐提案 */
export interface CounterPickProposal {
  version: number;
  basis: string;
  offenders_source: string;
  candidates: CounterPickOp[];
}

/**
 * 反制推荐（同步；未就绪 / 引擎抛错 → null 降级为无此板块）。
 * 纯本地计算、零计费。
 */
export function suggestCounterPick(input: CounterPickInput): CounterPickProposal | null {
  const fn = wasmExports?.suggest_counter_pick;
  if (!fn) return null;
  try {
    return fn(input) as CounterPickProposal;
  } catch (e) {
    if (import.meta.env.DEV) console.debug('[team-advisor] suggest_counter_pick 失败:', e);
    return null;
  }
}

/** 交叉视图条目（threat_cross_view 出参投影） */
export interface ThreatCrossEntry {
  offender: string;
  threatens: { typeLabel: string; multiplier: number }[];
  beatenByLabels: string[];
}

/**
 * 弱点 × 热门威胁交叉视图（同步；未就绪 / 引擎抛错 → null）。
 * threatens = 威胁精灵攻击面对我方全队的最大克制倍率（>1，按倍率降序）；
 * beatenByLabels = 我方全队攻击面可 2x 克它的属性中文标签。
 */
export function threatCrossView(members: MemberInput[], offenders: OffenderInput[]): ThreatCrossEntry[] | null {
  const fn = wasmExports?.threat_cross_view;
  if (!fn) return null;
  try {
    const out = fn(members, offenders) as { cross: ThreatCrossEntry[] };
    return out?.cross ?? null;
  } catch (e) {
    if (import.meta.env.DEV) console.debug('[team-advisor] threat_cross_view 失败:', e);
    return null;
  }
}

// ──────────────────────────────────────────────
// ADR-060 v2.0：阵容感知威胁推导 + 伤害实证推荐（综合/对策口径）
// ──────────────────────────────────────────────

/** 图鉴池精灵摘要（derive_threats 输入） */
export interface ThreatPoolPet {
  family_id: number;
  pet_name: string;
  defensive_types: string[];
  attack_types: string[];
  magic_defense: number;
  defense: number;
  usage_weight?: number;
}

/** 推导出的威胁精灵（含交叉数据，ThreatCrossSection 直接消费） */
export interface DerivedThreat {
  family_id: number;
  pet_name: string;
  defensive_types: string[];
  attack_types: string[];
  magic_defense: number;
  defense: number;
  max_multiplier: number;
  threat_score: number;
  /** 字段名 = Rust serde 实际输出（snake_case；勿写 camelCase——运行时会是 undefined） */
  threatens: { type_label: string; multiplier: number }[];
  beaten_by_labels: string[];
}

/** 阵容感知威胁推导（AD-11：随阵容变化，非固定清单）。未就绪 → null。 */
export function deriveThreats(input: {
  members: MemberInput[];
  pool: ThreatPoolPet[];
  top_n?: number;
}): DerivedThreat[] | null {
  const fn = wasmExports?.derive_threats;
  if (!fn) return null;
  try {
    return fn(input) as DerivedThreat[];
  } catch (e) {
    if (import.meta.env.DEV) console.debug('[team-advisor] derive_threats 失败:', e);
    return null;
  }
}

/** 六维种族值摘要（v2 伤害实证输入） */
export interface StatsLite {
  hp: number;
  attack: number;
  magic_attack: number;
  defense: number;
  magic_defense: number;
  speed: number;
}

/** 技能摘要（v2 伤害实证输入） */
export interface SkillLite {
  name: string;
  type_name: string;
  category: string;
  power: number;
}

/** v2 候选（家族级：属性 + 六维 + 学习面高威力攻击技） */
export interface CandidateV2 {
  family_id: number;
  pet_name: string;
  defensive_types: string[];
  stats: StatsLite;
  attack_skills: SkillLite[];
}

/** v2 威胁（derive 产物 + 六维 + 代表技能 + 可选假设配装） */
export interface ThreatV2 {
  family_id: number;
  pet_name: string;
  defensive_types: string[];
  stats: StatsLite;
  attack_skills: SkillLite[];
  /** 交叉威胁信息（derive 产物透传，2026-10-06 配队上下文「环境分析」块消费；可选字段） */
  max_multiplier?: number;
  threatens?: { type_label: string; multiplier: number }[];
  beaten_by_labels?: string[];
  /** 假设配装（ADR-093 二批）：性格升/降维（引擎维键）——对方侧实证按
   *  「常见配装」计算；缺省 = 无性格修正 / 个体 0（保守基准）。 */
  nature_up?: string;
  nature_down?: string;
  /** 天分加点三维（各 IV 60、其余 0）；空 = 个体 0。 */
  talent_stats?: string[];
}

/** 单对（候选×威胁）伤害实证明细 */
export interface DuelEvidence {
  threat: string;
  our_skill: string;
  our_damage: number;
  their_hp: number;
  /** 1=确1 2=确2 0=两发内不确 */
  kills_in: number;
  their_skill: string;
  their_damage: number;
  our_hp: number;
  /** 能接发数（0=被一发带走；99=无效伤害占位） */
  survives_hits: number;
}

/** v2 推荐结果（一只精灵 + 配装 + 实证 + 理由） */
export interface CounterPickV2Op {
  family_id: number;
  pet_name: string;
  score: number;
  skills: string[];
  /** physical / magical（端侧据此配性格/个体/血脉） */
  direction: string;
  evidence: DuelEvidence[];
  reasons: string[];
}

/** 伤害实证反制推荐 v2（AD-12）。未就绪 → null。 */
export function suggestCounterPickV2(input: {
  members: MemberInput[];
  threats: ThreatV2[];
  candidates: CandidateV2[];
  exclude_family_ids: number[];
  top_n?: number;
}): { version: number; basis: string; candidates: CounterPickV2Op[] } | null {
  const fn = wasmExports?.suggest_counter_pick_v2;
  if (!fn) return null;
  try {
    return fn(input) as { version: number; basis: string; candidates: CounterPickV2Op[] };
  } catch (e) {
    if (import.meta.env.DEV) console.debug('[team-advisor] suggest_counter_pick_v2 失败:', e);
    return null;
  }
}


// ── 配队分析（ADR-368）：整队打法定位 + 字段级建议 ──

/** 配队分析 WASM 是否可用（旧产物无此导出 → 入口隐藏，不静默降级成假建议）。 */
export function isLineupAnalysisReady(): boolean {
  return wasmReady && typeof wasmExports?.lineup_analyze === 'function';
}

/** 配队分析（同步；未就绪/引擎抛错 → null）。纯本地计算、零计费。 */
export function lineupAnalyze(input: unknown): unknown | null {
  const fn = wasmExports?.lineup_analyze;
  if (!fn) return null;
  try {
    return fn(input);
  } catch (e) {
    if (import.meta.env.DEV) console.debug('[lineup-analysis] lineup_analyze 失败:', e);
    return null;
  }
}

/** 单条 patch 的引擎复算（LLM 补充建议校验 / UI 预览）。 */
export function lineupEvaluatePatch(input: unknown, patch: unknown): unknown | null {
  const fn = wasmExports?.lineup_evaluate_patch;
  if (!fn) return null;
  try {
    return fn(input, patch);
  } catch (e) {
    if (import.meta.env.DEV) console.debug('[lineup-analysis] lineup_evaluate_patch 失败:', e);
    return null;
  }
}

// ── 出场序剧本建议（ADR-068 β③ · 军师「敌方首发 X → 建议首发槽 N」） ──

/** 快照阵容条目（与 Rust TeamsFileEntry / --teams-file JSON 同构；字段为引擎 snake_case） */
export interface LeadTeamEntry {
  source: string;
  pets: Array<Record<string, unknown>>;
  resonance_magic?: string | null;
  label?: string | null;
  targets?: string | null;
}

/** 剧本建议（Rust LeadSuggestion 投影） */
export interface LeadSuggestion {
  best_order: number[];
  lead_slot: number;
  best_win_rate: number;
  slot_win_rate: number;
  delta: number;
  sweep_turns: number;
  elapsed_ms: number;
}

/**
 * 运行时出场序建议：任意双阵容现场引擎接地贪心规划（ADR-068 β③）。
 * 引擎侧数秒级（500+ 局 6v6 结算）；delta > 0 才有建议价值（=0 视为槽序已最优）。
 * 纯本地计算、零 IO、零计费；未就绪 / 抛错 → null（调用方隐藏入口）。
 */
export function suggestLead(myTeam: LeadTeamEntry, enemyTeam: LeadTeamEntry): LeadSuggestion | null {
  const fn = wasmExports?.suggest_lead;
  if (!fn) return null;
  try {
    return fn(myTeam, enemyTeam) as LeadSuggestion;
  } catch (e) {
    if (import.meta.env.DEV) console.debug('[team-advisor] suggest_lead 失败:', e);
    return null;
  }
}
