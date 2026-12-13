/**
 * ADR-474 D8：建议载荷的诊断读数——纯函数，零依赖，**不进展示 DTO**。
 *
 * 当前实际实现效果：
 * - `readAdviceBest(raw)` 从 wasm `session_advice()` 的原始 JSON 里读三项：
 *   `simulations`（本次搜索的模拟数）、`bestVisits`（首选动作的根层访问数）、
 *   `bestQ`（首选动作的平均回报 Q，原始值）。
 * - 首选动作行只在 `actions` 行数组里按 `action_id` 找（每行自带主键）。**不**回落到
 *   `action_visits` / `action_win_rates`：那两张表以**展示名**为键，与 `action_id` 不是
 *   一套键空间（明/暗分支、共鸣组合还会撞名）——拿主键去查永远查空，日志会恒打印 `-`。
 * - `bestQ` 是原始 Q：样本不足时也非空。它与展示用的 `display_win_rate`（样本不足为
 *   null）不是一回事——诊断要看的正是各动作 Q 的区分度，所以这里不套展示口径。
 * - 载荷缺项 / 行里字段不是有限数值 / JSON 解析失败 ⇒ 对应项 null（不编 0，L1-019）。
 *
 * ✅ 符合 L1-003（纯逻辑、UI 无关）、L2-004（可脱离 wasm / Tauri 单测）、L1-019（缺项如实留空）
 */

export interface AdviceBestReadout {
  /** 本次搜索的 MCTS 迭代数；未跑真实搜索 / 载荷缺项 ⇒ null。 */
  simulations: number | null;
  /** 首选动作的根层访问数；找不到首选行 ⇒ null。 */
  bestVisits: number | null;
  /** 首选动作的平均回报 Q（原始值）；找不到首选行 ⇒ null。 */
  bestQ: number | null;
}

const finiteOrNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

export function readAdviceBest(raw: string | null | undefined): AdviceBestReadout {
  const none: AdviceBestReadout = { simulations: null, bestVisits: null, bestQ: null };
  if (!raw) return none;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return none;
  }
  const my = (parsed as { my_recommendation?: unknown } | null)?.my_recommendation;
  if (!my || typeof my !== 'object') return none;
  const rec = my as {
    simulations?: unknown;
    action_id?: unknown;
    actions?: unknown;
  };
  const simulations = finiteOrNull(rec.simulations);
  const rows = Array.isArray(rec.actions) ? rec.actions : [];
  const bestId = typeof rec.action_id === 'string' ? rec.action_id : '';
  // 没有推荐主键（载荷无推荐）就不取行：取「Q 最高的那一行」冒充首选会误导读日志的人。
  const bestRow = bestId
    ? (rows.find(
        (r): r is { action_id?: unknown; visits?: unknown; win_rate?: unknown } =>
          !!r && typeof r === 'object' && (r as { action_id?: unknown }).action_id === bestId,
      ) ?? null)
    : null;
  return {
    simulations,
    bestVisits: finiteOrNull(bestRow?.visits),
    bestQ: finiteOrNull(bestRow?.win_rate),
  };
}
