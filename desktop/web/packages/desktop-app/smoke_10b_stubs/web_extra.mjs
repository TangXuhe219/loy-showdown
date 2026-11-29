// 冒烟桩（smoke_10b 专属）：@web/data/teamStore + @web/core/speedLineCore
export function saveScanHandoff(_h) {}
export function buildSpeedLineData() {
  return { myPoints: [], enemyRanges: [] };
}
export function generateLeadSuggestion() {
  return '';
}

// assistantTeamImport 桩（L-13 队伍带入；smoke 不测本地阵容库）
export function loadTeams() {
  return [];
}

// F-84 批解堵（2026-10-16）：ADR-124 批（2026-10-15）给 assistantAutoPoller 新增的两个静态
// 导入在 node ESM 产物拉进 axios（`@web/data/battleMeta` 经 api/analytics → api/client；
// `@web/core/battleTurnRecorder` 经 battleUploader 同链）⇒ `Dynamic require of "util"` 崩
//（同 eventTracker/coins/pvpRecords 先例）。冒烟不测元数据/上传链（fire-and-forget），no-op 桩。
// 此漂移自 ADR-124 批起使 9a/10b 双双构建即断（两套件彼时后未再跑）——本批一并解堵。
export async function getBattleMeta() {
  return null;
}
export function enqueueLocalBattleUpload() {}

// ADR-137 P-B1（2026-10-14）训练样本记录器：assistantAutoPoller 静态导入
// `createTurnRecorder`；smoke 不测训练采样（真实实现依赖 wasm 特征编码），no-op 桩。
export function createTurnRecorder(_opts) {
  return {
    reset() {},
    setBaseline() {},
    record() {},
    toTurns() {
      return [];
    },
  };
}
