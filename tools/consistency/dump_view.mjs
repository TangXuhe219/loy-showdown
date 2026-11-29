/** 临时：查看 uiautomator dump 的文本/desc/resource-id 与坐标（调试用） */
import { readFileSync, writeFileSync } from 'node:fs';

const parse = (xml) => {
  const nodes = [];
  const re = /<node\b([^>]*?)(?:\/>|>)/g;
  let m;
  while ((m = re.exec(xml))) {
    const a = m[1];
    const get = (n) => { const mm = a.match(new RegExp(n + '="([^"]*)"')); return mm ? mm[1] : ''; };
    const box = get('bounds');
    if (!box) continue;
    nodes.push({ t: get('text'), d: get('content-desc'), id: get('resource-id'), box });
  }
  return nodes;
};

const file = process.argv[2];
if (!file) { console.error('用法: node dump_view.mjs <dump.xml> [关键字]'); process.exit(2); }
const nodes = parse(readFileSync(file, 'utf8'));
const kw = process.argv[3];
const rows = nodes
  .filter((n) => n.t || n.d || n.id)
  .map((n, i) => `${i}\t[${n.box}] t="${n.t}" d="${n.d}" id="${n.id}"`)
  .filter((r) => !kw || r.includes(kw));
const out = rows.join('\n') + `\n[共 ${nodes.length} 节点, 显示 ${rows.length} 行]`;
const outFile = `d:/VScodeWorkspace/loy_showdown/tools/consistency/_view.txt`;
writeFileSync(outFile, out, 'utf8');
console.log('written:', outFile);
