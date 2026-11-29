/**
 * 视觉名闭集闸冒烟（2026-10-28 · v1.0.25 报错 `敌=三` 回归锁）。
 *
 * 报错事实：无会话密钥的局，sessionTrace 五段齐全但 protocol 全空、伤害 0 条；浮窗却显示
 * `敌=三` / `我=画面`（名字框里的任意 UI 文本被当精灵名），且该帧被判成 battle 覆盖了面板。
 *
 * 本冒烟锁三条链路：
 * ① `resolveVisionName` 紧闭集语义（完全一致 / 同长编辑距离 1 / 其余拒收）；
 * ② `fieldToBattleStateJson` 显示名必须过闭集——闭集外一律不上卡（`my_name`/`enemy_name` 缺席）；
 * ③ `isBattlePetNameSignal` 场景判据——「画面 + 三」不再算对战名字信号，真名对仍放行。
 *
 * 运行：node build_smoke_vision_name_gate.mjs && node smoke_vision_name_gate.out.mjs
 */
import * as assert from 'node:assert';
import {
  isBattlePetNameSignal,
  isKnownVisionName,
  registerVisionNamePool,
  resetVisionNamePool,
  resolveVisionName,
} from './src/lib/visionNameGate';
import { fieldToBattleStateJson, type BattleFieldRecognitionResult } from './src/lib/battleFieldRecognition';

// ── ① 闭集解析语义 ──
registerVisionNamePool(['陨星虫', '凡鹰', '圣羽翼王']);
assert.deepStrictEqual(
  resolveVisionName('陨星虫', ['陨星虫', '凡鹰']),
  { name: '陨星虫', corrected: false },
  '完全一致 → 采信',
);
assert.deepStrictEqual(
  resolveVisionName('凡鹰', ['凡鹰']),
  { name: '凡鹰', corrected: false },
  '短名完全一致也采信（只有纠错受长度限制）',
);
assert.strictEqual(resolveVisionName('凡音', ['凡鹰']), null, '2 字名不做编辑距离纠错（短名不纠）');
assert.deepStrictEqual(
  resolveVisionName('陨星半', ['陨星虫']),
  { name: '陨星虫', corrected: true },
  '3 字同长编辑距离 1 → 纠错采信',
);
assert.deepStrictEqual(
  resolveVisionName('圣羽翼王', ['圣羽翼主']),
  { name: '圣羽翼主', corrected: true },
  '同长编辑距离 1、长度 ≥3 → 纠错采信',
);
assert.strictEqual(resolveVisionName('圣羽幻王', ['圣羽翼主']), null, '编辑距离 2 → 拒收');
assert.strictEqual(resolveVisionName('画面', ['陨星虫', '凡鹰']), null, '闭集外的 UI 文本「画面」→ 拒收');
assert.strictEqual(resolveVisionName('三', ['陨星虫', '凡鹰']), null, '单字残片「三」→ 拒收（长度 1）');
assert.strictEqual(resolveVisionName('陨星虫', []), null, '候选为空 → 拒收（不猜，L1-019）');
assert.strictEqual(resolveVisionName('   ', ['陨星虫']), null, '空白 → 拒收');

assert.strictEqual(isKnownVisionName('凡鹰'), true, '池内名字 → known');
assert.strictEqual(isKnownVisionName('画面'), false, '池外文本 → 非 known');

// ── ② 显示名上卡必须过闭集（v1.0.25 报错现场复现）──
function field(over: Partial<BattleFieldRecognitionResult> = {}): BattleFieldRecognitionResult {
  return {
    myActiveIdx: null,
    enemyActiveIdx: null,
    myPetName: '画面',
    enemyPetName: '三',
    myHp: 0,
    myHpMax: 0,
    enemyHpPercent: 0,
    myEnergy: null,
    enemyEnergy: null,
    mySkillNames: [],
    mySkillDamages: {},
    bannerEvents: [],
    isBannerFrame: false,
    digitValues: {},
    sourceHash: null,
    scene: 'battle',
    ...over,
  };
}

const dirty = JSON.parse(fieldToBattleStateJson(field())) as Record<string, unknown>;
assert.strictEqual('my_name' in dirty, false, '闭集外 OCR「画面」不得作为 my_name 上卡');
assert.strictEqual('enemy_name' in dirty, false, '闭集外 OCR「三」不得作为 enemy_name 上卡');

const clean = JSON.parse(
  fieldToBattleStateJson(field({ myPetName: '陨星虫', enemyPetName: '凡鹰' })),
) as Record<string, unknown>;
assert.strictEqual(clean.my_name, '陨星虫', '闭集内我方名正常上卡');
assert.strictEqual(clean.enemy_name, '凡鹰', '闭集内敌方名正常上卡');

// 名单优先：索引命中时直接取名单规范名，无需 OCR
const fromRoster = JSON.parse(
  fieldToBattleStateJson(field({ myActiveIdx: 1, myPetName: '画面' }), ['陨星虫', '圣羽翼王']),
) as Record<string, unknown>;
assert.strictEqual(fromRoster.my_name, '圣羽翼王', 'myActiveIdx 命中名单 → 用名单名（覆盖脏 OCR）');

// 敌方名单兜底同样生效（名单闭集内的单字误读被纠正后上卡）
const enemyRoster = JSON.parse(
  fieldToBattleStateJson(field({ enemyPetName: '陨星半' }), undefined, undefined, [null, '陨星虫']),
) as Record<string, unknown>;
assert.strictEqual(enemyRoster.enemy_name, '陨星虫', '敌方 OCR 残串经名单闭集纠正后上卡');

// ── ③ 场景判据：非对战界面的 UI 文本不再算名字信号 ──
assert.strictEqual(isBattlePetNameSignal(['画面', '三']), false, '「画面 + 三」不再是 combat 名字信号');
assert.strictEqual(isBattlePetNameSignal(['陨星虫', '三']), true, '单侧真名足够（另一侧误读不否决整帧）');
assert.strictEqual(isBattlePetNameSignal(['陨星虫', '凡鹰']), true, '真名对放行');
assert.strictEqual(isBattlePetNameSignal(['陨星虫', '某新精灵']), true, '至少一侧闭集命中即放行（双误读交给技能栏判据）');
assert.strictEqual(isBattlePetNameSignal(['画面', '界面']), false, '两侧都闭集外 → 否决');
assert.strictEqual(
  isBattlePetNameSignal(['60级 陨星虫', '凡鹰']),
  true,
  '名字框混读等级数字不影响判定（包含口径）',
);

// 闭集未就绪（图鉴未加载）→ 只走结构判据，行为不劣于旧版
resetVisionNamePool();
assert.strictEqual(isBattlePetNameSignal(['陨星虫', '凡鹰']), true, '池空时结构判据放行真名字');
assert.strictEqual(isBattlePetNameSignal(['画面', '三']), false, '池空时单字仍被结构判据挡掉');
const noPool = JSON.parse(fieldToBattleStateJson(field({ myPetName: '陨星虫', enemyPetName: '凡鹰' }))) as Record<string, unknown>;
assert.strictEqual('my_name' in noPool, false, '池空 + 无名单 ⇒ 显示名不上卡（不猜）');

console.log('smoke_vision_name_gate: all assertions passed');
