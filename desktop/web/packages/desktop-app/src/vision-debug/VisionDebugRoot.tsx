/**
 * 视觉对账调试窗根组件（ADR-098 · 2026-10-11）。
 *
 * 纯视图（ADR-095）：数据 = `vision_debug_tail` 命令 1s 轮询（Rust 尾缓存；主窗
 * `assistantVisionTrace` 是唯一写入者）——本组件**不 import 任何生产模块**，行类型
 * 为本地窄化声明（只声明消费字段，多余/缺失键容错），对识别流结构演进钝感。
 *
 * 布局三段（整窗滚动）：
 * ① 当前帧「视觉|协议」并排对照 + 三档 diff（strict 红 / loose 黄 / 一致不列）；
 * ② 帧时间线（点击切换当前帧，默认跟随最新）；
 * ③ 最近横幅 OCR 原文（gate 三态：gate-pass / noise-dropped / raw 原文快照）。
 *
 * 调色板 = OverlayRoot 固定暗色常量同源（浮窗独立入口无壳层主题体系，有意决策）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';

// 调色板与协议开发者视图窗共用同一份（ADR-213 抽出；不复制第二份常量，L2-011）。
import { DEBUG_PALETTE as C } from '../lib/debugWindowPalette';

/** 识别流行（本地窄化类型；与主窗 assistantVisionTrace 的记录结构对齐但不 import）。 */
interface TraceRow {
  kind: 'field' | 'banner';
  t: number;
  scene?: string;
  my?: {
    name: string | null;
    hp: number | null;
    energy: number | null;
    skills: string[];
    damages: Record<string, number>;
  };
  enemy?: { name: string | null; hpPercent: number | null; energy: number | null };
  proto?: {
    roundNo: number;
    myActive: string;
    enemyActive: string;
    mySkills: string[];
    myHp: number;
    myHpMax: number;
    enemyHp: number;
    enemyHpMax: number;
  };
  diff?: Array<{ key: string; level: 'strict' | 'loose'; vision: string; proto: string; delta?: string }>;
  raw?: string;
  parsedType?: string;
  gate?: string;
  channel?: string;
}

const fmtTime = (t: number): string =>
  new Date(t).toLocaleTimeString('zh-CN', { hour12: false });
const disp = (s: string | null | undefined): string => (s && s.trim() ? s : '-');

export default function VisionDebugRoot() {
  const { t } = useTranslation();
  const [rows, setRows] = useState<TraceRow[]>([]);
  const [path, setPath] = useState('');
  const [err, setErr] = useState<string | null>(null);
  /** 选中帧时间戳（null = 跟随最新）。 */
  const [selectedT, setSelectedT] = useState<number | null>(null);
  const aliveRef = useRef(true);

  const poll = useCallback(async () => {
    try {
      const payload = await invoke<{ path: string; lines: string[] }>('vision_debug_tail');
      if (!aliveRef.current) return;
      const parsed: TraceRow[] = [];
      for (const line of payload.lines) {
        try {
          parsed.push(JSON.parse(line) as TraceRow);
        } catch {
          /* 坏行跳过（尾缓存跨进程累积，旧结构行不致命） */
        }
      }
      setRows(parsed);
      setPath(payload.path);
      setErr(null);
    } catch (e) {
      if (aliveRef.current) setErr(String(e));
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => {
      aliveRef.current = false;
      window.clearInterval(timer);
    };
  }, [poll]);

  const frames = useMemo(() => rows.filter((r) => r.kind === 'field'), [rows]);
  const banners = useMemo(() => rows.filter((r) => r.kind === 'banner'), [rows]);
  const orderedFrames = useMemo(() => [...frames].reverse(), [frames]); // 新在上
  const orderedBanners = useMemo(() => [...banners].reverse(), [banners]);
  const current =
    (selectedT != null ? frames.find((f) => f.t === selectedT) : undefined) ??
    (frames.length > 0 ? frames[frames.length - 1] : undefined);
  const currentDiff = current?.diff ?? [];

  /** 段头（标题 + 右侧可选附加内容/文本）。 */
  const Section = ({ title, right }: { title: string; right?: React.ReactNode }): React.ReactElement => (
    <div
      style={{
        padding: '6px 10px',
        borderBottom: `1px solid ${C.cardBorder}`,
        fontSize: 12,
        color: C.text,
        background: C.panel,
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
      }}
    >
      <span>{title}</span>
      {right != null ? <span style={{ fontSize: 11, color: C.textDim }}>{right}</span> : null}
    </div>
  );
  const mono = { fontFamily: 'Consolas, monospace', fontSize: 11, color: C.textBody } as const;

  return (
    <div style={{ width: '100vw', height: '100vh', overflowY: 'auto', background: C.card, color: C.text }}>
      {/* 头部（拖拽区；2026-10-29 改 "deep"：裸值只认点中 div 本身，行内两个 span
          覆盖了几乎整行即死区；deep 后子树起拖，同批修复见 OverlayRoot/DevHeader）。 */}
      <div
        data-tauri-drag-region="deep"
        style={{
          padding: '8px 12px',
          borderBottom: `1px solid ${C.cardBorder}`,
          fontSize: 13,
          color: C.text,
          background: C.panel,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          position: 'sticky',
          top: 0,
          zIndex: 1,
          cursor: 'move',
        }}
      >
        <span style={{ fontWeight: 600 }}>{t('win_vision_debug_title')}</span>
        <span style={mono} title={path}>
          {frames.length > 0
            ? t('win_vision_debug_frames_count', { n: frames.length })
            : err
              ? t('win_vision_debug_err')
              : t('win_vision_debug_empty')}
        </span>
      </div>

      {/* ① 当前帧对照 */}
      <Section title={t('win_vision_debug_section_current')} right={`R${current?.proto?.roundNo ?? '-'}`} />
      {current ? (
        <div style={{ display: 'flex', gap: 6, padding: '6px 10px' }}>
          <div style={{ flex: 1, background: C.rowBg, borderRadius: 6, padding: 8 }}>
            <div style={{ fontSize: 12, color: C.brand, marginBottom: 4 }}>{t('win_vision_debug_col_vision')}</div>
            <div style={mono}>
              {t('win_vision_debug_my')}: {disp(current.my?.name)} HP={current.my?.hp ?? '-'} 能量={current.my?.energy ?? '-'}
            </div>
            <div style={mono}>
              {t('win_vision_debug_enemy')}: {disp(current.enemy?.name)} HP%={current.enemy?.hpPercent ?? '-'}
            </div>
            {(current.my?.skills ?? []).map((s, i) => (
              <div key={`${s}-${i}`} style={mono}>
                {i + 1}. {disp(s)} {current.my?.damages?.[s] != null ? `(${current.my.damages[s]})` : ''}
              </div>
            ))}
          </div>
          <div style={{ flex: 1, background: C.rowBg, borderRadius: 6, padding: 8 }}>
            <div style={{ fontSize: 12, color: C.brand, marginBottom: 4 }}>{t('win_vision_debug_col_proto')}</div>
            <div style={mono}>
              {t('win_vision_debug_my')}: {disp(current.proto?.myActive)} HP={current.proto?.myHp ?? -1}/{current.proto?.myHpMax ?? -1}
            </div>
            <div style={mono}>
              {t('win_vision_debug_enemy')}: {disp(current.proto?.enemyActive)} HP={current.proto?.enemyHp ?? -1}/{current.proto?.enemyHpMax ?? -1}
            </div>
            {(current.proto?.mySkills ?? []).map((s, i) => (
              <div key={`${s}-${i}`} style={{ ...mono, color: s.includes('未收录') ? C.warn : undefined }}>
                {i + 1}. {disp(s)}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div style={{ ...mono, padding: '10px 12px' }}>{t('win_vision_debug_empty_hint')}</div>
      )}
      {/* diff 摘要（三档色） */}
      {current && (
        <div style={{ padding: '0 10px 8px' }}>
          {currentDiff.length === 0 ? (
            <div style={mono}>{t('win_vision_debug_no_diff')}</div>
          ) : (
            currentDiff.map((d, i) => (
              <div
                key={`${d.key}-${i}`}
                style={{
                  ...mono,
                  color: d.level === 'strict' ? C.danger : C.warn,
                  padding: '1px 0',
                }}
              >
                {d.level === 'strict' ? t('win_vision_debug_diff_strict') : t('win_vision_debug_diff_loose')}{' '}
                {d.key}: {t('win_vision_debug_col_vision')}「{d.vision}」↔ {t('win_vision_debug_col_proto')}
                「{d.proto}」{d.delta ? ` ${d.delta}` : ''}
              </div>
            ))
          )}
        </div>
      )}

      {/* ② 帧时间线 */}
      <Section
        title={t('win_vision_debug_section_frames')}
        right={
          selectedT != null ? (
            <button
              type="button"
              onClick={() => setSelectedT(null)}
              style={{
                marginLeft: 8,
                fontSize: 11,
                background: 'transparent',
                border: `1px solid ${C.cardBorder}`,
                borderRadius: 4,
                color: C.brand,
                cursor: 'pointer',
                padding: '1px 6px',
              }}
            >
              {t('win_vision_debug_follow_latest')}
            </button>
          ) : null
        }
      />
      <div style={{ padding: '4px 10px 8px' }}>
        {orderedFrames.map((f) => {
          const strict = (f.diff ?? []).filter((d) => d.level === 'strict').length;
          const loose = (f.diff ?? []).filter((d) => d.level === 'loose').length;
          const isCurrent = current?.t === f.t;
          return (
            <button
              key={f.t}
              type="button"
              onClick={() => setSelectedT(f.t)}
              style={{
                display: 'flex',
                gap: 8,
                width: '100%',
                textAlign: 'left',
                background: isCurrent ? C.rowBg : 'transparent',
                border: 'none',
                borderRadius: 4,
                padding: '2px 6px',
                cursor: 'pointer',
                ...mono,
                color: C.textBody,
              }}
            >
              <span>{fmtTime(f.t)}</span>
              <span style={{ color: C.textDim }}>{f.scene}</span>
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {t('win_vision_debug_my')}:{disp(f.my?.name)} {t('win_vision_debug_enemy')}:{disp(f.enemy?.name)}
              </span>
              <span style={{ color: strict > 0 ? C.danger : loose > 0 ? C.warn : C.good }}>
                {strict > 0 ? `strict ${strict}` : ''} {loose > 0 ? `loose ${loose}` : ''}
                {strict === 0 && loose === 0 ? '✓' : ''}
              </span>
            </button>
          );
        })}
      </div>

      {/* ③ 横幅原文 */}
      <Section title={t('win_vision_debug_section_banners')} />
      <div style={{ padding: '4px 10px 12px' }}>
        {orderedBanners.map((b, i) => (
          <div key={`${b.t}-${i}`} style={{ ...mono, display: 'flex', gap: 6, padding: '1px 0' }}>
            <span style={{ color: C.textDim }}>{fmtTime(b.t)}</span>
            <span
              style={{
                color:
                  b.gate === 'gate-pass' ? C.good : b.gate === 'noise-dropped' ? C.textDim : C.warn,
                minWidth: 92,
              }}
            >
              [{b.channel}/{b.parsedType || b.gate}]
            </span>
            <span style={{ flex: 1, wordBreak: 'break-all' }}>{disp(b.raw)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
