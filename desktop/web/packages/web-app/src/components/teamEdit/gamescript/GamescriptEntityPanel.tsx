/**
 * ADR-475 D3：智能重排·实体指认面板（从 TeamGamescriptCard 抽出，纯渲染）。
 *
 * 每行 = 文案原文写法 + 指认下拉（归一结果/候选/当前选择——`entityChoiceValues` 保证
 * 当前值始终有同值 option，2026-12-13「选完没反应」修复）+「从图鉴搜索…」自由路径。
 */
import { borderRadius, colors, spacing, typography } from '@loyshowdown/shared-ui';
import { entityChoiceValues } from '../../../data/gamescriptExtract';

export interface GamescriptEntityRow {
  raw: string;
  resolved: string | null;
  candidates: string[];
  choice: string;
}

export interface GamescriptEntityPanelProps {
  entityList: readonly GamescriptEntityRow[];
  generating: boolean;
  t: (key: string, options?: Record<string, unknown>) => string;
  onChoiceChange: (index: number, value: string) => void;
  onSearch: (index: number) => void;
  onConfirm: () => void;
}

const selectStyle: React.CSSProperties = {
  padding: '6px 8px',
  borderRadius: borderRadius.sm,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  color: colors.text,
  fontSize: 13,
  maxWidth: 260,
};

export function GamescriptEntityPanel({
  entityList,
  generating,
  t,
  onChoiceChange,
  onSearch,
  onConfirm,
}: GamescriptEntityPanelProps) {
  return (
    <div
      data-testid="gamescript_entity_panel"
      style={{
        border: `1px solid ${colors.border}`,
        borderRadius: borderRadius.md,
        padding: spacing.sm,
        marginBottom: spacing.sm,
      }}
    >
      <div style={{ ...typography.caption, fontWeight: 700, color: colors.text, marginBottom: spacing.sm }}>
        {t('team_edit_gamescript_entity_title')}
      </div>
      {entityList.map((e, i) => {
        // 下拉可选值 = 归一结果 → 候选 → 当前选择（去重）。当前选择必须始终在列：
        // 受控 select 无同值 option 会显示空白，用户看到的就是「从图鉴选完了没反应」。
        const choiceValues = entityChoiceValues(e);
        return (
          <div
            key={e.raw}
            data-testid={`gamescript_entity_${i}`}
            style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap', marginBottom: spacing.xs }}
          >
            <span style={{ ...typography.caption, color: colors.text, minWidth: 120 }}>{e.raw}</span>
            <select
              data-testid={`gamescript_entity_choice_${i}`}
              value={e.choice}
              onChange={(ev) => onChoiceChange(i, ev.target.value)}
              style={selectStyle}
              aria-label={t('team_edit_gamescript_entity_label')}
            >
              <option value="">{t('team_edit_gamescript_entity_keep')}</option>
              {choiceValues.map((v) => (
                <option key={v} value={v}>
                  {v === e.choice && v !== e.resolved ? `${v}（${t('team_edit_gamescript_entity_picked')}）` : v}
                </option>
              ))}
              {e.resolved === null && e.candidates.length === 0 && e.choice === '' && (
                <option value="">{t('team_edit_gamescript_entity_unknown')}</option>
              )}
            </select>
            {/* 候选之外的自由路径：复用图鉴选宠搜索（ADR-129 指认链入口） */}
            <button
              data-testid={`gamescript_entity_search_${i}`}
              onClick={() => onSearch(i)}
              style={{
                padding: '3px 10px',
                borderRadius: borderRadius.sm,
                border: `1px solid ${colors.textSecondary}`,
                color: colors.textSecondary,
                background: 'transparent',
                cursor: 'pointer',
                fontSize: 12,
              }}
            >
              {t('team_edit_gamescript_entity_search')}
            </button>
          </div>
        );
      })}
      <button
        data-testid="gamescript_entity_confirm"
        disabled={generating}
        onClick={onConfirm}
        style={{
          padding: '3px 10px',
          borderRadius: borderRadius.sm,
          border: `1px solid ${colors.primary}`,
          color: colors.primary,
          background: 'transparent',
          cursor: 'pointer',
          fontSize: 12,
          marginTop: spacing.sm,
        }}
      >
        {generating ? t('team_edit_gamescript_generating') : t('team_edit_gamescript_entity_confirm')}
      </button>
    </div>
  );
}
