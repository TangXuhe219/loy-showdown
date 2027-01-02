/**
 * ADR-604 D5 归一层批量 CLI 入口回归锁。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/gamescriptNormalizeCli.test.ts
 *
 * 锁三件事：
 * 1. **单实现等价**：CLI 对每条请求的输出 = 逐条调用 normalizePetName / resolveSkillHint 的结果
 *    （字段逐一相等）——这是「不写 Python 版、只暴露 TS 单实现」的硬证明（L1-016）；
 * 2. **未命中不猜**：纯昵称（无别名时）必须 unresolved 且 resolved=null（L1-019）；
 * 3. **行协议健壮**：行跨 chunk 断开 / 末行无换行 / 坏行跳过不中断——Python 侧子进程调用可靠。
 *
 * ✅ 符合 L2-004（纯逻辑单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';

import { normalizePetName } from '../src/data/gamescriptNormalize.ts';
import { buildSkillNameIndex, resolveSkillHint } from '../src/data/gamescriptSkillMatch.ts';
import {
  catalogNamesFromPets,
  loadContext,
  parseRequestLine,
  resolveOne,
  runCli,
  skillEntriesFromSkills,
  type NormalizeRequest,
} from '../src/data/gamescriptNormalizeCli.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..', '..', '..', '..');
const seedDir = join(repoRoot, 'assets', 'seed_data');

const CTX = loadContext(repoRoot);
/** 与被测 CLI 上下文同源的参照（逐条调用用）。 */
const REF_SKILL_INDEX = buildSkillNameIndex(
  skillEntriesFromSkills(JSON.parse(readFileSync(join(seedDir, 'skills.json'), 'utf-8'))),
);

test('上下文加载：图鉴全量名非空且含形态名；技能目录来自 skills.json（不含通用技能「聚能」）', () => {
  assert.ok(CTX.catalogNames.length > 500, `图鉴名应 >500，实际 ${CTX.catalogNames.length}`);
  assert.ok(CTX.catalogNames.some((n) => n.includes('·')), '应含形态名（正式名·形态名）');
  assert.equal(CTX.aliasMap.size, 0, '未注入别名文件时应为空表');
  assert.equal(resolveSkillHint('背袭', CTX.skillIndex)?.ref, 7_000_090, 'skills.json 内的技能应命中');
  // 「聚能」是通用技能、不在 skills.json；本入口只依赖公开版导出、不并入通用技能 ⇒ 未命中是预期
  assert.equal(resolveSkillHint('聚能', CTX.skillIndex), null, '聚能不在公开版技能目录，应 unresolved');
});

test('单实现等价（pet）：CLI 输出与逐条 normalizePetName 逐字段相等', () => {
  const cases: Array<[string, string[] | undefined]> = [
    ['寒银蛇', undefined], // 拼音层归一
    ['布咕咕', undefined], // 拼音平局 → unresolved + 候选
    ['音速犬', undefined], // 图鉴精确
    ['狗子', undefined], // 纯昵称无别名 → unresolved 不猜
    ['帽帽', ['咕德帽帽']], // 队内锚定
    ['', undefined], // 空
  ];
  for (const [text, teamNames] of cases) {
    const req: NormalizeRequest = { id: `t-${text}`, kind: 'pet', text, teamNames };
    const got = resolveOne(req, CTX);
    const want = normalizePetName(text, { catalogNames: CTX.catalogNames, teamNames, aliasMap: CTX.aliasMap });
    assert.equal(got.id, req.id);
    assert.equal(got.input, want.input, text);
    assert.equal(got.resolved, want.resolved, `${text} resolved`);
    assert.equal(got.tier, want.tier, `${text} tier`);
    assert.deepEqual(got.candidates, want.candidates, `${text} candidates`);
  }
});

test('单实现等价（skill）：CLI 输出与逐条 resolveSkillHint 相等；未命中 null', () => {
  for (const text of ['背袭', '超位投射', '聚能', '不存在的技能xyz', '']) {
    const got = resolveOne({ id: text || 'empty', kind: 'skill', text }, CTX);
    const hit = resolveSkillHint(text, REF_SKILL_INDEX);
    if (hit) {
      assert.equal(got.resolved, hit.name, text);
      assert.equal(got.ref, hit.ref, text);
      assert.equal(got.tier, 'exact');
    } else {
      assert.equal(got.resolved, null, text);
      assert.equal(got.tier, 'unresolved');
      assert.equal(got.ref, undefined);
    }
  }
});

test('未命中不猜：纯昵称「狗子」无别名时 unresolved；注入别名后 alias 命中', () => {
  const noAlias = resolveOne({ id: 'a', kind: 'pet', text: '狗子' }, CTX);
  assert.equal(noAlias.resolved, null);
  assert.equal(noAlias.tier, 'unresolved');

  const withAlias = resolveOne(
    { id: 'a', kind: 'pet', text: '狗子' },
    { ...CTX, aliasMap: new Map([['狗子', '音速犬']]) },
  );
  assert.equal(withAlias.resolved, '音速犬');
  assert.equal(withAlias.tier, 'alias');
});

test('parseRequestLine：空白 → null；坏结构抛错；teamNames 非字符串项被过滤', () => {
  assert.equal(parseRequestLine('   '), null);
  assert.equal(parseRequestLine(''), null);
  assert.throws(() => parseRequestLine('{"id":1,"kind":"pet","text":"x"}'), /id must be/);
  assert.throws(() => parseRequestLine('{"id":"a","kind":"item","text":"x"}'), /kind must be/);
  assert.throws(() => parseRequestLine('not json'), /JSON/);
  const r = parseRequestLine('{"id":"a","kind":"pet","text":"x","teamNames":["甲",1,null,"乙"]}');
  assert.deepEqual(r?.teamNames, ['甲', '乙']);
});

/** 把字符串喂进 runCli，收集 stdout 行。 */
async function run(input: string, ctx = CTX): Promise<string[]> {
  const src = new PassThrough();
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on('data', (c: Buffer) => chunks.push(c));
  const p = runCli(src as unknown as NodeJS.ReadableStream, out as unknown as NodeJS.WritableStream, ctx);
  src.end(input);
  await p;
  return Buffer.concat(chunks).toString('utf-8').split('\n').filter((l) => l.length > 0);
}

test('行协议：正常批 + 坏行跳过不中断', async () => {
  const lines = [
    JSON.stringify({ id: '1', kind: 'pet', text: '寒银蛇' }),
    '{bad json',
    JSON.stringify({ id: '2', kind: 'skill', text: '背袭' }),
    '   ',
    JSON.stringify({ id: '3', kind: 'pet', text: '狗子' }),
  ];
  const out = await run(`${lines.join('\n')}\n`);
  assert.equal(out.length, 3, '坏行与空白行应被跳过，其余 3 行各出 1 行');
  const first = JSON.parse(out[0]) as { id: string; resolved: string };
  assert.equal(first.id, '1');
  assert.equal(first.resolved, '寒音蛇');
  assert.equal((JSON.parse(out[1]) as { ref: number }).ref, 7_000_090);
  assert.equal((JSON.parse(out[2]) as { resolved: unknown }).resolved, null);
});

test('行协议：一条 JSON 跨 chunk 断开也能正确拼接（Python 侧管道不会按行对齐）', async () => {
  const one = JSON.stringify({ id: 'split', kind: 'pet', text: '音速犬' });
  const cut = Math.floor(one.length / 2);
  const a = one.slice(0, cut);
  const b = `${one.slice(cut)}\n`;
  const src = new PassThrough();
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on('data', (c: Buffer) => chunks.push(c));
  const p = runCli(src as unknown as NodeJS.ReadableStream, out as unknown as NodeJS.WritableStream, CTX);
  src.write(a);
  // 让第一个 chunk 先被消费，再写后半段（真实管道时序）。
  await new Promise((r) => setTimeout(r, 5));
  src.write(b);
  src.end();
  await p;
  const outLines = Buffer.concat(chunks).toString('utf-8').split('\n').filter((l) => l.length > 0);
  assert.equal(outLines.length, 1, '断成两半的 JSON 应拼回一条，只出 1 行');
  assert.equal((JSON.parse(outLines[0]) as { id: string; resolved: string }).resolved, '音速犬');
});

test('行协议：末行无结尾换行也被处理', async () => {
  const out = await run(JSON.stringify({ id: 'last', kind: 'pet', text: '音速犬' }));
  assert.equal(out.length, 1);
  assert.equal((JSON.parse(out[0]) as { id: string }).id, 'last');
});

test('catalogNamesFromPets / skillEntriesFromSkills：对边界输入不抛错', () => {
  assert.deepEqual(catalogNamesFromPets({ pets: [] }), []);
  assert.deepEqual(catalogNamesFromPets({ pets: [{ forms: [{ pet_name: '' }, {}] }] }), []);
  assert.deepEqual(skillEntriesFromSkills({ skills: [{ name: '无id' }, { id: 1 }] }), [
    ...skillEntriesFromSkills({ skills: [] }),
  ]);
});
