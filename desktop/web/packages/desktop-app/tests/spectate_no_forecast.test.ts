/**
 * 推算可见性口径（源码不变量）：**只有确认观战（`spectate`）才禁算；`unknown` 不再拦**。
 *
 * 历史：
 * - ADR-414 AD-3（2026-11-26 用户拍板 T-02b）：观战/判定中（spectate + unknown）都「不推算」，
 *   面板收口成「头行 + 回合动态」。当时 unknown 也拦是为了「判定落定前不误推」。
 * - **2026-11-28 用户纠正（原文）**：「协议真值的唯一性是只在某些地方，不应该成为整个系统的
 *   绊脚石」——`unknown` 只说明证据未到，不等于不能算；旧口径把 PVE/无回合流（机幕方舟）的
 *   整个推断/速度线/诊断解释全藏掉，属过度收紧。新口径：
 *   - **spectate**（正证确认在观战）：仍整块禁算（观战视角是指派视角，「敌技→我方」无意义）；
 *   - **unknown**：正常三页 + 估算（本来就标「推断」/「估算」+假设，不冒充真值）。
 *
 * 为什么用源码不变量：浮窗渲染层没有 React 测试基座（本包 node:test 只跑纯逻辑/叶子模块），
 * 所以把「闸存在且口径正确」锁成源码级断言——口径漂回 `=== 'participate'` 会立刻红。
 * 行为口径由 `tests/viewModeStateMachine.test.ts` 锁（unknown / spectate / participate 三态）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => fs.readFileSync(path.resolve(dir, rel), 'utf8');
const mirror = read('../src/lib/assistantBattleMirror.ts');
const overlay = read('../src/overlay/OverlayRoot.tsx');

test('产出侧闸①：previews 走 derivationsAllowed 分流，且只拦 spectate', () => {
  assert.match(
    mirror,
    /derivationsAllowed\(\)\s*\?\s*previewsFor\(snap(?:,\s*cause)?\)\s*:\s*emptyPreviews\(\)/,
    'DTO 装配必须按 derivationsAllowed() 分流，不得无条件调用 previewsFor',
  );
  assert.match(
    mirror,
    /function derivationsAllowed\(\): boolean \{\s*return getViewMode\(\) !== 'spectate';/,
    '推算闸口径 = 只拦 spectate；unknown 允许估算（2026-11-28 用户纠正）',
  );
  assert.doesNotMatch(
    mirror,
    /function derivationsAllowed\(\): boolean \{\s*return getViewMode\(\) === 'participate';/,
    '不得退回「unknown 也拦」的旧口径（ADR-414 AD-3 ③ 已被 2026-11-28 纠正取代）',
  );
});

test('产出侧闸②：受击威胁 / KO 预判表在确认观战时直接缺席', () => {
  assert.match(
    mirror,
    /threatTable: \(\(\) => \{[\s\S]{0,500}if \(!derivationsAllowed\(\)\) return undefined;/,
    'threatTable 必须显式把关（上游预览已清空后的双保险）',
  );
});

test('渲染侧：页签与内容收缩只认 spectate（unknown 不收缩）', () => {
  assert.match(
    overlay,
    /const spectateMode = s\.viewMode === 'spectate';/,
    'BattleCard 的收缩开关必须只认 spectate（unknown 展开三页）',
  );
  assert.match(
    overlay,
    /const estimatesMode = \(s\.viewMode \?\? 'participate'\) !== 'spectate';/,
    'BattleCard 的解释性文本/推算开关 = 只拦 spectate',
  );
  assert.match(
    overlay,
    /const estimatesMode = \(props\.state\.viewMode \?\? 'participate'\) !== 'spectate';/,
    'SupervisionPanel 同款口径（只拦 spectate）',
  );
  assert.doesNotMatch(
    overlay,
    /const spectateLike = s\.viewMode === 'spectate' \|\| s\.viewMode === 'unknown';/,
    '不得退回「unknown 也当观战收口」的旧写法',
  );
});

test('渲染侧闸①：受击预估表只在非观战渲染（不得退回无模式判断的旧写法）', () => {
  assert.match(
    overlay,
    /showRounds && estimatesMode && \(props\.supervision\?\.threatTable\?\.length \?\? 0\) > 0/,
    '受击预估渲染闸必须带 estimatesMode 条件',
  );
  assert.doesNotMatch(
    overlay,
    /showRounds && \(props\.supervision\?\.threatTable\?\.length \?\? 0\) > 0/,
    '受击预估渲染闸不得退回无模式判断的旧写法（R-02 的活路径）',
  );
});

test('渲染侧闸②：数据缺口横幅已整体迁入诊断页（主视图与观战态均不渲染）', () => {
  // ADR-436 D4（2026-12-01 用户拍板）：顶栏数据缺口长句已从主视图彻底移除、收口至 DiagnosisPage，
  // 且 DiagnosisPage 入口本身带 `!spectateMode` 门控 ⇒ 比旧「仅观战态隐藏」约束更强。
  assert.doesNotMatch(
    overlay,
    /data-testid="overlay_panel_gaps"/,
    '主视图不得再渲染 overlay_panel_gaps 数据缺口横幅（须收口在 DiagnosisPage）',
  );
  assert.match(
    overlay,
    /diagOpen && !spectateMode/,
    'DiagnosisPage 入口必须带 !spectateMode 门控',
  );
});

test('渲染侧闸③：采集健康三支（通道死/降级/对账行）在确认观战时整块不渲染', () => {
  assert.match(
    overlay,
    /\{showRounds && estimatesMode \? \(/,
    '采集健康块必须整体带 estimatesMode 条件',
  );
  assert.doesNotMatch(
    overlay,
    /\{showRounds \? \(/,
    '不得存在无模式判断的采集健康块分支',
  );
});

test('渲染侧闸④：空回合与单回合「未采集到」解释文案在确认观战时隐藏', () => {
  assert.match(
    overlay,
    /\{estimatesMode && rounds\.length === 0 &&/,
    '「尚无已收束回合」必须带 estimatesMode 条件',
  );
  assert.match(
    overlay,
    /estimatesMode &&\s*\n\s*!\(r as \{ open\?: boolean \}\)\.open &&/,
    '「（本回合动作未采集到…）」标注必须带 estimatesMode 条件',
  );
  assert.match(
    overlay,
    /\{estimatesMode && protocolTurnStreamMissing && \(/,
    '「本局未收到协议回合流…可能原因…」必须带 estimatesMode 条件',
  );
});
