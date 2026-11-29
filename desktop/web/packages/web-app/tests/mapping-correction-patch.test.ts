/**
 * 映射手动更正合并层单测（ADR-057 · battlePatch corrections 内存层）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/mapping-correction-patch.test.ts
 *
 * 覆盖：WS `mapping_correction` 消息应用 → resolveCorrectedPet/Skill 解析；
 * 契约外消息（缺目标字段 / game_id 非数值）静默忽略；未命中返回 undefined。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  applyMappingCorrection,
  resolveCorrectedPet,
  resolveCorrectedSkill,
} from '../src/lib/battlePatch.ts';

test('applyMappingCorrection：pet/skill 更正进合并层并可解析', () => {
  assert.equal(
    applyMappingCorrection({
      type: 'mapping_correction',
      mapping_type: 'pet',
      old_game_id: 3753,
      target_form_uid: 'bfdaefdd2625eb33',
      target_name: '飞飞钥',
    }),
    true,
  );
  assert.deepEqual(resolveCorrectedPet(3753), { formUid: 'bfdaefdd2625eb33', name: '飞飞钥' });

  assert.equal(
    applyMappingCorrection({
      type: 'mapping_correction',
      mapping_type: 'skill',
      old_game_id: 7180420,
      target_skill_uid: 'abc123def4567890',
      target_name: '虫结阵',
    }),
    true,
  );
  assert.deepEqual(resolveCorrectedSkill(7180420), { skillUid: 'abc123def4567890', name: '虫结阵' });
});

test('applyMappingCorrection：契约外消息静默忽略（不进合并层）', () => {
  // 缺目标字段（pet 无 target_form_uid）
  assert.equal(
    applyMappingCorrection({ type: 'mapping_correction', mapping_type: 'pet', old_game_id: 1111, target_name: 'x' }),
    false,
  );
  // game_id 非数值
  assert.equal(
    applyMappingCorrection({
      type: 'mapping_correction',
      mapping_type: 'skill',
      old_game_id: undefined,
      target_skill_uid: 's1',
      target_name: 'x',
    }),
    false,
  );
  assert.equal(resolveCorrectedPet(1111), undefined);
});

test('resolveCorrected*：未命中返回 undefined', () => {
  assert.equal(resolveCorrectedPet(999999), undefined);
  assert.equal(resolveCorrectedSkill(999999), undefined);
});
