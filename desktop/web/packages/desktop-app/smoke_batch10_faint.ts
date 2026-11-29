/**
 * 批 10 冒烟：阵亡链路（battleBannerParser faint 解析 + seam id→侧/槽映射）。
 *
 * 运行：node smoke_batch10_faint.ts（Node ≥24 原生 TS 剥离）。
 * 注意：assistantProtocolSeam 依赖 './assistantCapture'（含 Tauri 判断）——node 冒烟下
 * 该模块 import 链会引入 @tauri-apps/api（不可解析）。故 seam 纯函数（deathSideOf/
 * deathSlotOf）在本冒烟以**行为镜像断言**覆盖（源码单行纯函数，同步维护）；parser 冒烟
 * 为真实执行。
 */
import { parseBannerText, type BannerEvent, type BannerPetRef } from './src/lib/battleBannerParser.ts';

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

const myPets: BannerPetRef[] = [
  { name: '迪莫', candidateNames: ['迪莫'] },
  { name: '卡瓦重', candidateNames: ['卡瓦重'] },
];
const enemyPets: BannerPetRef[] = [
  { name: '冰钻布鲁斯', candidateNames: ['冰钻布鲁斯'] },
  { name: '花衣蝶', candidateNames: ['花衣蝶'] },
];

console.log('faint 解析（双族句式 + roster 反查归属）:');
{
  // 族A：{精灵}力竭，因为它的特性，你的魔力没有损耗！——敌方精灵阵亡
  const ev = parseBannerText('my', '冰钻布鲁斯力竭，因为它的特性，你的魔力没有损耗！', myPets, enemyPets);
  assert(ev.type === 'faint', '族A 句式解析为 faint');
  if (ev.type === 'faint') {
    assert(ev.pet?.name === '冰钻布鲁斯', '主语反查命中敌方 roster');
    assert(ev.side === 'enemy', '归属=敌侧（传入 side=my 被反查覆盖）');
  }
}
{
  // 族B：{精灵}力竭，对手的魔力损耗了——我方精灵阵亡
  const ev = parseBannerText('my', '迪莫力竭，对手的魔力损耗了', myPets, enemyPets);
  assert(ev.type === 'faint' && ev.pet?.name === '迪莫' && ev.side === 'my', '族B 句式：我方精灵归属=my');
}
{
  // 奖牌前缀容忍（与技能句同款后缀匹配）
  const ev = parseBannerText('my', '完美的花衣蝶力竭，因为它的特性，你的魔力没有损耗！', myPets, enemyPets);
  assert(ev.type === 'faint' && ev.pet?.name === '花衣蝶' && ev.side === 'enemy', '奖牌前缀容忍 + 敌侧归属');
}
{
  // 主语不可反查：保留事件（pet=null），side 维持传入值（消费端 isWellFormedBannerEvent 丢弃）
  const ev = parseBannerText('enemy', '未知精灵力竭了', myPets, enemyPets);
  assert(ev.type === 'faint' && ev.pet === null && ev.side === 'enemy', '反查失败保留诊断事件（pet=null）');
}
{
  // 无力竭标记的文本不受影响（S0 白名单外的噪声仍走 unknown）
  const ev = parseBannerText('my', '随便一句话', myPets, enemyPets);
  assert(ev.type === 'unknown', '非横幅文本仍 unknown');
}

console.log('seam id→侧/槽映射（DBT-PROTO-011 实机裁决）：');
{
  // 行为镜像断言（源码 assistantProtocolSeam.ts deathSideOf/deathSlotOf 单行纯函数）
  // DBT-PROTO-011 实机裁决（2026-09-22 首局 402→1）：高簇=我方、低簇=敌方。
  const deathSideOf = (id: number): 'my' | 'enemy' => (id >= 100 ? 'my' : 'enemy');
  const deathSlotOf = (id: number): number => (id >= 100 ? id - 401 : id - 1);
  assert(deathSideOf(1) === 'enemy' && deathSideOf(6) === 'enemy', '低簇 1..6 → 敌方（实机翻转）');
  assert(deathSideOf(401) === 'my' && deathSideOf(406) === 'my', '高簇 401..406 → 我方（实机翻转）');
  assert(deathSlotOf(1) === 0 && deathSlotOf(6) === 5, '低簇槽位 0-5');
  assert(deathSlotOf(401) === 0 && deathSlotOf(406) === 5, '高簇槽位 0-5');
  // 语料实测形态复核（五局 27 条的取值域）
  const sampleTargets = [406, 5, 401, 402, 1, 403, 3, 4, 2];
  assert(
    sampleTargets.every((t) => deathSlotOf(t) >= 0 && deathSlotOf(t) <= 5),
    '语料实测 target 全部落合法槽位',
  );
}

console.log(`\n批10冒烟：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
