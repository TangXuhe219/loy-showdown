/**
 * 玩家行为经验记录持久化（P0-6 对手建模 · Web 侧；对齐 Android
 * `BattleHistoryRepository` 的 experience 段与 FFI `load_experience_records` /
 * `export_experience_records` 契约）。
 *
 * 契约 = `[{context_key, action_key, timestamp}, ...]`（Rust `OpponentActionRecord`
 * serde 形态）。**本模块只做不透明 JSON 追加/截取，不解析结构**——结构契约由
 * Rust 引擎持有（与 Android 同口径）。
 *
 * 用途：Standard/Elite 档 AI 以 `MixedOpponentSampler` 按玩家历史行为分布采样，
 * 令本地 AI 逐步适应该玩家的出招习惯。
 */
import { safeStorage } from '../utils/safeStorage';

const STORAGE_KEY = 'loy.experience.v1';
/** 保留上限（防止 localStorage 无限膨胀；与 Android MAX_EXPERIENCE_RECORDS 同量级）。 */
const MAX_RECORDS = 5000;
/** 加载条数上限（取最新 N 条；对齐 Android EXPERIENCE_LOAD_LIMIT）。 */
const LOAD_LIMIT = 2000;

/** 读取最近 N 条行为记录（JSON 数组字符串；无记录/损坏 → "[]"）。 */
export function loadExperienceRecords(limit: number = LOAD_LIMIT): string {
  const raw = safeStorage.getItem(STORAGE_KEY);
  if (!raw) return '[]';
  try {
    const arr = JSON.parse(raw) as unknown[];
    if (!Array.isArray(arr)) return '[]';
    const start = Math.max(0, arr.length - limit);
    return JSON.stringify(arr.slice(start));
  } catch {
    return '[]';
  }
}

/** 读取全量行为记录（全局先验聚合源；无记录 → "[]"）。 */
export function loadAllExperienceRecords(): string {
  return safeStorage.getItem(STORAGE_KEY) ?? '[]';
}

/**
 * 追加本局导出的行为记录（对局结束时调用一次；Rust 侧 take 语义保证不重复）。
 *
 * [recordsJson]：`export_experience_records()` 返回值（空串/空数组忽略）。
 */
export function appendExperienceRecords(recordsJson: string): void {
  if (!recordsJson || recordsJson === '[]') return;
  let incoming: unknown[];
  try {
    incoming = JSON.parse(recordsJson) as unknown[];
  } catch {
    return;
  }
  if (!Array.isArray(incoming) || incoming.length === 0) return;

  let existing: unknown[] = [];
  const raw = safeStorage.getItem(STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown[];
      if (Array.isArray(parsed)) existing = parsed;
    } catch {
      existing = [];
    }
  }
  const merged = existing.concat(incoming);
  const capped = merged.length > MAX_RECORDS ? merged.slice(merged.length - MAX_RECORDS) : merged;
  safeStorage.setItem(STORAGE_KEY, JSON.stringify(capped));
}

/** 测试/调试：清空记录。 */
export function clearExperienceRecords(): void {
  safeStorage.removeItem(STORAGE_KEY);
}
