// smoke_10b 桩：首发分析装配层（真实实现拉 wasm/analytics/图鉴数据链，冒烟不测）。
// 只保留 assistantLineupFlow 调用的入口；返回可渲染的空分区，避免把新数据源拖进 node 产物。
export async function buildStarterLineupAnalysis() {
  return {
    sections: [{ title: '冒烟桩', lines: ['首发分析桩'] }],
    text: '【冒烟桩】首发分析桩',
    recommendedSlot: null,
    dataNotes: ['smoke stub'],
  };
}
