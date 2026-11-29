/**
 * 属性筛选 chips（18 系多选 + 清除属性）——精灵选择弹层共用子组件。
 *
 * 对齐 Flutter `pet_selection_dialog.dart` 的 FilterChip 行：
 * - 每项 = TypeIcon(12) + 中文属性名（禁止纯文字 / 禁止英文枚举名，见 UI 规范 §3.3）
 * - 选中态 = 品牌色底（primary 15% 透明）+ 品牌色文字 + 品牌色描边
 *   （**不消费属性色**：18 系属性色仅限数据可视化/属性标识，UI 装饰禁止，见 UI 规范 §1.3）
 * - 未选中 = 透明底 + textSecondary 文字 + 中性描边
 * - 有选中项时追加「清除属性」chip
 *
 * ✅ 符合 L1-007（样式取 tokens）、L2-011（消除 4 处重复实现）、UI §1.3 / §3.3、L3-005（键盘可达）
 */
import { colors, spacing, tint, getTypeName, allElementTypes, TypeIcon, borderRadius } from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';

export interface TypeFilterChipsProps {
  /** 已选中的属性英文枚举名集合 */
  selected: Set<string>;
  /** 切换单个属性（页面负责 Set 增删） */
  onToggle: (type: string) => void;
  /** 清空全部已选属性 */
  onClear: () => void;
  /** 「清除属性」文案（i18n 后传入） */
  clearLabel: string;
}

export function TypeFilterChips({ selected, onToggle, onClear, clearLabel }: TypeFilterChipsProps): React.ReactElement {
  // 属性名走 getTypeName 单一真相源（type_name_*），随语言切换；禁止用 typeColorMap.label（硬编码中文）
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', gap: spacing.xs, flexWrap: 'wrap', marginTop: spacing.sm }}>
      {allElementTypes.map((tp) => {
        const isSelected = selected.has(tp);
        return (
          <button
            key={tp}
            type="button"
            aria-pressed={isSelected}
            onClick={() => onToggle(tp)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              padding: '3px 8px',
              borderRadius: borderRadius.md,
              fontSize: 11,
              cursor: 'pointer',
              userSelect: 'none',
              background: isSelected ? tint(colors.primary, 15) : 'transparent',
              color: isSelected ? colors.primary : colors.textSecondary,
              border: `1px solid ${isSelected ? colors.primary : colors.border}`,
              fontWeight: isSelected ? 600 : 400,
            }}
          >
            <TypeIcon type={tp} size={12} />
            {getTypeName(t, tp)}
          </button>
        );
      })}
      {selected.size > 0 && (
        <button
          type="button"
          onClick={onClear}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 3,
            padding: '3px 8px',
            borderRadius: borderRadius.md,
            fontSize: 11,
            cursor: 'pointer',
            userSelect: 'none',
            background: 'transparent',
            border: `1px dashed ${colors.border}`,
            color: colors.textSecondary,
          }}
        >
          ✕ {clearLabel}
        </button>
      )}
    </div>
  );
}
