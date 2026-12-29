/**
 * RM-TRUTH-003 关联（2026-12-30）：薄预估能力等级账身份匹配守卫。
 *
 * 用户实测「我方力量增效后推断伤害没有增益」定因：等级账键名来自 clusterToName，
 * 我方 creature 快照帧 `name` 字段是玩家昵称（petName 缺席时回填进簇名表），引擎宠名
 * 是物种名 ⇒ protocolStageOf 旧实现严格字串相等恒 miss ⇒ attacker_stages 静默查 0，
 * 薄预估丢增益。敌方侧 statStageSnapshotByPet 走 samePetIdentity 而幸存（不对称）。
 *
 * 修复：protocolStageOf 匹配升级 = 精确相等 OR samePetIdentity（身份收敛）；
 * 薄预估 assumptions 显式列出已计等级（观测性：用户可直接核对增益有没有算进去）。
 * plain node --test 不能直接 import protocolTruthFeed / assistantBattleMirror（相对
 * 导入无扩展名）——沿用源文本守卫先例（adr582_bridge_counts 同型）。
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

test('守卫①：samePetIdentity 从真值层导出（身份匹配单点）', () => {
  assert.match(feed, /export function samePetIdentity\(/, 'samePetIdentity 未导出');
});

test('守卫②：protocolStageOf 匹配 = 精确相等 OR 身份匹配', () => {
  assert.match(
    mirror,
    /if \(normalizeNameForLookup\(e\.pet\) === key \|\| samePetIdentity\(e\.pet, petName\)\) sum \+= e\.value;/,
    'protocolStageOf 未走身份匹配（昵称键 ⇒ 我方等级静默查 0）',
  );
  assert.match(
    mirror,
    /import \{[\s\S]*?samePetIdentity,[\s\S]*?\} from '\.\/protocolTruthFeed';/,
    'mirror 未导入 samePetIdentity',
  );
});

test('守卫③：薄预估假设区显式列出已计等级（观测性）', () => {
  assert.match(mirror, /const stageAssumptionLines = /, '缺 stageAssumptionLines 助手');
  // 三处 payload（携带面 / 使用率面 / 常见配装面）都接入
  const uses = mirror.match(/\.\.\.stageAssumptionLines\(/g)?.length ?? 0;
  assert.equal(uses, 3, `stageAssumptionLines 接入数 = ${uses}（应 3 处 payload）`);
});
