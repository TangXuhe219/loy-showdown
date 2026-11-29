/**
 * 私聊页（对齐 Flutter chat_page.dart）
 * C6 服务端实时对局、悬浮窗辅助、截图识别需要原生通道支持；网页版仅能完成阵容与速度线分析，请下载 App 使用完整功能。
 *
 * - 消息气泡：自己右对齐品牌色，对方左对齐表面色带头像（对齐 _MessageBubble 圆角细节）
 * - 撤回消息居中显示「消息已撤回」（对齐 _RecalledMessageTile）
 * - 长按/右键自己消息设置撤回菜单（对齐 _onLongPressMessage canRecall）
 * - 底部输入框 + 发送按钮（空文本禁用）
 * - 顶部连接状态：OnlineChannel WS 实际连接状态（S7，对齐 AppBar WebSocket 连接状态）
 * - 右上角「⋯」→ 聊天设置
 *
 * 数据源（C6）：登录后可浏览与提交提案，会话/历史来自服务端，发送走服务端，
 * 实时接收 WS EvtNewMessage（messageRealtimeStore 事件总线）；支持新会话模式：
 * 路由 ?peer=<账号id>&name=<昵称> 首次发送即建会话；未登录用户使用本地种子（既有行为）。
 * S6：撤回/已读上报走服务端（messageStore 乐观更新+失败回退）。
 * S7：滚动到顶 100px 触发 loadMore 拉更早历史，前置追加后补偿滚动位置不跳动
 * （对齐 chat_page.dart _onScroll/_onChatStateChanged）；消息列表走
 * GET /social/messages/{cid}/messages 分页契约（含撤回标记）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（UI 数据恢复）、L1-007/008（样式取自令牌）
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { CloudOff, MessageCircle, Mail, Send, RefreshCw, Undo2, WifiOff } from 'lucide-react';
import { colors, spacing, typography, Modal, tint, borderRadius } from '@loyshowdown/shared-ui';
import {
  useMessages,
  sendPrivateMessage,
  recallPrivateMessage,
  markConversationRead,
  loadServerMessages,
  loadOlderServerMessages,
  loadServerConversations,
  startServerConversation,
  getMessagesSnapshot,
  appendServerMessage,
  formatMessageTime,
  ME,
  type PrivateMessage,
} from '../data/messageStore';
import { useAuthStore, getAccessToken } from '../stores/authStore';
import { socialApi } from '../api/social';
import { useMessageRealtimeStore } from '../stores/messageRealtimeStore';
import { useOnlineConnection } from '../components/message/onlineConnection';
import { Avatar, EmptyView } from '../components/message/messageShared';

/** 撤回时限（分钟），对齐 Flutter canRecall */
const RECALL_WINDOW_MS = 2 * 60 * 1000;
/** 到顶触发 loadMore 阈值（px），对齐 Flutter _loadMoreThreshold = 100 */
const LOAD_MORE_THRESHOLD_PX = 100;
/** 底部判定阈值（px），对齐 Flutter _autoScrollToBottom 判定 */
const NEAR_BOTTOM_PX = 100;

/** 私聊页 */
export default function ChatPage() {
  const { t } = useTranslation();
  const { conversationId } = useParams<{ conversationId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { conversations, messages } = useMessages();
  /** 新会话模式：?peer=<账号id>&name=<昵称>（首次发送即建会话） */
  const peerParam = searchParams.get('peer');
  const peerNameParam = searchParams.get('name');
  const myId = useAuthStore((s) => s.account?.id);
  const realtime = useMessageRealtimeStore((s) => s.event);
  /** 是否我方消息（两套 ID 空间：未登录本地会话为 ME('me')，登录态服务端为真实账号 ID）。
   * 修复 W-P1-1：此前仅比对 ME，登录后自己发的消息被判为对方侧，且无法撤回。 */
  const isMine = useCallback(
    (senderId: string) => senderId === ME || (myId != null && senderId === myId),
    [myId],
  );

  /** 当前会话：路由 /messages/chat/:conversationId（string）或 ?peer 匹配已有会话 */
  const conv = conversationId
    ? conversations.find((c) => c.id === conversationId)
    : peerParam
      ? conversations.find((c) => c.peerAccountId === peerParam) ?? null
      : undefined;

  const [input, setInput] = useState('');
  const [recallTarget, setRecallTarget] = useState<PrivateMessage | null>(null);
  const [sendFailed, setSendFailed] = useState(false);
  /** 被拉黑/禁止私信提示（W-M0-2：服务端 403 区分提示） */
  const [blockedHint, setBlockedHint] = useState(false);
  /** S7 分页状态（渲染用；guards 走 ref 防滚动事件闭包过期） */
  const [loadingMore, setLoadingMore] = useState(false);
  /** 会话AR：首页历史加载失败（store 静默吞错返回 null；登录态 + 空消息时展示重试，对齐 chat_page.dart _ErrorView） */
  const [loadError, setLoadError] = useState(false);
  /** 会话AW：首页历史加载中（对齐 chat_page.dart isLoading → Center 转圈，避免先闪空态） */
  const [initialLoading, setInitialLoading] = useState(false);
  const loadingMoreRef = useRef(false);
  const hasMoreRef = useRef(false);
  /** loadMore 前的滚动指标（高度 + 偏移），前置追加后补偿位置 */
  const preLoadMetricsRef = useRef<{ height: number; top: number } | null>(null);
  /** 上一帧消息数（区分前置加载 vs 尾部新消息） */
  const prevLenRef = useRef(0);
  /** 用户是否在底部附近（决定新消息是否自动滚动，对齐 _autoScrollToBottom） */
  const nearBottomRef = useRef(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  /** 输入框高度自适应（对齐 _buildInputArea：单行起步，最高 ~120px 后滚动） */
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const loggedIn = useAuthStore((s) => s.account !== null);
  const wsConnected = useOnlineConnection();

  // W18：勿以 messages 为 dep 做 memo——messageStore.update 只浅拷贝顶层 state，
  // messages 容器引用不变，memo 会缓存过期空列表（直链进会话历史不渲染、发送回填不可见，
  // 需等 30s 轮询换新 conversations 数组才自愈）。组件本就随 store 顶层变化重渲染，直接取值即可。
  const msgList = conv ? messages[conv.id] ?? [] : [];

  // 进入会话：登录态拉第 1 页历史 + 标记已读（S7：hasMore 由首页条数推断）
  const fetchFirstPage = useCallback(() => {
    if (!conv) return;
    setInitialLoading(true);
    void loadServerMessages(conv.id).then((r) => {
      hasMoreRef.current = r?.hasMore ?? false;
      // 会话AR：登录态下返回 null = 服务端失败（未登录已在 store 内拦截）→ 错误态供重试
      setLoadError(r === null && Boolean(getAccessToken()));
      setInitialLoading(false);
    });
  }, [conv?.id]);
  useEffect(() => {
    if (!conv) return;
    if (conversationId) {
      fetchFirstPage();
      markConversationRead(conv.id);
    }
  }, [conv?.id, conversationId, fetchFirstPage]);

  // AG：直链 /messages/chat/:cid（或 ?peer）时本地可能尚未加载会话列表 → 登录态拉一次服务端列表兜底，
  // 修复"直接进入空会话死路"；同一路由只兜底一次（真不存在的会话不重复打接口）。
  // W18：冷态直链挂载时 App 会话恢复（fetchMe→setAccount）尚在途，loadServerConversations 内部
  // 以 account?.id 为守卫会静默 no-op——myId 就绪前不烧单次 ref，myId 入 deps 到达后自动补跑。
  const convRouteKey = conversationId ?? peerParam ?? null;
  const convLookupTriedRef = useRef<string | null>(null);
  useEffect(() => {
    if (conv || !convRouteKey || !getAccessToken() || !myId) return;
    if (convLookupTriedRef.current === convRouteKey) return;
    convLookupTriedRef.current = convRouteKey;
    void loadServerConversations();
  }, [conv?.id, convRouteKey, myId]);

  // 深链新会话（?peer=）：会话建立前 AppBar/气泡无头像可读（Flutter 由上一页推入 peerAvatarUrl，
  // web 深链仅带 peer/name）→ 拉一次对方资料补齐；会话已有头像或拉取失败保持原状
  const [peerAvatarFallback, setPeerAvatarFallback] = useState<string | null>(null);
  useEffect(() => {
    if (!peerParam || conv?.peerAvatarUrl) return;
    let cancelled = false;
    socialApi
      .getUserProfile(peerParam)
      .then((p) => {
        if (!cancelled) setPeerAvatarFallback(p.avatar_url || null);
      })
      .catch(() => {
        /* 未登录/失败保持无头像（匿名深链与既有行为一致） */
      });
    return () => {
      cancelled = true;
    };
  }, [peerParam, conv?.peerAvatarUrl]);

  // WS 实时：事件匹配当前会话且非自己发送（自己发送已乐观回填）→ 追加 + 已读
  useEffect(() => {
    if (!conv || !realtime) return;
    if (realtime.conversationId !== conv.id) return;
    if (myId && realtime.senderId === myId) return; // 自己发送的服务端回声，跳过（避免重复追加）
    appendServerMessage(realtime);
    markConversationRead(conv.id);
  }, [realtime, conv?.id, myId]);

  // S7：消息数变化 → 前置加载完成补偿滚动位置；尾部新消息按需滚底（对齐 _onChatStateChanged）
  useEffect(() => {
    const el = scrollRef.current;
    const prevLen = prevLenRef.current;
    prevLenRef.current = msgList.length;
    if (!el) return;
    if (msgList.length > prevLen && prevLen > 0 && preLoadMetricsRef.current) {
      const { height, top } = preLoadMetricsRef.current;
      preLoadMetricsRef.current = null;
      requestAnimationFrame(() => {
        el.scrollTop = el.scrollHeight - height + top;
      });
      return;
    }
    if (nearBottomRef.current) {
      el.scrollTo({ top: el.scrollHeight });
    }
  }, [msgList.length]);

  // 清空输入（发送成功）后重置输入框为单行高度
  useEffect(() => {
    if (!input && inputRef.current) {
      inputRef.current.style.height = 'auto';
    }
  }, [input]);

  /** 滚动监听：底部判定 + 到顶触发 loadMore（对齐 _onScroll） */
  const onListScroll = () => {
    const el = scrollRef.current;
    if (!el || !conv) return;
    nearBottomRef.current = el.scrollTop >= el.scrollHeight - el.clientHeight - NEAR_BOTTOM_PX;
    if (el.scrollTop <= LOAD_MORE_THRESHOLD_PX && hasMoreRef.current && !loadingMoreRef.current) {
      preLoadMetricsRef.current = { height: el.scrollHeight, top: el.scrollTop };
      loadingMoreRef.current = true;
      setLoadingMore(true);
      void loadOlderServerMessages(conv.id).then((r) => {
        loadingMoreRef.current = false;
        setLoadingMore(false);
        hasMoreRef.current = r?.hasMore ?? false;
        // 无新增（去重后为空）→ 清除补偿指标，避免误吞下一次尾部滚动
        if (!r || r.loaded === 0) preLoadMetricsRef.current = null;
      });
    }
  };

  const peerName = conv?.peerNickname || peerNameParam || t('chat_unknown_user');
  const peerAvatarUrl = conv?.peerAvatarUrl ?? peerAvatarFallback;

  // 无会话（路由/messages/chat/:conversationId /messages/chat?peer 未匹配已有会话）：新会话操作占位
  const isNewChat = !conv;
  if (!conversationId && !peerParam) {
    return (
      <div style={{ padding: spacing.lg }}>
        <EmptyView icon={<MessageCircle size={64} color={colors.textTertiary} />} title={t('chat_empty_hint')} />
      </div>
    );
  }

  /** 发送消息（登录态走服务端；成功清空输入，失败提示） */
  const onSend = async () => {
    const text = input.trim();
    if (!text) return;
    setSendFailed(false);
    setBlockedHint(false);
    // 新会话：需要对方账号 id
    let targetConv = conv ?? null;
    if (!targetConv && peerParam && getAccessToken()) {
      // AG：本地无会话 → 先拉服务端会话列表兜底；仍无则首次发送即建会话
      // （POST /social/messages 为创建/获取幂等语义，对齐 Flutter startConversation）
      await loadServerConversations();
      targetConv = getMessagesSnapshot().conversations.find((c) => c.peerAccountId === peerParam) ?? null;
      if (!targetConv) {
        const started = await startServerConversation(peerParam);
        if (started === 'blocked') {
          setBlockedHint(true);
          return;
        }
        targetConv = started?.conversation ?? null;
      }
    }
    if (!targetConv) {
      setSendFailed(true);
      return;
    }
    const sent = await sendPrivateMessage(targetConv.id, text);
    if (sent === 'blocked') {
      // W-M0-2：服务端双向黑名单拦截 → 明确提示，不落本地。
      setBlockedHint(true);
      return;
    }
    if (sent) {
      setInput('');
      // 新会话首次发送后：服务端建会话，刷新会话列表获取真实 conversation_id
      if (!conversationId && peerParam) {
        void loadServerConversations();
      }
    } else {
      setSendFailed(true);
    }
  };

  /** 触发撤回菜单：仅自己发送且 2 分钟内（对齐 Flutter canRecall） */
  const onOpenRecall = (msg: PrivateMessage) => {
    if (!isMine(msg.senderId) || msg.isRecalled) return;
    const age = Date.now() - new Date(msg.createdAt).getTime();
    if (age > RECALL_WINDOW_MS) return;
    setRecallTarget(msg);
  };

  /** 执行撤回 */
  const onRecall = () => {
    if (recallTarget) recallPrivateMessage(conv?.id ?? '', recallTarget.id);
    setRecallTarget(null);
  };

  return (
    // 整页高度取壳层「可用内容高度」（视口 − 导航）：消息列表 flex:1 内部滚动 + 输入区垫底。
    // **不得**改回 height:'100%'——父级 ResponsiveLayout 高度为 auto，百分比会退化为 auto，
    // 输入区即脱离底部停在内容末尾（与 AiAssistantPage 同源缺陷，一并修复）。
    <div
      style={{
        padding: spacing.lg,
        display: 'flex',
        flexDirection: 'column',
        height: 'var(--loy-content-height, 100%)',
      }}
    >
      {/* AppBar：头像 + 昵称 + 连接状态 + 设置按钮（对齐 pet_build AppBar） */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.sm,
          paddingBottom: spacing.md,
          borderBottom: `1px solid ${colors.border}`,
        }}
      >
        <button
          aria-label={t('chat_cd_back')}
          onClick={() => navigate('/messages/conversations')}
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
          }}
        >
          ‹
        </button>
        {/* 四.9：点击头像/昵称跳对方个人主页（对齐 chat_page.dart AppBar InkWell → UserProfilePage） */}
        <button
          aria-label={peerName}
          onClick={() => {
            const peerId = conv?.peerAccountId || peerParam;
            if (peerId) navigate(`/u/${encodeURIComponent(peerId)}`);
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            border: 'none',
            background: 'transparent',
            padding: 0,
            cursor: conv?.peerAccountId || peerParam ? 'pointer' : 'default',
            flex: '0 1 auto',
            minWidth: 0,
          }}
        >
          <Avatar name={peerName} url={peerAvatarUrl} radius={16} fontSize={12} />
          <span style={{ ...typography.bodySmall, fontWeight: 600, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {peerName}
          </span>
        </button>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          {/* S7：连接状态取 OnlineChannel WS 实际状态（登录态常驻通道）；对齐 Flutter 仅连接时显示，断连由下方警示条承担 */}
          {loggedIn && wsConnected && (
            <span style={{ ...typography.caption, color: colors.success }}>
              {t('chat_connected')}
            </span>
          )}
        </div>
        <button
          aria-label={t('chat_cd_settings')}
          onClick={() => conv && navigate(`/messages/chat-settings/${conv.id}`)}
          style={{
            border: 'none',
            background: 'transparent',
            color: colors.text,
            fontSize: 20,
            cursor: 'pointer',
            width: 36,
            height: 36,
            borderRadius: '50%',
          }}
        >
          ⋯
        </button>
      </div>

      {/* WS 断连全宽警示条（会话AW，对齐 chat_page.dart _WsDisconnectedBanner：warning 10% 底 + wifi_off 图标；初始加载中不展示） */}
      {loggedIn && !wsConnected && !initialLoading && (
        <div
          data-testid="chat_ws_disconnected_banner"
          style={{
            marginTop: spacing.sm,
            padding: '6px 16px',
            background: tint(colors.warning, 10),
            borderRadius: borderRadius.md,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
          }}
        >
          <WifiOff size={14} color={colors.warning} aria-hidden />
          <span style={{ ...typography.caption, color: colors.warning }}>{t('chat_ws_disconnected')}</span>
        </div>
      )}

      {/* 非致命错误横幅（会话AW，对齐 chat_page.dart _ErrorBanner：列表上方全宽、error 8% 底、单行省略；发送失败/拉黑提示同走此形态） */}
      {(sendFailed || blockedHint) && (
        <div
          data-testid="chat_error_banner"
          style={{
            marginTop: spacing.sm,
            padding: '6px 16px',
            background: tint(colors.error, 8),
            borderRadius: borderRadius.md,
            ...typography.caption,
            color: colors.error,
            textAlign: 'center',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {blockedHint ? t('chat_send_blocked') : t('chat_send_failed')}
        </div>
      )}

      {/* 消息列表（滚动容器；S7 到顶 loadMore + 位置补偿） */}
      <div ref={scrollRef} onScroll={onListScroll} style={{ flex: 1, overflowY: 'auto', padding: '8px 4px', display: 'flex', flexDirection: 'column', gap: 4 }}>
        {loadingMore && (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '6px 0' }}>
            <span style={{ width: 20, height: 20, border: `2.5px solid ${colors.border}`, borderTopColor: colors.primary, borderRadius: '50%', display: 'inline-block', animation: 'spin 0.8s linear infinite' }} />
          </div>
        )}
        {conversationId && initialLoading && msgList.length === 0 ? (
          /* 会话AW：首页历史加载中转圈（对齐 chat_page.dart isLoading → Center(CircularProgressIndicator)，避免先闪空态） */
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span aria-label={t('loading')} style={{ width: 28, height: 28, border: `3px solid ${colors.border}`, borderTopColor: colors.primary, borderRadius: '50%', display: 'inline-block', animation: 'spin 0.8s linear infinite' }} />
          </div>
        ) : isNewChat && msgList.length === 0 ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {/* 会话AR：原误用 chat_cd_settings（「聊天设置」），换正确空态键（对齐 chat_page.dart「开始你们的对话吧」） */}
            <EmptyView icon={<Mail size={64} color={colors.textTertiary} />} title={t('chat_empty_hint')} />
          </div>
        ) : loadError && msgList.length === 0 ? (
          /* 会话AR：首页历史加载失败重试视图（对齐 chat_page.dart _ErrorView：cloud_off + 文案 + 重试按钮） */
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16 }}>
            <CloudOff size={64} color={colors.textTertiary} />
            <span style={{ ...typography.body, color: colors.textSecondary, textAlign: 'center' }}>{t('chat_load_failed')}</span>
            <button
              data-testid="chat_load_retry"
              onClick={fetchFirstPage}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 18px', borderRadius: borderRadius.md, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, cursor: 'pointer' }}
            >
              <RefreshCw size={18} />
              {t('chat_retry')}
            </button>
          </div>
        ) : msgList.length === 0 ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <EmptyView icon={<MessageCircle size={64} color={colors.textTertiary} />} title={t('chat_empty_hint')} />
          </div>
        ) : (
          msgList.map((msg) =>
            msg.isRecalled ? (
              <div key={msg.id} style={{ display: 'flex', justifyContent: 'center', padding: '6px 0' }}>
                {/* 撤回消息居中 */}
                <span style={{ padding: '4px 12px', borderRadius: borderRadius.md, background: colors.surfaceSecondary, ...typography.caption, color: colors.textTertiary }}>
                  {t('chat_recalled_text')}
                </span>
              </div>
            ) : (
              <MessageBubble
                key={msg.id}
                msg={msg}
                isFromMe={isMine(msg.senderId)}
                peerAvatarUrl={peerAvatarUrl}
                onAvatarClick={
                  conv?.peerAccountId || peerParam
                    ? () => navigate(`/u/${encodeURIComponent(conv?.peerAccountId || peerParam!)}`)
                    : undefined
                }
                onLongPress={() => onOpenRecall(msg)}
              />
            ),
          )
        )}
      </div>

      {/* 底部输入区（对齐 _buildInputArea：圆角输入框 + 发送按钮；多行自适应，Enter 发送 Shift+Enter 换行） */}
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, paddingTop: spacing.sm, borderTop: `1px solid ${colors.border}` }}>
        <textarea
          ref={inputRef}
          value={input}
          rows={1}
          onChange={(e) => {
            setInput(e.target.value);
            const el = e.target;
            el.style.height = 'auto';
            el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void onSend();
            }
          }}
          placeholder={t('chat_input_placeholder')}
          style={{
            flex: 1,
            padding: '10px 16px',
            borderRadius: borderRadius.xxl,
            border: 'none',
            background: colors.surfaceSecondary,
            color: colors.text,
            fontSize: 14,
            lineHeight: '20px',
            outline: 'none',
            resize: 'none',
            maxHeight: 120,
            overflowY: 'auto',
            fontFamily: 'inherit',
          }}
        />
        <button
          onClick={() => void onSend()}
          disabled={!input.trim()}
          style={{
            width: 40,
            height: 40,
            borderRadius: '50%',
            border: 'none',
            background: input.trim() ? colors.primary : colors.textTertiary,
            color: '#FFFFFF',
            fontSize: 16,
            cursor: input.trim() ? 'pointer' : 'not-allowed',
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Send size={16} />
        </button>
      </div>

      {/* 撤回确认菜单（对齐 Flutter showModalBottomSheet 撤回消息设置） */}
      <Modal open={!!recallTarget} onClose={() => setRecallTarget(null)} maxWidth={400} closeOnOverlay>
        <button onClick={onRecall} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: borderRadius.lg, border: 'none', background: 'transparent', fontSize: 15, cursor: 'pointer', color: colors.error }}>
          <Undo2 size={18} color={colors.error} aria-hidden /> {t('chat_recall_title')}
        </button>
      </Modal>
    </div>
  );
}

/** 单条消息气泡（对齐 _MessageBubble：自己右 / 对方左灰带头像；对方头像点击跳个人主页） */
function MessageBubble({
  msg,
  isFromMe,
  peerAvatarUrl,
  onAvatarClick,
  onLongPress,
}: {
  msg: PrivateMessage;
  isFromMe: boolean;
  peerAvatarUrl?: string | null;
  onAvatarClick?: () => void;
  onLongPress?: () => void;
}) {
  return (
    <div style={{ display: 'flex', justifyContent: isFromMe ? 'flex-end' : 'flex-start', alignItems: 'flex-start', gap: 8, padding: '4px 0' }}>
      {!isFromMe && <Avatar name="" url={peerAvatarUrl} radius={16} fontSize={12} onClick={onAvatarClick} />}
      <div
        role="button"
        tabIndex={0}
        onClick={onLongPress}
        onContextMenu={(e) => {
          e.preventDefault();
          onLongPress?.();
        }}
        style={{
          maxWidth: '70%',
          padding: '10px 14px',
          background: isFromMe ? colors.primary : colors.surfaceSecondary,
          borderRadius: isFromMe ? '16px 16px 4px 16px' : '16px 16px 16px 4px',
          cursor: onLongPress ? 'pointer' : 'default',
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
        }}
      >
        <span style={{ ...typography.bodySmall, color: isFromMe ? '#FFFFFF' : colors.text, lineHeight: 1.4, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}> 
          {msg.content}
        </span>
        {/* 时间戳与内容同起点左对齐（会话AW，对齐 chat_page.dart Column crossAxisAlignment.start） */}
        <span style={{ fontSize: 10, color: isFromMe ? 'rgba(255,255,255,0.7)' : colors.textTertiary, alignSelf: 'flex-start' }}>
          {formatMessageTime(msg.createdAt)}
        </span>
      </div>
      {isFromMe && <div style={{ width: 32, flexShrink: 0 }} />}
    </div>
  );
}
