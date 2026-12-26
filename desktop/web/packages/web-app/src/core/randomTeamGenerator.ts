/**
 * AI 随机队伍 / 「狂欢开始」随机精灵池 生成器（对齐 Flutter generateRandomTeam · 网页版）
 *
 * generateRandomAiTeam：匹配页后台生成 AI 对手队伍（原职责，逻辑不变）。
 * buildRandomPetPool：「狂欢开始」随机精灵池构建（DBT-ENGINE-008 N 段 / 公开仓
 * issue #522 契约，2026-12-26 落地——此前台账记载的 buildRandomPetPool 从未入库）。
 *
 * 对齐 Flutter 逻辑（generateRandomAiTeam）：
 * - 候选池：链级收敛（每链只留常驻最高阶、排除首领——`chainFinalFamilies` 单点，
 *  2026-10-15 用户反馈「AI 选精灵总是非最高阶」修复；此前每链保目录序首条 = 基础
 *  形态恒入队的老缺陷）
 * - 随机选 teamSize 只（不重复）
 * - 每只随机选 skillsPerPet 个技能（不足全取）
 * - 性格 null（引擎中性，与 Flutter generateRandomTeam 一致）
 *
 * ✅ 符合 L1-001（纯逻辑层）、L2-004（可独立测试）、L2-011（洗牌/选技单点复用）
 */
import { chainFinalFamilies, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import type { SkillEntry } from '../data/skillCatalog';
import { NATURES } from '../data/teamStore';
import { calculatePetStats, parseNatureModifier, type Stats } from '../wasm/damageCore';

/** 技能可学方法白名单（P1-8：对齐参考端 skill_pool_loader allowedMethods，排除血脉/传说）。 */
const SKILL_POOL_METHODS = new Set(['base', 'level_up', 'stone', 'skill_stone']);

/** Fisher-Yates 洗牌（返回新数组，不改入参）。 */
function shuffle<T>(items: readonly T[]): T[] {
  const pool = [...items];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

/** 形态可学技能（白名单内）随机取 count 个（去重；不足全取，至少 1）。 */
function pickRandomLearnableSkills(
  form: PetFormEntry,
  skills: Map<number, SkillEntry>,
  count: number,
): SkillEntry[] {
  // P1-8（2026-09-16 三端同步修复，同 Android DEBUG_BATTLE_SKILL_METHODS）：只取
  // base/level_up/stone/skill_stone 白名单——排除血脉（bloodline）与传说（legend）技能，
  // 对齐参考端 skill_pool_loader 技能池加载规则；空 learn_method 兜底放行不误杀。
  const learnable = form.skills
    .filter((l) => !l.learnMethod || SKILL_POOL_METHODS.has(l.learnMethod))
    .map((l) => skills.get(l.skillId))
    .filter((s): s is SkillEntry => Boolean(s));
  return shuffle(learnable).slice(0, Math.max(1, Math.min(count, learnable.length)));
}

/** SkillEntry → 快照技能（对齐 aiBattleSeed.toWasmSkill 口径：能耗真值透传）。 */
function toSnapshotSkill(s: SkillEntry) {
  return {
    name: s.name,
    power: s.power ?? 0,
    type: s.type,
    category: s.category,
    priority: s.priority,
    // 能耗真值透传（2026-10-31）：0 能耗技能保留 0（见 teamToWasm 同口径说明）。
    energy_cost: Math.max(0, s.costBase),
  };
}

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

  const selected = shuffle(candidates).slice(0, Math.max(1, Math.min(teamSize, candidates.length)));

  return selected.map((family) => {
    const form = family.mainForm;
    const petSkills = pickRandomLearnableSkills(form, skills, skillsPerPet).map(toSnapshotSkill);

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

/** 「狂欢开始」持有者判据 = 特性名（引擎 carnival 特性同口径，见 carnival_switch_rules.rs）。 */
export const CARNIVAL_TRAIT_NAME = '狂欢开始';

/**
 * 「狂欢开始」随机精灵池构建（DBT-ENGINE-008 N 段 / 公开仓 issue #522 契约）。
 *
 * 实际实现效果（2026-12-26 落地）：
 * - 候选：`chainFinalFamilies`（每链常驻最高阶、排除首领）随机取 `count` 只。
 *   「排除传说家族」暂未实现——图鉴家族无传说标记（仅技能 learn_method=legend），
 *   数据补标记后接入（[PENDING·数据]，见快照 random_pet_pool 注释）。
 * - 每只候选**一次性随机确定培养配置并写入快照**（契约：抽取/换入/返场沿用同一个体，
 *   引擎不重随机、不从持有方舟继承）：
 *   - `ivs`：六项均匀随机 0~60（公式个体值内部值域，对齐 slotIvsToStats；真实随机宠
 *     天分分布待 E1——「三项 +10 天分」假设按 #522 拍板**不设默认**）；
 *   - `nature_name`：`NATURES` 均匀随机（引擎按修正对结算，名称仅回填展示）；
 *   - `base_stats`：形态种族值六维；面板 = `calculatePetStats(种族值, ivs, 性格)`
 *     （与 teamToWasm.toWasmPetForm 同一条 wasm 公式——等级变化时引擎精确重算同源）。
 * - 数量默认 6 = 双方舟各 3：引擎 `take_carnival_random_pets` 单池按序 drain，
 *   第二只方舟取剩余 3；单舟只取前 3，余量无害；两舟「候选不串用」由 drain 语义保证。
 */
export function buildRandomPetPool(
  catalog: PetFamily[],
  skills: Map<number, SkillEntry>,
  count = 6,
): Array<Record<string, unknown>> {
  const candidates = chainFinalFamilies(catalog);
  if (candidates.length === 0) return [];
  return shuffle(candidates)
    .slice(0, Math.min(count, candidates.length))
    .map((family) => {
      const form = family.mainForm;
      // 六项公式个体值均匀随机（0~60；真实分布待 E1，见上）
      const ivStats: Stats = {
        hp: randIv(),
        attack: randIv(),
        magicAttack: randIv(),
        defense: randIv(),
        magicDefense: randIv(),
        speed: randIv(),
      };
      const natureName = NATURES[Math.floor(Math.random() * NATURES.length)] ?? null;
      // 面板与 toWasmPetForm 同源：wasm calculatePetStats（性格修正参与）
      const st = calculatePetStats(form.baseStats, ivStats, parseNatureModifier(natureName)) as Stats;
      const petSkills = pickRandomLearnableSkills(form, skills, 4).map(toSnapshotSkill);
      return {
        name: form.petName,
        types: [form.primaryType, form.secondaryType].filter((t): t is string => Boolean(t)),
        level: 60,
        trait_name: form.trait?.name ?? null,
        nature_name: natureName,
        hp: st.hp,
        attack: st.attack,
        magic_attack: st.magicAttack,
        defense: st.defense,
        magic_defense: st.magicDefense,
        speed: st.speed,
        base_stats: {
          hp: form.baseStats.hp,
          attack: form.baseStats.attack,
          magic_attack: form.baseStats.magicAttack,
          defense: form.baseStats.defense,
          magic_defense: form.baseStats.magicDefense,
          speed: form.baseStats.speed,
        },
        ivs: {
          hp: ivStats.hp,
          attack: ivStats.attack,
          magic_attack: ivStats.magicAttack,
          defense: ivStats.defense,
          magic_defense: ivStats.magicDefense,
          speed: ivStats.speed,
        },
        skills: petSkills.length > 0
          ? petSkills
          : [{ name: '撞击', power: 40, type: 'normal', category: 'physical', priority: 0, energy_cost: 2 }],
      };
    });
}

/** 六项个体值均匀随机（0~60 整数，公式内部值域）。 */
function randIv(): number {
  return Math.floor(Math.random() * 61);
}

/**
 * 快照组装端接线：双方任一精灵带「狂欢开始」特性才构建池；无持有者返回 []，
 * 调用方省略 `random_pet_pool` 键（快照缺省 = 无池，引擎安全降级）。
 */
export function maybeBuildRandomPetPool(
  pets: Array<Record<string, unknown>>,
  catalog: PetFamily[],
  skills: Map<number, SkillEntry>,
): Array<Record<string, unknown>> {
  const hasHolder = pets.some((p) => p.trait_name === CARNIVAL_TRAIT_NAME);
  return hasHolder ? buildRandomPetPool(catalog, skills) : [];
}
