/**
 * ADR-379 守卫：板行证据分级（纯函数）。
 *
 * 现场根因（局27 G27-3）：桌面 Rust 适配层从不装配 PanelSnapshot.skills/skillsKind
 * ⇒ 快照每槽恒 `none` ⇒ 旧判定把**协议已携带/已观测**的技也标「参考」。本函数把判定
 * 提成两级：协议面名成员（精确） > skillsKind（按槽） > 旧侧别口径（缺席兜底）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveSkillFaceEvidence } from '../src/lib/skillFaceEvidence.ts';

/** 与 `canonSkillName` 同义的最小归一口径（去空白/零宽；本测试只锁判定，不锁名字表）。 */
const canon = (n: string): string => (n ?? '').replace(/[\u200b-\u200d\ufeff\s]/g, '');

const base = { canon } as const;

test('★ 协议面有名 ⇒ 逐行按名成员判定（不再「整面一律参考」）', () => {
  const faceNames = ['折射', '棘突', '气泡', '闪燃'];
  const hit = resolveSkillFaceEvidence({
    ...base,
    side: 'enemy',
    skillName: '棘突',
    faceNames,
    slotKind: 'none', // 桌面实际形态：快照 kind 恒 none
  });
  assert.equal(hit.evidence, 'observed');
  assert.equal(hit.reason, 'face-membership');

  const miss = resolveSkillFaceEvidence({
    ...base,
    side: 'enemy',
    skillName: '毒囊',
    faceNames,
    slotKind: 'none',
  });
  assert.equal(miss.evidence, 'prior');
  assert.equal(miss.reason, 'face-membership');
});

test('协议面名与板行名有空白/零宽差异也算同一技能（归一后比对）', () => {
  const r = resolveSkillFaceEvidence({
    ...base,
    side: 'enemy',
    skillName: '\u200b愿力冲击（恶系） ',
    faceNames: ['愿力冲击（恶系）'],
  });
  assert.equal(r.evidence, 'observed');
});

test('无面名 ⇒ 回落 skillsKind：carried/pool 确认，engine/assumed/none 推断', () => {
  const run = (slotKind: string) =>
    resolveSkillFaceEvidence({ ...base, side: 'enemy', skillName: '棘突', faceNames: [], slotKind });
  assert.equal(run('carried').evidence, 'observed');
  assert.equal(run('pool').evidence, 'observed');
  assert.equal(run('engine').evidence, 'prior');
  assert.equal(run('assumed').evidence, 'prior');
  assert.equal(run('none').evidence, 'prior');
  assert.equal(run('carried').reason, 'slot-kind');
});

test('脸名与 kind 双缺席 ⇒ 旧侧别口径（我方确认/敌方推断），不新增猜测', () => {
  const my = resolveSkillFaceEvidence({ ...base, side: 'my', skillName: '棘突', faceNames: [] });
  assert.equal(my.evidence, 'observed');
  assert.equal(my.reason, 'side-default');
  const en = resolveSkillFaceEvidence({ ...base, side: 'enemy', skillName: '棘突', faceNames: [] });
  assert.equal(en.evidence, 'prior');
  assert.equal(en.reason, 'side-default');
});

test('面名全为空串/空白 ⇒ 视为无面（不得把空面当「零成员」把整板打成参考）', () => {
  const r = resolveSkillFaceEvidence({
    ...base,
    side: 'my',
    skillName: '棘突',
    faceNames: ['', '   '],
  });
  assert.equal(r.reason, 'side-default');
  assert.equal(r.evidence, 'observed');
});

test('未知 kind 串不参与判定（旧壳/未来枚举都走兜底）', () => {
  const r = resolveSkillFaceEvidence({
    ...base,
    side: 'enemy',
    skillName: '棘突',
    faceNames: [],
    slotKind: 'whatever',
  });
  assert.equal(r.reason, 'side-default');
});
