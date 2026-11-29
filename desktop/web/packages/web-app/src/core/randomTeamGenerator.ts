/**
 * AI 随机队伍生成器（对齐 Flutter generateRandomTeam · 网页版）
 *
 * 匹配页后台生成 AI 对手队伍：从图鉴候选池随机选 6 只精灵，
 * 每只随机分配 4 个可学技能，返回引擎快照精灵列表。
 *
 * 对齐 Flutter 逻辑：
 * - 候选池：链级收敛（每链只留常驻最高阶、排除首领——`chainFinalFamilies` 单点，
 *  2026-10-15 用户反馈「AI 选精灵总是非最高阶」修复；此前每链保目录序首条 = 基础
 *  形态恒入队的老缺陷）
 * - 随机选 teamSize 只（不重复）
 * - 每只随机选 skillsPerPet 个技能（不足全取）
 * - 性格 null（引擎中性，与 Flutter generateRandomTeam 一致）
 *
 * ✅ 符合 L1-001（纯逻辑层）、L2-004（可独立测试）
 */
import { chainFinalFamilies, type PetFamily } from '../data/petCatalog';
import type { SkillEntry } from '../data/skillCatalog';

/** 技能可学方法白名单（P1-8：对齐参考端 skill_pool_loader allowedMethods，排除血脉/传说）。 */
const SKILL_POOL_METHODS = new Set(['base', 'level_up', 'stone', 'skill_stone']);

/** 从图鉴随机生成 AI 队伍（引擎快照精灵列表，可直接用于 battleStart） */
export function generateRandomAiTeam(
  catalog: PetFamily[],
  skills: Map<number, SkillEntry>,
  teamSize = 6,
  skillsPerPet = 4,
): Array<Record<string, unknown>> {
  // 候选池：链级收敛池（每链常驻最高阶、排除首领形态；链级唯一与玩家侧
  // isSameChainConflict/chainKeyOf 口径对齐）。
  const candidates = chainFinalFamilies(catalog);
  if (candidates.length === 0) return [];

  // 随机打乱，取前 teamSize 只（不重复）
  const pool = [...candidates];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const selected = pool.slice(0, Math.max(1, Math.min(teamSize, pool.length)));

  return selected.map((family) => {
    const form = family.mainForm;
    // 从可学技能池随机选 skillsPerPet 个（去重；不足全取）
    // P1-8（2026-09-16 三端同步修复，同 Android DEBUG_BATTLE_SKILL_METHODS）：只取
    // base/level_up/stone/skill_stone 白名单——排除血脉（bloodline）与传说（legend）技能，
    // 对齐参考端 skill_pool_loader 技能池加载规则；空 learn_method 兜底放行不误杀。
    const learnable = form.skills
      .filter((l) => !l.learnMethod || SKILL_POOL_METHODS.has(l.learnMethod))
      .map((l) => skills.get(l.skillId))
      .filter((s): s is SkillEntry => Boolean(s));
    const skillPool = [...learnable];
    for (let i = skillPool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [skillPool[i], skillPool[j]] = [skillPool[j], skillPool[i]];
    }
    const picked = skillPool.slice(0, Math.max(1, Math.min(skillsPerPet, skillPool.length)));

    const petSkills = picked.map((s) => ({
      name: s.name,
      power: s.power ?? 0,
      type: s.type,
      category: s.category,
      priority: s.priority,
      // 能耗真值透传（2026-10-31）：0 能耗技能保留 0（见 teamToWasm 同口径说明）。
      energy_cost: Math.max(0, s.costBase),
    }));

    return {
      name: form.petName,
      types: [form.primaryType, form.secondaryType].filter((t): t is string => Boolean(t)),
      // 等级口径统一 60（2026-10-25 公式 v2 拍板，同 teamToWasm）
      level: 60,
      trait_name: form.trait?.name ?? null,
      nature_name: null,
      hp: Math.max(200, form.baseStats.hp * 2),
      attack: form.baseStats.attack,
      magic_attack: form.baseStats.magicAttack,
      defense: form.baseStats.defense,
      magic_defense: form.baseStats.magicDefense,
      speed: form.baseStats.speed,
      skills: petSkills.length > 0
        ? petSkills
        : [{ name: '撞击', power: 40, type: 'normal', category: 'physical', priority: 0, energy_cost: 2 }],
    };
  });
}
