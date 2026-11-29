// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 识别结果对照页（Desktop 开发机工具 · 实施规范 v1 §4.2，2026-08-27）
 *
 * 职责：加载 Android 真机导出的 `recog_verify/` 目录（adb pull），可视化对照识别结果并人工确认真值：
 * - 样本列表：缩略图 + 场景 + 整体 confidence + 复核状态，可筛选（未复核/已修正/区域问题）
 * - 单张对照：原图 + 叠加精灵框（regions_used.json）+ 每槽识别结果（精灵名 + confidence，
 *   高置信绿 / 低置信红）
 * - 真值编辑：每槽标记 correct / fixed / low_conf / missed（fixed 需输入正确精灵名）
 * - 区域问题标记：点击叠加框 → 标记「框偏」入 region_issues
 * - 保存 truth.json（浏览器下载到样本目录）+ 导出修正清单（供模板补录 §4.3 与评估 §4.4）
 *
 * 样本来源（B 批 B3，2026-09-10 新增）：
 * - 「本地目录（adb pull）」：原有离线兜底模式，行为完全不变（默认）。
 * - 「服务端拉取」：经 floatingSampleApi 列批次 → 下载批次 ZIP → sampleBatchZip 数据提取
 *   （Java ZipOutputStream 产物需走中央目录解析）→ 映射为既有 Sample（含其它用户回流样本），
 *   复用同一套真值编辑/导出逻辑；并新增「标定区域数值修正 → 回传服务端该档位」闭环。
 *   服务端样本没有本地目录，Tauri `save_truth` 直写不适用 → truth 一律走浏览器下载。
 *
 * 实现说明：
 * - 纯前端（webkitdirectory 选目录 + File API 读 + URL.createObjectURL 显示），
 *   浏览器环境仅下载 truth.json；Tauri 环境经 dialog 选根目录后由 `save_truth` 命令直写回样本目录
 * - 本页不自己跑识别，仅读 Android 导出的 result.json（验证目标是 Android Rust 识别链路）
 * - 图鉴搜索选择器为增强项 [TODO-增强]（v1 用文本输入正确精灵名）
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L2-018（颜色/间距复用 shared-ui tokens，无内联十六进制）
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { colors, spacing, Button, SectionTitle, borderRadius } from '@loyshowdown/shared-ui';
import { readZipEntries } from '../../lib/sampleBatchZip';
import {
  downloadFloatingBatch,
  fetchLatestCalibration,
  listFloatingSamples,
  submitCalibrationOverride,
  type CalibrationRegionRatio,
  type FloatingBatchSummary,
} from '../../lib/floatingSampleApi';
import { getConfiguredServerUrl } from '../../lib/gatewayConfig';
import {
  RegionScene,
  RegionConfig,
  RegionRatio,
  RegionDefinition,
  REGION_SCENES,
  SCENE_LABELS,
  parseConfig,
  exportJson,
  replaceSceneRegions,
  regionsFilenameFor,
  clamp01,
  OVERLAY_LAYER_LABELS,
  type RegionOverlayLayer,
} from '../../lib/regionCalibration';
import RegionCanvas from './RegionCalibratorCanvas';
import { getAccessToken } from '@web/stores/authStore';

/** 是否运行在 Tauri 壳内（用于切换到 fs 直写 truth.json）。 */
const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

// ── 数据契约（实施规范 v1 §3） ─────────────────────────────────

interface SlotResult {
  slot: number;
  form_id: number;
  pet_name: string;
  display_name: string | null;
  skills: string[];
  hp_percent: number | null;
  confidence: number;
}

interface ResultJson {
  scene_type: string;
  tier: string;
  confidence: number;
  my_team: SlotResult[];
  enemy_team: SlotResult[];
  /** 任意区域 OCR 文本（键=区域 id，值=该区域 OCR 文本）。全字段对齐 2026-08-31：老样本可能缺该字段。 */
  region_texts?: Record<string, string>;
}

interface RegionDef {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 顺时针旋转角（度），缺省 0（技能名等倾斜区域非 0）。 */
  rotation?: number;
  /** 标定资产原始 id（未做管线前缀适配，如 battle 场景 `ally_pet_avatar`）；老样本缺省回退 id。 */
  calib_id?: string;
  /** 标定名称（对照页区域列表/画布标签显示）。 */
  name?: string;
}

interface RegionsUsedJson {
  family_id: string;
  /** 平台族（pc / mobile）。服务端回流产物 regions_used.json 带该字段，回传标定时原样透传。 */
  platform_family?: string;
  resolution: string;
  scene: string;
  regions: RegionDef[];
}

type ReviewKind = 'correct' | 'fixed' | 'low_conf' | 'missed';

interface TruthSlot {
  slot: number;
  pet_name: string;
  display_name: string | null;
  review: ReviewKind;
}

/** 任意标定区域 OCR 文本真值（不限于精灵头像槽）。recognized 尽力从 result 反查，可为空。 */
interface RegionTextCorrection {
  region_id: string;
  recognized: string;
  corrected: string;
}

interface TruthJson {
  sample_id: string;
  reviewed: boolean;
  /** 场景真值（可由用户在 UI 修正，初始取 result.scene_type）。 */
  scene_type: string;
  /** 段位真值（大师以下敌方无精灵槽，敌方不进 truth）。 */
  tier: string;
  my_team: TruthSlot[];
  enemy_team: TruthSlot[];
  /** 框偏/区域问题：region id 列表。 */
  region_issues: string[];
  /** 任意区域 OCR 文本真值（含非精灵槽区域）。 */
  region_texts: RegionTextCorrection[];
  reviewer: string;
  reviewed_at: string;
}

interface Sample {
  /** 设备名（recog_verify 一级目录；服务端样本固定为 'server'）。 */
  device: string;
  /** 样本目录相对路径（device/epoch_seq；服务端样本为 server/<batch_id>/<shot_id>）。 */
  dir: string;
  /** 来源：local = 本地目录（webkitdirectory/adb pull，可 Tauri 直写）；server = 服务端回流（truth 走下载）。 */
  origin: 'local' | 'server';
  /** 目录内文件（name → File）。 */
  files: Record<string, File>;
  /** shot.png 对象 URL（显示用）。 */
  shotUrl: string;
  result: ResultJson | null;
  regionsUsed: RegionsUsedJson | null;
  truth: TruthJson | null;
  /** 当前编辑中的真值（未保存）。 */
  draft: TruthJson | null;
}

// ── 常量 ──────────────────────────────────────────────────────

/** 高置信阈值（实施规范 v1 §4.4：confidence < 0.7 视为低置信，UI 红显；最终阈值由评估校准）。 */
const HIGH_CONF = 0.7;

/**
 * 场景真值可选值（对齐 Rust `SceneType` + recognition_eval.py `SCENES` 常量）。
 * 关键：UI 渲染槽位/区域全部依据「用户在 UI 修正后的场景」，而非 result.scene_type。
 */
const SCENE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'starter_select', label: '首发选择' },
  { value: 'battle_4skills', label: '对战（4技能）' },
  { value: 'battle_7skills', label: '对战（7技能）' },
  { value: 'battle_result', label: '结算' },
  { value: 'unknown', label: '未知' },
];

/** 段位真值可选值（对齐 Rust `Tier`）。 */
const TIER_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'MasterBelow', label: '大师以下（敌方不显示精灵）' },
  { value: 'MasterAbove', label: '大师以上' },
  { value: 'Unknown', label: '未知' },
];

function sceneLabel(value: string): string {
  return SCENE_OPTIONS.find((o) => o.value === value)?.label ?? value;
}

function tierLabel(value: string): string {
  return TIER_OPTIONS.find((o) => o.value === value)?.label ?? value;
}

/**
 * 归一化段位字符串为前端 TIER_OPTIONS 的 PascalCase 取值。
 * 背景：Android 写入 result.json 的 tier 是 Rust 序列化的小写（master_below / master_above / unknown），
 * 而 TIER_OPTIONS / setTier / renderSide 一律比较 PascalCase（MasterBelow 等）。若不归一化，
 * 「大师以下自动清空敌方」在初始加载（draft 取自 result.tier 小写）时不生效。
 */
function normalizeTier(value: string | undefined | null): string {
  const map: Record<string, string> = {
    master_below: 'MasterBelow',
    master_above: 'MasterAbove',
    unknown: 'Unknown',
    MasterBelow: 'MasterBelow',
    MasterAbove: 'MasterAbove',
    Unknown: 'Unknown',
  };
  return map[value ?? ''] ?? 'Unknown';
}

/** 归一化一份真值：段位对齐 PascalCase；大师以下时敌方无精灵槽，强制清空 enemy_team（不进 truth）。 */
function normalizeDraft(d: TruthJson): TruthJson {
  const tier = normalizeTier(d.tier);
  return {
    ...d,
    tier,
    ...(tier === 'MasterBelow' ? { enemy_team: [] } : {}),
  };
}

/** 该场景下每侧的槽位数（决定 UI 渲染几行）：首发 6 槽 / 对战 1 槽 / 结算·未知 0 槽。 */
function slotsPerSide(scene: string): number {
  if (scene === 'starter_select') return 6;
  if (scene === 'battle_4skills' || scene === 'battle_7skills') return 1;
  return 0;
}

/**
 * 场景槽位 → 区域 id 映射（由「修正后的场景」决定，防结果场景误判导致区域映射错乱）。
 * 注意：result.scene_type 用 Rust 命名（battle_4skills），而 regions_used.scene 用区域层命名（battle），
 * 此函数以 Rust 场景命名判断，并把 battle 两档都映射到 my/enemy_pet_avatar。
 */
function regionIdForSlot(scene: string, side: 'my' | 'enemy', slot: number): string | null {
  if (scene === 'starter_select') {
    return side === 'my' ? `left_pet_${slot + 1}_avatar` : `right_pet_${slot + 1}_avatar`;
  }
  if (scene === 'battle_4skills' || scene === 'battle_7skills') {
    return side === 'my' ? 'my_pet_avatar' : 'enemy_pet_avatar';
  }
  return null;
}

/**
 * 按目录相对路径聚合 webkitdirectory 文件为样本列表。
 *
 * 兼容 webkitdirectory 的层级行为（被选目录名会作为首段）。样本以「含 shot.png/jpg 的
 * 目录」为准，无论用户选到 `recog_verify` / `files` / 某设备目录，都剥离上层前缀，
 * 得到 `device/epoch_seq` 相对路径：
 * - len>=4：recog_verify/device/epoch_seq/shot.png → device=parts[len-3]，dir=device/epoch_seq
 * - len==3：device/epoch_seq/shot.png             → device=parts[0]，dir=device/epoch_seq
 * 最终 dir 为相对 recog_verify 根的 device/epoch_seq，与 save_truth 的 root.join(rel) 对齐。
 */
function parseSamples(files: File[]): Sample[] {
  const dirs = new Map<string, { device: string; dir: string; files: Record<string, File>; hasShot: boolean }>();
  for (const f of files) {
    const parts = f.webkitRelativePath.split('/');
    if (parts.length < 2) continue; // 至少 device/epoch_seq/file
    const n = parts.length;
    // 设备名与样本目录取自「shot 所在目录」向上两级，剥离所选目录/更上层前缀
    const device = n >= 4 ? parts[n - 3] : parts[0];
    const dir = n >= 4 ? `${device}/${parts[n - 2]}` : `${parts[0]}/${parts[1]}`;
    const name = parts[n - 1];
    const entry = dirs.get(dir) ?? { device, dir, files: {}, hasShot: false };
    entry.files[name] = f;
    if (name === 'shot.png' || name === 'shot.jpg') entry.hasShot = true;
    dirs.set(dir, entry);
  }
  return Array.from(dirs.values())
    .filter((e) => e.hasShot)
    .map((entry) => {
      const shot = entry.files['shot.png'] ?? entry.files['shot.jpg'];
      return {
        device: entry.device,
        dir: entry.dir,
        origin: 'local' as const,
        files: entry.files,
        shotUrl: shot ? URL.createObjectURL(shot) : '',
        result: null,
        regionsUsed: null,
        truth: null,
        draft: null,
      };
    });
}

/** 读取样本的 result.json / regions_used.json / truth.json（异步）。 */
async function hydrateSample(sample: Sample): Promise<Sample> {
  const readJson = async (name: string): Promise<unknown | null> => {
    const file = sample.files[name];
    if (!file) return null;
    try {
      return JSON.parse(await file.text());
    } catch {
      return null;
    }
  };
  const [result, regionsUsed, truth] = await Promise.all([
    readJson('result.json'),
    readJson('regions_used.json'),
    readJson('truth.json'),
  ]);
  const truthJson = truth ? normalizeDraft(truth as TruthJson) : null;
  return {
    ...sample,
    result: (result as ResultJson | null) ?? null,
    regionsUsed: (regionsUsed as RegionsUsedJson | null) ?? null,
    truth: truthJson,
    draft: truthJson,
  };
}

/** 下载 JSON 文件（truth.json / 修正清单）。 */
function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ── 服务端回流批次 → Sample 映射（B 批 B3） ───────────────────

/** UTF-8 解码器（ZIP 成员 JSON 解析用；容错模式，坏字节不抛）。 */
const ZIP_TEXT_DECODER = new TextDecoder('utf-8', { fatal: false });

/** 服务端 labels.json 元素（batch_schema v2：无 display_name / skills / hp_percent）。 */
interface ServerLabel {
  side: 'my' | 'enemy';
  slot: number;
  pet_name: string;
  form_id: string;
  confidence?: number;
}

/**
 * 标定编辑行（对照页画布 / 数值精调用）。
 *
 * 双 id（2026-09-10 全区域扩展）：
 * - `calibId` = 标定资产原始 id（`regions_*.json` 的键）——导出/回写档位文件、回传服务端用它；
 * - `pipelineId` = 管线 id（`ally_`/`battle7_ally_` → `my_` 前缀适配）——对照页叠加框 /「框偏」/
 *   区域 OCR 文本真值用它（与 result.region_texts 键一致）。
 * 两者在 lineup 场景相同，在 battle/battle7 场景不同，故必须分别持有。
 */
interface CalibRow {
  calibId: string;
  pipelineId: string;
  name: string;
  top_ratio: number;
  left_ratio: number;
  width_ratio: number;
  height_ratio: number;
  rotation: number;
  /** 叠层标签（`overlay_layer`，与 scene 正交）。来自服务端配置载入；管线帧 `regions_used` 不含叠层区。 */
  overlayLayer?: RegionOverlayLayer;
}

/** 解析 ZIP 成员 JSON；缺失/损坏返回 null（单个成员坏不让整批失败）。 */
function parseMemberJson<T>(bytes: Uint8Array | undefined): T | null {
  if (!bytes || bytes.length === 0) return null;
  try {
    return JSON.parse(ZIP_TEXT_DECODER.decode(bytes)) as T;
  } catch {
    return null;
  }
}

/** 人类可读字节数（服务端批次 size 字段展示用）。 */
function humanSize(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/** epoch ms → 本地时间可读格式（yyyy-MM-dd HH:mm:ss）。 */
function formatLocalTime(ms: number): string {
  if (!ms) return '—';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * 解析 `regions_used.resolution`（如 `2670x1200`）为像素尺寸；解析失败 null。
 * 用于「比例 ↔ 像素」换算：编辑比例 → 叠加框像素、当前帧像素区域 → 初始比例。
 */
function parseResolution(resolution: string | undefined): { w: number; h: number } | null {
  const m = /(\d+)\s*[xX×]\s*(\d+)/.exec(resolution ?? '');
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!w || !h) return null;
  return { w, h };
}

/** `regions_used.scene` → 标定场景枚举（未知/缺失兜底 lineup_selection）。 */
function asRegionScene(scene: string | undefined): RegionScene {
  return (scene && (REGION_SCENES as string[]).includes(scene) ? scene : 'lineup_selection') as RegionScene;
}

/** 空标定配置（Tauri 无既有档位文件时作为合并基底）。 */
function emptyRegionConfig(): RegionConfig {
  return { version: 1, coordinate_mode: 'relative_to_screen', screen_orientation: 'landscape', regions: {} };
}

/**
 * `regions_used.json` 的像素区域 → 标定编辑行（比例）。
 * 老样本无 `calib_id`/`name`/`rotation`（且只含小头像）时兜底：calibId=pipelineId、name=id、rotation=0。
 */
function calibRowsFromRegionsUsed(regions: RegionDef[], frame: { w: number; h: number }): CalibRow[] {
  return regions.map((r) => ({
    calibId: r.calib_id || r.id,
    pipelineId: r.id,
    name: r.name || r.id,
    top_ratio: clamp01(frame.h ? r.y / frame.h : 0),
    left_ratio: clamp01(frame.w ? r.x / frame.w : 0),
    width_ratio: clamp01(frame.w ? r.w / frame.w : 0),
    height_ratio: clamp01(frame.h ? r.h / frame.h : 0),
    rotation: r.rotation ?? 0,
  }));
}

/** 服务端 `calibrate/latest` 响应 → 完整标定配置（复用 parseConfig 容错解析）；无 regions 返回 null。 */
function extractCalibrationConfig(latest: unknown): RegionConfig | null {
  const cfg = (latest as { config?: unknown } | null)?.config;
  if (!cfg || typeof cfg !== 'object') return null;
  try {
    const parsed = parseConfig(JSON.stringify(cfg));
    return Object.keys(parsed.regions).length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 服务端配置 → 标定编辑行（仅取指定场景）。
 * `pipelineId` 由「calibId → 管线 id」映射回填（当前帧 regions_used 提供），缺省回退 calibId。
 */
function calibRowsFromConfig(
  cfg: RegionConfig,
  scene: RegionScene,
  pipelineByCalibId: Map<string, string>,
): CalibRow[] {
  return Object.entries(cfg.regions)
    .filter(([, r]) => r.scene === scene)
    .map(([id, r]) => ({
      calibId: id,
      pipelineId: pipelineByCalibId.get(id) ?? id,
      name: r.name || id,
      top_ratio: clamp01(r.ratio.top_ratio),
      left_ratio: clamp01(r.ratio.left_ratio),
      width_ratio: clamp01(r.ratio.width_ratio),
      height_ratio: clamp01(r.ratio.height_ratio),
      rotation: r.ratio.rotation ?? 0,
      // 叠层标签随行搬运（漏传 = 导出/回传时静默丢字段）
      ...(r.overlay_layer ? { overlayLayer: r.overlay_layer } : {}),
    }));
}

/** 标定编辑行 → 档位配置区域条目（导出/回传用；键 = 资产 id）。 */
function calibRowsToRegionEntries(
  rows: CalibRow[],
): Record<string, { name: string; description: string; ratio: RegionRatio; overlay_layer?: RegionOverlayLayer }> {
  return Object.fromEntries(
    rows.map((r) => [
      r.calibId,
      {
        name: r.name || r.calibId,
        description: '开发机对照页人工修正',
        ratio: {
          top_ratio: r.top_ratio,
          left_ratio: r.left_ratio,
          width_ratio: r.width_ratio,
          height_ratio: r.height_ratio,
          rotation: r.rotation,
        },
        ...(r.overlayLayer ? { overlay_layer: r.overlayLayer } : {}),
      },
    ]),
  );
}

/**
 * 批次 ZIP 字节 → 页面既有 Sample 列表（每个 shot 一条）。
 * 映射要点（对齐 batch_schema v2 契约）：
 * - `shotUrl`：`shots/<id>/screenshot.jpg` 字节 → Blob URL（image/jpeg）；
 * - `files`：该 shot 目录下所有成员包成 `File`（键=文件名，如 screenshot.jpg/labels.json/…），
 *   以复用既有真值保存/导出逻辑（服务端样本实际保存走下载，见 saveTruth）；
 * - `regionsUsed`：直接解析 `regions_used.json`（缺则 null → UI 走「无区域标定数据」空态）；
 * - `result`：由 `labels.json` + `meta.json` 合成既有 ResultJson——scene_type=meta.scene、
 *   tier='Unknown'、confidence=该帧槽位 confidence 均值（空则 0）、my/enemy_team 按 side 分组
 *   并按 slot 落位（form_id 非数字兜底 0，display_name=null、skills=[]、hp_percent=null）；
 * - `device='server'`、`dir='server/<batch_id>/<shot_id>'`、`truth=null`。
 */
async function batchZipToSamples(batch: FloatingBatchSummary, bytes: Uint8Array): Promise<Sample[]> {
  const entries = await readZipEntries(bytes);
  const byShot = new Map<string, Map<string, Uint8Array>>();
  for (const e of entries) {
    const m = /^shots\/([^/]+)\/(.+)$/.exec(e.name);
    if (!m) continue;
    const shotId = m[1];
    const map = byShot.get(shotId) ?? new Map<string, Uint8Array>();
    map.set(m[2], e.bytes);
    byShot.set(shotId, map);
  }

  const out: Sample[] = [];
  for (const [shotId, members] of byShot) {
    const meta = parseMemberJson<{ scene?: string }>(members.get('meta.json'));
    const labels = parseMemberJson<ServerLabel[]>(members.get('labels.json')) ?? [];
    const regionsUsed = parseMemberJson<RegionsUsedJson>(members.get('regions_used.json'));

    const myTeam: SlotResult[] = [];
    const enemyTeam: SlotResult[] = [];
    let confidenceSum = 0;
    labels.forEach((l) => {
      const confidence = typeof l.confidence === 'number' ? l.confidence : 0;
      confidenceSum += confidence;
      const item: SlotResult = {
        slot: l.slot,
        form_id: Number(l.form_id) || 0,
        pet_name: l.pet_name ?? '',
        display_name: null,
        skills: [],
        hp_percent: null,
        confidence,
      };
      (l.side === 'enemy' ? enemyTeam : myTeam)[l.slot] = item;
    });

    const files: Record<string, File> = {};
    for (const [name, memberBytes] of members) {
      files[name] = new File([memberBytes as unknown as BlobPart], name);
    }
    const shotBytes = members.get('screenshot.jpg');
    const shotUrl = shotBytes
      ? URL.createObjectURL(new Blob([shotBytes as unknown as BlobPart], { type: 'image/jpeg' }))
      : '';

    out.push({
      device: 'server',
      dir: `server/${batch.id}/${shotId}`,
      origin: 'server',
      files,
      shotUrl,
      result: {
        scene_type: meta?.scene ?? '',
        tier: 'Unknown',
        confidence: labels.length > 0 ? confidenceSum / labels.length : 0,
        my_team: myTeam,
        enemy_team: enemyTeam,
      },
      regionsUsed: regionsUsed ?? null,
      truth: null,
      draft: null,
    });
  }

  out.sort((a, b) => a.dir.localeCompare(b.dir));
  return out;
}

// ── 主页面 ────────────────────────────────────────────────────

export default function RecognitionReviewPage() {
  const dirInputRef = useRef<HTMLInputElement>(null);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [selectedDir, setSelectedDir] = useState<string>('');
  const [selected, setSelected] = useState<string>(''); // 当前选中样本 dir
  const [filter, setFilter] = useState<'all' | 'pending' | 'fixed' | 'issue'>('all');
  const [rootDir, setRootDir] = useState<string>(''); // Tauri 环境：recog_verify 根目录绝对路径（直写用）
  const [saveMsg, setSaveMsg] = useState<string>('');

  // ── 服务端拉取模式状态（默认仍是本地目录，切换不影响本地模式行为） ──
  const [source, setSource] = useState<'local' | 'server'>('local');
  const [gatewayUrl, setGatewayUrl] = useState<string | null>(null);
  const [loggedIn, setLoggedIn] = useState<boolean>(false);
  const [batches, setBatches] = useState<FloatingBatchSummary[]>([]);
  const [serverMsg, setServerMsg] = useState<string>('');
  const [serverBusy, setServerBusy] = useState(false);
  const [loadingBatchId, setLoadingBatchId] = useState<string>('');
  const [filterFamily, setFilterFamily] = useState('');
  const [filterPlatform, setFilterPlatform] = useState<'' | 'pc' | 'mobile'>('');
  const [filterSession, setFilterSession] = useState('');
  const [filterLimit, setFilterLimit] = useState<number>(50);

  // ── 标定区域修正（服务端模式：可视化修正 + 回传服务端该档位；本地模式：可视化修正 + 导出 JSON）──
  const [calibRows, setCalibRows] = useState<CalibRow[]>([]);
  const [calibSelectedId, setCalibSelectedId] = useState<string | null>(null);
  const [calibMsg, setCalibMsg] = useState('');
  const [calibBusy, setCalibBusy] = useState(false);
  /** assets/config 目录缓存（Tauri 直写/读回档位文件用，懒探测一次）。 */
  const assetsDirRef = useRef<string>('');

  /** 服务端模式共用的输入框样式（复用令牌，禁止内联十六进制）。 */
  const serverInputStyle: CSSProperties = {
    padding: '6px 10px',
    borderRadius: borderRadius.md,
    border: `1px solid ${colors.border}`,
    fontSize: 13,
    color: colors.text,
    background: colors.surface,
  };

  // 选择目录 → 解析样本
  const onPickDir = async (files: FileList | null) => {
    if (!files) return;
    const parsed = parseSamples(Array.from(files));
    const hydrated = await Promise.all(parsed.map(hydrateSample));
    // 按目录名排序，保证样本列表的相邻关系 = 帧时序，供「复用上一帧」使用。
    hydrated.sort((a, b) => a.dir.localeCompare(b.dir));
    setSamples(hydrated);
    setSelectedDir(hydrated[0]?.device ?? '');
    setSelected(hydrated[0]?.dir ?? '');
  };

  const current = useMemo(
    () => samples.find((s) => s.dir === selected) ?? null,
    [samples, selected],
  );

  // 切到服务端模式时刷新网关地址与登录态（gatewayConfig/authStore 均为同步读，无需轮询）
  useEffect(() => {
    if (source !== 'server') return;
    setGatewayUrl(getConfiguredServerUrl());
    setLoggedIn(!!getAccessToken());
  }, [source]);

  /** 当前样本帧的像素尺寸（取自 regions_used.resolution），用于比例 ↔ 像素换算。 */
  const frameSize = useMemo(() => parseResolution(current?.regionsUsed?.resolution), [current]);

  /** 当前帧标定场景（`regions_used.scene`，用于导出/回传时按场景合并）。 */
  const calibScene = useMemo(() => asRegionScene(current?.regionsUsed?.scene), [current]);

  /** 「标定资产 id → 管线 id」映射（服务端配置载入时回填叠加框/框偏/真值键）。 */
  const pipelineByCalibId = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of current?.regionsUsed?.regions ?? []) m.set(r.calib_id || r.id, r.id);
    return m;
  }, [current]);

  /**
   * 选中样本 / 换帧时，用「当前帧 regions 像素坐标 → 比例」重置标定编辑行。
   * 依赖 current.dir：只有换了帧才重置，编辑中的行不被渲染重跑覆盖。
   *
   * 本地目录模式与服务端模式都填充（2026-09-10：本地模式也要可视化修正并导出 JSON）。
   */
  useEffect(() => {
    if (!current?.regionsUsed || !frameSize || current.regionsUsed.regions.length === 0) {
      setCalibRows([]);
      setCalibSelectedId(null);
      setCalibMsg('');
      return;
    }
    setCalibRows(calibRowsFromRegionsUsed(current.regionsUsed.regions, frameSize));
    setCalibSelectedId(null);
    setCalibMsg('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.dir, frameSize]);

  /**
   * 叠加框数据：用「编辑中的比例 × 帧尺寸」换算回像素，实现画布/数值编辑即时反映到截图叠加框。
   * 无编辑行（无 resolution / 无区域）时返回 null → ReviewEditor 沿用 regionsUsed 原像素渲染。
   */
  const overlayRegions = useMemo<RegionDef[] | null>(() => {
    if (!frameSize || calibRows.length === 0) return null;
    return calibRows.map((r) => ({
      id: r.pipelineId,
      x: r.left_ratio * frameSize.w,
      y: r.top_ratio * frameSize.h,
      w: r.width_ratio * frameSize.w,
      h: r.height_ratio * frameSize.h,
      rotation: r.rotation,
    }));
  }, [frameSize, calibRows]);

  /** 标定画布区域定义（键 = 资产 id；复用 RegionCalibratorCanvas 的几何/交互）。 */
  const canvasRegions = useMemo<RegionDefinition[]>(
    () =>
      calibRows.map((r) => ({
        id: r.calibId,
        name: r.name,
        description: '',
        scene: calibScene,
        ratio: {
          top_ratio: r.top_ratio,
          left_ratio: r.left_ratio,
          width_ratio: r.width_ratio,
          height_ratio: r.height_ratio,
          rotation: r.rotation,
        },
      })),
    [calibRows, calibScene],
  );

  /** 画布/数值编辑回调：按资产 id 更新标定行的比例（含旋转）。 */
  const onCalibRegionChanged = (calibId: string, ratio: RegionRatio) => {
    setCalibRows((prev) => prev.map((r) => (r.calibId === calibId ? { ...r, ...ratio } : r)));
  };

  /** 拉取服务端批次列表（筛选：family_id / platform_family / session_id / limit）。 */
  const listBatches = async () => {
    setServerBusy(true);
    setServerMsg('');
    try {
      const list = await listFloatingSamples({
        limit: Number.isFinite(filterLimit) ? Math.min(Math.max(Math.round(filterLimit), 1), 500) : 50,
        familyId: filterFamily.trim() || undefined,
        platformFamily: filterPlatform || undefined,
        sessionId: filterSession.trim() || undefined,
      });
      setBatches(list);
      setServerMsg(list.length ? `✓ 已拉取 ${list.length} 个批次` : '服务端无匹配批次（可放宽档位/平台/会话筛选）');
    } catch (e) {
      setServerMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setServerBusy(false);
    }
  };

  /** 加载一个批次：下载 ZIP → 数据提取映射为 Sample → 合入样本列表（按 dir 去重）。 */
  const loadBatch = async (batch: FloatingBatchSummary) => {
    setLoadingBatchId(batch.id);
    setServerMsg('');
    try {
      const bytes = await downloadFloatingBatch(batch.id);
      const parsed = await batchZipToSamples(batch, bytes);
      if (parsed.length === 0) {
        setServerMsg(`✗ 批次 ${batch.id} 内未找到 shots/<shot_id>/ 成员`);
        return;
      }
      const existing = new Set(samples.map((s) => s.dir));
      const fresh = parsed.filter((s) => !existing.has(s.dir));
      if (fresh.length > 0) {
        setSamples((prev) => [...prev, ...fresh].sort((a, b) => a.dir.localeCompare(b.dir)));
        setSelected(fresh[0].dir);
      } else {
        setSelected(parsed[0].dir);
      }
      setSelectedDir('server');
      setServerMsg(
        fresh.length === 0
          ? `批次 ${batch.id} 的 ${parsed.length} 帧已全部在列表中`
          : `✓ 已加载批次 ${batch.id}（新增 ${fresh.length} 帧）`,
      );
    } catch (e) {
      setServerMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingBatchId('');
    }
  };

  /** 载入服务端该档位已保存的标定（仅当前场景）作为编辑起点；无配置则保留当前帧区域。 */
  const loadServerCalibration = async () => {
    const familyId = current?.regionsUsed?.family_id;
    if (!familyId) {
      setCalibMsg('当前样本无 regions_used.family_id，无法载入服务端配置');
      return;
    }
    setCalibBusy(true);
    setCalibMsg('');
    try {
      const latest = await fetchLatestCalibration(familyId);
      const cfg = extractCalibrationConfig(latest);
      if (!cfg) {
        setCalibMsg('服务端暂无该档位配置：已保留当前帧区域作为编辑起点');
        return;
      }
      const rows = calibRowsFromConfig(cfg, calibScene, pipelineByCalibId);
      if (rows.length === 0) {
        setCalibMsg(`服务端配置无「${SCENE_LABELS[calibScene]}」场景区域：已保留当前帧区域作为编辑起点`);
        return;
      }
      setCalibRows(rows);
      setCalibSelectedId(null);
      setCalibMsg(`✓ 已载入服务端配置（${SCENE_LABELS[calibScene]} 场景 ${rows.length} 个区域）`);
    } catch (e) {
      setCalibMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setCalibBusy(false);
    }
  };

  /**
   * 回传该档位（当前场景）编辑后的区域到服务端。
   *
   * 按场景合并（2026-09-10）：先拉服务端既有配置，**保留其他场景区域**，仅替换当前场景——
   * 否则用「单场景编辑结果」整体覆盖档位配置会丢掉其他场景的标定。
   */
  const submitCalibration = async () => {
    const familyId = current?.regionsUsed?.family_id;
    if (!familyId) {
      setCalibMsg('当前样本无 regions_used.family_id，无法回传');
      return;
    }
    if (calibRows.length === 0) {
      setCalibMsg('无可回传区域');
      return;
    }
    if (
      !window.confirm(
        `确认将该档位（${familyId}）「${SCENE_LABELS[calibScene]}」场景编辑后的 ${calibRows.length} 个区域回传服务端？（其他场景区域保留）`,
      )
    ) {
      return;
    }
    setCalibBusy(true);
    setCalibMsg('');
    try {
      const regions: Record<
        string,
        CalibrationRegionRatio & { name?: string; description?: string; scene?: string; overlay_layer?: RegionOverlayLayer }
      > = {};
      const rowIds = new Set(calibRows.map((r) => r.calibId));
      // 其他场景区域原样保留（拉取失败则仅提交当前场景，不阻断）
      try {
        const latest = await fetchLatestCalibration(familyId);
        const cfg = extractCalibrationConfig(latest);
        if (cfg) {
          for (const [id, r] of Object.entries(cfg.regions)) {
            // 叠层区域（overlay_layer）不属于管线帧区域（本帧 regions_used 不含），
            // 若因「同场景」被跳过会在回传时被静默清除 → 按 id 保留未被本次编辑覆盖的叠层区域。
            const keepOverlay = r.overlay_layer !== undefined && !rowIds.has(id);
            if (r.scene === calibScene && !keepOverlay) continue;
            regions[id] = {
              ...r.ratio,
              name: r.name,
              description: r.description,
              scene: r.scene,
              ...(r.overlay_layer ? { overlay_layer: r.overlay_layer } : {}),
            };
          }
        }
      } catch {
        // 忽略：无既有配置/网络异常时退化为只提交当前场景
      }
      for (const [id, e] of Object.entries(calibRowsToRegionEntries(calibRows))) {
        regions[id] = {
          ...e.ratio,
          name: e.name,
          description: e.description,
          scene: calibScene,
          ...(e.overlay_layer ? { overlay_layer: e.overlay_layer } : {}),
        };
      }
      const res = await submitCalibrationOverride({
        familyId,
        platformFamily: current?.regionsUsed?.platform_family || undefined,
        scene: calibScene,
        regions,
      });
      setCalibMsg(res.ok ? `✓ 已回传服务端：${res.path}` : `✗ 回传失败：${res.error ?? '未知错误'}`);
    } finally {
      setCalibBusy(false);
    }
  };

  /** 懒探测 assets/config 目录（Tauri 直写/读回档位文件用；浏览器返回空串）。 */
  const ensureAssetsDir = async (): Promise<string> => {
    if (!isTauri) return '';
    if (assetsDirRef.current) return assetsDirRef.current;
    try {
      const dir = await invoke<string>('default_assets_config_dir');
      if (dir) assetsDirRef.current = dir;
      return dir;
    } catch {
      return '';
    }
  };

  /**
   * 导出该档位 `regions_*.json`（本地目录模式用，供 adb push 到设备 `regions_override` 热更）。
   *
   * - Tauri：读 assets/config 既有档位文件 → 按场景合并（其他场景保留）→ 直写回该文件；
   * - 浏览器 / 未定位到目录：下载「当前场景片段」，需人工并入该档位文件（提示已注明）。
   */
  const exportRegions = async () => {
    if (!current?.regionsUsed) {
      setCalibMsg('当前样本无 regions_used，无法导出');
      return;
    }
    const familyId = current.regionsUsed.family_id;
    if (!familyId) {
      setCalibMsg('当前样本无 regions_used.family_id，无法推导档位文件名');
      return;
    }
    if (calibRows.length === 0) {
      setCalibMsg('无可导出区域');
      return;
    }
    const fname = regionsFilenameFor(current.regionsUsed.platform_family ?? '', familyId);
    const sceneEntries = calibRowsToRegionEntries(calibRows);
    setCalibBusy(true);
    setCalibMsg('');
    try {
      const dir = await ensureAssetsDir();
      if (isTauri && dir) {
        let base = emptyRegionConfig();
        try {
          base = parseConfig(await invoke<string>('load_region_config', { rootDir: dir, fileName: fname }));
        } catch {
          // 无既有档位文件 → 以空配置为基底
        }
        const merged = replaceSceneRegions(base, calibScene, sceneEntries);
        await invoke('save_regions', { rootDir: dir, fileName: fname, content: exportJson(merged) });
        setCalibMsg(`✓ 已合并写入 ${fname}（${SCENE_LABELS[calibScene]} 场景 ${calibRows.length} 区域，其他场景保留）`);
        return;
      }
      const partial = replaceSceneRegions(emptyRegionConfig(), calibScene, sceneEntries);
      downloadJson(fname, JSON.parse(exportJson(partial)));
      setCalibMsg(
        isTauri
          ? `未定位到 assets/config，已下载 ${fname}（仅${SCENE_LABELS[calibScene]}场景，请并入该档位文件）`
          : `已下载 ${fname}（仅${SCENE_LABELS[calibScene]}场景，请并入该档位文件后 adb push regions_override）`,
      );
    } catch (e) {
      setCalibMsg(`导出失败：${String(e)}`);
    } finally {
      setCalibBusy(false);
    }
  };

  /** 更新某标定行的比例/旋转值（比例裁剪到 0..1；旋转取任意有限值）。 */
  const updateCalibRow = (
    calibId: string,
    key: 'top_ratio' | 'left_ratio' | 'width_ratio' | 'height_ratio' | 'rotation',
    value: string,
  ) => {
    const parsed = Number(value);
    const v = Number.isFinite(parsed) ? (key === 'rotation' ? parsed : clamp01(parsed)) : 0;
    setCalibRows((prev) => prev.map((r) => (r.calibId === calibId ? { ...r, [key]: v } : r)));
  };

  const filtered = useMemo(
    () =>
      samples.filter((s) => {
        if (filter === 'pending') return s.truth == null;
        if (filter === 'fixed') {
          return (
            s.truth?.my_team.some((t) => t.review === 'fixed') ||
            s.truth?.enemy_team.some((t) => t.review === 'fixed') ||
            s.truth?.my_team.some((t) => t.review === 'missed') ||
            s.truth?.enemy_team.some((t) => t.review === 'missed') ||
            false
          );
        }
        if (filter === 'issue') return (s.truth?.region_issues.length ?? 0) > 0;
        return true;
      }),
    [samples, filter],
  );

  const updateDraft = (fn: (d: TruthJson) => TruthJson) => {
    if (!current) return;
    const base: TruthJson =
      current.draft ?? {
        sample_id: current.dir,
        reviewed: false,
        scene_type: current.result?.scene_type ?? '',
        tier: normalizeTier(current.result?.tier ?? 'Unknown'),
        my_team: [],
        enemy_team: [],
        region_issues: [],
        region_texts: [],
        reviewer: 'dev1',
        reviewed_at: '',
      };
    const next = fn(base);
    const updated = { ...current, draft: next };
    setSamples((prev) => prev.map((s) => (s.dir === current.dir ? updated : s)));
  };

  const setSlotReview = (side: 'my_team' | 'enemy_team', slot: number, review: ReviewKind, petName?: string) => {
    updateDraft((d) => {
      const slots = d[side].filter((t) => t.slot !== slot);
      if (review === 'correct') {
        return { ...d, [side]: slots };
      }
      const slotList = d[side].concat([
        {
          slot,
          pet_name: petName ?? current?.result?.[side][slot]?.pet_name ?? '',
          display_name: null,
          review,
        },
      ]);
      const sorted = slotList.sort((a, b) => a.slot - b.slot);
      const reviewedAll =
        d[side === 'my_team' ? 'enemy_team' : 'my_team'].length > 0 || sorted.length > 0;
      return { ...d, [side]: sorted, reviewed: reviewedAll, reviewed_at: new Date().toISOString() };
    });
  };

  const toggleRegionIssue = (regionId: string) => {
    updateDraft((d) => {
      const issues = d.region_issues.includes(regionId)
        ? d.region_issues.filter((r) => r !== regionId)
        : [...d.region_issues, regionId];
      return { ...d, region_issues: issues };
    });
  };

  /** 修正帧场景：渲染槽位/区域的依据切换为修正后的场景。 */
  const setScene = (scene: string) => {
    updateDraft((d) => ({ ...d, scene_type: scene, reviewed: false }));
  };

  /** 修正帧段位：大师以下时敌方无精灵槽，清空敌方未保存的真值。 */
  const setTier = (tier: string) => {
    const t = normalizeTier(tier);
    updateDraft((d) => ({
      ...d,
      tier: t,
      ...(t === 'MasterBelow' ? { enemy_team: [] } : {}),
      reviewed: false,
    }));
  };

  /** 记录任一标定区域的 OCR 文本真值（corrected 为用户填入；recognized 由调用方尽力回填）。 */
  const setRegionText = (regionId: string, recognized: string, corrected: string) => {
    updateDraft((d) => {
      const others = d.region_texts.filter((r) => r.region_id !== regionId);
      const trimmed = corrected.trim();
      if (!trimmed) return { ...d, region_texts: others };
      return {
        ...d,
        region_texts: [...others, { region_id: regionId, recognized, corrected: trimmed }],
      };
    });
  };

  /** 复用「上一帧」真值：针对内容相同的连续帧，避免逐帧重复标注。 */
  const reusePrevTruth = () => {
    if (!current) return;
    const idx = samples.findIndex((s) => s.dir === current.dir);
    const prev = idx > 0 ? samples[idx - 1] : null;
    const src = prev?.draft ?? prev?.truth;
    if (!src) {
      setSaveMsg('上一帧无真值可复用');
      return;
    }
    const copied: TruthJson = {
      ...src,
      sample_id: current.dir,
      reviewed: false,
      reviewed_at: '',
    };
    const updated = { ...current, draft: copied };
    setSamples((prevS) => prevS.map((s) => (s.dir === current.dir ? updated : s)));
    setSaveMsg(`已复用上一帧（${prev?.dir}）真值`);
  };

  const saveTruth = async () => {
    if (!current || !current.draft) return;
    const final = { ...current.draft, reviewed: true, reviewed_at: new Date().toISOString() };
    // 契约：truth.json 写入样本目录内，文件名固定为 `truth.json`（与 recognition_eval.py 的 glob("**/truth.json") 对齐）。
    // 服务端来源样本没有本地目录 → Tauri save_truth（写回样本目录）不适用，一律走浏览器下载。
    const serverOrigin = current.origin === 'server';
    if (isTauri && rootDir && !serverOrigin) {
      try {
        await invoke('save_truth', {
          rootDir,
          sampleDir: current.dir,
          truthJson: JSON.stringify(final, null, 2),
        });
        setSaveMsg(`已直写 ${current.dir}/truth.json`);
      } catch (e) {
        setSaveMsg(`直写失败：${String(e)}`);
        return;
      }
    } else {
      downloadJson('truth.json', final);
      setSaveMsg(
        serverOrigin
          ? '服务端样本：truth 已下载（truth.json），请归档到回流目录'
          : isTauri
            ? '未选择根目录，已回退为浏览器下载，请放回样本目录'
            : '已下载 truth.json，请放回样本目录',
      );
    }
    setSamples((prev) =>
      prev.map((s) => (s.dir === current.dir ? { ...s, truth: final, draft: final } : s)),
    );
  };

  // Tauri 环境：选择 recog_verify 根目录（绝对路径），供 save_truth 直写用。
  const onPickRootDir = async () => {
    if (!isTauri) return;
    const dir = await open({ directory: true, title: '选择 recog_verify 根目录' });
    if (typeof dir === 'string') setRootDir(dir);
  };

  // 真机联动（ADR-013 AD-1 消费闭环，2026-09-08）：run-as 中转拉取设备样本到本地，
  // 拉完提示用户（重新）选择目录加载——样本读取走 webkitdirectory，浏览器侧无法自动刷新。
  const [adbDevices, setAdbDevices] = useState<Array<{ serial: string; state: string }>>([]);
  const [adbSerial, setAdbSerial] = useState<string>('');
  const [pulling, setPulling] = useState(false);
  const [pullMsg, setPullMsg] = useState<string>('');

  const refreshAdbDevices = async () => {
    if (!isTauri) return;
    try {
      const list = await invoke<Array<{ serial: string; state: string }>>('adb_devices');
      setAdbDevices(list);
      setAdbSerial((prev) => (list.some((d) => d.serial === prev) ? prev : list[0]?.serial ?? ''));
    } catch (e) {
      setAdbDevices([]);
      setPullMsg(`adb 不可用: ${String(e)}`);
    }
  };

  useEffect(() => {
    if (isTauri) void refreshAdbDevices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pullFromDevice = async () => {
    if (!adbSerial || !rootDir) {
      setPullMsg(!rootDir ? '先「选根目录（直写）」指定本地落盘父目录' : '未选择设备');
      return;
    }
    setPulling(true);
    setPullMsg('');
    try {
      const where = await invoke<string>('adb_pull_recog_verify', { serial: adbSerial, localDir: rootDir });
      setPullMsg(`✓ 已拉取到 ${where}，请重新选择该目录加载（recog_verify_pull）`);
    } catch (e) {
      setPullMsg(`✗ 拉取失败: ${String(e)}`);
    } finally {
      setPulling(false);
    }
  };

  const exportFixes = () => {
    const fixes = samples
      .filter((s) => s.truth)
      .flatMap((s) => {
        const rows: Array<{ sample: string; side: string; slot: number; wrong: string; right: string; conf: number }> = [];
        (['my_team', 'enemy_team'] as const).forEach((side) => {
          s.truth?.[side].forEach((t) => {
            if (t.review === 'fixed') {
              rows.push({
                sample: s.dir,
                side,
                slot: t.slot,
                wrong: s.result?.[side][t.slot]?.pet_name ?? '',
                right: t.pet_name,
                conf: s.result?.[side][t.slot]?.confidence ?? 0,
              });
            }
          });
        });
        return rows;
      });
    downloadJson('recognition_fixes.json', fixes);
  };

  // 构建环境门禁：对齐参考端 kDebugMode 双重保障（入口 + 页内守卫），生产构建直接拒绝渲染
  if (!import.meta.env.DEV) {
    return (
      <div style={{ padding: `${spacing.xxl}px ${spacing.xl}px`, maxWidth: 1280, margin: '0 auto' }}>
        <SectionTitle title="识别对照" />
        <p style={{ color: colors.textSecondary, marginTop: spacing.lg }}>
          该页面为开发机维护工具，仅开发构建（dev server）可见。
        </p>
      </div>
    );
  }

  return (
    <div style={{ padding: `${spacing.xxl}px ${spacing.xl}px`, maxWidth: 1280, margin: '0 auto' }}>
      <SectionTitle title="识别结果对照（开发机工具）" />

      {/* 样本来源切换：默认「本地目录」= 离线兜底；「服务端拉取」用于拉取回流样本（含其它用户） */}
      <div style={{ display: 'flex', gap: spacing.xs, margin: `${spacing.xl}px 0 ${spacing.md}px` }}>
        <Button size="sm" variant={source === 'local' ? 'primary' : 'ghost'} onClick={() => setSource('local')}>
          本地目录（adb pull）
        </Button>
        <Button size="sm" variant={source === 'server' ? 'primary' : 'ghost'} onClick={() => setSource('server')}>
          服务端拉取
        </Button>
      </div>

      {/* 加载工具栏（本地模式行为与既有完全一致；服务端模式为筛选 + 拉取列表） */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.md,
          margin: `0 0 ${spacing.xl}px`,
          padding: spacing.lg,
          background: colors.surface,
          borderRadius: borderRadius.xl,
          boxShadow: '0 2px 6px rgba(0,0,0,0.06)',
          flexWrap: 'wrap',
        }}
      >
        {source === 'local' ? (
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
            {isTauri ? (
              <Button onClick={onPickRootDir} variant="ghost">
                {rootDir ? `根目录 ✓` : '选根目录（直写）'}
              </Button>
            ) : null}
            {/* 真机联动（ADR-013 AD-1 消费闭环；run-as 仅 debug 包有效） */}
            {isTauri && (
              <>
                <select
                  value={adbSerial}
                  onChange={(e) => setAdbSerial(e.target.value)}
                  style={serverInputStyle}
                >
                  {adbDevices.length === 0 && <option value="">无设备</option>}
                  {adbDevices.map((d) => (
                    <option key={d.serial} value={d.serial}>
                      {d.serial}（{d.state}）
                    </option>
                  ))}
                </select>
                <Button onClick={pullFromDevice} variant="ghost" disabled={adbDevices.length === 0 || pulling} loading={pulling} title="run-as 中转拉取设备 files/recog_verify 到本地根目录">
                  从设备拉取样本
                </Button>
              </>
            )}
          </>
        ) : (
          <>
            <span
              style={{ fontSize: 12, color: colors.textSecondary, maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              title={gatewayUrl ?? '未配置网关服务器'}
            >
              网关：{gatewayUrl ?? '未配置（请到「设置」页配置）'}
            </span>
            <span style={{ fontSize: 12, color: loggedIn ? colors.success : colors.warning }}>
              {loggedIn ? '已登录' : '未登录（请先登录）'}
            </span>
            <input
              value={filterFamily}
              onChange={(e) => setFilterFamily(e.target.value)}
              placeholder="family_id（可留空=不过滤）"
              style={{ ...serverInputStyle, width: 200 }}
            />
            <select
              value={filterPlatform}
              onChange={(e) => setFilterPlatform(e.target.value as '' | 'pc' | 'mobile')}
              style={serverInputStyle}
            >
              <option value="">全部平台</option>
              <option value="pc">pc</option>
              <option value="mobile">mobile</option>
            </select>
            <input
              value={filterSession}
              onChange={(e) => setFilterSession(e.target.value)}
              placeholder="session_id（可留空）"
              style={{ ...serverInputStyle, width: 160 }}
            />
            <input
              type="number"
              min={1}
              max={500}
              value={filterLimit}
              onChange={(e) => setFilterLimit(Number(e.target.value))}
              title="拉取条数上限（1-500）"
              style={{ ...serverInputStyle, width: 80 }}
            />
            <Button onClick={listBatches} loading={serverBusy} disabled={serverBusy}>
              拉取列表
            </Button>
          </>
        )}
        <span style={{ fontSize: 13, color: colors.textTertiary }}>
          {source === 'local'
            ? pullMsg || (samples.length > 0 ? `已加载 ${samples.length} 个样本（${selectedDir}）` : 'adb pull 后选择 files/recog_verify 目录')
            : serverMsg || (batches.length > 0 ? `已列出 ${batches.length} 个批次，点「加载」数据提取入列表` : '填写筛选后点「拉取列表」')}
        </span>
        <div style={{ flex: 1 }} />
        <select
          value={filter}
          onChange={(e) => setFilter(e.target.value as typeof filter)}
          style={serverInputStyle}
        >
          <option value="all">全部</option>
          <option value="pending">未复核</option>
          <option value="fixed">已修正/漏识别</option>
          <option value="issue">区域问题</option>
        </select>
      </div>

      {/* 服务端批次列表（仅服务端模式且有结果时显示） */}
      {source === 'server' && batches.length > 0 ? (
        <div
          style={{
            marginBottom: spacing.xl,
            background: colors.surface,
            borderRadius: borderRadius.xl,
            padding: spacing.lg,
            boxShadow: '0 2px 6px rgba(0,0,0,0.06)',
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
            服务端批次（{batches.length}）
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
            {batches.map((b) => (
              <div
                key={b.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: spacing.md,
                  padding: `${spacing.xs}px 0`,
                  borderBottom: `1px solid ${colors.border}`,
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ width: 220, fontSize: 12, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={b.id}>
                  {b.id}
                </span>
                <span style={{ width: 150, fontSize: 12, color: colors.textSecondary }}>{formatLocalTime(b.createdAt)}</span>
                <span style={{ width: 180, fontSize: 12, color: colors.textSecondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={b.familyId}>
                  {b.familyId || '—'}
                </span>
                <span style={{ width: 70, fontSize: 12, color: colors.textSecondary }}>{b.platformFamily || '—'}</span>
                <span style={{ width: 170, fontSize: 12, color: colors.textTertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={b.sessionId}>
                  {b.sessionId || '—'}
                </span>
                <span style={{ width: 60, fontSize: 12, color: colors.textSecondary }}>{b.count} 帧</span>
                <span style={{ width: 80, fontSize: 12, color: colors.textSecondary }}>{humanSize(b.size)}</span>
                <span style={{ width: 130, fontSize: 12, color: colors.textTertiary }}>{b.source || '—'}</span>
                <div style={{ flex: 1 }} />
                <Button
                  size="sm"
                  variant="ghost"
                  loading={loadingBatchId === b.id}
                  disabled={!!loadingBatchId}
                  onClick={() => void loadBatch(b)}
                >
                  加载
                </Button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {samples.length === 0 ? (
        <div style={{ padding: spacing.xxxl, textAlign: 'center', color: colors.textTertiary, fontSize: 14 }}>
          {source === 'server'
            ? '尚未加载样本。服务端模式：先「拉取列表」，再对目标批次点「加载」数据提取入样本列表。'
            : '尚未加载样本。请先在 Android 悬浮测试页开启「识别验证模式」采集，adb pull 后选择目录。'}
        </div>
      ) : (
        <div style={{ display: 'flex', gap: spacing.xl, alignItems: 'flex-start' }}>
          {/* 样本列表：固定高度吸顶 + 内部滚动，选下方样本不影响右侧详情 */}
          <div
            style={{
              width: 300,
              flexShrink: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: spacing.sm,
              maxHeight: 'calc(100vh - 190px)',
              overflowY: 'auto',
              position: 'sticky',
              top: spacing.xxl,
              alignSelf: 'flex-start',
              paddingRight: spacing.xs,
            }}
          >
            {filtered.map((s) => {
              const hasIssue = (s.truth?.region_issues.length ?? 0) > 0;
              const hasFix =
                s.truth?.my_team.some((t) => t.review === 'fixed' || t.review === 'missed') ||
                s.truth?.enemy_team.some((t) => t.review === 'fixed' || t.review === 'missed');
              return (
                <button
                  key={s.dir}
                  onClick={() => setSelected(s.dir)}
                  style={{
                    display: 'flex',
                    gap: spacing.md,
                    padding: spacing.sm,
                    borderRadius: borderRadius.lg,
                    border: `1px solid ${selected === s.dir ? colors.primary : colors.border}`,
                    background: selected === s.dir ? colors.primarySoft : colors.surface,
                    cursor: 'pointer',
                    textAlign: 'left',
                    alignItems: 'center',
                  }}
                >
                  {s.shotUrl ? (
                    <img
                      src={s.shotUrl}
                      alt={s.dir}
                      style={{ width: 64, height: 40, objectFit: 'cover', borderRadius: borderRadius.r6 }}
                    />
                  ) : (
                    <div style={{ width: 64, height: 40, borderRadius: borderRadius.r6, background: colors.surfaceSecondary }} />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, color: colors.text, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {s.dir.split('/').pop()}
                    </div>
                    <div style={{ fontSize: 11, color: colors.textTertiary }}>
                      {sceneLabel(s.draft?.scene_type ?? s.result?.scene_type ?? '—')} · conf {s.result?.confidence.toFixed(2) ?? '—'}
                    </div>
                    <div style={{ fontSize: 11, color: colors.textTertiary }}>
                      {tierLabel(normalizeTier(s.draft?.tier ?? s.result?.tier ?? 'Unknown'))}
                    </div>
                    <div style={{ fontSize: 11, color: colors.textTertiary }}>
                      {s.truth ? '已复核' : '未复核'}
                      {hasFix ? ' · 修正' : ''}
                      {hasIssue ? ' · 区域问题' : ''}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* 对照编辑区：吸顶固定，列表滚动时保持可见 */}
          <div style={{ flex: 1, minWidth: 0, position: 'sticky', top: spacing.xxl, alignSelf: 'flex-start' }}>
            {current ? (
              <ReviewEditor
                sample={current}
                overlayRegions={overlayRegions}
                onSlotReview={setSlotReview}
                onToggleIssue={toggleRegionIssue}
                onSetScene={setScene}
                onSetTier={setTier}
                onSetRegionText={setRegionText}
                onReusePrevTruth={reusePrevTruth}
              />
            ) : null}

            {/* 标定区域修正（服务端：可视化修正 + 回传；本地目录：可视化修正 + 导出 JSON）
                2026-09-10：复用区域标定画布（拖动/4 角缩放/旋转），并覆盖**当前场景全部标定区域**
                （含小头像以外的技能名/横幅/HP/能量/玩家名/结算锚点/问号角标等），避免其他区域
                偏了却无从发现。 */}
            {current?.regionsUsed ? (
              <div
                style={{
                  marginTop: spacing.lg,
                  background: colors.surface,
                  borderRadius: borderRadius.xl,
                  padding: spacing.lg,
                  boxShadow: '0 2px 6px rgba(0,0,0,0.06)',
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: spacing.xs }}>
                  标定区域修正（档位 {current.regionsUsed.family_id} · {SCENE_LABELS[calibScene]}）·{' '}
                  {source === 'server' ? '回传服务端' : '导出 JSON'}
                </div>
                <div style={{ fontSize: 11, color: colors.textTertiary, marginBottom: spacing.sm }}>
                  复用区域标定画布：浏览时拖动平移 / 滚轮缩放；点选区域后拖动移动、拖 4 角缩放、拖顶部圆点旋转。
                  共 {calibRows.length} 个区域（含小头像以外的全部标定区域）。
                  {frameSize
                    ? `帧尺寸 ${frameSize.w}x${frameSize.h}（取自 regions_used.resolution）`
                    : '未解析到 regions_used.resolution，无法在像素与比例间换算，画布与编辑不可用（叠加框仍按原像素显示）'}
                </div>

                {frameSize && current.shotUrl ? (
                  <RegionCanvas
                    imageUrl={current.shotUrl}
                    natW={frameSize.w}
                    natH={frameSize.h}
                    regions={canvasRegions}
                    selectedId={calibSelectedId}
                    drawing={false}
                    onSelect={setCalibSelectedId}
                    onRegionCreated={() => {
                      // 对照页只做「修正既有标定」，不新增区域（新增走「区域标定」页）
                    }}
                    onRegionChanged={onCalibRegionChanged}
                    height={400}
                  />
                ) : null}

                {/* 区域列表（点击选中画布高亮）+ 选中项数值精调 */}
                <div style={{ display: 'flex', gap: spacing.lg, marginTop: spacing.md, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  <div
                    style={{
                      flex: 1,
                      minWidth: 260,
                      maxHeight: 240,
                      overflowY: 'auto',
                      border: `1px solid ${colors.border}`,
                      borderRadius: borderRadius.r10,
                      padding: spacing.xs,
                    }}
                  >
                    {calibRows.length === 0 ? (
                      <div style={{ fontSize: 12, color: colors.textTertiary, padding: spacing.sm }}>
                        当前帧无标定区域（regions_used.regions 为空）。
                      </div>
                    ) : (
                      calibRows.map((r) => (
                        <button
                          key={r.calibId}
                          onClick={() => setCalibSelectedId(r.calibId)}
                          title={`${r.calibId}${r.pipelineId !== r.calibId ? `（管线 id：${r.pipelineId}）` : ''}${r.overlayLayer ? `（叠层：${OVERLAY_LAYER_LABELS[r.overlayLayer]}）` : ''}`}
                          style={{
                            display: 'block',
                            width: '100%',
                            textAlign: 'left',
                            padding: '4px 8px',
                            borderRadius: borderRadius.md,
                            border: 'none',
                            background: r.calibId === calibSelectedId ? colors.primarySoft : 'transparent',
                            color: r.calibId === calibSelectedId ? colors.primary : colors.textSecondary,
                            fontSize: 12,
                            cursor: 'pointer',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {r.name}{' '}
                          {r.overlayLayer ? (
                            <span style={{ fontSize: 10, color: colors.primary, marginRight: 4 }}>
                              [叠层·{OVERLAY_LAYER_LABELS[r.overlayLayer]}]
                            </span>
                          ) : null}
                          <span style={{ color: colors.textTertiary, fontSize: 11 }}>({r.calibId})</span>
                        </button>
                      ))
                    )}
                  </div>

                  <div style={{ width: 320, flexShrink: 0 }}>
                    {(() => {
                      const sel = calibRows.find((r) => r.calibId === calibSelectedId) ?? null;
                      if (!sel) {
                        return (
                          <div style={{ fontSize: 12, color: colors.textTertiary }}>
                            在画布或左侧列表中选中一个区域，可在此数值精调。
                          </div>
                        );
                      }
                      return (
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: spacing.sm }}>
                          {(
                            [
                              ['top_ratio', 'top'],
                              ['left_ratio', 'left'],
                              ['width_ratio', 'w'],
                              ['height_ratio', 'h'],
                              ['rotation', '旋转(°)'],
                            ] as const
                          ).map(([key, label]) => (
                            <label
                              key={key}
                              style={{ fontSize: 11, color: colors.textTertiary, display: 'flex', flexDirection: 'column', gap: 4 }}
                            >
                              {label}
                              <input
                                type="number"
                                step={key === 'rotation' ? 1 : 0.001}
                                {...(key === 'rotation' ? {} : { min: 0, max: 1 })}
                                value={sel[key]}
                                onChange={(e) => updateCalibRow(sel.calibId, key, e.target.value)}
                                style={{ ...serverInputStyle, width: '100%' }}
                              />
                            </label>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: spacing.md, marginTop: spacing.md, alignItems: 'center', flexWrap: 'wrap' }}>
                  {source === 'server' ? (
                    <>
                      <Button size="sm" variant="ghost" onClick={loadServerCalibration} loading={calibBusy} disabled={calibBusy}>
                        从服务端已保存配置载入
                      </Button>
                      <Button
                        size="sm"
                        onClick={submitCalibration}
                        loading={calibBusy}
                        disabled={calibBusy || calibRows.length === 0}
                      >
                        保存到服务端（该场景）
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() => void exportRegions()}
                      loading={calibBusy}
                      disabled={calibBusy || calibRows.length === 0}
                      title="导出该档位 regions_*.json（Tauri 直接合并写入 assets/config；浏览器下载当前场景片段）"
                    >
                      导出该档位 regions JSON
                    </Button>
                  )}
                  {calibMsg ? (
                    <span
                      style={{
                        fontSize: 12,
                        color: calibMsg.startsWith('✓')
                          ? colors.success
                          : calibMsg.startsWith('✗') || calibMsg.startsWith('导出失败')
                            ? colors.error
                            : colors.textTertiary,
                      }}
                    >
                      {calibMsg}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div style={{ display: 'flex', gap: spacing.md, marginTop: spacing.lg, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button onClick={saveTruth} disabled={!current?.draft}>
                {isTauri && rootDir && current?.origin !== 'server'
                  ? '保存 truth.json（直写样本目录）'
                  : current?.origin === 'server'
                    ? '保存 truth.json（下载）'
                    : '保存 truth.json（下载后放回）'}
              </Button>
              <Button onClick={exportFixes} disabled={!samples.some((s) => s.truth)}>
                导出修正清单
              </Button>
              {saveMsg ? (
                <span style={{ fontSize: 12, color: saveMsg.startsWith('直写失败') ? colors.error : colors.textTertiary }}>
                  {saveMsg}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── 单张对照编辑 ──────────────────────────────────────────────

/**
 * 从 result 尽力反查某区域 id 的识别文本。
 * 全字段对齐（2026-08-31）：优先读 result.region_texts（覆盖任意区域，含非精灵槽）；
 * 老样本无 region_texts 时回退到从精灵槽反查（仅 my/enemy/left/right_pet_N_avatar）。
 */
function recognizedForRegion(sample: Sample, regionId: string): string {
  const res = sample.result;
  if (!res) return '';
  const fromMap = res.region_texts?.[regionId];
  if (fromMap != null && fromMap.trim() !== '') return fromMap;
  if (regionId === 'my_pet_avatar') return res.my_team[0]?.pet_name ?? '';
  if (regionId === 'enemy_pet_avatar') return res.enemy_team[0]?.pet_name ?? '';
  const left = /^left_pet_(\d+)_avatar$/.exec(regionId);
  if (left) return res.my_team[Number(left[1]) - 1]?.pet_name ?? '';
  const right = /^right_pet_(\d+)_avatar$/.exec(regionId);
  if (right) return res.enemy_team[Number(right[1]) - 1]?.pet_name ?? '';
  return '';
}

function ReviewEditor({
  sample,
  overlayRegions,
  onSlotReview,
  onToggleIssue,
  onSetScene,
  onSetTier,
  onSetRegionText,
  onReusePrevTruth,
}: {
  sample: Sample;
  /**
   * 叠加框覆盖数据（可选）：服务端模式传入「标定编辑行换算出的像素框」，实现输入即时预览；
   * 不传（本地模式）则沿用 sample.regionsUsed.regions 原像素渲染。
   */
  overlayRegions?: RegionDef[] | null;
  onSlotReview: (side: 'my_team' | 'enemy_team', slot: number, review: ReviewKind, petName?: string) => void;
  onToggleIssue: (regionId: string) => void;
  onSetScene: (scene: string) => void;
  onSetTier: (tier: string) => void;
  onSetRegionText: (regionId: string, recognized: string, corrected: string) => void;
  onReusePrevTruth: () => void;
}) {
  const [editing, setEditing] = useState<{ side: 'my_team' | 'enemy_team'; slot: number } | null>(null);
  const [fixedName, setFixedName] = useState('');
  /** <img> 自然尺寸（onLoad 实测）：用于「原图像素 → 显示比例」换算（resolution 缺失时兜底）。 */
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);

  /**
   * 叠加框渲染基准 = 原图自然尺寸。
   *
   * 为什么需要：`regions_used.json` / 标定编辑行给出的 `x/y/w/h` 都是**原图自然像素**
   * （如 2670×1200），而页面里的 `<img>` 是 `width:100%`（显示尺寸远小于原图）。
   * 2026-09-10 浏览器实跑实测：直接把像素当 CSS px 会让框放大 (原图宽/显示宽) 倍
   * （2670/548≈4.87）并被容器 `overflow:hidden` 裁掉 → 12 个框全部不可见。
   * 故一律换算成百分比定位（容器宽高与 img 显示宽高一致）。
   *
   * 取值优先级：`regions_used.resolution`（契约字段，单一真相）→ <img> onLoad 实测自然尺寸。
   */
  const frame = useMemo(
    () => parseResolution(sample.regionsUsed?.resolution) ?? natural,
    [sample, natural],
  );

  // 渲染依据一律取「用户在 UI 修正后的场景/段位」，而非 result（识别可能误判，需人工矫正）。
  const scene = sample.draft?.scene_type ?? sample.result?.scene_type ?? '';
  const tier = normalizeTier(sample.draft?.tier ?? sample.result?.tier ?? 'Unknown');
  const count = slotsPerSide(scene);

  /** 每侧精灵槽真值行：按「修正后场景」的槽位数渲染；大师以下敌方无槽，不入 truth。 */
  const renderSide = (side: 'my_team' | 'enemy_team', label: string) => {
    const isEnemy = side === 'enemy_team';
    if (isEnemy && tier === 'MasterBelow') {
      return (
        <div style={{ marginBottom: spacing.md }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
            {label}（不适用）
          </div>
          <div style={{ fontSize: 12, color: colors.textTertiary }}>
            大师以下敌方不显示精灵，无真值可标定（该帧不纳入敌方 truth）。
          </div>
        </div>
      );
    }
    return (
      <div style={{ marginBottom: spacing.md }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
          {label}（{count} 槽）
        </div>
        {count === 0 ? (
          <div style={{ fontSize: 12, color: colors.textTertiary }}>该场景无精灵槽位。</div>
        ) : (
          Array.from({ length: count }, (_, i) => {
            const resultSlot = sample.result?.[side]?.[i] ?? null;
            const draftSlot = sample.draft?.[side].find((t) => t.slot === i);
            const highConf = (resultSlot?.confidence ?? 0) >= HIGH_CONF;
            const confColor = resultSlot?.pet_name
              ? (highConf ? colors.success : colors.error)
              : colors.textTertiary;
            const regionId = regionIdForSlot(scene, side === 'my_team' ? 'my' : 'enemy', i);
            const issue = regionId ? (sample.draft?.region_issues.includes(regionId) ?? false) : false;
            const isEditing = editing?.side === side && editing.slot === i;
            return (
              <div
                key={i}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: spacing.md,
                  padding: `${spacing.xs}px 0`,
                  borderBottom: `1px solid ${colors.border}`,
                }}
              >
                <span style={{ width: 20, fontSize: 12, color: colors.textTertiary }}>{i + 1}</span>
                <span style={{ width: 140, fontSize: 13, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {resultSlot?.pet_name || '（未识别/无结果）'}
                </span>
                <span style={{ width: 80, fontSize: 12, color: confColor }}>
                  {resultSlot?.pet_name ? `${(resultSlot.confidence * 100).toFixed(0)}%` : '—'}
                </span>
                {draftSlot ? (
                  <span style={{ fontSize: 11, color: colors.warning }}>
                    修正→{draftSlot.review === 'missed' ? '（漏识别）' : draftSlot.pet_name || '（正确）'}
                  </span>
                ) : null}
                <div style={{ flex: 1 }} />
                {isEditing ? (
                  <>
                    <input
                      value={fixedName}
                      onChange={(e) => setFixedName(e.target.value)}
                      placeholder="正确精灵名"
                      style={{
                        width: 140,
                        padding: '4px 8px',
                        borderRadius: borderRadius.md,
                        border: `1px solid ${colors.border}`,
                        fontSize: 13,
                      }}
                    />
                    <Button
                      onClick={() => {
                        if (fixedName.trim()) {
                          onSlotReview(side, i, 'fixed', fixedName.trim());
                          setFixedName('');
                          setEditing(null);
                        }
                      }}
                    >
                      确定
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => { setEditing({ side, slot: i }); setFixedName(''); }}>
                    修正
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => onSlotReview(side, i, 'missed')}>
                  漏识别
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEditing(null);
                    onSlotReview(side, i, 'correct');
                  }}
                >
                  正确
                </Button>
                {regionId ? (
                  <button
                    onClick={() => onToggleIssue(regionId)}
                    style={{
                      padding: '4px 10px',
                      borderRadius: borderRadius.md,
                      border: `1px solid ${issue ? colors.error : colors.border}`,
                      background: issue ? colors.error : colors.surface,
                      color: issue ? '#ffffff' : colors.textSecondary,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    {issue ? '框偏 ✓' : '框偏'}
                  </button>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    );
  };

  // 全字段对齐（2026-08-31）：任意区域 OCR 文本的可编辑区域 = regions_used.json 区域 ∪ result.region_texts 键。
  // 仅 regions_used 可能遗漏 Rust 产物中出现的区域（或反向），合并后无论识别产物还是标定文件都可见可改。
  const regionIds = Array.from(
    new Set([
      ...(sample.regionsUsed?.regions ?? []).map((r) => r.id),
      ...Object.keys(sample.result?.region_texts ?? {}),
    ]),
  );

  return (
    <div style={{ background: colors.surface, borderRadius: borderRadius.xl, padding: spacing.lg, boxShadow: '0 2px 6px rgba(0,0,0,0.06)' }}>
      {/* 头部：样本 + 场景/段位修正 + 复用上一帧 */}
      <div style={{ marginBottom: spacing.md }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
          {sample.dir} · 整体 conf {sample.result?.confidence.toFixed(2) ?? '—'}
        </div>
        <div style={{ display: 'flex', gap: spacing.md, alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ fontSize: 12, color: colors.textSecondary, display: 'flex', alignItems: 'center', gap: spacing.xs }}>
            场景
            <select
              value={scene}
              onChange={(e) => onSetScene(e.target.value)}
              style={{
                padding: '4px 8px',
                borderRadius: borderRadius.md,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.text,
                fontSize: 13,
              }}
            >
              {SCENE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </label>
          <label style={{ fontSize: 12, color: colors.textSecondary, display: 'flex', alignItems: 'center', gap: spacing.xs }}>
            段位
            <select
              value={tier}
              onChange={(e) => onSetTier(e.target.value)}
              style={{
                padding: '4px 8px',
                borderRadius: borderRadius.md,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.text,
                fontSize: 13,
              }}
            >
              {TIER_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </label>
          <Button size="sm" variant="ghost" onClick={onReusePrevTruth}>
            复用上一帧
          </Button>
        </div>
      </div>

      {/* 截图 + 叠加框 */}
      {sample.shotUrl ? (
        <div style={{ position: 'relative', marginBottom: spacing.lg, borderRadius: borderRadius.lg, overflow: 'hidden' }}>
          <img
            src={sample.shotUrl}
            alt={sample.dir}
            style={{ width: '100%', display: 'block' }}
            onLoad={(e) => {
              // 记录自然尺寸：regions_used.resolution 缺失时作为换算基准兜底（见 frame 注释）
              const el = e.currentTarget;
              if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                setNatural({ w: el.naturalWidth, h: el.naturalHeight });
              }
            }}
          />
          {frame
            ? (overlayRegions ?? sample.regionsUsed?.regions ?? []).map((region) => {
                const isIssue = sample.draft?.region_issues.includes(region.id) ?? false;
                const isMy = region.id.startsWith('my_') || region.id.startsWith('left_');
                const rotation = region.rotation ?? 0;
                // 原图像素 → 百分比（容器 = img 显示尺寸，见 frame 注释）；此前直接当 px 会放大数倍并被裁
                const pct = (v: number, base: number) => `${(v / base) * 100}%`;
                return (
                  <button
                    key={region.id}
                    onClick={() => onToggleIssue(region.id)}
                    title={`${region.id}${isIssue ? '（框偏已标记）' : '（点击标记框偏）'}`}
                    style={{
                      position: 'absolute',
                      left: pct(region.x, frame.w),
                      top: pct(region.y, frame.h),
                      width: pct(region.w, frame.w),
                      height: pct(region.h, frame.h),
                      border: isIssue ? `2px solid ${colors.error}` : `2px solid ${isMy ? colors.primary : colors.accent}`,
                      background: 'transparent',
                      cursor: 'pointer',
                      padding: 0,
                      boxSizing: 'border-box',
                      // 旋转区域（技能名等倾斜元素）绕自身中心旋转，与标定画布/资产 semantics 一致
                      ...(rotation ? { transform: `rotate(${rotation}deg)`, transformOrigin: 'center' } : {}),
                    }}
                  />
                );
              })
            : null}
        </div>
      ) : (
        <div style={{ padding: spacing.xxl, textAlign: 'center', color: colors.textTertiary, fontSize: 13 }}>
          缺少 shot.png
        </div>
      )}

      {/* 每槽识别结果 + 真值编辑（按修正后场景渲染） */}
      {renderSide('my_team', '我方')}
      {renderSide('enemy_team', '敌方')}

      {/* 任意区域 OCR 文本真值（含非精灵槽区域） */}
      <div style={{ marginBottom: spacing.md }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
          区域 OCR 文本
        </div>
        {regionIds.length === 0 ? (
          <div style={{ fontSize: 12, color: colors.textTertiary }}>无区域标定数据。无 regions_used.json 且 result 无 region_texts。</div>
        ) : (
          regionIds.map((regionId) => {
            const entry = sample.draft?.region_texts.find((r) => r.region_id === regionId);
            const recognized = entry?.recognized ?? recognizedForRegion(sample, regionId);
            const isIssue = sample.draft?.region_issues.includes(regionId) ?? false;
            return (
              <div
                key={regionId}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: spacing.md,
                  padding: `${spacing.xs}px 0`,
                  borderBottom: `1px solid ${colors.border}`,
                }}
              >
                <span style={{ width: 200, fontSize: 12, color: colors.textSecondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {regionId}
                </span>
                <span style={{ width: 150, fontSize: 12, color: colors.textTertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  识别: {recognized || '—'}
                </span>
                <input
                  value={entry?.corrected ?? ''}
                  onChange={(e) => onSetRegionText(regionId, recognized, e.target.value)}
                  placeholder="正确文本"
                  style={{
                    flex: 1,
                    padding: '4px 8px',
                    borderRadius: borderRadius.md,
                    border: `1px solid ${colors.border}`,
                    fontSize: 13,
                    color: colors.text,
                  }}
                />
                <button
                  onClick={() => onToggleIssue(regionId)}
                  title="标记区域框偏"
                  style={{
                    padding: '4px 10px',
                    borderRadius: borderRadius.md,
                    border: `1px solid ${isIssue ? colors.error : colors.border}`,
                    background: isIssue ? colors.error : colors.surface,
                    color: isIssue ? '#ffffff' : colors.textSecondary,
                    fontSize: 12,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  {isIssue ? '框偏 ✓' : '框偏'}
                </button>
              </div>
            );
          })
        )}
      </div>

      <div style={{ fontSize: 11, color: colors.textTertiary }}>
        提示：绿=高置信（≥{Math.round(HIGH_CONF * 100)}%） 红=低置信；「修正」后填入正确精灵名；顶部可修正场景/段位，渲染即按修正后场景变化；连续相同帧可点「复用上一帧」；点图上框或区域行「框偏」可标记区域框偏；「区域 OCR 文本」可编辑任意区域真值文本；Tauri 环境选根目录后保存会直写回样本目录，浏览器环境则下载 truth.json 请放回样本目录；服务端来源样本没有本地目录，truth 一律以下载方式保存（服务端模式下方另有「标定区域修正」区块，可改数值并回传该档位）。
      </div>
    </div>
  );
}
