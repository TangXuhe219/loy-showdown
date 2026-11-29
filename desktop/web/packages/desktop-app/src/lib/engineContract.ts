/**
 * ADR-264 D3：引擎契约指纹比对（启动时一次）。
 *
 * ## 解决什么问题
 * `.so` / `.wasm` 与前端消费面的**结构契约**此前运行时不可判定：契约改了但产物没重建
 * （或反之），表现是「字段莫名缺失 / 调用静默失败」，只能靠人回忆构建顺序。历史事故类型：
 * wasm 构建失败、桌面静默跑陈旧产物（2026-10-31 复盘）。
 *
 * 数据面已有逐文件 sha256（ADR-256 数据包）、数值面有 `engine_rule_hash`（ADR-184 训练线），
 * 本模块补**结构面**：`contract_hash()` 由 Rust 生成（FFI/WASM 导出面合并哈希，
 * 生成器 `tools/gen_contract_hash.py`）。
 *
 * ## 语义
 * - 首次运行（无本地记录）⇒ 只记录，不报警（没有「上次」可比）；
 * - 有记录且相同 ⇒ 静默；
 * - 有记录且不同 ⇒ 记录 + 一次性提示「引擎契约已变更，建议重启」（**不阻断**：
 *   契约变更本身可能是正常的版本升级，重启只是让它彻底生效）；
 * - 读不到指纹（WASM 未就绪 / 旧产物无该导出）⇒ 静默跳过，**不伪造结论**（L1-019）。
 *
 * 存储：localStorage（与数据包 applied 键同区，每 profile 独立）。
 */

import { diagLog } from './assistantCapture';
import { safeGetItem, safeSetItem } from '@web/utils/safeStorage';
import { initBattleWasm, wasmContractHash } from '@web/wasm/battleCore';
import { showBriefNote } from './assistantOverlayBridge';

/** 上次「已确认运行」的契约指纹（localStorage 键）。 */
const STORAGE_KEY = 'loy:engine_contract_hash';

/** 最近一次比对结果（诊断 dump / 单测可读）。 */
let lastCheck: {
  current: string | null;
  previous: string | null;
  mismatch: boolean;
  checkedAt: number;
} = { current: null, previous: null, mismatch: false, checkedAt: 0 };

/**
 * 启动时校验一次（幂等；`startAssistantBackgroundServices` 调用）。
 *
 * 失败/未就绪一律静默——本模块只报**确证**的错配，不做推断。
 */
export async function verifyEngineContract(): Promise<void> {
  let current = wasmContractHash();
  if (!current) {
    // WASM 可能尚未初始化（懒加载）：主动初始化一次再读。加载失败 ⇒ 静默放弃。
    try {
      const ok = await initBattleWasm();
      if (ok) current = wasmContractHash();
    } catch {
      /* 加载失败：无指纹可判，保持静默 */
    }
  }
  if (!current) {
    diagLog('contract', '引擎契约指纹不可读（WASM 未就绪或旧产物无该导出）——跳过比对');
    return;
  }

  const previous = safeGetItem(STORAGE_KEY);
  const mismatch = !!previous && previous !== current;
  lastCheck = { current, previous, mismatch, checkedAt: Date.now() };

  if (!previous) {
    diagLog('contract', `引擎契约指纹首次记录 ${current}`);
    safeSetItem(STORAGE_KEY, current);
    return;
  }
  if (!mismatch) {
    diagLog('contract', `引擎契约指纹一致 ${current}`);
    return;
  }

  diagLog(
    'contract',
    `引擎契约已变更：上次 ${previous} → 本次 ${current}（建议重启使产物与消费面完全同步）`,
  );
  safeSetItem(STORAGE_KEY, current);
  void showBriefNote('⚠ 引擎契约已变更（引擎/前端版本不同步）——建议重启悬浮助手').catch(() => {});
}

/** 只读：最近一次比对结果（诊断 dump 用；未校验过 ⇒ checkedAt=0）。 */
export function engineContractCheck(): {
  current: string | null;
  previous: string | null;
  mismatch: boolean;
  checkedAt: number;
} {
  return { ...lastCheck };
}
