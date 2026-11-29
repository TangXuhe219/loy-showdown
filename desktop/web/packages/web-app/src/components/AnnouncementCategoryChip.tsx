/**
 * 公告分类 chip（2026-11-28 ADR-424 抽出）：
 * 分类 → 中文/英文文案取自 i18n `announcement_category_*` 键（系统/更新/活动/维护），
 * 未知分类原样展示。公告列表页（AnnouncementListPage）与公告弹窗（DevProgressPopup）共用，
 * 防两处分类文案口径分叉（L2-011）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（颜色取 tokens）
 */
import { useTranslation } from 'react-i18next';
import { colors, borderRadius } from '@loyshowdown/shared-ui';

/** 受控分类词表（与服务端 category 枚举一致；未知值不进 i18n 查表）。 */
const KNOWN_CATEGORIES = ['system', 'update', 'event', 'maintenance'];

export function AnnouncementCategoryChip({ category }: { category: string }) {
  const { t } = useTranslation();
  const known = KNOWN_CATEGORIES.includes(category);
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 600,
        padding: '2px 8px',
        borderRadius: borderRadius.r6,
        background: colors.primarySoft,
        color: colors.primary,
      }}
    >
      {known ? t(`announcement_category_${category}`) : category}
    </span>
  );
}
