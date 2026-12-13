/**
 * ADR-471 S1：抽取草稿实体归一层（纯函数，无 IO）。
 *
 * 把视频文案/描述里写歪的精灵名归一到图鉴正式名。四层接力（ADR-471 D2，POC 实证设计）：
 * 1. **别名表**（用户指认，ADR-129 闭环；最高优先——纯昵称如「狗子←音速犬」只有这条路）；
 * 2. **队内锚定**（用户裁定）：对着被编辑队伍六槽的名字做精确/包含匹配——作者核心宠零成本锚定；
 * 3. **图鉴精确**：正式名 / 形态名精确命中；
 * 4. **拼音 near**：**按拼音不按字形**（POC 铁律：「怖哭菇 vs 布咕咕」字符相似度全漏，
 *    拼音 bùkūgū/bùgūgū 一击即中）；唯一命中即归一，多命中标 `unconfirmed` 交用户指认。
 *
 * 归一失败 ≠ 图鉴缺（POC 教训）：未命中走「待指认」，由上层接 ADR-129 指认链。
 * 拼音经 `pinyin-pro`（图鉴搜索既有依赖，零新增）。
 *
 * ✅ 符合 L2-004（纯逻辑可单测）、L2-011（复用 pinyin-pro / ADR-129 指认链）。
 */
import { pinyin } from 'pinyin-pro';

export type NameTier = 'alias' | 'team' | 'exact' | 'pinyin' | 'suffix' | 'unresolved';

export interface NameResolution {
  input: string;
  /** 归一结果（正式名）；null = 未命中（走待指认）。 */
  resolved: string | null;
  tier: NameTier;
  /** 拼音层多命中时的候选（top 3），供 UI 出「是不是想要：…」。 */
  candidates?: string[];
}

export interface NormalizeCtx {
  /** 图鉴全量名（正式名 + 形态名；loadPetCatalog 派生）。必填。 */
  catalogNames: readonly string[];
  /** 被编辑队伍的槽位名（含形态名/用户已改显示名）；队内锚定用。 */
  teamNames?: readonly string[];
  /** 俗称 → 正式名（ADR-129 别名表；S3 接入前可空）。 */
  aliasMap?: ReadonlyMap<string, string>;
}

/** 去声调拼音串（非中文字符原样小写保留）。 */
export function namePinyin(name: string): string {
  return pinyin(name, { toneType: 'none', type: 'array', nonZh: 'consecutive' })
    .join('')
    .toLowerCase();
}

/** LCS 相似度（0..1；短串场景够用，无依赖）。 */
function lcsRatio(a: string, b: string): number {
  if (!a.length || !b.length) return 0;
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return (2 * prev[b.length]) / (a.length + b.length);
}

/** 拼音层阈值：POC 实测 布咕咕/怖哭菇=0.83、高脚玉/高帽鹬者≈0.7、噪声对 <0.5。 */
const PINYIN_SIM_THRESHOLD = 0.6;

export function normalizePetName(input: string, ctx: NormalizeCtx): NameResolution {
  const q = input.trim();
  if (!q) return { input, resolved: null, tier: 'unresolved' };

  // 1. 别名表最高优先（用户指认终身生效；纯昵称唯一出路）。
  const alias = ctx.aliasMap?.get(q);
  if (alias) return { input, resolved: alias, tier: 'alias' };

  // 2. 队内锚定：精确 + 包含（「帽帽」⊂「咕德帽帽」；双方 ≥2 字防误吞）。
  const team = ctx.teamNames?.find(
    (n) => n === q || (q.length >= 2 && n.includes(q)) || (n.length >= 2 && q.includes(n)),
  );
  if (team) return { input, resolved: team, tier: 'team' };

  // 3. 图鉴精确（正式名或形态名；返回正式名本体）。
  const exact = ctx.catalogNames.find((n) => n === q || n.split('·')[0] === q);
  if (exact) return { input, resolved: exact.split('·')[0], tier: 'exact' };

  // 3.5 缩写层（2026-12-13 用户反馈：「4 个字只用 2 个字」——如「帕尔」→「龙息帕尔」）：
  // 图鉴名以输入结尾/开头且唯一 ⇒ 归一；多命中进候选交用户（如 小帕尔/龙息帕尔 同以「帕尔」结尾）。
  // 只对 ≥2 字输入生效，防单字误吞。
  if (q.length >= 2) {
    const suffixHits = [...new Set(ctx.catalogNames)]
      .filter((n) => n.split('·')[0] !== q && (n.endsWith(q) || n.startsWith(q)))
      .map((n) => n.split('·')[0]);
    const uniq = [...new Set(suffixHits)];
    if (uniq.length === 1) return { input, resolved: uniq[0], tier: 'suffix' } as NameResolution;
    if (uniq.length > 1) {
      return {
        input,
        resolved: null,
        tier: 'unresolved',
        candidates: uniq.slice(0, 3),
      };
    }
  }

  // 4. 拼音 near：唯一命中即归一；并列/多命中给候选交用户。
  const pq = namePinyin(q);
  // 长度比加权（2026-12-13 实走反馈：长名对长输入的 LCS 天然虚高，噪声「…xyz」会命中
  // 「音速犬·本来的样子」这类 20+ 字长名）——分数 × min/max 长度比，长度悬殊直接衰减出局；
  // 等长真命中（布咕咕/怖哭菇、爆米花/炮米花）不受影响。
  const scored = [...new Set(ctx.catalogNames)]
    .map((n) => {
      const np = namePinyin(n);
      const s = lcsRatio(np, pq) * (Math.min(np.length, pq.length) / Math.max(np.length, pq.length));
      return { n, s };
    })
    .filter((x) => x.s >= PINYIN_SIM_THRESHOLD)
    .sort((a, b) => b.s - a.s || a.n.localeCompare(b.n, 'zh-Hans-CN'));
  if (scored.length === 0) return { input, resolved: null, tier: 'unresolved' };
  const top = scored[0];
  const runnerUp = scored[1]?.s ?? 0;
  if (top.s - runnerUp >= 0.08 || scored.length === 1) {
    return { input, resolved: top.n.split('·')[0], tier: 'pinyin', candidates: scored.slice(0, 3).map((x) => x.n) };
  }
  return {
    input,
    resolved: null,
    tier: 'unresolved',
    candidates: scored.slice(0, 3).map((x) => x.n),
  };
}

/** 批量便捷入口（抽取草稿生成时逐个成员名调用）。 */
export function normalizePetNames(inputs: readonly string[], ctx: NormalizeCtx): NameResolution[] {
  return inputs.map((i) => normalizePetName(i, ctx));
}
