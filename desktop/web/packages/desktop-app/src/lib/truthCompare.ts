/**
 * ADR-264 D1：真相比对金丝雀（truth-vs-legacy 只读对拍）——**适配层**。
 *
 * ## 解决什么问题
 * ADR-260 已落 Rust `BattleTruth` reducer + 快照（`getTruthActive` / `truthTurnAtMs` /
 * `getTruthSkillFace`），但十本账（`activePetOverride` / `activeDynamicSkills` / 显示回合号）
 * 仍在跑。ADR-260:152 的退役条件是「对账 diff=0 后删」——**此前没有任何实现手段**，
 * 「能不能安全删」只能靠人读日志猜。本模块把该条件变成可量化证据。
 *
 * ## 借鉴自哪里（只学机制，不搬码）
 * 青空 Windows 的 shadow session（`docs/研究_同类工具助手全案_20261104.md` §1.3）：每次 Build
 * 前把输入发给独立内核重算，逐字段 diff `{path, page, shadow}` 落盘，相同签名跳发。
 *
 * ## 与同类工具的刻意差异
 * 同类工具 mismatch 时做 owner 接管（页面停算、独立计算器出数）。我方**只告警不接管**：
 * 真源在 Rust（L1-018），接管无必要；本模块只产出「可比覆盖率 + 分歧清单」供退役批决策。
 *
 * ## 边界（不改任何显示）
 * - 只读：仅调既有 getter，**不写**账本、不参与渲染；
 * - 有界：每局最多 `MAX_LOGS_PER_BATTLE` 行，相同（legacy,truth）对只记一次；
 * - 降级：非 Tauri / 旧壳（getter 返回 null）⇒ 静默跳过，不计入分母。
 *
 * 纯计数/去重/汇总逻辑在 [`truthCompareCore`](./truthCompareCore.ts)（零依赖，可单测）。
 */

import { diagLog } from './assistantCapture';
import {
  getProtocolBattleEpoch,
  getTruthActive,
  getTruthActiveInfo,
  getTruthSkillFace,
  truthTurnAtMs,
} from './protocolTruthFeed';
import {
  createDiffTracker,
  type DiffSnapshot,
  type TruthDiffSurface,
} from './truthCompareCore';

export type { TruthDiffRecord, TruthDiffSurface } from './truthCompareCore';
export { normalizeForCompare } from './truthCompareCore';

/** 每局日志上限（防日志膨胀；计数不受此限）。 */
const MAX_LOGS_PER_BATTLE = 50;

const tracker = createDiffTracker({ maxLogs: MAX_LOGS_PER_BATTLE });

/** 当前局 epoch 变化 ⇒ 重置（跨局不累计，防「上局残留」污染退役判据）。 */
function ensureEpoch(): void {
  let epoch = 0;
  try {
    epoch = getProtocolBattleEpoch();
  } catch {
    epoch = 0;
  }
  tracker.setEpoch(epoch);
}

/** 记录一次比对（统一入口：去重 → 计数 → 有界落日志）。 */
function record(surface: TruthDiffSurface, field: string, legacy: string, truth: string): void {
  ensureEpoch();
  const r = tracker.note(surface, field, legacy, truth);
  if (r.logLine) diagLog('truth-diff', r.logLine);
}

/**
 * 回合对拍（**收束时刻口径**，2026-11-04 修正）。
 *
 * 旧实现（`noteTruthDiffSurfaces` 里的 turn 段）拿「当前时刻」的显示回合 vs truth 当前回合，
 * 而换回合必然一边先动一边后动 ⇒ 每个边界都会产生一次假分歧（实机 15/29 里大部分是这种），
 * 直接污染「能否退役十本账」的判断。
 *
 * 现口径：**用闭合回合号 + 该回合收束时刻**问 truth——truth 在那一刻观测到的回合号
 * 应与闭合回合一致；这才是「两个账本对同一事件的结论是否相同」。
 *
 * @param round 已闭合的回合号（`roundNoAfterIncrement`）
 * @param atMs  收束时刻（ms）
 */
export function noteTruthDiffTurnAtClose(round: number, atMs: number): void {
  if (!Number.isFinite(round) || round <= 0) return;
  const truthTurn = truthTurnAtMs(atMs);
  if (truthTurn == null || truthTurn <= 0) return; // truth 无观测 ⇒ 不可比（不计分母）
  record('turn', 'turn@close', String(round), String(truthTurn));
}

/**
 * 出战 / 技能面对拍（mirror 构建处调用一次）。
 *
 * @param legacyActive 双侧 legacy 出战名（`dto.my/enemy.activeName`）
 * @param legacySkill  双侧 legacy 动态技能栏（`getProtocolActiveDynamicSkills`）
 */
export function noteTruthDiffSurfaces(input: {
  legacyActive: { my?: string; enemy?: string };
  legacySkill: {
    my: { name: string; ids: number[] };
    enemy: { name: string; ids: number[] };
  };
}): void {
  // ② 出战：legacy 账本 vs truth 仲裁（truth 未 confirmed ⇒ null ⇒ 不可比）
  for (const side of ['my', 'enemy'] as const) {
    const legacy = input.legacyActive[side] ?? '';
    const truth = getTruthActive(side);
    if (legacy && truth) record('active', `active.${side}`, legacy, truth);
  }

  // ③ 技能面：legacy 动态栏 vs truth 一宠一本账（ADR-454：只按 (side, cluster)，不按名）
  for (const side of ['my', 'enemy'] as const) {
    const legacy = input.legacySkill[side];
    if (!legacy?.name || legacy.ids.length === 0) continue;
    const cluster = getTruthActiveInfo(side)?.cluster ?? null;
    if (cluster == null) continue; // 真值无簇 ⇒ 不可比（不按名回落）
    const truth = getTruthSkillFace(side, cluster);
    if (!truth || truth.length === 0) continue;
    const fmt = (ids: number[]): string =>
      `${legacy.name}:${[...ids].sort((a, b) => a - b).join('/')}`;
    record('skillFace', `skillFace.${side}`, fmt(legacy.ids), fmt(truth));
  }
}

/**
 * **通用对拍记录口**（2026-11-13 局6 · 批5）。
 *
 * 供 mirror 等「同时持有协议真值与显示值」的地方直接喂一条对拍，共用同一个 tracker
 * （同一个汇总行 / 同一份覆盖率）——禁止另造第二套统计（L1-016）。
 * 只在两侧都非空时才记录（任一侧缺席 = 不可比，不是"一致"）。
 */
export function recordTruthDiff(
  surface: TruthDiffSurface,
  field: string,
  legacy: string,
  truth: string,
): void {
  if (!legacy || !truth) return;
  record(surface, field, legacy, truth);
}

/**
 * 汇总行（结算/停止收尾落 `[verify]`）：**必带可比覆盖率**——
 * `diff=0` 若无覆盖率背书，就不是「一致」而是「没比」（L1-019）。
 */
export function truthDiffSummaryLine(): string {
  ensureEpoch();
  return tracker.summary();
}

/** 只读快照（诊断 dump / 单测用）。 */
export function truthDiffStats(): DiffSnapshot {
  ensureEpoch();
  return tracker.snapshot();
}

/** 单测/跨局手动重置（生产不调用：epoch 变化自动重置）。 */
export function resetTruthDiffForTest(): void {
  ensureEpoch();
  tracker.reset();
}
