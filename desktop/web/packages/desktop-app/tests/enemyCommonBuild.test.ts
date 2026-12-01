/**
 * 敌方常见配装状态与键空间换算单测（ADR-441 / F2）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  commonBuildForEngineIdx,
  engineIdxToPanelSlot,
  resetEnemyCommonBuild,
  setEnemyCommonBySlot,
  type EnemyCommonBuildSlot,
} from '../src/lib/enemyCommonBuild.ts';

const mk = (natureName: string | null, skills: string[]): EnemyCommonBuildSlot => ({
  name: '测试宠',
  natureName,
  ivValues: null,
  stats: null,
  skills: skills.map((name) => ({ name, power: 80, type: 'fire', category: 'physical' })),
  source: 'l1_team',
  sampleCount: 10,
});

test('engineIdxToPanelSlot：旋转槽表反查；无表/未命中按恒等', () => {
  // 本局 敌[3,4,1,5,2,0]：名单槽 0 → 引擎 3
  const map = [3, 4, 1, 5, 2, 0];
  assert.equal(engineIdxToPanelSlot(map, 3), 0);
  assert.equal(engineIdxToPanelSlot(map, 1), 2);
  assert.equal(engineIdxToPanelSlot(map, 0), 5);
  assert.equal(engineIdxToPanelSlot(null, 4), 4, '无槽表 = 恒等');
  assert.equal(engineIdxToPanelSlot([0, 1, 2], 9), 9, '未命中 = 恒等（不猜别的槽）');
});

test('commonBuildForEngineIdx：仅敌方按槽取配置；我方/缺槽 ⇒ undefined', () => {
  resetEnemyCommonBuild();
  setEnemyCommonBySlot(new Map([
    [0, mk('胆小 速度+ 物攻-', ['火焰喷发', '热砂'])],
    [2, mk(null, ['虫群'])],
  ]));
  const map = [3, 4, 1, 5, 2, 0];
  assert.equal(commonBuildForEngineIdx('enemy', 3, map)?.natureName, '胆小 速度+ 物攻-');
  assert.deepEqual(commonBuildForEngineIdx('enemy', 1, map)?.skills.map((s) => s.name), ['虫群']);
  assert.equal(commonBuildForEngineIdx('enemy', 9, map), undefined, '无配置槽不出估算');
  assert.equal(commonBuildForEngineIdx('my', 3, map), undefined, '我方不吃敌方配装');
});

test('resetEnemyCommonBuild 清空（新局不跨局沿用）', () => {
  setEnemyCommonBySlot(new Map([[0, mk(null, ['x'])]]));
  resetEnemyCommonBuild();
  assert.equal(commonBuildForEngineIdx('enemy', 0, null), undefined);
});
