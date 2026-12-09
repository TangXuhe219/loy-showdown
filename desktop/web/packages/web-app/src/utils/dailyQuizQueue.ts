/**
 * 每日窗口队列阶段纯函数（ADR-462 D3 恢复；原 utils/skillFeedbackQueue.ts 于
 * ADR-413 撤出每日通道时删除，本文件按新口径重建——历史 3 题口径改为
 * 1 特性 + 2 技能，且**任一类有题即弹**（撤销「无特性题 → 整窗不出现」））。
 *
 * 队列：trait（如有）→ skill[0] → reveal → skill[1] → reveal → done；
 * 中断已答部分保留、重进续答（服务端 assignment 落库天然支持）。
 * 纯函数无 IO，可 node --test 直测（L2-004）。
 */
import type { SkillFeedbackSubmitResult } from '../api/skillFeedback';

/** 队列阶段（trait → skill[0..N] → reveal 逐题 → done）。 */
export type QuizPhase =
  | { kind: 'trait' }
  | { kind: 'skill'; index: number }
  | { kind: 'reveal'; index: number; result: SkillFeedbackSubmitResult }
  | { kind: 'done' };

/**
 * 初始阶段（ADR-462 D3：任一类有题即弹）。
 * traitPending ∧ 无技能题 → trait；有技能题 → trait（traitPending 时）或 skill[0]；
 * 两类都无题 → null（整窗不出现）。
 */
export function initialQuizPhase(traitPending: boolean, skillCount: number): QuizPhase | null {
  if (traitPending) return { kind: 'trait' };
  if (skillCount > 0) return { kind: 'skill', index: 0 };
  return null;
}

/** 特性提交后：有待答技能 → skill[0]；无 → done（收尾不打扰）。 */
export function phaseAfterTrait(skillCount: number): QuizPhase {
  return skillCount > 0 ? { kind: 'skill', index: 0 } : { kind: 'done' };
}

/** 技能提交成功 → 揭晓面（同一 index）。 */
export function phaseAfterSkillSubmit(index: number, result: SkillFeedbackSubmitResult): QuizPhase {
  return { kind: 'reveal', index, result };
}

/** 揭晓后：还有下一题 → skill[index+1]；否则 → done。 */
export function phaseAfterReveal(index: number, total: number): QuizPhase {
  return index + 1 < total ? { kind: 'skill', index: index + 1 } : { kind: 'done' };
}
