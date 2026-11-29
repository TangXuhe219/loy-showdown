/**
 * Web/Windows：`lineup_analysis` patch → 本地 `Team`（ADR-368 D3）。
 *
 * 只做「把引擎/LLM 的字段级建议写回队伍模型」；合法性由引擎 `evaluate_patch` 保证，
 * 本层仍做防御性校验（stale / 未知家族 / 技能不在池），失败返回 error 不静默改。
 */
import type { Team, TeamSlotPet, SlotIvs } from '../data/teamStore';
import { NATURES } from '../data/teamStore';
import type { PetFamily } from '../data/petCatalog';
import type { SkillEntry } from '../data/skillCatalog';
import type { LineupPatch, LineupPetInput, Optimization } from '../wasm/lineupAnalysis';
import { slotFingerprint } from './lineupAnalysisInput';

function cloneTeam(team: Team): Team {
  return JSON.parse(JSON.stringify(team)) as Team;
}

function natureStorage(name: string): string | null {
  return NATURES.find((n) => n.split(/\s+/)[0] === name) ?? null;
}

function buildPetFromPatch(
  family: PetFamily,
  patch: Extract<LineupPatch, { kind: 'set_pet' | 'fill_slot' }>,
  skillMap: Map<number, SkillEntry>,
): TeamSlotPet {
  const form = family.mainForm;
  const byName = new Map<string, SkillEntry>();
  for (const link of form.skills) {
    const skill = skillMap.get(link.skillId);
    if (skill) byName.set(skill.name, skill);
  }
  const skillIds = patch.skills
    .map((name) => byName.get(name)?.id)
    .filter((id): id is number => typeof id === 'number')
    .slice(0, 4);
  if (skillIds.length === 0) {
    for (const link of form.skills) {
      const skill = skillMap.get(link.skillId);
      if (!skill || skill.usage === 'passive') continue;
      skillIds.push(skill.id);
      if (skillIds.length >= 4) break;
    }
  }
  const physical = patch.direction === 'physical';
  const nature = natureStorage(physical ? '固执' : '聪明');
  const ivs: SlotIvs = physical
    ? { speed: 60, attack: 60 }
    : { speed: 60, magicAttack: 60 };
  return {
    familyId: family.id,
    name: form.petName,
    iconUrl: form.iconUrl,
    formId: form.formId,
    nature,
    ivs,
    bloodline: form.primaryType ? `type:${form.primaryType}` : null,
    skills: skillIds,
    gameBaseConfId: form.gameBaseConfId,
    gameSkillIds: null,
  };
}

export interface ApplyPatchResult {
  team: Team;
  error?: string;
}

/**
 * 应用一条建议到队伍副本。
 * - stale：`opt.fingerprint` 与当前槽位输入指纹不一致 → 拒绝；
 * - 精灵替换按 `family_id` 解析主形态并按 direction 给初始配置（应用后应重新分析再细化）。
 */
export function applyLineupOptimization(params: {
  team: Team;
  inputTeam: LineupPetInput[];
  families: PetFamily[];
  skillMap: Map<number, SkillEntry>;
  opt: Optimization;
  /** 批量应用时跳过 stale 指纹（同批建议都来自同一份分析快照）。 */
  skipFingerprint?: boolean;
}): ApplyPatchResult {
  const { team, inputTeam, families, skillMap, opt } = params;
  const patch = opt.patch;
  const slot = patch?.slot;
  if (!Number.isInteger(slot)) {
    return { team, error: '建议缺少有效槽位（patch 结构异常，请重新分析）' };
  }
  const input = inputTeam.find((p) => p.slot === slot);
  if (!input) return { team, error: `槽位 ${slot + 1} 不在分析输入中` };
  if (!params.skipFingerprint && opt.fingerprint && slotFingerprint(input) !== opt.fingerprint) {
    return { team, error: '该建议已过期（队伍配置已变），请重新分析' };
  }
  if (slot < 0 || slot >= team.slots.length) {
    return { team, error: `槽位 ${slot + 1} 越界` };
  }

  const next = cloneTeam(team);
  const slotData = next.slots[slot];

  switch (patch.kind) {
    case 'set_nature': {
      if (!slotData.pet) return { team, error: '该槽位没有精灵' };
      const storage = natureStorage(patch.nature_name);
      if (!storage) return { team, error: `未知性格：${patch.nature_name}` };
      slotData.pet.nature = storage;
      break;
    }
    case 'set_ivs': {
      if (!slotData.pet) return { team, error: '该槽位没有精灵' };
      const ivs: SlotIvs = {};
      for (const [key, raw] of Object.entries(patch.ivs)) {
        const stat =
          key === 'magic_attack' ? 'magicAttack' :
          key === 'magic_defense' ? 'magicDefense' :
          key as keyof SlotIvs;
        if (!['hp', 'attack', 'magicAttack', 'defense', 'magicDefense', 'speed'].includes(stat)) continue;
        if (raw >= 7 && raw <= 10) ivs[stat as keyof SlotIvs] = raw * 6;
      }
      if (Object.keys(ivs).length === 0) return { team, error: '个体建议为空' };
      if (Object.keys(ivs).length > 3) return { team, error: '个体最多 3 项' };
      slotData.pet.ivs = ivs;
      break;
    }
    case 'set_bloodline': {
      if (!slotData.pet) return { team, error: '该槽位没有精灵' };
      const b = patch.bloodline;
      slotData.pet.bloodline =
        b.kind === 'leader' ? 'leader' : b.kind === 'type' && b.type_name ? `type:${b.type_name}` : null;
      break;
    }
    case 'set_skill': {
      if (!slotData.pet) return { team, error: '该槽位没有精灵' };
      const skill =
        (patch.skill_id != null ? skillMap.get(patch.skill_id) : undefined) ??
        [...skillMap.values()].find((s) => s.name === patch.skill_name);
      if (!skill) return { team, error: `技能不在图鉴：${patch.skill_name}` };
      const index = patch.index;
      if (index < 0 || index > 3) return { team, error: `技能槽 ${index + 1} 越界` };
      while (slotData.pet.skills.length <= index) slotData.pet.skills.push(skill.id);
      slotData.pet.skills[index] = skill.id;
      if (Array.isArray(slotData.pet.gameSkillIds) && index < slotData.pet.gameSkillIds.length) {
        slotData.pet.gameSkillIds[index] = null;
      }
      break;
    }
    case 'set_pet':
    case 'fill_slot': {
      const family = families.find((f) => f.id === patch.family_id);
      if (!family) return { team, error: `图鉴中找不到 family_id=${patch.family_id}` };
      const pet = buildPetFromPatch(family, patch, skillMap);
      slotData.pet = pet;
      slotData.slotType = 'normal';
      slotData.randomType = null;
      break;
    }
    default:
      return { team, error: '未知 patch 类型' };
  }

  next.updatedAt = Date.now();
  return { team: next };
}

/** 冲突规则：同槽 set_pet 优先，其余建议作废。 */
export function resolveOptimizationSelection(
  optimizations: Optimization[],
  selected: Set<string>,
): Optimization[] {
  const chosen = optimizations.filter((o) => selected.has(o.id));
  const petSwapSlots = new Set(
    chosen.filter((o) => o.category === 'pet_swap').map((o) => o.slot),
  );
  return chosen.filter((o) => o.category === 'pet_swap' || !petSwapSlots.has(o.slot));
}
