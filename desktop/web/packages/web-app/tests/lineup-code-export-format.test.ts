/**
 * 阵容码导出格式回归测试（ADR-065：导出对齐游戏原生格式与往返闭合）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/lineup-code-export-format.test.ts
 *
 * 覆盖三条硬不变：
 * 1. **导出模板 = 游戏原生格式**：`### 队名` / `# 魔法：<名>` / `#` / 每只精灵
 *    `# 名：<血脉名>、{技1、…}` / `#` / 码行 / `#` / `#<使用说明>`；
 * 2. **往返闭合（P0 回归守卫）**：我方导出的完整文本必须能被 `decodeLineupCode` /
 *    `importLineupCode` 原样吃回（历史缺陷：说明行未注释 ⇒ 被拼进码体 ⇒ 整码不可导入）；
 * 3. **导出保真（ADR-065 D6）**：真实游戏码 import → export，精灵 / 技能 / 血脉 / 加点
 *    四项原游戏 ID 与原文一致（含本地映射缺失、靠备注名兜底修复的项，如 7120290）。
 *
 * fixture = 用户 2026-09-25 实机复制的真实游戏阵容码文本（含备注，队伍「方舟毒063」）。
 *
 * ADR-064 D3 改造：编解码经 WASM 门面（异步）消费；`wasm-node-support.mjs` 静态 import 保证
 * wasm 在任何用例前就绪。
 */
import './wasm-node-support.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const DATA_DIR = fileURLToPath(new URL('../public/data', import.meta.url));
const src = (p: string) => pathToFileURL(path.join(SRC, p)).href;

// ── 运行时垫片（生产环境由浏览器 / Tauri 提供；仅测试需要） ──
// 数据源直读 public/data（seedDataSource 走 fetch），网络上报与 DOM 一律静默。
globalThis.fetch = (async (url: string | URL) => {
  const u = String(url);
  const marker = '/data/';
  const idx = u.indexOf(marker);
  if (idx >= 0) {
    const rel = u.slice(idx + marker.length).split('?')[0]!;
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
// 未知/错误映射上报与映射更正走 axios（fire-and-forget）：测试环境换**记录型**适配器——
// 既避免连接失败堆栈噪声，又能对「发出去的载荷」做载荷级断言（ADR-066 D2/D5/D6）。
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
    data: { received: true, correction_id: 1 },
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  };
};

/** 用户实机复制的真实游戏阵容码文本 */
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

/** 游戏原文的 6 行精灵备注（导出必须逐字复现） */
const GAME_REMARK_LINES = [
  '# 机幕方舟：恶系血脉、{等价交换、倾泻、过山车、齿轮切开}',
  '# 九幽菇：火系血脉、{藤绞、泥浆铠甲、移花接木、抛石}',
  '# 爆焰喷喷：冰系血脉、{炎息、淬火、龙吟、吓退}',
  '# 裘卡：地系血脉、{毒孢子、毒囊、晒太阳、旋转突击}',
  '# 厉毒修萝：武系血脉、{三连破、疾风刺、趁火打劫、重金属粉尘}',
  '# 锤头鹳：恶系血脉、{水花四溅、魔法增效、洗礼、翼击}',
];

/** 游戏原文的码内 ID（精灵 / 技能 / 血脉），导出必须保真 */
const GAME_BASE_IDS = [3735, 3380, 3573, 3156, 3420, 3069];
const GAME_SKILL_IDS = [
  [7180210, 7021170, 7070290, 7070150],
  [7030200, 7080200, 7030290, 7080170],
  [7040410, 7040450, 7100170, 7021130],
  [7120120, 7120090, 7021100, 7020480],
  [7021080, 7150090, 7180340, 7120290],
  [7050350, 7020630, 7050400, 7150080],
];
const GAME_BLOOD_IDS = [16, 3, 7, 6, 12, 16];
const GAME_IV_ATTRS = [
  [80, 79, 83],
  [80, 82, 83],
  [82, 79, 84],
  [82, 79, 83],
  [80, 79, 84],
  [80, 83, 84],
];

/** 真实文本导入 → 队伍（复用生产组装函数，保证与页面同链路） */
async function importFixtureTeam() {
  const r = await svc.importLineupCode(GAME_TEXT);
  const team = svc.slotPetsToTeam('方舟毒063', r.pets, 104002, r.randomSlots);
  return { r, team };
}

test('导入：真实游戏文本 6/6 全中，零警告（按名兜底自愈在位）', async () => {
  const { r } = await importFixtureTeam();
  assert.deepEqual(
    r.pets.map((p: { name: string }) => p.name),
    ['机幕方舟', '九幽菇', '爆焰喷喷', '裘卡', '厉毒修萝', '锤头鹳'],
  );
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.missingPets, []);
  assert.deepEqual(r.missingSkills, []);
  assert.equal(r.resonanceMagic, 'willpowerEnhance');
});

test('导出：模板与游戏原生格式同形（含魔法行 / # 分隔 / 血脉备注 / 注释化说明行）', async () => {
  const { team } = await importFixtureTeam();
  const out = await svc.exportLineupCode(team);
  const lines = out.formattedCode.split('\n');

  assert.equal(lines[0], '### 方舟毒063');
  assert.equal(lines[1], '# 魔法：愿力强化');
  assert.equal(lines[2], '#');
  assert.deepEqual(lines.slice(3, 9), GAME_REMARK_LINES);
  assert.equal(lines[9], '#');
  assert.equal(lines[10], out.code);
  assert.equal(lines[11], '#');
  assert.equal(lines[12], '#使用方法：复制全部内容，粘贴到游戏编队界面导入。');
  assert.equal(lines.length, 13);
});

test('导出保真：码内精灵 / 技能 / 血脉 / 加点与游戏原文一致（含按名兜底修复项 7120290）', async () => {
  const { r, team } = await importFixtureTeam();
  // 重金属粉尘（7120290）本地无映射 → 靠备注名兜底，导出必须仍写原 ID
  assert.ok(
    r.pets[4].gameSkillIds?.includes(7120290),
    '按名兜底修复的技能槽必须保留原 game_skill_id',
  );
  const out = await svc.exportLineupCode(team);
  const decoded = await core.decodeLineupCode(out.code);
  assert.ok(decoded, '导出的纯码必须可解码');
  assert.equal(decoded!.petNum, 6);
  assert.equal(decoded!.magicId, 104002);
  assert.equal(decoded!.teamType, 5); // ADR-065 D4：实测游戏码恒 5
  assert.deepEqual(decoded!.pets.map((p: { baseConfId: number }) => p.baseConfId), GAME_BASE_IDS);
  assert.deepEqual(decoded!.pets.map((p: { bloodId: number }) => p.bloodId), GAME_BLOOD_IDS);
  assert.deepEqual(decoded!.pets.map((p: { skillIds: number[] }) => p.skillIds), GAME_SKILL_IDS);
  assert.deepEqual(decoded!.pets.map((p: { ivAttributes: number[] }) => p.ivAttributes), GAME_IV_ATTRS);
});

test('往返闭合（P0 回归守卫）：我方导出文本可被本端导入还原', async () => {
  const { r, team } = await importFixtureTeam();
  const out = await svc.exportLineupCode(team);

  const again = await svc.importLineupCode(out.formattedCode);
  assert.deepEqual(
    again.pets.map((p: { name: string }) => p.name),
    r.pets.map((p: { name: string }) => p.name),
  );
  assert.deepEqual(again.warnings, []);
  assert.equal(again.resonanceMagic, 'willpowerEnhance');
});

test('单只队伍：petNum = 实填数、不产空精灵段（ADR-065 D5）', async () => {
  const { r } = await importFixtureTeam();
  const team = svc.slotPetsToTeam('单只测试', [r.pets[1]], 104002, []);
  const out = await svc.exportLineupCode(team);
  const decoded = await core.decodeLineupCode(out.code);
  assert.ok(decoded);
  assert.equal(decoded!.petNum, 1);
  assert.equal(decoded!.pets.length, 1);
  assert.ok(!out.code.slice(3).startsWith('0'.repeat(35)), '不得出现空精灵段');
});

// 2026-12-03（DBT-DATA-086 / issue #50）：旧 7999xxx 队伍导出必须收敛到协议 id。
test('旧本地 id 导出收敛：花衣蝶 4 号位 7999148 → 7130330（DBT-DATA-086）', async () => {
  const team = {
    id: 't_old_ids',
    name: '旧id归一',
    magicId: null,
    tags: [],
    description: '',
    createdAt: 0,
    updatedAt: 0,
    slots: [
      {
        slotId: 's0',
        slotType: 'normal',
        randomType: null,
        pet: {
          familyId: 101, // 花衣蝶
          name: '花衣蝶',
          iconUrl: null,
          formId: 223,
          nature: null,
          skills: [7021100, 7130320, 7130130, 7999148],
          gameBaseConfId: 3141,
          gameSkillIds: [7021100, 7130320, 7130130, 7999148],
        },
      },
    ],
  } as unknown as Parameters<typeof svc.exportLineupCode>[0];

  const out = await svc.exportLineupCode(team);
  const decoded = await core.decodeLineupCode(out.code);
  assert.ok(decoded);
  assert.deepEqual(decoded!.pets[0]!.skillIds, [7021100, 7130320, 7130130, 7130330]);

  // 回导也落规范 id（不再把旧 id 写回队伍）
  const again = await svc.importLineupCode(out.code);
  assert.deepEqual(again.pets[0]!.gameSkillIds, [7021100, 7130320, 7130130, 7130330]);
  assert.deepEqual(again.pets[0]!.skills, [7021100, 7130320, 7130130, 7130330]);
});

test('技能槽变更后重建配对（ADR-065 D6）：同位沿用原 ID、新技能取本地游戏 ID、移除项丢弃', () => {
  const skillById = new Map<number, { id: number; gameSkillId: number }>([
    [900, { id: 900, gameSkillId: 909090 }],
  ]) as unknown as Map<number, never>;

  // 非码导入槽位（无保留值）→ 保持缺省，导出侧回退本地反查
  assert.equal(svc.realignGameSkillIds([1], null, [1, 900], skillById), null);

  // 同位未变 → 沿用原游戏 ID
  assert.deepEqual(svc.realignGameSkillIds([1, 2], [111, 222], [1, 2], skillById), [111, 222]);
  // 中间移除 → 保留项随位次前移，丢弃被移除项的原 ID
  assert.deepEqual(svc.realignGameSkillIds([1, 2, 3], [111, 222, 333], [1, 3], skillById), [111, 333]);
  // 尾部新增 → 新技能取本地 gameSkillId（查无 → null）
  assert.deepEqual(svc.realignGameSkillIds([1], [111], [1, 900], skillById), [111, 909090]);
  assert.deepEqual(svc.realignGameSkillIds([1], [111], [1, 999], skillById), [111, null]);
  // 首位替换 → 新技能取本地 gameSkillId
  assert.deepEqual(svc.realignGameSkillIds([1, 2], [111, 222], [900, 2], skillById), [909090, 222]);
});
