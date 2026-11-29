/**
 * 消息域持久化（ADR-047 O-8 · 保持原 localStorage 契约不变）
 *
 * 当前实际实现效果：
 * - 存储 key 仍为原单例的 `loy.messages.v1`（老用户已有数据无迁移、直接续读）；
 * - 读取（loadSlice）：与原 `load()` 的 `{ ...seed, ...stored }` 顶层浅合并逐键等价——
 *   存储中存在该顶层键 → 整键采用存储值；缺失 → 回退种子切片；解析失败整体回退种子；
 * - 写入（persistAll）：任一 store 的持久化切片变更后调用，按注册表汇总**全部十个切片**
 *   整体覆写（与原 update() 每次全量 JSON.stringify(state) 的写入形态一致——任意一次
 *   更新后全部切片（含未触碰的种子切片）同样落盘冻结）。
 * - 分片注册：四个 message 系 store 创建后各自 registerMessageSlice 自己的切片 getter；
 *   本模块不 import 任何 store（防循环），只持 getter 引用。
 *
 * ✅ 符合 L1-008（存储 key 集中）、L1-016（持久化逻辑单一出处）
 */
import type { MessageState } from './messageTypes';

/** 与原 messageStore 单例一致的存储键（老数据无缝续读，禁止改动） */
const KEY = 'loy.messages.v1';

type SliceKey = keyof MessageState;

/** 已注册切片 getter（key → 从所属 store 取当前切片值） */
const sliceGetters = new Map<SliceKey, () => MessageState[SliceKey]>();

/** store 创建后注册自己的持久化切片（persistAll 汇总写入） */
export function registerMessageSlice<K extends SliceKey>(key: K, get: () => MessageState[K]): void {
  sliceGetters.set(key, get as () => MessageState[K]);
}

/** 读取顶层切片：存储有该键 → 用存储值（整键浅合并语义，等价原 {...seed, ...stored}）；否则种子 */
export function loadSlice<K extends SliceKey>(key: K, seed: MessageState[K]): MessageState[K] {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MessageState>;
      if (parsed && key in parsed) return parsed[key] as MessageState[K];
    }
  } catch {
    // 忽略损坏的本地存储，回退种子（与原 load() 一致）
  }
  return seed;
}

/** 全量落盘：汇总所有已注册切片整体覆写（等价原 update() 的全量持久化形态） */
export function persistAll(): void {
  try {
    const obj: Record<string, unknown> = {};
    for (const [key, get] of sliceGetters) {
      obj[key] = get();
    }
    localStorage.setItem(KEY, JSON.stringify(obj));
  } catch {
    // 存储满等异常静默忽略（数据不持久化不影响本次会话，与原 persist() 一致）
  }
}
