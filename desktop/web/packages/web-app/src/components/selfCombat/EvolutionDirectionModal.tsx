/**
 * 进化方向选择弹窗（对齐 Flutter evolution_direction_dialog.dart 卡片式设计）。
 * 分支进化精灵（如迪莫→圣光迪莫）使用「进化之力」后引擎暂停（pending type:'evolution'），
 * 展示可选进化方向列表：每个方向为卡片，含首字圆形图标 + 形态名 + 特性名 + 属性标签 + 右箭头。
 * 玩家选择一个方向后回调 onSelect(sideIdx, choice)，调 /battleResolveEvolution 恢复执行。
 * 强制选择模式（Modal onClose 为空，必须选择才能继续）。
 * 数据说明：方向卡片数据来自引擎透传 leader_form_infos（形态名 + 特性名 + 属性标签，对齐 Flutter
 *   DevolutionStage）；退化链数据缺失时引擎兜底仅名称（trait/types 为空）。信物图标 Web 无资料，
 *   用「方向名首字」圆形图标兜底（对齐 Flutter _TokenIcon fallback）。
 *   方向列表为空（退化链数据完全缺失）→ 兜底「确认进化」按钮走引擎默认进化（比 Flutter 空方向死锁更健壮）。
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, tint, Modal, getTypeColor, borderRadius } from '@loyshowdown/shared-ui';
import { elementTypeLabel } from '../../wasm/damageCore';
import type { BattlePendingEvolutionView } from '../../wasm/battleCore';

export default function EvolutionDirectionModal({
  open,
  pending,
  onSelect,
}: {
  open: boolean;
  pending: BattlePendingEvolutionView | null;
  /** 玩家选择方向后回调（sideIdx, choice；方向名缺失时 choice=0 走引擎兜底默认进化） */
  onSelect: (sideIdx: number, choice: number) => void;
}) {
  const { t } = useTranslation();
  if (!open || !pending) return null;
  const { pet_name, directions, side_idx } = pending;
  return (
    <Modal open onClose={() => {}} title={t('online_battle_evolution_title')} maxWidth={420}>
      {/* 副标题：提示哪只精灵使用了进化之力 */}
      <div
        data-testid="evolution_banner"
        style={{ fontSize: 13, color: colors.textSecondary, marginBottom: spacing.md, lineHeight: 1.6 }}
      >
        {t('selfcombat_evolution_subtitle', { name: pet_name })}
      </div>
      {directions.length === 0 ? (
        // 退化链数据缺失（leader_forms 为空）：引擎无方向数据，前端兜底默认进化
        <div data-testid="evolution_fallback" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 13, color: colors.textSecondary, lineHeight: 1.6 }}>
            {t('online_battle_evolution_fallback_hint')}
          </div>
          <button
            data-testid="evolution_fallback_btn"
            onClick={() => onSelect(side_idx, 0)}
            style={{
              width: '100%',
              padding: '10px 12px',
              borderRadius: borderRadius.r10,
              border: `1px solid ${colors.warning}`,
              background: tint(colors.warning, 10),
              color: colors.text,
              cursor: 'pointer',
              fontSize: 13,
            }}
          >
            {t('online_battle_evolution_fallback_confirm')}
          </button>
        </div>
      ) : (
        <div data-testid="evolution_list" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {directions.map((dir, i) => (
            <button
              key={i}
              data-testid={`evolution_${i}`}
              onClick={() => onSelect(side_idx, i)}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                padding: '10px 12px',
                borderRadius: borderRadius.lg,
                border: 'none',
                background: colors.surfaceSecondary,
                color: colors.text,
                cursor: 'pointer',
                fontSize: 13,
                textAlign: 'left',
              }}
            >
              {/* 信物图标（无资源时用进化方向名首字圆形兜底，对齐 Flutter _TokenIcon fallback） */}
              <span
                data-testid={`evolution_icon_${i}`}
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: '50%',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: `${colors.primary}1a`,
                  color: colors.primary,
                  fontWeight: 700,
                  fontSize: 18,
                  flexShrink: 0,
                }}
              >
                {dir.name[0] ?? '?'}
              </span>
              {/* 形态信息：形态名 + 特性名 + 属性标签（对齐 Flutter DevolutionStage 卡片） */}
              <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                <span style={{ fontWeight: 600 }}>{dir.name}</span>
                {dir.trait_name && (
                  <span data-testid={`evolution_trait_${i}`} style={{ fontSize: 11, color: colors.textTertiary }}>
                    {t('online_battle_evolution_trait', { trait: dir.trait_name })}
                  </span>
                )}
                {dir.types && dir.types.length > 0 && (
                  <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {dir.types.map((t) => (
                      <span
                        key={t}
                        data-testid={`evolution_type_${i}`}
                        style={{
                          fontSize: 10,
                          color: getTypeColor(t).color,
                          background: getTypeColor(t).background,
                          borderRadius: borderRadius.sm,
                          padding: '0 4px',
                          lineHeight: '16px',
                        }}
                      >
                        {elementTypeLabel(t)}
                      </span>
                    ))}
                  </span>
                )}
              </span>
              {/* 右箭头（对齐 Flutter Icons.chevron_right） */}
              <span style={{ color: colors.textTertiary, fontSize: 20 }}>›</span>
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}
