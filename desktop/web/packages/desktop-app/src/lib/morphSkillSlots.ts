/**
 * 变形技槽位折叠（借用/复写/取念 · 2026-11-10 用户报障）。
 *
 * 游戏语义（用户原话）：
 * 「随机到的技能会直接替换借用这个技能槽位……除了借用以外的技能是固定的，
 * 其他的技能随机到之后就会替换掉借用的技能槽，而且在场的每回合都会变」
 *
 * 即：携带面 = 固定技 ×3 + 变形技（占一个槽）；变形槽每回合被**当前随机到的技能替换**。
 *
 * 报障形态：creature 动态技能栏随战斗**增长**（历史随机技都留在列表里往下占槽），
 * 且变形技本体（「借用」）恒占一槽——展示层照单全收 ⇒ 槽位越滚越多。
 * 本模块把任意技能 id 列表折叠回「固定技 + 至多 1 个当前随机技（占变形槽）」。
 *
 * 纯函数、零依赖（可 node --test 单测；接线点在 protocolTruthFeed.ts）。
 */

/** 变形技 id（ADR-257 D4，与 protocolTruthFeed 的 SKILL_MORPH_NAMES 同源）。 */
export const MORPH_SKILL_IDS: ReadonlySet<number> = new Set([7020840, 7020860, 7020850]); // 借用/复写/取念

/**
 * 折叠动态技能列表。
 *
 * @param ids          当前帧的动态技能 id 列表（可能含历史随机技、变形技本体）
 * @param carriedIds   该宠**已确认携带面**（f12/f25，含变形技本体；null/空 = 无确认面，
 *                     原样返回——没有携带面就无法区分固定/随机，不猜，L1-019）
 * @param latestRandomId 已观测到的**最新**随机技 id（施放观测 / 帧间差分；缺省 = 未知）
 * @returns 折叠后的展示 id 列表（≤4；固定技保持原相对顺序）
 *
 * 规则：
 * 1. **只有携带面在场且含变形技才折叠**（确认的变形证据）；携带面缺席 ⇒ 原样返回
 *    （无法区分固定/随机，不猜，L1-019——即使列表里出现借用 id 也不折）；
 * 2. 固定技 = 列表 ∩ 携带面（剔除变形技本体）；
 * 3. 变形槽 = latestRandomId（若在列表中）；缺省取列表里**最后一个**非携带非变形技
 *    （wire 列表按出现序增长，最新随机技在末尾——这是结构性事实，不是猜测）；
 * 4. 两者都缺 ⇒ 保留变形技本体当占位（「借用」本身先上屏，首帧未随机时诚实呈现）；
 * 5. 截断保护：有变形槽时固定技最多保 3（4 槽 = 3 固定 + 1 变形），**宁可挤固定技
 *    也不挤最新随机技**——旧版 slice(0,4) 会把追加在末尾的随机技截掉，正好复现报障。
 */
export function collapseMorphSkillList(
  ids: readonly number[],
  carriedIds: readonly number[] | null | undefined,
  latestRandomId?: number | null,
): number[] {
  const carried = carriedIds ?? [];
  const carriedHasMorph = carried.some((id) => MORPH_SKILL_IDS.has(id));
  if (carried.length === 0 || !carriedHasMorph) return [...ids];

  const fixed = ids.filter((id) => carried.includes(id) && !MORPH_SKILL_IDS.has(id));
  const randoms = ids.filter((id) => !carried.includes(id) && !MORPH_SKILL_IDS.has(id));
  const morphInList = ids.find((id) => MORPH_SKILL_IDS.has(id));

  let morphSlot: number | undefined;
  if (latestRandomId != null && ids.includes(latestRandomId) && !carried.includes(latestRandomId)) {
    morphSlot = latestRandomId;
  } else if (randoms.length > 0) {
    morphSlot = randoms[randoms.length - 1];
  } else if (morphInList != null) {
    morphSlot = morphInList;
  }

  const fixedCapped = fixed.slice(0, morphSlot != null ? 3 : 4);
  const out = [...fixedCapped, ...(morphSlot != null ? [morphSlot] : [])];
  return [...new Set(out)].slice(0, 4);
}

/** 变形槽定位结果：变形技本体 + 当前随机结果（缺省 = 本帧尚未随机/未观测）。 */
export interface MorphSlotInfo {
  /** 变形技本体 id（借用/复写/取念，来自**已确认携带面**）。 */
  morphId: number;
  /** 当前随机到的技能 id（= 动态栏里最后一个非携带非变形技；null = 本帧未带随机结果）。 */
  rollId: number | null;
}

/**
 * 定位变形槽（ADR-377 G27-2 呈现补丁，2026-11-21）。
 *
 * 用途：面板把「变形技本回合随机到的队友技能」当普通携带技上屏 ⇒ 用户读作跨宠串污染
 * （实机：深蓝鲸携带「借用」随机到裘卡的毒囊，用户报「为什么面板上会有毒囊」）。
 * 本函数给出「哪一格是变形来的、来源是哪个变形技」，供呈现层标注来源（不改任何真值）。
 *
 * 规则与 `collapseMorphSkillList` 同源（不另造口径）：
 * - 携带面缺席/不含变形技 ⇒ null（无变形证据，不猜，L1-019）；
 * - 随机结果 = 列表里**最后一个**非携带非变形技（wire 列表追加序 = 时间序，结构性事实）；
 * - 动态栏只有变形技本体 ⇒ rollId=null（「未抽到」与「抽到但没下发」都不冒充）。
 */
export function morphSlotOf(
  ids: readonly number[],
  carriedIds: readonly number[] | null | undefined,
): MorphSlotInfo | null {
  const carried = carriedIds ?? [];
  const morphId = carried.find((id) => MORPH_SKILL_IDS.has(id));
  if (morphId == null) return null;
  const randoms = ids.filter((id) => !carried.includes(id) && !MORPH_SKILL_IDS.has(id));
  return { morphId, rollId: randoms.length > 0 ? randoms[randoms.length - 1] : null };
}

/**
 * 施放技是否属于该宠携带面（**含应对变体**）——施放行「（借用变形）」标注的判据。
 *
 * 2026-11-21 实机（ADR-377 G27-2 附带根修）：`应对！X` 是 X 的应对触发形态，id = X.id+1
 * （实测 7120090 毒囊→7120091 应对！毒囊、7180210 等价交换→7180211 应对！等价交换），
 * 旧判据只比 id 全等 ⇒ 正常携带技的应对形态被误标成「（借用变形）」。此处按**去「应对！」
 * 前缀名**比对（nameOf 注入技能名表，便于单测；名字为空时不猜，退化为 id 全等）。
 */
export function castMatchesCarried(
  equippedIds: readonly number[],
  skillId: number,
  nameOf: (id: number) => string,
): boolean {
  if (equippedIds.includes(skillId)) return true;
  const base = (id: number): string => (nameOf(id) ?? '').trim().replace(/^应对！/, '');
  const baseCast = base(skillId);
  if (!baseCast) return false;
  return equippedIds.some((id) => {
    const b = base(id);
    return b !== '' && b === baseCast;
  });
}

/**
 * 携带面变形槽替换：携带面本身含变形技本体时（f25 静态列出「借用」），
 * 展示时把该槽替换为已观测的最新随机技（未观测则保留本体占位）。
 */
export function replaceMorphSlotInCarried(
  carriedIds: readonly number[],
  latestRandomId?: number | null,
): number[] {
  const hasMorph = carriedIds.some((id) => MORPH_SKILL_IDS.has(id));
  if (!hasMorph) return [...carriedIds];
  if (latestRandomId == null || carriedIds.includes(latestRandomId)) return [...carriedIds];
  return carriedIds.map((id) => (MORPH_SKILL_IDS.has(id) ? latestRandomId : id));
}
