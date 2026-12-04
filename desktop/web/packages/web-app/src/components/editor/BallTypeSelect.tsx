/**
 * 咕噜球选择器（「契约的形状」特性精灵专属配置项）。
 *
 * 2026-10-15 自 TeamEditPage 内联块抽取为共享组件（L2-011 禁止复制粘贴）：
 * 队伍编辑页槽位编辑面板与选秀反制配置卡（ADR-113 §2.1「咕噜球全开放」承诺，
 * 此前选秀侧缺失）共用同一实现。实际实现效果：
 * - 家族无「契约的形状」特性 → 整块不渲染（引擎仅该特性消费 ball_type，
 *   其余精灵恒 null——对齐 Flutter _buildBallSelector 显隐口径）；
 * - 选项 = 未指定 + 14 种咕噜球（label：效果 组合展示，对齐 Flutter BallType 15 种）；
 * - 值语义 = BallType 枚举名字符串（'normal'/'king'/…；空串 = 未指定 → 存 null）。
 *
 * 分层：components 层纯渲染（L1-003）；特性判定 [hasBallTypeTrait] 为图鉴域
 * 纯谓词，随本组件导出供调用方复用。
 */
import { useTranslation } from 'react-i18next';
import { Dropdown, colors, spacing } from '@loyshowdown/shared-ui';
import type { PetFamily } from '../../data/petCatalog';
import { normalizeBallTypeKey } from '../../data/petBuildBalls';

/** 家族是否拥有「契约的形状」特性（需显示咕噜球选择） */
export function hasBallTypeTrait(family: PetFamily | null | undefined): boolean {
  if (!family) return false;
  return family.forms.some((f) => f.trait?.name === '契约的形状');
}

/** 咕噜球（对齐 Flutter BallType 15 种，none 不展示；UI 组合 label：效果名） */
function getBallTypes(t: (key: string) => string): Array<{ value: string; label: string; effect: string }> {
  return [
    { value: 'normal', label: t('team_edit_ball_normal'), effect: t('team_edit_ball_normal_effect') },
    { value: 'advanced', label: t('team_edit_ball_advanced'), effect: t('team_edit_ball_advanced_effect') },
    { value: 'king', label: t('team_edit_ball_king'), effect: t('team_edit_ball_king_effect') },
    { value: 'beautiful', label: t('team_edit_ball_beautiful'), effect: t('team_edit_ball_beautiful_effect') },
    { value: 'thermo', label: t('team_edit_ball_thermo'), effect: t('team_edit_ball_thermo_effect') },
    { value: 'photo', label: t('team_edit_ball_photo'), effect: t('team_edit_ball_photo_effect') },
    { value: 'net', label: t('team_edit_ball_net'), effect: t('team_edit_ball_net_effect') },
    { value: 'insulated', label: t('team_edit_ball_insulated'), effect: t('team_edit_ball_insulated_effect') },
    { value: 'sandWashing', label: t('team_edit_ball_sand_washing'), effect: t('team_edit_ball_sand_washing_effect') },
    { value: 'transform', label: t('team_edit_ball_transform'), effect: t('team_edit_ball_transform_effect') },
    { value: 'darkStar', label: t('team_edit_ball_dark_star'), effect: t('team_edit_ball_dark_star_effect') },
    { value: 'bellicose', label: t('team_edit_ball_bellicose'), effect: t('team_edit_ball_bellicose_effect') },
    { value: 'lightCatching', label: t('team_edit_ball_light_catching'), effect: t('team_edit_ball_light_catching_effect') },
    { value: 'prism', label: t('team_edit_ball_prism'), effect: t('team_edit_ball_prism_effect') },
  ];
}

export function BallTypeSelect({
  family,
  value,
  onChange,
}: {
  /** 所属家族（内部按「契约的形状」特性自门控；无特性返回 null 不占位） */
  family: PetFamily | null | undefined;
  /** BallType 枚举名字符串（'' = 未指定） */
  value: string | null;
  onChange: (ballType: string) => void;
}) {
  const { t } = useTranslation();
  if (!hasBallTypeTrait(family)) return null;
  return (
    <div style={{ marginTop: spacing.md }}>
      <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('team_edit_gulu_ball')}</div>
      <div style={{ fontSize: 11, color: colors.textSecondary, marginBottom: 6 }}>{t('team_edit_gulu_ball_desc')}</div>
      <Dropdown
        value={normalizeBallTypeKey(value) ?? ''}
        options={[
          { value: '', label: t('team_edit_ball_unspecified') },
          ...getBallTypes(t).map((b) => ({ value: b.value, label: `${b.label}：${b.effect}` })),
        ]}
        onChange={onChange}
        style={{ width: '100%' }}
      />
    </div>
  );
}

export default BallTypeSelect;
