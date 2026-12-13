/**
 * 综合分「?」浮窗（ADR-384 · 用户 2026-11-22 反馈：计分规则不要常驻，收进分数旁的小问号）。
 *
 * 交互：**悬停即看，点击可钉住**（触屏无悬停），再点 / 点外部 / Esc 关闭；
 * 内容 = 当期构成拆解（四段原始值 / 归一 / 贡献 + 权重图例 + 堆叠条 + 两条口径说明），
 * 与榜单数据同源（服务端派生层），本组件只做展示与格式化（L1-003）。
 *
 * ✅ 符合 L1-007/008（颜色/间距取 tokens）、L2-018（复用既有令牌，未新增视觉变量）
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, borderRadius, HarmonyCard } from '@loyshowdown/shared-ui';
import type { GameRankFamily, HeatComposition } from '../../api/gameRank';
import {
  COMPOSITION_PARTS,
  formatHeat,
  formatInt,
  formatMean,
  formatMemberCount,
} from '../../data/gameRankView';
import { COMPOSITION_COLORS, HeatCompositionBar, HeatCompositionLegend } from './HeatCompositionBar';

export interface HeatHelpPopoverProps {
  family: GameRankFamily;
}

/** 分数旁的小问号：悬停展开构成浮窗，点击钉住/取消（触屏与键盘可用）。 */
export function HeatHelpPopover({ family }: HeatHelpPopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const hoverCloseTimer = useRef<number | null>(null);
  // 定时器触发时读最新钉住态，避免「已点钉住」后仍被余量定时器关掉
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  /** 浮窗固定定位坐标（打开时按按钮 rect 计算，并夹在视口内；窄屏右锚会溢出左边） */
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(360, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
    setPos({ top: rect.bottom + 8, left, width });
  }, [open]);

  /** 悬停关闭余量：从按钮移入面板要穿过缝隙，立即关闭会让悬停模式永远进不了面板（2026-12-13 与 SkillScoreHelp 同批修复）。 */
  const clearHoverClose = () => {
    if (hoverCloseTimer.current != null) {
      window.clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = null;
    }
  };
  const scheduleHoverClose = () => {
    clearHoverClose();
    if (pinnedRef.current) return;
    hoverCloseTimer.current = window.setTimeout(() => {
      hoverCloseTimer.current = null;
      if (!pinnedRef.current) setOpen(false);
    }, 140);
  };
  const openHover = () => {
    clearHoverClose();
    setOpen(true);
  };

  useEffect(() => clearHoverClose, []);

  useEffect(() => {
    if (!open) return;
    // 滚动时关闭：固定定位不跟随按钮，避免浮窗「悬空错位」
    const close = () => {
      setOpen(false);
      setPinned(false);
    };
    window.addEventListener('scroll', close, { passive: true });
    window.addEventListener('resize', close);
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      // 面板经 portal 挂在 body 上，须与问号按钮一起视为「内部」；否则点面板内元素先被关闭再丢点击
      if (panelRef.current?.contains(target)) return;
      if (rootRef.current && !rootRef.current.contains(target)) {
        setOpen(false);
        setPinned(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setPinned(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', close);
      window.removeEventListener('resize', close);
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const rawValueOf = (key: keyof HeatComposition): string => {
    switch (key) {
      case 'population':
        return t('game_rank_members_value', { n: formatMemberCount(family) });
      case 'top1':
        return formatInt(family.top1);
      case 'mean':
        return formatMean(family.meanScore);
      case 'min':
        return formatInt(family.minScore);
      default:
        return '—';
    }
  };

  return (
    <div
      ref={rootRef}
      style={{ position: 'relative', display: 'inline-flex' }}
      onMouseEnter={openHover}
      onMouseLeave={scheduleHoverClose}
    >
      <button
        ref={btnRef}
        type="button"
        data-testid="game_rank_heat_help"
        aria-label={t('game_rank_heat_help_aria')}
        aria-expanded={open}
        onClick={() => {
          const next = !open || !pinned;
          setPinned(next);
          setOpen(next);
        }}
        style={{
          width: 18,
          height: 18,
          borderRadius: borderRadius.round,
          border: `1px solid ${open ? colors.primary : colors.border}`,
          background: open ? colors.primarySoft : colors.surface,
          color: open ? colors.primary : colors.textTertiary,
          fontSize: 11,
          fontWeight: 700,
          lineHeight: 1,
          cursor: 'pointer',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 0,
        }}
      >
        ?
      </button>

      {open && pos && createPortal(
        <div
          ref={panelRef}
          data-testid="game_rank_heat_help_popover"
          onMouseEnter={openHover}
          onMouseLeave={scheduleHoverClose}
          style={{
            position: 'fixed',
            top: pos.top,
            left: pos.left,
            width: pos.width,
            zIndex: 40,
            textAlign: 'left',
          }}
        >
          <HarmonyCard style={{ padding: spacing.md, boxShadow: '0 8px 24px rgba(0,0,0,0.12)' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: spacing.sm,
                flexWrap: 'wrap',
                marginBottom: spacing.sm,
              }}
            >
              <span style={{ ...typography.bodySmall, fontWeight: 700, color: colors.text }}>
                {t('game_rank_composition_title')}
              </span>
              <HeatCompositionLegend compact />
            </div>

            <HeatCompositionBar
              contribution={family.contribution}
              heat={family.heat}
              height={12}
              showValues
            />

            <div style={{ marginTop: spacing.sm, display: 'grid', gap: 6 }}>
              {/* 列头：原始值 / 归一 / 贡献（不加列头时三列数字含义要靠猜） */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 88px 56px 52px',
                  gap: 6,
                  fontSize: 10,
                  color: colors.textTertiary,
                }}
              >
                <span />
                <span style={{ textAlign: 'right' }}>{t('game_rank_col_raw')}</span>
                <span style={{ textAlign: 'right' }}>{t('game_rank_col_norm')}</span>
                <span style={{ textAlign: 'right' }}>{t('game_rank_col_contribution')}</span>
              </div>
              {COMPOSITION_PARTS.map((part) => (
                <div
                  key={part.key}
                  data-testid="game_rank_composition_row"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 88px 56px 52px',
                    gap: 6,
                    alignItems: 'center',
                    fontSize: 12,
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: colors.textSecondary }}>
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: borderRadius.round,
                        background: COMPOSITION_COLORS[part.key],
                        display: 'inline-block',
                      }}
                    />
                    {t(part.i18nKey)} × {Math.round(part.weight * 100)}%
                  </span>
                  <span style={{ textAlign: 'right', color: colors.text, fontVariantNumeric: 'tabular-nums' }}>
                    {rawValueOf(part.key)}
                  </span>
                  <span
                    style={{
                      textAlign: 'right',
                      color: colors.textTertiary,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {(family.norms[part.key] * 100).toFixed(1)}%
                  </span>
                  <span
                    style={{
                      textAlign: 'right',
                      color: colors.text,
                      fontWeight: 600,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    +{formatHeat(family.contribution[part.key])}
                  </span>
                </div>
              ))}
              <div style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.6 }}>
                {t('game_rank_composition_note')}
              </div>
            </div>
          </HarmonyCard>
        </div>,
        document.body,
      )}
    </div>
  );
}
