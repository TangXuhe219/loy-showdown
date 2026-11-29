/**
 * 扫图平台桥 · Tauri 实现（2026-11-20 Windows 扫图识别批）。
 *
 * 注册到 web-app 的 `scanImageBridge`（接口真源在彼，此处仅实现）：
 * - `saveScanImage`：图片字节 → 临时文件（`save_scan_image` 命令），供 `ocr_region`
 *   按路径连续调用（Rust 侧帧缓存同路径多 ROI 只解码一次）；
 * - `ocrRegion`：`ocr_region` 命令薄封装（PP-OCRv5 rec-only 单行识别，async +
 *   spawn_blocking 在 Rust 侧，多次调用自动排队）。
 *
 * ✅ 符合 L1-012（平台能力经适配层；web-app 零 tauri 依赖）/ L2-016（invoke 收敛
 *    到 service/适配层，禁止散落直调）。
 */
import { invoke } from '@tauri-apps/api/core';
import { setScanImageBridge, type ScanOcrRegionResult } from '@web/data/scanImageBridge';

/** 注册扫图桥（幂等；入口调用一次）。 */
export function installScanImageBridge(): void {
  setScanImageBridge({
    async saveScanImage(bytes: Uint8Array, ext: string): Promise<string> {
      // Tauri v2 invoke 对 Uint8Array/Array 自动走 number[] 序列化（Vec<u8>）
      return invoke<string>('save_scan_image', { bytes: Array.from(bytes), ext });
    },
    async ocrRegion(path: string, x: number, y: number, width: number, height: number): Promise<ScanOcrRegionResult> {
      // ocr_region 返回 JSON 字符串（与 windows_ocr.py 契约兼容）；此处解析为对象
      const raw = await invoke<string>('ocr_region', { path, x, y, width, height });
      try {
        const parsed = JSON.parse(raw) as ScanOcrRegionResult;
        return { blocks: parsed.blocks ?? [], count: parsed.count ?? 0 };
      } catch {
        return { blocks: [], count: 0 };
      }
    },
    async detOcr(path: string): Promise<ScanOcrRegionResult> {
      const raw = await invoke<string>('ocr_full_image', { path });
      const parsed = JSON.parse(raw) as ScanOcrRegionResult;
      return { blocks: parsed.blocks ?? [], count: parsed.count ?? 0 };
    },
  });
}
