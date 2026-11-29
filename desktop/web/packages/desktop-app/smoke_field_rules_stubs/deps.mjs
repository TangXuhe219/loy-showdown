// 标定字段格式闸门冒烟专用桩（全部 no-op，只补 export 形状；smoke_field_rules 只测纯解析）。

export async function recognizeRegions() {
  return [];
}

export async function recognizeDigitRegions() {
  return new Map();
}

export function parseBannerText() {
  return null;
}

export function isBannerText() {
  return false;
}

export function normalizeTradToSimp(s) {
  return s;
}

export function visionChainTruthTrace() {
  return null;
}

export function getProtocolSnapshot() {
  return null;
}

export function getRecognitionWhitelist() {
  return null;
}

export function getBannerSkillCandidates() {
  return [];
}
