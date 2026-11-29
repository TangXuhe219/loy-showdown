/**
 * 配队编辑页「队伍检查」5 卡 view model（ADR-380，纯函数，无 React / DOM 依赖）。
 *
 * 数据源：Rust `lineup_analysis`（`LineupAnalysis`）。本模块只做：
 * - 从引擎输出取结论数字（覆盖/速度/能耗/威胁/打法）；
 * - 数据完整性判定（槽位技能数 <4 或技能 id 不在目录）——这是导入/配置完整性问题，
 *   不是游戏规则，允许在 UI 层判定；
 * - 状态色阈值（规范 §5.3，机械可判）。
 *
 * 禁止在本模块复制伤害/速度/克制/威胁规则（L1-003 / L1-016 / L1-018）。
 *
 * ✅ 符合 L1-003（纯逻辑）、L2-004（可独立单测）
 */
import type { Team } from '../data/teamStore';
import type { SkillEntry } from '../data/skillCatalog';
import type { LineupAnalysis } from '../wasm/lineupAnalysis';

export type TeamCheckKey = 'type' | 'speed' | 'skill' | 'threat' | 'tactic';
export type TeamCheckTone = 'ok' | 'warn' | 'bad' | 'neutral';
export type TeamCheckStatus = 'loading' | 'error' | 'ready' | 'empty';

export interface TeamCheckCardVM {
  key: TeamCheckKey;
  tone: TeamCheckTone;
  status: TeamCheckStatus;
  /** 属性卡：18 系里有多少系能 2x 克制（引擎 super_effective_types） */
  superCount?: number;
  /** 属性卡：连 1x 都打不到的系（引擎 uncovered_types） */
  uncoveredCount?: number;
  /** 速度卡：队内最快（未知性格/个体时为 min~max 区间） */
  fastest?: { pet: string; speed?: number; speedMin?: number; speedMax?: number };
  /** 技能卡：引擎平均能耗 */
  avgCost?: number;
  /** 技能卡：≥4 费技能数（引擎 high_cost_count） */
  highCostCount?: number;
  /** 技能卡：待检查槽位（0 基；技能未满 4 或技能 id 不在目录） */
  incompleteSlots?: number[];
  /** 威胁卡：威胁池总数 / 有稳定应答的数量 */
  threatTotal?: number;
  threatAnswered?: number;
  /** 打法卡：引擎 archetype 主标签 / 最大风险 */
  archetype?: string;
  risk?: string;
}

const CHECK_KEYS: TeamCheckKey[] = ['type', 'speed', 'skill', 'threat', 'tactic'];

/** 引擎未就绪时占位（组件仍渲染 5 张卡，只是中性态） */
function pendingCards(status: 'loading' | 'error'): TeamCheckCardVM[] {
  return CHECK_KEYS.map((key) => ({ key, tone: 'neutral', status }));
}

/** 每槽「待检查」索引：技能数 <4 或技能 id 不在目录（数据完整性，不猜） */
export function incompleteSkillSlots(team: Team, skillMap: Map<number, SkillEntry>): number[] {
  const out: number[] = [];
  team.slots.forEach((slot, index) => {
    const pet = slot.pet;
    if (!pet) return;
    if (pet.skills.length < 4) {
      out.push(index);
      return;
    }
    if (pet.skills.some((id) => !skillMap.has(id))) out.push(index);
  });
  return out;
}

/**
 * 费用分布（0..7 费各多少个技能）。用于技能检查卡详情柱状图；
 * 超过 7 费并入 7 档（当前技能表上限 7，兜底不新增第 8 档）。
 */
export function costBins(team: Team, skillMap: Map<number, SkillEntry>): number[] {
  const bins = Array.from({ length: 8 }, () => 0);
  for (const slot of team.slots) {
    const pet = slot.pet;
    if (!pet) continue;
    for (const id of pet.skills) {
      const skill = skillMap.get(id);
      if (!skill) continue;
      bins[Math.min(7, Math.max(0, Math.round(skill.costBase)))] += 1;
    }
  }
  return bins;
}

/** 属性卡状态色：无法 2x 克制的系 0-3 绿 / 4-7 黄 / ≥8 红 */
export function typeCheckTone(superCount: number): TeamCheckTone {
  const unable = 18 - superCount;
  if (unable <= 3) return 'ok';
  if (unable <= 7) return 'warn';
  return 'bad';
}

/** 技能卡状态色：平均能耗 <3 绿 / 3-3.5 黄 / >3.5 红；有未配满至少黄 */
export function skillCheckTone(avgCost: number, incomplete: number): TeamCheckTone {
  if (incomplete > 0) return avgCost > 3.5 ? 'bad' : 'warn';
  if (avgCost < 3) return 'ok';
  if (avgCost <= 3.5) return 'warn';
  return 'bad';
}

/** 威胁卡状态色：无池中性 / ≥80% 绿 / 50-80% 黄 / <50% 红 */
export function threatCheckTone(total: number, answered: number): TeamCheckTone {
  if (total <= 0) return 'neutral';
  const ratio = answered / total;
  if (ratio >= 0.8) return 'ok';
  if (ratio >= 0.5) return 'warn';
  return 'bad';
}

/**
 * 引擎输出 + 队伍槽位 → 5 卡 view model。
 *
 * `status` 来自页面侧 debounce 调用（loading/ready/error）；引擎未就绪时返回 5 张中性卡，
 * 保证首屏布局不跳。
 */
export function buildTeamCheckCards(input: {
  analysis: LineupAnalysis | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  team: Team;
  skillMap: Map<number, SkillEntry>;
}): TeamCheckCardVM[] {
  const { analysis, status, team, skillMap } = input;
  if (status === 'error') return pendingCards('error');
  if (status === 'idle') {
    /* 空队：不要显示「分析中…」骗人，显式空态 */
    return CHECK_KEYS.map((key) => ({ key, tone: 'neutral' as const, status: 'empty' as const }));
  }
  // 2026-11-28：有旧结果时即使正在重算也先展示旧内容——原实现 `status !== 'ready'` 会让
  // 每次编辑（400ms debounce + 引擎重算）把 5 张卡整体打回「分析中」，用户感受为「检查总是加载」。
  // 新结果到达后覆盖旧内容；调用方可用 status==='loading' 显示轻量「更新中」提示。
  if (!analysis) return pendingCards('loading');

  const superCount = analysis.profile.coverage.super_effective_types.length;
  const uncoveredCount = analysis.profile.coverage.uncovered_types.length;

  const fastestRow = analysis.speed.rows
    .filter((row) => row.side === 'team' && (row.speed != null || row.speed_max != null || row.speed_min != null))
    .sort((a, b) => (b.speed ?? b.speed_max ?? b.speed_min ?? -1) - (a.speed ?? a.speed_max ?? a.speed_min ?? -1))[0];

  const incompleteSlots = incompleteSkillSlots(team, skillMap);
  const avgCost = analysis.profile.energy.avg_cost;
  const highCostCount = analysis.profile.energy.high_cost_count;

  const threatTotal = analysis.threats.length;
  const threatAnswered = analysis.threats.filter((threat) => threat.answers.length > 0).length;

  const archetype = analysis.summary.archetype.primary.label?.trim() || undefined;
  const risk = analysis.summary.biggest_risk?.trim() || undefined;

  return [
    {
      key: 'type',
      tone: typeCheckTone(superCount),
      status: 'ready',
      superCount,
      uncoveredCount,
    },
    {
      key: 'speed',
      tone: 'neutral',
      status: fastestRow ? 'ready' : 'empty',
      fastest: fastestRow
        ? { pet: fastestRow.pet, speed: fastestRow.speed, speedMin: fastestRow.speed_min, speedMax: fastestRow.speed_max }
        : undefined,
    },
    {
      key: 'skill',
      tone: skillCheckTone(avgCost, incompleteSlots.length),
      status: 'ready',
      avgCost,
      highCostCount,
      incompleteSlots,
    },
    {
      key: 'threat',
      tone: threatCheckTone(threatTotal, threatAnswered),
      status: threatTotal > 0 ? 'ready' : 'empty',
      threatTotal,
      threatAnswered,
    },
    {
      key: 'tactic',
      tone: 'neutral',
      status: archetype ? 'ready' : 'empty',
      archetype,
      risk,
    },
  ];
}
