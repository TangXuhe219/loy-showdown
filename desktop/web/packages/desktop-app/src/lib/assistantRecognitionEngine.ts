/**
 * 桌面识别引擎（battle-ai 掩码管线）· Tauri 边界封装
 *
 * ## 定位（V42o 整体切换，2026-09-23）
 *
 * 桌面端头像匹配**只保留一条实现**：Rust `battle-ai` 的掩码 NCC 管线
 * （与 Android 生产 `recognize_lineup_v2` 同一函数），经 Tauri command
 * `recognize_lineup_v2` 消费。原先 TS 侧的 pHash + 颜色直方图匹配退居
 * **宿主不可用时的降级路径**（浏览器冒烟 / 非 Tauri 上下文），并登记为临时债。
 *
 * 为什么切换：训练闭环（`docs/识别域_小头像训练闭环设计_20260923.md`）产出的附加样本索引
 * `head-templates_template_extra_v*` 只有掩码管线会消费——桌面若继续跑 TS 匹配，
 * 训练成果永远不生效（L1-003 / L1-016：业务规则只有一个实现，且训练→识别必须闭环）。
 *
 * ## 契约
 *
 * 入参：ROI 元数据数组（id / 尺寸 / 屏幕坐标 / OCR 文本 / 像素偏移）+ 拼接后的 RGBA8888
 * base64 + 双侧白名单（`[[petName, formName], …]`，空串 = 全量）。出参 = Rust
 * `lineup_result_to_json` 契约（`my_team` / `enemy_team` / `scene_type` / `tier` /
 * `confidence` / `region_texts`；每只精灵含 `matched_pool`）。
 *
 * 引擎资产（掩码基础索引 / 同源模板 / 训练产物附加索引）由**宿主**从磁盘按
 * 「热更 override → 随包」优先级加载（见 `desktop/src-tauri/src/assistant_recognition.rs`），
 * 前端只负责搬运像素与映射结果，不做匹配（L1-003）。
 *
 * ✅ 符合 L1-003（匹配下沉 Rust）/ L1-012（边界隔离）/ L1-013（Windows 经 Tauri command）
 * ✅ 符合 L1-015（像素一次性拼接 + 单次 IPC）/ L1-019（引擎未就绪显式降级并留痕）
 */
import { invoke } from '@tauri-apps/api/core';
import { diagLog, isTauri } from './assistantCapture';

/** Rust `RecognizedPet` 的 JSON 形态（`lineup_result_to_json` 契约）。 */
export interface RustRecognizedPet {
  form_id: number;
  pet_name: string;
  form_name: string;
  display_name: string | null;
  /** 随机槽信号（问号角标命中；v2 路径透传）。 */
  random: boolean;
  skills: string[];
  hp_percent: number | null;
  confidence: number;
  /** 命中来源池：masked / same_source（可信命中）· head_big（兜底猜测）· none（无候选）。 */
  matched_pool: 'masked' | 'same_source' | 'head_big' | 'none';
}

/** Rust `LineupResult` 的 JSON 形态。 */
export interface RustLineupResult {
  my_team: RustRecognizedPet[];
  enemy_team: RustRecognizedPet[];
  scene_type: string;
  tier: 'master_below' | 'master_above' | 'unknown';
  confidence: number;
  region_texts: Record<string, string>;
}

/** 引擎状态（宿主 `recognition_engine_status` 返回；`ready=false` ⇒ 前端降级 TS 路径）。 */
export interface RecognitionEngineStatus {
  ready: boolean;
  maskedCount: number;
  sameSourceCount: number;
  headBigCount: number;
  useMasked: boolean;
  extraVersion: string | null;
  extraMerged: number;
  extraSkipped: number;
  sources: string[];
  errors: string[];
}

/** ROI 输入（前端搬运：像素在 [offset, offset+length) 内）。 */
export interface EngineRoiInput {
  id: string;
  width: number;
  height: number;
  screenX: number;
  screenY: number;
  ocrText?: string | null;
  confidence?: number | null;
  /** RGBA8888 像素；文本区域可省略（length=0）。 */
  rgba?: Uint8Array;
}

/** 引擎调用参数。 */
export interface EngineRecognizeOptions {
  ocrText?: string;
  rois: EngineRoiInput[];
  /** 我方白名单 `[[petName, formName], …]`；缺省 / 空 = 全量匹配（只读数组，与协议侧同源）。 */
  myPairs?: ReadonlyArray<readonly [string, string]> | null;
  enemyPairs?: ReadonlyArray<readonly [string, string]> | null;
  inBattle?: boolean;
}

/** bytes → base64（分块避免超长参数栈溢出）。 */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

// ── 引擎状态缓存（一次探测；热更落盘后 resetRecognitionEngine 失效重探） ──
let statusCache: RecognitionEngineStatus | null | undefined;
let pendingProbe: Promise<RecognitionEngineStatus | null> | null = null;
/** 「未就绪」只留痕一次，避免逐帧刷屏（降级路径本身仍逐次生效）。 */
let degradeLogged = false;

/** 清空引擎状态缓存（模板热更落盘后调用；下次识别重探并重载宿主引擎）。 */
export function resetRecognitionEngine(): void {
  statusCache = undefined;
  pendingProbe = null;
  degradeLogged = false;
}

/**
 * 探测（并触发宿主懒加载）识别引擎；不可用返回 null。
 *
 * 非 Tauri 上下文（浏览器冒烟 / 标定页独立运行）直接返回 null ⇒ 调用方走 TS 降级路径。
 */
export async function ensureRecognitionEngine(): Promise<RecognitionEngineStatus | null> {
  if (!isTauri()) return null;
  if (statusCache !== undefined) return statusCache;
  if (pendingProbe) return pendingProbe;
  pendingProbe = (async () => {
    try {
      const raw = await invoke<string>('recognition_engine_status');
      const status = JSON.parse(raw) as RecognitionEngineStatus;
      statusCache = status.ready ? status : null;
      if (status.ready) {
        diagLog(
          'recognition',
          `识别引擎就绪（Rust 掩码管线）：掩码=${status.maskedCount} 同源=${status.sameSourceCount} 附加=${status.extraVersion ?? '无'}(+${status.extraMerged}/跳过${status.extraSkipped}) use_masked=${status.useMasked} 来源=${status.sources.join(' | ')}`,
        );
      } else {
        diagLog(
          'recognition',
          `识别引擎未就绪 ⇒ 退回 TS 匹配路径（缺项=${status.errors.join('; ') || '无'}）`,
        );
      }
      return statusCache ?? null;
    } catch (e) {
      statusCache = null;
      diagLog('recognition', `识别引擎探测失败 ⇒ 退回 TS 匹配路径：${String(e)}`);
      return null;
    } finally {
      pendingProbe = null;
    }
  })();
  return pendingProbe;
}

/** 引擎是否可用（供调用方在识别前分流；不触发阻塞探测）。 */
export function recognitionEngineState(): RecognitionEngineStatus | null | undefined {
  return statusCache;
}

/** 降级留痕（每进程一次）：调用方在走 TS 路径时调用。 */
export function noteEngineDegrade(reason: string): void {
  if (degradeLogged) return;
  degradeLogged = true;
  diagLog('recognition', `头像匹配走 TS 降级路径（${reason}）——训练闭环附加索引在本路径不参与`);
}

/**
 * 调用宿主识别引擎（整队一次调用；失败抛错由调用方降级）。
 *
 * 像素一次性拼接（`offset` 连续），避免逐区域大数组 JSON 序列化（L1-015）。
 */
export async function recognizeLineupWithEngine(
  opts: EngineRecognizeOptions,
): Promise<RustLineupResult> {
  const metas: Array<Record<string, unknown>> = [];
  let total = 0;
  for (const r of opts.rois) {
    const px = r.rgba && r.rgba.length > 0 ? r.rgba : null;
    metas.push({
      id: r.id,
      width: r.width,
      height: r.height,
      screenX: r.screenX,
      screenY: r.screenY,
      ocrText: r.ocrText ?? null,
      confidence: r.confidence ?? null,
      offset: total,
      length: px ? px.length : 0,
    });
    if (px) total += px.length;
  }
  const pixels = new Uint8Array(total);
  let cursor = 0;
  for (const r of opts.rois) {
    if (!r.rgba || r.rgba.length === 0) continue;
    pixels.set(r.rgba, cursor);
    cursor += r.rgba.length;
  }

  const raw = await invoke<string>('recognize_lineup_v2', {
    ocrText: opts.ocrText ?? '',
    roiMetaJson: JSON.stringify(metas),
    pixelsB64: total > 0 ? bytesToBase64(pixels) : '',
    myJson: opts.myPairs && opts.myPairs.length > 0 ? JSON.stringify(opts.myPairs) : '',
    enemyJson: opts.enemyPairs && opts.enemyPairs.length > 0 ? JSON.stringify(opts.enemyPairs) : '',
    inBattle: opts.inBattle === true,
  });
  const parsed = JSON.parse(raw) as RustLineupResult & { error?: string };
  if (parsed.error) throw new Error(`识别引擎返回错误: ${parsed.error}`);
  return parsed;
}
