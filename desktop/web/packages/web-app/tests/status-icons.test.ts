/**
 * 对战状态图标映射单测（2026-10-14 用户验收：对战界面状态图标——名词图鉴图标+数字+超5折叠）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/status-icons.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STATUS_ICON_FILE, statBuffIconFile, markIconFile } from '../src/core/statusIcons.ts';

test('异常状态 → 名词图鉴图标（中毒/灼烧/冻结/寄生；眩晕/麻痹回退文字）', () => {
  assert.equal(STATUS_ICON_FILE.poison, 'debuff_zhongdu.png');
  assert.equal(STATUS_ICON_FILE.burn, 'debuff_zhuoshao.png');
  assert.equal(STATUS_ICON_FILE.freeze, 'debuff_dongjie.png');
  assert.equal(STATUS_ICON_FILE.parasite, 'debuff_jisheng.png');
  assert.equal(STATUS_ICON_FILE.stun, undefined, '眩晕暂无图鉴图标 → 组件回退文字 chip');
  assert.equal(STATUS_ICON_FILE.paralysis, undefined);
});

test('属性增益/减益 label 前缀匹配（引擎 label 形如「物攻+100%」「速度+1」「能耗-2」）', () => {
  assert.equal(statBuffIconFile('物攻+100%', 'buff'), 'buff_wugongzengjia.png');
  assert.equal(statBuffIconFile('物攻-50%', 'debuff'), 'debuff_wugongjiangdi.png');
  assert.equal(statBuffIconFile('魔攻+100%', 'buff'), 'buff_mogongzengjia.png');
  assert.equal(statBuffIconFile('速度+1', 'debuff'), 'debuff_sudujiangdi.png');
  assert.equal(statBuffIconFile('威力+40', 'buff'), 'buff_jinengweilizengjia.png');
  assert.equal(statBuffIconFile('能耗-2', 'buff'), 'buff_nenghaojianshao.png');
  assert.equal(statBuffIconFile('能耗+2', 'debuff'), 'debuff_nenghaozengjia.png');
  // 吸光只有增益方向；减益方向回 null
  assert.equal(statBuffIconFile('吸血+50%', 'buff'), 'buff_xixue.png');
  assert.equal(statBuffIconFile('吸血-50%', 'debuff'), null);
  // 未知 label → null（回退 chip）
  assert.equal(statBuffIconFile('神秘效果+1', 'buff'), null);
});

test('印记中文名关键词匹配 → mark 图标', () => {
  assert.equal(markIconFile('中毒印记'), 'mark_zhongduyinji.png');
  assert.equal(markIconFile('湿润印记'), 'mark_shirunyinji.png');
  assert.equal(markIconFile('未知印记'), null);
});
