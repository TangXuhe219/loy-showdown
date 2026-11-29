// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * hexdump（ADR-323）：结构化行 + 按字节高亮。
 *
 * 与字段三栏表共用同一坐标系：字段行点击后由父组件传入 `highlight`（值载荷区间），
 * 这里把对应字节/ASCII 字符染成高亮色并滚动到该行；点任意字节回调 `onSelectOffset`，
 * 由 `fieldLookup.findFieldAt` 反查最深层字段。
 *
 * 上限纪律：Rust 侧只保留前 16KB hexdump（`hexBytes`），超出部分显式提示，不假装完整。
 */
import { useEffect, useRef } from 'react';

import { DEBUG_PALETTE as C } from '../lib/debugWindowPalette';
import type { HexRow } from './types';

const mono = { fontFamily: 'Consolas, monospace', fontSize: 11 } as const;

function hexOffset(n: number): string {
  return `0x${n.toString(16).padStart(6, '0')}`;
}

interface Props {
  rows: HexRow[];
  /** 当前选中字段的值载荷区间（null = 未选中）。 */
  highlight: { offset: number; size: number } | null;
  hexBytes: number;
  totalBytes: number;
  onSelectOffset?: (offset: number) => void;
}

export default function HexDump({
  rows,
  highlight,
  hexBytes,
  totalBytes,
  onSelectOffset,
}: Props): React.ReactElement {
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);

  useEffect(() => {
    if (!highlight) return;
    const row = Math.floor(highlight.offset / 16);
    rowRefs.current[row]?.scrollIntoView({ block: 'nearest' });
    // 只在选中区间变化时滚动；父组件因导出状态等重渲染不重复跳动。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight?.offset, highlight?.size]);

  const inRange = (offset: number): boolean =>
    highlight != null && offset >= highlight.offset && offset < highlight.offset + highlight.size;

  if (hexBytes === 0) {
    return (
      <div style={{ ...mono, color: C.textDim, padding: '6px 4px' }}>
        （本帧字节未保留：超过单帧上限或已从环形淘汰）
      </div>
    );
  }

  return (
    <div>
      <div style={{ ...mono, color: C.textDim, padding: '2px 4px 6px' }}>
        载荷内偏移 · 展示 {hexBytes}/{totalBytes}B
        {hexBytes < totalBytes ? '（仅前 16KB）' : ''}
      </div>
      <div style={{ overflowX: 'auto' }}>
        {rows.map((row, idx) => {
          const pairs = row.hex.match(/../g) ?? [];
          const chars = row.ascii.split('');
          return (
            <div
              key={row.offset}
              ref={(el) => {
                rowRefs.current[idx] = el;
              }}
              style={{ display: 'flex', gap: 6, alignItems: 'baseline', ...mono, whiteSpace: 'nowrap', lineHeight: 1.45 }}
            >
              <span style={{ color: C.textDim, width: 62, flexShrink: 0 }}>{hexOffset(row.offset)}</span>
              <span style={{ display: 'flex', gap: 2 }}>
                {Array.from({ length: 16 }, (_, i) => {
                  const byteOffset = row.offset + i;
                  const hex = pairs[i];
                  if (hex == null) {
                    return <span key={i} style={{ width: 18 }} />;
                  }
                  const hot = inRange(byteOffset);
                  return (
                    <span
                      key={i}
                      onClick={() => onSelectOffset?.(byteOffset)}
                      title={`${hexOffset(byteOffset)} = 0x${hex}`}
                      style={{
                        width: 18,
                        textAlign: 'center',
                        cursor: onSelectOffset ? 'pointer' : 'default',
                        background: hot ? 'rgba(79,163,247,0.38)' : 'transparent',
                        color: hot ? C.text : C.textBody,
                        borderRadius: 2,
                        marginRight: i === 7 ? 6 : 0,
                      }}
                    >
                      {hex}
                    </span>
                  );
                })}
              </span>
              <span style={{ display: 'flex', color: C.textDim, marginLeft: 4 }}>
                {chars.map((ch, i) => {
                  const hot = inRange(row.offset + i);
                  return (
                    <span
                      key={i}
                      style={{
                        width: 8,
                        textAlign: 'center',
                        background: hot ? 'rgba(79,163,247,0.38)' : 'transparent',
                        color: hot ? C.text : C.textDim,
                      }}
                    >
                      {ch}
                    </span>
                  );
                })}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
