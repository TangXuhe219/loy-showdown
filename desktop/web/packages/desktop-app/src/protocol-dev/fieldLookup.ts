// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 字段反查（ADR-323）：给定 proto 区绝对偏移，找覆盖它的**最深层**字段。
 *
 * 用途：点 hexdump 任意字节 → 选中字段三栏表对应行。区间口径与 Rust `pb_tree` 一致：
 * - 字段总跨度 = `[offset, offset + size)`（tag + 长度前缀 + 值）；
 * - 值载荷 = `[valueOffset, valueOffset + valueSize)`（未提供时回退总跨度）。
 *
 * 只在「偏移落在节点跨度内」时下钻子节点；tag/长度前缀字节也能选中本字段（不下钻）。
 */
import type { PbNode, PbTree } from './types';

export function nodeValueRange(node: PbNode): { offset: number; size: number } {
  return {
    offset: node.valueOffset ?? node.offset,
    size: node.valueSize ?? node.size,
  };
}

function inSpan(node: PbNode, offset: number): boolean {
  return offset >= node.offset && offset < node.offset + node.size;
}

export function findFieldAt(tree: PbTree, offset: number): PbNode | null {
  const found: { node: PbNode | null; depth: number } = { node: null, depth: -1 };

  const walk = (nodes: PbNode[], depth: number): void => {
    for (const node of nodes) {
      if (!inSpan(node, offset)) continue;
      if (depth >= found.depth) {
        found.node = node;
        found.depth = depth;
      }
      if (node.fields && node.fields.length > 0) {
        walk(node.fields, depth + 1);
      }
    }
  };

  walk(tree.fields, 0);
  return found.node;
}
