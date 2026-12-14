/**
 * ADR-475 D2：动作短语 → 技能目录归一层（纯函数，无 IO）。
 *
 * 背景（2026-12-13 用户实走反馈）：文案里的技能同音误写（「超维投射」被写成「超位投射」）
 * 在旧实现里只做**同名精确匹配**，miss 后整条动作回落成 item（界面显示「共鸣魔法·…」）
 * ⇒ 卡片里堆满假共鸣魔法、技能名也不对。技能名误写以同音为主，**去声调拼音**即可
 * 一击命中（维 wéi / 位 wèi 去声调后同为 wei），因此本层只做三级：
 * 1. 归一显示装饰（「应对！虫结阵」「愿力冲击（火系）」→ 原名，与 skillIconUrl 同口径）；
 * 2. 精确名命中（同名的多条协议 id 优先取**队伍已携带**的那个）；
 * 3. 去声调拼音全等；**唯一命中才归一**，多命中 = 拒猜（保留原文交用户，L1-019）。
 *
 * 刻意不做 LCS / 编辑距离模糊：技能名短、误匹配代价高于收益（宁少勿滥）。
 */
import { namePinyin } from './gamescriptNormalize';

export interface SkillRefEntry {
  /** 协议 id（7xxxxxx） */
  ref: number;
  name: string;
}

export interface SkillNameIndex {
  byExact: Map<string, SkillRefEntry[]>;
  byPinyin: Map<string, SkillRefEntry[]>;
  byRef: Map<number, SkillRefEntry>;
}

/** 归一显示装饰：协议名常带「应对！」前缀 / 「（火系）」后缀（与 skillIconUrl 同口径）。 */
export function normalizeSkillHintName(raw: string): string {
  return raw.trim().replace(/^应对！/, '').replace(/（[^）]*）\s*$/, '').trim();
}

/** 建索引（名称可能重复：同名不同 id 是协议双 id 空间的既有事实，归一时按携带优先）。 */
export function buildSkillNameIndex(entries: readonly SkillRefEntry[]): SkillNameIndex {
  const byExact = new Map<string, SkillRefEntry[]>();
  const byPinyin = new Map<string, SkillRefEntry[]>();
  const byRef = new Map<number, SkillRefEntry>();
  const add = (map: Map<string, SkillRefEntry[]>, key: string, entry: SkillRefEntry) => {
    const list = map.get(key) ?? [];
    if (!list.some((x) => x.ref === entry.ref)) list.push(entry);
    map.set(key, list);
  };
  for (const e of entries) {
    if (!e.name || !Number.isFinite(e.ref)) continue;
    if (!byRef.has(e.ref)) byRef.set(e.ref, e);
    add(byExact, e.name, e);
    const py = namePinyin(e.name);
    if (py) add(byPinyin, py, e);
  }
  return { byExact, byPinyin, byRef };
}

/** 同名多 id 时优先队伍已携带（携带集合缺省 = 取 ref 最小者，确定性）。 */
function pickPreferred(hits: readonly SkillRefEntry[], preferredRefs?: ReadonlySet<number>): SkillRefEntry | null {
  if (hits.length === 0) return null;
  if (hits.length === 1) return hits[0];
  if (preferredRefs) {
    const carried = hits.filter((h) => preferredRefs.has(h.ref));
    if (carried.length === 1) return carried[0];
  }
  return [...hits].sort((a, b) => a.ref - b.ref)[0];
}

/**
 * 解析动作短语为技能（精确 → 去声调拼音唯一命中）。
 * 未命中 / 拼音多命中 → null（**不猜**；调用方按未识别动作保留原文）。
 */
export function resolveSkillHint(
  hint: string,
  index: SkillNameIndex,
  preferredRefs?: ReadonlySet<number>,
): SkillRefEntry | null {
  const raw = hint.trim();
  if (!raw) return null;
  const norm = normalizeSkillHintName(raw);
  for (const key of raw === norm ? [raw] : [raw, norm]) {
    const hits = index.byExact.get(key);
    if (hits?.length) return pickPreferred(hits, preferredRefs);
  }
  const py = namePinyin(norm);
  if (!py) return null;
  const pyHits = index.byPinyin.get(py) ?? [];
  // 同音**不同名** = 拒猜（如 测试甲/测试假 同为 ceshijia）；同一名字的多协议 id 才归并。
  if (new Set(pyHits.map((h) => h.name)).size !== 1) return null;
  return pickPreferred(pyHits, preferredRefs);
}
