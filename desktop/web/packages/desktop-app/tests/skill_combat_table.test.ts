/**
 * 单测：游戏技能战斗表合并（2026-11-14 · 局14 实机取证）。
 *
 * 运行：`node --test tests/skill_combat_table.test.ts`（Node 22 原生类型擦除）
 *
 * 背景数字（ledger_1794656762898，39 回合）：我方 312 个携带槽里 **42.5% 的 id
 * 图鉴 `skills.json` 没有行**（羽化加速/遁地/三连破/取念/水1/聚能…）⇒ 技能面丢技 +
 * 引擎快照 power=0 ⇒ 「技能不对 / 没有伤害预估」。本表由 pak `SKILL_CONF` 生成。
 *
 * 锁定语义：
 * 1. 图鉴缺行 ⇒ 用游戏表补全（power/type/energyCost/category 全带）；
 * 2. 图鉴有行但威力/属性/能耗不同 ⇒ 按游戏表校正（图鉴导出可能落后一个版本）；
 * 3. **priority 不参与合并**（配置 `skill_priority` 5/6/10 与图鉴 0/1/-1 不同量纲，
 *    覆盖会破坏 P4 迅捷/先手观测门控）；
 * 4. name 不被研发代号覆盖（显示层有官方名基线 + 占位过滤）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeGameSkillConf, type SkillCombatMeta } from '../src/lib/skillCombatTable.ts';

function conf(skills: Record<string, Record<string, unknown>>) {
  return { schema: 1, skills } as never;
}

test('缺行补全：图鉴没有的 id 从游戏表补出完整战斗元数据', () => {
  const table = new Map<number, SkillCombatMeta>();
  const stats = mergeGameSkillConf(
    table,
    conf({
      '7050440': { name: '水1', type: 'water', power: 80, energyCost: 2, category: 'magical' },
    }),
  );
  assert.equal(stats.filled, 1);
  assert.equal(stats.overridden, 0);
  const row = table.get(7050440);
  assert.ok(row);
  assert.equal(row.name, '水1');
  assert.equal(row.type, 'water');
  assert.equal(row.power, 80);
  assert.equal(row.energyCost, 2);
  assert.equal(row.category, 'magical');
});

test('已有行校正：威力/属性/能耗/分类以游戏表为准（旧图鉴落后一版）', () => {
  const table = new Map<number, SkillCombatMeta>([
    [7070290, { name: '相位移动', type: '', power: 0, energyCost: 0, priority: 0 }],
  ]);
  const stats = mergeGameSkillConf(
    table,
    conf({ '7070290': { name: '过山车', type: 'machine', power: 0, energyCost: 8, category: 'status' } }),
  );
  assert.equal(stats.overridden, 1);
  const row = table.get(7070290);
  assert.ok(row);
  // 名称保留（显示层用官方名基线，不被研发代号顶掉）
  assert.equal(row.name, '相位移动');
  assert.equal(row.type, 'machine');
  assert.equal(row.energyCost, 8);
  assert.equal(row.category, 'status');
});

test('priority 不参与合并：图鉴先手值不被配置的 5/6 覆盖', () => {
  const table = new Map<number, SkillCombatMeta>([
    [7000010, { name: '聚能', type: 'dark', power: 0, energyCost: 0, priority: 1 }],
  ]);
  mergeGameSkillConf(
    table,
    conf({ '7000010': { name: '聚能', type: 'dark', power: 0, energyCost: 0, priority: 5 } }),
  );
  assert.equal(table.get(7000010)?.priority, 1, '图鉴 priority 必须保留');
});

test('补全行的 priority 记 0（未知，不搬配置量纲）', () => {
  const table = new Map<number, SkillCombatMeta>();
  mergeGameSkillConf(table, conf({ '7020850': { name: '取念', type: 'normal', power: 0, energyCost: 0, priority: 5 } }));
  assert.equal(table.get(7020850)?.priority, 0);
});

test('空/坏输入不炸：缺 skills、空对象、坏 id 一律跳过', () => {
  const table = new Map<number, SkillCombatMeta>();
  assert.deepEqual(mergeGameSkillConf(table, null), { filled: 0, overridden: 0, total: 0 });
  assert.deepEqual(mergeGameSkillConf(table, { schema: 1 } as never), { filled: 0, overridden: 0, total: 0 });
  const stats = mergeGameSkillConf(
    table,
    conf({ abc: { name: 'x', power: 1 }, '0': { name: 'y', power: 1 } }),
  );
  assert.equal(stats.filled, 0);
  assert.equal(table.size, 0);
});

test('第二轮合并不重复计数（幂等）', () => {
  const table = new Map<number, SkillCombatMeta>();
  const payload = conf({ '7050440': { name: '水1', type: 'water', power: 80, energyCost: 2, category: 'magical' } });
  mergeGameSkillConf(table, payload);
  const again = mergeGameSkillConf(table, payload);
  assert.equal(again.filled, 0);
  assert.equal(again.overridden, 0);
  assert.equal(table.size, 1);
});
