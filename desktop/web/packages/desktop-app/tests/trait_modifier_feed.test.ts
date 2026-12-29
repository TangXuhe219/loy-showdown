/**
 * RM-TRUTH-003 关联审计项（2026-12-30）：薄预估特性威力乘区接入 + 计算器增减输入上限守卫。
 *
 * 定因背景：推断页薄预估（battle_quick_damage）此前不计任何特性增益（假设行「未计特性与天气」）。
 * 薄预估契约预留 `final_modifier` 槽（伤害与威力线性同乘）：镜像侧按攻方形态查
 * `queryTraitPower`（`@web/wasm/damageCore`，引擎单点），仅 `determinate === true` 时喂
 * `final_modifier: 1 + powerPercent`（powerPercent 为小数比例，1.0=+100%），并在假设行显式
 * 「已计特性威力 +N%（特性名）」；不可确定保持「未计特性与天气」原行（不猜，L1-019）。
 * 随批：计算器状态编辑区攻防增减 4 处 max 100 → 400（对齐实战 +40 层实测）。
 *
 * plain node --test 不能直接 import assistantBattleMirror（相对导入无扩展名 / wasm）
 * ——沿用 stage_lookup_identity.test.ts 的「源文本守卫」先例。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const mirror = readFileSync(
  new URL('../src/lib/assistantBattleMirror.ts', import.meta.url),
  'utf8',
);
const calculator = readFileSync(
  new URL('../../web-app/src/pages/DamageCalculatorPage.tsx', import.meta.url),
  'utf8',
);

test('守卫①：三处 payload 均接入 final_modifier（携带面/使用率面/常见配装面）', () => {
  const feeds = mirror.match(/final_modifier:/g)?.length ?? 0;
  assert.equal(feeds, 3, `final_modifier 接入数 = ${feeds}（应 3 处 payload）`);
  assert.match(
    mirror,
    /final_modifier: 1 \+ traitFeed\.powerPercent/,
    'final_modifier 公式应为 1 + powerPercent（小数比例，1.0=+100%）',
  );
});

test('守卫②：determinate 门 + 假设行显式「已计特性威力」/未喂保留原行', () => {
  assert.match(
    mirror,
    /if \(!res \|\| res\.determinate !== true\) return null;/,
    '缺 determinate === true 门（L1-019 不猜）',
  );
  assert.match(
    mirror,
    /from '@web\/wasm\/damageCore'/,
    'queryTraitPower 应来自 @web/wasm/damageCore',
  );
  assert.match(
    mirror,
    /已计特性威力 \+/,
    '假设行缺「已计特性威力」显式文案',
  );
  const fallbackLines = mirror.match(/'未计特性与天气'/g)?.length ?? 0;
  assert.equal(fallbackLines, 3, `「未计特性与天气」原行保留数 = ${fallbackLines}（应 3 处分支）`);
});

test('守卫③：计算器状态编辑区攻防增减 4 处上限放宽到 400', () => {
  const max400 = calculator.match(/max=\{400\}/g)?.length ?? 0;
  assert.equal(max400, 4, `max={400} 数量 = ${max400}（应 4 处：物攻/魔攻/物防/魔防）`);
  for (const key of [
    'physicalAttackChangePercent',
    'magicalAttackChangePercent',
    'physicalDefenseChangePercent',
    'magicalDefenseChangePercent',
  ]) {
    assert.match(
      calculator,
      new RegExp(`value=\\{status\\.${key}\\} min=\\{-100\\} max=\\{400\\}`),
      `${key} 输入上限未放宽到 400（min 应保持 -100）`,
    );
  }
});
