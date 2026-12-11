/**
 * 图鉴标签 chips（ADR-463 D1/D3 / S3）。
 *
 * 数据源 `GET /social/tags/{pet|skill}/{id}`（S2）：
 * - skill：该技能 auto/derived/community 标签；
 * - pet：家族社区支持（tags）+ 家族各形态特性标签（trait_groups）。
 *
 * 展示口径（2026-12-12 用户反馈修订）：
 * - **标签用于简化呈现**：不再展示 auto/derived/community 来源分组与来源徽章；
 *   所有标签扁平为一组 chips，同 id 只保留一条（优先社区条目，其次 auto/derived）；
 *   服务端 `tags[]` 仍按来源并存，收敛只发生在展示层；
 * - 空标签 / 词表缺失 = 显式「标签数据暂缺」，不编造；
 * - 「补充标签」走登录门禁 + 四格表单；chip 带 aria-label。
 *
 * ✅ 符合 L1-003（UI 仅渲染）/ L1-005（API 走 dexTagsApi）/ L1-007（视觉走 tokens）/ L3-005（aria）
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, borderRadius, ConfirmModal } from '@loyshowdown/shared-ui';
import { dexTagsApi, type DexTagDto, type DexTraitTagGroupDto, type DexTargetType } from '../api/dexTags';
import { flattenTags } from '../lib/dexTags';
import { useAuthStore } from '../stores/authStore';
import { TagSuggestDialog } from './TagSuggestDialog';

export function DexTagChips({
  targetType,
  targetId,
  showTraitGroups = false,
  compact = false,
  bare = false,
}: {
  targetType: DexTargetType;
  targetId: string;
  /** pet 端点才有的特性标签（特性不单开 target_type，ADR-463 D1）。 */
  showTraitGroups?: boolean;
  compact?: boolean;
  /**
   * 裸 chips 模式（2026-12-12 用户反馈「引用在前」）：不渲染自身卡片外框/底色/内边距，
   * 由父级社区卡统一提供表面；用于把「引用 + 标签」合成一张卡。
   */
  bare?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const [tags, setTags] = useState<DexTagDto[]>([]);
  const [traitGroups, setTraitGroups] = useState<DexTraitTagGroupDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [loginPromptOpen, setLoginPromptOpen] = useState(false);

  const refresh = useCallback(() => {
    let alive = true;
    setLoading(true);
    dexTagsApi
      .listTags(targetType, targetId)
      .then((res) => {
        if (!alive) return;
        setTags(res.tags);
        setTraitGroups(showTraitGroups ? (res.trait_groups ?? []) : []);
      })
      .catch(() => {
        if (!alive) return;
        setTags([]);
        setTraitGroups([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [targetType, targetId, showTraitGroups]);

  useEffect(() => {
    const cancel = refresh();
    return cancel;
  }, [refresh, refreshTick]);

  /** 展示层扁平：家族标签 + 家族特性标签，同 id 合并（优先社区）。 */
  const flatTags = useMemo(
    () => flattenTags([...tags, ...traitGroups.flatMap((group) => group.tags)]),
    [tags, traitGroups],
  );

  const targetLabelKey = targetType === 'pet' ? 'dex_tag_target_pet' : 'dex_tag_target_skill';
  const onContribute = () => {
    if (!account) {
      setLoginPromptOpen(true);
      return;
    }
    setDialogOpen(true);
  };

  return (
    <div
      data-testid="dex_tag_chips"
      style={
        bare
          ? undefined
          : {
              background: colors.surface,
              borderRadius: compact ? borderRadius.lg : borderRadius.xl,
              border: `1px solid ${colors.border}`,
              padding: compact ? spacing.md : spacing.lg,
            }
      }
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        {loading ? (
          <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('dex_tag_loading')}</span>
        ) : flatTags.length === 0 ? (
          <span data-testid="dex_tag_degraded" style={{ fontSize: 12, color: colors.textTertiary }}>
            {t('dex_tag_empty')}
          </span>
        ) : (
          flatTags.map((tag) => (
            <span
              key={tag.id}
              aria-label={t('dex_tag_chip_aria', { name: tag.name })}
              title={tag.support != null ? t('dex_tag_support_count', { count: tag.support }) : undefined}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '3px 12px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.border}`,
                background: colors.surfaceSecondary,
                fontSize: 12,
                color: colors.text,
                lineHeight: '18px',
              }}
            >
              {tag.name}
            </span>
          ))
        )}
        {/* 无标题：补充入口作为 chips 行末的虚线 chip，节省一行高度（2026-12-12 用户反馈） */}
        <button
          type="button"
          data-testid="dex_tag_contribute"
          onClick={onContribute}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: '3px 12px',
            borderRadius: borderRadius.round,
            border: `1px dashed ${colors.border}`,
            background: 'transparent',
            color: colors.textSecondary,
            fontSize: 12,
            lineHeight: '18px',
            cursor: 'pointer',
          }}
        >
          ＋ {t('dex_tag_contribute')}
        </button>
      </div>

      <TagSuggestDialog
        open={dialogOpen}
        targetType={targetType}
        targetId={targetId}
        targetLabelKey={targetLabelKey}
        onClose={() => setDialogOpen(false)}
        onSubmitted={() => setRefreshTick((v) => v + 1)}
      />

      <ConfirmModal
        open={loginPromptOpen}
        title={t('dex_tag_contribute')}
        message={t('dex_tag_login_required')}
        confirmText={t('common_go_login')}
        cancelText={t('cancel')}
        onConfirm={() => {
          setLoginPromptOpen(false);
          navigate('/login');
        }}
        onClose={() => setLoginPromptOpen(false)}
      />
    </div>
  );
}
