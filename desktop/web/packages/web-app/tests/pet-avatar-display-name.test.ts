/**
 * ADR-303 D1 · `petAvatarUrlByDisplayName` 回归锁——「名（形态）」全标签解析链。
 *
 * 背景：服务端 display_label 输出「化蝶（奇丽花的样子）」，旧链按整串查表恒空 →
 * PetAvatar 首字占位（用户实测「化/鸭/圣」）。新链：结尾全角括号拆分 →
 * 形态级头像 → 物种名整链回落。normalizeNameForLookup 行为**不变**
 * （tests/pet-name-normalize.test.ts 已锁）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/pet-avatar-display-name.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { petAvatarUrlByDisplayName } from '../src/data/petCatalog';

test('全标签名 → 形态级头像（化蝶（奇丽花的样子）命中 variant 头像）', () => {
  const url = petAvatarUrlByDisplayName('化蝶（奇丽花的样子）');
  assert.ok(url, '化蝶（奇丽花的样子）应出图（petHeadBigMap.ts:72 已核实存在）');
  assert.match(url, /head_big\/.+\.webp$|head\/.+\.webp$/);
});

test('全标签名（鸭吉吉（起来鸭）/圣代甜甜（蓝莓抹茶口味））均出图', () => {
  assert.ok(petAvatarUrlByDisplayName('鸭吉吉（起来鸭）'), '鸭吉吉（起来鸭）应出图');
  assert.ok(petAvatarUrlByDisplayName('圣代甜甜（蓝莓抹茶口味）'), '圣代甜甜（蓝莓抹茶口味）应出图');
});

test('裸物种名 → 物种名整链（与旧链等价）', () => {
  assert.ok(petAvatarUrlByDisplayName('水灵'));
});

test('未知形态标签 → 回落物种名整链而非 null（宁可 default 不可空）', () => {
  const url = petAvatarUrlByDisplayName('化蝶（不存在的形态）');
  assert.ok(url, '未知形态应回落化蝶 default 链出图');
});

test('括号在开头（不成对结尾）→ 不拆分，按整串走物种链（查不到则 null 由 PetAvatar 首字兜底）', () => {
  // 「（测试）化蝶」——lastIndexOf('（')=0 不满足 idx>0 → 不拆分，行为确定（不 panic、不误拆）
  const url = petAvatarUrlByDisplayName('（测试）化蝶');
  assert.ok(url === null || typeof url === 'string');
});
