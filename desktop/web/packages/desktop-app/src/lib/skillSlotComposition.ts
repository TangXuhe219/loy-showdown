/**
 * 技能格组合分配（ADR-363）——**纯函数，可单测**。
 *
 * 规格合成自三份用户裁定（每条出处见注释）：
 * - CORR-RECOG-035（2026-10-19，corrections_recognition_core.md）：
 *   真技能优先显示真技能，否则使用率最高，最后图鉴兜底；使用率只前 4，
 *   其余「高威力攻击≤2 + 防御≤1」作威胁/防御候选，不混入携带 4 技。
 * - 三页重构 §3.2（2026-10-28，规划_悬浮助手三页重构_v1）：3×3 九格 = 7 技 + 2 交互格；
 *   k（已观测数）收敛：k=0→4+3 / k=1→1+4+2 / k=2→2+3+2 / k=3→3+2+2；
 *   **2026-11-20 用户拍板推翻 k=4 折叠 → 全展**：已观测 ≤7 全占格（首领化 7 技不折叠），
 *   余格按「威胁保 ≥1、其余使用率」补位；只有 >7 才折进「＋N 更多」；
 *   随机技占格（已观测→随机 2~3→威胁压 1→使用率回填）；威胁组保 ≥1 防御。
 * - 11-12 局2 用户裁定（验收_用户清单_WIN-cand-8f49b29.md B1）：
 *   顺序 = ①实际携带 → ②使用率补位 → ③愿力冲击恒占最后一格（敌共鸣未揭示前一直在）。
 *
 * 合成取舍（已向用户声明）：同冲突取最新——顺序 = 携带 → 使用率 → 随机 → 威胁 → 愿力/额外
 * （最后格）；随机技位置按 11-12 的「携带→使用率」插在其后、威胁前（10-28 规划随机态
 * 样例把随机排在威胁前，与此一致）。
 *
 * 2026-11-21 用户裁定（ADR-377 G27-1「渐进配比」，取代 CORR-RECOG-060 的余格补位口径）：
 * - **常规精灵（上限 4 技）观测到 4 个**：携带面已完整 ⇒ 使用率/威胁「参考」不再成立，
 *   剩余格只保留 ①愿力（仍可能时恒占最后一格）②随机可能的技能（借用/取念/复写探测到的
 *   候选，见 `morphRandomCandidates.ts`）；不再补使用率/威胁。
 * - **7 技精灵（首领化）**：首领化只由共鸣「进化之力」触发，而一队只有一种共鸣魔法
 *   ⇒ 该队不可能同时带「愿力强化」⇒ 愿力格整体不参与；只剩 1 格（k=6）时该格只放随机候选。
 *
 * 纪律（L1-019）：各类输入**已去重**（调用方按名字去重）；本函数只分配不造数据；
 * 池不足 ⇒ 实际格数 < total（不留假格，调用方补空格保持网格）。
 *
 * ★ ADR-404 G+H（用户 2026-11-25，取代 11-12「愿力恒占最后一格」的**位置**口径）：技能区已是
 * 单列逐行 + 块内滚动，排在最后 = 滚到最下面才看得到。输出顺序改为
 * **携带 → 愿力 → 随机 → 使用率 → 威胁**（随机技只占 1 格 = 威胁最高一技，候选明细进二级卡）。
 * 各类的取舍与上限不变。
 */

export type SkillSlotKind = 'observed' | 'usage' | 'random' | 'threat' | 'extra';

export interface ComposedSlot<T> {
  item: T;
  kind: SkillSlotKind;
}

export interface ComposeSkillSlotsInput<T> {
  /** 已观测真技能（协议/带入/回合动态确认）；k = length。 */
  observed: readonly T[];
  /** 使用率常见（前 4，来源标签「本服%/参考」）。 */
  usage: readonly T[];
  /** 随机候选（↻；复写/巧变/借用/取念的随机池，未选择范围时可能为空）。 */
  random: readonly T[];
  /** 威胁候选（!；构造时已保 ≥1 防御/应对类）。 */
  threat: readonly T[];
  /** 愿力冲击 / 额外技（＋；恒占最后一格——11-12 裁定）。 */
  extra: readonly T[];
  /** 技能格上限（缺省 7；3×3 网格另 2 格是交互格）。 */
  total?: number;
  /**
   * ★ 2026-11-21（ADR-377 G27-1 用户裁定）：**该精灵的技能上限**（4 = 常规；
   * 7 = 首领化 7 技）。缺省 undefined ⇒ 旧行为（不区分上限，向后兼容旧调用/测试）。
   *
   * 只影响「面已完整」后的余格分配，不改变 k≤3 的收敛数字（4+3 / 1+4+2 / 2+3+2 / 3+2+2）：
   * - `k ≥ maxSkills`（面完整）：不再补使用率/威胁，余格只放随机候选（＋愿力，见下）；
   * - `maxSkills ≥ 7`：愿力格整体不参与（首领化 ⇒ 进化之力 ⇒ 该队不可能带愿力强化）；
   *   且余 1 格（k=6）时只放随机候选。
   */
  maxSkills?: number;
}

export interface ComposeSkillSlotsResult<T> {
  slots: ComposedSlot<T>[];
  /** 仅 k > total（超过格数上限）时折叠的剩余（「＋N 更多」）；其余情况为空。 */
  collapsed: T[];
}

export function composeSkillSlots<T>(input: ComposeSkillSlotsInput<T>): ComposeSkillSlotsResult<T> {
  const total = input.total ?? 7;
  const k = input.observed.length;

  // ★ 2026-11-20 用户拍板（**推翻** 10-28 的 k=4 折叠）：**全展**——已观测 ≤ 格数上限时
  // 全部占格。理由（用户原话）：「彩虹独角兽是白金独角兽首领化进化的精灵，能够获取额外
  // 的 3 个技能，这个时候就是 7 技能，这个时候折叠就不合适了；其他的精灵常规情况下就
  // 只有 4 个技能（+愿力）……最好还是全展」。只有超过上限（7）才折叠。
  if (k > total) {
    return {
      slots: input.observed.slice(0, total).map((item) => ({ item, kind: 'observed' as const })),
      collapsed: [
        ...input.observed.slice(total),
        ...input.random,
        ...input.threat,
        ...input.usage,
      ],
    };
  }
  const observed = input.observed.slice(0, k);
  const hasRandom = input.random.length > 0;
  // ── 2026-11-21 用户裁定（ADR-377 G27-1）：面完整后只留「愿力 + 随机可能」 ─────────
  // maxSkills 缺省 = 旧行为（不看上限）。
  const remaining = total - k;
  const faceComplete = input.maxSkills != null && k >= input.maxSkills;
  // 7 技精灵 = 首领化 = 进化之力（一队一种共鸣）⇒ 愿力强化不可能同时存在 ⇒ 愿力格不参与。
  const wishForbidden = input.maxSkills != null && input.maxSkills >= 7;
  // 7 技精灵只剩 1 格（k=6）⇒ 该格只放随机候选（用户原话：「剩余一个格子只展示可能的
  // 随机技能」）——不再让愿力占位格吃掉它。
  const randomOnlyLastCell = input.maxSkills != null && input.maxSkills >= 7 && remaining <= 1;
  // 11-12 裁定：愿力冲击恒占最后一格 ⇒ 先扣 1（格满时愿力让位；7 技精灵整体不参与）。
  const extraCount = wishForbidden
    ? 0
    : Math.min(1, input.extra.length, Math.max(0, remaining));
  if (faceComplete || randomOnlyLastCell) {
    // 面已完整 / 7 技余最后一格：**不补使用率/威胁**（参考候选在面完整后不再成立），
    // 余格按「随机候选 → 愿力（仅常规精灵且仍可能）」分配；上限 3 沿用 10-28 裁定
    // 「随机技占 2~3 格」。
    const content = Math.max(0, remaining - extraCount);
    const randomCount = Math.min(3, input.random.length, content);
    return {
      slots: [
        ...observed.map((item) => ({ item, kind: 'observed' as const })),
        ...input.extra.slice(0, extraCount).map((item) => ({ item, kind: 'extra' as const })),
        ...input.random.slice(0, randomCount).map((item) => ({ item, kind: 'random' as const })),
      ],
      collapsed: [],
    };
  }
  // k≤3 的收敛数字（10-28 与用户口述校验过：无愿力时 4+3 / 1+4+2 / 2+3+2 / 3+2+2 逐字
  // 成立）保留；k≥4（首领化 5~7 技）余格按「威胁有候选保 ≥1，其余给使用率」补位。
  // ★ ADR-404 G+H：随机只占 1 格时不再套用「随机 2~3 格」的旧配比（那会把省下的格留成空格），
  // 改走通用补位：使用率填满、威胁有候选保 ≥1。
  let content = Math.max(0, remaining - extraCount);
  const randomCount = Math.min(3, input.random.length, content);
  content -= randomCount;
  const legacyRatio = k <= 3 && randomCount !== 1;
  const usageBudget = legacyRatio
    ? (hasRandom ? 2 : (k === 0 ? 4 : k === 1 ? 4 : k === 2 ? 3 : 2))
    : Math.max(0, content - (input.threat.length > 0 ? 1 : 0));
  const threatBudget = legacyRatio ? (hasRandom ? 1 : (k === 0 ? 3 : 2)) : content;
  const usageCount = Math.min(usageBudget, content);
  const threatCount = Math.min(threatBudget, content - usageCount);

  // 顺序 = 携带 → 愿力 → 随机 → 使用率 → 威胁（见文件头 ADR-404 G+H 注）。
  const slots: ComposedSlot<T>[] = [
    ...observed.map((item) => ({ item, kind: 'observed' as const })),
    ...input.extra.slice(0, extraCount).map((item) => ({ item, kind: 'extra' as const })),
    ...input.random.slice(0, randomCount).map((item) => ({ item, kind: 'random' as const })),
    ...input.usage.slice(0, usageCount).map((item) => ({ item, kind: 'usage' as const })),
    ...input.threat.slice(0, threatCount).map((item) => ({ item, kind: 'threat' as const })),
  ];
  return { slots, collapsed: [] };
}

// ── ADR-364：号位序（协议 f25 槽）——引擎传动序是推断，协议槽值是真值 ──────────

export interface DynSkillSlotEntry {
  skillId: number;
  slot: number | null;
}

/**
 * 动态技能栏（含变形技历史追加）→「技能 id → 最终槽位」。
 *
 * 变形技语义（morphSkillSlots 同源）：变形槽每回合被**当前随机到的技能替换**，
 * 且追加在列表**末尾**（结构性事实）⇒ 同槽多条时**后者覆盖**（= 最新 roll）。
 */
export function pickLatestSlotPerSkill(dyns: readonly DynSkillSlotEntry[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const d of dyns) {
    if (!(d.skillId > 0) || typeof d.slot !== 'number') continue;
    out.set(d.skillId, d.slot); // 列表按追加序 ⇒ 后者 = 最新
  }
  return out;
}

/**
 * 按协议槽位排序（游戏真实号位序）。
 *
 * - `slotOf(item)` 给出该技能的协议槽位（undefined = 协议无此技能）；
 * - 有槽位的按槽升序（同槽保持原相对序）；**无槽位的保持原相对序排在最后**（不猜）。
 */
export function sortByProtocolSlots<T>(
  items: readonly T[],
  slotOf: (item: T) => number | undefined,
): T[] {
  const keyed = items.map((item, i) => ({ item, i, slot: slotOf(item) }));
  keyed.sort((a, b) => {
    if (a.slot != null && b.slot != null) return a.slot - b.slot || a.i - b.i;
    if (a.slot != null) return -1;
    if (b.slot != null) return 1;
    return a.i - b.i;
  });
  return keyed.map((k) => k.item);
}
