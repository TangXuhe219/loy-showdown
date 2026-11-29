/**
 * 属性环境指数面板（ADR-133 P3/P4）—— 属性克制工具页第三分区。
 *
 * 实际实现效果：
 * - 顶部时间栏：赛季/7天/1个月分段（复用 DataHub `TimeRange` 契约与 `data_hub_range_*`
 *   文案）+ 样本数标注（上场口径 · 高段位加权）；双指数排序切换（环境压制/环境联防）；
 * - 18 单属性排行表：属性（图标+名）/ 两个指数分（服务端折叠产物，端侧零计算）/
 *   使用率代表精灵头像行（该属性下上场计数 top）；
 * - 点属性行展开：分数时间序列折线（MiniLineChart：压制实线 + 联防虚线；粒度随窗口
 *   切换 = 日点/周点，图表容器位置尺寸不变）；
 * - **样本闸（拍板 4）**：`sufficient=false`（窗口合格对局 < 500）→ 整区不渲染，
 *   无灰显参考值。
 *
 * ✅ 符合 L1-003（UI 纯渲染，公式在服务端 damage-core 单源）/ L1-007（令牌取色）/
 * L1-005（取数经 api/analytics 收口）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, PetAvatar, TypeIcon, getTypeName, borderRadius } from '@loyshowdown/shared-ui';
import { typeMetaApi, type TimeRange, type TypeMetaResponse } from '../api/analytics';
import { petAvatarUrlByPetName, normalizeNameForLookup } from '../data/petCatalog';
import { loadPetDimensionScores } from '../data/petDimensionScores';
import { POTENTIAL_MIN_COMPOSITE, pickPotential } from '../core/typeMetaPotential';
import { MiniLineChart } from './MiniLineChart';

const TIME_RANGES: TimeRange[] = ['season', '7d', '30d'];
type SortKey = 'pressure' | 'counter';

/** 分数折线序列色（压制=品牌色实线；联防=成功色虚线）。 */
function useSeriesOf(data: TypeMetaResponse | null, type: string) {
  return useMemo(() => {
    if (!data) return { labels: [] as string[], series: [] as Parameters<typeof MiniLineChart>[0]['series'] };
    const labels = data.series.map((b) => b.bucket);
    return {
      labels,
      series: [
        {
          label: 'pressure',
          values: data.series.map((b) => b.pressure[type] ?? null),
          color: colors.primary,
        },
        {
          label: 'counter',
          values: data.series.map((b) => b.counter[type] ?? null),
          color: colors.success,
          dashed: true,
        },
      ],
    };
  }, [data, type]);
}

/** 环境指数分区（数据不足/加载中/失败均不渲染本区）。 */
export function TypeMetaPanel() {
  const { t } = useTranslation();
  const [timeRange, setTimeRange] = useState<TimeRange>('season');
  const [sortKey, setSortKey] = useState<SortKey>('pressure');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [data, setData] = useState<TypeMetaResponse | null>(null);
  // 六维综合分查表（潜力门槛用，本地产物）；加载失败 → 空表 = 全不过门槛不展示。
  const [compositeByForm, setCompositeByForm] = useState<Map<string, number>>(new Map());

  useEffect(() => {
    let alive = true;
    typeMetaApi
      .get(0, timeRange)
      .then((d) => {
        if (alive) setData(d);
      })
      .catch(() => {
        if (alive) setData(null);
      });
    return () => {
      alive = false;
    };
  }, [timeRange]);

  useEffect(() => {
    let alive = true;
    loadPetDimensionScores()
      .then((m) => {
        if (!alive) return;
        const map = new Map<string, number>();
        for (const row of m.values()) {
          map.set(`${normalizeNameForLookup(row.petName)}|${row.formName}`, row.dims.composite);
        }
        setCompositeByForm(map);
      })
      .catch(() => setCompositeByForm(new Map()));
    return () => {
      alive = false;
    };
  }, []);

  const rows = useMemo(() => {
    if (!data) return [];
    return [...data.types].sort((a, b) =>
      sortKey === 'pressure' ? b.pressure_score - a.pressure_score : b.counter_score - a.counter_score,
    );
  }, [data, sortKey]);

  // 样本闸（ADR-133 拍板 4）：不足整区隐藏，无灰显参考值。
  if (!data || !data.sufficient || data.types.length === 0) return null;

  const granularity = timeRange === 'season' ? t('type_meta_granularity_week') : t('type_meta_granularity_day');

  return (
    <HarmonyCard variant="standard" padding={`${spacing.md}px`}>
      <div data-testid="type_meta_panel">
        {/* 头部：标题 + 样本 + 时间分段 + 排序切换 */}
        <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, flexWrap: 'wrap', marginBottom: spacing.sm }}>
          <div style={{ ...typography.body, fontWeight: 600, color: colors.text, flex: 1, minWidth: 120 }}>
            {t('type_meta_title')}
          </div>
          <div style={{ fontSize: 12, color: colors.textTertiary }}>
            {t('type_meta_sample_format', { games: data.sample_games, pets: data.sample_pets })}
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            {TIME_RANGES.map((r) => (
              <button
                key={r}
                data-testid={`type_meta_range_${r}`}
                onClick={() => setTimeRange(r)}
                style={{
                  padding: '4px 10px',
                  borderRadius: borderRadius.md,
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: 12,
                  background: timeRange === r ? colors.primarySoft : 'transparent',
                  color: timeRange === r ? colors.primary : colors.textSecondary,
                  fontWeight: timeRange === r ? 700 : 400,
                }}
              >
                {t(`data_hub_range_${r}`)}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            {(['pressure', 'counter'] as SortKey[]).map((k) => (
              <button
                key={k}
                data-testid={`type_meta_sort_${k}`}
                onClick={() => setSortKey(k)}
                style={{
                  padding: '4px 10px',
                  borderRadius: borderRadius.md,
                  border: `1px solid ${sortKey === k ? colors.primary : colors.border}`,
                  cursor: 'pointer',
                  fontSize: 12,
                  background: 'transparent',
                  color: sortKey === k ? colors.primary : colors.textSecondary,
                  fontWeight: sortKey === k ? 700 : 400,
                }}
              >
                {t(k === 'pressure' ? 'type_meta_col_pressure' : 'type_meta_col_counter')}
              </button>
            ))}
          </div>
        </div>

        {/* 表头 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: spacing.sm,
            fontSize: 12,
            color: colors.textTertiary,
            padding: `0 ${spacing.sm}px ${spacing.xs}px`,
          }}
        >
          <span style={{ width: 96 }}>{t('type_meta_col_type')}</span>
          <span style={{ width: 56, textAlign: 'right' }}>{t('type_meta_col_pressure')}</span>
          <span style={{ width: 56, textAlign: 'right' }}>{t('type_meta_col_counter')}</span>
          <span style={{ flex: 1 }}>{t('type_meta_reps_label')}</span>
        </div>

        {/* 18 行排行（点行展开时间序列） */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {rows.map((row) => (
            <div key={row.type}>
              <div
                data-testid={`type_meta_row_${row.type}`}
                onClick={() => setExpanded(expanded === row.type ? null : row.type)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: spacing.sm,
                  padding: `${spacing.xs}px ${spacing.sm}px`,
                  borderRadius: borderRadius.md,
                  cursor: 'pointer',
                  background: expanded === row.type ? colors.surfaceSecondary : 'transparent',
                }}
              >
                <span style={{ width: 96, display: 'flex', alignItems: 'center', gap: spacing.xs }}>
                  <TypeIcon type={row.type} size={18} />
                  <span style={{ fontSize: 13, color: colors.text }}>{getTypeName(t, row.type)}</span>
                </span>
                <span style={{ width: 56, textAlign: 'right', fontSize: 13, fontWeight: 600, color: colors.primary }}>
                  {row.pressure_score}
                </span>
                <span style={{ width: 56, textAlign: 'right', fontSize: 13, fontWeight: 600, color: colors.success }}>
                  {row.counter_score}
                </span>
                <span style={{ flex: 1, display: 'flex', gap: 4 }}>
                  {row.representatives.map((rep) => (
                    <span key={rep.conf_id} title={`${rep.name}${rep.form_name ? ` · ${rep.form_name}` : ''}`}>
                      <PetAvatar src={petAvatarUrlByPetName(rep.name) ?? undefined} name={rep.name} size={22} />
                    </span>
                  ))}
                </span>
              </div>
              {expanded === row.type && (
                <TypeMetaSeries
                  data={data}
                  type={row.type}
                  granularity={granularity}
                  compositeByForm={compositeByForm}
                />
              )}
            </div>
          ))}
        </div>
      </div>
    </HarmonyCard>
  );
}

/** 展开区：分数时间序列（压制/联防双线）+ 潜力栏（六维门槛过滤，P5）。 */
function TypeMetaSeries({
  data,
  type,
  granularity,
  compositeByForm,
}: {
  data: TypeMetaResponse;
  type: string;
  granularity: string;
  compositeByForm: Map<string, number>;
}) {
  const { t } = useTranslation();
  const { labels, series } = useSeriesOf(data, type);
  // 潜力（方向 c）：服务端已按「联防 × 低使用」排好，此处只做六维门槛 + 截取。
  const potential = useMemo(() => {
    const entry = data.types.find((x) => x.type === type);
    return pickPotential(entry?.potential ?? [], (c) => {
      const key = `${normalizeNameForLookup(c.name)}|${c.form_name}`;
      return compositeByForm.get(key) ?? null;
    });
  }, [data, type, compositeByForm]);
  return (
    <div
      data-testid={`type_meta_series_${type}`}
      style={{ padding: `${spacing.sm}px ${spacing.md}px ${spacing.md}px`, borderTop: `1px solid ${colors.border}` }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, marginBottom: spacing.xs }}>
        <span style={{ fontSize: 12, color: colors.textSecondary, fontWeight: 600 }}>
          {t('type_meta_series_title_format', { type: getTypeName(t, type) })}
        </span>
        <span style={{ fontSize: 11, color: colors.textTertiary }}>
          {t('type_meta_series_hint_format', { granularity })}
        </span>
        <span style={{ fontSize: 11, color: colors.primary }}>
          ● {t('type_meta_col_pressure')}
        </span>
        <span style={{ fontSize: 11, color: colors.success }}>
          --- {t('type_meta_col_counter')}
        </span>
      </div>
      <MiniLineChart labels={labels} series={series} />
      {/* 潜力栏（P5 方向 c）：联防 × 低使用 → 六维门槛 → top 3；无达门槛者如实留空。 */}
      <div style={{ marginTop: spacing.sm }}>
        <span style={{ fontSize: 11, color: colors.textSecondary, fontWeight: 600 }}>
          {t('type_meta_potential_label', { min: POTENTIAL_MIN_COMPOSITE })}
        </span>
        <div style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap', marginTop: 4 }}>
          {potential.length === 0 ? (
            <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('type_meta_potential_empty')}</span>
          ) : (
            potential.map((c) => (
              <span
                key={`${c.name}|${c.form_name}`}
                title={`${c.name}${c.form_name ? ` · ${c.form_name}` : ''}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 8px',
                  borderRadius: borderRadius.md,
                  background: colors.surfaceSecondary,
                }}
              >
                <PetAvatar src={petAvatarUrlByPetName(c.name) ?? undefined} name={c.name} size={18} />
                <span style={{ fontSize: 11, color: colors.text }}>{c.name}</span>
                <span style={{ fontSize: 10, color: colors.textTertiary }}>{Math.round(c.potential_raw)}</span>
              </span>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
