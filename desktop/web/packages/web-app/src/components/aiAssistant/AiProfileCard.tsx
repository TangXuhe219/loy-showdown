/**
 * 档案卡片（E-24 列表项：备注名 / 协议 / 模型 / 默认标记 / `key_masked` / 思考档位）
 *
 * 只做展示与回调上报（E-26 删除 / 设默认、E-25 编辑入口），不直接调用 store——
 * 写操作由页面统一编排（失败 toast 与刷新策略只在一处，避免每个子组件各写一套）。
 *
 * ✅ 符合 L1-005 / L1-014（UI 只渲染）、L1-007/008（tokens）
 * ✅ 符合 AD-2 第 7 条（Key 只展示服务端掩码，客户端无法取得明文）
 */
import { Pencil, Star, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, borderRadius, colors, spacing, tint, typography } from '@loyshowdown/shared-ui';
import type { AiModelProfileView } from '../../api/aiAssistant';
import { PROTOCOL_LABEL_KEY, THINKING_LABEL_KEY } from './aiProfileMeta';

interface AiProfileCardProps {
  profile: AiModelProfileView;
  /** 有写请求在途（禁用操作钮，避免并发改同一档案） */
  busy: boolean;
  onEdit: (profile: AiModelProfileView) => void;
  onDelete: (profile: AiModelProfileView) => void;
  onSetDefault: (profile: AiModelProfileView) => void;
}

export default function AiProfileCard({
  profile,
  busy,
  onEdit,
  onDelete,
  onSetDefault,
}: AiProfileCardProps) {
  const { t } = useTranslation();

  const meta: string[] = [
    t(PROTOCOL_LABEL_KEY[profile.protocol]),
    profile.model,
    `${t('ai_profile_thinking')} · ${t(THINKING_LABEL_KEY[profile.thinkingLevel])}`,
  ];

  return (
    <div
      data-testid="ai_profile_card"
      data-profile-id={profile.id}
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: spacing.md,
        padding: spacing.md,
        border: `1px solid ${profile.isDefault ? colors.primary : colors.border}`,
        borderRadius: borderRadius.lg,
        background: colors.surface,
      }}
    >
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, minWidth: 0 }}>
          <span
            style={{
              ...typography.titleSmall,
              color: colors.text,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {profile.name}
          </span>
          {profile.isDefault ? (
            <span
              data-testid="ai_profile_default_badge"
              style={{
                flexShrink: 0,
                padding: '2px 8px',
                borderRadius: borderRadius.pill,
                background: tint(colors.primary, 12),
                color: colors.primary,
                ...typography.caption,
              }}
            >
              {t('ai_profile_default_badge')}
            </span>
          ) : null}
        </div>
        <span
          style={{ ...typography.caption, color: colors.textSecondary, wordBreak: 'break-all' }}
        >
          {meta.join(' · ')}
        </span>
        <span style={{ ...typography.caption, color: colors.textTertiary, wordBreak: 'break-all' }}>
          {profile.endpoint}
        </span>
        <span style={{ ...typography.caption, color: colors.textTertiary }}>
          {t('ai_key')} · {profile.keyMasked}
        </span>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, flexShrink: 0 }}>
        {profile.isDefault ? null : (
          <Button
            variant="ghost"
            size="sm"
            icon={<Star size={14} />}
            disabled={busy}
            onClick={() => onSetDefault(profile)}
            data-testid="ai_profile_set_default"
          >
            {t('ai_profile_set_default')}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          icon={<Pencil size={14} />}
          disabled={busy}
          onClick={() => onEdit(profile)}
          data-testid="ai_profile_edit"
        >
          {t('common_edit')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          icon={<Trash2 size={14} />}
          disabled={busy}
          onClick={() => onDelete(profile)}
          data-testid="ai_profile_delete"
        >
          {t('ai_action_delete')}
        </Button>
      </div>
    </div>
  );
}
