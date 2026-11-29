/**
 * 首发分析 · 本地对局历史先验（纯函数，L1-003 / L2-004）。
 *
 * 数据源 = `battleRecordStore` 的本地对局（最近 100 场；含双方阵容快照 + 逐回合行动行）。
 * 目标 = 从**用户真实见过的阵容**里统计：
 * - 当前对手 6 只与历史敌方阵容的重合度（同阵 / 相似阵）；
 * - 该阵容历史首发的精灵分布；
 * - 首发精灵在首回合的动作分布（技能 / 换人）。
 *
 * 口径纪律（L1-019）：
 * - 只统计能解析出「敌方首发」的记录——首回合第一条可归属的敌方技能/换人行；
 *   `A → B（换人）` 的 A = 换下（即首发），B = 换上；解析失败不猜、不计数；
 * - 相似阵按 6 只名字集合交集 ≥4 计入（权重 1 / 0.7 / 0.4），不把 3 只重合当同阵；
 * - 只输出计数与占比；样本为 0 时调用方必须显示「无首回合实测样本」，禁伪造概率。
 *
 * ✅ 符合 L1-003（纯逻辑）、L2-004（可脱离平台单测）、L1-019（不猜/样本透明）
 */
import type { BattleRecord, BattleTurnAction } from '../data/battleRecordStore';

/** 首回合敌方动作（仅两类可归属动作；共鸣/特性/伤害行不参与首发推断）。 */
export interface StarterHistoryAction {
  kind: 'skill' | 'switch';
  /** 技能名；换人时 = 换上的目标名 */
  name: string;
  /** 换人目标（kind='switch' 时有值；与 name 同值，便于消费方直读） */
  switchTo?: string;
}

export interface StarterHistoryLeadStat {
  name: string;
  /** 加权场次（同阵 1 / 5 只重合 0.7 / 4 只重合 0.4） */
  weight: number;
  /** 原始场次（不乘权重） */
  games: number;
}

export interface StarterHistoryActionStat extends StarterHistoryAction {
  count: number;
}

/** 本地历史先验（按当前敌方阵容聚合）。 */
export interface StarterLineupHistory {
  /** 参与统计的相似阵容场次（交集 ≥4） */
  matchedGames: number;
  /** 6 只完全相同的场次 */
  exactGames: number;
  /** 5 只重合的场次 */
  nearGames: number;
  /** 首发分布（按加权场次降序；仅相似阵容） */
  leadStats: StarterHistoryLeadStat[];
  /** 首发名 → 首回合动作分布（该首发在你所有对局中的动作，不要求同阵） */
  actionStatsByLead: Record<string, StarterHistoryActionStat[]>;
  /**
   * 跨阵容首发分布：当前敌方 6 只在你**任意**历史对局中的首发次数（不要求 6 只重合）。
   * 用途 = 新阵容遇到老对手精灵时仍有本地先验（弱于同阵，置信度另标）。
   */
  globalLeadStats: StarterHistoryLeadStat[];
  /** 跨阵容可归属首发的场次（敌方首发是当前 6 只之一） */
  globalGames: number;
}

/** 默认归一：去零宽/空白、繁简交给调用方注入（本模块不引入跨平台数据层）。 */
function defaultNameKey(name: string): string {
  return (name ?? '').replace(/[\u200B-\u200D\uFEFF\u00A0\s]/g, '');
}

/** 从历史阵容快照 JSON 取精灵名（兼容 `{pets:[…]}` 与裸数组；缺名跳过）。 */
function snapshotNames(json: string | undefined): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    const pets = Array.isArray(parsed)
      ? parsed
      : (parsed as { pets?: unknown })?.pets;
    if (!Array.isArray(pets)) return [];
    return pets
      .map((p) => {
        const rec = (p ?? {}) as Record<string, unknown>;
        const name = rec.name ?? rec.pet_name ?? rec.petName;
        return typeof name === 'string' ? name.trim() : '';
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** 解析 `敌方 X 使用了【技能】` / `敌方 A → B（换人）`。 */
function parseEnemyLine(text: string): StarterHistoryAction | null {
  const line = (text ?? '').trim();
  if (!line.startsWith('敌方')) return null;
  const skill = line.match(/^敌方\s*(.+?)\s*使用了【(.+?)】/);
  if (skill) {
    const pet = skill[1]?.trim();
    const name = skill[2]?.trim();
    return pet && name ? { kind: 'skill', name } : null;
  }
  const swap = line.match(/^敌方\s*(.+?)\s*→\s*(.+?)（换人）/);
  if (swap) {
    const to = swap[2]?.trim();
    return to ? { kind: 'switch', name: to, switchTo: to } : null;
  }
  return null;
}

/** 从结构化行动行取首发（返回首发名 + 首回合动作；无法归属 → null）。 */
function firstLeadFromActions(
  actions: BattleTurnAction[] | undefined,
): { lead: string; action: StarterHistoryAction } | null {
  if (!actions || actions.length === 0) return null;
  for (const a of actions) {
    if (a.side !== 'enemy') continue;
    if (a.kind === 'skill') {
      const m = (a.text ?? '').match(/^敌方\s*(.+?)\s*使用了【(.+?)】/);
      const pet = m?.[1]?.trim();
      const skill = m?.[2]?.trim();
      if (pet && skill) return { lead: pet, action: { kind: 'skill', name: skill } };
      continue;
    }
    if (a.kind === 'switch') {
      const swap = (a.text ?? '').match(/^敌方\s*(.+?)\s*→\s*(.+?)（换人）/);
      const lead = swap?.[1]?.trim();
      const to = swap?.[2]?.trim();
      if (lead && to) return { lead, action: { kind: 'switch', name: to, switchTo: to } };
    }
    // 共鸣/特性/伤害/buff 行不参与首发归属（首条可归属动作为准；继续向后找）
  }
  return null;
}

/** 从兜底文本行取首发（旧记录无 structuredActions 时）。 */
function firstLeadFromTexts(events: string[] | undefined): { lead: string; action: StarterHistoryAction } | null {
  for (const line of events ?? []) {
    const action = parseEnemyLine(line);
    if (!action) continue;
    const lead = (line.match(/^敌方\s*(.+?)\s*(?:使用了【|→)/) ?? [])[1]?.trim();
    if (lead) return { lead, action };
  }
  return null;
}

/**
 * 聚合当前敌方阵容的本地历史先验。
 *
 * @param records 本地对局（`loadBattleRecords()` 产物）
 * @param enemyNames 当前敌方 6 槽名（可含空槽）
 * @param nameKey 名字归一（调用方与协议/图鉴同口径；缺省去零宽空白）
 */
export function extractStarterHistory(
  records: BattleRecord[],
  enemyNames: Array<string | null | undefined>,
  nameKey: (name: string) => string = defaultNameKey,
): StarterLineupHistory {
  const current = new Set(
    enemyNames.map((n) => nameKey(n ?? '')).filter(Boolean),
  );
  const empty: StarterLineupHistory = {
    matchedGames: 0,
    exactGames: 0,
    nearGames: 0,
    leadStats: [],
    actionStatsByLead: {},
    globalLeadStats: [],
    globalGames: 0,
  };
  if (current.size < 4) return empty; // 当前阵容不完整，历史无可靠比对面

  const leadWeight = new Map<string, { name: string; weight: number; games: number }>();
  const globalLeadWeight = new Map<string, { name: string; weight: number; games: number }>();
  const actionsByLead = new Map<string, Map<string, StarterHistoryActionStat & { key: string }>>();
  let matchedGames = 0;
  let exactGames = 0;
  let nearGames = 0;
  let globalGames = 0;

  for (const record of records) {
    const historical = new Set(
      snapshotNames(record.opponentTeamSnapshot).map((n) => nameKey(n)).filter(Boolean),
    );
    if (historical.size === 0) continue;
    let overlap = 0;
    for (const name of current) if (historical.has(name)) overlap += 1;

    const firstTurn = record.turns.find((t) => t.turn === 1) ?? record.turns[0];
    const hit =
      firstLeadFromActions(firstTurn?.structuredActions) ??
      firstLeadFromTexts(firstTurn?.events);
    const leadKey = hit ? nameKey(hit.lead) : '';
    const leadInCurrent = Boolean(leadKey) && current.has(leadKey);

    // 跨阵容先验：不要求 6 只重合，只要敌方首发是当前 6 只之一（新阵容遇老对手仍有本地证据）
    if (leadInCurrent && hit) {
      const cur = globalLeadWeight.get(leadKey) ?? { name: hit.lead, weight: 0, games: 0 };
      cur.weight += 1;
      cur.games += 1;
      globalLeadWeight.set(leadKey, cur);
      globalGames += 1;

      // 动作分布同样跨阵容累积（同一只精灵的首回合习惯不依赖队友）；
      // 只有当前名单内的首发才计入，防旧阵容成员污染。
      const actionKey = `${hit.action.kind}|${nameKey(hit.action.name)}`;
      const byLead = actionsByLead.get(leadKey) ?? new Map();
      const prev = byLead.get(actionKey) ?? {
        ...hit.action,
        count: 0,
        key: actionKey,
      };
      prev.count += 1;
      byLead.set(actionKey, prev);
      actionsByLead.set(leadKey, byLead);
    }

    if (overlap < 4) continue;

    const weight = overlap >= 6 ? 1 : overlap === 5 ? 0.7 : 0.4;
    matchedGames += 1;
    if (overlap >= 6) exactGames += 1;
    else if (overlap === 5) nearGames += 1;

    if (leadInCurrent) {
      const cur = leadWeight.get(leadKey) ?? { name: hit!.lead, weight: 0, games: 0 };
      cur.weight += weight;
      cur.games += 1;
      leadWeight.set(leadKey, cur);
    }
  }

  const leadStats = [...leadWeight.values()]
    .sort((a, b) => b.weight - a.weight || b.games - a.games || a.name.localeCompare(b.name))
    .map((v) => ({ name: v.name, weight: v.weight, games: v.games }));
  const globalLeadStats = [...globalLeadWeight.values()]
    .sort((a, b) => b.weight - a.weight || b.games - a.games || a.name.localeCompare(b.name))
    .map((v) => ({ name: v.name, weight: v.weight, games: v.games }));

  const actionStatsByLead: Record<string, StarterHistoryActionStat[]> = {};
  for (const [leadKey, byAction] of actionsByLead) {
    actionStatsByLead[leadKey] = [...byAction.values()]
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .map(({ key: _key, ...rest }) => rest);
  }

  return { matchedGames, exactGames, nearGames, leadStats, actionStatsByLead, globalLeadStats, globalGames };
}

/** 首回合动作分布（给文案消费；无样本返回 null）。 */
export function starterActionDistribution(
  history: StarterLineupHistory,
  leadName: string,
  nameKey: (name: string) => string = defaultNameKey,
): { total: number; actions: Array<StarterHistoryActionStat & { share: number }> } | null {
  const list = history.actionStatsByLead[nameKey(leadName)];
  if (!list || list.length === 0) return null;
  const total = list.reduce((sum, a) => sum + a.count, 0);
  if (total <= 0) return null;
  return {
    total,
    actions: list.map((a) => ({ ...a, share: a.count / total })),
  };
}
