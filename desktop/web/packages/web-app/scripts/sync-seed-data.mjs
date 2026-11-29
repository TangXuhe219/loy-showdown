/**
 * 种子数据同步脚本（Web 端）
 *
 * 将项目根 assets/seed_data/ 中的种子 JSON 复制到 web-app/public/data/。
 * 由 package.json 的 dev / build 脚本在启动前调用（见 scripts 配置）。
 *
 * 实际效果：
 * - dev 模式：vite dev server 直接 serve public/data/，图鉴等页面可读 /data/*.json
 * - build 模式：public/data/ 随 vite 构建原样进入 dist/data/，随包发布
 *
 * 与 seedDataSource.ts 的文件清单保持一致（禁止散落新增路径）；
 * 只复制存在的文件（幂等），缺文件时告警不中断。
 *
 * ✅ 符合 L1-001（数据层独立）、L1-008（资源路径集中管理，无硬编码散落）
 */
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findProjectRoot } from './utils.mjs';

// 种子数据源（与原生客户端同源，见 assets/seed_data/）
const SEED_DIR = resolve(findProjectRoot(), 'assets', 'seed_data');
// Web 端静态目录（vite 会把 public/ 原样复制到 dist/）
const DATA_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)), 'public', 'data');

/**
 * seedDataSource.ts 实际读取的文件清单（保持一致）：
 * - pets.json / skills.json / type_chart.json / types.json
 * - resonance_magics.json / term_glossaries.json
 * - skill_effects.json / trait_effects.json（2026-08-25 新增：结构化效果条目，
 *   由 export_db_to_packet_v37.py 导出、sync_seed_data.py 同步到 assets/seed_data/）
 * - training_reference.json（2026-10-10 新增：wiki 培养参考使用率，
 *   由 tools/fetch_bwiki_training_reference.py 采集，ADR-093）
 * - pet_dimension_scores.json / skill_scores.json（2026-10-13 新增：六维评级
 *   公式产物，由 cargo run -p data-pipeline --bin pet_rating_gen 生成，ADR-111）
 * - evaluation_engine_ranking.json（2026-10-14 新增：综合评价引擎化重建产物，
 *   同 pet_rating_gen 生成；替换退役 Dart 快照 evaluation_results.json，带 fingerprint）
 * - manifest.json：种子数据版本清单（供未来增量更新/数据版本判断）
 */
const SEED_FILES = [
  'pets.json',
  'skills.json',
  'skill_effects.json',
  'trait_effects.json',
  'type_chart.json',
  'types.json',
  'resonance_magics.json',
  'term_glossaries.json',
  'training_reference.json',
  'pet_dimension_scores.json',
  'skill_scores.json',
  // ADR-131：属性组合宇宙预算表（171 组合 × 防守面分数，同 pet_rating_gen 生成）。
  'type_combo_scores.json',
  // ADR-144：悬浮助手「可能防御技能」候选表（生成器产出，随种子同步）。
  'overlay_defense_candidates.json',
  'evaluation_engine_ranking.json',
  'manifest.json',
  // 2026-11-10：技能/特性 id→名权威表（生成器 tools/build_skill_names_from_game.py），
  // 入库 assets/seed_data 后随种子分发；与桌面端同一份（ADR-212）。
  'skill_id_alias.json',
  // ADR-349：游戏自身技能战斗表（tools/build_skills_game_conf.py 生成，1988 行）——
  // 补图鉴缺行/名称口径不一致导致的技能面丢技与无威力（可选文件，缺则回落图鉴表）。
  'skills_game_conf.json',
  // 2026-11-20 Windows 扫图批：阵容卡识别器装配材料（wasm lineup_recognizer_ensure，
  // 与 Android LineupRecognizerService 消费同一批特征库；resonance_magics 已在清单）。
  'sprite_phash.json',
  'bloodline_phash.json',
  'skill_icon_phash.json',
];

/** 同步种子数据到 public/data/（幂等，仅复制存在的文件） */
export function syncSeedData() {
  if (!existsSync(SEED_DIR)) {
    console.warn(`[seed-data] 种子目录不存在，跳过: ${SEED_DIR}`);
    return;
  }
  mkdirSync(DATA_DIR, { recursive: true });
  const copied = [];
  for (const file of SEED_FILES) {
    const src = resolve(SEED_DIR, file);
    if (!existsSync(src)) {
      console.warn(`[seed-data] 缺少种子文件（跳过）: ${file}`);
      continue;
    }
    cpSync(src, resolve(DATA_DIR, file));
    copied.push(file);
  }
  console.log(`[seed-data] 已同步 ${copied.length} 个种子 JSON → public/data/`);
}

// 允许作为命令行入口直接执行：node scripts/sync-seed-data.mjs
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  syncSeedData();
}
