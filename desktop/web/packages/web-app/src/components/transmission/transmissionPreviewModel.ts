/**
 * 传动预览纯逻辑（2026-11-25 ADR-408 AD-1）
 *
 * 只做「能不能渲染 + 摘要怎么读 + 怎么组装入参」这类**展示判定**，不含任何传动算法：
 * 位置变化结果一律来自引擎导出 `battle_transmission_simulate`（ADR-335 单点，
 * L1-003 / L1-016），本文件只消费其返回值 `lastChangedRound`。
 *
 * 独立成纯 .ts 是为了能被 node 单测直接引入（组件文件是 .tsx，测试环境不做 JSX 编译）。
 */

/** 传动预览所需的最小技能形状（SkillEntry 结构子集；测试可用字面量构造）。 */
export interface TransmissionPreviewSkill {
  name: string;
  transmission: number;
}

/** 摘要行键：无变化时用 stable 键，有变化时用插值键（回合数由引擎给）。 */
export type TransmissionPreviewSummary =
  | { kind: 'stable'; transmissionCount: number }
  | { kind: 'changed'; transmissionCount: number; round: number };

/**
 * 配队编辑技能 tab 是否该渲染传动预览区块（ADR-408 AD-1 触发条件）。
 *
 * 当前实现口径（与工具页「4 槽全满才自动计算」一致）：
 * - 技能不足 4 个（槽未满）→ false；
 * - 4 槽有任一技能缺失（目录未就绪 / id 查不到）→ false（不猜传动值）；
 * - 4 个技能全都在且**至少一个**传动值 > 0 → true；
 * - 全无传动 → false（整块不渲染，不发引擎请求）。
 */
export function shouldShowTransmissionPreview(
  skills: Array<TransmissionPreviewSkill | null | undefined>,
): boolean {
  if (skills.length !== 4) return false;
  const filled = skills.filter((s): s is TransmissionPreviewSkill => Boolean(s));
  if (filled.length !== 4) return false;
  return filled.some((s) => s.transmission > 0);
}

/** 摘要口径：带传动技能数 + 末次变化回合（`lastChangedRound == 0` = 全程排列不变）。 */
export function summarizeTransmissionPreview(
  skills: Array<TransmissionPreviewSkill | null | undefined>,
  lastChangedRound: number,
): TransmissionPreviewSummary {
  const transmissionCount = skills.filter((s) => (s?.transmission ?? 0) > 0).length;
  if (lastChangedRound <= 0) return { kind: 'stable', transmissionCount };
  return { kind: 'changed', transmissionCount, round: lastChangedRound };
}

/** 引擎入参：按**槽序**排列的传动值与技能名（引擎按位置轮换，顺序即语义）。 */
export interface TransmissionSimulateArgs {
  values: number[];
  names: string[];
}

/**
 * 构造 `battle_transmission_simulate` 入参（按槽位 1→4 顺序）。
 *
 * 当前实际实现效果：
 * - 顺序 = 传入数组顺序（配队技能槽 1~4 / 工具页槽位 1~4）；拖动排序后数组顺序变化
 *   ⇒ 入参变化 ⇒ 表格重算（用户 2026-11-28 口径：「拖动排序完技能传动的表就要变动」）；
 * - 空槽（null / undefined）按传动 0 / 空名占位，不缺项（调用方
 *   `shouldShowTransmissionPreview` 已保证 4 槽全满才走这里，占位只是防御）；
 * - 本函数不查表、不推断、不重排（L1-003：传动语义只在引擎）。
 */
export function buildTransmissionSimulateArgs(
  skills: Array<TransmissionPreviewSkill | null | undefined>,
): TransmissionSimulateArgs {
  return {
    values: skills.map((s) => s?.transmission ?? 0),
    names: skills.map((s) => s?.name ?? ''),
  };
}
