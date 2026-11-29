/**
 * 首发识别 × 本地队伍匹配（批 9 · 2026-09-22，设计契约§二步 1）。
 *
 * 设计基准：Android `TeamMatcher.matchTeams`（悬浮助手首发面板 LineupSelectionPanel
 * 的「匹配本地已保存队伍默认呈现并选中」链路）——契约批 9 指定对齐该交互。
 *
 * 算法（与 Android 同语义）：
 * - 匹配键 = 精灵名（位置无关：队伍第 1 只可命中识别第 3 槽；集合交集计数）；
 * - `matchCount` = 队伍非空非随机槽的名字 ∈ 识别名集合的数量；
 * - `confidence = matchCount / max(识别名数, 队伍有效槽数, 1)`；
 * - 仅 `matchCount > 0` 下发，confidence 降序（同分按 matchCount 降序、teamId 稳定序），
 *   消费端默认选中第一支（= Android selectTeamMatch(0) 默认选中置信度最高的一支）。
 *
 * 与 Android 的显式差异（不构成缺口，登记于批 9 交付说明）：
 * - Android 侧匹配键为 `formName 非空优先 name`（其 OCR 输出含花名，形态名才是标准名）；
 *   Windows 识别链输出即标准精灵名（闭集模板匹配，SlotPet.name），故直接以 name 为键；
 * - Android 侧两侧键经 `NameNormalizer.tradToSimp()` 繁→简折叠；Windows 识别与
 *   teamStore 存储同为简体闭集，无繁体输入面，不引入归一层（避免复制未消费的工具）。
 *
 * 纯逻辑无 IO/UI（L1-003 / L2-004），可 node 冒烟。
 * 合规：✅ 符合 L1-003、L2-004、L2-011（匹配语义单源，不与 LineupPanel 内联重复）。
 */
import type { Team } from '@web/data/teamStore';

/** 单支队伍的匹配结果（呈现 + 默认选中依据）。 */
export interface TeamMatchResult {
  teamId: string;
  teamName: string;
  /** 队伍有效槽中命中识别名的数量。 */
  matchCount: number;
  /** 参与匹配的识别名数量（去空 / 去随机）。 */
  totalRecognized: number;
  /** 队伍有效槽数（非空且非随机位）。 */
  totalTeamSlots: number;
  /** 置信度 0-1（matchCount / max(两侧规模)）。 */
  confidence: number;
}

/** 队伍有效槽名（非空 pet 且非随机位；保序不去重——同名不同形态各计一槽）。 */
function teamSlotNames(team: Team): string[] {
  return team.slots
    .filter((sl) => sl.pet && sl.pet.name && sl.slotType !== 'random')
    .map((sl) => (sl.pet?.name ?? '').trim())
    .filter((n) => n.length > 0);
}

/**
 * 识别我方名单 × 本地队伍库 → 匹配结果列表（confidence 降序）。
 *
 * @param recognizedNames 我方识别名（视觉名 ∪ 协议名合成后的显示口径；空串/随机跳过由调用方或本函数过滤）
 * @param teams 本地队伍库（teamStore.loadTeams()）
 */
export function matchTeamsByLineup(recognizedNames: string[], teams: Team[]): TeamMatchResult[] {
  const recognized = recognizedNames.map((n) => n.trim()).filter((n) => n.length > 0);
  if (recognized.length === 0 || teams.length === 0) return [];
  const recognizedSet = new Set(recognized);
  const out: TeamMatchResult[] = [];
  for (const team of teams) {
    const slotNames = teamSlotNames(team);
    if (slotNames.length === 0) continue;
    const matchCount = slotNames.filter((n) => recognizedSet.has(n)).length;
    if (matchCount <= 0) continue;
    const confidence = matchCount / Math.max(recognized.length, slotNames.length, 1);
    out.push({
      teamId: team.id,
      teamName: team.name,
      matchCount,
      totalRecognized: recognized.length,
      totalTeamSlots: slotNames.length,
      confidence,
    });
  }
  out.sort((a, b) =>
    b.confidence - a.confidence || b.matchCount - a.matchCount || (a.teamId < b.teamId ? -1 : 1),
  );
  return out;
}

/**
 * 合成首发面板我方侧的「显示口径」名（与 SlotChip 呈现同逻辑，批 3 协议优先）：
 * 视觉名在协议白名单内（或无白名单）⇒ 视觉名；否则协议名兜底。随机占位/全空 ⇒ 空串。
 *
 * 抽出为纯函数：匹配输入必须与用户看到的槽位名同口径，否则「自动匹配的队伍」与
 * 面板显示对不上（隐性口径分叉，L1-016）。
 */
export function myDisplayNames(
  myLineup: Array<{ name?: string; isRandom?: boolean }>,
  protocolMyNames?: string[],
): string[] {
  const trusted = protocolMyNames && protocolMyNames.length > 0 ? new Set(protocolMyNames) : null;
  return myLineup.map((p, i) => {
    const name = (p.name ?? '').trim();
    if (trusted && !(name.length > 0 && trusted.has(name))) {
      return (protocolMyNames?.[i] ?? '').trim();
    }
    return name;
  });
}
