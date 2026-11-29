/**
 * 面板缺口（本地运行期）——**零依赖叶模块**（ADR-358）。
 *
 * 为什么抽出来：`protocolTruthFeed` 是巨型模块，而审计/视觉/轮询等多个模块都要往
 * 「数据缺口」里写。让它们都 import 巨型模块会形成环（审计 ← 真值 ← 审计）。
 * 本模块只维护一个 Map + 变更回调，谁都能写、谁都能读，真值模块负责把 Rust 快照缺口
 * 与本 Map 合并上屏。
 *
 * 语义：key 幂等（同 key 覆盖）；text=null/'' 删除。
 */
import { diagLog } from './assistantCapture';

const localPanelGaps = new Map<string, string>();
let onChange: (() => void) | null = null;

/** 注册变更回调（真值模块用来触发面板重推；可重复注册，后者覆盖）。 */
export function setPanelGapChangeListener(fn: (() => void) | null): void {
  onChange = fn;
}

/** 设置/清除一条本地面板缺口（text=null 清除）。 */
export function setLocalPanelGap(key: string, text: string | null): void {
  if (text == null || text === '') {
    if (localPanelGaps.delete(key)) {
      try {
        onChange?.();
      } catch {
        /* 回调异常不影响数据面 */
      }
    }
    return;
  }
  if (localPanelGaps.get(key) === text) return;
  localPanelGaps.set(key, text);
  diagLog('proto-truth', `[面板缺口] ${text}`);
  try {
    onChange?.();
  } catch {
    /* 回调异常不影响数据面 */
  }
}

/** 只读快照（真值模块合并 Rust 快照缺口后上屏）。 */
export function getLocalPanelGaps(): string[] {
  return [...localPanelGaps.values()];
}
