/**
 * ADR-569 规则漂移哨兵 · 批2.5：生产检测点（桌面镜像内生成对局漂移账单）。
 *
 * 一句话：军师镜像重放对局时，把「引擎伤害事件」与「协议观测伤害行」按技能聚合
 * 对拍，结算时生成 `battle_drift_summary/v1` 经探针队列（probe='battle_drift'）
 * 入队；排水上传器（verifyProbeUploader）按桶拆条上传，服务端按桶长生命周期聚合。
 *
 * 数据源（全部已有能力，不新增引擎导出）：
 * - 引擎伤害事件：`snap.events`（wasm 导出 `sess.state.events`——**会话累计**，
 *   每步整体替换本模块缓存，天然幂等）；只取 `kind='damage'` 且 `phase='2.4'`；
 * - 观测伤害行：`applyProtocolDamageObservations(recs)` 逐行进入（rowKey 去重，
 *   含连击后续段——离线口径里它们参与分组合计，引擎侧 single×hitCount 对齐）；
 * - 未映射效果账：结算时经注入的 provider 取 `getUnmappedEffectsReport()`。
 *
 * 边界（v1，如实声明）：
 * - 引擎/观测**不按目标簇配对**（镜像暂无 s?px→cluster 映射），按「技能键」聚合
 *   ——组间合计对比足够当漂移信号；定位到行的深诊断仍走离线语料管线；
 * - 引擎事件无回合字段 ⇒ 不做回合对齐，组粒度 = 技能 × 整局；
 * - game_version / engine_rule_hash 桌面端不可得（留空，服务端 COALESCE 保留）；
 *   battle_key 镜像暂无对局身份（留空，下钻锚点待身份接线）。
 *
 * 失败模型：finalize 内任何异常静默（哨兵绝不影响军师主功能）；每局只结算一次
 * （权威结算 `noteBattleSettled` 触发），新局经 `resetBattleDriftForNewGame` 复位。
 */

/** 引擎伤害事件（snap.events 条目的消费视图，字段名 = battle_event_to_json 输出）。 */
export interface DriftEngineDamageEvent {
  kind?: string;
  phase?: string;
  attacker_id?: string;
  defender_id?: string;
  skill_id?: string;
  skill_name?: string;
  damage?: number;
  is_counter_success?: boolean;
}

/** 观测伤害行（ProtocolDamageObs 的消费视图）。 */
export interface DriftObservedRow {
  rowKey?: string;
  skillId?: number | string;
  skillName?: string;
  damage?: number;
}

/** 桶（与服务端/离线管线同形；fingerprint_hash = 桶键）。 */
export interface DriftBucket {
  fingerprint_hash: string;
  kind: 'rule_mismatch' | 'unmapped_effect' | 'structural' | 'rounding';
  fingerprint: string;
  count: number;
  unmapped_ids?: string[];
  implied?: null;
  examples?: Array<Record<string, unknown>>;
}

/** battle_drift 摘要 facts（verify_probe_record 的 payload）。 */
export interface DriftSummaryFacts {
  layer: 'battle';
  schema: 'battle_drift_summary/v1';
  battle_key?: string;
  game_version?: string;
  engine_rule_hash?: string;
  turn_count?: number;
  groups: { matched_exact: number; matched_diff: number; within1: number; only_observed: number; only_engine: number };
  buckets: DriftBucket[];
}

// ---- 排水上传器消费的桶展开（ADR-569 批2.5）----

/** battle_drift 摘要 facts 里的桶（本模块 buckets 的对外视图）。 */
export interface DriftBucketFact {
  fingerprint_hash: string;
  kind: string;
  fingerprint: string;
  count: number;
  unmapped_ids?: string[];
  implied?: Record<string, unknown> | null;
  examples?: Array<Record<string, unknown>>;
}

/** battle_drift 摘要事件（ProbeEvent.facts）的对外形状。 */
export interface DriftFacts extends Record<string, unknown> {
  layer?: string;
  schema?: string;
  battle_key?: string;
  game_version?: string;
  engine_rule_hash?: string;
  turn_count?: number;
  groups?: Record<string, number>;
  buckets?: DriftBucketFact[];
}

/** battle_drift 探针 id / 指纹前缀（排水上传器按此分流）。 */
export const DRIFT_PROBE_ID = 'battle_drift';
export const DRIFT_FINGERPRINT_PREFIX = 'battle_drift:';

/**
 * 把一条 battle_drift 摘要事件展开为**每桶一条**诊断条目（纯函数）。
 *
 * 服务端（routes/diagnostics.rs）对 `battle_drift:<桶哈希>` 指纹走长生命周期桶
 * 语义（跨局计数累加 / closed 自动复活 / context 并集合并），所以排水器必须按桶
 * 拆条——若整摘要一条诊断，所有桶会塌进同一指纹丢失分桶。
 * 放在本模块（零静态依赖）而非 verifyProbeUploader：上传器静态依赖 @web/api，
 * node:test 无法直载；纯逻辑归漂移域自有，上传器只留管线。
 */
export function driftFactsToItems(facts: DriftFacts): Array<{
  fingerprint: string;
  event: string;
  level: 'warning';
  summary: string;
  app_version?: string;
  context: Record<string, unknown>;
}> {
  const buckets = Array.isArray(facts?.buckets) ? facts.buckets : [];
  return buckets.map((b) => ({
    fingerprint: `${DRIFT_FINGERPRINT_PREFIX}${b.fingerprint_hash}`,
    event: DRIFT_PROBE_ID,
    level: 'warning' as const,
    summary: String(b.fingerprint ?? b.fingerprint_hash).slice(0, 2000),
    app_version: facts.game_version,
    context: {
      schema: facts.schema ?? 'battle_drift_summary/v1',
      kind: b.kind,
      label: b.fingerprint,
      game_version: facts.game_version,
      engine_rule_hash: facts.engine_rule_hash,
      battle_key: facts.battle_key,
      count: b.count,
      unmapped_ids: b.unmapped_ids ?? [],
      implied: b.implied ?? null,
      examples: b.examples ?? [],
    },
  }));
}

/** 未映射效果账 provider 注入（镜像接线 protocolTruthFeed.getUnmappedEffectsReport）。 */
let unmappedProvider: (() => Array<{ id: number }>) | null = null;

/** 镜像接线：注入未映射效果账读取器（避免本模块静态依赖 protocolTruthFeed）。 */
export function setBattleDriftUnmappedProvider(fn: (() => Array<{ id: number }>) | null): void {
  unmappedProvider = fn;
}

// ---- 累计状态（每局一份，结算后复位） ----

let engineEvents: DriftEngineDamageEvent[] = [];
let lastTurn = 0;
const observedRows = new Map<string, { skillKey: string; skillName: string; damage: number }>();
let finalized = false;

/** 技能归一键：引擎 `skill_7060270` 与观测 `7060270` 归一为数字串；解析失败回落名字。 */
function normalizeSkillKey(id: unknown, name: unknown): string {
  if (typeof id === 'string' && id.startsWith('skill_')) {
    const n = id.slice('skill_'.length);
    if (/^\d+$/.test(n)) return n;
  }
  if (typeof id === 'number') return String(id);
  if (typeof id === 'string' && /^\d+$/.test(id)) return id;
  if (typeof name === 'string' && name) return name;
  return 'unknown';
}

/** 偏差带（0.05 粒度；与离线管线 pilot_drift_summary 同口径）。 */
function band(ratio: number): string {
  const b = Math.round(ratio / 0.05) * 0.05;
  return `${b.toFixed(2)}x`;
}

/** 桶哈希（SHA-256 前 12 位；Web Crypto，finalize 为 async 所以可用）。 */
async function fpHash(label: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(label));
  return Array.from(new Uint8Array(digest))
    .slice(0, 6)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * 镜像每步调用（mirrorSnapshot）：整体替换引擎伤害事件缓存。
 * `snap.events` 是会话累计 ⇒ 重复调用幂等；只保留 kind='damage' 且 phase='2.4'
 * （技能阶段伤害；其余阶段不在离线 per-cast 比较口径内）。
 */
export function recordBattleDriftEngineSnapshot(snap: {
  turn?: number;
  events?: Array<Record<string, unknown>>;
}): void {
  if (!snap || finalized) return;
  if (typeof snap.turn === 'number') lastTurn = snap.turn;
  const events = Array.isArray(snap.events) ? snap.events : [];
  engineEvents = events
    .filter(
      (e) =>
        !!e &&
        e.kind === 'damage' &&
        (e as { phase?: string }).phase === '2.4' &&
        typeof e.damage === 'number' &&
        (e.damage as number) > 0,
    )
    .map((e) => e as DriftEngineDamageEvent);
}

/** 镜像调用（applyProtocolDamageObservations）：观测行进入累计（rowKey 去重）。 */
export function recordBattleDriftObservedRows(recs: ReadonlyArray<object>): void {
  if (finalized || !Array.isArray(recs)) return;
  for (const r of recs) {
    if (!r || typeof r !== 'object') continue;
    const row = r as DriftObservedRow & Record<string, unknown>;
    const key = typeof row.rowKey === 'string' && row.rowKey ? row.rowKey : undefined;
    if (!key) continue;
    const damage = typeof row.damage === 'number' ? row.damage : 0;
    if (damage <= 0) continue;
    if (!observedRows.has(key)) {
      observedRows.set(key, {
        skillKey: normalizeSkillKey(row.skillId, row.skillName),
        skillName: typeof row.skillName === 'string' ? row.skillName : '',
        damage,
      });
    }
  }
}

/** 新局复位（resetBattleMirrorForNewGame 调用；结算后也由 finalize 自身复位）。 */
export function resetBattleDriftForNewGame(): void {
  engineEvents = [];
  observedRows.clear();
  finalized = false;
}

/**
 * 纯函数：由累计数据构建摘要 facts（无 IO；finalize 与单测共用）。
 * 无引擎事件且无观测行 ⇒ null（空局不上报）。
 */
export function buildBattleDriftFacts(): DriftSummaryFacts | null {
  const groups = new Map<
    string,
    { skillName: string; observed: number; engine: number }
  >();
  for (const row of observedRows.values()) {
    const g = groups.get(row.skillKey) ?? { skillName: row.skillName, observed: 0, engine: 0 };
    g.observed += row.damage;
    if (!g.skillName && row.skillName) g.skillName = row.skillName;
    groups.set(row.skillKey, g);
  }
  for (const ev of engineEvents) {
    const key = normalizeSkillKey(ev.skill_id, ev.skill_name);
    const g = groups.get(key) ?? { skillName: ev.skill_name ?? '', observed: 0, engine: 0 };
    g.engine += ev.damage ?? 0;
    if (!g.skillName && ev.skill_name) g.skillName = ev.skill_name;
    groups.set(key, g);
  }
  if (!groups.size) return null;

  const buckets: DriftBucket[] = [];
  const counts = { matched_exact: 0, matched_diff: 0, within1: 0, only_observed: 0, only_engine: 0 };

  for (const [key, g] of groups) {
    const label0 = g.skillName || `skill:${key}`;
    const inObs = g.observed > 0;
    const inEng = g.engine > 0;
    if (inObs && inEng) {
      const diff = g.engine - g.observed;
      if (diff === 0) {
        // 精确一致（离线口径：diff==0 = exact；±1 才是 rounding 子桶）。
        counts.matched_exact += 1;
      } else if (Math.abs(diff) <= 1) {
        counts.matched_diff += 1;
        counts.within1 += 1;
        buckets.push({
          fingerprint_hash: '',
          kind: 'rounding',
          fingerprint: 'rounding:within1',
          count: 1,
          examples: [{ skill: label0, observed: g.observed, engine: g.engine }],
        });
      } else {
        counts.matched_diff += 1;
        const dir = diff > 0 ? 'engine_high' : 'observed_high';
        const label = `${label0}|${dir}|${band(g.engine / g.observed)}`;
        buckets.push({
          fingerprint_hash: '',
          kind: 'rule_mismatch',
          fingerprint: label,
          count: 1,
          examples: [{ skill: label0, observed: g.observed, engine: g.engine }],
        });
      }
    } else if (inObs) {
      counts.only_observed += 1;
      buckets.push({
        fingerprint_hash: '',
        kind: 'structural',
        fingerprint: `only_obs:observed_skill_without_engine_damage`,
        count: 1,
        examples: [{ skill: label0, observed: g.observed }],
      });
    } else {
      counts.only_engine += 1;
      buckets.push({
        fingerprint_hash: '',
        kind: 'structural',
        fingerprint: `only_eng:engine_damage_without_observed_skill`,
        count: 1,
        examples: [{ skill: label0, engine: g.engine }],
      });
    }
  }

  const unmapped = unmappedProvider?.() ?? [];
  const byId = new Map<number, number>();
  for (const u of unmapped) {
    if (typeof u?.id === 'number' && u.id > 0) byId.set(u.id, (byId.get(u.id) ?? 0) + 1);
  }
  for (const [id, cnt] of byId) {
    buckets.push({
      fingerprint_hash: '',
      kind: 'unmapped_effect',
      fingerprint: `unmapped_effect:${id}`,
      count: cnt,
    });
  }

  return {
    layer: 'battle',
    schema: 'battle_drift_summary/v1',
    turn_count: lastTurn || undefined,
    groups: counts,
    buckets,
  };
}

/**
 * 结算（`noteBattleSettled`）：构建摘要 → 探针入队。每局一次；异常静默。
 * 桶哈希此处统一补齐（构建时逐桶异步 SHA-256，与服务端/离线管线同键口径）。
 */
export async function finalizeBattleDriftSummary(): Promise<void> {
  if (finalized) return;
  finalized = true;
  try {
    const facts = buildBattleDriftFacts();
    if (!facts || !facts.buckets.length) return;
    for (const b of facts.buckets) {
      b.fingerprint_hash = await fpHash(b.fingerprint);
    }
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('verify_probe_record', { probe: 'battle_drift', facts });
  } catch {
    /* 哨兵失败不影响军师主功能（探针队列为旁路通道） */
  }
}
