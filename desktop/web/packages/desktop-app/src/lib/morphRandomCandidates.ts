/**
 * 变形技随机候选池 + B 面板技能条装配核心（ADR-377 G27-1 候选池 / ADR-404 G+H 装配）
 * ——**零运行时依赖的纯函数，可单测**。
 *
 * 主窗适配层（`assistantSkillStrip.ts`）把协议 / 图鉴 / 使用率 / 引擎的真实数据整理成这里的输入；
 * 本模块只负责「谁进候选池、按什么排序、DTO 长什么样」，不碰 IO、不含数据源。
 * 类型导入在运行时擦除 ⇒ 本文件不得新增任何相对 / 别名运行时导入（`npm test` 不带解析钩子）。
 *
 * ## 变形技的候选池规则
 *
 * 单一真相源 = 种子库 `skills.description` 逐字：
 *
 * | 变形技 | 官方描述 | 候选池 |
 * |---|---|---|
 * | 借用 | 每回合随机变成**己方队伍中其他精灵**的技能 | 己方**其他**精灵的技能面 |
 * | 取念 | 每回合随机变成**敌方任意精灵**的技能，且该技能能耗 -2 | 对面队伍全部技能面 |
 * | 复写 | 每回合随机变成**自己未携带**的技能，且该技能能耗 -2 | 本宠学习面 − 已携带 |
 *
 * 注意：这是**战斗内变形**语义，与队伍数据的 `random_type`（随机精灵属性）不是同一概念
 * （三页重构 §3.2 明文禁止共用字段 / 文案）。
 *
 * ## 实际效果
 *
 * - **候选来源**（用户 2026-11-25）：归属精灵的携带面**协议确证** ⇒ `protocol`，全部保留
 *   （「我方的随机技直接从协议里读取，不用截断」）；携带面**未揭示** ⇒ 取该物种学习面，`usage`，
 *   按使用率截断前 6。截断判据挂在**来源**上而不是「哪一侧」——敌方取念的候选池是我方队伍的技能
 *   （协议确证），同样不截断。
 * - **随机技格**（[`buildRandomSkillDto`]）：出击精灵的已知 / 推断面里有变形技才有，否则 `null`（不占格）；
 *   变形技本体不呈现，呈现候选里威胁最高的一技；排序 = 对**受击方当前选中精灵**的预估伤害
 *   （有应对形态按应对成功伤害——威胁按保守算）。
 * - **愿力威胁格**（[`buildWishThreatDto`]）：双方精灵位已知即返回 DTO（用户口径：任何敌方出战精灵
 *   恒占一格）；数值 = 全属性里威胁最高的那个（不读取敌方隐藏血脉），并带回属性供界面标注；
 *   引擎拒算时如实带原因，不编数字。
 *
 * 纪律：只做筛选 / 截断 / 排序，不造数据（L1-019）；「威胁」只认攻击技（变化 / 防御技没有伤害可言）；
 * 预估缺席的候选排最后（仍列出、如实标未演算），不丢弃。
 * 历史注记：原先的「只出候选名」函数 `morphRandomCandidateNames`（含 18 属性收窄）随 ADR-404 G+H
 * 退役——它只服务于 3×3 末行的两个交互格（「随机范围 / 本回合」，用户 2026-11-25 拍板删除）。
 *
 * ✅ 符合 L1-003（判定下沉、UI 只渲染）/ L1-016（单一实现）/ L1-018（池语义取自技能描述，
 * 不在 UI 复制规则）/ L1-019（未知不猜）/ L2-004（可脱离平台单测）。
 */

import type { SkillsAgainstResult, WishThreatResult } from '@web/wasm/battleCore';

export type StripSide = 'my' | 'enemy';

/** 变形技 → 候选池语义域（键 = 技能正名，与 `morphSkillSlots.MORPH_SKILL_IDS` 同三名）。 */
export type MorphPoolKind = 'allyTeam' | 'opponentTeam' | 'ownLearnset';

export interface MorphRandomRule {
  /** 技能描述原文关键句（呈现提示 / 取证用；不参与判定）。 */
  readonly ruleText: string;
  readonly pool: MorphPoolKind;
}

export const MORPH_RANDOM_RULES: Readonly<Record<string, MorphRandomRule>> = {
  借用: { pool: 'allyTeam', ruleText: '每回合随机变成己方队伍中其他精灵的技能' },
  取念: { pool: 'opponentTeam', ruleText: '每回合随机变成敌方任意精灵的技能' },
  复写: { pool: 'ownLearnset', ruleText: '每回合随机变成自己未携带的技能' },
};

/** 候选来源：`protocol` = 协议确证的携带面；`usage` = 未揭示，按物种使用率 / 学习面推的。 */
export type RandomCandidateOrigin = 'protocol' | 'usage';

export interface RandomCandidateSource {
  /** 技能显示名（正名）。 */
  name: string;
  /** 归属精灵名（界面显示「来自 X」）。 */
  owner: string;
  origin: RandomCandidateOrigin;
  /** 物种 PVP 使用次数（`origin = usage` 时必带；`protocol` 时为 null）。 */
  usage: number | null;
  /** 技能库威力（变化技为 0）。 */
  power: number;
  type: string;
  category: string;
}

/** 未揭示来源的默认截断条数（用户 2026-11-25 选「前 6」）。 */
export const UNREVEALED_CANDIDATE_LIMIT = 6;

export interface RandomCandidatesInput {
  /** 变形技正名（借用 / 复写 / 取念）；其它值 ⇒ 无候选（不猜）。 */
  morphName: string;
  /** 借用池：己方**其他**精灵的技能。 */
  allyTeam: readonly RandomCandidateSource[];
  /** 取念池：对面队伍全部精灵的技能。 */
  opponentTeam: readonly RandomCandidateSource[];
  /** 复写池：本宠学习面 − 已携带。 */
  ownLearnset: readonly RandomCandidateSource[];
  /** 排除集（已携带 / 已观测 / 变形技本体）。 */
  excluded: readonly string[];
  /** 未揭示来源的截断条数（缺省 6）。 */
  unrevealedLimit?: number;
}

const isThreateningSkill = (c: RandomCandidateSource): boolean =>
  (c.category === 'physical' || c.category === 'magical') && c.power > 0;

/**
 * 某变形技的候选列表（未排序——排序需要预估伤害，见 [`rankRandomCandidates`]）。
 *
 * 实际效果（逐条）：
 * 1. `morphName` 不在规则表 ⇒ `[]`；
 * 2. 按规则选池（借用 = 己方其他精灵 / 取念 = 对面队伍 / 复写 = 本宠学习面）；
 * 3. 只留攻击技（物理 / 魔法且威力 > 0）、去空名、排除 `excluded`；
 * 4. 同名去重，**来源硬的优先**（protocol > usage）；
 * 5. `usage` 来源按使用次数降序（并列按威力降序、再按名）截断到 `unrevealedLimit`；
 *    `protocol` 来源全部保留；
 * 6. 输出顺序：protocol 候选（保持源序）在前，usage 候选（按使用率）在后。
 */
export function collectRandomCandidates(input: RandomCandidatesInput): RandomCandidateSource[] {
  const rule = MORPH_RANDOM_RULES[input.morphName];
  if (!rule) return [];
  const pool =
    rule.pool === 'allyTeam'
      ? input.allyTeam
      : rule.pool === 'opponentTeam'
        ? input.opponentTeam
        : input.ownLearnset;
  const excluded = new Set(input.excluded.filter((n) => !!n));
  const limit = Math.max(1, input.unrevealedLimit ?? UNREVEALED_CANDIDATE_LIMIT);

  // 同名去重：protocol 胜出；同为 protocol / usage 时保留先出现的。
  const byName = new Map<string, RandomCandidateSource>();
  for (const raw of pool) {
    const name = (raw?.name ?? '').trim();
    if (!name || excluded.has(name) || !isThreateningSkill(raw)) continue;
    const prev = byName.get(name);
    if (!prev || (prev.origin === 'usage' && raw.origin === 'protocol')) {
      byName.set(name, { ...raw, name });
    }
  }
  const confirmed = [...byName.values()].filter((c) => c.origin === 'protocol');
  const inferred = [...byName.values()]
    .filter((c) => c.origin === 'usage')
    .sort(
      (a, b) =>
        (b.usage ?? 0) - (a.usage ?? 0) || b.power - a.power || a.name.localeCompare(b.name),
    )
    .slice(0, limit);
  return [...confirmed, ...inferred];
}

/** 单条候选的预估（引擎 `battle_preview_skills_against` 的行）。 */
export interface CandidateThreat {
  damage: number;
  hp_percent: number;
  counter_damage: number;
  counter_hp_percent: number;
  counter_capable: boolean;
}

export interface RankedRandomCandidate extends RandomCandidateSource {
  threat: CandidateThreat | null;
  /** 排序后的名次（1 起；预估缺席的候选排在最后，名次照给）。 */
  rank: number;
}

/** 威胁排序键：有应对形态按应对成功伤害（保守口径），否则按普通伤害；无预估 ⇒ -1（垫底）。 */
export function threatKeyOf(
  c: RandomCandidateSource,
  threatOf: (name: string) => CandidateThreat | null,
): number {
  const threat = threatOf(c.name);
  if (!threat) return -1;
  return threat.counter_capable ? threat.counter_damage : threat.damage;
}

/**
 * 候选按「对当前选中的精灵的预估伤害」降序。
 *
 * 实际效果：威胁键大的在前；键相同（含都无预估）时按来源硬 → 使用率 → 威力 → 名字稳定排序，
 * 保证同输入同输出。**不丢弃**任何候选——预估缺席的如实排在后面。
 */
export function rankRandomCandidates(
  candidates: readonly RandomCandidateSource[],
  threatOf: (name: string) => CandidateThreat | null,
): RankedRandomCandidate[] {
  const keyed = candidates.map((candidate) => ({
    candidate,
    key: threatKeyOf(candidate, threatOf),
    threat: threatOf(candidate.name),
  }));
  keyed.sort(
    (a, b) =>
      b.key - a.key ||
      Number(b.candidate.origin === 'protocol') - Number(a.candidate.origin === 'protocol') ||
      (b.candidate.usage ?? 0) - (a.candidate.usage ?? 0) ||
      b.candidate.power - a.candidate.power ||
      a.candidate.name.localeCompare(b.candidate.name),
  );
  return keyed.map((entry, index) => ({
    ...entry.candidate,
    threat: entry.threat,
    rank: index + 1,
  }));
}

// ── 技能条装配（随机技格 / 愿力威胁格，ADR-404 G+H）─────────────────────────────

/** 变形技的携带证据等级（界面据此标「已携带 / 已观测 / 推断携带」）。 */
export type MorphEvidence = 'confirmed' | 'observed' | 'inferred';

/** 一只精灵在技能条装配里的事实输入（全部可选：缺什么就少什么候选，不猜）。 */
export interface StripPetInput {
  /** 引擎里的精灵名。 */
  name: string;
  /** 协议确证的携带技能名（<2 条按「未揭示」处理，与协议只给 ≥2 技才算面同口径）。 */
  confirmedSkills?: readonly string[];
  /** 对局中观测到的施放技能名。 */
  observedSkills?: readonly string[];
  /** 推断面里的技能名（使用率先验 / 引擎预填）——**只用于识别变形技**，不进排除集。 */
  inferredSkills?: readonly string[];
  /** 该物种学习面的攻击技（图鉴 / 使用率索引未就绪 ⇒ 缺省）。 */
  learnset?: readonly StripLearnsetItem[];
}

export interface StripLearnsetItem {
  name: string;
  power: number;
  type: string;
  category: string;
  /** 物种 PVP 使用次数（无使用数据 = 0）。 */
  usage: number;
}

export interface StripSideInput {
  side: StripSide;
  /** 出击 / 受击精灵的引擎下标（<0 = 未知）。 */
  activeIdx: number;
  /** 与引擎下标对齐的精灵列表。 */
  pets: readonly StripPetInput[];
}

export interface StripSkillMeta {
  power: number;
  type: string;
  category: string;
}

/** 注入的依赖（主窗适配层提供；单测给假实现）。 */
export interface StripDeps {
  /** 技能名 → 展示用元数据（图鉴）；未命中 ⇒ undefined（无法判定攻防）。 */
  metaOf: (name: string) => StripSkillMeta | undefined;
  /** 技能名 → 引擎技能规格（SnapSkill 形状）；未命中 ⇒ undefined。 */
  snapSkillOf: (name: string) => object | undefined;
  previewSkills: (
    side: StripSide,
    attackerPetIdx: number,
    defenderPetIdx: number,
    skills: object[],
  ) => SkillsAgainstResult;
  previewWishThreat: (
    side: StripSide,
    attackerPetIdx: number,
    defenderPetIdx: number,
  ) => WishThreatResult;
}

export type RandomCandidateDto = RankedRandomCandidate;

export interface RandomSkillDto {
  /** 变形技正名（借用 / 复写 / 取念）。 */
  morphName: string;
  /** 变形技是怎么知道的（协议携带 / 对局观测 / 推断面）。 */
  morphEvidence: MorphEvidence;
  /** 已按对受击方选中精灵的预估伤害降序。 */
  candidates: RandomCandidateDto[];
  /** 预估所针对的受击精灵名（空 = 受击位未知）。 */
  targetName: string;
  /**
   * `ok` = 全部候选已演算；`partial` = 部分候选缺图鉴条目 / 没拿到预估值；
   * `unavailable` = 引擎不可算 / 受击位未知；`no_candidates` = 池为空。
   */
  previewState: 'ok' | 'partial' | 'unavailable' | 'no_candidates';
  /** 因缺图鉴条目而无法判定攻防 / 无法演算、被丢弃的技能数（>0 如实标注，不静默）。 */
  unresolved: number;
  /** 引擎 / 包装层给的原因码（`unavailable` 时有）。 */
  reason?: string;
}

export interface WishThreatDto {
  /** `ok` = 已算出；`not_granted` = 引擎判定该精灵不授予愿力冲击；`unavailable` = 引擎 / wasm 不可用。 */
  state: 'ok' | 'not_granted' | 'unavailable';
  /** 取得最高威胁的属性（引擎键，如 `fighting`）；界面标注「威胁最高·X系」。 */
  element?: string;
  damage?: number;
  hp_percent?: number;
  counter_damage?: number;
  counter_hp_percent?: number;
  /** 预估所针对的受击精灵名。 */
  targetName: string;
  reason?: string;
}

const isAttackMeta = (meta: StripSkillMeta | undefined): meta is StripSkillMeta =>
  !!meta && (meta.category === 'physical' || meta.category === 'magical') && meta.power > 0;

/** 携带面是否协议确证（协议只给 ≥2 技才算面，见 `protocolCarriedSkillsByPetBySide`）。 */
export const faceConfirmed = (pet: StripPetInput): boolean => (pet.confirmedSkills?.length ?? 0) >= 2;

function sourcesOfPetFace(
  pet: StripPetInput,
  deps: StripDeps,
  unresolved: { count: number },
): RandomCandidateSource[] {
  const out: RandomCandidateSource[] = [];
  for (const name of pet.confirmedSkills ?? []) {
    const meta = deps.metaOf(name);
    // 协议面里有、图鉴里没有的技能：既判不了攻防，也没有引擎规格 ⇒ 丢弃并计数（不静默）。
    if (!meta) {
      unresolved.count += 1;
      continue;
    }
    if (!isAttackMeta(meta)) continue;
    out.push({
      name,
      owner: pet.name,
      origin: 'protocol',
      usage: null,
      power: meta.power,
      type: meta.type,
      category: meta.category,
    });
  }
  return out;
}

function sourcesOfLearnset(pet: StripPetInput): RandomCandidateSource[] {
  return (pet.learnset ?? []).map((item) => ({
    name: item.name,
    owner: pet.name,
    origin: 'usage' as const,
    usage: item.usage,
    power: item.power,
    type: item.type,
    category: item.category,
  }));
}

/** 某侧队伍的候选来源：携带面协议确证 ⇒ 面内攻击技全保留；未揭示 ⇒ 该物种学习面（按使用率）。 */
function sourcesOfTeam(
  pets: readonly StripPetInput[],
  deps: StripDeps,
  unresolved: { count: number },
  excludeIdx: number = -1,
): RandomCandidateSource[] {
  return pets.flatMap((pet, i) =>
    i === excludeIdx
      ? []
      : faceConfirmed(pet)
        ? sourcesOfPetFace(pet, deps, unresolved)
        : sourcesOfLearnset(pet),
  );
}

/**
 * 随机技格的数据。精灵的已知 / 推断面里没有变形技 ⇒ `null`（不占格）。
 *
 * 候选来源口径（用户 2026-11-25）：
 * - 归属精灵的携带面**协议确证** ⇒ `protocol`，全部保留（「我方的随机技直接从协议里读取，不用截断」）；
 * - 携带面**未揭示** ⇒ 取该物种学习面，`usage`，由 `collectRandomCandidates` 按使用率截断前 6；
 * - 复写池 = 本宠学习面 − 已知携带（学习面不是协议事实 ⇒ 一律 `usage`）；
 * - 排除集只放**事实**（协议携带 ∪ 观测施放）；推断面不进排除集（猜测不该抹掉候选）。
 */
export function buildRandomSkillDto(
  attacker: StripSideInput,
  opponent: StripSideInput,
  deps: StripDeps,
): RandomSkillDto | null {
  const actor = attacker.pets[attacker.activeIdx];
  if (attacker.activeIdx < 0 || !actor) return null;
  const confirmed = [...new Set(actor.confirmedSkills ?? [])];
  const observed = [...new Set(actor.observedSkills ?? [])].filter((n) => !confirmed.includes(n));
  const inferred = [...new Set(actor.inferredSkills ?? [])].filter(
    (n) => !confirmed.includes(n) && !observed.includes(n),
  );
  const morphName = confirmed.find((n) => n in MORPH_RANDOM_RULES)
    ?? observed.find((n) => n in MORPH_RANDOM_RULES)
    ?? inferred.find((n) => n in MORPH_RANDOM_RULES);
  if (!morphName) return null;
  const morphEvidence: MorphEvidence = confirmed.includes(morphName)
    ? 'confirmed'
    : observed.includes(morphName)
      ? 'observed'
      : 'inferred';

  const faceUnresolved = { count: 0 };
  const candidates = collectRandomCandidates({
    morphName,
    allyTeam: sourcesOfTeam(attacker.pets, deps, faceUnresolved, attacker.activeIdx),
    opponentTeam: sourcesOfTeam(opponent.pets, deps, faceUnresolved),
    // 复写 =「变成自己未携带的技能」⇒ 池恒为**学习面**（攻击技），已携带由排除集扣掉。
    // 学习面不是协议事实，一律按使用率来源（排序 + 截断前 6），不因携带面确证而改标。
    ownLearnset: sourcesOfLearnset(actor),
    excluded: [...confirmed, ...observed],
  });
  const targetName = opponent.pets[opponent.activeIdx]?.name ?? '';
  if (candidates.length === 0) {
    return {
      morphName,
      morphEvidence,
      candidates: [],
      targetName,
      previewState: 'no_candidates',
      unresolved: faceUnresolved.count,
    };
  }

  // 预估：候选名 → 引擎技能规格（图鉴真源）。缺条目的候选保留但无预估（如实排在后面）。
  let unresolvedCount = faceUnresolved.count;
  const snaps: object[] = [];
  const names: string[] = [];
  for (const candidate of candidates) {
    const snap = deps.snapSkillOf(candidate.name);
    if (!snap) {
      unresolvedCount += 1;
      continue;
    }
    snaps.push(snap);
    names.push(candidate.name);
  }
  let previewState: RandomSkillDto['previewState'] = 'ok';
  let reason: string | undefined;
  const threatByName = new Map<string, CandidateThreat>();
  if (snaps.length === 0) {
    // 一个候选都没有引擎规格：不是「引擎坏了」，是图鉴缺条目——按部分可算如实标注。
    previewState = 'partial';
  } else if (opponent.activeIdx < 0) {
    previewState = 'unavailable';
    reason = 'no_defender';
  } else {
    const result = deps.previewSkills(attacker.side, attacker.activeIdx, opponent.activeIdx, snaps);
    if (!result.ok) {
      previewState = 'unavailable';
      reason = result.reason ?? 'engine_rejected';
    } else {
      result.rows.forEach((row, i) => {
        const name = names[i];
        if (!name) return;
        threatByName.set(name, {
          damage: row.damage,
          hp_percent: row.hp_percent,
          counter_damage: row.counter_damage,
          counter_hp_percent: row.counter_hp_percent,
          counter_capable: row.counter_capable,
        });
      });
    }
  }
  if (previewState === 'ok' && (unresolvedCount > 0 || threatByName.size < candidates.length)) {
    previewState = 'partial';
  }
  // `RankedRandomCandidate` = 候选源字段 + 名次 + 预估，与 DTO 形状一致，直接下发。
  const candidatesRanked = rankRandomCandidates(candidates, (name) => threatByName.get(name) ?? null);
  return {
    morphName,
    morphEvidence,
    candidates: candidatesRanked,
    targetName,
    previewState,
    unresolved: unresolvedCount,
    ...(reason ? { reason } : {}),
  };
}

/** 包装层 / 引擎表示「链路不可用」（而非「该精灵不授予」）的原因码。 */
const LINK_UNAVAILABLE_REASONS = new Set(['wasm_unavailable', 'empty_response', 'no session', 'no session lock']);

/**
 * 愿力冲击「威胁最高」格的数据。用户口径：任何出战精灵恒占一格——所以只要双方精灵位已知就返回
 * DTO；引擎判定不授予（首领血脉 / 不可战）时 `state = not_granted`（界面如实标注，不留空白格）。
 */
export function buildWishThreatDto(
  attacker: StripSideInput,
  opponent: StripSideInput,
  deps: StripDeps,
): WishThreatDto | null {
  if (attacker.activeIdx < 0 || opponent.activeIdx < 0) return null;
  const targetName = opponent.pets[opponent.activeIdx]?.name ?? '';
  const result = deps.previewWishThreat(attacker.side, attacker.activeIdx, opponent.activeIdx);
  if (!result.ok) {
    const reason = result.reason ?? 'engine_rejected';
    return {
      state: LINK_UNAVAILABLE_REASONS.has(reason) ? 'unavailable' : 'not_granted',
      targetName,
      reason,
    };
  }
  return {
    state: 'ok',
    element: result.element,
    damage: result.damage,
    hp_percent: result.hp_percent,
    counter_damage: result.counter_damage,
    counter_hp_percent: result.counter_hp_percent,
    targetName,
  };
}
