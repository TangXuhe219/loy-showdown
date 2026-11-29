/**
 * 属性克制表数据层（type_chart.json → 查询函数）
 *
 * 数据源：/data/type_chart.json，结构 { chart: { 攻击属性: { 防守属性: 倍率 } } }
 * 倍率语义：2.0 克制 / 0.5 抵抗 / 缺省 1.0 无效（中性）。
 *
 * 本模块提供：
 * - loadTypeChart()：加载并缓存克制表
 * - multiplierOf()：单对单倍率查询（缺省 1.0，与 Flutter type_chart.dart 兜底一致）
 * - multiplierAgainst()：攻击属性对防守方（双属性）的复合倍率
 * - defenseView()：克制分析（防守视角，支持双属性）
 *
 * ✅ 符合 L1-001（数据层独立）、L1-002（数据层收口）
 */
import { seedDataSource } from './seedDataSource';
import { assetUrl } from '../utils/assetPath';

/** 克制表：攻击属性 → 防守属性 → 倍率 */
export type TypeChart = Record<string, Record<string, number>>;

// ── 内存缓存 ──
let chartCache: TypeChart | null = null;

/** 加载克制表（内存缓存，幂等） */
export async function loadTypeChart(): Promise<TypeChart> {
  if (chartCache) return chartCache;
  const data = await seedDataSource.loadTypeChart();
  const raw = data as unknown as { chart?: TypeChart };
  chartCache = raw.chart ?? {};
  return chartCache;
}

/** 攻击方 atk 对防守方 def 的倍率（缺省 1.0 中性） */
export function multiplierOf(chart: TypeChart, atk: string, def: string): number {
  return chart[atk]?.[def] ?? 1;
}

/** 克制分析条目 */
export interface MatchupEntry {
  type: string;
  multiplier: number;
}

/** 克制（倍率 > 1） */
export function isEffective(m: number): boolean {
  return m > 1;
}

/** 抵抗（倍率 < 1） */
export function isResisted(m: number): boolean {
  return m < 1;
}

/**
 * 攻击属性 atkType 对防守方（1-2 个防守属性）的复合倍率。
 * 唯一口径 = damage_core calculateTypeModifier（type_chart.dart:61-62 规则注释）：
 * 克制加法叠加 1 + weakCount、抵抗乘法叠加 ×0.5^resistCount、先加后乘
 * （双克 3x / 双抗 0.25x / 一克一抗 1x 自然抵消）。
 * type_chart.json 数值域仅 2.0/0.5/缺省（缺省 = 中性，不参与计数）。
 */
export function multiplierAgainst(chart: TypeChart, atkType: string, defTypes: string[]): number {
  let weakCount = 0;
  let resistCount = 0;
  for (const def of defTypes) {
    const v = chart[atkType]?.[def] ?? 1;
    if (v > 1) weakCount++;
    else if (v > 0 && v < 1) resistCount++;
  }
  return (1 + weakCount) * Math.pow(0.5, resistCount);
}

/**
 * 防守视角：各攻击属性对所选防守属性（1-2 个）的倍率。
 * 双属性复合口径（multiplierAgainst，对齐 Flutter _buildDefenderAnalysis 的
 * calculateTypeModifier；非「取较大倍率」）。
 */
export function defenseView(chart: TypeChart, defTypes: string[], allTypes: string[]): MatchupEntry[] {
  return allTypes.map((atk) => ({
    type: atk,
    multiplier: multiplierAgainst(chart, atk, defTypes),
  }));
}

/** 清理缓存（数据版本变更后强制重载） */
export function clearTypeChartCache(): void {
  chartCache = null;
}

// ── 属性图标解析（2026-08-24 真实接入，对齐 Flutter TypeIcon）──

/**
 * 属性图标本地 URL（`/assets/icons/type/large/{type}.webp`，19 张）。
 * 属性图仅用于数据可视化/属性标识场景（对齐 L1-007 属性色约束）。
 */
export function typeIconUrl(type: string): string {
  return assetUrl(`/assets/icons/type/large/${type}.webp`) ?? '';
}
