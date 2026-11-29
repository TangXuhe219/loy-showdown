/**
 * AI 助手 · 会话侧边栏（E-14 会话历史 / E-17 展示 / E-18 重命名 / E-19 置顶 / E-20 删除）
 *
 * 常驻 `AiAssistantPage` 左栏（窄屏降级为 Modal，见页面）。行展示下沉到 `AiConversationItem`，
 * 本组件只做**写操作编排**（二次确认 / 忙标记 / toast），避免每行各写一套失败提示。
 *
 * 数据源为 `aiAssistantStore.conversations`（服务端会话列表，游标分页）；
 * 排序口径完全由服务端给定（置顶优先 + 最近更新），客户端**不二次排序**，防与分页游标分叉。
 *
 * ✅ 符合 L1-005 / L1-014（会话状态在全局容器，UI 只渲染与派发意图）
 * ✅ 符合 L1-007 / L1-008（tokens 取值 / tint 叠加，无硬编码色值）
 */
import { useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  ConfirmModal,
  Modal,
  borderRadius,
  colors,
  spacing,
  typography,
  useToast,
} from '@loyshowdown/shared-ui';
import type { AiConversationSummary } from '../../api/aiAssistant';
import { AI_CONVERSATION_TITLE_MAX, useAiAssistantStore } from '../../stores/aiAssistantStore';
import AiConversationItem from './AiConversationItem';

const fieldStyle: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '10px 12px',
  borderRadius: borderRadius.ctrl,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  color: colors.text,
  fontSize: typography.bodySmall.fontSize,
  fontFamily: 'inherit',
  outline: 'none',
};

export default function AiConversationList() {
  const { t } = useTranslation();
  const { toast } = useToast();

  const conversations = useAiAssistantStore((s) => s.conversations);
  const conversationId = useAiAssistantStore((s) => s.conversationId);
  const streaming = useAiAssistantStore((s) => s.streaming);
  const hasMore = useAiAssistantStore((s) => s.conversationsHasMore);
  const listLoading = useAiAssistantStore((s) => s.conversationsLoading);
  const newConversation = useAiAssistantStore((s) => s.newConversation);
  const selectConversation = useAiAssistantStore((s) => s.selectConversation);
  const renameConversation = useAiAssistantStore((s) => s.renameConversation);
  const togglePinConversation = useAiAssistantStore((s) => s.togglePinConversation);
  const deleteConversation = useAiAssistantStore((s) => s.deleteConversation);
  const loadMoreConversations = useAiAssistantStore((s) => s.loadMoreConversations);

  const [renameTarget, setRenameTarget] = useState<AiConversationSummary | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AiConversationSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const openRename = (conversation: AiConversationSummary) => {
    setRenameValue(conversation.title ?? '');
    setRenameTarget(conversation);
  };

  /** 重命名弹窗不可在请求在途时关闭（避免「看起来没生效」的错觉） */
  const closeRename = () => {
    if (renaming) return;
    setRenameTarget(null);
  };

  const handleRename = () => {
    const target = renameTarget;
    const title = renameValue.trim();
    if (!target || !title || renaming) return;
    setRenaming(true);
    void (async () => {
      try {
        await renameConversation(target.id, title);
        setRenameTarget(null);
      } catch {
        toast(t('ai_conversation_rename_failed'), 'error');
      } finally {
        setRenaming(false);
      }
    })();
  };

  const handleTogglePin = (conversation: AiConversationSummary) => {
    void (async () => {
      try {
        await togglePinConversation(conversation.id);
      } catch {
        toast(t('common_operation_failed'), 'error');
      }
    })();
  };

  const handleDelete = () => {
    const target = deleteTarget;
    if (!target || deleting) return;
    setDeleting(true);
    void (async () => {
      try {
        await deleteConversation(target.id);
        toast(t('ai_conversation_deleted'), 'success');
        setDeleteTarget(null);
      } catch {
        toast(t('common_delete_failed'), 'error');
      } finally {
        setDeleting(false);
      }
    })();
  };

  return (
    <div
      data-testid="ai_conversations"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.sm,
        height: '100%',
        minHeight: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
        <span style={{ ...typography.caption, color: colors.textSecondary, flex: 1, minWidth: 0 }}>
          {t('ai_conversations')}
        </span>
        <Button
          variant="ghost"
          size="sm"
          disabled={streaming}
          onClick={newConversation}
          data-testid="ai_new_conversation"
        >
          {t('ai_new_conversation')}
        </Button>
      </div>

      {conversations.length === 0 ? (
        <span
          data-testid="ai_conversations_empty"
          style={{ ...typography.caption, color: colors.textTertiary }}
        >
          {t('ai_conversations_empty')}
        </span>
      ) : (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: spacing.xs,
          }}
        >
          {/* `actionsDisabled` 与 store `deleteConversation` 守卫同口径：流式中的当前会话不可写 */}
          {conversations.map((c) => (
            <AiConversationItem
              key={c.id}
              conversation={c}
              active={c.id === conversationId}
              selectDisabled={streaming}
              actionsDisabled={streaming && conversationId === c.id}
              onSelect={() => void selectConversation(c.id)}
              onRename={() => openRename(c)}
              onTogglePin={() => handleTogglePin(c)}
              onDelete={() => setDeleteTarget(c)}
            />
          ))}
          {hasMore ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={listLoading}
              onClick={() => void loadMoreConversations()}
              data-testid="ai_conversations_more"
            >
              {t('load_more')}
            </Button>
          ) : null}
        </div>
      )}

      <Modal
        open={renameTarget !== null}
        onClose={closeRename}
        title={t('ai_conversation_rename')}
        maxWidth={400}
        footer={
          <>
            <Button variant="ghost" size="sm" disabled={renaming} onClick={closeRename}>
              {t('cancel')}
            </Button>
            <Button
              size="sm"
              loading={renaming}
              disabled={!renameValue.trim()}
              onClick={handleRename}
              data-testid="ai_conversation_rename_save"
            >
              {t('ai_profile_save')}
            </Button>
          </>
        }
      >
        <input
          data-testid="ai_conversation_rename_input"
          value={renameValue}
          maxLength={AI_CONVERSATION_TITLE_MAX}
          placeholder={t('ai_conversation_rename_placeholder')}
          onChange={(e) => setRenameValue(e.target.value)}
          style={fieldStyle}
        />
      </Modal>

      <ConfirmModal
        open={deleteTarget !== null}
        title={t('ai_conversation_delete_title')}
        message={t('ai_conversation_delete_desc', {
          title: deleteTarget?.title || t('ai_conversation_untitled'),
        })}
        confirmText={t('ai_action_delete')}
        cancelText={t('cancel')}
        loading={deleting}
        onConfirm={handleDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
