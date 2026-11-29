/**
 * 阵容码导入·形态级保真与自愈回归（2026-10-14 用户报告：乌拉塔 极夜被显示/上场成极昼）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/lineup-code-form-rematch.test.ts
 *
 * 两根锚（与当日修复一一对应）：
 * 1. **P0 形态落槽**：导入装配的 TeamSlotPet 必须带 formId（此前漏落 → 下游
 *    `pet.formId ?? family.mainForm` 一律回退主形态，同名多形态串形态）；
 * 2. **P1 技能面形态自愈**：同名候选形态中按「解码技能 ⊆ 形态技能池」覆盖择优纠偏
 *    （映射污染 / 按名兜底取错形态的第二道闸；保守裁决 = 唯一最优且严格更好才切）。
 *
 * 断言口径：用户实机真实游戏码（潮汐队）锁死 3541 → **极夜形态**；
 * 形态 id 是种子库自增号、跨版本会变（2026-11-02 种子 2.0.62：407→417），
 * 因此测试按 `formName` 解析当前 id，不硬编码数值。
 * 自愈用真实 pets.json 技能池构造极昼 id + 极夜技能的「映射污染」用例。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// ADR-064 D3：协议实现已收敛到 Rust crate，测试经 WASM 门面（异步）消费——
// 静态 import 本模块即完成 wasm 预实例化（真字节，不走 fetch 垫片）。
import './wasm-node-support.mjs';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const DATA_DIR = fileURLToPath(new URL('../public/data', import.meta.url));
const src = (p: string) => pathToFileURL(path.join(SRC, p)).href;

// ── 运行时垫片（数据源直读 public/data；DOM/存储静默） ──
globalThis.fetch = (async (url: string | URL) => {
  const u = String(url);
  const idx = u.indexOf('/data/');
  if (idx >= 0) {
    const rel = u.slice(idx + '/data/'.length).split('?')[0]!;
    try {
      const txt = readFileSync(path.join(DATA_DIR, rel), 'utf8');
      return new Response(txt, { status: 200, headers: { 'content-type': 'application/json' } });
    } catch {
      return new Response('{}', { status: 404 });
    }
  }
  return new Response('{}', { status: 200 });
}) as typeof fetch;
const g = globalThis as Record<string, unknown>;
g.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0 };
g.location = { href: 'http://localhost/', origin: 'http://localhost' };
g.window = globalThis;
g.document = {
  createElement: () => ({ style: {}, href: 'http://localhost/', setAttribute: () => {} }),
  documentElement: { style: {}, getAttribute: () => null },
};

const svc = await import(src('data/lineupCodeService.ts'));
const core = await import(src('core/lineupCodeCore.ts'));
const { loadPetCatalog } = await import(src('data/petCatalog.ts'));
const apiClient = await import(src('api/client.ts'));
// 记录型适配器：拦截上报请求（同 heal 测试；fire-and-forget 不该砸真实网络）
(apiClient.default.defaults as { adapter: unknown }).adapter = async (config: {
  url?: string;
  data?: unknown;
}) => ({
  data: { received: true, correction_id: 1, revoked: 1, verified: 1 },
  status: 200,
  statusText: 'OK',
  headers: {},
  config,
});

/** 用户实机真实游戏码文本（潮汐·进化之力；2026-10-14 报告样本，第 4 槽乌拉塔=3541 极夜） */
const GAME_TEXT = `### 潮汐
# 魔法：进化之力
#
# 加油蟹：恶系血脉、{超级糖果、潮汐、赤子之心、击鼓传花}
# 白金独角兽：首领血脉、{折射、叶绿光束、气泡、回旋风暴}
# 霹雳迪迪：奇异血脉、{蓄势待发、麻痹、色散、落雷}
# 乌拉塔：机械系血脉、{有效预防、滚雪球、暗突袭、械斗}
# 晶石蜗：首领血脉、{潮汐、地刺、魔法增效、脉冲光线}
# 翠顶夫人：恶系血脉、{力量增效、等价交换、水刃、风隐}
#
B~G5M~~~Q~a~BPBTBUbUFM~a5S0~bUF0~bUHO~v3~~~T~Y~BPBRBUa7qi~a0a8~a5PE~bRqM~6Z~~~Y~Y~BRBTBUbAm8~bH5q~a7su~bH5W~3V~~~R~C~BQBPBTayI2~bDBe~bY9Y~a-E6~zs~~~T~B~BQBSBRa5S0~bAjC~ayBW~a7re~0S~~~Q~W~BSBPBUayBM~bY-y~a5PY~bRq-~ZZH~FA~A~A~A~A~C~A~A~A~G~A~D~
#
#想要使用这套阵容，请先复制到剪贴板，然后在游戏中的编队界面进行粘贴。`;

const URATA_FAMILY_ID = 260;
const urataCatalog = (await loadPetCatalog()).find((f) => f.id === URATA_FAMILY_ID)!;
const URATA_FORM_NIGHT = urataCatalog.forms.find((f) => f.formName === '极夜的样子')!.formId; // dark/ice，滚雪球可学
const URATA_FORM_DAY = urataCatalog.forms.find((f) => f.formName === '极昼的样子')!.formId; // dark/fire，主形态
const ROLL_SNOWBALL = 7090270; // 滚雪球：仅极夜技能池

test('P0：导入落槽必带 formId，乌拉塔 3541 → 极夜形态', async () => {
  const result = await svc.importLineupCode(GAME_TEXT);
  assert.equal(result.pets.length, 6);
  for (const p of result.pets) {
    assert.ok(p.formId != null, `「${p.name}」漏落 formId`);
  }
  const urata = result.pets.find((p) => p.name === '乌拉塔')!;
  assert.equal(urata.familyId, URATA_FAMILY_ID);
  assert.equal(urata.formId, URATA_FORM_NIGHT);
  assert.equal(urata.gameBaseConfId, 3541);

  // 展示/上场解析链（pet.formId ?? family.mainForm）不得再回退极昼
  const catalog = await loadPetCatalog();
  const fam = catalog.find((f) => f.id === URATA_FAMILY_ID)!;
  const form = (urata.formId != null ? fam.forms.find((f) => f.formId === urata.formId) : undefined) ?? fam.mainForm;
  assert.equal(form.formId, URATA_FORM_NIGHT);
  assert.equal(form.formName, '极夜的样子');
  // 精确命中不该触发形态改判
  const petRow = result.resolutions.find((r) => r.petIndex === 3 && r.slotIndex === null)!;
  assert.equal(petRow.source, 'id_exact');
  assert.ok(!petRow.formRematched, 'id 精确命中且形态正确时不应改判');
});

test('P1：refineFormBySkillCoverage 按技能面择优（真实数据）', async () => {
  const catalog = await loadPetCatalog();
  const fam = catalog.find((f) => f.id === URATA_FAMILY_ID)!;
  const day = fam.forms.find((f) => f.formId === URATA_FORM_DAY)!;
  const night = fam.forms.find((f) => f.formId === URATA_FORM_NIGHT)!;
  const poolOf = (formId: number) =>
    new Set(fam.forms.find((f) => f.formId === formId)!.skills.map((s) => s.skillId));
  const poolNight = poolOf(URATA_FORM_NIGHT);
  const poolDay = poolOf(URATA_FORM_DAY);
  const nightOnly = [...poolNight].filter((s) => !poolDay.has(s));
  const dayOnly = [...poolDay].filter((s) => !poolNight.has(s));
  assert.ok(nightOnly.length > 0 && dayOnly.length > 0, '数据前提：两形态存在专属技能');

  // 制胜用例：极昼 + 极夜技能面（用户阵容 4 技能，滚雪球仅极夜）→ 改判极夜
  assert.equal(
    svc.refineFormBySkillCoverage(fam, day, [7021110, ROLL_SNOWBALL, 7180120, 7070010]).formId,
    URATA_FORM_NIGHT,
  );
  // 反向：极夜 + 极昼专属技能 → 改判极昼
  assert.equal(
    svc.refineFormBySkillCoverage(fam, night, [dayOnly[0]!]).formId,
    URATA_FORM_DAY,
  );
  // 平局（各一专属）→ 维持当前
  assert.equal(
    svc.refineFormBySkillCoverage(fam, day, [nightOnly[0]!, dayOnly[0]!]).formId,
    URATA_FORM_DAY,
  );
  // 无证据（空技能 / 全是两形态共有）→ 维持当前
  assert.equal(svc.refineFormBySkillCoverage(fam, day, []).formId, URATA_FORM_DAY);
  assert.equal(svc.refineFormBySkillCoverage(fam, day, [0, null]).formId, URATA_FORM_DAY);
  const shared = [...poolNight].filter((s) => poolDay.has(s)).slice(0, 3);
  assert.equal(svc.refineFormBySkillCoverage(fam, day, shared).formId, URATA_FORM_DAY);
  // 单候选家族 → 不动
  const solo = catalog.find((f) => f.forms.length === 1)!;
  assert.equal(
    svc.refineFormBySkillCoverage(solo, solo.mainForm, [ROLL_SNOWBALL]).formId,
    solo.mainForm.formId,
  );
});

test('P1：映射污染（极昼 id + 极夜技能面）导入改判极夜；备注兜底改判后不落票', async () => {
  const catalog = await loadPetCatalog();
  const fam = catalog.find((f) => f.id === URATA_FAMILY_ID)!;
  const poolOf = (formId: number) =>
    new Set(fam.forms.find((f) => f.formId === formId)!.skills.map((s) => s.skillId));
  const nightOnly = [...poolOf(URATA_FORM_NIGHT)].filter((s) => !poolOf(URATA_FORM_DAY).has(s));
  assert.ok(nightOnly.length > 0);

  // 用例 A：id 命中但映射指向极昼（模拟映射表污染）+ 极夜技能面 → 自愈改判极夜
  const polluted = await core.encodeLineupCode({
    version: 1,
    petNum: 1,
    pets: [{
      baseConfId: 3538, // 极昼的 game_base_conf_id
      bloodId: 17,
      natureId: 2,
      ivAttributes: [],
      skillIds: [ROLL_SNOWBALL, nightOnly[0]!, 0, 0],
      posAttrType: 0,
      negAttrType: 0,
    }],
    magicId: null,
    teamType: 5,
  });
  const rA = await svc.importLineupCode(polluted);
  assert.equal(rA.pets[0]!.formId, URATA_FORM_NIGHT, '技能面应改判到极夜');
  const rowA = rA.resolutions.find((r) => r.petIndex === 0 && r.slotIndex === null)!;
  assert.equal(rowA.source, 'id_exact');
  assert.ok(rowA.formRematched, '改判须可观测');

  // 用例 B：id 未命中 + 备注「乌拉塔」+ 技能面指向「兜底取不到的那个形态」→ 改判后**不落票**
  //（remark_exact 证据只担保物种名，形态目标是技能面推断，不得入权威映射表）。
  // 兜底取向运行时推知（default 优先→先到先得，复刻 formByPetName 规则），
  // 技能取「另一形态」专属，稳对 pets.json 形态顺序重排。
  const candidates = fam.forms.filter((f) => f.petName === '乌拉塔' && f.formType !== 'leader');
  const fallbackPick = candidates.find((f) => f.formType === 'default') ?? candidates[0]!;
  const other = candidates.find((f) => f.formId !== fallbackPick.formId)!;
  const fallbackPool = new Set(fallbackPick.skills.map((s) => s.skillId));
  const otherOnly = other.skills.map((s) => s.skillId).filter((s) => !fallbackPool.has(s));
  assert.ok(otherOnly.length >= 2, '数据前提：兜底取向与另一形态存在专属技能差');
  const unknownId = await core.encodeLineupCode({
    version: 1,
    petNum: 1,
    pets: [{
      baseConfId: 99999,
      bloodId: 17,
      natureId: 2,
      ivAttributes: [],
      skillIds: [otherOnly[0]!, otherOnly[1]!, 0, 0],
      posAttrType: 0,
      negAttrType: 0,
    }],
    magicId: null,
    teamType: 5,
  });
  const rB = await svc.importLineupCode(`# 乌拉塔：机械系血脉、{滚雪球}\n${unknownId}`);
  assert.equal(rB.pets[0]!.formId, other.formId, '兜底取错形态应被技能面改判');
  const rowB = rB.resolutions.find((r) => r.petIndex === 0 && r.slotIndex === null)!;
  assert.equal(rowB.source, 'remark_fallback');
  assert.ok(rowB.formRematched);
  assert.deepEqual(rB.autoVoteKeys, [], '形态改判后不得自动落 remark_exact 票');

  // 用例 C：兜底 + 无形态判别证据（技能全两形态共有）→ 不改判，自动票照落（旧行为不回归）
  const sharedPool = candidates.map((f) => new Set(f.skills.map((s) => s.skillId)));
  const sharedGids = fallbackPick.skills
    .map((s) => s.skillId)
    .filter((s) => sharedPool.every((p) => p.has(s)))
    .slice(0, 2);
  assert.equal(sharedGids.length, 2, '数据前提：存在两形态共有技能');
  const sharedCode = await core.encodeLineupCode({
    version: 1,
    petNum: 1,
    pets: [{
      baseConfId: 99998,
      bloodId: 17,
      natureId: 2,
      ivAttributes: [],
      skillIds: [sharedGids[0]!, sharedGids[1]!, 0, 0],
      posAttrType: 0,
      negAttrType: 0,
    }],
    magicId: null,
    teamType: 5,
  });
  const rC = await svc.importLineupCode(`# 乌拉塔：机械系血脉、{滚雪球}\n${sharedCode}`);
  assert.equal(rC.pets[0]!.formId, fallbackPick.formId, '无判别证据应维持兜底结果');
  assert.equal(rC.autoVoteKeys.length, 1, '未改判时 remark_exact 自动票照落');
});
