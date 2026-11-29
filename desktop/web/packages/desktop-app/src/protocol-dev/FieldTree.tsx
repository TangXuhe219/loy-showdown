// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 字段三栏表（ADR-323 升级；原 ADR-213 字段树）。
 *
 * 三列 = 用户要的对照：**字节位置**（proto 区绝对偏移 + 跨度 + 值载荷起点）｜
 * **字段/类型**（字段号 + wire 类型 + 文本/子消息/字节分类）｜**解出值**。
 * 三列与 hexdump 共用同一坐标系；点行选中后由 FrameDetail 高亮对应字节。
 *
 * 渲染纪律（沿用 ADR-213）：
 * - **惰性展开**：子节点只在展开时渲染（0x1316 展开后有上千字段）；
 * - **推断必须标注**：`heuristic` 节点显示「推断」角标（L1-019）；
 * - `depthLimit` / `hexTruncated` / `textTruncated` / `truncated` 一律显式提示。
 */
import { useEffect, useState } from 'react';

import { DEBUG_PALETTE as C } from '../lib/debugWindowPalette';
import type { PbNode, PbTree } from './types';

const KIND_COLOR: Record<string, string> = {
  varint: C.brand,
  text: C.good,
  bytes: C.textDim,
  message: C.warn,
  group: C.textDim,
  unknown: C.danger,
};

/** wire type 名称（proto wire 规则；不是 proto 标量类型——标量类型需字段表，未猜）。 */
const WIRE_LABEL: Record<number, string> = {
  0: 'varint',
  1: '64-bit',
  2: 'len',
  3: 'start-group',
  4: 'end-group',
  5: '32-bit',
};

const mono = { fontFamily: 'Consolas, monospace', fontSize: 11 } as const;

function hexOffset(n: number): string {
  return `0x${n.toString(16).padStart(6, '0')}`;
}

function preview(node: PbNode): string {
  switch (node.kind) {
    case 'varint':
      return String(node.value ?? '?');
    case 'text':
      return `"${node.text ?? ''}"${node.textTruncated ? '…' : ''}`;
    case 'bytes':
      return `${node.bytes ?? 0}B ${node.hex ?? ''}${node.hexTruncated ? '…' : ''}`;
    case 'message':
      return `${node.fields?.length ?? 0} 个子字段`;
    case 'group':
      return '(group)';
    default:
      return '';
  }
}

function typeLabel(node: PbNode): string {
  const wire = WIRE_LABEL[node.wire] ?? `w${node.wire}`;
  return `${node.kind} · ${wire}`;
}

/** 选中位置是否落在本节点跨度内（用于自动展开祖先）。 */
function containsOffset(node: PbNode, offset: number): boolean {
  return offset >= node.offset && offset < node.offset + node.size;
}

interface FieldRowProps {
  node: PbNode;
  depth: number;
  selectedOffset: number | null;
  onSelect?: (node: PbNode) => void;
  compact: boolean;
}

function FieldRow({ node, depth, selectedOffset, onSelect, compact }: FieldRowProps): React.ReactElement {
  const [open, setOpen] = useState(depth === 0);
  const children = node.fields ?? [];
  const expandable = node.kind === 'message' && children.length > 0;
  const selected = selectedOffset != null && node.offset === selectedOffset;

  // 从 hexdump 反查选中字段时，自动展开祖先，保证选中行可见。
  useEffect(() => {
    if (selectedOffset != null && containsOffset(node, selectedOffset)) {
      setOpen(true);
    }
  }, [selectedOffset, node]);

  const grid = compact
    ? '84px minmax(110px, 0.9fr) minmax(90px, 1.1fr)'
    : '112px minmax(150px, 0.9fr) minmax(150px, 1.1fr)';

  return (
    <div>
      <div
        onClick={() => onSelect?.(node)}
        title={`offset=${node.offset} size=${node.size} valueOffset=${node.valueOffset ?? '-'} valueSize=${node.valueSize ?? '-'}`}
        style={{
          display: 'grid',
          gridTemplateColumns: grid,
          gap: 6,
          alignItems: 'baseline',
          padding: '1px 4px',
          cursor: onSelect ? 'pointer' : 'default',
          background: selected ? 'rgba(79,163,247,0.18)' : 'transparent',
          borderBottom: `1px solid ${selected ? 'rgba(79,163,247,0.35)' : 'transparent'}`,
          ...mono,
          color: C.textBody,
          whiteSpace: 'nowrap',
        }}
      >
        <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.35 }}>
          <span style={{ color: C.textDim }}>
            {hexOffset(node.offset)} <span>+{node.size}</span>
          </span>
          {!compact && node.valueOffset != null ? (
            <span style={{ color: C.textDim, fontSize: 10 }}>
              值 {hexOffset(node.valueOffset)} +{node.valueSize ?? 0}
            </span>
          ) : null}
        </span>
        <span style={{ display: 'flex', gap: 4, alignItems: 'baseline', paddingLeft: depth * 10, overflow: 'hidden' }}>
          <span
            onClick={(e) => {
              if (!expandable) return;
              e.stopPropagation();
              setOpen((v) => !v);
            }}
            style={{ color: C.textDim, width: 10, flexShrink: 0, cursor: expandable ? 'pointer' : 'default' }}
          >
            {expandable ? (open ? '▾' : '▸') : ''}
          </span>
          <span style={{ color: C.textDim, minWidth: 34, textAlign: 'right', flexShrink: 0 }}>#{node.no}</span>
          <span style={{ color: KIND_COLOR[node.kind] ?? C.textDim, flexShrink: 0 }}>{typeLabel(node)}</span>
          {node.heuristic ? (
            <span style={{ color: C.warn, border: `1px solid ${C.warn}`, borderRadius: 3, padding: '0 3px', fontSize: 10 }}>
              推断
            </span>
          ) : null}
          {node.depthLimit ? <span style={{ color: C.textDim, fontSize: 10 }}>达深度上限</span> : null}
        </span>
        <span style={{ color: C.text, overflow: 'hidden', textOverflow: 'ellipsis' }} title={preview(node)}>
          {preview(node)}
        </span>
      </div>
      {expandable && open ? (
        <div style={{ marginLeft: 10, paddingLeft: 8, borderLeft: `1px solid ${C.cardBorder}` }}>
          {children.map((child) => (
            <FieldRow
              key={`${child.offset}-${child.no}`}
              node={child}
              depth={depth + 1}
              selectedOffset={selectedOffset}
              onSelect={onSelect}
              compact={compact}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

interface Props {
  tree: PbTree;
  selectedField?: PbNode | null;
  onSelectField?: (node: PbNode) => void;
  compact?: boolean;
}

export default function FieldTree({
  tree,
  selectedField,
  onSelectField,
  compact = false,
}: Props): React.ReactElement {
  const status = tree.error
    ? tree.error
    : `${tree.ok ? '恰好走完' : '停在中间'} · 原因=${tree.reason ?? '-'} · 长=${tree.length ?? 0}B · 已消费=${tree.consumed ?? 0}B`;
  const selectedOffset = selectedField?.offset ?? null;
  const grid = compact
    ? '84px minmax(110px, 0.9fr) minmax(90px, 1.1fr)'
    : '112px minmax(150px, 0.9fr) minmax(150px, 1.1fr)';
  return (
    <div>
      <div style={{ ...mono, color: tree.ok ? C.textDim : C.warn, padding: '2px 4px 6px' }}>
        {status}
        {tree.truncated ? ` · 已达节点预算（列表已截断）` : ''}
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: grid,
          gap: 6,
          padding: '2px 4px',
          borderBottom: `1px solid ${C.cardBorder}`,
          color: C.textDim,
          ...mono,
          position: 'sticky',
          top: 0,
          background: C.card,
          zIndex: 1,
        }}
      >
        <span>字节位置</span>
        <span>字段 · 类型</span>
        <span>解出值</span>
      </div>
      {tree.fields.length === 0 ? (
        <div style={{ ...mono, color: C.textDim, padding: '6px 4px' }}>
          （无可切出的字段——空帧或非 protobuf 字节）
        </div>
      ) : (
        tree.fields.map((f) => (
          <FieldRow
            key={`${f.offset}-${f.no}`}
            node={f}
            depth={0}
            selectedOffset={selectedOffset}
            onSelect={onSelectField}
            compact={compact}
          />
        ))
      )}
    </div>
  );
}
