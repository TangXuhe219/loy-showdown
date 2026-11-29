/**
 * 对局记录统一视图单测（ADR-293 · 2026-11-06）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battle-history.test.ts
 *
 * 覆盖：
 * - battleId 解析（`gb_` / `floating_` 前缀、数字字符串、非法值不猜）；
 * - 本机快照 → 6 槽投影（顺序对齐 / slot_index 对齐 / 顶层 random_slots 叠真实形态 + isRandom）；
 * - 云端名单 → 6 槽投影（side 过滤、未知槽顺延、随机位真实形态）；
 * - 合并：仅按 battleId 精确去重（云端为主 + 本机补展示字段与 localId）、其余本机保留、时间降序；
 * - 筛选：模式 / 结果 / 搜索（对手名/我方名）。
 *
 * ✅ 符合 L2-004（纯函数零 IO）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClientRecordPayload,
  cloudClientRecordToItem,
  cloudRecordToItem,
  computeUnifiedBattleCount,
  filterBattleItems,
  localRecordToItem,
  mergeBattleItems,
  modeOfLocal,
  normalizeBattleId,
  parseBattleIdFromLocalId,
  slotsFromCloudPets,
  slotsFromLocalSnapshot,
  type BattleHistoryItem,
} from '../src/core/battleHistory.ts';
import type { ClientBattleRecord } from '../src/api/battleRecords.ts';
import type { CloudBattlePet, CloudBattleRecord } from '../src/api/pvpHistory.ts';

// ── battleId 解析 ──

test('parseBattleIdFromLocalId: gb_/floating_ 前缀可解析，其余不猜', () => {
  assert.equal(parseBattleIdFromLocalId('gb_2598404597890420310'), '2598404597890420310');
  assert.equal(parseBattleIdFromLocalId('floating_123'), '123');
  assert.equal(parseBattleIdFromLocalId('uuid-abc'), null);
  assert.equal(parseBattleIdFromLocalId('gb_'), null);
  assert.equal(parseBattleIdFromLocalId('gb_0'), null);
  assert.equal(parseBattleIdFromLocalId('gb_12a'), null);
  assert.equal(parseBattleIdFromLocalId('online_123'), null);
});

test('normalizeBattleId: 字符串/安全整数，非法为 null', () => {
  assert.equal(normalizeBattleId('123'), '123');
  assert.equal(normalizeBattleId(123), '123');
  assert.equal(normalizeBattleId(' 456 '), '456');
  assert.equal(normalizeBattleId('0'), null);
  assert.equal(normalizeBattleId(0), null);
  assert.equal(normalizeBattleId('abc'), null);
  assert.equal(normalizeBattleId(null), null);
});

test('modeOfLocal: matchType → 统一模式（在线/选秀拆分）', () => {
  assert.equal(modeOfLocal('assistant_sim'), 'pvp_assistant');
  assert.equal(modeOfLocal('pvp_human'), 'online');
  assert.equal(modeOfLocal('draft_pvp'), 'online');
  assert.equal(modeOfLocal('pvp_ai'), 'local_ai');
  assert.equal(modeOfLocal('local_sim'), 'local_ai');
  assert.equal(modeOfLocal('draft_pve'), 'draft');
  assert.equal(modeOfLocal('manual_record'), 'manual');
  assert.equal(modeOfLocal(undefined), 'other');
});

// ── 本机快照投影 ──

test('slotsFromLocalSnapshot: 历史快照（无槽序）按顺序对齐', () => {
  const json = JSON.stringify({ pets: [{ name: '迪莫' }, { name: '岚鸟', form_name: '极夜的样子' }] });
  const slots = slotsFromLocalSnapshot(json);
  assert.equal(slots.length, 6);
  assert.equal(slots[0]?.name, '迪莫');
  assert.equal(slots[1]?.formName, '极夜的样子');
  assert.equal(slots[1]?.isRandom, false);
  assert.equal(slots[2], null);
});

test('slotsFromLocalSnapshot: slot_index 对齐 + random_slots 叠真实形态与随机标记', () => {
  const json = JSON.stringify({
    pets: [
      { name: '迪莫', slot_index: 1 },
      { name: '岚鸟', slot_index: 0, form_name: '极夜的样子' },
    ],
    random_slots: [
      { slot_index: 3, name: '棋绮后', form_name: '黑子', is_random: true },
      { slot_index: 5, name: '海豹船长', is_random: true },
    ],
  });
  const slots = slotsFromLocalSnapshot(json);
  assert.equal(slots[0]?.name, '岚鸟');
  assert.equal(slots[1]?.name, '迪莫');
  assert.equal(slots[2], null);
  assert.equal(slots[3]?.name, '棋绮后');
  assert.equal(slots[3]?.formName, '黑子');
  assert.equal(slots[3]?.isRandom, true);
  assert.equal(slots[5]?.name, '海豹船长');
});

test('slotsFromLocalSnapshot: 零宽字符与坏 JSON 不崩', () => {
  assert.equal(slotsFromLocalSnapshot('not-json')[0], null);
  const json = JSON.stringify({ pets: [{ name: '\u200b迪莫' }] });
  assert.equal(slotsFromLocalSnapshot(json)[0]?.name, '迪莫');
});

// ── 云端名单投影 ──

function cloudPet(over: Partial<CloudBattlePet>): CloudBattlePet {
  return {
    side: 'my',
    slot: 0,
    confId: 3557,
    formConfId: 20_000_000,
    isRandom: true,
    unitType: 5,
    petName: '棋绮后',
    formName: '黑子',
    primaryType: 'fighting',
    secondaryType: 'ground',
    battled: true,
    level: 100,
    hp: 120,
    hpMax: 300,
    ...over,
  };
}

function cloudRecord(over: Partial<CloudBattleRecord> = {}): CloudBattleRecord {
  return {
    recordId: 1,
    battleId: '2598404597890420310',
    outcome: 'win',
    resultCode: 66,
    resultName: 'WIN_HP',
    rounds: 14,
    seconds: 240,
    platform: 'windows',
    serverReceivedAt: '2026-11-05T13:21:00+00:00',
    clientTimestamp: '2026-11-05T13:20:58+00:00',
    attributionStatus: 'participate',
    excluded: false,
    myPlayerId: 604988215,
    myNickname: null,
    opponentRoleId: 671505895,
    opponentName: '德恒',
    // ADR-343：段位块（默认无；专项用例单独覆盖）。
    ranks: null,
    pets: [
      cloudPet({ slot: 2 }),
      cloudPet({ side: 'enemy', slot: 0, confId: 3241, formConfId: 3241, isRandom: false, unitType: null, petName: '怖哭菇', formName: '' }),
    ],
    ...over,
  };
}

test('slotsFromCloudPets: 按 side 与 slot 归位；真实形态 + 随机标记保留', () => {
  const record = cloudRecord();
  const my = slotsFromCloudPets(record.pets, 'my');
  const enemy = slotsFromCloudPets(record.pets, 'enemy');
  assert.equal(my[2]?.name, '棋绮后');
  assert.equal(my[2]?.isRandom, true);
  assert.equal(my[2]?.unitType, 5);
  assert.equal(my[2]?.confId, 3557);
  assert.equal(my[0], null);
  assert.equal(enemy[0]?.name, '怖哭菇');
  assert.equal(enemy[0]?.isRandom, false);
});

test('cloudRecordToItem: outcome/时间/模式/6 槽', () => {
  const item = cloudRecordToItem(cloudRecord());
  assert.equal(item.source, 'cloud');
  assert.equal(item.battleId, '2598404597890420310');
  assert.equal(item.result, 'win');
  assert.equal(item.mode, 'pvp_assistant');
  assert.equal(item.opponentName, '德恒');
  assert.equal(item.totalTurns, 14);
  assert.equal(item.mySlots[2]?.isRandom, true);
  assert.equal(item.endedAt, Date.parse('2026-11-05T13:21:00+00:00'));
});

// ── 合并 ──

test('mergeBattleItems: 同 battleId 云端为主 + 本机补 localId/名字；其余本机保留', () => {
  const cloud = [cloudRecordToItem(cloudRecord())];
  const localSame: BattleHistoryItem = localRecordToItem({
    id: 'gb_2598404597890420310',
    playerName: '夜煞',
    opponentName: '',
    result: 'win',
    totalTurns: 14,
    endedAt: 1_762_350_000_000,
    matchType: 'assistant_sim',
    battleId: '2598404597890420310',
  });
  const localOnly = localRecordToItem({
    id: 'local-uuid',
    playerName: '我方队伍',
    opponentName: '电脑',
    result: 'loss',
    totalTurns: 6,
    endedAt: 1_762_300_000_000,
    matchType: 'pvp_ai',
  });
  const merged = mergeBattleItems(cloud, [localSame, localOnly]);
  assert.equal(merged.length, 2, '同一局只出现一次');
  const same = merged.find((i) => i.battleId === '2598404597890420310');
  assert.equal(same?.source, 'cloud', '云端为主（含完整 6 槽）');
  assert.equal(same?.localId, 'gb_2598404597890420310', '本机 id 供详情回放');
  assert.equal(same?.playerName, '夜煞', '缺失展示字段用本机补');
  assert.equal(same?.opponentName, '德恒', '云端对手名优先');
  assert.ok(merged.some((i) => i.localId === 'local-uuid'));
  assert.equal(merged[0].endedAt >= merged[1].endedAt, true, '时间降序');
});

test('mergeBattleItems: 无 battleId 的本地记录不做模糊配对', () => {
  const cloud = [cloudRecordToItem(cloudRecord())];
  const localNoKey = localRecordToItem({
    id: 'local-uuid',
    playerName: '夜煞',
    opponentName: '德恒',
    result: 'win',
    totalTurns: 14,
    endedAt: Date.parse('2026-11-05T13:21:00+00:00'),
    matchType: 'assistant_sim',
  });
  const merged = mergeBattleItems(cloud, [localNoKey]);
  assert.equal(merged.length, 2, '时间/对手相同也不算同一局（L1-019 禁止模糊匹配）');
});

test('mergeBattleItems: 云端多页去重与排序稳定', () => {
  const a = cloudRecordToItem(cloudRecord({ recordId: 2, battleId: '2', serverReceivedAt: '2026-11-05T13:00:00+00:00' }));
  const b = cloudRecordToItem(cloudRecord({ recordId: 1, battleId: '1', serverReceivedAt: '2026-11-05T12:00:00+00:00' }));
  const merged = mergeBattleItems([a, b], []);
  assert.deepEqual(merged.map((i) => i.battleId), ['2', '1']);
});

// ── 筛选 ──

test('filterBattleItems: 模式 / 结果 / 搜索组合', () => {
  const pvp = cloudRecordToItem(cloudRecord());
  const ai = localRecordToItem({
    id: 'local-1',
    playerName: '我方队伍',
    opponentName: '电脑',
    result: 'loss',
    totalTurns: 5,
    endedAt: 1,
    matchType: 'pvp_ai',
  });
  const items = [pvp, ai];

  assert.equal(filterBattleItems(items, { query: '', result: 'any', mode: 'pvp_assistant' }).length, 1);
  assert.equal(filterBattleItems(items, { query: '', result: 'any', mode: 'local_ai' }).length, 1);
  assert.equal(filterBattleItems(items, { query: '', result: 'loss', mode: 'any' }).length, 1);
  assert.equal(filterBattleItems(items, { query: '德恒', result: 'any', mode: 'any' }).length, 1);
  assert.equal(filterBattleItems(items, { query: '电脑', result: 'any', mode: 'any' }).length, 1);
  assert.equal(filterBattleItems(items, { query: '不存在', result: 'any', mode: 'any' }).length, 0);
});

// ── ADR-296：全模式记录同步 ──

test('buildClientRecordPayload: 跳过 PVP 实战，摘要含 6 槽与随机位', () => {
  assert.equal(
    buildClientRecordPayload({
      id: 'a1',
      result: 'win',
      endedAt: 1,
      matchType: 'assistant_sim',
    }),
    null,
    'PVP 实战走 pvp 通道，不双写',
  );

  const payload = buildClientRecordPayload({
    id: 'local-9',
    playerName: '我方队伍',
    opponentName: '电脑（专家）',
    result: 'loss',
    totalTurns: 9,
    endedAt: 1_762_400_000_000,
    matchType: 'pvp_ai',
    myTeamSnapshot: JSON.stringify({
      pets: [{ name: '迪莫', slot_index: 0 }],
      random_slots: [{ slot_index: 2, name: '棋绮后', form_name: '黑子', is_random: true }],
    }),
    opponentTeamSnapshot: JSON.stringify({ pets: [{ name: '怖哭菇' }] }),
  });
  assert.ok(payload);
  assert.equal(payload?.recordUid, 'local-9');
  assert.equal(payload?.mode, 'pvp_ai');
  assert.equal(payload?.rounds, 9);
  assert.equal(payload?.mySlots.length, 2);
  assert.equal(payload?.mySlots[0]?.slot_index, 0);
  const random = payload?.mySlots.find((s) => s.is_random === true);
  assert.equal(random?.name, '棋绮后');
  assert.equal(random?.slot_index, 2);
  assert.equal(payload?.enemySlots.length, 1);
});

test('cloudClientRecordToItem + merge：本机同 uid 不重复，远端记录标 client', () => {
  const clientRow: ClientBattleRecord = {
    recordUid: 'local-1',
    mode: 'pvp_ai',
    result: 'loss',
    rounds: 9,
    endedAt: '2026-11-06T10:00:00+00:00',
    myName: '我方队伍',
    opponentName: '电脑',
    mySlots: [{ name: '迪莫', slot_index: 0 }],
    enemySlots: [{ name: '怖哭菇' }],
    serverReceivedAt: '2026-11-06T10:00:02+00:00',
    platform: 'android',
  };
  const remoteRow: ClientBattleRecord = { ...clientRow, recordUid: 'remote-1', mode: 'pvp_human' };
  const local = localRecordToItem({
    id: 'local-1',
    playerName: '我方队伍',
    opponentName: '电脑',
    result: 'loss',
    totalTurns: 9,
    endedAt: Date.parse('2026-11-06T10:00:00+00:00'),
    matchType: 'pvp_ai',
  });
  const merged = mergeBattleItems([], [local], [
    cloudClientRecordToItem(clientRow),
    cloudClientRecordToItem(remoteRow),
  ]);
  assert.equal(merged.length, 2, '本机已有同 uid ⇒ 云端副本不重复');
  assert.equal(merged.find((i) => i.localId === 'local-1')?.source, 'local');
  const remote = merged.find((i) => i.recordUid === 'remote-1');
  assert.equal(remote?.source, 'client');
  assert.equal(remote?.mode, 'online');
  assert.equal(remote?.mySlots[0]?.name, '迪莫');
});

test('computeUnifiedBattleCount: 双通道 / 单通道失败 / 未登录三态', () => {
  // 两通道可达：PVP + 全模式（本机不额外累加）
  assert.equal(
    computeUnifiedBattleCount({ pvpTotal: 20, clientTotal: 3, localTotal: 5, localOnly: 4 }),
    23,
  );
  // 仅全模式失败：PVP + 本机非助手
  assert.equal(
    computeUnifiedBattleCount({ pvpTotal: 20, clientTotal: null, localTotal: 5, localOnly: 4 }),
    24,
  );
  // PVP 不可达 / 未登录：本机总数
  assert.equal(
    computeUnifiedBattleCount({ pvpTotal: null, clientTotal: 3, localTotal: 5, localOnly: 4 }),
    5,
  );
  // 云端全 0：0（不是 null）
  assert.equal(
    computeUnifiedBattleCount({ pvpTotal: 0, clientTotal: 0, localTotal: 0, localOnly: 0 }),
    0,
  );
});

// ── ADR-343：多账号（uin）与段位块投影（展示口径 = 开局前，2026-11-14 用户裁定）──

const MASTER_RANKS = {
  my: {
    uin: 604988215,
    source: 'pre_settle' as const,
    star: 120,
    rankName: '大师决斗家',
    starNum: null,
    starTotal: null,
    isMaster: true,
    beyondTable: true,
    masterScore: 500,
    rankOrder: 19018,
  },
  opponent: {
    uin: 570425500,
    source: 'pre_settle' as const,
    star: 117,
    rankName: '大师决斗家',
    starNum: null,
    starTotal: null,
    isMaster: true,
    beyondTable: true,
    masterScore: 128,
    rankOrder: 40200,
  },
};

test('cloudRecordToItem: 保留 myPlayerId 与 ranks（此前投影层丢弃 uin ⇒ 无法做账号筛选）', () => {
  const item = cloudRecordToItem(cloudRecord({ myPlayerId: 604988215, ranks: MASTER_RANKS }));
  assert.equal(item.myUin, 604988215);
  assert.equal(item.ranks?.my.masterScore, 500, '开局前胜点（不是赛后 458）');
  assert.equal(item.ranks?.my.source, 'pre_settle');
  assert.equal(item.ranks?.opponent?.rankOrder, 40200);
  assert.equal(item.ranks?.opponent?.source, 'pre_settle');
});

test('cloudRecordToItem: uin 非法/缺失 ⇒ null（不猜）；ranks 缺失 ⇒ null', () => {
  const item = cloudRecordToItem(cloudRecord({ myPlayerId: null as unknown as number }));
  assert.equal(item.myUin, null);
  assert.equal(item.ranks, null);
});

test('localRecordToItem: gameUin 落 myUin；旧记录无戳 ⇒ null（归「未标注」）', () => {
  const stamped = localRecordToItem({ id: 'gb_1', result: 'loss', endedAt: 1, gameUin: 604988215 });
  assert.equal(stamped.myUin, 604988215);
  assert.equal(stamped.ranks, null, '本机记录没有协议赛后值 ⇒ 不出段位块');
  const legacy = localRecordToItem({ id: 'gb_2', result: 'win', endedAt: 2 });
  assert.equal(legacy.myUin, null);
});

test('mergeBattleItems: 同局以云端 uin 为准，云端缺 uin 时用本机戳补', () => {
  const cloud = cloudRecordToItem(cloudRecord({ myPlayerId: 604988215 }));
  const local = localRecordToItem({ id: 'gb_2598404597890420310', result: 'win', endedAt: 1, gameUin: 907128850 });
  const merged = mergeBattleItems([cloud], [local]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].myUin, 604988215, '云端为准');

  const legacyCloud = cloudRecordToItem(cloudRecord({ myPlayerId: null as unknown as number }));
  const merged2 = mergeBattleItems([legacyCloud], [local]);
  assert.equal(merged2[0].myUin, 907128850, '云端缺 uin ⇒ 本机戳补');
});
