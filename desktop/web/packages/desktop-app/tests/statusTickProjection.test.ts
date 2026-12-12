/**
 * 状态技 tick 投影单测（ADR-470 批3 · 2026-12-12 用户口径「引燃的层数可以直接算出来」）。
 *
 * 判别锚（账本 ledger_1797081231085_11024_1）：陨星虫 maxHp=359 草系，灼烧 10 层 →
 * 协议 tick 143（floor(359×0.02×10×2.0)）⇒ perLayer=14（floor(359×0.02×1×2.0)=14.36→14，
 * 引擎下发值）×10 层 ≈ 140（round(10×14)=140；协议 143 的差来自引擎 perLayer 先取整，
 * 投影按引擎下发值算 = 与结算条同源口径，非逐位协议复刻——标注估算语义）。
 * 冻结特殊：投影死线（maxHp×5%×层数），不并入 DoT 首跳合计。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { statusTickProjection } from '../src/lib/skillStatusDelta.ts';

/** 引擎结算视图夹具（数值口径 = maxHp 359 草系受害：灼烧 perLayer 14、毒 10、寄生 7）。 */
const SETTLE_359_GRASS = {
  statuses: [
    { kind: 'poisonMark', perLayer: 10, stacks: 0, total: 0 },
    { kind: 'poison', perLayer: 10, stacks: 0, total: 0 },
    { kind: 'parasite', perLayer: 7, stacks: 0, total: 0 },
    { kind: 'burn', perLayer: 14, stacks: 0, total: 0 },
  ],
  freeze: { perLayer: 17 },
} as const;

test('引燃投影：burn+10 ⇒ 首跳 140（10×perLayer14）', () => {
  const p = statusTickProjection({ burn: 10 }, SETTLE_359_GRASS as never);
  assert.ok(p, '有灼烧层且有结算视图 ⇒ 必有投影');
  assert.equal(p.parts.length, 1);
  assert.equal(p.parts[0].kind, 'burn');
  assert.equal(p.parts[0].layers, 10);
  assert.equal(p.parts[0].perLayer, 14);
  assert.equal(p.parts[0].firstTick, 140);
  assert.equal(p.firstTickTotal, 140);
  assert.equal(p.freezeLine, null);
});

test('多状态：灼+10 寄+4 ⇒ 首跳合计 168（140+28）', () => {
  const p = statusTickProjection({ burn: 10, parasite: 4 }, SETTLE_359_GRASS as never);
  assert.ok(p);
  assert.equal(p.parts.length, 2);
  assert.equal(p.firstTickTotal, 140 + 28);
});

test('冻结投影：冻+2 ⇒ 死线 34（2×17），不进 DoT 首跳合计', () => {
  const p = statusTickProjection({ freeze: 2 }, SETTLE_359_GRASS as never);
  assert.ok(p);
  assert.equal(p.freezeLine, 34);
  assert.equal(p.firstTickTotal, 0);
  assert.equal(p.parts.length, 0);
});

test('零层行可用：目标未中灼烧（stacks=0）也能投影（引燃尚未落地场景）', () => {
  // SETTLE_359_GRASS 的全部行 stacks=0 —— 恰是「引燃将施加」的投影场景
  const p = statusTickProjection({ burn: 10 }, SETTLE_359_GRASS as never);
  assert.ok(p && p.parts[0].firstTick === 140);
});

test('诚实缺口：目标免疫（结算视图无该行）⇒ null，不冒充 0', () => {
  const immune = { statuses: [{ kind: 'poison', perLayer: 10, stacks: 0, total: 0 }], freeze: { perLayer: 17 } };
  const p = statusTickProjection({ burn: 10 }, immune as never);
  assert.equal(p, null, '灼烧行缺失（火系免疫）⇒ 无投影');
});
