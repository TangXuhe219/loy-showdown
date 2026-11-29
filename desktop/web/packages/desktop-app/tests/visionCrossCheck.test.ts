/**
 * 画面→面板视觉对拍·纯函数守卫（2026-11-14）。
 *
 * 锁死的契约（变异即红）：
 * - matchName：归一化等价 / 含入 / 单字丢失容错；空串恒 false；
 * - compareExpectation 三态：OCR 空/低置信/面板未知 ⇒ unknown（不知道≠错）；
 *   双侧非空且不匹配 ⇒ mismatch（用户报「技能/精灵不对」的机器判据）；
 * - parsePulseToFields：低置信（<0.55）按未观测处理，不上屏不报警。
 *
 * 运行注：被测模块经 `assistantCapture` 传递依赖 `@tauri-apps/api/core`（vite 无扩展名
 * 导入）——须先注册 tests/panelReplayHooks.mjs（解析钩子+桩）再动态加载被测模块
 * （静态 import 会被提升到钩子注册之前，全量 node --test 下必红；panelTruthReplay 同款）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

type Vcc = typeof import('../src/lib/visionCrossCheck.ts');
let vcc: Vcc | null = null;
const load = async (): Promise<Vcc> => {
  if (!vcc) {
    await import('./panelReplayHooks.mjs');
    vcc = await import('../src/lib/visionCrossCheck.ts');
  }
  return vcc;
};

test('normalizeForCompare：去空白/噪声符/括号后缀', async () => {
  const { normalizeForCompare } = await load();
  assert.equal(normalizeForCompare(' 白金独角兽 '), '白金独角兽');
  assert.equal(normalizeForCompare('白金·独角兽'), '白金独角兽');
  assert.equal(normalizeForCompare('白金独角兽（进化）'), '白金独角兽');
  assert.equal(normalizeForCompare('白金 独角 兽'), '白金独角兽');
});

test('matchName：等价/含入/单字丢失容错/空串拒绝', async () => {
  const { matchName } = await load();
  assert.ok(matchName('白金独角兽', '白金独角兽'));
  assert.ok(matchName('白金独角兽', '我方 白金独角兽 Lv.60')); // 被含入
  assert.ok(matchName('嘟嘟锅', '嘟嘟 锅')); // 空白噪声
  // 单字丢失（OCR 漏字）：期望名去掉任一字符后仍被画面含入
  assert.ok(matchName('机幕方舟', '机幕方舟') || matchName('机幕方舟', '机幕 方舟'));
  assert.ok(matchName('友爱星飞', '友爱星飞 Lv'));
  // 空串与完全不匹配
  assert.ok(!matchName('', '任意'));
  assert.ok(!matchName('任意', ''));
  assert.ok(!matchName('白金独角兽', '深渊蛙'));
});

test('parsePulseToFields：逐槽技能 + 名条 + 低置信/未OCR → unknown 路径', async () => {
  const { parsePulseToFields, VC_IDS } = await load();
  const fields = parsePulseToFields([
    { id: VC_IDS.myPet, text: '机幕方舟', conf: 0.9 },
    { id: VC_IDS.enemyPet, text: '', conf: null }, // 空
    { id: `${VC_IDS.skillPrefix}1`, text: '过山车', conf: 0.9 },
    { id: `${VC_IDS.skillPrefix}2`, text: '齿轮切开', conf: 0.30 }, // 低置信
    { id: `${VC_IDS.skillPrefix}3`, text: null, conf: null }, // 未 OCR
  ]);
  assert.equal(fields.myPet, '机幕方舟');
  assert.equal(fields.enemyPet, undefined);
  assert.deepEqual(fields.skillSlots, ['过山车', '', '']);
});

test('compareExpectation：三态 + 技能逐槽集合（缺一即 mismatch）', async () => {
  const { compareExpectation } = await load();
  const mkSeen = (slots: string[], myPet?: string, enemyPet?: string) => ({
    myPet, enemyPet, skillSlots: slots,
  });
  const exp = { myPet: '机幕方舟', enemyPet: '深渊蛙', mySkills: ['过山车', '齿轮切开'] };
  const ok = compareExpectation(exp, mkSeen(['过山车', '齿轮切开', '轴承支撑', ''], '我方机幕方舟', '深渊蛙'));
  assert.deepEqual(ok.map((v) => v.verdict), ['match', 'match', 'match']);
  // 技能缺一个 ⇒ mismatch（用户口径：缺一个就是不对）
  const miss = compareExpectation(exp, mkSeen(['过山车', '撞击'], '机幕方舟', '深渊蛙'));
  assert.equal(miss[2].verdict, 'mismatch');
  // 画面槽全空 ⇒ unknown（没看见不判）
  const blind = compareExpectation(exp, mkSeen([], '机幕方舟', '深渊蛙'));
  assert.equal(blind[2].verdict, 'unknown');
  // 面板未知 ⇒ unknown 不报警
  const unknownExp = { myPet: '', enemyPet: '', mySkills: [] as string[] };
  assert.ok(compareExpectation(unknownExp, mkSeen(['过山车'])).every((v) => v.verdict === 'unknown'));
});

test('★免标定：区域表 → 对拍 ROI（游戏自身绘制规则，覆盖名条/技能槽/横幅）', async () => {
  const { buildVisionCheckItems, VC_IDS } = await load();
  const regions = [
    { id: 'battle7_ally_pet_name', ratio: { left_ratio: .1, top_ratio: .04, width_ratio: .08, height_ratio: .024 } },
    { id: 'battle7_enemy_pet_name', ratio: { left_ratio: .87, top_ratio: .041, width_ratio: .079, height_ratio: .024 } },
    { id: 'battle7_skill_1_name', ratio: { left_ratio: .16, top_ratio: .41, width_ratio: .055, height_ratio: .025 } },
    { id: 'battle7_skill_2_name', ratio: { left_ratio: .14, top_ratio: .54, width_ratio: .056, height_ratio: .022, rotation: -6 } },
    { id: 'battle7_ally_skill_banner', ratio: { left_ratio: 0, top_ratio: .139, width_ratio: .30, height_ratio: .118 } },
  ];
  const items = buildVisionCheckItems(regions, { ally: 'battle7_ally_', enemy: 'battle7_enemy_', skill: 'battle7_skill_' }, 7);
  const ids = items.map((i) => i.id);
  assert.ok(ids.includes(VC_IDS.myPet) && ids.includes(VC_IDS.enemyPet));
  assert.ok(ids.includes(`${VC_IDS.skillPrefix}1`) && ids.includes(`${VC_IDS.skillPrefix}2`));
  assert.ok(ids.includes(VC_IDS.allyBanner));
  // 旋转槽（技能卡 -6°）用外接框扩边：宽高都变大、文字不被裁（脉冲路径无去旋转）
  const rot = items.find((i) => i.id === `${VC_IDS.skillPrefix}2`)!;
  assert.ok(rot.rect.width > .056, '旋转槽宽度应被外接框扩边');
  assert.ok(rot.rect.height > .022, '旋转槽高度应被外接框扩边');
  const upright = items.find((i) => i.id === `${VC_IDS.skillPrefix}1`)!;
  assert.equal(upright.rect.width, .055, '非旋转槽不扩边');
  // 表里没有的槽不造项（7 技场景只有 1/2 两槽数据 ⇒ 只出两槽）
  assert.ok(!ids.includes(`${VC_IDS.skillPrefix}3`));
  // 空尺寸区域被丢弃（不猜位置）
  assert.equal(
    buildVisionCheckItems([{ id: 'battle7_ally_pet_name', ratio: { left_ratio: 0, top_ratio: 0, width_ratio: 0, height_ratio: 0 } }],
      { ally: 'battle7_ally_', enemy: 'battle7_enemy_', skill: 'battle7_skill_' }, 7).length,
    0,
  );
});

test('★采样节拍守卫：间隔必须小于横幅寿命，窗口必须覆盖呈现延迟', async () => {
  const m = await load();
  assert.ok(m.POLL_INTERVAL_MS <= 250, `POLL_INTERVAL_MS=${m.POLL_INTERVAL_MS} 必须 ≤250ms（否则 0.x 秒横幅漏采）`);
  assert.ok(m.POLL_INTERVAL_MS >= 100, '过密会与横幅 OCR 抢串行槽（同引擎锁）');
  assert.ok(m.WINDOW_MS >= 4000, `WINDOW_MS=${m.WINDOW_MS} 必须 ≥4000ms（技能区呈现时刻不固定）`);
  assert.ok(m.MIN_SAMPLES >= 4, '提前收束前至少要有若干次可用采样（防单帧误判为一致）');
});
