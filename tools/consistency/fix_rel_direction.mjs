// 批量修正 spec relationships 的 a/b 方向（统一引擎语义：a 相对 b，a=下方/右方/上方主体）
// 用法：node tools/consistency/fix_rel_direction.mjs [page1,page2,...]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const SPEC_DIR = resolve('temp_references/docs/consistency_specs');
const pages = process.argv.slice(2).filter(Boolean);

const DIRECTIONAL = new Set(['above', 'below', 'left_of', 'right_of']);

for (const page of pages) {
  const file = resolve(SPEC_DIR, `${page}.spec.json`);
  if (!existsSync(file)) { console.log(`skip ${page}`); continue; }
  const spec = JSON.parse(readFileSync(file, 'utf8'));
  let n = 0;
  for (const group of Object.values(spec.relationships)) {
    if (!Array.isArray(group)) continue;
    for (const rel of group) {
      if (DIRECTIONAL.has(rel.type) && rel.a && rel.b) {
        [rel.a, rel.b] = [rel.b, rel.a]; // 交换 a/b
        n++;
      }
    }
  }
  writeFileSync(file, JSON.stringify(spec, null, 2), 'utf8');
  console.log(`${page}: swapped ${n} relations`);
}
