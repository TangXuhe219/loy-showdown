// 冒烟桩：@tauri-apps/api/core（invoke 恒拒；esbuild alias 注入）
export async function invoke() { throw new Error("smoke stub: no tauri"); }
export default { invoke };
