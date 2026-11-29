/**
 * 机制百科文章发布脚本（ADR-191 决策 7 · Phase 6）。
 *
 * 做四件事：
 *  1. 读 `docs/articles/mechanics/*.md`：首行 `# 标题` → title，`> 摘要：...` → summary，
 *     其余正文去掉这两行后经 `src/utils/mdToDelta`（与生产编辑器同管线）转 Quill Delta；
 *  2. 登录 `POST {base}/auth/login`（email + password）；
 *  3. 去重：`GET {base}/social/articles?category=mechanics&page_size=100` 按标题比对，已存在则跳过
 *     （`--update` 时改为 PUT 更新已有文章；`ARTICLE_FILES` 带 `id` 的文章按锚定 id 更新，
 *     源文件标题改名也不会重复建文）；
 *  4. 逐篇 `POST {base}/social/articles`（category=mechanics、is_published=true）。
 *
 * 凭证只经环境变量 `LOY_EMAIL` / `LOY_PASSWORD` 传入；本脚本不写死、不回显、不落盘任何凭证。
 * `LOY_API_BASE` 可覆盖基址（默认生产 `https://loyshowdown.com/api`）。
 *
 * 用法（在 desktop/web/packages/web-app 下）：
 *   node --import ./tests/ts-resolve-hook.mjs scripts/publishMechanicsArticles.ts --dry-run
 *   $env:LOY_EMAIL='...'; $env:LOY_PASSWORD='...'; node --import ./tests/ts-resolve-hook.mjs scripts/publishMechanicsArticles.ts
 *
 * ✅ 符合 L3-002（ADR-191）/ Git 安全（凭证零入库）/ L2-004（纯转换逻辑复用已单测模块）
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import axios from 'axios';
import { mdToDeltaJson } from '../src/utils/mdToDelta';

const DEFAULT_API_BASE = 'https://loyshowdown.com/api';
const PUBLIC_SITE_BASE = 'https://loyshowdown.com';
const CATEGORY = 'mechanics';

/** 文章文件 → 标签（标题/摘要从文章自身读取，标签为发布侧元信息；id = 已发布文章锚定 id，
 *  用于「源文件标题改过但线上文章仍是同一篇」时避免重复建文）。 */
const ARTICLE_FILES: { file: string; tags: string[]; id?: string }[] = [
  // 标题历经「公式 v2 → v3 → v4」——必须靠锚定 id 更新，否则标题比对会新建重复文章
  {
    file: '01-damage-calculation.md',
    tags: ['伤害公式', '属性克制', '本系加成', '星级', '培养', '觉醒'],
    id: '54192c55-0c93-4cd4-926c-027174b807d5',
  },
  { file: '02-turn-order-and-resolution.md', tags: ['回合阶段', '行动顺序', '结算顺序'] },
  { file: '03-control-and-stun.md', tags: ['控制', '眩晕', '异常状态'] },
  { file: '04-six-dimension-rating.md', tags: ['六维评级', '技能评分', '精灵评级'], id: '5c99208e-f445-4a71-90f3-82de12465fa9' },
  { file: '05-skill-scoring.md', tags: ['技能评分', '合模比', '应对', '明暗'], id: '99cce20d-eba1-4c51-b40c-cd3502430cfd' },
];

interface PreparedArticle {
  file: string;
  title: string;
  summary: string;
  tags: string[];
  /** 已发布文章锚定 id（可选；存在时更新/跳过均按该 id，不靠标题匹配）。 */
  pinnedId?: string;
  /** Markdown 正文（已剔除标题行与摘要行） */
  markdown: string;
  contentJson: string;
  opCount: number;
  tableRowCount: number;
}

interface AuthResponse {
  access_token: string;
  account?: { id?: string; username?: string };
  player?: { id?: string; username?: string };
}

interface ArticleListPayload {
  articles?: { article_id?: string; id?: string; title?: string }[];
}
interface CreateArticleResponse {
  article_id: string;
  created_at: string;
  /** 服务端返回 `{awarded, balance}` 结构（非纯数字） */
  coin_reward: { awarded?: number; balance?: number } | number;
}

/** 仓库根：scripts → web-app → packages → web → desktop → repo */
const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const ARTICLES_DIR = path.join(REPO_ROOT, 'docs', 'articles', 'mechanics');

/** 解析单篇 Markdown：首行 `# 标题`、`> 摘要：...` 抽出为元信息，其余为正文。 */
function prepareArticle(entry: { file: string; tags: string[]; id?: string }): PreparedArticle {
  const raw = readFileSync(path.join(ARTICLES_DIR, entry.file), 'utf8').replace(/^\uFEFF/, '');
  const lines = raw.split('\n');

  const titleIndex = lines.findIndex((line) => /^#\s+/.test(line));
  if (titleIndex < 0) throw new Error(`${entry.file}：缺少首行 \`# 标题\``);
  const title = lines[titleIndex].replace(/^#\s+/, '').trim();

  const summaryIndex = lines.findIndex((line) => /^>\s*摘要[:：]/.test(line));
  if (summaryIndex < 0) throw new Error(`${entry.file}：缺少 \`> 摘要：\` 行`);
  const summary = lines[summaryIndex].replace(/^>\s*摘要[:：]\s*/, '').trim();

  const body = lines.filter((_, index) => index !== titleIndex && index !== summaryIndex).join('\n').replace(/^\n+/, '').trimEnd();
  if (body === '') throw new Error(`${entry.file}：正文为空`);

  const contentJson = mdToDeltaJson(body);
  const ops = (JSON.parse(contentJson) as { ops: { attributes?: { table?: string } }[] }).ops;
  const tableRowCount = ops.filter((op) => op.attributes?.table === 'row').length;

  return { file: entry.file, title, summary, tags: entry.tags, pinnedId: entry.id, markdown: body, contentJson, opCount: ops.length, tableRowCount };
}

/** API 基址（main() 启动时固化；由 LOY_API_BASE/env 或默认生产地址给出）。 */
let API_BASE = '';

/** 站内路径字符集白名单：单 `/` 开头 + ASCII 路径安全字符（字母数字与 `._~?&=/%:+@-`；
 * 多段路径需 `/`，`%` 仅供 encodeURIComponent 产物；反斜杠/控制字符/空格等一律拒绝）。 */
const API_PATH_SAFE = /^\/[A-Za-z0-9._~?&=/%:+@-]*$/;

/** 请求方法白名单（本脚本只用这三个）。 */
const API_METHODS = new Set(['GET', 'POST', 'PUT']);

/** apiFetch 入参（收窄版 RequestInit：仅保留本脚本实际使用的三字段，
 * 禁任意 RequestInit 表面如 credentials / mode / dispatcher 透传）。 */
interface ApiRequest {
  method?: 'GET' | 'POST' | 'PUT';
  headers?: Record<string, string>;
  body?: string;
}

/**
 * 站内 API 访问（SSRF 防护第三轮收紧，2026-11-03）：入参为**站内路径**，与生产 API 层
 * （src/api/client.ts）同一传输层口径 = axios + 固定 baseURL——axios combineURLs 会剥掉
 * 路径的前导斜杠再拼接，结构上无法表达外部源。四道闸：
 * ① 禁协议相对路径 `//…`——raw fetch 会把 `//host/x` 解析为外部源（第二轮「以 / 开头」
 *    校验的真实绕行口）；
 * ② 路径字符集白名单（拒反斜杠/控制字符/空格等一切 URL 语义逃逸形态；
 *    动态段一律调用方 encodeURIComponent 后入径）；
 * ③ 方法白名单 + 入参类型收窄（不透传任意 RequestInit 如 credentials/mode/dispatcher）；
 * ④ 传输层 axios.request({ baseURL, url })（2026-11-03 用户拍板第三轮加固），
 *    30s 超时（对齐 client.ts），非 2xx 抛错并附状态码与响应片段。
 */
async function apiFetch<T>(path: string, init: ApiRequest = {}): Promise<T> {
  const method = init.method ?? 'GET';
  if (!API_METHODS.has(method)) {
    throw new Error(`拒绝的请求方法：${method}（仅允许 GET/POST/PUT）`);
  }
  if (path.startsWith('//') || !API_PATH_SAFE.test(path)) {
    throw new Error(`拒绝非站内安全路径：${JSON.stringify(path)}`);
  }
  let response;
  try {
    response = await axios.request<string | T>({
      method,
      baseURL: API_BASE,
      url: path,
      headers: init.headers,
      data: init.body,
      timeout: 30000,
      validateStatus: null,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`${method} ${API_BASE}${path} → 网络失败：${msg}`);
  }
  const status = response.status;
  const raw = typeof response.data === 'string' ? response.data : JSON.stringify(response.data ?? {});
  if (status < 200 || status >= 300) {
    throw new Error(`${method} ${API_BASE}${path} → HTTP ${status}：${raw.slice(0, 500)}`);
  }
  return (typeof response.data === 'string' ? (raw === '' ? {} : JSON.parse(raw)) : (response.data ?? {})) as T;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const apiBase = (process.env.LOY_API_BASE ?? DEFAULT_API_BASE).replace(/\/+$/, '');
  API_BASE = apiBase;

  const prepared = ARTICLE_FILES.map(prepareArticle);
  console.log(`[准备] ${prepared.length} 篇（${ARTICLES_DIR}）`);
  for (const article of prepared) {
    console.log(
      `  - ${article.file}\n    标题：${article.title}\n    摘要：${article.summary.length} 字 | Delta ops：${article.opCount} | 表格数据行：${article.tableRowCount}`,
    );
  }

  if (dryRun) {
    console.log('[dry-run] 未发起任何网络请求（凭证也不需要）。');
    return;
  }

  const email = process.env.LOY_EMAIL;
  const password = process.env.LOY_PASSWORD;
  if (!email || !password) {
    throw new Error('缺少环境变量 LOY_EMAIL / LOY_PASSWORD（凭证不写入仓库，请运行时传入）。');
  }

  const auth = await apiFetch<AuthResponse>(`/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!auth.access_token) throw new Error('登录响应缺少 access_token');
  const username = auth.account?.username ?? auth.player?.username ?? '';
  console.log(`[登录] 成功（用户 ${username || '已隐藏'}）`);

  const headers = { 'content-type': 'application/json', authorization: `Bearer ${auth.access_token}` };

  const existing = await apiFetch<ArticleListPayload>(
    `/social/articles?category=${CATEGORY}&page_size=100`,
    { method: 'GET' },
  );
  const existingTitles = new Set((existing.articles ?? []).map((item) => (item.title ?? '').trim()));
  /** 标题 → 文章 id（更新已有文章时按标题定位；列表缺 id 时按关键词搜索结果补）。 */
  const idByTitle = new Map<string, string>();
  for (const item of existing.articles ?? []) {
    const title = (item.title ?? '').trim();
    const id = item.article_id ?? item.id;
    if (title && id) idByTitle.set(title, id);
  }
  console.log(`[去重] ${CATEGORY} 分类现有已发布文章 ${existingTitles.size} 篇`);

  const update = process.argv.includes('--update');
  let created = 0;
  let updated = 0;
  for (const article of prepared) {
    // 全局标题去重（category 列表可能漏掉分类为空的同文；按关键词再核一次精确同名）
    const searched = await apiFetch<ArticleListPayload>(
      `/social/articles?keyword=${encodeURIComponent(article.title)}&page_size=100`,
      { method: 'GET' },
    );
    const duplicateItem = (searched.articles ?? []).find(
      (item) => (item.title ?? '').trim() === article.title,
    );
    const duplicateId =
      article.pinnedId ??
      duplicateItem?.article_id ??
      duplicateItem?.id ??
      idByTitle.get(article.title);
    const duplicate =
      article.pinnedId != null || duplicateItem != null || existingTitles.has(article.title);
    if (duplicate) {
      if (!update) {
        console.log(`[跳过] 已存在同名文章：${article.title}`);
        continue;
      }
      if (!duplicateId) {
        console.log(`[跳过] 已存在但定位不到 id（无法更新）：${article.title}`);
        continue;
      }
      // 动态路径段（服务端回传 / 脚本内 pinnedId）一律 encodeURIComponent 后入径：
      // 中和 `/`、`?`、`#`、`..` 等路径语义字符，并满足 apiFetch 字符集白名单。
      await apiFetch(`/social/articles/${encodeURIComponent(String(duplicateId))}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          title: article.title,
          content_json: article.contentJson,
          summary: article.summary,
          tags: article.tags,
          is_published: true,
          category: CATEGORY,
        }),
      });
      updated += 1;
      console.log(
        `[更新] ${article.title}\n    id=${duplicateId} | ${PUBLIC_SITE_BASE}/app/articles/${duplicateId}`,
      );
      continue;
    }
    const result = await apiFetch<CreateArticleResponse>(`/social/articles`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: article.title,
        content_json: article.contentJson,
        summary: article.summary,
        tags: article.tags,
        is_published: true,
        category: CATEGORY,
        cover_url: null,
      }),
    });
    created += 1;
    existingTitles.add(article.title);
    const reward = typeof result.coin_reward === 'number' ? result.coin_reward : (result.coin_reward?.awarded ?? 0);
    console.log(
      `[发布] ${article.title}\n    id=${result.article_id} | +${reward} 币 | ${PUBLIC_SITE_BASE}/app/articles/${result.article_id}`,
    );
  }
  console.log(`[完成] 新建 ${created} 篇，更新 ${updated} 篇，跳过 ${prepared.length - created - updated} 篇。`);
}

main().catch((error: unknown) => {
  console.error(`[失败] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
