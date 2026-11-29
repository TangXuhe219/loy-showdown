// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 选中帧详情（ADR-323 升级）：字段三栏表 × hexdump 联动 + 我方解析结果。
 *
 * 一屏回答三个问题：
 * 1. 协议字节长什么样（字段三栏 + hexdump）；
 * 2. 每个字段在原始 proto 区的哪个位置（offset/valueOffset，与 hexdump 同坐标系）；
 * 3. 我们的解析器把它理解成了什么（`semantics`，纯解码器输出）。
 *
 * 联动：点字段 → hexdump 高亮值载荷区间并滚动；点 hexdump 字节 → 反查最深层字段并展开祖先。
 */
import { useEffect, useState } from 'react';

import { DEBUG_PALETTE as C } from '../lib/debugWindowPalette';
import FieldTree from './FieldTree';
import HexDump from './HexDump';
import SemanticsPane from './SemanticsPane';
import { findFieldAt, nodeValueRange } from './fieldLookup';
import type { DevFrameDetail, PbNode } from './types';

const mono = { fontFamily: 'Consolas, monospace', fontSize: 11 } as const;

const PAYLOAD_NOTE: Record<string, string> = {
  proto: '明文 proto 区（解码器实际消费的字节）',
  cipher: '密文 body（本帧尚未解出——看『无钥 / 解不开』类别）',
  plaintext: '解密后整段明文（TGCP 头未定界）',
};

interface Props {
  detail: DevFrameDetail | null;
  loading: boolean;
  error: string | null;
  exporting: boolean;
  exportPath: string | null;
  onExport: () => void;
}

function Badge({ text, color }: { text: string; color: string }): React.ReactElement {
  return (
    <span style={{ ...mono, color, border: `1px solid ${color}`, borderRadius: 3, padding: '0 4px' }}>
      {text}
    </span>
  );
}

export default function FrameDetail({
  detail,
  loading,
  error,
  exportPath,
  exporting,
  onExport,
}: Props): React.ReactElement {
  const [selected, setSelected] = useState<PbNode | null>(null);

  // 切帧就清空选中（offset 属于上一帧，不能继承）。
  useEffect(() => {
    setSelected(null);
  }, [detail?.meta.seq]);

  if (loading) return <div style={{ ...mono, color: C.textDim, padding: 12 }}>读取帧详情…</div>;
  if (error) return <div style={{ ...mono, color: C.danger, padding: 12 }}>{error}</div>;
  if (!detail) {
    return (
      <div style={{ ...mono, color: C.textDim, padding: 12 }}>
        在「流」页点一行帧，这里显示它的字段三栏表、字节与解析结果。
      </div>
    );
  }
  const m = detail.meta;
  const highlight = selected ? nodeValueRange(selected) : null;
  const selectedBeyondHex = selected != null && highlight != null && highlight.offset >= detail.hexBytes;

  return (
    <div style={{ height: '100%', overflowY: 'auto', padding: '8px 10px', ...mono }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', paddingBottom: 8 }}>
        <span style={{ color: C.brand }}>{m.opcode}</span>
        <span style={{ color: C.text }}>{m.label}</span>
        <Badge text={`seq=${m.seq}`} color={C.textDim} />
        <Badge text={`${m.direction}`} color={C.textDim} />
        <Badge text={m.kind} color={m.kind === 'decoded' ? C.good : C.danger} />
        <Badge text={`${m.byteLen}B`} color={C.textDim} />
        {m.protoLen != null ? <Badge text={`proto=${m.protoLen}B`} color={C.textDim} /> : null}
        {m.redacted ? <Badge text="令牌已遮蔽" color={C.warn} /> : null}
        <span style={{ flex: 1 }} />
        <button
          onClick={onExport}
          disabled={exporting || m.bytesDropped}
          style={{
            ...mono,
            cursor: exporting ? 'wait' : 'pointer',
            background: 'transparent',
            color: m.bytesDropped ? C.textDim : C.brand,
            border: `1px solid ${m.bytesDropped ? C.cardBorder : C.brand}`,
            borderRadius: 4,
            padding: '2px 8px',
          }}
        >
          {exporting ? '导出中…' : '导出 .bin'}
        </button>
      </div>
      <div style={{ color: C.textDim, paddingBottom: 6 }}>
        {PAYLOAD_NOTE[m.payloadKind] ?? m.payloadKind}
        {m.bytesDropped ? ' · 本帧字节超过单帧上限，仅保留元数据' : ''}
      </div>
      {exportPath ? (
        <div style={{ color: C.good, paddingBottom: 6, wordBreak: 'break-all' }}>已导出：{exportPath}</div>
      ) : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 520px', minWidth: 0 }}>
          <div style={{ color: C.text, fontWeight: 600, padding: '2px 0 4px' }}>
            字段对照
            <span style={{ color: C.textDim, fontWeight: 400 }}>（位置 / 字段·类型 / 解出值）</span>
          </div>
          <FieldTree tree={detail.tree} selectedField={selected} onSelectField={setSelected} />
        </div>
        <div style={{ flex: '1 1 420px', minWidth: 0 }}>
          <div style={{ color: C.text, fontWeight: 600, padding: '2px 0 4px' }}>hexdump</div>
          <HexDump
            rows={detail.hexRows}
            highlight={highlight}
            hexBytes={detail.hexBytes}
            totalBytes={detail.totalBytes}
            onSelectOffset={(offset) => {
              const node = findFieldAt(detail.tree, offset);
              if (node) setSelected(node);
            }}
          />
          {selectedBeyondHex ? (
            <div style={{ color: C.warn, paddingTop: 4 }}>
              选中字段超出 hexdump 展示范围（仅前 {detail.hexBytes}B）；字段位置仍以三栏表为准。
            </div>
          ) : null}
        </div>
      </div>

      {selected ? (
        <div style={{ color: C.textDim, paddingTop: 6 }}>
          已选 #{selected.no} · {selected.kind} · 字段 {`0x${selected.offset.toString(16).padStart(6, '0')}`}+
          {selected.size}
          {selected.valueOffset != null
            ? ` · 值 ${`0x${selected.valueOffset.toString(16).padStart(6, '0')}`}+${selected.valueSize ?? 0}`
            : ''}
        </div>
      ) : null}

      <SemanticsPane sections={detail.semantics} note={detail.semanticsNote} />
    </div>
  );
}
