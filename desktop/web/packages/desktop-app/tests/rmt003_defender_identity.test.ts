/**
 * RM-TRUTH-003 D1 回归守卫（2026-12-29）：信念观测防守方身份 = 伤害行受击宠。
 *
 * 定因（反馈 #104/#109 实测）：换人 → 同回合受击（R13 卡瓦重：换入首回合被俯冲猛击
 * 1035 击杀）时，旧口径 our_pet_name = 采集时刻**出战名**（换人前旧宠恶魔狼，恶系）
 * ⇒ 引擎按旧宠算克制（翼→恶 ×1），真受击宠卡瓦重（草）翼克草应 ×2 ⇒ 观测落模型
 * 区间外判假矛盾；R8 光→影狸（幽）×2 缺失同理（我方其余宠全不克光系，×1 对任何
 * 错身选择都成立，无法靠区间反推）。
 *
 * 修复口径：敌攻我（direction=attacker）时 our_pet_name 用伤害行**受击宠名**
 * （协议 target 簇解，采集时刻冻结，`ProtocolDamageObs.targetPetName`）；
 * target 名缺席回落旧 ourPetName（不猜，L1-019）；defender 方向我方是攻方，不变。
 *
 * plain node --test 不能直接 import protocolTruthFeed / assistantBattleMirror（相对
 * 导入无扩展名）——沿用 adr582_bridge_counts 的「源文本守卫」先例：断言冻结点、
 * 类型字段、转发选择三处接线在源码中存在（回退任一处本测试变红）。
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

test('D1 守卫①：伤害行采集时冻结受击宠名 targetPetName', () => {
  // 接口字段在 ProtocolDamageObs 上（ourPetName 邻位）
  assert.match(
    feed,
    /ourPetName: string \| null;\s*\n\s*\/\*\* RM-TRUTH-003 D1[\s\S]*?\*\/\s*\n\s*targetPetName: string \| null;/,
    'ProtocolDamageObs 缺 targetPetName 字段（受击宠名冻结）',
  );
  // 推入点随 ourPetName 同步冻结
  assert.match(
    feed,
    /ourPetName: myNameAtCast \|\| null,\s*\n\s*\/\/ RM-TRUTH-003 D1：受击宠名随采集冻结（消费端敌攻我时按它定位防守方）。\s*\n\s*targetPetName: name \|\| null,/,
    '伤害观测推入点未冻结 targetPetName',
  );
});

test('D1 守卫②：转发器敌攻我时用受击宠名定位防守方', () => {
  // 选择逻辑：attacker 方向 target 名优先、缺席回落 ourPetName；defender 方向不变
  assert.match(
    mirror,
    /const defenderPetName =\s*\n\s*r\.direction === 'attacker' \? r\.targetPetName \|\| r\.ourPetName : r\.ourPetName;/,
    '转发器缺 defenderPetName 选择（受击宠名优先/缺席回落）',
  );
  // 观测载荷消费 defenderPetName（旧无条件 our_pet_name: r.ourPetName 已移除）
  assert.match(
    mirror,
    /\.\.\.\(defenderPetName \? \{ our_pet_name: defenderPetName \} : \{\}\),/,
    '观测载荷未消费 defenderPetName',
  );
  assert.doesNotMatch(
    mirror,
    /\.\.\.\(r\.ourPetName \? \{ our_pet_name: r\.ourPetName \} : \{\}\)/,
    '旧无条件 our_pet_name 接线仍在（换人滞后假矛盾回归口）',
  );
});

test('D1 守卫③：defender 方向不受影响（我方攻敌仍用出战名）', () => {
  // 选择表达式对 defender 分支保持 r.ourPetName（不做 target 替换）
  const m = mirror.match(
    /const defenderPetName =\s*\n\s*r\.direction === 'attacker' \? r\.targetPetName \|\| r\.ourPetName : (r\.ourPetName);/,
  );
  assert.ok(m, 'defender 分支选择表达式形状变化，人工复核');
  assert.equal(m![1], 'r.ourPetName');
});
