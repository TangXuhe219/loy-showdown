/**
 * 悬浮助手「局末补充反馈」纯函数单测（2026-12-24 反馈引导批）。
 *
 * 被测模块零依赖（overlayFeedbackNote.ts），无需 Tauri 桩；
 * 语义单点 = 服务端 `normalize_feedback_tags`（models/feedback.rs，该侧另有 Rust 单测），
 * 本文件钉住 TS 侧与服务端同语义（契约 docs/contracts/assistant_feedback_tags_v1.md）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  FEEDBACK_NOTE_MAX_CHARS,
  FEEDBACK_PRESET_TAGS,
  FEEDBACK_TAG_MAX_CHARS,
  FEEDBACK_TAG_MAX_COUNT,
  buildFeedbackNoteContent,
  normalizeFeedbackTags,
} from '../src/lib/overlayFeedbackNote.ts';

test('preset vocabulary is the contract word list', () => {
  assert.deepEqual([...FEEDBACK_PRESET_TAGS], ['识别错了', '推荐不对', '数据不对', '其他']);
});

test('normalizeFeedbackTags trims, drops empties and dedupes case-insensitively', () => {
  assert.deepEqual(
    normalizeFeedbackTags(['  识别错了  ', '   ', '识别错了', '推荐不对']),
    ['识别错了', '推荐不对'],
  );
  assert.deepEqual(normalizeFeedbackTags(['Bug', 'bug']), ['Bug'], 'ASCII 大小写同形，保留首见');
  assert.deepEqual(normalizeFeedbackTags([]), []);
  assert.deepEqual(normalizeFeedbackTags(undefined), []);
  assert.deepEqual(normalizeFeedbackTags('不是数组'), []);
  assert.deepEqual(normalizeFeedbackTags([42, null, '  识别错了 ']), ['识别错了'], '非 string 丢弃');
});

test('normalizeFeedbackTags caps per-tag length and total count', () => {
  const long = '长'.repeat(FEEDBACK_TAG_MAX_CHARS + 5);
  const out = normalizeFeedbackTags([long]);
  assert.equal(out[0].length, FEEDBACK_TAG_MAX_CHARS);
  const many = Array.from({ length: FEEDBACK_TAG_MAX_COUNT + 4 }, (_, i) => `标签${i}`);
  assert.equal(normalizeFeedbackTags(many).length, FEEDBACK_TAG_MAX_COUNT);
});

test('buildFeedbackNoteContent: tag line + blank line + note', () => {
  assert.equal(
    buildFeedbackNoteContent(['识别错了', '数据不对'], '敌方技能显示不对'),
    '标签: 识别错了 / 数据不对\n\n敌方技能显示不对',
  );
  assert.equal(buildFeedbackNoteContent([], '只有描述'), '只有描述');
  assert.equal(buildFeedbackNoteContent(['识别错了'], ''), '标签: 识别错了');
  assert.equal(buildFeedbackNoteContent([], ''), '');
});

test('note cap constant is the client-side 1000-char ceiling', () => {
  assert.equal(FEEDBACK_NOTE_MAX_CHARS, 1000);
});
