// @theme-fixed: 战斗域固定视觉语言（血条/伤害描边字/天气与技能图标），不随应用主题；主题相关取色仍走 colors.*（ADR-274 §9.12）
/**
 * 对战页（人人匹配 UI 集 · 三模式共用沉浸式布局；ADR-053 AD-5）
 *
 * 参考端形态：`battle_feature/lib/src/ui/pages/battle_page.dart`
 * - 竖屏：敌方信息栏 → 场地 → 我方信息栏 → 行动面板
 * - 横屏：左列（我方信息栏 + 场地 + 行动面板 flex3）/ 右列（敌方信息栏 flex2）
 * - 场地内：渐变 + 椭圆网格 + 双方立绘 + 回合徽章 + 天气 + 印记/状态 chips +
 *   回合结束按钮 + 伤害浮字 + **中央信息面板（in-field，点立绘/头像打开，点场地空白关闭）**
 * - 双方信息栏：立绘头像（可点击开详情）+ 名字 + 属性 + 血脉/首领徽章 + 特性 + HP 条 +
 *   能量胶囊 + 队伍状态点行 + 增减益/异常 chips
 *
 * 数据以 `StagePet` / `StageSide` 为契约（各页面自行适配 WS / WASM 两种来源），
 * 三模式（AI / 在线 / 房间）共用本组件，差异走 props。
 * ✅ 符合 L1-002、L1-003、L1-010、L1-011、L1-016、L2-011、L2-018、ADR-053
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, tint, TypeIcon, borderRadius, animation } from '@loyshowdown/shared-ui';
import type { HitTier, MotionAction } from './motion/battleMotionPlan';
import { spriteAnimationOf } from './motion/battleMotionCss';
import { BattleActionAura } from './motion/BattleActionAura';
import { BattleMotionStyle } from './motion/BattleMotionStyle';
import { useHpTrail } from './motion/useHpTrail';
import { usePrefersReducedMotion } from './motion/usePrefersReducedMotion';
import { BloodlineBadge } from './BloodlineBadge';
import { StatusIconRow } from './StatusIconRow';
import { TYPE_LABELS, labelOf } from '../../pages/battleView';
import { petHeadUrlByPetName, spriteThumbUrlByPetName } from '../../data/petCatalog';
// 2026-10-18（ADR-143）：纯展示契约上收中立类型模块（数据层回放帧复用同一契约）；
// 此处 re-export 保持既有 `import ... from 'BattleStage'` 调用方零改动。
import type { StagePet, StageSide } from '../../types/battleStage';
export type { StagePet, StageSide };

export interface BattleStageProps {
  my: StageSide;
  opp: StageSide;
  turn: number;
  /** 天气键（none/null = 无天气） */
  weather?: string | null;
  weatherTurns?: number;
  isLandscape: boolean;
  /** 中央信息面板内容（点击立绘/头像打开） */
  detail?: ReactNode;
  onCloseDetail?: () => void;
  /** 伤害浮字层（页面注入，定位由场地负责） */
  floats?: ReactNode;
  /** 顶部事件横幅（覆盖敌方信息栏区，对齐参考端 TurnEventBanner 定位） */
  banner?: ReactNode;
  /** 行动面板（页面注入共用 `BattleActionPanel`） */
  actionPanel?: ReactNode;
  /** 点击立绘/头像开详情（我方/敌方） */
  onPickPet?: (side: 'my' | 'opp') => void;
  /** 点击队伍状态点行（开队伍总览） */
  onTeamStatus?: (side: 'my' | 'opp') => void;
  /**
   * 动效（ADR-336，可选）。由页面用 `useBattleMotion(events, sideOfPet)` 产出后透传；
   * 不传 = 完全静态（回放旧帧、无事件场景保持原样，不假装在动）。
   */
  motion?: StageMotion;
}

/** 舞台动效下发（渲染层只消费，不做任何判定）。 */
export interface StageMotion {
  myAction?: MotionAction;
  oppAction?: MotionAction;
  /** 动作序号（同动作连播重启/慢放 effect 依赖）。 */
  myActionOrder?: number;
  oppActionOrder?: number;
  /** 动作基准动画时长（已按回放倍速缩放；缺省 = 令牌原值）。 */
  myActionDurationMs?: number;
  oppActionDurationMs?: number;
  /**
   * 应对编排的被应对方慢放（ADR-373）：动作演到 slowAtMs 时把 CSS 动画
   * playbackRate 调到 slowFactor（0.5 = 半速）。
   */
  mySlowAtMs?: number;
  oppSlowAtMs?: number;
  mySlowFactor?: number;
  oppSlowFactor?: number;
  /** 闪白分级（克制/应对更强，见 battleMotionPlan.hitTierOf）。 */
  myFlash?: HitTier;
  oppFlash?: HitTier;
  /** 闪白序号（同分级连闪时重启 keyframes）。 */
  myFlashOrder?: number;
  oppFlashOrder?: number;
  /** 闪白/震屏时长（已按回放倍速缩放；缺省 = 令牌原值）。 */
  flashDurationMs?: number;
  /** 震屏（作用在场地容器，避免逐元素合成）。 */
  shake?: 'light' | 'heavy';
  shakeDurationMs?: number;
}

/** 对战页沉浸式布局（三模式共用） */
export default function BattleStage({
  my,
  opp,
  turn,
  weather,
  weatherTurns,
  isLandscape,
  detail,
  onCloseDetail,
  floats,
  banner,
  actionPanel,
  onPickPet,
  onTeamStatus,
  motion,
}: BattleStageProps) {
  const { t } = useTranslation();
  const myBar = <SideBar side={my} isEnemy={false} onPick={() => onPickPet?.('my')} onTeamStatus={() => onTeamStatus?.('my')} />;
  const oppBar = <SideBar side={opp} isEnemy onPick={() => onPickPet?.('opp')} onTeamStatus={() => onTeamStatus?.('opp')} />;
  const arena = (
    <Arena
      my={my}
      opp={opp}
      turn={turn}
      weather={weather}
      weatherTurns={weatherTurns}
      isLandscape={isLandscape}
      floats={floats}
      banner={banner}
      motion={motion}
    />
  );

  return (
    <div data-testid="battle_stage" style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, position: 'relative' }}>
      {isLandscape ? (
        /* 横屏骨架 = **真游戏口径**（2026-09-21 用户指正后重做）：
           顶部双方信息栏左右对称 → 场地占满整幅 → 底部左（技能槽 + 聚能）/ 右（操作按钮组）。
           旧形态（左列 flex3 塞我栏+场地+面板 / 右列 flex2 只放敌栏 + Spacer，右半屏空白）
           系照搬参考端 `battle_page.dart` 的非对称布局，实测既浪费半屏又不对称 → 已下线。 */
        <>
          <div style={{ display: 'flex', gap: spacing.sm }}>
            <div style={{ flex: 1, minWidth: 0 }}>{myBar}</div>
            <div style={{ flex: 1, minWidth: 0 }}>{oppBar}</div>
          </div>
          <div style={{ minHeight: 320, display: 'flex', flex: 1 }}>{arena}</div>
          {actionPanel}
        </>
      ) : (
        <>
          {oppBar}
          <div style={{ minHeight: 240, display: 'flex' }}>{arena}</div>
          {myBar}
          {actionPanel}
        </>
      )}

      {/* 中央信息窗（大窗：backdrop + 居中 + 关闭钮；2026-09-21 用户指正「信息窗口太小」——
          旧形态为场地内 maxWidth 340/380 小浮层，六维/技能分区基本不可读。
          宽 min(720px, 94%)、高 ≤ 90%、内部滚动；点 backdrop 关闭 = 保留参考端「点空白关闭」语义） */}
      {detail && (
        <>
          <div onClick={onCloseDetail} style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 8, borderRadius: borderRadius.lg }} />
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: 'min(720px, 94%)',
              maxHeight: '90%',
              overflow: 'auto',
              background: colors.surface,
              border: '1px solid ' + colors.borderStrong,
              borderRadius: borderRadius.xl,
              boxShadow: '0 12px 40px rgba(0,0,0,0.25)',
              zIndex: 9,
              padding: spacing.md,
            }}
          >
            <button
              data-testid="battle_info_close"
              onClick={onCloseDetail}
              aria-label={t('online_ready_exit')}
              style={{ position: 'sticky', top: 0, float: 'right', width: 28, height: 28, borderRadius: borderRadius.md, border: 'none', background: 'transparent', color: colors.textSecondary, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
            >
              <X size={18} />
            </button>
            {detail}
          </div>
        </>
      )}
    </div>
  );
}

/** 天气键 → 显示名（对齐参考端 battle_field 四色四文案；S5 起补 thunder/dreamland，值域 = 引擎 weather_str） */
const WEATHER_META: Record<string, { key: string; color: string; icon: string }> = {
  snow: { key: 'battle_weather_snow', color: '#4FC3F7', icon: '❄' },
  sandstorm: { key: 'battle_weather_sandstorm', color: '#A1887F', icon: '🜨' },
  rain: { key: 'battle_weather_rain', color: '#42A5F5', icon: '☔' },
  sunny: { key: 'battle_weather_sunny', color: '#FFB300', icon: '☀' },
  thunder: { key: 'battle_weather_thunder', color: '#7E57C2', icon: '⚡' },
  dreamland: { key: 'battle_weather_dreamland', color: '#F06292', icon: '🌙' },
};

/** 场地（渐变 + 椭圆网格 + 立绘 + 回合徽章 + 天气 + 印记 + 伤害浮字 + 中央信息面板） */
function Arena({
  my,
  opp,
  turn,
  weather,
  weatherTurns,
  isLandscape,
  floats,
  banner,
  motion,
}: Pick<BattleStageProps, 'my' | 'opp' | 'turn' | 'weather' | 'weatherTurns' | 'isLandscape' | 'floats' | 'banner' | 'motion'>) {
  const { t } = useTranslation();
  const myPet = my.pets[my.currentIndex] ?? null;
  const oppPet = opp.pets[opp.currentIndex] ?? null;
  // 立绘尺寸（游戏口径：我方近景大、敌方远景小；横屏场地更宽 → 再放大一档）
  const mySpriteSize = isLandscape ? 176 : 140;
  const oppSpriteSize = isLandscape ? 132 : 120;
  const wMeta = weather && weather !== 'none' ? WEATHER_META[weather] : null;

  return (
    <div
      data-testid="battle_arena"
      data-motion-shake={motion?.shake ?? undefined}
      style={{
        position: 'relative',
        flex: 1,
        minHeight: 220,
        borderRadius: borderRadius.r14,
        overflow: 'hidden',
        background: `linear-gradient(180deg, ${tint(colors.error, 8)} 0%, ${colors.surface} 50%, ${tint(colors.primary, 8)} 100%)`,
        border: `1px solid ${colors.border}`,
        animation: motion?.shake
          ? `${motion.shake === 'heavy' ? 'loyBattleShakeHeavy' : 'loyBattleShakeLight'} ${
              motion.shakeDurationMs != null ? `${motion.shakeDurationMs}ms` : animation.battle.shakeDuration
            } ${animation.easing}`
          : undefined,
      }}
    >
      {/* 动效关键帧（ADR-336）：共享注入（互搏页卡片同源）；时长/幅度全部来自令牌（不写裸值）。 */}
      <BattleMotionStyle />
      {/* 场地椭圆网格装饰（对齐参考端 _ArenaGridPainter） */}
      <div style={{ position: 'absolute', left: '10%', right: '10%', top: '20%', bottom: '20%', border: `1px solid ${colors.border}`, borderRadius: '50%', opacity: 0.7 }} />
      <div style={{ position: 'absolute', left: '22%', right: '22%', top: '32%', bottom: '32%', border: `1px solid ${colors.border}`, borderRadius: '50%', opacity: 0.5 }} />

      {/* 回合徽章（左上） */}
      <span data-testid="arena_turn_badge" style={{ position: 'absolute', top: 8, left: 8, padding: '3px 8px', borderRadius: borderRadius.lg, background: 'rgba(0,0,0,0.54)', color: '#FFFFFF', fontSize: 10, fontWeight: 700 }}>
        {t('battle_turn_badge', { turn })}
      </span>

      {/* 天气指示（右上） */}
      {wMeta && (
        <span data-testid="arena_weather" style={{ position: 'absolute', top: 8, right: 8, display: 'inline-flex', alignItems: 'center', gap: 3, padding: '4px 8px', borderRadius: borderRadius.lg, background: tint(wMeta.color, 15), border: `1px solid ${tint(wMeta.color, 40)}`, color: wMeta.color, fontSize: 10, fontWeight: 700 }}>
          {wMeta.icon} {t(wMeta.key)}{weatherTurns ? `(${weatherTurns})` : ''}
        </span>
      )}

      {/* 顶部事件横幅（覆盖敌方侧上方，对齐参考端 Positioned(top:4,left:8,width:260)） */}
      {banner && <div style={{ position: 'absolute', top: 4, left: 8, width: isLandscape ? 240 : 'auto', right: isLandscape ? undefined : 8, zIndex: 3 }}>{banner}</div>}

      {/* 动效降级说明（ADR-336）：系统开了「减少动态效果」时动作会被整类丢弃。
          必须显式告知——否则用户只会看到「什么都没动」，以为功能坏了（2026-11-10 实机反馈）。 */}
      {motion && <MotionDegradedHint />}

      {/* 敌方立绘（右上，远景小） */}
      <Sprite
        pet={oppPet}
        size={oppSpriteSize}
        align="right"
        action={motion?.oppAction}
        actionOrder={motion?.oppActionOrder}
        actionDurationMs={motion?.oppActionDurationMs}
        slowAtMs={motion?.oppSlowAtMs}
        slowFactor={motion?.oppSlowFactor}
        flash={motion?.oppFlash}
        flashOrder={motion?.oppFlashOrder}
        flashDurationMs={motion?.flashDurationMs}
      />
      {/* 我方立绘（左下，近景大） */}
      <Sprite
        pet={myPet}
        size={mySpriteSize}
        align="left"
        action={motion?.myAction}
        actionOrder={motion?.myActionOrder}
        actionDurationMs={motion?.myActionDurationMs}
        slowAtMs={motion?.mySlowAtMs}
        slowFactor={motion?.mySlowFactor}
        flash={motion?.myFlash}
        flashOrder={motion?.myFlashOrder}
        flashDurationMs={motion?.flashDurationMs}
      />

      {/* 立绘旁的状态/增益图标（2026-11-10 用户口径：真游戏就放在精灵立绘边上）。
          数据 = 与状态栏同一份 `pet.statusEffects / statBuffs`（单一真相源，不另算）。 */}
      <SpriteStatusBadges pet={oppPet} align="right" size={oppSpriteSize} />
      <SpriteStatusBadges pet={myPet} align="left" size={mySpriteSize} />

      {/* 伤害浮字层（页面注入） */}
      {floats}
    </div>
  );
}

/**
 * 立绘旁的状态/增益图标（2026-11-10 用户口径）。
 *
 * 真游戏把属性/状态图标贴在精灵立绘边上，而不是信息栏里。这里按立绘位置竖直排一列：
 * - 我方（左下）：排在立绘**右侧**；敌方（右上）：排在立绘**左侧**（不越出场地）；
 * - 只显示前 5 条，多余折成「+N」，避免长局堆满；
 * - 数据与状态栏同一份（`statusEffects` + `statBuffs`），不另算、不去重，**层数随快照更新**。
 */
function SpriteStatusBadges({
  pet,
  align,
  size,
}: {
  pet: StagePet | null;
  align: 'left' | 'right';
  size: number;
}) {
  if (!pet) return null;
  const hasAny = (pet.statusEffects?.length ?? 0) > 0 || (pet.statBuffs?.length ?? 0) > 0;
  if (!hasAny) return null;
  return (
    <div
      data-testid={align === 'left' ? 'arena_sprite_badges_my' : 'arena_sprite_badges_opp'}
      style={{
        position: 'absolute',
        bottom: 18,
        ...(align === 'left' ? { left: 16 + size + 6 } : { right: 16 + size + 6 }),
        zIndex: 2,
        maxWidth: 210,
      }}
    >
      {/* 复用共享 StatusIconRow（2026-11-11 用户口径）：真游戏图标 + 层数角标 +
          超 5 个折叠成圆圈「…」点开看全部；此前这里另写了一套文字 chip，重复造轮子。 */}
      <StatusIconRow statusEffects={pet.statusEffects} statBuffs={pet.statBuffs} marks={[]} />
    </div>
  );
}

/** 动效降级提示：仅在系统偏好「减少动态效果」时出现（一行小字，不挡场地）。 */
function MotionDegradedHint() {
  const { t } = useTranslation();
  const reduced = usePrefersReducedMotion();
  if (!reduced) return null;
  return (
    <span
      data-testid="battle_motion_degraded"
      style={{
        position: 'absolute',
        bottom: 6,
        right: 8,
        padding: '2px 6px',
        borderRadius: borderRadius.sm,
        background: 'rgba(0,0,0,0.45)',
        color: '#FFFFFF',
        fontSize: 10,
      }}
    >
      {t('battle_motion_degraded')}
    </span>
  );
}

/** 立绘（按精灵名解析；未命中 → 属性色底 + 首字占位，对齐参考端 PetSpriteImage 回退链） */function Sprite({
  pet,
  size,
  align,
  action,
  actionOrder,
  actionDurationMs,
  slowAtMs,
  slowFactor,
  flash,
  flashOrder,
  flashDurationMs,
}: {
  pet: StagePet | null;
  size: number;
  align: 'left' | 'right';
  /** 动效动作（ADR-373；undefined = 静止）。 */
  action?: MotionAction;
  /** 动作序号（同动作连播时重启慢放 effect）。 */
  actionOrder?: number;
  /** 动作基准时长（已按回放倍速缩放；缺省 = 令牌原值）。 */
  actionDurationMs?: number;
  /** 应对编排慢放：动作开始后 slowAtMs 处把 playbackRate 调到 slowFactor。 */
  slowAtMs?: number;
  slowFactor?: number;
  /** 受击闪白分级（undefined = 不闪）。 */
  flash?: HitTier;
  /** 闪白序号（同分级连闪时重启 keyframes）。 */
  flashOrder?: number;
  /** 闪白时长（已按回放倍速缩放；缺省 = 令牌原值）。 */
  flashDurationMs?: number;
}) {
  const url = pet ? spriteThumbUrlByPetName(pet.name) : null;
  const [failed, setFailed] = useState(false);
  const spriteRef = useRef<HTMLDivElement | null>(null);
  // 立绘名变化时复位失败态（换人/进化后重新尝试）
  useEffect(() => setFailed(false), [url]);

  // 动作 → keyframes（ADR-373 映射单点 battleMotionCss.spriteAnimationOf：
  // 9 动作全覆盖，互搏页卡片共用同一映射；left/right 决定位移方向）。
  const anim = spriteAnimationOf(action, align);
  const animName = anim?.name ?? null;
  // 回放倍速：计划层已把动作时长按倍速缩放，这里优先用缩放值；缺省回落令牌原值。
  const animDuration = actionDurationMs != null ? `${actionDurationMs}ms` : (anim?.duration ?? null);
  const flashAnimDuration =
    flashDurationMs != null ? `${flashDurationMs}ms` : animation.battle.flashDuration;

  // 应对编排的慢放（用户 2026-11-20 口径）：被应对动作前 30% 原速，
  // 到 slowAtMs 调 CSS 动画 playbackRate（0.5 = 半速），两个动作各自播完。
  // 调度器按 plan 的 effectiveDurationMs 保活，不会因慢放被下一拍截断。
  useEffect(() => {
    const el = spriteRef.current;
    if (!el || !action || slowAtMs == null || slowFactor == null) return undefined;
    const timer = window.setTimeout(() => {
      el.getAnimations().forEach((a) => {
        // 只慢放立绘自身的动作动画；光环/闪白等子元素动画不跟着变慢。
        const target = (a.effect as KeyframeEffect | null)?.target;
        if (target === el) a.playbackRate = slowFactor;
      });
    }, slowAtMs);
    return () => window.clearTimeout(timer);
  }, [action, actionOrder, slowAtMs, slowFactor]);

  // 阵亡静止态与 faint-collapse 终态对齐（scale/opacity），避免动画结束回弹；
  // 但**正在演 faint-collapse 时**不预置终态，否则动画会从「已缩小/已淡出」开始（双重缩小）。
  const faintResting = Boolean(pet?.fainted) && action !== 'faint-collapse';
  const style = {
    position: 'absolute',
    width: size,
    height: size,
    bottom: align === 'left' ? 16 : undefined,
    top: align === 'right' ? 24 : undefined,
    left: align === 'left' ? 16 : undefined,
    right: align === 'right' ? 16 : undefined,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    filter: pet?.fainted ? 'grayscale(1)' : undefined,
    opacity: faintResting ? animation.battle.faintEndOpacity : 1,
    transform: faintResting ? `scale(${animation.battle.faintEndScale})` : undefined,
    transition: `opacity ${animation.battle.faintCollapseDuration} ${animation.easing}`,
    animation: animName && animDuration ? `${animName} ${animDuration} ${animation.easing}` : undefined,
  } as const;
  return (
    <div
      ref={spriteRef}
      data-testid={align === 'left' ? 'arena_sprite_my' : 'arena_sprite_opp'}
      data-motion={action ?? undefined}
      data-motion-order={actionOrder ?? undefined}
      style={style}
    >
      {url && !failed ? (
        <img src={url} alt={pet?.name ?? ''} onError={() => setFailed(true)} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
      ) : (
        <span style={{ width: size * 0.7, height: size * 0.7, borderRadius: '50%', background: tint(colors.primary, 12), border: `2px solid ${colors.border}`, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: size * 0.22, fontWeight: 700, color: colors.textSecondary }}>
          {pet?.name?.slice(0, 1) ?? '—'}
        </span>
      )}
      {/* 自施动作淡色光环（ADR-373；不含应对金环/标签） */}
      <BattleActionAura
        key={`${action ?? 'idle'}-${actionOrder ?? 0}`}
        action={action}
        token={actionOrder}
        durationMs={actionDurationMs}
      />
      {/* 受击闪白：克制/应对更亮，抵抗更淡（量级本身是信息）。 */}
      {flash && (
        <span
          key={flashOrder ?? flash}
          data-testid="arena_sprite_flash"
          data-tier={flash}
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: '50%',
            pointerEvents: 'none',
            background: '#FFFFFF',
            opacity: flash === 'super' || flash === 'counter' ? 0.55 : flash === 'resist' ? 0.18 : 0.35,
            animation: `loyBattleFlash ${flashAnimDuration} ${animation.easing}`,
          }}
        />
      )}
    </div>
  );
}

/** 单方信息栏（立绘头像 + 名字 + 属性 + 血脉/特性 + HP + 能量 + 队伍点行 + 增减益/异常 chips） */
function SideBar({ side, isEnemy, onPick, onTeamStatus }: { side: StageSide; isEnemy: boolean; onPick: () => void; onTeamStatus: () => void }) {
  const { t } = useTranslation();
  /** 头像加载失败标记（回落首字占位，避免破图图标） */
  const [headFailed, setHeadFailed] = useState(false);
  const pet = side.pets[side.currentIndex] ?? null;
  const headSrc = pet ? petHeadUrlByPetName(pet.name) : null;
  useEffect(() => setHeadFailed(false), [headSrc]);
  const color = isEnemy ? colors.error : colors.primary;
  const hpRatio = pet && pet.maxHp > 0 ? Math.max(0, pet.hp / pet.maxHp) : 0;
  const hpColor = hpRatio > 0.5 ? '#4CAF50' : hpRatio > 0.2 ? '#FF9800' : '#E53935';

  // HP 残影（ADR-336）：掉血时白段先停在旧值，下一个绘制帧开始由 CSS transition
  // 按 `hpTrailDuration` 慢速收回（主条用 durationNormal，更快 → 天然形成「白段滞后」）。
  // 状态机收在 useHpTrail（互搏页卡片同源）；reduced-motion 下整体禁用（用户口径）。
  const { trail: hpTrail, lagging: hpTrailLagging } = useHpTrail(hpRatio);

  if (!pet) {
    return (
      <div data-testid={isEnemy ? 'sidebar_opp' : 'sidebar_my'} style={{ padding: spacing.sm, borderRadius: borderRadius.r10, background: tint(color, 6), border: `1px solid ${tint(color, 20)}`, fontSize: 12, color: colors.textTertiary }}>
        {isEnemy ? t('online_battle_wait_opponent_join') : t('online_battle_wait_battle_start')}
      </div>
    );
  }

  return (
    <div
      data-testid={isEnemy ? 'sidebar_opp' : 'sidebar_my'}
      style={{ display: 'flex', gap: spacing.sm, alignItems: 'flex-start', padding: spacing.sm, borderRadius: borderRadius.r10, background: tint(color, 6), border: `1px solid ${tint(color, 20)}` }}
    >
      {/* 立绘头像（点击开中央详情） */}
      {/* 小头像**直接外露**（对齐真游戏：无环、无底框；缺失/失败回落属性色首字圆） */}
      <button
        data-testid={isEnemy ? 'sidebar_opp_head' : 'sidebar_my_head'}
        onClick={onPick}
        aria-label={t('online_battle_ready_pet_detail')}
        style={{ width: 46, height: 46, borderRadius: '50%', border: 'none', background: 'transparent', overflow: 'hidden', flexShrink: 0, cursor: 'pointer', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
      >
        {headSrc && !headFailed ? (
          <img src={headSrc} alt={pet.name} onError={() => setHeadFailed(true)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        ) : (
          <span style={{ width: '100%', height: '100%', borderRadius: '50%', background: tint(color, 12), display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, fontWeight: 700, color }}>{pet.name.slice(0, 1)}</span>
        )}
      </button>

      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 14, fontWeight: 700, color, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pet.name}</span>
          {pet.types.slice(0, 2).map((ty) => (
            <span key={ty} style={{ display: 'inline-flex', alignItems: 'center', gap: 2, fontSize: 11, color: colors.textSecondary }}>
              <TypeIcon type={ty} size={14} />
              {labelOf(TYPE_LABELS, ty)}
            </span>
          ))}
          {pet.fainted && <span style={{ fontSize: 11, color: colors.error }}>{t('online_battle_pet_fainted')}</span>}
          {pet.bloodlineType && <BloodlineBadge bloodlineType={pet.bloodlineType} bloodlineElement={pet.bloodlineElement ?? null} />}
          {!isEnemy && pet.traitName && (
            <span style={{ padding: '1px 6px', borderRadius: borderRadius.sm, background: tint('#FFB300', 12), border: `1px solid ${tint('#FFB300', 40)}`, fontSize: 10, fontWeight: 600, color: '#B26A00' }}>
              {pet.traitName}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {/* HP 条：**数值叠印在条上**（白字描影，对齐真游戏「493/493」条内居中；我方精确 / 敌方百分比口径不变） */}
          <div
            data-testid={isEnemy ? 'sidebar_opp_hp' : 'sidebar_my_hp'}
            style={{ position: 'relative', flex: 1, minWidth: 0, height: 16, borderRadius: borderRadius.md, background: colors.border, overflow: 'hidden' }}
          >
            {/* HP 残影（ADR-336）：白段滞后收缩，读出「这一下掉了多少」。
                reduced-motion 由 useHpTrail 禁用（lagging 恒 false ⇒ 不渲染），
                CSS 兜底见 motion.css `.loy-hp-trail`。 */}
            {hpTrailLagging && (
              <div
                data-testid={isEnemy ? 'sidebar_opp_hp_trail' : 'sidebar_my_hp_trail'}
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
            <div style={{ position: 'absolute', inset: 0, width: `${hpRatio * 100}%`, background: hpColor, transition: `width ${animation.durationNormal}` }} />
            <span
              style={{
                position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 11, fontWeight: 800, color: '#FFFFFF',
                textShadow: '-1px -1px 0 rgba(0,0,0,0.55), 1px -1px 0 rgba(0,0,0,0.55), -1px 1px 0 rgba(0,0,0,0.55), 1px 1px 0 rgba(0,0,0,0.55)',
              }}
            >
              {isEnemy ? `${Math.round(hpRatio * 100)}%` : `${pet.hp} / ${pet.maxHp}`}
            </span>
          </div>
          {/* 第二行：6 槽存活指示器（左）+ 剩余能量金星（右）——对齐真游戏底行 */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <button
              data-testid={isEnemy ? 'sidebar_opp_team_dots' : 'sidebar_my_team_dots'}
              onClick={onTeamStatus}
              aria-label={t('online_battle_team_status_my')}
              style={{ display: 'inline-flex', gap: 3, alignItems: 'center', background: 'transparent', border: 'none', padding: 0, cursor: 'pointer' }}
            >
              {/* 恒 6 槽：存活靠左、**阵亡红点从右向左堆叠**（用户 2026-09-21 口径）、未用槽淡圈；当前出战=主色环 */}
              {(function () {
                const alive = side.pets.filter((p) => !p.fainted).length;
                const known = side.pets.length;
                return [0, 1, 2, 3, 4, 5].map((i) => {
                  const isDead = i >= alive && i < known;
                  const isEmpty = i >= known;
                  const isCur = i === side.currentIndex && i < alive;
                  return (
                    <span
                      key={'slot-' + i}
                      style={{
                        width: 11,
                        height: 11,
                        borderRadius: '50%',
                        background: isDead ? '#D32F2F' : i < alive ? colors.surface : 'transparent',
                        border: isCur ? '2px solid ' + color : '1.5px solid ' + (isDead ? '#D32F2F' : i < alive ? colors.textTertiary : tint(colors.textTertiary, 40)),
                        opacity: isEmpty ? 0.4 : 1,
                      }}
                    />
                  );
                });
              })()}
            </button>
            {/* 剩余能量：金星 + 白字描影（对齐真游戏「★ 4」；上限在聚能槽 ★x/10 展示） */}
            <span data-testid={isEnemy ? 'sidebar_opp_energy' : 'sidebar_my_energy'} style={{ display: 'inline-flex', alignItems: 'center', gap: 2, fontSize: 12, fontWeight: 800 }}>
              <span style={{ color: '#FFD700', textShadow: '0 1px 1px rgba(0,0,0,0.6)' }}>★</span>
              <span style={{ color: '#FFFFFF', textShadow: '-1px 0 0 rgba(0,0,0,0.6), 1px 0 0 rgba(0,0,0,0.6), 0 1px 0 rgba(0,0,0,0.6)' }}>{pet.energy}</span>
            </span>
          </div>
        </div>

        {/* 状态图标行（2026-10-14 用户验收：游戏形态=名词图鉴图标+层数角标，超5折叠「…」）：
            异常状态 + 属性增益减益 + 印记统一渲染；无图标条目自动回退紧凑文字 chip。
            本组件三模式共用 → AI对战/选秀挑战/在线匹配/自建房间/左右互搏一并生效 */}

        {/* 奉献（side 级；保留文字形态） */}
        {side.devotions && Object.keys(side.devotions).length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {Object.entries(side.devotions).map(([k, v]) => (
              <Chip key={k} text={t('battle_devotion_item', { name: k, count: v })} color={colors.textSecondary} />
            ))}
          </div>
        )}

        {/* 共鸣剩余（工具行已提供背包入口，此处仅提示） */}
        {side.resonanceCooldown != null && side.resonanceCooldown > 0 && (
          <div style={{ fontSize: 10, color: colors.textTertiary }}>{t('battle_resonance_cooldown', { count: side.resonanceCooldown })}</div>
        )}
      </div>
    </div>
  );
}

/** 小胶囊（状态/印记/奉献） */
function Chip({ text, color, solid }: { text: string; color: string; solid?: boolean }) {
  return (
    <span
      style={{
        padding: '1px 6px',
        borderRadius: borderRadius.sm,
        fontSize: 10,
        fontWeight: 600,
        background: solid ? color : tint(color, 12),
        border: `1px solid ${solid ? color : tint(color, 40)}`,
        color: solid ? '#FFFFFF' : color,
      }}
    >
      {text}
    </span>
  );
}

