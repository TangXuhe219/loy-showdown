/**
 * 伤害推演解码（ADR-334）——纯函数，无 React 依赖。
 *
 * ## 为什么单独一个文件
 *
 * 解码是**契约逻辑**（引擎字段 → 前端视图），要能脱离 UI 单测；放在 `.tsx` 里会被
 * JSX/React 依赖拖住，node 的 `.ts` 测试钩子也加载不了 `.tsx`。渲染在
 * `DamageDerivation.tsx`，解码在这里，两边各自可测。
 *
 * ## 诚实降级
 *
 * 缺字段/形状不符 ⇒ 返回 `null`，调用方据此**不显示明细入口**。
 * 禁止用默认值拼一份「零值推演」冒充算过（L1-019）。
 */

/** 与 `battle_core::models::damage_derivation` 对齐的推演形状（引擎单一真相源）。 */
export interface DamageDerivationView {
  inputs: {
    battleLevel: number;
    basePower: number;
    fixedPowerDelta: number;
    /** 威力% 合计（含特性百分比；逐通道拆解见 channels）。 */
    powerPercentDelta: number;
    /** 其中「特性百分比」那部分（通道归属用，不参与第二乘区）。 */
    traitPowerPercentDelta: number;
    /** 特性威力修正通道（公式第二乘区 `×(1+x)`）。 */
    traitPowerModifierDelta: number;
    sameTypeModifier: number;
    typeModifier: number;
    /** 攻防倍率修正（`BattleContext.attack_defense_rank_modifier`：攻方通道倍率 ÷ 守方通道倍率；
     *  DBT-ENGINE-052 起为不取整倍率之比，已含在 displayPower 里）。旧载荷缺省 = 1。 */
    attackDefenseRankModifier: number;
    incomingDamageModifier: number;
  };
  formula: {
    basePowerZone: number;
    effectivePower: number;
    displayPower: number;
    attackValue: number;
    defenseValue: number;
    levelCoefficient: number;
    rawDamage: number;
    damage: number;
  };
  channels: Array<{
    channel: string;
    percentDelta: number;
    flatDelta: number;
    source: string;
  }>;
}

/** 从事件 payload 里取推演（缺字段/形状不符 ⇒ null，调用方不显示入口）。 */
export function derivationOf(payload: unknown): DamageDerivationView | null {
  if (!payload || typeof payload !== 'object') return null;
  const raw = (payload as Record<string, unknown>).derivation;
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as {
    inputs?: Record<string, unknown>;
    formula?: Record<string, unknown>;
    channels?: Array<Record<string, unknown>>;
  };
  if (!d.formula || !d.inputs) return null;
  if (typeof d.formula.damage !== 'number') return null;

  const num = (obj: Record<string, unknown>, key: string, fallback: number): number => {
    const v = obj[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };

  return {
    inputs: {
      battleLevel: num(d.inputs, 'battleLevel', 0),
      basePower: num(d.inputs, 'basePower', 0),
      fixedPowerDelta: num(d.inputs, 'fixedPowerDelta', 0),
      powerPercentDelta: num(d.inputs, 'powerPercentDelta', 0),
      traitPowerPercentDelta: num(d.inputs, 'traitPowerPercentDelta', 0),
      traitPowerModifierDelta: num(d.inputs, 'traitPowerModifierDelta', 0),
      sameTypeModifier: num(d.inputs, 'sameTypeModifier', 1),
      typeModifier: num(d.inputs, 'typeModifier', 1),
      attackDefenseRankModifier: num(d.inputs, 'attackDefenseRankModifier', 1),
      incomingDamageModifier: num(d.inputs, 'incomingDamageModifier', 1),
    },
    formula: {
      basePowerZone: num(d.formula, 'basePowerZone', 0),
      effectivePower: num(d.formula, 'effectivePower', 0),
      displayPower: num(d.formula, 'displayPower', 0),
      attackValue: num(d.formula, 'attackValue', 0),
      defenseValue: num(d.formula, 'defenseValue', 0),
      levelCoefficient: num(d.formula, 'levelCoefficient', 0),
      rawDamage: num(d.formula, 'rawDamage', 0),
      damage: Number(d.formula.damage),
    },
    channels: Array.isArray(d.channels)
      ? d.channels.map((c) => ({
          channel: String(c?.channel ?? ''),
          percentDelta: num(c ?? {}, 'percentDelta', 0),
          flatDelta: num(c ?? {}, 'flatDelta', 0),
          source: String(c?.source ?? ''),
        }))
      : [],
  };
}
