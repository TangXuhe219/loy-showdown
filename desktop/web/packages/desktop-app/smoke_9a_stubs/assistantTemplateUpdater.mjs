// 冒烟桩：assistantTemplateUpdater（热更不触发）
export const templateUpdateCalls = [];
export async function checkAndApplyRemoteTemplates() {
  templateUpdateCalls.push(Date.now());
  return { applied: false };
}
export async function loadRegionConfigWithOverride(_dir, fileName) {
  throw new Error(`no config ${fileName}`);
}
