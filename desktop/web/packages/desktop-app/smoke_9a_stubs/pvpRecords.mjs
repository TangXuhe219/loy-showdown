// PVP 记录上报器桩（smoke 不测上报链）：ADR-091 P2 的 @web/api/pvpRecords 经 api/client
// 拉 axios ⇒ dynamic require('util') 在 ESM 产物不可用（同 eventTracker/coinsApi 先例）。
export function createPvpRecordUploader() {
  return {
    handleSettle: async () => ({ status: 'stub' }),
  };
}

// ADR-177 P0：assistantAutoPoller 的持久化队列注入点（smoke 不发网络，直接幂等命中）。
export async function uploadPvpBattleRecord() {
  return false;
}
