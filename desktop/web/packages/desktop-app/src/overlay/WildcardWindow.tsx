// @theme-fixed: 浮窗 HUD 固定深色视觉语境（ADR-274 §3.3 overlay 组）
/**
 * PVE 野怪卡独立小窗（ADR-291 §十）。
 *
 * 为什么单独一个窗口：透明 overlay 的 webview 在实机上会出现「JS 跑、尺寸对、但不呈现像素」，
 * 而 HUD/技能池这类**不透明**小窗一直稳定。PVE 卡内容简单，用同款窗口即获得常驻/可拖/能画。
 *
 * 数据：挂载时向 Rust 拉 `wild_card_state_json`，并订阅 `assistant://protocol-feed` 的
 * `wild_encounter` 增量与 `loy:wild-card:enabled` 开关广播（单一真相源在 Rust）。
 * 交互：标题行 `data-tauri-drag-region` 拖动窗口（不透明窗无需点击穿透/命中区那套）。
 * 尺寸：窗口宽度固定，**高度随内容**（`wildcard_resize_height`，ADR-291 §十二）——
 * 「上一只」默认折叠后必须缩窗才算真的省屏。
 */
import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { listen } from '@tauri-apps/api/event';
import type { ProtocolFeedPayload } from '../lib/assistantProtocolSeam';
import { EVENT_PROTOCOL_FEED } from '../lib/protocolFeed';
import { parseWildUnits, type WildUnitsState } from '../lib/wildEncounter';
import WildEncounterCard from './WildEncounterCard';

const EMPTY: WildUnitsState = { current: [], previous: [] };
const EV_WILD_CARD_ENABLED = 'loy:wild-card:enabled';

/** 标题条高度 / 内容区内边距：与下方内联样式共用同一常量，避免量高公式与 DOM 漂移。 */
const TITLEBAR_H = 28;
const BODY_PAD = 8;

export default function WildcardWindow() {
  const [units, setUnits] = useState<WildUnitsState>(EMPTY);
  const contentRef = useRef<HTMLDivElement | null>(null);

  /**
   * 窗口高度随内容（ADR-291 §十二，2026-11-10「上一只默认折叠」配套）。
   *
   * 窗口 `resizable(false)`：只折叠内容不缩窗 ⇒ 折叠只是留白，屏幕占用一点没少，
   * 故折叠必须与「高度随内容」成对才成立。这里量的是内容区**自然高**
   * （`scrollHeight`：被父级裁切时仍是自然高，不会因窗口变矮而自我收敛），
   * 加标题条与内边距后交给 Rust 钳制 `[120, 460]`——上限仍是旧固定高，
   * 展开时与老形态等大，超出部分内容区自己滚动。
   */
  useEffect(() => {
    const node = contentRef.current;
    if (!node) return undefined;
    let last = -1;
    const apply = () => {
      const desired = Math.ceil(TITLEBAR_H + BODY_PAD * 2 + node.scrollHeight);
      if (desired <= 0 || desired === last) return;
      last = desired;
      void invoke('wildcard_resize_height', { height: desired }).catch(() => {});
    };
    const observer = new ResizeObserver(apply);
    observer.observe(node);
    apply();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const track = (pending: Promise<() => void>) => {
      void pending.then((unlisten) => {
        if (disposed) unlisten();
        else unlisteners.push(unlisten);
      });
    };

    const pull = () => {
      void invoke<string>('wild_card_state_json')
        .then((raw) => {
          const next = parseWildUnits(raw);
          if (next) setUnits(next);
          // 诊断：capabilities 缺窗口名时此 invoke 会被静默拒绝（HUD 曾踩同一坑，ADR-223）。
          void invoke('assistant_diag_log', {
            scope: 'wild-ui',
            message: `PVE窗拉取成功：${next ? `${next.current.length}/${next.previous.length}` : 'parse-fail'}`,
          }).catch(() => {});
        })
        .catch((error) => {
          void invoke('assistant_diag_log', {
            scope: 'wild-ui',
            message: `PVE窗拉取失败：${String(error).slice(0, 120)}`,
          }).catch(() => {});
        });
    };
    pull();

    track(
      listen<ProtocolFeedPayload>(EVENT_PROTOCOL_FEED, (event) => {
        const payload = event.payload;
        if (payload?.kind !== 'wild_encounter' || typeof payload.wildUnitsJson !== 'string') return;
        const next = parseWildUnits(payload.wildUnitsJson);
        if (next) setUnits(next);
      }),
    );
    // 开关变化时重新拉取（同窗内切换开关的情况）。
    track(listen<boolean>(EV_WILD_CARD_ENABLED, () => pull()));

    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, []);

  /** 拖动：与 SkillPoolWindow 同款模式（data-tauri-drag-region + onMouseDown startDragging）。 */
  const onDrag = (event: React.MouseEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    void getCurrentWindow().startDragging().catch(() => {});
  };

  return (
    <div style={{ height: '100vh', boxSizing: 'border-box', background: '#131A24', display: 'flex', flexDirection: 'column' }}>
      {/* PVE 野怪卡标题条：常驻拖动把手（空态也有），并作为窗口身份标识。 */}
      <div
        data-tauri-drag-region
        data-testid="wildcard_titlebar"
        onMouseDown={onDrag}
        title="按住拖动窗口"
        style={{
          height: TITLEBAR_H,
          // 含 1px 下边框（默认 content-box 会让标题条实际高 29，量高公式只加了 28 ⇒ 少 1px 出滚动条）。
          boxSizing: 'border-box',
          flex: '0 0 auto',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '0 10px',
          background: '#0F1620',
          borderBottom: '1px solid rgba(255,255,255,0.06)',
          cursor: 'grab',
          userSelect: 'none',
        }}
      >
        <span data-tauri-drag-region style={{ width: 6, height: 6, borderRadius: 3, background: '#4FA3F7' }} />
        <span data-tauri-drag-region style={{ fontSize: 11, color: 'rgba(255,255,255,0.72)', letterSpacing: 1 }}>PVE 野怪卡</span>
        <span data-tauri-drag-region style={{ flex: '1 1 auto' }} />
        <span data-tauri-drag-region style={{ fontSize: 10, color: 'rgba(255,255,255,0.32)' }}>拖动此处移动</span>
      </div>
      <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: BODY_PAD }}>
        {/* 量高锚点：这一层高度 = 内容自然高（不受窗口裁剪影响），ResizeObserver 盯它。 */}
        <div ref={contentRef}>
          <WildEncounterCard current={units.current} previous={units.previous} />
        </div>
      </div>
    </div>
  );
}
