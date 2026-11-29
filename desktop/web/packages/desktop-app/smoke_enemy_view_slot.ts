/**
 * ADR-118 冒烟：敌方槽位视角解析（enemyViewSlot.ts 纯函数，node 原生直跑）。
 *
 * 运行：node smoke_enemy_view_slot.ts（Node ≥24 原生 TS 剥离；本模块零别名依赖）。
 * 覆盖：跟随态 / 越界回落 / 空态如实（belief=null 透传）/ 名称归一 / 技能行隐藏判据。
 */
import {
  resolveEnemyViewOverride,
  isViewingOffField,
  normViewName,
} from './src/lib/enemyViewSlot.ts';

let pass = 0;
let fail = 0;
function assert(cond: boolean, label: string): void {
  if (cond) {
    pass += 1;
    console.log(`  ok ${label}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${label}`);
  }
}

const enemy = {
  roster: [
    { name: '椰浆布丁', fainted: false },
    { name: '卡瓦重', fainted: false, form: '雪山附近的样子' },
    // 含零宽字符的脏名（协议昵称形态）——归一比对必须容忍
    { name: '花衣蝶\u200b', fainted: true },
  ],
  beliefsBySlot: [
    {
      name: '椰浆布丁',
      solutions: 12,
      extremes: { min: { speed: 100 }, max: { speed: 130 } },
      configs: { natures: [{ increased: 'speed', decreased: 'hp' }], iv_ranges: { speed: [5, 31] } },
    },
    // 命中槽但无观测 —— 空态如实（belief 原样 null，禁冒充）
    null,
    undefined as unknown as null,
  ] as Array<{ name?: string; solutions: number; extremes: unknown; configs: unknown } | null>,
} as unknown as Parameters<typeof resolveEnemyViewOverride>[0];

// ① 跟随态：null / undefined ⇒ 无覆盖
assert(resolveEnemyViewOverride(enemy, null) === null, 'pinnedSlot=null ⇒ 跟随场上（无覆盖）');
assert(resolveEnemyViewOverride(enemy, undefined) === null, 'pinnedSlot=undefined ⇒ 跟随场上');
assert(resolveEnemyViewOverride(null, 1) === null, '敌方数据缺失 ⇒ 无覆盖（不崩）');
assert(resolveEnemyViewOverride(undefined, 1) === null, '敌方数据 undefined ⇒ 无覆盖');

// ② 越界 / 非法索引 ⇒ 回落跟随（不渲染错位数据）
assert(resolveEnemyViewOverride(enemy, 3) === null, '索引越界（=roster 长度）⇒ 回落跟随');
assert(resolveEnemyViewOverride(enemy, -1) === null, '负索引 ⇒ 回落跟随');
assert(resolveEnemyViewOverride(enemy, 1.5) === null, '非整数索引 ⇒ 回落跟随');

// ③ 命中槽：名称/形态透传 + belief 原样（含 null 空态）
const hit = resolveEnemyViewOverride(enemy, 0);
assert(hit != null && hit.slot === 0, '命中槽 0 ⇒ 返回覆盖对象');
assert(hit != null && hit.name === '椰浆布丁', '名称取名单（roster）');
assert(hit != null && hit.belief != null && hit.belief.solutions === 12, '有观测槽 ⇒ belief 透传（解=12）');

const hitForm = resolveEnemyViewOverride(enemy, 1);
assert(hitForm != null && hitForm.form === '雪山附近的样子', '形态名透传（形态级身份）');
assert(hitForm != null && hitForm.belief === null, '空态如实：无观测槽 ⇒ belief=null（禁以场上信念冒充）');

// ④ 名称归一：零宽字符不参与比对
assert(normViewName('花衣蝶\u200b') === '花衣蝶', 'normViewName 去零宽字符');
assert(normViewName('  卡瓦重  ') === '卡瓦重', 'normViewName 去首尾空白');
assert(normViewName(null) === '', 'normViewName(null) 安全');

// ⑤ 技能行隐藏判据：被查看 ≠ 场上 ⇒ true（如实隐藏）；同一只 ⇒ false
assert(isViewingOffField(hit, '卡瓦重') === true, '钉选替补 ⇒ 技能行隐藏（无槽位级技能数据）');
assert(isViewingOffField(hit, '椰浆布丁') === false, '被查看=场上 ⇒ 技能行照常显示');
assert(isViewingOffField(hit, '椰浆布丁\u200b') === false, '零宽脏名仍判同一只（归一比对）');
assert(isViewingOffField(null, '卡瓦重') === false, '跟随态 ⇒ 不隐藏');

console.log(`\n[smoke_enemy_view_slot] pass=${pass} fail=${fail}`);
if (fail > 0) process.exit(1);
