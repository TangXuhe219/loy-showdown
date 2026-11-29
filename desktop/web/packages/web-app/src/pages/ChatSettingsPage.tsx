/**
 * 聊天设置页（对齐 Flutter chat_settings_page.dart）
 *
 * - 对方信息卡片（头像 + 昵称）
 * - 置顶会话开关（乐观更新，失败回滚 + 失败提示）
 * - 清空聊天记录（删除此会话，对方不受影响；失败提示）
 * - 拉黑对方（四.16 实装：二次确认 + socialApi.blockUser + 本地黑名单同步 + 成功/失败提示；
 *   Flutter 参考端为「即将上线」占位，Web 按 Web 已有 blockUser 契约实装）
 * 数据源：messageStore（登录态服务端驱动 + 乐观回滚，见 S6）
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取自令牌）
 */
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, Modal, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { useMessages, toggleConversationPin, deleteConversation, addBlacklistLocal } from '../data/messageStore';
import { socialApi } from '../api/social';
import { Avatar, MessagePageHeader } from '../components/message/messageShared';

/** 聊天设置页 */
export default function ChatSettingsPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { conversationId } = useParams<{ conversationId: string }>();
  const navigate = useNavigate();
  const { conversations } = useMessages();
  const conv = conversations.find((c) => c.id === conversationId);

  /** 当前置顶状态（乐观更新本地维护，对齐 Flutter _isPinned） */
  const [isPinned, setIsPinned] = useState(conv?.isPinned ?? false);
  /** 操作进行中（防重复点击，对齐 _isProcessing） */
  const [processing, setProcessing] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  /** 四.16：拉黑确认弹层 + 提交中 */
  const [blockOpen, setBlockOpen] = useState(false);
  const [blockBusy, setBlockBusy] = useState(false);

  useEffect(() => {
    if (conv) setIsPinned(conv.isPinned);
  }, [conv?.isPinned]);

  if (!conv) {
    return (
      <div style={{ padding: spacing.lg }}>
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, textAlign: 'center', padding: 32 }}>{t('chat_settings_conv_missing')}</div>
      </div>
    );
  }

  /** 切换置顶（乐观更新，失败回滚+提示，对齐 _onTogglePin） */
  const onTogglePin = async (value: boolean) => {
    if (processing) return;
    setProcessing(true);
    setIsPinned(value);
    const ok = await toggleConversationPin(conv.id, value);
    setProcessing(false);
    if (!ok) {
      setIsPinned(!value);
      toast(t('conversation_op_failed'), 'error');
    }
  };

  /** 清空聊天记录：删除会话后返回私信列表（失败提示并留在本页） */
  const onClear = async () => {
    setClearOpen(false);
    const ok = await deleteConversation(conv.id);
    if (!ok) {
      toast(t('conversation_delete_failed'), 'error');
      return;
    }
    navigate('/messages/conversations');
  };

  /** 四.16：执行拉黑（本地黑名单即时生效 + 服务端 blockUser 幂等；对齐防骚扰页/评论三点既有模式） */
  const onBlock = async () => {
    if (blockBusy) return;
    setBlockBusy(true);
    addBlacklistLocal(conv.peerAccountId);
    try {
      await socialApi.blockUser(conv.peerAccountId);
      toast(t('chat_settings_block_success'), 'success');
      setBlockOpen(false);
    } catch {
      toast(t('chat_settings_block_failed'), 'error');
    } finally {
      setBlockBusy(false);
    }
  };

  const peerName = conv.peerNickname || t('chat_settings_unknown_user');

  return (
    <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
      <MessagePageHeader title={t('chat_settings_title')} />
      <div style={{ flex: 1, overflowY: 'auto' }}>
        {/* 对方信息卡片（对齐 _PeerInfoCard） */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '20px 16px' }}>
          <Avatar name={peerName} url={conv.peerAvatarUrl} radius={32} fontSize={24} />
          <span style={{ ...typography.body, fontWeight: 600, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {peerName}
          </span>
        </div>

        {/* 置顶开关（对齐 SwitchListTile） */}
        <SettingGroup>
          <SettingSwitchRow title={t('chat_settings_pin')} subtitle={t('chat_settings_pin_desc')} value={isPinned} onChange={(v) => void onTogglePin(v)} disabled={processing} />
        </SettingGroup>

        {/* 危险操作区域（对齐 清空/拉黑 ListTile） */}
        <SettingGroup>
          <button onClick={() => setClearOpen(true)} style={dangerRowStyle}>
            <span aria-hidden>🧹</span>
            <div style={{ flex: 1, textAlign: 'left', minWidth: 0 }}>
              <div style={{ ...typography.bodySmall, color: colors.error }}>{t('chat_settings_clear_chat')}</div>
              <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: 2 }}>{t('chat_settings_clear_chat_desc')}</div>
            </div>
            <span aria-hidden></span>
          </button>
          <button onClick={() => setBlockOpen(true)} style={dangerRowStyle}>
            <span aria-hidden>🚫</span>
            <div style={{ flex: 1, textAlign: 'left', minWidth: 0 }}>
              <div style={{ ...typography.bodySmall, color: colors.error }}>{t('chat_settings_block')}</div>
              <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: 2 }}>{t('chat_settings_block_desc')}</div>
            </div>
            <span aria-hidden></span>
          </button>
        </SettingGroup>
      </div>

      {/* 清空聊天记录确认（对齐 _onClearChat AlertDialog） */}
      <Modal open={clearOpen} onClose={() => setClearOpen(false)} title={t('chat_settings_clear_chat')} maxWidth={400}>
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.lg }}>
          {t('chat_settings_clear_chat_message')}        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm }}>
          <button onClick={() => setClearOpen(false)} style={ghostBtnStyle}>
            {t('conversation_cancel')}
          </button>
          <button onClick={() => void onClear()} style={{ ...primaryBtnStyle, background: colors.error }}>
            {t('chat_settings_clear')}
          </button>
        </div>
      </Modal>

      {/* 拉黑确认（四.16：对齐 Flutter 拉黑二次确认语义 + Web 既有 blockUser 幂等契约） */}
      <Modal open={blockOpen} onClose={() => { if (!blockBusy) setBlockOpen(false); }} title={t('chat_settings_block')} maxWidth={400}>
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.lg }}>
          {t('chat_settings_block_confirm')}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm }}>
          <button onClick={() => setBlockOpen(false)} disabled={blockBusy} style={{ ...ghostBtnStyle, opacity: blockBusy ? 0.5 : 1 }}>
            {t('conversation_cancel')}
          </button>
          <button onClick={() => void onBlock()} disabled={blockBusy} style={{ ...primaryBtnStyle, background: colors.error, opacity: blockBusy ? 0.5 : 1 }}>
            {t('chat_settings_block_ok')}
          </button>
        </div>
      </Modal>
    </div>
  );
}

/** 设置分组容器（对齐 _SettingsSection：圆角表面容器） */
function SettingGroup({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        background: colors.surface,
        borderRadius: borderRadius.lg,
        margin: `${spacing.sm}px ${spacing.md}px`,
        overflow: 'hidden',
        boxShadow: '0 2px 6px rgba(0,0,0,0.06)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
      }}
    >
      {children}
    </div>
  );
}

/** 开关行（对齐 SwitchListTile） */
function SettingSwitchRow({
  title,
  subtitle,
  value,
  onChange,
  disabled,
}: {
  title: string;
  subtitle: string;
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ ...typography.bodySmall, color: colors.text }}>{title}</div>
        <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: 2 }}>{subtitle}</div>
      </div>
      <button
        role="switch"
        aria-checked={value}
        disabled={disabled}
        onClick={() => onChange(!value)}
        style={{
          width: 48,
          height: 28,
          borderRadius: borderRadius.round,
          border: 'none',
          background: value ? colors.primary : colors.surfaceSecondaryStrong,
          position: 'relative',
          cursor: disabled ? 'not-allowed' : 'pointer',
          transition: 'background 0.2s ease',
          flexShrink: 0,
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 3,
            left: value ? 23 : 3,
            width: 22,
            height: 22,
            borderRadius: '50%',
            background: colors.surface,
            boxShadow: '0 1px 3px rgba(0,0,0,0.2)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
            transition: 'left 0.2s ease',
          }}
        />
      </button>
    </div>
  );
}

const dangerRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  width: '100%',
  padding: '12px 16px',
  border: 'none',
  borderBottom: `1px solid ${colors.border}`,
  background: 'transparent',
  cursor: 'pointer',
  fontSize: 15,
  color: colors.textTertiary,
};
const ghostBtnStyle: React.CSSProperties = {
  padding: '8px 18px',
  borderRadius: borderRadius.round,
  border: `1px solid ${colors.borderStrong}`,
  background: 'transparent',
  color: colors.text,
  fontSize: 14,
  cursor: 'pointer',
};
const primaryBtnStyle: React.CSSProperties = {
  padding: '8px 18px',
  borderRadius: borderRadius.round,
  border: 'none',
  background: colors.primary,
  color: '#FFFFFF',
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
};
