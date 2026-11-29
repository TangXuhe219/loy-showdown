/**
 * 选精灵弹层条件工具条（特性筛选 + 图鉴号升降序）——精灵选择弹层共用子组件。
 *
 * 背景（2026-09-18 用户反馈「为什么精灵不是按照精灵图鉴列表那样的顺序排列的，为什么没有筛选」）：
 * 改造前 `PetSelectionDialog` 无排序、无特性筛选，网格顺序直接取自 `loadPetCatalog` 返回的
 * 家族数组顺序（`public/data/pets.json` 家族按 `id` 字符串字典序 ⇒ 1、10、100、101…），
 * 与图鉴列表页（`PetListPage`：图鉴号 + 16 字段排序 + 特性筛选）明显不一致。
 *
 * 本组件复用图鉴列表页的同一套能力与真相源（L1-016 收敛不变量）：
 * - 特性筛选：`FEATURE_OPTIONS` / `matchFeature`（`petCatalog.ts`，与 PetListPage / SpeedRankingPage 同源）；
 *   下拉复用 `shared-ui` 的 `Dropdown`，`data-testid="feature_filter"` 与图鉴页一致。
 * - 升降序：仅图鉴号一个排序字段（弹层场景无需图鉴页的 16 字段），
 *   `data-testid="sort_dir"`，方向文案沿用既有 i18n 键
 *   `pet_sort_pokedex_asc` / `pet_sort_pokedex_desc`（title）与
 *   `pet_list_sort_asc` / `pet_list_sort_desc`（aria-label），与图鉴页同键同义。
 *
 * 端差异登记（codereview §10.9 / §10.10）：Flutter `pet_selection_dialog.dart` 与
 * Android `PetSelectSheet.kt` 的选精灵弹层**本身均无排序 / 特性筛选控件**，其顺序由调用方
 * 候选列表决定（Flutter `pet_provider.dart:84` 为图鉴号升序）。本端为**弹层增强**，
 * 对齐的是各端图鉴列表页的能力，上述两端标 `[PENDING]`，不阻塞本端交付。
 *
 * ✅ 符合 L1-007（样式取 tokens）、L2-008（子组件拆分，主弹层不膨胀）、L2-011（复用既有真相源）、
 *    L3-005（键盘可达 + 可访问名）
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, toolbar, Dropdown } from '@loyshowdown/shared-ui';
import { FEATURE_OPTIONS, type FeatureKey } from '../../data/petCatalog';

export interface PetPickerFilterBarProps {
  /** 当前特性筛选键（'any' = 不限） */
  featureFilter: FeatureKey;
  onFeatureFilterChange: (value: FeatureKey) => void;
  /** 图鉴号是否升序（false = 降序，对齐图鉴列表页默认） */
  sortAsc: boolean;
  onToggleSortDir: () => void;
}

export function PetPickerFilterBar({
  featureFilter,
  onFeatureFilterChange,
  sortAsc,
  onToggleSortDir,
}: PetPickerFilterBarProps): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: toolbar.controlGap, marginTop: spacing.sm }}>
      {/* 特性筛选：与图鉴列表页同源（FEATURE_OPTIONS / matchFeature） */}
      <div data-testid="feature_filter" style={{ flexShrink: 0 }}>
        <Dropdown
          compact
          value={featureFilter}
          options={FEATURE_OPTIONS}
          onChange={onFeatureFilterChange}
        />
      </div>

      {/* 图鉴号升降序 */}
      <button
        type="button"
        data-testid="sort_dir"
        onClick={onToggleSortDir}
        title={t(sortAsc ? 'pet_sort_pokedex_asc' : 'pet_sort_pokedex_desc')}
        aria-label={t(sortAsc ? 'pet_list_sort_asc' : 'pet_list_sort_desc')}
        style={{
          width: toolbar.sortBtnSize,
          height: toolbar.sortBtnSize,
          borderRadius: toolbar.sortBtnRadius,
          border: `1px solid ${colors.border}`,
          background: colors.surface,
          color: colors.textSecondary,
          fontSize: toolbar.sortBtnFontSize,
          cursor: 'pointer',
          flexShrink: 0,
          lineHeight: 1,
        }}
      >
        {sortAsc ? '↑' : '↓'}
      </button>
    </div>
  );
}
