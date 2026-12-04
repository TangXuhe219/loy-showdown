/**
 * 咕噜球键跨端归一（2026-12-03 用户「保存后再编辑还是未指定」）。
 *
 * 根因：Android 旧实现落库 `BallType.name` = PascalCase（Insulated/SandWashing），
 * Web/Rust 词表为小写 camelCase ⇒ 编辑器显示未指定、引擎解析 None（速度 +50 丢失）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBallTypeKey } from '../src/data/petBuildBalls';
import { migrateTeamSkillIds, type Team } from '../src/data/teamStore';

test('normalizeBallTypeKey：PascalCase 旧数据 → canonical key', () => {
  assert.equal(normalizeBallTypeKey('Insulated'), 'insulated');
  assert.equal(normalizeBallTypeKey('SandWashing'), 'sandWashing');
  assert.equal(normalizeBallTypeKey('DarkStar'), 'darkStar');
  assert.equal(normalizeBallTypeKey('LightCatching'), 'lightCatching');
  assert.equal(normalizeBallTypeKey('insulated'), 'insulated');
  assert.equal(normalizeBallTypeKey('none'), null);
  assert.equal(normalizeBallTypeKey(''), null);
  assert.equal(normalizeBallTypeKey(null), null);
  // 未知值原样保留（不静默丢，交给上层显式处理）
  assert.equal(normalizeBallTypeKey('mysteryBall'), 'mysteryBall');
});

test('loadTeams 迁移：队伍槽位里的 PascalCase 球键归一', () => {
  const team = {
    id: 't1',
    name: '测试队',
    slots: [
      {
        slotId: 's1',
        pet: {
          familyId: 319,
          name: '陨星虫',
          iconUrl: null,
          nature: '开朗 速度+ 魔攻-',
          skills: [7130180],
          ballType: 'Insulated',
        },
      },
    ],
    magicId: null,
    tags: [],
    description: '',
    updatedAt: 1,
  } as unknown as Team;
  const migrated = migrateTeamSkillIds(team);
  assert.equal(migrated.slots[0].pet?.ballType, 'insulated');
  // 已是 canonical 时保持原对象（幂等）
  const again = migrateTeamSkillIds(migrated);
  assert.equal(again.slots[0].pet?.ballType, 'insulated');
});
