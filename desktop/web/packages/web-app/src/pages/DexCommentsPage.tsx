/**
 * 图鉴完整评论页（ADR-463 D2 / S3）。
 *
 * 路由：`/dex-comments/:targetType/:targetId`（targetType = pet|skill）。
 * - 顶部固定引用卡（服务端 top-comment 选择，不随列表刷新变化）；
 * - 下方复用 `DexCommentSection`：全量列表 / 发评论 / 点赞点踩 / 举报 / 拉黑 / 删除；
 * - target_id 口径与详情页引用卡同源（pet=familyId，skill=skillUid，页面侧统一兜底）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）/ L1-005（API 走 service）/ L1-007（视觉走 tokens）
 */
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams } from 'react-router-dom';
import { colors, spacing, HarmonyCard, typography } from '@loyshowdown/shared-ui';
import { DexQuoteCard } from '../components/DexQuoteCard';
import { DexCommentSection } from '../components/DexCommentSection';
import type { DexTargetType } from '../api/dexTags';

/** 返回路径（navigation state 由引用卡写入；深链刷新时回落目标列表）。 */
function backPathFor(targetType: DexTargetType, from: unknown): string {
  // 只接受站内单斜杠路径；`//host` 是协议相对 URL，不能当返回目标。
  if (typeof from === 'string' && from.startsWith('/') && !from.startsWith('//')) return from;
  return targetType === 'pet' ? '/pets' : '/skills';
}

export default function DexCommentsPage() {
  const { t } = useTranslation();
  const { targetType, targetId } = useParams<{ targetType: string; targetId: string }>();
  const location = useLocation();
  const state = location.state as { from?: unknown } | null;

  if (!targetId || (targetType !== 'pet' && targetType !== 'skill')) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary }}>
        {t('dex_comments_invalid_target')}
        <div style={{ marginTop: spacing.md }}>
          <Link to="/pets" style={{ color: colors.primary, textDecoration: 'none' }}>
            {t('dex_comments_back')}
          </Link>
        </div>
      </div>
    );
  }

  const type = targetType as DexTargetType;
  const backPath = backPathFor(type, state?.from);

  return (
    <div style={{ padding: 16, maxWidth: 760, margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
        <Link to={backPath} style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
          ← {t('dex_comments_back')}
        </Link>
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: 12, color: colors.textTertiary }}>
          {t(type === 'pet' ? 'dex_tag_target_pet' : 'dex_tag_target_skill')}
        </span>
      </div>

      <h1 style={{ ...typography.h2, color: colors.text, margin: '12px 0' }}>
        {t('dex_comments_page_title')}
      </h1>

      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: colors.text, marginBottom: spacing.sm }}>
          {t('dex_comments_quote_fixed')}
        </div>
        <DexQuoteCard targetType={type} targetId={targetId} hideLink />
      </HarmonyCard>

      <HarmonyCard>
        <div
          style={{
            ...typography.body,
            fontWeight: 600,
            color: colors.text,
            marginBottom: spacing.md,
          }}
        >
          {t('dex_comments_all')}
        </div>
        <DexCommentSection targetType={type} targetId={targetId} />
      </HarmonyCard>

      <div style={{ height: spacing.xl }} />
    </div>
  );
}
