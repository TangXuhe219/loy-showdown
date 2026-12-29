/**
 * RM-UI-030（2026-12-30）：浮窗推断页/速度线头像按协议形态精确解析守卫。
 *
 * 用户实测：我方乌拉塔（极昼，协议形态名全程正确）在浮窗显示为冰乌拉塔（极夜）。
 * 根因 = 浮窗头像按名字串解析（petAvatarUrlByDisplayName），名字→头像索引的 tie-break
 * 是形态名字典序（「极夜」排在「极昼」前）⇒ 多形态家族名字解析恒选错形态。
 * 修复 = 速度点/推断页 DTO 透传协议形态名；头像查表先走
 * petHeadUrlByPetNameForm（物种名 + 形态名精确），缺席回落名字链。
 *
 * 纯 node --test 不能直接 import assistantBattleMirror / OverlayRoot（相对导入无扩展名）
 * ⇒ 沿用 stage_lookup_identity.test.ts 的源文本守卫先例。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const mirror = readFileSync(new URL('../src/lib/assistantBattleMirror.ts', import.meta.url), 'utf8');
const root = readFileSync(new URL('../src/overlay/OverlayRoot.tsx', import.meta.url), 'utf8');
const inference = readFileSync(new URL('../src/overlay/InferencePage.tsx', import.meta.url), 'utf8');
const speedPage = readFileSync(new URL('../src/overlay/SpeedPage.tsx', import.meta.url), 'utf8');
const pageModel = readFileSync(new URL('../src/overlay/pageModel.ts', import.meta.url), 'utf8');
const fishbone = readFileSync(new URL('../src/overlay/speedFishbone.ts', import.meta.url), 'utf8');

test('守卫①：OverlaySpeedPoint 带协议形态名字段', () => {
  assert.match(
    mirror,
    /export interface OverlaySpeedPoint \{[\s\S]*?\n  form\?: string;/,
    'OverlaySpeedPoint 缺 form?: string',
  );
});

test('守卫②：速度点构建透传协议形态名（含补位/协议-only 路径）', () => {
  assert.match(mirror, /function protocolFormForPetName\(side: 'my' \| 'enemy', petName: string\): string \{/);
  assert.match(mirror, /const form = protocolFormForPetName\(isEnemy \? 'enemy' : 'my', nm\);/);
  const spreads = mirror.match(/\.\.\.\(form \? \{ form \} : \{\}\)/g)?.length ?? 0;
  assert.ok(spreads >= 6, `速度点 form 透传点数 = ${spreads}（应 ≥6）`);
});

test('守卫③：推断页 toPet 透传协议形态名到 formName', () => {
  assert.match(
    root,
    /\.\.\.\(r\.form \? \{ formName: r\.form \} : \{\}\),/,
    'toPet 未把 r.form 透传为 InferencePet.formName',
  );
});

test('守卫④：推断页头像精确形态优先', () => {
  assert.match(
    inference,
    /const baseName = species \|\| name;\s*\n\s*if \(formName && baseName\) \{\s*\n\s*const u = petHeadUrlByPetNameForm\(baseName, formName\);/,
    'avatarUrlForPet 未先走 petHeadUrlByPetNameForm(baseName, formName)',
  );
  assert.match(inference, /petHeadUrlByPetNameForm/);
});

test('守卫⑤：速度线页 PetThumb 精确形态优先并接收行 form', () => {
  assert.match(
    speedPage,
    /function PetThumb\(\{ name, form, side, onField, selected \}: \{ name: string; form\?: string;/,
    'PetThumb 缺 form?: string 参数',
  );
  assert.match(speedPage, /petHeadUrlByPetNameForm\(name, form\)/, 'PetThumb 未走精确形态查表');
  const callSites = speedPage.match(/form=\{r\.form\}/g)?.length ?? 0;
  assert.equal(callSites, 2, `PetThumb form 传入点数 = ${callSites}（应 2）`);
});

test('守卫⑥：速度线行分侧携带形态并随鱼骨行透传', () => {
  assert.match(pageModel, /interface SpeedRow \{[\s\S]*?myForm\?: string;[\s\S]*?enemyForm\?: string;/);
  assert.match(fishbone, /\.\.\.\(r\.myForm \? \{ form: r\.myForm \} : \{\}\),/);
  assert.match(fishbone, /\.\.\.\(r\.enemyForm \? \{ form: r\.enemyForm \} : \{\}\),/);
  assert.match(root, /\.\.\.\(typeof r\.myForm === 'string' && r\.myForm \? \{ myForm: r\.myForm \} : \{\}\),/);
  assert.match(root, /\.\.\.\(typeof r\.enemyForm === 'string' && r\.enemyForm \? \{ enemyForm: r\.enemyForm \} : \{\}\),/);
});
