/**
 * 对局回放控制条（ADR-496：回放页统一控件）
 *
 * 上一步 / 播放·暂停 / 下一步 + 回合进度条 + 倍速；与回放卡同一视觉语言。
 * 纯展示 + 回调，状态由上层持有（BattleReplayPanel / TruthReplayPanel 复用）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L2-018（令牌化）
 */
import { Pause, Play, ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  colors,
  spacing,
  typography,
  borderRadius,
  dimensions,
  shadows,
} from '@loyshowdown/shared-ui';

export interface ReplayControlsProps {
  currentStep: number;
  totalSteps: number;
  canBackward: boolean;
  canForward: boolean;
  isAutoReplaying: boolean;
  speed: number;
  onStepBackward: () => void;
  onStepForward: () => void;
  onToggleAuto: () => void;
  onJumpToStep: (step: number) => void;
  onSetSpeed: (speed: number) => void;
  /** 可选倍速档；缺省 0.5 / 1 / 2。 */
  speeds?: readonly number[];
}

const DEFAULT_SPEEDS = [0.5, 1, 2] as const;

export function ReplayControls(p: ReplayControlsProps): React.ReactElement {
  const { t } = useTranslation();
  const speeds = p.speeds ?? DEFAULT_SPEEDS;
  return (
    <div
      data-testid="replay_bar"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.md,
        flexWrap: 'wrap',
        marginTop: spacing.md,
        padding: `${spacing.sm}px ${spacing.md}px`,
        borderRadius: borderRadius.r14,
        background: colors.backgroundSecondary,
      }}
    >
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: spacing.s6 }}>
        <button
          type="button"
          data-testid="replay_prev"
          aria-label={t('self_battle_replay_prev')}
          disabled={!p.canBackward}
          onClick={p.canBackward ? p.onStepBackward : undefined}
          style={{
            width: 34,
            height: 34,
            borderRadius: borderRadius.full,
            border: 'none',
            background: colors.surface,
            color: p.canBackward ? colors.textSecondary : colors.textTertiary,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            opacity: p.canBackward ? 1 : 0.35,
            cursor: p.canBackward ? 'pointer' : 'default',
          }}
        >
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="replay_toggle_play"
          aria-label={p.isAutoReplaying ? t('self_battle_replay_pause') : t('self_battle_replay_play')}
          disabled={!p.isAutoReplaying && !p.canForward}
          onClick={p.onToggleAuto}
          style={{
            width: dimensions.minTouchTarget,
            height: dimensions.minTouchTarget,
            borderRadius: borderRadius.full,
            border: 'none',
            background: colors.primary,
            color: colors.onPrimary,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: shadows.sm,
            opacity: !p.isAutoReplaying && !p.canForward ? 0.4 : 1,
            cursor: !p.isAutoReplaying && !p.canForward ? 'default' : 'pointer',
          }}
        >
          {p.isAutoReplaying ? <Pause size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
        </button>
        <button
          type="button"
          data-testid="replay_next"
          aria-label={t('self_battle_replay_next')}
          disabled={!p.canForward}
          onClick={p.canForward ? p.onStepForward : undefined}
          style={{
            width: 34,
            height: 34,
            borderRadius: borderRadius.full,
            border: 'none',
            background: colors.surface,
            color: p.canForward ? colors.textSecondary : colors.textTertiary,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            opacity: p.canForward ? 1 : 0.35,
            cursor: p.canForward ? 'pointer' : 'default',
          }}
        >
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </div>

      <input
        data-testid="replay_slider"
        type="range"
        min={0}
        max={p.totalSteps > 0 ? p.totalSteps : 1}
        value={p.currentStep}
        onChange={(e) => p.onJumpToStep(Number(e.target.value))}
        disabled={p.totalSteps <= 0}
        aria-label={t('replay_slider_label')}
        style={{ flex: '1 1 140px', minWidth: 100, accentColor: colors.primary }}
      />
      <span
        style={{
          ...typography.caption,
          color: colors.textSecondary,
          fontVariantNumeric: 'tabular-nums',
          minWidth: 34,
          textAlign: 'center',
          whiteSpace: 'nowrap',
        }}
      >
        {p.currentStep + 1} / {p.totalSteps + 1}
      </span>

      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2, marginLeft: 'auto' }}>
        {speeds.map((s) => {
          const active = Math.abs(s - p.speed) < 0.01;
          return (
            <button
              key={s}
              type="button"
              data-testid={`replay_speed_${s}`}
              onClick={() => p.onSetSpeed(s)}
              style={{
                border: 'none',
                background: active ? colors.surface : 'transparent',
                color: active ? colors.primary : colors.textSecondary,
                padding: `5px ${spacing.sm}px`,
                borderRadius: borderRadius.md,
                fontSize: typography.caption.fontSize,
                fontWeight: active ? 600 : 400,
                fontVariantNumeric: 'tabular-nums',
                cursor: 'pointer',
              }}
            >
              {s}x
            </button>
          );
        })}
      </div>
    </div>
  );
}
