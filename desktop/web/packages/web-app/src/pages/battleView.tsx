/**
 * 战斗观察区共享视图组件（左右互搏 / 本地 AI 对战 / 匹配对战复用）
 * 对齐 Flutter 战斗观察区：除基础状态外，统一渲染
 * 天气 / 自然回合 / 印记 / Buff / 状态效果 / 特性 / 技能 / 先制 / 萌化 / 形态等引擎运行时细节
 * 提取为共享组件，避免多页复制粘贴徽章/天气逻辑（L2-011）
 * 本模块仅含纯展示逻辑（L1-003），数据由 battleCore.ts 契约传入
 * ✅ 符合 L1-003（仅渲染）、L2-005（const 优先）、L2-011（防复制粘贴）
 * label map 双轨化（2026-09-10 BV）：label=简体中文兜底 + i18nKey，消费点 labelOf() 回退 label
 *（对齐 shared-ui typeColors 先例；本表中文值与 battleEventView 事件行同名 map 刻意不同，勿合并）
 */
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, battleState, spacing, animation, getTypeName, tint, PetAvatar, TypeIcon, borderRadius } from '@loyshowdown/shared-ui';
import type { BattlePetView, BattleSideView, BattleSnapshot } from '../wasm/battleCore';
import { petAvatarUrlByPetName } from '../data/petCatalog';
import { labelOf, type I18nLabelEntry } from '../components/battle/battleEventView';
// 双轨工具再出口：battleView 是各对战页/战斗组件取 labelOf 的既有聚合入口，消费方免跨层 import
export { labelOf, type I18nLabelEntry };
// ADR-336：卡片形态动效（左右互搏）——动作映射/残影/浮字与立绘舞台同源单点
import type { FloatSpec, HitTier, MotionAction } from '../components/battle/motion/battleMotionPlan';
import { spriteAnimationOf } from '../components/battle/motion/battleMotionCss';
import { BattleActionAura } from '../components/battle/motion/BattleActionAura';
import { BattleFloatLayer } from '../components/battle/motion/BattleFloatLayer';
import { useHpTrail } from '../components/battle/motion/useHpTrail';

/** 属性标签双轨（label 中文对齐 Rust damage_core ElementType::label；i18nKey 复用既有 type_name_* 18 键） */
export const TYPE_LABELS: Record<string, I18nLabelEntry> = {
  normal: { label: '普通', i18nKey: 'type_name_normal' }, grass: { label: '草', i18nKey: 'type_name_grass' }, fire: { label: '火', i18nKey: 'type_name_fire' }, water: { label: '水', i18nKey: 'type_name_water' }, light: { label: '光', i18nKey: 'type_name_light' }, ground: { label: '地', i18nKey: 'type_name_ground' },
  ice: { label: '冰', i18nKey: 'type_name_ice' }, dragon: { label: '龙', i18nKey: 'type_name_dragon' }, electric: { label: '电', i18nKey: 'type_name_electric' }, poison: { label: '毒', i18nKey: 'type_name_poison' }, bug: { label: '虫', i18nKey: 'type_name_bug' }, fighting: { label: '武', i18nKey: 'type_name_fighting' },
  flying: { label: '翼', i18nKey: 'type_name_flying' }, cute: { label: '萌', i18nKey: 'type_name_cute' }, ghost: { label: '幽', i18nKey: 'type_name_ghost' }, dark: { label: '恶', i18nKey: 'type_name_dark' }, machine: { label: '机械', i18nKey: 'type_name_machine' }, phantom: { label: '幻', i18nKey: 'type_name_phantom' },
};

/** 状态效果徽章颜色（按引擎类型，语义化；tokens.json v1.9 battleState 组，ADR-046 §五。
 *  parasite/paralysis 系 v1.9 裁定值：参考端无逐状态色，取 Android 值/低饱和档，
 *  详见 tokens.json 组说明） */
export const STATUS_COLORS: Record<string, string> = {
  poison: battleState.poison,
  burn: battleState.negative,
  freeze: battleState.freeze,
  parasite: battleState.parasite,
  stun: battleState.stun,
  paralysis: battleState.paralysis,
};

/** 增益/减益极性颜色（battleState 令牌；neutral 与 stun 同值系登记语义） */
export const POLARITY_COLORS: Record<string, string> = {
  positive: battleState.positive,
  negative: battleState.negative,
  permanent: colors.textTertiary,
  neutral: battleState.stun,
};

/** 天气标签双轨（i18nKey 复用既有 self_battle_weather_* 键，label 中文兜底；
 * 值域 = 引擎 weather_str 单源：none/snow/sandstorm/rain/thunder/dreamland，缺键时 labelOf 回落原始键） */
export const WEATHER_LABELS: Record<string, I18nLabelEntry> = {
  none: { label: '无天气', i18nKey: 'self_battle_weather_none' },
  snow: { label: '雪天', i18nKey: 'self_battle_weather_snow' },
  sandstorm: { label: '沙暴', i18nKey: 'self_battle_weather_sandstorm' },
  rain: { label: '雨天', i18nKey: 'self_battle_weather_rain' },
  thunder: { label: '雷鸣', i18nKey: 'self_battle_weather_thunder' },
  dreamland: { label: '霞光梦境', i18nKey: 'self_battle_weather_dreamland' },
};

/** 印记标签双轨（label = 官方印记名简称，对齐 DESC_NOTE_CONF/术语表；
 * 未命中回落英文标识。CORR-BATTLE-012：清除自造名） */
export const MARK_LABELS: Record<string, I18nLabelEntry> = {
  wet: { label: '湿润', i18nKey: 'battle_view_mark_wet' },
  dragon: { label: '龙噬', i18nKey: 'battle_view_mark_dragon' },
  charge: { label: '蓄势', i18nKey: 'battle_view_mark_charge' },
  wind: { label: '风起', i18nKey: 'battle_view_mark_wind' },
  electric: { label: '蓄电', i18nKey: 'battle_view_mark_electric' },
  photo: { label: '光合', i18nKey: 'battle_view_mark_photo' },
  attack: { label: '攻击', i18nKey: 'battle_view_mark_attack' },
  sprout: { label: '萌芽', i18nKey: 'battle_view_mark_sprout' },
  spirit: { label: '降灵', i18nKey: 'battle_view_mark_spirit' },
  slow: { label: '减速', i18nKey: 'battle_view_mark_slow' },
  meteor: { label: '星陨', i18nKey: 'battle_view_mark_meteor' },
  poison: { label: '中毒', i18nKey: 'battle_view_mark_poison' },
  thorn: { label: '棘刺', i18nKey: 'battle_view_mark_thorn' },
  electric_induction: { label: '引电', i18nKey: 'battle_view_mark_electric_induction' },
  dark_surge: { label: '暗涌', i18nKey: 'battle_view_mark_dark_surge' },
};

/** 奉献类型标签双轨（label 中文兜底；i18nKey 进 battle_view_devotion 模板的 {{label}} 槽） */
export const DEVOTION_LABELS: Record<string, I18nLabelEntry> = {
  doze: { label: '瞌睡', i18nKey: 'battle_view_devotion_doze' },
  fly_cut: { label: '飞切', i18nKey: 'battle_view_devotion_fly_cut' },
  cocoon: { label: '结茧', i18nKey: 'battle_view_devotion_cocoon' },
  bind: { label: '束缚', i18nKey: 'battle_view_devotion_bind' },
  swarm: { label: '群聚', i18nKey: 'battle_view_devotion_swarm' },
  // ADR-389：引擎新帧统一输出语义键（旧 fly_cut/swarm 仅历史回放兼容）。
  power: { label: '威力', i18nKey: 'battle_view_devotion_power' },
  combo: { label: '连击', i18nKey: 'battle_view_devotion_combo' },
};

/** 状态效果名词 + 增益/减益 + 先制 + 萌化徽章 */
export function PetBattleBadges({ pet }: { pet: BattlePetView }) {
  const { t } = useTranslation();
  const hasBattle = pet.status_effects.length > 0 || pet.buffs.length > 0 || pet.priority_delta !== 0 || pet.moe_stacks > 0;
  if (!hasBattle) return null;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
      {pet.status_effects.map((e, i) => (
        <span
          key={`st-${i}`}
          style={{
            fontSize: 11,
            color: '#fff',
            background: STATUS_COLORS[e.type] ?? colors.textSecondary,
            borderRadius: borderRadius.sm,
            padding: '1px 6px',
          }}
        >
          {e.type}×{e.stacks}
        </span>
      ))}
      {pet.buffs.map((b, i) => (
        <span
          key={`bf-${i}`}
          style={{
            fontSize: 11,
            color: '#fff',
            background: POLARITY_COLORS[b.polarity] ?? colors.textSecondary,
            borderRadius: borderRadius.sm,
            padding: '1px 6px',
          }}
        >
          {b.key}×{b.stacks}
        </span>
      ))}
      {pet.priority_delta !== 0 && (
        <span
          style={{
            fontSize: 11,
            color: colors.warning,
            borderRadius: borderRadius.sm,
            padding: '1px 6px',
            border: `1px solid ${colors.warning}`,
          }}
        >
          {t('battle_view_preemptive', { v: pet.priority_delta > 0 ? `+${pet.priority_delta}` : pet.priority_delta })}
        </span>
      )}
      {pet.moe_stacks > 0 && (
        <span
          style={{
            fontSize: 11,
            color: colors.textSecondary,
            borderRadius: borderRadius.sm,
            padding: '1px 6px',
            border: `1px solid ${colors.borderStrong}`,
          }}
        >
          {t('battle_view_moe_badge', { num: pet.moe_stacks })}
        </span>
      )}
    </div>
  );
}

/** 形态变化徽章（首领化 / 进化链 / 隐藏 / 伪装）
 * BK②：首领化判定补 retains_leader_traits（对齐 side_info_bar.dart:81-86「曾首领化后退阶
 * 仍保留首领特性」）。BattlePetView 类型未声明该字段且 wasm 本地局快照不导出（core/wasm/src/lib.rs
 * 精灵序列化无此键）——本地交叉类型防御性读取，恒 undefined 时行为与旧单字段判定一致。 */
export function PetTransformBadges({ pet }: { pet: BattlePetView }) {
  const { t } = useTranslation();
  const retainsLeaderTraits = (pet as BattlePetView & { retains_leader_traits?: boolean }).retains_leader_traits === true;
  const leaderTransformed = pet.is_leader_transformed || retainsLeaderTraits;
  if (!leaderTransformed && !pet.is_evolution_transformed && !pet.is_concealed && !pet.is_disguised) {
    return null;
  }
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
      {leaderTransformed && (
        <span style={{ fontSize: 11, color: colors.primary, borderRadius: borderRadius.sm, padding: '1px 6px', border: `1px solid ${colors.primary}` }}>
          {t('self_battle_leader_extra_skill')}
        </span>
      )}
      {pet.is_evolution_transformed && (
        <span style={{ fontSize: 11, color: colors.success, borderRadius: borderRadius.sm, padding: '1px 6px', border: `1px solid ${colors.success}` }}>
          {t('battle_view_evolution_chain')}
        </span>
      )}
      {pet.is_concealed && (
        <span style={{ fontSize: 11, color: colors.warning, borderRadius: borderRadius.sm, padding: '1px 6px', border: `1px solid ${colors.warning}` }}>
          {t('battle_view_concealed')}
        </span>
      )}
      {pet.is_disguised && (
        <span style={{ fontSize: 11, color: colors.textTertiary, borderRadius: borderRadius.sm, padding: '1px 6px', border: `1px solid ${colors.borderStrong}` }}>
          {t('battle_view_disguised')}
        </span>
      )}
    </div>
  );
}

/** 顶部横幅：自然回合 + 天气 + 剩余天气回合 */
export function WeatherBanner({ snapshot, testId }: { snapshot: BattleSnapshot; testId?: string }) {
  const { t } = useTranslation();
  const weather = labelOf(WEATHER_LABELS, snapshot.weather ?? 'none');
  return (
    <div
      data-testid={testId}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        marginTop: spacing.sm,
        padding: '8px 12px',
        borderRadius: borderRadius.r10,
        background: colors.surfaceSecondary,
        border: `1px solid ${colors.border}`,
        fontSize: 12,
        color: colors.textSecondary,
      }}
    >
      <span data-testid={`${testId ?? 'weather'}_round`}>{t('battle_view_natural_round', { num: snapshot.natural_round })}</span>
      <span style={{ color: colors.border }}>·</span>
      <span data-testid={`${testId ?? 'weather'}_value`}>{t('battle_view_weather_label', { weather })}</span>
      {snapshot.weather !== 'none' && snapshot.weather_turns > 0 && (
        <span style={{ color: colors.textTertiary }}>{t('battle_view_weather_left', { num: snapshot.weather_turns })}</span>
      )}
    </div>
  );
}

/** 单侧标记/奉献/共鸣信息行 */
export function SideMarkRow({ side, sideLabel }: { side: BattleSideView; sideLabel: string }) {
  const { t } = useTranslation();
  const markChip = (mark: { type: string; stacks: number } | null) =>
    mark ? (
      <span
        style={{
          fontSize: 11,
          color: colors.text,
          borderRadius: borderRadius.sm,
          padding: '1px 6px',
          border: `1px solid ${colors.borderStrong}`,
        }}
      >
        {labelOf(MARK_LABELS, mark.type)}×{mark.stacks}
      </span>
    ) : null;
  const devotionKeys = Object.keys(side.devotions ?? {});
  const markChips = [
    markChip(side.pos_mark),
    markChip(side.neg_mark),
    ...(side.extra_pos_marks ?? []).map((m) => markChip(m)),
    ...(side.extra_neg_marks ?? []).map((m) => markChip(m)),
  ].filter(Boolean);
  const hasInfo = side.resonance_uses_left > 0 || side.resonance_cooldown > 0 || markChips.length > 0 || devotionKeys.length > 0;
  if (!hasInfo) return null;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
      {markChips}
      {devotionKeys.map((k) => (
        <span
          key={k}
          style={{ fontSize: 11, color: colors.primary, borderRadius: borderRadius.sm, padding: '1px 6px', border: `1px solid ${colors.primary}` }}
        >
          {t('battle_view_devotion', { label: labelOf(DEVOTION_LABELS, k), num: side.devotions[k] })}
        </span>
      ))}
      {side.resonance_uses_left > 0 && (
        <span style={{ fontSize: 11, color: colors.textTertiary, borderRadius: borderRadius.sm, padding: '1px 6px', border: `1px solid ${colors.borderStrong}` }}>
          {t('battle_view_resonance_left', { num: side.resonance_uses_left })}
        </span>
      )}
      {side.resonance_cooldown > 0 && (
        <span style={{ fontSize: 11, color: colors.textTertiary, borderRadius: borderRadius.sm, padding: '1px 6px', border: `1px solid ${colors.borderStrong}` }}>
          {t('battle_view_resonance_cooldown', { num: side.resonance_cooldown })}
        </span>
      )}
      <span data-testid={`${sideLabel}_side_info`} style={{ display: 'none' }} />
    </div>
  );
}

/** 基础信息行：等级 / 性格 / 特性 / 技能 */
export function PetMetaLine({ pet }: { pet: BattlePetView }) {
  const { t } = useTranslation();
  const traitBuffEntries = Object.entries(pet.trait_buffs ?? {});
  return (
    <div style={{ fontSize: 11, color: colors.textTertiary, display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4, alignItems: 'center' }}>
      {/* 属性标签（对齐 Flutter 精灵类型 TypeChip；标签走 type_name_* i18n 键） */}
      {pet.types.map((tp) => (
        <span
          key={tp}
          data-testid="pet_type_chip"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10 }}
        >
          <TypeIcon type={tp} size={14} />
          {getTypeName(t, tp)}
        </span>
      ))}
      <span data-testid="pet_level">Lv.{pet.level}</span>
      {pet.nature_name && <span>{t('battle_view_nature', { name: pet.nature_name })}</span>}
      {pet.trait_name && <span>{t('battle_view_trait', { name: pet.trait_name })}</span>}
      {/* 特性增益标签（正增益绿 / 负增益红，对齐 Flutter TraitBuffsChip）：
          有引擎给的规范文本时直出（如「专注力 物攻+100%」），否则回退「名称+层数」。 */}
      {traitBuffEntries.map(([k, v]) => (
        <span key={k} data-testid="pet_trait_buff" style={{ color: v >= 0 ? colors.success : colors.error, fontWeight: 600 }}>
          {k}
          {pet.trait_buff_labels?.[k] ?? `${v >= 0 ? '+' : ''}${v}`}
        </span>
      ))}
    </div>
  );
}

/**
 * 当前出战精灵大卡（对齐 Flutter _buildPetCard：名称 / 属性 / 特性 + HP + 能量 + 增益减益 chips）
 * 提取为共享组件，供各对战场景复用（L2-011 防复制粘贴）
 *
 * 卡片形态动效（ADR-336 · 2026-11-11，左右互搏消费）：动作/闪白/浮字/HP 残影与立绘舞台
 * 共用同一套映射与令牌（spriteAnimationOf / useHpTrail / BattleFloatLayer）——
 * 卡片没有立绘舞台，但「谁在出手、谁挨打、掉了多少」的读数语义不变。
 * 不传 motion* props 时行为与旧版完全一致（其他消费方零影响）。
 */
export function PetBattleCard({
  pet,
  sideLabel,
  accent,
  homeBadge = false,
  motionAction,
  motionActionOrder,
  motionActionDurationMs,
  motionSlowAtMs,
  motionSlowFactor,
  motionFlash,
  motionFlashOrder,
  motionFlashDurationMs,
  motionFloats,
  motionFloatDurationMs,
  facing = 'left',
}: {
  pet: BattlePetView;
  sideLabel: string;
  accent: string;
  /** 主场徽章（对齐 Flutter 精灵卡「主/客场」小徽章） */
  homeBadge?: boolean;
  /** 当前动作（由页面经 useBattleMotion 下发；缺省 = 静止） */
  motionAction?: MotionAction | null;
  /** 动作序号（同动作连播时重启慢放 effect） */
  motionActionOrder?: number;
  /** 动作基准时长（已按回放倍速缩放；缺省 = 令牌原值） */
  motionActionDurationMs?: number;
  /** 应对编排慢放（ADR-373）：动作开始后 slowAtMs 处调到 slowFactor */
  motionSlowAtMs?: number;
  motionSlowFactor?: number;
  /** 受击闪白分级（缺省 = 不闪） */
  motionFlash?: HitTier | null;
  /** 闪白序号（同分级连闪重启） */
  motionFlashOrder?: number;
  /** 闪白时长（已按回放倍速缩放；缺省 = 令牌原值） */
  motionFlashDurationMs?: number;
  /** 本侧浮字（页面按侧过滤后的 activeFloats） */
  motionFloats?: FloatSpec[];
  /** 浮字驻留时长（已按回放倍速缩放） */
  motionFloatDurationMs?: number;
  /** 卡片站在屏幕哪一侧（left = 我方朝右冲；right = 敌方朝左冲） */
  facing?: 'left' | 'right';
}) {
  const { t } = useTranslation();
  const hpPct = Math.max(0, Math.min(100, (pet.hp / pet.max_hp) * 100));
  const hpColor = hpPct > 50 ? colors.success : hpPct > 20 ? colors.warning : colors.error;
  // HP 残影（ADR-336）：与信息栏同口径（hpTrailDuration 慢速收回）；reduced-motion 自动禁用。
  const { trail: hpTrail, lagging: hpTrailLagging } = useHpTrail(hpPct / 100);
  const anim = spriteAnimationOf(motionAction, facing);
  const animDuration = motionActionDurationMs != null ? `${motionActionDurationMs}ms` : (anim?.duration ?? null);
  const flashDuration =
    motionFlashDurationMs != null ? `${motionFlashDurationMs}ms` : animation.battle.flashDuration;
  const cardRef = useRef<HTMLDivElement | null>(null);
  // 应对编排慢放（ADR-373）：与立绘舞台同口径，卡片动画中途调 playbackRate。
  useEffect(() => {
    const el = cardRef.current;
    if (!el || !motionAction || motionSlowAtMs == null || motionSlowFactor == null) return undefined;
    const timer = window.setTimeout(() => {
      el.getAnimations().forEach((a) => {
        // 只慢放卡片自身的动作动画；卡片内光环/闪白不跟着变慢。
        const target = (a.effect as KeyframeEffect | null)?.target;
        if (target === el) a.playbackRate = motionSlowFactor;
      });
    }, motionSlowAtMs);
    return () => window.clearTimeout(timer);
  }, [motionAction, motionActionOrder, motionSlowAtMs, motionSlowFactor]);
  return (
    <div
      ref={cardRef}
      data-motion={motionAction ?? undefined}
      data-motion-order={motionActionOrder ?? undefined}
      style={{
        position: 'relative',
        background: colors.surfaceSecondaryStrong,
        borderRadius: borderRadius.lg,
        border: `1px solid ${colors.border}`,
        padding: 12,
        marginBottom: spacing.sm,
        animation: anim && animDuration ? `${anim.name} ${animDuration} ${animation.easing}` : undefined,
      }}
    >
      {/* 自施动作淡色光环（ADR-373；不含应对金环/标签） */}
      <BattleActionAura
        key={`${motionAction ?? 'idle'}-${motionActionOrder ?? 0}`}
        action={motionAction}
        token={motionActionOrder}
        durationMs={motionActionDurationMs}
      />
      {/* 受击闪白（克制/应对更亮，量级是信息；与立绘闪白同 keyframes/令牌） */}
      {motionFlash && (
        <span
          key={motionFlashOrder ?? motionFlash}
          data-testid="pet_card_flash"
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: borderRadius.lg,
            pointerEvents: 'none',
            background: '#FFFFFF',
            opacity: motionFlash === 'super' || motionFlash === 'counter' ? 0.55 : motionFlash === 'resist' ? 0.18 : 0.35,
            animation: `loyBattleFlash ${flashDuration} ${animation.easing}`,
          }}
        />
      )}
      {/* 名称 + 能量 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: accent }}>
          {/* 主场/客场徽章（对齐 Flutter：主/客场高亮） */}
          <span
            data-testid="home_badge"
            style={{
              fontSize: 10,
              fontWeight: 700,
              color: homeBadge ? accent : colors.textTertiary,
              background: homeBadge ? tint(accent, 10) : colors.surfaceSecondary,
              borderRadius: borderRadius.sm,
              padding: '0 4px',
              marginRight: 6,
            }}
          >
            {homeBadge ? t('battle_view_home') : t('battle_view_away')}
          </span>
          {sideLabel} · {pet.name}
          {pet.fainted && <span style={{ color: colors.error, marginLeft: 6 }}>{t('battle_view_fainted_paren')}</span>}
        </span>
        <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('battle_view_energy', { num: pet.energy, cap: pet.energy_cap })}</span>
      </div>
      {/* 属性 · 特性 */}
      <PetMetaLine pet={pet} />
      {/* HP（含残影：白段滞后收缩；主条按令牌时长过渡，替代旧裸值 `width 0.3s`） */}
      <div style={{ height: 8, borderRadius: borderRadius.sm, background: colors.border, overflow: 'hidden', position: 'relative', marginTop: 6, marginBottom: 4 }}>
        {hpTrailLagging && (
          <div
            className="loy-hp-trail"
            style={{
              position: 'absolute',
              inset: 0,
              width: `${hpTrail * 100}%`,
              background: '#FFFFFF',
              opacity: 0.55,
              transition: `width ${animation.battle.hpTrailDuration} ${animation.easing}`,
            }}
          />
        )}
        <div style={{ position: 'absolute', inset: 0, width: `${hpPct}%`, background: hpColor, transition: `width ${animation.durationNormal}` }} />
      </div>
      <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 2 }}>
        {t('battle_view_hp_percent', { hp: pet.hp, max: pet.max_hp, pct: Math.round(hpPct) })}
      </div>
      {/* 状态 / 增益减益 / 星陨印记 / 形态徽章 */}
      <PetBattleBadges pet={pet} />
      <PetTransformBadges pet={pet} />
      {/* 计划驱动浮字（本侧；与横幅同刻出现，按 floatDuration 驻留） */}
      {motionFloats && motionFloats.length > 0 && (
        <BattleFloatLayer active={motionFloats} durationMs={motionFloatDurationMs} />
      )}
    </div>
  );
}

/**
 * 场上阵容紧凑条：单方 6 槽位（头像 + 名字 + 存活 + 当前出战高亮）
 * 对齐 Flutter TeamAliveIndicator + 换人 ChoiceChip 的展示密度：
 * 对阵双方精灵以紧凑槽位固定展示（而非平铺大卡），当前出战槽以 accent 色边框高亮
 * @param selectedIndex 可选：额外高亮一个槽位（如换人目标）
 * @param onSlotClick 可选：点击存活且非当前出战的槽位触发（如快捷选择换人目标）
 */
export function RosterBar({
  side,
  sideLabel,
  accent,
  selectedIndex = null,
  onSlotClick,
}: {
  side: BattleSideView;
  sideLabel: string;
  accent: string;
  selectedIndex?: number | null;
  onSlotClick?: (pet: BattlePetView, index: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div data-testid={`${sideLabel}_roster`} style={{ display: 'flex', gap: spacing.xs, flexWrap: 'wrap' }}>
      {side.pets.map((p, i) => {
        const isCurrent = i === side.current_idx;
        const isSelected = i === selectedIndex;
        const clickable = Boolean(onSlotClick) && !p.fainted && !isCurrent;
        return (
          <button
            key={p.instance_id}
            data-testid={`${sideLabel}_roster_slot_${i}`}
            onClick={onSlotClick && clickable ? () => onSlotClick(p, i) : undefined}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 2,
              width: 64,
              padding: 6,
              borderRadius: borderRadius.r10,
              border: isSelected || isCurrent ? `2px solid ${accent}` : `1px solid ${colors.border}`,
              background: isSelected || isCurrent ? tint(accent, 9) : colors.surfaceSecondaryStrong,
              cursor: clickable ? 'pointer' : 'default',
              opacity: p.fainted ? 0.5 : 1,
            }}
          >
            <PetAvatar name={p.name} size={36} src={petAvatarUrlByPetName(p.name) ?? undefined} />
            <span
              style={{
                fontSize: 10,
                color: colors.textSecondary,
                textAlign: 'center',
                maxWidth: '100%',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {p.name}
            </span>
            <span style={{ fontSize: 10, fontWeight: 600, color: p.fainted ? colors.textTertiary : colors.textSecondary }}>
              {p.fainted ? t('battle_view_fainted') : isCurrent ? t('battle_view_in_battle') : `HP ${p.hp}`}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ──────────────────────────────────────────────
// 回合事件检测（强制换人 / 首领化 / 阵亡）
// ──────────────────────────────────────────────

/** 回合关键事件类型（对齐 Flutter 暂停 banner / 换人弹窗的信息语义） */
export type TurnEventKind = 'switch' | 'evolution' | 'faint';

/** 回合关键事件（从引擎新增日志解析，供 UI 横幅展示） */
export interface TurnEvent {
  text: string;
  kind: TurnEventKind;
}

/**
 * 从「本回合新增日志」中检测关键事件：
 * - 强制换人（脱离战场 / 换人）：WASM 引擎自动选第一个存活替补（对齐 Flutter 换人弹窗信息）
 * - 首领化：分支进化（has_branch_evolution）会暂停弹窗选方向；无退化链数据时引擎自动首领化（对齐 Flutter 进化方向弹窗信息）
 * - 阵亡：引擎判负前提示
 */
export function detectTurnEvents(newLog: string[]): TurnEvent[] {
  const events: TurnEvent[] = [];
  for (const raw of newLog) {
    const line = raw.trim();
    if (!line) continue;
    if (line.includes('脱离战场')) events.push({ text: line, kind: 'switch' });
    else if (line.includes('触发首领化') || line.includes('进化之力')) events.push({ text: line, kind: 'evolution' });
    else if (line.includes('换人: ')) events.push({ text: line, kind: 'switch' });
    else if (line.includes('阵亡')) events.push({ text: line, kind: 'faint' });
  }
  return events;
}
