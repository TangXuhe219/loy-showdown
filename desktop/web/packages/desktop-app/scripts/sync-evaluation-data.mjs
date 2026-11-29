/**
 * 精灵综合评价数据同步脚本（桌面端）
 *
 * 与 web-app 的 sync-evaluation-data.mjs 同源（assets/data/evaluation_results.json），
 * 裁剪掉 turns/raw_dps 大字段，输出精简版 public/data/evaluation_ranking.json。
 *
 * 5B-3 补充（与 web 版同步）：另产出逐精灵详情文件 public/data/evaluation_detail/<key>.json
 * （完整原始记录含 turns/raw_dps，均 ~9KB/条）。共用页 EvaluationDetailPage.tsx 按需
 * 单文件拉取操作路径表，缺此目录桌面端详情页全 404。文件名键 =
 * encodeURIComponent(`pet_name__form_name`)（pokedex_no 跨形态复用不可作键）。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findProjectRoot } from './utils.mjs';

// 原始评价数据（与原生客户端同源，assets/data/）
const SRC = resolve(findProjectRoot(), 'assets', 'data', 'evaluation_results.json');
// 桌面端静态目录（vite 会把 public/ 原样复制到 dist/）
const OUT = resolve(fileURLToPath(new URL('..', import.meta.url)), 'public', 'data', 'evaluation_ranking.json');
// 逐精灵评价详情目录（5B-3，含 turns 逐回合路径）
const DETAIL_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)), 'public', 'data', 'evaluation_detail');

/** 裁剪单条评价记录：丢弃 turns/raw_dps 大字段，仅保留排行所需字段（与 web 同字段） */
function trimEntry(e) {
  const attack = (a) => ({
    solo: {
      final_score: a?.solo?.final_score ?? 0,
      normalized_score: a?.solo?.normalized_score ?? 0,
    },
    with_teammate: a?.with_teammate
      ? {
          teammate_pet_name: a.with_teammate.teammate_pet_name ?? '',
          final_score: a.with_teammate.final_score ?? 0,
          normalized_score: a.with_teammate.normalized_score ?? 0,
        }
      : null,
    best_nature: a?.best_nature ?? null,
    teammate_note: a?.teammate_note ?? null,
  });
  return {
    pet_name: e.pet_name,
    form_name: e.form_name ?? null,
    pokedex_no: e.pokedex_no,
    is_highest_stage: e.is_highest_stage,
    speed: {
      value: e.speed?.value ?? 0,
      rank: e.speed?.rank ?? 0,
      score: e.speed?.score ?? 0,
    },
    physical_attack: attack(e.physical_attack),
    magic_attack: attack(e.magic_attack),
    physical_durability: { raw: e.physical_durability?.raw ?? 0, score: e.physical_durability?.score ?? 0 },
    magic_durability: { raw: e.magic_durability?.raw ?? 0, score: e.magic_durability?.score ?? 0 },
  };
}

/** 生成精简评价排行 JSON + 逐精灵详情文件（源文件缺失时告警不中断） */
export function syncEvaluationData() {
  if (!existsSync(SRC)) {
    console.warn('[evaluation-data] 缺少原始评价文件（跳过）: evaluation_results.json');
    return;
  }
  mkdirSync(resolve(OUT, '..'), { recursive: true });
  const raw = JSON.parse(readFileSync(SRC, 'utf-8'));
  const trimmed = Array.isArray(raw) ? raw.map(trimEntry) : [];
  writeFileSync(OUT, JSON.stringify(trimmed));
  // 5B-3：per-pet 详情文件（完整原始记录）。集合外陈旧 .json 清理防目录无限累积
  let detailCount = 0;
  if (Array.isArray(raw)) {
    mkdirSync(DETAIL_DIR, { recursive: true });
    const keep = new Set();
    for (const e of raw) {
      const fileName = `${encodeURIComponent(`${e.pet_name}__${e.form_name ?? ''}`)}.json`;
      keep.add(fileName);
      writeFileSync(resolve(DETAIL_DIR, fileName), JSON.stringify(e));
      detailCount++;
    }
    for (const f of readdirSync(DETAIL_DIR)) {
      if (f.endsWith('.json') && !keep.has(f)) {
        try {
          unlinkSync(resolve(DETAIL_DIR, f));
        } catch {
          // 并发清理竞态不阻断
        }
      }
    }
  }
  console.log(
    `[evaluation-data] 已裁剪 ${trimmed.length} 条评价排行 → public/data/evaluation_ranking.json` +
      `；详情 ${detailCount} 个 → public/data/evaluation_detail/`,
  );
}

// 允许作为命令行入口直接执行：node scripts/sync-evaluation-data.mjs
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  syncEvaluationData();
}
