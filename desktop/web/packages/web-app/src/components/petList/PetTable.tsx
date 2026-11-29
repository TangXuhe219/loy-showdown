/**
 * 精灵表格视图（密度最高档）——对齐 Bwiki 精灵列表的表格。
 *
 * 为什么值得单独一档：卡片和紧凑卡都是「一维」呈现（一行一只，读的是名字）；
 * 表格是「二维」——纵向是精灵，横向是数值，可以顺着某一列往下扫。
 * 选队时要对比速度线、要挑耐久，靠这两件事，列表形态做不到。
 *
 * 三条对齐 Bwiki 的关键机制（2026-11-05 二次修订）：
 * 1. **冻结的是名称列，不是首列** —— 编号与头像随横滑滚走，名称列钉在左边。
 *    名称列同时承载形态副标题（「棋契陛下 · 白棋骑士分支」），同名不同形才区分得开。
 * 2. **列可选且分组** —— 基础 / 种族值 / 有效种族值 / 评分 四组；
 *    默认只开「六维 + 总种族值」，其余按需勾选；有效值与评分复用页面的 sortValueOf 取值。
 * 3. **移动端隐藏低价值列** —— 编号 / 头像 / 特性在小屏让位给数值（CSS 媒体查询，非 JS 判断）。
 *
 * ✅ 符合 L1-006（行数据驱动）、L1-016（取值口径复用父级）、L1-007（样式取令牌）
 */
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { borderRadius, colors, getTypeColor, PetAvatar, spacing, typography, TypeIcon } from '@loyshowdown/shared-ui';
import type { PetFamily } from '../../data/petCatalog';
import { ColumnPicker, type ColumnOption } from './ColumnPicker';

type ColumnGroup = 'basic' | 'stats' | 'effective' | 'rating' | 'other';

interface ColumnDef {
  key: string;
  labelKey: string;
  group: ColumnGroup;
  /** 对应 PetListPage 的 SortField；无则不可排序 */
  sortField?: string;
  numeric?: boolean;
  /** 必显列（不可关） */
  required?: boolean;
  /** 小屏自动隐藏（≤700px） */
  hideOnMobile?: boolean;
  /** 横滑时冻结 */
  sticky?: boolean;
}

const COLUMN_DEFS: readonly ColumnDef[] = [
  // ── 基础 ──
  { key: 'pokedex', labelKey: 'pet_table_col_number', group: 'basic', sortField: 'pokedex', numeric: true, hideOnMobile: true },
  { key: 'avatar', labelKey: 'pet_table_col_avatar', group: 'basic', hideOnMobile: true },
  { key: 'name', labelKey: 'pet_table_col_name', group: 'basic', sortField: 'name', required: true, sticky: true },
  { key: 'types', labelKey: 'pet_table_col_types', group: 'basic' },
  { key: 'trait', labelKey: 'pet_table_col_trait', group: 'basic', hideOnMobile: true },
  // ── 种族值（默认全开，这是表格的核心用途）──
  { key: 'hp', labelKey: 'pet_sort_field_hp', group: 'stats', sortField: 'hp', numeric: true },
  { key: 'speed', labelKey: 'pet_sort_field_speed', group: 'stats', sortField: 'speed', numeric: true },
  { key: 'attack', labelKey: 'pet_sort_field_attack', group: 'stats', sortField: 'attack', numeric: true },
  { key: 'magicAttack', labelKey: 'pet_sort_field_magic_attack', group: 'stats', sortField: 'magicAttack', numeric: true },
  { key: 'defense', labelKey: 'pet_sort_field_defense', group: 'stats', sortField: 'defense', numeric: true },
  { key: 'magicDefense', labelKey: 'pet_sort_field_magic_defense', group: 'stats', sortField: 'magicDefense', numeric: true },
  { key: 'statTotal', labelKey: 'pet_sort_field_stat_total', group: 'stats', sortField: 'statTotal', numeric: true },
  // ── 有效种族值（按特性/加成折算后的口径，默认关）──
  { key: 'effectiveAttack', labelKey: 'pet_sort_field_effective_attack', group: 'effective', sortField: 'effectiveAttack', numeric: true },
  { key: 'effectiveMagicAttack', labelKey: 'pet_sort_field_effective_magic_attack', group: 'effective', sortField: 'effectiveMagicAttack', numeric: true },
  { key: 'effectiveDefense', labelKey: 'pet_sort_field_effective_defense', group: 'effective', sortField: 'effectiveDefense', numeric: true },
  { key: 'effectiveMagicDefense', labelKey: 'pet_sort_field_effective_magic_defense', group: 'effective', sortField: 'effectiveMagicDefense', numeric: true },
  { key: 'effectiveBalance', labelKey: 'pet_sort_field_effective_balance', group: 'effective', sortField: 'effectiveBalance', numeric: true },
  // ── 评分六维（ADR-111）──
  { key: 'ratingOutput', labelKey: 'pet_sort_field_rating_output', group: 'rating', sortField: 'ratingOutput', numeric: true },
  { key: 'ratingDurability', labelKey: 'pet_sort_field_rating_durability', group: 'rating', sortField: 'ratingDurability', numeric: true },
  { key: 'ratingSpeed', labelKey: 'pet_sort_field_rating_speed', group: 'rating', sortField: 'ratingSpeed', numeric: true },
  { key: 'ratingType', labelKey: 'pet_sort_field_rating_type', group: 'rating', sortField: 'ratingType', numeric: true },
  { key: 'ratingSkill', labelKey: 'pet_sort_field_rating_skill', group: 'rating', sortField: 'ratingSkill', numeric: true },
  { key: 'ratingTrait', labelKey: 'pet_sort_field_rating_trait', group: 'rating', sortField: 'ratingTrait', numeric: true },
  { key: 'ratingComposite', labelKey: 'pet_sort_field_rating_composite', group: 'rating', sortField: 'ratingComposite', numeric: true },
  // ── 其他 ──
  { key: 'starValue', labelKey: 'pet_sort_field_star_value', group: 'other', sortField: 'starValue', numeric: true },
  { key: 'reviewPrice', labelKey: 'pet_sort_field_review_price', group: 'other', sortField: 'reviewPrice', numeric: true },
];

/**
 * 默认隐藏的列：**默认打开「基础」+「种族值」两组**（2026-11-05 用户口径二次确认）。
 * 规则是「组不在白名单里 → 默认隐藏」，而不是逐列打标记——
 * 以后往其他组（有效种族值 / 评分 / 其他）加列会自动落到隐藏态，不用回头改标记。
 */
export const PET_TABLE_DEFAULT_HIDDEN: readonly string[] = COLUMN_DEFS.filter(
  (c) => !c.required && c.group !== 'basic' && c.group !== 'stats',
).map((c) => c.key);

export interface PetTableProps {
  families: PetFamily[];
  /** 当前排序字段（与页面全局排序同源） */
  sortMode: string;
  sortAsc: boolean;
  /** 点表头：父级负责「同列翻转 / 换列取默认方向」 */
  onSortField: (field: string) => void;
  hiddenColumns: readonly string[];
  onHiddenColumnsChange: (hidden: string[]) => void;
  onRowClick: (family: PetFamily) => void;
  /**
   * 数值单元格取值：有效种族值 / 评分等派生字段由父级算，表格不复制统计口径。
   * 返回 null 显示占位符。
   */
  resolveValue: (family: PetFamily, sortField: string) => number | string | null;
}

export function PetTable({
  families,
  sortMode,
  sortAsc,
  onSortField,
  hiddenColumns,
  onHiddenColumnsChange,
  onRowClick,
  resolveValue,
}: PetTableProps) {
  const { t } = useTranslation();

  const columnOptions = useMemo<ColumnOption[]>(
    () =>
      COLUMN_DEFS.map((c) => ({
        key: c.key,
        label: t(c.labelKey),
        required: c.required,
        group: t(`pet_table_group_${c.group}`),
      })),
    [t],
  );

  const visibleColumns = useMemo(
    () => COLUMN_DEFS.filter((c) => !hiddenColumns.includes(c.key)),
    [hiddenColumns],
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
      {/* 表格上方工具行：列选择（右对齐） */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.xs }}>
        <ColumnPicker
          options={columnOptions}
          hidden={hiddenColumns}
          onChange={onHiddenColumnsChange}
          ariaLabel={t('pet_table_columns_label')}
        />
      </div>

      <div className="pet-table-wrap">
        <table className="pet-table">
          <thead>
            <tr>
              {visibleColumns.map((col) => {
                const active = col.sortField != null && col.sortField === sortMode;
                const cls = [col.sticky ? 'pet-table-sticky' : '', col.hideOnMobile ? 'pet-col-mobile-hide' : '']
                  .filter(Boolean)
                  .join(' ');
                return (
                  <th
                    key={col.key}
                    scope="col"
                    className={cls || undefined}
                    aria-sort={active ? (sortAsc ? 'ascending' : 'descending') : col.sortField ? 'none' : undefined}
                    style={{ textAlign: col.numeric ? 'right' : 'left' }}
                  >
                    {col.sortField ? (
                      <button
                        type="button"
                        onClick={() => onSortField(col.sortField as string)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: col.numeric ? 'flex-end' : 'flex-start',
                          gap: 2,
                          width: '100%',
                          padding: '10px 10px',
                          border: 0,
                          background: 'transparent',
                          color: active ? colors.primary : colors.textSecondary,
                          ...typography.caption,
                          fontWeight: active ? 700 : 500,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                          textAlign: col.numeric ? 'right' : 'left',
                        }}
                      >
                        {t(col.labelKey)}
                        {/* 排序指示：未激活留 25% 透明度占位，点排序时列宽不跳 */}
                        <span aria-hidden style={{ fontSize: 10, opacity: active ? 1 : 0.25 }}>
                          {active ? (sortAsc ? '▲' : '▼') : '▲'}
                        </span>
                      </button>
                    ) : (
                      <span
                        style={{
                          display: 'block',
                          padding: '10px 10px',
                          ...typography.caption,
                          fontWeight: 500,
                          color: colors.textSecondary,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {t(col.labelKey)}
                      </span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {families.map((f) => {
              const form = f.mainForm;
              return (
                <tr key={f.id} onClick={() => onRowClick(f)} style={{ cursor: 'pointer' }}>
                  {visibleColumns.map((col) => {
                    const cls = [col.sticky ? 'pet-table-sticky' : '', col.hideOnMobile ? 'pet-col-mobile-hide' : '']
                      .filter(Boolean)
                      .join(' ');

                    // 名称列：名称 + 形态副标题（同名不同形靠这一行区分）
                    if (col.key === 'name') {
                      return (
                        <td key={col.key} className={cls || undefined}>
                          <div style={{ padding: '6px 10px', minWidth: 118 }}>
                            <div style={{ ...typography.bodySmall, fontWeight: 700, color: colors.text, whiteSpace: 'nowrap' }}>
                              {form.petName}
                            </div>
                            {form.formName ? (
                              <div style={{ ...typography.tiny, color: colors.textTertiary, whiteSpace: 'nowrap', lineHeight: 1.3 }}>
                                {form.formName}
                              </div>
                            ) : null}
                          </div>
                        </td>
                      );
                    }
                    // 头像列
                    if (col.key === 'avatar') {
                      return (
                        <td key={col.key} className={cls || undefined}>
                          <div
                            style={{
                              width: 36,
                              height: 36,
                              margin: '4px auto',
                              borderRadius: borderRadius.sm,
                              background: getTypeColor(form.primaryType).background,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              overflow: 'hidden',
                            }}
                          >
                            {/* 头像图（iconUrl），非立绘：36px 下立绘认不出 */}
                            <PetAvatar
                              src={form.iconUrl ?? undefined}
                              name={form.petName}
                              size={36}
                              backgroundColor={getTypeColor(form.primaryType).color}
                            />
                          </div>
                        </td>
                      );
                    }
                    // 属性列
                    if (col.key === 'types') {
                      return (
                        <td key={col.key} className={cls || undefined}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 2, padding: '6px 10px' }}>
                            <TypeIcon type={form.primaryType} size={18} />
                            {form.secondaryType && <TypeIcon type={form.secondaryType} size={18} />}
                          </div>
                        </td>
                      );
                    }
                    // 特性列
                    if (col.key === 'trait') {
                      return (
                        <td key={col.key} className={cls || undefined}>
                          <div
                            style={{
                              padding: '6px 10px',
                              ...typography.tiny,
                              color: colors.textSecondary,
                              whiteSpace: 'nowrap',
                              maxWidth: 120,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {form.trait?.name ?? '—'}
                          </div>
                        </td>
                      );
                    }
                    // 数值列：一律走父级 resolveValue（不在此处复制统计口径）
                    const raw = col.sortField ? resolveValue(f, col.sortField) : null;
                    return (
                      <td key={col.key} className={cls || undefined}>
                        <div
                          style={{
                            padding: '6px 10px',
                            ...typography.bodySmall,
                            color: col.key === 'statTotal' ? colors.primary : colors.text,
                            fontWeight: col.key === 'statTotal' ? 700 : 400,
                            textAlign: 'right',
                            fontVariantNumeric: 'tabular-nums',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {raw == null || raw === '' ? '—' : raw}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
