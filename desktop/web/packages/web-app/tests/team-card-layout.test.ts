/**
 * 配队卡片网格分列纯函数测试（ADR-380）。
 * ✅ 符合 L2-004（不依赖 DOM / 平台）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TEAM_CARD_COMPACT_MIN,
  teamCardColumns,
  teamCardPadding,
  teamCardTierOf,
} from '../src/core/teamCardLayout';

test('分档：<300 极窄 / 300-839 中 / ≥840 宽', () => {
  assert.equal(teamCardTierOf(299), 'compact');
  assert.equal(teamCardTierOf(TEAM_CARD_COMPACT_MIN - 1), 'compact');
  assert.equal(teamCardTierOf(TEAM_CARD_COMPACT_MIN), 'medium');
  assert.equal(teamCardTierOf(839), 'medium');
  assert.equal(teamCardTierOf(840), 'expanded');
});

test('列数：极窄 1 / 中 2 / 宽 3；未测量保守 2', () => {
  assert.equal(teamCardColumns(299), 1);
  assert.equal(teamCardColumns(320), 2);
  assert.equal(teamCardColumns(390), 2);
  assert.equal(teamCardColumns(600), 2);
  assert.equal(teamCardColumns(839), 2);
  assert.equal(teamCardColumns(840), 3);
  assert.equal(teamCardColumns(1120), 3);
  assert.equal(teamCardColumns(0), 2);
  assert.equal(teamCardColumns(Number.NaN), 2);
});

test('内边距：宽屏取 12，其余取 8', () => {
  assert.equal(teamCardPadding(840, 12, 8), 12);
  assert.equal(teamCardPadding(839, 12, 8), 8);
  assert.equal(teamCardPadding(Number.NaN, 12, 8), 8);
});
