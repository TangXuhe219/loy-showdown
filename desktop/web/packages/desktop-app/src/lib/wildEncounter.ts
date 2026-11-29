/**
 * PVE 野怪卡数据层（ADR-291）：`wild_encounter` 载荷解析与展示格式化。
 *
 * 当前实际实现效果：
 * - 性格可信度由 Rust Core 判定（`natureState`），本模块**不做任何性格推断**：
 *   `known` 才显示名字；`suspect` 显示「值（待核对）」；`unknown` 显示「未定」；
 * - 变种（污染/奇异/异色，`variant`）单独出标记——这类个体的协议性格尚无抓捕核对；
 * - 形态不符的条目整条丢弃（L1-019，不补默认值）；缺失字段保持 `null`，由 UI 显示占位；
 * - 零依赖（不引 Tauri / i18n），可被 `node --test` 直接加载。
 */

/** 性格可信度（与 `core/protocol-wire::wild_encounter::NatureConfidence` 同名同义）。 */
export type NatureState = 'known' | 'suspect' | 'unknown';

/** 一只野怪的展示字段（与 `wild_units_json` 同名同义）。 */
export interface WildUnitView {
  /** 展示名；`null` = 名字未收录，UI 显示 `#confId`。 */
  name: string | null;
  confId: number | null;
  level: number | null;
  /** 可信性格 id；仅 `natureState === 'known'` 时非空。 */
  natureId: number | null;
  natureState: NatureState;
  /** 机读原因（`variant_unverified` / `variant_placeholder` / `wild_placeholder`）。 */
  natureReason: string | null;
  /** 协议原值（取证对照用，不做展示结论）。 */
  rawNature: number | null;
  /** 变种（污染 23 / 奇异 24 / `mutation != 0`）。 */
  variant: boolean;
  mutation: number | null;
  blood: number | null;
  /** 1 = 公 / 2 = 母；其余/缺省 = `null`（不猜）。 */
  gender: number | null;
  /** 体型百分位（0~100，配置区间折算；出界已截断）。 */
  heightPercent: number | null;
  weightPercent: number | null;
  heightCm: number | null;
  weightG: number | null;
  voice: number | null;
  maxHp: number | null;
}

const numberOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const natureStateOf = (value: unknown): NatureState =>
  value === 'known' || value === 'suspect' ? value : 'unknown';

/** 卡片数据：当前战斗的野怪 + 上一只（抓完/结算后保留供核对）。 */
export interface WildUnitsState {
  current: WildUnitView[];
  previous: WildUnitView[];
}

/**
 * 解析 `wildUnitsJson`（`{"current":[..],"previous":[..]}`）。
 * 非法 JSON / 形状不符 ⇒ `null`（调用方保持现状，不把坏载荷当清空信号）；
 * 合法空对象（两个空数组）⇒ 两块都空（= 清空展示，但上一只由 Rust 侧转存）。
 */
export function parseWildUnits(json: string): WildUnitsState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const current = parseRows(obj.current);
  const previous = parseRows(obj.previous);
  if (current === null || previous === null) return null;
  return { current, previous };
}

function parseRows(value: unknown): WildUnitView[] | null {
  if (!Array.isArray(value)) return null;
  const units: WildUnitView[] = [];
  for (const row of value) {
    if (typeof row !== 'object' || row === null) continue;
    const obj = row as Record<string, unknown>;
    units.push({
      name: typeof obj.name === 'string' && obj.name ? obj.name : null,
      confId: numberOrNull(obj.confId),
      level: numberOrNull(obj.level),
      natureId: numberOrNull(obj.natureId),
      natureState: natureStateOf(obj.natureState),
      natureReason: typeof obj.natureReason === 'string' ? obj.natureReason : null,
      rawNature: numberOrNull(obj.rawNature),
      variant: obj.variant === true,
      mutation: numberOrNull(obj.mutation),
      blood: numberOrNull(obj.blood),
      gender: numberOrNull(obj.gender),
      heightPercent: numberOrNull(obj.heightPercent),
      weightPercent: numberOrNull(obj.weightPercent),
      heightCm: numberOrNull(obj.heightCm),
      weightG: numberOrNull(obj.weightG),
      voice: numberOrNull(obj.voice),
      maxHp: numberOrNull(obj.maxHp),
    });
  }
  return units;
}

/**
 * 整数定点换算（**不四舍五入、不去精度**）：`value / 10^decimals` 按整数位拆分后拼字符串。
 *
 * 为什么不用 `toFixed`：`toFixed` 会四舍五入且固定补零（`45.9` 显示成 `45.900`，
 * `0.7655` 被抹成 `0.766`）——数值显示必须与协议值逐位一致（同类工具 4.2 的
 * 「体重小数点优化 / 去除四舍五入」就是踩了这个坑）。
 */
function fixedExact(value: number, decimals: number): string {
  const negative = value < 0;
  const abs = Math.abs(Math.trunc(value));
  const unit = 10 ** decimals;
  const whole = Math.floor(abs / unit);
  const frac = abs % unit;
  const fracText = frac === 0 ? '' : `.${String(frac).padStart(decimals, '0').replace(/0+$/, '')}`;
  return `${negative ? '-' : ''}${whole}${fracText}`;
}

/** 身高：协议单位 cm，显示米（75 → `0.75m`；200 → `2m`；尾零不补）。 */
export function formatHeight(cm: number | null): string | null {
  return cm === null ? null : `${fixedExact(cm, 2)}m`;
}

/**
 * 体重：协议单位 g → 千克，**两位小数、截断（不四舍五入）**。
 *
 * 口径来源：同类工具 5.1 `display_format.formatWeightGrams`（`Math.floor(v*100 + 1e-7)/100`），
 * 与游戏内体重显示一致（47454g → `47.45kg`，302462g → `302.46kg`）。
 * 注意：这会丢掉克级精度（302.462 → 302.46），若后续需要精确值可改回 3 位/去尾零。
 */
export function formatWeight(grams: number | null): string | null {
  if (grams === null) return null;
  const kg = Math.floor((grams / 1000) * 100 + 1e-7) / 100;
  return `${kg.toFixed(2)}kg`;
}

/** 性别符号：1 → `♂`，2 → `♀`，其余 `null`。 */
export function formatGender(gender: number | null): string | null {
  if (gender === 1) return '♂';
  if (gender === 2) return '♀';
  return null;
}

/** 百分位：`(203, 86)` → `86%`；缺值 `null`。 */
export function formatPercent(percent: number | null): string | null {
  return percent === null ? null : `${Math.round(percent)}%`;
}

/** 声音：带符号分贝（46 → `+46dB`，-15 → `-15dB`，0 → `0dB`）。 */
export function formatVoice(voice: number | null): string | null {
  if (voice === null) return null;
  return `${voice > 0 ? '+' : ''}${voice}dB`;
}

/** 性格展示：`known` 给名字；`suspect` 给「名字（待核对）」；其余 `null` = 未定。 */
export function formatNature(
  unit: Pick<WildUnitView, 'natureState' | 'natureId' | 'rawNature'>,
  names: Record<number, string>,
  pendingSuffix: string,
): string | null {
  if (unit.natureState === 'known' && unit.natureId !== null) {
    return names[unit.natureId] ?? String(unit.natureId);
  }
  if (unit.natureState === 'suspect' && unit.rawNature !== null) {
    const name = names[unit.rawNature] ?? String(unit.rawNature);
    return `${name}（${pendingSuffix}）`;
  }
  return null;
}
