/**
 * Loy Showdown · 样本贡献接收 Worker（ADR-028 方案 B）
 *
 * 契约（对齐旧 Dart `uploadSampleBatch`）：
 * - POST /（或 /ingest），multipart：`zip`（batch_schema v1 ZIP）+ `meta`（JSON）
 *   头 `X-Signature`：HMAC-SHA256(zipBytes, SAMPLE_HMAC_KEY) hex（与客户端一致）
 *   → 校验通过后写 R2：samples/{yyyy-mm-dd}/{uuid}.zip + .meta.json
 * - GET /export?before=<ms>&limit=<n>，头 `X-Signature` = HMAC(key, "export")
 *   → 返回批次元数据列表（开发机拉取）
 * - GET /export/{id}，头 `X-Signature` = HMAC(key, {id})
 *   → 流式下载批次 ZIP
 *
 * 安全：
 * - 校验用常量时间比较（防时序侧信道）；
 * - HMAC 密钥经 `wrangler secret put SAMPLE_HMAC_KEY` 注入，禁止硬编码；
 * - 短 retention 缓冲桶（按需在控制台配置生命周期规则清理旧批次）。
 *
 * 部署：wrangler deploy（需先 put secret + 创建 R2 bucket）
 */
export interface Env {
  SAMPLE_BUCKET: R2Bucket;
  SAMPLE_HMAC_KEY: string;
}

const encoder = new TextEncoder();

/** HMAC-SHA256 十六进制签名（与客户端/服务端一致）。 */
async function hmacHex(key: string, data: BufferSource): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, data);
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 常量时间比较（防时序侧信道）。 */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'POST' && (path === '/' || path === '/ingest')) {
      return handleIngest(request, env);
    }
    if (request.method === 'GET' && path === '/export') {
      return handleExport(request, env);
    }
    if (request.method === 'GET' && path.startsWith('/export/')) {
      return handleDownload(request, path.slice('/export/'.length), env);
    }
    return json({ error: 'not_found' }, 404);
  },
};

/** POST：接收样本批（multipart zip+meta，或裸 ZIP + X-Meta 头），HMAC 校验后写 R2。 */
async function handleIngest(request: Request, env: Env): Promise<Response> {
  if (!env.SAMPLE_HMAC_KEY) return json({ error: 'not_configured' }, 500);
  const signature = request.headers.get('X-Signature') ?? '';

  let zip: Uint8Array;
  let metaRaw = '';
  const contentType = request.headers.get('content-type') ?? '';
  if (contentType.includes('multipart/form-data')) {
    try {
      const form = await request.formData();
      const zipFile = form.get('zip');
      const metaField = form.get('meta');
      // 无 DOM lib 下避免 instanceof File：string 即非文件字段。
      if (!zipFile || typeof zipFile === 'string') return json({ error: 'missing_zip' }, 400);
      zip = new Uint8Array(await (zipFile as File).arrayBuffer());
      if (metaField) metaRaw = String(metaField);
    } catch {
      return json({ error: 'bad_multipart' }, 400);
    }
  } else {
    // 裸 body = ZIP 字节（meta 走 X-Meta 头，兼容脚本直传）。
    zip = new Uint8Array(await request.arrayBuffer());
    metaRaw = request.headers.get('X-Meta') ?? '';
  }

  const expected = await hmacHex(env.SAMPLE_HMAC_KEY, zip);
  if (!safeEqual(signature, expected)) return json({ error: 'bad_signature' }, 401);

  let meta: Record<string, unknown> = {};
  try {
    if (metaRaw) meta = JSON.parse(metaRaw) as Record<string, unknown>;
  } catch {
    // 非法 meta 忽略（仅记录空元数据，不阻断入库）。
  }

  const id = crypto.randomUUID();
  const now = new Date();
  const dateKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
  const baseKey = `samples/${dateKey}/${id}`;

  await env.SAMPLE_BUCKET.put(`${baseKey}.zip`, zip, {
    httpMetadata: { contentType: 'application/zip' },
  });
  const metaObj = {
    created_at: now.getTime(),
    source: meta.source ?? '',
    generator: meta.generator ?? '',
    count: meta.count ?? 0,
    size: zip.byteLength,
  };
  await env.SAMPLE_BUCKET.put(`${baseKey}.meta.json`, JSON.stringify(metaObj), {
    httpMetadata: { contentType: 'application/json' },
  });

  return json({ accepted: metaObj.count, batch_id: id, path: baseKey });
}

/** GET /export：列出批次元数据（时间窗口 + 来源过滤，开发机拉取）。 */
async function handleExport(request: Request, env: Env): Promise<Response> {
  if (!env.SAMPLE_HMAC_KEY) return json({ error: 'not_configured' }, 500);
  const signature = request.headers.get('X-Signature') ?? '';
  const expected = await hmacHex(env.SAMPLE_HMAC_KEY, encoder.encode('export'));
  if (!safeEqual(signature, expected)) return json({ error: 'unauthorized' }, 401);

  const url = new URL(request.url);
  const before = url.searchParams.get('before');
  const limit = Math.min(Number(url.searchParams.get('limit') ?? '100') || 100, 500);

  const listed = await env.SAMPLE_BUCKET.list({ prefix: 'samples/', limit: 1000 });
  const entries: Record<string, unknown>[] = [];
  for (const obj of listed.objects) {
    if (!obj.key.endsWith('.meta.json')) continue;
    const metaText = await env.SAMPLE_BUCKET.get(obj.key);
    if (!metaText) continue;
    const meta = (await metaText.json().catch(() => null)) as Record<string, unknown> | null;
    if (!meta) continue;
    const createdAt = Number(meta.created_at ?? 0);
    if (before && createdAt >= Number(before)) continue;
    const id = obj.key.split('/').pop()?.replace(/\.meta\.json$/, '') ?? '';
    entries.push({ id, key: obj.key, created_at: createdAt, ...meta });
  }
  entries.sort((a, b) => (Number(b.created_at) - Number(a.created_at)));
  return json({ batches: entries.slice(0, limit), count: Math.min(entries.length, limit) });
}

/** GET /export/{id}：下载批次 ZIP。 */
async function handleDownload(request: Request, id: string, env: Env): Promise<Response> {
  if (!env.SAMPLE_HMAC_KEY) return json({ error: 'not_configured' }, 500);
  // id 白名单字符，防 key 注入。
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return json({ error: 'bad_id' }, 400);

  const signature = request.headers.get('X-Signature') ?? '';
  const expected = await hmacHex(env.SAMPLE_HMAC_KEY, encoder.encode(id));
  if (!safeEqual(signature, expected)) return json({ error: 'unauthorized' }, 401);

  const listed = await env.SAMPLE_BUCKET.list({ prefix: 'samples/' });
  const key = listed.objects.find((o) => o.key.endsWith(`/${id}.zip`))?.key;
  if (!key) return json({ error: 'not_found' }, 404);
  const obj = await env.SAMPLE_BUCKET.get(key);
  if (!obj) return json({ error: 'not_found' }, 404);

  return new Response(obj.body, {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${id}.zip"`,
    },
  });
}
