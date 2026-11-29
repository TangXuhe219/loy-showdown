// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 协议开发者视图根组件（ADR-213 · 2026-10-29）。
 *
 * 纯视图 + 命令轮询（对齐 ADR-095/ADR-098 调试窗纪律；**不 import 任何生产模块**）：
 * - `protocol_dev_tail(sinceSeq)` 500ms 增量拉帧元数据（暂停即停轮询，环形仍继续记录）；
 * - `protocol_dev_frame_detail(seq, opts?)` 点击才拉字段树/hexdump/我方解析结果（采集热路径不做序列化）；
 *   流内展开传浅层预算（depth≤2 / 80 节点、无 hexdump/语义），帧页用默认完整预算；
 * - `assistant_protocol_dev_caches` 仅在「解析状态」页 1.5s 轮询（避免无谓搬运大 JSON）。
 *
 * 三面 = 三种问题：流「协议到了什么」/ 帧「这帧字节长什么样」/ 解析状态「我们理解成什么」。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

import { DEBUG_PALETTE as C } from '../lib/debugWindowPalette';
import CachesPane from './CachesPane';
import DevHeader from './DevHeader';
import FrameDetail from './FrameDetail';
import FrameList from './FrameList';
import type { CachesSnapshot, DevFrameDetail, DevFrameMeta, DevTab, DevTail } from './types';

/** 前端保留的帧行上限（与 Rust 环形 4000 帧错位：前端只留最近 2000 行，足够回看）。 */
const MAX_ROWS = 2000;

/** 按 seq 去重合并（增量轮询可能重发最新一帧；seq 由 Rust 单调分配）。 */
function mergeFrames(prev: DevFrameMeta[], incoming: DevFrameMeta[]): DevFrameMeta[] {
  const seen = new Set(prev.map((f) => f.seq));
  const add = incoming.filter((f) => !seen.has(f.seq));
  if (add.length === 0) return prev;
  return [...prev, ...add].slice(-MAX_ROWS);
}

export default function ProtocolDevRoot(): React.ReactElement {
  const [tab, setTab] = useState<DevTab>('stream');
  const [frames, setFrames] = useState<DevFrameMeta[]>([]);
  const [tail, setTail] = useState<DevTail | null>(null);
  const [paused, setPaused] = useState(false);
  const [follow, setFollow] = useState(true);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const [detail, setDetail] = useState<DevFrameDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportPath, setExportPath] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<CachesSnapshot | null>(null);
  const [snapError, setSnapError] = useState<string | null>(null);
  const [snapLoading, setSnapLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // ADR-323 流内展开：expanded 跨轮询保留；inlineDetails 首次展开才拉（浅层预算，
  // 不含 hexdump/语义），与帧页 full detail 分开缓存。
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [inlineDetails, setInlineDetails] = useState<Record<number, DevFrameDetail>>({});
  const [inlineLoading, setInlineLoading] = useState<Set<number>>(() => new Set());
  const [inlineErrors, setInlineErrors] = useState<Record<number, string>>({});

  const sinceRef = useRef(0);
  const pausedRef = useRef(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  const pollTail = useCallback(async () => {
    try {
      const next = await invoke<DevTail>('protocol_dev_tail', {
        sinceSeq: sinceRef.current,
        limit: 400,
      });
      if (!aliveRef.current) return;
      setTail(next);
      if (next.frames.length > 0) {
        sinceRef.current = next.frames[next.frames.length - 1].seq;
        setFrames((prev) => mergeFrames(prev, next.frames));
      }
      setError(null);
    } catch (e) {
      if (aliveRef.current) setError(String(e));
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    void pollTail();
    const timer = window.setInterval(() => {
      if (!pausedRef.current) void pollTail();
    }, 500);
    return () => {
      aliveRef.current = false;
      window.clearInterval(timer);
    };
  }, [pollTail]);

  const loadCaches = useCallback(async () => {
    setSnapLoading(true);
    try {
      const raw = await invoke<string>('assistant_protocol_dev_caches');
      if (!aliveRef.current) return;
      setSnapshot(JSON.parse(raw) as CachesSnapshot);
      setSnapError(null);
    } catch (e) {
      if (aliveRef.current) setSnapError(String(e));
    } finally {
      if (aliveRef.current) setSnapLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab !== 'state') return;
    void loadCaches();
    const timer = window.setInterval(() => void loadCaches(), 1500);
    return () => window.clearInterval(timer);
  }, [tab, loadCaches]);

  const selectFrame = useCallback(async (seq: number) => {
    setSelectedSeq(seq);
    setTab('frame');
    setDetail(null);
    setDetailError(null);
    setExportPath(null);
    setDetailLoading(true);
    try {
      const d = await invoke<DevFrameDetail>('protocol_dev_frame_detail', { seq });
      if (!aliveRef.current) return;
      setDetail(d);
    } catch (e) {
      if (aliveRef.current) setDetailError(String(e));
    } finally {
      if (aliveRef.current) setDetailLoading(false);
    }
  }, []);

  /** 流内展开：浅层字段树（depth≤2 / 80 节点、不含 hexdump/语义）。 */
  const loadInline = useCallback(async (seq: number) => {
    setInlineLoading((prev) => new Set(prev).add(seq));
    try {
      const d = await invoke<DevFrameDetail>('protocol_dev_frame_detail', {
        seq,
        maxDepth: 2,
        maxNodes: 80,
        withHex: false,
        withSemantics: false,
      });
      if (!aliveRef.current) return;
      setInlineDetails((prev) => {
        const next = { ...prev, [seq]: d };
        // 上限 200 条；按 seq 淘汰最旧的（更早的帧通常也已滚出环形）。
        const keys = Object.keys(next).map(Number).sort((a, b) => a - b);
        const drop = keys.length - 200;
        if (drop > 0) {
          for (const k of keys.slice(0, drop)) delete next[k];
        }
        return next;
      });
      setInlineErrors((prev) => {
        if (!(seq in prev)) return prev;
        const next = { ...prev };
        delete next[seq];
        return next;
      });
    } catch (e) {
      if (aliveRef.current) setInlineErrors((prev) => ({ ...prev, [seq]: String(e) }));
    } finally {
      if (aliveRef.current) {
        setInlineLoading((prev) => {
          const next = new Set(prev);
          next.delete(seq);
          return next;
        });
      }
    }
  }, []);

  const toggleInline = useCallback(
    (seq: number) => {
      const willExpand = !expanded.has(seq);
      setExpanded((prev) => {
        const next = new Set(prev);
        if (willExpand) next.add(seq);
        else next.delete(seq);
        return next;
      });
      if (willExpand && !inlineDetails[seq] && !inlineLoading.has(seq)) {
        void loadInline(seq);
      }
    },
    [expanded, inlineDetails, inlineLoading, loadInline],
  );

  const exportFrame = useCallback(async () => {
    if (selectedSeq == null) return;
    setExporting(true);
    try {
      const path = await invoke<string>('protocol_dev_export_frame', { seq: selectedSeq });
      if (aliveRef.current) setExportPath(path);
    } catch (e) {
      if (aliveRef.current) setDetailError(String(e));
    } finally {
      if (aliveRef.current) setExporting(false);
    }
  }, [selectedSeq]);

  const togglePause = useCallback(() => {
    if (paused) {
      // 恢复：以「最新一屏」重建游标（暂停期间环形照记，但不做长距离追赶）。
      sinceRef.current = 0;
      void pollTail();
    }
    setPaused(!paused);
  }, [paused, pollTail]);

  const clearRing = useCallback(async () => {
    try {
      await invoke<number>('protocol_dev_clear');
      sinceRef.current = 0;
      setFrames([]);
      setTail(null);
      setSelectedSeq(null);
      setDetail(null);
      setExportPath(null);
      setExpanded(new Set());
      setInlineDetails({});
      setInlineLoading(new Set());
      setInlineErrors({});
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const closeWindow = useCallback(() => {
    void invoke('protocol_dev_hide');
  }, []);

  const stats = tail
    ? `${tail.total} 帧 / ${(tail.totalBytes / 1024).toFixed(0)}KB / 已滚出 ${tail.evicted}`
    : '等待采集…';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100vw', height: '100vh', background: C.card, color: C.text }}>
      <DevHeader
        tab={tab}
        onTab={setTab}
        paused={paused}
        onTogglePause={togglePause}
        follow={follow}
        onToggleFollow={() => setFollow((v) => !v)}
        onClear={() => void clearRing()}
        onClose={closeWindow}
        stats={stats}
        error={error}
      />
      <div style={{ flex: 1, minHeight: 0 }}>
        {tab === 'stream' ? (
          <FrameList
            frames={frames}
            selectedSeq={selectedSeq}
            follow={follow}
            onSelect={selectFrame}
            expanded={expanded}
            inlineDetails={inlineDetails}
            inlineLoading={inlineLoading}
            inlineErrors={inlineErrors}
            onToggleExpand={toggleInline}
          />
        ) : null}
        {tab === 'frame' ? (
          <FrameDetail
            detail={detail}
            loading={detailLoading}
            error={detailError}
            exporting={exporting}
            exportPath={exportPath}
            onExport={() => void exportFrame()}
          />
        ) : null}
        {tab === 'state' ? (
          <CachesPane
            snapshot={snapshot}
            error={snapError}
            loading={snapLoading}
            onReload={() => void loadCaches()}
          />
        ) : null}
      </div>
    </div>
  );
}
