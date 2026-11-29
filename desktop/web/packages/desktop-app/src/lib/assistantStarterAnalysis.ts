/**
 * 首发面板 · 分析装配层（主窗；IO/数据源 → 纯内核）。
 *
 * 职责（纯内核 `@web/core/starterAnalysis` 之外的「接线」）：
 * 1. **我方配置**：带入队（自动匹配/手动选择）→ 本地阵容库（名字 6/6 或 ≥5/6）→
 *    图鉴 + PVP 使用率兜底；每只输出引擎快照（stats/skills 全字段）。
 * 2. **敌方假设**：形态 + 图鉴/使用率先验（Top 性格、Top3 天分、Top4 携带技）→ 三个快照：
 *    先验主配置 / 防御向（HP+双防满）/ 进攻向（攻+速满），供引擎预览出伤害区间。
 * 3. **先验源**：环境（`assistantStarterPriors`，赛季使用率/首发率/热门阵容）+ 本地历史
 *    （`starterHistory`，同阵/相似阵首发与首回合动作）+ 协议名单顺序兜底。
 * 4. 调纯内核生成分区文案；失败/缺数据时如实降级。
 *
 * 口径纪律：敌方性格/个体/技能全部是**先验假设**（使用率聚合），不是本局实测；伤害
 * 由引擎按假设配置计算，文案必须随附来源（L1-019）。我方配置来源同样留痕。
 *
 * ✅ 符合 L1-003（装配与渲染分离）、L1-013（IO 收口）、L1-018（伤害引擎）、L1-019
 */
import {
  loadPetCatalog,
  type PetFamily,
  type PetFormEntry,
} from '@web/data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '@web/data/skillCatalog';
import {
  getFormTrainingRef,
  loadTrainingReferenceCached,
  usageSkillFaces,
  type TrainingReferenceData,
} from '@web/data/trainingReference';
import { loadTeams, NATURES, type SlotIvs, type Team } from '@web/data/teamStore';
import { loadBattleRecords } from '@web/data/battleRecordStore';
import { loadTypeChart } from '@web/data/typeChartCatalog';
import {
  balancedIvs,
  calculatePetStats,
  parseNatureModifier,
  type Stats,
} from '@web/wasm/damageCore';
import { battlePreviewDamageBetween } from '@web/wasm/battleCore';
import { toWasmPetForm } from '@web/core/teamToWasm';
import {
  analyzeStarterLineup,
  type StarterAnalysisSection,
  type StarterEnvironment,
} from '@web/core/starterAnalysis';
import { extractStarterHistory } from '@web/core/starterHistory';
import type { StarterCombatant, StarterSkillInfo } from '@web/core/starterMatchup';
import { getImportedMyPets } from './assistantTeamImport';
import { buildCatalogNameIndex, catalogNameKey } from './catalogNameIndex';
import { ensureStarterPriors } from './assistantStarterPriors';
import { diagLog } from './assistantCapture';

export interface StarterLineupAnalysisRequest {
  myNames: Array<string | null>;
  myForms: Array<string | null>;
  enemyNames: Array<string | null>;
  enemyForms: Array<string | null>;
  enemyHidden?: boolean;
  /** 浮窗确认时选中的队伍 id（新增载荷；缺失 = 走名字匹配）。 */
  myTeamId?: string | null;
}

export interface StarterLineupAnalysis {
  sections: StarterAnalysisSection[];
  text: string;
  recommendedSlot: number | null;
  dataNotes: string[];
}

const ZERO_IVS: Stats = { hp: 0, attack: 0, magicAttack: 0, defense: 0, magicDefense: 0, speed: 0 };
const TALENT_IV_KEY: Record<string, keyof SlotIvs> = {
  生命: 'hp',
  物攻: 'attack',
  魔攻: 'magicAttack',
  物防: 'defense',
  魔防: 'magicDefense',
  速度: 'speed',
};

function resolveForm(
  byName: Map<string, { family: PetFamily; form: PetFormEntry }>,
  catalog: PetFamily[],
  name: string | null | undefined,
  formName: string | null | undefined,
): { family: PetFamily; form: PetFormEntry } | null {
  const nm = (name ?? '').trim();
  if (!nm) return null;
  const fn = (formName ?? '').trim();
  if (fn) {
    const exact = byName.get(catalogNameKey(`${nm}（${fn}）`));
    if (exact) return exact;
    for (const family of catalog) {
      if (family.name !== nm) continue;
      const form = family.forms.find((f) => (f.formName ?? '').trim() === fn);
      if (form) return { family, form };
    }
  }
  return byName.get(catalogNameKey(nm)) ?? null;
}

function natureStorageOf(baseName: string | null | undefined): string | null {
  const base = (baseName ?? '').trim();
  if (!base) return null;
  return NATURES.find((n) => n.startsWith(`${base} `)) ?? null;
}

function priorNature(trainingRef: TrainingReferenceData | null, form: PetFormEntry): string | null {
  const ref = getFormTrainingRef(trainingRef, {
    gameBaseConfId: form.gameBaseConfId,
    formUid: form.formUid,
    petName: form.petName,
  });
  return natureStorageOf(ref?.scenes?.pvp?.natures?.[0]?.name);
}

function priorIvs(trainingRef: TrainingReferenceData | null, form: PetFormEntry): SlotIvs | undefined {
  const ref = getFormTrainingRef(trainingRef, {
    gameBaseConfId: form.gameBaseConfId,
    formUid: form.formUid,
    petName: form.petName,
  });
  const talents = ref?.scenes?.pvp?.talents;
  if (!talents || talents.length === 0) return undefined;
  const picked = [...talents].sort((a, b) => b.count - a.count).slice(0, 3);
  const ivs: SlotIvs = {};
  let n = 0;
  for (const t of picked) {
    const key = TALENT_IV_KEY[t.name];
    if (!key) continue;
    ivs[key] = 60;
    n += 1;
  }
  return n > 0 ? ivs : undefined;
}

function usageSkillInfo(
  trainingRef: TrainingReferenceData | null,
  form: PetFormEntry,
  skillMap: Map<number, SkillEntry>,
): { ids: number[]; shareByName: Map<string, number> } | null {
  const faces = usageSkillFaces(form, trainingRef, skillMap, 4);
  if (!faces) return null;
  const skillByName = new Map([...skillMap.values()].map((s) => [s.name, s] as const));
  const ids: number[] = [];
  const shareByName = new Map<string, number>();
  const ref = getFormTrainingRef(trainingRef, {
    gameBaseConfId: form.gameBaseConfId,
    formUid: form.formUid,
    petName: form.petName,
  });
  const sample = ref?.scenes?.pvp?.sample ?? 10000;
  for (const face of faces.carried) {
    const skill = skillByName.get(face.name);
    if (skill) ids.push(skill.id);
    if (sample > 0) shareByName.set(face.name, Math.max(0, Math.min(1, face.count / sample)));
  }
  return ids.length > 0 ? { ids, shareByName } : null;
}

/** 图鉴兜底：最多 4 个（高威力攻击优先 + 防御/状态各 1），不冒充使用率。 */
function learnsetSkillIds(form: PetFormEntry, skillMap: Map<number, SkillEntry>): number[] {
  const skills = form.skills
    .map((link) => skillMap.get(link.skillId))
    .filter((s): s is SkillEntry => Boolean(s));
  const attacks = skills
    .filter((s) => (s.category === 'physical' || s.category === 'magical') && (s.power ?? 0) > 0)
    .sort((a, b) => (b.power ?? 0) - (a.power ?? 0));
  const defense = skills.find((s) => s.category === 'defense');
  const status = skills.find((s) => s.category === 'status');
  const picked = [...attacks.slice(0, 2), defense, status].filter(
    (s): s is SkillEntry => Boolean(s),
  );
  const ids: number[] = [];
  for (const s of picked) if (!ids.includes(s.id)) ids.push(s.id);
  if (ids.length < 4) {
    for (const s of attacks) {
      if (ids.length >= 4) break;
      if (!ids.includes(s.id)) ids.push(s.id);
    }
  }
  return ids.slice(0, 4);
}

function snapSkills(snap: Record<string, unknown>): StarterSkillInfo[] {
  const raw = Array.isArray(snap.skills) ? snap.skills : [];
  return raw.flatMap((s): StarterSkillInfo[] => {
    if (!s || typeof s !== 'object') return [];
    const r = s as Record<string, unknown>;
    const name = typeof r.name === 'string' ? r.name : '';
    if (!name) return [];
    return [{
      name,
      type: typeof r.type === 'string' ? r.type : '',
      category: typeof r.category === 'string' ? r.category : 'status',
      power: typeof r.power === 'number' ? r.power : 0,
      energyCost: typeof r.energy_cost === 'number' ? r.energy_cost : 0,
      counterType: typeof r.counter_type === 'string' ? r.counter_type : undefined,
    }];
  });
}

function num(snap: Record<string, unknown>, key: string, fallback: number): number {
  const v = snap[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** 快照是否含用户配置技能（空/只有撞击兜底 = 旧配置，不足以对位）。 */
function hasConfiguredSkills(snap: Record<string, unknown>): boolean {
  return snapSkills(snap).some((s) => s.name !== '撞击');
}

function validSkillIds(ids: number[], skillMap: Map<number, SkillEntry>): number[] {
  return ids.filter((id) => skillMap.has(id));
}

function combatantFromSnap(
  slot: number,
  form: PetFormEntry,
  snap: Record<string, unknown>,
  configSource: StarterCombatant['configSource'],
  extra?: Partial<StarterCombatant>,
): StarterCombatant {
  const types = Array.isArray(snap.types)
    ? (snap.types as unknown[]).filter((t): t is string => typeof t === 'string')
    : [form.primaryType, form.secondaryType].filter((t): t is string => Boolean(t));
  return {
    slot,
    name: form.petName || form.formName || `槽${slot + 1}`,
    formName: form.formName ?? '',
    types,
    hp: num(snap, 'hp', form.baseStats.hp),
    attack: num(snap, 'attack', form.baseStats.attack),
    magicAttack: num(snap, 'magic_attack', form.baseStats.magicAttack),
    defense: num(snap, 'defense', form.baseStats.defense),
    magicDefense: num(snap, 'magic_defense', form.baseStats.magicDefense),
    speed: num(snap, 'speed', form.baseStats.speed),
    skills: snapSkills(snap),
    snap,
    configSource,
    ...extra,
  };
}

function findTeamForLineup(
  teams: Team[],
  myNames: Array<string | null>,
  teamId: string | null | undefined,
): Team | null {
  if (teamId) {
    const hit = teams.find((t) => t.id === teamId);
    if (hit) return hit;
  }
  const current = myNames.map((n) => catalogNameKey(n ?? '')).filter(Boolean);
  if (current.length < 5) return null;
  let best: { team: Team; overlap: number } | null = null;
  for (const team of teams) {
    const names = team.slots
      .slice(0, 6)
      .map((slot) => (slot.pet ? catalogNameKey(slot.pet.name) : ''))
      .filter(Boolean);
    if (names.length < 5) continue;
    const overlap = current.filter((n) => names.includes(n)).length;
    if (overlap < 5) continue;
    if (
      !best ||
      overlap > best.overlap ||
      (overlap === best.overlap && team.updatedAt > best.team.updatedAt)
    ) {
      best = { team, overlap };
    }
  }
  return best?.team ?? null;
}

function teamSlotByName(team: Team, name: string | null | undefined): Team['slots'][number] | null {
  const key = catalogNameKey(name ?? '');
  if (!key) return null;
  return (
    team.slots.find(
      (slot) => slot.pet && catalogNameKey(slot.pet.name) === key && slot.slotType !== 'random',
    ) ?? null
  );
}

function importedPetByName(
  imported: Array<Record<string, unknown> | null> | null,
  name: string | null | undefined,
  form: PetFormEntry,
): Record<string, unknown> | null {
  if (!imported) return null;
  const key = catalogNameKey(name ?? '');
  if (!key) return null;
  const candidates = imported.filter(
    (p): p is Record<string, unknown> => Boolean(p) && catalogNameKey(String(p?.name ?? '')) === key,
  );
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];
  const formTypes = [form.primaryType, form.secondaryType].filter(Boolean);
  return (
    candidates.find((p) => {
      const types = Array.isArray(p.types)
        ? (p.types as unknown[]).filter((t): t is string => typeof t === 'string')
        : [];
      return types.some((t) => formTypes.includes(t));
    }) ?? candidates[0]
  );
}

/** 我方 6 槽 → 参战快照（配置来源：带入队 > 阵容库 > 图鉴/使用率）。 */
function buildMyCombatants(
  myNames: Array<string | null>,
  myForms: Array<string | null>,
  team: Team | null,
  catalog: PetFamily[],
  byName: Map<string, { family: PetFamily; form: PetFormEntry }>,
  skillMap: Map<number, SkillEntry>,
  trainingRef: TrainingReferenceData | null,
): { pets: StarterCombatant[]; unresolved: string[]; source: string } {
  const imported = getImportedMyPets();
  const pets: StarterCombatant[] = [];
  const unresolved: string[] = [];
  let configured = 0;
  let importedCount = 0;

  myNames.slice(0, 6).forEach((name, slot) => {
    const hit = resolveForm(byName, catalog, name, myForms[slot]);
    if (!hit) {
      if ((name ?? '').trim()) unresolved.push((name ?? '').trim());
      return;
    }
    const { family, form } = hit;

    const imp = importedPetByName(imported, name, form);
    if (imp && hasConfiguredSkills(imp)) {
      pets.push(combatantFromSnap(slot, form, imp, 'configured'));
      configured += 1;
      importedCount += 1;
      return;
    }
    if (imp && !hasConfiguredSkills(imp)) {
      diagLog('starter-analysis', `我方槽${slot + 1} 带入快照无攻击技（旧配置/撞击兜底）→ 走阵容库/图鉴兜底`);
    }

    const teamSlot = team ? teamSlotByName(team, name) : null;
    if (teamSlot?.pet) {
      try {
        const configuredIds = teamSlot.pet.skills;
        const ids =
          configuredIds.length > 0 && validSkillIds(configuredIds, skillMap).length > 0
            ? validSkillIds(configuredIds, skillMap)
            : (usageSkillInfo(trainingRef, form, skillMap)?.ids ?? learnsetSkillIds(form, skillMap));
        const snap = toWasmPetForm(
          form,
          teamSlot.pet.nature,
          skillMap,
          teamSlot.pet.ivs,
          teamSlot.pet.bloodline,
          ids,
          teamSlot.pet.ballType,
          family.forms,
        ) as unknown as Record<string, unknown>;
        pets.push(combatantFromSnap(slot, form, snap, 'configured'));
        configured += 1;
        return;
      } catch (e) {
        diagLog('starter-analysis', `我方槽${slot + 1} 队伍配置转换失败：${String(e)}`);
      }
    }

    // 图鉴兜底：技能/性格按使用率先验，仅用于方向判断
    try {
      const usage = usageSkillInfo(trainingRef, form, skillMap);
      const ids = usage?.ids ?? learnsetSkillIds(form, skillMap);
      const snap = toWasmPetForm(
        form,
        priorNature(trainingRef, form),
        skillMap,
        priorIvs(trainingRef, form),
        undefined,
        ids,
        undefined,
        family.forms,
      ) as unknown as Record<string, unknown>;
      pets.push(combatantFromSnap(slot, form, snap, 'catalog'));
    } catch (e) {
      diagLog('starter-analysis', `我方槽${slot + 1} 图鉴快照失败：${String(e)}`);
      unresolved.push(`${name}（快照失败）`);
    }
  });

  const source =
    configured > 0
      ? team
        ? `阵容库「${team.name}」${importedCount > 0 ? ` / 自动带入 ${importedCount} 只` : ''}`
        : importedCount > 0
          ? `自动带入队（${importedCount} 只）`
          : '已配置（来源未命名）'
      : '图鉴/使用率兜底（未带入）';
  return { pets, unresolved, source };
}

/** 敌方 6 槽 → 先验参战快照（主/防御向/进攻向 + 速度区间 + 携带率）。 */
function buildEnemyCombatants(
  enemyNames: Array<string | null>,
  enemyForms: Array<string | null>,
  catalog: PetFamily[],
  byName: Map<string, { family: PetFamily; form: PetFormEntry }>,
  skillMap: Map<number, SkillEntry>,
  trainingRef: TrainingReferenceData | null,
): { pets: StarterCombatant[]; unresolved: string[] } {
  const pets: StarterCombatant[] = [];
  const unresolved: string[] = [];

  enemyNames.slice(0, 6).forEach((name, slot) => {
    const hit = resolveForm(byName, catalog, name, enemyForms[slot]);
    if (!hit) {
      if ((name ?? '').trim()) unresolved.push((name ?? '').trim());
      return;
    }
    const { family, form } = hit;
    try {
      const usage = usageSkillInfo(trainingRef, form, skillMap);
      const ids = usage?.ids ?? learnsetSkillIds(form, skillMap);
      const natureName = priorNature(trainingRef, form);
      const ivs = priorIvs(trainingRef, form);
      const snap = toWasmPetForm(
        form,
        natureName,
        skillMap,
        ivs,
        undefined,
        ids,
        undefined,
        family.forms,
      ) as unknown as Record<string, unknown>;

      const bulkSnap = toWasmPetForm(
        form,
        null,
        skillMap,
        { hp: 60, defense: 60, magicDefense: 60 },
        undefined,
        ids,
        undefined,
        family.forms,
      ) as unknown as Record<string, unknown>;

      // 进攻向：按最高威力技能的类别选 +攻/+魔攻，攻/魔攻/速满个体（风险上限）
      const skills = snapSkills(snap);
      const topAttack = skills
        .filter((s) => (s.category === 'physical' || s.category === 'magical') && s.power > 0)
        .sort((a, b) => b.power - a.power)[0];
      const offenseNature =
        topAttack?.category === 'magical' ? '聪明 魔攻+ 物攻-' : '固执 物攻+ 魔攻-';
      const offenseSnap = toWasmPetForm(
        form,
        offenseNature,
        skillMap,
        { attack: 60, magicAttack: 60, speed: 60 },
        undefined,
        ids,
        undefined,
        family.forms,
      ) as unknown as Record<string, unknown>;

      const maxSpeed = calculatePetStats(
        form.baseStats,
        balancedIvs(),
        parseNatureModifier('胆小 速度+ 物攻-'),
      ).speed;
      const minSpeed = calculatePetStats(
        form.baseStats,
        ZERO_IVS,
        parseNatureModifier('踏实 生命+ 速度-'),
      ).speed;

      const base = combatantFromSnap(slot, form, snap, usage ? 'usage' : 'catalog', {
        natureName,
        speedMin: minSpeed,
        speedMax: maxSpeed,
        bulkSnap,
        offenseSnap,
      });
      const skillsWithPriors = base.skills.map((s) => ({
        ...s,
        priorShare: usage?.shareByName.get(s.name),
      }));
      pets.push({ ...base, skills: skillsWithPriors });
    } catch (e) {
      diagLog('starter-analysis', `敌方槽${slot + 1} 先验快照失败：${String(e)}`);
      unresolved.push(`${name}（快照失败）`);
    }
  });

  return { pets, unresolved };
}

function buildEnvironment(
  snapshot: Awaited<ReturnType<typeof ensureStarterPriors>>['snapshot'],
): StarterEnvironment | null {
  if (!snapshot) return null;
  const petLeadRates: StarterEnvironment['petLeadRates'] = {};
  for (const p of snapshot.pets) {
    const key = catalogNameKey(p.petName);
    if (!key) continue;
    const cur = petLeadRates[key] ?? { lead: 0, usage: 0, winRate: 0 };
    cur.lead += p.leadCount;
    cur.usage += p.usageCount;
    cur.winRate = Math.max(cur.winRate ?? 0, p.winRate);
    petLeadRates[key] = cur;
  }
  return {
    petLeadRates,
    popularTeams: snapshot.teams.map((t) => ({
      petNames: t.petNames,
      usage: t.usageCount,
      winRate: t.winRate,
    })),
  };
}

/**
 * 首发分析主入口（主窗调用；不抛异常——失败由调用方走速度线兜底）。
 */
export async function buildStarterLineupAnalysis(
  req: StarterLineupAnalysisRequest,
): Promise<StarterLineupAnalysis> {
  const [catalog, skillList, trainingRef, chart, priors] = await Promise.all([
    loadPetCatalog(),
    loadSkillCatalog(),
    loadTrainingReferenceCached(),
    loadTypeChart(),
    ensureStarterPriors(1400),
  ]);

  const byName = buildCatalogNameIndex(catalog);
  const skillMap = new Map(skillList.map((s) => [s.id, s] as const));
  const teams = loadTeams();
  const team = findTeamForLineup(teams, req.myNames, req.myTeamId);
  const my = buildMyCombatants(
    req.myNames,
    req.myForms,
    team,
    catalog,
    byName,
    skillMap,
    trainingRef,
  );
  const enemyHidden = req.enemyHidden === true;
  const enemy = enemyHidden
    ? { pets: [], unresolved: [] }
    : buildEnemyCombatants(req.enemyNames, req.enemyForms, catalog, byName, skillMap, trainingRef);

  const history = enemyHidden
    ? {
        matchedGames: 0,
        exactGames: 0,
        nearGames: 0,
        leadStats: [],
        actionStatsByLead: {},
        globalLeadStats: [],
        globalGames: 0,
      }
    : extractStarterHistory(loadBattleRecords(), req.enemyNames, catalogNameKey);
  const environment = buildEnvironment(priors.snapshot);

  // 引擎预览（免会话 1v1；wasm 未就绪/抛错 → 一次性降级为 null，禁每对重复抛）
  let engineOk = true;
  const previewDamage = (attacker: Record<string, unknown>, defender: Record<string, unknown>) => {
    if (!engineOk) return null;
    try {
      return battlePreviewDamageBetween({ my: { pets: [attacker] }, enemy: { pets: [defender] } });
    } catch {
      engineOk = false;
      return null;
    }
  };

  const extraNotes: string[] = [`我方配置来源：${my.source}`];
  if (my.unresolved.length > 0) extraNotes.push(`我方未解析形态：${my.unresolved.join('、')}`);
  if (enemy.unresolved.length > 0) extraNotes.push(`敌方未解析形态：${enemy.unresolved.join('、')}`);
  if (!engineOk) extraNotes.push('引擎预览调用失败（wasm 未就绪）：伤害数字缺失');

  const result = analyzeStarterLineup({
    myPets: my.pets,
    enemyPets: enemy.pets,
    chart,
    enemyHidden,
    history,
    environment,
    environmentNote: priors.note,
    nameKey: catalogNameKey,
    previewDamage,
    extraNotes,
  });

  diagLog(
    'starter-analysis',
    `首发分析完成：我方 ${my.pets.length}/6（${my.source}）｜敌方 ${enemy.pets.length}/6｜历史 ${history.matchedGames} 场｜` +
      `环境 ${priors.source}｜建议槽 ${result.recommendedSlot ?? '-'}｜候选 ${result.enemyLeadCandidates
        .slice(0, 3)
        .map((c) => `${c.name}:${c.probability != null ? Math.round(c.probability * 100) : '-'}%`)
        .join('/')}`,
  );

  return {
    sections: result.sections,
    text: result.text,
    recommendedSlot: result.recommendedSlot,
    dataNotes: result.dataNotes,
  };
}
