/**
 * 批 9 冒烟：首发识别 × 本地队伍匹配（lineupTeamMatch.ts 纯函数，node 原生直跑）。
 *
 * 运行：node smoke_batch9_team_match.ts（Node ≥24 原生 TS 剥离；type import 整行移除，
 * '@web/*' 别名不进运行时）。
 * 覆盖：匹配计数/置信度/排序、位置无关、随机位排除、空输入、协议兜底名合成。
 */
import {
  matchTeamsByLineup,
  myDisplayNames,
} from './src/lib/lineupTeamMatch.ts';
import type { Team } from '@web/data/teamStore';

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

const team = (id: string, name: string, names: Array<string | null>, randomIdx: number[] = []): Team =>
  ({
    id,
    name,
    slots: names.map((n, i) => ({
      slotId: `${id}-${i}`,
      slotType: randomIdx.includes(i) ? 'random' : 'normal',
      pet: n === null ? null : { familyId: 1, name: n, iconUrl: null, skills: [] },
    })),
    magicId: null,
    tags: [],
    description: '',
    isShared: false,
    sharedLineupId: null,
    updatedAt: 0,
  }) as unknown as Team;

// ── matchTeamsByLineup ──
console.log('matchTeamsByLineup:');
{
  const teams = [
    team('a', 'A队', ['迪莫', '花衣蝶', '卡瓦重', null, null, null]), // 3 有效槽命中 3
    team('b', 'B队', ['迪莫', '花衣蝶', '卡瓦重', '冰钻布鲁斯', null, null]), // 4 槽命中 3 → 0.75
    team('c', 'C队', [' unrelated ', '别的', null, null, null, null]), // 0 命中 → 不下发
  ];
  const r = matchTeamsByLineup(['卡瓦重', '迪莫', '花衣蝶'], teams);
  assert(r.length === 2, 'matchCount=0 不下发（3队→2队）');
  assert(r[0].teamId === 'a' && r[0].confidence === 1, '满置信队伍排第一');
  assert(r[1].teamId === 'b' && Math.abs(r[1].confidence - 0.75) < 1e-9, '部分命中置信度=3/4');
  assert(r[0].matchCount === 3 && r[0].totalTeamSlots === 3, 'matchCount/totalTeamSlots 正确');
}
{
  // 位置无关：队伍槽序 ≠ 识别槽序
  const r = matchTeamsByLineup(['花衣蝶', '迪莫'], [team('a', 'A', ['迪莫', '花衣蝶', null, null, null, null])]);
  assert(r.length === 1 && r[0].matchCount === 2, '位置无关匹配命中 2');
}
{
  // 随机位不参与（slotType=random 的槽不计入 totalTeamSlots/匹配键）
  const r = matchTeamsByLineup(['迪莫'], [team('a', 'A', ['迪莫', '某随机占位'], [1])]);
  assert(r[0].totalTeamSlots === 1 && r[0].confidence === 1, '随机位排除在有效槽外');
}
{
  // 空输入安全
  assert(matchTeamsByLineup([], [team('a', 'A', ['迪莫', null, null, null, null, null])]).length === 0, '识别空 → 不匹配');
  assert(matchTeamsByLineup(['迪莫'], []).length === 0, '队伍库空 → 不匹配');
  // 同名多只：不去重，各计一槽（CORR-RECOG-003 同名不同形态语义）
  const r2 = matchTeamsByLineup(['卡瓦重', '卡瓦重'], [team('a', 'A', ['卡瓦重', '卡瓦重', null, null, null, null])]);
  assert(r2[0].matchCount === 2 && r2[0].totalRecognized === 2, '同名各计一槽（2/2）');
}

// ── myDisplayNames（显示口径合成）──
console.log('myDisplayNames:');
{
  const lineup = [
    { name: '迪莫' },             // 视觉名在白名单 → 保留
    { name: '误识名' },           // 不在白名单 → 协议名接管
    { name: '', isRandom: true }, // 随机占位 → 协议名（随机槽显示协议具体精灵，批 3 口径）
    { name: '花衣蝶' },           // 在白名单 → 保留
    {},                           // 空槽无协议 → ''
    { name: '卡瓦重' },           // 无白名单场景由下一组覆盖
  ];
  const names = myDisplayNames(lineup, ['迪莫', '花衣蝶', '冰钻布鲁斯', '卡瓦重', '晶石蜗', '卡瓦重']);
  assert(names[0] === '迪莫', '白名单内视觉名保留');
  assert(names[1] === '花衣蝶', '视觉名不在白名单 → 协议名接管（按槽序）');
  assert(names[2] === '冰钻布鲁斯', '随机占位槽 → 协议名兜底');
  assert(names[3] === '花衣蝶', '第4槽视觉名花衣蝶在白名单 → 保留');
  assert(names[4] === '晶石蜗', '空槽视觉名缺 → 协议名接管（批3 口径）');
  assert(names[5] === '卡瓦重', '白名单命中保留');
}
{
  // 无协议白名单：纯视觉名直通
  const names = myDisplayNames([{ name: '迪莫' }, { name: '', isRandom: true }], undefined);
  assert(names[0] === '迪莫' && names[1] === '', '无白名单 → 视觉名直通/空串');
}

console.log(`\n批9冒烟：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
