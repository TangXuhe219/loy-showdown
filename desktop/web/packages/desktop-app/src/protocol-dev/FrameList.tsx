// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 逐帧解码流列表（ADR-213 观察面 ①；ADR-323 增加流内展开）。
 *
 * 一行 = 一帧到达事实：本地时刻（毫秒精度）/ opcode / 语义标签 / 方向 / 类别 / 字节数。
 * 关键价值（相对既有语义事件面）：**被内容去重吞掉的帧、解不开的帧、未建模 opcode 都在这**。
 *
 * ADR-323：每行加 chevron，点行仍跳「帧」页；点 chevron **就地展开**浅层字段三栏表
 * （详情首次展开才拉，depth≤2 / 节点预算 80、不含 hexdump/语义，未展开的帧零额外请求）。
 *
 * 时刻口径：本窗是毫秒级协议观测面，需要 `HH:mm:ss.SSS`；统一显示格式（YYYY年MM月DD日）
 * 服务用户可见面（CORR-UI-015），开发者日志属精度例外。
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import { DEBUG_PALETTE as C } from '../lib/debugWindowPalette';
import FieldTree from './FieldTree';
import type { DevFrameDetail, DevFrameMeta, FrameKind } from './types';

const mono = { fontFamily: 'Consolas, monospace', fontSize: 11 } as const;

const KIND_COLOR: Record<FrameKind, string> = {
  decoded: C.textBody,
  undecryptable: C.danger,
  key_missing: C.warn,
  tgcp_invalid: C.danger,
};

const KIND_LABEL: Record<FrameKind, string> = {
  decoded: '已解',
  undecryptable: '解不开',
  key_missing: '无钥',
  tgcp_invalid: '定界失败',
};

const pad = (n: number): string => String(n).padStart(2, '0');

function fmtTime(us: number | null): string {
  if (us == null) return '-';
  const d = new Date(Math.floor(us / 1000));
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

interface Props {
  frames: DevFrameMeta[];
  selectedSeq: number | null;
  follow: boolean;
  onSelect: (seq: number) => void;
  /** 已展开的帧（seq 集合；跨轮询保留）。 */
  expanded: Set<number>;
  /** 流内浅层详情缓存（首次展开才拉）。 */
  inlineDetails: Record<number, DevFrameDetail>;
  inlineLoading: Set<number>;
  inlineErrors: Record<number, string>;
  onToggleExpand: (seq: number) => void;
}

export default function FrameList({
  frames,
  selectedSeq,
  follow,
  onSelect,
  expanded,
  inlineDetails,
  inlineLoading,
  inlineErrors,
  onToggleExpand,
}: Props): React.ReactElement {
  const [opcode, setOpcode] = useState<string>('all');
  const [kindFilter, setKindFilter] = useState<'all' | 'decoded' | 'failed'>('all');
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  const opcodes = useMemo(() => {
    const set = new Set<string>();
    for (const f of frames) set.add(f.opcode);
    return ['all', ...Array.from(set).sort()];
  }, [frames]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return frames.filter((f) => {
      if (opcode !== 'all' && f.opcode !== opcode) return false;
      if (kindFilter === 'decoded' && f.kind !== 'decoded') return false;
      if (kindFilter === 'failed' && f.kind === 'decoded') return false;
      if (q && !`${f.opcode} ${f.label} ${f.direction} ${f.kind}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [frames, opcode, kindFilter, query]);

  // 跟随最新：新帧到达后贴底（暂停时由父组件停止轮询，本效果自然不会触发）。
  useEffect(() => {
    if (!follow) return;
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [visible.length, follow]);

  const chip = (active: boolean): React.CSSProperties => ({
    ...mono,
    padding: '2px 8px',
    borderRadius: 999,
    cursor: 'pointer',
    border: `1px solid ${active ? C.brand : C.cardBorder}`,
    color: active ? C.text : C.textDim,
    background: active ? 'rgba(79,163,247,0.16)' : 'transparent',
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', gap: 6, padding: '6px 8px', flexWrap: 'wrap', alignItems: 'center', borderBottom: `1px solid ${C.cardBorder}` }}>
        <select
          value={opcode}
          onChange={(e) => setOpcode(e.target.value)}
          style={{ ...mono, background: C.rowBg, color: C.text, border: `1px solid ${C.cardBorder}`, borderRadius: 4, padding: '2px 4px' }}
        >
          {opcodes.map((o) => (
            <option key={o} value={o}>
              {o === 'all' ? '全部 opcode' : o}
            </option>
          ))}
        </select>
        <span style={chip(kindFilter === 'all')} onClick={() => setKindFilter('all')}>
          全部
        </span>
        <span style={chip(kindFilter === 'decoded')} onClick={() => setKindFilter('decoded')}>
          已解
        </span>
        <span style={chip(kindFilter === 'failed')} onClick={() => setKindFilter('failed')}>
          异常
        </span>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="过滤（opcode / 标签 / 方向）"
          style={{ ...mono, flex: 1, minWidth: 120, background: C.rowBg, color: C.text, border: `1px solid ${C.cardBorder}`, borderRadius: 4, padding: '2px 6px' }}
        />
        <span style={{ ...mono, color: C.textDim }}>{visible.length}/{frames.length}</span>
      </div>
      <div ref={listRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        {visible.length === 0 ? (
          <div style={{ ...mono, color: C.textDim, padding: 12 }}>
            {frames.length === 0
              ? '暂无帧。请确认：游戏正在对局中 + 采集状态为 running（看「解析状态」页）。'
              : '当前过滤条件下没有帧。'}
          </div>
        ) : (
          visible.map((f) => {
            const active = f.seq === selectedSeq;
            const open = expanded.has(f.seq);
            const detail = inlineDetails[f.seq];
            const loading = inlineLoading.has(f.seq);
            const inlineError = inlineErrors[f.seq];
            return (
              <div key={f.seq}>
                <div
                  onClick={() => onSelect(f.seq)}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '16px 78px 52px 1fr 34px 30px 58px',
                    gap: 4,
                    alignItems: 'baseline',
                    padding: '2px 8px',
                    cursor: 'pointer',
                    background: active ? 'rgba(79,163,247,0.18)' : 'transparent',
                    borderBottom: `1px solid rgba(58,74,99,0.4)`,
                    ...mono,
                  }}
                >
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleExpand(f.seq);
                    }}
                    title={open ? '收起字段' : '就地展开字段'}
                    style={{ color: C.textDim, cursor: 'pointer', textAlign: 'center' }}
                  >
                    {open ? '▾' : '▸'}
                  </span>
                  <span style={{ color: C.textDim }}>{fmtTime(f.tWallUsec)}</span>
                  <span style={{ color: f.msgType == null ? C.textDim : C.brand }}>{f.opcode}</span>
                  <span style={{ color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {f.label}
                    {f.redacted ? <span style={{ color: C.warn }}> ·令牌已遮蔽</span> : null}
                    {f.bytesDropped ? <span style={{ color: C.danger }}> ·字节未存</span> : null}
                  </span>
                  <span style={{ color: C.textDim }}>{f.direction}</span>
                  <span style={{ color: KIND_COLOR[f.kind] }}>{KIND_LABEL[f.kind] ?? f.kind}</span>
                  <span style={{ color: C.textDim, textAlign: 'right' }}>{f.byteLen}B</span>
                </div>
                {open ? (
                  <div
                    style={{
                      padding: '4px 8px 6px 24px',
                      background: 'rgba(0,0,0,0.18)',
                      borderBottom: `1px solid rgba(58,74,99,0.4)`,
                    }}
                  >
                    {loading ? (
                      <div style={{ ...mono, color: C.textDim }}>读取字段…</div>
                    ) : inlineError ? (
                      <div style={{ ...mono, color: C.danger }}>{inlineError}</div>
                    ) : detail ? (
                      <>
                        <FieldTree tree={detail.tree} compact />
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelect(f.seq);
                          }}
                          style={{
                            ...mono,
                            marginTop: 4,
                            cursor: 'pointer',
                            background: 'transparent',
                            color: C.brand,
                            border: `1px solid ${C.brand}`,
                            borderRadius: 4,
                            padding: '1px 8px',
                          }}
                        >
                          在帧页看完整（含 hexdump / 我方解析）
                        </button>
                      </>
                    ) : (
                      <div style={{ ...mono, color: C.textDim }}>暂无详情（点行或重新展开）。</div>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
