/**
 * 种子数据同步脚本（桌面端）
 *
 * 与 web-app 的 sync-seed-data.mjs 同源（assets/seed_data/），
 * 将种子 JSON 复制到桌面端 public/data/，与 Web 完全同源、无平台分叉（ADR-005 §3.2）。
 * 由 package.json 的 dev / build 脚本在启动前调用。
 */
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findProjectRoot } from './utils.mjs';

// 种子数据源（与原生客户端同源，见 assets/seed_data/）
const SEED_DIR = resolve(findProjectRoot(), 'assets', 'seed_data');
// 桌面端静态目录（vite 会把 public/ 原样复制到 dist/）
const DATA_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)), 'public', 'data');

/** seedDataSource.ts 实际读取的文件清单（与 web-app 保持一致，禁止散落新增路径） */
const SEED_FILES = [
  'pets.json',
  'skills.json',
  // W27 5A-1（2026-09-09）：补齐结构化效果条目（web-app 侧 2026-08-25 已有，桌面此前漏同步
  // → seedDataSource.loadSkillEffects/loadTraitEffects 404 容错静默 null → 技能详情/特性
  // 效果区块不可见）。与 web-app/scripts/sync-seed-data.mjs SEED_FILES 逐项对齐。
  'skill_effects.json',
  'trait_effects.json',
  'type_chart.json',
  'types.json',
  'resonance_magics.json',
  'term_glossaries.json',
  // ADR-111（2026-10-13）：六维评级公式产物（pet_rating_gen 生成）。
  'pet_dimension_scores.json',
  'skill_scores.json',
  // ADR-131（2026-10-16）：属性组合宇宙预算表（171 组合 × 防守面分数）。
  'type_combo_scores.json',
  // ADR-144（2026-10-19）：悬浮助手「可能防御技能」候选表（生成器产出，随种子同步）。
  'overlay_defense_candidates.json',
  // 综合评价引擎化重建（2026-10-14）：评价五维引擎产物（同 pet_rating_gen 生成，
  // 带 fingerprint 供消费端缓存）；替换退役 Dart 快照 evaluation_results.json。
  'evaluation_engine_ranking.json',
  'manifest.json',
  // 2026-11-10：技能/特性 id→名权威表（生成器 tools/build_skill_names_from_game.py）。
  // 入库到 assets/seed_data 后由本脚本分发——旧实现只存在 gitignore 的 public/data，
  // 干净 worktree 打出的包没有它，且内容无法 review（错名会静默上线）。
  'skill_id_alias.json',
  // ADR-349：游戏自身技能战斗表（tools/build_skills_game_conf.py 生成，1988 行）——
  // 补图鉴缺行/名称口径不一致导致的技能面丢技与无威力（可选文件，缺则回落图鉴表）。
  'skills_game_conf.json',
  // ★ ADR-362（2026-11-19 局22 实机「敌方使用率最高的技能一次都没呈现」）：
  // wiki 培养参考（PVP 携带率/常见配装，ADR-093）——**web-app 一直在同步、桌面端漏了**，
  // 导致 `loadTrainingReference()` 404 ⇒ `[使用率] 培养参考加载失败` ⇒ 敌方先验技能面
  // 恒空 ⇒ 敌方槽无技能 ⇒ 无「敌方→我方」伤害预估。与 web-app SEED_FILES 逐项对齐。
  'training_reference.json',
  // 2026-11-20 Windows 扫图批：阵容卡识别器装配材料（与 web-app 清单同步）。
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
