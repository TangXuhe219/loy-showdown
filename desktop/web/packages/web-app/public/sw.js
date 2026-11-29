/**
 * Loy Showdown Web — Service Worker（PWA 离线与缓存策略）
 *
 * 构建期注入（scripts/postbuild.mjs）：
 * - __BUILD_ID__：本次构建版本号（作为缓存命名空间，版本变化自动清理旧缓存）
 * - __PRECACHE__：预缓存文件清单（相对路径，基于 registration.scope 解析，支持任意部署前缀）
 *
 * fetch 分发策略：
 * | 请求类型                 | 策略                    | 原因 |
 * |--------------------------|-------------------------|------|
 * | version.json             | 网络直连（不缓存）       | 版本探针准确性（ADR-Web-017） |
 * | /api/*                   | 网络直连（不缓存）       | API 数据不可缓存 |
 * | data/*.json（种子数据）  | stale-while-revalidate  | 访问即写缓存，离线可看图鉴 + 后台静默更新 |
 * | 页面导航（navigate）     | network-first           | 在线永远拿最新 HTML；离线回退缓存 |
 * | 其余静态资源（含 wasm / 页面 chunk / 图标） | cache-first | 内容哈希/大产物，首次访问写缓存 |
 *
 * 缓存分层（ADR-425 D1，2026-11-28）：
 * - **shell 缓存**（`loy-web-shell-<buildId>`）：install 只装入口壳（index.html + 入口闭包
 *   + 字体/manifest/favicon，预算 ≤16 项 / ≤1MB，见 scripts/postbuild.mjs 的构建期断言）。
 *   新版本激活时删掉旧 shell。
 * - **runtime 缓存**（`loy-web-runtime-v1`，跨版本保留）：页面 chunk / 图标 / 种子 JSON
 *   全部按需写入这里，**发版不丢**。旧实现把所有东西塞进以 buildId 命名的 shell 缓存，
 *   每次发版 activate 又整体删除 ⇒ 用户每次都在重新下 7.68MB 预缓存 + 3.6MB wasm
 *   （这正是「十几秒进不去」的带宽来源）。runtime 缓存带条目上限，超出按插入序淘汰最旧。
 * - **wasm 缓存按产物标签隔离**（`loy-web-wasm-<wasmTag>`，标签由构建期对 dist/wasm/**
 *   内容取 md5 得到）：多数发版不改 Rust 产物 ⇒ wasm 复用、不再重下 3.6MB；
 *   产物一变标签就变 ⇒ 旧缓存弃用，杜绝「跑旧引擎」（L1-019 引擎版本漂移）。
 * - **种子 JSON 每次发版清理**（`data/` 前缀）：数据不是内容哈希，且与发版强相关；
 *   留旧数据会让用户「看不到新精灵」（口径漂移比 415KB 流量更贵）。
 *
 * 与旧 Flutter Web「刻意关闭 SW」不同：新 React Web 无 canvaskit/gstatic 风险，
 * WASM 全部本地化，SW 可安全启用（ADR-Web-017 §决策4 的约束不适用于本架构）。
 *
 * ✅ 符合 L1-012（平台能力收口）、L1-019（预算与版本都不留静默近似）、L3-008（静态资源缓存）、
 *    ADR-215（首访带宽预算）、ADR-425 D1（预缓存分层与预算守卫）
 */
const BUILD_ID = '__BUILD_ID__';
const PRECACHE_URLS = __PRECACHE__;
/** wasm 产物标签（构建期对 dist/wasm/** 内容取 md5；产物不变则跨发版复用缓存） */
const WASM_TAG = '__WASM_TAG__';
/** 入口壳缓存（随版本更替） */
const SHELL_CACHE = `loy-web-shell-${BUILD_ID}`;
/** 运行期按需缓存（跨版本保留；页面 chunk / 图标） */
const RUNTIME_CACHE = 'loy-web-runtime-v1';
/** wasm 缓存（按产物标签隔离） */
const WASM_CACHE = `loy-web-wasm-${WASM_TAG}`;
/** 本应用全部缓存的命名前缀（activate 只清理这个前缀，不碰同域其它应用的缓存） */
const CACHE_PREFIX = 'loy-web-';
/** runtime 缓存条目上限（内容哈希文件只增不减，留个上限防无限增长） */
const MAX_RUNTIME_ENTRIES = 400;

// ── 安装：只预缓存入口壳（预算由构建期断言守住） ──
// 2026-10-29（ADR-215 D3）：cache.addAll 是原子的——任一请求失败整次 install 失败、
// SW 不激活、下次访问整套重来（弱网/移动网很常见，表现为「每次都像第一次」）。
// 改为逐项 cache.add + allSettled：单项失败只丢该项，install 仍然成功。
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_URLS.map((url) =>
            cache.add(new Request(new URL(url, self.registration.scope).href)),
          ),
        ),
      )
      .then((results) => {
        const failed = results.filter((r) => r.status === 'rejected');
        if (failed.length > 0) {
          console.warn(`[SW] 预缓存部分失败 ${failed.length}/${results.length}（不影响安装）`);
        }
      })
      .then(() => self.skipWaiting()),
  );
});

/** 把 runtime 缓存裁到条目上限（Cache.keys() 为插入序，最旧的先淘汰） */
async function trimRuntimeCache() {
  const cache = await caches.open(RUNTIME_CACHE);
  const keys = await cache.keys();
  const overflow = keys.length - MAX_RUNTIME_ENTRIES;
  if (overflow <= 0) return;
  for (const req of keys.slice(0, overflow)) await cache.delete(req);
}

/**
 * 清掉 runtime 里的种子数据（`data/` 前缀）。
 *
 * 为什么只清种子：种子 JSON 不是内容哈希、且与发版强相关（新精灵 / 新技能跟随部署上线）。
 * 跨发版留着旧副本会让用户「看不到新数据」（SWR 后台更新只对下一次访问生效）。
 * 页面 chunk / 图标是内容哈希（旧文件不会错用），wasm 由 WASM_TAG 单独隔离，都不在此清理。
 */
async function purgeSeedRuntime() {
  const cache = await caches.open(RUNTIME_CACHE);
  const keys = await cache.keys();
  for (const req of keys) {
    if (new URL(req.url).pathname.includes('/data/')) await cache.delete(req);
  }
}

// ── 激活：清旧 shell / 旧 wasm / 旧种子，保留哈希资产；立即接管页面 ──
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (k) =>
                k.startsWith(CACHE_PREFIX) &&
                k !== SHELL_CACHE &&
                k !== RUNTIME_CACHE &&
                k !== WASM_CACHE,
            )
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => purgeSeedRuntime())
      .then(() => trimRuntimeCache())
      .then(() => self.clients.claim()),
  );
});

/** 相对路径 → scope 内绝对 URL（适配任意部署前缀） */
function toScopeUrl(rel) {
  return new URL(rel, self.registration.scope).href;
}

/** stale-while-revalidate：先回缓存（秒开），再后台更新（下次访问用新数据） */
async function staleWhileRevalidate(event) {
  const cached = await caches.match(event.request);
  const network = fetch(event.request)
    .then((res) => {
      if (res && res.ok) {
        const clone = res.clone();
        caches.open(RUNTIME_CACHE).then((cache) => cache.put(event.request, clone));
      }
      return res;
    })
    .catch(() => cached);
  return cached || network;
}

/** cache-first：命中即返回；未命中回源并缓存（页面 chunk / 图标 / wasm 走这里） */
async function cacheFirst(event) {
  const cached = await caches.match(event.request);
  if (cached) return cached;
  const res = await fetch(event.request);
  if (res && res.ok) {
    const clone = res.clone();
    caches.open(RUNTIME_CACHE).then((cache) => cache.put(event.request, clone));
  }
  return res;
}

/** cache-first（指定缓存）：wasm 走按产物标签隔离的缓存，避免跨发版错用旧引擎 */
async function cacheFirstIn(event, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(event.request);
  if (cached) return cached;
  const res = await fetch(event.request);
  if (res && res.ok) {
    const clone = res.clone();
    cache.put(event.request, clone);
  }
  return res;
}

/** network-first：在线拿最新；离线回退缓存（含 index.html，写 shell 缓存） */
async function networkFirst(event) {
  try {
    const res = await fetch(event.request);
    if (res && res.ok) {
      const clone = res.clone();
      caches.open(SHELL_CACHE).then((cache) => cache.put(event.request, clone));
    }
    return res;
  } catch {
    return caches.match(event.request) || caches.match(toScopeUrl('./index.html'));
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // 跨域请求（图片 CDN 等）不拦截
  if (url.origin !== self.location.origin) return;

  // scope 内相对路径（如 data/pets.json）
  // self.registration.scope 是「完整 URL」（https://host/app/），而 url.pathname 只有路径
  // （/app/data/pets.json），两者做 replace 永不匹配（2026-09-14 修复）：
  // 此前 rel 恒等于带前缀的完整路径 ⇒ version.json / api/ / data/ 三个分支全部失效，
  // 请求一律落入最后的 cacheFirst，导致 data/*.json 在 CACHE_NAME 未变期间永久陈旧、
  // 版本探针被 SW 层缓存干扰、同源 GET /api/* 被错误缓存。
  // 正确做法：取 scope 的 pathname 部分（/app/）作为前缀剥离。
  const scopePath = new URL(self.registration.scope).pathname;
  const rel = url.pathname.startsWith(scopePath)
    ? url.pathname.slice(scopePath.length)
    : url.pathname.replace(/^\/+/, '');

  // 版本探针：必须网络直连（webUpdateChecker.ts 已用 no-store + 时间戳兜底）
  if (rel === 'version.json') return;

  // API：网络直连，不缓存
  if (rel.startsWith('api/')) return;

  // 页面导航：network-first
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(event));
    return;
  }

  // 种子数据：stale-while-revalidate
  if (rel.startsWith('data/')) {
    event.respondWith(staleWhileRevalidate(event));
    return;
  }

  // wasm（Rust Core 产物 + 胶水）：按产物标签隔离的 cache-first——
  // 产物没变就跨发版复用（不再每次发版重下 3.6MB），产物变了标签变、自动换新。
  if (rel.startsWith('wasm/')) {
    event.respondWith(cacheFirstIn(event, WASM_CACHE));
    return;
  }

  // 其余静态资源：cache-first
  event.respondWith(cacheFirst(event));
});
