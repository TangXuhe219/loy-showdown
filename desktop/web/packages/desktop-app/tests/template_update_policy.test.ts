/**
 * 单测：模板/区域标定热更本地落盘完整性判定（ADR-500）。
 *
 * 运行：`node --test tests/template_update_policy.test.ts`
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  buildAppliedManifest,
  manifestMatchesLatest,
  parseAppliedManifest,
  storedConfigFileName,
  verifyAppliedFiles,
  type ConfigTextReader,
  type PhashFileMeta,
} from '../src/lib/templateUpdatePolicy.ts';

const sha = (bytes: Uint8Array): Promise<string> =>
  Promise.resolve(createHash('sha256').update(Buffer.from(bytes)).digest('hex'));

function utf8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

function reader(map: Record<string, string>): ConfigTextReader {
  return async (kind, fileName) => map[`${kind}:${fileName}`] ?? null;
}

const REGION_PATH = 'regions_pc_1_60(1280x768).json';
const REGION_JSON = '{"regions":{"ally_pet_avatar":{"left_ratio":0.1}}}';
const REGION_SHA = createHash('sha256').update(REGION_JSON).digest('hex');
const REGION_META: PhashFileMeta = { path: REGION_PATH, size: utf8(REGION_JSON).length, sha256: REGION_SHA };

test('manifest 编解码：新格式带 sha256，兼容旧 [path,size] 两元组，坏数据返回 null', () => {
  const built = buildAppliedManifest([REGION_META]);
  assert.deepEqual(JSON.parse(built), [[REGION_PATH, REGION_META.size, REGION_SHA]]);
  assert.deepEqual(parseAppliedManifest(built), [REGION_META]);
  // 旧版本两元组兼容（sha256 缺省空串，只靠 size 复核）
  assert.deepEqual(parseAppliedManifest(JSON.stringify([[REGION_PATH, REGION_META.size]])), [
    { path: REGION_PATH, size: REGION_META.size, sha256: '' },
  ]);
  assert.equal(parseAppliedManifest(null), null);
  assert.equal(parseAppliedManifest('not json'), null);
  assert.equal(parseAppliedManifest('{"a":1}'), null);
  assert.equal(parseAppliedManifest(JSON.stringify([[REGION_PATH, 'bad']])), null);
});

test('manifestMatchesLatest：路径/size/sha 必须与服务端 latest 一致', () => {
  const applied = parseAppliedManifest(buildAppliedManifest([REGION_META]));
  assert.equal(manifestMatchesLatest(applied, [REGION_META]), true);
  assert.equal(manifestMatchesLatest(null, [REGION_META]), false);
  assert.equal(manifestMatchesLatest(applied, [{ ...REGION_META, size: REGION_META.size + 1 }]), false);
  assert.equal(manifestMatchesLatest(applied, [{ ...REGION_META, sha256: 'deadbeef' }]), false);
  assert.equal(manifestMatchesLatest(applied, []), false);
  // 旧 manifest 无 sha：size 一致仍判匹配，但后续本地文件校验会按服务端 sha 复核
  const legacy = parseAppliedManifest(JSON.stringify([[REGION_PATH, REGION_META.size]]));
  assert.equal(manifestMatchesLatest(legacy, [REGION_META]), true);
});

test('storedConfigFileName：.bin 落盘为 .b64，其余同名', () => {
  assert.equal(storedConfigFileName('head_templates.bin'), 'head_templates.bin.b64');
  assert.equal(storedConfigFileName('head_template_index.json'), 'head_template_index.json');
  assert.equal(storedConfigFileName(REGION_PATH), REGION_PATH);
});

test('verifyAppliedFiles：稳定 override 存在且内容匹配 ⇒ ok；缺失/改坏 ⇒ mismatched', async () => {
  const ok = await verifyAppliedFiles(
    [REGION_META],
    reader({ [`stable_override:${REGION_PATH}`]: REGION_JSON }),
    sha,
  );
  assert.deepEqual(ok, { ok: true, mismatched: [] });

  const missing = await verifyAppliedFiles([REGION_META], reader({}), sha);
  assert.deepEqual(missing, { ok: false, mismatched: [REGION_PATH] });

  const corrupted = await verifyAppliedFiles(
    [REGION_META],
    reader({ [`stable_override:${REGION_PATH}`]: '{"regions":{}}' }),
    sha,
  );
  assert.equal(corrupted.ok, false);
  assert.deepEqual(corrupted.mismatched, [REGION_PATH]);
});

test('verifyAppliedFiles：稳定目录缺失时回退旧 exe 旁 override（兼容老构建）', async () => {
  const res = await verifyAppliedFiles(
    [REGION_META],
    reader({ [`legacy_override:${REGION_PATH}`]: REGION_JSON }),
    sha,
  );
  assert.deepEqual(res, { ok: true, mismatched: [] });
});

test('verifyAppliedFiles：模板 JSON 与 .bin(.b64) 按落盘形态复核', async () => {
  const jsonText = '{"index":[]}';
  const jsonMeta: PhashFileMeta = {
    path: 'head_template_index.json',
    size: utf8(jsonText).length,
    sha256: createHash('sha256').update(jsonText).digest('hex'),
  };
  const binBytes = new Uint8Array([0, 1, 2, 250, 255]);
  const binB64 = Buffer.from(binBytes).toString('base64');
  const binMeta: PhashFileMeta = {
    path: 'head_templates.bin',
    size: binBytes.length,
    sha256: createHash('sha256').update(Buffer.from(binBytes)).digest('hex'),
  };
  const ok = await verifyAppliedFiles(
    [jsonMeta, binMeta],
    reader({
      'config:head_template_index.json': jsonText,
      'config:head_templates.bin.b64': binB64,
    }),
    sha,
  );
  assert.deepEqual(ok, { ok: true, mismatched: [] });

  const missingBin = await verifyAppliedFiles(
    [jsonMeta, binMeta],
    reader({ 'config:head_template_index.json': jsonText }),
    sha,
  );
  assert.deepEqual(missingBin, { ok: false, mismatched: ['head_templates.bin'] });
});
