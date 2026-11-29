/**
 * Web/Windows：队伍模型 → `lineup_analysis/v1` 输入（ADR-368）。
 *
 * 纯函数（L1-003）：只做字段映射与单位换算，不做任何分析/取舍。
 * 口径：
 * - 属性名 = 引擎英文小写（petCatalog/skillCatalog 已是该口径）；
 * - 个体值：内部 ×6 → 原始 0..10（IvEditor 用户视角）；
 * - 性格：内部展示串「胆小 速度+ 物攻-」→ 引擎只认短名「胆小」；
 * - 血脉：`null`/`leader`/`type:fire` → `{kind,type_name}`。
 */
import type { Team, TeamSlotPet, SlotIvs, IvStat } from '../data/teamStore';
import { NATURES } from '../data/teamStore';
import type { PetFamily, PetFormEntry, PetSkillLink } from '../data/petCatalog';
import type { SkillEntry } from '../data/skillCatalog';
import { getFormTrainingRef } from '../data/trainingReference';
import type { TrainingReferenceData } from '../data/trainingReference';
import type { ThreatV2, CandidateV2 } from '../wasm/teamAdvisor';
import { ENGINE_ALL_TYPES } from '../wasm/teamAdvisor';
import type {
  LineupAnalysisInput,
  LineupPetInput,
  SkillInput,
  StatsLite,
} from '../wasm/lineupAnalysis';

const IV_KEY: Record<IvStat, keyof NonNullable<LineupPetInput['ivs']>> = {
  hp: 'hp',
  attack: 'attack',
  magicAttack: 'magic_attack',
  defense: 'defense',
  magicDefense: 'magic_defense',
  speed: 'speed',
};

const NATURE_SHORT_NAMES = new Set(NATURES.map((n) => n.split(/\s+/)[0]));

function shortNature(nature: string | null | undefined): { name: string } | null {
  const short = (nature ?? '').trim().split(/\s+/)[0];
  return short && NATURE_SHORT_NAMES.has(short) ? { name: short } : null;
}

function toRawIvs(ivs: SlotIvs | undefined): LineupPetInput['ivs'] {
  if (!ivs) return null;
  const entries = (Object.entries(ivs) as Array<[IvStat, number | undefined]>)
    .map(([key, value]) => [IV_KEY[key], Math.round((value ?? 0) / 6)] as const)
    .filter(([, raw]) => raw >= 7 && raw <= 10)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  if (entries.length === 0) return null;
  return Object.fromEntries(entries);
}

function parseBloodline(value: string | null | undefined): LineupPetInput['bloodline'] {
  if (!value) return { kind: 'none' };
  if (value === 'leader') return { kind: 'leader' };
  if (value.startsWith('type:')) return { kind: 'type', type_name: value.slice(5) };
  return { kind: 'none' };
}

function usageShare(
  ref: ReturnType<typeof getFormTrainingRef>,
  skillId: number,
): number | null {
  const item = ref?.scenes?.pvp?.skills?.find((s) => s.id === skillId) as
    | { share?: number; count?: number }
    | undefined;
  if (!item) return null;
  if (typeof item.share === 'number' && Number.isFinite(item.share)) return item.share;
  if (typeof item.count === 'number' && Number.isFinite(item.count)) return item.count / 10000;
  return null;
}

function toSkillInput(
  skill: SkillEntry,
  learnMethod: string,
  share: number | null,
): SkillInput {
  return {
    uid: skill.skillUid ?? '',
    id: skill.id,
    name: skill.name,
    type_name: skill.type,
    category: skill.category,
    power: skill.power ?? 0,
    cost: skill.costBase,
    priority: skill.priority,
    hits: skill.maxHits ?? 0,
    learn_method: learnMethod,
    usage_share: share,
  };
}

function learnLinkOf(form: PetFormEntry, skillId: number): PetSkillLink | undefined {
  return form.skills.find((link) => link.skillId === skillId);
}

function formOf(family: PetFamily | undefined, pet: TeamSlotPet): PetFormEntry | null {
  if (!family) return null;
  if (pet.formId != null) {
    const exact = family.forms.find((f) => f.formId === pet.formId);
    if (exact) return exact;
  }
  return family.mainForm;
}

function baseStatsOf(form: PetFormEntry): StatsLite {
  return {
    hp: form.baseStats.hp,
    attack: form.baseStats.attack,
    magic_attack: form.baseStats.magicAttack,
    defense: form.baseStats.defense,
    magic_defense: form.baseStats.magicDefense,
    speed: form.baseStats.speed,
  };
}

function bloodlineOptions(family: PetFamily | undefined): NonNullable<LineupPetInput['available_bloodlines']> {
  const options: Array<{ kind: string; type_name: string | null; skill_uids: string[] }> =
    ENGINE_ALL_TYPES.map((type) => ({
      kind: 'type',
      type_name: type as string | null,
      skill_uids: [] as string[],
    }));
  if (family?.forms.some((f) => f.formType === 'leader')) {
    options.push({ kind: 'leader', type_name: null, skill_uids: [] });
  }
  return options;
}

function petInput(
  slot: number,
  pet: TeamSlotPet | null,
  family: PetFamily | undefined,
  skillMap: Map<number, SkillEntry>,
  trainingRef: TrainingReferenceData | null,
): LineupPetInput {
  if (!pet || !family) {
    return {
      slot,
      form_uid: '',
      pet_name: '',
      types: [],
      base_stats: { hp: 0, attack: 0, magic_attack: 0, defense: 0, magic_defense: 0, speed: 0 },
      skills: [],
      learnable_skills: [],
      available_bloodlines: [],
      provenance: {},
    };
  }
  const form = formOf(family, pet);
  if (!form) {
    return {
      slot,
      form_uid: '',
      pet_name: pet.name,
      types: [],
      base_stats: { hp: 0, attack: 0, magic_attack: 0, defense: 0, magic_defense: 0, speed: 0 },
      skills: [],
      learnable_skills: [],
      available_bloodlines: [],
      provenance: {},
    };
  }
  const ref = getFormTrainingRef(trainingRef, {
    gameBaseConfId: form.gameBaseConfId,
    formUid: form.formUid,
    petName: form.petName,
  });

  const equipped: SkillInput[] = pet.skills
    .map((id) => skillMap.get(id))
    .filter((s): s is SkillEntry => Boolean(s))
    .map((s) => toSkillInput(s, learnLinkOf(form, s.id)?.learnMethod ?? '', usageShare(ref, s.id)));

  const seen = new Set<number>();
  const learnable: SkillInput[] = [];
  for (const link of form.skills) {
    if (seen.has(link.skillId)) continue;
    const skill = skillMap.get(link.skillId);
    if (!skill || skill.usage === 'passive') continue;
    seen.add(link.skillId);
    learnable.push(toSkillInput(skill, link.learnMethod, usageShare(ref, skill.id)));
    if (learnable.length >= 80) break;
  }

  return {
    slot,
    form_uid: form.formUid ?? '',
    pet_name: form.petName || pet.name,
    types: [form.primaryType, form.secondaryType].filter((t): t is string => Boolean(t)),
    base_stats: baseStatsOf(form),
    level: 60,
    nature: shortNature(pet.nature),
    ivs: toRawIvs(pet.ivs),
    bloodline: parseBloodline(pet.bloodline),
    trait_name: form.trait?.name ?? null,
    skills: equipped,
    learnable_skills: learnable,
    available_bloodlines: bloodlineOptions(family),
    provenance: {
      nature: 'user_config',
      ivs: 'user_config',
      bloodline: 'user_config',
      skills: 'user_config',
      trait_name: 'catalog_default',
    },
  };
}

export function buildLineupAnalysisInput(params: {
  team: Team;
  /** 可选：赛前对位的敌方队伍（本地已保存/已导入的队伍；不传 = 只做配队分析）。 */
  opponentTeam?: Team | null;
  families: PetFamily[];
  skillMap: Map<number, SkillEntry>;
  trainingRef: TrainingReferenceData | null;
  threats: ThreatV2[];
  candidates: CandidateV2[];
  level?: number;
  /** 共鸣魔法名（如「愿力强化」）；愿力经济学消费（ADR-368 P5 / CORR-LINEUP-037）。 */
  resonanceMagicName?: string | null;
}): LineupAnalysisInput {
  const familyById = new Map(params.families.map((f) => [f.id, f]));
  const toInputs = (source: Team) =>
    source.slots.slice(0, 6).map((slot, index) =>
      petInput(index, slot.pet, slot.pet ? familyById.get(slot.pet.familyId) : undefined, params.skillMap, params.trainingRef),
    );
  const team = toInputs(params.team);
  const opponent = params.opponentTeam ? toInputs(params.opponentTeam) : [];
  return {
    version: 1,
    source: 'own_team',
    config: {
      level: params.level ?? 60,
      max_per_category: 3,
      include_pet_swap: true,
      include_opponent_plan: true,
    },
    team,
    opponent,
    threats: params.threats,
    candidates: params.candidates,
    resonance_magic_name: params.resonanceMagicName ?? null,
  };
}

/**
 * 槽位指纹（与 Rust `LineupPetInput::fingerprint` 同口径：**规范串本身，不做哈希**）。
 * 用于建议 stale 校验；2026-11-20 修复：此前 Rust 返回 sha256 而此处返回规范串，
 * 两个值永不相等 ⇒ 每次点「应用」都提示「该建议已过期」。
 */
export function slotFingerprint(
  pet: LineupPetInput,
): string {
  const skills = [...pet.skills]
    .map((s) => (s.uid ? s.uid : `${s.id ?? 0}#${s.name}`))
    .sort()
    .join(',');
  const ivs = pet.ivs
    ? ['hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed']
        .map((k) => (pet.ivs as Record<string, number | undefined>)[k] ?? 0)
        .join(',')
    : '';
  const blood = pet.bloodline
    ? `${pet.bloodline.kind}:${pet.bloodline.type_name ?? ''}`
    : '';
  return [pet.form_uid, pet.nature?.name ?? '', ivs, blood, skills].join('|');
}
