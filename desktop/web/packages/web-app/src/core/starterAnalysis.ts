/**
 * 首发面板 · 双方阵容先验分析（纯逻辑编排，L1-003 / L1-019 / L2-004）。
 *
 * 用户 2026-10-19 口径：「最理想的首发分析应该代入双方阵容的先验知识——对面是典型常见
 * 阵容时，敌方大概率首发什么、做什么操作，我们都可以去针对」。
 *
 * 输入（均由调用方从真实数据源装配，本模块零 IO）：
 * - 我方 6 只 = 实际配置（带入队/阵容库）或图鉴兜底；
 * - 敌方 6 只 = 形态 + **PVP 使用率先验**假设（技能/性格/个体）；
 * - 敌方首发先验 = 本地历史（同阵/相似阵的首发分布）+ 环境聚合（`/analytics/pets` 的
 *   `lead_count/usage_count`）+ 协议名单顺序兜底；
 * - 敌方首回合动作先验 = 本地历史首回合动作；无样本时只展示使用率携带先验，并明确标注；
 * - 伤害区间 = 注入的引擎 1v1 预览（Rust 真源），不在 TS 复刻公式。
 *
 * 输出 = 分区文案（阵容识别 / 敌方首发 / 首回合动作 / 我方首发 / 首回合方案 / 风险与依据）。
 * 所有概率/样本均标注来源；无样本不编造（L1-019）。
 *
 * ✅ 符合 L1-003（业务逻辑纯函数）、L1-018（伤害真源注入）、L1-019（先验透明）、L2-004
 */
import { typeColorMap } from '@loyshowdown/shared-ui';
import type { TypeChart } from '../data/typeChartCatalog';
import { multiplierAgainst } from '../data/typeChartCatalog';
import { teamWeaknessCounts } from './teamAnalysis';
import {
  combatantLabel,
  evaluateLead,
  pctText,
  type LeadEvaluation,
  type PreviewFn,
  type SpeedRelation,
  type StarterCombatant,
} from './starterMatchup';
import {
  starterActionDistribution,
  type StarterLineupHistory,
} from './starterHistory';

export interface StarterEnvironment {
  /** key = 精灵名归一键（环境口径为链终名/物种名） */
  petLeadRates: Record<string, { lead: number; usage: number; winRate?: number }>;
  popularTeams: Array<{ petNames: string[]; usage: number; winRate: number }>;
}

export interface StarterAnalysisSection {
  title: string;
  lines: string[];
}

export interface StarterAnalysisInput {
  myPets: StarterCombatant[];
  enemyPets: StarterCombatant[];
  chart: TypeChart;
  enemyHidden?: boolean;
  history: StarterLineupHistory;
  environment?: StarterEnvironment | null;
  /** 环境数据来源说明（网络/缓存/离线；调用方拼装）。 */
  environmentNote?: string;
  nameKey?: (name: string) => string;
  previewDamage?: PreviewFn | null;
  /** 调用方补充的识别缺口/来源说明（追加到「依据与偏差」）。 */
  extraNotes?: string[];
}

export interface StarterLeadCandidate {
  name: string;
  /** 展示用概率（历史占比、跨阵容占比或环境首发率；null = 无样本）。 */
  probability: number | null;
  source: 'history' | 'global' | 'environment' | 'protocol';
  confidence: '较高' | '中' | '低';
}

export interface StarterAnalysisResult {
  sections: StarterAnalysisSection[];
  text: string;
  recommendedSlot: number | null;
  enemyLeadCandidates: StarterLeadCandidate[];
  dataNotes: string[];
}

interface CandidateInternal extends StarterLeadCandidate {
  pet: StarterCombatant;
  key: string;
  historyWeight: number;
  historyGames: number;
  historyShare: number | null;
  globalWeight: number;
  globalGames: number;
  globalShare: number | null;
  envLead: number;
  envUsage: number;
  envRate: number | null;
}

function defaultNameKey(name: string): string {
  return (name ?? '').replace(/[\u200B-\u200D\uFEFF\u00A0\s]/g, '');
}

const isAttack = (category: string): boolean => category === 'physical' || category === 'magical';
const isDefense = (category: string): boolean => category === 'defense';

function typeLabel(type: string): string {
  return (typeColorMap as Record<string, { label?: string }>)[type]?.label ?? type;
}

function pct(share: number | null | undefined): string {
  if (share == null || !Number.isFinite(share)) return '—';
  return `${Math.round(share * 100)}%`;
}

function candidateLine(c: CandidateInternal): string {
  const evidence: string[] = [];
  if (c.historyShare != null && c.historyGames > 0) {
    evidence.push(`你的历史 ${c.historyGames} 场中 ${Math.round(c.historyShare * 100)}%`);
  } else if (c.globalShare != null && c.globalGames > 0) {
    evidence.push(`你的历史(跨阵容) ${c.globalGames} 场中 ${Math.round(c.globalShare * 100)}%`);
  }
  if (c.envLead > 0 && c.envRate != null) {
    evidence.push(`环境首发率 ${pct(c.envRate)}（首发样本 ${c.envLead}）`);
  }
  if (evidence.length === 0) {
    evidence.push(
      c.envLead === 0 && c.envRate === 0
        ? '环境暂无首发计数；按名单顺序假设'
        : '无历史/环境样本，按名单顺序假设',
    );
  }
  return `${combatantLabel(c.pet)}：${evidence.join('｜')}（置信 ${c.confidence}）`;
}

/** 敌方首发候选（同阵历史 > 跨阵容历史 > 环境 > 协议顺序；单来源不混合成假概率）。 */
function buildLeadCandidates(
  enemyPets: StarterCombatant[],
  history: StarterLineupHistory,
  environment: StarterEnvironment | null | undefined,
  nameKey: (name: string) => string,
): CandidateInternal[] {
  const historyTotal = history.leadStats.reduce((sum, s) => sum + s.weight, 0);
  const globalTotal = history.globalLeadStats.reduce((sum, s) => sum + s.weight, 0);
  const envAny = Object.values(environment?.petLeadRates ?? {}).some((e) => e.lead >= 5);
  const primary: CandidateInternal['source'] =
    historyTotal >= 1.5
      ? 'history'
      : globalTotal >= 2
        ? 'global'
        : envAny
          ? 'environment'
          : historyTotal > 0
            ? 'history'
            : globalTotal > 0
              ? 'global'
              : 'protocol';

  const rows: CandidateInternal[] = enemyPets.map((pet) => {
    const key = nameKey(pet.name);
    const hist = history.leadStats.find((s) => nameKey(s.name) === key);
    const glob = history.globalLeadStats.find((s) => nameKey(s.name) === key);
    const env = environment?.petLeadRates[key];
    const envRate = env && env.usage > 0 ? env.lead / env.usage : null;
    const historyShare = hist && historyTotal > 0 ? hist.weight / historyTotal : null;
    const globalShare = glob && globalTotal > 0 ? glob.weight / globalTotal : null;
    const probability =
      primary === 'history'
        ? historyShare
        : primary === 'global'
          ? globalShare
          : primary === 'environment'
            ? envRate
            : null;
    const confidence: CandidateInternal['confidence'] =
      primary === 'history'
        ? hist && hist.weight >= 1.5 && hist.games >= 2
          ? '较高'
          : hist && hist.weight >= 0.7
            ? '中'
            : '低'
        : primary === 'global'
          ? glob && glob.games >= 3
            ? '中'
            : '低'
          : primary === 'environment'
            ? env && env.lead >= 30
              ? '中'
              : '低'
            : '低';
    return {
      name: combatantLabel(pet),
      probability,
      source: primary,
      confidence,
      pet,
      key,
      historyWeight: hist?.weight ?? 0,
      historyGames: hist?.games ?? 0,
      historyShare,
      globalWeight: glob?.weight ?? 0,
      globalGames: glob?.games ?? 0,
      globalShare,
      envLead: env?.lead ?? 0,
      envUsage: env?.usage ?? 0,
      envRate,
    };
  });

  rows.sort((a, b) => {
    if (primary === 'history') {
      if (b.historyWeight !== a.historyWeight) return b.historyWeight - a.historyWeight;
      if (b.globalWeight !== a.globalWeight) return b.globalWeight - a.globalWeight;
      if ((b.envRate ?? 0) !== (a.envRate ?? 0)) return (b.envRate ?? 0) - (a.envRate ?? 0);
    } else if (primary === 'global') {
      if (b.globalWeight !== a.globalWeight) return b.globalWeight - a.globalWeight;
      if (b.historyWeight !== a.historyWeight) return b.historyWeight - a.historyWeight;
      if ((b.envRate ?? 0) !== (a.envRate ?? 0)) return (b.envRate ?? 0) - (a.envRate ?? 0);
    } else if (primary === 'environment') {
      if ((b.envRate ?? 0) !== (a.envRate ?? 0)) return (b.envRate ?? 0) - (a.envRate ?? 0);
      if (b.globalWeight !== a.globalWeight) return b.globalWeight - a.globalWeight;
      if (b.historyWeight !== a.historyWeight) return b.historyWeight - a.historyWeight;
    }
    return a.pet.slot - b.pet.slot;
  });

  return rows;
}

/** 首回合动作先验：历史实测优先；无样本时只展示使用率携带先验（明确标注）。 */
function buildActionInsight(
  target: StarterCombatant,
  history: StarterLineupHistory,
  nameKey: (name: string) => string,
): { lines: string[]; enemyLikelyAttack: boolean | undefined } {
  const dist = starterActionDistribution(history, target.name, nameKey);
  if (dist) {
    const parts = dist.actions.slice(0, 3).map((a) =>
      a.kind === 'switch'
        ? `换人→${a.name} ${pct(a.share)}`
        : `技能【${a.name}】${pct(a.share)}`,
    );
    const top = dist.actions[0];
    const topSkill = top?.kind === 'skill' ? (target.skills ?? []).find((s) => s.name === top.name) : undefined;
    const lines = [`你的历史首回合（${dist.total} 次）：${parts.join('｜')}`];
    if (topSkill) lines.push(`其最常见首招【${topSkill.name}】为${skillCategoryLabel(topSkill.category)}`);
    return { lines, enemyLikelyAttack: topSkill ? isAttack(topSkill.category) : undefined };
  }

  const priors = (target.skills ?? [])
    .filter((s) => (s.priorShare ?? 0) > 0)
    .sort((a, b) => (b.priorShare ?? 0) - (a.priorShare ?? 0));
  if (priors.length === 0) {
    return { lines: ['无首回合实测样本；敌方技能未知（不猜）'], enemyLikelyAttack: undefined };
  }
  const top = priors.slice(0, 2).map((s) => `【${s.name}】${pct(s.priorShare)}`).join('、');
  const defense = priors.filter((s) => isDefense(s.category))[0];
  const lines = [`无首回合实测样本；PVP 携带率先验：${top}（携带率≠首回合动作）`];
  if (defense) lines.push(`对方可能带防御技【${defense.name}】（携带率 ${pct(defense.priorShare)}）`);
  return {
    lines,
    enemyLikelyAttack: isAttack(priors[0].category),
  };
}

function skillCategoryLabel(category: string): string {
  if (category === 'physical') return '物理攻击';
  if (category === 'magical') return '魔法攻击';
  if (category === 'defense') return '防御技';
  return '状态技';
}

/** 推荐首发（有首发先验：前两个候选加权；无先验：对敌方全队平均，避免过度押注协议首槽）。 */
function recommendLead(
  myPets: StarterCombatant[],
  targets: CandidateInternal[],
  input: StarterAnalysisInput,
  actionInfoByTarget: Map<string, boolean | undefined>,
  allTargets?: StarterCombatant[],
): {
  best: {
    pet: StarterCombatant;
    score: number;
    primary: LeadEvaluation;
    secondary?: LeadEvaluation;
    avgScore?: number;
    worst?: LeadEvaluation;
  } | null;
  ranked: Array<{ pet: StarterCombatant; score: number; primary: LeadEvaluation | null }>;
} {
  const nameKey = input.nameKey ?? defaultNameKey;
  const primaryTarget = targets[0]?.pet;
  const secondaryTarget = targets[1]?.pet;
  if (!primaryTarget) {
    const ranked = myPets
      .map((pet) => ({ pet, score: 0, primary: null }))
      .sort((a, b) => b.pet.speed - a.pet.speed);
    return { best: null, ranked };
  }

  const rows = myPets.map((pet) => {
    if (allTargets && allTargets.length > 0) {
      const evals = allTargets.map((target) =>
        evaluateLead(pet, target, {
          preview: input.previewDamage ?? null,
          chart: input.chart,
          enemyLikelyAttack: actionInfoByTarget.get(nameKey(target.name)),
        }),
      );
      const avgScore = evals.reduce((sum, e) => sum + e.score, 0) / evals.length;
      const worst = evals.reduce((min, e) => (e.score < min.score ? e : min), evals[0]);
      return {
        pet,
        score: avgScore,
        primary: evals[0],
        secondary: evals[1],
        avgScore,
        worst,
      };
    }
    const primary = evaluateLead(pet, primaryTarget, {
      preview: input.previewDamage ?? null,
      chart: input.chart,
      enemyLikelyAttack: actionInfoByTarget.get(nameKey(primaryTarget.name)),
    });
    const secondary = secondaryTarget
      ? evaluateLead(pet, secondaryTarget, {
          preview: input.previewDamage ?? null,
          chart: input.chart,
          enemyLikelyAttack: actionInfoByTarget.get(nameKey(secondaryTarget.name)),
        })
      : undefined;
    const score = secondary ? primary.score * 0.7 + secondary.score * 0.3 : primary.score;
    return { pet, score, primary, secondary };
  });

  rows.sort((a, b) => b.score - a.score || b.pet.speed - a.pet.speed);
  const top = rows[0];
  return {
    best: top
      ? {
          pet: top.pet,
          score: top.score,
          primary: top.primary,
          secondary: top.secondary,
          avgScore: top.avgScore,
          worst: top.worst,
        }
      : null,
    ranked: rows.slice(0, 3).map((r) => ({ pet: r.pet, score: r.score, primary: r.primary })),
  };
}

function matchPopularTeam(
  enemyPets: StarterCombatant[],
  environment: StarterEnvironment | null | undefined,
  nameKey: (name: string) => string,
): { overlap: number; team: StarterEnvironment['popularTeams'][number] } | null {
  if (!environment || environment.popularTeams.length === 0) return null;
  const current = new Set(enemyPets.map((p) => nameKey(p.name)));
  let best: { overlap: number; team: StarterEnvironment['popularTeams'][number] } | null = null;
  for (const team of environment.popularTeams) {
    const names = new Set(team.petNames.map((n) => nameKey(n)));
    let overlap = 0;
    for (const n of current) if (names.has(n)) overlap += 1;
    if (!best || overlap > best.overlap) best = { overlap, team };
  }
  return best;
}

function buildTeamSection(
  input: StarterAnalysisInput,
  recommended: StarterCombatant | null,
): string[] {
  const nameKey = input.nameKey ?? defaultNameKey;
  const lines: string[] = [];
  const enemy = input.enemyPets;
  const my = input.myPets;

  const popular = enemy.length > 0 ? matchPopularTeam(enemy, input.environment, nameKey) : null;
  if (popular && popular.overlap >= 5) {
    const names = popular.team.petNames.slice(0, 3).join(' / ');
    lines.push(
      `对手阵容接近环境热门「${names}…」（样本 ${popular.team.usage} 场，胜率 ${Math.round(popular.team.winRate * 100)}%，重合 ${popular.overlap}/6）`,
    );
  } else if (input.environment && input.environment.popularTeams.length > 0) {
    lines.push(`未匹配到环境热门阵容（最高重合 ${popular?.overlap ?? 0}/6）`);
  }

  if (enemy.length > 0 && my.length > 0) {
    const enemyWeak = teamWeaknessCounts(
      input.chart,
      enemy.map((p) => ({ types: p.types })),
    );
    const weakTop = Object.entries(enemyWeak)
      .filter(([, n]) => n >= 2)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 2);
    if (weakTop.length > 0) {
      lines.push(`对方阵容怕：${weakTop.map(([t, n]) => `${typeLabel(t)}（${n} 只）`).join('、')}`);
    }

    const myAttackTypes = Array.from(
      new Set(
        my.flatMap((p) =>
          (p.skills ?? []).filter((s) => isAttack(s.category) && s.power > 0).map((s) => s.type),
        ),
      ),
    );
    const coverage = myAttackTypes
      .map((t) => ({
        type: t,
        count: enemy.filter((p) => multiplierAgainst(input.chart, t, p.types) >= 2 - 0.001).length,
      }))
      .filter((x) => x.count > 0)
      .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type))
      .slice(0, 2);
    if (coverage.length > 0) {
      lines.push(`你的攻击属性可克制：${coverage.map((x) => `${typeLabel(x.type)}（${x.count} 只）`).join('、')}`);
    }

    const myWeak = teamWeaknessCounts(
      input.chart,
      my.map((p) => ({ types: p.types })),
    );
    const myWeakTop = Object.entries(myWeak)
      .filter(([, n]) => n >= 1)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 2);
    if (myWeakTop.length > 0) {
      lines.push(`我方阵容怕：${myWeakTop.map(([t, n]) => `${typeLabel(t)}（${n} 只）`).join('、')}`);
    }

    // 威胁位：即使敌方首发未知，也能指出「谁克制我方面 / 谁速度更快」
    const myFastest = Math.max(...my.map((p) => p.speed));
    const threats = enemy
      .map((pet) => {
        let typeCount = 0;
        for (const t of pet.types) {
          const hit = my.filter((m) => multiplierAgainst(input.chart, t, m.types) >= 2 - 0.001).length;
          if (hit > typeCount) typeCount = hit;
        }
        const faster = (pet.speedMax ?? pet.speed) > myFastest;
        return { pet, typeCount, faster, score: typeCount * 2 + (faster ? 1 : 0) };
      })
      .filter((x) => x.typeCount > 0 || x.faster)
      .sort((a, b) => b.score - a.score || a.pet.slot - b.pet.slot)
      .slice(0, 2);
    if (threats.length > 0) {
      const parts = threats.map((t) => {
        const tags = [
          t.typeCount > 0 ? `克制你 ${t.typeCount} 只` : '',
          t.faster ? '速度上限更快' : '',
        ].filter(Boolean);
        return `${combatantLabel(t.pet)}（${tags.join(' / ')}）`;
      });
      lines.push(`威胁位：${parts.join('、')}`);
    }
  }

  if (enemy.length > 0 && recommended) {
    const faster = enemy.filter((p) => (p.speedMax ?? p.speed) > recommended.speed).length;
    lines.push(`速度：对方 ${faster}/${enemy.length} 只的上限快于我方首发（${recommended.speed}）`);
  }

  return lines.slice(0, 5);
}

function buildFirstTurnLines(
  best: { pet: StarterCombatant; primary: LeadEvaluation } | null,
  target: CandidateInternal | undefined,
  actionInfo: { lines: string[]; enemyLikelyAttack: boolean | undefined } | null,
): string[] {
  if (!best || !target) return [];
  const { pet, primary } = best;
  const lines: string[] = [];
  const petSkills = pet.skills ?? [];
  const attack = petSkills
    .filter((s) => isAttack(s.category) && s.power > 0)
    .sort((a, b) => (b.power ?? 0) - (a.power ?? 0))[0];
  const attackName = primary.myDamage?.skillName ?? attack?.name;
  const defense = petSkills.find((s) => isDefense(s.category));
  const status = petSkills.find((s) => s.category === 'status');
  const dmgText = primary.myPct ? `约 ${pctText(primary.myPct)}` : '（无引擎伤害）';

  if (!attackName && !defense && !status) {
    lines.push('我方该首发没有可用攻击/防御/状态技，首回合只能换人或普攻（按游戏实际）');
    return lines;
  }

  // 历史动作分布（有样本）→ 按第一条动作给分支
  if (actionInfo && actionInfo.lines.length > 0 && actionInfo.lines[0].startsWith('你的历史首回合')) {
    const topAction = actionInfo.lines[0];
    lines.push(topAction);
    const first = (target.pet.skills ?? []).find((s) => topAction.includes(`【${s.name}】`));
    if (first && isAttack(first.category)) {
      if (defense) {
        lines.push(
          `若对方出【${first.name}】→ 优先用【${defense.name}】防御/应对；或【${attackName}】对攻（${dmgText}）`,
        );
      } else {
        lines.push(`若对方出【${first.name}】→ 用【${attackName}】对攻（你 ${dmgText}/招）`);
      }
    } else if (first && isDefense(first.category)) {
      lines.push(
        status
          ? `若对方出防御【${first.name}】→ 用【${status.name}】状态/强化，避免攻击被应对`
          : `若对方出防御【${first.name}】→ 先用【${attackName}】试探，注意被应对`,
      );
    } else if (first && first.category === 'status') {
      lines.push(`若对方出状态【${first.name}】→ 用【${attackName}】压制（${dmgText}）`);
    } else if (!first && topAction.includes('技能【')) {
      // 历史首招不在敌方先验前 4 技内（实际观测到的技能）——仍给出攻防分支
      lines.push(
        defense
          ? `对方按历史出技能 → 若为攻击用【${defense.name}】应对；否则用【${attackName}】压制（${dmgText}）`
          : `对方按历史出技能 → 用【${attackName}】压制（${dmgText}）`,
      );
    } else if (topAction.includes('换人')) {
      lines.push(`若对方换人 → 保留能量；按换入属性决定继续压场或换人`);
    }
    return lines.slice(0, 3);
  }

  // 无首回合样本：按携带率先验 + 条件分支
  if (actionInfo) lines.push(...actionInfo.lines);
  const firstPrior = (target.pet.skills ?? [])
    .filter((s) => (s.priorShare ?? 0) > 0)
    .sort((a, b) => (b.priorShare ?? 0) - (a.priorShare ?? 0))[0];
  if (firstPrior && isAttack(firstPrior.category)) {
    lines.push(
      defense
        ? `首回合优先防【${firstPrior.name}】：用【${defense.name}】应对，或用【${attackName}】对攻（${dmgText}）`
        : `首回合优先防【${firstPrior.name}】：用【${attackName}】对攻（${dmgText}）`,
    );
  } else if (firstPrior && isDefense(firstPrior.category)) {
    lines.push(
      status
        ? `对方可能首回合防御：用【${status.name}】状态/强化，避免攻击被应对`
        : `对方可能首回合防御：用【${attackName}】试探，注意被应对`,
    );
  } else if (attackName) {
    lines.push(`首回合用【${attackName}】（${dmgText}）；无首回合动作样本，按伤害/速度先验出招`);
  }
  return lines.slice(0, 3);
}

function buildHiddenEnemy(input: StarterAnalysisInput): StarterAnalysisResult {
  const my = input.myPets;
  const sections: StarterAnalysisSection[] = [];
  const fastest = my.length > 0 ? [...my].sort((a, b) => b.speed - a.speed)[0] : null;
  if (fastest) {
    sections.push({
      title: '我方阵容',
      lines: [
        `阵容速度最高：${combatantLabel(fastest)}（${fastest.speed}）`,
        ...buildTeamSection({ ...input, enemyPets: [] }, fastest),
      ],
    });
    sections.push({
      title: '建议首发',
      lines: [
        `敌方阵容不可见，建议 ${combatantLabel(fastest)} 首发（速度 ${fastest.speed}，保留换人余地）`,
      ],
    });
  } else {
    sections.push({ title: '我方阵容', lines: ['我方名单未解析出可用形态，无法给出对位建议'] });
  }
  sections.push({
    title: '依据与偏差',
    lines: ['敌方阵容不可见（手动隐藏/未识别）：无法推断敌方首发与首回合动作；本页只给出发我方方向'],
  });
  const dataNotes = ['敌方阵容不可见，未使用敌方先验'];
  const text = sectionsToText(sections);
  return { sections, text, recommendedSlot: fastest?.slot ?? null, enemyLeadCandidates: [], dataNotes };
}

function sectionsToText(sections: StarterAnalysisSection[]): string {
  return sections
    .map((s) => `【${s.title}】\n${s.lines.map((l) => `· ${l}`).join('\n')}`)
    .join('\n');
}

/** 主入口：装配后的双方阵容 + 先验 → 分区文案。 */
export function analyzeStarterLineup(input: StarterAnalysisInput): StarterAnalysisResult {
  const nameKey = input.nameKey ?? defaultNameKey;
  const myPets = input.myPets.filter((p) => p.types.length > 0);
  const enemyPets = input.enemyPets.filter((p) => p.types.length > 0);

  if (input.enemyHidden || enemyPets.length === 0) {
    return buildHiddenEnemy({ ...input, myPets });
  }
  if (myPets.length === 0) {
    const sections: StarterAnalysisSection[] = [
      { title: '我方阵容', lines: ['我方名单未解析出可用形态，无法给出对位建议'] },
      { title: '敌方阵容', lines: [`已解析敌方 ${enemyPets.length} 只，但缺少我方可用配置`] },
    ];
    const text = sectionsToText(sections);
    return {
      sections,
      text,
      recommendedSlot: null,
      enemyLeadCandidates: [],
      dataNotes: ['我方名单未解析出可用形态'],
    };
  }

  const candidates = buildLeadCandidates(enemyPets, input.history, input.environment, nameKey);
  const targets = candidates.slice(0, 2);
  // 无任何首发先验（协议顺序兜底）时，推荐首发按「对敌方全队平均」而非只押协议首槽。
  const robust = candidates.every((c) => c.source === 'protocol');
  const actionPets = robust ? enemyPets : targets.map((t) => t.pet);
  const actionInfoByTarget = new Map<string, boolean | undefined>();
  const actionInsights = new Map<string, { lines: string[]; enemyLikelyAttack: boolean | undefined }>();
  for (const pet of actionPets) {
    const key = nameKey(pet.name);
    const info = buildActionInsight(pet, input.history, nameKey);
    actionInsights.set(key, info);
    actionInfoByTarget.set(key, info.enemyLikelyAttack);
  }

  const rec = recommendLead(myPets, targets, input, actionInfoByTarget, robust ? enemyPets : undefined);
  const best = rec.best;
  const sections: StarterAnalysisSection[] = [];

  // ① 对手阵容 / 识别
  const teamLines = buildTeamSection(input, best?.pet ?? null);
  sections.push({
    title: '对手阵容',
    lines:
      teamLines.length > 0
        ? teamLines
        : ['已解析敌方 6 只；环境热门阵容/属性数据不足，暂不判断阵容类型'],
  });

  // ② 敌方首发
  const leadLines = candidates.slice(0, 3).map(candidateLine);
  if (input.history.matchedGames > 0) {
    leadLines.push(
      `本地样本：相似阵容 ${input.history.matchedGames} 场（同阵 ${input.history.exactGames} / 5只重合 ${input.history.nearGames}）`,
    );
  } else if (!input.environment) {
    leadLines.push('无本地相似阵容样本，且环境数据未获取 → 首发判断置信度低');
  }
  if (candidates.every((c) => c.source === 'protocol')) {
    const fastest = [...enemyPets].sort(
      (a, b) => (b.speedMax ?? b.speed) - (a.speedMax ?? a.speed) || a.slot - b.slot,
    )[0];
    if (fastest) {
      leadLines.push(
        `无历史/环境首发样本：名单顺序仅作占位；速度最快 ${combatantLabel(fastest)}（上限 ${
          fastest.speedMax ?? fastest.speed
        }），可优先防其先手`,
      );
    }
  }
  const envLeadTotal = input.environment
    ? Object.values(input.environment.petLeadRates).reduce((sum, e) => sum + e.lead, 0)
    : 0;
  if (input.environment && envLeadTotal === 0) {
    leadLines.push('环境赛季暂无有效首发计数（lead_count=0）→ 首发判断仅按历史/名单顺序');
  }
  sections.push({ title: '敌方首发', lines: leadLines.slice(0, 5) });

  // ③ 敌方首回合
  const primary = targets[0];
  const primaryAction = primary ? actionInsights.get(primary.key) : null;
  sections.push({
    title: '敌方首回合',
    lines: primaryAction?.lines.length
      ? primaryAction.lines
      : ['无首回合动作先验；建议首回合按对方携带率最高技能预留应对'],
  });

  // ④ 我方首发
  const myLeadLines: string[] = [];
  if (best) {
    if (best.avgScore != null) {
      const firstTarget = targets[0]?.pet;
      myLeadLines.push(
        `建议首发：${combatantLabel(best.pet)}（对敌方全队平均评分 ${best.avgScore.toFixed(1)}${
          firstTarget ? `；名单首槽 ${combatantLabel(firstTarget)} 评分 ${best.primary.score.toFixed(1)}` : ''
        }）`,
      );
    } else {
      myLeadLines.push(
        `建议首发：${combatantLabel(best.pet)}（对前两个敌方候选加权评分 ${best.score.toFixed(1)}）`,
      );
    }
    myLeadLines.push(...best.primary.reasons);
    if (best.secondary && targets[1] && !robust) {
      const sec = best.secondary;
      myLeadLines.push(
        `对备选首发 ${combatantLabel(targets[1].pet)}：${
          sec.myDamage ? `你的【${sec.myDamage.skillName}】${pctText(sec.myPct)}` : '无引擎伤害'
        }｜${speedRelationTextShort(sec.speed)}`,
      );
    }
    if (robust && best.worst) {
      myLeadLines.push(
        `全队最差对位：${combatantLabel(best.worst.target)}（${best.worst.reasons[0]}；评分 ${best.worst.score.toFixed(1)}）`,
      );
    }
    const alts = rec.ranked.slice(1, 3);
    if (alts.length > 0) {
      myLeadLines.push(
        `备选：${alts
          .map((a) => `${combatantLabel(a.pet)}（评分 ${a.score.toFixed(1)}）`)
          .join('、')}`,
      );
    }
  } else {
    myLeadLines.push('缺少可用敌方首发目标，无法给出对位首发');
  }
  sections.push({ title: '我方首发', lines: myLeadLines.slice(0, 7) });

  // ⑤ 首回合方案
  const firstTurnLines = buildFirstTurnLines(
    best ? { pet: best.pet, primary: best.primary } : null,
    primary,
    primaryAction ?? null,
  );
  if (robust) {
    firstTurnLines.unshift('无首发先验：以下按名单首槽 + 携带率先验；实际出场后以观测校准');
  }
  sections.push({
    title: '首回合方案',
    lines: firstTurnLines.length > 0 ? firstTurnLines.slice(0, 4) : ['首回合按对位首发与对方动作先验出招'],
  });

  // ⑥ 风险 / 依据
  const notes: string[] = [];
  if (input.environmentNote) notes.push(input.environmentNote);
  else if (input.environment) notes.push('环境先验：赛季聚合出场/首发计数 + 热门阵容（非本局实测）');
  else notes.push('环境先验未获取（离线/接口失败）：本次只用本地历史 + 图鉴/使用率');

  notes.push(
    input.history.matchedGames > 0
      ? `本地历史：相似阵容 ${input.history.matchedGames} 场，首回合动作来自你的对局记录`
      : input.history.globalGames > 0
        ? `本地历史：跨阵容 ${input.history.globalGames} 场（敌方首发为当前名单成员；首回合动作同源）`
        : '本地历史：无相似/跨阵容样本，首回合动作按携带率先验（非实测）',
  );
  notes.push(
    myPets.some((p) => p.configSource === 'configured')
      ? '我方配置：已带入（队伍库/自动匹配）'
      : '我方配置：未带入，按图鉴/使用率假设（结果仅供方向）',
  );
  notes.push('敌方技能/性格：PVP 使用率先验假设，不是实测；先验随样本增长收敛（L1-019）');
  const previewUsed = Boolean(best?.primary.myDamage || best?.primary.enemyDamage);
  notes.push(
    previewUsed
      ? '伤害：引擎 1v1 预览（我方实际配置 vs 敌方先验配置；性格/个体按假设区间）'
      : '引擎预览未就绪：本次无具体伤害数字，仅按属性/速度/携带率先验排序',
  );
  if (input.extraNotes && input.extraNotes.length > 0) notes.push(...input.extraNotes);
  sections.push({ title: '依据与偏差', lines: notes.slice(0, 7) });

  return {
    sections,
    text: sectionsToText(sections),
    recommendedSlot: best?.pet.slot ?? null,
    enemyLeadCandidates: candidates.map((c) => ({
      name: c.pet.name,
      probability: c.probability,
      source: c.source,
      confidence: c.confidence,
    })),
    dataNotes: notes,
  };
}

function speedRelationTextShort(rel: SpeedRelation): string {
  if (rel === 'first') return '稳先手';
  if (rel === 'slow') return '后手';
  return '先手取决于配置';
}
