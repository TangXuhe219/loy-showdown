// 冒烟桩：@web 数据目录（图鉴/技能/对局历史）
export const savedRecords = [];
export async function loadPetCatalog() {
  return [];
}
export async function loadSkillCatalog() {
  return [];
}
export function saveBattleRecord(record) {
  savedRecords.push(record);
}
// 冒烟桩：头像 URL 解析（真实实现见 web-app/src/data/petCatalog.ts）；桩内无资源，返回 null 占位
export function petAvatarUrl() {
  return null;
}
export function petAvatarUrlByPetName() {
  return null;
}
/** 2026-10-19：与真实实现同口径的名字归一（零宽/不间断空白剔除）。 */
export function normalizeNameForLookup(name) {
  return String(name ?? '').replace(/[\u200B-\u200D\uFEFF\u00A0\s]/g, '');
}
