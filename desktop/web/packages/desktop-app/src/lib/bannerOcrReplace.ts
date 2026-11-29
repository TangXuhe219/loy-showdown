/**
 * 横幅 OCR 错字替换表（ADR-100 §3.2，2026-10-12）。
 *
 * 参考 MaaAssistantArknights 的纠错层做法（`tasks/hotfix/ocr_replace.json` 正则替换表随
 * 资源热更，**不追模型精度**）：横幅艺术字 OCR 的**标记词错字**（错的正是白名单标记本身，
 * 整条横幅会过不了 S0 门控被当噪声丢弃）用数据表治理，内容段错字仍由 ADR-099 闭集对齐收敛。
 *
 * 规则来源 = `assistant_vision_trace.jsonl` 实测错字统计（2026-10-12 挖掘）：
 * 「召唤了」→「召晚了(88)/召映了(65)/召酸了(24)/召膜了(18)/召模了(5)/召換了(5)/…」共 220+ 例；
 * 「使出了」→「使使出了(5)/便出了(3)/X出了(n，使字丢失且星级前缀紧随)」。
 *
 * 纯函数无 IO/UI（L1-003/L2-004）；规则为有序数组（前规则的输出不得被后规则二次改写）。
 * 幂等：`applyBannerOcrReplace(applyBannerOcrReplace(x)) == applyBannerOcrReplace(x)`
 * （规则 1 用 `(?!唤)` 防「召唤了」自激；规则 5 用 `(?<!使)` 防替换产物二次命中）。
 *
 * 同源镜像：Android `BattleBannerParserContract.BANNER_OCR_REPLACE`（改表须两端同步）。
 */

/**
 * 有序替换规则表 `[正则, 替换]`。新增规则须：
 * ① 带 JSONL 实测计数依据（注释）；② 幂等；③ 不得与后序规则冲突；④ 两端镜像同步。
 */
export const BANNER_OCR_REPLACE: ReadonlyArray<readonly [RegExp, string]> = [
  // 召X了 → 召唤了（召晚了88/召映了65/召酸了24/召膜了18/召模了5/召換了5/召暖了3/…）。
  // 繁体「召喚了」同规则吸收（喚≠唤 → 中间字被 [^了] 吃掉后归一）。(?!唤) 防已正确文本自激。
  [/召(?!唤)[^了]了/g, '召唤了'],
  // 使使出了 → 使出了（叠字 5 例）。须在「便出了」规则前：防 使便出了 被中间态改写。
  [/使使出了/g, '使出了'],
  // 使便出了 → 使出了（ADR-012 §3.2 既有规则并入本表）。
  [/使便出了/g, '使出了'],
  // 便出了 → 使出了（同上）。
  [/便出了/g, '使出了'],
  // (?<!使)出了(星级前缀紧随) → 使出了：「武者鸡出了食3回照」= 使字丢失且段内星级前缀
  // 紧随（食/會/★等，与 battleBannerParser.STAR_PREFIX 同字符类），确定是技能句位置。
  // 约束星级前缀才替换 = 不误伤正文里的普通「出了」；(?<!使) 防幂等自激。
  [/(?<!使)出了(?=\s*[★食☆*冷會ォ])/g, '使出了'],
];

/**
 * 对横幅 OCR 文本应用错字替换表（按序全局替换）。
 * 门控（isBannerText）与解析（normalize）**双双过表**——门控不过表则错字标记
 * 在进解析器前就整条被丢。
 */
export function applyBannerOcrReplace(text: string): string {
  let out = text;
  for (const [re, to] of BANNER_OCR_REPLACE) {
    out = out.replace(re, to);
  }
  return out;
}
