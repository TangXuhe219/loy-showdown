/**
 * 阵容「来源/隐私」弹层（ADR-251 D3/D4）——广场「常见」与工具-数据·阵容榜共用。
 *
 * - 有公开来源：列出可点的阵容卡（标题/作者/点赞/复制）→ 点进 `/lineups/:id`；
 * - 无公开来源：**只出一张不可点的「隐私队伍」占位卡**——只渲染形态级头像与说明，
 *   不含作者、标题、配置与详情入口（私有队伍配置不因统计聚合而外泄）。
 *
 * ✅ L1-003（纯展示）/ L1-007（样式取令牌）/ L2-011（两入口共用单点）
 */
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, HarmonyCard, PetAvatar, borderRadius } from '@loyshowdown/shared-ui';
import type { LineupSourceItem } from '../api/analytics';
import { petAvatarUrlByDisplayName } from '../data/petCatalog';

export interface SourceLineupsModalProps {
  open: boolean;
  /** 弹层副标题（如「使用率 12% · 8 次」） */
  subtitle?: string;
  sources: LineupSourceItem[];
  /** 逐槽形态键（与 petNames 同序；用于形态级头像） */
  formUids?: string[];
  petNames: string[];
  /** form_uid → 头像 URL（页面侧由图鉴目录构建一次） */
  avatarByFormUid?: Map<string, string> | null;
  onClose: () => void;
}

/** 形态级小头像行（无图回退名称 chip） */
export function SourcePetRow({
  formUids,
  petNames,
  avatarByFormUid,
}: {
  formUids?: string[];
  petNames: string[];
  avatarByFormUid?: Map<string, string> | null;
}) {
  const count = Math.max(formUids?.length ?? 0, petNames.length);
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      {Array.from({ length: count }).map((_, i) => {
        const uid = formUids?.[i];
        const name = petNames[i] ?? '';
        // ADR-303 D1：兜底链升级为展示名解析（「名（形态）」全标签可出形态级头像）。
        const src = (uid ? avatarByFormUid?.get(uid) : null) ?? (name ? petAvatarUrlByDisplayName(name) : null);
        return src ? (
          <PetAvatar key={`${uid ?? name}-${i}`} name={name || (uid ?? '')} size={32} src={src} />
        ) : (
          <span
            key={`${uid ?? name}-${i}`}
            style={{
              fontSize: 11,
              color: colors.textSecondary,
              background: colors.surfaceSecondaryStrong,
              borderRadius: borderRadius.round,
              padding: '3px 10px',
              whiteSpace: 'nowrap',
            }}
          >
            {name || '?'}
          </span>
        );
      })}
    </div>
  );
}

export function SourceLineupsModal({
  open,
  subtitle,
  sources,
  formUids,
  petNames,
  avatarByFormUid,
  onClose,
}: SourceLineupsModalProps) {
  const { t } = useTranslation();
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      data-testid="source_lineups_modal"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.45)', /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(480px, 92vw)',
          maxHeight: '70vh',
          overflowY: 'auto',
          background: colors.surface,
          borderRadius: borderRadius.xl,
          padding: spacing.lg,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md }}>
          <span style={{ fontWeight: 600, color: colors.text }}>{t('plaza_common_source_title')}</span>
          {subtitle ? <span style={{ fontSize: 12, color: colors.textTertiary }}>{subtitle}</span> : null}
          <span style={{ flex: 1 }} />
          <button
            type="button"
            onClick={onClose}
            aria-label={t('plaza_common_close')}
            style={{ border: 'none', background: 'transparent', color: colors.textSecondary, fontSize: 18, cursor: 'pointer', lineHeight: 1 }}
          >
            ✕
          </button>
        </div>

        {sources.length > 0 ? (
          sources.map((s) => (
            <Link
              key={s.id}
              to={`/lineups/${s.id}`}
              onClick={onClose}
              data-testid="source_lineup_item"
              style={{
                display: 'block',
                padding: '10px 12px',
                borderRadius: borderRadius.r10,
                border: `1px solid ${colors.border}`,
                marginBottom: 8,
                textDecoration: 'none',
              }}
            >
              <div style={{ fontWeight: 600, color: colors.text }}>{s.title}</div>
              <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 2 }}>
                {s.author_name ?? t('plaza_lineup_default_author')} · 👍 {s.like_count} · 📋 {s.copy_count}
              </div>
            </Link>
          ))
        ) : (
          <div data-testid="privacy_lineup_card">
            <HarmonyCard variant="standard">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 2 }}>
                <SourcePetRow formUids={formUids} petNames={petNames} avatarByFormUid={avatarByFormUid} />
                <div style={{ fontWeight: 600, color: colors.text }}>{t('plaza_common_privacy_title')}</div>
                <div style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.6 }}>
                  {t('plaza_common_privacy_body')}
                </div>
              </div>
            </HarmonyCard>
          </div>
        )}
      </div>
    </div>
  );
}
