/**
 * 实战模式对位分析编排（Web 侧，2026-09-10）
 *
 * **实际实现效果**：把「我方本地阵容配置 + 敌方服务端常见配置」喂给带配置的对位分析
 * （[analyzeAllMatchupsWithBuilds]），再对 top-10 关键对位调用 Rust 引擎截断模拟做精度升级
 * ——切到「实战模式」后对位表数值会真实变化（对齐 Flutter `matchupSummaryWithModeProvider`）。
 *
 * **结果缓存（ADR-096，2026-10-11）**：输入指纹（数据包版本 + 我方配置 + 敌方常见配置）
 * 命中时直接复用上次结果，不重算、不初始化 WASM；指纹任一变化才全量重算并落缓存
 * （内存 + localStorage LRU 双层，见 [matchupCache]）。
 *
 * 数据来源：
 * - **我方**：本地阵容库首个含该形态的队伍（对齐参考端 `_findSubjectBuild`：精确形态匹配
 *   → 兜底家族+形态下标）；未命中 → `subjectBuild = null`（该侧退回理想口径）。
 * - **敌方**（三层兜底，2026-10-14 用户口径「实战数据不足时 wiki 兜底」）：
 *   ① 服务端 `POST /formation-templates/common-builds` 批量拉取（share 真实快照聚合）；
 *   ② wiki 培养参考众数配装（training_reference.json 万样本：众数性格 + 天分 top-3 +
 *      携带率序 top-4 技能；**服务端整体不可用**或个别形态落 template 通用模板档时顶替——
 *      真实使用分布优先于通用模板规则）；
 *   ③ 服务端 template 档（wiki 也无该形态样本时保留）。
 *   三层全空 → 返回 null（调用方保持理想口径）；wiki 参与量经 `enemySource` 口径戳透出。
 *
 * 模拟升级（ADR-096 ②修订：不再严格复刻参考端 `upgradeKeyMatchupsWithSimulation` 的
 * 「不重新分桶、不重排」）：
 * - 只升级 `predators` / `preys` 的**前 10 条**；`neutrals` 永不升级；
 * - 升级后经 [reflowMatchupSummary] **重新分桶 + 重排**——镜像修正后行徽章可能变化
 *   （如被确1的行从 counter 降档），不重桶会出现「优势列表挂 Countered 徽章」；
 * - 模拟阶段**敌方用理想配置**（参考端 `_simulateMatchup` 传 `build: null`，用户裁决 D3 保留）；
 * - 单次模拟 = 正向 + 反向各跑一次 Rust 引擎（≤3 回合）。
 *
 * ✅ 符合 L1-003（业务计算在 Rust Core / 本模块仅编排）、L1-013（IO 经 API 层）
 */

import { loadTeams } from '../data/teamStore';
import { loadTrainingReferenceCached, wikiCommonBuild, type WikiCommonBuild } from '../data/trainingReference';
import type { PetFamily } from '../data/petCatalog';
import type { SkillEntry } from '../data/skillCatalog';
import { computeWebFormUid } from '../api/formationTemplates';
import { fetchCommonBuilds, type CommonBuildConfig, type CommonBuildFormInput } from '../api/commonBuilds';
import { battleSimulateMatchup } from '../wasm/battleCore';
import { toWasmPetForm } from './teamToWasm';
import { balancedIvs, parseNatureModifier, type NatureModifier, type Stats } from '../wasm/damageCore';
import {
  analyzeAllMatchupsWithBuildsChunked,
  applySimulationToResult,
  reflowMatchupSummary,
  type MatchupBuild,
  type MatchupChunkOptions,
  type MatchupResult,
  type MatchupSummary,
} from './matchupAnalyzer';
import {
  contentFingerprint,
  loadMatchupCache,
  storeMatchupCache,
  type MatchupCacheKey,
} from './matchupCache';

/** top-N 关键对位升级数量（对齐参考端 `kTopNKeyMatchups` = 10，ADR-001 §8 用户确认） */
export const SIMULATE_TOP_N = 10;

/** 能量上限（与 matchupAnalyzer 同口径：能耗超过此值的技能实战放不出） */
const ENERGY_CAP = 10;

/** 服务端属性枚举名 → Web Stats 字段名 */
const STAT_FIELD: Record<string, keyof Stats> = {
  hp: 'hp',
  attack: 'attack',
  magic_attack: 'magicAttack',
  defense: 'defense',
  magic_defense: 'magicDefense',
  speed: 'speed',
};

/** 服务端常见配置 → 我方/敌方通用 MatchupBuild */
function toMatchupBuild(cfg: CommonBuildConfig, skillByName: Map<string, SkillEntry>): MatchupBuild {
  const nature: NatureModifier = {
    increased: cfg.nature.increased ? (STAT_FIELD[cfg.nature.increased] ?? null) : null,
    decreased: cfg.nature.decreased ? (STAT_FIELD[cfg.nature.decreased] ?? null) : null,
  };
  const ivs: Stats = {
    hp: cfg.ivs.hp,
    attack: cfg.ivs.attack,
    magicAttack: cfg.ivs.magic_attack,
    defense: cfg.ivs.defense,
    magicDefense: cfg.ivs.magic_defense,
    speed: cfg.ivs.speed,
  };
  const skills = cfg.skill_names
    .map((n) => skillByName.get(n))
    .filter((s): s is SkillEntry => Boolean(s));
  return {
    nature,
    natureName: cfg.nature_name,
    ivs,
    skills,
  };
}

/** wiki 常见配装 → 对位通用 MatchupBuild（2026-10-14 敌方兜底层）：
 *  nature 引擎枚举直通；天分 top-3 各 60、其余 0（与 wikiRecommendationPriors「3 项 60」
 *  同构）；技能 = PVP 携带率序 top-4 全类目（真实配装含状态技，快照名 → 图鉴解析，
 *  解析失败丢弃该技能）。 */
function wikiBuildToMatchup(build: WikiCommonBuild, skillByName: Map<string, SkillEntry>): MatchupBuild {
  const nature: NatureModifier = {
    increased: build.natureUp ? STAT_FIELD[build.natureUp] ?? null : null,
    decreased: build.natureDown ? STAT_FIELD[build.natureDown] ?? null : null,
  };
  const ivs: Stats = { hp: 0, attack: 0, magicAttack: 0, defense: 0, magicDefense: 0, speed: 0 };
  for (const key of build.talentStats) {
    const field = STAT_FIELD[key];
    if (field) ivs[field] = 60;
  }
  const skills = build.skills
    .slice(0, 4)
    .map((u) => skillByName.get(u.name))
    .filter((s): s is SkillEntry => Boolean(s));
  return { nature, natureName: build.natureName || null, ivs, skills };
}

/** 形态可用攻击技能（基础/技能石/传说，攻击类，威力>0，能耗≤上限） */
function poolAttackSkills(form: PetFamily['forms'][number], skillMap: Map<number, SkillEntry>): SkillEntry[] {
  const out: SkillEntry[] = [];
  for (const link of form.skills) {
    if (link.learnMethod === 'bloodline') continue;
    const skill = skillMap.get(link.skillId);
    if (!skill) continue;
    if (skill.category !== 'physical' && skill.category !== 'magical') continue;
    if (skill.power == null || skill.power <= 0) continue;
    if (skill.costBase > ENERGY_CAP) continue;
    out.push(skill);
  }
  return out;
}

/**
 * 我方（subject）配置解析：本地阵容库中首个含该形态的队伍槽位。
 *
 * 对齐参考端 `_findSubjectBuild`：先按形态精确匹配，未中则按「家族 + 形态下标」兜底；
 * 全部未命中 → null（该侧退回理想口径，与参考端一致）。
 */
function resolveSubjectBuild(
  teams: ReturnType<typeof loadTeams>,
  family: PetFamily,
  form: PetFamily['forms'][number],
  skillMap: Map<number, SkillEntry>,
): MatchupBuild | null {
  for (const team of teams) {
    for (const slot of team.slots) {
      const pet = slot.pet;
      if (!pet || pet.familyId !== family.id) continue;
      // 形态匹配：优先 formId 精确；缺 formId 时按家族主形态（本功能入口即主形态）
      const formMatched = pet.formId != null ? pet.formId === form.formId : form.formId === family.mainForm.formId;
      if (!formMatched) continue;
      const skills = pet.skills
        .map((sid) => skillMap.get(sid))
        .filter((s): s is SkillEntry => Boolean(s));
      return {
        natureName: pet.nature,
        nature: parseNatureModifier(pet.nature),
        ivs: {
          hp: pet.ivs?.hp ?? 0,
          attack: pet.ivs?.attack ?? 0,
          magicAttack: pet.ivs?.magicAttack ?? 0,
          defense: pet.ivs?.defense ?? 0,
          magicDefense: pet.ivs?.magicDefense ?? 0,
          speed: pet.ivs?.speed ?? 0,
        },
        skills,
      };
    }
  }
  return null;
}

// ── 常见配置缓存（同一会话内复用；失败不缓存，避免整会话降级） ──

/** 缓存 TTL：常见配置由服务端按天聚合，10 分钟内复用足够 */
const CACHE_TTL_MS = 10 * 60 * 1000;
let configCache: { at: number; byUid: Map<string, CommonBuildConfig> } | null = null;

/**
 * 形态 → Web 稳定标识（`computeWebFormUid`，与阵容/模板上传同源）。
 * 一次构建、复用：批量请求与服务端结果索引都依赖同一 key（避免重复哈希 ~600 形态）。
 */
async function buildFormUidMap(families: PetFamily[]): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  for (const family of families) {
    for (const form of family.forms) {
      const uid = await computeWebFormUid({
        petName: form.petName,
        formName: form.formName,
        primaryType: form.primaryType,
        secondaryType: form.secondaryType ?? null,
        baseStats: form.baseStats,
      });
      map.set(form.formId, uid);
    }
  }
  return map;
}

/** 批量拉取全部形态常见配置（带会话级缓存）；失败/未登录 → null */
async function loadConfigMap(
  families: PetFamily[],
  uidByFormId: Map<number, string>,
): Promise<Map<string, CommonBuildConfig> | null> {
  const now = Date.now();
  if (configCache && now - configCache.at < CACHE_TTL_MS) return configCache.byUid;

  const forms: CommonBuildFormInput[] = [];
  for (const family of families) {
    for (const form of family.forms) {
      const uid = uidByFormId.get(form.formId);
      if (!uid) continue;
      forms.push({
        pet_form_uid: uid,
        base_stats: {
          hp: form.baseStats.hp,
          attack: form.baseStats.attack,
          magic_attack: form.baseStats.magicAttack,
          defense: form.baseStats.defense,
          magic_defense: form.baseStats.magicDefense,
          speed: form.baseStats.speed,
        },
      });
    }
  }
  const configs = await fetchCommonBuilds(forms);
  if (!configs) return null;
  const byUid = new Map(configs.map((c) => [c.pet_form_uid, c]));
  configCache = { at: now, byUid };
  return byUid;
}

/** 单次模拟的双向结果（复用 Rust 引擎；任一向失败返回 null） */
function simulatePair(
  subjectForm: PetFamily['forms'][number],
  subjectBuild: MatchupBuild | null,
  enemyForm: PetFamily['forms'][number],
  skillMap: Map<number, SkillEntry>,
) {
  // 我方：有配置用配置技能（不过滤非攻击，对齐参考端 take(4)）；无配置用技能池攻击技能
  const mySkillIds = subjectBuild
    ? subjectBuild.skills.slice(0, 4).map((s) => s.id)
    : poolAttackSkills(subjectForm, skillMap).slice(0, 4).map((s) => s.id);
  const myIvs = subjectBuild?.ivs ?? balancedIvs();
  const mySnap = toWasmPetForm(
    subjectForm,
    subjectBuild?.natureName ?? null,
    skillMap,
    { hp: myIvs.hp, attack: myIvs.attack, magicAttack: myIvs.magicAttack, defense: myIvs.defense, magicDefense: myIvs.magicDefense, speed: myIvs.speed },
    null,
    mySkillIds,
    null,
  );
  // 敌方：**理想配置**（参考端 `_buildSinglePetTeamSpec(build: null)`，用户裁决 D3 严格复刻）
  const enemySnap = toWasmPetForm(
    enemyForm,
    null,
    skillMap,
    undefined, // 满个体（balancedIvs）
    null,
    poolAttackSkills(enemyForm, skillMap).slice(0, 4).map((s) => s.id),
    null,
  );

  const myToEnemy = battleSimulateMatchup({
    my: { pets: [mySnap] },
    enemy: { pets: [enemySnap] },
    my_current_idx: 0,
    enemy_current_idx: 0,
  });
  if (!myToEnemy) return null;
  const enemyToMe = battleSimulateMatchup({
    my: { pets: [enemySnap] },
    enemy: { pets: [mySnap] },
    my_current_idx: 0,
    enemy_current_idx: 0,
  });
  if (!enemyToMe) return null;
  return { myToEnemy, enemyToMe };
}

/**
 * 升级前 N 条（原位置替换；分桶/重排由调用方 [reflowMatchupSummary] 统一处理）。
 * 返回新数组：`[升级后的前 N 条, ...未升级尾部]`；失败行保持静态结果。
 */
function upgradeTopN(
  list: MatchupResult[],
  subjectForm: PetFamily['forms'][number],
  subjectBuild: MatchupBuild | null,
  familyById: Map<number, PetFamily>,
  skillMap: Map<number, SkillEntry>,
): MatchupResult[] {
  const head = list.slice(0, SIMULATE_TOP_N);
  const tail = list.slice(SIMULATE_TOP_N);
  const upgraded = head.map((r) => {
    const family = familyById.get(r.familyId);
    const enemyForm = family && r.attackerFormId != null
      ? family.forms.find((f) => f.formId === r.attackerFormId) ?? family.mainForm
      : family?.mainForm;
    if (!enemyForm) return r;
    const pair = simulatePair(subjectForm, subjectBuild, enemyForm, skillMap);
    return pair ? applySimulationToResult(r, pair) : r;
  });
  return [...upgraded, ...tail];
}

/** 实战模式敌方配装数据源（口径戳，L1-019 禁止静默混用）：
 *  server = 全量服务端 share；wiki = 服务端不可用全量 wiki 兜底；
 *  mixed = 服务端可用但部分形态由 wiki 顶替 template 档。 */
export type RealMatchupEnemySource = 'server' | 'wiki' | 'mixed';

export interface RealMatchupResult {
  summary: MatchupSummary;
  enemySource: RealMatchupEnemySource;
}

/**
 * 实战模式对位分析（含 top-10 截断模拟升级）。
 *
 * 返回 null 表示**敌方配装三层全空**（服务端不可用且 wiki 无任一样本），
 * 调用方应保持理想口径展示（不阻断页面）；wiki 兜底参与量经 `enemySource` 透出。
 */
export async function analyzeRealMatchups(params: {
  subjectFamily: PetFamily;
  subjectForm: PetFamily['forms'][number];
  allFamilies: PetFamily[];
  skillMap: Map<number, SkillEntry>;
  skillByName: Map<string, SkillEntry>;
  /** 分帧进度回调（链间让出主线程，2026-10-11 优化批） */
  onProgress?: MatchupChunkOptions['onProgress'];
}): Promise<RealMatchupResult | null> {
  const { subjectFamily, subjectForm, allFamilies, skillMap, skillByName, onProgress } = params;

  // 形态标识一次构建，供「批量请求」与「服务端结果索引」共用（同一 key）
  const uidByFormId = await buildFormUidMap(allFamilies);
  const configMap = await loadConfigMap(allFamilies, uidByFormId);

  const subjectBuild = resolveSubjectBuild(loadTeams(), subjectFamily, subjectForm, skillMap);

  // 敌方配置解析（三层兜底，2026-10-14 wiki 兜底层接入）：share（真实快照）> wiki
  // （真实使用分布，顶替 template 通用模板档）> template（规则兜底）；未命中 → 不设
  // （该形态按理想口径参与比较）。
  const wikiRef = await loadTrainingReferenceCached().catch(() => null);
  const buildByFormId = new Map<number, MatchupBuild>();
  let wikiFilled = 0;
  for (const family of allFamilies) {
    for (const form of family.forms) {
      const uid = uidByFormId.get(form.formId);
      const cfg = uid ? configMap?.get(uid) : undefined;
      if (cfg && cfg.source === 'share') {
        buildByFormId.set(form.formId, toMatchupBuild(cfg, skillByName));
        continue;
      }
      const wb = wikiRef ? wikiCommonBuild(wikiRef, form) : null;
      if (wb) {
        buildByFormId.set(form.formId, wikiBuildToMatchup(wb, skillByName));
        wikiFilled += 1;
        continue;
      }
      if (cfg) buildByFormId.set(form.formId, toMatchupBuild(cfg, skillByName));
    }
  }
  if (buildByFormId.size === 0) return null;
  const enemySource: RealMatchupEnemySource = !configMap ? 'wiki' : wikiFilled > 0 ? 'mixed' : 'server';

  // ADR-096 结果缓存：进页先查是否算过（我方配置 + 敌方常见配置 + 数据包版本任一变化才重算）。
  // 命中时连 WASM 初始化都跳过（本地持久缓存直接可渲染）。
  const subjectFp = subjectBuild
    ? contentFingerprint({
        natureName: subjectBuild.natureName,
        nature: subjectBuild.nature,
        ivs: subjectBuild.ivs,
        skills: subjectBuild.skills.map((s) => s.id),
      })
    : null;
  const enemyFp = contentFingerprint(
    [...buildByFormId.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([formId, b]) => [formId, b.natureName, b.nature, b.ivs, b.skills.map((s) => s.id)]),
  );
  const cacheKey: MatchupCacheKey = {
    formId: subjectForm.formId,
    mode: 'real',
    subjectBuildFingerprint: subjectFp,
    enemyBuildsFingerprint: enemyFp,
  };
  const cached = await loadMatchupCache(cacheKey, allFamilies);
  if (cached) return { summary: cached, enemySource };

  const summary = await analyzeAllMatchupsWithBuildsChunked(
    subjectFamily,
    subjectForm,
    allFamilies,
    skillMap,
    subjectBuild,
    (form: PetFamily['forms'][number]) => buildByFormId.get(form.formId) ?? null,
    { onProgress },
  );

  // top-10 截断模拟升级（同步：WASM 调用无 IO）→ ADR-096 ②：升级后重分桶+重排
  const familyById = new Map(allFamilies.map((f) => [f.id, f]));
  const result = reflowMatchupSummary({
    predators: upgradeTopN(summary.predators, subjectForm, subjectBuild, familyById, skillMap),
    preys: upgradeTopN(summary.preys, subjectForm, subjectBuild, familyById, skillMap),
    neutrals: summary.neutrals,
  });
  await storeMatchupCache(cacheKey, result);
  return { summary: result, enemySource };
}
