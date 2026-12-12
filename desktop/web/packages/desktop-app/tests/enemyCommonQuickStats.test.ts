/**
 * 常见配装六维 → 快算载荷契约单测（2026-12-12 实机回归修复）。
 *
 * 事故：ADR-441 F2（2026-12-01）把 camelCase `Stats`（`magicAttack`）原样展开进
 * `battle_quick_damage` 载荷，Rust `QuickCombatant` 要 snake_case `magic_attack`
 * ⇒ 每条估算 `bad_json: missing field 'magic_attack'`，板行/率行自 12-02 起整局全灭
 * （assistant.log：12-01 103/250 有值 → 12-02 起恒 0）。
 * 本测试锁两点：①转换器逐字段映射；②载荷含契约必需键、不含 camelCase 残留。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { commonStatsForQuickPayload } from '../src/lib/enemyCommonBuild.ts';

/** Rust `QuickCombatant` 必填六键（boundary-common/quick_estimate.rs；缺一即 bad_json）。 */
const QUICK_CONTRACT_KEYS = [
  'hp',
  'attack',
  'magic_attack',
  'defense',
  'magic_defense',
  'speed',
] as const;

test('转换器：camelCase Stats → snake_case 载荷六维（逐字段）', () => {
  const out = commonStatsForQuickPayload({
    hp: 445,
    attack: 139,
    magicAttack: 145,
    defense: 191,
    magicDefense: 203,
    speed: 170,
  });
  assert.deepEqual(out, {
    hp: 445,
    attack: 139,
    magic_attack: 145,
    defense: 191,
    magic_defense: 203,
    speed: 170,
  });
});

test('契约守卫：载荷 JSON 含全部 QuickCombatant 必填键，且无 camelCase 残留', () => {
  // 事故原形：`{ ...stats }` 直展后载荷只有 magicAttack/magicDefense
  const buggy = JSON.stringify({
    attacker: { hp: 445, attack: 139, magicAttack: 145, defense: 191, magicDefense: 203, speed: 170, types: ['fire'] },
    skill: { power: 90, category: 'magical' },
  });
  assert.ok(!buggy.includes('"magic_attack"'), '事故形态复现：直展不含 snake_case 键');

  const fixed = JSON.stringify({
    attacker: {
      ...commonStatsForQuickPayload({
        hp: 445, attack: 139, magicAttack: 145, defense: 191, magicDefense: 203, speed: 170,
      }),
      types: ['fire'],
    },
    skill: { power: 90, category: 'magical' },
  });
  for (const key of QUICK_CONTRACT_KEYS) {
    assert.ok(fixed.includes(`"${key}"`), `载荷缺契约键 ${key}`);
  }
  assert.ok(!fixed.includes('"magicAttack"') && !fixed.includes('"magicDefense"'), '载荷残留 camelCase 键');
});
