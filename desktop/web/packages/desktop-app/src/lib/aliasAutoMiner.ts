/**
 * id→名 观测自动挖掘（CORR-RECOG-021 · 2026-10-12）。
 *
 * 自动对位（2026-10-19：手动记录窗退役，源②「手动记录 timeline」已删除）：
 * ① **横幅×施放**：横幅「X使出了Y」的 Y 与近窗协议施放 skillId 共现投票（自动、密）。
 *
 * 定案策略（写侧闸在 Rust `skill_alias_observe`，此处是投票侧）：
 * - 票数 ≥ VOTES_TO_RESOLVE（2 票）且无反票 ⇒ 触发一次观测定案（填补未收录缺口）；
 * - 覆盖现表异名**只认人工源**（面板修正通道），观测源永不覆盖；
 * - 反票（同 id 两票不同名）⇒ 冻结该 id 自动定案，等人裁（一 id 一名铁律）。
 *
 * 本模块零 UI 依赖，主窗 boot 挂载（对齐 ADR-095 主窗=唯一生产者）。
 */
import { diagLog } from './assistantCapture';
import { invoke } from '@tauri-apps/api/core';

/** 单 id 达到此票数即触发观测定案。 */
const VOTES_TO_RESOLVE = 2;

interface IdVotes {
  /** name → 票数（分源：auto=横幅/观测源，manual=手动记录源）。 */
  nameVotes: Map<string, { auto: number; manual: number }>;
  /** 已触发定案（不重复写）。 */
  resolved: boolean;
}

const votesById = new Map<number, IdVotes>();

/**
 * 记一票（同 id 同名幂等计数；异名即反票）。
 * @param source 'auto' = 横幅×施放（观测源）；'manual' = 手动记录窗（金标准源）。
 */
export function voteSkillName(skillId: number, name: string, source: 'auto' | 'manual'): void {
  if (!(skillId > 0)) return;
  const nm = name.trim();
  if (!nm) return;
  const entry = votesById.get(skillId) ?? { nameVotes: new Map(), resolved: false };
  const v = entry.nameVotes.get(nm) ?? { auto: 0, manual: 0 };
  v[source] += 1;
  entry.nameVotes.set(nm, v);
  votesById.set(skillId, entry);
  maybeResolve(skillId);
}

/**
 * 定案条件（对齐离线挖掘器的边距闸）：top ≥ 2 票 且 top ≥ 2× 次名 + 1
 * （次名=0 时 top≥2；次名=1 时 top≥3——防 OCR 一致误读抢跑）。
 */
function maybeResolve(skillId: number): void {
  const entry = votesById.get(skillId);
  if (!entry || entry.resolved) return;
  const ranked = [...entry.nameVotes.entries()]
    .map(([n, v]) => [n, v.auto + v.manual] as const)
    .sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0) return;
  const [topName, topN] = ranked[0];
  const runnerN = ranked.length > 1 ? ranked[1][1] : 0;
  if (topN >= VOTES_TO_RESOLVE && topN >= runnerN * 2 + 1) {
    entry.resolved = true;
    void resolve(skillId, topName);
  }
}

/** 观测定案（写侧闸在 Rust：未收录填缺/同名确认/异名拒绝）。 */
async function resolve(skillId: number, name: string): Promise<void> {
  try {
    const raw = await invoke<string>('skill_alias_observe', { skillId, name });
    const r = JSON.parse(raw) as { status?: string; existing?: string };
    diagLog(
      'alias-mine',
      `观测定案 #${skillId} → 「${name}」：${r.status}${r.existing ? `（现表=${r.existing}）` : ''}`,
    );
  } catch (e) {
    diagLog('alias-mine', `观测定案失败 #${skillId}：${String(e)}`);
    const entry = votesById.get(skillId);
    if (entry) entry.resolved = false; // 失败退票允许重试
  }
}

/** 本局自动挖掘摘要（结算收尾留痕：票数/已定案/冻结数）。 */
export function aliasMineSummary(): string {
  let auto = 0;
  let manual = 0;
  let resolved = 0;
  let frozen = 0;
  for (const e of votesById.values()) {
    for (const v of e.nameVotes.values()) {
      auto += v.auto;
      manual += v.manual;
    }
    if (e.resolved) resolved += 1;
    if (e.nameVotes.size > 1) frozen += 1;
  }
  return `投票 auto=${auto} manual=${manual} · 已定案 ${resolved} · 冻结 ${frozen}`;
}

/** 新局复位（跨局投票仍然有效——id 名是全局属性；但摘要计数按局重置更可读。 */
export function resetAliasMineCounters(): void {
  // 票据不丢（全局属性），仅摘要清零语义由调用方在日志里体现。
  // 留接口保持对称性；当前实现即 no-op（票全局累积是正确语义）。
}