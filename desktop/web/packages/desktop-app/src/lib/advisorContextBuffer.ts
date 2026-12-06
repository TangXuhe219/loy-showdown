/**
 * 浮窗 LLM 讲解上下文缓冲（ADR-071 S1 尾批 · overlay 本地）。
 *
 * 为什么在浮窗本地累积：turnEcho / 协议动作都是**单回合**形态（每回合重置），
 * 而 D 块需要跨回合历史；跨窗模块态不可作判定依据（V42 两次事故），故在
 * **消费方所在窗**（浮窗）就地吸收状态事件里已有的数据，零新增事件管道。
 *
 * 数据口径：
 * - historyLines：逐动作累积（text 已含侧别前缀的成文行，V42c 行动行文），
 *   前缀「第N回合：」（开局 turn=null 记「准备：」）；上限 60 行（Rust 侧
 *   `max_history` 默认 24 取最新，此处放宽由 Rust 裁剪）。
 * - revealedEnemySkills：敌方 `skill` 类动作从成文行提取【技能名】去重——
 *   只计实际观察到的施放，非猜测（诚实揭示面）。
 * - 换局重置：turn 回退（新对局开始）即清空。
 */

export interface TurnEchoActionLite {
  side: string;
  kind: string;
  text: string;
}

export interface TurnEchoLite {
  turn: number | null;
  actions: TurnEchoActionLite[];
}

const MAX_LINES = 60;

let historyLines: string[] = [];
const revealedSkills = new Set<string>();
const seenKeys = new Set<string>();
let lastTurn: number | null = null;

/** 吸收一次状态推送的 turnEcho（同动作按 `turn:side:kind:text` 去重）。 */
export function absorbTurnEcho(echo: TurnEchoLite | null | undefined): void {
  if (!echo) return;
  const turn = typeof echo.turn === 'number' ? echo.turn : null;
  // 新对局检测：① 回合号回退（上一局第 5 回合 → 新一局第 1 回合）；② 新局准备帧
  // `turn=null`（上一局 lastTurn 非 null）。ADR-459 D4：旧实现只认回退，新局先来
  // `turn=null` 时把 lastTurn 置 null，之后 turn=1 不再构成回退 ⇒ 历史/已揭示技能
  // 整局沿用上一局（跨局泄漏）。
  // **必须在「actions 为空即 return」之前判定**：新局复位由 `setTurnEcho(null, [])`
  // 触发，空回显同样要清（`turn=null` 只在开局准备出现，中局回合号恒为数字）。
  if (lastTurn !== null && (turn === null || turn < lastTurn)) resetBuffer();
  lastTurn = turn;
  if (!Array.isArray(echo.actions) || echo.actions.length === 0) return;
  const prefix = turn === null ? '准备' : `第${turn}回合`;
  for (const action of echo.actions) {
    if (!action || typeof action.text !== 'string' || action.text.length === 0) continue;
    const key = `${turn}:${action.side}:${action.kind}:${action.text}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    historyLines.push(`${prefix}：${action.text}`);
    if (action.side === 'enemy' && action.kind === 'skill') {
      const name = extractSkillName(action.text);
      if (name) revealedSkills.add(name);
    }
  }
  if (historyLines.length > MAX_LINES) {
    historyLines = historyLines.slice(-MAX_LINES);
  }
  if (seenKeys.size > 400) {
    // 键集合随对局线性增长，超限整体重建（键不含全局序，重建即放宽去重一轮，无害）。
    seenKeys.clear();
  }
}

/** D 块历史行（最新在尾；Rust 侧按 max_history 截取）。 */
export function getHistoryLines(): string[] {
  return historyLines;
}

/** C 块已揭示敌方技能（观察到的施放，去重；空 = 暂无）。 */
export function getRevealedEnemySkills(): string[] {
  return [...revealedSkills];
}

/** 显式重置（新对局开始由 absorb 自动触发；亦供外部手动清空）。 */
export function resetBuffer(): void {
  historyLines = [];
  revealedSkills.clear();
  seenKeys.clear();
  lastTurn = null;
}

/** 从成文行提取最后一个【…】片段作为技能名（技能名不含括号，误提即空串丢弃）。 */
function extractSkillName(text: string): string | null {
  const open = text.lastIndexOf('【');
  const close = text.lastIndexOf('】');
  if (open < 0 || close <= open) return null;
  const name = text.slice(open + 1, close).trim();
  return name.length > 0 ? name : null;
}
