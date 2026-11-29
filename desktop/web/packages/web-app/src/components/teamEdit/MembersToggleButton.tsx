/**
 * 队伍成员「展开/收起全部配置」按钮（2026-11-23 用户口径：整片一个按钮，无单卡按钮/抓手）。
 *
 * 2026-11-24 用户反馈「web 和 Windows 没有展开收起按钮」→ i18n key 补齐；
 * 同日再落「编辑队伍页也要有、且与阵容广场互通（账号偏好持久化）」⇒ 从广场详情抽出本组件，
 * 编辑页（TeamEditPage）与广场详情（PlazaLineupDetailPage）共用（L2-011），
 * 展开态单源 = `hooks/useSlotCardsExpanded`（账号级持久化 + 同会话订阅）。
 *
 * 文案复用既有 `plaza_detail_members_expand` / `plaza_detail_members_collapse`
 * （「展开全部配置 / 收起全部配置」，两端语义一致，不再新造键）。
 */
import { useTranslation } from 'react-i18next';
import { colors, borderRadius } from '@loyshowdown/shared-ui';

export interface MembersToggleButtonProps {
  expanded: boolean;
  onToggle: () => void;
  /** testid（广场沿用 lineup_members_toggle；编辑页可传自己的） */
  testId?: string;
}

export function MembersToggleButton({ expanded, onToggle, testId = 'lineup_members_toggle' }: MembersToggleButtonProps) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onToggle}
      style={{
        padding: '4px 14px',
        borderRadius: borderRadius.round,
        border: `1px solid ${colors.primary}`,
        background: expanded ? colors.primary : 'transparent',
        color: expanded ? colors.onPrimary : colors.primary,
        fontSize: 12,
        fontWeight: 600,
        cursor: 'pointer',
        flexShrink: 0,
      }}
    >
      {expanded ? t('plaza_detail_members_collapse') : t('plaza_detail_members_expand')}
    </button>
  );
}
