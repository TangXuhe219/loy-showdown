/**
 * 队伍状态总览 sheet（B13 · 对齐 Flutter battle_feature team_status_sheet.dart）。
 *
 * 双方 6 只精灵 HP/状态总览：头像位（属性图标 + 名字首字）+ 名字 + 能量 + 血条 +
 * 阵亡标签 + 当前出战标记；点击存活精灵回调 onViewPet（父级关闭本 sheet 后打开
 * InfoPanel 详情，对齐 Flutter onViewDetail 流程）。我方血条显示精确值，敌方显示
 * 百分比（对齐 Flutter「敌方展示剩余血量百分比」的用户确认语义）。
 *
 * 入口：BattlePrimitives.BenchRow 点击（OnlineBattlePage 双方后备行）。
 */
import { colors, spacing, tint, Modal, TypeIcon, battleState, borderRadius } from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';
import { TYPE_LABELS, labelOf } from '../../pages/battleView';

/** 队伍状态条目（WsPet / BattlePetView 的最小公共投影） */
export interface TeamStatusPet {
  id: string;
  name: string;
  hp: number;
  maxHp: number;
  energy: number;
  energyCap: number | null;
  types: string[];
  fainted: boolean;
  /** 是否当前出战（左上角 ✓ 标记） */
  isCurrent?: boolean;
}

// 分档色来源：tokens.json v1.8 battleState（positive/stun/negative）
function hpColor(fraction: number): string {
  if (fraction > 0.5) return battleState.positive;
  if (fraction > 0.2) return battleState.stun;
  return battleState.negative;
}

export default function TeamStatusSheet({
  open,
  onClose,
  title,
  pets,
  isEnemy,
  onViewPet,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  /** sheet 标题（我方队伍状态 / 敌方队伍状态） */
  title: string;
  pets: TeamStatusPet[];
  /** 敌方血量只显示百分比（对齐 Flutter showText=!isEnemy 语义） */
  isEnemy: boolean;
  /** 点击存活精灵（父级关闭本 sheet → 打开精灵详情 InfoPanel） */
  onViewPet?: (pet: TeamStatusPet) => void;
  testId?: string;
}) {
  const { t } = useTranslation();
  if (!open) return null;
  const alive = pets.filter((p) => !p.fainted).length;

  return (
    <Modal open={open} onClose={onClose} title={title} maxWidth={460} variant="bottom-sheet">
      <div data-testid={testId} style={{ maxHeight: '60vh', overflow: 'auto', padding: `${spacing.sm}px 0` }}>
        {/* 头部存活计数（对齐 Flutter header「存活 x/y」） */}
        <div style={{ fontSize: 12, color: colors.textSecondary, textAlign: 'right', padding: '0 4px 6px' }}>
          {t('online_battle_team_status_alive', { alive, total: pets.length })}
        </div>
        {pets.map((p) => {
          const fraction = p.maxHp > 0 ? Math.max(0, Math.min(1, p.hp / p.maxHp)) : 0;
          const hpPercent = Math.round(fraction * 100);
          const clickable = Boolean(onViewPet) && !p.fainted;
          return (
            <button
              key={p.id}
              data-testid={`team_status_${p.id}`}
              onClick={() => clickable && onViewPet?.(p)}
              disabled={!clickable}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '10px 12px',
                marginBottom: 8,
                borderRadius: borderRadius.r10,
                border: `1.5px solid ${p.isCurrent ? (isEnemy ? colors.error : colors.primary) : colors.border}`,
                background: colors.surfaceSecondary,
                color: colors.text,
                cursor: clickable ? 'pointer' : 'default',
                textAlign: 'left',
                opacity: p.fainted ? 0.6 : 1,
              }}
            >
              {/* 左侧头像位：名字首字 + 右下角属性图标（对齐 Flutter 头像 + TypeIcon 角标） */}
              <span style={{ position: 'relative', flexShrink: 0, width: 44, height: 44 }}>
                <span
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: borderRadius.r10,
                    background: isEnemy ? tint(colors.error, 12) : tint(colors.primary, 12),
                    color: isEnemy ? colors.error : colors.primary,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 18,
                    fontWeight: 700,
                  }}
                >
                  {p.name.slice(0, 1)}
                </span>
                {p.types[0] && (
                  <span style={{ position: 'absolute', right: -4, bottom: -4, background: '#fff', borderRadius: '50%', padding: 1, border: `1px solid ${colors.border}` }}> 
                    <TypeIcon type={p.types[0]} size={14} />
                  </span>
                )}
                {p.isCurrent && (
                  <span
                    style={{
                      position: 'absolute',
                      left: -4,
                      top: -4,
                      width: 14,
                      height: 14,
                      borderRadius: '50%',
                      background: isEnemy ? colors.error : colors.primary,
                      color: '#fff',
                      fontSize: 10,
                      lineHeight: '14px',
                      textAlign: 'center',
                      border: `1.5px solid #fff`,
                    }}
                  >
                    ✓
                  </span>
                )}
              </span>
              {/* 右侧：名字 + 能量 + 阵亡标签 / 血条 */}
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 14, fontWeight: 700, color: p.fainted ? colors.textTertiary : colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {p.name}
                  </span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#f9a825' }}>
                    ⭐ {p.energy}
                    {p.energyCap != null ? `/${p.energyCap}` : ''}
                  </span>
                  {p.fainted && (
                    // 阵亡徽章迁语义色（会话AZ）：原 #8B0000 暗红静态值逐字对齐 Flutter
                    // team_status_sheet.dart:233，暗色下沉闷且无主题语义，改 error 档随主题切换
                    <span style={{ fontSize: 10, color: '#fff', background: colors.error, borderRadius: borderRadius.sm, padding: '1px 6px', fontWeight: 700 }}>{t('online_battle_team_status_fainted')}</span> 
                  )}
                </span>
                <span style={{ display: 'block', marginTop: 6, width: '100%', height: 6, borderRadius: borderRadius.sm, background: `${hpColor(fraction)}55`, overflow: 'hidden' }}>
                  <span style={{ display: 'block', width: `${fraction * 100}%`, height: '100%', background: p.fainted ? colors.textTertiary : hpColor(fraction) }} />
                </span>
                {/* 我方精确 HP / 敌方百分比（对齐 Flutter HpBar showText=!isEnemy） */}
                <span style={{ display: 'block', marginTop: 3, fontSize: 11, color: colors.textSecondary, fontWeight: 600 }}>
                  {isEnemy ? `${hpPercent}%` : `HP ${Math.max(0, p.hp)}/${p.maxHp}`}
                </span>
                {/* 属性小字（Web 侧补充：TypeIcon 已在头像角标，此处只列第二属性中文名防丢信息） */}
                {p.types[1] && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginTop: 2, fontSize: 10, color: colors.textTertiary }}>
                    <TypeIcon type={p.types[1]} size={11} />
                    {labelOf(TYPE_LABELS, p.types[1])}
                  </span>
                )}
              </span>
              {clickable && <span style={{ fontSize: 16, color: colors.borderStrong, flexShrink: 0 }}>›</span>}
            </button>
          );
        })}
      </div>
    </Modal>
  );
}
