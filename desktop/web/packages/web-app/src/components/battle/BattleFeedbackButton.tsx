/**
 * 对战反馈入口（ADR-337）——一个按钮 + 一个弹窗，载荷自动带齐。
 *
 * ## 为什么要封装成组件
 *
 * 反馈载荷的组成方式是**契约**（构建身份 + 引擎指纹 + 回合事件 + 最终快照 + 2MB 截断口径）。
 * 如果每个对战页各拼一次，很快就会出现「在线局带回合事件、本地局只带快照」这种口径分叉，
 * 报障时又得问用户「你在哪个页面提交的」。所以载荷构造单点在这里，页面只传事实。
 *
 * ## 用法
 *
 * ```tsx
 * <BattleFeedbackButton
 *   surface="online-battle"
 *   turns={turns}                 // [{turn, events}]
 *   finalState={battleState}
 *   roomId={roomId}
 *   battleKind="ranked"
 * />
 * ```
 */
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MessageSquare } from 'lucide-react';
import { colors, borderRadius, spacing, typography } from '@loyshowdown/shared-ui';
import { BugReportDialog } from '../selfCombat/BugReportDialog';
import { buildBattleFeedbackPayload } from '../../data/battleFeedbackPayload';

export interface BattleFeedbackButtonProps {
  /** 页面标识（写进载荷，便于分流排查）。 */
  surface: string;
  /** 逐回合事件（与战报同一份数据源）。 */
  turns: Array<{ turn: number; events: unknown[] }>;
  /** 双方最终/当前状态（原样序列化进载荷）。 */
  finalState?: unknown;
  roomId?: string | null;
  matchId?: number | null;
  battleKind?: string | null;
  /** 按钮样式：默认跟随对战工具行的小按钮。 */
  compact?: boolean;
}

export function BattleFeedbackButton({
  surface,
  turns,
  finalState,
  roomId,
  matchId,
  battleKind,
  compact = true,
}: BattleFeedbackButtonProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  // 载荷在打开弹窗时构建（含截断），避免在对局推进中反复序列化大对象。
  const payload = useMemo(
    () => (open ? buildBattleFeedbackPayload({ surface, turns, finalState, roomId, matchId, battleKind }) : null),
    [open, surface, turns, finalState, roomId, matchId, battleKind],
  );

  return (
    <>
      <button
        type="button"
        data-testid="battle_feedback_open"
        onClick={() => setOpen(true)}
        style={
          compact
            ? {
                padding: '2px 8px',
                fontSize: typography.caption.fontSize,
                borderRadius: borderRadius.sm,
                border: `1px solid ${colors.border}`,
                background: 'transparent',
                color: colors.textSecondary,
                cursor: 'pointer',
              }
            : {
                height: 36,
                padding: `0 ${spacing.s14}px`,
                borderRadius: borderRadius.round,
                border: 'none',
                background: 'transparent',
                color: colors.textSecondary,
                display: 'inline-flex',
                alignItems: 'center',
                gap: spacing.s6,
                ...typography.bodySecondary,
                fontWeight: 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }
        }
      >
        {!compact && <MessageSquare size={15} aria-hidden="true" />}
        {t('battle_feedback_entry')}
      </button>
      {open && (
        <BugReportDialog
          snapshotText={t('battle_feedback_no_payload')}
          payload={payload}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** 供页面直接展示「这一局会被带走什么」（可选，便于用户知道提交的内容）。 */
export function BattleFeedbackHint() {
  const { t } = useTranslation();
  return (
    <span style={{ fontSize: 10, color: colors.textTertiary, marginLeft: spacing.xs }}>
      {t('battle_feedback_hint')}
    </span>
  );
}
