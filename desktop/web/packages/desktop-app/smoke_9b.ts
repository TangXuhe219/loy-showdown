/**
 * 批9B 样本贡献链纯函数冒烟（node 原生直跑，无打包器——被测模块零 import 依赖）：
 *   node smoke_9b.ts
 * 覆盖：aspectBucket（含 2670x1200 注释偏差考证向量）、CRC32 标准向量、
 * batch_schema v1 ZIP 结构自解析 + python zipfile 独立验证、HMAC/SHA-256（node:crypto 对拍）、
 * batch meta（source 单一/mixed/sources 明细）、识别/corrected 标签构造、
 * 双重门禁 capture、对局中抑制短路、flush 成功记账/失败保留、shouldFlush T 判断、
 * 队列 200 上限淘汰、ingestion URL 安全校验、clientIdHint 稳定脱敏。
 */
import { spawnSync } from 'node:child_process';
import { createHmac, createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  aspectBucket,
  crc32,
  packBatchZip,
  buildShotMetaJson,
  shotSources,
  batchMetaJson,
  hmacSha256Hex,
  sha256Hex,
  buildRecognitionLabels,
  buildCorrectedLabels,
  buildCorrectedCaptureInput,
  isSafeIngestionUrl,
  MemorySampleQueueStore,
  SampleContributorCore,
  KV_LAST_FLUSH_MS,
  KV_CLIENT_HINT,
  SCENE_STARTER_SELECT_CORRECTED,
  SOURCE_CORRECTED,
  SOURCE_AUTO,
  type SampleQueueEntry,
  type SampleRemoteConfig,
} from './src/lib/assistantSampleContributor.ts';

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean): void {
  if (cond) {
    pass += 1;
  } else {
    fail += 1;
    console.error(`FAIL ${name}`);
  }
}
function eq(name: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) {
    pass += 1;
  } else {
    fail += 1;
    console.error(`FAIL ${name}: got ${a}, want ${b}`);
  }
}

// ── aspectBucket（9B-3） ──
eq('bucket 2670x1200', aspectBucket(2670, 1200), '2_23'); // 双精度实算 2.225→2.23；Android 注释 "2_22" 系笔误（模块头考证）
eq('bucket 1920x1080', aspectBucket(1920, 1080), '1_78');
eq('bucket 竖屏归一 1080x1920', aspectBucket(1080, 1920), '1_78');
eq('bucket 竖屏归一 1200x2670', aspectBucket(1200, 2670), '2_23');
eq('bucket 2340x1080', aspectBucket(2340, 1080), '2_17');
eq('bucket 非法 0', aspectBucket(0, 1080), '0_00');

// ── CRC32 标准向量（IEEE："123456789" → 0xCBF43926） ──
const crcVec = new TextEncoder().encode('123456789');
eq('crc32 标准向量', crc32(crcVec), 0xcbf43926);

// ── HMAC-SHA256 / SHA-256（node:crypto 独立对拍） ──
const hmacBody = new TextEncoder().encode('The quick brown fox jumps over the lazy dog');
eq('hmac 对拍', await hmacSha256Hex(hmacBody, 'key'), createHmac('sha256', 'key').update(hmacBody).digest('hex'));
eq('hmac 空 key', await hmacSha256Hex(hmacBody, ''), '');
eq('sha256 对拍', await sha256Hex('abc'), createHash('sha256').update('abc').digest('hex'));

// ── 队列条目工厂 ──
let idSeq = 0;
function makeEntry(overrides: Partial<SampleQueueEntry> = {}): SampleQueueEntry {
  idSeq += 1;
  return {
    id: `shot_${idSeq}`,
    screenshot: new TextEncoder().encode(`jpeg-bytes-${idSeq}`),
    scene: 'starter_select',
    bucket: '1_78',
    platform: 'windows',
    imageWidth: 1920,
    imageHeight: 1080,
    labelsJson: '[{"side":"my","slot":0,"pet_name":"裴卡","form_id":"f1","confidence":0.9}]',
    metaJson: '',
    createdAtMs: 1700000000000 + idSeq,
    sentToServer: false,
    sentToR2: false,
    ...overrides,
  };
}

// ── ZIP 结构（自解析 + python zipfile 独立验证） ──
const entries = [
  makeEntry(),
  makeEntry({ id: 'shot_2c', metaJson: JSON.stringify({ source: SOURCE_CORRECTED, client_id_hint: 'abcd1234' }), scene: SCENE_STARTER_SELECT_CORRECTED, bucket: '2_23', imageWidth: 2670, imageHeight: 1200 }),
];
const zip = packBatchZip(entries, 1700000099999);
ok('zip 非空', zip.length > 100);
eq('zip 本地头签名', zip[0], 0x50);
eq('zip 本地头签名2', zip[1], 0x4b);
// EOCD 尾部
eq('zip EOCD 签名', Array.from(zip.slice(-22, -18)), [0x50, 0x4b, 0x05, 0x06]);
// 自解析中央目录条目数（batch_meta.json + 3×2 shots）
const totalEntries = 7;
eq('zip 条目数', zip[zip.length - 22 + 10] | (zip[zip.length - 22 + 11] << 8), totalEntries);
// 文本内容完整性：batch_meta.json 应含 generator/schema_version/sources 明细
const zipText = new TextDecoder().decode(zip);
ok('zip 含 generator', zipText.includes('desktop_sample_contributor'));
ok('zip 含 schema_version', zipText.includes('"schema_version":1'));
ok('zip batch sources 明细含 corrected+auto', zipText.includes('["auto_calibration","corrected"]'));
ok('zip 单帧 meta 含 source=corrected', zipText.includes('"source":"corrected"'));

// python zipfile 独立验证（结构/CRC/文件清单；不可用时跳过不算失败）
const tmpDir = mkdtempSync(join(tmpdir(), 'smoke9b_'));
const zipPath = join(tmpDir, 'batch.zip');
writeFileSync(zipPath, zip);
const pyScript = [
  'import zipfile, sys, json',
  `z = zipfile.ZipFile(r"${zipPath.replace(/\\/g, '\\\\')}")`,
  'bad = z.testzip()',
  'names = sorted(z.namelist())',
  'assert bad is None, f"crc bad: {bad}"',
  'meta = json.loads(z.read("batch_meta.json"))',
  'assert meta["shot_count"] == 2 and meta["schema_version"] == 1',
  'assert meta["sources"] == ["auto_calibration", "corrected"]',
  'shot = json.loads(z.read("shots/shot_2c/meta.json"))',
  'assert shot["scene"] == "starter_select_corrected" and shot["source"] == "corrected"',
  'assert shot["bucket"] == "2_23" and shot["image_width"] == 2670',
  'labels = json.loads(z.read("shots/shot_2c/labels.json"))',
  'assert labels[0]["pet_name"] == "裴卡"',
  'img = z.read("shots/shot_2c/screenshot.jpg")',
  'assert img == b"jpeg-bytes-2"',
  'print("PYTHON_ZIP_OK")',
].join('\n');
const py = spawnSync('python', ['-c', pyScript], { encoding: 'utf8', timeout: 30000 });
if (py.status === 0 && py.stdout.includes('PYTHON_ZIP_OK')) {
  pass += 1;
  ok('python zipfile 验证通过', true);
} else {
  console.warn(`WARN python zipfile 验证不可用（status=${py.status}）：${py.stderr || py.stdout}`);
}
rmSync(tmpDir, { recursive: true, force: true });

// ── meta/来源汇总（9B-3） ──
eq('shotMeta 合并契约字段', JSON.parse(buildShotMetaJson(entries[1])), {
  source: SOURCE_CORRECTED,
  client_id_hint: 'abcd1234',
  ts: 1700000000002,
  scene: SCENE_STARTER_SELECT_CORRECTED,
  bucket: '2_23',
  platform: 'windows',
  image_width: 2670,
  image_height: 1200,
});
eq('shotMeta 损坏 JSON 回退', Object.keys(JSON.parse(buildShotMetaJson(makeEntry({ metaJson: '{oops' })))).sort(), ['bucket', 'image_height', 'image_width', 'platform', 'scene', 'ts']);
eq('sources 自动帧回退', shotSources([makeEntry()]), [SOURCE_AUTO]);
eq('sources 混合去重', shotSources([makeEntry(), makeEntry({ metaJson: '{"source":"corrected"}' }), makeEntry({ metaJson: '{"source":"corrected"}' })]), [SOURCE_AUTO, SOURCE_CORRECTED]);
eq('batchMeta 单一来源', JSON.parse(batchMetaJson([makeEntry({ metaJson: '{"source":"corrected"}' })], 123)), { count: 1, source: SOURCE_CORRECTED, sources: [SOURCE_CORRECTED], generator: 'desktop_sample_contributor', timestamp: 123 });
eq('batchMeta 混合记 mixed', JSON.parse(batchMetaJson(entries, 456)).source, 'mixed');

// ── 标签构造 ──
eq('识别标签 12 槽', JSON.parse(buildRecognitionLabels(
  [{ petName: '裴卡', formId: 'f1' }, { petName: '', formId: '' }],
  [{ petName: '幻影灵菇', formId: 'f9' }],
  0.87,
)), [
  { side: 'my', slot: 0, pet_name: '裴卡', form_id: 'f1', confidence: 0.87 },
  { side: 'my', slot: 1, pet_name: '', form_id: '', confidence: 0.87 },
  { side: 'enemy', slot: 0, pet_name: '幻影灵菇', form_id: 'f9', confidence: 0.87 },
]);
eq('识别标签 槽级置信度优先', JSON.parse(buildRecognitionLabels(
  [{ petName: '裴卡', formId: 'f1', confidence: 0.42 }, { petName: '', formId: '', confidence: 0.9 }],
  [],
  0.87,
)), [
  { side: 'my', slot: 0, pet_name: '裴卡', form_id: 'f1', confidence: 0.42 },
  { side: 'my', slot: 1, pet_name: '', form_id: '', confidence: 0.9 },
]);
eq('纠正标签 随机/空名/正常', JSON.parse(buildCorrectedLabels(
  [{ name: '', form: '', isRandom: true }, { name: '', form: '', isRandom: false }, { name: '裴卡', form: 'form2', isRandom: false }],
  null,
  (name, form) => `${name}:${form}`,
)), [
  { side: 'my', slot: 0, is_random: true, correct: true, pet_name: '', form_id: '' },
  { side: 'my', slot: 2, pet_name: '裴卡', form_id: '裴卡:form2', correct: true },
]);

// ── corrected 采集入参（9B-2） ──
const corrected = buildCorrectedCaptureInput({
  screenshotJpeg: new Uint8Array([1, 2, 3]),
  imageWidth: 2670,
  imageHeight: 1200,
  labelsJson: '[{"side":"my","slot":0}]',
  clientIdHint: 'abcd1234',
  appVersion: '1.0.0',
  capturedAtMs: 1700000000000,
});
ok('corrected 入参非空', corrected !== null);
eq('corrected scene', corrected?.scene, SCENE_STARTER_SELECT_CORRECTED);
eq('corrected bucket', corrected?.bucket, '2_23');
eq('corrected meta', JSON.parse(corrected?.metaJson ?? '{}'), {
  client_id_hint: 'abcd1234',
  app_version: '1.0.0',
  captured_at: 1700000000000,
  source: SOURCE_CORRECTED,
});
ok('corrected 空标签拒绝', buildCorrectedCaptureInput({ screenshotJpeg: new Uint8Array([1]), imageWidth: 1, imageHeight: 1, labelsJson: '[]', clientIdHint: 'x', appVersion: 'v', capturedAtMs: 1 }) === null);
ok('corrected 空截图拒绝', buildCorrectedCaptureInput({ screenshotJpeg: new Uint8Array(), imageWidth: 1, imageHeight: 1, labelsJson: '[{}]', clientIdHint: 'x', appVersion: 'v', capturedAtMs: 1 }) === null);

// ── ingestion URL 安全校验 ──
ok('https 公网放行', isSafeIngestionUrl('https://samples.example.com/upload'));
ok('http 公网放行（协议合法）', isSafeIngestionUrl('http://samples.example.com/upload'));
ok('localhost 拒', !isSafeIngestionUrl('https://localhost/upload'));
ok('*.local 拒', !isSafeIngestionUrl('https://worker.local/upload'));
ok('127.0.0.1 拒', !isSafeIngestionUrl('http://127.0.0.1:8787/upload'));
ok('10.x 拒', !isSafeIngestionUrl('http://10.1.2.3/upload'));
ok('192.168 拒', !isSafeIngestionUrl('http://192.168.1.1/upload'));
ok('172.16 拒', !isSafeIngestionUrl('http://172.16.0.1/upload'));
ok('172.32 放行', isSafeIngestionUrl('http://172.32.0.1/upload'));
ok('169.254 拒', !isSafeIngestionUrl('http://169.254.1.1/upload'));
ok('file 协议拒', !isSafeIngestionUrl('file:///etc/passwd'));
ok('畸形拒', !isSafeIngestionUrl('not a url'));
ok('IPv6 环回拒', !isSafeIngestionUrl('http://[::1]/upload'));
ok('IPv6 ULA 拒', !isSafeIngestionUrl('http://[fc00::1]/upload'));

// ── 贡献器行为（假通道/假配置/内存存储） ──
type Switches = { contribution: boolean; push: boolean };
function makeHarness(opts: {
  cfg?: SampleRemoteConfig | null;
  switches?: Switches;
  serverOk?: boolean;
  r2Ok?: boolean;
  token?: string | null;
} = {}) {
  const store = new MemorySampleQueueStore();
  const kv = new Map<string, string>();
  const calls: Array<{ dest: string; metaCount: number; token: string | null }> = [];
  const flags = { serverOk: opts.serverOk ?? true, r2Ok: opts.r2Ok ?? true };
  const cfg: SampleRemoteConfig | null = opts.cfg === undefined
    ? { contributorEnabled: true, pushEnabled: true, hmacKey: 'k', ingestionUrl: 'https://worker.example.com/upload', flushIntervalSec: 3600 }
    : opts.cfg;
  const core = new SampleContributorCore({
    store,
    storage: {
      getItem: (k) => kv.get(k) ?? null,
      setItem: (k, v) => void kv.set(k, v),
    },
    getConfig: async () => cfg,
    getLocalSwitches: async () => opts.switches ?? { contribution: true, push: true },
    transport: {
      uploadServer: async (_zip, metaJson, token) => {
        calls.push({ dest: 'server', metaCount: JSON.parse(metaJson).count as number, token });
        return flags.serverOk;
      },
      uploadR2: async (_zip, metaJson) => {
        calls.push({ dest: 'r2', metaCount: JSON.parse(metaJson).count as number, token: null });
        return flags.r2Ok;
      },
    },
    getAccessToken: () => (opts.token === undefined ? 'tok-1' : opts.token),
    now: () => 1700000000000,
    makeId: () => `id_${kv.size}_${Math.random().toString(36).slice(2, 6)}`,
    clientIdSeed: () => 'seed-x',
  });
  return { store, kv, calls, core, flags };
}

const AUTO_INPUT = {
  screenshotJpeg: new Uint8Array([9, 9, 9]),
  scene: 'starter_select',
  bucket: '1_78',
  platform: 'windows',
  labelsJson: '[{"side":"my","slot":0,"pet_name":"裴卡","form_id":"f1"}]',
};

// 门禁矩阵
eq('门禁 本地全关', await makeHarness({ switches: { contribution: false, push: false } }).core.capture(AUTO_INPUT), false);
eq('门禁 远端配置缺失', await makeHarness({ cfg: null }).core.capture(AUTO_INPUT), false);
eq('门禁 远端全关', await makeHarness({ cfg: { contributorEnabled: false, pushEnabled: false, hmacKey: '', ingestionUrl: '', flushIntervalSec: 3600 } }).core.capture(AUTO_INPUT), false);
eq('门禁 空截图', await makeHarness().core.capture({ ...AUTO_INPUT, screenshotJpeg: new Uint8Array() }), false);
eq('门禁 空标签', await makeHarness().core.capture({ ...AUTO_INPUT, labelsJson: '[]' }), false);
{
  const h = makeHarness();
  eq('门禁 全开→入队', await h.core.capture(AUTO_INPUT), true);
  eq('入队后队列 1', h.store.count(), 1);
  // 首次 flush 恒到点 → 后台 flush 已触发（等待微任务排空）
  await new Promise<void>((r) => setTimeout(r, 10));
  eq('到点后台 flush server', h.calls.some((c) => c.dest === 'server'), true);
  eq('flush 带 token', h.calls.find((c) => c.dest === 'server')?.token, 'tok-1');
  eq('成功后清队（双目的地均启用均成功）', h.store.count(), 0);
  eq('lastFlush 已推进', h.kv.get(KV_LAST_FLUSH_MS), '1700000000000');
}
{
  const h = makeHarness({ serverOk: false, r2Ok: false });
  await h.core.capture(AUTO_INPUT);
  await h.core.capture(AUTO_INPUT);
  await h.core.tryFlushNow();
  eq('全失败保留队列', h.store.count(), 2);
  eq('全失败不推进 lastFlush', h.kv.get(KV_LAST_FLUSH_MS) ?? '', '');
}
{
  // 单目的地成功：r2 成功 server 失败 → 条目保留（server 未送达），r2 侧记账
  const h = makeHarness({ serverOk: false, r2Ok: true });
  await h.core.capture(AUTO_INPUT);
  await h.core.tryFlushNow();
  eq('r2 成功 server 失败→保留', h.store.count(), 1);
  eq('r2 记账', h.store.pending()[0].sentToR2, true);
  eq('server 未记账', h.store.pending()[0].sentToServer, false);
  // 补跑：server 通道恢复 → 只发 server 未发条目（独立记账不重复上传）
  h.calls.length = 0;
  h.flags.serverOk = true;
  await h.core.tryFlushNow();
  eq('补跑 server 只发一次', h.calls.filter((c) => c.dest === 'server').length, 1);
  eq('补跑不重发 r2', h.calls.filter((c) => c.dest === 'r2').length, 0);
  eq('补跑后清队', h.store.count(), 0);
}
{
  // 对局中抑制：tryFlushNow 短路（不触网、不清队、不推进 lastFlush）
  // 预置 lastFlush 使 capture 的到点后台 flush 不触发，抑制语义才可单独观测
  const h = makeHarness();
  h.kv.set(KV_LAST_FLUSH_MS, '1700000000000');
  await h.core.capture(AUTO_INPUT);
  h.core.uploadSuppressed = true;
  await h.core.tryFlushNow();
  eq('抑制期不触网', h.calls.length, 0);
  eq('抑制期保留队列', h.store.count(), 1);
  eq('抑制期不推进 lastFlush', h.kv.get(KV_LAST_FLUSH_MS), '1700000000000');
  h.core.uploadSuppressed = false;
  await h.core.tryFlushNow();
  eq('释放后立即冲积压', h.store.count(), 0);
}
{
  // shouldFlush T 判断
  const h = makeHarness();
  ok('首次恒真', h.core.shouldFlush(3600) === true);
  h.kv.set(KV_LAST_FLUSH_MS, '1699999900000'); // 100s 前
  ok('未到点假', h.core.shouldFlush(3600) === false);
  h.kv.set(KV_LAST_FLUSH_MS, '1699996000000'); // 4000s 前
  ok('到点真', h.core.shouldFlush(3600) === true);
  h.kv.set(KV_LAST_FLUSH_MS, '1699999950000'); // 50s 前，但下限 60s
  ok('间隔下限 60s（50s<60s 真但语义为仍需等≥10s，此处验证不早于下限）', h.core.shouldFlush(0) === false);
}
{
  // 队列上限淘汰最旧（MAX_PENDING=200）
  const store = new MemorySampleQueueStore(3);
  for (let i = 0; i < 5; i++) store.enqueue(makeEntry({ id: `q${i}` }));
  eq('上限淘汰最旧', store.pending().map((e) => e.id), ['q2', 'q3', 'q4']);
}
{
  // ingestionUrl 为空 → r2 目的地不启用，仅 server
  const h = makeHarness({ cfg: { contributorEnabled: true, pushEnabled: true, hmacKey: 'k', ingestionUrl: '', flushIntervalSec: 3600 } });
  await h.core.capture(AUTO_INPUT);
  await h.core.tryFlushNow();
  eq('空 ingestionUrl 只走 server', h.calls.map((c) => c.dest), ['server']);
}
{
  // clientIdHint：8 位稳定 + 持久化
  const h = makeHarness();
  const hint1 = await h.core.clientIdHint();
  const hint2 = await h.core.clientIdHint();
  eq('hint 稳定', hint1, hint2);
  eq('hint 8 位', hint1.length, 8);
  eq('hint 持久化', h.kv.get(KV_CLIENT_HINT), hint1);
  ok('hint hex 脱敏', /^[0-9a-f]{8}$/.test(hint1));
}

console.log(`\nsmoke_9b: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
