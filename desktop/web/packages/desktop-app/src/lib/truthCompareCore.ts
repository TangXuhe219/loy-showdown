/**
 * ADR-264 D1 纯核心：真相比对计数/去重/汇总（**零依赖、零 IO**）。
 *
 * 为什么单独一个文件：desktop-app 无 TS 测试运行器（web-app 用 `node --test` + 解析钩子），
 * 而 `truthCompare.ts` 要 import 协议 feed（Tauri 依赖，裸 Node 跑不起来）。把可测逻辑
 * 收在这里 ⇒ 用 Node 原生类型擦除即可单测（L2-004：核心逻辑可脱离平台独立单测）。
 *
 * 语义契约：
 * - 任一侧为空 ⇒ **不可比**（不计入分母，也不算分歧——「没有证据」不等于「一致」）；
 * - 同一 `(surface, field)` 的同一对 `(legacy, truth)` 只计一次（去重，防高频构建灌水）；
 * - 计数不受日志上限影响（日志有界，证据无界）；
 * - 名字归一只做**展示口径**（去形态括注/空白），不做同族容错 —— 分歧要看得见。
 */

// 2026-11-13 局6（批5）：新增 roster（6 槽名单）/ board（号位-传动序）两个对拍面——
// 这两处过去完全没有机械对拍，全靠用户打一局人眼发现（「敌方全未」「号位多传动一回合」）。
export type TruthDiffSurface = 'turn' | 'active' | 'skillFace' | 'roster' | 'board';

export interface TruthDiffRecord {
  surface: TruthDiffSurface;
  /** 面内细分字段（如 `active.my`）。 */
  field: string;
  legacy: string;
  truth: string;
}

export interface SurfaceStat {
  /** 参与比对且两边都有值的次数（分母）。 */
  compared: number;
  /** 分歧次数（分子）。 */
  mismatch: number;
}

export interface DiffSnapshot {
  stats: Record<TruthDiffSurface, SurfaceStat>;
  logs: number;
  samples: TruthDiffRecord[];
  epoch: number;
}

export interface NoteResult {
  /** 是否计入本次比对（false = 任一侧空 或 重复对）。 */
  counted: boolean;
  /** 是否分歧（仅 counted 时有意义）。 */
  mismatch: boolean;
  /** 需要落日志时的行文本（null = 不落）。 */
  logLine: string | null;
}

const SURFACES: TruthDiffSurface[] = ['turn', 'active', 'skillFace', 'roster', 'board'];
const DEFAULT_LABELS: Record<TruthDiffSurface, string> = {
  turn: '回合',
  active: '出战',
  skillFace: '技能面',
  roster: '名单',
  board: '号位',
};

/** 名字归一（去形态括注/空白）——只做展示口径归一，不做同族容错。 */
export function normalizeForCompare(name: string | null | undefined): string {
  return String(name ?? '')
    .replace(/（.*?）/g, '')
    .replace(/\(.*?\)/g, '')
    .trim();
}

export interface DiffTracker {
  /** 记一次比对；返回是否计数/是否分歧/是否需要落日志。 */
  note(surface: TruthDiffSurface, field: string, legacy: string, truth: string): NoteResult;
  /** 换局（epoch 变化）⇒ 全部清零。同值幂等。 */
  setEpoch(epoch: number): void;
  /** 汇总行（必带可比覆盖率：diff=0 无覆盖不构成一致证据）。 */
  summary(): string;
  /** 只读快照。 */
  snapshot(): DiffSnapshot;
  /** 手动清空（保留 epoch；单测用）。 */
  reset(): void;
}

export function createDiffTracker(opts?: {
  maxLogs?: number;
  maxSamples?: number;
  labels?: Partial<Record<TruthDiffSurface, string>>;
}): DiffTracker {
  const maxLogs = opts?.maxLogs ?? 50;
  const maxSamples = opts?.maxSamples ?? 8;
  const labels = { ...DEFAULT_LABELS, ...(opts?.labels ?? {}) };

  let epoch = -1;
  let logs = 0;
  const stats: Record<TruthDiffSurface, SurfaceStat> = {
    turn: { compared: 0, mismatch: 0 },
    active: { compared: 0, mismatch: 0 },
    skillFace: { compared: 0, mismatch: 0 },
    roster: { compared: 0, mismatch: 0 },
    board: { compared: 0, mismatch: 0 },
  };
  const lastSig = new Map<string, string>();
  const samples: TruthDiffRecord[] = [];

  const clear = (keepEpoch: number): void => {
    epoch = keepEpoch;
    logs = 0;
    for (const s of SURFACES) {
      stats[s].compared = 0;
      stats[s].mismatch = 0;
    }
    lastSig.clear();
    samples.length = 0;
  };

  return {
    note(surface, field, legacy, truth) {
      if (!legacy || !truth) return { counted: false, mismatch: false, logLine: null };
      const sig = `${legacy}\u0000${truth}`;
      const key = `${surface}|${field}`;
      if (lastSig.get(key) === sig) return { counted: false, mismatch: false, logLine: null };
      lastSig.set(key, sig);

      const st = stats[surface];
      st.compared += 1;
      if (normalizeForCompare(legacy) === normalizeForCompare(truth)) {
        return { counted: true, mismatch: false, logLine: null };
      }
      st.mismatch += 1;
      if (samples.length < maxSamples) samples.push({ surface, field, legacy, truth });
      if (logs >= maxLogs) return { counted: true, mismatch: true, logLine: null };
      logs += 1;
      return {
        counted: true,
        mismatch: true,
        logLine: `[${surface}] ${field} legacy=「${legacy}」 truth=「${truth}」（只读对拍，不改显示）`,
      };
    },

    setEpoch(next) {
      if (next !== epoch) clear(next);
    },

    summary() {
      const parts = SURFACES.map((s) => `${labels[s]} ${stats[s].mismatch}/${stats[s].compared}`);
      const sample = samples
        .slice(0, 4)
        .map((r) => `${r.field}「${r.legacy}」vs「${r.truth}」`)
        .join('；');
      const coverage =
        stats.turn.compared + stats.active.compared + stats.skillFace.compared === 0
          ? '（无可比样本 ⇒ 本轮不构成退役证据）'
          : `；样例：${sample || '（无分歧）'}`;
      const capped = logs >= maxLogs ? '（已达上限，后续仅计数）' : '';
      return `真相比对（ADR-264 D1）：分歧/可比 = ${parts.join('、')}${coverage}；日志 ${logs}/${maxLogs}${capped}`;
    },

    snapshot() {
      const copy = {} as Record<TruthDiffSurface, SurfaceStat>;
      for (const s of SURFACES) copy[s] = { ...stats[s] };
      return { stats: copy, logs, samples: samples.map((r) => ({ ...r })), epoch };
    },

    reset() {
      clear(epoch);
    },
  };
}
