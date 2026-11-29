/**
 * 阵容码导入回归测试（2026-09-21，个体配置 + 性格道具修正 + 飞飞钥映射数据面批次）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/lineup-code-import-regression.test.ts
 *
 * 背景（用户实测阵容码导入三缺陷）：
 * 1. 个体配置丢失：natureData 段是 PERCENT 属性枚举（79-84），此前误用非 PERCENT
 *    表（1-6）解码 → 全部 miss → ivs 静默为空（对齐 Flutter attributeTypeToStatName）。
 * 2. 性格道具修正丢失：attr 段 posAttr/negAttr 是道具修改后的 ±属性，此前只读
 *    natureId 原始性格（对齐 Flutter findNatureByStats / 游戏 Lua GetRealNatureName）。
 * 3. 飞飞钥（baseConfId=3753）未命中：种子 pets.json 的 form.game_base_conf_id 缺失
 *    （映射修复只进过 sqlite 映射表，未投影到 Web 种子真相源）。
 *
 * fixture 为用户提供的真实游戏阵容码（无备注文本——按名兜底不适用，验证
 * 「码内数据自身完整可导入」的口径）。
 *
 * ADR-064 D3 改造：编解码协议已收敛到 Rust crate（经 WASM 运行期消费），本测试随之改为
 * **异步** + 需 wasm 就绪（见 `tests/wasm-node-support.mjs`）；断言值仍为原固定向量。
 */
import './wasm-node-support.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  decodeLineupCode,
  encodeLineupCode,
  resolveEffectiveNatureId,
  PERCENT_ATTR_TO_STAT,
  NATURE_ID_TO_NAME,
  NATURE_ID_TO_MODIFIER,
  type DecodedPetInfo,
} from '../src/core/lineupCodeCore.ts';

/** 用户提供的真实阵容码（6v6，无备注文本） */
const USER_CODE =
  'B~GxF~~~D~c~BSBPBTayIs~bMzQ~bMwS~bMza~vF~~~N~c~BSBPBTbRq-~bRpG~bMzQ~bMv-~xr~~~J~B~BQBPBUayBM~bY-y~bMwm~bZCE~1I~~~N~Z~BQBPBUbMxE~bMwS~ayJK~bRrm~6p~~~D~a~BSBPBTbMxE~ayJy~bRq0~ayJK~3H~~~R~L~BPBRBUa5PO~a-Ge~bDBy~a5QU~ZZC~FA~A~A~A~A~D~A~D~A~A~A~A~';

/** Web 仓库根（tests/ 上一级的上一级） */
const WEB_APP_ROOT = fileURLToPath(new URL('..', import.meta.url));

// ── 协议解码不变量（用户真实阵容码） ──

test('decodeLineupCode：用户真实阵容码解码出 6 只精灵与共鸣魔法', async () => {
  const decoded = await decodeLineupCode(USER_CODE);
  assert.ok(decoded, '解码失败：阵容码格式无效');
  assert.equal(decoded!.petNum, 6);
  assert.equal(decoded!.magicId, 104002); // 愿力强化
  assert.equal(decoded!.pets.length, 6);
});

test('decodeLineupCode：IV 属性在 PERCENT 编码空间（79-84），此前 1-6 表解码全 miss', async () => {
  const decoded = (await decodeLineupCode(USER_CODE))!;
  // 码内原始值全部落在 79-84（PERCENT）区间——这正是旧实现用 1-6 表查不到的根因
  for (const pet of decoded.pets) {
    assert.ok(pet.ivAttributes.length > 0, '该阵容码每只精灵都携带 IV 加点');
    for (const attr of pet.ivAttributes) {
      assert.ok(
        PERCENT_ATTR_TO_STAT[attr] != null,
        `ivAttribute ${attr} 应为 PERCENT 枚举（79-84）`,
      );
    }
  }
  // 精灵 1（花衣蝶）：物防 82 / 生命 79 / 魔防 83
  assert.deepEqual(
    decoded.pets[0]!.ivAttributes.map((a) => PERCENT_ATTR_TO_STAT[a]),
    ['defense', 'hp', 'magicDefense'],
  );
});

test('decodeLineupCode：性格道具修正段（posAttr/negAttr）按位解码', async () => {
  const decoded = (await decodeLineupCode(USER_CODE))!;
  // 精灵 3（恶魔红钻）：原始大胆（物攻+物防-）+ negAttr=3（魔攻-）→ 实际固执
  assert.equal(decoded.pets[2]!.natureId, 1);
  assert.equal(decoded.pets[2]!.posAttrType, 0);
  assert.equal(decoded.pets[2]!.negAttrType, 3);
  // 精灵 4（陨星虫）：原始热情（速度+生命-）+ negAttr=3（魔攻-）→ 实际开朗
  assert.equal(decoded.pets[3]!.natureId, 25);
  assert.equal(decoded.pets[3]!.posAttrType, 0);
  assert.equal(decoded.pets[3]!.negAttrType, 3);
});

// ── 性格修正反查（resolveEffectiveNatureId，对齐 Flutter findNatureByStats） ──

test('resolveEffectiveNatureId：无修正时保持原始性格', async () => {
  // 精灵 1：natureId=28 平和（hp+ magicAttack-），pos=neg=0
  assert.equal(await resolveEffectiveNatureId(28, 0, 0), 28);
});

test('resolveEffectiveNatureId：negAttr 单独覆盖（道具只改 -属性）', async () => {
  // 精灵 3：大胆（attack+ defense-）+ neg=3（magicAttack-）→ 固执（attack+ magicAttack-）
  assert.equal(await resolveEffectiveNatureId(1, 0, 3), 2);
  assert.equal(NATURE_ID_TO_NAME[2], '固执');
  // 精灵 4：热情（speed+ hp-）+ neg=3 → 开朗（speed+ magicAttack-）
  assert.equal(await resolveEffectiveNatureId(25, 0, 3), 23);
  assert.equal(NATURE_ID_TO_NAME[23], '开朗');
});

test('resolveEffectiveNatureId：posAttr 单独覆盖（道具只改 +属性）', async () => {
  // 平和（hp+ magicAttack-）+ pos=6（speed）→ 速度+魔攻- = 开朗
  assert.equal(await resolveEffectiveNatureId(28, 6, 0), 23);
});

test('resolveEffectiveNatureId：pos/neg 同时覆盖与无效值兜底', async () => {
  // 固执（attack+ magicAttack-）+ pos=4（defense）+ neg=6（speed）→ defense+ speed- = 悠闲(9)
  assert.equal(await resolveEffectiveNatureId(2, 4, 6), 9);
  // natureId 无效且 pos/neg 均 0 → 无法组合出性格
  assert.equal(await resolveEffectiveNatureId(0, 0, 0), null);
});

// ── 编解码互逆（round-trip 保真） ──

test('encodeLineupCode：decode → encode 与原码逐字符一致', async () => {
  const decoded = (await decodeLineupCode(USER_CODE))!;
  const pets: Array<DecodedPetInfo | null> = decoded.pets;
  // 宠物数量按解码段位还原（本码 6v6 无空槽）
  const encoded = await encodeLineupCode({
    version: decoded.version,
    petNum: decoded.petNum,
    pets,
    magicId: decoded.magicId,
    teamType: decoded.teamType,
  });
  assert.equal(encoded, USER_CODE);
});

// ── 数据面：种子 pets.json 飞飞钥映射（回归守卫，防种子再导出回退） ──

test('种子 pets.json：飞飞钥 default 形态携带 game_base_conf_id=3753', () => {
  const raw = readFileSync(`${WEB_APP_ROOT}/public/data/pets.json`, 'utf8');
  const pets = JSON.parse(raw).pets as Array<{
    forms: Array<{ form_uid: string; pet_name: string; game_base_conf_id: number | null }>;
  }>;
  const forms = pets
    .flatMap((f) => f.forms)
    .filter((f) => f.form_uid === 'bfdaefdd2625eb33');
  assert.equal(forms.length, 1, 'form_uid 应唯一定位飞飞钥形态');
  assert.equal(forms[0]!.pet_name, '飞飞钥');
  assert.equal(
    forms[0]!.game_base_conf_id, 3753,
    '飞飞钥 game_base_conf_id 缺失会导致阵容码导入「未找到游戏精灵 ID 3753」',
  );
});

// ── 性格表完备性（30 性格互为双射，防手改漂移） ──

test('NATURE_ID_TO_MODIFIER：30 项且增减组合互异（反查无歧义）', () => {
  const entries = Object.entries(NATURE_ID_TO_MODIFIER);
  assert.equal(entries.length, 30);
  const keys = new Set(entries.map(([, v]) => `${v[0]}>${v[1]}`));
  assert.equal(keys.size, 30, '增减组合存在重复 → resolveEffectiveNatureId 反查歧义');
});
