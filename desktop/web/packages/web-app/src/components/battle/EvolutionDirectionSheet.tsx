/**
 * 在线对战 · 分支进化方向选择 sheet（B11 · 对齐 Flutter evolution_direction_dialog.dart）
 *
 * 展示时机：服务端 evt_await_evolution_direction 下发 directions 后强制选择
 * （barrierDismissible=false 语义：必须选方向才能继续对局）。
 * 每个方向卡片：方向名首字圆形图标（信物图标 Web 无资源，兜底对齐 Flutter _TokenIcon fallback）
 * + 形态名 + 特性名 + 右箭头。
 * 会话AV（P3）：两步确认（对齐 evolution_direction_sheet.dart:96-122——点选高亮
 * _selectedIndex → 底部「确认」FilledButton 提交；不可逆选择补确认步）。
 * 数据契约：在线协议 directions 仅 {name, trait_name}（无 types/信物图标路径），
 * 不造数据只渲染这两项；方向列表为空（退化链数据缺失）→ 兜底「确认进化」走默认方向 0，
 * 对齐本地 AI 页 EvolutionDirectionModal 的健壮兜底（比 Flutter 空方向死锁更健壮）。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, tint, Modal, borderRadius } from '@loyshowdown/shared-ui';

/** 服务端 evt_await_evolution_direction.directions 条目（对齐 battleWs 契约） */
export interface EvolutionDirection {
  name: string;
  trait_name: string | null;
}

export default function EvolutionDirectionSheet({
  open,
  directions,
  onPick,
}: {
  open: boolean;
  directions: EvolutionDirection[];
  /** 玩家选择方向后回调（索引即 req_choose_evolution_direction.direction_index） */
  onPick: (index: number) => void;
}) {
  const { t } = useTranslation();
  // 会话AV（P3）：两步确认选中态（open 重开时复位）
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  useEffect(() => {
    if (open) setSelectedIdx(null);
  }, [open]);
  if (!open) return null;
  return (
    <Modal open onClose={() => {}} title={t('online_battle_evolution_title')} maxWidth={400} variant="bottom-sheet">
      {/* 副标题（对齐 Flutter：提示触发了进化之力） */}
      <div style={{ fontSize: 13, color: colors.textSecondary, marginBottom: spacing.md, lineHeight: 1.6 }}>
        {t('online_battle_evolution_subtitle')}
      </div>
      {directions.length === 0 ? (
        // 方向数据缺失：兜底默认方向 0（防强制选择死锁）
        <div data-testid="online_evo_fallback" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 13, color: colors.textSecondary, lineHeight: 1.6 }}>
            {t('online_battle_evolution_fallback_hint')}
          </div>
          <button
            data-testid="online_evo_fallback_btn"
            onClick={() => onPick(0)}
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
        <>
          <div data-testid="online_evo_list" style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '50vh', overflow: 'auto' }}>
            {directions.map((dir, i) => {
              const selected = selectedIdx === i;
              return (
                <button
                  key={`${dir.name}-${i}`}
                  data-testid={`online_evo_dir_${i}`}
                  // 点选仅高亮（对齐 _EvolutionDirectionCard onTap → setState(_selectedIndex)），提交走底部确认
                  onClick={() => setSelectedIdx(i)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: '10px 12px',
                    borderRadius: borderRadius.lg,
                    border: selected ? `2px solid ${colors.primary}` : 'none',
                    background: selected ? tint(colors.primary, 8) : colors.surfaceSecondary,
                    color: colors.text,
                    cursor: 'pointer',
                    fontSize: 13,
                    textAlign: 'left',
                  }}
                >
                  {/* 信物图标兜底：方向名首字圆形（对齐 Flutter _TokenIcon fallback） */}
                  <span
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
                    {(dir.name ?? '?')[0] ?? '?'}
                  </span>
                  <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                    <span style={{ fontWeight: 600 }}>{dir.name}</span>
                    {dir.trait_name ? (
                      <span style={{ fontSize: 11, color: colors.textTertiary }}>
                        {t('online_battle_evolution_trait', { trait: dir.trait_name })}
                      </span>
                    ) : null}
                  </span>
                  {/* 选中态勾标（对齐高亮选中语义） */}
                  <span style={{ color: selected ? colors.primary : colors.textTertiary, fontSize: 16, flexShrink: 0 }}>
                    {selected ? '✓' : '›'}
                  </span>
                </button>
              );
            })}
          </div>
          {/* 底部确认按钮（对齐 evolution_direction_sheet.dart:113-122 FilledButton，
              未选中禁用；不可逆进化选择补确认步） */}
          <button
            data-testid="online_evo_confirm"
            disabled={selectedIdx == null}
            onClick={() => selectedIdx != null && onPick(selectedIdx)}
            style={{
              width: '100%',
              marginTop: spacing.md,
              padding: '12px 0',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: '#fff',
              fontWeight: 600,
              fontSize: 15,
              cursor: selectedIdx != null ? 'pointer' : 'not-allowed',
              opacity: selectedIdx != null ? 1 : 0.5,
            }}
          >
            {t('online_battle_evolution_confirm')}
          </button>
        </>
      )}
    </Modal>
  );
}
