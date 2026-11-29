/**
 * 分享图立绘候选链回归（2026-10-25 用户报告「分享图小头像与立绘混用，只有最后两只用小头像」）。
 *
 * 根因：分享图原实现只有「本地原图立绘 → 小头像」两级、单次 6s 超时无重试，
 * 一次请求失败就静默把头像画进分享图。本测试锁死修复后的契约：
 * 1. 立绘候选优先走缩略图（90px 展示，~17KB vs ~100KB），逐级 thumb本地 → thumbCDN → 原图本地 → 原图CDN；
 * 2. 精确形态优先，家族 default 兜底（leader / variant 形态缺图时仍有立绘）；
 * 3. 小头像**只能**作为整条立绘链之后的最后兜底，且形态级头像优先于名字级；
 * 4. 家族解析不到时不崩、不误取旁人立绘（只剩名字级头像）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/share-sprite-chain.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SPRITE_CDN_BASE_URL,
  petSpriteUrlChain,
  type PetFamily,
  type PetFormEntry,
} from '../src/data/petCatalog';
import type { TeamSlot } from '../src/data/teamStore';
import { slotSpriteUrlCandidates } from '../src/components/share/lineupShareCanvas';

/** 只填立绘解析实际读取的字段（formType / formName / petName），其余按需展宽 */
function form(over: Partial<PetFormEntry> & { formId: number }): PetFormEntry {
  return {
    formName: '',
    formType: 'default',
    petName: '',
    primaryType: 'normal',
    secondaryType: null,
    ...over,
  } as PetFormEntry;
}

/** 化蝶家族：4 个 variant 形态、无 default（立绘映射表另有 `化蝶|default|` 兜底条目） */
const HUADIE = {
  id: 34,
  name: '化蝶',
  forms: [
    form({ formId: 74, formType: 'variant', formName: '奇丽花的样子', petName: '化蝶' }),
    form({ formId: 76, formType: 'variant', formName: '幽冥眼的样子', petName: '化蝶' }),
    form({ formId: 78, formType: 'variant', formName: '平常的样子', petName: '化蝶' }),
    form({ formId: 79, formType: 'variant', formName: '喵喵的样子', petName: '化蝶' }),
  ],
  mainForm: form({ formId: 78, formType: 'variant', formName: '平常的样子', petName: '化蝶' }),
} as unknown as PetFamily;

function slot(pet: Partial<TeamSlot['pet']> & { familyId: number; name: string }): TeamSlot {
  return {
    slotId: 'slot_1',
    pet: { skills: [], iconUrl: null, nature: null, ...pet },
  } as TeamSlot;
}

test('petSpriteUrlChain：default 形态 → 缩略图本地 → 缩略图CDN → 原图本地 → 原图CDN', () => {
  const urls = petSpriteUrlChain('翼龙', form({ formId: 1, petName: '翼龙' }), true);
  assert.deepEqual(urls, [
    '/assets/sprites/pets/thumb/JL_yilong.webp',
    `${SPRITE_CDN_BASE_URL}thumb/JL_yilong.webp`,
    '/assets/sprites/pets/JL_yilong.webp',
    `${SPRITE_CDN_BASE_URL}JL_yilong.webp`,
  ]);
});

test('petSpriteUrlChain：preferThumb=false 时不发缩略图候选', () => {
  const urls = petSpriteUrlChain('翼龙', form({ formId: 1, petName: '翼龙' }), false);
  assert.deepEqual(urls, [
    '/assets/sprites/pets/JL_yilong.webp',
    `${SPRITE_CDN_BASE_URL}JL_yilong.webp`,
  ]);
  assert.ok(urls.every((u) => !u.includes('/thumb/')), urls.join('\n'));
});

test('petSpriteUrlChain：精确形态优先，家族 default 作为第二候选', () => {
  const urls = petSpriteUrlChain(
    '化蝶',
    form({ formId: 76, formType: 'variant', formName: '幽冥眼的样子', petName: '化蝶' }),
    true,
  );
  assert.ok(urls[0].endsWith('/thumb/JL_huadie_youmingyandeyangzi.webp'), urls[0]);
  // 无 化蝶|variant| 精确图时的兜底同样在链里（default 条目）
  assert.ok(urls.some((u) => u.includes('JL_huadie_pingchangdeyangzi')), urls.join('\n'));
});

test('petSpriteUrlChain：无映射家族返回空链（调用方落占位，不崩）', () => {
  assert.deepEqual(petSpriteUrlChain('并不存在的精灵', form({ formId: 1, petName: '并不存在的精灵' }), true), []);
});

test('petSpriteUrlChain：族系改名后回退到形态物种名 default 立绘（11-22 导入回归）', () => {
  // 11-22 pak 1.112 补形态把「白金独角兽→伊里斯」「伊兰亚龙→伊兰龙」「圣剑-Ⅹ→圣剑骑士」
  // 改成首领名，立绘映射表只剩物种名键（`白金独角兽|default|` 等）⇒ 不做末级兜底时整链为空，
  // 图鉴列表/详情落首字占位（2026-11-23 用户反馈）。
  const cases: Array<[string, string, string]> = [
    ['伊里斯', '白金独角兽', 'JL_baijindujiaoshou'],
    ['伊兰龙', '伊兰亚龙', 'JL_yilanyalong'],
    ['圣剑骑士', '圣剑-Ⅹ', 'JL_shengjian-x'],
  ];
  for (const [familyName, petName, asset] of cases) {
    const urls = petSpriteUrlChain(familyName, form({ formId: 1, petName }), true);
    assert.ok(urls.length > 0, `${familyName} 立绘链为空`);
    assert.ok(urls[0].endsWith(`/thumb/${asset}.webp`), `${familyName} → ${urls[0]}`);
  }
});

test('slotSpriteUrlCandidates：小头像排在整条立绘链之后，且形态级优先于名字级', () => {
  const urls = slotSpriteUrlCandidates([HUADIE], slot({ familyId: 34, name: '化蝶', formId: 76 }));
  assert.ok(urls.length >= 5, urls.join('\n'));
  assert.ok(urls[0].endsWith('/thumb/JL_huadie_youmingyandeyangzi.webp'), urls[0]);

  const firstHead = urls.findIndex((u) => u.includes('/images/icons/pets/'));
  assert.ok(firstHead >= 4, `头像必须排在全部立绘候选之后，实际下标=${firstHead}\n${urls.join('\n')}`);
  // ADR-321 D1：形态级头像改为「按 conf 的真值图标」（幽冥眼的样子 conf=3470），
  // 不再依赖资产名里的 `_f{种子formId}`（跨版本不稳定，曾把同族形态绑错图）。
  assert.ok(urls[firstHead].includes('headicon_256_conf_3470'), urls[firstHead]);
  assert.ok(urls[firstHead + 1].includes('headicon_256_huadie_'), urls[firstHead + 1]);
});

test('slotSpriteUrlCandidates：家族解析不到时不误取旁人立绘，只剩名字级头像', () => {
  const urls = slotSpriteUrlCandidates([], slot({ familyId: 999999, name: '化蝶', formId: 76 }));
  assert.equal(urls.length, 1);
  assert.ok(urls[0].includes('/images/icons/pets/head_big/'), urls[0]);
});
