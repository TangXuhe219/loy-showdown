/**
 * AI 助手 · 消息列表（E-03 / E-09 / E-10 / E-11 / E-12 / E-29 / E-30 / E-31）
 *
 * 覆盖功能行：
 * - **E-03 流式渲染**：助手气泡消费 SSE `delta` 累积结果，经 [AiMarkdown] 增量渲染
 * - **E-09 口径 / 时间窗标注**：有已完成回答时，列表尾部展示强制口径说明
 *   （§七 口径标注强制项：D-05 统计表口径不含无快照对局 / D-06 时间窗为整天口径）
 * - **E-10 越界拒绝**：服务端 `out_of_scope` **无专用 SSE 事件**——拒绝文案由
 *   `system_prompt`（`ai_assistant.rs` L429~430）经 `delta` 作**普通正文**下发，
 *   故本组件**不设特殊分支**，按普通助手气泡渲染
 * - **E-11 错误态**：助手消息 `status === 'error'` 时内联展示错误文案（按 store 错误码映射）
 * - **E-12 加载态**：`streaming` 且尚无正文时展示骨架屏（对齐共用组件 Skeleton）
 * - **E-29 思考过程折叠块**：消费 `message.thinking`（与正文严格分流，AD-4 不变量），
 *   **默认折叠**且 `thinking` 为空时**不渲染空块**
 * - **E-30 Markdown 渲染**：助手正文交 [AiMarkdown]（react-markdown + 消毒 + 高亮）
 * - **E-31 消息级操作**：气泡下方「复制 / 重试 / 删除」——
 *   复制走三层降级 [copyToClipboard]（永不抛错）；重试仅对**末条失败回答**开放
 *   （与 store `retryMessage` 守卫一致）；删除**只能凭服务端 id**（`serverId`），
 *   本地临时 id（流中 / 空回答未落库）不显示删除入口，且须二次确认后**软删**。
 *
 * ✅ 符合 L1-005（只渲染，不取数、不计算）、L1-007/008（样式取 tokens）
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Copy, GitCompare, RefreshCw, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import {
  Button,
  ConfirmModal,
  Skeleton,
  borderRadius,
  colors,
  spacing,
  tint,
  typography,
  useToast,
} from '@loyshowdown/shared-ui';
import type { AiAssistantErrorCode, AiChatMessage } from '../../stores/aiAssistantStore';
import type { AiStructuredAnswer } from '../../api/aiAssistant';
import { useAiAssistantStore } from '../../stores/aiAssistantStore';
import { copyToClipboard } from '../../utils/clipboard';
import AiMarkdown from './AiMarkdown';
import { aiErrorTextKey } from './aiErrorText';
import { stripProposalBlocks } from '../../utils/proposalFence';

const BUBBLE_MAX_WIDTH = '82%';

/** 气泡基座（无 maxWidth：宽度由外层行容器 / 流中骨架各自约束） */
const assistantBubbleBase = {
  padding: `${spacing.sm}px ${spacing.md}px`,
  borderRadius: '16px 16px 16px 4px',
  background: colors.surfaceSecondary,
  color: colors.text,
  ...typography.bodySmall,
  lineHeight: 1.4,
  wordBreak: 'break-word',
} as const;

const assistantRowStyle = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  maxWidth: BUBBLE_MAX_WIDTH,
} as const;

/** 操作钮统一样式（次弱色，视觉上退到气泡之后） */
const actionButtonStyle = {
  color: colors.textTertiary,
  padding: '2px 6px',
  gap: 4,
} as const;

/** E-29 思考过程折叠块（默认折叠；空文本由调用方拦截，不渲染空块） */
function ThinkingBlock({ text }: { text: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <div
      data-testid="ai_message_thinking"
      style={{
        marginBottom: spacing.sm,
        paddingLeft: spacing.sm,
        borderLeft: `2px solid ${colors.border}`,
      }}
    >
      <button
        type="button"
        data-testid="ai_thinking_toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          padding: 0,
          border: 'none',
          background: 'transparent',
          cursor: 'pointer',
          color: colors.textTertiary,
          ...typography.caption,
        }}
      >
        <ChevronDown
          size={14}
          style={{
            transform: open ? 'rotate(0deg)' : 'rotate(-90deg)',
            transition: 'transform 0.15s ease',
          }}
        />
        {t('ai_thinking_process')}
      </button>
      {open ? (
        <div
          data-testid="ai_thinking_content"
          style={{
            marginTop: 4,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            color: colors.textTertiary,
            ...typography.caption,
          }}
        >
          {text}
        </div>
      ) : null}
    </div>
  );
}

/** E-31 消息级操作（复制 / 重试 / 删除 + 删除二次确认；ADR-128 增 👍👎 + 重做/两解法） */
function MessageActions({
  message,
  isLast,
  align,
}: {
  message: AiChatMessage;
  isLast: boolean;
  align: 'start' | 'end';
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const deleteMessage = useAiAssistantStore((s) => s.deleteMessage);
  const retryMessage = useAiAssistantStore((s) => s.retryMessage);
  const sendFeedback = useAiAssistantStore((s) => s.sendFeedback);
  const regenerate = useAiAssistantStore((s) => s.regenerate);
  const compareVariants = useAiAssistantStore((s) => s.compareVariants);
  const streaming = useAiAssistantStore((s) => s.streaming);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [feedbackBusy, setFeedbackBusy] = useState(false);

  const canCopy = message.content.length > 0;
  // 重试仅对**末条失败回答**开放；其余情况重试会丢弃后续消息或在历史中多留一轮问答
  const canRetry = message.role === 'assistant' && message.status === 'error' && isLast;
  // 删除凭据是服务端 id；本地临时 id（流中 / 空回答未落库）没有可删对象
  const canDelete = Boolean(message.serverId);
  // ADR-128 反馈：完成态且有服务端消息 id（一人一票——投过仍显示但禁用置态）
  const canFeedback =
    message.role === 'assistant' && message.status === 'done' && message.messageId != null;
  // ADR-128 重做：仅末条已完成回答（历史消息重做会打乱消息顺序；流中不可）
  const canRegenerate =
    message.role === 'assistant' &&
    message.status === 'done' &&
    message.content.length > 0 &&
    isLast &&
    !streaming;

  if (!canCopy && !canRetry && !canDelete && !canFeedback && !canRegenerate) return null;

  const handleCopy = () => {
    void copyToClipboard(message.content).then((ok) => {
      toast(ok ? t('ai_action_copy_success') : t('ai_action_copy_failed'), ok ? 'success' : 'error');
    });
  };

  const handleRetry = () => {
    // store 内部已消解全部错误（终态落在消息 `status` 上），此处无需再兜错
    void retryMessage(message.id);
  };

  const handleFeedback = (verdict: 'like' | 'dislike') => {
    if (feedbackBusy) return;
    setFeedbackBusy(true);
    void sendFeedback(message.id, verdict)
      .catch(() => toast(t('ai_feedback_failed'), 'error'))
      .finally(() => setFeedbackBusy(false));
  };

  const handleRegenerate = () => {
    void regenerate(message.id, 1);
  };

  const handleCompare = () => {
    // 串行两轮（重新回答 + 另一种解法）：两个回答都保留，各自可反馈择优
    void compareVariants(message.id);
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await deleteMessage(message.id);
    } catch {
      toast(t('ai_action_delete_failed'), 'error');
    } finally {
      setDeleting(false);
      setConfirming(false);
    }
  };

  return (
    <div
      data-testid="ai_message_actions"
      style={{
        display: 'flex',
        gap: spacing.xs,
        marginTop: 4,
        justifyContent: align === 'end' ? 'flex-end' : 'flex-start',
        flexWrap: 'wrap',
      }}
    >
      {canFeedback ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            data-testid="ai_feedback_like"
            disabled={feedbackBusy || message.feedback != null}
            style={
              message.feedback === 'like'
                ? { ...actionButtonStyle, color: colors.primary }
                : actionButtonStyle
            }
            icon={<ThumbsUp size={13} />}
            onClick={() => handleFeedback('like')}
          >
            {t('ai_feedback_like')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            data-testid="ai_feedback_dislike"
            disabled={feedbackBusy || message.feedback != null}
            style={
              message.feedback === 'dislike'
                ? { ...actionButtonStyle, color: colors.error }
                : actionButtonStyle
            }
            icon={<ThumbsDown size={13} />}
            onClick={() => handleFeedback('dislike')}
          >
            {t('ai_feedback_dislike')}
          </Button>
        </>
      ) : null}
      {canRegenerate ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            data-testid="ai_action_regenerate"
            style={actionButtonStyle}
            icon={<RefreshCw size={13} />}
            onClick={handleRegenerate}
          >
            {t('ai_action_regenerate')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            data-testid="ai_action_compare"
            style={actionButtonStyle}
            icon={<GitCompare size={13} />}
            onClick={handleCompare}
          >
            {t('ai_action_compare')}
          </Button>
        </>
      ) : null}
      {canCopy ? (
        <Button
          variant="ghost"
          size="sm"
          data-testid="ai_message_copy"
          style={actionButtonStyle}
          icon={<Copy size={13} />}
          onClick={handleCopy}
        >
          {t('ai_action_copy')}
        </Button>
      ) : null}
      {canRetry ? (
        <Button
          variant="ghost"
          size="sm"
          data-testid="ai_message_retry"
          style={actionButtonStyle}
          icon={<RefreshCw size={13} />}
          onClick={handleRetry}
        >
          {t('ai_action_retry')}
        </Button>
      ) : null}
      {canDelete ? (
        <Button
          variant="ghost"
          size="sm"
          data-testid="ai_message_delete"
          style={actionButtonStyle}
          icon={<Trash2 size={13} />}
          onClick={() => setConfirming(true)}
        >
          {t('ai_action_delete')}
        </Button>
      ) : null}
      <ConfirmModal
        open={confirming}
        title={t('ai_delete_message_title')}
        message={t('ai_delete_message_desc')}
        confirmText={t('ai_action_delete')}
        loading={deleting}
        onConfirm={() => void handleDelete()}
        onClose={() => setConfirming(false)}
      />
    </div>
  );
}

/** 结构化回答（ADR-421 P2 契约 v1）：结论 + 置信标签 + 可折叠推理过程。 */
function StructuredAnswerView({ structured }: { structured: AiStructuredAnswer }) {
  const { t } = useTranslation();
  const confidenceKey =
    structured.confidence === 'high'
      ? 'ai_confidence_high'
      : structured.confidence === 'medium'
        ? 'ai_confidence_medium'
        : structured.confidence === 'low'
          ? 'ai_confidence_low'
          : null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
      <AiMarkdown content={structured.conclusion} />
      {confidenceKey ? (
        <div
          data-testid="ai_structured_confidence"
          style={{ ...typography.caption, color: colors.textSecondary }}
        >
          {t('ai_confidence_label', { level: t(confidenceKey) })}
        </div>
      ) : null}
      {structured.reasoning ? (
        <details data-testid="ai_structured_reasoning">
          <summary
            style={{
              cursor: 'pointer',
              ...typography.caption,
              color: colors.textTertiary,
            }}
          >
            {t('ai_structured_reasoning')}
          </summary>
          <div style={{ marginTop: spacing.sm }}>
            <AiMarkdown content={structured.reasoning} />
          </div>
        </details>
      ) : null}
      {structured.citations &&
      (structured.citations.cited.length > 0 ||
        structured.citations.missing.length > 0 ||
        structured.citations.uncited_numeric > 0) ? (
        <div
          data-testid="ai_structured_citations"
          style={{ display: 'flex', flexDirection: 'column', gap: 2 }}
        >
          {structured.citations.cited.length > 0 ? (
            <span style={{ ...typography.caption, color: colors.textTertiary }}>
              {t('ai_citations_label', { keys: structured.citations.cited.join('、') })}
            </span>
          ) : null}
          {structured.citations.missing.length > 0 ? (
            <span style={{ ...typography.caption, color: colors.textSecondary }}>
              {t('ai_citations_missing')}
            </span>
          ) : null}
          {structured.citations.uncited_numeric > 0 ? (
            <span style={{ ...typography.caption, color: colors.textSecondary }}>
              {t('ai_uncited_warning')}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** 助手消息（含流中骨架 / 错误态 / 思考折叠块 / Markdown 正文 / 用量行 / 操作区） */
function AssistantRow({
  message,
  errorCode,
  isLast,
}: {
  message: AiChatMessage;
  errorCode?: AiAssistantErrorCode;
  isLast: boolean;
}) {
  const { t } = useTranslation();
  const thinking = message.thinking ?? '';

  // E-12 加载态：已建流但尚无任何正文增量（思考可能已先行到达，故一并展示）
  if (message.status === 'streaming' && !message.content) {
    return (
      <div
        data-testid="ai_message_assistant_loading"
        style={{
          ...assistantBubbleBase,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          width: '70%',
        }}
      >
        {thinking ? <ThinkingBlock text={thinking} /> : null}
        <Skeleton width="80%" height={12} />
        <Skeleton width="58%" height={12} />
        <Skeleton width="36%" height={12} />
      </div>
    );
  }

  // E-11 错误态：store 已清空本条内容与思考（服务端 error 为终态，其后无 done）
  if (message.status === 'error') {
    return (
      <div style={assistantRowStyle}>
        <div
          data-testid="ai_message_assistant_error"
          style={{ ...assistantBubbleBase, background: tint(colors.error, 12) }}
        >
          {/* 消息级 errorCode 优先（自包含；store 级 error 会随 clearError / 更新失败被清，
              曾致历史失败消息退化为 unknown 文案——2026-09-30 失败态修复） */}
          {t(aiErrorTextKey(message.errorCode ?? errorCode ?? 'unknown'))}
        </div>
        <MessageActions message={message} isLast={isLast} align="start" />
      </div>
    );
  }

  return (
    <div style={assistantRowStyle}>
      <div data-testid="ai_message_assistant" style={assistantBubbleBase}>
        {thinking ? <ThinkingBlock text={thinking} /> : null}
        {/* 历史回看同剥离 proposal 围栏（2026-10-06 审计 C-P3-6）：配队会话落库正文
            含围栏原文，主页此前显示裸 JSON；提案卡不在主页渲染（配队页专享交互） */}
        {message.structured ? (
          <StructuredAnswerView structured={message.structured} />
        ) : (
          <AiMarkdown content={stripProposalBlocks(message.content)} />
        )}
        {message.status === 'streaming' ? <span style={{ opacity: 0.45 }}>▍</span> : null}
      </div>
      {message.usage ? (
        <span style={{ ...typography.caption, color: colors.textTertiary, marginTop: 4 }}>
          {t('ai_usage', {
            input: message.usage.input_tokens,
            output: message.usage.output_tokens,
          })}
        </span>
      ) : null}
      <MessageActions message={message} isLast={isLast} align="start" />
    </div>
  );
}

/** 单条消息（用户 / 助手分流） */
function MessageRow({
  message,
  errorCode,
  isLast,
}: {
  message: AiChatMessage;
  errorCode?: AiAssistantErrorCode;
  isLast: boolean;
}) {
  if (message.role === 'assistant') {
    return <AssistantRow message={message} errorCode={errorCode} isLast={isLast} />;
  }
  // 用户提问按原文展示（不解析 Markdown：用户输入的 `*` / `#` 不应被改写成格式）
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
      <div
        data-testid="ai_message_user"
        style={{
          maxWidth: BUBBLE_MAX_WIDTH,
          padding: `${spacing.sm}px ${spacing.md}px`,
          borderRadius: '16px 16px 4px 16px',
          background: colors.primary,
          color: '#FFFFFF',
          ...typography.bodySmall,
          lineHeight: 1.4,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
        }}
      >
        {message.content}
      </div>
      <MessageActions message={message} isLast={isLast} align="end" />
    </div>
  );
}

/** E-09：口径 / 时间窗强制标注（§七；D-05 / D-06 为口径级近似，必须对用户显式披露） */
function CaveatNote() {
  const { t } = useTranslation();
  return (
    <div
      data-testid="ai_caveat_note"
      style={{
        marginTop: spacing.sm,
        padding: `${spacing.sm}px ${spacing.md}px`,
        borderRadius: borderRadius.md,
        background: tint(colors.warning, 10),
        color: colors.textSecondary,
        ...typography.caption,
      }}
    >
      <div>· {t('ai_caveat_window')}</div>
      <div>· {t('ai_caveat_stats')}</div>
    </div>
  );
}

export default function AiMessageList() {
  const messages = useAiAssistantStore((s) => s.messages);
  const error = useAiAssistantStore((s) => s.error);

  // 至少一条助手回答完成 → 展示口径标注（E-09）
  const hasAnswer = messages.some((m) => m.role === 'assistant' && m.status === 'done');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
      {messages.map((m, i) => (
        <MessageRow
          key={m.id}
          message={m}
          errorCode={error?.code}
          isLast={i === messages.length - 1}
        />
      ))}
      {hasAnswer ? <CaveatNote /> : null}
    </div>
  );
}
