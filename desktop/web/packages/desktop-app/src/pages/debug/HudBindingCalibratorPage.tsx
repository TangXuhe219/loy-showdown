// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * HUD 布局绑定校准器（ADR-223 方案 C 配套 · 2026-10-31）。
 *
 * 解决的问题（用户 2026-10-31 提问）：「游戏里那么多元素、还有重叠，怎么知道某个
 * HUD 元素精准叠在某个游戏元素上？我看不见游戏元素，有没有可视化方式让我明确
 * 告诉你某个元素该放在某个元素上？」
 *
 * 形态 = **三层同图**：
 * 1. 背景：游戏窗口截图（capture_window / 最近截图回看，复用标定页同款命令）；
 * 2. 游戏元素层：`regions_*.json` 的标定框画成**带名字的半透明框**——这就是
 *    「游戏元素」的可视词汇（识别链同一份标定，名字→屏幕位置确定性成立）；
 * 3. HUD 元素层：我方 HUD 块（我方面板/敌方面板/局势条/伤害 chip×7）画成
 *    **可拖拽块**。拖到哪个游戏框上 ⇒ 生成绑定（元素 → 框 + 对齐 + 偏移）。
 *
 * 落盘 = `hud_bindings.json`（save_regions 通用 JSON 写入 assets config 目录，
 * 运行时 `hudLayout.ts` 读取并在**存在绑定的元素**上覆盖代码缺省位）。
 * 绑定记录**内联框比例**（regionRect 0..1）——运行时不依赖再读 regions 档，
 * 分辨率无关（比例 × 当前窗口），与识别链同一坐标口径。
 *
 * 入口：路由 `/hud-bindings` + 快捷键 Ctrl+Alt+H（对齐 /region-calibrator 的
 * Ctrl+Alt+C 先例：生产可用、界面不显示）。
 *
 * ✅ L2-018（复用标定页命令与词汇）/ L1-016（绑定文件 = 布局单源）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

/** 绑定记录（`hud_bindings.json` 单条）。 */
interface Binding {
  /** 绑定的游戏框 id（如 skill_1_damage / ally_pet_avatar）——留痕用，运行时只用 rect。 */
  region: string;
  /** 框比例（相对游戏窗口 0..1，保存时从标定档解析内联）。 */
  rect: { l: number; t: number; w: number; h: number };
  /** 对齐：块中心贴框中心（默认）还是左上。 */
  align: 'center' | 'topleft';
  /** 偏移（设计空间 1920×1080 基准 px）。 */
  dx: number;
  dy: number;
}

interface BindingsFile {
  schema: 1;
  /** 标定档文件名（溯源；运行时不依赖）。 */
  profile: string;
  bindings: Record<string, Binding>;
}

/** HUD 元素目录（键 = hudLayout 消费键；尺寸与代码缺省一致，仅示意拖拽块大小）。 */
const HUD_ELEMENTS: Array<{ key: string; label: string; w: number; h: number }> = [
  { key: 'ally_panel', label: '我方面板', w: 336, h: 104 },
  { key: 'enemy_panel', label: '敌方面板', w: 336, h: 104 },
  { key: 'bottom_bar', label: '局势条', w: 240, h: 40 },
  ...Array.from({ length: 7 }, (_, i) => ({ key: `damage_chip_${i + 1}`, label: `伤害chip${i + 1}`, w: 104, h: 26 })),
];

/** 标定档清单（regions_*.json；显示用尺寸从文件名解析）。 */
const PROFILES = [
  'regions_pc_1_78(3840x2160).json',
  'regions_pc_1_78(2560x1440).json',
  'regions_pc_1_78(1920x1080).json',
  'regions_pc_1_60(2560x1600).json',
  'regions_pc_1_60(1920x1200).json',
  'regions_pc_1_60(1680x1050).json',
  'regions_pc_1_77(1360x768).json',
  'regions_pc_1_33(2048x1536).json',
  'regions_pc_1_33(1280x960).json',
  'regions_pc_2_39(3440x1440).json',
  'regions_pc_2_37(2560x1080).json',
  'regions_mobile_2_33(2670x1200).json',
  'regions_mobile_2_17(2340x1080).json',
];

interface RegionDef { id: string; l: number; t: number; w: number; h: number; name?: string }

/** HUD 元素未绑定时在画布上的初始摆放比例（仅校准器内起始位，可随意拖）。 */
const INITIAL_POS: Record<string, { x: number; y: number }> = {
  ally_panel: { x: 0.03, y: 0.04 },
  enemy_panel: { x: 0.78, y: 0.04 },
  bottom_bar: { x: 0.42, y: 0.9 },
  ...Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`damage_chip_${i + 1}`, { x: 0.12 + (i % 2) * 0.05, y: 0.3 + Math.floor(i / 2) * 0.06 }])),
};

export default function HudBindingCalibratorPage() {
  const [assetsDir, setAssetsDir] = useState('');
  const [profile, setProfile] = useState(PROFILES[0]);
  const [regions, setRegions] = useState<RegionDef[]>([]);
  const [shotUrl, setShotUrl] = useState<string | null>(null);
  const [shotW, setShotW] = useState(0);
  const [shotH, setShotH] = useState(0);
  const [showRegions, setShowRegions] = useState(true);
  const [pos, setPos] = useState<Record<string, { x: number; y: number }>>(() => ({ ...INITIAL_POS }));
  const [bindings, setBindings] = useState<Record<string, Binding>>({});
  const [status, setStatus] = useState('');
  /** 列表钻取（2026-10-31 用户口径，对齐 review v2）：搜索/悬停高亮/点击只看。 */
  const [regionQ, setRegionQ] = useState('');
  const [hoverRegion, setHoverRegion] = useState<string | null>(null);
  const [focusRegion, setFocusRegion] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ key: string; offX: number; offY: number } | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const dir = await invoke<string>('default_assets_config_dir');
        setAssetsDir(dir);
      } catch { /* 非 Tauri（web 预览）：只能看不能存 */ }
    })();
  }, []);

  /** 载入标定档（框比例）。 */
  useEffect(() => {
    if (!assetsDir) return;
    void (async () => {
      try {
        const text = await invoke<string>('load_region_config', { rootDir: assetsDir, fileName: profile });
        const parsed = JSON.parse(text) as { regions?: Record<string, Record<string, unknown>> };
        const list: RegionDef[] = [];
        for (const [id, v] of Object.entries(parsed.regions ?? {})) {
          const l = Number(v.left_ratio), t = Number(v.top_ratio), w = Number(v.width_ratio), h = Number(v.height_ratio);
          if ([l, t, w, h].every((n) => Number.isFinite(n) && n >= 0)) {
            list.push({ id, l, t, w, h, name: typeof v.name === 'string' ? v.name : undefined });
          }
        }
        setRegions(list);
        setStatus(`标定档已载：${profile}（${list.length} 框）`);
      } catch (e) {
        setStatus(`标定档载入失败：${e instanceof Error ? e.message : String(e)}`);
      }
    })();
  }, [assetsDir, profile]);

  /** 载入既有绑定。 */
  const loadBindings = useCallback(async () => {
    if (!assetsDir) return;
    try {
      const text = await invoke<string>('load_region_config', { rootDir: assetsDir, fileName: 'hud_bindings.json' });
      const parsed = JSON.parse(text) as BindingsFile;
      setBindings(parsed.bindings ?? {});
      const p: Record<string, { x: number; y: number }> = {};
      for (const [k, b] of Object.entries(parsed.bindings ?? {})) {
        p[k] = { x: b.align === 'center' ? b.rect.l + b.rect.w / 2 : b.rect.l, y: b.align === 'center' ? b.rect.t + b.rect.h / 2 : b.rect.t };
      }
      setPos((prev) => ({ ...prev, ...p }));
      setStatus(`绑定已载：${Object.keys(parsed.bindings ?? {}).length} 条`);
    } catch {
      setStatus('（无既有绑定，从零开始）');
    }
  }, [assetsDir]);
  useEffect(() => { void loadBindings(); }, [loadBindings]);

  const capture = useCallback(async () => {
    try {
      const cap = await invoke<{ data_url: string; width: number; height: number }>('capture_window');
      setShotUrl(cap.data_url);
      setShotW(cap.width);
      setShotH(cap.height);
      setStatus(`截图 ${cap.width}x${cap.height}`);
    } catch (e) {
      setStatus(`截图失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, []);

  /** 拖拽（画布内指针事件；pos 存 0..1 比例）。 */
  const onPointerDown = (e: React.PointerEvent, key: string) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const r = wrap.getBoundingClientRect();
    dragRef.current = { key, offX: (e.clientX - r.left) / r.width - (pos[key]?.x ?? 0), offY: (e.clientY - r.top) / r.height - (pos[key]?.y ?? 0) };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    const wrap = wrapRef.current;
    if (!d || !wrap) return;
    const r = wrap.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width - d.offX));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height - d.offY));
    setPos((prev) => ({ ...prev, [d.key]: { x, y } }));
  };
  const onPointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    /** 松手 ⇒ 找中心点命中的游戏框（或最近框，阈值 0.03）生成绑定。 */
    const el = HUD_ELEMENTS.find((h) => h.key === d.key)!;
    const cx = pos[d.key]?.x ?? 0;
    const cy = pos[d.key]?.y ?? 0;
    let best: RegionDef | null = null;
    let bestDist = Infinity;
    for (const rg of regions) {
      const rcx = rg.l + rg.w / 2;
      const rcy = rg.t + rg.h / 2;
      const inside = cx >= rg.l && cx <= rg.l + rg.w && cy >= rg.t && cy <= rg.t + rg.h;
      const dist = Math.hypot(rcx - cx, rcy - cy);
      if (inside) { best = rg; bestDist = -1; break; }
      if (dist < bestDist) { best = rg; bestDist = dist; }
    }
    if (best && bestDist <= 0.03) {
      setBindings((prev) => ({
        ...prev,
        [d.key]: { region: best!.id, rect: { l: best!.l, t: best!.t, w: best!.w, h: best!.h }, align: 'center', dx: 0, dy: 0 },
      }));
      setStatus(`「${el.label}」→ 绑定框 ${best.id}（${best.name ?? ''}）`);
    } else if (bindings[d.key]) {
      setBindings((prev) => { const n = { ...prev }; delete n[d.key]; return n; });
      setStatus(`「${el.label}」脱离绑定（自由摆放）`);
    }
  };

  const save = useCallback(async () => {
    if (!assetsDir) return;
    const file: BindingsFile = { schema: 1, profile, bindings };
    try {
      await invoke('save_regions', { rootDir: assetsDir, fileName: 'hud_bindings.json', content: JSON.stringify(file, null, 2) });
      setStatus(`已保存 hud_bindings.json（${Object.keys(bindings).length} 条绑定）`);
    } catch (e) {
      setStatus(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [assetsDir, bindings, profile]);

  const regionList = useMemo(() => {
    const q = regionQ.trim().toLowerCase();
    return regions.filter((r) => !q || r.id.toLowerCase().includes(q) || (r.name ?? '').toLowerCase().includes(q));
  }, [regions, regionQ]);

  /** 画布显示尺寸：容器宽固定，按截图比例。 */
  const canvasH = useMemo(() => (shotW && shotH ? 900 * (shotH / shotW) : 506), [shotW, shotH]);

  return (
    <div style={{ padding: 16, fontFamily: 'system-ui' }}>
      <h2 style={{ margin: '0 0 4px' }}>HUD 布局绑定校准器（方案 C）</h2>
      <p style={{ color: '#666', fontSize: 13, margin: '0 0 12px' }}>
        截图 → 拖 HUD 块到目标游戏框上松手即绑定；保存后运行时生效（hudLayout 读取 hud_bindings.json）。
        快捷键 Ctrl+Alt+H 直达本页。
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
        <button onClick={() => void capture()}>📷 截取游戏窗口</button>
        <select value={profile} onChange={(e) => setProfile(e.target.value)} title="标定档（游戏框来源）">
          {PROFILES.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <label style={{ fontSize: 13 }}>
          <input type="checkbox" checked={showRegions} onChange={(e) => setShowRegions(e.target.checked)} /> 显示游戏元素框（{regions.length}）
        </label>
        <button onClick={() => void save()}>💾 保存绑定</button>
        <button onClick={() => void loadBindings()}>↻ 重载</button>
        <span style={{ fontSize: 12, color: '#888' }}>{status}</span>
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
      <div
        ref={wrapRef}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        style={{
          position: 'relative', width: 900, height: canvasH, overflow: 'hidden', flexShrink: 0,
          background: '#111', border: '1px solid #444', borderRadius: 8, touchAction: 'none',
        }}
      >
        {shotUrl && <img src={shotUrl} alt="游戏截图" style={{ width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none', userSelect: 'none' }} draggable={false} />}
        {!shotUrl && (
          <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: '#777', fontSize: 14 }}>
            先「截取游戏窗口」（游戏需在前台运行）
          </div>
        )}
        {/* 游戏元素框层 */}
        {showRegions && regions.map((rg) => {
          const bound = Object.entries(bindings).find(([, b]) => b.region === rg.id);
          const isHi = hoverRegion === rg.id || focusRegion === rg.id;
          const isDim = focusRegion != null && !isHi;
          return (
            <div key={rg.id} title={rg.id} style={{
              position: 'absolute', left: `${rg.l * 100}%`, top: `${rg.t * 100}%`, width: `${rg.w * 100}%`, height: `${rg.h * 100}%`,
              border: `1px solid ${isHi ? '#ffd24d' : bound ? '#e0b355' : 'rgba(80,160,255,0.55)'}`,
              background: isHi ? 'rgba(255,210,77,0.22)' : 'rgba(80,160,255,0.10)',
              boxShadow: isHi ? '0 0 0 2px rgba(255,210,77,0.35)' : undefined,
              opacity: isDim ? 0.15 : 1,
              pointerEvents: 'none', boxSizing: 'border-box', zIndex: isHi ? 4 : undefined,
            }}>
              {(isHi || !focusRegion) && (
                <span style={{ position: 'absolute', left: 2, top: -1, fontSize: 10, color: isHi ? '#ffd24d' : bound ? '#e0b355' : '#9cc3ff', whiteSpace: 'nowrap', textShadow: '0 0 2px #000' }}>
                  {rg.id}{bound ? ` ←${HUD_ELEMENTS.find((h) => h.key === bound[0])?.label ?? bound[0]}` : ''}
                </span>
              )}
            </div>
          );
        })}
        {/* HUD 元素层（可拖拽） */}
        {HUD_ELEMENTS.map((el) => {
          const p = pos[el.key] ?? { x: 0.5, y: 0.5 };
          const b = bindings[el.key];
          const dispW = (el.w / 1920) * 100;
          const dispH = (el.h / 1080) * 100;
          return (
            <div
              key={el.key}
              onPointerDown={(e) => onPointerDown(e, el.key)}
              style={{
                position: 'absolute',
                left: `calc(${p.x * 100}% - ${b ? dispW / 2 : dispW / 2}%)`,
                top: `calc(${p.y * 100}% - ${dispH / 2}%)`,
                width: `${dispW}%`, height: `${dispH}%`,
                background: b ? 'rgba(120,200,140,0.35)' : 'rgba(255,120,120,0.30)',
                border: `1.5px solid ${b ? '#78c88c' : '#e08080'}`, borderRadius: 6,
                display: 'grid', placeItems: 'center', cursor: 'grab', userSelect: 'none',
                fontSize: 10, color: '#fff', textShadow: '0 0 2px #000', zIndex: 5,
              }}
              title={b ? `已绑定：${b.region}（dx=${b.dx},dy=${b.dy}）` : '未绑定（红）——拖到游戏框上松手'}
            >
              {el.label}{b ? '✓' : ''}
            </div>
          );
        })}
      </div>
      {/* 右栏：游戏框列表钻取（悬停高亮 / 点击只看 / 搜索） */}
      <div style={{ width: 300, maxHeight: canvasH, display: 'flex', flexDirection: 'column', border: '1px solid #444', borderRadius: 8, background: '#151515' }}>
        <div style={{ padding: 8, borderBottom: '1px solid #333', fontWeight: 600, fontSize: 13 }}>
          游戏元素框（{regionList.length}/{regions.length}）
        </div>
        <input
          value={regionQ}
          onChange={(e) => setRegionQ(e.target.value)}
          placeholder="搜索框名（如 skill / avatar）…"
          style={{ margin: 8, padding: '4px 8px', background: '#222', border: '1px solid #444', color: '#eee', borderRadius: 4 }}
        />
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {regionList.map((rg) => {
            const bound = Object.entries(bindings).find(([, b]) => b.region === rg.id);
            const isFocus = focusRegion === rg.id;
            return (
              <div
                key={rg.id}
                onMouseEnter={() => setHoverRegion(rg.id)}
                onMouseLeave={() => setHoverRegion(null)}
                onClick={() => setFocusRegion(isFocus ? null : rg.id)}
                style={{
                  padding: '4px 10px', cursor: 'pointer', borderBottom: '1px solid #222',
                  background: isFocus ? '#14532d' : undefined,
                }}
              >
                <b style={{ color: '#cde3ff' }}>{rg.id}</b>
                <span style={{ color: '#888', marginLeft: 6, fontSize: 11 }}>
                  {rg.name ?? ''} {Math.round(rg.l * 100)},{Math.round(rg.t * 100)}%
                  {bound ? ` ←${HUD_ELEMENTS.find((h) => h.key === bound[0])?.label ?? ''}` : ''}
                </span>
              </div>
            );
          })}
          {regionList.length === 0 && <div style={{ padding: 10, color: '#777' }}>（无匹配）</div>}
        </div>
        {focusRegion && (
          <button style={{ margin: 8 }} onClick={() => setFocusRegion(null)}>退出只看（{focusRegion}）</button>
        )}
      </div>
      </div>
      {/* 绑定清单（微调偏移） */}
      <div style={{ marginTop: 10, fontSize: 12 }}>
        <b>绑定（{Object.keys(bindings).length}）：</b>
        {Object.entries(bindings).map(([k, b]) => (
          <div key={k} style={{ display: 'flex', gap: 6, alignItems: 'center', margin: '2px 0' }}>
            <code>{k}</code>→<code>{b.region}</code>
            <button onClick={() => setBindings((p) => ({ ...p, [k]: { ...b, dx: b.dx - 2 } }))}>←</button>
            <span>dx={b.dx}</span>
            <button onClick={() => setBindings((p) => ({ ...p, [k]: { ...b, dx: b.dx + 2 } }))}>→</button>
            <button onClick={() => setBindings((p) => ({ ...p, [k]: { ...b, dy: b.dy - 2 } }))}>↑</button>
            <span>dy={b.dy}</span>
            <button onClick={() => setBindings((p) => ({ ...p, [k]: { ...b, dy: b.dy + 2 } }))}>↓</button>
            <button onClick={() => setBindings((p) => { const n = { ...p }; delete n[k]; return n; })}>✕解绑</button>
          </div>
        ))}
        {Object.keys(bindings).length === 0 && <span style={{ color: '#888' }}>（尚无绑定——红块拖到蓝/金框上松手）</span>}
      </div>
    </div>
  );
}
