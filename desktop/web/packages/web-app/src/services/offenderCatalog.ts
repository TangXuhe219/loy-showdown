/**
 * 热门威胁精灵图鉴装配（ADR-060 v2.0 · AD-11）
 *
 * v2.0 起「热门威胁」= **阵容感知推导**（derive_threats：全图鉴池 × 我方克制路径
 * × 使用率权重），本模块提供全图鉴池快照装配；固定清单（V0 curated）降级为
 * 冷启动兜底权重，不再是清单本体。
 *
 * 同步契约：渲染路径只走同步缓存（nameIndex / poolIndex）；目录就绪由
 * prefetchThreatPool 预热，就绪信号触发订阅者重算。
 */
import { chainFinalFamilies, chainKeyOf, loadPetCatalog, type PetFamily } from '../data/petCatalog';
import type { ThreatPoolPet } from '../wasm/teamAdvisor';

let families: PetFamily[] | null = null;
let inflight: Promise<void> | null = null;
const readyListeners = new Set<() => void>();
/** 任意物种名 → 链终（常驻最高阶）名（DBT-STATS-001 读取侧链聚合用，2026-10-06） */
let chainAlias: Map<string, string> | null = null;

/** 目录就绪信号（预热完成时触发；返回退订函数）。 */
export function onThreatCatalogReady(cb: () => void): () => void {
  readyListeners.add(cb);
  return () => readyListeners.delete(cb);
}

function markReady(): void {
  for (const cb of readyListeners) cb();
}

/** 预热图鉴（幂等；失败静默保留重试入口）。 */
export function prefetchThreatPool(): void {
  if (families) return;
  inflight ??= loadPetCatalog()
    .then((list) => {
      families = list;
      // 链别名表：同链所有物种名（含低阶）→ 链终物种名——使用率权重按实战记录名（可能是
      // 低阶/变体名）落键，威胁池按链终名取键；不聚合则链终名权重静默落兜底（审计 C-P2-7）
      const finalNames = new Set(chainFinalFamilies(list).map((f) => f.name));
      const alias = new Map<string, string>();
      for (const f of list) {
        const final = list.find(
          (x) => finalNames.has(x.name) && chainKeyOf(x) === chainKeyOf(f),
        );
        if (final) alias.set(f.name, final.name);
      }
      chainAlias = alias;
      markReady();
    })
    .catch(() => {
      inflight = null;
    });
}

/**
 * 全图鉴威胁池（ThreatPoolPet[]；未就绪 → null）。
 * 攻击面 = 主形态主/副属性（图鉴级一阶近似——技能级攻击面在 v2 推荐的
 * 伤害实证阶段按需装配，全池技能扫描不在渲染热路径做）。
 */
export function threatPool(): ThreatPoolPet[] | null {
  if (!families) return null;
  const out: ThreatPoolPet[] = [];
  // 链级收敛（用户口径 2026-09-30，与 Android poolByChain 同口径；2026-10-06 Web 同步）：
  // 每链只留常驻最高阶、排除首领形态——低阶物种入池会让少数链霸占 6 个威胁位。
  for (const f of chainFinalFamilies(families)) {
    const main = f.mainForm;
    const types = [main.primaryType, main.secondaryType].filter((t): t is string => Boolean(t));
    if (types.length === 0) continue;
    out.push({
      family_id: f.id,
      pet_name: f.name,
      defensive_types: types,
      attack_types: types,
      magic_defense: main.baseStats.magicDefense,
      defense: main.baseStats.defense,
      usage_weight: 1.0,
    });
  }
  return out;
}

/** 物种名 → 链终名（未就绪 / 无链 → 原名；DBT-STATS-001 读取侧链聚合）。 */
export function chainAliasOf(petName: string): string {
  return chainAlias?.get(petName) ?? petName;
}

/** 按名查家族（v2 推荐装配用；未就绪 → null）。 */
export function familyByName(petName: string): PetFamily | null {
  return families?.find((f) => f.name === petName) ?? null;
}
