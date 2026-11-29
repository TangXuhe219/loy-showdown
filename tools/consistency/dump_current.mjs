// 辅助：adb uiautomator dump → 本地文件（exec-out 方式，稳定输出）
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const raw = execSync('adb exec-out uiautomator dump /dev/tty', { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const clean = raw.replace(/^.*?<hierarchy/s, '<hierarchy').replace(/<\/hierarchy>[\s\S]*$/, '</hierarchy>');
writeFileSync('tools/consistency/cur_dump.xml', clean, 'utf8');
// 输出可见文本摘要（帮助判断当前页面）
import { parseUiDump } from './consistency_lib.mjs';
const nodes = parseUiDump(clean);
console.log('nodes:', nodes.length);
console.log('texts:', JSON.stringify(nodes.map((n) => n.text).filter(Boolean).slice(0, 40)));
console.log('resource-id:', JSON.stringify(nodes.map((n) => n.resourceId).filter(Boolean).slice(0, 20)));
