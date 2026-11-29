/**
 * 使用率面的形态解析（2026-11-13 局11）。
 *
 * 背景（用户实机）：「敌方技能面板有 BWIKI 的使用率，有本服统计的使用率，怎么能到图鉴的」。
 * 根因：使用率面原来**只按显示名**查图鉴形态（`宠物名|形态名` → form → 使用率），
 * 显示名一漂（进化名/首领化/玩家昵称/新宠本地无名，如 conf 3798）就查不到 form
 * ⇒ 使用率面缺席 ⇒ 面板掉回图鉴学习面。
 *
 * 新契约：**槽位 → confId（0x132c f12，结构键）→ 图鉴形态** 优先，
 * 名字两档降为兜底；conf 未到（roster 缺席）时不猜，走名字兜底。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

interface Form {
  gid: number | null;
  pet: string;
  form: string;
  skills: string[];
}

/** 与 assistantBattleMirror.usageFacesForDto 同构（conf → 名|形态 → 名）。 */
function resolveForm(
  byConf: Map<number, Form>,
  byKey: Map<string, Form>,
  byPet: Map<string, Form>,
  info: { conf: number | null; name: string; formName: string },
): Form | null {
  const byConfHit = info.conf != null ? byConf.get(info.conf) ?? null : null;
  return (
    byConfHit
    ?? byKey.get(`${info.name}|${info.formName}`)
    ?? byPet.get(info.name)
    ?? null
  );
}

const grassForm: Form = { gid: 3042, pet: '卡瓦重', form: '草地附近的样子', skills: ['光合作用'] };
const snowForm: Form = { gid: 3296, pet: '卡瓦重', form: '雪山附近的样子', skills: ['冰雹', '速冻'] };
const byConf = new Map<number, Form>([
  [3042, grassForm],
  [3296, snowForm],
]);
const byKey = new Map<string, Form>([
  ['卡瓦重|草地附近的样子', grassForm],
  ['卡瓦重|雪山附近的样子', snowForm],
]);
const byPet = new Map<string, Form>([['卡瓦重', grassForm]]); // 主形态 = 草地

test('★局11 回归锚：conf 命中即用该形态（不被主形态/名字带偏）', () => {
  const f = resolveForm(byConf, byKey, byPet, { conf: 3296, name: '卡瓦重', formName: '雪山附近的样子' });
  assert.equal(f?.gid, 3296);
  assert.deepEqual(f?.skills, ['冰雹', '速冻']);
});

test('★局11 回归锚：名字漂移（进化/首领化/未命名）但 conf 在 ⇒ 仍命中', () => {
  // 面板显示名是「卡瓦重·首领化」这种非图鉴名，形态名也空 ⇒ 旧口径必 miss。
  const f = resolveForm(byConf, byKey, byPet, { conf: 3296, name: '卡瓦重·首领化', formName: '' });
  assert.equal(f?.gid, 3296);
});

test('roster 未到（conf=null）⇒ 回落名字口径，不猜 conf', () => {
  const f = resolveForm(byConf, byKey, byPet, { conf: null, name: '卡瓦重', formName: '雪山附近的样子' });
  assert.equal(f?.gid, 3296);
  const g = resolveForm(byConf, byKey, byPet, { conf: null, name: '卡瓦重', formName: '' });
  assert.equal(g?.gid, 3042, '名字|形态未命中 → 物种主形态（旧口径末位）');
});

test('conf 在但图鉴无该形态 ⇒ 继续走名字兜底（不返回 null 吞掉机会）', () => {
  const f = resolveForm(byConf, byKey, byPet, { conf: 3798, name: '卡瓦重', formName: '' });
  assert.equal(f?.gid, 3042);
});

test('三档全 miss ⇒ null（消费方据此显示「配置未知」，不得编造）', () => {
  const f = resolveForm(byConf, byKey, byPet, { conf: 3798, name: '冥灯', formName: '' });
  assert.equal(f, null);
});
