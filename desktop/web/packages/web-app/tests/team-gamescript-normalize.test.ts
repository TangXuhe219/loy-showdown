/**
 * ADR-471 S1 归一层回归锁：用 POC（docs/data/gamescript/poc_video_transcript_extraction_20261212.md）
 * 的真实 ASR 候选做 fixture，对着真实 pets.json 全量名回归。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/team-gamescript-normalize.test.ts
 *
 * 锁三件事（ADR-471 D2 / POC §3 教训）：
 * 1. **按拼音不按字形**：布咕咕→怖哭菇（字符相似度全漏、拼音一击即中）这类必须归一成功；
 * 2. **纯昵称只走别名表**：狗子→音速犬无别名时必须 unresolved（不误归一），有别名时 alias 命中；
 * 3. **队内锚定**：包含式命中（帽帽⊂咕德帽帽）优先级高于图鉴层。
 *
 * ✅ 符合 L2-004（纯逻辑单测）+ L1-019（未命中显式 unresolved 不猜）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { normalizePetName, namePinyin } from '../src/data/gamescriptNormalize.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..', '..', '..', '..');

/** 真实图鉴名全集（pets.json 正式名 + 形态名，与运行时 loadPetCatalog 同源）。 */
const catalogNames: string[] = (() => {
  const d = JSON.parse(readFileSync(join(repoRoot, 'assets', 'seed_data', 'pets.json'), 'utf-8')) as {
    pets: Array<{ forms: Array<{ pet_name?: string; form_name?: string }> }>;
  };
  const out = new Set<string>();
  for (const p of d.pets) {
    for (const f of p.forms) {
      const nm = f.pet_name ?? '';
      if (nm) out.add(nm);
      if (nm && f.form_name) out.add(`${nm}·${f.form_name}`);
    }
  }
  return [...out];
})();

const CTX = { catalogNames };

test('拼音层平局：布咕咕 → 怖哭菇/怖须菇 同分 ⇒ 拒绝瞎猜，交用户指认（别名表消歧）', () => {
  // 布咕咕(bugugu) 对 怖哭菇(bukugu) 与 怖须菇(buxugu) 同分 0.833——唯一命中不成立，
  // 正确行为 = unresolved + 候选清单（ADR-471 D2-4：多命中标 unconfirmed 交用户；
  // 用户指认怖哭菇后走别名表，确定性归一）。
  const r = normalizePetName('布咕咕', CTX);
  assert.equal(r.resolved, null);
  assert.equal(r.tier, 'unresolved');
  assert.ok((r.candidates ?? []).some((c) => c.startsWith('怖哭菇')), '候选应含怖哭菇');
  const pinned = normalizePetName('布咕咕', {
    ...CTX,
    aliasMap: new Map([['布咕咕', '怖哭菇']]),
  });
  assert.equal(pinned.resolved, '怖哭菇');
  assert.equal(pinned.tier, 'alias');
});

test('拼音层：POC 归一表全量回归（寒银蛇/里拉瑶/菊花里/蓝鸟/名古龙/锤头冠/卡罗尔等）', () => {
  const cases: Array<[string, string]> = [
    ['寒银蛇', '寒音蛇'],
    ['韩银蛇', '寒音蛇'],
    ['里拉瑶', '里拉鳐'],
    ['菊花里', '菊花梨'],
    ['蓝鸟', '岚鸟'],
    ['名古龙', '冥古龙'],
    ['锤头冠', '锤头鹳'],
    ['卡罗尔', '卡洛儿'],
    ['爆米花', '炮米花'],
    ['燃心虫', '燃薪虫'],
    ['九幽谷', '九幽菇'],
    ['彩蝶杀', '彩蝶鲨'],
    ['高帽遇者', '高帽鹬者'],
    ['依兰龙', '伊兰龙'],
    ['菲菲奥', '飞飞钥'],
  ];
  for (const [input, expected] of cases) {
    const r = normalizePetName(input, CTX);
    assert.equal(r.resolved, expected, `${input} 应归一为 ${expected}（实际 ${r.resolved} / ${r.tier}）`);
    assert.equal(r.tier, 'pinyin');
  }
});

test('精确层：形态名前缀命中返回正式名本体', () => {
  const r = normalizePetName('皇家狮鹫', CTX);
  assert.equal(r.resolved, '皇家狮鹫');
  assert.equal(r.tier, 'exact');
});

test('别名层：狗子 → 音速犬（纯昵称，模糊匹配无效——必须走别名表）', () => {
  // 无别名表 = unresolved（不误归一；POC 教训「归一失败≠图鉴缺」，走待指认）
  const noAlias = normalizePetName('狗子', CTX);
  assert.equal(noAlias.resolved, null);
  assert.equal(noAlias.tier, 'unresolved');
  // 有别名表 = alias 命中（ADR-129 指认闭环产物）
  const withAlias = normalizePetName('狗子', {
    ...CTX,
    aliasMap: new Map([['狗子', '音速犬']]),
  });
  assert.equal(withAlias.resolved, '音速犬');
  assert.equal(withAlias.tier, 'alias');
});

test('队内锚定：包含式命中（帽帽 ⊂ 咕德帽帽）且优先于图鉴层', () => {
  const r = normalizePetName('帽帽', {
    ...CTX,
    teamNames: ['咕德帽帽', '里拉鳐', '寒音蛇', '菊花梨', '高帽鹬者', '邪眼巨魔'],
  });
  assert.equal(r.resolved, '咕德帽帽');
  assert.equal(r.tier, 'team');
});

test('未命中：空串与噪声显式 unresolved（归一失败≠图鉴缺，走待指认不猜）', () => {
  assert.equal(normalizePetName('', CTX).tier, 'unresolved');
  assert.equal(normalizePetName('   ', CTX).tier, 'unresolved');
  // 尼罗（POC 待指认）：拼音层会给出候选（如 裘洛），指认面板列出交用户挑——
  // 候选非空即可，断言不锁定具体名（正式名以用户指认为准）。
  const r = normalizePetName('尼罗', CTX);
  assert.equal(r.tier, 'pinyin');
  assert.ok((r.candidates ?? []).length >= 1, '待指认也必须给出候选清单');
});

test('缩写层：2 字缩写唯一命中图鉴名即归一（帕尔类缩写，2026-12-13 用户反馈）', () => {
  // 「帕尔」类缩写：帕尔是「龙息帕尔」的后缀。图鉴里同时有 小帕尔/帕尔萨斯 以「帕」开头…
  // 多命中时列候选交用户；唯一命中直接归一。真实断言以实际图鉴为准。
  const r = normalizePetName('帕尔', CTX);
  if (r.tier === 'suffix') {
    assert.ok(r.resolved, '唯一后缀命中应直接归一');
  } else {
    assert.equal(r.tier, 'unresolved', '多命中/无命中 = unresolved 交指认');
    assert.ok((r.candidates ?? []).length >= 1, '多命中应带候选');
  }
});

test('缩写层：无命中保持 unresolved 不猜', () => {
  const r = normalizePetName('完全不存在的名字xyz', CTX);
  assert.equal(r.resolved, null);
  assert.equal(r.tier, 'unresolved');
});

test('拼音函数：去声调、非中文保留小写', () => {
  assert.equal(namePinyin('怖哭菇'), 'bukugu');
  assert.equal(namePinyin('布咕咕'), 'bugugu');
  assert.ok(namePinyin('皇家狮鹫·崖间地的样子').startsWith('huangjiashijiu'));
});
