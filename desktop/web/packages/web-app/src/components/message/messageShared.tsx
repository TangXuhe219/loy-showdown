/**
 * 消息系列共享组件（对齐 Flutter message/ 各页通用模式）
 * 抽取各消息子页复用的 UI 片段（L2-011 禁止复制粘贴）：
 * - Avatar：圆形头像（radius 语义的历史 API；渲染实现收敛于共享 UserAvatar，见其头注释）
 * - AvatarCluster：代表性用户头像簇（最新 3 个圆形叠加）
 * - SourceTypeChip：源类型标签（阵亡/精灵配置/文章/评论/用户名）
 * - FilterChip：筛选 chip（回复与 @ 页：全部/仅@我）
 * - ListFooter：分页 footer（加载更多 / 错误重试 / 无更多计数）
 * - MessagePageHeader：子页头部（返回 + 标题 + 右侧操作，对齐 ResponsiveScaffold + AppBar）
 * - EmptyView / ErrorView / LoginPrompt：状态兜底（对齐各页 _EmptyState/_ErrorView/_LoginPrompt）
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens）、L2-011（公共组件复用）
 */
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { SOURCE_TYPE_LABEL, type SourceType } from '../../data/messageStore';
import { UserAvatar } from '../UserAvatar';

// ── 头像 ──

/** 圆形头像（radius = 半径，消息子页沿用的历史参数口径）。
 *  渲染逻辑（有 URL 图片 / 无 URL 昵称首字符占位）统一收敛在共享 UserAvatar，
 *  此处仅做 radius → 直径的适配，禁止再复制一份 img-or-letter 分支（L2-011）。 */
export function Avatar({
  name,
  url,
  radius = 16,
  fontSize,
  onClick,
}: {
  name: string;
  url?: string | null;
  radius?: number;
  fontSize?: number;
  onClick?: () => void;
}) {
  return <UserAvatar name={name} url={url} size={radius * 2} fontSize={fontSize} onClick={onClick} />;
}

// ── 头像簇（收到喜欢页：最新3 个叠加，描边取表面色制造切割分隔） ──

export function AvatarCluster({
  users,
  onTapUser,
  radius = 14,
}: {
  users: { accountId: string; nickname: string; avatarUrl: string | null }[];
  onTapUser?: (accountId: string) => void;
  radius?: number;
}) {
  const count = Math.min(users.length, 3);
  if (count === 0) return null;
  const overlap = radius * 2 - 4; // 轻微重叠
  return (
    <div style={{ display: 'flex', alignItems: 'center', height: radius * 2 }}>
      {users.slice(0, count).map((u, i) => (
        <div key={u.accountId} style={{ marginLeft: i === 0 ? 0 : -overlap + radius, display: 'flex' }}>
          <div style={{ border: `1.5px solid ${colors.surface}`, borderRadius: '50%', display: 'flex' }}>
            <Avatar name={u.nickname} url={u.avatarUrl} radius={radius} onClick={onTapUser ? () => onTapUser(u.accountId) : undefined} />
          </div>
        </div>
      ))}
    </div>
  );
}

// ── 源类型标签──

/** 源类effect_chip（品牌色 12% HP+ 品牌色文字，对齐 _SourceTypeChip*/
export function SourceTypeChip({ sourceType }: { sourceType: SourceType }) {
  const { t } = useTranslation();
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '2px 6px',
        borderRadius: borderRadius.sm,
        background: colors.primarySoft,
        color: colors.primary,
        fontSize: 10,
        fontWeight: 600,
        lineHeight: 1.4,
        flexShrink: 0,
      }}
    >
      {t(SOURCE_TYPE_LABEL[sourceType])}
    </span>
  );
}

// ── 筛选 chip（回复与@ 页：全部/仅@我） ──

/** 筛选项（选中态：圆角 20px） */
export function FilterChip({
  label,
  selected,
  onTap,
}: {
  label: string;
  selected: boolean;
  onTap: () => void;
}) {
  return (
    <button
      onClick={onTap}
      style={{
        padding: '6px 16px',
        borderRadius: borderRadius.xxl,
        border: `1px solid ${selected ? colors.primary + '4D' : 'transparent'}`,
        background: selected ? colors.primarySoft : colors.surfaceSecondary,
        color: selected ? colors.primary : colors.textSecondary,
        fontWeight: selected ? 600 : 400,
        fontSize: 13,
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );
}

// ── 分页 footer ──

/** 列表底部 footer（加载中 / 错误重试 / 无更多计数），对齐各端 ListFooter */
export function ListFooter({
  isLoadingMore,
  error,
  hasMore,
  countLabel,
  onRetry,
}: {
  isLoadingMore: boolean;
  error?: string | null;
  hasMore: boolean;
  countLabel: string;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  if (isLoadingMore) {
    return (
      <div style={{ padding: '16px 0', display: 'flex', justifyContent: 'center' }}>
        <span style={{ width: 24, height: 24, border: '2.5px solid ' + colors.border, borderTopColor: colors.primary, borderRadius: '50%', display: 'inline-block', animation: 'spin 0.8s linear infinite' }} />
      </div>
    );
  }
  if (error) {
    return (
      <div style={{ padding: '12px 0', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
        <span style={{ ...typography.bodySmall, color: colors.error, textAlign: 'center' }}>{error}</span>
        {onRetry && (
          <button
            onClick={onRetry}
            style={{
              padding: '6px 16px',
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.borderStrong}`,
              background: 'transparent',
              color: colors.text,
              fontSize: 13,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            🔄 {t('retry')}
          </button>
        )}
      </div>
    );
  }
  if (!hasMore) {
    return (
      <div style={{ padding: '16px 0', textAlign: 'center' }}>
        <span style={{ ...typography.bodySmall, color: colors.textTertiary }}>{countLabel}</span>
      </div>
    );
  }
  return null;
}

// ── 页面头部（返回 + 标题 + 右侧操作） ──

/** 消息子页头部（对齐 Flutter ResponsiveScaffold + AppBar：返回箭头 + 标题 + 右侧操作） */
export function MessagePageHeader({
  title,
  actions,
  testId,
}: {
  title: string;
  actions?: ReactNode;
  testId?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-testid={testId}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.sm,
        padding: `${spacing.sm}px ${spacing.lg}px`,
        borderBottom: `1px solid ${colors.border}`,
        background: colors.surface,
        position: 'sticky',
        top: 0,
        zIndex: 10,
        minHeight: 56,
      }}
    >
      <Link
        to="/messages"
        aria-label={t('message_shared_back_aria')}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 36,
          height: 36,
          borderRadius: '50%',
          color: colors.text,
          textDecoration: 'none',
          fontSize: 20,
          flexShrink: 0,
        }}
        onMouseEnter={(e) => (e.currentTarget.style.background = colors.surfaceSecondary)}
        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
      >
        ‹
      </Link>
      <span style={{ ...typography.body, fontSize: 16, fontWeight: 600, color: colors.text, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {title}
      </span>
      {actions}
    </div>
  );
}

/** 头部右侧图标按钮（设置入口等，对手AppBar IconButton>, or <input type="submit|image">*/
export function HeaderIconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      aria-label={label}
      title={label}
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 36,
        height: 36,
        borderRadius: '50%',
        border: 'none',
        background: 'transparent',
        color: colors.text,
        fontSize: 20,
        cursor: 'pointer',
        flexShrink: 0,
      }}
      onMouseEnter={(e) => (e.currentTarget.style.background = colors.surfaceSecondary)}
      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
    >
      {children}
    </button>
  );
}

// ── 空 / 错误 / 登录引导 ──

/** 空状态（图标 + 标题 + 可选副标题），对齐各页 _EmptyState */
export function EmptyView({ icon, title, subtitle }: { icon: ReactNode; title: string; subtitle?: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '48px 32px', gap: 12, textAlign: 'center' }}>
      <div style={{ lineHeight: 1, opacity: 0.35 }} aria-hidden>
        {icon}
      </div>
      <div style={{ ...typography.body, fontWeight: 600, color: colors.textSecondary }}>{title}</div>
      {subtitle && <div style={{ ...typography.bodySmall, color: colors.textTertiary, maxWidth: 320 }}>{subtitle}</div>}
    </div>
  );
}

/** 错误状态（icon + 信息 + 重试），对齐各页 _ErrorView */
export function ErrorView({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16, textAlign: 'center' }}>
      <div style={{ fontSize: 56, lineHeight: 1, opacity: 0.35 }} aria-hidden>
        ☁️
      </div>
      <div style={{ ...typography.bodySmall, color: colors.textSecondary, maxWidth: 360 }}>{message}</div>
      {onRetry && (
        <button
          onClick={onRetry}
          style={{
            padding: '10px 20px',
            borderRadius: borderRadius.lg,
            border: 'none',
            background: colors.primary,
            color: '#FFFFFF',
            fontSize: 14,
            fontWeight: 600,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          🔄 {t('retry')}
        </button>
      )}
    </div>
  );
}

/** 登录引导（消息为个人数据需登录，未登录展示引导按钮 /auth/login），对齐各页 _LoginPrompt */
export function LoginPrompt({ message }: { message: string }) {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16, textAlign: 'center' }}>
      <div style={{ fontSize: 56, lineHeight: 1, opacity: 0.35 }} aria-hidden>
        🔒
      </div>
      <div style={{ ...typography.bodySmall, color: colors.textSecondary, maxWidth: 360 }}>{message}</div>
      <Link
        to="/login"
        style={{
          padding: '10px 20px',
          borderRadius: borderRadius.lg,
          background: colors.primary,
          color: '#FFFFFF',
          fontSize: 14,
          fontWeight: 600,
          textDecoration: 'none',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
        }}
      >
        🔑 {t('message_shared_go_login')}
      </Link>
    </div>
  );
}

/** 下拉选择菜单触发按钮（对FileListTile trailing 当前值文字） */
export function ScopeValue({ label }: { label: string }) {
  return <span style={{ ...typography.bodySmall, color: colors.primary, fontWeight: 500 }}>{label}</span>;
}
