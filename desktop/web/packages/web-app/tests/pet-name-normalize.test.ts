/**
 * 名字归一头像查表回归（2026-10-14 用户报告霹雳迪迪头像落空根因锁死）。
 *
 * 实际行为验证：
 * 1. normalizeNameForLookup 剥零宽（U+200B~U+200D/U+FEFF）与不间断空格（U+00A0）、
 *    折叠空白；
 * 2. 带零宽前缀的「​​霹雳迪迪」查小头像能命中与干净名相同的资源
 *    （历史缺陷：协议名单混入 U+200B ⇒ 精确字符串查表落空 ⇒ 首字占位空白圆）；
 * 3. 干净名行为不变（回归底线）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/pet-name-normalize.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeNameForLookup,
  petHeadUrlByPetName,
  petHeadUrlByPetNameForm,
  spriteThumbUrlByPetName,
} from '../src/data/petCatalog';

const DIRTY = '\u200B\u200B霹雳迪迪'; // 2 个 U+200B 前缀（协议实测形态）

test('normalizeNameForLookup 剥零宽/不间断空格并折叠空白', () => {
  assert.equal(normalizeNameForLookup(DIRTY), '霹雳迪迪');
  assert.equal(normalizeNameForLookup('霹 雳﻿迪 迪 '), '霹雳迪迪');
  assert.equal(normalizeNameForLookup('霹雳迪迪'), '霹雳迪迪');
  assert.equal(normalizeNameForLookup(null), '');
});

test('脏名查小头像与干净名同图（霹雳迪迪回归）', () => {
  const clean = petHeadUrlByPetName('霹雳迪迪');
  const dirty = petHeadUrlByPetName(DIRTY);
  assert.ok(clean, '干净名应命中头像');
  assert.equal(dirty, clean, '零宽脏名必须归一后命中同一头像');
  assert.ok(clean!.endsWith('headicon_256_conf_3737.webp'), `实际落图=${clean}`);
});

test('脏名查形态级头像/立绘缩略图同归一', () => {
  const formUrl = petHeadUrlByPetNameForm(DIRTY, '');
  assert.equal(formUrl, null, '形态名为空按设计返回 null（调用方回落名字级）');
  const sprite = spriteThumbUrlByPetName(DIRTY);
  const spriteClean = spriteThumbUrlByPetName('霹雳迪迪');
  assert.ok(spriteClean, '干净名应命中立绘缩略图');
  assert.equal(sprite, spriteClean);
});
