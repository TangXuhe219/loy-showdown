// 分析 pet_detail_live.xml：texts / resource-id / content-desc 全量（校准 locator）
import { readFileSync } from 'node:fs';
import { parseUiDump } from './consistency_lib.mjs';

const nodes = parseUiDump(readFileSync('tools/consistency/pet_detail_live.xml', 'utf8'));
console.log('nodes:', nodes.length);
console.log('=== texts ===');
console.log(JSON.stringify(nodes.map((n) => n.text).filter(Boolean)));
console.log('=== resource-id（含 pet_detail 的） ===');
console.log(JSON.stringify(nodes.map((n) => n.resourceId).filter((r) => r.includes('pet_detail'))));
console.log('=== content-desc ===');
console.log(JSON.stringify(nodes.map((n) => n.contentDesc).filter(Boolean)));
console.log('=== class 去重 ===');
console.log(JSON.stringify([...new Set(nodes.map((n) => n.className))]));
