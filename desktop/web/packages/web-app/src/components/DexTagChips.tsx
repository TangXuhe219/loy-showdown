/**
 * 图鉴标签 chips（ADR-463 D1/D3 / S3）。
 *
 * 数据源 `GET /social/tags/{pet|skill}/{id}`（S2）：
 * - skill：该技能 auto/derived/community 标签；
 * - pet：家族社区支持（tags）+ 家族各形态特性标签分组（trait_groups，按 trait_name/uid）。
 *
 * 展示口径（S2 契约「按来源合并、不按 id 去重」）：
 * - 按 source 分段（auto → derived → community），**跨段同一 id 各自保留**；
 *   段内按 id 去重（同源重复只留首条，不合并置信度/支持数）；
 * - `vocab_version=null` / 空标签 = 显式降级「标签数据暂缺」，不编造；
 * - 来源以小徽章标注；chip 带 aria-label；「补充标签」走登录门禁 + 四格表单。
 *
 * ✅ 符合 L1-003（UI 仅渲染）/ L1-005（API 走 dexTagsApi）/ L1-007（视觉走 tokens）/ L3-005（aria）
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, borderRadius, ConfirmModal } from '@loyshowdown/shared-ui';
import {
  dexTagsApi,
  type DexTagDto,
  type DexTraitTagGroupDto,
  type DexTargetType,
} from '../api/dexTags';
import { groupTagsBySource } from '../lib/dexTags';
import { useAuthStore } from '../stores/authStore';
import { TagSuggestDialog } from './TagSuggestDialog';

/** source → i18n 文案键（未知来源不冒充，按原样展示）。 */
const SOURCE_LABEL_KEYS: Record<string, string> = {
  auto: 'dex_tag_source_auto',
  derived: 'dex_tag_source_derived',
  community: 'dex_tag_source_community',
};

/** source → 徽章色（文字色，不新增视觉变量）。 */
function sourceColor(source: string): string {
  if (source === 'auto') return colors.primary;
  if (source === 'community') return colors.success;
  return colors.textSecondary;
}

/** 一组标签（段内已去重）按来源分段渲染的 chips 行。 */
function TagChipsRow({ tags, compact = false }: { tags: DexTagDto[]; compact?: boolean }) {
  const { t } = useTranslation();
  const groups = useMemo(() => groupTagsBySource(tags), [tags]);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? 4 : spacing.sm }}>
      {groups.map((group) => (
        <div
          key={group.source}
          style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.xs, flexWrap: 'wrap' }}
        >
          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              color: sourceColor(group.source),
              flexShrink: 0,
              lineHeight: '22px',
              minWidth: compact ? 44 : 52,
            }}
          >
            {SOURCE_LABEL_KEYS[group.source] ? t(SOURCE_LABEL_KEYS[group.source]) : group.source}
          </span>
          {group.tags.map((tag) => {
            const sourceLabel = SOURCE_LABEL_KEYS[tag.source] ? t(SOURCE_LABEL_KEYS[tag.source]) : tag.source;
            return (
              <span
                key={`${group.source}:${tag.id}`}
                aria-label={t('dex_tag_chip_aria', { name: tag.name, source: sourceLabel })}
                title={tag.support != null ? t('dex_tag_support_count', { count: tag.support }) : undefined}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 10px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${colors.border}`,
                  background: colors.surfaceSecondary,
                  fontSize: 12,
                  color: colors.text,
                  lineHeight: '18px',
                }}
              >
                {tag.name}
                <span
                  aria-hidden="true"
                  style={{ fontSize: 9, fontWeight: 700, color: sourceColor(tag.source) }}
                >
                  {sourceLabel}
                </span>
                {tag.support != null && (
                  <span aria-hidden="true" style={{ fontSize: 9, color: colors.textTertiary }}>
                    +{tag.support}
                  </span>
                )}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export function DexTagChips({
  targetType,
  targetId,
  showTraitGroups = false,
  compact = false,
}: {
  targetType: DexTargetType;
  targetId: string;
  /** pet 端点才有的特性标签分组（特性不单开 target_type，ADR-463 D1）。 */
  showTraitGroups?: boolean;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const [tags, setTags] = useState<DexTagDto[]>([]);
  const [traitGroups, setTraitGroups] = useState<DexTraitTagGroupDto[]>([]);
  const [vocabVersion, setVocabVersion] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [loginPromptOpen, setLoginPromptOpen] = useState(false);

  const refresh = useCallback(() => {
    let alive = true;
    setLoading(true);
    setFailed(false);
    dexTagsApi
      .listTags(targetType, targetId)
      .then((res) => {
        if (!alive) return;
        setTags(res.tags);
        setTraitGroups(showTraitGroups ? (res.trait_groups ?? []) : []);
        setVocabVersion(res.vocab_version);
      })
      .catch(() => {
        if (!alive) return;
        setTags([]);
        setTraitGroups([]);
        setVocabVersion(null);
        setFailed(true);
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

  const total = tags.length + traitGroups.reduce((sum, g) => sum + g.tags.length, 0);
  const degraded = !loading && (failed || vocabVersion == null || total === 0);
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
      style={{
        background: colors.surface,
        borderRadius: compact ? borderRadius.lg : borderRadius.xl,
        border: `1px solid ${colors.border}`,
        padding: compact ? spacing.md : spacing.lg,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: colors.text }}>{t('dex_tag_section_title')}</div>
        {vocabVersion != null && (
          <span style={{ fontSize: 10, color: colors.textTertiary }}>
            {t('dex_tag_vocab_version', { version: vocabVersion })}
          </span>
        )}
        <span style={{ flex: 1 }} />
        <button
          type="button"
          data-testid="dex_tag_contribute"
          onClick={onContribute}
          style={{
            padding: '4px 12px',
            borderRadius: borderRadius.round,
            border: `1px solid ${colors.primary}`,
            background: colors.surface,
            color: colors.primary,
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {t('dex_tag_contribute')}
        </button>
      </div>

      <div style={{ marginTop: spacing.sm }}>
        {loading ? (
          <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('dex_tag_loading')}</div>
        ) : degraded && total === 0 ? (
          <div data-testid="dex_tag_degraded" style={{ fontSize: 12, color: colors.textTertiary }}>
            {t('dex_tag_empty')}
          </div>
        ) : (
          <>
            {vocabVersion == null && (
              <div style={{ fontSize: 11, color: colors.warning, marginBottom: spacing.xs }}>
                {t('dex_tag_vocab_missing')}
              </div>
            )}
            {tags.length > 0 && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, color: colors.textSecondary, marginBottom: 4 }}>
                  {t('dex_tag_target_section', { target: t(targetLabelKey) })}
                </div>
                <TagChipsRow tags={tags} compact={compact} />
              </div>
            )}
            {showTraitGroups && traitGroups.length > 0 && (
              <div style={{ marginTop: tags.length > 0 ? spacing.md : 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: colors.textSecondary, marginBottom: 4 }}>
                  {t('dex_tag_trait_section')}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
                  {traitGroups.map((group) => (
                    <div key={group.trait_uid}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: colors.text, marginBottom: 2 }}>
                        {group.trait_name}
                      </div>
                      <TagChipsRow tags={group.tags} compact={compact} />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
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
