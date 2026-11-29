/**
 * 配队分析：字段级建议列表（单项/批量应用）。
 *
 * 仅渲染引擎建议；应用动作由父级 `LineupAnalysisModal` 执行（L1-003）。
 */
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import type { Optimization } from '../../../wasm/lineupAnalysis';

const CATEGORY_ORDER = ['pet_swap', 'nature', 'iv', 'bloodline', 'skill'] as const;
const CATEGORY_LABEL: Record<string, string> = {
  pet_swap: '精灵',
  nature: '性格',
  iv: '个体',
  bloodline: '血脉',
  skill: '技能',
};

export function OptimizationList({
  optimizations,
  selected,
  onToggle,
  onSelectAll,
  onApplyOne,
  busy,
}: {
  optimizations: Optimization[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  onSelectAll: (checked: boolean) => void;
  onApplyOne: (opt: Optimization) => void;
  busy: boolean;
}) {
  const groups = CATEGORY_ORDER.map((category) => ({
    category,
    items: optimizations.filter((o) => o.category === category),
  })).filter((g) => g.items.length > 0);

  if (optimizations.length === 0) {
    return (
      <div style={{ fontSize: 12, color: colors.textSecondary, padding: spacing.sm }}>
        当前没有达到阈值的修改建议。可以调整威胁池/候选池后重新分析。
      </div>
    );
  }

  const allChecked = optimizations.every((o) => selected.has(o.id));
  return (
    <div data-testid="lineup_optimizations">
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: colors.textSecondary, marginBottom: spacing.sm }}>
        <input
          type="checkbox"
          checked={allChecked}
          onChange={(e) => onSelectAll(e.target.checked)}
          aria-label="全选建议"
        />
        全选（{selected.size}/{optimizations.length}）
      </label>
      {groups.map((group) => (
        <div key={group.category} style={{ marginBottom: spacing.md }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: colors.text, marginBottom: 6 }}>
            {CATEGORY_LABEL[group.category] ?? group.category}
            <span style={{ fontWeight: 400, color: colors.textTertiary, marginLeft: 6 }}>{group.items.length}</span>
          </div>
          {group.items.map((opt) => (
            <div
              key={opt.id}
              data-testid={`lineup_opt_${opt.id}`}
              style={{
                border: `1px solid ${selected.has(opt.id) ? colors.primary : colors.border}`,
                borderRadius: borderRadius.md,
                padding: spacing.sm,
                marginBottom: 6,
                background: selected.has(opt.id) ? `${colors.primary}0a` : colors.surface,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={selected.has(opt.id)}
                  onChange={() => onToggle(opt.id)}
                  aria-label={`选择建议 ${opt.id}`}
                  style={{ marginTop: 2 }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, color: colors.text, lineHeight: 1.5 }}>
                    <strong>{opt.pet || `槽${opt.slot + 1}`}</strong>
                    <span style={{ color: colors.textSecondary, marginLeft: 4 }}>槽{opt.slot + 1}</span>
                    <span style={{ margin: '0 4px', color: colors.textTertiary }}>·</span>
                    <span style={{ color: colors.textSecondary }}>{opt.before || '—'}</span>
                    <span style={{ margin: '0 4px', color: colors.primary }}>→</span>
                    <strong style={{ color: colors.primary }}>{opt.after}</strong>
                  </div>
                  {opt.reasons.slice(0, 2).map((r, i) => (
                    <div key={`${opt.id}-r${i}`} style={{ fontSize: 11, color: colors.textSecondary, marginTop: 3, lineHeight: 1.45 }}>
                      · {r.text}
                    </div>
                  ))}
                  {opt.reasons.length > 2 && (
                    <details style={{ fontSize: 11, color: colors.textSecondary, marginTop: 3 }}>
                      <summary style={{ cursor: 'pointer' }}>更多依据（{opt.reasons.length - 2}）</summary>
                      {opt.reasons.slice(2).map((r, i) => (
                        <div key={`${opt.id}-extra${i}`} style={{ marginTop: 2 }}>· {r.text}</div>
                      ))}
                    </details>
                  )}
                  <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 4 }}>
                    {opt.expected_gain} · 置信 {Math.round(opt.confidence * 100)}%
                    {opt.source === 'llm_validated' && ' · AI 补充（已校验）'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onApplyOne(opt)}
                  style={{
                    flexShrink: 0,
                    padding: '4px 10px',
                    borderRadius: borderRadius.md,
                    border: `1px solid ${colors.primary}`,
                    background: 'transparent',
                    color: colors.primary,
                    fontSize: 11,
                    cursor: busy ? 'not-allowed' : 'pointer',
                    opacity: busy ? 0.6 : 1,
                  }}
                >
                  应用
                </button>
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
