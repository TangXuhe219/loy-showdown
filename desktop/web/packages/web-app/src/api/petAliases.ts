/**
 * 精灵别名 API（ADR-129 · 对齐服务端 `routes/pet_aliases.rs`）。
 *
 * | 端点 | 鉴权 | 用途 |
 * |---|---|---|
 * | `GET /api/aliases` | 公开（自动带 token 时附本人 personal 指认） | 客户端别名缓存 |
 * | `POST /api/alias` | **需登录** | 搜索未命中时用户指认（登录门槛为用户拍板） |
 * | `POST /api/search/miss` | 公开 | 未命中台账（fire-and-forget，服务端恒 204，不含用户身份） |
 *
 * 令牌由 `client` 请求拦截器自动附带（有则带、无则匿名）。
 *
 * ✅ 符合 L1-002（API 层收口）、L1-013（网络统一经 API 层）
 */
import client from './client';

/** 别名条目（服务端 camelCase 契约；`status` = active / disputed，`scope` = global / personal） */
export interface PetAliasEntry {
  alias: string;
  pokedexNo: number;
  petName: string;
  formId: number;
  status: string;
  hitCount: number;
  scope: string;
}

/** 别名清单快照 */
export interface PetAliasSnapshot {
  version: string;
  aliases: PetAliasEntry[];
  mine: PetAliasEntry[];
}

function mapEntries(raw: unknown): PetAliasEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => item as Record<string, unknown>)
    .filter((item) => typeof item.alias === 'string' && item.alias.length > 0)
    .map((item) => ({
      alias: String(item.alias),
      pokedexNo: Number(item.pokedexNo ?? 0),
      petName: String(item.petName ?? ''),
      formId: Number(item.formId ?? 0),
      status: String(item.status ?? 'active'),
      hitCount: Number(item.hitCount ?? 0),
      scope: String(item.scope ?? 'global'),
    }));
}

/** 拉取别名清单（公开；登录时附本人指认）。失败抛错，由调用方静默处理。 */
export async function fetchPetAliases(): Promise<PetAliasSnapshot> {
  const resp = await client.get('/aliases', { timeout: 10000 });
  const data = resp.data ?? {};
  return {
    version: String(data.version ?? ''),
    aliases: mapEntries(data.aliases),
    mine: mapEntries(data.mine),
  };
}

/** 指认提交结果（`error` 为服务端错误码：target_unknown / alias_too_long / moderation_blocked / empty / rate_limited / store_failed） */
export interface SubmitPetAliasResult {
  ok: boolean;
  error?: string;
  alias?: string;
  petName?: string;
  pokedexNo?: number;
  formId?: number;
  promoted?: boolean;
  disputed?: boolean;
}

/** 提交指认（需登录；服务端校验靶存在性 + 长度 + 内容安全 + 频率） */
export async function submitPetAlias(params: {
  alias: string;
  petName: string;
  formName?: string | null;
}): Promise<SubmitPetAliasResult> {
  try {
    const resp = await client.post(
      '/alias',
      {
        alias: params.alias,
        pet_name: params.petName,
        ...(params.formName ? { form_name: params.formName } : {}),
      },
      { timeout: 10000 },
    );
    const data = resp.data ?? {};
    return {
      ok: true,
      alias: String(data.alias ?? params.alias),
      petName: String(data.petName ?? params.petName),
      pokedexNo: Number(data.pokedexNo ?? 0),
      formId: Number(data.formId ?? 0),
      promoted: Boolean(data.promoted),
      disputed: Boolean(data.disputed),
    };
  } catch (err) {
    const code =
      (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'network';
    return { ok: false, error: code };
  }
}

/** 上报未命中查询词（fire-and-forget；服务端恒 204，失败静默） */
export async function reportSearchMiss(query: string): Promise<void> {
  try {
    await client.post('/search/miss', { query }, { timeout: 5000 });
  } catch {
    // 台账失败不影响搜索
  }
}
