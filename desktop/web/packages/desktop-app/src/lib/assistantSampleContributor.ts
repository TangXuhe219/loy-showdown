/**
 * 悬浮战斗助手 · 样本贡献器（批9B，TS 移植 Android SampleContributor.kt，ADR-028/ADR-013）。
 *
 * 职责（对齐 Android 单一职责四段）：
 * 1. 采集：`capture()` 从识别结果提取「完整截屏 + 各槽位识别标签 + 元数据」入队；
 * 2. 触发：时间 T 主导（flushIntervalSec 远端下发 /api/config）；N = MAX_PENDING 内存上限；
 * 3. 打包：批量 ZIP（batch_schema v1：batch_meta.json + shots/<id>/{screenshot.jpg, labels.json, meta.json}）；
 * 4. 分拣上传（两目的地独立记账，避免重复上传）：
 *    - 推送标识（统一样本）→ POST /floating/samples（Bearer，multipart zip+meta）
 *    - 样本贡献（战斗画面）→ Cloudflare Worker（HMAC-SHA256 X-Signature）→ R2
 *
 * 双重门禁（ADR-028 §2.4 合规铁律）：本地开关（默认关，键在 assistantCapture.ts 扩展区）
 * × 远端总开关（/api/config 下发，默认关）同时为 true 才采集；client_id 脱敏 sha256 前 8 位。
 *
 * 对局中抑制（§4.4，用户拍板「对局结束闲时上传」）：`uploadSuppressed` 置位期间
 * `tryFlushNow` 直接短路（不入队、不推进上次 flush 时间戳），积压样本保留队列。
 * 生命周期挂 9A-2 会话状态机（W51）：STARTER_SELECT→BATTLE 置位、ENDED 释放+tryFlushNow。
 *
 * 相位2（2026-09-10 分派）：W51 未落地，本批只交付纯函数层 + 冒烟；扫描页/确认面板接线
 * 待 W51 办结后错峰接入（DesktopAssistantScanPage.tsx 接线区与 9A 协调）。
 *
 * 分层约束（为 node 原生冒烟）：**本模块顶层零 import**——纯核心全部可独立运行；
 * 桌面运行时适配（axios /api 闸门通道、fetch R2、localStorage、authStore）经
 * `createDesktopSampleContributor()` 惰性 `await import` 注入，冒烟不触达。
 *
 * 与参考端的如实偏差（2026-09-10 逐字核对）：
 * - Android 自动识别路径（RecognitionService.kt:261-269）构造了 client_id_hint 元数据但
 *   未传入 capture（5 参契约 metaJson 缺省空串）——参考端逐字如此，桌面镜像：自动帧
 *   metaJson 恒空（sources 汇总回退 auto_calibration），corrected 帧才带 client_id_hint；
 * - SampleContributor.kt:75 注释「2670x1200 → 2_22」与其自身运行时不符：双精度
 *   2670/1200 = 2.22500000000000009，Java %.2f / Rust {:.2} / JS toFixed(2) 实算均为
 *   "2_23"（标定家族名 "2_33" 系历史命名，regionCalibration.ts:285 明注非四舍五入值，
 *   与本 bucket 无关）。桌面按 toFixed(2) 与 Rust 标定合并通道真实行为对齐。
 */

// ── 契约常量 ──

/** 批次 schema 版本（batch_meta.json schema_version，对齐 Android batch_schema v1）。 */
export const SAMPLE_SCHEMA_VERSION = 1;
/** 打包器标识（桌面自有，对齐 Android "android_sample_contributor" 语义）。 */
export const SAMPLE_GENERATOR = 'desktop_sample_contributor';
/** flush 间隔下限（Android shouldFlush coerceAtLeast(60_000)）。 */
export const MIN_FLUSH_INTERVAL_MS = 60_000;
/** 内存队列上限（Android SampleQueueStore.MAX_PENDING = 200，淘汰最旧）。 */
export const MAX_PENDING = 200;

/**
 * 帧样本单批体积预算（字节）。服务端 /floating/samples 走 Axum 默认 2MB body limit，
 * 积压整批（≤200 帧 × ~200KB JPEG）可达数十 MB ⇒ 单包必 400 且无限重试
 * （Android 真值分片已同口径 1.5MB；这里对齐，帧不拆单——帧是最小完整样本单元）。
 */
export const MAX_BATCH_BODY_BYTES = 1_500_000;

/** 按体积预算切批（估算 = 截图字节 + labels/meta 字节 + 条目开销）。 */
export function splitByBudget(entries: ReadonlyArray<SampleQueueEntry>): SampleQueueEntry[][] {
  const chunks: SampleQueueEntry[][] = [];
  let cur: SampleQueueEntry[] = [];
  let bytes = 0;
  for (const e of entries) {
    const est =
      e.screenshot.length + e.labelsJson.length + e.metaJson.length + 512;
    if (cur.length > 0 && bytes + est > MAX_BATCH_BODY_BYTES) {
      chunks.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(e);
    bytes += est;
  }
  if (cur.length > 0) chunks.push(cur);
  return chunks;
}

/** corrected 纠正帧场景（Android MainActivity.kt:2499 scene=starter_select_corrected）。 */
export const SCENE_STARTER_SELECT_CORRECTED = 'starter_select_corrected';
/** 纠正帧来源（meta.source="corrected"；自动识别帧不写 source）。 */
export const SOURCE_CORRECTED = 'corrected';
/** 来源汇总回退值（自动帧无 source → 服务端/批级按 auto_calibration 记，ADR-013 S0-3）。 */
export const SOURCE_AUTO = 'auto_calibration';

// ── 宽高比档位（9B-3，ADR-013 S1-5） ──

/**
 * 宽高比档位 bucket：横屏归一后保留两位小数、'.'→'_'（2670x1200 → "2_23"）。
 * 与服务端标定合并通道（Rust `format!("{:.2}", w/h)`）同格式，训练侧据此关联两路数据；
 * 字段为纯元数据透传，服务端无需适配（注释偏差考证见模块头）。
 */
export function aspectBucket(width: number, height: number): string {
  if (!width || !height || width <= 0 || height <= 0) return '0_00';
  const ratio = width >= height ? width / height : height / width;
  return ratio.toFixed(2).replace('.', '_');
}

// ── 类型契约 ──

/** 远端样本管线配置（/api/config 下发的 sample_* 键子集，config.rs:54-58）。 */
export interface SampleRemoteConfig {
  contributorEnabled: boolean;
  pushEnabled: boolean;
  hmacKey: string;
  ingestionUrl: string;
  flushIntervalSec: number;
}

/** 识别标签（与 Android 识别/纠正路径同构；JSON 序列化后为 labelsJson）。 */
export interface SampleLabel {
  side: 'my' | 'enemy';
  slot: number;
  pet_name: string;
  form_id: string;
  confidence?: number;
  correct?: boolean;
  is_random?: boolean;
}

/** 采集入参（对齐 Android capture 8 参重载；imageWidth/Height 缺省 0 镜像 5 参契约）。 */
export interface SampleCaptureInput {
  screenshotJpeg: Uint8Array;
  scene: string;
  bucket: string;
  platform: string;
  labelsJson: string;
  imageWidth?: number;
  imageHeight?: number;
  metaJson?: string;
}

/** 队列条目（对齐 Android SampleQueueStore.Entry 字段语义；截图字节驻内存）。 */
export interface SampleQueueEntry {
  id: string;
  screenshot: Uint8Array;
  scene: string;
  bucket: string;
  platform: string;
  imageWidth: number;
  imageHeight: number;
  labelsJson: string;
  metaJson: string;
  createdAtMs: number;
  sentToServer: boolean;
  sentToR2: boolean;
}

export type SampleDestination = 'server' | 'r2';

/** 队列存储抽象（桌面默认内存实现；文件级持久化需 Tauri 专用命令，挂账见模块头）。 */
export interface SampleQueueStore {
  enqueue(entry: SampleQueueEntry): void;
  pending(): SampleQueueEntry[];
  markSent(ids: string[], dest: SampleDestination): void;
  /** 删除「对所有启用目的地均已发送」的条目（Android purgeFullySent 语义）。 */
  purgeFullySent(dests: ReadonlyArray<SampleDestination>): void;
  clearAll(): void;
  count(): number;
}

/** 上传通道抽象（纯核心不触网；桌面实现在文件尾部工厂区，测试注入假通道）。 */
export interface SampleTransport {
  uploadServer(zip: Uint8Array, metaJson: string, token: string | null): Promise<boolean>;
  uploadR2(zip: Uint8Array, metaJson: string, cfg: SampleRemoteConfig): Promise<boolean>;
}

/** 最小 KV（桌面 = localStorage；冒烟 = Map 桩）。仅承载 lastFlushMs / clientIdHint。 */
export interface MinimalKV {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const KV_LAST_FLUSH_MS = 'loyshowdown_desktop_assistant.sample.lastFlushMs';
export const KV_CLIENT_HINT = 'loyshowdown_desktop_assistant.sample.clientIdHint';

// ── 打包（batch_schema v1；ZIP 写入实现 2026-10-13 抽出共享 lib/zipStore.ts，L2-011） ──

// 兼容转发（既有消费方 smoke_9b.ts 直接 import 本模块的 crc32）。
export { crc32 } from './zipStore';
import { packStoreZip, type ZipMember } from './zipStore';

/**
 * 单帧 meta.json：合并条目 metaJson（JSON 对象）+ 契约字段（Android packBatch 镜像：
 * ts/scene/bucket/platform/image_width/image_height；metaJson 键优先保留）。
 */
export function buildShotMetaJson(entry: SampleQueueEntry): string {
  let base: Record<string, unknown> = {};
  if (entry.metaJson.trim()) {
    try {
      const parsed = JSON.parse(entry.metaJson) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        base = parsed as Record<string, unknown>;
      }
    } catch {
      /* 损坏 meta 视为空对象（契约字段仍齐全） */
    }
  }
  return JSON.stringify({
    ...base,
    ts: entry.createdAtMs,
    scene: entry.scene,
    bucket: entry.bucket,
    platform: entry.platform,
    image_width: entry.imageWidth,
    image_height: entry.imageHeight,
  });
}

/** 单帧来源明细（ADR-013 S0-3）：meta.source 优先，缺省 auto_calibration，去重。 */
export function shotSources(entries: ReadonlyArray<SampleQueueEntry>): string[] {
  const out: string[] = [];
  for (const e of entries) {
    let source = '';
    if (e.metaJson.trim()) {
      try {
        const parsed = JSON.parse(e.metaJson) as unknown;
        if (parsed && typeof parsed === 'object') {
          const s = (parsed as Record<string, unknown>).source;
          if (typeof s === 'string' && s) source = s;
        }
      } catch {
        /* 同 buildShotMetaJson：损坏 meta 回退 */
      }
    }
    if (!source) source = SOURCE_AUTO;
    if (!out.includes(source)) out.push(source);
  }
  return out;
}

/** 上传 meta 字段（multipart `meta`；source 单一取原值混合记 mixed，sources 保留明细）。 */
export function batchMetaJson(entries: ReadonlyArray<SampleQueueEntry>, nowMs: number): string {
  const sources = shotSources(entries);
  return JSON.stringify({
    count: entries.length,
    source: sources.length === 1 ? sources[0] : 'mixed',
    sources,
    generator: SAMPLE_GENERATOR,
    timestamp: nowMs,
  });
}

/**
 * 按 batch_schema v1 打包 ZIP（store 方式不压缩——JPEG 已压缩，二次压缩无益）：
 * `shots/<id>/{screenshot.jpg, labels.json, meta.json}` + 批尾 `batch_meta.json`
 * （条目顺序对齐 Android ZipOutputStream 写出序）。
 */
export function packBatchZip(entries: ReadonlyArray<SampleQueueEntry>, nowMs: number): Uint8Array {
  const encoder = new TextEncoder();

  const members: ZipMember[] = [];
  const shotIndex: Array<Record<string, unknown>> = [];
  for (const e of entries) {
    members.push({ name: `shots/${e.id}/screenshot.jpg`, data: e.screenshot });
    members.push({ name: `shots/${e.id}/labels.json`, data: encoder.encode(e.labelsJson) });
    members.push({ name: `shots/${e.id}/meta.json`, data: encoder.encode(buildShotMetaJson(e)) });
    shotIndex.push({ shot_id: e.id, ts: e.createdAtMs, scene: e.scene, bucket: e.bucket });
  }
  const batchMeta = JSON.stringify({
    schema_version: SAMPLE_SCHEMA_VERSION,
    generator: SAMPLE_GENERATOR,
    created_at: nowMs,
    shot_count: entries.length,
    sources: shotSources(entries),
    shots: shotIndex,
  });
  members.push({ name: 'batch_meta.json', data: encoder.encode(batchMeta) });

  return packStoreZip(members, nowMs);
}

// ── 加密工具 ──

function toHex(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
  return s;
}

/** HMAC-SHA256 hex 小写（与 Cloudflare Worker 端一致；空 key → 空串，镜像 Android）。 */
export async function hmacSha256Hex(data: Uint8Array, key: string): Promise<string> {
  if (!key) return '';
  const enc = new TextEncoder();
  const cryptoObj = globalThis.crypto;
  const k = await cryptoObj.subtle.importKey(
    'raw',
    enc.encode(key) as unknown as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await cryptoObj.subtle.sign('HMAC', k, data as unknown as ArrayBuffer);
  return toHex(new Uint8Array(sig));
}

/** SHA-256 hex（client_id_hint 脱敏源）。 */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text) as unknown as ArrayBuffer,
  );
  return toHex(new Uint8Array(digest));
}

// ── 标签/元数据构造器（识别路径 + corrected 纠正帧，9B-2） ──

/**
 * 识别成功路径标签（对齐 RecognitionService.kt:265-283）：双方 12 槽
 * {side, slot, pet_name, form_id, confidence}；name 空槽照记（识别缺失也是信息）。
 * 置信度：槽级 confidence 优先（桌面识别预览逐区域产物），缺省回退帧级 confidence
 * （Android result.confidence 单值语义）。
 */
export function buildRecognitionLabels(
  myTeam: ReadonlyArray<{ petName: string; formId: string; confidence?: number }>,
  enemyTeam: ReadonlyArray<{ petName: string; formId: string; confidence?: number }>,
  confidence: number,
): string {
  const labels: SampleLabel[] = [];
  myTeam.forEach((p, i) => {
    labels.push({
      side: 'my',
      slot: i,
      pet_name: p.petName,
      form_id: p.formId,
      confidence: p.confidence ?? confidence,
    });
  });
  enemyTeam.forEach((p, i) => {
    labels.push({
      side: 'enemy',
      slot: i,
      pet_name: p.petName,
      form_id: p.formId,
      confidence: p.confidence ?? confidence,
    });
  });
  return JSON.stringify(labels);
}

/** 纠正载荷单槽（浮窗确认面板逐槽对象语义：name/form/isRandom）。 */
export interface CorrectedSlotInput {
  name: string;
  form: string;
  isRandom: boolean;
}

/**
 * corrected 纠正帧标签（对齐 MainActivity.kt appendCorrectedSlots:2558-2596）：
 * - 非随机 name 非空 → {side, slot, pet_name, form_id(反查), correct:true}；
 * - 随机槽（含空名随机占位）→ {side, slot, is_random:true, correct:true}（不入具体精灵类，D6）；
 * - 非随机空名槽 → 跳过。form_id 由调用方注入反查（桌面 = 图鉴目录名反查 formUid）。
 */
export function buildCorrectedLabels(
  my: ReadonlyArray<CorrectedSlotInput> | null,
  enemy: ReadonlyArray<CorrectedSlotInput> | null,
  findFormIdByName: (name: string, form: string) => string,
): string {
  const labels: SampleLabel[] = [];
  const appendSide = (side: 'my' | 'enemy', arr: ReadonlyArray<CorrectedSlotInput> | null): void => {
    if (!arr) return;
    for (let i = 0; i < arr.length; i++) {
      const s = arr[i];
      if (s.isRandom || !s.name.trim()) {
        if (s.isRandom) {
          labels.push({ side, slot: i, is_random: true, correct: true, pet_name: '', form_id: '' });
        }
        continue;
      }
      labels.push({
        side,
        slot: i,
        pet_name: s.name,
        form_id: findFormIdByName(s.name, s.form),
        correct: true,
      });
    }
  };
  appendSide('my', my);
  appendSide('enemy', enemy);
  return JSON.stringify(labels);
}

/** 纠正帧采集入参（9B-2 全量）：scene=starter_select_corrected + meta.source=corrected。 */
export function buildCorrectedCaptureInput(opts: {
  screenshotJpeg: Uint8Array;
  imageWidth: number;
  imageHeight: number;
  labelsJson: string;
  clientIdHint: string;
  appVersion: string;
  capturedAtMs: number;
  platform?: string;
}): SampleCaptureInput | null {
  const labels = opts.labelsJson.trim();
  if (!opts.screenshotJpeg.length || !labels || labels === '[]') return null;
  const metaJson = JSON.stringify({
    client_id_hint: opts.clientIdHint,
    app_version: opts.appVersion,
    captured_at: opts.capturedAtMs,
    source: SOURCE_CORRECTED,
  });
  return {
    screenshotJpeg: opts.screenshotJpeg,
    scene: SCENE_STARTER_SELECT_CORRECTED,
    bucket: aspectBucket(opts.imageWidth, opts.imageHeight),
    platform: opts.platform ?? 'windows',
    imageWidth: opts.imageWidth,
    imageHeight: opts.imageHeight,
    labelsJson: labels,
    metaJson,
  };
}

// ── R2 ingestion URL 安全校验（http/https only；拒 localhost/环回/私有/保留地址） ──

/** IPv4 段是否保留/私有（10/8、127/8、0/8、169.254/16、172.16/12、192.168/16、100.64/10、198.18/15、组播与保留 ≥224）。 */
function isPrivateIpv4(host: string): boolean {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const o = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (o.some((v) => v > 255)) return true; // 非法段按拒绝处理
  if (o[0] === 0 || o[0] === 10 || o[0] === 127) return true;
  if (o[0] === 169 && o[1] === 254) return true;
  if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true;
  if (o[0] === 192 && o[1] === 168) return true;
  if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return true;
  if (o[0] === 198 && (o[1] === 18 || o[1] === 19)) return true;
  return o[0] >= 224;
}

export function isSafeIngestionUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return false;
  }
  if (/^[\d.]+$/.test(host)) return !isPrivateIpv4(host);
  if (host.includes(':')) {
    // IPv6 字面量：环回/未指定/唯一本地 fc00::/7/链路本地 fe80::/10 一律拒
    const low = host.toLowerCase();
    if (low === '::' || low === '::1') return false;
    if (/^f[cd]/.test(low) || /^fe[89ab]/.test(low)) return false;
    return true;
  }
  return true;
}

// ── 队列存储（内存实现，默认注入） ──

/** 内存队列（桌面默认；进程重启未发送样本丢失——文件级持久化挂账，见模块头）。 */
export class MemorySampleQueueStore implements SampleQueueStore {
  private entries: SampleQueueEntry[] = [];

  private readonly maxPending: number;

  constructor(maxPending: number = MAX_PENDING) {
    this.maxPending = maxPending;
  }

  enqueue(entry: SampleQueueEntry): void {
    this.entries.push(entry);
    while (this.entries.length > this.maxPending) {
      this.entries.shift(); // 淘汰最旧（Android SampleQueueStore.kt:118-119 语义）
    }
  }

  pending(): SampleQueueEntry[] {
    return [...this.entries];
  }

  markSent(ids: string[], dest: SampleDestination): void {
    for (const e of this.entries) {
      if (!ids.includes(e.id)) continue;
      if (dest === 'server') e.sentToServer = true;
      else e.sentToR2 = true;
    }
  }

  purgeFullySent(dests: ReadonlyArray<SampleDestination>): void {
    this.entries = this.entries.filter(
      (e) => !dests.every((d) => (d === 'server' ? e.sentToServer : e.sentToR2)),
    );
  }

  clearAll(): void {
    this.entries = [];
  }

  count(): number {
    return this.entries.length;
  }
}

// ── 纯核心（依赖注入，对齐 Android SampleContributor 职责） ──

export interface SampleContributorDeps {
  store: SampleQueueStore;
  storage: MinimalKV;
  /** /api/config 拉取（不可达/失败 → null，双门禁判关）。 */
  getConfig: () => Promise<SampleRemoteConfig | null>;
  /** 本地开关读取（样本贡献 / 推送标识，均默认关）。 */
  getLocalSwitches: () => Promise<{ contribution: boolean; push: boolean }>;
  transport: SampleTransport;
  getAccessToken?: () => string | null;
  now?: () => number;
  makeId?: () => string;
  /** client_id_hint 原料（platform 描述串）。 */
  clientIdSeed?: () => string;
}

/** 可中断延时（周期调度用；独立具名函数便于测试注入时钟）。 */
function delay(ms: number, timerFn: (fn: () => void, ms: number) => unknown): Promise<void> {
  return new Promise<void>((resolve) => {
    timerFn(resolve, ms);
  });
}

export class SampleContributorCore {
  /** 对局中上传抑制闸门（§4.4；挂 9A-2 会话状态机：进对局置位、ENDED 释放）。 */
  uploadSuppressed = false;

  private periodicAborted = false;
  private periodicRunning = false;
  private readonly deps: SampleContributorDeps;

  constructor(deps: SampleContributorDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  // ── 采集 ──

  /**
   * 采集入口（8 参契约镜像）：门禁（空载荷/本地×远端双开关）→ 入队 → 到点即后台 flush。
   * @return 是否实际入队（false = 门禁未开 / 空截图 / 空标签）。
   */
  async capture(input: SampleCaptureInput): Promise<boolean> {
    if (!input.screenshotJpeg.length) return false;
    const labels = input.labelsJson.trim();
    if (!labels || labels === '[]') return false;
    const local = await this.deps.getLocalSwitches();
    if (!local.contribution && !local.push) return false;
    const cfg = await this.deps.getConfig();
    if (!cfg) return false;
    // 2026-10-21：门禁必须与 `tryFlushNow` 的**实际目的地**同口径。旧判定只看
    // `contribution && contributorEnabled`，但 R2 目的地还要求 `ingestionUrl` 非空；
    // 服务端 `SAMPLE_CONTRIBUTOR_ENABLED` 打开后，桌面默认「样本贡献开 / 推送标识关 /
    // R2 URL 空」会把每次首发确认的整帧+头像裁剪入内存队列，却永远 flush 不出去
    // （200 条上限 ≈ 上百 MB）。无可用目的地直接拒收：数据本来就传不上去，不入队。
    const canServer = local.push && cfg.pushEnabled;
    const canR2 = local.contribution && cfg.contributorEnabled && cfg.ingestionUrl.trim().length > 0;
    if (!canServer && !canR2) return false;
    this.deps.store.enqueue({
      id: this.deps.makeId ? this.deps.makeId() : `${this.now()}_sample`,
      screenshot: input.screenshotJpeg,
      scene: input.scene,
      bucket: input.bucket,
      platform: input.platform,
      imageWidth: input.imageWidth ?? 0,
      imageHeight: input.imageHeight ?? 0,
      labelsJson: labels,
      metaJson: input.metaJson ?? '',
      createdAtMs: this.now(),
      sentToServer: false,
      sentToR2: false,
    });
    // 时间 T 主导：入队后检查是否到点，到点则后台 flush（Android launchFlush 语义，不等待）
    if (this.shouldFlush(cfg.flushIntervalSec)) {
      void this.tryFlushNow().catch(() => {});
    }
    return true;
  }

  // ── 触发判定 ──

  /** 首次恒真（last==0）；其后按 T 判断，间隔下限 60s（Android shouldFlush 镜像）。 */
  shouldFlush(intervalSec: number): boolean {
    const intervalMs = Math.max(intervalSec * 1000, MIN_FLUSH_INTERVAL_MS);
    const last = Number(this.deps.storage.getItem(KV_LAST_FLUSH_MS) ?? '0') || 0;
    return last === 0 || this.now() - last >= intervalMs;
  }

  // ── flush ──

  /**
   * 立即尝试 flush（入队到点 / 应用启动 / 对局收尾释放点调用）。失败静默保留队列重试。
   * 对局中抑制（§4.4）：置位期间直接短路——不入队、不推进上次 flush 时间戳。
   */
  async tryFlushNow(): Promise<void> {
    if (this.uploadSuppressed) return;
    const local = await this.deps.getLocalSwitches();
    const cfg = await this.deps.getConfig();
    if (!cfg) return;
    const dests: SampleDestination[] = [];
    if (local.contribution && cfg.contributorEnabled && cfg.ingestionUrl) dests.push('r2');
    if (local.push && cfg.pushEnabled) dests.push('server');
    if (dests.length === 0) return;

    let anySuccess = false;
    for (const dest of dests) {
      const pending = this.deps.store.pending().filter((e) =>
        dest === 'server' ? !e.sentToServer : !e.sentToR2,
      );
      if (pending.length === 0) continue;
      // 按体积分批（服务端 2MB body limit；见 MAX_BATCH_BODY_BYTES）：每批独立上传/记账，
      // 失败即停本目的地（同因重试只会重复失败，剩余下次 flush 再来）。
      let uploaded = 0;
      for (const chunk of splitByBudget(pending)) {
        const zip = packBatchZip(chunk, this.now());
        const meta = batchMetaJson(chunk, this.now());
        let ok = false;
        try {
          ok =
            dest === 'server'
              ? await this.deps.transport.uploadServer(zip, meta, this.deps.getAccessToken?.() ?? null)
              : await this.deps.transport.uploadR2(zip, meta, cfg);
        } catch {
          ok = false;
        }
        if (!ok) break;
        this.deps.store.markSent(
          chunk.map((e) => e.id),
          dest,
        );
        uploaded += chunk.length;
        anySuccess = true;
      }
      if (uploaded > 0 && uploaded < pending.length) {
        // 部分成功：留痕便于排查（全成功走安静路径，避免每次 flush 刷屏）。
        console.info(`[assistant][sample] 目的地 ${dest} 分批上传：${uploaded}/${pending.length}`);
      }
    }
    if (anySuccess) {
      this.deps.store.purgeFullySent(dests);
      this.deps.storage.setItem(KV_LAST_FLUSH_MS, String(this.now()));
    }
  }

  /**
   * 周期调度（Android runPeriodicFlush 镜像）：按远端间隔循环，间隔每轮重读（远端可调）。
   * @return 停止函数（wiring 卸载时调用；本批不自动启动，接线待 W51）。
   */
  startPeriodicFlush(): () => void {
    if (this.periodicRunning) return () => this.stopPeriodicFlush();
    this.periodicRunning = true;
    this.periodicAborted = false;
    void (async () => {
      while (!this.periodicAborted) {
        const cfg = await this.deps.getConfig();
        const intervalMs = Math.max((cfg?.flushIntervalSec ?? 21600) * 1000, MIN_FLUSH_INTERVAL_MS);
        await delay(intervalMs, (fn, ms) => setTimeout(fn, ms));
        if (this.periodicAborted) return;
        await this.tryFlushNow().catch(() => {});
      }
    })();
    return () => this.stopPeriodicFlush();
  }

  private stopPeriodicFlush(): void {
    this.periodicAborted = true;
    this.periodicRunning = false;
  }

  /** 撤回清理：开关关闭时删除本地全部样本（停采集 + 删存量，ADR-028 §2.2）。 */
  clearLocalQueue(): void {
    this.deps.store.clearAll();
  }

  /** 稳定脱敏标识（sha256 前 8 位，禁止上传完整标识；持久化跨会话稳定）。 */
  async clientIdHint(): Promise<string> {
    const existing = this.deps.storage.getItem(KV_CLIENT_HINT);
    if (existing) return existing;
    const raw = `${this.deps.clientIdSeed ? this.deps.clientIdSeed() : 'unknown'}:${this.now()}`;
    const hint = (await sha256Hex(raw)).slice(0, 8);
    this.deps.storage.setItem(KV_CLIENT_HINT, hint);
    return hint;
  }
}

// ── 桌面运行时适配（webview 消费入口；node 冒烟不触达本区） ──

/** 桌面默认上传通道：/api 走 axios（offlineApiGate 域白名单/网关重写）；R2 走 fetch。 */
export const desktopSampleTransport: SampleTransport = {
  async uploadServer(zip, metaJson, token): Promise<boolean> {
    try {
      const { default: axios } = await import('axios');
      const form = new FormData();
      form.append('zip', new Blob([zip as unknown as BlobPart], { type: 'application/zip' }), 'batch.zip');
      form.append('meta', metaJson);
      const res = await axios.post('/floating/samples', form, {
        baseURL: '/api',
        timeout: 30000,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      return res.status === 200;
    } catch {
      return false;
    }
  },
  async uploadR2(zip, metaJson, cfg): Promise<boolean> {
    // ingestion URL 为远端配置下发的绝对地址：协议与主机白名单校验（拒私有/保留地址）
    if (!cfg.ingestionUrl || !isSafeIngestionUrl(cfg.ingestionUrl)) return false;
    try {
      const signature = await hmacSha256Hex(zip, cfg.hmacKey);
      const form = new FormData();
      form.append('zip', new Blob([zip as unknown as BlobPart], { type: 'application/zip' }), 'batch.zip');
      form.append('meta', metaJson);
      const res = await fetch(cfg.ingestionUrl, {
        method: 'POST',
        headers: signature ? { 'X-Signature': signature } : {},
        body: form,
      });
      return res.ok;
    } catch {
      return false;
    }
  },
};

/**
 * 桌面组装（接线期入口，W51 办结后由扫描页/会话状态机消费）：
 * - 远端配置：GET /api/config 经 axios 实例（offlineApiGate 全局补丁在实例创建时快照，
 *   惰性首调必已打补丁，先例 assistantEnemyConfigMatcher.ts:66-74）；配置失败双门禁判关。
 * - 本地开关：assistantCapture.ts 扩展区的样本贡献/推送标识键（默认关）。
 * - 提示串持久化：localStorage（KV_LAST_FLUSH_MS / KV_CLIENT_HINT）。
 * 已知运行时风险（如实记录）：R2 Worker 若未放开 CORS，tauri://localhost 源的 fetch
 * 会被 WebView2 拦截 → 该目的地静默失败保留队列；统一样本通道（axios /api）不受影响，
 * 与 Android 语义差需在 Worker 侧放开 CORS 或后批改经 Rust 代理（当前禁区不改 Rust）。
 */
export async function createDesktopSampleContributor(): Promise<SampleContributorCore> {
  const { default: axios } = await import('axios');
  const { getAccessToken } = await import('@web/stores/authStore');
  const { isSampleContributionEnabled, isSamplePushEnabled } = await import('./assistantCapture');

  const configCache: { at: number; cfg: SampleRemoteConfig | null } = { at: 0, cfg: null };
  const fetchConfig = async (): Promise<SampleRemoteConfig | null> => {
    // 60s 进程内缓存：/api/config 无鉴权且低频变化，避免每次 flush 往返
    if (configCache.at !== 0 && Date.now() - configCache.at < 60_000) return configCache.cfg;
    try {
      const res = await axios.get('/config', { baseURL: '/api', timeout: 10000 });
      const d = (res.data ?? {}) as Record<string, unknown>;
      configCache.at = Date.now();
      configCache.cfg = {
        contributorEnabled: d.sample_contributor_enabled === true,
        pushEnabled: d.sample_push_enabled === true,
        hmacKey: typeof d.sample_hmac_key === 'string' ? d.sample_hmac_key : '',
        ingestionUrl: typeof d.sample_ingestion_url === 'string' ? d.sample_ingestion_url : '',
        flushIntervalSec:
          typeof d.sample_flush_interval_sec === 'number' ? d.sample_flush_interval_sec : 21600,
      };
      return configCache.cfg;
    } catch {
      configCache.at = 0;
      configCache.cfg = null;
      return null;
    }
  };

  const kvStorage: MinimalKV = {
    getItem: (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    setItem: (k, v) => {
      try {
        localStorage.setItem(k, v);
      } catch {
        /* 隐私模式等忽略 */
      }
    },
  };

  return new SampleContributorCore({
    store: new MemorySampleQueueStore(),
    storage: kvStorage,
    getConfig: fetchConfig,
    getLocalSwitches: async () => ({
      contribution: isSampleContributionEnabled(),
      push: isSamplePushEnabled(),
    }),
    transport: desktopSampleTransport,
    getAccessToken: () => getAccessToken(),
    clientIdSeed: () =>
      `${navigator.userAgent}|${
        typeof window !== 'undefined' ? `${window.screen.width}x${window.screen.height}` : '0x0'
      }`,
  });
}
