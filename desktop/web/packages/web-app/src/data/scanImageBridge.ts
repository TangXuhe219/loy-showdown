/**
 * 扫图平台桥（2026-11-20 Windows 扫图识别批 · L1-012 平台差异经适配层）。
 *
 * 背景：阵容卡扫图识别需要两类**桌面原生能力**——①图片字节落临时文件拿本地路径
 * （`ocr_region` 按路径读图且帧缓存以路径为键）；②PP-OCRv5 单行 OCR（rec-only，
 * `native_ocr` 模块）。两者都只在 Tauri 宿主存在；web-app 无 `@tauri-apps/api`
 * 依赖且不应引入（浏览器态无 invoke）。
 *
 * 模式：web-app 持接口 + 缺省 null（null ⇒ 扫图入口按「当前环境不支持」隐藏），
 * desktop-app 在入口 `setScanImageBridge(...)` 注入实现（消费 `@tauri-apps/api`）。
 * 单向依赖：desktop-app → web-app（既有 `@web/*` 别名方向，不反转）。
 */

/** OCR 文字块（与 `native_ocr` 输出契约 / Rust `OcrTextBox` 同形）。 */
export interface ScanOcrBlock {
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
  confidence?: number;
}

/** `ocr_region` 命令返回形状（与 windows_ocr.py 契约兼容）。 */
export interface ScanOcrRegionResult {
  blocks: ScanOcrBlock[];
  count: number;
}

/** 扫图所需的原生能力集（实现方：desktop-app；浏览器态不注册）。 */
export interface ScanImageBridge {
  /** 图片字节 → 临时文件，返回本地路径（供 `ocrRegion` 连续调用，帧缓存按路径命中）。 */
  saveScanImage(bytes: Uint8Array, ext: string): Promise<string>;
  /** 对图片指定像素矩形做单行 OCR（rec-only；几何=夹取后的实际识别区域）。 */
  ocrRegion(path: string, x: number, y: number, width: number, height: number): Promise<ScanOcrRegionResult>;
  /**
   * 全图 OCR（B 路线）：det 文本检测 + 逐框 rec，输出与 `ocrRegion` 同契约。
   * A 路线（布局模板）落空时的通用回退；det 模型缺失时 reject（调用方按 A 结果兜底）。
   */
  detOcr(path: string): Promise<ScanOcrRegionResult>;
}

let bridge: ScanImageBridge | null = null;

/** desktop-app 入口注册实现；重复注册后写覆盖前写（开发热替换友好）。 */
export function setScanImageBridge(b: ScanImageBridge): void {
  bridge = b;
}

/** 取桥；null = 当前环境不支持扫图（调用方据此隐藏入口，不报错）。 */
export function getScanImageBridge(): ScanImageBridge | null {
  return bridge;
}
