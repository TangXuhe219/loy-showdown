/**
 * 匹配中视图（人人匹配 UI 集 · 三模式共用；ADR-053 AD-2 / AD-3）
 *
 * 参考端形态：`battle_feature` `matchmaking_page.dart`（单页双模式）与
 * `ai_battle_matchmaking_page.dart`（同形 AI 变体）——本组件即「一套 UI + 模式参数」的落地。
 *
 * 结构（自上而下）：雷达动画 → 状态文字 → 已等待 → 广播提示行（在线）→ 玩家行 →
 * 取消匹配 → 单条提示条。
 * **模式差异只走 `mode` 参数**（主题色 / 中心图标 / 状态文案 / 提示条文案），
 * 不分叉布局、不复制实现；页级标题与选队阶段均**不在本组件内**（ADR-053 AD-3 禁止项）。
 *
 * ✅ 符合 L1-016（收敛不变量）、L1-003（UI 仅渲染）、L2-011（不复制实现）、
 *    L2-018（令牌消费）、ADR-053
 */
import { useTranslation } from 'react-i18next';
import { Bot, Info, Search, X } from 'lucide-react';
import { colors, spacing, tint, typography, borderRadius } from '@loyshowdown/shared-ui';
import MatchSearchAnimation from './MatchSearchAnimation';

/** 匹配模式（决定主题色 / 图标 / 文案；不决定布局） */
export type MatchmakingMode = 'ai' | 'online';

/** 模式参数表（新增模式 = 新增一行，不改布局） */
const MODE_THEME = {
  ai: { color: colors.accent, icon: <Bot size={40} />, lead: <Bot size={16} />, statusKey: 'matchmaking_status', hintKey: 'matchmaking_hint' },
  online: { color: colors.primary, icon: <Search size={40} />, lead: <Info size={16} />, statusKey: 'matchmaking_status_online', hintKey: 'matchmaking_hint_online' },
} as const;

export interface BattleMatchmakingProps {
  /** 匹配模式（ai = AI 对战；online = 在线匹配 / 自建房间前置） */
  mode: MatchmakingMode;
  /** 已等待秒数（页面每秒递增） */
  elapsed: number;
  /** 取消匹配（返回键等价） */
  onCancel: () => void;
  /** 玩家昵称（真实注册昵称；空则不渲染玩家行） */
  playerName?: string;
  /** 广播提示行（在线模式：允许 AI 回退且已等待 ≥3s） */
  showBroadcastHint?: boolean;
}

/** 匹配中视图（三模式共用） */
export default function BattleMatchmaking({ mode, elapsed, onCancel, playerName, showBroadcastHint }: BattleMatchmakingProps) {
  const { t } = useTranslation();
  const theme = MODE_THEME[mode];
  const color = theme.color;

  return (
    <>
      {/* 匹配动画区（雷达扫描 + 脉冲圆环 + 中心图标；颜色/图标随模式） */}
      <div
        data-testid="match_animation"
        style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: `${spacing.xxl} 0 0 0` }}
      >
        <MatchSearchAnimation color={color} icon={theme.icon} />
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        {/* 状态文案（随模式主题色） */}
        <div data-testid="match_status" style={{ ...typography.h3, color, marginTop: spacing.lg }}>
          {t(theme.statusKey)}
        </div>
        <div data-testid="match_elapsed" style={{ ...typography.bodySmall, color: colors.textSecondary, marginTop: spacing.xs }}>
          {t('matchmaking_elapsed', { seconds: elapsed })}
        </div>

        {/* 广播提示（仅在线模式且已向在线玩家广播时） */}
        {showBroadcastHint && (
          <div data-testid="match_invite_sent" style={{ marginTop: spacing.sm, fontSize: 12, color: colors.primary }}>
            {t('online_battle_matchmaking_invite_sent')}
          </div>
        )}

        {/* 玩家行（真实注册昵称） */}
        {playerName && (
          <div data-testid="match_player_row" style={{ marginTop: spacing.sm, fontSize: 14, fontWeight: 700, color: colors.primary }}>
            {t('online_match_player_label', { name: playerName })}
          </div>
        )}

        {/* 取消匹配 */}
        <button
          data-testid="match_cancel"
          onClick={onCancel}
          style={{
            marginTop: spacing.lg,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '10px 28px',
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.borderStrong}`,
            background: colors.surface,
            color: colors.text,
            cursor: 'pointer',
            fontSize: 14,
          }}
        >
          <X size={16} />
          {t('matchmaking_cancel')}
        </button>
      </div>

      {/* 提示条（单条内联圆角条，非卡片；底色随模式主题色） */}
      <div
        data-testid="match_hint"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.sm,
          maxWidth: 480,
          margin: `${spacing.sm} auto 0`,
          padding: 12,
          borderRadius: borderRadius.md,
          background: tint(color, 10),
          border: `1px solid ${tint(color, 30)}`,
          fontSize: 12,
          color,
          lineHeight: 1.6,
        }}
      >
        <span style={{ display: 'flex', flexShrink: 0 }}>{theme.lead}</span>
        <span>{t(theme.hintKey)}</span>
      </div>
    </>
  );
}
