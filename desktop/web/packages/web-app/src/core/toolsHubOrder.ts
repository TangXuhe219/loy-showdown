/**
 * 工具页入口顺序纯逻辑（ADR-386）
 *
 * 实际实现效果：
 * - `sanitizeToolsHubOrder`：丢弃未知 id / 重复 id / 非字符串，空结果 → null；
 * - `resolveToolsHubOrder`：自定义 > 服务端推荐 > 静态基线；缺失的已知入口按基线顺序补末尾
 *   （新入口上线零迁移：老的自定义顺序不会「吃掉」新入口）。
 *
 * ✅ 符合 L1-003（纯函数，无 UI / IO）、L1-016（三处消费同一解析）
 */
import {
  TOOLS_HUB_DEFAULT_ORDER,
  TOOLS_HUB_IDS,
  type ToolsHubEntryId,
} from '../config/toolsHub.generated';

const KNOWN_IDS = new Set<string>(TOOLS_HUB_IDS);

/** 清洗任意输入为合法的入口 id 数组；无有效项 → null */
export function sanitizeToolsHubOrder(value: unknown): ToolsHubEntryId[] | null {
  if (!Array.isArray(value)) return null;
  const out: ToolsHubEntryId[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== 'string' || !KNOWN_IDS.has(raw) || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw as ToolsHubEntryId);
  }
  return out.length > 0 ? out : null;
}

/** 解析最终展示顺序：自定义 → 服务端推荐 → 基线；缺失项按基线顺序补末尾 */
export function resolveToolsHubOrder(custom: unknown, remote: unknown): ToolsHubEntryId[] {
  const base =
    sanitizeToolsHubOrder(custom) ??
    sanitizeToolsHubOrder(remote) ??
    [...TOOLS_HUB_DEFAULT_ORDER];
  const result = base.slice();
  for (const id of TOOLS_HUB_DEFAULT_ORDER) {
    if (!result.includes(id)) result.push(id);
  }
  return result;
}

/** remove + insert 平移语义（与各页既有 onReorder 口径一致） */
export function moveToolsHubEntry(
  order: readonly ToolsHubEntryId[],
  from: number,
  to: number,
): ToolsHubEntryId[] {
  if (from === to || from < 0 || to < 0 || from >= order.length || to >= order.length) {
    return order.slice();
  }
  const next = order.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}
