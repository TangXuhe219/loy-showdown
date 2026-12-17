/**
 * 对局详情页头部（ADR-496）——本机 / 云端 PVP / 云端全模式三种详情共用同一外壳。
 *
 * 结构：
 * - 顶行：返回对局历史 + 右侧操作（分享 / 反馈 / 删除等由调用方传入）；
 * - Hero 卡：结果色块 + 双方队名/阵容头像 + 可折叠「双方配置」；
 * - 元信息行（模式 / 回合 / 结束原因 / 时间等由调用方传入）；
 * - 折叠的双方配置面板（默认收起，避免默认铺满首屏把回放挤到折叠以下）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/L2-018（令牌化）、L1-016（多详情形态收敛）
 */
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ChevronDown, Layers } from 'lucide-react';
import {
  colors,
  spacing,
  typography,
  borderRadius,
  dimensions,
  shadows,
  useResponsive,
} from '@loyshowdown/shared-ui';
import type { BattleSlot } from '../../core/battleHistory';
import { PetSlotRow, ResultChip } from './battleCardShared';

export interface BattleDetailHeroProps {
  /** 页面语义标题（读屏可见，视觉由返回行 + Hero 承担）。 */
  title: string;
  backLabel: string;
  onBack: () => void;
  result: 'win' | 'loss' | 'unknown';
  /** 色块显示短字（胜 / 负 / 未判定）。 */
  resultLabel: string;
  myName: string;
  oppName: string;
  mySlots: Array<BattleSlot | null>;
  oppSlots: Array<BattleSlot | null>;
  meta?: ReactNode;
  /** 元信息下方的附加说明 / 操作（删除云端副本、观战提示等）。 */
  extra?: ReactNode;
  actions?: ReactNode;
  rosterMy?: ReactNode;
  rosterOpp?: ReactNode;
  rosterFooter?: ReactNode;
}

export default function BattleDetailHero({
  title,
  backLabel,
  onBack,
  result,
  resultLabel,
  myName,
  oppName,
  mySlots,
  oppSlots,
  meta,
  extra,
  actions,
  rosterMy,
  rosterOpp,
  rosterFooter,
}: BattleDetailHeroProps): React.ReactElement {
  const { t } = useTranslation();
  const { isCompact } = useResponsive();
  const [rosterOpen, setRosterOpen] = useState(false);
  const hasRoster = Boolean(rosterMy || rosterOpp);

  return (
    <>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: spacing.sm,
          marginBottom: spacing.md,
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          data-testid="battle_detail_back"
          onClick={onBack}
          style={{
            height: dimensions.minTouchTarget,
            padding: `0 ${spacing.md}px 0 ${spacing.xs}px`,
            borderRadius: borderRadius.round,
            border: 'none',
            background: 'transparent',
            color: colors.textSecondary,
            display: 'inline-flex',
            alignItems: 'center',
            gap: spacing.xs,
            fontSize: typography.bodySecondary.fontSize,
            fontWeight: 500,
            cursor: 'pointer',
          }}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          {backLabel}
        </button>
        {actions && (
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, flexWrap: 'wrap' }}>
            {actions}
          </div>
        )}
      </div>

      <h1
        data-testid="battle_detail_title"
        style={{
          position: 'absolute',
          width: 1,
          height: 1,
          padding: 0,
          margin: -1,
          overflow: 'hidden',
          clip: 'rect(0, 0, 0, 0)',
          whiteSpace: 'nowrap',
          border: 0,
        }}
      >
        {title}
      </h1>

      <div
        data-testid="battle_header"
        style={{
          background: colors.surface,
          borderRadius: borderRadius.r18,
          boxShadow: shadows.card,
          padding: spacing.lg,
          marginBottom: spacing.md,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, flexWrap: 'wrap' }}>
          <ResultChip
            result={result}
            label={resultLabel}
            size="lg"
            testId="battle_result_badge"
          />

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: isCompact ? spacing.md : spacing.lg,
              flex: '1 1 300px',
              minWidth: 0,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  ...(isCompact ? typography.bodySmall : typography.titleMedium),
                  fontWeight: 700,
                  color: colors.text,
                  lineHeight: 1.25,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  maxWidth: isCompact ? 160 : 260,
                }}
                title={myName}
              >
                {myName}
              </div>
              <div style={{ marginTop: spacing.s6 }}>
                <PetSlotRow slots={mySlots} size={isCompact ? 22 : 26} />
              </div>
            </div>
            {!isCompact && (
              <span
                style={{
                  ...typography.caption,
                  fontWeight: 700,
                  letterSpacing: '.6px',
                  color: colors.textTertiary,
                }}
              >
                VS
              </span>
            )}
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  ...(isCompact ? typography.bodySmall : typography.titleMedium),
                  fontWeight: 700,
                  color: colors.text,
                  lineHeight: 1.25,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  maxWidth: isCompact ? 160 : 260,
                }}
                title={oppName}
              >
                {oppName}
              </div>
              <div style={{ marginTop: spacing.s6 }}>
                <PetSlotRow slots={oppSlots} size={isCompact ? 22 : 26} />
              </div>
            </div>
          </div>

          {hasRoster && (
            <button
              type="button"
              data-testid="battle_roster_toggle"
              aria-expanded={rosterOpen}
              onClick={() => setRosterOpen((prev) => !prev)}
              style={{
                marginLeft: 'auto',
                height: 36,
                padding: `0 ${spacing.md}px 0 ${spacing.s10}px`,
                borderRadius: borderRadius.round,
                border: 'none',
                background: 'transparent',
                color: colors.textSecondary,
                display: 'inline-flex',
                alignItems: 'center',
                gap: spacing.xs,
                fontSize: typography.bodySecondary.fontSize,
                fontWeight: 500,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <Layers size={16} aria-hidden="true" />
              <span>{t('battle_detail_roster_toggle')}</span>
              <ChevronDown
                size={15}
                aria-hidden="true"
                style={{
                  transform: rosterOpen ? 'rotate(180deg)' : undefined,
                  transition: 'transform 160ms ease',
                }}
              />
            </button>
          )}
        </div>

        {meta && (
          <div
            data-testid="battle_meta"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: spacing.sm,
              flexWrap: 'wrap',
              marginTop: spacing.md,
              ...typography.bodySecondary,
              color: colors.textSecondary,
            }}
          >
            {meta}
          </div>
        )}
        {extra}
      </div>

      {hasRoster && rosterOpen && (
        <div
          data-testid="battle_roster_panel"
          style={{
            marginTop: -spacing.xs,
            marginBottom: spacing.md,
            background: colors.backgroundSecondary,
            borderRadius: borderRadius.r18,
            padding: spacing.md,
            display: 'grid',
            gridTemplateColumns: isCompact ? '1fr' : '1fr 1fr',
            gap: spacing.md,
            minWidth: 0,
          }}
        >
          {rosterMy}
          {rosterOpp}
          {rosterFooter && (
            <div style={{ gridColumn: isCompact ? undefined : '1 / -1' }}>{rosterFooter}</div>
          )}
        </div>
      )}
    </>
  );
}
