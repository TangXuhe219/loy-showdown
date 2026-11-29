/**
 * ADR-210 横幅证据留存冒烟（纯模块，node 直跑，零桩依赖）。
 * 锁定：尾段提取（真实 OCR 样本）/ 未匹配也留存 / TTL 窗口 / 未匹配查询 /
 *       尾段长度闸 / 新局重置。
 * 运行：node build_smoke_banner_evidence.mjs && node smoke_banner_evidence.out.mjs
 */
import * as assert from 'node:assert';
import {
  extractCastTail,
  getBannerEvidence,
  getUnmatchedBannerEvidence,
  noteBannerEvidence,
  peekBannerEvidence,
  resetBannerEvidence,
} from './src/lib/bannerEvidence';

// ── 尾段提取：实机 2026-10-09 05:29:32 三帧原文（OCR 噪声原样保留） ──
assert.equal(extractCastTail('先距的加油蟹使出了會4加油！'), '會4加油');
assert.equal(extractCastTail('先证的加油蟹使出了有4加油'), '有4加油');
assert.equal(extractCastTail('先泥的加油蟹使出了含4加油！'), '含4加油');
// 多标点连剥 + 前后空白
assert.equal(extractCastTail('  某宠使出了虫结阵！！！。  '), '虫结阵');
// 取**最后**一个锚点（横幅前缀里可能带「使出了」字样）
assert.equal(extractCastTail('使出了甲 某宠使出了乙'), '乙');
// 无锚点 / 空尾段 ⇒ null（调用方不猜）
assert.equal(extractCastTail('加油蟹力竭'), null);
assert.equal(extractCastTail('某宠使出了'), null);
assert.equal(extractCastTail(''), null);
// 长度闸（TAIL_MAX=24）
assert.equal(extractCastTail('某宠使出了' + '字'.repeat(40))?.length, 24);

// ── 未匹配在册名也记录（本 ADR 的核心：旧实现此处直接丢弃） ──
resetBannerEvidence();
assert.equal(getBannerEvidence(), null);
noteBannerEvidence('先距的加油蟹使出了會4加油！', '', 1_000);
const unmatched = peekBannerEvidence();
assert.ok(unmatched !== null);
assert.equal(unmatched!.name, '');
assert.equal(unmatched!.tail, '會4加油');
assert.equal(unmatched!.raw, '先距的加油蟹使出了會4加油！');
// 未匹配 ⇒ 供未收录行冻结用；不参与显示仲裁（getBannerEvidence().name 为空）
assert.equal(getUnmatchedBannerEvidence(6000, 1_500)?.tail, '會4加油');
assert.equal(getBannerEvidence(6000, 1_500)?.name, '');

// ── 匹配到在册名：不进入"未匹配候选面" ──
noteBannerEvidence('某宠使出了水泡盾', '水泡盾', 2_000);
assert.equal(getBannerEvidence(6000, 2_500)?.name, '水泡盾');
assert.equal(getUnmatchedBannerEvidence(6000, 2_500), null);

// ── TTL：过期即 null（默认 6s，与 F-43① 仲裁同窗） ──
assert.equal(getBannerEvidence(6000, 2_000 + 6001), null);
assert.equal(getBannerEvidence(6000, 2_000 + 6000)?.name, '水泡盾'); // 边界含等号

// ── 提取失败不覆盖既有证据（脏帧不该抹掉刚刚的好证据） ──
noteBannerEvidence('完全无关的文本', '', 3_000);
assert.equal(getBannerEvidence(6000, 3_000)?.name, '水泡盾');

// ── 新局重置 ──
resetBannerEvidence();
assert.equal(peekBannerEvidence(), null);
assert.equal(getUnmatchedBannerEvidence(6000, 1_000), null);

console.log('smoke_banner_evidence: all assertions passed');
