/**
 * 属性组合宇宙预算表数据层（ADR-131 契约消费端）
 *
 * 数据源：public/data/type_combo_scores.json（由 `cargo run -p data-pipeline
 * --bin pet_rating_gen` 生成，sync-seed-data.mjs 构建时同步——Rust Core 单源
 * 公式产物，客户端零计算，禁止端侧再造公式 L1-016/L1-018）。
 *
 * 语义：171 行 = 18 单属性 + 153 无序双属性组合的**固定参照系**。属性维分数 =
 * 组合原始分（负平均承伤倍率）在本表 raw 池内的百分位（并列取平均名次）——
 * 与形态池构成无关，新形态入池不挪动既有分。图鉴属性维（dims.type）与属性
 * 克制计算器「模拟属性」呈现的分数同源同数。
 *
 * 组合键契约（跨端同实现）：各属性英文名小写、去重、字典序升序、`+` 连接
 * （`fire` / `fire+water`）；双属性无序（防守面倍率乘积交换律）。
 *
 * ✅ 符合 L1-001（数据层独立）、L1-018（数值 Rust Core 单源）、L2-004（可独立单测）
 */

/** 属性组合宇宙行（对齐生成器 pet_rating_gen 产物 schema）。 */
export interface TypeComboScoreRow {
  /** 归一组合键（字典序 + `+` 连接）。 */
  key: string;
  /** 组成属性（字典序升序，1~2 个）。 */
  types: string[];
  /** 负平均承伤倍率（越高防守面越好）。 */
  raw: number;
  /** 属性分（组合宇宙百分位 0~100）。 */
  score: number;
  /** 防守面名次（1 = 最好；同 raw 并列共享最优名次）。 */
  rank: number;
  weaknesses: string[];
  resists: string[];
  /** STAB 打击面画像（ADR-133 P1，小写规范键）：超效覆盖的防守属性集合。 */
  stabSeCoverage: string[];
  /** 双抗缺口：两个 STAB 都打不动（≤0.5）的防守属性集合。 */
  stabWalled: string[];
  /** 对 18 单属性均匀分布的期望择优倍率。 */
  stabEvenExpected: number;
}

/** 原始 JSON 条目（宽松类型，仅本模块内部使用）。 */
interface RawCombo {
  key?: string;
  types?: string[];
  raw?: number;
  score?: number;
  rank?: number;
  weaknesses?: string[];
  resists?: string[];
  stab_se_coverage?: string[];
  stab_walled?: string[];
  stab_even_expected?: number;
}

/**
 * 归一组合键（跨端契约）：小写、去重、字典序升序、`+` 连接。
 * 非法输入（空 / 非字符串）逐项剔除；全剔除 → 空串（查表必不命中）。
 */
export function typeComboKeyOf(types: ReadonlyArray<string>): string {
  const norm = Array.from(
    new Set(types.map((s) => (typeof s === 'string' ? s.trim().toLowerCase() : '')).filter(Boolean)),
  ).sort();
  return norm.join('+');
}

// ── 加载（永久内存缓存，对齐 petDimensionScores 模式） ──

let rowsCache: TypeComboScoreRow[] | null = null;
let rowsLoading: Promise<TypeComboScoreRow[]> | null = null;

function fromRaw(r: RawCombo): TypeComboScoreRow | null {
  if (!r.key || !Array.isArray(r.types) || r.types.length < 1 || r.types.length > 2) return null;
  return {
    key: r.key,
    types: r.types,
    raw: typeof r.raw === 'number' ? r.raw : 0,
    score: typeof r.score === 'number' ? r.score : 0,
    rank: typeof r.rank === 'number' ? r.rank : 0,
    weaknesses: r.weaknesses ?? [],
    resists: r.resists ?? [],
    stabSeCoverage: r.stab_se_coverage ?? [],
    stabWalled: r.stab_walled ?? [],
    stabEvenExpected: typeof r.stab_even_expected === 'number' ? r.stab_even_expected : 0,
  };
}

/** 组合宇宙全表（数据缺失/加载失败 → 空数组，调用方按无数据隐藏分数行）。 */
export function loadTypeComboScores(): Promise<TypeComboScoreRow[]> {
  if (rowsCache) return Promise.resolve(rowsCache);
  if (!rowsLoading) {
    rowsLoading = fetch(`${import.meta.env.BASE_URL}data/type_combo_scores.json`, {
      cache: 'no-cache',
    })
      .then((resp) => (resp.ok ? resp.json() : { combos: [] }))
      .then((data: { combos?: RawCombo[] }) => {
        const rows: TypeComboScoreRow[] = [];
        for (const raw of data.combos ?? []) {
          const row = fromRaw(raw);
          if (row) rows.push(row);
        }
        rowsCache = rows;
        return rows;
      })
      .catch(() => {
        rowsCache = [];
        return rowsCache;
      });
  }
  return rowsLoading;
}

/** 按（未归一的）属性列表查组合行；不命中 → null（如数据未加载 / 未知属性）。 */
export function findTypeCombo(
  rows: ReadonlyArray<TypeComboScoreRow>,
  types: ReadonlyArray<string>,
): TypeComboScoreRow | null {
  const key = typeComboKeyOf(types);
  if (!key) return null;
  return rows.find((r) => r.key === key) ?? null;
}
