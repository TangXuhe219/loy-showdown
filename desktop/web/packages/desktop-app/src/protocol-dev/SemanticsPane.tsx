// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 「我方解析结果」（ADR-323 D6）：逐区展示现成纯解码器的输出。
 *
 * 与「字段树」互补：字段树 = 协议字节说了什么；本区 = 我们的解析器把它理解成了什么。
 * 结果按 `path = value` 扁平化，超限显式截断；解码器输出的 `note` 原样保留。
 */
import { useMemo, useState } from 'react';

import { DEBUG_PALETTE as C } from '../lib/debugWindowPalette';
import { flattenJson } from './flatten';
import type { SemanticsSection } from './types';

const mono = { fontFamily: 'Consolas, monospace', fontSize: 11 } as const;

function fmtBytes(n: number): string {
  return n < 1024 ? `${n}B` : `${(n / 1024).toFixed(1)}KB`;
}

function Section({ section }: { section: SemanticsSection }): React.ReactElement {
  const [open, setOpen] = useState(true);

  const parsed = useMemo(() => {
    if (section.truncated) return { rows: [], truncated: false, error: null as string | null };
    try {
      return { ...flattenJson(JSON.parse(section.json)), error: null as string | null };
    } catch (e) {
      return { rows: [], truncated: false, error: String(e) };
    }
  }, [section]);

  return (
    <div style={{ borderBottom: `1px solid ${C.cardBorder}` }}>
      <div
        onClick={() => setOpen((v) => !v)}
        style={{
          display: 'flex',
          gap: 6,
          alignItems: 'baseline',
          padding: '3px 0',
          cursor: 'pointer',
          ...mono,
          color: C.text,
        }}
      >
        <span style={{ color: C.textDim, width: 10 }}>{open ? '▾' : '▸'}</span>
        <span style={{ minWidth: 110 }}>{section.label}</span>
        <span style={{ color: C.textDim }}>{fmtBytes(section.bytes)}</span>
        {section.truncated ? (
          <span style={{ color: C.warn, border: `1px solid ${C.warn}`, borderRadius: 3, padding: '0 3px', fontSize: 10 }}>
            结果过大已省略
          </span>
        ) : null}
      </div>
      {open ? (
        <div style={{ padding: '0 0 6px 16px' }}>
          {section.truncated ? (
            <div style={{ ...mono, color: C.warn }}>
              结果 {fmtBytes(section.bytes)} 超过单区上限，已省略正文；可导出 .bin 离线解。
            </div>
          ) : parsed.error ? (
            <pre style={{ ...mono, margin: 0, color: C.danger, whiteSpace: 'pre-wrap' }}>{section.json}</pre>
          ) : (
            <>
              {parsed.rows.map((row, i) => (
                <div key={`${row.path}-${i}`} style={{ display: 'flex', gap: 8, ...mono, lineHeight: 1.45 }}>
                  <span style={{ color: C.textDim, minWidth: 140, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {row.path}
                  </span>
                  <span style={{ color: C.textBody, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{row.value}</span>
                </div>
              ))}
              {parsed.truncated ? (
                <div style={{ ...mono, color: C.warn, paddingTop: 2 }}>…（行数/深度超限，已截断）</div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

interface Props {
  sections: SemanticsSection[];
  note: string | null;
}

export default function SemanticsPane({ sections, note }: Props): React.ReactElement {
  return (
    <div style={{ paddingTop: 8 }}>
      <div style={{ color: C.text, fontWeight: 600, padding: '6px 0', ...mono }}>我方解析结果（纯解码器）</div>
      {note ? <div style={{ ...mono, color: C.warn, paddingBottom: 6 }}>{note}</div> : null}
      {sections.length === 0 ? (
        <div style={{ ...mono, color: C.textDim }}>（本帧无我方解析结果；字段树与「解析状态」仍可看）</div>
      ) : (
        sections.map((s) => <Section key={s.label} section={s} />)
      )}
    </div>
  );
}
