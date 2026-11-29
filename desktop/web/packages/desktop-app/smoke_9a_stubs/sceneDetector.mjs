// 冒烟桩：sceneDetector（脚本化场景队列）
export const sceneQueue = [];
export function feedScene(scene, texts = {}) {
  sceneQueue.push({ scene, texts });
}
export async function detectScene(_opts) {
  const next = sceneQueue.length > 0 ? sceneQueue.shift() : { scene: 'lineup_selection', texts: {} };
  return { scene: next.scene, confidence: 0.9, texts: next.texts ?? {} };
}
