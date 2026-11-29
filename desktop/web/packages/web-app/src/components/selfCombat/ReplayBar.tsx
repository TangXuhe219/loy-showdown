/**
 * 左右互搏 · 回放控制条（对齐 Flutter ReplayControlBar · 网页版）
 *
 * 上一步 / 完整回放（播放·暂停）/ 下一步 + 速度 0.5x/1x/2x + 进度条（step/total）。
 * 纯展示 + 回调，状态由页面编排（快照历史索引驱动）。
 * 符合 L1-003（UI 仅渲染）、L2-005（const 优先）
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';

export interface ReplayBarProps {
  currentStep: number;
  totalSteps: number;
  canBackward: boolean;
  canForward: boolean;
  isAutoReplaying: boolean;
  speed: number; // 0.5 / 1 / 2
  onStepBackward: () => void;
  onStepForward: () => void;
  onToggleAuto: () => void;
  onJumpToStep: (step: number) => void;
  onSetSpeed: (speed: number) => void;
}

const SPEEDS = [0.5, 1.0, 2.0];

export function ReplayBar(p: ReplayBarProps) {
  const { t } = useTranslation();
  return (
    <div data-testid="replay_bar" style={{ background: colors.surfaceSecondary, borderRadius: borderRadius.r10, padding: '8px 12px', marginBottom: spacing.md }}>
      {/* 控制按钮区 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <ReplayBtn label={t('self_battle_replay_prev')} enabled={p.canBackward} onClick={p.onStepBackward} />
        <ReplayBtn label={p.isAutoReplaying ? t('self_battle_replay_pause') : t('self_battle_replay_play')} enabled={p.isAutoReplaying || p.canForward} primary onClick={p.onToggleAuto} />
        <ReplayBtn label={t('self_battle_replay_next')} enabled={p.canForward} onClick={p.onStepForward} />
        <span style={{ flex: 1 }} />
        {SPEEDS.map((s) => (
          <button
            key={s}
            data-testid={`replay_speed_${s}`}
            onClick={() => p.onSetSpeed(s)}
            style={{
              padding: '6px 12px',
              borderRadius: borderRadius.r6,
              border: 'none',
              background: Math.abs(s - p.speed) < 0.01 ? colors.primary : 'transparent',
              color: Math.abs(s - p.speed) < 0.01 ? '#fff' : colors.textSecondary,
              fontSize: 11,
              fontWeight: Math.abs(s - p.speed) < 0.01 ? 600 : 400,
              cursor: 'pointer',
            }}
          >
            {s}x
          </button>
        ))}
      </div>
      {/* 进度条行 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
        <input
          data-testid="replay_slider"
          type="range"
          min={0}
          max={p.totalSteps > 0 ? p.totalSteps : 1}
          value={p.currentStep}
          onChange={(e) => p.onJumpToStep(Number(e.target.value))}
          disabled={p.totalSteps <= 0}
          style={{ flex: 1, accentColor: colors.primary }}
        />
        <span style={{ width: 56, textAlign: 'end', fontSize: 11, color: colors.textSecondary, fontWeight: 500 }}>
          {p.currentStep}/{p.totalSteps}
        </span>
      </div>
    </div>
  );
}

function ReplayBtn({ label, enabled, primary, onClick }: { label: string; enabled: boolean; primary?: boolean; onClick: () => void }) {
  return (
    <button
      onClick={enabled ? onClick : undefined}
      disabled={!enabled}
      style={{
        padding: '6px 10px',
        borderRadius: borderRadius.md,
        border: primary && enabled ? `1px solid ${colors.primary}66` : 'none',
        background: primary && enabled ? `${colors.primary}1a` : 'transparent',
        color: !enabled ? colors.textTertiary : primary ? colors.primary : colors.text,
        fontSize: 12,
        fontWeight: 500,
        cursor: enabled ? 'pointer' : 'not-allowed',
      }}
    >
      {label}
    </button>
  );
}

/** 回放模式横幅 */
export function ReplayBanner({ onExit }: { onExit: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="replay_banner"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '8px 12px',
        borderRadius: borderRadius.md,
        background: `${colors.primary}14`,
        border: `1px solid ${colors.primary}4d`,
        marginBottom: spacing.md,
      }}
    >
      <span style={{ fontSize: 16, color: colors.primary }}>🕐</span>
      <span style={{ flex: 1, fontSize: 12, color: `${colors.primary}e6` }}>{t('self_battle_replay_banner_text')}</span>
      <button
        data-testid="exit_replay"
        onClick={onExit}
        style={{ padding: '4px 10px', borderRadius: borderRadius.r6, border: `1px solid ${colors.primary}66`, background: `${colors.primary}1a`, color: colors.primary, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
      >
        {t('self_battle_replay_exit')}
      </button>
    </div>
  );
}
