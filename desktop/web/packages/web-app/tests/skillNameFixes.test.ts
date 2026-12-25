/**
 * 技能名权威修正回归（2026-11-20 · 用户「振翅显示成虫蛊，十个版本还在犯」）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/skillNameFixes.test.ts
 *
 * 锁两件事：已知错位 id 必须返回当前版本游戏名；真实名（7130280=虫蛊 / 7070270=相位移动）
 * 不得被误覆盖。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalSkillGameId,
  canonicalSkillGameIdList,
  canonicalSkillName,
  legacySkillGameId,
} from '../src/data/skillNameFixes';

test('已知 id 错位按 SKILL_CONF 正名', () => {
  assert.equal(canonicalSkillName(7130330, '虫蛊'), '振翅');
  assert.equal(canonicalSkillName(7070290, '相位移动'), '过山车');
  assert.equal(canonicalSkillName(7120270, '腐化'), '溶解');
  assert.equal(canonicalSkillName(7200001, '大爆炸'), '水刃');
});

test('真实名不被覆盖', () => {
  assert.equal(canonicalSkillName(7130280, '虫蛊'), '虫蛊');
  assert.equal(canonicalSkillName(7070270, '相位移动'), '相位移动');
});

test('未知 id 保留原名', () => {
  assert.equal(canonicalSkillName(9999999, '撞击'), '撞击');
});

// ── 2026-12-03（DBT-DATA-086）：旧 7999xxx → 协议 id 单向收敛 ──

test('旧本地 id 收敛到协议 id（21 组）', () => {
  assert.equal(canonicalSkillGameId(7999148), 7130330); // 振翅
  assert.equal(canonicalSkillGameId(7999184), 7070290); // 过山车
  assert.equal(canonicalSkillGameId(7999164), 7070250); // 减压阀
  assert.equal(canonicalSkillGameId(7999160), 7070280); // 微型斥候
  assert.equal(canonicalSkillGameId(7999116), 7120270); // 溶解
  assert.equal(canonicalSkillGameId(7999108), 7180160); // 贪婪
  assert.equal(canonicalSkillGameId(7999134), 7160380); // 加油
  assert.equal(canonicalSkillGameId(7999123), 7090430); // 冷凝
});

test('新协议 id / 未知 id / 0 原样返回', () => {
  assert.equal(canonicalSkillGameId(7130330), 7130330);
  assert.equal(canonicalSkillGameId(7130280), 7130280);
  assert.equal(canonicalSkillGameId(9999999), 9999999);
  assert.equal(canonicalSkillGameId(0), 0);
  assert.equal(canonicalSkillGameId(null), 0);
});

test('列表归一 + 去重（旧/新同技能只留一个，保序）', () => {
  assert.deepEqual(
    canonicalSkillGameIdList([7999148, 7130330, 7130130, null, 0]),
    [7130330, 7130130],
  );
  assert.deepEqual(canonicalSkillGameIdList([7999184, 7999160, 7999184]), [7070290, 7070280]);
});

// ── 2026-12-25：协议 id → 服务端旧键空间 id 兜底 ──

test('协议 id 映回旧本地 id（服务端技能反馈/评分键空间兼容）', () => {
  assert.equal(legacySkillGameId(7170290), 7999113); // 撞鬼
  assert.equal(legacySkillGameId(7090430), 7999123); // 冷凝
  assert.equal(legacySkillGameId(7070290), 7999184); // 过山车
});

test('旧 id / 非映射 id / 0 原样返回', () => {
  assert.equal(legacySkillGameId(7999113), 7999113);
  assert.equal(legacySkillGameId(7130280), 7130280);
  assert.equal(legacySkillGameId(0), 0);
  assert.equal(legacySkillGameId(null), 0);
});
