/**
 * ADR-588 §3 守卫：先手速度观测随行带敌方速度能力等级净层数。
 *
 * 为什么：`observe_speed_candidates` 先手反解需把敌方速度等级折进比较基准（引擎
 * `speed_stage_flat` 同源 ±10/层）；否则反解 base 面板吸收等级效应，信念世界
 * `materialize_world_state` 覆盖 `spec.stats` 又保留种子 Typed Speed ⇒ 速度双计。
 * 采集层随事件带 `statStageSnapshotByPet` 的 speed 层（与伤害观测同源单点；键缺失
 * 不猜——历史台账旧事件不带该键，Rust 保持旧行为不折算）。
 * plain node --test 不能直接 import protocolTruthFeed / assistantBattleMirror（相对
 * 导入无扩展名）——沿用源文本守卫先例（stage_lookup_identity 同型）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const feed = readFileSync(
  new URL('../src/lib/protocolTruthFeed.ts', import.meta.url),
  'utf8',
);
const mirror = readFileSync(
  new URL('../src/lib/assistantBattleMirror.ts', import.meta.url),
  'utf8',
);

test('守卫①：statStageSnapshotByPet 从真值层导出（速度等级快照单点）', () => {
  assert.match(
    feed,
    /export function statStageSnapshotByPet\(/,
    'statStageSnapshotByPet 未导出',
  );
});

test('守卫②：pushSpeedOrderingObservation 带上 statStageSnapshotByPet 的 speed 层', () => {
  assert.match(
    mirror,
    /import \{[\s\S]*?statStageSnapshotByPet,[\s\S]*?\} from '\.\/protocolTruthFeed';/,
    'mirror 未导入 statStageSnapshotByPet',
  );
  assert.match(
    mirror,
    /const enemySpeedStage = statStageSnapshotByPet\('enemy', enemyPetName\)\?\.speed;/,
    '先手观测未取 statStageSnapshotByPet 的 speed 层',
  );
  assert.match(
    mirror,
    /typeof enemySpeedStage === 'number' && Number\.isFinite\(enemySpeedStage\)/,
    'speed 层缺失/非法值应不猜（不写 enemy_stages）',
  );
  assert.match(
    mirror,
    /enemy_stages: \{ speed: enemySpeedStage \}/,
    '速度观测事件未携带 enemy_stages.speed',
  );
  assert.match(
    mirror,
    /ordering,\s*\n\s*\.\.\.enemySpeedStages,/,
    '速度观测事件未展开 enemySpeedStages',
  );
});
