/**
 * ★ ADR-377 G27-6：愿力冲击 → 引擎伤害预览条目（纯函数，可单测）。
 *
 * 背景（局27 实机「愿力冲击伤害没有呈现」）：主因在呈现层接线——B 页技能格自
 * 45ef984c8 起「号位板存在就只渲染板行」，而愿力冲击是决策期授予技、不在
 * `carried_skills()` 里 ⇒ 整格（连同引擎数据）没有出口。修在 `InferencePage`
 * （板行之后追加 `isWishStrike` 格）+ `OverlayRoot`（打标记）。
 *
 * 本模块只负责「怎么把愿力格对上预览条目」这一小段：
 * - 索引优先（ADR-313 D1：`wish_strike.index` 与 `runtime_skills_for_side` 同索引空间）；
 * - 索引未中/旧载荷无 `index` ⇒ 按名回落（归一化去零宽空白；再去末尾「（X系）」——
 *   协议展示名带系别后缀，引擎裸名）；
 * - 仍无 ⇒ undefined（调用方只显示威力/能耗，**不猜数值**）。
 *
 * 名字兜底只做展示层归一，不参与任何数值推导（L1-018）。
 */

/** 预览条目的最小结构（与 `SkillDamagePreviewItem` 同型，避免测试拉 wasm 绑定）。 */
export interface WishPreviewItemLike {
  index: number;
  name: string;
}

/** 愿力面（引擎可选键 `wish_strike`）的最小结构。 */
export interface WishStrikeLike {
  index?: number;
  name: string;
}

/** 归一化：去零宽字符（U+200B~U+200D/U+FEFF）与全部空白（与镜像 `normKey` 同口径）。 */
function normKey(s: string): string {
  return s.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, '');
}

export function pickWishStrikePreview<T extends WishPreviewItemLike>(
  preview: readonly T[],
  wish: WishStrikeLike,
): T | undefined {
  if (typeof wish.index === 'number') {
    const byIndex = preview.find((p) => p.index === wish.index);
    if (byIndex) return byIndex;
  }
  const key = normKey(wish.name);
  const bare = key.replace(/（[^（）]*系）$/, '');
  return (
    preview.find((p) => normKey(p.name) === key) ??
    preview.find((p) => normKey(p.name) === bare)
  );
}
