import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SKILL_RESTORE_RETRY_MS,
  shouldAttemptSkillWriteback,
} from '../src/lib/skillFaceRetry.ts';

test('签名变化 ⇒ 立即写（新面必须落地）', () => {
  assert.equal(shouldAttemptSkillWriteback('A', '', 0, 0), true, '本局首个面');
  assert.equal(shouldAttemptSkillWriteback('B', 'A', 1_000, 1_001), true, '换面不等间隔');
});

test('同签名未到间隔 ⇒ 不写（防逐拍刷屏）', () => {
  assert.equal(
    shouldAttemptSkillWriteback('A', 'A', 1_000, 1_000 + SKILL_RESTORE_RETRY_MS - 1),
    false,
  );
});

test('同签名到间隔 ⇒ 重写一次（写入失败/被回灌的恢复通道）', () => {
  assert.equal(
    shouldAttemptSkillWriteback('A', 'A', 1_000, 1_000 + SKILL_RESTORE_RETRY_MS),
    true,
  );
  assert.equal(
    shouldAttemptSkillWriteback('A', 'A', 1_000, 1_000 + 3 * SKILL_RESTORE_RETRY_MS),
    true,
    '持续未落地 ⇒ 每 interval 重试一次',
  );
});

test('时钟回拨 ⇒ 按未到间隔处理（不因时钟跳变刷写）', () => {
  assert.equal(shouldAttemptSkillWriteback('A', 'A', 10_000, 5_000), false);
});

test('可注入自定义间隔（测试/策略覆盖）', () => {
  assert.equal(shouldAttemptSkillWriteback('A', 'A', 0, 60_000, 60_000), true);
  assert.equal(shouldAttemptSkillWriteback('A', 'A', 0, 59_999, 60_000), false);
});
