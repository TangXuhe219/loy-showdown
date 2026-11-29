/**
 * 更新公告解析（releaseNotes.ts）单测。
 *
 * 判据：标题层级/子弹识别、行内标记剥离、连续空行折叠、CRLF、空输入。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseReleaseNotes, stripInlineMarkdown } from '../src/lib/releaseNotes.ts';

test('标题与子弹按层级解析', () => {
  const blocks = parseReleaseNotes('# 1.0.30 更新\n\n## 新增\n- 一键上传日志\n- 另一个');
  assert.deepEqual(blocks, [
    { kind: 'heading', level: 1, text: '1.0.30 更新' },
    { kind: 'spacer' },
    { kind: 'heading', level: 2, text: '新增' },
    { kind: 'bullet', text: '一键上传日志' },
    { kind: 'bullet', text: '另一个' },
  ]);
});

test('行内粗体/代码/链接去标记留文字', () => {
  const blocks = parseReleaseNotes('- **重要**：`token` 打码，见 [说明](https://x)');
  assert.deepEqual(blocks, [{ kind: 'bullet', text: '重要：token 打码，见 说明' }]);
});

test('连续空行折叠且结尾空行丢弃', () => {
  const blocks = parseReleaseNotes('第一段\n\n\n\n第二段\n\n');
  assert.deepEqual(blocks, [
    { kind: 'text', text: '第一段' },
    { kind: 'spacer' },
    { kind: 'text', text: '第二段' },
  ]);
});

test('CRLF 与空输入', () => {
  assert.deepEqual(parseReleaseNotes('a\r\nb'), [
    { kind: 'text', text: 'a' },
    { kind: 'text', text: 'b' },
  ]);
  assert.deepEqual(parseReleaseNotes(''), []);
  assert.deepEqual(parseReleaseNotes(null), []);
  assert.deepEqual(parseReleaseNotes('   \n\n  '), []);
});

test('stripInlineMarkdown 幂等（已去标记的文本不再变化）', () => {
  const once = stripInlineMarkdown('**a** `b` [c](d)');
  assert.equal(once, 'a b c');
  assert.equal(stripInlineMarkdown(once), once);
});
