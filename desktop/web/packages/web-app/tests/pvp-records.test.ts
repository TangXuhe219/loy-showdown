/**
 * PVP 对局记录上报纯函数单测（ADR-091 P2 · 2026-10-07）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/pvp-records.test.ts
 *
 * 覆盖：
 * - buildPvpBattleRecord 三重闸：世界局（realPvp≠true）/battleId 缺失/pets 空 → null；
 * - 记录形状：rankStars 规范化（脏条目剔除）/matchRoster 原值透传（ADR-119）/
 *   rounds·seconds 缺省 null/myPlayerId 透传；
 * - createPvpRecordUploader：会话内 battleId 去重、fetchRoster 异常容错为跳过、
 *   post 异常吞为 failed（fire-and-forget 不上抛）、服务端幂等（stored=false →
 *   stored-duplicate）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测；HTTP/invoke 全注入）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPvpBattleRecord,
  createPvpRecordUploader,
  type PvpBattleRecord,
  type PvpRecordUploaderDeps,
} from '../src/api/pvpRecords.ts';

/** 2026-10-07 02:27 实机局实测值（与 core/protocol-wire 真实帧回归同源）。 */
const REAL_SETTLE = {
  resultCode: 66,
  resultName: 'WIN_HP',
  rounds: 16,
  seconds: 484,
  isSurrender: false,
  // F-104 契约：battleId = 十进制字符串（Rust settle_json 产出；19 位 u64 经 Number 必丢精度）。
  battleId: '2884095858096224575',
  realPvp: true,
  rankStars: [
    { uin: 671505895, star: 118 },
    { uin: 604988215, star: 118 },
  ],
  // ADR-119：MatchSuccInfo 原值条目（真实帧 13 字段的子集）。
  matchRoster: [
    { uin: 671505895, f2: 147119407408, f4: 60, f5: 118, f11: 159, f12: 125 },
    { uin: 604988215, f2: 147119409886, f4: 60, f5: 118, f11: 0, f12: 133 },
  ],
};
const REAL_PETS = [
  { cluster: 2, entity: 84145, confId: 3719, formConfId: 410714, playerId: 671505895, level: 60, state: 3, battled: false, displayOnly: false, hp: 300, hpMax: 300 },
  { cluster: 402, entity: 2589, confId: 3420, formConfId: 410415, playerId: 604988215, level: 60, state: 3, battled: true, displayOnly: false, hp: 294, hpMax: 294 },
  { cluster: 407, entity: 2003513, confId: 3513, formConfId: 2003513, playerId: 604988215, level: 60, state: 3, battled: false, displayOnly: true, hp: 0, hpMax: 0 },
];

test('buildPvpBattleRecord：PVP 局全量构建（实机值）', () => {
  const rec = buildPvpBattleRecord(REAL_SETTLE, REAL_PETS, {
    myPlayerId: 604988215,
    clientTimestamp: '2026-10-07T02:27:00Z',
  });
  assert.ok(rec);
  assert.equal(rec.battleId, '2884095858096224575');
  assert.equal(rec.resultCode, 66);
  assert.equal(rec.realPvp, true);
  assert.equal(rec.myPlayerId, 604988215);
  assert.equal(rec.pets.length, 3);
  // displayOnly 原样保留（采集层不删数据，P3 聚合排除——ADR-091 §1.2）。
  assert.equal(rec.pets[2].displayOnly, true);
  assert.equal(rec.rankStars.length, 2);
  assert.equal(rec.matchRoster.length, 2);
  assert.equal(rec.matchRoster.find((m) => m.uin === 604988215)?.f12, 133);
});

test('buildPvpBattleRecord：battleId 双形态（F-104）——字符串原样透传 / 旧 number 兼容转串 / 非法 → null', () => {
  // 19 位 u64 字符串精确透传（旧契约经 Number 会被舍成 …0000）。
  const asString = buildPvpBattleRecord({ ...REAL_SETTLE, battleId: '3896088744008089999' }, REAL_PETS, {
    myPlayerId: null,
    clientTimestamp: '',
  });
  assert.ok(asString);
  assert.equal(asString.battleId, '3896088744008089999');
  // 旧产出（JSON number）兼容：转字符串收下（精度已损，仅过渡期）。
  const asNumber = buildPvpBattleRecord({ ...REAL_SETTLE, battleId: 123 }, REAL_PETS, {
    myPlayerId: null,
    clientTimestamp: '',
  });
  assert.ok(asNumber);
  assert.equal(asNumber.battleId, '123');
  // 非法形态一律闸掉（不猜，L1-019）。
  for (const bad of ['', '0', '12a', -1, 0, null, undefined]) {
    assert.equal(
      buildPvpBattleRecord({ ...REAL_SETTLE, battleId: bad }, REAL_PETS, { myPlayerId: null, clientTimestamp: '' }),
      null,
      `battleId=${String(bad)} 应闸掉`,
    );
  }
});

test('buildPvpBattleRecord 闸：世界局/缺 battleId/pets 空 → null', () => {
  assert.equal(buildPvpBattleRecord({ ...REAL_SETTLE, realPvp: false }, REAL_PETS, { myPlayerId: null, clientTimestamp: '' }), null);
  const { battleId: _drop, ...noId } = REAL_SETTLE;
  assert.equal(buildPvpBattleRecord(noId, REAL_PETS, { myPlayerId: null, clientTimestamp: '' }), null);
  assert.equal(buildPvpBattleRecord(REAL_SETTLE, [], { myPlayerId: null, clientTimestamp: '' }), null);
  assert.equal(buildPvpBattleRecord(REAL_SETTLE, null, { myPlayerId: null, clientTimestamp: '' }), null);
});

test('buildPvpBattleRecord：脏 rankStars 条目剔除、rounds/seconds 缺省 null', () => {
  const rec = buildPvpBattleRecord(
    { ...REAL_SETTLE, rounds: undefined, rankStars: [{ uin: 1, star: 2 }, { uin: 'x' }, null, { star: 3 }] },
    REAL_PETS,
    { myPlayerId: null, clientTimestamp: '' },
  );
  assert.ok(rec);
  assert.equal(rec.rounds, null);
  assert.equal(rec.seconds, 484);
  assert.deepEqual(rec.rankStars, [{ uin: 1, star: 2 }]);
});

test('buildPvpBattleRecord：rankVision 透传（缺席=键不出现；D3 纯视觉唯一源）', () => {
  const withVision = buildPvpBattleRecord(REAL_SETTLE, REAL_PETS, {
    myPlayerId: 604988215,
    clientTimestamp: '',
    rankVision: { source: 'vision', myRankText: '133', enemyRankText: '125' },
  });
  assert.ok(withVision);
  assert.deepEqual(withVision.rankVision, { source: 'vision', myRankText: '133', enemyRankText: '125' });
  const without = buildPvpBattleRecord(REAL_SETTLE, REAL_PETS, {
    myPlayerId: 604988215,
    clientTimestamp: '',
    rankVision: null,
  });
  assert.ok(without);
  assert.equal('rankVision' in without, false);
});

test('uploader：fetchRankVision 异常/缺席不拖垮上报（缺席容忍）', async () => {
  const posted: PvpBattleRecord[] = [];
  const deps = makeDeps({
    post: async (r) => {
      posted.push(r);
      return true;
    },
    fetchRankVision: async () => {
      throw new Error('boom');
    },
  });
  const uploader = createPvpRecordUploader(deps);
  const outcome = await uploader.handleSettle(REAL_SETTLE);
  assert.equal(outcome, 'uploaded');
  assert.equal(posted.length, 1);
  assert.equal('rankVision' in posted[0], false);
});

test('buildPvpBattleRecord：matchRoster 原值透传（数值键全收/脏条目剔除/缺席=空）', () => {
  const rec = buildPvpBattleRecord(
    {
      ...REAL_SETTLE,
      matchRoster: [
        { uin: 7, f5: 118, f12: 133, f99: 0 },
        { uin: 'x', f5: 1 },
        null,
        { f5: 3 },
        { uin: 8, fBad: 'str', f6: 2.5 },
      ],
    },
    REAL_PETS,
    { myPlayerId: null, clientTimestamp: '' },
  );
  assert.ok(rec);
  assert.equal(rec.matchRoster.length, 2);
  assert.deepEqual(rec.matchRoster[0], { uin: 7, f5: 118, f12: 133, f99: 0 });
  // 非数值键丢弃（fBad）、数值键保留（f6）；uin 非数值/缺失条目剔除（不猜）。
  assert.deepEqual(rec.matchRoster[1], { uin: 8, f6: 2.5 });
  const rec2 = buildPvpBattleRecord(
    { ...REAL_SETTLE, matchRoster: undefined },
    REAL_PETS,
    { myPlayerId: null, clientTimestamp: '' },
  );
  assert.ok(rec2);
  assert.deepEqual(rec2.matchRoster, []);
});

test('buildPvpBattleRecord：使用汇总原值透传（ADR-135 P1——脏条目剔除/缺席=空）', () => {
  const rec = buildPvpBattleRecord(
    {
      ...REAL_SETTLE,
      skillUsage: [
        { uin: 671505895, f2: 200189, f3: 0, f4: 2, f7: 2 },
        { uin: 'x', f2: 1 },
        null,
        { f2: 3 },
      ],
      effectUsage: [{ uin: 604988215, f2: 1004117, f4: 6 }],
    },
    REAL_PETS,
    { myPlayerId: null, clientTimestamp: '' },
  );
  assert.ok(rec);
  assert.deepEqual(rec.skillUsage, [{ uin: 671505895, f2: 200189, f3: 0, f4: 2, f7: 2 }]);
  assert.deepEqual(rec.effectUsage, [{ uin: 604988215, f2: 1004117, f4: 6 }]);
  // 缺席 = 空数组（旧 Rust 产出无此键，向后兼容）。
  const absent = buildPvpBattleRecord(
    { ...REAL_SETTLE, skillUsage: undefined, effectUsage: undefined },
    REAL_PETS,
    { myPlayerId: null, clientTimestamp: '' },
  );
  assert.ok(absent);
  assert.deepEqual(absent.skillUsage, []);
  assert.deepEqual(absent.effectUsage, []);
});

test('buildPvpBattleRecord：时长摘要透传（ADR-135 P1-b——含近似声明；缺席=键不出现）', () => {
  const timing = {
    schema: 'timing_v1',
    caveat: 'max_model_left_censored',
    ref: 'DBT-PROTO-017',
    turns: [{ turn: 1, dupGapMs: 1249, lockToSettleMs: 1150 }],
    minLockToSettleMs: 1150,
    turnsObserved: 1,
    dupArrivals: 1,
    dropped: 0,
  };
  const rec = buildPvpBattleRecord(REAL_SETTLE, REAL_PETS, {
    myPlayerId: null,
    clientTimestamp: '',
    timing,
  });
  assert.ok(rec);
  assert.deepEqual(rec.timing, timing);
  assert.equal(
    (rec.timing as { caveat?: string }).caveat,
    'max_model_left_censored',
    'DBT-PROTO-017 近似声明禁剥除',
  );
  const without = buildPvpBattleRecord(REAL_SETTLE, REAL_PETS, { myPlayerId: null, clientTimestamp: '' });
  assert.ok(without);
  assert.equal('timing' in without, false, '缺席 = 键不出现（不上报空壳）');
});

test('buildPvpBattleRecord：对手身份字段（ADR-135 P1.5——role id 精确 / 昵称裁剪 / 缺席=键不出现）', () => {
  const rec = buildPvpBattleRecord(REAL_SETTLE, REAL_PETS, {
    myPlayerId: null,
    clientTimestamp: '',
    opponentRoleId: 907128850,
    opponentNickname: `  ${'泡'.repeat(40)}  `,
  });
  assert.ok(rec);
  assert.equal(rec.opponentRoleId, 907128850);
  assert.equal(rec.opponentNickname?.length, 32, '昵称 trim + 裁到 32 字');
  assert.equal(rec.opponentNickname?.[0], '泡');
  // 非法形态一律不出键（不上报空壳——服务端形状校验同口径）
  const absent = buildPvpBattleRecord(REAL_SETTLE, REAL_PETS, {
    myPlayerId: null,
    clientTimestamp: '',
    opponentRoleId: 0,
    opponentNickname: '   ',
  });
  assert.ok(absent);
  assert.equal('opponentRoleId' in absent, false, '非零 role id 才出键');
  assert.equal('opponentNickname' in absent, false, '空白昵称不出键');
});

test('buildPvpBattleRecord：博弈习惯聚合透传（ADR-135 P1-c——缺席=键不出现）', () => {
  const habitSummary = {
    schema: 'habit_v1',
    observedTurns: 12,
    kinds: [8, 3, 1],
    lowHpKinds: [2, 1, 0],
    identitiesDistinct: 7,
    topIdentities: [{ id: 'skill:滚雪球', count: 3 }],
  };
  const rec = buildPvpBattleRecord(REAL_SETTLE, REAL_PETS, {
    myPlayerId: null,
    clientTimestamp: '',
    habitSummary,
  });
  assert.ok(rec);
  assert.deepEqual(rec.habitSummary, habitSummary);
  const without = buildPvpBattleRecord(REAL_SETTLE, REAL_PETS, { myPlayerId: null, clientTimestamp: '' });
  assert.ok(without);
  assert.equal('habitSummary' in without, false, '缺席 = 键不出现');
});

test('buildPvpBattleRecord：我方配置回流透传（ADR-305 AD-4——空数组/缺席 = 键不出现）', () => {
  const myTeamConfig = [
    { formUid: 'f1bf332da2ec2cc3', nature: '固执 物攻+ 魔攻-', skillIds: [7000320, 7190270] },
    { formUid: 'aaaa', nature: null, skillIds: [7130260] },
  ];
  const rec = buildPvpBattleRecord(REAL_SETTLE, REAL_PETS, {
    myPlayerId: null,
    clientTimestamp: '',
    myTeamConfig,
  });
  assert.ok(rec);
  // 只做透传（服务端负责 canonical 归一与字段级缺席处理，不在客户端"预清洗"）。
  assert.deepEqual(rec.myTeamConfig, myTeamConfig);

  // 空数组 ⇒ 键不出现（不给服务端制造空观测）。
  const empty = buildPvpBattleRecord(REAL_SETTLE, REAL_PETS, {
    myPlayerId: null,
    clientTimestamp: '',
    myTeamConfig: [],
  });
  assert.ok(empty);
  assert.equal('myTeamConfig' in empty, false);

  // 缺席 ⇒ 键不出现（旧客户端/未带入队伍同构）。
  const absent = buildPvpBattleRecord(REAL_SETTLE, REAL_PETS, { myPlayerId: null, clientTimestamp: '' });
  assert.ok(absent);
  assert.equal('myTeamConfig' in absent, false);
});

test('uploader：fetchMyTeamConfig 注入后进入记录（异常一律缺席不上抛）', async () => {
  const seen: PvpBattleRecord[] = [];
  const uploader = createPvpRecordUploader(
    makeDeps({
      fetchMyTeamConfig: async () => [{ formUid: 'bbbb', nature: '胆小 速度+ 物攻-', skillIds: [] }],
      post: async (r) => {
        seen.push(r);
        return true;
      },
    }),
  );
  assert.equal(await uploader.handleSettle(REAL_SETTLE), 'uploaded');
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].myTeamConfig, [
    { formUid: 'bbbb', nature: '胆小 速度+ 物攻-', skillIds: [] },
  ]);

  // 取数抛错 ⇒ 缺席容忍（整局照常上传，仅缺 myTeamConfig）。
  const seen2: PvpBattleRecord[] = [];
  const uploader2 = createPvpRecordUploader(
    makeDeps({
      fetchMyTeamConfig: async () => {
        throw new Error('快照不可用');
      },
      post: async (r) => {
        seen2.push(r);
        return true;
      },
    }),
  );
  assert.equal(await uploader2.handleSettle(REAL_SETTLE), 'uploaded');
  assert.equal('myTeamConfig' in seen2[0], false, '异常 ⇒ 键不出现');
});

function makeDeps(over: Partial<PvpRecordUploaderDeps> = {}): PvpRecordUploaderDeps {
  return {
    fetchRoster: async () => REAL_PETS,
    fetchMyPlayerId: async () => 604988215,
    now: () => '2026-10-07T02:27:00Z',
    ...over,
  };
}

test('uploader：上传成功 → uploaded；同局重放 → duplicate（不再发请求）', async () => {
  const posted: PvpBattleRecord[] = [];
  const up = createPvpRecordUploader(makeDeps({ post: async (r) => { posted.push(r); return true; } }));
  assert.equal(await up.handleSettle(REAL_SETTLE), 'uploaded');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].battleId, '2884095858096224575');
  assert.equal(await up.handleSettle(REAL_SETTLE), 'duplicate');
  assert.equal(posted.length, 1);
});

test('uploader：世界局 → skipped-not-pvp（不取数不发请求）；服务端幂等 stored=false', async () => {
  let rosterFetched = 0;
  const up = createPvpRecordUploader(makeDeps({
    fetchRoster: async () => { rosterFetched += 1; return REAL_PETS; },
    post: async () => false,
  }));
  assert.equal(await up.handleSettle({ ...REAL_SETTLE, realPvp: false }), 'skipped-not-pvp');
  assert.equal(rosterFetched, 0);
  assert.equal(await up.handleSettle(REAL_SETTLE), 'stored-duplicate');
});

test('uploader：名单缺席 → skipped-no-pets；fetch 异常 → failed（吞错不上抛）', async () => {
  const up = createPvpRecordUploader(makeDeps({ fetchRoster: async () => [] }));
  assert.equal(await up.handleSettle(REAL_SETTLE), 'skipped-no-pets');
  const upErr = createPvpRecordUploader(makeDeps({
    fetchRoster: async () => { throw new Error('invoke 不可用'); },
  }));
  assert.equal(await upErr.handleSettle(REAL_SETTLE), 'failed');
});
