/**
 * 公告弹窗纯函数单测（ADR-079 → ADR-424「所有新公告都弹」）
 *
 * 覆盖面：
 * - contentHash：与 Java String.hashCode 逐位一致（Android 端 fingerprintOf 直接调
 *   String.hashCode，两端哈希必须同值，否则「编辑正文重弹」语义跨端分叉）；
 *   金标值由独立实现（Python 按 Java 规范 31*h+code 32 位回绕）离线算出，非同源复算。
 * - displayEntriesOf：条目化出全部条目正文、旧形态回退整段 content（对齐公告列表页口径）。
 * - fingerprintOf：id + 哈希拼接形态（已读记录的存储键值）。
 * - pickLatestUnseen：已读过滤 + 取最新未读（弹窗队列核心）。
 * - migrateSeenFingerprints：存量迁移种子（除最新一条 + 旧单槽指纹入集）。
 * - withSeen：追加去重 + 容量淘汰。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SEEN_CAP,
  contentHash,
  displayEntriesOf,
  fingerprintOf,
  migrateSeenFingerprints,
  pickLatest,
  pickLatestUnseen,
  withSeen,
} from '../src/components/devProgress';
import type { AnnouncementItem } from '../src/api/announcements';

function ann(over: Partial<AnnouncementItem> & { id: string }): AnnouncementItem {
  return {
    title: 't',
    content: 'c',
    category: 'system',
    is_important: false,
    created_at: '2026-10-01T00:00:00Z',
    tags: [],
    ...over,
  };
}

test('contentHash 与 Java String.hashCode 一致（独立金标，含中文/负值/回绕）', () => {
  // 金标：Python 按 Java 规范独立计算（31*h+code，int32 回绕），非本实现复算。
  assert.equal(contentHash('开发进度'), 746303164);
  assert.equal(
    contentHash('悬浮助手开发进度\nWindows 端联调中，Android 端排期。\n'),
    1515236637,
  );
  assert.equal(contentHash('悬浮助手开发进度\n内容更新后的第二版。\n'), -2026208);
  // 空串边界（Java hashCode("") === 0）
  assert.equal(contentHash(''), 0);
});

test('displayEntriesOf：条目化出全部条目正文，旧形态回退整段 content', () => {
  const itemized = ann({
    id: '1',
    content: '整段（条目化时不应出现）',
    items: [
      { content: '条目 A', tags: ['update'] },
      { content: '条目 B', tags: ['fix'] },
    ],
  });
  assert.deepEqual(displayEntriesOf(itemized), ['条目 A', '条目 B']);
  const legacy = ann({ id: '2', content: '旧形态整段正文' });
  assert.deepEqual(displayEntriesOf(legacy), ['旧形态整段正文']);
});

test('fingerprintOf：id + 内容哈希；内容变化 → 指纹变化（重弹依据）', () => {
  const a = ann({
    id: '42',
    title: '悬浮助手开发进度',
    content: 'Windows 端联调中，Android 端排期。',
    items: [{ content: '条目一', tags: [] }],
  });
  const fp = fingerprintOf(a);
  assert.equal(fp.startsWith('42:'), true);
  assert.equal(fp, `42:${contentHash('悬浮助手开发进度\nWindows 端联调中，Android 端排期。\n条目一')}`);
  // 编辑正文（管理端更新）→ 指纹变化 → 已关闭用户重弹
  const edited = { ...a, content: '内容更新后的第二版。' };
  assert.notEqual(fingerprintOf(edited), fp);
  // 未编辑 → 指纹稳定 → 保持已读
  assert.equal(fingerprintOf(a), fp);
});

test('pickLatest：取 created_at 最新；时间非法兜底 0（与 Android 同口径）', () => {
  const old = ann({ id: '1', title: '旧', created_at: '2026-09-01T00:00:00Z' });
  const newest = ann({ id: '2', title: '新', created_at: '2026-10-01T00:00:00Z' });
  // 服务端序 is_important DESC 会把旧的排前——弹窗必须按时间取新，不吃服务端序
  assert.equal(pickLatest([old, newest])?.id, '2');
  assert.equal(pickLatest([newest, old])?.id, '2');
  // created_at 非法 → 兜底 0，输给任何合法日期
  const bad = { ...newest, created_at: 'not-a-date' };
  assert.equal(pickLatest([bad, old])?.id, '1');
  // 双双非法（都兜底 0）→ 保持首项（服务端序兜底）
  const bad2 = { ...old, created_at: 'also-bad' };
  assert.equal(pickLatest([bad, bad2])?.id, '2');
  assert.equal(pickLatest([] as AnnouncementItem[]), undefined);
});

test('pickLatestUnseen：已读不弹，取最新未读；全已读 → undefined', () => {
  const a = ann({ id: '1', created_at: '2026-09-01T00:00:00Z' });
  const b = ann({ id: '2', created_at: '2026-10-01T00:00:00Z' });
  const c = ann({ id: '3', created_at: '2026-11-01T00:00:00Z' });
  // 无已读 → 最新
  assert.equal(pickLatestUnseen([a, b, c], new Set())?.id, '3');
  // 最新已读 → 依次消化到下一条未读
  assert.equal(pickLatestUnseen([a, b, c], new Set([fingerprintOf(c)]))?.id, '2');
  // 编辑过的公告指纹变化 → 视为未读重弹
  const cEdited = { ...c, content: '编辑后' };
  assert.equal(pickLatestUnseen([a, b, cEdited], new Set([fingerprintOf(c)]))?.id, '3');
  // 全部已读 → 不弹
  const all = new Set([fingerprintOf(a), fingerprintOf(b), fingerprintOf(c)]);
  assert.equal(pickLatestUnseen([a, b, c], all), undefined);
  assert.equal(pickLatestUnseen([], new Set()), undefined);
});

test('migrateSeenFingerprints：除最新一条全记已读 + 旧单槽指纹入集（幂等）', () => {
  const a = ann({ id: '1', created_at: '2026-09-01T00:00:00Z' });
  const b = ann({ id: '2', created_at: '2026-10-01T00:00:00Z' });
  const c = ann({ id: '3', created_at: '2026-11-01T00:00:00Z' });
  // 最新（c）留作首弹；a、b 记已读
  const seeded = migrateSeenFingerprints([a, b, c]);
  assert.deepEqual(new Set(seeded), new Set([fingerprintOf(a), fingerprintOf(b)]));
  assert.equal(seeded.includes(fingerprintOf(c)), false);
  // 旧单槽指纹（哪怕就是最新一条）一并入集 → 不重弹
  const withLegacy = migrateSeenFingerprints([a, b, c], fingerprintOf(c));
  assert.equal(withLegacy.includes(fingerprintOf(c)), true);
  // 空列表：只留旧单槽
  assert.deepEqual(migrateSeenFingerprints([], 'legacy:1'), ['legacy:1']);
  // 幂等
  assert.deepEqual(migrateSeenFingerprints([a, b, c]), seeded);
});

test('withSeen：追加去重 + 超容量淘汰最旧', () => {
  assert.deepEqual(withSeen([], 'f1'), ['f1']);
  assert.deepEqual(withSeen(['f1'], 'f1'), ['f1']); // 去重（重复关闭不重复记）
  assert.deepEqual(withSeen(['f1'], 'f2'), ['f1', 'f2']);
  // 容量上限：超出从最旧端淘汰
  const many = Array.from({ length: SEEN_CAP }, (_, i) => `f${i}`);
  const next = withSeen(many, 'newest');
  assert.equal(next.length, SEEN_CAP);
  assert.equal(next[0], 'f1'); // f0 淘汰
  assert.equal(next[next.length - 1], 'newest');
});
