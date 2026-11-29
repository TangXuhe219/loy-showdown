/**
 * ADR-404（2026-11-24 实机）：协议显示名 → 引擎技能名归一 + 应对变体判定（TS 镜像）。
 *
 * 引擎级单点在 Rust `BattleSkillSpec::base_skill_name` / `is_counter_variant_name`
 * （wasm / ffi / Android 三条路都经它）。TS 这份只供本地用途（喂信念前归一 + 按名查引擎
 * 预览行）。**本文件向量与 `battle_skill_spec.rs::counter_name_tests` 逐条一致**——两侧
 * 测试钉死同一组输入输出，防两语言实现漂移；改一侧必须同改另一侧。
 *
 * 实机根因回顾：敌方「愿力冲击（武系）」428 点被 `rejected skill not carried` 整条丢弃；
 * 「应对！闪燃」681 点被按基础威力建模判矛盾（模型 246~361，应对版实为 4 倍威力）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isCounterVariantSkillName,
  protocolSkillNameToEngine,
  wishVariantLabel,
} from '../src/data/protocolBuiltinSkills.ts';

test('protocolSkillNameToEngine：应对前缀 + 愿力系别后缀都剥（与 Rust base_skill_name 同向量）', () => {
  assert.equal(protocolSkillNameToEngine('应对！毒囊'), '毒囊');
  assert.equal(protocolSkillNameToEngine('毒囊'), '毒囊');
  assert.equal(protocolSkillNameToEngine('愿力冲击（武系）'), '愿力冲击');
  assert.equal(protocolSkillNameToEngine('愿力冲击（普通系）'), '愿力冲击');
  assert.equal(protocolSkillNameToEngine('应对！愿力冲击（武系）'), '愿力冲击');
  assert.equal(protocolSkillNameToEngine('应对！愿力冲击'), '愿力冲击');
  // 未知系别槽回落裸名（dam_type 1/7）——本就不带后缀。
  assert.equal(protocolSkillNameToEngine('愿力冲击'), '愿力冲击');
  assert.equal(protocolSkillNameToEngine('  毒囊  '), '毒囊');
  assert.equal(protocolSkillNameToEngine(''), '');
});

test('protocolSkillNameToEngine：真名自带括号 / 中间片段 / 非规范后缀一律不动', () => {
  // 前缀在中间不算。
  assert.equal(protocolSkillNameToEngine('XX应对！毒囊'), 'XX应对！毒囊');
  // 技能真源里真实存在的带括号名。
  assert.equal(protocolSkillNameToEngine('大闹（Boss）'), '大闹（Boss）');
  assert.equal(protocolSkillNameToEngine('愿力冲击（废弃）'), '愿力冲击（废弃）');
  // 以「系）」结尾但不是规范写法。
  assert.equal(protocolSkillNameToEngine('某技（系）'), '某技（系）');
  // 4 字系别名是合法上限。
  assert.equal(protocolSkillNameToEngine('某技（机械幻影系）'), '某技');
  assert.equal(protocolSkillNameToEngine('某技（机械幻影光系）'), '某技（机械幻影光系）');
  assert.equal(protocolSkillNameToEngine('某技（武）（火系）'), '某技（武）');
  assert.equal(protocolSkillNameToEngine('某技武系）'), '某技武系）');
  // 后缀在中间不算。
  assert.equal(protocolSkillNameToEngine('某技（火系）·强化'), '某技（火系）·强化');
});

test('isCounterVariantSkillName：只认首部「应对！」（与 Rust is_counter_variant_name 同向量）', () => {
  assert.equal(isCounterVariantSkillName('应对！闪燃'), true);
  assert.equal(isCounterVariantSkillName('应对！愿力冲击（武系）'), true);
  assert.equal(isCounterVariantSkillName(' 应对！闪燃'), true);
  assert.equal(isCounterVariantSkillName('闪燃'), false);
  assert.equal(isCounterVariantSkillName('XX应对！闪燃'), false);
  assert.equal(isCounterVariantSkillName(''), false);
});

test('闭环：变体表生成的名字经归一后全部回到基础名', () => {
  // 7700001..19（核心版，威力 80）/ 7700101..119（应对版，威力 200）。
  for (let id = 7700001; id <= 7700019; id += 1) {
    const label = wishVariantLabel(id);
    if (!label) continue;
    assert.equal(
      protocolSkillNameToEngine(label.name),
      '愿力冲击',
      `核心版 ${id}「${label.name}」应归一到「愿力冲击」`,
    );
    assert.equal(isCounterVariantSkillName(label.name), false, `核心版 ${id} 不是应对变体`);
  }
  for (let id = 7700101; id <= 7700119; id += 1) {
    const label = wishVariantLabel(id);
    if (!label) continue;
    assert.equal(
      protocolSkillNameToEngine(label.name),
      '愿力冲击',
      `应对版 ${id}「${label.name}」应归一到「愿力冲击」`,
    );
    assert.equal(isCounterVariantSkillName(label.name), true, `应对版 ${id} 必须判为应对变体`);
  }
});
