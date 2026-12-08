/**
 * 浮窗军师区「LLM 讲解块」的显示态与自动触发闸（纯函数，零运行时依赖）。
 *
 * 为什么单独成模块：`desktop-app` 没有组件级测试环境（测试是纯函数 + `node:test`），
 * 「该显示哪一态」「该不该自动发」这两处判断只有抽出来才能被单测锁住。
 *
 * 当前实际实现效果：
 * - `advisorExplainView`：纯本地档（`'local'`）最先判，**不看有没有配置模型档案**——显示纯本地提示；
 *   其余两档才按档案二态（ADR-436 D4）：已配置 ⇒ 讲解区块，未配置 ⇒「请先配置模型 API」引导。
 *   依据：没选过档位的用户默认是纯本地（ADR-071 D1）。原先「未配置档案」排在「纯本地档」之前，
 *   纯本地的新用户会被引导去配云端模型，配完档位没变、仍然没有讲解。
 * - `autoExplainDecision`：纯本地档一律不发（`mode_local`）；有可用的 run 才 `run`，否则 `not_ready`。
 *   依据：切到纯本地后，讲解档那次渲染留下的 `run` 闭包还挂在 runRef 上（纯本地档的渲染早返回、
 *   刷新不到它）；不按当前档位守一道，就会在「无任何上传」的提示下照常向云端发讲解请求。
 *
 * 与 `advisorLlmAudit.ts::classifyLlmDecision` 同序：档位判定先于档案判定。
 *
 * 符合 L1-003（纯逻辑、无 UI/IO 依赖）、L2-004（可脱离平台单测）
 */

import type { AdvisorMode } from '@web/core/advisorMode';

/** 浮窗 LLM 讲解块的三态。 */
export type AdvisorExplainView = 'local' | 'unconfigured' | 'configured';

/**
 * 该显示哪一态。`hasProfile` = 当前是否有生效的模型档案。
 * 纯本地档最先判；`'explain'` / `'deep'` 按档案二态。
 */
export function advisorExplainView(mode: AdvisorMode, hasProfile: boolean): AdvisorExplainView {
  if (mode === 'local') return 'local';
  return hasProfile ? 'configured' : 'unconfigured';
}

/** 自动讲解触发闸的结论：`mode_local` = 纯本地档不发；`not_ready` = 还没有可用的 run；`run` = 放行。 */
export type AutoExplainDecision = 'mode_local' | 'not_ready' | 'run';

/**
 * 自动讲解该不该发。`hasRun` = runRef 上是否有 run（**可能是切档前留下的旧闭包**）。
 * 纯本地档最先判——所以旧闭包在纯本地档下不会被放行。
 */
export function autoExplainDecision(mode: AdvisorMode, hasRun: boolean): AutoExplainDecision {
  if (mode === 'local') return 'mode_local';
  return hasRun ? 'run' : 'not_ready';
}
