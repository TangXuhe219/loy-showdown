/**
 * {t('type_chart_title')}页（对齐 Flutter TypeChartPage）
 * 两个视觉分区：
 * 1. {t('type_chart_analysis')}：选择 1~2 个属性，查看攻击/防守视角的克制与抵抗关系；
 *    防守视角（模拟双属性）附「属性分行」（ADR-131：组合宇宙预算表查表，
 *    与图鉴属性维同数同源，禁再造公式）
 * 2. {t('type_chart_full_table')}：18×18 矩阵（绿×2 克制 / 红×无抵抗 / 灰全命中中性）；行=攻击方、列=防守方；点击行首/列首固定标记该行/列
 *    打击面计算器（ADR-262，2026-11-03 用户口径）：开启后进攻方 chips = 队伍技能属性池，
 *    防守方自动勾选「被 ≥1 个进攻方属性克制 ×2 及以上」的属性（并集口径，派生只读）；
 *    防守方列标题下方呈现被克制的属性数量；进攻方取消勾选即同步取消；
 *    关闭开关回到手动标记（手动防守标记保留不丢失）。
 * 语义色（对齐 Flutter）：克制 success 绿 / 抵抗 error 红（莫兰迪变体）
 * 自适应：compact 下矩阵横向滚动（对齐 Flutter ScrollController 行为）
 *
 * ✅ 符合 L1-003（倍率查询在 typeChartCatalog；P1-12 攻/防视角分档计算在页面内：
 *    防守视角双属性复合口径 3x/2x/0.5x/0.25x（先加后乘），对齐 Flutter _buildDefenderAnalysis；
 *    攻击视角为单属性口径（技能只有单属性），每个选中属性各出一节，对齐 Flutter _buildAttackerAnalysis
 *    「每个 selectedType 各一张单属性卡」，不做多属性合并）
 * ✅ 符合 L1-007/008（样式取 shared-ui tokens） */
import { useEffect, useMemo, useRef, useState } from 'react';
import { trackEvent } from '../service/eventTracker';
import { TrackEvents } from '../analytics/trackEvents.generated';

import { useTranslation } from 'react-i18next';
import { Crosshair, Eraser, Loader2, Save } from 'lucide-react';
import { colors, spacing, typography, TypeIcon, allElementTypes, getTypeColor, getTypeName, battleState, tint, HarmonyCard, useToast, borderRadius } from '@loyshowdown/shared-ui';
import {
  loadTypeChart,
  multiplierOf,
  multiplierAgainst,
  type TypeChart,
} from '../data/typeChartCatalog';
import {
  findTypeCombo,
  loadTypeComboScores,
  type TypeComboScoreRow,
} from '../data/typeComboScores';
import { triggerDownload } from '../utils/downloadFile';
import { TypeMetaPanel } from '../components/TypeMetaPanel';

/** 语义色（对齐 Flutter AppColors.success/error 莫兰迪变体） */
const SUCCESS_GREEN = battleState.resist;
const ERROR_RED = battleState.weak;

/** 克制符号（矩阵单元格：单对单倍率仅 2/0.5/1，×2/×½ 即精确值） */
function cellOf(multiplier: number): { symbol: string; bg: string; fg: string } {
  if (multiplier > 1) {
    return { symbol: '×2', bg: tint(colors.success, 14), fg: SUCCESS_GREEN };
  }
  if (multiplier < 1) {
    return { symbol: '×½', bg: tint(battleState.weak, 14), fg: ERROR_RED };
  }
  return { symbol: '·', bg: colors.surfaceSecondary, fg: colors.textTertiary };
}

/** 视角分档行：标签 key + 语义色 + 条目（属性 + 倍率符号，P1-12 精度显示） */
interface MatchupRow {
  labelKey: string;
  color: string;
  entries: Array<{ type: string; symbol: string }>;
}

/** 攻击视角（单属性攻击者）：该属性技能克制（×2）/ 被抵抗（×0.5）的防守属性两档。
 * 技能只有单属性，故一次只算一个攻击属性；选中多个属性时由调用方各出一节（每属性一节），
 * 对齐 Flutter _buildAttackerAnalysis「每个 selectedType 各一张单属性卡」，不做多属性合并 */
function attackRows(chart: TypeChart, atkType: string, allTypes: string[]): MatchupRow[] {
  const effective: Array<{ type: string; symbol: string }> = [];
  const resisted: Array<{ type: string; symbol: string }> = [];
  for (const def of allTypes) {
    const v = multiplierOf(chart, atkType, def);
    if (v > 1) effective.push({ type: def, symbol: `${v}x` });
    else if (v < 1) resisted.push({ type: def, symbol: `${v}x` });
  }
  const rows: MatchupRow[] = [];
  if (effective.length > 0) rows.push({ labelKey: 'type_chart_attack_effective', color: SUCCESS_GREEN, entries: effective });
  if (resisted.length > 0) rows.push({ labelKey: 'type_chart_attack_resisted', color: ERROR_RED, entries: resisted });
  return rows;
}

/** 防守视角：双属性复合倍率分四档（对齐 Flutter _buildDefenderAnalysis 的 calculateTypeModifier：
 * 克制加法 1+weakCount、抵抗乘法 ×0.5^resistCount、先加后乘 → 3x/2x/0.5x/0.25x，非纯乘法） */
function defenseRows(chart: TypeChart, defTypes: string[], allTypes: string[]): MatchupRow[] {
  if (defTypes.length === 0) return [];
  const triple: Array<{ type: string; symbol: string }> = [];
  const double: Array<{ type: string; symbol: string }> = [];
  const half: Array<{ type: string; symbol: string }> = [];
  const quarter: Array<{ type: string; symbol: string }> = [];
  for (const atk of allTypes) {
    const modifier = multiplierAgainst(chart, atk, defTypes);
    if (modifier >= 3) triple.push({ type: atk, symbol: '3x' });
    else if (modifier >= 2) double.push({ type: atk, symbol: '2x' });
    else if (modifier <= 0.25) quarter.push({ type: atk, symbol: '0.25x' });
    else if (modifier < 1) half.push({ type: atk, symbol: '0.5x' });
  }
  const rows: MatchupRow[] = [];
  if (triple.length > 0) rows.push({ labelKey: 'type_chart_super_3x', color: ERROR_RED, entries: triple });
  if (double.length > 0) rows.push({ labelKey: 'type_chart_super_2x', color: ERROR_RED, entries: double });
  if (half.length > 0) rows.push({ labelKey: 'type_chart_resist_half', color: SUCCESS_GREEN, entries: half });
  if (quarter.length > 0) rows.push({ labelKey: 'type_chart_resist_quarter', color: SUCCESS_GREEN, entries: quarter });
  return rows;
}

/** 克制分析分区（攻击或防守视角的分档列表；对齐 Flutter _buildMultiplierRow） */
function MatchupSection({
  title,
  hint,
  rows,
}: {
  title: string;
  hint?: string;
  rows: MatchupRow[];
}) {
  const { t } = useTranslation();
  return (
    <div style={{ flex: 1, minWidth: 200 }}>
      <div style={{ ...typography.body, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
        {title}
      </div>
      {hint && (
        <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.sm }}>{hint}</div>
      )}
      {rows.length === 0 ? (
        <div style={{ fontSize: 13, color: colors.textTertiary }}>{t('type_chart_no_relation')}</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          {rows.map((row) => (
            <div key={row.labelKey}>
              <div style={{ fontSize: 12, color: row.color, fontWeight: 600, marginBottom: 4 }}>{t(row.labelKey)}</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.xs }}>
                {row.entries.map((e) => (
                  <div key={e.type} style={{ display: 'flex', alignItems: 'center', gap: spacing.xs }}>
                    <TypeIcon type={e.type} size={16} />
                    <span style={{ fontSize: 12, color: row.color, fontWeight: 600, minWidth: 34 }}>
                      {e.symbol}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 矩阵标记 chip 列（对齐 Flutter type_chart_page.dart _buildGridSelectors 单列：
 * 选中=品牌浅底+品牌色字，未选中=次级底+细边；与表头行/列点击共用 markedAtk/markedDef Set 多选状态）。
 * 打击面计算模式（ADR-262）：readOnly=true 时防守列为派生只读（点击不响应），
 * countLabel 显示在列标题下方（防守方上方呈现被克制的属性数量）。 */
function MarkChipColumn({
  label,
  marked,
  onToggle,
  readOnly = false,
  countLabel,
}: {
  label: string;
  marked: string[];
  onToggle: (t: string) => void;
  readOnly?: boolean;
  countLabel?: string;
}) {
  const { t } = useTranslation();
  return (
    <div style={{ flex: 1, minWidth: 160 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: 4 }}>{label}</div>
      {countLabel && (
        <div style={{ fontSize: 11, fontWeight: 600, color: SUCCESS_GREEN, marginBottom: 4 }}>{countLabel}</div>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {allElementTypes.map((tp) => {
          const active = marked.includes(tp);
          return (
            <span
              key={tp}
              role={readOnly ? undefined : 'button'}
              tabIndex={readOnly ? -1 : 0}
              onClick={readOnly ? undefined : () => onToggle(tp)}
              onKeyDown={
                readOnly
                  ? undefined
                  : (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onToggle(tp);
                      }
                    }
              }
              title={getTypeName(t, tp)}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 2, padding: '3px 6px',
                borderRadius: borderRadius.r6, cursor: readOnly ? 'default' : 'pointer', fontSize: 11,
                background: active ? colors.primarySoft : colors.surfaceSecondary,
                border: `${active ? 1.5 : 0.5}px solid ${active ? colors.primary : colors.border}`,
                color: active ? colors.primary : colors.text,
                fontWeight: active ? 700 : 400,
              }}
            >
              <TypeIcon type={tp} size={14} />
              {getTypeName(t, tp)}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** 属性克制表*/
export default function TypeChartPage() {
  // ADR-048 F-1：属性克制表浏览。
  useEffect(() => {
    trackEvent(TrackEvents.TYPE_CHART_VIEW);
  }, []);
  const [chart, setChart] = useState<TypeChart | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 属性组合宇宙预算表（ADR-131）：模拟防守属性区「属性分」查表数据。
  const [comboRows, setComboRows] = useState<TypeComboScoreRow[]>([]);
  // 克制分析：选中的属性（最新2 个，模拟双属性）
  const [selected, setSelected] = useState<string[]>([]);
  // 完整矩阵标记（Set 多选，可多行+多列同时标记，对齐 Flutter _markedAttackers/_markedDefenders）
  const [markedAtk, setMarkedAtk] = useState<string[]>([]);
  const [markedDef, setMarkedDef] = useState<string[]>([]);
  // 打击面计算器（ADR-262，2026-11-03 用户口径；同日追加拍板：默认开启，可手动关闭）：
  // 开启后进攻方 chips = 队伍技能属性池（并集），
  // 防守方自动勾选「被 ≥1 个进攻方属性克制 ×2 及以上」的属性（派生只读）；
  // 进攻方取消勾选即重算，不再被任一剩余属性克制的防守方自动取消；
  // 关闭开关回到手动标记（开启前的手动防守标记保留、不丢失）。
  const [coverageMode, setCoverageMode] = useState(true);
  // 导出 PNG（对齐 Flutter _exportGridAsPng：转圈 + 提示）
  const gridRef = useRef<HTMLTableElement>(null);
  const [exporting, setExporting] = useState(false);
  const { toast } = useToast();

  const { t } = useTranslation();

  useEffect(() => {
    loadTypeChart()
      .then(setChart)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    // 组合宇宙表为独立产物：加载失败静默空表（分数行隐藏，不阻塞克制分析）。
    loadTypeComboScores().then(setComboRows).catch(() => setComboRows([]));
  }, []);

  /** 攻/防视角（克制分析；P1-12：攻两档 2x/0.5x，防乘积叠加四档 3x/2x/0.5x/0.25x）。
   * 攻击视角为单属性口径（技能只有单属性），每个选中属性各一节，不做多属性合并。 */
  const atkRowsByType = useMemo(
    () => (chart ? selected.map((s) => ({ type: s, rows: attackRows(chart, s, allElementTypes) })) : []),
    [chart, selected],
  );
  const defRows = useMemo(
    () => (chart ? defenseRows(chart, selected, allElementTypes) : []),
    [chart, selected],
  );

  /** 模拟防守属性的属性分（ADR-131）：查组合宇宙预算表，与图鉴属性维同数同源。 */
  const comboScore = useMemo(() => findTypeCombo(comboRows, selected), [comboRows, selected]);

  /** 属性选择切换（与 Flutter _toggleType 一致：最新2 个，满则替换最早） */
  const toggleType = (t: string) => {
    setSelected((prev) => {
      if (prev.includes(t)) return prev.filter((x) => x !== t);
      if (prev.length < 2) return [...prev, t];
      return [...prev.slice(1), t];
    });
  };

  /** 打击面派生集（并集口径 = 单独计算叠加，ADR-262）：每个进攻方属性单独查表（单属性口径），
   * 防守属性 d 自动勾选 ⇔ ∃ 选中攻击方 a 使 multiplierOf(a→d) > 1；额外勾选 B 只叠加 B 单独的克制面，
   * 不做任何多攻击属性组合的复合倍率计算（无 multiplierAgainst 式双攻合成，无 ×4/3x 组合值）。
   * 单属性克制表数值域仅 {2, 0.5, 1}（无 0 倍），故 >1 ⇔ ×2 及以上。 */
  const autoDefMarks = useMemo(() => {
    if (!coverageMode || !chart) return [];
    return allElementTypes.filter((d) => markedAtk.some((a) => multiplierOf(chart, a, d) > 1));
  }, [coverageMode, chart, markedAtk]);

  /** 展示用防守标记：计算器开启 = 派生集（只读）；关闭 = 手动标记 */
  const effectiveDefMarks = coverageMode ? autoDefMarks : markedDef;

  /** 行/列标记 toggle（Set 多选，对齐 Flutter _toggleAttacker/_toggleDefender） */
  const toggleMarkedAtk = (type: string) => {
    setMarkedAtk((prev) => (prev.includes(type) ? prev.filter((x) => x !== type) : [...prev, type]));
  };
  const toggleMarkedDef = (type: string) => {
    setMarkedDef((prev) => (prev.includes(type) ? prev.filter((x) => x !== type) : [...prev, type]));
  };

  /** 清除全部标记（对齐 Flutter _clearAllMarks） */
  const clearAllMarks = () => {
    setMarkedAtk([]);
    setMarkedDef([]);
  };
  const hasMarks = markedAtk.length > 0 || markedDef.length > 0;

  /** 导出克制表 PNG（html2canvas 动态加载；对齐 Flutter RepaintBoundary.toImage） */
  const exportGridAsPng = async () => {
    if (exporting || !gridRef.current) return;
    setExporting(true);
    try {
      const html2canvas = (await import('html2canvas')).default;
      const canvas = await html2canvas(gridRef.current, {
        backgroundColor: colors.background,
        scale: 2,
      });
      const url = canvas.toDataURL('image/png');
      triggerDownload(url, `type_chart_${Date.now()}.png`);
      toast(t('type_chart_export_success'), 'success');
    } catch (e) {
      toast(t('type_chart_export_fail', { message: e instanceof Error ? e.message : String(e) }), 'error');
    } finally {
      setExporting(false);
    }
  };

  if (error) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.error }}>
        {t('loading')} {error}
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.xl }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: spacing.md }}>
        <h1 style={{ ...typography.h1, color: colors.text }}>{t('type_chart_title')}</h1>
        <span style={{ ...typography.bodySmall, color: colors.textSecondary }}>
          {t('type_chart_subtitle')}        </span>
      </div>

      {/* 克制分析 */}
      <HarmonyCard
        variant="standard"
        padding={`${spacing.md}px`}
        style={{ marginBottom: spacing.md }}
      >
        <div style={{ ...typography.body, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
          {t('type_chart_analysis')}
        </div>
        <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.md }}>
          {t('type_chart_analysis_hint')}        </div>
        <div data-testid="type_selector" style={{ display: 'flex', gap: spacing.xs, flexWrap: 'wrap', marginBottom: spacing.md }}>
          {allElementTypes.map((tp) => (
            <div
              key={tp}
              onClick={() => toggleType(tp)}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 8px',
                borderRadius: borderRadius.chip, cursor: 'pointer',
                background: selected.includes(tp) ? getTypeColor(tp).background : 'transparent',
                border: `1px solid ${selected.includes(tp) ? getTypeColor(tp).color : colors.border}`,
              }}
            >
              <TypeIcon type={tp} size={20} />
              <span style={{ fontSize: 13, color: colors.text }}>{getTypeName(t, tp)}</span>
            </div>
          ))}
        </div>
        {selected.length > 0 && (
          <div style={{ display: 'flex', gap: spacing.md, flexWrap: 'wrap' }}>
            {/* 攻击视角：每个选中属性各一节（技能只有单属性，对齐 Flutter 每属性一张攻击方卡） */}
            <div
              data-testid="attacker_analysis"
              style={{ flex: 1, minWidth: 220, display: 'flex', flexDirection: 'column', gap: spacing.md }}
            >
              {atkRowsByType.map((item) => (
                <MatchupSection
                  key={item.type}
                  title={t('type_chart_attack_title_format', { view: t('type_chart_attack_view'), types: getTypeName(t, item.type) })}
                  rows={item.rows}
                />
              ))}
            </div>
            <div data-testid="defender_analysis" style={{ flex: 1, minWidth: 220 }}>
              {/* 属性分（ADR-131）：模拟防守组合在宇宙预算表中的分数——
                  与图鉴属性维同数同源；表未命中（未加载/未知属性）不渲染。 */}
              {comboScore && (
                <div
                  data-testid="combo_score_line"
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: spacing.sm,
                    flexWrap: 'wrap',
                    padding: `${spacing.sm}px ${spacing.md}px`,
                    marginBottom: spacing.sm,
                    borderRadius: borderRadius.md,
                    background: colors.surfaceSecondary,
                  }}
                >
                  <span style={{ fontSize: 12, color: colors.textSecondary }}>
                    {t('type_chart_combo_score_label')}
                  </span>
                  <span style={{ ...typography.body, fontWeight: 700, color: colors.text }}>
                    {comboScore.score}
                  </span>
                  <span style={{ fontSize: 12, color: colors.textTertiary }}>
                    {t('type_chart_combo_score_meta_format', {
                      mult: (-comboScore.raw).toFixed(2),
                      rank: comboScore.rank,
                      total: comboRows.length,
                    })}
                    {' · '}
                    {t('type_chart_combo_stab_format', {
                      se: comboScore.stabSeCoverage.length,
                      walled: comboScore.stabWalled.length,
                    })}
                  </span>
                </div>
              )}
              <MatchupSection
                title={t('type_chart_defense_title_format', { view: t('type_chart_defense_view'), types: selected.map((s) => getTypeName(t, s)).join(' / ') })}
                hint={t('type_chart_defense_hint')}
                rows={defRows}
              />
            </div>
          </div>
        )}
      </HarmonyCard>

      {/* 完整克制表*/}
      <HarmonyCard variant="standard" padding={`${spacing.md}px`}>
        {/* 标题栏：标题 + 清除标记（无标记禁用）+ 导出图片（对齐 Flutter 标题栏） */}
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap', marginBottom: spacing.xs }}>
          <div style={{ ...typography.body, fontWeight: 600, color: colors.text, flex: 1, minWidth: 120 }}>
            {t('type_chart_full_table')}
          </div>
          <button
            data-testid="coverage_toggle"
            onClick={() => setCoverageMode((v) => !v)}
            title={t('type_chart_coverage_hint')}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 10px',
              borderRadius: borderRadius.md, cursor: 'pointer',
              background: coverageMode ? colors.primarySoft : 'transparent',
              border: `1px solid ${coverageMode ? colors.primary : colors.border}`,
              color: coverageMode ? colors.primary : colors.textSecondary,
              fontSize: 12, fontWeight: coverageMode ? 700 : 400,
            }}
          >
            <Crosshair size={14} />
            {t('type_chart_coverage_toggle')}
          </button>
          <button
            data-testid="clear_marks"
            onClick={clearAllMarks}
            disabled={!hasMarks}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 10px',
              borderRadius: borderRadius.md, border: 'none', cursor: hasMarks ? 'pointer' : 'default',
              background: 'transparent', color: hasMarks ? colors.textSecondary : colors.textTertiary,
              fontSize: 12, opacity: hasMarks ? 1 : 0.5,
            }}
          >
            <Eraser size={14} />
            {t('type_chart_clear_marks')}
          </button>
          <button
            data-testid="export_png"
            onClick={exportGridAsPng}
            disabled={exporting}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 10px',
              borderRadius: borderRadius.md, border: 'none', cursor: exporting ? 'wait' : 'pointer',
              background: 'transparent', color: colors.primary, fontSize: 12,
            }}
          >
            {exporting ? <Loader2 size={14} style={{ animation: 'typechart-spin 0.8s linear infinite' }} /> : <Save size={14} />}
            {t('type_chart_export_png')}
          </button>
        </div>
        <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.md }}>
          {t('type_chart_full_hint')}
        </div>
        {/* 打击面计算器说明（CORR-UI-024 机制-文案同源：仅在开关开启时呈现派生行为描述） */}
        {coverageMode && (
          <div style={{ fontSize: 12, color: colors.primary, marginBottom: spacing.md }}>
            {t('type_chart_coverage_hint')}
          </div>
        )}
        {/* 矩阵上方标记选择器（⚔️进攻方/🛡️防守方左右双列，对齐 _buildGridSelectors；与表头点击、清除标记共用同一 Set 状态）。
            打击面计算开启时：防守列 = 派生只读，列标题下方呈现被克制的属性数量（ADR-262） */}
        <div style={{ display: 'flex', gap: 8, marginBottom: spacing.md, flexWrap: 'wrap' }}>
          <MarkChipColumn label={t('type_chart_mark_attacker')} marked={markedAtk} onToggle={toggleMarkedAtk} />
          <MarkChipColumn
            label={t('type_chart_mark_defender')}
            marked={effectiveDefMarks}
            onToggle={toggleMarkedDef}
            readOnly={coverageMode}
            countLabel={coverageMode ? t('type_chart_coverage_count_format', { count: autoDefMarks.length }) : undefined}
          />
        </div>
        {/* 横向滚动容器（compact 下横向滚动） */}
        <div data-testid="chart_grid" style={{ overflowX: 'auto' }}>
          <style>{`@keyframes typechart-spin { to { transform: rotate(360deg); } }`}</style>
          <table
            ref={gridRef}
            style={{
              borderCollapse: 'collapse',
              fontSize: 11,
              color: colors.text,
            }}
          >
            <thead>
              <tr>
                <th
                  style={{
                    position: 'sticky',
                    left: 0,
                    background: colors.background,
                    padding: 4,
                    fontWeight: 600,
                    fontSize: 12,
                    color: colors.textSecondary,
                  }}
                >
                  {t('type_chart_atk_def')}                </th>
                {allElementTypes.map((def) => (
                  <th key={def} style={{ padding: 4 }}>
                    <span
                      role={coverageMode ? undefined : 'button'}
                      tabIndex={coverageMode ? -1 : 0}
                      onClick={coverageMode ? undefined : () => toggleMarkedDef(def)}
                      onKeyDown={
                        coverageMode
                          ? undefined
                          : (e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                toggleMarkedDef(def);
                              }
                            }
                      }
                      title={getTypeName(t, def)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 24,
                        height: 24,
                        borderRadius: borderRadius.r6,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: coverageMode ? 'default' : 'pointer',
                        background: effectiveDefMarks.includes(def) ? getTypeColor(def).color : getTypeColor(def).background,
                        color: effectiveDefMarks.includes(def) ? getTypeColor(def).textColor : getTypeColor(def).color,
                      }}
                    >
                      {getTypeName(t, def).charAt(0)}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {allElementTypes.map((atk) => (
                <tr key={atk}>
                  <td
                    style={{
                      position: 'sticky',
                      left: 0,
                      background: colors.background,
                      padding: 4,
                    }}
                  >
                    <span
                      role="button"
                      tabIndex={0}
                      onClick={() => toggleMarkedAtk(atk)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          toggleMarkedAtk(atk);
                        }
                      }}
                      title={getTypeName(t, atk)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 24,
                        height: 24,
                        borderRadius: borderRadius.r6,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        background: markedAtk.includes(atk) ? getTypeColor(atk).color : getTypeColor(atk).background,
                        color: markedAtk.includes(atk) ? getTypeColor(atk).textColor : getTypeColor(atk).color,
                      }}
                    >
                      {getTypeName(t, atk).charAt(0)}
                    </span>
                  </td>
                  {allElementTypes.map((def) => {
                    if (!chart) return <td key={def} style={{ padding: 3 }} />;
                    const m = chart[atk]?.[def] ?? 1;
                    const cell = cellOf(m);
                    // 行/列标记（Set 多选）：全部 18 格铺浅底（含倍率 1 中性格，符号仍显示 ·，
                    // 对齐 type_chart_page.dart _buildGridCell isHighlighted 不区分倍率）。
                    // 打击面计算开启时防守列标记 = 派生集 effectiveDefMarks（ADR-262）
                    const highlighted = markedAtk.includes(atk) || effectiveDefMarks.includes(def);
                    return (
                      <td key={def} style={{ padding: 3 }}>
                        <div
                          style={{
                            width: 30,
                            height: 30,
                            borderRadius: borderRadius.r6,
                            // 克制/抵抗维持绿/红强底白字；中性格标记时铺品牌浅底（primary 为 CSS var 禁拼透明度，用 primarySoft 承接 brand 8% 语义）
                            background: highlighted ? (m > 1 ? '#7CC47A' : m < 1 ? '#D89A94' : colors.primarySoft) : cell.bg, // @theme-fixed: 克制/抵抗高亮强底（固定饱和度，保证与属性色的可区分度）
                            color: highlighted && m !== 1 ? '#FFFFFF' : cell.fg, // @theme-fixed: 高亮强底上的固定白字
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontWeight: 600,
                          }}
                        >
                          {cell.symbol}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </HarmonyCard>

      {/* 环境指数（ADR-133 第三分区）：样本不足时面板自隐藏 */}
      <TypeMetaPanel />
    </div>
  );
}
