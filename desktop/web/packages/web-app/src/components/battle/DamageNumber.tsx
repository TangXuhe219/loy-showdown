/**
 * 伤害数字弹出组件（会话BA · 对齐 Flutter damage_number.dart）
 *
 * 收到伤害事件时，从目标精灵卡上方弹出伤害数字：
 * - 缩放：0.5 → 1.2（弹出，easeOutBack）→ 1.0（回弹）→ 保持 → 淡出
 * - 透明度：0 → 1（快入）→ 保持 → 0（淡出）
 * - 上浮：随时间向上滑动（`animation.battle.floatRise`）
 * - 治疗绿 / 伤害与状态跳伤红（kind 色调，ADR-336 浮字消费）
 *
 * 2026-11-11 令牌化：总时长/上浮距离/回弹缓动改走 `animation.battle`
 * （floatDuration/floatRise/overshoot，值与原 900ms/40px/回弹曲线逐字一致，零观感变化）。
 * 两处已知残留（有意保留，避免观感变化）：整段 `ease-out`（无等值令牌）、
 * 30%/50% 的中途路径点（-12px/-22px 是上升轨迹的比例点，非独立语义量）——
 * popDuration 令牌（150ms 弹出段）要消费需拆成双动画改观感，另行立项。
 */
import { useEffect, useRef } from 'react';
import { animation, battleState } from '@loyshowdown/shared-ui';

/** 单条伤害飘字数据（id 由消费方分配，用于动画结束后移除）。 */
export interface DamageFloatItem {
  id: number;
  amount: number;

  isHeal: boolean;
}

/** 动画总时长（对齐 damage_number.dart _duration；与 animation.battle.floatDuration 登记值
 *  一致——令牌生成产物是 CSS 变量字符串，此定时器需数值，故同值常量并注明来源）。 */
const DAMAGE_ANIM_MS = 900;

/** 浮字语义（ADR-336 FloatSpec.kind；damage 缺省 = 旧调用方行为不变）。 */
export type DamageFloatKind = 'damage' | 'heal' | 'energy' | 'status';

/** 模块级一次性注入 keyframes（幂等；OnlineBattlePage 敌我两处挂层共用）。 */
function ensureDamageKeyframes(): void {
  if (typeof document === 'undefined' || document.getElementById('ba-damage-float-keyframes')) return;
  const style = document.createElement('style');
  style.id = 'ba-damage-float-keyframes';
  style.textContent = `
@keyframes baDamageFloat {
  0% { opacity: 0; transform: translateY(0) scale(0.5); animation-timing-function: ${animation.battle.overshoot}; }
  15% { opacity: 1; }
  30% { opacity: 1; transform: translateY(-12px) scale(1.2); }
  50% { opacity: 1; transform: translateY(-22px) scale(1); }
  100% { opacity: 0; transform: translateY(calc(${animation.battle.floatRise} * -1)) scale(1); }
}`;
  document.head.appendChild(style);
}

/** 单条伤害数字（自包含动画，结束后 onComplete 通知父组件移除）。 */
export function DamageNumber({
  amount,

  isHeal = false,
  kind,
  text,
  durationMs,
  onComplete,
}: {
  /** 旧调用方（DamageFloatLayer）按数值传；plan 驱动时传 text，amount 可省。 */
  amount?: number;

  isHeal?: boolean;
  /** 浮字语义（plan 驱动时传；heal 绿 / 其余红）。 */
  kind?: DamageFloatKind;
  /** 已格式化展示文本（plan 驱动时传，如 `-128`）；缺省按 amount + isHeal 拼。 */
  text?: string;
  /** 动画/驻留时长（回放倍速缩放后的值；缺省 = 令牌登记值 900ms）。 */
  durationMs?: number;
  onComplete?: () => void;
}) {
  ensureDamageKeyframes();
  const animMs = durationMs ?? DAMAGE_ANIM_MS;
  // 完成回调经 ref 转发，避免父组件重渲染期间 animationend 捕获旧闭包
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  useEffect(() => {
    const timer = setTimeout(() => onCompleteRef.current?.(), animMs + 50);
    return () => clearTimeout(timer);
  }, [animMs]);
  // 颜色：治疗绿 / 伤害与状态跳伤红（对齐 BattleTheme.hpDanger/redAccent）。
  const heal = isHeal || kind === 'heal';
  const color = heal ? battleState.positive : battleState.danger;
  const fontSize = 18;
  return (
    <div
      data-testid="battle_damage_number"
      className="ba-damage-float"
      style={{
        animation: `baDamageFloat ${durationMs != null ? `${durationMs}ms` : animation.battle.floatDuration} ease-out forwards`,
        pointerEvents: 'none',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        userSelect: 'none',
      }}
    >
      {/* 描边文字：白色 4 向描边 + 主体色，保证任意背景可读（对齐参考端 _strokeLayers） */}
      <span
        style={{
          fontSize,
          fontWeight: 700,
          color,
          lineHeight: 1,
          textShadow:
            '1.5px 0 0 #fff, -1.5px 0 0 #fff, 0 1.5px 0 #fff, 0 -1.5px 0 #fff, 0 2px 2px rgba(0,0,0,0.54)',
        }}
      >
        {text ?? `${isHeal ? '+' : '-'}${amount}`}
      </span>
    </div>
  );
}

/**
 * 伤害飘字层：绝对定位覆盖在精灵卡容器（父级需 position:relative），
 * placement 对齐 battle_field.dart _DamageNumberLayer——己方左下（立绘上方弹出）、
 * 敌方右上。同回合多条横向错峰 22px 防完全重叠（参考端同点叠放，此处微调可读性）。
 */
export function DamageFloatLayer({
  items,
  onDone,
  placement,
}: {
  items: DamageFloatItem[];
  onDone: (id: number) => void;
  placement: 'ally' | 'enemy';
}) {
  if (items.length === 0) return null;
  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'visible', zIndex: 5 }}>
      {items.map((item, i) => (
        <div
          key={item.id}
          style={{
            position: 'absolute',
            ...(placement === 'ally'
              ? { left: 28 + i * 22, bottom: 34 }
              : { right: 28 + i * 22, top: 30 }),
          }}
        >
          <DamageNumber amount={item.amount} isHeal={item.isHeal} onComplete={() => onDone(item.id)} />
        </div>
      ))}
    </div>
  );
}
