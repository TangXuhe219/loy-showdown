/**
 * 私信会话列表页（对齐 Flutter conversation_list_page.dart · C6 服务端 + WS 实时）
 * C6：服务端实时对局、悬浮窗辅助、截图识别需要原生通道支持；网页版仅能完成阵容与速度线分析，请下载 App 使用完整功能。
 *
 * - 会话列表：头像（带未读角标）+ 昵称（置顶图标）+ 最后消息预览 + 时间
 * - 置顶会话背景强调（backgroundSecondary）并置顶排序
 * - 每行「⋯」打开底部操作菜单（置顶/取消置顶、删除会话，对齐长按菜单）
 * - 右上角「发起私信」→ 对话框输入对方的账号 ID → 跳转新会话聊天页（首次发送即建会话）
 * - 空状态：「暂无消息，点击右上角按钮发起私信」
 * 数据源（C6）：登录态进入页面拉取服务端会话列表；WS EvtNewMessage 实时更新未读/预览；未登录用户本地种子（既有行为）
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（UI restore）、L1-007/008（样式取自令牌）
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { CloudOff, RefreshCw } from 'lucide-react';
import { colors, spacing, typography, Modal, useToast, borderRadius } from '@loyshowdown/shared-ui';
import {
  useMessages,
  toggleConversationPin,
  deleteConversation,
  loadServerConversations,
  loadOlderServerConversations,
  subscribeConversationPaging,
  getConversationPagingSnapshot,
  startServerConversation,
  appendServerMessage,
  formatConversationTime,
  type Conversation,
} from '../data/messageStore';
import { useAuthStore } from '../stores/authStore';
import { useMessageRealtimeStore } from '../stores/messageRealtimeStore';
import { Avatar, MessagePageHeader, HeaderIconButton, EmptyView, ListFooter } from '../components/message/messageShared';
import { NEAR_BOTTOM_THRESHOLD_PX } from '../components/message/notificationPaging';

/** 私信会话列表页 */
export default function ConversationListPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { conversations } = useMessages();
  const navigate = useNavigate();
  /** 当前操作会话（「⋯」打开底部菜单） */
  const [menuConv, setMenuConv] = useState<Conversation | null>(null);
  /** 发起私信对话框（输入对方账号 ID） */
  const [startOpen, setStartOpen] = useState(false);
  const [peerIdInput, setPeerIdInput] = useState('');
  /** 四.4：发起私信 loading + 错误提示（对齐 Flutter _onStartConversation loading 弹层 + ApiRetryable/Permanent 区分） */
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<'network' | 'blocked' | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const account = useAuthStore((s) => s.account);
  const myId = account?.id;
  const realtime = useMessageRealtimeStore((s) => s.event);
  /** 检查表#7：向上翻页（距底 200px 预加载更早会话，游标/在途去重在 messageStore） */
  const paging = useSyncExternalStore(subscribeConversationPaging, getConversationPagingSnapshot, getConversationPagingSnapshot);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - NEAR_BOTTOM_THRESHOLD_PX) {
      void loadOlderServerConversations();
    }
  }, []);

  // C6：登录态拉取服务端会话列表（覆盖本地）
  useEffect(() => {
    void loadServerConversations();
  }, []);

  // C6：WS 实时消息更新对应会话（未读数 +1 / 新会话插入）；自己发送的回显忽略
  useEffect(() => {
    if (!realtime) return;
    if (myId && realtime.senderId === myId) return;
    appendServerMessage(realtime);
  }, [realtime, myId]);

  /** 点击会话，跳转聊天设置 */
  const onTapConversation = (conv: Conversation) => {
    navigate(`/messages/chat/${conv.id}`);
  };

  /** 发起私信（四.4）：登录态走服务端创建/获取会话（loading + 网络/拉黑错误提示），
   * 成功跳转真实会话聊天页（对齐 Flutter _onStartConversation）；未登录保留本地新会话模式 */
  const onStartConversation = async () => {
    const id = peerIdInput.trim();
    if (!id || starting) return;
    setStartError(null);
    if (!account) {
      setStartOpen(false);
      setPeerIdInput('');
      navigate(`/messages/chat?peer=${encodeURIComponent(id)}`);
      return;
    }
    setStarting(true);
    const r = await startServerConversation(id);
    setStarting(false);
    if (r === 'blocked') {
      setStartError('blocked');
      return;
    }
    if (!r) {
      setStartError('network');
      return;
    }
    setStartOpen(false);
    setPeerIdInput('');
    navigate(`/messages/chat/${r.conversation.id}`);
  };

  /** 置顶/取消置顶（四.6）：失败提示（对齐 Flutter _togglePin「操作失败，请稍后重试」） */
  const onTogglePin = async (conv: Conversation, pinned: boolean) => {
    setMenuConv(null);
    const ok = await toggleConversationPin(conv.id, pinned);
    if (!ok) toast(t('conversation_op_failed'), 'error');
  };

  /** 删除会话（四.6）：成功/失败提示（对齐 Flutter _deleteConversation「会话已删除」/「删除失败，请稍后重试」） */
  const onDelete = async () => {
    if (!menuConv) return;
    const target = menuConv;
    setDeleteOpen(false);
    setMenuConv(null);
    const ok = await deleteConversation(target.id);
    if (ok) toast(t('conversation_deleted'), 'success');
    else toast(t('conversation_delete_failed'), 'error');
  };

  /** 下拉刷新（四.7 桌面态）：重拉服务端会话列表第 1 页（对齐 Flutter RefreshIndicator._onRefresh） */
  const onRefresh = () => {
    void loadServerConversations();
  };

  return (
    <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
      <MessagePageHeader
        title={t('conversation_title')}
        actions={
          <>
            {/* 四.7：刷新（桌面态等价 Flutter RefreshIndicator 下拉；重拉服务端第 1 页） */}
            {account && (
              <HeaderIconButton label={t('chat_cd_refresh')} onClick={onRefresh}>
                <span aria-hidden>🔄</span>
              </HeaderIconButton>
            )}
            {/* BS-P1：未登录门（对照上方刷新按钮的门控写法；对齐参考端 conversation_list_page.dart
                _onStartConversation 未登录 AppMessage『请先登录』——收敛为按钮位登录提示，不再可点） */}
            {account ? (
              <HeaderIconButton label={t('conversation_cd_new_message')} onClick={() => { setStartError(null); setStartOpen(true); }}>
                <span style={{ fontWeight: 600 }}></span>
              </HeaderIconButton>
            ) : (
              <span style={{ ...typography.caption, color: colors.textTertiary, maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {t('notify_login_required')}
              </span>
            )}
          </>
        }
      />
      {conversations.length === 0 ? (
        account && paging.loadError ? (
          /* G3-1：登录态首页加载失败错误视图+重试（对齐 conversation_list_page.dart _ErrorView；不再误显「暂无消息」） */
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16 }}>
            <CloudOff size={64} color={colors.textTertiary} />
            <span style={{ ...typography.body, color: colors.textSecondary, textAlign: 'center' }}>{t('conversation_list_load_failed')}</span>
            <button
              data-testid="conversation_load_retry"
              onClick={onRefresh}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 18px', borderRadius: borderRadius.md, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, cursor: 'pointer' }}
            >
              <RefreshCw size={18} />
              {t('retry')}
            </button>
          </div>
        ) : (
          <EmptyView icon="✉️" title={t('conversation_empty_title')} subtitle={t('conversation_empty_hint')} />
        )
      ) : (
        <div ref={containerRef} onScroll={handleScroll} style={{ flex: 1, overflowY: 'auto', padding: `${spacing.xs}px 0` }}>
          {conversations.map((conv) => (
            <ConversationTile key={conv.id} conv={conv} onTap={() => onTapConversation(conv)} onMenu={() => setMenuConv(conv)} />
          ))}
          <ListFooter
            isLoadingMore={paging.loading}
            error={paging.error ? t('notify_load_more_failed') : null}
            onRetry={() => void loadOlderServerConversations()}
            hasMore={paging.hasMore}
            countLabel={t('count_format', { count: conversations.length })}
          />
        </div>
      )}

      {/* 会话操作菜单（对齐 Flutter showModalBottomSheet：置顶/取消置顶 + 删除会话） */}
      <Modal open={!!menuConv} onClose={() => setMenuConv(null)} title={t('conversation_menu_title')} maxWidth={400} closeOnOverlay>
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
          <button
            onClick={() => {
              if (menuConv) void onTogglePin(menuConv, !menuConv.isPinned);
            }}
            style={menuItemStyle}
          >
            <span aria-hidden>{menuConv?.isPinned ? '📌' : '📍'}</span>
            <span style={{ color: colors.text }}>{menuConv?.isPinned ? t('conversation_unpin') : t('conversation_pin')}</span>
          </button>
          <button
            onClick={() => {
              setMenuConv(null);
              setDeleteOpen(true);
            }}
            style={menuItemStyle}
          >
            <span aria-hidden>🗑</span>
            <span style={{ color: colors.error }}>{t('conversation_delete')}</span>
          </button>
        </div>
      </Modal>

      {/* 发起私信对话框（对齐 _showStartConversationDialog：输入对方账号 ID；四.4 loading + 网络/拉黑错误提示） */}
      <Modal open={startOpen} onClose={() => { if (!starting) setStartOpen(false); }} title={t('conversation_start_title')} maxWidth={400}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <input
            autoFocus
            value={peerIdInput}
            onChange={(e) => setPeerIdInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void onStartConversation();
            }}
            disabled={starting}
            placeholder={t('conversation_peer_id_placeholder')}
            style={{
              padding: '10px 12px',
              borderRadius: borderRadius.lg,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              fontSize: 14,
              outline: 'none',
              opacity: starting ? 0.6 : 1,
            }}
          />
          {startError && (
            <div style={{ ...typography.caption, color: colors.error }}>
              {startError === 'blocked' ? t('chat_send_blocked') : t('conversation_start_failed')}
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm }}>
            <button onClick={() => setStartOpen(false)} disabled={starting} style={{ ...ghostBtnStyle, opacity: starting ? 0.5 : 1 }}>
              {t('conversation_cancel')}
            </button>
            <button
              onClick={() => void onStartConversation()}
              disabled={!peerIdInput.trim() || starting}
              style={{ ...primaryBtnStyle, opacity: peerIdInput.trim() && !starting ? 1 : 0.5, display: 'flex', alignItems: 'center', gap: 8 }}
            >
              {starting && (
                <span
                  style={{
                    width: 14,
                    height: 14,
                    border: '2px solid rgba(255,255,255,0.4)',
                    borderTopColor: '#FFFFFF',
                    borderRadius: '50%',
                    display: 'inline-block',
                    animation: 'spin 0.8s linear infinite',
                  }}
                />
              )}
              {t('conversation_confirm')}
            </button>
          </div>
        </div>
      </Modal>

      {/* 删除确认（对齐 Flutter 确认删除 AlertDialog） */}
      <Modal open={deleteOpen} onClose={() => setDeleteOpen(false)} title={t('conversation_delete')} maxWidth={400}>
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.lg }}>
          {t('conversation_delete_message')}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm }}>
          <button onClick={() => setDeleteOpen(false)} style={ghostBtnStyle}>
            {t('conversation_cancel')}
          </button>
          <button onClick={onDelete} style={{ ...primaryBtnStyle, background: colors.error }}>
            {t('conversation_delete_confirm')}
          </button>
        </div>
      </Modal>
    </div>
  );
}

/** 单条会话项（对齐 _ConversationTile：头像角标 / 昵称 + 预览 / 时间） */
function ConversationTile({ conv, onTap, onMenu }: { conv: Conversation; onTap: () => void; onMenu: () => void }) {
  const { t } = useTranslation();
  const preview = conv.lastMessagePreview || t('conversation_no_preview');
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onTap}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onTap();
        }
      }}
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 12,
        padding: '12px 16px',
        borderRadius: borderRadius.lg,
        background: conv.isPinned ? colors.surfaceSecondary : 'transparent',
        cursor: 'pointer',
      }}
    >
      {/* 头像 + 未读角标 */}
      <div style={{ position: 'relative', flexShrink: 0 }}>
        <Avatar name={conv.peerNickname} url={conv.peerAvatarUrl} radius={24} fontSize={18} />
        {conv.unreadCount > 0 && (
          <span
            style={{
              position: 'absolute',
              top: -2,
              right: -2,
              minWidth: 18,
              padding: '1px 6px',
              borderRadius: borderRadius.r10,
              background: colors.error,
              color: '#FFFFFF',
              fontSize: 10,
              fontWeight: 600,
              textAlign: 'center',
              border: `1.5px solid ${colors.surface}`,
            }}
          >
            {conv.unreadCount > 99 ? '99+' : conv.unreadCount}
          </span>
        )}
      </div>
      {/* 中间：昵称 + 预览 */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {conv.isPinned && <span style={{ fontSize: 12, color: colors.textTertiary }} aria-label={t('conversation_pin')}>📌</span>}
          <span style={{ ...typography.bodySmall, fontWeight: 600, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {conv.peerNickname || t('conversation_unknown_user')}
          </span>
        </span>
        <span
          style={{
            ...typography.bodySmall,
            color: conv.unreadCount > 0 ? colors.text : colors.textTertiary,
            fontWeight: conv.unreadCount > 0 ? 500 : 400,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {conv.isLastMessageFromMe ? t('conversation_me_prefix_format', { preview }) : preview}
        </span>
      </div>
      {/* 右侧：时间 + 操作 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
        <span style={{ ...typography.caption, color: colors.textTertiary }}>{formatConversationTime(conv.lastMessageAt)}</span>
        <button
          aria-label={t('conversation_menu_title')}
          onClick={(e) => {
            e.stopPropagation();
            onMenu();
          }}
          style={{
            border: 'none',
            background: 'transparent',
            color: colors.textTertiary,
            fontSize: 16,
            cursor: 'pointer',
            padding: '2px 6px',
            borderRadius: borderRadius.md,
          }}
        >
          ⋯
        </button>
      </div>
    </div>
  );
}

// ── 按钮样式（对齐 Flutter TextButton / FilledButton 外观）──
const menuItemStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  padding: '12px 14px',
  borderRadius: borderRadius.lg,
  border: 'none',
  background: 'transparent',
  fontSize: 15,
  cursor: 'pointer',
  textAlign: 'left',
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
