/**
 * 培养参数条（等级 1~60 + 突破星级 0~MAX + 成长等级）——伤害计算器专业版 / PVE
 * / 精灵配置编辑三处同源消费（2026-10-26 从 DamageCalculatorPage 抽出，L2-011）。
 *
 * 三轴互相独立（星级无等级门槛，1 级也能满星）；星级上限 / 成长上限常量真源 =
 * Rust `cultivationRules()`（经 wasm/TS 镜像消费，L1-018），禁止本组件硬编码。
 *
 * 成长等级绑定口径（2026-11-05 用户确认，CORR-LINEUP-014 链）：
 * [GROWTH_PER_STAGE × 星级, MAX_GROWTH_LEVEL]——下限 = 升星门槛（升到 N 星需成长
 * ≥ 10×N，N 为**星级** ≤ 5），上界 = 5 星满配 **50**：成长等级只跟星级走，
 * **觉醒不增加也不消耗成长**（觉醒只看材料），故觉醒档上下限与 5 星完全一致
 * （2026-11-06 用户口径 + 五宠实机样本；旧口径 10×stage / 上限 100 会导致觉醒后
 * 面板成长值翻倍，ADR-292 已修）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-008（令牌取 design-tokens）、L2-011（消除重复）
 */
import { useTranslation } from 'react-i18next';
import { Dropdown, colors, borderRadius } from '@loyshowdown/shared-ui';
import { cultivationRules } from '../../wasm/damageCore';
import { NumberInput } from './NumberInput';

/** 培养域规则（真源 Rust；wasm 未就绪时 TS 镜像兜底，值恒等）。 */
const RULES = cultivationRules();

/** 最高突破星级（0~MAX_STAGE，与等级完全解耦；真源现值 10）。 */
export const MAX_STAGE = RULES.max_breakthrough_stage;
/** 成长等级上限（= GROWTH_PER_STAGE × MAX_STAGE，真源现值 100）。 */
export const MAX_GROWTH = RULES.max_growth_level;
/** 每星级成长等级跨度（10）。 */
export const GROWTH_PER_STAGE = RULES.growth_level_per_stage;
/** 等级上限（60）。 */
export const MAX_LEVEL = RULES.pvp_level;
/** 个体倍率封顶口径（觉醒阶段公式个体倍率封顶在 5 星口径 ×6，ADR-290）。 */
export const IV_MULTIPLIER_STAGE_CAP = RULES.pvp_standard_stage;

/** 等级钳制（1~60；星级不受影响）。 */
export function clampCultivationLevel(level: number): number {
  return Math.max(1, Math.min(MAX_LEVEL, level || 1));
}

/** 星级钳制（0~MAX_STAGE）；成长等级下限同时跟随星级（升星门槛 10×星级），
 *  上界恒 MAX_GROWTH（成长可独立练满）。降星时旧成长值低于新下限必须下调，
 *  否则会出现 1 星 + 成长 50 的非法组合（升 N 星需成长 ≥ 10N 的镜像约束）。 */
export function applyCultivationStage(
  stage: number,
  currentGrowth: number,
): { stage: number; growth: number } {
  const st = Math.max(0, Math.min(MAX_STAGE, stage || 0));
  // 成长只跟星级走：觉醒档（stage > 5）的下限仍 = 5 星满配 50，不随觉醒抬升
  const floor = GROWTH_PER_STAGE * Math.min(st, IV_MULTIPLIER_STAGE_CAP);
  return {
    stage: st,
    growth: Math.max(floor, Math.min(MAX_GROWTH, currentGrowth || floor)),
  };
}

/** 成长等级钳制：[GROWTH_PER_STAGE×星级, MAX_GROWTH]。 */
export function clampCultivationGrowth(growth: number, stage: number): number {
  const floor = GROWTH_PER_STAGE * Math.min(stage, IV_MULTIPLIER_STAGE_CAP);
  return Math.max(floor, Math.min(MAX_GROWTH, growth || floor));
}

/** 培养参数三元组 */
export interface CultivationValue {
  level: number;
  stage: number;
  growth: number;
}

/** PVP 标准口径（真源 RULES：60 级 / 5 星 / 成长 50） */
export function pvpCultivation(): CultivationValue {
  return {
    level: RULES.pvp_level,
    stage: RULES.pvp_standard_stage,
    growth: GROWTH_PER_STAGE * RULES.pvp_standard_stage,
  };
}

export function CultivationBar({
  level,
  stage,
  growth,
  onLevel,
  onStage,
  onGrowth,
  compact = false,
}: {
  level: number;
  stage: number;
  growth: number;
  onLevel: (v: number) => void;
  onStage: (v: number) => void;
  onGrowth: (v: number) => void;
  /** compact = 配置编辑页用的窄间距变体（不显示成长值说明行） */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const growthMin = GROWTH_PER_STAGE * Math.min(stage, IV_MULTIPLIER_STAGE_CAP);
  // 星级/觉醒拆分口径（ADR-290 用户口径）：游戏内星级 0~5、觉醒 0~5（圆环）；
  // 引擎 stage = 星级 + 觉醒；5 星以下觉醒锁定 0。
  const star = Math.min(stage, IV_MULTIPLIER_STAGE_CAP);
  const awaken = Math.max(stage - IV_MULTIPLIER_STAGE_CAP, 0);
  const inputStyle: React.CSSProperties = {
    width: 64,
    padding: '4px 8px',
    borderRadius: borderRadius.r6,
    border: `1px solid ${colors.border}`,
    background: colors.surface,
    color: colors.text,
    fontSize: 13,
  };
  return (
    <div
      data-testid="cultivation_bar"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: compact ? 8 : 10,
        flexWrap: 'wrap',
        marginBottom: compact ? 0 : 8,
        fontSize: 12,
        color: colors.textSecondary,
      }}
    >
      <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        {t('calculator_cultivation_level')}
        <NumberInput
          value={level}
          min={1}
          max={MAX_LEVEL}
          onChange={onLevel}
          style={inputStyle}
          testId="cultivation_level_input"
          ariaLabel={t('calculator_cultivation_level')}
        />
      </label>
      <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        {t('calculator_star_label')}
        <Dropdown
          value={String(star)}
          options={Array.from({ length: IV_MULTIPLIER_STAGE_CAP + 1 }, (_, i) => ({
            value: String(i),
            label: t('calculator_star_option', { star: i }),
          }))}
          onChange={(v) => onStage(Number(v) || 0)}
          compact
          style={{ minWidth: 76 }}
          testId="cultivation_star_select"
        />
      </span>
      <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        {t('calculator_awaken_label')}
        <Dropdown
          value={String(awaken)}
          options={Array.from({ length: MAX_STAGE - IV_MULTIPLIER_STAGE_CAP + 1 }, (_, i) => ({
            value: String(i),
            label: t('calculator_awaken_option', { awaken: i }),
          }))}
          onChange={(v) => onStage(IV_MULTIPLIER_STAGE_CAP + (Number(v) || 0))}
          disabled={star < IV_MULTIPLIER_STAGE_CAP}
          compact
          style={{ minWidth: 76 }}
          testId="cultivation_awaken_select"
        />
      </span>
      <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        {t('calculator_growth_level')}
        <NumberInput
          value={growth}
          min={growthMin}
          max={MAX_GROWTH}
          onChange={onGrowth}
          style={inputStyle}
          testId="cultivation_growth_input"
          ariaLabel={t('calculator_growth_level')}
        />
      </label>
      {!compact && (
        <span>
          {t('calculator_cultivation_growth_note', {
            other: growth,
            hp: 2 * growth,
            ivMax: 10 * (Math.min(stage, IV_MULTIPLIER_STAGE_CAP) + 1),
          })}
        </span>
      )}
    </div>
  );
}
