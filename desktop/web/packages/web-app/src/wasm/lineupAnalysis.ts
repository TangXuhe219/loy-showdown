/**
 * 配队分析契约 `lineup_analysis/v1` 的 TS 投影（ADR-368）。
 *
 * 真相源 = `core/lineup-analysis/src/model.rs` + `docs/contracts/lineup_analysis_v1.md`；
 * 本文件只声明结构，不做任何分析逻辑（L1-003）。
 */
import type { ThreatV2, CandidateV2 } from './teamAdvisor';

export interface StatsLite {
  hp: number;
  attack: number;
  magic_attack: number;
  defense: number;
  magic_defense: number;
  speed: number;
}

export interface LineupPetInput {
  slot: number;
  form_uid: string;
  pet_name: string;
  types: string[];
  base_stats: StatsLite;
  level?: number | null;
  nature?: { name: string } | null;
  ivs?: {
    hp?: number;
    attack?: number;
    magic_attack?: number;
    defense?: number;
    magic_defense?: number;
    speed?: number;
  } | null;
  bloodline?: { kind: string; type_name?: string | null; skill_uids?: string[] } | null;
  trait_name?: string | null;
  skills: SkillInput[];
  learnable_skills?: SkillInput[];
  available_bloodlines?: Array<{ kind: string; type_name?: string | null; skill_uids?: string[] }>;
  provenance?: {
    nature?: string;
    ivs?: string;
    bloodline?: string;
    skills?: string;
    trait_name?: string;
  };
}

export interface SkillInput {
  uid?: string;
  id?: number;
  name: string;
  type_name: string;
  category: string;
  power: number;
  cost: number;
  priority: number;
  hits: number;
  learn_method?: string;
  usage_share?: number | null;
}

export interface LineupAnalysisInput {
  version: number;
  source: 'own_team' | 'uploaded' | 'opponent';
  config: {
    level: number;
    max_per_category: number;
    include_pet_swap: boolean;
    include_opponent_plan: boolean;
  };
  team: LineupPetInput[];
  opponent?: LineupPetInput[];
  threats: ThreatV2[];
  candidates: CandidateV2[];
  /** 共鸣魔法名（如「愿力强化」）；愿力经济学按引擎实现口径消费（P5）。 */
  resonance_magic_name?: string | null;
}

export interface ArchetypeScore {
  key: string;
  label: string;
  score: number;
  confidence: number;
  evidence: string[];
}

export interface ArchetypeVerdict {
  primary: ArchetypeScore;
  secondary?: ArchetypeScore;
}

/** 队伍画像（ADR-465）：二维坐标 + 六轴特征；v1 绝对刻度。 */
export interface TeamShapeAxis {
  key: string;
  label: string;
  value: number;
  evidence: string[];
}

export interface TeamShapeMap {
  x: number;
  y: number;
  x_key: string;
  y_key: string;
  x_label: string;
  y_label: string;
}

export interface TeamShape {
  version: number;
  shape_rev: string;
  calibration: 'absolute_0_1' | 'meta_percentile' | string;
  map: TeamShapeMap;
  axes: TeamShapeAxis[];
}

export interface WinCondition {
  kind: string;
  text: string;
  slots: number[];
}

export interface AnalysisSummary {
  archetype: ArchetypeVerdict;
  headline: string;
  win_conditions: WinCondition[];
  biggest_risk?: string;
}

export interface SpeedBand {
  min: number;
  median: number;
  max: number;
  p50: number;
  p75: number;
  p90: number;
  p95: number;
}

export interface CostBucket {
  label: string;
  count: number;
}

export interface EnergyCheck {
  slot: number;
  pet: string;
  issues: string[];
  advice: string;
}

/** 能耗账（P5.1，用户 2026-11-21：回合制本质同卡牌游戏，能耗 = 配队维度）。 */
export interface EnergyLedger {
  avg_cost: number;
  high_cost_count: number;
  zero_cost_pets: number;
  energy_recovery_pets: number;
  counter_skills: number;
  cost_curve: CostBucket[];
  checks: EnergyCheck[];
}

export interface TeamProfile {
  attack_direction: { physical: number; magical: number; mixed: number; none: number };
  speed_band: SpeedBand;
  coverage: {
    super_effective_types: string[];
    uncovered_types: string[];
    resisted_types: string[];
  };
  bulk: { physical: number; magical: number };
  functions: Record<string, number>;
  energy: EnergyLedger;
}

export interface PetAnalysis {
  slot: number;
  name: string;
  form_uid: string;
  trait_name?: string;
  /** ready / needs_setup / late_game / unknown */
  trait_readiness: string;
  /** enabler / payoff / support / unknown */
  trait_role: string;
  level: number;
  stats?: StatsLite;
  stats_range?: { min: StatsLite; max: StatsLite };
  speed?: number;
  speed_percentile?: number;
  attack_direction: string;
  function_tags: string[];
  trait_tags: string[];
  data_quality: string[];
}

export interface SpeedSection {
  env_percentiles: Array<{ label: string; value: number }>;
  rows: Array<{
    side: string;
    slot: number;
    pet: string;
    speed?: number;
    speed_min?: number;
    speed_max?: number;
    percentile?: number;
    known: boolean;
  }>;
  key_relations: Array<{ our_slot: number; their_slot: number; relation: string; margin: number }>;
  order_mode: string;
  notes: string[];
}

export interface RuleModifierOut {
  kind: string;
  source: 'trait' | 'skill' | string;
  name: string;
  slot: number;
  pet: string;
  detail: string;
  capability: unknown;
}

export interface Answer {
  slot: number;
  pet: string;
  skill: string;
  kills_in: number;
  survives_hits: number;
  assessment: string;
}

export interface ThreatRow {
  threat: string;
  threat_types: string[];
  weight: number;
  answers: Answer[];
}

export interface GamePlan {
  lead: {
    slot: number;
    pet: string;
    reasons: string[];
    confidence: number;
    source: string;
  };
  phases: Array<{ phase: string; text: string }>;
  switch_rules: Array<{ text: string }>;
  key_risks: string[];
}

export type LineupPatch =
  | { kind: 'set_pet'; slot: number; family_id: number; pet_name: string; direction: string; skills: string[] }
  | { kind: 'fill_slot'; slot: number; family_id: number; pet_name: string; direction: string; skills: string[] }
  | { kind: 'set_nature'; slot: number; nature_name: string }
  | { kind: 'set_ivs'; slot: number; ivs: Record<string, number> }
  | { kind: 'set_bloodline'; slot: number; bloodline: { kind: string; type_name?: string | null } }
  | { kind: 'set_skill'; slot: number; index: number; skill_uid?: string; skill_id?: number; skill_name: string };

export interface Optimization {
  id: string;
  category: 'pet_swap' | 'nature' | 'iv' | 'bloodline' | 'skill';
  slot: number;
  pet: string;
  field: string;
  before: string;
  after: string;
  patch: LineupPatch;
  reasons: Array<{ kind: string; text: string; numbers: Array<{ label: string; value: number }> }>;
  expected_gain: string;
  confidence: number;
  source: string;
  depends_on: string[];
  fingerprint: string;
}

export interface ProjectionStats {
  speed_band: SpeedBand;
  coverage_count: number;
  threat_answers: number;
}

export interface Projection {
  applied: number;
  before: ProjectionStats;
  after: ProjectionStats;
  notes: string[];
}

export interface DataQuality {
  missing: string[];
  inferred: string[];
  approximations: string[];
  unsupported: string[];
}

export interface PackageMemberOut {
  slot: number;
  pet: string;
  role: string;
  evidence: string[];
}

export interface PackageSkillLock {
  slot: number;
  pet: string;
  skill: string;
  reason: string;
}

export interface TeamPackageOut {
  id: string;
  name: string;
  confidence: number;
  core: PackageMemberOut[];
  locked_slots: number[];
  locked_skills: PackageSkillLock[];
  win_condition: string;
  notes: string[];
  missing: string[];
}

export interface PlaybookMatchOut {
  id: string;
  title: string;
  archetype: string;
  confidence: string;
  score: number;
  why: string[];
  win_condition: string;
  opening_plan: string;
  lead_rule: string;
}

export interface LeadCandidate {
  slot: number;
  pet: string;
  probability?: number;
  source: string;
  confidence: string;
}

export interface MatchupCell {
  our_slot: number;
  our_pet: string;
  enemy_slot: number;
  enemy_pet: string;
  speed_order: 'our_first' | 'enemy_first' | 'tie' | 'unknown' | string;
  our_skill?: string;
  our_damage?: number;
  our_kills_in?: number;
  our_survives_hits?: number;
  enemy_skill?: string;
  enemy_damage?: number;
  enemy_kills_in?: number;
  enemy_survives_hits?: number;
  assessment: string;
}

export interface OurLeadAnswer {
  our_slot: number;
  our_pet: string;
  enemy_slot: number;
  enemy_lead: string;
  plan: string[];
  confidence: number;
}

export interface EnemyHandling {
  enemy_slot: number;
  enemy_pet: string;
  answer_slot: number;
  answer_pet: string;
  assessment: string;
  plan: string[];
  risk: string;
}

export interface MatchupSection {
  opponent_archetype: ArchetypeVerdict;
  lead_candidates: LeadCandidate[];
  matrix: MatchupCell[];
  our_lead_answers: OurLeadAnswer[];
  enemy_handling: EnemyHandling[];
  notes: string[];
}

export interface PressureDim {
  kind: 'type' | 'speed' | 'kill' | 'energy' | 'magic' | 'bench' | string;
  label: string;
  score: number;
  evidence: string[];
}

export interface RoleSlot {
  slot: number;
  pet: string;
  why: string;
}

export interface RoleAssignment {
  starters: RoleSlot[];
  finishers: RoleSlot[];
  notes: string[];
}

export interface BstRow {
  slot: number;
  pet: string;
  raw: number;
  effective: number;
  dropped: string[];
}

export interface EffectiveBst {
  rows: BstRow[];
  team_raw: number;
  team_effective: number;
}

export interface MetaStance {
  enemy: string;
  stance: 'steady' | 'gamble' | string;
  why: string[];
}

export interface WishRow {
  slot: number;
  pet: string;
  bloodline: string;
  bloodline_move: string;
  bloodline_move_category: string;
  bloodline_move_power: number;
}

export interface WishPowerSection {
  resonance?: string | null;
  active: boolean;
  rows: WishRow[];
  covered_types: string[];
  notes: string[];
  exchanges: string[];
}

export interface TacticalProfile {
  pressure: PressureDim[];
  roles: RoleAssignment;
  effective_bst: EffectiveBst;
  meta_stance: MetaStance[];
  wish_power: WishPowerSection;
}

export interface LineupAnalysis {
  version: number;
  engine_rev: string;
  analysis_id: string;
  source: string;
  degraded: boolean;
  summary: AnalysisSummary;
  profile: TeamProfile;
  /** 队伍画像（ADR-465）：空队/数据不足时缺失；不得补 0。 */
  team_shape?: TeamShape;
  packages: TeamPackageOut[];
  playbooks: PlaybookMatchOut[];
  tactical?: TacticalProfile;
  pets: PetAnalysis[];
  speed: SpeedSection;
  threats: ThreatRow[];
  matchup?: MatchupSection;
  plan: GamePlan;
  optimizations: Optimization[];
  projection: Projection;
  rule_modifiers: RuleModifierOut[];
  data_quality: DataQuality;
  basis: string;
}

export interface PatchEvaluation {
  accepted: boolean;
  improved: boolean;
  reason: string;
  before?: ProjectionStats;
  after?: ProjectionStats;
}
