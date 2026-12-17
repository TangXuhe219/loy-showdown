/**
 * ADR-498 D2 · 引擎 hp/energy 与协议真值对齐判定（纯函数）单测。
 *
 * 判定用于收束窗口清窗门控：对齐才清窗；未对齐（下一回合真值领先 / 占位漂移 / 回合末
 * 能量效果等）保留窗口，连续保留达阈值由 poller 兜底释放。保守口径：协议有真值但引擎
 * 找不到匹配宠/无法比对 ⇒ 未对齐（防假清窗）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { isEngineHpEnergyAligned } from '../src/lib/engineTruthAlignment.ts';

const exactMatch = (a: string, b: string): boolean => a === b;

test('对齐：hp 在容差内且能量相等 ⇒ true', () => {
  const ok = isEngineHpEnergyAligned(
    {
      my: [{ name: '花衣蝶', hp: 372, max_hp: 514, energy: 8 }],
      enemy: [{ name: '邪眼巨魔', hp: 320, max_hp: 410, energy: 6 }],
    },
    {
      hp: { 'my|花衣蝶': { hp: 371, hpMax: 514 }, 'enemy|邪眼巨魔': { hp: 320, hpMax: 410 } },
      energy: { 'my|花衣蝶': 8, 'enemy|邪眼巨魔': 6 },
    },
    exactMatch,
  );
  assert.equal(ok, true);
});

test('未对齐：hp 差 >1 / 能量不等 / 真值领先下一回合（引擎保持旧值）⇒ false', () => {
  const engine = {
    my: [{ name: '花衣蝶', hp: 372, max_hp: 514, energy: 8 }],
    enemy: [{ name: '邪眼巨魔', hp: 320, max_hp: 410, energy: 6 }],
  };
  // 下一回合真值领先：引擎 step 后 372，真值已扣到 230
  assert.equal(
    isEngineHpEnergyAligned(
      engine,
      { hp: { 'my|花衣蝶': { hp: 230, hpMax: 514 } }, energy: {} },
      exactMatch,
    ),
    false,
  );
  // 能量不等（如回合末回能效果致协议 cast 时刻值与引擎对不上）
  assert.equal(
    isEngineHpEnergyAligned(
      engine,
      { hp: {}, energy: { 'my|花衣蝶': 10 } },
      exactMatch,
    ),
    false,
  );
});

test('保守口径：协议有 hp 真值但引擎找不到匹配宠 / max_hp<=0 ⇒ false（防假清窗）', () => {
  assert.equal(
    isEngineHpEnergyAligned(
      { my: [{ name: '别的宠', hp: 372, max_hp: 514 }], enemy: [] },
      { hp: { 'my|花衣蝶': { hp: 372, hpMax: 514 } }, energy: {} },
      exactMatch,
    ),
    false,
  );
  assert.equal(
    isEngineHpEnergyAligned(
      { my: [{ name: '花衣蝶', hp: 0, max_hp: 0 }], enemy: [] },
      { hp: { 'my|花衣蝶': { hp: 372, hpMax: 514 } }, energy: {} },
      exactMatch,
    ),
    false,
  );
  // 能量真值存在但引擎无对应宠 ⇒ 同样保守 false
  assert.equal(
    isEngineHpEnergyAligned(
      { my: [], enemy: [] },
      { hp: {}, energy: { 'my|花衣蝶': 8 } },
      exactMatch,
    ),
    false,
  );
});

test('无协议真值（开局未观测）⇒ true（无领先证据可放行）', () => {
  assert.equal(
    isEngineHpEnergyAligned(
      { my: [{ name: '花衣蝶', hp: 514, max_hp: 514 }], enemy: null },
      { hp: {}, energy: {} },
      exactMatch,
    ),
    true,
  );
});
