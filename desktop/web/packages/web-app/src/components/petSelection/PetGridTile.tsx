/**
 * 精灵网格项（立绘 + 家族名 + 属性图标）——精灵选择弹层共用子组件。
 *
 * 对齐 Flutter `_PetSelectionGridTile`：
 * - 外层卡片 = 1px 中性描边 + 圆角 8 + 溢出裁剪
 * - 上部 = PetSpriteImage（**立绘 contain**，非小头像 cover；这是与旧 Web 实现的最大口径差异）
 * - 中部 = 家族名（10px / w500 / 单行省略）
 * - 下部 = TypeIcon(12) ×1~2（主属性 + 可选副属性）
 *
 * `data-testid="pet_card_{家族名}"` 供 B3 走查按精灵名定位卡片
 * （对齐 Android `PetSelectSheet` 的 testTag 约定）。
 *
 * ✅ 符合 L1-007（样式取 tokens）、L2-011（消除重复）、UI §3.3（TypeIcon 展示属性）、L3-008（图片懒加载）
 */
import { colors, spacing, TypeIcon, borderRadius } from '@loyshowdown/shared-ui';
import type { PetFamily } from '../../data/petCatalog';
import { PetSpriteImage } from '../PetSpriteImage';

export interface PetGridTileProps {
  family: PetFamily;
  onPick: (f: PetFamily) => void;
}

export function PetGridTile({ family, onPick }: PetGridTileProps): React.ReactElement {
  const form = family.mainForm;
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={`pet_card_${family.name}`}
      onClick={() => onPick(family)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPick(family);
        }
      }}
      style={{
        display: 'flex',
        flexDirection: 'column',
        // Flutter childAspectRatio: 0.7（高 = 宽 / 0.7），保证立绘区域足够大
        aspectRatio: '0.7',
        border: `1px solid ${colors.border}`,
        borderRadius: borderRadius.md,
        overflow: 'hidden',
        cursor: 'pointer',
        textAlign: 'center',
      }}
    >
      <div style={{ flex: 1, minHeight: 0, padding: spacing.xs, overflow: 'hidden' }}>
        <PetSpriteImage
          familyName={family.name}
          form={form}
          preferThumb
          fallbackBg={colors.surfaceSecondary}
        />
      </div>
      <div
        style={{
          fontSize: 10,
          fontWeight: 500,
          color: colors.text,
          marginTop: spacing.xs,
          padding: `0 ${spacing.xs}px`,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {family.name}
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          gap: 2,
          marginTop: 3,
          paddingBottom: spacing.xs,
        }}
      >
        <TypeIcon type={form.primaryType} size={12} />
        {form.secondaryType && <TypeIcon type={form.secondaryType} size={12} />}
      </div>
    </div>
  );
}
