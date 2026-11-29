/**
 * ADR-345 面板真值回放 · seedDataSource 桩（node 环境）。
 *
 * 真实现（web-app/src/data/seedDataSource.ts）顶层读 `import.meta.env.BASE_URL`（vite
 * 专属）——node --test 里为 undefined 直接 TypeError。本桩**逐方法镜像**真实现的装载面
 * （方法清单以真实文件的导出为准，见各方法注释对应文件名；2026-11-14 曾漏
 * loadSkillEffects ⇒ ensure 的 try 块整体抛 ⇒ catalogsReady 恒 false ⇒ 回放行链整段
 * 跳过、行 0 条——桩缺一个方法=整条链静默死，教训：镜像必须全量）。
 * 数据仍走**同一 fetch 通道**（runner/探针的 fetch 桩从 web-app/public/data 白名单供给）；
 * optional 语义与真实现一致（404 ⇒ null，不造数据）。未知方法不代答（调用即 TypeError，可见）。
 */
const DATA_PREFIX = '/data/';

async function loadJson(file) {
  const res = await fetch(`${DATA_PREFIX}${file}`);
  if (!res.ok) throw new Error(`panel-replay seed 桩：${file} HTTP ${res.status}`);
  return res.json();
}

async function loadJsonOptional(file) {
  const res = await fetch(`${DATA_PREFIX}${file}`);
  if (!res.ok) return null;
  return res.json();
}

export const seedDataSource = {
  // pets.json
  loadPets: () => loadJson('pets.json'),
  // skills.json
  loadSkills: () => loadJson('skills.json'),
  // type_chart.json
  loadTypeChart: () => loadJson('type_chart.json'),
  // types.json
  loadTypes: () => loadJson('types.json'),
  // resonance_magics.json
  loadResonanceMagics: () => loadJson('resonance_magics.json'),
  // term_glossaries.json
  loadTermGlossaries: () => loadJson('term_glossaries.json'),
  // skill_id_alias.json（热更覆盖层；缺席 = null，与真实现 optional 语义一致）
  loadSkillIdAlias: () => loadJsonOptional('skill_id_alias.json'),
  // skills_game_conf.json（2026-11-14：游戏 SKILL_CONF 战斗表；缺席 ⇒ 仅图鉴表）
  loadGameSkillConf: () => loadJsonOptional('skills_game_conf.json'),
  // skill_effects.json（optional：旧部署缺失时 effects 空数组，详情区块自动隐藏）
  loadSkillEffects: () => loadJsonOptional('skill_effects.json'),
  // trait_effects.json
  loadTraitEffects: () => loadJsonOptional('trait_effects.json'),
  // training_reference.json
  loadTrainingReference: () => loadJsonOptional('training_reference.json'),
  // manifest.json
  loadManifest: () => loadJsonOptional('manifest.json'),
  preloadAll: async () => {
    await Promise.allSettled([
      seedDataSource.loadPets(),
      seedDataSource.loadSkills(),
      seedDataSource.loadTypeChart(),
      seedDataSource.loadTypes(),
      seedDataSource.loadResonanceMagics(),
      seedDataSource.loadTermGlossaries(),
      seedDataSource.loadSkillEffects(),
      seedDataSource.loadTraitEffects(),
      seedDataSource.loadTrainingReference(),
    ]);
  },
  /** 真实现另导出 loadAll（聚合装载）；桩同语义。 */
  loadAll: async () => {
    await seedDataSource.preloadAll();
    return seedDataSource.loadManifest();
  },
};
