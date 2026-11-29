/**
 * 面板自审计（Panel Self-Audit）——把「用户是唯一发现者」的问题变成机器可见。
 *
 * ## 定位
 * 只**诊断**、不改任何行文/真值/引擎状态（L1-019）。每条发现落：
 * 1. 结构化日志 `[audit]`（离线可扫、可进报告）；
 * 2. 面板「数据缺口」（warn 级，玩家可见；info 级只落日志）；
 * 3. 结算汇总一行（本局各审计项计数）。
 *
 * ## 为什么单独成模块
 * 审计项会持续增加（动作语义/因果链/数值自洽/引擎对齐…）。集中出口避免每处各写一套
 * 「怎么报」，也避免面板缺口被后续代码覆盖（setLocalPanelGap 按 key 合并）。
 *
 * ## 权威边界
 * - 审计结论**不参与任何计算**（与 visionCrossCheck 同纪律：零权级）；
 * - 只对**有铁证判据**的项报警；判据不足的项只记 info（`evidence` 字段写清为什么）；
 * - 同 id 同文案去重计数，防逐帧刷屏。
 */
import { diagLog } from './assistantCapture';
import { setLocalPanelGap } from './panelGaps';

export type AuditSeverity = 'info' | 'warn';

export interface AuditFinding {
  id: string;
  severity: AuditSeverity;
  message: string;
  /** 结构证据（离线排查用；不上面板）。 */
  detail?: string;
  round?: number;
}

interface FindingState {
  count: number;
  severity: AuditSeverity;
  message: string;
  lastRound: number;
}

const findings = new Map<string, FindingState>();
/** warn 级上图上限（面板缺口最多列 2 条，防挤掉别的缺口）。 */
const MAX_WARN_ON_PANEL = 2;

function panelGaps(): void {
  // 清理旧 key，再按当前 warn 集合重写（最多 2 条）。
  const warns = [...findings.entries()]
    .filter(([, s]) => s.severity === 'warn')
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, MAX_WARN_ON_PANEL);
  // 已知 warn key 集合：清掉不再出现的
  for (const key of [...findings.keys()]) {
    if (!warns.some(([k]) => k === key)) {
      // 该 key 要么是 info，要么已不在前列 —— 都由下方单独清理
    }
  }
  // 用固定槽位（audit1/audit2）避免 key 爆炸：内容变化才更新。
  for (let i = 0; i < MAX_WARN_ON_PANEL; i += 1) {
    const slot = `audit_${i + 1}`;
    const hit = warns[i];
    setLocalPanelGap(
      slot,
      hit ? `审计：${hit[1].message}${hit[1].count > 1 ? `（×${hit[1].count}）` : ''}` : null,
    );
  }
}

/**
 * 记一条审计发现（幂等去重：同 id 只留最新文案并累计次数）。
 */
export function noteAuditFinding(f: AuditFinding): void {
  const state: FindingState = {
    count: 1,
    severity: f.severity,
    message: f.message,
    lastRound: f.round ?? 0,
  };
  const prev = findings.get(f.id);
  if (prev) {
    state.count = prev.count + 1;
    if (prev.severity === 'warn' || state.severity === 'warn') state.severity = 'warn';
  }
  findings.set(f.id, state);
  diagLog(
    'audit',
    `[audit] ${f.severity} ${f.id}${f.round != null ? ` R${f.round}` : ''}：${f.message}`
      + `${f.detail ? ` ｜${f.detail}` : ''}`
      + `（第 ${state.count} 次）`,
  );
  panelGaps();
}

/** 清除某条发现（问题消失时调用，面板缺口同步收起）。 */
export function clearAuditFinding(id: string): void {
  if (findings.delete(id)) panelGaps();
}

/** 本局审计汇总（结算时打一行；无发现 ⇒ 明确说「零发现」而不是沉默）。 */
export function auditSummaryLine(): string {
  if (findings.size === 0) return '[audit] 本局自审计：零发现';
  const parts = [...findings.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([id, s]) => `${id}×${s.count}${s.severity === 'warn' ? '!' : ''}`);
  return `[audit] 本局自审计：${parts.join(' / ')}`;
}

/** 新局复位（findings 不跨局；面板缺口由 panelGaps 清空）。 */
export function resetPanelSelfAudit(): void {
  findings.clear();
  panelGaps();
}

/** 只读快照（测试/诊断用）。 */
export function auditFindingsSnapshot(): Array<{ id: string; severity: AuditSeverity; count: number; message: string }> {
  return [...findings.entries()].map(([id, s]) => ({
    id,
    severity: s.severity,
    count: s.count,
    message: s.message,
  }));
}
