/**
 * ADR-474 D8：决策点指纹差异留痕（纯函数 + 可注入依赖的采样器，零依赖）。
 *
 * 当前实际实现效果：
 * - 每次引擎状态写入后调 `sample(source)`：读当前决策点的指纹投影；指纹没变 ⇒ 什么都不做；
 *   变了 ⇒ 让引擎对「上一份投影 vs 当前状态」求差异，落一行 `[指纹·diff]`，然后记住当前投影。
 * - 行里写明是在哪一类写入**之后的采样点**发现的（adopt = 真值注入 / 技能面回写 / 带入回注后的
 *   快照采纳；mirror = 引擎 step / 回合推进后的快照镜像）。归因口径：记的是「发现变化的采样点」，
 *   不是「写入者」——不经过采样点的状态写入，会记到它之后的第一个采样点上。用来缩小
 *   「同一回合内指纹来回跳」的来源范围；采样点是否覆盖全部写入路径由调用方保证。
 * - **投影域不变量（2026-12-13 复核裁决，改投影域必读）**：投影只覆盖
 *   `current_idx / lives / 宠名#实例id / hp / energy / fainted / 冷却表`（引擎
 *   `state_fingerprint_fields`，见指纹投影 PR）。因此信念观测（battleObserveEnemyEvent /
 *   battleResetEnemyBeliefs——写在会话的 enemy_beliefs 独立账本）、毒层探针
 *   （battlePoisonProbe——只读）、技能池回写（replaceRuntimeSkill——只写
 *   spec.skills / carried_skills_override / skill_slot_order）都**不会**移动指纹、
 *   无需采样点。往投影域里加任何新字段时，必须重新核对镜像侧的采样点清单。
 * - 引擎差异不可用（旧产物没有导出 / 报错）时也落一行并写明原因，不静默。
 * - 不做任何判定、不改任何状态：只负责把「变了什么」写出来。
 *
 * ✅ 符合 L1-003（纯逻辑、UI 无关）、L2-004（可脱离 wasm / Tauri 单测）、L1-019（不可用如实留痕）
 */

export interface FingerprintTraceField {
  key: string;
  value: string;
}

export interface FingerprintTraceProjection {
  turn: number | null;
  fingerprint: string;
  fields: FingerprintTraceField[];
  /**
   * 门面从引擎投影里丢弃的非 `{key,value}` 项数（>0 = 投影被收窄，差异行按收窄后的
   * 投影计算，被丢键会显示成 ∅）——采样器对每个不同计数留一次痕（L1-019）。缺省 = 0。
   */
  droppedFields?: number;
}

export interface FingerprintTraceChange {
  key: string;
  from: string | null;
  to: string | null;
}

export interface FingerprintTraceDiff {
  ok: boolean;
  changed?: FingerprintTraceChange[];
  error?: string;
}

export interface FingerprintTraceDeps {
  /** 当前决策点的指纹投影；无会话 / 不可用 ⇒ null。 */
  readProjection(): FingerprintTraceProjection | null;
  /** 引擎侧差异：上一份投影 vs 当前会话状态；不可用 ⇒ null。 */
  diffAgainst(prevFields: readonly FingerprintTraceField[]): FingerprintTraceDiff | null;
  /** 落一行日志（正文已含 `[指纹·diff]` 前缀）。 */
  log(line: string): void;
}

export interface FingerprintTraceSample {
  /** 本次采样是否观察到指纹变化（并落了行）。 */
  changed: boolean;
  line: string | null;
}

/** 一行最多列出多少项差异；超出部分折叠成计数（防一行过长）。 */
const MAX_LISTED_CHANGES = 40;

const shortFp = (fp: string | null | undefined): string => (fp ? fp.slice(0, 8) : '-');

/** 键 → 人话：`s0.p1.hp` → `我.p2.hp`、`s1.current_idx` → `敌.current_idx`；认不出的键原样返回。 */
export function readableFieldKey(key: string): string {
  const pet = /^s([01])\.p(\d+)\.(.+)$/.exec(key);
  if (pet) return `${pet[1] === '0' ? '我' : '敌'}.p${Number(pet[2]) + 1}.${pet[3]}`;
  const side = /^s([01])\.(.+)$/.exec(key);
  if (side) return `${side[1] === '0' ? '我' : '敌'}.${side[2]}`;
  return key;
}

/**
 * 投影项的 value 去掉参与哈希用的分隔符，只留读数：
 * `,61/150` → `61/150`、`,e3` → `3`、`,f1` → `亡`、`|s0:i1` → `1`、`,l3` → `3`、
 * `|p0:名#id` → `名#id`、`,c3=2` → `2`。null（该键只在一份投影里）→ `∅`。
 */
export function readableFieldValue(key: string, value: string | null): string {
  if (value == null) return '∅';
  const pick = (re: RegExp): string => {
    const m = re.exec(value);
    return m ? m[1] : value;
  };
  if (key.endsWith('.hp')) return pick(/^,?(.+)$/);
  if (key.endsWith('.energy')) return pick(/^,?e(.+)$/);
  if (key.endsWith('.fainted')) return pick(/^,?f(.+)$/) === '1' ? '亡' : '活';
  if (key.endsWith('.current_idx')) return pick(/:i(.+)$/);
  if (key.endsWith('.lives')) return pick(/^,?l(.+)$/);
  if (key.endsWith('.pet')) return pick(/^,?\|?p\d*:(.+)$/);
  if (key.includes('.cd.')) return pick(/=(.+)$/);
  return value.replace(/^[|,]+/, '');
}

/** `[指纹·diff]` 行正文。 */
export function formatFingerprintDiffLine(input: {
  turn: number | null;
  prevFingerprint: string;
  fingerprint: string;
  source: string;
  changes: readonly FingerprintTraceChange[];
}): string {
  const listed = input.changes.slice(0, MAX_LISTED_CHANGES);
  const body = listed
    .map(
      (c) =>
        `${readableFieldKey(c.key)} ${readableFieldValue(c.key, c.from)}→${readableFieldValue(c.key, c.to)}`,
    )
    .join('；');
  const fold = input.changes.length > MAX_LISTED_CHANGES ? `；…另 ${input.changes.length - MAX_LISTED_CHANGES} 项` : '';
  return (
    `[指纹·diff] turn=${input.turn ?? '-'} fp=${shortFp(input.prevFingerprint)}→${shortFp(input.fingerprint)}` +
    ` source=${input.source} 变更=${body ? body + fold : '（字段级无差异）'}`
  );
}

/** 采样器（依赖全部注入，便于纯函数单测）。 */
export function createFingerprintTrace(deps: FingerprintTraceDeps): {
  /** 每次引擎状态写入后调用。 */
  sample(source: string): FingerprintTraceSample;
  /** 会话复位：丢掉上一份投影（跨局不比较）。 */
  reset(): void;
  readonly last: FingerprintTraceProjection | null;
} {
  let prev: FingerprintTraceProjection | null = null;
  let lastDroppedWarned = -1;
  return {
    sample(source: string): FingerprintTraceSample {
      const cur = deps.readProjection();
      if (!cur) return { changed: false, line: null };
      // 投影被门面收窄（引擎/门面版本不匹配等）必须留痕；同一计数只报一次，防刷屏。
      const dropped = cur.droppedFields ?? 0;
      if (dropped > 0 && dropped !== lastDroppedWarned) {
        lastDroppedWarned = dropped;
        deps.log(
          `[指纹·diff] 投影含 ${dropped} 项非 {key,value} 形态的字段被门面丢弃——差异按收窄后的投影计算（被丢键会显示成 ∅）`,
        );
      }
      if (prev && prev.fingerprint === cur.fingerprint) return { changed: false, line: null };
      let line: string;
      if (!prev) {
        line = `[指纹·diff] turn=${cur.turn ?? '-'} fp=-→${shortFp(cur.fingerprint)} source=${source} 首次观测（无上一份投影）`;
      } else {
        const diff = deps.diffAgainst(prev.fields);
        if (diff && diff.ok) {
          line = formatFingerprintDiffLine({
            turn: cur.turn,
            prevFingerprint: prev.fingerprint,
            fingerprint: cur.fingerprint,
            source,
            changes: diff.changed ?? [],
          });
        } else {
          line =
            `[指纹·diff] turn=${cur.turn ?? '-'} fp=${shortFp(prev.fingerprint)}→${shortFp(cur.fingerprint)}` +
            ` source=${source} 差异不可用（${diff?.error ?? '引擎未提供差异导出'}）`;
        }
      }
      deps.log(line);
      prev = cur;
      return { changed: true, line };
    },
    reset(): void {
      prev = null;
      lastDroppedWarned = -1;
    },
    get last(): FingerprintTraceProjection | null {
      return prev;
    },
  };
}
