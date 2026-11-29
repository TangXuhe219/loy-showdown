/**
 * AI 助手 · 会话列表项（E-17 展示 / E-18 重命名 / E-19 置顶 / E-20 删除 的入口）
 *
 * 纯展示 + 回调上报：不做任何 store 读写与网络请求，写操作编排（二次确认 / toast / 忙标记）
 * 收敛在 `AiConversationList`，避免每行各写一套失败提示。
 *
 * 行内信息按 E-17 口径：**标题 / 档案名 / 时间**；`pinned` 以图钉图标显式标识
 * （服务端已按「置顶优先 + 最近更新」排序，客户端不再二次排序，防与分页游标口径分叉）。
 *
 * ✅ 符合 L1-005 / L1-014（无状态，仅回调）、L1-007/008（tokens 取值，无硬编码色值）
 * ✅ 符合 L2-008（单一职责：一行会话的展示与意图上报）
 */
import { useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Ellipsis, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { borderRadius, colors, shadows, spacing, tint, typography } from '@loyshowdown/shared-ui';
import type { AiConversationSummary } from '../../api/aiAssistant';
import { formatDateTime } from '../../utils/datetime';

/** ISO 时间 → 统一 `YYYY年MM月DD日 HH:mm`（列表次级信息，不参与排序口径） */
function formatTime(iso: string): string {
  return formatDateTime(iso);
}

const ellipsis: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
};

interface AiConversationItemProps {
  conversation: AiConversationSummary;
  active: boolean;
  /** 选中被禁用（流式在途，与 store `selectConversation` 守卫同口径） */
  selectDisabled: boolean;
  /** 写操作被禁用（流式中的当前会话：删除会与在途落库冲突，见 store `deleteConversation`） */
  actionsDisabled: boolean;
  onSelect: () => void;
  onRename: () => void;
  onTogglePin: () => void;
  onDelete: () => void;
}

/** 会话操作菜单项（菜单内三行共用，收敛样式避免行间视觉分叉） */
function MenuRow({
  icon,
  label,
  danger,
  testId,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  danger?: boolean;
  testId: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.sm,
        width: '100%',
        boxSizing: 'border-box',
        padding: `${spacing.xs}px ${spacing.sm}px`,
        border: 'none',
        borderRadius: borderRadius.sm,
        background: 'transparent',
        color: danger ? colors.error : colors.text,
        ...typography.bodySmall,
        textAlign: 'left',
        cursor: 'pointer',
        fontFamily: 'inherit',
      }}
    >
      {icon}
      <span style={{ ...ellipsis, flex: 1 }}>{label}</span>
    </button>
  );
}

export default function AiConversationItem({
  conversation,
  active,
  selectDisabled,
  actionsDisabled,
  onSelect,
  onRename,
  onTogglePin,
  onDelete,
}: AiConversationItemProps) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const c = conversation;

  const closeMenu = () => setMenuOpen(false);
  const runAction = (fn: () => void) => {
    closeMenu();
    fn();
  };

  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        disabled={selectDisabled}
        onClick={onSelect}
        data-testid="ai_conversation_item"
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: 2,
          width: '100%',
          boxSizing: 'border-box',
          // 右侧留出菜单按钮位（24px + 8px 内边距），避免标题被按钮压住
          padding: `${spacing.sm}px 32px ${spacing.sm}px ${spacing.md}px`,
          borderRadius: borderRadius.ctrl,
          border: `1px solid ${active ? colors.primary : colors.border}`,
          background: active ? tint(colors.primary, 10) : colors.surface,
          color: colors.text,
          textAlign: 'left',
          cursor: selectDisabled ? 'default' : 'pointer',
          opacity: selectDisabled ? 0.6 : 1,
          fontFamily: 'inherit',
        }}
      >
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: spacing.xs,
            width: '100%',
            minWidth: 0,
          }}
        >
          {c.pinned ? (
            <Pin size={12} style={{ flexShrink: 0, color: colors.textTertiary }} />
          ) : null}
          <span style={{ ...typography.bodySmall, color: colors.text, ...ellipsis }}>
            {c.title || t('ai_conversation_untitled')}
          </span>
        </span>
        {c.model_profile_name ? (
          <span style={{ ...typography.caption, color: colors.textSecondary, ...ellipsis, width: '100%' }}>
            {c.model_profile_name}
          </span>
        ) : null}
        <span style={{ ...typography.caption, color: colors.textTertiary }}>
          {formatTime(c.updated_at)}
        </span>
      </button>

      <button
        type="button"
        aria-label={t('ai_conversation_actions')}
        aria-expanded={menuOpen}
        disabled={actionsDisabled}
        onClick={() => setMenuOpen((v) => !v)}
        data-testid="ai_conversation_menu"
        style={{
          position: 'absolute',
          top: spacing.xs,
          right: spacing.xs,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 24,
          height: 24,
          padding: 0,
          border: 'none',
          borderRadius: borderRadius.sm,
          background: 'transparent',
          color: colors.textSecondary,
          cursor: actionsDisabled ? 'default' : 'pointer',
          opacity: actionsDisabled ? 0.4 : 1,
        }}
      >
        <Ellipsis size={16} />
      </button>

      {menuOpen ? (
        <>
          {/* 点击空白关闭：全屏透明背板（不占布局，避免撑破侧栏滚动区） */}
          <div onClick={closeMenu} style={{ position: 'fixed', inset: 0, zIndex: 20 }} />
          <div
            data-testid="ai_conversation_menu_list"
            style={{
              position: 'absolute',
              top: 30,
              right: spacing.xs,
              zIndex: 21,
              minWidth: 144,
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              padding: spacing.xs,
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              boxShadow: shadows.md,
            }}
          >
            <MenuRow
              icon={<Pencil size={14} />}
              label={t('ai_conversation_rename')}
              testId="ai_conversation_rename"
              onClick={() => runAction(onRename)}
            />
            <MenuRow
              icon={c.pinned ? <PinOff size={14} /> : <Pin size={14} />}
              label={t(c.pinned ? 'ai_conversation_unpin' : 'ai_conversation_pin')}
              testId="ai_conversation_pin"
              onClick={() => runAction(onTogglePin)}
            />
            <MenuRow
              icon={<Trash2 size={14} />}
              label={t('ai_conversation_delete_title')}
              danger
              testId="ai_conversation_delete"
              onClick={() => runAction(onDelete)}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}
