/**
 * Web 损坏源文件恢复工具 · 语料查询辅助
 * 用法：node lookup.mjs <关键词片段...>
 * 在 bundle 提取的原始字符串语料中搜索包含指定片段的串，用于人工核对/修复。
 */
import { readFileSync } from 'node:fs';
const corpus = JSON.parse(readFileSync(new URL('./corpus.json', import.meta.url), 'utf8'));
const keys = process.argv.slice(2);
for (const k of keys) {
  console.log(`===== "${k}"`);
  const hits = corpus.filter((s) => s.includes(k));
  hits.slice(0, 8).forEach((s) => console.log('  ' + JSON.stringify(s)));
  if (hits.length === 0) console.log('  (no match)');
}
