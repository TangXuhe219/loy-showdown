/**
 * 阵容码导入·自愈闭环回归测试（ADR-066：产票 / 改名识别 / 验证信号 / 解析来源）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/lineup-code-import-heal.test.ts
 *
 * 与 `lineup-code-export-format.test.ts` **分文件**的原因：上报侧有会话级去重
 * （`reportedKeys`，模块级单例）——同文件内先跑过的导入会把 (type,gameId,name,mapped) 键
 * 提前占掉，导致后续断言「本次导入产了哪些上报」永远为空。分文件 = 独立进程 = 干净去重集。
 *
 * 断言口径：**载荷级**（记录型 axios 适配器捕获真实离职请求体），不看「接线是否连上」。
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
/** 更正合并层（模块级单例）：2026-10-27 起自动票会本地乐观生效，用例间需显式清空 */
const battlePatch = await import(src('lib/battlePatch.ts'));
/** 记录型 axios 适配器：捕获「发出去的载荷」做断言（同时避免连接失败噪声） */
const apiClient = await import(src('api/client.ts'));
const captured: Array<{ url: string; data: Record<string, unknown> }> = [];
(apiClient.default.defaults as { adapter: unknown }).adapter = async (config: {
  url?: string;
  data?: unknown;
}) => {
  let parsed: Record<string, unknown> = {};
  if (typeof config.data === 'string') {
    try {
      parsed = JSON.parse(config.data) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  } else if (config.data && typeof config.data === 'object') {
    parsed = config.data as Record<string, unknown>;
  }
  captured.push({ url: config.url ?? '', data: parsed });
  return {
    data: { received: true, correction_id: 1, revoked: 1, verified: 1 },
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  };
};

/** 用户实机复制的真实游戏阵容码文本（含备注；同 export-format 测试的 fixture） */
const GAME_TEXT = `### 方舟毒063
# 魔法：愿力强化
#
# 机幕方舟：恶系血脉、{等价交换、倾泻、过山车、齿轮切开}
# 九幽菇：火系血脉、{藤绞、泥浆铠甲、移花接木、抛石}
# 爆焰喷喷：冰系血脉、{炎息、淬火、龙吟、吓退}
# 裘卡：地系血脉、{毒孢子、毒囊、晒太阳、旋转突击}
# 厉毒修萝：武系血脉、{三连破、疾风刺、趁火打劫、重金属粉尘}
# 锤头鹳：恶系血脉、{水花四溅、魔法增效、洗礼、翼击}
#
B~G6X~~~Q~C~BQBPBTbY-y~ayJy~a-JS~a-HG~00~~~D~C~BQBSBTa0W4~bAkI~a0YS~bAjq~31~~~H~b~BSBPBUa22a~a23C~bFcK~ayJK~xU~~~G~c~BSBPBTbKT4~bKTa~ayIs~ax_A~1c~~~M~V~BQBPBUayIY~bRoK~bZA0~bKWi~v9~~~Q~Y~BQBTBUa5Ru~ayBW~a5Sg~bRoA~ZZC~FA~A~A~A~A~D~A~A~A~D~A~A~
#
#想要使用这套阵容，请先复制到剪贴板，然后在游戏中的编队界面进行粘贴。`;

/** 真实文本导入 → 队伍（复用生产组装函数 slotPetsToTeam，保证与页面同链路） */
async function importFixtureTeam() {
  const r = await svc.importLineupCode(GAME_TEXT);
  const team = svc.slotPetsToTeam('方舟毒063', r.pets, 104002, r.randomSlots);
  return { r, team };
}

/** 单次导入并返回捕获到的请求（本文件仅一次导入，保证上报去重集干净） */
test('ADR-066 导入侧：产票 / 改名识别 / 验证信号 / 解析来源（一次导入，载荷级断言）', async () => {
  const r = await svc.importLineupCode(GAME_TEXT);

  // ① 导入本身必须成功（铁律：自愈在位）
  assert.deepEqual(r.warnings.filter((w: string) => w.includes('未找到')), []);
  assert.equal(r.pets.length, 6);

  // ② 数据包 2.0.64 起 7120290 已是真实技能「重金属粉尘」（旧占位 id 已归并）：
  //    本 fixture 不再需要按名兜底 ⇒ 不产自动票，落点为 id_exact。
  //    remark_fallback 自愈路径另见下方「合成未映射 id」用例（不依赖数据缺口）。
  const votes = captured.filter((c) => c.url.endsWith('/mapping/correction'));
  assert.equal(votes.length, 0, `数据已映射，不应再产自动票，实际 ${votes.length}`);
  assert.deepEqual(r.autoVoteKeys, [], '不应记录自动票键');
  const liSkill = r.resolutions.find((x) => x.petIndex === 4 && x.slotIndex === 3);
  assert.equal(liSkill?.source, 'id_exact', '7120290 应走精确映射');

  // ③ D8 解析来源逐槽留痕；本 fixture 全部命中 id_exact（6 只精灵 + 24 个技能槽）
  const petLevel = r.resolutions.filter((x) => x.slotIndex === null && x.petIndex >= 0);
  assert.equal(petLevel.length, 6, '6 只普通精灵各有一行解析来源');
  assert.ok(petLevel.every((x) => x.source === 'id_exact'));
  assert.ok(r.resolutions.some((x) => x.slotIndex !== null && x.source === 'id_exact'), '技能槽走精确映射');

  // ④ D5 改名识别分流：每条上报都带契约内 report_kind；name_stale 必带备注名（新名）供
  //    「名称待更新」清单消费，wrong_target 必带命中的本地名（可区分证据）
  const reports = captured.filter((c) => c.url.includes('/mapping/report'));
  assert.ok(reports.length > 0, '本次导入必须产上报（管理端「映射修复上报」页数据源）');
  for (const rep of reports) {
    assert.ok(
      ['unknown', 'wrong_target', 'name_stale'].includes(String(rep.data.report_kind)),
      `report_kind 必须落在契约枚举内，实际 ${String(rep.data.report_kind)}`,
    );
  }
  for (const rep of reports.filter((x) => x.data.report_kind === 'wrong_target')) {
    assert.ok(
      typeof rep.data.mapped_skill_name === 'string' && (rep.data.mapped_skill_name as string).length > 0,
      'wrong_target 必带映射命中的本地名',
    );
  }
  for (const rep of reports.filter((x) => x.data.report_kind === 'name_stale')) {
    assert.ok(
      typeof rep.data.skill_name === 'string' && (rep.data.skill_name as string).length > 0,
      'name_stale 必带备注名（新名）',
    );
    assert.ok(
      typeof rep.data.mapped_uid === 'string' || rep.data.mapped_uid === undefined,
      'name_stale 携带命中目标 uid（改名识别的关键证据）',
    );
  }

  // ⑤ D6 验证信号：命中且备注名一致的映射发批次（≤32 条，载荷形状为 {items:[{correction_type, game_id, target_*}]}）
  const verifies = captured.filter((c) => c.url.includes('/mapping/corrections/verify'));
  assert.ok(verifies.length >= 1, '本次导入应产生验证信号批次');
  const items = verifies[0].data.items as Array<Record<string, unknown>>;
  assert.ok(Array.isArray(items) && items.length > 0);
  assert.ok(items.length <= 32, '客户端节流：单批 ≤32');
  for (const it of items) {
    assert.ok(it.correction_type === 'pet' || it.correction_type === 'skill');
    assert.ok(typeof it.game_id === 'number' && (it.game_id as number) > 0);
  }

  // ⑥ D4 询问行：fixture 里 7070290 本地映射为「相位移动」而备注写「过山车」（本地存在该名）
  //    ⇒ 必须产出 mismatch 询问行（用户可改回「保持映射」）；无 personal 票时不得出现 conflict 行。
  const mismatches = r.asks.filter((a) => a.kind === 'mismatch');
  assert.equal(mismatches.length, 1, `应恰好 1 条错配询问行，实际 ${mismatches.length}`);
  assert.equal(mismatches[0].gameId, 7070290);
  assert.equal(mismatches[0].remarkName, '过山车');
  assert.equal(mismatches[0].effectiveName, '相位移动');
  assert.equal(mismatches[0].slotIndex, 2);
  assert.deepEqual(
    r.asks.filter((a) => a.kind === 'conflict'),
    [],
    '本进程无 personal 票 ⇒ 不得出现 conflict 询问行',
  );
});

test('ADR-066 自愈：本地未映射 id + 备注名精确命中 → remark_fallback + 自动落票', async () => {
  // 2026-11-05：真实 fixture 的 7120290 已被数据包映射，「按名兜底」路径失去触发条件。
  // 用合成 id（999999997）保住该契约覆盖：id 未命中、备注名仍是「重金属粉尘」。
  const { team } = await importFixtureTeam();
  const slot4 = team.slots[4];
  assert.ok(slot4?.pet, 'fixture 第 4 槽必须有精灵');
  const preserved = [...(slot4.pet.gameSkillIds ?? slot4.pet.skills)];
  preserved[3] = 999999997;
  slot4.pet.gameSkillIds = preserved;

  const out = await svc.exportLineupCode(team);
  const before = captured.length;
  const r = await svc.importLineupCode(out.formattedCode);

  const healed = r.resolutions.find((x) => x.petIndex === 4 && x.slotIndex === 3);
  assert.equal(healed?.source, 'remark_fallback', '未映射 id 应按备注名自愈');

  const votes = captured.slice(before).filter((c) => c.url.endsWith('/mapping/correction'));
  assert.ok(votes.length >= 1, `应按名兜底产自动票，实际 ${votes.length}`);
  for (const v of votes) {
    assert.equal(v.data.evidence_kind, 'remark_exact');
    assert.equal(v.data.game_id, 999999997);
    assert.ok(typeof v.data.target_name === 'string' && (v.data.target_name as string).length > 0);
  }
  assert.ok(
    r.autoVoteKeys.some((k) => k.correction_type === 'skill' && k.game_id === 999999997),
    '合成 id 应记录自动票键（撤销入口按 (type, game_id) 寻址）',
  );
});

test('2026-09-28 槽位视图：未知精灵/技能 → slotViews 按解码顺序占位（弹窗上下文真相源）', async () => {
  // 前置清空更正层：前面的用例已按「提交即本地生效」落了 7120290 的票，不清会命中更正而非缺失。
  battlePatch.resetCorrectionsForTest();
  // 构造（导出→变异→再导入闭环，不手工编码）：真实码导出后
  // ① 第 0 精灵 game id 改为不存在值 + 备注名变异（同时断掉 id 映射与按名兜底）→ missing_pet；
  // ② 第 4 精灵第 4 技能 game id 改为不存在值 + 备注名变异 → missing_skill。
  //    2026-11-05：原「7120290 本地无映射」的前提已随数据包 2.0.64 消失（现映射为
  //    「重金属粉尘」），改为显式合成未映射 id，避免用例依赖数据缺口。
  const { team } = await importFixtureTeam();
  const slot0 = team.slots[0];
  assert.ok(slot0?.pet, 'fixture 第 0 槽必须有精灵');
  slot0.pet.gameBaseConfId = 999999999;
  const slot4 = team.slots[4];
  assert.ok(slot4?.pet, 'fixture 第 4 槽必须有精灵');
  const preserved = [...(slot4.pet.gameSkillIds ?? slot4.pet.skills)];
  preserved[3] = 999999997;
  slot4.pet.gameSkillIds = preserved;
  const out = await svc.exportLineupCode(team);
  const mutated = out.formattedCode.replace('机幕方舟', '虚空伪灵').replace('重金属粉尘', '虚空伪技');

  const r2 = await svc.importLineupCode(mutated);
  assert.equal(r2.missingPets.length, 1);
  assert.equal(r2.missingPets[0].gameId, 999999999);
  assert.equal(r2.missingPets[0].petIndex, 0, '缺失精灵 petIndex = 解码槽位号（弹窗「第 N 位」定位与落槽对齐）');

  console.log('DBG2', JSON.stringify({ slot4: r2.slotViews[4]?.skills, w: r2.warnings, pets4: r2.pets[4]?.gameSkillIds, names: r2.pets[4]?.name }));
  assert.equal(r2.missingSkills.length, 1);
  assert.equal(r2.missingSkills[0].petIndex, 4);
  assert.equal(r2.missingSkills[0].slotIndex, 3);
  assert.equal(r2.missingSkills[0].gameId, 999999997);

  // 槽位视图：6 槽与解码顺序一一对齐；缺失位占位、后续精灵**不前移**（旧压缩落法的回归守卫点）
  assert.equal(r2.slotViews.length, 6);
  assert.equal(r2.slotViews[0].kind, 'missing_pet');
  assert.equal(r2.slotViews[0].name, null);
  assert.equal(r2.slotViews[0].iconUrl, null);
  assert.equal(r2.slotViews[0].missingIdx, 0);
  assert.equal(r2.slotViews[0].skills.length, 0);
  assert.deepEqual(
    r2.slotViews.slice(1).map((v: { name: string | null }) => v.name),
    ['九幽菇', '爆焰喷喷', '裘卡', '厉毒修萝', '锤头鹳'],
  );
  // 技能槽名视图：按码内槽位顺序，第 4 槽（合成未映射 id）槽 = null（弹窗「?」），其余命中技能名
  const liDuXiuLuo = r2.slotViews[4];
  assert.equal(liDuXiuLuo.kind, 'pet');
  assert.equal(liDuXiuLuo.name, '厉毒修萝');
  assert.ok(typeof liDuXiuLuo.iconUrl === 'string' && liDuXiuLuo.iconUrl.length > 0);
  assert.deepEqual(liDuXiuLuo.skills, ['三连破', '疾风刺', '趁火打劫', null]);
  // 其余精灵技能槽全命中（无 null 混入）
  for (const idx of [1, 2, 3, 5]) {
    assert.ok(
      r2.slotViews[idx].skills.length > 0 && r2.slotViews[idx].skills.every((s: string | null) => s != null),
      `槽 ${idx} 技能名视图应全命中`,
    );
  }
});

// ── 落槽单一实现（CORR-LINEUP-017）：扫码导入与粘贴导入共用同一装配 ──

test('buildSlotsFromImportResult：按解码位落槽（缺失精灵占空不前移、随机槽回原位、技能截 4）', () => {
  const pet = (name: string, skills: number[]) => ({
    familyId: 1,
    name,
    iconUrl: null,
    formId: 2,
    nature: null,
    bloodline: null,
    skills,
  });
  const res = {
    pets: [pet('甲', [11, 12, 13, 14, 15]), pet('乙', [21])],
    randomSlots: [{ randomType: 'fire' }],
    slotViews: [
      { kind: 'pet', name: '甲', iconUrl: null, skills: [] },
      { kind: 'missing_pet', name: null, iconUrl: null, skills: [], missingIdx: 0 },
      { kind: 'random', name: null, iconUrl: null, skills: [] },
      { kind: 'pet', name: '乙', iconUrl: null, skills: [] },
    ],
  } as unknown as Parameters<typeof svc.buildSlotsFromImportResult>[0];
  const slots = svc.buildSlotsFromImportResult(res, 1);

  assert.equal(slots.length, 6);
  assert.ok(slots.every((s: { slotId: string }) => s.slotId.startsWith('slot_1_')));
  // 宠物按 pets 游标顺序消费，落回各自解码位
  assert.equal(slots[0].pet?.name, '甲');
  assert.deepEqual(slots[0].pet?.skills, [11, 12, 13, 14]); // 第 5 技截断
  assert.equal(slots[3].pet?.name, '乙');
  // 缺失精灵占空普通槽：后续精灵不得前移（警告弹窗按「第 N 位」定位的前提）
  assert.equal(slots[1].pet, null);
  assert.equal(slots[1].slotType, 'normal');
  // 随机槽回解码位并保留指定属性
  assert.equal(slots[2].slotType, 'random');
  assert.equal(slots[2].randomType, 'fire');
  // 解码不足 6 槽 → 空普通槽
  assert.equal(slots[5].pet, null);
  assert.equal(slots[5].slotType, 'normal');
});
