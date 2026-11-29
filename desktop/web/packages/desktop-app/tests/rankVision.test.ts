/**
 * 单测：排名/段位/分数/赛季（ADR-270 场景归属 + ADR-273 位置锚定）。
 *
 * 运行：`cd desktop/web/packages/desktop-app && node --test tests/*.test.ts`
 * （Node 22.15+ 原生类型擦除；本模块零依赖 → 不需要 web-app 解析钩子）
 *
 * 覆盖 ADR-273 §四验收①②：赛季/段位/排名/胜点/名次带/序数/多帧冲突，
 * 以及 ADR-270 的两条硬约束（首发域禁产分数、局外只归属我方）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RANK_BANDS,
  RANK_BAND_CAPPED,
  RankFieldConsensus,
  buildLobbyObservation,
  formatPositionLabel,
  parseLobbyFrame,
  parseRankLoose,
  parseRankText,
  parseScoreText,
  parseSeasonText,
  parseTierText,
  positionOrdinal,
  rankBandOf,
  rankDomainOfScene,
  scoreAllowedInDomain,
} from '../src/lib/rankVision.ts';

test('ADR-270：场景 → 排名域；分数只允许局外域', () => {
  assert.equal(rankDomainOfScene('lobby'), 'lobby_self');
  assert.equal(rankDomainOfScene('lineup_selection'), 'lineup_both');
  assert.equal(rankDomainOfScene('battle'), null);
  assert.equal(rankDomainOfScene('battle_result'), null);
  assert.equal(rankDomainOfScene('lineup_image'), null);
  assert.equal(scoreAllowedInDomain('lineup_both'), false);
  assert.equal(scoreAllowedInDomain('lobby_self'), true);
});

test('ADR-273 D4：赛季整串解析，S 必选', () => {
  assert.deepEqual(parseSeasonText('S4赛季'), { seasonNo: 4, seasonLabel: 'S4' });
  assert.deepEqual(parseSeasonText(' S12赛季 '), { seasonNo: 12, seasonLabel: 'S12' });
  // 缺 S / 多出数字 / 空 / 无「赛季」后缀 ⇒ 全部失败（不静默补 S）
  assert.equal(parseSeasonText('54赛季'), null);
  assert.equal(parseSeasonText('S4赛季5'), null);
  assert.equal(parseSeasonText('S0赛季'), null);
  assert.equal(parseSeasonText(''), null);
  assert.equal(parseSeasonText(null), null);
});

test('ADR-273 D5：段位整串闭集 + 小段；混读拒收', () => {
  const master = parseTierText('大师决斗家');
  assert.deepEqual(master, { family: '大师', subLevel: null, canonical: '大师决斗家' });
  const low = parseTierText('初级决斗家Ⅱ');
  assert.deepEqual(low, { family: '初级', subLevel: 2, canonical: '初级决斗家Ⅱ' });
  // ASCII 罗马数字容错（OCR 常把 Ⅱ 读成 II）
  assert.equal(parseTierText('初级决斗家II')?.subLevel, 2);
  // 整串纪律：混读/缺小段的低段一律 null（旧「包含 + 编辑距离」口径已废弃）
  assert.equal(parseTierText('奖励：初级决斗家'), null);
  assert.equal(parseTierText('初级决斗家'), null); // 低段缺小段 ⇒ 不完整
  assert.equal(parseTierText('见刁决斗家Ⅰ'), null); // 不再接受编辑距离 1
  assert.equal(parseTierText('王者'), null);
});

test('ADR-273 D5：序数 = family*4 + sub（1..28，非等距）', () => {
  assert.equal(positionOrdinal(parseTierText('见习决斗家Ⅰ')), 1);
  assert.equal(positionOrdinal(parseTierText('初级决斗家Ⅱ')), 6);
  assert.equal(positionOrdinal(parseTierText('首席决斗家Ⅳ')), 24);
  assert.equal(positionOrdinal(parseTierText('大师决斗家')), null); // 大师无小段
  assert.equal(positionOrdinal(null), null);
});

test('ADR-273 D7：排名整串 + 99999+ 截断', () => {
  assert.deepEqual(parseRankText('排名 1234'), { rank: 1234, capped: false });
  assert.deepEqual(parseRankText('排名99999+'), { rank: 99999, capped: true });
  // 超上限且无 + ⇒ 判识别异常
  assert.equal(parseRankText('排名 123456'), null);
  // 双数字 / 缺前缀 / 0 ⇒ null
  assert.equal(parseRankText('排名 12 共 500'), null);
  assert.equal(parseRankText('1234'), null);
  assert.equal(parseRankText('排名 0'), null);
});

test('ADR-273 D3：胜点 0 是合法值（floor），非数字拒收', () => {
  assert.equal(parseScoreText('胜点 0'), 0);
  assert.equal(parseScoreText('胜点 320'), 320);
  assert.equal(parseScoreText('胜点0'), 0);
  assert.equal(parseScoreText('320'), null);
  assert.equal(parseScoreText('胜点 -1'), null);
  assert.equal(parseScoreText(''), null);
});

test('首发排名宽松档：单数字串，歧义拒收', () => {
  assert.deepEqual(parseRankLoose('77'), { rank: 77, capped: false });
  assert.deepEqual(parseRankLoose('#77'), { rank: 77, capped: false });
  assert.equal(parseRankLoose('77 / 500'), null);
  assert.equal(parseRankLoose(''), null);
});

test('ADR-273 D2：名次带边界与 capped 优先', () => {
  assert.equal(rankBandOf(parseRankText('排名 1')), 'top100');
  assert.equal(rankBandOf(parseRankText('排名 100')), 'top100');
  assert.equal(rankBandOf(parseRankText('排名 101')), 'top500');
  assert.equal(rankBandOf(parseRankText('排名 99999')), 'top99999');
  assert.equal(rankBandOf(parseRankText('排名 99999+')), RANK_BAND_CAPPED);
  assert.equal(rankBandOf(null), null);
  // 带集单调（防止误改边界造成非单调分区）
  for (let i = 1; i < DEFAULT_RANK_BANDS.length; i += 1) {
    assert.ok(DEFAULT_RANK_BANDS[i].maxRank > DEFAULT_RANK_BANDS[i - 1].maxRank);
  }
});

test('ADR-273 D7：多帧一致（连续 2 帧 / 3 帧中 2 帧）', () => {
  const c = new RankFieldConsensus<string>();
  assert.equal(c.note('初级决斗家Ⅱ').committed, false);
  assert.deepEqual(c.note('初级决斗家Ⅱ'), { committed: true, value: '初级决斗家Ⅱ' });
  // 同值不再重复提交
  assert.equal(c.note('初级决斗家Ⅱ').committed, false);
  // 值变化要重新起票
  const c2 = new RankFieldConsensus<string>();
  assert.equal(c2.note('A').committed, false);
  assert.equal(c2.note('B').committed, false);
  assert.deepEqual(c2.note('B'), { committed: true, value: 'B' });
  // 空帧不计票也不清窗
  const c3 = new RankFieldConsensus<number>();
  c3.note(5);
  c3.note(null);
  assert.deepEqual(c3.note(5), { committed: true, value: 5 });
});

test('ADR-273 D7：低段帧不产排名/胜点（坐标上读到别的 UI 也不采）', () => {
  const low = parseLobbyFrame({
    tierLow: '初级决斗家Ⅱ',
    tierMaster: '',
    rank: '排名 500', // 低段面板无该区 ⇒ 必须丢弃
    score: '胜点 120',
    season: 'S4赛季',
  });
  assert.equal(low.layoutVariant, 'low');
  assert.equal(low.tier?.family, '初级');
  assert.equal(low.rank, null);
  assert.equal(low.score, null);
  assert.equal(low.season?.seasonNo, 4);

  const obs = buildLobbyObservation({
    parsed: low,
    confirmedTier: low.tier,
    confirmedRank: null,
    confirmedScore: null,
    seasonDayIndex: 3,
    observedAt: '2026-11-04T00:00:00.000Z',
  });
  assert.equal(obs.tierSubLevel, 2);
  assert.equal(obs.winPoints, null);
  assert.equal(obs.ladderRank, null);
  assert.equal(obs.rankBand, null);
  assert.equal(obs.winPointsFloor, false);
  assert.equal(obs.seasonDaySource, 'first_seen');
  assert.equal(obs.masterPoolSize, null);
  assert.equal(obs.percentile, null);
  assert.equal(formatPositionLabel(obs), 'S4 · 初级决斗家Ⅱ');
});

test('ADR-273 D2/D3：大师帧 = 名次带 + 0 下限；池人数/分位恒 null', () => {
  const master = parseLobbyFrame({
    tierMaster: '大师决斗家',
    rank: '排名 99999+',
    score: '胜点 0',
    season: 'S4赛季',
  });
  assert.equal(master.layoutVariant, 'master');
  const obs = buildLobbyObservation({
    parsed: master,
    confirmedTier: master.tier,
    confirmedRank: master.rank,
    confirmedScore: master.score,
    seasonDayIndex: 0,
    observedAt: '2026-11-04T00:00:00.000Z',
  });
  assert.equal(obs.winPoints, 0);
  assert.equal(obs.winPointsFloor, true); // 0 不是缺失
  assert.equal(obs.ladderRank, 99999);
  assert.equal(obs.rankCapped, true); // 99999+ 不当真实名次
  assert.equal(obs.rankBand, RANK_BAND_CAPPED);
  assert.equal(obs.masterPoolSize, null);
  assert.equal(obs.percentile, null);
  assert.equal(formatPositionLabel(obs), 'S4 · 大师 · 前 99999+ 名');
});

test('段位未知：位置字段全 null，仅留原文（不猜）', () => {
  const unknown = parseLobbyFrame({ tierMaster: '奖励页', rank: '', score: '', season: '' });
  assert.equal(unknown.layoutVariant, 'unknown');
  assert.equal(unknown.tier, null);
  const obs = buildLobbyObservation({
    parsed: unknown,
    confirmedTier: null,
    confirmedRank: null,
    confirmedScore: null,
    seasonDayIndex: null,
    observedAt: '2026-11-04T00:00:00.000Z',
  });
  assert.equal(obs.tierFamily, null);
  assert.equal(obs.seasonNo, null);
  assert.equal(obs.seasonDaySource, null);
  assert.equal(formatPositionLabel(obs), '段位未知');
});
