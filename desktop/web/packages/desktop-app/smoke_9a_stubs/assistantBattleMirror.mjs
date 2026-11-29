// 冒烟桩：assistantBattleMirror（wasm 会话导出全空实现；引擎推进回落展示层计数）
export function setImportedSkillsByPet() {}
/** 2026-10-28 桩漂移补齐：teamImport 带入个体文本回写（冒烟无镜像状态，空实现）。 */
export function setImportedIvTextByPet() {}
export async function initBattleWasm() {
  return false;
}
export function isBattleWasmReady() {
  return false;
}
export function battleStart() {
  throw new Error('no wasm in smoke');
}
export function battleStepBoth() {
  throw new Error('no wasm in smoke');
}
export function battleStep() {
  throw new Error('no wasm in smoke');
}
export function setTurnEcho() {}
/** 批 10 阵亡链路桩：echo 追加 + 存活面板覆盖标记（冒烟无镜像推送，空实现）。 */
export function appendTurnEchoAction() {}
export function markPetFainted() {}
export function markPetsFainted() {}
export function getVisualFainted() {
  return { my: [], enemy: [] };
}

export function battleEnd() {
  return true;
}
export function battleResolveSwitch() {
  throw new Error('no wasm in smoke');
}
export function battleResolveSkillReselect() {
  throw new Error('no wasm in smoke');
}
export function battleResolveEvolution() {
  throw new Error('no wasm in smoke');
}
export function handleOverlayUserAction() {}
/** 2026-10-22：镜像实时态开关桩（smoke 无镜像推送，空实现）。 */
export function setMirrorBattleLive() {}
/** 冒烟无 wasm：归一化退化为原样返回（与真实现「WASM 未就绪」分支同语义）。 */
export function normalizeTradToSimp(text) {
  return text;
}
/** M2 2-3 降级停发通知（冒烟环境无镜像推送，空实现） */
export function setAdviceDegraded() {}
/** F-55 起 lineupFlow 导入的 I18nText 渲染（真实现走 i18n.t；冒烟无 i18n ⇒ 回退 key 原样）。 */
export function renderI18nText(text) {
  if (text == null) return '';
  if (typeof text === 'string') return text;
  return String(text.key ?? '');
}
export function pushProtocolOnlyBattleState() {}
export function setProtocolCardEnabled() {}
export function pushMirrorNow() {}
/** 2026-10-18：引擎快照刷新后镜像同步桩（冒烟无镜像推送，空实现）。 */
export function adoptEngineSnapshot() {}
/** 批1 呈现层闭环：伤害预览桩（冒烟无 wasm，恒空数组 = 无预览降级态）。 */
export function battlePreviewSkillDamages() {
  return [];
}
/** 批2 v2 视觉技能回写桩（冒烟无 wasm：恒 null = 回写不可用，调用方跳过）。 */
export function replaceRuntimeSkill() {
  return null;
}

/** 存量桩漂移补齐（ADR-083 批核查发现）：autoPoller 新局重置导入，冒烟无状态可重置。 */
export function resetBattleMirrorForNewGame() {}

/** 解堵补齐（2026-10-12）：ADR-102/103 并行批给 autoPoller 加协议伤害观测导入，冒烟无引擎状态可观察。 */
export function applyProtocolDamageObservations() {}

/** 存量桩漂移补齐（2026-10-14 ADR-112 批核查发现）：autoPoller 终局提交导入，冒烟无终局态可记。 */
export function noteBattleSettled() {}

/** 桩跟新（2026-10-14 ADR-112 批）：roster hpMax totals 观测消费，冒烟无信念链可推。 */
export function applyProtocolTotalsObservations() {}
