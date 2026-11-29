/**
 * 悬浮助手 · 敌方技能携带率（ADR-206 D7 第一级：本服真实数据）。
 *
 * 数据源 = `GET /analytics/pet-skill-usage?pet_name=…`（ADR-206 S1/E10，按 ADR-176 账号归一）。
 *
 * 三级降级链（D7 拍板）：
 * 1. **本服真实统计**（本模块）——仅当服务端 `sample_sufficient=true` 时消费；
 * 2. BWIKI PVP 携带率（`usageSkillsBySide`，主窗已算）；
 * 3. 学习面（引擎注入面原序）。
 *
 * 设计：
 * - **不阻塞对局**：`ensureSkillUsage` 有超时（默认 1.2s），失败/超时返回 null 不重试；
 * - 缓存 6 小时（按精灵名），失败**不写空缓存**（防一次网络抖动固化成「没有数据」）；
 * - 阈值以下**不下发百分比**：服务端 `sample_sufficient=false` 时本模块返回
 *   `{ sufficient:false }`，调用方必须回落到 BWIKI 参考（L1-019：阈值以下百分比
 *   比「没有」更误导）；
 * - 仅主窗调用（浮窗无网络桥，纯视图）。
 *
 * ✅ 符合 L1-013（IO 收口数据层）、L1-019（先验透明 + 闸值诚实）
 */
import { petSkillUsageApi, type PetSkillUsageEntry } from '@web/api/analytics';
import { diagLog } from './assistantCapture';

export interface SkillUsageSnapshot {
  petName: string;
  sufficient: boolean;
  accounts: number;
  /** 按 share 降序（服务端已排序）；`sufficient=false` 时调用方不得展示百分比。 */
  entries: PetSkillUsageEntry[];
  fetchedAt: number;
}

export interface SkillUsageResult {
  snapshot: SkillUsageSnapshot | null;
  source: 'network' | 'cache' | 'stale-cache' | 'none';
}

const CACHE_PREFIX = 'loy.assistant.skillUsage.v1.';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 1200;
/** 负缓存（失败后冷却），防每回合重试打满请求。 */
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;

const memory = new Map<string, SkillUsageSnapshot>();
const lastFailureAt = new Map<string, number>();
const inflight = new Map<string, Promise<SkillUsageResult>>();

function readCache(petName: string): SkillUsageSnapshot | null {
  const hit = memory.get(petName);
  if (hit) return hit;
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + petName);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SkillUsageSnapshot;
    if (!parsed || typeof parsed.fetchedAt !== 'number') return null;
    memory.set(petName, parsed);
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(snap: SkillUsageSnapshot): void {
  memory.set(snap.petName, snap);
  try {
    localStorage.setItem(CACHE_PREFIX + snap.petName, JSON.stringify(snap));
  } catch {
    /* 存储不可用：仅内存缓存 */
  }
}

/**
 * 取某只精灵的技能携带率（带缓存/超时/失败冷却；永不抛异常）。
 *
 * @param petName 精灵名（图鉴名，与协议名单同名域）
 * @param maxWaitMs 超时（超时返回 stale-cache 或 none；不取消在飞请求）
 */
export async function ensureSkillUsage(
  petName: string,
  maxWaitMs = DEFAULT_TIMEOUT_MS,
): Promise<SkillUsageResult> {
  const name = petName.trim();
  if (!name) return { snapshot: null, source: 'none' };
  const cached = readCache(name);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { snapshot: cached, source: 'cache' };
  }
  const failedAt = lastFailureAt.get(name) ?? 0;
  if (Date.now() - failedAt < FAILURE_COOLDOWN_MS) {
    return { snapshot: cached, source: cached ? 'stale-cache' : 'none' };
  }
  let pending = inflight.get(name);
  if (!pending) {
    pending = (async (): Promise<SkillUsageResult> => {
      try {
        const resp = await Promise.race([
          petSkillUsageApi.get(name),
          new Promise<null>((resolve) => {
            setTimeout(() => resolve(null), maxWaitMs);
          }),
        ]);
        if (!resp) {
          lastFailureAt.set(name, Date.now());
          return { snapshot: cached, source: cached ? 'stale-cache' : 'none' };
        }
        const snap: SkillUsageSnapshot = {
          petName: name,
          sufficient: resp.sample_sufficient === true,
          accounts: typeof resp.accounts === 'number' ? resp.accounts : 0,
          entries: Array.isArray(resp.entries)
            ? resp.entries
                .filter((e) => typeof e.skill_name === 'string' && e.skill_name.length > 0)
                .slice()
                .sort((a, b) => (b.share ?? 0) - (a.share ?? 0))
            : [],
          fetchedAt: Date.now(),
        };
        writeCache(snap);
        diagLog(
          'panel',
          `技能携带率就绪：${name} sufficient=${snap.sufficient} accounts=${snap.accounts} skills=${snap.entries.length}`,
        );
        return { snapshot: snap, source: 'network' };
      } catch {
        lastFailureAt.set(name, Date.now());
        return { snapshot: cached, source: cached ? 'stale-cache' : 'none' };
      } finally {
        inflight.delete(name);
      }
    })();
    inflight.set(name, pending);
  }
  return pending;
}

/** 会话边界清理（内存缓存保留：跨局同一精灵的携带率仍然有效）。 */
export function resetSkillUsageFailures(): void {
  lastFailureAt.clear();
}
