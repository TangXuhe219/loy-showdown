/**
 * 桌面 SelectionUiTracker 装配工厂（ADR-110 / CORR-RECOG-024）。
 *
 * 为什么抽出：同一套「按钮亮态判定 + ②a 素材采集」既有前台自动轮询实例
 * （`assistantAutoPoller`），也有后台无感采样实例（`assistantBackgroundSampler`）。
 * 依赖装配（Tauri invoke / 区域直采 / 日志）只保留这一处，禁两处复制（L2-011）。
 *
 * 纯逻辑仍在 `selectionUiDetector.ts`（零运行时依赖，Node 冒烟可直载）；本文件只做
 * 平台适配，不进 Node 测试链。
 */
import { invoke } from '@tauri-apps/api/core';
import { captureWindowRegions, diagLog } from './assistantCapture';
import { SelectionUiTracker } from './selectionUiDetector';

/**
 * 建一个桌面 SelectionUiTracker。
 *
 * @param logTag diagLog 分类（前台 `selection` / 后台 `bg-sample`），日志可分辨采集来源。
 */
export function createDesktopSelectionTracker(logTag = 'selection'): SelectionUiTracker {
  return new SelectionUiTracker({
    sampleButtons: async ({ processName, rects, ids, candidateCount }) =>
      invoke('sample_button_states', {
        processName,
        regions: rects,
        ids,
        candidateCount,
      }),
    captureRegions: async ({ processName, rects, ids, scene }) => {
      const r = await captureWindowRegions(processName, rects, { ids, scene });
      return { count: r.regions.length };
    },
    now: () => Date.now(),
    log: (msg) => diagLog(logTag, msg),
  });
}
