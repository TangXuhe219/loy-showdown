/**
 * 对位胜率「并入链最高阶」口径（用户 2026-09-21 裁决）。
 *
 * ## 为什么需要
 * `/analytics/matchups` 按**对局记录中的原始精灵名**聚合，实测记录里会出现低阶物种名
 * （草衣虫、小浣蛋…），使图鉴详情的对位胜率出现「最高阶与低阶并列」。用户裁定：
 * > 「合并没有问题，都合并到最高阶，因为实战的时候基本不会有人真的携带非最高阶的精灵，
 * >  如果出现了非最高阶的精灵大部分时候都是由于受到萌化的减益导致的退化，因此并入最高阶是合理的。」
 *
 * ## 口径
 * - **链最高阶** = 该 `familyId` 链内「普通形态（非首领）最大 `evolutionStage`」的物种
 *   （与 `petCatalog.isChainFinal` / 图鉴「最高阶」筛选同一条规则）。
 * - 链内**低阶**物种的记录（含其全部形态名与家族名）一律并入该最高阶物种名下，
 *   计数相加、胜率按 `win / (win + loss)` 重算（与服务端同式）。
 * - **分支链例外（多终不并）**：同一链存在多个并列最高阶物种时（如 family_36 翠顶夫人 /
 *   黑羽夫人），低阶物种的对局无法归属到某一分支 ⇒ **保持原样**，不做猜测性归并。
 * - **阈值后置**：服务端 `min_samples` 作用于**合并前**的单名计数；本模块改为要求调用方以
 *   `min_samples = 1` 拉取，再按**合并后**总场次过滤——否则被并入的低阶行会被提前丢弃，
 *   合并结果静默偏小（L1-019 禁止的近似）。
 * - **拆分口径（在线 / 助手）不做合并**：两者仅有率值、无原始计数可加权，率值不可相加；
 *   合并行的该两字段置空，由 UI 回退展示总对阵次数（宁可少展示，不给错数）。
 *
 * ✅ 符合 L1-003（纯逻辑，无 UI / IO）、L2-004（可独立单测）、L1-019（不引入静默近似）
 */

import type { MatchupEntry } from '../api/analytics';
import { isLeaderForm, type PetFamily } from '../data/petCatalog';

/** 物种的「普通形态最大进化阶段」（链内比较用；无普通形态时按 1，与 petCatalog 预计算同口径） */
function normalMaxStageOf(family: PetFamily): number {
  const stages = family.forms.filter((f) => !isLeaderForm(f)).map((f) => f.evolutionStage ?? 1);
  return stages.length > 0 ? Math.max(...stages) : 1;
}

/**
 * 构造「原始名 → 链最高阶物种名」索引（含各物种全部形态名与家族名）。
 *
 * 仅收录**单终链**（链内并列最高阶物种恰好 1 个）：分支链的低阶记录不并入（见文件头「分支链例外」）。
 * 键取 `form.petName`（对局记录里的名字即形态的 `pet_name`）与家族名双轨，避免形态名差异漏配。
 */
export function matchupChainFinalNameIndex(catalog: PetFamily[]): Map<string, string> {
  const byChain = new Map<string, PetFamily[]>();
  for (const family of catalog) {
    if (!family.familyId) continue;
    const list = byChain.get(family.familyId);
    if (list) list.push(family);
    else byChain.set(family.familyId, [family]);
  }

  const index = new Map<string, string>();
  for (const members of byChain.values()) {
    const maxStage = Math.max(...members.map(normalMaxStageOf));
    const finals = members.filter((f) => normalMaxStageOf(f) === maxStage);
    if (finals.length !== 1) continue; // 分支链 / 异常：不并
    const targetName = finals[0].mainForm.petName;
    for (const member of members) {
      if (member.id === finals[0].id) continue;
      for (const form of member.forms) index.set(form.petName, targetName);
      index.set(member.name, targetName);
    }
  }
  return index;
}

/**
 * 把低阶物种的对位记录并入链最高阶，并按**合并后**总场次过滤 + 排序 + 截断。
 *
 * - 索引未命中的名字原样保留（无链信息 / 分支链 / 已是最高阶）；
 * - 合并行的 `win_rate` 按计数重算（与服务端 `a_win/(a_win+b_win)` 同式），未合并行保持服务端原值；
 * - 排序：胜率降序 → 总场次降序（调用方若需升序可自行重排）。
 */
export function mergeMatchupsToChainFinal(params: {
  /** 服务端返回的原始条目（建议以 `min_samples = 1` 拉取，见文件头「阈值后置」） */
  entries: MatchupEntry[];
  catalog: PetFamily[];
  /** 合并后总场次下限（= 原服务端 min_samples 语义，改为合并后再判） */
  minSamples: number;
  /** 展示上限（缺省 / 0 = 不截断） */
  limit?: number;
}): MatchupEntry[] {
  const { entries, catalog, minSamples, limit = 0 } = params;
  const index = matchupChainFinalNameIndex(catalog);

  interface Acc {
    name: string;
    win: number;
    loss: number;
    total: number;
    merged: boolean;
    /** 拆分口径仅在「未合并」时原样保留（率值不可相加，见文件头） */
    uploadedMatchCount?: number;
    uploadedWinRate?: number | null;
    onlineWinRate?: number | null;
    /** ADR-176 修订：玩家口径仅在未合并时原样保留；合并行置 null/不足（不伪造加权）。 */
    playerWinRate?: number | null;
    playerDecided?: number;
    playerDecidedUsers?: number;
    playerSufficient?: boolean;
    uniqueUsers?: number;
    activeUsers?: number;
    sampleSufficient?: boolean;
  }
  const acc = new Map<string, Acc>();

  for (const e of entries) {
    const name = index.get(e.opponent_name) ?? e.opponent_name;
    const cur = acc.get(name);
    if (cur) {
      cur.win += e.win_count;
      cur.loss += e.loss_count;
      cur.total += e.total_matches;
      cur.merged = true;
      cur.uploadedMatchCount = undefined;
      cur.uploadedWinRate = null;
      cur.onlineWinRate = null;
      cur.playerWinRate = null;
      cur.playerDecided = cur.win + cur.loss;
      cur.playerDecidedUsers = 0;
      cur.playerSufficient = false;
      continue;
    }
    acc.set(name, {
      name,
      win: e.win_count,
      loss: e.loss_count,
      total: e.total_matches,
      merged: false,
      uploadedMatchCount: e.uploaded_match_count,
      uploadedWinRate: e.uploaded_win_rate ?? null,
      onlineWinRate: e.online_win_rate ?? null,
      playerWinRate: e.win_rate_player ?? null,
      playerDecided: e.win_rate_decided ?? e.win_count + e.loss_count,
      playerDecidedUsers: e.unique_decided_users ?? 0,
      playerSufficient: e.win_rate_sufficient !== false,
      uniqueUsers: e.unique_users,
      activeUsers: e.active_users,
      sampleSufficient: e.sample_sufficient,
    });
  }

  const out: MatchupEntry[] = [];
  for (const a of acc.values()) {
    if (a.total < minSamples) continue;
    const denominator = a.win + a.loss;
    out.push({
      opponent_name: a.name,
      win_count: a.win,
      loss_count: a.loss,
      total_matches: a.total,
      // 合并行按计数重算；未合并行沿用服务端胜率（同式，逐位一致）
      win_rate: a.merged ? (denominator > 0 ? a.win / denominator : 0) : (entries.find((e) => e.opponent_name === a.name)?.win_rate ?? (denominator > 0 ? a.win / denominator : 0)),
      uploaded_match_count: a.uploadedMatchCount,
      uploaded_win_rate: a.uploadedWinRate,
      online_win_rate: a.onlineWinRate,
      // ADR-176 修订：未合并行保留服务端玩家口径；合并行置不足（不伪造加权）。
      unique_users: a.uniqueUsers,
      active_users: a.activeUsers,
      sample_sufficient: a.sampleSufficient,
      win_rate_decided: a.playerDecided,
      win_rate_player: a.playerWinRate ?? null,
      unique_decided_users: a.playerDecidedUsers ?? 0,
      win_rate_sufficient: a.playerSufficient !== false,
    });
  }

  const rate = (e: MatchupEntry) => e.win_rate_player ?? e.win_rate;
  out.sort((a, b) => (rate(b) - rate(a)) || (b.total_matches - a.total_matches));
  return limit > 0 ? out.slice(0, limit) : out;
}

/**
 * 查询用名：查看低阶物种时改查链最高阶（同一裁决的「主体侧」）。
 * 无链信息 / 已是最高阶 / 分支链 → 原样返回。
 */
export function matchupQueryNameFor(catalog: PetFamily[], petName: string): string {
  return matchupChainFinalNameIndex(catalog).get(petName) ?? petName;
}
