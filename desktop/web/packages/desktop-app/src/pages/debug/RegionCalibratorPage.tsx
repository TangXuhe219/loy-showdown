// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 区域标定页（Desktop 开发机工具 · 可视化 ROI 编辑器）
 *
 * 对标 Flutter 参考端 `region_calibration_page.dart`：在一张游戏截图上以可视化方式
 * 框选/拖动/缩放/旋转/镜像每个识别区域，产出与 `assets/config/regions_*.json` 完全
 * 兼容的比例坐标配置（见 `regionCalibration.ts`）。
 *
 * 两种截图来源（场景分开、复用同一编辑器组件）：
 * - recog_verify 样本：选目录 → 逐帧（每样本一张 shot.png）标定，帧与真值样本一一对应
 * - 手动截图：选任意一张图片标定
 *
 * 交互（完整复刻 Flutter）：浏览 / 绘制（拖画矩形）/ 编辑（移动 / 4 角缩放 / 旋转手柄）；
 * 镜像（水平翻转，rotation 取反）；区域列表可改 id / name / 删除。
 *
 * 产出落盘（Tauri 直写 assets/config）：复用 `save_regions` 命令，浏览器环境回退下载。
 *
 * ✅ 符合 L1-003（UI 仅渲染，几何/序列化在 regionCalibration.ts）、L2-018（令牌消费，无硬编码色值）
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, memo } from 'react';
import {
  circleFromRegions,
  computeAlphaBbox,
  deriveBoxes,
  spriteFromCircle,
  type CircleParams,
  type SpriteBBox,
  type SpriteParams,
} from '../../lib/regionAnchorCalibration';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { EV_ASSISTANT_CAPTURE } from '../../lib/assistantCapture';
import { colors, spacing, Button, SectionTitle, Tabs, EmptyState, Modal, borderRadius } from '@loyshowdown/shared-ui';
import RegionCanvas from './RegionCalibratorCanvas';
import {
  RegionScene,
  RegionRatio,
  RegionConfig,
  RegionDefinition,
  RegionOverlayLayer,
  REGION_SCENES,
  REGION_OVERLAY_LAYERS,
  SCENE_LABELS,
  OVERLAY_LAYER_LABELS,
  mirrorRatio,
  mirrorAlignRegions,
  copyRegionToScene,
  copyAllRegionsToScene,
  exportJson,
  parseConfig,
  clamp01,
  suggestRegionsFilename,
  resolveFamilyLabel,
  familyKeyFor,
} from '../../lib/regionCalibration';
import {
  RecognitionPreviewResult,
  PhashEntry,
  recognizeRegions,
  loadHeadPhashIndex,
  resolveAssetsRoot,
} from '../../lib/recognitionPreview';

/** 是否运行在 Tauri 壳内（用于切换到 fs 直写 regions_*.json）。 */
const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** 默认目标进程名（对齐 Flutter `targetAppConfigProvider` 默认值，设置页可改）。 */
const DEFAULT_PROCESS_NAME = 'NRC-Win64-Shipping';

/** 画布高度下限（与 RegionCanvas 的 minHeight 一致）。 */
const CANVAS_MIN_H = 360;

/** 档位暂存的会话存储键：F5 刷新后仍能找回未保存标定，关闭窗口 / 重启进程即失效。 */
const BUCKET_STASH_KEY = 'loy.regionCalibrator.bucketStash.v1';

/** 单个档位的未保存编辑暂存（配置全文 + 保存目标文件名）。 */
type BucketStashEntry = { config: RegionConfig; fileName: string };

/** 从会话存储恢复档位暂存；内容损坏 / 结构不符时按空处理，不阻断页面启动。 */
function readBucketStash(): Map<string, BucketStashEntry> {
  const map = new Map<string, BucketStashEntry>();
  try {
    const raw = sessionStorage.getItem(BUCKET_STASH_KEY);
    if (!raw) return map;
    const obj = JSON.parse(raw) as Record<string, Partial<BucketStashEntry> | undefined>;
    for (const [bucket, entry] of Object.entries(obj)) {
      if (entry?.config?.regions && typeof entry.fileName === 'string') {
        map.set(bucket, { config: entry.config, fileName: entry.fileName });
      }
    }
  } catch {
    // 会话存储不可用或内容损坏：退化为纯内存暂存
  }
  return map;
}

/** 把档位暂存写回会话存储（超配额等异常忽略：内存暂存仍然有效）。 */
function writeBucketStash(map: Map<string, BucketStashEntry>): void {
  try {
    sessionStorage.setItem(BUCKET_STASH_KEY, JSON.stringify(Object.fromEntries(map)));
  } catch {
    // ignore
  }
}

/** 清空档位暂存（内存 + 会话存储）。 */
function clearBucketStash(map: Map<string, BucketStashEntry>): void {
  map.clear();
  try {
    sessionStorage.removeItem(BUCKET_STASH_KEY);
  } catch {
    // ignore
  }
}

type SourceKind = 'samples' | 'manual';

/** 「最近截图」条目（Rust list_window_captures 产出；文件名 = window_{毫秒}.jpg）。 */
interface CaptureFileMeta {
  path: string;
  file_name: string;
  mtime_ms: number;
  size: number;
}

interface LoadedImage {
  url: string;
  natW: number;
  natH: number;
  label: string;
  /** 截图文件绝对路径（Tauri 截图 / 手动选图提供；供 OCR 识别预览使用）。 */
  path?: string;
}

interface SampleEntry {
  dir: string;
  url: string;
  natW: number;
  natH: number;
}

// ── 标定配置初始值与工具 ────────────────────────────────────

function emptyConfig(): RegionConfig {
  return { version: 1, coordinate_mode: 'relative_to_screen', screen_orientation: 'landscape', regions: {} };
}

/** 当前场景下一个可用区域 id（region_1、region_2 …）。
 *  2026-10-13：battle7 场景生成 `battle7_region_N`（场景前缀约定）——裸 region_N 在 7 技
 *  场景会导致「复制到4技」无前缀可剥而失败（用户实锤 Resonant_Magic_1 案例）；同时
 *  防重查全量键（旧版只查本场景，跨场景同 id 会在全局键字典里覆盖掉另一场景的条目）。 */
function nextRegionId(config: RegionConfig, scene: RegionScene): string {
  const prefix = scene === 'battle_7skills' ? 'battle7_' : '';
  const used = Object.keys(config.regions);
  let n = 1;
  while (used.includes(`${prefix}region_${n}`)) n++;
  return `${prefix}region_${n}`;
}

/** 解析 webkitdirectory 文件为样本列表（仅需 shot.png/.jpg，按完整帧目录分组）。 */
/** 圆锚滑块行：滑块粗调 + ±按钮微调（用户口径：不用滚轮）。 */
function AnchorSlider({ label, value, min, max, res, fine, onChange }: {
  label: string;
  value: number;
  min: number;
  max: number;
  res: number;
  fine: number;
  onChange: (v: number) => void;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 2 }}>
      <span style={{ width: 84, fontSize: 11, color: colors.textSecondary, flexShrink: 0 }}>{label}</span>
      <input type="range" min={min} max={max} step={res} value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ flex: 1, minWidth: 0 }} />
      <button type="button" onClick={() => onChange(Math.max(min, value - fine))}
        style={{ width: 22, height: 22, fontSize: 12, cursor: 'pointer', border: '1px solid rgba(0,0,0,0.15)', borderRadius: borderRadius.sm, background: '#fff' }}>−</button>
      <button type="button" onClick={() => onChange(Math.min(max, value + fine))}
        style={{ width: 22, height: 22, fontSize: 12, cursor: 'pointer', border: '1px solid rgba(0,0,0,0.15)', borderRadius: borderRadius.sm, background: '#fff' }}>+</button>
    </div>
  );
}

function parseSampleFiles(files: File[]): SampleEntry[] {  const dirs = new Map<string, File>();
  for (const f of files) {
    const parts = f.webkitRelativePath.split('/');
    if (parts.length < 2) continue;
    // 目录键 = 除文件名外的相对路径（含设备/帧层级），保证多帧样本逐帧唯一
    const dir = parts.slice(0, -1).join('/');
    const name = parts[parts.length - 1];
    if (name === 'shot.png' || name === 'shot.jpg') dirs.set(dir, f);
  }
  return Array.from(dirs.entries()).map(([dir, shot]) => {
    const url = URL.createObjectURL(shot);
    const { natW, natH } = loadImgSizeSync(url);
    return { dir, url, natW, natH };
  });
}

/** 读取图片自然宽高（同步 Image 加载，onload 前自然宽高为 0 时由 onPickDir 异步回填）。 */
function loadImgSizeAsync(url: string): Promise<{ natW: number; natH: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ natW: img.naturalWidth, natH: img.naturalHeight });
    img.onerror = () => resolve({ natW: 0, natH: 0 });
    img.src = url;
  });
}
function loadImgSizeSync(_url: string): { natW: number; natH: number } {
  return { natW: 0, natH: 0 };
}

/** 加载 HTMLImageElement（供识别预览在 canvas 上裁剪计算 pHash）。 */
function loadImageEl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败（非图片或数据损坏）'));
    img.src = url;
  });
}

/** 下载 JSON（浏览器回退）。 */
function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ── 主页面 ──────────────────────────────────────────────────

export default function RegionCalibratorPage() {
  const dirInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importRef = useRef<HTMLTextAreaElement>(null);
  const regionListRef = useRef<HTMLDivElement>(null);
  const canvasBoxRef = useRef<HTMLDivElement>(null);
  // 画布高度（px）：标定工具「图越大越准」，故按左栏宽度吃满（见下方 layout effect），0 = 未测量（回退组件默认 56vh）
  const [canvasH, setCanvasH] = useState(0);

  const [source, setSource] = useState<SourceKind>('samples');
  const [samples, setSamples] = useState<SampleEntry[]>([]);
  const [sampleReady, setSampleReady] = useState(false);
  const [selectedSample, setSelectedSample] = useState<string>('');

  const [image, setImage] = useState<LoadedImage | null>(null);
  const [config, setConfig] = useState<RegionConfig>(emptyConfig);
  const [scene, setScene] = useState<RegionScene>('lineup_selection');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [zoom, setZoom] = useState(1);
  // 当前截图的宽高比档位键：切换截图时档位未变 → 保留当前编辑（对齐 Flutter `_currentBucket`）
  const [currentBucket, setCurrentBucket] = useState<string>('');
  // 档位 → 内存编辑缓存（键 = familyKeyFor，值 = 该档位的配置 + 保存文件名）：
  // 切档位前暂存当前编辑、切回时恢复，避免「未保存就换图 → 上一个档位/场景的标定被目标档位文件整体覆盖而丢失」。
  // 内容同步落 sessionStorage（见下方首个 effect），F5 刷新后仍能找回；关闭窗口 / 重启进程即失效。
  const bucketStashRef = useRef<Map<string, BucketStashEntry>>(new Map());
  // 右栏列表点击 → 画布定位请求（nonce 自增，保证同一区域可重复点击重复定位）
  const [focusRequest, setFocusRequest] = useState<{ id: string; nonce: number } | null>(null);

  // 区域编辑对话框（数值精调 left/top/width/height/rotation）
  const [editTarget, setEditTarget] = useState<RegionDefinition | null>(null);
  // 导出 JSON 分组弹窗
  const [exportOpen, setExportOpen] = useState(false);

  const [rootDir, setRootDir] = useState<string>('');
  const [fileName, setFileName] = useState<string>('regions_new.json');
  const [saveMsg, setSaveMsg] = useState<string>('');
  // 目标进程名（窗口截图用，默认 NRC-Win64-Shipping；对齐 Flutter 设置→悬浮战斗助手→目标应用配置）
  const [processName, setProcessName] = useState<string>(DEFAULT_PROCESS_NAME);
  // 截图来源处理中（防止窗口/整屏截图命令重复触发）
  const [capturing, setCapturing] = useState(false);
  // 识别预览（差距 2-4）：结果叠加画布 + 头像特征索引缓存（pHash 兜底）
  const [recognitionResults, setRecognitionResults] = useState<RecognitionPreviewResult[]>([]);
  const [recognizing, setRecognizing] = useState(false);
  const [headIndex, setHeadIndex] = useState<PhashEntry[]>([]);
  const [headIndexLoaded, setHeadIndexLoaded] = useState(false);

  // —— 圆锚推导模式（2026-10-08 规范：docs/标定规范_圆锚定与框推导_v1.md；
  // 人只对齐圆与素材，框 = 素材 alpha bbox 列内包络 + 5% 余量自动推导，不可手调）——
  const [anchorMode, setAnchorMode] = useState(false);
  const [anchorCircle, setAnchorCircle] = useState<{ left: CircleParams; right: CircleParams } | null>(null);
  const [anchorSprite, setAnchorSprite] = useState<{ left: SpriteParams; right: SpriteParams } | null>(null);
  const [anchorSprites, setAnchorSprites] = useState<Record<string, { url: string; bb: SpriteBBox }>>({});
  const [anchorLayer, setAnchorLayer] = useState<'circle' | 'sprite'>('circle');
  const [anchorSide, setAnchorSide] = useState<'left' | 'right'>('left');
  const [anchorMsg, setAnchorMsg] = useState('');
  // 真机联动（ADR-013 AD-1 消费闭环，2026-09-08）：设备列表 + 推送本档标定到 regions_override。
  const [adbDevices, setAdbDevices] = useState<Array<{ serial: string; state: string }>>([]);
  const [adbSerial, setAdbSerial] = useState<string>('');
  const [adbMsg, setAdbMsg] = useState<string>('');
  const [pushing, setPushing] = useState(false);

  // 会话恢复：首帧读回 sessionStorage 里的档位暂存（声明在所有 effect 之前，保证先于用户操作）。
  useEffect(() => {
    bucketStashRef.current = readBucketStash();
  }, []);

  // 当前工作态镜像（档位 + 配置 + 文件名），仅供页面卸载时落盘；避免每次编辑都序列化写会话存储。
  const workingRef = useRef<{ bucket: string; config: RegionConfig; fileName: string } | null>(null);
  useEffect(() => {
    if (currentBucket) workingRef.current = { bucket: currentBucket, config, fileName };
  }, [currentBucket, config, fileName]);

  // 页面卸载（F5 / 关窗前）：把当前档位正在编辑的未保存内容并入暂存并写回会话存储，刷新后可恢复。
  useEffect(() => {
    const flush = () => {
      const w = workingRef.current;
      if (!w) return;
      bucketStashRef.current.set(w.bucket, { config: w.config, fileName: w.fileName });
      writeBucketStash(bucketStashRef.current);
    };
    window.addEventListener('beforeunload', flush);
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      window.removeEventListener('pagehide', flush);
    };
  }, []);

  /** 自动定位 assets/config 目录：已设置则直接用，否则探测一次（默认 Tauri 工作目录向上的项目 assets/config）。 */
  const ensureRootDir = async (): Promise<string> => {
    if (!isTauri) return '';
    if (rootDir) return rootDir;
    try {
      const dir = await invoke<string>('default_assets_config_dir');
      if (dir) setRootDir(dir);
      return dir;
    } catch {
      return '';
    }
  };

  // 阵容图场景自动加载（2026-10-13 补洞）：阵容图区域住独立共用档 lineup_image_pc.json
  // （不随分辨率分档，56 键存量资产），但编辑器此前只加载 regions_*.json——保存有路径、
  // 加载没有，切到阵容图 tab 恒空列表、存量区域不可见不可改。现切入该 tab 且内存无
  // 阵容图键时自动并入（仅追加；文件不存在=从未导出，空列表即真实状态）。
  // 安全性：阵容图键与 regions_*.json 写路完全隔离（保存/导出/同步所有规格均按
  // scene=lineup_image 过滤），并入内存不会泄漏进分辨率档。
  useEffect(() => {
    if (scene !== 'lineup_image' || !isTauri) return;
    const hasAny = Object.values(config.regions).some((v) => v.scene === 'lineup_image');
    if (hasAny) return;
    let cancelled = false;
    void (async () => {
      const dir = await ensureRootDir();
      if (!dir || cancelled) return;
      try {
        const text = await invoke<string>('load_region_config', { rootDir: dir, fileName: 'lineup_image_pc.json' });
        if (cancelled) return;
        const loaded = parseConfig(text);
        const incoming = Object.entries(loaded.regions).filter(([, v]) => v.scene === 'lineup_image');
        if (incoming.length === 0) return;
        setConfig((prev) => {
          const regions = { ...prev.regions };
          let added = 0;
          for (const [k, v] of incoming) {
            if (!(k in regions)) {
              regions[k] = v;
              added += 1;
            }
          }
          return added > 0 ? { ...prev, regions } : prev;
        });
        setSaveMsg('已自动加载 lineup_image_pc.json（阵容图全分辨率共用档，不随分辨率分档、不参与规格同步）');
      } catch {
        /* 共用档不存在（从未导出过）：空列表即真实状态，新增后「导出 lineup_image_pc.json」即可 */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, isTauri, config.regions]);

  /** 加载同档位的既有 regions_*.json 作为标定起点（对齐 Flutter `_loadConfigForScreenshot`）。
   *  `keepMemory = true` 时只补齐内存中缺失的区域 id、不覆盖当前已有（未保存）的编辑。 */
  const loadExistingConfig = async (fname: string, keepMemory = false) => {
    if (!isTauri) {
      setSaveMsg('浏览器环境无法读取本地配置，可点「导入 JSON」粘贴或「保存」下载');
      return;
    }
    const dir = await ensureRootDir();
    if (!dir) {
      setSaveMsg('未自动定位到 assets/config，请点「选 assets/config」手动选择');
      return;
    }
    try {
      const text = await invoke<string>('load_region_config', { rootDir: dir, fileName: fname });
      const parsed = parseConfig(text);
      // merge：文件缺失的区域补齐进来，内存里已有的（用户刚标/刚改的）保留 —— 防「回填起点」覆盖未保存标定
      setConfig((prev) =>
        keepMemory ? { ...parsed, regions: { ...parsed.regions, ...prev.regions } } : parsed,
      );
      if (importRef.current) importRef.current.value = text;
      setSaveMsg(
        keepMemory
          ? `已合并 ${fname}（保留当前标定，仅补齐缺失区域）`
          : `已加载 ${fname}（${Object.keys(parsed.regions).length} 个区域）`,
      );
    } catch (e) {
      setSaveMsg(`加载失败：${String(e)}`);
    }
  };

  /** 选中一张图后：记录图片 + 推导档位键 + 自动加载同档位既有配置作为起点。
   * 档位未变（同家族不同分辨率 / 切换样本）→ 保留当前编辑（对齐 Flutter `_loadConfigForScreenshot` 的 `_currentBucket` 短路）。
   * 档位变化 → 先暂存当前档位编辑到内存，再恢复目标档位（本会话标过则用内存，否则读文件）。 */
  const activateImage = (output: LoadedImage) => {
    const bucket = familyKeyFor(output.natW, output.natH);
    setRecognitionResults([]); // 换图后清空旧识别结果，避免跨截图串扰
    // 档位未变：不重载、不清空，保留已标定内容（切换同分辨率样本时用户不会被重置）
    if (bucket === currentBucket) {
      setImage(output);
      setSelectedId(null);
      setDrawing(false);
      setSaveMsg(`档位 ${bucket} 未变，切换截图保留当前标定`);
      return;
    }
    setImage(output);
    setSelectedId(null);
    setDrawing(false);
    // 关键：切换档位前先暂存当前档位的编辑。否则下面读目标档位文件时会整体替换 config，
    // 把未保存的标定（尤其其他场景的区域）静默丢弃 —— 即 Flutter 同款的「换图丢标注」问题。
    if (currentBucket) {
      bucketStashRef.current.set(currentBucket, { config, fileName });
      writeBucketStash(bucketStashRef.current); // 同步落会话存储：F5 刷新后仍能找回这份未保存标定
    }
    setCurrentBucket(bucket);
    const stashed = bucketStashRef.current.get(bucket);
    if (stashed) {
      // 本会话已标过该档位：直接恢复内存编辑，不用文件内容覆盖
      setConfig(stashed.config);
      setFileName(stashed.fileName);
      setSaveMsg(
        `已恢复档位 ${bucket} 未保存的标定（${Object.keys(stashed.config.regions).length} 个区域）`,
      );
      return;
    }
    const fname = suggestRegionsFilename(output.natW, output.natH);
    setFileName(fname);
    setSaveMsg('');
    // 无论是否已选根目录，都尝试自动加载既有配置作为标定起点（该档位内存为空，替换无损失）
    if (isTauri) void loadExistingConfig(fname);
  };

  // 选择 recog_verify 目录 → 逐帧样本
  const onPickDir = async (files: FileList | null) => {
    if (!files) return;
    const parsed = parseSampleFiles(Array.from(files));
    const hydrated = await Promise.all(
      parsed.map(async (s) => ({ ...s, ...(await loadImgSizeAsync(s.url)) })),
    );
    const valid = hydrated.filter((s) => s.natW > 0);
    setSamples(valid);
    setSampleReady(true);
    if (valid[0]) {
      setSelectedSample(valid[0].dir);
      activateImage({ url: valid[0].url, natW: valid[0].natW, natH: valid[0].natH, label: valid[0].dir });
    }
  };

  // 手动选择单张截图（浏览器 file input 回退：无绝对路径，OCR 不可用）
  const onPickManual = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const { natW, natH } = await loadImgSizeAsync(url);
    if (!natW) {
      setSaveMsg('图片加载失败（非图片或尺寸为 0）');
      return;
    }
    activateImage({ url, natW, natH, label: file.name });
  };

  /** 手动选图统一入口：Tauri 内经 dialog.open() 获取绝对路径（供 OCR），浏览器回退 file input。 */
  const pickManualImage = async () => {
    if (!isTauri) {
      fileInputRef.current?.click();
      return;
    }
    const sel = await open({
      multiple: false,
      title: '选择一张游戏截图',
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
    });
    if (typeof sel !== 'string' || !sel) return;
    try {
      const dataUrl = await invoke<string>('read_image_as_data_url', { path: sel });
      const { natW, natH } = await loadImgSizeAsync(dataUrl);
      if (!natW) {
        setSaveMsg('图片加载失败（非图片或尺寸为 0）');
        return;
      }
      const label = sel.split(/[\\/]/).pop() ?? sel;
      activateImage({ url: dataUrl, natW, natH, label, path: sel });
    } catch (e) {
      setSaveMsg(`图片读取失败：${String(e)}`);
    }
  };

  /** 把 Tauri 截图命令的返回值（PNG data_url + 自然宽高）送入标定画布（对齐 Flutter `_loadImage`）。 */
  const activateCapture = (cap: { data_url: string; width: number; height: number; title: string; path: string }, label: string) => {
    if (!cap.width || !cap.height) {
      setSaveMsg('截图尺寸无效，无法标定（0 宽高）');
      return;
    }
    activateImage({ url: cap.data_url, natW: cap.width, natH: cap.height, label, path: cap.path });
    setSaveMsg(`已加载截图 ${cap.width}×${cap.height}（来源: ${label}）`);
  };

  /** 窗口客户区截图（对齐 Flutter `_captureWindowScreenshot`：按目标进程名定位窗口截取客户区）。 */
  const onCaptureWindow = async () => {
    if (!isTauri) return;
    const name = processName.trim();
    if (!name) {
      setSaveMsg('未配置目标进程名，请填写（默认 NRC-Win64-Shipping）');
      return;
    }
    setCapturing(true);
    setSaveMsg(`正在截取「${name}」窗口...`);
    try {
      const cap = await invoke<{ data_url: string; width: number; height: number; title: string; path: string }>(
        'capture_window',
        { processName: name },
      );
      activateCapture(cap, `窗口截图:${cap.title}`);
      void refreshRecentCaptures();
    } catch (e) {
      setSaveMsg(`窗口截图失败：${String(e)}`);
    } finally {
      setCapturing(false);
    }
  };

  /** 整屏截图（对齐 Flutter `_useFloatingScreenshot` 的整屏语义，Desktop 用主显示器整屏截图）。 */
  const onCaptureScreen = async () => {
    if (!isTauri) return;
    setCapturing(true);
    setSaveMsg('正在截取整屏...');
    try {
      const cap = await invoke<{ data_url: string; width: number; height: number; title: string; path: string }>('capture_screen');
      activateCapture(cap, '悬浮截屏');
    } catch (e) {
      setSaveMsg(`整屏截图失败：${String(e)}`);
    } finally {
      setCapturing(false);
    }
  };

  // ── 最近截图（2026-10-12 用户口径：截图本就时间戳累积不覆盖——批3 2026-09-22 起
  // window_{毫秒}.jpg 全量落 %TEMP%/loy_showdown_window_captures；本条只补「回看入口」，
  // 点选即载入画布，快捷键截图与按钮截图同目录同享） ──
  const [recentCaptures, setRecentCaptures] = useState<CaptureFileMeta[]>([]);
  const [capturesDir, setCapturesDir] = useState('');

  const refreshRecentCaptures = useCallback(async () => {
    if (!isTauri) return;
    try {
      const res = await invoke<{ dir: string; files: CaptureFileMeta[] }>('list_window_captures', { limit: 24 });
      setCapturesDir(res.dir);
      setRecentCaptures(res.files ?? []);
    } catch {
      /* 目录缺失（从未截过图）等：静默，下次截图后再刷新 */
    }
  }, []);

  useEffect(() => {
    void refreshRecentCaptures();
  }, [refreshRecentCaptures]);

  // 热键/点球截图落盘 → 实时刷新最近截图条（2026-10-13 用户实锤「按了热键但列表没出现新帧」：
  // 原列表仅页面挂载/窗口截图时刷新，全局热键按下不触发——用户在标定页等帧会误判截图没落盘）。
  useEffect(() => {
    if (!isTauri) return;
    let un: ((e: unknown) => void) | undefined;
    void listen(EV_ASSISTANT_CAPTURE, () => void refreshRecentCaptures()).then((fn) => {
      un = fn;
    });
    return () => un?.(undefined);
  }, [refreshRecentCaptures]);

  /** 点选最近截图 → 载入画布（同 pickManualImage 的 Tauri 路径：带绝对路径供 OCR 识别预览）。 */
  const loadRecentCapture = async (meta: CaptureFileMeta) => {
    try {
      const dataUrl = await invoke<string>('read_image_as_data_url', { path: meta.path });
      const { natW, natH } = await loadImgSizeAsync(dataUrl);
      if (!natW) {
        setSaveMsg('截图加载失败（尺寸为 0）');
        return;
      }
      activateImage({ url: dataUrl, natW, natH, label: meta.file_name, path: meta.path });
      setSaveMsg(`已载入最近截图 ${meta.file_name}`);
    } catch (e) {
      setSaveMsg(`截图读取失败：${String(e)}`);
    }
  };

  // ── 区域操作 ──────────────────────────────────────────────

  /** 圆锚模式作用于当前场景的头像区域键（lineup 12 槽 / battle 2 槽；battle7 由应用时同步）。 */
  const anchorSceneKeys = useMemo(() => {
    if (scene === 'lineup_selection') {
      return [...Array.from({ length: 6 }, (_, i) => `left_pet_${i + 1}_avatar`),
              ...Array.from({ length: 6 }, (_, i) => `right_pet_${i + 1}_avatar`)];
    }
    if (scene === 'battle') return ['ally_pet_avatar', 'enemy_pet_avatar'];
    if (scene === 'battle_7skills') return ['battle7_ally_pet_avatar', 'battle7_enemy_pet_avatar'];
    return [];
  }, [scene]);

  /** 圆锚初始化：从现有 regions 反推圆层/素材层初值，并加载对比素材（headIndex 序列）。 */
  const initAnchor = async () => {
    if (!image || !anchorSceneKeys.length) {
      setAnchorMsg('请先加载截图，并切到 lineup/battle/battle_7skills 场景');
      return;
    }
    const ratioMap: Record<string, { left_ratio: number; top_ratio: number; width_ratio: number; height_ratio: number }> = {};
    for (const k of anchorSceneKeys) {
      const r = ratioOf(k);
      if (r.width_ratio > 0) ratioMap[k] = { left_ratio: r.left_ratio, top_ratio: r.top_ratio, width_ratio: r.width_ratio, height_ratio: r.height_ratio };
    }
    if (!Object.keys(ratioMap).length) {
      setAnchorMsg('当前场景没有已标定区域可作初值；请在自由 ROI 模式先画一个粗框再切圆锚');
      return;
    }
    const c = circleFromRegions(ratioMap, anchorSceneKeys, image.natH);
    setAnchorCircle(c);
    setAnchorSprite(spriteFromCircle(c, image.natH));
    setAnchorMsg('圆锚已初始化（初值取自现有区域中心）；请对齐圆圈与素材后「应用推导」');
    // 加载对比素材：headIndex 前 N 张（敌方镜像由渲染层处理）
    setAnchorSprites({});
    if (isTauri && headIndexLoaded && headIndex.length) {
      try {
        const root = await resolveAssetsRoot();
        if (!root) return;
        const sep = root.endsWith('/') || root.endsWith('\\') ? '' : '/';
        const picked = headIndex.slice(0, anchorSceneKeys.length);
        const loaded: Record<string, { url: string; bb: SpriteBBox }> = {};
        for (let i = 0; i < picked.length; i++) {
          const url = await invoke<string>('read_image_as_data_url', { path: `${root}${sep}${picked[i].assetPath}` });
          const el = await loadImageEl(url);
          loaded[anchorSceneKeys[i]] = { url, bb: computeAlphaBbox(el) };
        }
        setAnchorSprites(loaded);
      } catch (e) {
        setAnchorMsg(`素材加载失败（不影响圆层对齐）：${String(e)}`);
      }
    }
  };

  /** 推导结果（实时）：框 + anchors 元数据。 */
  const anchorDerived = useMemo(() => {
    if (!anchorMode || !anchorCircle || !anchorSprite || !image) return null;
    return deriveBoxes({
      natW: image.natW, natH: image.natH,
      circle: anchorCircle, sprite: anchorSprite,
      bboxes: Object.fromEntries(Object.entries(anchorSprites).map(([k, v]) => [k, v.bb])),
      keys: anchorSceneKeys,
    });
  }, [anchorMode, anchorCircle, anchorSprite, anchorSprites, image, anchorSceneKeys]);

  /** 应用推导：把推导框写回当前场景区域（battle7 同步 battle），并展示 anchors 供合入 geometry。 */
  const applyAnchorDerived = () => {
    if (!anchorDerived) return;
    setConfig((prev) => {
      const regions = { ...prev.regions };
      const put = (id: string, [l, t, w, h]: [number, number, number, number]) => {
        const cur = regions[id];
        if (!cur) return;
        regions[id] = { ...cur, description: '圆锚推导 2026-10-08（框=圆+素材bbox包络，见 docs/标定规范_圆锚定与框推导_v1.md）',
          ratio: { ...cur.ratio, left_ratio: l / image!.natW, top_ratio: t / image!.natH, width_ratio: w / image!.natW, height_ratio: h / image!.natH } };
      };
      for (const [id, rect] of Object.entries(anchorDerived.boxes)) {
        put(id, rect as [number, number, number, number]);
        if (scene === 'battle') {
          const b7 = `battle7_${id}`;
          if (regions[b7]) put(b7, rect as [number, number, number, number]);
        }
      }
      return { ...prev, regions };
    });
    setAnchorMsg(`已应用推导到 ${Object.keys(anchorDerived.boxes).length} 个区域（battle 场景已同步 battle7）。anchors：${JSON.stringify(anchorDerived.anchors)} —— 请保存，并把 anchors 合入 assets/config/calibration_geometry.json 后跑 sync 脚本`);
  };

  /** 圆锚滑块通用设置器（layer×side 定位）。 */
  const setAnchorParam = (layer: 'circle' | 'sprite', side: 'left' | 'right', key: string, val: number) => {
    if (layer === 'circle') {
      setAnchorCircle((p) => (p ? { ...p, [side]: { ...p[side], [key]: val } } : p));
    } else {
      setAnchorSprite((p) => (p ? { ...p, [side]: { ...p[side], [key]: val } } : p));
    }
  };

  const sceneRegions = useMemo(
    () =>
      Object.entries(config.regions)
        .filter(([, v]) => v.scene === scene)
        .map(([id, v]) => ({ id, ...v }))
        // 圆锚模式：推导框实时替换显示（写回 config 仅在「应用推导」时发生）
        .map((r) => {
          if (!anchorMode || !anchorDerived || !image) return r;
          const rect = anchorDerived.boxes[r.id];
          if (!rect) return r;
          const [l, t, w, h] = rect;
          return { ...r, ratio: { ...r.ratio, left_ratio: l / image.natW, top_ratio: t / image.natH, width_ratio: w / image.natW, height_ratio: h / image.natH } };
        }),
    [config, scene, anchorMode, anchorDerived, image],
  );

  // ── 渲染热路径回调稳定化（2026-10-13 画布顿卡修复）───────────────────────────
  // 画布已 memo：父页每次渲染（zoom 上报/保存提示）不再重渲画布 500 SVG 节点；
  // 前提是传入回调引用稳定——最新 config/selectedId 经 ref 读取，避免 useCallback 依赖
  // config 导致拖动帧回调换引用、memo 失效。
  const configRef = useRef(config);
  configRef.current = config;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const sceneRef = useRef(scene);
  sceneRef.current = scene;

  const ratioOf = (id: string): RegionRatio =>
    configRef.current.regions[id]?.ratio ?? { top_ratio: 0, left_ratio: 0, width_ratio: 0, height_ratio: 0, rotation: 0 };

  const handleCanvasSelect = useCallback((id: string | null) => setSelectedId(id), []);

  const onRegionCreated = useCallback((ratio: RegionRatio) => {
    const curScene = sceneRef.current;
    const id = nextRegionId(configRef.current, curScene);
    setConfig((prev) => ({
      ...prev,
      regions: { ...prev.regions, [id]: { name: id, description: '标定新增', scene: curScene, ratio } },
    }));
    setSelectedId(id);
    setDrawing(false);
  }, []);

  const onRegionChanged = useCallback((id: string, ratio: RegionRatio) => {
    setConfig((prev) =>
      prev.regions[id]
        ? { ...prev, regions: { ...prev.regions, [id]: { ...prev.regions[id], ratio } } }
        : prev,
    );
  }, []);

  /** 微调：将选中区域按图片像素平移 dx/dy（对齐 Flutter `_moveSelectedRegion`，步长 2 图片 px）。 */
  const moveSelected = (dx: number, dy: number) => {
    if (!selectedId || !image) return;
    const r = ratioOf(selectedId);
    onRegionChanged(selectedId, {
      ...r,
      left_ratio: clamp01(r.left_ratio + dx / image.natW),
      top_ratio: clamp01(r.top_ratio + dy / image.natH),
    });
  };

  /** 更新区域文本字段（id / name），id 更改需无冲突。
   *  2026-10-13 修复「点一下名称/序号输入框序号就跳」：旧实现无条件 delete+re-add——
   *  只 blur 名称（甚至无改动）也把键挪到对象末尾 → 该行跳到列表最后、序号与画布角标
   *  跟着变。现改为：无改动直接跳过；有改动**原位替换**（id 改名也保持原键序，序号稳定）。 */
  const updateRegionMeta = useCallback((id: string, patch: { id?: string; name?: string }) => {
    setConfig((prev) => {
      const entry = prev.regions[id];
      if (!entry) return prev;
      let nextId = id;
      if (patch.id && patch.id !== id) {
        if (prev.regions[patch.id]) return prev; // 目标 id 已存在，忽略
        nextId = patch.id;
      }
      const nextName = patch.name ?? entry.name;
      if (nextId === id && nextName === entry.name) return prev; // 无改动：不重建（键序不漂移）
      const regions: RegionConfig['regions'] = {};
      for (const [k, v] of Object.entries(prev.regions)) {
        if (k === id) regions[nextId] = { ...entry, name: nextName };
        else regions[k] = v;
      }
      if (selectedIdRef.current === id) setSelectedId(nextId);
      return { ...prev, regions };
    });
  }, []);

  /** 设置 / 清除区域的叠层标签（`overlay_layer`）。null = 清除，回落为普通场景区域。 */
  const updateOverlayLayer = (id: string, layer: RegionOverlayLayer | null) => {
    setConfig((prev) => {
      const entry = prev.regions[id];
      if (!entry) return prev;
      const next = { ...entry };
      if (layer) next.overlay_layer = layer;
      else delete next.overlay_layer;
      return { ...prev, regions: { ...prev.regions, [id]: next } };
    });
  };

  /** 镜像=复制：以屏幕垂直中线为轴生成对称副本，保留原区域（对齐 Flutter `_mirrorSelectedRegion`）。 */
  const onMirror = (id: string) => {
    const src = config.regions[id];
    if (!src) return;
    const mirrored = mirrorRatio(src.ratio);
    // 防重名：<原id>_mirror → _mirror2 → _mirror3 …
    let newId = `${id}_mirror`;
    let seq = 2;
    while (config.regions[newId]) {
      newId = `${id}_mirror${seq}`;
      seq++;
    }
    setConfig((prev) => ({
      ...prev,
      regions: {
        ...prev.regions,
        [newId]: {
          name: `${src.name}（镜像）`,
          description: `水平镜像复制自 ${id}`,
          scene: src.scene,
          ratio: mirrored,
          // 叠层标签随镜像副本一起保留（叠层维度不因复制丢失）
          ...(src.overlay_layer ? { overlay_layer: src.overlay_layer } : {}),
        },
      },
    }));
    setSelectedId(newId);
    setDrawing(false);
  };

  const onDelete = useCallback((id: string) => {
    setConfig((prev) => {
      const regions = { ...prev.regions };
      delete regions[id];
      return { ...prev, regions };
    });
    if (selectedIdRef.current === id) setSelectedId(null);
  }, []);

  // ── 跨场景复制（2026-10-13 用户口径）：battle ↔ battle_7skills 互拷标定值 ──
  // 目标不存在→新增（id 按前缀映射、名称不变）；已存在→不覆盖，加标号副本待人工取舍。
  const peerScene: RegionScene = scene === 'battle' ? 'battle_7skills' : 'battle';

  const onCopyRegionTo = useCallback((id: string) => {
    const curScene = sceneRef.current;
    const peer: RegionScene = curScene === 'battle' ? 'battle_7skills' : 'battle';
    const res = copyRegionToScene(configRef.current, id, peer);
    if (!res.targetId) {
      const hint =
        peer === 'battle'
          ? `「${id}」缺 battle7_ 前缀，无法剥出4技目标 id——先把该区域 id 改成 battle7_${id} 再点复制（目标将得到 ${id}）`
          : `「${id}」已带 battle7_ 前缀（在4技场景属于异常命名），不会再叠加前缀——请先修正 id`;
      setSaveMsg(hint);
      return;
    }
    setConfig(res.config);
    setSaveMsg(
      res.mode === 'created'
        ? `已新增到「${SCENE_LABELS[peer]}」：${res.targetId}`
        : `目标已存在，未覆盖——已加标号副本：${res.targetId}（核对后删除旧区或副本）`,
    );
  }, []);

  const onCopySceneAll = () => {
    const res = copyAllRegionsToScene(config, scene, peerScene);
    if (res.config === config) {
      setSaveMsg('当前场景无可复制区域');
      return;
    }
    setConfig(res.config);
    setSaveMsg(
      `已复制到「${SCENE_LABELS[peerScene]}」：新增 ${res.created} 个` +
        (res.suffixed > 0 ? `，重名加标号 ${res.suffixed} 个（副本 id 带 _2/_3 后缀，核对后取舍）` : '') +
        (res.skipped > 0 ? `，跳过 ${res.skipped} 个（7技能5~7槽在4技能界面无对应）` : ''),
    );
  };

  // 列表行回调集（引用恒定；见 RegionRowHandlers 注释）——行内点击按 id 调用，
  // 拖动/缩放帧 memo(RegionRow) 命中、110 行零重渲。
  const rowHandlers: RegionRowHandlers = useMemo(
    () => ({
      onSelect: (id) => {
        setSelectedId(id);
        setDrawing(false);
        // 下发定位请求：画布平移到该区域、保持当前缩放不变（nonce 自增，重复点击可重复定位）
        setFocusRequest((p) => ({ id, nonce: (p?.nonce ?? 0) + 1 }));
      },
      onMeta: (id, patch) => updateRegionMeta(id, patch),
      onEdit: (id) => {
        const entry = configRef.current.regions[id];
        if (entry) setEditTarget({ id, ...entry });
      },
      onCopyTo: (id) => onCopyRegionTo(id),
      onDelete: (id) => onDelete(id),
    }),
    [updateRegionMeta, onCopyRegionTo, onDelete],
  );

  const onClearScene = () => {
    setConfig((prev) => {
      const regions: RegionConfig['regions'] = {};
      for (const [id, v] of Object.entries(prev.regions)) if (v.scene !== scene) regions[id] = v;
      return { ...prev, regions };
    });
    setSelectedId(null);
  };

  /** 重置整份配置为空白（对齐 Flutter `_resetConfig`：清空全部区域并回到浏览模式）。 */
  const onResetConfig = () => {
    clearBucketStash(bucketStashRef.current); // 连同各档位缓存（内存 + 会话存储）一起清掉，避免切档位时把已重置的内容又恢复回来
    setConfig(emptyConfig());
    setSelectedId(null);
    setDrawing(false);
    setSaveMsg('已重置为空白配置');
  };

  /** 识别预览：对当前场景全部区域执行 OCR/pHash，结果叠加到画布（开发机调试，对齐参考端 recognition_preview_service）。 */
  const onRecognizePreview = async () => {
    if (!image || sceneRegions.length === 0) {
      setSaveMsg('请先加载截图并标定至少一个区域');
      return;
    }
    setRecognizing(true);
    setRecognitionResults([]);
    try {
      // 头像特征索引按需加载一次并复用（1053 条 head_big pHash 特征）
      const index = headIndexLoaded ? headIndex : await loadHeadPhashIndex();
      if (!headIndexLoaded) {
        setHeadIndex(index);
        setHeadIndexLoaded(true);
      }
      const imgEl = await loadImageEl(image.url);
      const results = await recognizeRegions({
        imageEl: imgEl,
        natW: image.natW,
        natH: image.natH,
        screenshotPath: image.path ?? null,
        regions: sceneRegions,
        headIndex: index,
      });
      setRecognitionResults(results);
      const ok = results.filter((r) => r.success).length;
      setSaveMsg(`识别预览：${ok}/${results.length} 成功（头像为 pHash 兜底猜测，样本来源无 OCR）`);
    } catch (e) {
      setSaveMsg(`识别预览失败：${String(e)}`);
    } finally {
      setRecognizing(false);
    }
  };

  /** 一键镜像对齐：用左侧/己方坐标的水平镜像覆盖右侧/敌方（对齐 Flutter `_mirrorAlignPairedRegions`）。 */
  const onMirrorAlign = () => {
    const { config: next, paired } = mirrorAlignRegions(config, scene);
    if (paired === 0) {
      setSaveMsg('当前场景无左右/敌我成对区域可对齐');
      return;
    }
    setConfig(next);
    setSaveMsg(`已镜像对齐 ${paired} 对区域（右侧 = 左侧镜像）`);
  };

  /** 同步所有规格（2026-10-13 用户口径，原「同步到所有规格」单向 → 全档并集）：
   *  A 档多的键补到 B 档、B 档多的补到 A 档，全部 `regions_*.json` + 当前编辑配置
   *  收敛到键并集。已有键一概不覆盖（位置/大小等标定值不动；仅缺 id 整条补入 +
   *  缺 rotation 回填）。代表值优先级 = 当前配置 > 权威档 1920x1200 > 其他档按名排序。 */
  const onSyncAll = async () => {
    const dir = await ensureRootDir();
    if (!dir) {
      setSaveMsg('未定位到 assets/config，请先点「选 assets/config（直写）」');
      return;
    }
    // 阵容图场景用独立资产（lineup_image_*.json），不参与 regions_*.json 的跨规格同步
    const source = exportJson({
      ...config,
      regions: Object.fromEntries(
        Object.entries(config.regions).filter(([, v]) => v.scene !== 'lineup_image'),
      ),
    });
    try {
      // 播种当前比档（2026-10-13 用户口径「新分辨率档点击同步应从并集起步」）：载入新分辨率
      // 截图时该比档无文件（如 4K），传建议档位名 → 不存在则以并集整档新建（跨档近似需目检）。
      const seedName =
        image && scene !== 'lineup_image' ? suggestRegionsFilename(image.natW, image.natH) : null;
      // 注意：Tauri 返回值不做 camelCase 转换（参数方向才转）——Rust json! 键是
      // snake_case（changed_files/merged_current/seed_created），此前按驼峰读全部
      // undefined（用户实锤「更新 undefined 个」+ 播种提示不显示 + 编辑器不填充）。
      const res = await invoke<{ changed_files: number; merged_current: string; seed_created: string | null }>(
        'sync_regions_to_all',
        { rootDir: dir, sourceJson: source, seedFileName: seedName },
      );
      // 当前编辑器也补到并集态：仅追加缺失键，内存中未保存的编辑/阵容图区域原样保留
      let addedToCurrent = 0;
      try {
        const merged = parseConfig(res.merged_current);
        setConfig((prev) => {
          const regions = { ...merged.regions };
          for (const [k, v] of Object.entries(prev.regions)) regions[k] = v;
          addedToCurrent = Object.keys(merged.regions).filter((k) => !(k in prev.regions)).length;
          return { ...prev, regions };
        });
      } catch {
        /* merged 解析失败：档位文件已同步，当前编辑器保持原状 */
      }
      setSaveMsg(
        `并集同步完成：更新 ${res.changed_files} 个档位文件` +
          (res.seed_created ? `；新建 ${res.seed_created}（并集播种，跨档比例近似需目检微调）` : '') +
          (addedToCurrent > 0 ? `；当前配置补入 ${addedToCurrent} 个缺失区域` : '') +
          '（已有标定值一律未动）',
      );
    } catch (e) {
      setSaveMsg(`同步失败：${String(e)}`);
    }
  };

  // ── 真机联动（ADR-013 AD-1：标定 → 推送 regions_override → 真机验证闭环）──

  /** 刷新 adb 设备列表（仅 Tauri；无设备/adb 缺失时置空列表 + 提示）。 */
  const refreshAdbDevices = async () => {
    if (!isTauri) return;
    try {
      const list = await invoke<Array<{ serial: string; state: string }>>('adb_devices');
      setAdbDevices(list);
      setAdbSerial((prev) => (list.some((d) => d.serial === prev) ? prev : list[0]?.serial ?? ''));
      setAdbMsg(list.length === 0 ? '未检测到 adb 设备（debug 包需已安装）' : '');
    } catch (e) {
      setAdbDevices([]);
      setAdbMsg(`adb 不可用: ${String(e)}`);
    }
  };

  // 挂载即刷新一次设备列表（仅 Tauri 环境）。
  useEffect(() => {
    if (isTauri) void refreshAdbDevices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 推送当前保存的档位文件到设备 regions_override（须已保存；run-as 通路，debug 包限定）。 */
  const pushRegionsToDevice = async () => {
    const fname = fileName.trim();
    if (!rootDir || !fname || fname === 'regions_new.json') {
      setAdbMsg('请先保存到 assets/config（得到确定档位文件名）再推送');
      return;
    }
    if (!adbSerial) {
      setAdbMsg('未选择设备');
      return;
    }
    setPushing(true);
    setAdbMsg('');
    try {
      const where = await invoke<string>('adb_push_regions', { rootDir, fileName: fname, serial: adbSerial });
      setAdbMsg(`✓ 已推送 ${fname} → ${where}`);
    } catch (e) {
      setAdbMsg(`✗ 推送失败: ${String(e)}`);
    } finally {
      setPushing(false);
    }
  };

  // ── 导入 / 导出 ───────────────────────────────────────────

  const onImport = () => {
    const raw = importRef.current?.value?.trim();
    if (!raw) return;
    try {
      const parsed = parseConfig(raw);
      clearBucketStash(bucketStashRef.current); // 显式导入即整份替换，同步清掉各档位缓存（内存 + 会话存储）
      setConfig(parsed);
      setSaveMsg(`已导入配置（${Object.keys(parsed.regions).length} 个区域）`);
    } catch {
      setSaveMsg('导入失败：JSON 解析错误');
    }
  };

  /** 按场景分组导出：对战类 → regions_<bucket>.json，阵容图 → lineup_image_pc.json。 */
  const buildExports = () => {
    const split = (keepLineup: boolean) =>
      exportJson({
        ...config,
        regions: Object.fromEntries(
          Object.entries(config.regions).filter(([, v]) => (v.scene === 'lineup_image') === keepLineup),
        ),
      });
    return { battle: split(false), lineup: split(true) };
  };

  const saveRegions = async () => {
    const { battle, lineup } = buildExports();
    if (isTauri && rootDir) {
      const sep = rootDir.endsWith('/') || rootDir.endsWith('\\') ? '' : '\\';
      try {
        if (scene === 'lineup_image') {
          await invoke('save_regions', { rootDir, fileName: 'lineup_image_pc.json', content: lineup });
          setSaveMsg(`已直写 ${rootDir}${sep}lineup_image_pc.json`);
        } else {
          const fname = fileName.trim() || 'regions_new.json';
          await invoke('save_regions', { rootDir, fileName: fname, content: battle });
          setSaveMsg(`已直写 ${rootDir}${sep}${fname}`);
        }
      } catch (e) {
        setSaveMsg(`直写失败：${String(e)}`);
      }
      return;
    }
    downloadJson(fileName.trim() || 'regions_new.json', JSON.parse(battle));
    setSaveMsg(isTauri ? '未选择根目录，已回退为浏览器下载' : '已下载 JSON，请放入 assets/config');
  };

  /** 资源管理器打开路径（标定文件夹/截图目录）——保存直写产物的肉眼自检入口。 */
  const openInExplorer = async (p: string) => {
    if (!isTauri || !p) return;
    try {
      await invoke('reveal_in_explorer', { path: p });
    } catch (e) {
      setSaveMsg(`打开文件夹失败：${String(e)}`);
    }
  };

  const onPickRootDir = async () => {
    if (!isTauri) return;
    const dir = await open({ directory: true, title: '选择 assets/config 目录' });
    if (typeof dir === 'string') {
      setRootDir(dir);
      // 选了根目录后再回填当前截图同档位配置作为起点（合并式：不覆盖已标定的内容）
      if (image) void loadExistingConfig(suggestRegionsFilename(image.natW, image.natH), true);
    }
  };

  // 挂载时自动探测项目 assets/config 目录（无需用户手动选根目录）
  useEffect(() => {
    if (!isTauri) return;
    invoke<string>('default_assets_config_dir')
      .then((dir) => {
        if (dir) setRootDir(dir);
      })
      .catch(() => {
        // 探测失败不阻断，用户仍可手动「选 assets/config」
      });
  }, []);

  const sceneTabStyle = { marginBottom: spacing.md };

  // 画布高度自适应：默认 56vh 在宽屏下会把图片压小、白白浪费两侧空间（标定需「图尽可能大」）。
  // 策略 = 按左栏宽度撑满图片宽高比（图片完整占满左栏，不吃左右黑边），**不设上限**——
  // 超宽屏下画布会高于视口，由页面滚动查看下半张（用户 2026-09-17 裁定：去掉「一屏高」上限）。
  useLayoutEffect(() => {
    const el = canvasBoxRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      if (!w) return;
      const aspect = image && image.natW && image.natH ? image.natW / image.natH : 0;
      const fitByWidth = aspect > 0 ? w / aspect : CANVAS_MIN_H;
      setCanvasH(Math.round(Math.max(fitByWidth, CANVAS_MIN_H)));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
    // image / source / scene 变化会改变上方内容高度与图片宽高比，需重算
  }, [image, source, scene]);

  // 选中区域时仅滚动列表容器到对应项（对齐 Flutter `_scrollListToSelectedRegion`：用列表自身的滚动控制器，不带动整页）
  useEffect(() => {
    if (!selectedId) return;
    const container = regionListRef.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(`[data-region-id="${selectedId}"]`);
    if (!el) return;
    const index = Array.from(container.children).indexOf(el);
    if (index < 0) return;
    const itemHeight = el.offsetHeight + 4; // 间距近似
    const target = index * itemHeight;
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    container.scrollTo({ top: Math.min(target, maxScroll), behavior: 'smooth' });
  }, [selectedId]);

  // 入口口径（2026-10-04 用户调整）：导航入口仅 dev 构建可见；生产构建路由保留，
  // 经 Ctrl+Alt+C 快捷键直达（App.tsx AppLayout）。原「生产拒绝渲染」页内守卫已移除，
  // 依赖的 Tauri 命令（capture_screen/save_regions/sync_regions_to_all 等）均为生产注册命令。

  return (
    <div style={{ padding: `${spacing.xxl}px ${spacing.xl}px` }}>
      <SectionTitle title="区域标定（可视化编辑器）" />

      {/* 截图来源：两个场景分开，复用同一编辑器 */}
      <div style={{ margin: `${spacing.lg}px 0` }}>
        <Tabs
          tabs={[
            { id: 'samples', label: 'recog_verify 样本' },
            { id: 'manual', label: '手动截图' },
          ]}
          activeTab={source}
          onTabChange={(id) => setSource(id as SourceKind)}
        />
      </div>

      {/* 来源选择条 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.md,
          marginBottom: spacing.lg,
          padding: spacing.lg,
          background: colors.surface,
          borderRadius: borderRadius.xl,
          boxShadow: '0 2px 6px rgba(0,0,0,0.06)',
          flexWrap: 'wrap',
        }}
      >
        {source === 'samples' ? (
          <>
            <input
              ref={dirInputRef}
              type="file"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => onPickDir(e.target.files)}
              {...({ webkitdirectory: '' } as object)}
            />
            <Button onClick={() => dirInputRef.current?.click()}>选择 recog_verify 目录</Button>
            <span style={{ fontSize: 13, color: colors.textTertiary }}>
              {sampleReady ? `已加载 ${samples.length} 个样本` : '按帧（每样本一张 shot.png）标定'}
            </span>
          </>
        ) : (
          <>
            <input ref={fileInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => onPickManual(e.target.files)} />
            <Button onClick={() => void pickManualImage()}>选任意截图</Button>
            <span style={{ fontSize: 13, color: colors.textTertiary }}>
              {image ? `当前：${image.label}` : '选择一张游戏截图标定'}
            </span>
          </>
        )}
        {isTauri ? (
          <>
            <Button onClick={onCaptureScreen} disabled={capturing} variant="ghost" title="截取主显示器整屏（对齐 Flutter 悬浮截屏语义）">
              {capturing ? '截取中…' : '悬浮截屏'}
            </Button>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <input
                value={processName}
                onChange={(e) => setProcessName(e.target.value)}
                placeholder="目标进程名"
                title="窗口客户区截图的目标进程名（默认 NRC-Win64-Shipping）"
                style={{
                  width: 130,
                  padding: '6px 8px',
                  borderRadius: borderRadius.md,
                  border: `1px solid ${colors.border}`,
                  fontSize: 12,
                  color: colors.text,
                  background: colors.surface,
                  fontFamily: 'monospace',
                  boxSizing: 'border-box',
                }}
              />
              <Button onClick={onCaptureWindow} disabled={capturing} title="按目标进程名截取该应用窗口客户区">
                窗口截图
              </Button>
            </div>
          </>
        ) : null}
        {isTauri ? (
          <Button onClick={onPickRootDir} variant="ghost">
            {rootDir ? `根目录 ✓` : '选 assets/config（直写）'}
          </Button>
        ) : null}
        <div style={{ flex: 1 }} />
        <Button onClick={onImport} variant="ghost" size="sm">
          导入 JSON
        </Button>
        <Button
          onClick={() => {
            const fname = fileName.trim() || suggestRegionsFilename(image?.natW ?? 0, image?.natH ?? 0);
            void loadExistingConfig(fname);
          }}
          variant="ghost"
          size="sm"
          disabled={!isTauri}
        >
          加载现有配置
        </Button>
        {saveMsg ? (
          <span style={{ fontSize: 12, color: saveMsg.startsWith('直写失败') || saveMsg.startsWith('导入失败') ? colors.error : colors.textTertiary }}>
            {saveMsg}
          </span>
        ) : null}
      </div>

      {/* 最近截图条（2026-10-12 用户口径：截图累积不覆盖，补回看入口——点击即载入画布） */}
      {isTauri && recentCaptures.length > 0 ? (
        <div
          style={{
            marginBottom: spacing.lg,
            padding: `${spacing.sm} ${spacing.lg}`,
            background: colors.surface,
            borderRadius: borderRadius.xl,
            boxShadow: '0 2px 6px rgba(0,0,0,0.06)',
          }}
        >
          <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: 6 }} title={capturesDir}>
            最近截图（新→旧，均留档于 {capturesDir} 不互相覆盖；📷手 = 热键手动采样（shot_ 前缀），其余 = 自动会话帧（window_ 前缀））：
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {recentCaptures.map((meta) => {
              const d = new Date(meta.mtime_ms);
              const p2 = (n: number) => String(n).padStart(2, '0');
              const active = image?.path === meta.path;
              const isShot = meta.file_name.startsWith('shot_');
              return (
                <Button
                  key={meta.path}
                  size="sm"
                  variant={active ? 'secondary' : 'ghost'}
                  onClick={() => void loadRecentCapture(meta)}
                  title={`${meta.file_name}（${(meta.size / 1024).toFixed(0)}KB）`}
                >
                  {`${isShot ? '📷手 ' : ''}${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`}
                </Button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* 导入 JSON 文本域（初始为当前配置预览，编辑后点「导入 JSON」生效） */}
      <textarea
        ref={importRef}
        defaultValue={JSON.stringify(config, null, 2)}
        placeholder="粘贴既有 regions_*.json 后点「导入 JSON」"
        style={{
          width: '100%',
          height: 110,
          marginBottom: spacing.lg,
          padding: spacing.sm,
          borderRadius: borderRadius.md,
          border: `1px solid ${colors.border}`,
          fontFamily: 'monospace',
          fontSize: 11,
          color: colors.text,
          background: colors.surface,
          boxSizing: 'border-box',
        }}
      />

      {/* 无截图 → 空态（对齐 Flutter：标题 + 直接入口按钮，含悬浮截屏/相册选择） */}
      {!image ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: spacing.sm }}>
          <EmptyState
            title="尚未加载截图"
            subtitle={source === 'samples' ? '请选择 recog_verify 目录，或切到「手动截图」选一张图' : '请选择一张游戏截图开始标定'}
          />
          <div style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap', justifyContent: 'center', marginTop: spacing.sm }}>
            {source === 'samples' ? (
              <Button onClick={() => dirInputRef.current?.click()}>选择 recog_verify 目录</Button>
            ) : (
              <Button onClick={() => void pickManualImage()}>从相册选择</Button>
            )}
            {isTauri ? (
              <>
                <Button onClick={onCaptureScreen} disabled={capturing} variant="ghost">
                  {capturing ? '截取中…' : '使用悬浮截屏'}
                </Button>
                <Button onClick={onCaptureWindow} disabled={capturing} variant="ghost">
                  窗口截图
                </Button>
              </>
            ) : null}
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          {/* recog_verify 逐帧样本：可点切换标定目标（标定结果按目录复用） */}
          {source === 'samples' && samples.length > 0 ? (
            <div style={{ display: 'flex', gap: spacing.sm, overflowX: 'auto', paddingBottom: spacing.sm }}>
              {samples.map((s) => (
                <button
                  key={s.dir}
                  onClick={() => {
                    setSelectedSample(s.dir);
                    activateImage({ url: s.url, natW: s.natW, natH: s.natH, label: s.dir });
                  }}
                  style={{
                    padding: '6px 10px',
                    borderRadius: borderRadius.md,
                    whiteSpace: 'nowrap',
                    fontSize: 12,
                    border: `1px solid ${s.dir === selectedSample ? colors.primary : colors.border}`,
                    background: s.dir === selectedSample ? colors.primarySoft : colors.surface,
                    color: s.dir === selectedSample ? colors.primary : colors.textSecondary,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  {s.dir.split('/').pop()}
                </button>
              ))}
            </div>
          ) : null}

          {/* 场景切换（仅当前场景区域参与标定，互不影响） */}
          <Tabs
            tabs={REGION_SCENES.map((s) => ({ id: s, label: SCENE_LABELS[s] }))}
            activeTab={scene}
            onTabChange={(id) => {
              setScene(id as RegionScene);
              setSelectedId(null);
              setDrawing(false);
              setRecognitionResults([]);
            }}
            style={sceneTabStyle}
          />

          {/* 阵容图语境提示（2026-10-13 用户口径「阵容图固定大小比例」）：阵容图区域以
              阵容图本体（固定比例，源档 1920×1200）为坐标系，非游戏整屏——载入整屏截图
              时框位整体错位、观感如被拉伸，属语境不匹配而非数据问题。 */}
          {scene === 'lineup_image' ? (
            <div
              style={{
                marginTop: spacing.sm,
                padding: `${spacing.xs} ${spacing.md}`,
                borderRadius: borderRadius.r10,
                border: `1px dashed ${colors.border}`,
                fontSize: 12,
                color: colors.textSecondary,
              }}
            >
              阵容图区域以<b>阵容图本体（固定大小比例）</b>为坐标系——请载入阵容图本体截图标定/预览；
              若当前载入的是整屏游戏截图，框位会整体错位（看起来像被拉伸），并非数据损坏。
            </div>
          ) : null}

          {/* 操作工具栏：新增区域开关 + 选中区域操作 + 全局操作（对齐 Flutter 操作行） */}
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
            <Button
              variant={anchorMode ? 'primary' : 'secondary'}
              onClick={() => {
                const next = !anchorMode;
                setAnchorMode(next);
                if (next) {
                  setDrawing(false);
                  void initAnchor();
                } else {
                  setAnchorMsg('');
                }
              }}
              title="2026-10-08 规范：只对齐圆圈与对比素材，框由素材 alpha 边界包络自动推导（docs/标定规范_圆锚定与框推导_v1.md）"
            >
              {anchorMode ? '退出圆锚推导' : '圆锚推导模式'}
            </Button>
            {!anchorMode ? (
            <Button
              variant={drawing ? 'primary' : 'secondary'}
              onClick={() => setDrawing((d) => !d)}
              title="开启后在图上按住拖拽框选矩形区域；再次点击取消绘制"
            >
              {drawing ? '取消新增' : '新增区域'}
            </Button>
            ) : null}
            {selectedId ? (
              <>
                <Button size="sm" variant="secondary" onClick={() => onMirror(selectedId)} title="以屏幕垂直中线为轴镜像复制选中区域">
                  镜像（选中）
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditTarget(config.regions[selectedId] ? { id: selectedId, ...config.regions[selectedId] } : null)}>
                  编辑数值
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onDelete(selectedId)}>
                  删除
                </Button>
              </>
            ) : null}
            <div style={{ flex: 1 }} />
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void onRecognizePreview()}
              disabled={recognizing || sceneRegions.length === 0}
              title="对当前场景全部区域执行 OCR/pHash 识别预览，结果叠加到画布（开发机调试）"
            >
              {recognizing ? '识别中…' : '识别预览'}
            </Button>
            <Button size="sm" variant="ghost" onClick={onMirrorAlign} title="用左侧/己方坐标镜像覆盖右侧/敌方">
              镜像对齐
            </Button>
            {scene === 'battle' || scene === 'battle_7skills' ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={onCopySceneAll}
                disabled={sceneRegions.length === 0}
                title={`把当前场景全部区域复制到「${SCENE_LABELS[peerScene]}」：目标不存在则新增（id 按前缀映射、名称不变），已存在则加标号副本不覆盖`}
              >
                复制场景全部→{scene === 'battle' ? '7技能' : '4技能'}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => setExportOpen(true)}>
              导出 JSON
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void onSyncAll()} disabled={!isTauri} title="所有 regions_*.json 档位互相补齐到键并集（A 多的补到 B、B 多的补到 A，当前配置也参与）；只补缺失 id，不覆盖任何档位已标定的位置/大小">
              同步所有规格
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void openInExplorer(rootDir)} disabled={!isTauri || !rootDir} title={`在资源管理器中打开保存目标目录：${rootDir || '未探测'}（直写产物的肉眼自检）`}>
              打开标定文件夹
            </Button>
            {capturesDir ? (
              <Button size="sm" variant="ghost" onClick={() => void openInExplorer(capturesDir)} title={`在资源管理器中打开截图目录：${capturesDir}（标定截图与对局全量帧同目录、时间戳文件名混存，按修改时间区分）`}>
                打开截图目录
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={onClearScene} disabled={sceneRegions.length === 0}>
              清空场景
            </Button>
            <Button size="sm" variant="ghost" onClick={onResetConfig} title="清空全部场景区域并回到浏览模式">
              重置配置
            </Button>
          </div>

          {/* 左右布局：左 = 图片操作区域（画布 + 截图信息 + 微调 + 提示）；右 = 标定区域列表 + 保存导出
              （画布与列表同屏并列，选中框即可直接看到对应区域信息，无需上下滚动） */}
          <div style={{ display: 'flex', gap: spacing.lg, alignItems: 'flex-start' }}>
            {/* 左：图片操作区域（宽度自适应 + 高度按左栏宽度吃满，见上方 layout effect） */}
            <div ref={canvasBoxRef} style={{ flex: 1, minWidth: 0 }}>
              <RegionCanvas
                imageUrl={image.url}
                natW={image.natW}
                natH={image.natH}
                height={canvasH > 0 ? canvasH : undefined}
                regions={sceneRegions}
                selectedId={selectedId}
                drawing={drawing}
                onSelect={handleCanvasSelect}
                onRegionCreated={onRegionCreated}
                onRegionChanged={onRegionChanged}
                onZoomChange={setZoom}
                recognitionResults={recognitionResults}
                focusRequest={focusRequest}
              />

              {/* 截图信息横幅（对齐 Flutter `_screenshotName  WxH 宽高比 档位 缩放`） */}
              {image ? (
                <div
                  style={{
                    display: 'inline-flex',
                    gap: spacing.sm,
                    alignItems: 'center',
                    marginTop: spacing.sm,
                    padding: '4px 8px',
                    background: 'rgba(0,0,0,0.55)',
                    borderRadius: borderRadius.r6,
                    fontSize: 11,
                    color: '#fff',
                    flexWrap: 'wrap',
                  }}
                >
                  <span>{image.label}</span>
                  <span>{image.natW}×{image.natH}</span>
                  <span>宽高比 {(image.natW / image.natH).toFixed(2)}</span>
                  <span>档位 {resolveFamilyLabel(image.natW, image.natH)}</span>
                  <span>缩放 {zoom.toFixed(1)}×</span>
                </div>
              ) : null}

              {/* 微调方向按钮（选中区域时显示） */}
              {selectedId ? (
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4, marginTop: spacing.sm }}>
                  <MicroButton onClick={() => moveSelected(0, -2)} title="上移 2px">↑</MicroButton>
                  <MicroButton onClick={() => moveSelected(-2, 0)} title="左移 2px">←</MicroButton>
                  <MicroButton onClick={() => moveSelected(2, 0)} title="右移 2px">→</MicroButton>
                  <MicroButton onClick={() => moveSelected(0, 2)} title="下移 2px">↓</MicroButton>
                </div>
              ) : null}

              {/* 操作提示文案（对齐 Flutter 绘制/编辑模式提示） */}
              <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: spacing.sm }}>
                {drawing
                  ? '绘制模式：在图上按住拖拽框选矩形区域。'
                  : selectedId
                    ? '编辑模式：拖动区域移动；拖 4 角手柄缩放；拖框上边线上方的圆点旋转；↑↓←→ 微调。'
                    : '浏览模式：滚轮缩放、空白处拖动平移；点击区域进入编辑。'}
              </div>

              {/* 圆锚模式：素材对齐预览条（半透明素材+蓝圆+推导红框，按比例对照主画布） */}
              {anchorMode && anchorCircle && anchorSprite && image && Object.keys(anchorSprites).length ? (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: spacing.sm, padding: spacing.sm, background: '#111', borderRadius: borderRadius.md }}>
                  {anchorSceneKeys.filter((k) => (anchorSide === 'left' ? !k.startsWith('right') && !k.startsWith('enemy') && !k.startsWith('battle7') : (k.startsWith('right') || k.startsWith('enemy')) && !k.startsWith('battle7'))).map((key) => {
                    const sprite = anchorSprites[key];
                    if (!sprite) return null;
                    const side = key.startsWith('right') || key.startsWith('enemy') ? 'right' : 'left';
                    const slot = Number(key.split('_')[2] ?? 1) || 1;
                    const sp = anchorSprite[side];
                    const c = anchorCircle[side];
                    const size = sp.size;
                    const cell = 120; // 预览格边长（px）；圆直径按比例映射
                    const dPx = c.d * image.natH;
                    const rect = anchorDerived?.boxes[key];
                    return (
                      <div key={key} style={{ position: 'relative', width: cell, height: cell, background: '#222', borderRadius: borderRadius.r6, overflow: 'hidden' }}>
                        {/* 素材（镜像敌方）按素材层几何映射进格子 */}
                        <img src={sprite.url} alt="" style={{
                          position: 'absolute',
                          width: size / 1.55, height: size / 1.55,
                          left: '50%', top: '50%',
                          transform: `translate(-50%,-50%) ${side === 'right' ? 'scaleX(-1)' : ''}`,
                          opacity: 0.55, objectFit: 'contain',
                        }} />
                        {/* 蓝圆（圆层，按 d/size 相对比例） */}
                        <div style={{
                          position: 'absolute', left: '50%', top: '50%',
                          width: `${(dPx / size) * 100}%`, aspectRatio: '1',
                          transform: 'translate(-50%,-50%)',
                          border: '2px solid rgba(80,180,255,0.9)', borderRadius: '50%',
                        }} />
                        {/* 推导红框（按框/素材相对比例） */}
                        {rect ? (
                          <div style={{
                            position: 'absolute', left: '50%', top: '50%',
                            width: `${(rect[2] / size) * 100}%`, height: `${(rect[3] / size) * 100}%`,
                            transform: `translate(calc(-50% + ${(rect[0] + rect[2] / 2 - (sp.sx * image.natW)) / size * 100}%), calc(-50% + ${(rect[1] + rect[3] / 2 - ((sp.sy + (slot - 1) * sp.step) * image.natH)) / size * 100}%))`,
                            border: '2px solid rgba(255,60,60,0.95)',
                          }} />
                        ) : null}
                        <div style={{ position: 'absolute', left: 4, top: 2, fontSize: 10, color: '#fff', textShadow: '0 1px 2px #000' }}>
                          {key.replace(/_(pet|pet)_?/, ' ').replace('_avatar', '')}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>

            {/* 右栏：当前场景区域列表 + 保存 / 导出（与画布同屏并列，选中框即可就地查看对应区域信息）
                列表置于右栏顶部：选中框时列表滚动定位到对应行，就近可读，无需上下滚动整页 */}
            <div style={{ width: 340, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
              {/* 圆锚推导面板（规范：人只对齐圆与素材；框=素材 bbox 包络+5% 自动推导） */}
              {anchorMode && anchorCircle && anchorSprite && image ? (
                <div style={{ padding: spacing.lg, background: colors.surface, borderRadius: borderRadius.xl, boxShadow: '0 2px 6px rgba(0,0,0,0.06)' }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>圆锚推导（{scene}）</div>
                  <div style={{ display: 'flex', gap: 4, marginBottom: spacing.sm }}>
                    <Button size="sm" variant={anchorLayer === 'circle' ? 'primary' : 'secondary'} onClick={() => setAnchorLayer('circle')}>调圆层</Button>
                    <Button size="sm" variant={anchorLayer === 'sprite' ? 'primary' : 'secondary'} onClick={() => setAnchorLayer('sprite')}>调素材层</Button>
                    <div style={{ flex: 1 }} />
                    <Button size="sm" variant={anchorSide === 'left' ? 'primary' : 'ghost'} onClick={() => setAnchorSide('left')}>我方</Button>
                    <Button size="sm" variant={anchorSide === 'right' ? 'primary' : 'ghost'} onClick={() => setAnchorSide('right')}>敌方</Button>
                  </div>
                  {anchorLayer === 'circle'
                    ? ([
                        ['圆心X', 'cx', 0, 1, 0.0002, 0.0006],
                        ['首行圆心Y', 'y0', 0, 1, 0.0002, 0.0006],
                        ['圆直径', 'd', 0.02, 0.2, 0.0005, 0.001],
                        ['行距', 'step', 0.05, 0.2, 0.0005, 0.001],
                      ] as const).map(([label, key, min, max, res, fine]) => (
                        <AnchorSlider key={key} label={label} value={anchorCircle[anchorSide][key]}
                          min={min} max={max} res={res} fine={fine}
                          onChange={(v) => setAnchorParam('circle', anchorSide, key, v)} />
                      ))
                    : ([
                        ['素材中心X', 'sx', 0, 1, 0.0002, 0.0006],
                        ['首行素材Y', 'sy', 0, 1, 0.0002, 0.0006],
                        ['素材行距', 'step', 0.05, 0.2, 0.0005, 0.001],
                        ['素材大小px', 'size', 20, 600, 2, 6],
                      ] as const).map(([label, key, min, max, res, fine]) => (
                        <AnchorSlider key={key} label={label} value={anchorSprite[anchorSide][key]}
                          min={min} max={max} res={res} fine={fine}
                          onChange={(v) => setAnchorParam('sprite', anchorSide, key, v)} />
                      ))}
                  <Button size="sm" variant="primary" onClick={applyAnchorDerived} disabled={!anchorDerived} style={{ width: '100%', marginTop: spacing.sm }}>
                    应用推导到当前场景
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void initAnchor()} style={{ width: '100%', marginTop: 4 }}>
                    重置圆锚（回到现有区域初值）
                  </Button>
                  {anchorMsg ? (
                    <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: spacing.sm, wordBreak: 'break-all' }}>{anchorMsg}</div>
                  ) : null}
                </div>
              ) : null}
              {/* 当前场景区域列表（固定限高，内部滚动；点击仅高亮，不带动画布/整页） */}
              <div style={{ padding: spacing.lg, background: colors.surface, borderRadius: borderRadius.xl, boxShadow: '0 2px 6px rgba(0,0,0,0.06)' }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm }}>
                  当前场景区域
                  <span style={{ fontSize: 11, fontWeight: 400, color: colors.textTertiary }}>（{sceneRegions.length}）</span>
                </div>
                {sceneRegions.length === 0 ? (
                  <div style={{ fontSize: 12, color: colors.textTertiary, padding: spacing.sm }}>
                    该场景暂无区域，点「新增区域」后在图上拖画矩形。
                  </div>
                ) : (
                  <div
                    ref={regionListRef}
                    style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs, minHeight: 160, maxHeight: canvasH > 0 ? Math.max(240, canvasH - 190) : 420, overflowY: 'auto', paddingRight: spacing.xs }}
                  >
                    {sceneRegions.map((r, idx) => (
                      <RegionRow
                        key={r.id}
                        index={idx + 1}
                        id={r.id}
                        name={r.name}
                        overlayLayer={r.overlay_layer}
                        selected={r.id === selectedId}
                        canCopyTo={scene === 'battle' || scene === 'battle_7skills'}
                        copyToLabel={scene === 'battle' ? '7技' : '4技'}
                        handlers={rowHandlers}
                      />
                    ))}
                  </div>
                )}
              </div>

              {/* 保存 / 导出到 assets/config */}
              <div style={{ padding: spacing.lg, background: colors.surface, borderRadius: borderRadius.xl, boxShadow: '0 2px 6px rgba(0,0,0,0.06)' }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>保存 / 导出</div>
                <input
                  value={fileName}
                  onChange={(e) => setFileName(e.target.value)}
                  placeholder="regions_<bucket>.json"
                  style={{
                    width: '100%',
                    padding: '6px 8px',
                    borderRadius: borderRadius.md,
                    border: `1px solid ${colors.border}`,
                    fontSize: 12,
                    color: colors.text,
                    background: colors.surface,
                    boxSizing: 'border-box',
                    marginBottom: spacing.sm,
                  }}
                />
                <Button fullWidth onClick={saveRegions}>
                  {scene === 'lineup_image' ? '导出 lineup_image_pc.json' : `保存 ${fileName.trim() || 'regions_new.json'}`}
                </Button>
                <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: spacing.sm }}>
                  对战/首发/结算 → regions_&lt;bucket&gt;.json；阵容图 → lineup_image_pc.json（不走分档）。
                  比例坐标（0~1），随分辨率分档。
                </div>
                {/* 真机联动（ADR-013 AD-1 消费闭环；run-as 仅 debug 包有效，dev 构建工具不进用户面） */}
                {isTauri && scene !== 'lineup_image' && (
                  <div style={{ marginTop: spacing.md, paddingTop: spacing.sm, borderTop: `1px dashed ${colors.border}` }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: colors.text, marginBottom: spacing.xs }}>真机验证（debug 包）</div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: spacing.sm }}>
                      <select
                        value={adbSerial}
                        onChange={(e) => setAdbSerial(e.target.value)}
                        style={{
                          flex: 1,
                          padding: '4px 6px',
                          borderRadius: borderRadius.md,
                          border: `1px solid ${colors.border}`,
                          fontSize: 12,
                          color: colors.text,
                          background: colors.surface,
                        }}
                      >
                        {adbDevices.length === 0 && <option value="">无设备</option>}
                        {adbDevices.map((d) => (
                          <option key={d.serial} value={d.serial}>
                            {d.serial}（{d.state}）
                          </option>
                        ))}
                      </select>
                      <Button onClick={refreshAdbDevices} variant="ghost" title="重新枚举 adb 设备">刷新</Button>
                    </div>
                    <Button
                      fullWidth
                      onClick={pushRegionsToDevice}
                      disabled={adbDevices.length === 0 || pushing}
                      loading={pushing}
                      title="推送到 /data/data/{pkg}/files/regions_override（run-as，重启 App 进程后生效）"
                    >
                      推送本档到设备 regions_override
                    </Button>
                    {adbMsg && <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: spacing.sm, wordBreak: 'break-all' }}>{adbMsg}</div>}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 区域编辑对话框（数值精调 left/top/width/height/rotation；对齐 Flutter `_editRegion`） */}
      <RegionEditDialog
        open={editTarget !== null}
        region={editTarget}
        onClose={() => setEditTarget(null)}
        onSave={(id, ratio, name, overlayLayer) => {
          onRegionChanged(id, ratio);
          if (name && config.regions[id]) setConfig((prev) => ({ ...prev, regions: { ...prev.regions, [id]: { ...prev.regions[id], name } } }));
          updateOverlayLayer(id, overlayLayer);
        }}
      />

      {/* 导出 JSON 分组弹窗（对战/阵容图两组 + 复制；对齐 Flutter `_exportJson`） */}
      <ExportDialog open={exportOpen} config={config} onClose={() => setExportOpen(false)} />
    </div>
  );
}

// ── 子组件 ──────────────────────────────────────────────────

/** RegionRow 的稳定回调集（2026-10-13 渲染热路径修复）：id 作首参、经 ref 读最新
 *  config/selectedId，引用恒定——配合 memo(RegionRow)，拖动/缩放帧 110 行列表零重渲。 */
interface RegionRowHandlers {
  onSelect: (id: string) => void;
  onMeta: (id: string, patch: { id?: string; name?: string }) => void;
  onEdit: (id: string) => void;
  onCopyTo: (id: string) => void;
  onDelete: (id: string) => void;
}

const RegionRow = memo(function RegionRow({
  index,
  id,
  name,
  overlayLayer,
  selected,
  canCopyTo,
  copyToLabel,
  handlers,
}: {
  index: number;
  id: string;
  name: string;
  overlayLayer?: RegionOverlayLayer;
  selected: boolean;
  /** 是否渲染「复制到对侧场景」按钮（仅 battle/battle_7skills 场景）。 */
  canCopyTo: boolean;
  /** 复制目标短标签（7技/4技）。 */
  copyToLabel?: string;
  handlers: RegionRowHandlers;
}) {
  const [editId, setEditId] = useState(id);
  const [editName, setEditName] = useState(name);
  return (
    <div
      onClick={() => handlers.onSelect(id)}
      data-region-id={id}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        padding: spacing.sm,
        borderRadius: borderRadius.r10,
        border: `1px solid ${selected ? colors.primary : colors.border}`,
        background: selected ? colors.primarySoft : colors.surface,
        cursor: 'pointer',
      }}
    >
      <div style={{ display: 'flex', gap: spacing.xs, alignItems: 'center' }}>
        {/* 数字角标（对齐 Flutter CircleAvatar 序号） */}
        <span
          style={{
            width: 20,
            height: 20,
            borderRadius: borderRadius.r10,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: selected ? colors.primary : 'rgba(94,126,162,0.15)',
            color: selected ? '#FFFFFF' : colors.primary,
            fontSize: 11,
            fontWeight: 600,
            flexShrink: 0,
          }}
        >
          {index}
        </span>
        <input
          value={editId}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => setEditId(e.target.value)}
          onBlur={() => editId.trim() && handlers.onMeta(id, { id: editId.trim() })}
          style={{
            flex: 1,
            padding: '2px 6px',
            borderRadius: borderRadius.r6,
            border: `1px solid ${colors.border}`,
            fontSize: 12,
            color: colors.text,
            fontFamily: 'monospace',
            minWidth: 0,
          }}
        />
        <button
          onClick={(e) => {
            e.stopPropagation();
            handlers.onEdit(id);
          }}
          title="编辑数值"
          style={{ padding: '2px 6px', borderRadius: borderRadius.r6, border: `1px solid ${colors.border}`, background: colors.surface, fontSize: 11, cursor: 'pointer', color: colors.textSecondary }}
        >
          数值
        </button>
        {canCopyTo ? (
          <button
            onClick={(e) => {
              e.stopPropagation();
              handlers.onCopyTo(id);
            }}
            title={`复制到对侧战斗场景（目标不存在则新增，id 同名加 battle7 前缀映射；已存在则加标号副本不覆盖）`}
            style={{ padding: '2px 6px', borderRadius: borderRadius.r6, border: `1px solid ${colors.border}`, background: colors.surface, fontSize: 11, cursor: 'pointer', color: colors.textSecondary }}
          >
            复制到{copyToLabel}
          </button>
        ) : null}
        <button
          onClick={(e) => {
            e.stopPropagation();
            handlers.onDelete(id);
          }}
          title="删除"
          style={{ padding: '2px 6px', borderRadius: borderRadius.r6, border: `1px solid ${colors.error}`, background: colors.surface, fontSize: 11, cursor: 'pointer', color: colors.error }}
        >
          删
        </button>
      </div>
      <input
        value={editName}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => setEditName(e.target.value)}
        onBlur={() => editName.trim() && handlers.onMeta(id, { name: editName.trim() })}
        placeholder="区域名（如 左侧精灵头像1）"
        style={{
          width: '100%',
          padding: '2px 6px',
          borderRadius: borderRadius.r6,
          border: `1px solid ${colors.border}`,
          fontSize: 12,
          color: colors.text,
          background: colors.surface,
          boxSizing: 'border-box',
        }}
      />
      {/* 叠层标签（与 scene 正交；非空即表示该叠层出现，不参与场景切分） */}
      {overlayLayer ? (
        <span
          style={{
            alignSelf: 'flex-start',
            padding: '1px 6px',
            borderRadius: borderRadius.r6,
            border: `1px solid ${colors.primary}`,
            background: colors.primarySoft,
            color: colors.primary,
            fontSize: 10,
          }}
        >
          叠层 · {OVERLAY_LAYER_LABELS[overlayLayer]}
        </span>
      ) : null}
    </div>
  );
});

/** 微调方向按钮。 */
function MicroButton({ onClick, title, children }: { onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      title={title}
      style={{
        width: 28,
        height: 28,
        borderRadius: borderRadius.r6,
        border: `1px solid ${colors.border}`,
        background: colors.surface,
        color: colors.text,
        fontSize: 14,
        lineHeight: 1,
        cursor: 'pointer',
      }}
    >
      {children}
    </button>
  );
}

// ── 区域编辑对话框（数值精调，对齐 Flutter `_editRegion`） ────────

function RegionEditDialog({
  open,
  region,
  onClose,
  onSave,
}: {
  open: boolean;
  region: RegionDefinition | null;
  onClose: () => void;
  onSave: (id: string, ratio: RegionRatio, name: string, overlayLayer: RegionOverlayLayer | null) => void;
}) {
  const [name, setName] = useState('');
  const [top, setTop] = useState('');
  const [left, setLeft] = useState('');
  const [width, setWidth] = useState('');
  const [height, setHeight] = useState('');
  const [rot, setRot] = useState('');
  // 叠层标签：'' = 无（普通场景区域）
  const [overlay, setOverlay] = useState<RegionOverlayLayer | ''>('');

  // 打开时回填当前值
  useEffect(() => {
    if (!region) return;
    setName(region.name);
    setTop(region.ratio.top_ratio.toFixed(4));
    setLeft(region.ratio.left_ratio.toFixed(4));
    setWidth(region.ratio.width_ratio.toFixed(4));
    setHeight(region.ratio.height_ratio.toFixed(4));
    setRot(region.ratio.rotation.toFixed(1));
    setOverlay(region.overlay_layer ?? '');
  }, [region]);

  const num = (v: string, fallback = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };

  const submit = () => {
    if (!region) return;
    onSave(
      region.id,
      {
        top_ratio: clamp01(num(top)),
        left_ratio: clamp01(num(left)),
        width_ratio: clamp01(num(width)),
        height_ratio: clamp01(num(height)),
        rotation: num(rot),
      },
      name.trim(),
      overlay || null,
    );
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={region ? `编辑区域: ${region.id}` : '编辑区域'}
      maxWidth={420}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button onClick={submit}>保存</Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
        <FieldLabel label="名称">
          <input value={name} onChange={(e) => setName(e.target.value)} style={fieldInputStyle} />
        </FieldLabel>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: spacing.sm }}>
          <FieldLabel label="left（比例 0~1）">
            <input value={left} onChange={(e) => setLeft(e.target.value)} style={fieldInputStyle} />
          </FieldLabel>
          <FieldLabel label="top（比例 0~1）">
            <input value={top} onChange={(e) => setTop(e.target.value)} style={fieldInputStyle} />
          </FieldLabel>
          <FieldLabel label="width（比例 0~1）">
            <input value={width} onChange={(e) => setWidth(e.target.value)} style={fieldInputStyle} />
          </FieldLabel>
          <FieldLabel label="height（比例 0~1）">
            <input value={height} onChange={(e) => setHeight(e.target.value)} style={fieldInputStyle} />
          </FieldLabel>
        </div>
        <FieldLabel label="旋转角度 (°)（顺时针为正，技能名称等倾斜文字；0 为水平）">
          <input value={rot} onChange={(e) => setRot(e.target.value)} style={fieldInputStyle} />
        </FieldLabel>
        {region ? (
          <div style={{ fontSize: 12, color: colors.primary }}>所属场景: {SCENE_LABELS[region.scene]}</div>
        ) : null}
        <FieldLabel label="叠层标签（叠加在战斗主背景之上；留空 = 普通场景区域）">
          <select
            value={overlay}
            onChange={(e) => setOverlay(e.target.value as RegionOverlayLayer | '')}
            style={fieldInputStyle}
          >
            <option value="">（无 · 普通场景区域）</option>
            {REGION_OVERLAY_LAYERS.map((l) => (
              <option key={l} value={l}>
                {OVERLAY_LAYER_LABELS[l]}（{l}）
              </option>
            ))}
          </select>
        </FieldLabel>
      </div>
    </Modal>
  );
}

function FieldLabel({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: colors.textSecondary }}>
      {label}
      {children}
    </label>
  );
}

const fieldInputStyle: React.CSSProperties = {
  width: '100%',
  padding: '6px 8px',
  borderRadius: borderRadius.r6,
  border: `1px solid ${colors.border}`,
  fontSize: 12,
  color: colors.text,
  background: colors.surface,
  boxSizing: 'border-box',
  fontFamily: 'monospace',
};

// ── 导出 JSON 分组弹窗（对战/阵容图两组 + 复制，对齐 Flutter `_exportJson`） ────

function ExportDialog({ open, config, onClose }: { open: boolean; config: RegionConfig; onClose: () => void }) {
  const build = (keepLineup: boolean) =>
    exportJson({
      ...config,
      regions: Object.fromEntries(
        Object.entries(config.regions).filter(([, v]) => (v.scene === 'lineup_image') === keepLineup),
      ),
    });
  const battleJson = build(false);
  const lineupJson = build(true);

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // 忽略剪贴板失败（不阻断导出查看）
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="导出区域配置（按场景分组）"
      maxWidth={520}
      footer={<Button onClick={onClose}>关闭</Button>}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
        <JsonBlock title="① 对战区域 → regions_<bucket>.json" json={battleJson} onCopy={() => copy(battleJson)} />
        <JsonBlock title="② 阵容图区域 → lineup_image_pc.json" json={lineupJson} onCopy={() => copy(lineupJson)} />
      </div>
    </Modal>
  );
}

function JsonBlock({ title, json, onCopy }: { title: string; json: string; onCopy: () => void }) {
  return (
    <div>
      <div style={{ fontSize: 12, fontWeight: 600, color: colors.text, marginBottom: 4 }}>{title}</div>
      <div style={{ position: 'relative', borderRadius: borderRadius.r6, background: 'rgba(0,0,0,0.06)', maxHeight: 200, overflow: 'auto' }}>
        <pre style={{ margin: 0, padding: '8px 8px 40px', fontSize: 10, fontFamily: 'monospace', color: colors.text, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
          {json}
        </pre>
        <button
          onClick={onCopy}
          title="复制此组 JSON"
          style={{ position: 'sticky', bottom: 4, left: '100%', transform: 'translateX(-104%)', display: 'block', padding: '2px 8px', borderRadius: borderRadius.r6, border: `1px solid ${colors.border}`, background: colors.surface, fontSize: 11, cursor: 'pointer', color: colors.primary }}
        >
          复制
        </button>
      </div>
    </div>
  );
}
