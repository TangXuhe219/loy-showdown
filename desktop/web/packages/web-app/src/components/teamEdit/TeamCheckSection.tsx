/**
 * 配队编辑页「队伍检查」区（ADR-380）。
 *
 * 5 张摘要卡 + 悬停/点击详情：只有本区使用 peek/pin 浮层；技能详情仍走现有
 * 顶部 `SkillDetailPopup`，共鸣魔法行点击走现有 `ResonanceMagicPicker` 语义。
 *
 * 数据由页面侧 debounce 调用 `lineup_analyze` 得到（见 `useTeamLineupAnalysis`），
 * 本组件只渲染 view model（`buildTeamCheckCards`）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-006（数据驱动）、L1-007/008（令牌）
 */
import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { borderRadius, colors, peekPanel, shadows, spacing, tint, typography, useMediaQuery, useResponsive } from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';
import type { TypeChart } from '../../data/typeChartCatalog';
import type { SkillEntry } from '../../data/skillCatalog';
import type { Team } from '../../data/teamStore';
import type { LineupAnalysis } from '../../wasm/lineupAnalysis';
import type { TeamPositionSummary } from '../../core/petPosition';
import type { AnalysisMember } from './TeamAnalysisCard';
import type { TeamCheckCardVM, TeamCheckKey } from '../../core/teamCheckViewModel';
import { PeekPanel } from './PeekPanel';
import { TeamCheckDetail } from './TeamCheckDetails';

export interface TeamCheckSectionHandle {
  /** 供父级在选中精灵时收起检查浮层（互斥） */
  close: () => void;
}

export interface TeamCheckSectionProps {
  cards: TeamCheckCardVM[];
  analysis: LineupAnalysis | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  errorText?: string | null;
  team: Team;
  skillMap: Map<number, SkillEntry>;
  members: AnalysisMember[];
  positions?: TeamPositionSummary;
  chart: TypeChart;
  onOpenAnalysis: () => void;
  onJumpToSlot: (index: number) => void;
  /** 点击常驻时：收起已展开的精灵编辑面板（互斥） */
  onBeforePin?: () => void;
}

interface ActivePeek {
  key: TeamCheckKey;
  anchor: HTMLElement;
  pinned: boolean;
}

const TITLES: Record<TeamCheckKey, string> = {
  type: 'team_check_title_type',
  speed: 'team_check_title_speed',
  skill: 'team_check_title_skill',
  threat: 'team_check_title_threat',
  tactic: 'team_check_title_tactic',
};

function toneColor(tone: TeamCheckCardVM['tone']): string {
  if (tone === 'ok') return colors.success;
  if (tone === 'warn') return colors.warning;
  if (tone === 'bad') return colors.error;
  return colors.textTertiary;
}

const TeamCheckSectionInner = forwardRef<TeamCheckSectionHandle, TeamCheckSectionProps>(function TeamCheckSection(
  { cards, analysis, status, errorText, team, skillMap, members, positions, chart, onOpenAnalysis, onJumpToSlot, onBeforePin },
  ref,
) {
  const { t } = useTranslation();
  const { isDesktop, isCompact } = useResponsive();
  const hasPets = team.slots.some((slot) => Boolean(slot.pet));
  const hoverCapable = useMediaQuery('(hover: hover) and (pointer: fine)');
  const [active, setActive] = useState<ActivePeek | null>(null);
  /** 同步镜像：点击 pin 后的 mouseenter/leave 可能先于 React 状态渲染，必须用 ref 判 pinned */
  const activeRef = useRef<ActivePeek | null>(null);
  const [hoverKey, setHoverKey] = useState<TeamCheckKey | null>(null);
  const closeTimer = useRef<number | null>(null);

  const close = () => {
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
    activeRef.current = null;
    setActive(null);
  };
  useImperativeHandle(ref, () => ({ close }), []);

  useEffect(() => () => {
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
  }, []);

  const scheduleClose = () => {
    if (activeRef.current?.pinned) return;
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      if (activeRef.current?.pinned) return;
      activeRef.current = null;
      setActive(null);
    }, peekPanel.hoverCloseDelayMs);
  };

  const open = (key: TeamCheckKey, anchor: HTMLElement, pinned: boolean) => {
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    if (pinned && onBeforePin) onBeforePin();
    activeRef.current = { key, anchor, pinned };
    setActive({ key, anchor, pinned });
  };

  const onCardClick = (key: TeamCheckKey, e: ReactMouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (activeRef.current?.key === key && activeRef.current.pinned) {
      close();
      return;
    }
    open(key, e.currentTarget, true);
  };

  const summaryOf = (card: TeamCheckCardVM): string => {
    if (!hasPets) return t('team_check_empty');
    if (card.status === 'loading') return t('team_check_loading');
    if (card.status === 'error') return t('team_check_engine_error');
    switch (card.key) {
      case 'type':
        return t('team_check_type_summary', { n: 18 - (card.superCount ?? 0) });
      case 'speed':
        if (!card.fastest) return t('team_check_speed_empty');
        if (card.fastest.speed != null) return t('team_check_speed_summary', { name: card.fastest.pet, speed: card.fastest.speed });
        if (card.fastest.speedMax != null) {
          return t('team_check_speed_summary_range', {
            name: card.fastest.pet,
            min: card.fastest.speedMin ?? '?',
            max: card.fastest.speedMax,
          });
        }
        return t('team_check_speed_empty');
      case 'skill': {
        const avg = (card.avgCost ?? 0).toFixed(2);
        const incomplete = card.incompleteSlots?.length ?? 0;
        return incomplete > 0 ? t('team_check_skill_summary', { avg, n: incomplete }) : t('team_check_skill_full', { avg });
      }
      case 'threat':
        return (card.threatTotal ?? 0) > 0
          ? t('team_check_threat_summary', { answered: card.threatAnswered ?? 0, total: card.threatTotal ?? 0 })
          : t('team_check_threat_none');
      case 'tactic':
        return card.archetype ? t('team_check_tactic_summary', { archetype: card.archetype, risk: card.risk ?? '—' }) : t('team_check_tactic_none');
      default:
        return '';
    }
  };

  const subOf = (card: TeamCheckCardVM): string => {
    if (!hasPets) return t('team_check_empty_hint');
    if (card.status === 'loading' || card.status === 'error') return t('team_check_sub_engine');
    switch (card.key) {
      case 'type':
        return t('team_check_type_sub', { super: card.superCount ?? 0, covered: 18 - (card.uncoveredCount ?? 0) });
      case 'speed':
        return t('team_check_speed_sub');
      case 'skill':
        return t('team_check_skill_sub', { n: card.highCostCount ?? 0 });
      case 'threat':
        return t('team_check_threat_sub');
      case 'tactic':
        return t('team_check_tactic_sub');
      default:
        return '';
    }
  };

  const gridColumns = isDesktop ? 3 : 2;
  const detail = useMemo(() => {
    if (!active) return null;
    return (
      <PeekPanel
        key={active.key}
        anchor={active.anchor}
        pinned={active.pinned}
        compact={isCompact}
        label={t(TITLES[active.key])}
        onClose={close}
        onMouseEnter={() => {
          if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
        }}
        onMouseLeave={scheduleClose}
      >
        <TeamCheckDetail
          cardKey={active.key}
          analysis={analysis}
          status={status}
          errorText={errorText}
          team={team}
          skillMap={skillMap}
          members={members}
          positions={positions}
          chart={chart}
          pinned={active.pinned}
          onOpenAnalysis={() => {
            close();
            onOpenAnalysis();
          }}
          onJumpToSlot={(index) => {
            close();
            onJumpToSlot(index);
          }}
          t={t}
        />
      </PeekPanel>
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, analysis, status, errorText, team, skillMap, members, positions, chart, isCompact, t]);

  return (
    <div data-testid="team_check_section" style={{ marginBottom: spacing.md }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, margin: `${spacing.lg}px 0 ${spacing.sm}px` }}>
        <span style={{ fontSize: typography.bodySmall.fontSize, fontWeight: 700, color: colors.text }}>{t('team_check_section_title')}</span>
        <span style={{ fontSize: typography.captionSecondary.fontSize, color: colors.textTertiary }}>{t('team_check_hint')}</span>
      </div>

      {status === 'ready' && errorText && (
        <div
          style={{
            marginBottom: spacing.sm,
            padding: `${spacing.s6}px ${spacing.sm}px`,
            borderRadius: borderRadius.md,
            background: tint(colors.warning, 10),
            border: `1px solid ${tint(colors.warning, 30)}`,
            color: colors.warning,
            fontSize: typography.captionSecondary.fontSize,
          }}
        >
          {errorText}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${gridColumns}, minmax(0, 1fr))`, gap: spacing.sm }}>
        {cards.map((card) => {
          const hovered = hoverKey === card.key;
          return (
            <div
              key={card.key}
              data-testid={`team_check_card_${card.key}`}
              role="button"
              tabIndex={0}
              aria-haspopup="dialog"
              aria-expanded={active?.key === card.key}
              onMouseEnter={(e) => {
                setHoverKey(card.key);
                if (hoverCapable && !activeRef.current?.pinned) open(card.key, e.currentTarget, false);
              }}
              onMouseLeave={() => {
                setHoverKey(null);
                scheduleClose();
              }}
              onClick={(e) => onCardClick(card.key, e)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                onCardClick(card.key, e as unknown as ReactMouseEvent<HTMLDivElement>);
              }}
              style={{
                position: 'relative',
                padding: `${spacing.s10}px ${spacing.md}px`,
                background: colors.surface,
                borderRadius: borderRadius.xl,
                boxShadow: hovered ? shadows.md : shadows.card,
                transform: hovered ? 'translateY(-1px)' : undefined,
                transition: 'transform 120ms ease, box-shadow 120ms ease',
                cursor: 'pointer',
                outline: active?.key === card.key ? `2px solid ${tint(colors.primary, 20)}` : 'none',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: spacing.s6 }}>
                <span aria-hidden style={{ width: 7, height: 7, borderRadius: borderRadius.round, background: toneColor(card.tone), flex: '0 0 auto' }} />
                <span style={{ fontSize: typography.captionSecondary.fontSize, fontWeight: 600, color: colors.textSecondary }}>{t(TITLES[card.key])}</span>
                <span aria-hidden style={{ marginLeft: 'auto', color: colors.textTertiary, fontSize: typography.bodySmall.fontSize }}>›</span>
              </div>
              <div style={{ marginTop: spacing.xs, fontSize: typography.bodySecondary.fontSize, fontWeight: 700, lineHeight: 1.35, color: colors.text }}>
                {summaryOf(card)}
              </div>
              <div style={{ marginTop: 3, fontSize: typography.captionSecondary.fontSize, color: colors.textTertiary, lineHeight: 1.4 }}>
                {subOf(card)}
              </div>
            </div>
          );
        })}
      </div>

      {detail}
    </div>
  );
});
export const TeamCheckSection = memo(TeamCheckSectionInner);
