/**
 * ADR-456 P0：技能「本次施放新增异常层数」的图鉴文案解析（估算，非真值）。
 *
 * 目的：B 面板常驻结算区已经能算「存量 DoT + 冻线」，但引燃/剧毒/冰点这类
 * **状态技能**的伤害全部来自本次新增层数；P0 先用官方 `description` 文案解析，
 * P1 换完整引擎单技能预览（`battle_turn_preview`，含特性/星陨/转化类）。
 *
 * 口径纪律（L1-019）：
 * - 只认官方文案里的 `敌方获得N层<desc_id=1001/1002/1004/1014>`；
 * - 基础值取**首个**匹配（后续「若…额外获得」视为条件，不计入）；
 * - 连击技若文案写明「N连击」且状态层数写在「每次连击」后，基础值 ×N；
 * - 应对分支单独解析：`改为获得N层` = 覆盖，`额外获得N层` = 基础 + N；
 * - 解析不到 / 转化类（毒雾、焚烧烙印、充分燃烧、极寒领域翻倍等）⇒ null，
 *   由 UI 标「未计入」，禁止编数字。
 *
 * [TODO·ADR-456 P1] 完整引擎预览落地后本模块退役，层数从引擎效果解析直出。
 */

export interface StatusDelta {
  poison?: number;
  poisonMark?: number;
  burn?: number;
  parasite?: number;
  freeze?: number;
}

export interface SkillStatusDelta {
  /** 非应对分支（默认视图）。 */
  base: StatusDelta;
  /** 应对成功分支；缺省 = 与 base 相同。 */
  counter?: StatusDelta;
}

const DESC_TO_KIND: Record<string, keyof StatusDelta> = {
  '1001': 'poison',
  '1002': 'burn',
  '1004': 'freeze',
  '1014': 'poisonMark',
};

/** `获得N层<desc_id=XXXX>名称</>`；应对段常见省略 desc_id（「额外获得5层」指回上一个状态）。 */
const GAIN_RE = /(改为|额外获得|获得)(?:获得)?(\d+)层(?:<desc_id=(1001|1002|1004|1014)>([^<]*)<\/>)?/g;

/** 基础段最后一个状态族（供应对段省略 desc_id 时回指）。 */
function lastKindOf(clause: string): keyof StatusDelta | null {
  let last: keyof StatusDelta | null = null;
  for (const m of clause.matchAll(/<desc_id=(1001|1002|1004|1014)>/g)) {
    last = DESC_TO_KIND[m[1]] ?? last;
  }
  return last;
}

function addTo(target: StatusDelta, kind: keyof StatusDelta, n: number): void {
  if (!Number.isFinite(n) || n <= 0) return;
  target[kind] = (target[kind] ?? 0) + n;
}

function parseClause(
  clause: string,
  hits: number,
  seed: StatusDelta | undefined,
  isCounter: boolean,
  fallbackKind: keyof StatusDelta | null,
): StatusDelta {
  const out: StatusDelta = { ...(seed ?? {}) };
  const seenBase = new Set<keyof StatusDelta>();
  let firstMatch = true;
  GAIN_RE.lastIndex = 0;
  for (const m of clause.matchAll(GAIN_RE)) {
    const [, verb, rawN, descId, name] = m;
    // 应对段省略 desc_id（「额外获得5层」/「改为获得8层」）⇒ 回指基础段最后一个状态。
    const kind = descId ? DESC_TO_KIND[descId] : fallbackKind;
    const n = Number(rawN);
    if (!kind || !Number.isFinite(n) || n <= 0) continue;
    // 名称必须与 desc_id 同义（防数据串行）；「中毒印记」只允许 1014。
    if (descId && kind === 'poisonMark' && !name.includes('中毒印记')) continue;
    if (descId && kind !== 'poisonMark' && name.includes('印记')) continue;
    // 连击：只对首个匹配乘段数（后续「若…额外获得」是条件，不乘）。
    const apply = firstMatch && /连击/.test(clause) ? n * hits : n;
    if (verb === '改为') {
      out[kind] = apply;
    } else if (verb === '额外获得') {
      // 基础段里的「额外获得」是条件性追加（星火/捆缚），不计入基础；
      // 应对段里是明确追加（冰点），加在 base 上。
      if (isCounter) addTo(out, kind, apply);
    } else if (isCounter) {
      // 应对段直接「获得N层」= 在基础之上追加（冰墙 base 为空时即 2）。
      addTo(out, kind, apply);
    } else if (!seenBase.has(kind)) {
      // 基础：每种状态只取首个「获得」，后续条件性「获得」不计。
      out[kind] = apply;
      seenBase.add(kind);
    }
    firstMatch = false;
  }
  return out;
}

function isEmpty(d: StatusDelta): boolean {
  return !d.poison && !d.poisonMark && !d.burn && !d.parasite && !d.freeze;
}

/**
 * 解析官方技能描述 → 本次施放新增层数（基础/应对两分支）。
 * @param description 官方 `description`（含 `<desc_id=…>` 标签）；空/无匹配 ⇒ null。
 * @param hits 技能基础连击数（图鉴 `maxHits`；缺省 1）。仅当文案含「N连击」时生效。
 */
export function parseSkillStatusDelta(
  description: string | null | undefined,
  hits = 1,
): SkillStatusDelta | null {
  if (typeof description !== 'string' || description.length === 0) return null;
  // 连击数：优先用文案里的「N连击」（如「2连击，每次连击使敌方获得1层」），否则用入参。
  const hitMatch = description.match(/(\d+)\s*连击/);
  const hitCount = hitMatch ? Math.max(1, Math.min(10, Number(hitMatch[1]))) : Math.max(1, Math.min(10, hits));
  const idx = description.indexOf('应对');
  const baseClause = idx >= 0 ? description.slice(0, idx) : description;
  const counterClause = idx >= 0 ? description.slice(idx) : '';
  const baseKind = lastKindOf(baseClause);
  const base = parseClause(baseClause, hitCount, undefined, false, null);
  const counter = counterClause ? parseClause(counterClause, hitCount, base, true, baseKind) : undefined;
  if (isEmpty(base) && (!counter || isEmpty(counter))) return null;
  return { base, ...(counter ? { counter } : {}) };
}

/** 分支选择：应对视图默认取 counter（无则 base）；未应对视图取 base。 */
export function statusDeltaForView(
  delta: SkillStatusDelta | null,
  counterView: boolean,
): StatusDelta | null {
  if (!delta) return null;
  const picked = counterView ? delta.counter ?? delta.base : delta.base;
  return isEmpty(picked) ? null : picked;
}
