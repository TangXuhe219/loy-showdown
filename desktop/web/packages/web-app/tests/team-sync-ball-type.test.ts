/**
 * 队伍云同步：咕噜球（ball_type）必须完整 round-trip（2026-12-05 P0 回归锁）。
 *
 * 背景（真实事故）：`teamSync.toSavedTeamSpec` 上传的每只精灵条目漏了 `ball_type`，
 * `resolvePetEntry` 恢复时也不读 ⇒ 云端 spec 无球种；上传后脏标被清，下一次自动合并
 * 判 take-remote，用云端副本覆盖本地 ⇒「队伍编辑里设了咕噜球，重新打开又是未指定」。
 * 同类字段缺口 2026-11-01 已发生过一次（random_slots），故这里同时锁上传、恢复、
 * 发布快照三个出口。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/team-sync-ball-type.test.ts
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台单测；种子数据用最小 fetch stub，不依赖私有数据包）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Team } from '../src/data/teamStore.ts';
import {
  buildTeamSnapshotJson,
  restoreTeamsFromCloud,
  toSavedTeamSpec,
} from '../src/api/teamSync.ts';

const PETS_JSON = {
  pets: [
    {
      id: 319,
      name: '陨星虫',
      family_id: 'family_126',
      forms: [
        {
          id: 536,
          pokedex_no: 319,
          form_uid: 'dadec818c9beee9e',
          game_base_conf_id: 3400,
          pet_name: '陨星虫',
          form_name: '',
          form_type: 'default',
          primary_type: 'bug',
          secondary_type: null,
          base_stats: {
            hp: 81,
            attack: 78,
            magic_attack: 78,
            defense: 76,
            magic_defense: 96,
            speed: 100,
          },
          trait: { id: 200137, name: '契约的形状', description: '', trait_uid: 'c463526ce7bac5ac' },
          skills: [],
        },
      ],
    },
  ],
};

function jsonResponse(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as Response;
}

/** 最小种子：只覆盖本用例实际读取的 pets.json / manifest.json；其余 404 走可选降级。 */
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.endsWith('/data/pets.json')) return jsonResponse(PETS_JSON);
  if (url.endsWith('/data/skills.json')) return jsonResponse({ skills: [] });
  if (url.endsWith('/data/manifest.json')) return jsonResponse({ pack_version: 'test-pack' });
  return { ok: false, status: 404, json: async () => ({}) } as Response;
}) as typeof fetch;

function teamWithBall(): Team {
  return {
    id: 'ball_roundtrip_team',
    name: '球种回归队',
    magicId: null,
    tags: [],
    description: '',
    updatedAt: 1796435844930,
    slots: Array.from({ length: 6 }, (_, i) =>
      i === 3
        ? {
            slotId: 'slot_3',
            pet: {
              familyId: 319,
              name: '陨星虫',
              iconUrl: null,
              formId: 536,
              nature: '开朗 速度+ 魔攻-',
              ivs: { hp: 60 },
              bloodline: 'type:bug',
              // 故意用 Android 旧数据的 PascalCase：上传必须归一为 canonical key。
              ballType: 'Insulated',
              skills: [],
              gameBaseConfId: 3400,
              gameSkillIds: null,
            },
            slotType: 'normal' as const,
            randomType: null,
          }
        : { slotId: `slot_${i}`, pet: null, slotType: 'normal' as const },
    ),
  };
}

test('上传 spec 携带 canonical ball_type（PascalCase 旧值归一）', async () => {
  const spec = await toSavedTeamSpec(teamWithBall());
  assert.equal(spec.pets.length, 1);
  assert.equal(spec.pets[0].ball_type, 'insulated');
});

test('从云端 spec 恢复后 ballType 不丢', async () => {
  const team = teamWithBall();
  const spec = await toSavedTeamSpec(team);
  const restored = await restoreTeamsFromCloud([
    {
      team_uid: spec.team_uid,
      team_name: spec.team_name,
      purpose: 'selfUse',
      pack_family_id: spec.pack_family_id,
      pack_version: spec.pack_version,
      team_identity: spec.team_identity,
      team_build_spec: spec,
      updated_at: new Date().toISOString(),
    },
  ]);
  assert.equal(restored.restored, 1);
  assert.equal(restored.teams[0].slots[3].pet?.ballType, 'insulated');
});

test('发布快照 members 携带 ball_type（广场详情消费）', async () => {
  const snapshot = JSON.parse(await buildTeamSnapshotJson(teamWithBall()));
  assert.equal(snapshot.members.length, 1);
  assert.equal(snapshot.members[0].ball_type, 'insulated');
});
