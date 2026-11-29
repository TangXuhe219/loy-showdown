/**
 * 精灵别名客户端缓存（ADR-129）：把服务端 `pet_alias_v2` 的全局共识 + 本人指认
 * 变成**本地可同步消费**的索引，供统一搜索核心做「零命中别名兜底」与未命中态指认。
 *
 * # 数据流
 * ```
 * GET /api/aliases  → {version, aliases[global], mine[personal]}
 *   → 本地索引（pokedexNo / 规范名 → 别名[]）+ localStorage 持久化（离线可用）
 *   → 搜索：filterItemsWithAlias(..., aliasFieldsOf: aliasesForPet)
 *   → 指认：submitPetAlias() 成功后**立即并入本地索引**（个人口径即时生效）
 *   → 他票达标后服务端广播 {type:'pet_alias'} → 本模块重拉刷新
 * ```
 *
 * # 关键口径（ADR-129）
 * - **并集消费**：全局 `active` + 本人 personal 都进索引（冲突时两端都命中、如实呈现）；
 * - **`disputed` 全局行不参与匹配**（冲突冻结：谁也不许把俗称硬塞给全站），但登记进
 *   [`isAliasDisputed`] 供 UI 提示「社区对该俗称有分歧」；
 * - `version` 指纹不变则跳过重建（幂等）；并发拉取合并为一次请求；
 * - 未命中上报**每会话每查询词一次**，只上报查询词本体（无用户身份）。
 *
 * ✅ 符合 L1-016（兜底规则在搜索核心、缓存规则在此处，各一处实现）、L1-019（共识口径见 ADR-129 / DBT-DATA-030）
 */
import {
  fetchPetAliases,
  reportSearchMiss as reportSearchMissApi,
  submitPetAlias as submitPetAliasApi,
  type PetAliasEntry,
} from '../api/petAliases';
import { getAccessToken, useAuthStore } from '../stores/authStore';

/** 推导索引：`pokedexNo` / 规范名 → 别名数组；disputed 别名单列（不参与匹配） */
interface AliasIndex {
  byPokedexNo: Map<number, string[]>;
  byName: Map<string, string[]>;
  disputed: Set<string>;
}

const STORAGE_KEY = 'loyshowdown_pet_alias_cache.v1';

let globalEntries: PetAliasEntry[] = [];
let mineEntries: PetAliasEntry[] = [];
let version = '';
let index: AliasIndex = { byPokedexNo: new Map(), byName: new Map(), disputed: new Set() };
let restored = false;
let inflight: Promise<void> | null = null;
let authBound = false;
/** 上次已应用的清单签名（`version` + 本人指认摘要）：**必须含 mine**——
 * 服务端 `version` 只覆盖全局行，登录/登出只改 `mine`，只比 version 会漏掉本人指认（ADR-129 补丁） */
let lastSignature = '';
const listeners = new Set<() => void>();
/** 已上报未命中的查询词（会话内去重，避免每次输入都打服务端） */
const reportedMisses = new Set<string>();

/** 规范名归一（与服务端 `normalize_pet_name` 同口径子集：去空白与零宽） */
function normName(name: string): string {
  return name.replace(/[\u200b-\u200f\ufeff\u00a0\s]/g, '');
}

function rebuild(): void {
  const next: AliasIndex = { byPokedexNo: new Map(), byName: new Map(), disputed: new Set() };
  const push = (entry: PetAliasEntry, applyToMatching: boolean) => {
    if (!entry.alias) return;
    if (!applyToMatching) {
      next.disputed.add(entry.alias);
      return;
    }
    if (entry.pokedexNo > 0) {
      const list = next.byPokedexNo.get(entry.pokedexNo) ?? [];
      if (!list.includes(entry.alias)) list.push(entry.alias);
      next.byPokedexNo.set(entry.pokedexNo, list);
    }
    const key = normName(entry.petName);
    if (key) {
      const list = next.byName.get(key) ?? [];
      if (!list.includes(entry.alias)) list.push(entry.alias);
      next.byName.set(key, list);
    }
  };
  for (const entry of globalEntries) push(entry, entry.status !== 'disputed');
  for (const entry of mineEntries) push(entry, true);
  index = next;
}

function persist(): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version, global: globalEntries, mine: mineEntries }),
    );
  } catch {
    // 存储不可用（隐私模式/配额）→ 仅内存生效，不阻断搜索
  }
}

function restore(): void {
  if (restored) return;
  restored = true;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as {
      version?: string;
      global?: PetAliasEntry[];
      mine?: PetAliasEntry[];
    };
    version = parsed.version ?? '';
    globalEntries = Array.isArray(parsed.global) ? parsed.global : [];
    mineEntries = Array.isArray(parsed.mine) ? parsed.mine : [];
    rebuild();
  } catch {
    // 缓存损坏 → 视为空，下一次拉取覆盖
  }
}

function notify(): void {
  for (const fn of listeners) fn();
}

/** 订阅别名索引变化（React 侧据此触发重搜） */
export function subscribePetAliases(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 当前版本指纹（调试/日志用） */
export function petAliasVersion(): string {
  return version;
}

/**
 * 拉取并重建索引（幂等：清单签名未变则跳过；并发调用合并）。
 * 失败静默（别名是增强，不阻断搜索）；离线时沿用 localStorage 快照。
 */
export function loadPetAliases(force = false): Promise<void> {
  restore();
  bindAuthRefresh();
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const snapshot = await fetchPetAliases();
      // 签名含 `mine` 摘要：登录/换号/登出后本人指认变化也能被识别（服务端 version 只覆盖全局行）
      const signature = `${snapshot.version}|${mineSignature(snapshot.mine)}`;
      if (!force && signature === lastSignature) return;
      version = snapshot.version;
      globalEntries = snapshot.aliases;
      mineEntries = snapshot.mine;
      lastSignature = signature;
      rebuild();
      persist();
      notify();
    } catch {
      // 网络失败：保留现有索引（含本地快照）
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** 本人指认摘要（顺序无关） */
function mineSignature(mine: PetAliasEntry[]): string {
  return mine
    .map((m) => `${m.alias}>${m.petName}`)
    .sort()
    .join(',');
}

/** 登录态变化（登录 / 换号 / 登出）→ 强制重拉拿本人指认（一次性绑定） */
function bindAuthRefresh(): void {
  if (authBound) return;
  authBound = true;
  let lastAccount = useAuthStore.getState().account?.id ?? null;
  useAuthStore.subscribe((state) => {
    const account = state.account?.id ?? null;
    if (account === lastAccount) return;
    lastAccount = account;
    void loadPetAliases(true);
  });
}

/**
 * 某只精灵的别名列表（搜索兜底字段；无别名 → 空数组）。
 * 按 `pokedexNo` 与规范名两条路径查（图鉴家族侧两者都有）。
 */
export function aliasesForPet(pet: {
  pokedexNo?: number | null;
  petName?: string | null;
  name?: string | null;
}): readonly string[] {
  restore();
  const out: string[] = [];
  const no = pet.pokedexNo ?? null;
  if (no != null) {
    const list = index.byPokedexNo.get(no);
    if (list) out.push(...list);
  }
  for (const candidate of [pet.petName, pet.name]) {
    if (!candidate) continue;
    const list = index.byName.get(normName(candidate));
    if (!list) continue;
    for (const alias of list) if (!out.includes(alias)) out.push(alias);
  }
  return out;
}

/** 该别名是否存在社区分歧（UI 提示用；不参与匹配） */
export function isAliasDisputed(alias: string): boolean {
  restore();
  return index.disputed.has(alias);
}

/** 指认结果（供 UI 文案：晋升/冲突/失败原因） */
export interface AliasSubmitOutcome {
  ok: boolean;
  promoted?: boolean;
  disputed?: boolean;
  petName?: string;
  error?: string;
}

/**
 * 提交一条指认（**需登录**，ADR-129 D1）。
 * 成功后**立即并入本地索引**（个人口径即时生效，不等下一次拉取）；
 * 服务端已晋升/冻结时随后重拉拿全局最新。
 */
export async function submitPetAlias(params: {
  alias: string;
  petName: string;
  formName?: string | null;
}): Promise<AliasSubmitOutcome> {
  restore();
  if (!getAccessToken()) return { ok: false, error: 'login_required' };
  const result = await submitPetAliasApi(params);
  if (!result.ok) return { ok: false, error: result.error };
  const entry: PetAliasEntry = {
    alias: result.alias ?? params.alias,
    pokedexNo: result.pokedexNo ?? 0,
    petName: result.petName ?? params.petName,
    formId: result.formId ?? 0,
    status: 'active',
    hitCount: 0,
    scope: 'personal',
  };
  mineEntries = [...mineEntries.filter((e) => e.alias !== entry.alias), entry];
  rebuild();
  persist();
  notify();
  if (result.promoted || result.disputed) void loadPetAliases(true);
  return { ok: true, promoted: result.promoted, disputed: result.disputed, petName: entry.petName };
}

/** 上报未命中查询词（每会话每词一次；fire-and-forget，无用户身份） */
export function reportSearchMiss(query: string): void {
  const key = normName(query);
  if (!key || reportedMisses.has(key)) return;
  reportedMisses.add(key);
  void reportSearchMissApi(query);
}

/** 测试用：重置内存态（不影响 localStorage 快照） */
export function __resetPetAliasStoreForTests(): void {
  globalEntries = [];
  mineEntries = [];
  version = '';
  lastSignature = '';
  index = { byPokedexNo: new Map(), byName: new Map(), disputed: new Set() };
  restored = true;
  inflight = null;
  reportedMisses.clear();
  listeners.clear();
}

/** 测试用：直接灌入条目（跳过网络） */
export function __seedPetAliasStoreForTests(entries: {
  global?: PetAliasEntry[];
  mine?: PetAliasEntry[];
  version?: string;
}): void {
  restored = true;
  globalEntries = entries.global ?? [];
  mineEntries = entries.mine ?? [];
  version = entries.version ?? 'test';
  rebuild();
}
