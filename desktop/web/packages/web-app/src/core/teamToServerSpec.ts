/**
 * 队伍 → 服务端 TeamSpec 转换（M2c 在线对战契约适配）
 *
 * 服务端契约源：core/battle-protocol/src/models/{pet_spec,skill_spec,team_spec}.rs
 * （TeamSpec / PetSpec / SkillSpec，serde camelCase 反序列化；缺失可选字段 = None）
 *
 * 关键映射差异（区别于本地 WASM 快照转换 teamToWasm.ts）：
 * - 六维上报**基础种族值**（form.baseStats 原样，max_hp = HP 种族值），不做个体值/性格展开；
 *   个体值（满个体 balanced_max）与性格修正在**服务端**展开（见下）
 * - 技能能耗字段名是 cost（非 energy_cost）
 * - category 为小写枚举（physical/magical/defense/status）
 * - 空技能 → 撞击兜底（对齐引擎 generate_fallback_action 语义）
 *
 * 六维口径（2026-09-10 修复）：服务端 core/battle-server/src/convert.rs::effective_stats
 * 把 PetSpec 六维当**种族值**，再叠加满个体 + nature_name 展开（对齐 Dart 基线
 * battle_state_mapper._initPetBattleState：calculatePetStats(baseStats, balancedMax, nature)）。
 * 故客户端只能上报种族值——旧实现上报已展开的绝对值会导致服务端二次叠加，我方六维被放大。
 * 同口径参照：Android OnlineTeamSpecBuilder / Flutter 参考端。
 *
 * ✅ 符合 L1-001（纯逻辑）、L1-018（数值规则单一真相源，客户端不传引擎可推导结果值）、
 *    L2-011（单一转换职责）、L2-018（对齐协议契约）
 */
import { formWeightKg, buildEvolutionForm, type EvolutionFormSpec, type PetFormEntry } from '../data/petCatalog';
import { buildDevolutionChain, type DevolutionChainStage } from './teamToWasm';
import type { QiaoBianScopeEntry, SkillEntry } from '../data/skillCatalog';
import type { Team, TeamSlotPet } from '../data/teamStore';
import { slotBloodlineToWasm } from './teamToWasm';
import { normalizeBallTypeKey } from '../data/petBuildBalls';

/** 技能分类（对齐协议 SkillCategory，小写枚举） */
export type ServerSkillCategory = 'physical' | 'magical' | 'defense' | 'status';

/** 服务端技能规格（对齐 SkillSpec） */
export interface ServerSkillSpec {
  id: string;
  name: string;
  power: number;
  type: string;
  category: ServerSkillCategory;
  priority: number;
  cost: number;
  max_hits: number | null;
  has_additional_effects: boolean;
  transmission: number;
  has_burst: boolean;
  counter_type: string;
  is_combo: boolean;
  is_interrupt: boolean;
  is_charge_skill: boolean;
  is_swift: boolean;
  is_common: boolean;
  /** 巧变范围（null = 非巧变技能；形状同数据包 skills.json.qiao_bian_scope） */
  qiao_bian_scope: QiaoBianScopeEntry | null;
  /** 技能自带冷却（面板回合数；0 = 无；2026-09-25 新增，现状仅「入梦」） */
  self_cooldown: number;
}

/** 服务端精灵规格（对齐 PetSpec；可选字段显式 null 以对齐 serde 反序列化） */
export interface ServerPetSpec {
  id: string;
  name: string;
  form_name: string | null;
  max_hp: number;
  attack: number;
  magic_attack: number;
  defense: number;
  magic_defense: number;
  speed: number;
  type1: string;
  type2: string | null;
  nature_name: string | null;
  trait_name: string | null;
  leader_trait_name: string | null;
  /** 体重（kg，官方区间中值）：体重挡位技能数据源；null = 降级 */
  weight: number | null;
  /** 正向进化目标形态（腾挪/保卫/好象坏象）；null = 无正向进化型特性 */
  evolution_form: EvolutionFormSpec | null;
  leader_name: string | null;
  leader_base_stats: null;
  bloodline_type: string | null;
  bloodline_element: string | null;
  /** 退化链（DBT-ENGINE-008：家族形态构建后上报；旧实现恒 null） */
  devolution_chain: DevolutionChainStage[] | null;
  initial_evolution_index: number | null;
  ball_type: string | null;
  leader_forms: null;
  skills: ServerSkillSpec[];
}

/** 服务端队伍规格（对齐 TeamSpec） */
export interface ServerTeamSpec {
  name: string;
  pets: ServerPetSpec[];
  /** 共鸣魔法名（MVP 未携带 → null，对齐测试脚本契约） */
  resonance_magic: string | null;
}

/** 撞击兜底技能（空技能槽；id 稳定为 'tackle'） */
const TACKLE_SKILL: ServerSkillSpec = {
  id: 'tackle',
  name: '撞击',
  power: 40,
  type: 'normal',
  category: 'physical',
  priority: 0,
  cost: 2,
  max_hits: null,
  has_additional_effects: false,
  transmission: 0,
  has_burst: false,
  counter_type: 'none',
  is_combo: false,
  is_interrupt: false,
  is_charge_skill: false,
  is_swift: false,
  is_common: false,
  qiao_bian_scope: null,
  self_cooldown: 0,
};

/**
 * 技能图鉴条目 → 服务端技能规格。
 *
 * 判定字段（2026-09-21）：`has_additional_effects` / `has_burst` / `is_swift` 此前一律
 * 硬编码 false，实际图鉴条目已含真值（skillCatalog 消费 `skills.json`）——硬编码会让
 * 服务端引擎丢失「有附加效果 / 有迸发 / 迅捷」判定，蓄力/连击/打断/迸发机制随之失效。
 * 现全部按真值上报（与 Android `OnlineTeamSpecBuilder.buildSkillSpec` 同口径，L1-012）。
 */
export function skillToServerSpec(s: SkillEntry): ServerSkillSpec {
  return {
    id: String(s.id),
    name: s.name,
    power: s.power ?? 0,
    type: s.type,
    category: s.category,
    priority: s.priority,
    // 能耗真值透传（2026-10-31）：0 能耗技能保留 0——服务端 convert.rs 直接
    // `spec.energy_cost = s.cost`，旧 `Math.max(1, …)` 会让联机侧的「贮藏」同样少算。
    cost: Math.max(0, s.costBase),
    max_hits: s.maxHits,
    // 判定字段口径（2026-09-21 起）：全部按图鉴真值上报——此前 has_additional_effects /
    // has_burst 硬编码 false、is_swift 硬编码 false，服务端引擎因此丢失
    // 「附加效果 / 迸发 / 迅捷」判定；qiao_bian_scope 更是恒 null（巧变整体失效）。
    has_additional_effects: s.hasAdditionalEffects,
    transmission: s.transmission,
    has_burst: s.hasBurst,
    counter_type: s.counterType,
    is_combo: s.isCombo,
    is_interrupt: s.isInterrupt,
    is_charge_skill: s.isChargeSkill,
    is_swift: s.isSwift,
    is_common: s.isCommon,
    qiao_bian_scope: s.qiaoBianScope,
    self_cooldown: s.selfCooldown,
  };
}

/** 槽位精灵 + 形态/技能数据 → 服务端精灵规格 */
export function slotToServerPet(
  slotPet: TeamSlotPet,
  form: PetFormEntry,
  skillMap: Map<number, SkillEntry>,
  index: number,
  /** 家族全形态（退化链构建源；缺省 = 不构建，服务端按无链处理） */
  familyForms?: PetFormEntry[],
): ServerPetSpec {
  // 六维只上报基础种族值：个体值（满个体）与性格修正在服务端展开，
  // 客户端重复展开会被服务端二次叠加（L1-018：不上报引擎可推导的规则结果值）。
  const base = form.baseStats;
  // 游戏不存在「无血脉」：未设置时默认取形态首个系别（2026-11-20 用户口径，与 toWasmPetForm 同口径）
  const effectiveBloodline = slotPet.bloodline || (form.primaryType ? `type:${form.primaryType}` : null);
  const blood = slotBloodlineToWasm(effectiveBloodline);
  const pickedSkills = (slotPet.skills ?? [])
    .map((sid) => skillMap.get(sid))
    .filter((s): s is SkillEntry => Boolean(s))
    .map(skillToServerSpec);
  // 空技能 → 撞击兜底（对齐本地 WASM 快照语义，避免服务端无合法动作）
  const skills = pickedSkills.length > 0 ? pickedSkills : [TACKLE_SKILL];

  return {
    // id 需同队唯一（instance_id 由服务端按序号 +1，id 仅作标识；index 保证唯一）
    id: `${slotPet.name}-${index}`,
    name: form.petName,
    form_name: form.formName || null,
    // 基础种族值（服务端 convert.rs::effective_stats 展开为实战六维/入场 max_hp）
    max_hp: base.hp,
    attack: base.attack,
    magic_attack: base.magicAttack,
    defense: base.defense,
    magic_defense: base.magicDefense,
    speed: base.speed,
    type1: form.primaryType,
    type2: form.secondaryType,
    nature_name: slotPet.nature ?? null,
    trait_name: form.trait?.name ?? null,
    // 统领（首领）特性名：由 petCatalog 家族级派生（唯一来源分支 COUNT=1 时非空），
    // 对齐 Rust FFI 派生 SQL / Flutter 口径；旧数据包缺该字段时为 null（L1-018）。
    leader_trait_name: form.leaderTraitName ?? null,
    // 体重（kg，区间中值）：体重挡位技能（以重制重/吨位压制/砂糖弹球）数据源
    weight: formWeightKg(form),
    // 正向进化目标形态（腾挪/保卫/好象坏象；家族链下一阶非首领形态）
    evolution_form:
      familyForms && familyForms.length > 0 ? buildEvolutionForm(familyForms, form) : null,
    leader_name: null,
    leader_base_stats: null,
    bloodline_type: blood.bloodline_type,
    bloodline_element: blood.bloodline_element,
    // 退化链（DBT-ENGINE-008 退化链专项）：家族形态构建；缺省 null = 无链
    ...(familyForms && familyForms.length > 0
      ? (() => {
          const built = buildDevolutionChain(familyForms, form);
          return built
            ? { devolution_chain: built.chain, initial_evolution_index: built.initialIndex }
            : { devolution_chain: null, initial_evolution_index: null };
        })()
      : { devolution_chain: null, initial_evolution_index: null }),
    ball_type: normalizeBallTypeKey(slotPet.ballType),
    leader_forms: null,
    skills,
  };
}

/**
 * 队伍 → 服务端 TeamSpec。
 * 需外部提供图鉴形态（petCatalog）与技能（skillCatalog）查找表；
 * 未满编槽位跳过；无任何精灵时返回 null（调用方提示建队）。
 */
export function teamToServerSpec(
  team: Team,
  formMap: Map<number, PetFormEntry>,
  skillMap: Map<number, SkillEntry>,
  /**
   * ADR-405 D8：队伍共鸣魔法展示名（`team.magicId` 经 `resonance_magics.json` 反查）。
   * 调用方在数据就绪后传入；缺席 = 旧行为（`null`，不猜）。
   */
  magicName?: string | null,
): ServerTeamSpec | null {
  const pets: ServerPetSpec[] = [];
  team.slots.forEach((slot, i) => {
    if (!slot.pet) return;
    const form = slot.pet.formId ? formMap.get(slot.pet.formId) : undefined;
    // 缺省取主形态：按家族号回退——formMap 键为 formId，需按 familyId 找首形态；
    // 简化：formId 缺失时按 slotPet 名称匹配（图鉴主形态名 = petName）。
    const resolved: PetFormEntry | undefined =
      form ?? [...formMap.values()].find((f) => f.petName === slot.pet?.name);
    if (!resolved) return;
    // 家族全形态（退化链构建源）：formMap 键为 formId，按 pokedexNo（= family id）回查
    const familyForms = [...formMap.values()].filter((f) => f.pokedexNo === resolved.pokedexNo);
    pets.push(slotToServerPet(slot.pet, resolved, skillMap, i, familyForms));
  });
  if (pets.length === 0) return null;
  return {
    name: team.name,
    pets,
    // ADR-405 D8：共鸣魔法随 spec 上传（此前 MVP 恒 null ⇒ 服务端分析/广场缺这一维）。
    resonance_magic: magicName ?? null,
  };
}
