// 冒烟桩：@web/data/seedDataSource（2026-10-11 解堵——并行 ADR-093 批给
// assistantAutoPoller 加了静态 `import { seedDataSource }`，真实模块的模块级
// `import.meta.env.BASE_URL` 在 node ESM 产物 = undefined 崩溃〔既有账，本桩只解冒烟
// 构建阻塞，与 petCatalog/skillCatalog 桩同模式〕）。冒烟不测数据装载，全部返回空。
export const seedDataSource = {
  async loadResonanceMagics() {
    return { resonance_magics: [] };
  },
  async loadTrainingReference() {
    return null;
  },
  async loadPackManifest() {
    return null;
  },
};
