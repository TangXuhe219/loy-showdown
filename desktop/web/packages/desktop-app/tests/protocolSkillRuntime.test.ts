/**
 * ADR-459 P2-1：协议技能回合态真值行装配（skillRuntime）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSkillRuntimePayload } from '../src/lib/protocolSkillRuntime.ts';

const names: Record<number, string> = {
  7021130: '吓退',
  7150310: '羽翼庇护',
  7000010: '聚能',
};
const nameOf = (id: number): string | null => names[id] ?? null;

test('skillRuntime：动态技能栏 + 蓄力 id + 状态/cdRound 原样装配', () => {
  const out = buildSkillRuntimePayload(
    {
      chargingSkillId: 7021130,
      dynamicSkills: [
        { skillId: 7021130, state: 2, cdRound: 20 },
        { skillId: 7150310, state: 1, cdRound: 0 },
      ],
    },
    nameOf,
  );
  assert.deepEqual(out, {
    observed: true,
    chargingSkillId: 7021130,
    chargingSkillName: '吓退',
    skills: [
      { skillId: 7021130, name: '吓退', state: 2, cdRound: 20 },
      { skillId: 7150310, name: '羽翼庇护', state: 1, cdRound: 0 },
    ],
  });
});

test('skillRuntime：chargingSkillId=0 表示已观测未蓄力；未知技能不带 name（交 Rust 显式降级）', () => {
  const out = buildSkillRuntimePayload(
    {
      chargingSkillId: 0,
      dynamicSkills: [{ skillId: 7999999, state: 2 }],
    },
    nameOf,
  );
  assert.deepEqual(out, {
    observed: true,
    chargingSkillId: 0,
    skills: [{ skillId: 7999999, state: 2 }],
  });
});

test('skillRuntime：缺 chargingSkillId 时不伪造 0；动态栏空/缺失 = undefined（未观测）', () => {
  const missingCharging = buildSkillRuntimePayload(
    { dynamicSkills: [{ skillId: 7000010, state: 1 }] },
    nameOf,
  );
  assert.ok(missingCharging);
  assert.equal('chargingSkillId' in missingCharging, false);
  assert.equal(buildSkillRuntimePayload({ chargingSkillId: 0, dynamicSkills: [] }, nameOf), undefined);
  assert.equal(buildSkillRuntimePayload({ chargingSkillId: 0 }, nameOf), undefined);
});
