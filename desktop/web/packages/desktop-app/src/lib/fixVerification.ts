/**
 * 修复自验黑匣子（Fix Verification Blackbox）——把「修完是否真的生效」从人工复刻
 * 变成每条真实对局可自动判定的 verdict。
 *
 * ## 定位
 * - 只诊断，不改任何显示/真值/引擎状态（L1-019 同纪律：无证据不猜、未观测显式标注）；
 * - 每个修复登记一条 check id；运行期在**可判条件出现**时给 pass/fail；
 *   本局没出现可判条件 ⇒ 保持 `unobserved`（显式「未观测 ≠ 通过」）；
 * - 结算汇总一行 `[fix-verify]` + 诊断上报 `fix_verification_summary`，离线可扫；
 * - 新修复应带对应 check（有明确 oracle 时），不把验证成本转嫁给用户复刻特殊条件。
 *
 * ## 判定口径
 * - pass/fail 必须来自运行期可复核证据（引擎快照字段、信念模型回执等）；
 * - 只有「触发但尚未拿到判定」的挂起项不计 pass（结算时仍显示 unobserved + 触发数）；
 * - 同 id 多次观测累计 pass/fail 计数；结算时 fail 优先于 pass 展示。
 */
import { diagLog } from './assistantCapture';

export type FixVerdictStatus = 'pass' | 'fail' | 'unobserved';

export interface FixCheckDef {
  id: string;
  title: string;
}

/**
 * 本局修复清单（按公开修复批次登记）。
 * 注意：新增条目必须同步在运行期埋点（否则永远 unobserved，禁止只登记不判定）。
 */
export const FIX_CHECKS: readonly FixCheckDef[] = [
  {
    id: 'f47_protocol_bloodline',
    title: '我方协议 f47 血脉优先注入引擎（PR #239）',
  },
  {
    id: 'leader_form_panel',
    title: '首领形态面板重算 / 协议观测首领化（PR #241）',
  },
  {
    id: 'sesan_bloodline',
    title: '色散按官方混血定义（非本系血脉 +50%，PR #237）',
  },
  {
    id: 'runtime_slot_power',
    title: '离子震荡/轮班运行时传动后号位（PR #237）',
  },
];

interface CheckState {
  pass: number;
  fail: number;
  triggers: number;
  lastDetail?: string;
  lastRound?: number;
  lastVerdict?: 'pass' | 'fail';
}

export interface FixPendingEntry {
  id: string;
  key: string;
  detail: string;
  round?: number;
  data?: unknown;
}

export interface FixVerificationRow {
  id: string;
  title: string;
  status: FixVerdictStatus;
  pass: number;
  fail: number;
  triggers: number;
  pending: number;
  lastDetail: string | null;
  lastRound: number | null;
}

const defs = new Map(FIX_CHECKS.map((d) => [d.id, d] as const));
const states = new Map<string, CheckState>();
const pending = new Map<string, FixPendingEntry>();

function defOf(id: string): FixCheckDef {
  return defs.get(id) ?? { id, title: id };
}

function stateOf(id: string): CheckState {
  let s = states.get(id);
  if (!s) {
    s = { pass: 0, fail: 0, triggers: 0 };
    states.set(id, s);
  }
  return s;
}

/** 可判条件出现（尚未得出 pass/fail 时用；pending 场景由 queueFixPending 自动计数）。 */
export function noteFixTrigger(id: string, detail?: string, round?: number): void {
  const s = stateOf(id);
  s.triggers += 1;
  if (detail) s.lastDetail = detail;
  if (round != null) s.lastRound = round;
}

/**
 * 记录一条明确 verdict（有可复核证据）。
 * 调用方负责先 noteFixTrigger（或 queueFixPending）；本函数只累计 pass/fail 与日志。
 */
export function noteFixVerdict(
  id: string,
  ok: boolean,
  detail: string,
  round?: number,
): void {
  const s = stateOf(id);
  if (ok) s.pass += 1;
  else s.fail += 1;
  s.lastVerdict = ok ? 'pass' : 'fail';
  s.lastDetail = detail;
  if (round != null) s.lastRound = round;
  const def = defOf(id);
  diagLog(
    'fix-verify',
    `${ok ? 'PASS' : 'FAIL'} ${id}（${def.title}）${round != null ? ` R${round}` : ''}：${detail}`,
    ok ? 'info' : 'warn',
  );
}

/**
 * 挂起一项等待后续证据（例如：注入时记录期望血脉，等引擎快照回读确认）。
 * 挂起本身计一次 trigger；结算仍未确认 ⇒ unobserved（不会显示 pass）。
 */
export function queueFixPending(
  id: string,
  key: string,
  detail: string,
  round?: number,
  data?: unknown,
): void {
  const k = `${id}:${key}`;
  pending.set(k, { id, key, detail, round, data });
  noteFixTrigger(id, detail, round);
}

/** 读取挂起项（可只取某 check 的；返回副本避免调用方改动内部表）。 */
export function pendingFixChecks(id?: string): FixPendingEntry[] {
  const out: FixPendingEntry[] = [];
  for (const entry of pending.values()) {
    if (id == null || entry.id === id) out.push({ ...entry });
  }
  return out;
}

/** 用后续证据结算挂起项：删除挂起 + 记 verdict。key 不存在返回 false（幂等）。 */
export function resolveFixPending(
  id: string,
  key: string,
  ok: boolean,
  detail: string,
  round?: number,
): boolean {
  const k = `${id}:${key}`;
  const hit = pending.get(k);
  if (!hit) return false;
  pending.delete(k);
  noteFixVerdict(id, ok, detail, round ?? hit.round);
  return true;
}

/** 技能名 → 伤害类修复 check id（供协议伤害观测黑匣子自动归类；未命中返回 null）。 */
export function fixCheckForSkillName(skillName: string): string | null {
  const n = (skillName ?? '')
    .replace(/^应对！/, '')
    .replace(/[（(][^）)]*[）)]$/, '')
    .trim();
  if (n === '色散') return 'sesan_bloodline';
  if (n === '离子震荡' || n === '轮班') return 'runtime_slot_power';
  return null;
}

/** 全量快照（诊断/上报用；未观测的 check 也列出，不沉默）。 */
export function fixVerificationSnapshot(): FixVerificationRow[] {
  const pendingCount = new Map<string, { count: number; detail: string; round?: number }>();
  for (const p of pending.values()) {
    const cur = pendingCount.get(p.id);
    if (!cur) pendingCount.set(p.id, { count: 1, detail: p.detail, round: p.round });
    else cur.count += 1;
  }
  return FIX_CHECKS.map((def) => {
    const s = states.get(def.id);
    const pass = s?.pass ?? 0;
    const fail = s?.fail ?? 0;
    const pend = pendingCount.get(def.id);
    const status: FixVerdictStatus = fail > 0 ? 'fail' : pass > 0 ? 'pass' : 'unobserved';
    return {
      id: def.id,
      title: def.title,
      status,
      pass,
      fail,
      triggers: s?.triggers ?? 0,
      pending: pend?.count ?? 0,
      lastDetail: s?.lastDetail ?? pend?.detail ?? null,
      lastRound: s?.lastRound ?? pend?.round ?? null,
    };
  });
}

/** 结算汇总一行：每项都显式列出（未观测 ≠ 通过；挂起/触发也标注）。 */
export function fixVerificationSummaryLine(): string {
  const rows = fixVerificationSnapshot();
  const parts = rows.map((r) => {
    if (r.status === 'fail') {
      return `${r.id}=fail×${r.fail}${r.pass > 0 ? `/pass×${r.pass}` : ''}`;
    }
    if (r.status === 'pass') {
      return `${r.id}=pass×${r.pass}`;
    }
    const extra =
      r.triggers > 0
        ? `(触发${r.triggers}${r.pending > 0 ? `·待确认${r.pending}` : ''})`
        : '';
    return `${r.id}=unobserved${extra}`;
  });
  return `[fix-verify] 本局修复自验：${parts.join(' / ')}`;
}

/** 新局/结算复位（不跨局；避免上一局 verdict 污染下一局）。 */
export function resetFixVerification(): void {
  states.clear();
  pending.clear();
}
