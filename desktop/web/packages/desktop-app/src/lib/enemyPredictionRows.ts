/**
 * 2026-12-23 命中素材批（用户拍板）：军师敌方预测的观测落盘（观测，非训练）。
 *
 * 数据流（append-only 双行，`enemy_prediction_rows.jsonl`，Rust 闸校验）：
 * - predict 行：军师建议到达（含敌方预测 top-K）时落——键 (session, seq, turn)；
 * - actual 行：决策点的**下一回合收束**（RoundCloseInfo.enemy = 敌方实际动作；与偏好对
 *   D6 同口径 `round === protoRound + 1`）时落，hit_top1 由内存 pending 预测算好随行带
 *   （对账省 join）。
 *
 * 红线（ADR-140/179 observed）：敌方实际动作只作评估真值/教师标签，不进学生输入
 * 特征；本模块只落盘观测，不参与任何建议计算（L1-019）。
 *
 * 纯逻辑（pending 匹配 / hit 判定）与 IO（invoke）分离——纯逻辑可在 node:test
 * 直接加载（同 declaredTraitSeed 口径的模块化纪律）。
 */
import type { RoundCloseInfo } from './protocolTruthFeed';

/** 军师敌方预测条目（assistantAdviceBlocks 解析保留的结构化形态）。 */
export interface EnemyPredictionEntry {
  actionId: string;
  name: string;
  probability: number;
}

/** 内存 pending：决策点 → 预测快照（actual 到达前留存）。 */
interface PendingPrediction {
  session: string;
  seq: number;
  turn: number;
  /** 建议落行时的协议回合号（配对窗口 = protoRound + 1，与偏好对同口径；null = 未知）。 */
  protoRound: number | null;
  fp: string | null;
  ts: number;
  predictions: EnemyPredictionEntry[];
}

/** 纯逻辑可测核（IO 注入；生产走 Tauri invoke，测试收集行）。 */
export interface PredictionRowIo {
  nowMs(): number;
  readSessionId(): string;
  /** 当前协议回合号（getProtocolTruth().roundNo；配对窗口用）。 */
  readProtocolRound(): number | null;
  appendRow(rowJson: string): void;
}

const pending: PendingPrediction[] = [];
let io: PredictionRowIo | null = null;
/** 已落 predict 行的决策点键（去重：同点多次建议刷新只落首行）。 */
const emitted = new Set<string>();

/** 安装 IO（主窗启动时；测试注入收集器）。 */
export function installPredictionRowIo(impl: PredictionRowIo): void {
  io = impl;
}

/** 局/会话重置清（mirror 新局边界调用）。 */
export function resetPredictionRows(): void {
  pending.length = 0;
  emitted.clear();
}

function keyOf(session: string, seq: number): string {
  return `${session}#${seq}`;
}

/**
 * 纯逻辑：actual 动作对预测 top-K 的命中判定。
 * - hit_top1 = 实际 action_id === 预测首位 action_id；
 * - hit_rank = 在 top-K 中的名次（1 起；未入列 = null）。
 */
export function hitRankOf(
  predictions: EnemyPredictionEntry[],
  actualActionId: string | null | undefined,
): { hitTop1: boolean; hitRank: number | null } {
  if (!actualActionId) return { hitTop1: false, hitRank: null };
  const idx = predictions.findIndex((p) => p.actionId === actualActionId);
  return { hitTop1: idx === 0, hitRank: idx >= 0 ? idx + 1 : null };
}

/**
 * 军师建议到达：登记预测（去重后落 predict 行 + 内存 pending 等收束回填）。
 * advice 的结构化预测由 assistantAdviceBlocks.enemyPredictions 提供（可缺省 = 不落）。
 */
export function noteAdvicePredictions(advice: {
  enemyPredictions?: EnemyPredictionEntry[] | null;
  decisionSeq?: number | null;
  decisionTurn?: number | null;
  decisionIdentityFingerprint?: string | null;
}): void {
  const preds = advice.enemyPredictions;
  if (!io || !preds || preds.length === 0) return;
  const seq = advice.decisionSeq;
  const turn = advice.decisionTurn;
  if (typeof seq !== 'number' || typeof turn !== 'number') return;
  const session = io.readSessionId();
  const key = keyOf(session, seq);
  if (emitted.has(key)) return; // 同决策点刷新不重复落行
  emitted.add(key);
  const ts = io.nowMs();
  const protoRound = io.readProtocolRound();
  pending.push({
    session,
    seq,
    turn,
    protoRound,
    fp: advice.decisionIdentityFingerprint ?? null,
    ts,
    predictions: preds,
  });
  if (pending.length > 64) pending.shift(); // 上界防泄漏（正常远小于此）
  io.appendRow(
    JSON.stringify({
      ts,
      session,
      seq,
      turn,
      proto_round: protoRound,
      fp: advice.decisionIdentityFingerprint ?? null,
      kind: 'predict',
      source: 'advisor',
      predictions: preds.map((p) => ({
        action_id: p.actionId,
        name: p.name,
        probability: p.probability,
      })),
    }),
  );
}

/**
 * 回合收束：敌方实际动作回填（落 actual 行 + hit）。
 * 配对口径与偏好对（advisorLlmPipeline D6）同源：**动作属于决策点下一回合的收束**
 * （`info.round === protoRound + 1`）；protoRound 未知时退「最近一条 pending」。
 * 过期 pending（错过下一回合窗口）直接丢弃——不猜、不留半行（L1-019）。
 * actual 由调用方从 ProtocolActionLine 归一（技能/换人 → 引擎 action_id 空间；归一
 * 失败 = 不落行）。
 */
export function noteRoundCloseEnemy(
  info: RoundCloseInfo,
  actionOf: (line: RoundCloseInfo['enemy'][number]) => { actionId: string; name: string } | null,
): void {
  if (!io || pending.length === 0) return;
  const actualLine = info.enemy[0];
  if (!actualLine) return;
  const actual = actionOf(actualLine);
  if (!actual) return;
  // 过期 pending：错过「下一回合」窗口的预测不再回填（对账脚本按缺 actual 行计缺口）。
  for (let i = pending.length - 1; i >= 0; i--) {
    const pr = pending[i].protoRound;
    if (pr != null && info.round > pr + 1) pending.splice(i, 1);
  }
  let idx = -1;
  for (let i = pending.length - 1; i >= 0; i--) {
    const pr = pending[i].protoRound;
    if (pr != null ? pr + 1 === info.round : true) {
      idx = i;
      break;
    }
  }
  if (idx < 0) return;
  const [p] = pending.splice(idx, 1);
  const { hitTop1, hitRank } = hitRankOf(p.predictions, actual.actionId);
  io.appendRow(
    JSON.stringify({
      ts: io.nowMs(),
      session: p.session,
      seq: p.seq,
      turn: p.turn,
      proto_round: p.protoRound,
      fp: p.fp,
      kind: 'actual',
      source: 'round_close',
      enemy_actual: { action_id: actual.actionId, name: actual.name || actual.actionId },
      hit_top1: hitTop1,
      hit_rank: hitRank,
    }),
  );
}
