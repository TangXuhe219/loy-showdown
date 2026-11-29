// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 开发者窗头部（ADR-213）：标题栏（可拖拽）+ 三个观察面 tab + 流控制 + 统计。
 *
 * 单独成文件是为守住「单组件 ≤200 行」（L2-008）；数据与轮询全在 ProtocolDevRoot。
 */
import { DEBUG_PALETTE as C } from '../lib/debugWindowPalette';
import type { DevTab } from './types';

const mono = { fontFamily: 'Consolas, monospace', fontSize: 11 } as const;

const TAB_LABEL: Record<DevTab, string> = {
  stream: '流',
  frame: '帧',
  state: '解析状态',
};

const btn = (active = false): React.CSSProperties => ({
  ...mono,
  padding: '2px 8px',
  borderRadius: 4,
  cursor: 'pointer',
  background: active ? 'rgba(79,163,247,0.18)' : 'transparent',
  color: active ? C.text : C.textBody,
  border: `1px solid ${active ? C.brand : C.cardBorder}`,
});

interface Props {
  tab: DevTab;
  onTab: (tab: DevTab) => void;
  paused: boolean;
  onTogglePause: () => void;
  follow: boolean;
  onToggleFollow: () => void;
  onClear: () => void;
  onClose: () => void;
  stats: string;
  error: string | null;
}

export default function DevHeader({
  tab,
  onTab,
  paused,
  onTogglePause,
  follow,
  onToggleFollow,
  onClear,
  onClose,
  stats,
  error,
}: Props): React.ReactElement {
  return (
    <div style={{ borderBottom: `1px solid ${C.cardBorder}`, background: C.panel }}>
      {/* 拖拽区（2026-10-29）：必须 "deep"——裸值只认点中 div 本身，行内被标题/占位
          span 覆盖即死区（同批修复见 OverlayRoot 战斗卡标题行）。按钮仍阻断拖拽。 */}
      <div
        data-tauri-drag-region="deep"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 10px',
          cursor: 'move',
        }}
      >
        <span style={{ ...mono, color: C.text, fontSize: 12, fontWeight: 600 }}>
          协议开发者视图
          <span style={{ color: C.textDim, fontWeight: 400 }}> · Ctrl+Shift+F12</span>
        </span>
        <span style={{ flex: 1 }} />
        <button onClick={onClose} style={btn()} title="隐藏窗口（热键可再次唤出）">
          收起
        </button>
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '0 10px 6px', flexWrap: 'wrap' }}>
        {(Object.keys(TAB_LABEL) as DevTab[]).map((t) => (
          <button key={t} onClick={() => onTab(t)} style={btn(tab === t)}>
            {TAB_LABEL[t]}
          </button>
        ))}
        <span style={{ width: 8 }} />
        {tab === 'stream' ? (
          <>
            <button onClick={onTogglePause} style={btn(paused)}>
              {paused ? '已暂停（点继续）' : '暂停'}
            </button>
            <button onClick={onToggleFollow} style={btn(follow)}>
              {follow ? '跟随最新' : '不跟随'}
            </button>
            <button onClick={onClear} style={btn()}>
              清空
            </button>
          </>
        ) : null}
        <span style={{ flex: 1 }} />
        <span style={{ ...mono, color: C.textDim }}>{stats}</span>
      </div>
      {error ? (
        <div style={{ ...mono, color: C.danger, padding: '0 10px 6px' }}>{error}</div>
      ) : null}
    </div>
  );
}
