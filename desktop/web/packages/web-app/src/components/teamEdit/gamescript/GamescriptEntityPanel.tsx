/**
 * ADR-475 D3 / ADR-482：智能重排·实体指认面板（纯渲染，v3 视觉统一）。
 *
 * 每行 = 文案原文写法 + 指认下拉（归一结果/候选/当前选择——`entityChoiceValues` 保证
 * 当前值始终有同值 option，2026-12-13「选完没反应」修复）+「从图鉴搜索…」自由路径。
 */
import { borderRadius, colors, shadows, spacing, typography } from '@loyshowdown/shared-ui';
import { entityChoiceValues } from '../../../data/gamescriptExtract';
import { addPillStyle, inputBaseStyle, subtleButtonStyle } from './GamescriptUi';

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
        background: colors.surface,
        borderRadius: borderRadius.lg,
        boxShadow: shadows.sm,
        padding: spacing.md,
        marginBottom: spacing.sm,
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.sm,
      }}
    >
      <div style={{ ...typography.caption, fontWeight: 700, color: colors.text }}>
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
            style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}
          >
            <span style={{ ...typography.caption, color: colors.text, minWidth: 110, fontWeight: 600 }}>{e.raw}</span>
            <select
              data-testid={`gamescript_entity_choice_${i}`}
              value={e.choice}
              onChange={(ev) => onChoiceChange(i, ev.target.value)}
              aria-label={t('team_edit_gamescript_entity_label')}
              style={{ ...inputBaseStyle, width: 'auto', maxWidth: 240, background: colors.background }}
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
              type="button"
              data-testid={`gamescript_entity_search_${i}`}
              onClick={() => onSearch(i)}
              style={subtleButtonStyle}
            >
              {t('team_edit_gamescript_entity_search')}
            </button>
          </div>
        );
      })}
      <div>
        <button
          type="button"
          data-testid="gamescript_entity_confirm"
          disabled={generating}
          onClick={onConfirm}
          style={{ ...addPillStyle, opacity: generating ? 0.5 : 1 }}
        >
          {generating ? t('team_edit_gamescript_generating') : t('team_edit_gamescript_entity_confirm')}
        </button>
      </div>
    </div>
  );
}
