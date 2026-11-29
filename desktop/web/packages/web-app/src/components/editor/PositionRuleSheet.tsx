/**
 * 定位标签判定规则底部面板（共享组件；对齐 Flutter position_rule_sheet.dart 半模态形态）。
 *
 * 数据边界（web）：core/petPosition.ts 仅产出 scoreDetails（各主定位实得分数），
 * 未产出 Flutter explain* 的逐项打分/命中条件/触发技能/队伍成员列表，
 * 故打分明细只渲染 总分+阈值达标态，其余分区留待 core 扩展（会话报告已记录差距）。
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';

/** 主定位展示阈值（与 core/petPosition.ts POSITION_SCORE_THRESHOLD 同值；该常量未导出，改值须两处同步） */
const POSITION_SCORE_THRESHOLD = 0.3;

/** 面板入参（label/ruleText 由调用方 i18n 取词后传入） */
export interface PositionRuleInfo {
  /** 标签名（如「起点」「联攻」「倾泻」） */
  label: string;
  /** 标签类别 */
  category: 'main' | 'role' | 'mark';
  /** 标签含义描述 */
  ruleText: string;
  /** 主定位实得分（scoreDetails；联攻联防/倾泻无值） */
  score?: number | null;
}

/** 定位标签判定规则底部面板 */
export function PositionRuleSheet({ info, onClose }: { info: PositionRuleInfo; onClose: () => void }) {
  const { t } = useTranslation();
  const categoryText =
    info.category === 'main' ? t('position_rule_category_main')
    : info.category === 'role' ? t('position_rule_category_role')
    : t('position_rule_category_mark');
  const hasScore = info.score != null;
  const thresholdMet = (info.score ?? 0) >= POSITION_SCORE_THRESHOLD;

  return (
    <div
      data-testid="position_rule_sheet"
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 260 }} /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          maxHeight: '70vh',
          background: colors.surface,
          borderRadius: '16px 16px 0 0',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* 顶部拖拽指示器（半模态标配） */}
        <div style={{ margin: '8px auto 4px', width: 36, height: 4, borderRadius: borderRadius.sm, background: colors.border }} />
        {/* 标题行：标签名 + 类别 + 关闭 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: `6px ${spacing.md} 10px`, borderBottom: `1px solid ${colors.border}` }}>
          <span style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>{info.label}</span>
          <span style={{ padding: '2px 6px', borderRadius: borderRadius.sm, background: colors.surfaceSecondaryStrong, fontSize: 11, color: colors.textSecondary }}>
            {categoryText}
          </span>
          <span style={{ flex: 1 }} />
          <span
            role="button"
            tabIndex={0}
            aria-label={t('close')}
            data-testid="position_rule_close"
            onClick={onClose}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClose(); }
            }}
            style={{ fontSize: 16, lineHeight: 1, color: colors.textSecondary, cursor: 'pointer', userSelect: 'none', padding: 4 }}
          >
            ✕
          </span>
        </div>
        {/* 内容区（可滚动） */}
        <div style={{ overflowY: 'auto', padding: spacing.md }}>
          {/* 标签含义 */}
          <div style={{ marginBottom: spacing.md }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: colors.textSecondary, marginBottom: 6 }}>{t('position_rule_section_meaning')}</div>
            <div style={{ fontSize: 14, color: colors.text, lineHeight: 1.5 }}>{info.ruleText}</div>
          </div>
          {/* 打分明细（仅主定位有 score） */}
          {hasScore && (
            <div style={{ marginBottom: spacing.md }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: colors.textSecondary, marginBottom: 6 }}>{t('position_rule_section_score')}</div>
              <div style={{ background: colors.surfaceSecondary, borderRadius: borderRadius.md, padding: '8px 10px', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                <span style={{ fontSize: 13, color: colors.textSecondary }}>
                  {t('position_rule_total_score')}
                  <span data-testid="position_rule_score" style={{ fontSize: 16, fontWeight: 700, color: colors.text, marginLeft: 4 }}>
                    {(info.score ?? 0).toFixed(2)}
                  </span>
                </span>
                <span style={{ fontSize: 12, color: colors.textTertiary }}>
                  {t('position_rule_threshold', { value: POSITION_SCORE_THRESHOLD.toFixed(2) })}
                </span>
                <span style={{ fontSize: 13, fontWeight: 600, color: thresholdMet ? colors.success : colors.error }}>
                  {thresholdMet ? '✓' : '✕'}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
