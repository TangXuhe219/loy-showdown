/**
 * 可选种子文件运行时热更（ADR-207 · 2026-10-28）。
 *
 * 闭环：GET `{apiBase}/seed/{file}`（公开只读）→ 带本地 ETag 走 `If-None-Match`
 * （未变 304 空体，常态零流量）→ 200 则校验并原子落盘 `data_dir/seed_cache/`
 * → 注册 `seedDataSource` 覆盖层，后续读取走缓存、失败回退打包副本。
 *
 * 与 `assistantTemplateUpdater`（phash 模板热更）同构：24h 节流 + 静默容错 +
 * 半套不落盘。差异：本通道**不要求登录态**（公开只读数据），网关地址就绪即可。
 *
 * 生效语义与 ADR-116 整包热更一致：本次启动下载、下次读取生效；已加载的模块
 * 由 `resetTrainingReferenceCache()` 显式丢弃缓存后立即生效。
 *
 * ✅ 符合 L1-013（网络/磁盘 IO 收敛 Tauri command + 单一 fetch 入口）
 * ✅ 符合 L1-016（覆盖层注入，Web/Windows 共享源码不分叉）
 */
import { invoke } from '@tauri-apps/api/core';
import { loadBundledSeedJsonOptional, registerSeedJsonOverride } from '@web/data/seedDataSource';
import { resetTrainingReferenceCache } from '@web/data/trainingReference';
import { getGatewayApiBase } from './gatewayConfig';

/** 与 Rust `SEED_CACHE_FILES` / 服务端 `ALLOWED_SEED_FILES` 同名单（ADR-207 §3）。
 *
 * ADR-212：`skill_id_alias.json` = 技能/特性 id→名权威表，桌面与 Android **共读同一份**
 * （pak 基线 ∪ overrides）；单文件热更避免为一条新名重打安装包/发数据包版本。
 */
const SEED_FILES = ['training_reference.json', 'skill_id_alias.json'] as const;

const KEY_LAST_CHECK_MS = 'loy.seedFile.lastCheckMs';
const KEY_ETAG_PREFIX = 'loy.seedFile.etag.';
/** 节流 24h：源数据月级修订，日级检查已足够且成本可忽略（304 空体）。 */
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface SeedFileUpdateResult {
  applied: boolean;
  files: string[];
  reason?: string;
}

function readLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // 存储不可用（隐私模式等）→ 不阻断热更，只是每次都重下。
  }
}

/** 结构闸：只接受形态表存在的 JSON，防半截/错误页面落盘污染消费面。 */
function looksLikeTrainingReference(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const forms = (value as { forms?: unknown }).forms;
  return !!forms && typeof forms === 'object' && Object.keys(forms as object).length > 0;
}

const VALIDATORS: Record<string, (value: unknown) => boolean> = {
  'training_reference.json': looksLikeTrainingReference,
  // ADR-212：别名表结构闸——`aliases` 必须是非空对象（半截/错误页不落盘）。
  'skill_id_alias.json': (value) => {
    if (!value || typeof value !== 'object') return false;
    const aliases = (value as { aliases?: unknown }).aliases;
    return !!aliases && typeof aliases === 'object' && Object.keys(aliases as object).length > 0;
  },
};

/**
 * 注册覆盖层：读取本地热更缓存；无缓存（首启/未下发）返回 null → 调用方回退打包副本。
 * 幂等，可重复调用。
 *
 * ★ ADR-356（2026-11-18 局20 实机）：**缓存不再无条件优先**——旧实现本地 seed_cache
 * 一旦落盘就永久压住打包副本。局20 实锤：`skill_id_alias.json` 缓存是 2026-10-20
 * schema 2，把 7020420 映成「噩梦纠缠」，而打包副本（schema 3 / 2026-11-10）与游戏
 * `SKILL_CONF` 都是「冲撞」⇒ 面板显示错技名、用户被迫手工纠正。现两文件比
 * `schema`/`updated`，**较新者生效**；缓存更旧时留一条诊断，并在下次远端检查时覆盖。
 */
export function registerSeedFileOverrides(): void {
  for (const fileName of SEED_FILES) {
    registerSeedJsonOverride(fileName, async () => {
      const raw = await invoke<string | null>('read_seed_cache', { fileName });
      const cached = (() => {
        if (!raw) return null;
        try {
          return JSON.parse(raw) as unknown;
        } catch {
          return null;
        }
      })();
      const bundled = await loadBundledSeedJsonOptional<unknown>(fileName).catch(() => null);
      if (!cached) return bundled;
      if (!bundled) return cached;
      const newer = whichIsNewer(bundled, cached);
      // whichIsNewer(a=bundled, b=cached)：'a' = 打包副本更新，'b' = 缓存更新。
      if (newer === 'b') return cached;
      if (newer === 'a') {
        console.warn(
          `[seedFileUpdater] ${fileName} 本地热更缓存落后于打包副本（schema ${metaOf(cached)?.schema ?? '?'}/${metaOf(cached)?.updated ?? '?'} < 打包 ${metaOf(bundled)?.schema ?? '?'}/${metaOf(bundled)?.updated ?? '?'}）⇒ 采用打包副本`,
        );
        return bundled;
      }
      return cached; // 无法判新旧 ⇒ 保持旧行为（缓存优先）
    });
  }
}

/** 种子文件元信息（两份表都带 schema/updated；缺失返回 null）。 */
function metaOf(v: unknown): { schema: number; updated: string } | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as { schema?: unknown; updated?: unknown };
  const schema = typeof o.schema === 'number' ? o.schema : 0;
  const updated = typeof o.updated === 'string' ? o.updated : '';
  if (schema === 0 && !updated) return null;
  return { schema, updated };
}

/** 新判定：schema 高者新；同 schema 按 `updated` 字符串（ISO 形，可直接字典序）。 */
function whichIsNewer(a: unknown, b: unknown): 'a' | 'b' | 'unknown' {
  const ma = metaOf(a);
  const mb = metaOf(b);
  if (!ma || !mb) return 'unknown';
  if (ma.schema !== mb.schema) return ma.schema > mb.schema ? 'a' : 'b';
  if (ma.updated !== mb.updated) return ma.updated > mb.updated ? 'a' : 'b';
  return 'unknown';
}

/**
 * 检查并应用远端种子文件（静默容错：任何失败返回 applied=false + reason，不抛出）。
 *
 * @param force 跳过节流窗（诊断/手动触发用）
 */
export async function checkAndApplySeedFiles(force = false): Promise<SeedFileUpdateResult> {
  const now = Date.now();
  const last = Number.parseInt(readLocal(KEY_LAST_CHECK_MS) ?? '0', 10) || 0;
  if (!force && now - last < CHECK_INTERVAL_MS) {
    return { applied: false, files: [], reason: '节流窗内（24h）' };
  }

  const apiBase = getGatewayApiBase();
  // 网关地址可能晚于后台引导加载完成：此时不写节流戳，避免白烧 24h 窗口。
  if (!apiBase) return { applied: false, files: [], reason: '网关未配置' };
  writeLocal(KEY_LAST_CHECK_MS, String(now));

  const applied: string[] = [];
  const reasons: string[] = [];
  for (const fileName of SEED_FILES) {
    const url = `${apiBase}/seed/${encodeURIComponent(fileName)}`;
    try {
      const etag = readLocal(`${KEY_ETAG_PREFIX}${fileName}`);
      const headers: Record<string, string> = {};
      if (etag) headers['If-None-Match'] = etag;
      const res = await fetch(url, { headers });
      if (res.status === 304) {
        continue;
      }
      if (!res.ok) {
        reasons.push(`${fileName}: HTTP ${res.status}`);
        continue;
      }
      const text = await res.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        reasons.push(`${fileName}: 响应非 JSON`);
        continue;
      }
      if (!VALIDATORS[fileName]?.(parsed)) {
        reasons.push(`${fileName}: 结构校验未过（保留旧缓存）`);
        continue;
      }
      await invoke('save_seed_cache', { fileName, content: text });
      const newEtag = res.headers.get('etag');
      if (newEtag) writeLocal(`${KEY_ETAG_PREFIX}${fileName}`, newEtag);
      applied.push(fileName);
    } catch (err) {
      reasons.push(`${fileName}: ${String(err)}`);
    }
  }

  if (applied.length > 0) {
    // 覆盖层已在启动时注册；此处只需丢弃已加载的进程内缓存。
    resetTrainingReferenceCache();
    console.info('[seedFileUpdater] 已应用热更种子文件:', applied.join(', '));
  }
  return {
    applied: applied.length > 0,
    files: applied,
    reason: reasons.length > 0 ? reasons.join('; ') : undefined,
  };
}

/** 清节流窗（诊断/手动重试）。 */
export function resetSeedFileThrottle(): void {
  writeLocal(KEY_LAST_CHECK_MS, null);
}
