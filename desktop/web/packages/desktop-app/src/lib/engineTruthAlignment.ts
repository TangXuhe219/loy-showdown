/**
 * ADR-498 D2：引擎 step 后「引擎 hp/energy 是否已与协议真值对齐」纯判定（零依赖叶子模块；
 * 单测 tests/engine_truth_alignment.test.ts）。
 *
 * 语义：对齐 ⇒ 收束驱动可清「回合内 hp/energy 真值领先」窗口（下一拍全量注入不会提前写入
 * 下一回合值）；未对齐 ⇒ 保留窗口继续 structural 让路（复核 high：批内已含下一回合真值时
 * 防误清窗 ⇒ 下回合 step 双扣）。
 *
 * 保守口径（复核 medium·假对齐漏口）：
 * - 协议真值里有 hpMax>0 的项在引擎里找不到匹配宠（或引擎宠 max_hp<=0 无法比对）⇒ **视为
 *   未对齐**（宁可不放行，由连续保留兜底释放，不假清窗）；
 * - 真值能量项在引擎找不到匹配宠同样保守视为未对齐；
 * - 容差同强维对账：HP |Δ|≤1（四舍五入面）、能量精确。
 */
export interface EnginePetAlignmentView {
  name?: string;
  hp?: number;
  max_hp?: number;
  energy?: number;
}

export interface EngineAlignmentTruthView {
  hp: Record<string, { hp: number; hpMax: number }>;
  energy: Record<string, number>;
}

export function isEngineHpEnergyAligned(
  engineSides: { my: EnginePetAlignmentView[] | null; enemy: EnginePetAlignmentView[] | null },
  truth: EngineAlignmentTruthView,
  nameMatches: (a: string, b: string) => boolean,
): boolean {
  for (const side of ['my', 'enemy'] as const) {
    const pets = engineSides[side];
    const prefix = `${side}|`;
    for (const [key, hp] of Object.entries(truth.hp)) {
      if (!key.startsWith(prefix)) continue;
      if (!(hp.hpMax > 0)) continue;
      const pets_ = pets ?? [];
      const pet = pets_.find((p) => typeof p.name === 'string' && nameMatches(p.name, key.slice(prefix.length)));
      if (!pet || typeof pet.max_hp !== 'number' || !(pet.max_hp > 0) || typeof pet.hp !== 'number') {
        // 找不到可比对引擎宠（名字失配/未播种）——保守视为未对齐，防假清窗。
        // 例外：该侧根本没有引擎视图（pets===null）时由调用方决定；此处按未对齐处理。
        return false;
      }
      if (Math.abs(hp.hp - pet.hp) > 1) return false;
    }
    for (const [key, en] of Object.entries(truth.energy)) {
      if (!key.startsWith(prefix)) continue;
      const pets_ = pets ?? [];
      const pet = pets_.find((p) => typeof p.name === 'string' && nameMatches(p.name, key.slice(prefix.length)));
      if (!pet || typeof pet.energy !== 'number') return false;
      if (Math.abs(en - pet.energy) > 0) return false;
    }
  }
  return true;
}
