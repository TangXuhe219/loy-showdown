/**
 * 潜力精灵门槛过滤（ADR-133 P5 方向 c）——纯函数，端侧展示层。
 *
 * 实际实现效果：服务端已按「组合联防分 × (1 − 上场相对率)」排出每属性 top 8 候选
 * （含零上场的隐藏璞玉）；本模块应用**六维综合分门槛**（联防好但技能池/身板烂的
 * 不算潜力）后取前 N 展示。六维产物是本地数据链（pet_dimension_scores.json），
 * 服务端无此数据 ⇒ 门槛在消费端应用（Web/Android 同镜像，公式仅阈值过滤无分叉风险）。
 *
 * ✅ 符合 L1-003（展示过滤非业务计算）、L2-004（可独立单测）
 */

/** 六维综合分门槛（B 档下限，对齐 compositeTierOf 78/60/40/22 锚点；可调）。 */
export const POTENTIAL_MIN_COMPOSITE = 40;

/** 每属性潜力展示数（服务端出 8，门槛后取 3）。 */
export const POTENTIAL_SHOW_COUNT = 3;

/** 候选最小结构（服务端 potential 行的子集）。 */
export interface PotentialLike {
  name: string;
  form_name: string;
  counter_score: number;
  potential_raw: number;
}

/**
 * 门槛过滤 + 排序截取：`compositeOf` 返回该候选的六维综合分（无数据 = null 不猜，
 * 直接剔除——宁缺勿错）。保留服务端排序（潜力 raw 降序），取前 `limit`。
 */
export function pickPotential<T extends PotentialLike>(
  candidates: readonly T[],
  compositeOf: (c: T) => number | null,
  minComposite: number = POTENTIAL_MIN_COMPOSITE,
  limit: number = POTENTIAL_SHOW_COUNT,
): T[] {
  return candidates
    .filter((c) => {
      const composite = compositeOf(c);
      return composite != null && composite >= minComposite;
    })
    .slice(0, limit);
}
