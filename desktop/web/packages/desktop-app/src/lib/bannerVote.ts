/**
 * 横幅多帧读数投票（ADR-100 收尾批 · 2026-10-12）。
 *
 * 依据（实局数据）：watcher 对同一条横幅的动画期多次 OCR 产生系统性变体——
 * 「召唤了」→「召晚了/召映了」（形近错字随机出现）。单帧读数错哪个字符是随机的，
 * 多数表决可消随机错（同一显示期内正确读数通常占多数或与主干一致）。
 *
 * 算法（纯函数）：以**最长文本**为主干，逐字符位置取队列内众数（短文本缺席位置
 * 不计票；平票取主干字符）。在解析（parseBannerText）之前接入——投票喂解析，
 * ADR-099 的闭集对齐继续在解析内兜底。
 *
 * 队列语义由调用方（bannerWatch）维护：同区域滑窗（TTL 内读数）+ 横幅消失即清。
 */
export const VOTE_WINDOW_MS = 2500;

/** 字符级多数表决（纯函数）。空队列返回 ''。 */
export function voteTexts(texts: string[]): string {
  const valid = texts.map((t) => t.trim()).filter(Boolean);
  if (valid.length === 0) return '';
  if (valid.length === 1) return valid[0];
  const trunk = valid.reduce((a, b) => (b.length > a.length ? b : a));
  let out = '';
  for (let i = 0; i < trunk.length; i++) {
    const counts = new Map<string, number>();
    for (const t of valid) {
      if (i < t.length) {
        const ch = t[i];
        counts.set(ch, (counts.get(ch) ?? 0) + 1);
      }
    }
    if (counts.size === 0) break;
    let bestCh = trunk[i];
    let bestN = -1;
    for (const [ch, n] of counts) {
      // 众数；平票偏向主干字符（主干=最长读数，信息量最大）。
      if (n > bestN || (n === bestN && ch === trunk[i])) {
        bestCh = ch;
        bestN = n;
      }
    }
    out += bestCh;
  }
  return out;
}

/** 每区域滑窗投票器（模块态由调用方持有；横幅消失/新局由调用方清）。 */
export class BannerVoteWindow {
  private queues = new Map<string, Array<{ t: number; text: string }>>();

  /** 喂入新读数并返回融合文本（TTL 外旧读数先淘汰）。 */
  vote(key: string, text: string, now: number): string {
    const q = (this.queues.get(key) ?? []).filter((e) => now - e.t <= VOTE_WINDOW_MS);
    if (text.trim()) q.push({ t: now, text });
    this.queues.set(key, q);
    return voteTexts(q.map((e) => e.text));
  }

  /** 横幅消失语义：该区域读数窗清空（下一次显示期重新起票）。 */
  clear(key: string): void {
    this.queues.delete(key);
  }

  clearAll(): void {
    this.queues.clear();
  }
}
