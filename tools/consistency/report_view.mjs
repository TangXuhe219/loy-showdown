/** 临时：查看断言报告 summary + 失败/跳过清单（输出落盘，规避终端乱码） */
import { readFileSync, writeFileSync } from 'node:fs';

const p = process.argv[2] ?? 'd:/VScodeWorkspace/loy_showdown/tools/consistency/reports/pet_detail.android.json';
const r = JSON.parse(readFileSync(p, 'utf8'));
const out = [];
out.push('=== summary ===');
out.push(JSON.stringify(r.summary));
const failed = r.results.filter((x) => !x.pass && !x.skipped);
out.push(`=== 失败 ${failed.length} 条 ===`);
for (const x of failed) out.push(`[${x.category}] ${x.id} — ${x.message}`);
const skipped = r.results.filter((x) => x.skipped);
out.push(`=== 跳过 ${skipped.length} 条 ===`);
for (const x of skipped) out.push(`[${x.category}] ${x.id} — ${x.message}`);
const pass = r.results.filter((x) => x.pass);
out.push(`=== 通过 ${pass.length} 条 ===`);
for (const x of pass) out.push(`[${x.category}] ${x.id}`);
const file = 'd:/VScodeWorkspace/loy_showdown/tools/consistency/_report_view.txt';
writeFileSync(file, out.join('\n'), 'utf8');
console.log('written:', file);
