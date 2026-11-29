// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 解析状态面（ADR-213 观察面 ③）：我们**理解成什么**。
 *
 * 数据 = `assistant_protocol_dev_caches`（复用既有各缓存读面命令，单一实现）。与「字段树」
 * 面互补：字段树 = 协议说了什么；本面 = 解析器把它变成了什么。二者不一致就是解析缺口。
 *
 * 呈现纪律：`null` 显示「本局未写入」（不伪装空对象）；采集状态与降级原因置顶（这是
 * 「一帧都没有」的第一解释）；其余按顶层键折叠，键名与 Rust 侧同义（camelCase）。
 */
import { useState } from 'react';

import { DEBUG_PALETTE as C } from '../lib/debugWindowPalette';
import type { CachesSnapshot } from './types';

const mono = { fontFamily: 'Consolas, monospace', fontSize: 11 } as const;

/** 一句话摘要（避免为了看「有没有数据」而展开整份 JSON）。 */
function summarize(value: unknown): string {
  if (value === null || value === undefined) return '本局未写入';
  if (Array.isArray(value)) return `${value.length} 项`;
  if (typeof value === 'object') return `${Object.keys(value as object).length} 个键`;
  return String(value).slice(0, 80);
}

function Section({ title, value }: { title: string; value: unknown }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const empty = value === null || value === undefined;
  return (
    <div style={{ borderBottom: `1px solid rgba(58,74,99,0.5)` }}>
      <div
        onClick={() => setOpen((v) => !v)}
        style={{
          display: 'flex',
          gap: 6,
          alignItems: 'baseline',
          padding: '3px 0',
          cursor: 'pointer',
          ...mono,
          color: empty ? C.textDim : C.text,
        }}
      >
        <span style={{ color: C.textDim, width: 10 }}>{empty ? ' ' : open ? '▾' : '▸'}</span>
        <span style={{ minWidth: 130 }}>{title}</span>
        <span style={{ color: C.textDim }}>{summarize(value)}</span>
      </div>
      {open ? (
        <pre
          style={{
            ...mono,
            margin: '0 0 6px 16px',
            padding: 8,
            background: 'rgba(0,0,0,0.22)',
            borderRadius: 4,
            color: C.textBody,
            maxHeight: 320,
            overflow: 'auto',
          }}
        >
          {empty ? 'null（本局未写入）' : JSON.stringify(value, null, 2)}
        </pre>
      ) : null}
    </div>
  );
}

interface Props {
  snapshot: CachesSnapshot | null;
  error: string | null;
  loading: boolean;
  onReload: () => void;
}

export default function CachesPane({ snapshot, error, loading, onReload }: Props): React.ReactElement {
  const status = snapshot?.capture?.status ?? '-';
  const reason =
    snapshot?.capture?.degradedReason ?? snapshot?.capture?.degraded_reason ?? null;
  const bad = status === 'degraded' || status === 'idle';
  return (
    <div style={{ height: '100%', overflowY: 'auto', padding: '8px 10px', ...mono }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', paddingBottom: 6 }}>
        <span style={{ color: C.text }}>采集</span>
        <span style={{ color: bad ? C.warn : C.good }}>{status}</span>
        <span style={{ color: C.textDim }}>纪元={snapshot?.epoch ?? '-'}</span>
        <span style={{ color: C.textDim }}>
          开局敌方可见={snapshot ? (snapshot.enemyHiddenAtStart ? '否（占位揭示）' : '是') : '-'}
        </span>
        <span style={{ flex: 1 }} />
        <button
          onClick={onReload}
          disabled={loading}
          style={{
            ...mono,
            cursor: loading ? 'wait' : 'pointer',
            background: 'transparent',
            color: C.brand,
            border: `1px solid ${C.brand}`,
            borderRadius: 4,
            padding: '2px 8px',
          }}
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>
      {reason ? <div style={{ color: C.warn, paddingBottom: 6 }}>降级原因：{reason}</div> : null}
      {error ? <div style={{ color: C.danger, paddingBottom: 6 }}>{error}</div> : null}
      {!snapshot ? (
        <div style={{ color: C.textDim }}>读取中…</div>
      ) : (
        <>
          <Section title="账本（battle_ledger）" value={snapshot.ledger} />
          {Object.entries(snapshot.caches).map(([key, value]) => (
            <Section key={key} title={key} value={value} />
          ))}
        </>
      )}
    </div>
  );
}
