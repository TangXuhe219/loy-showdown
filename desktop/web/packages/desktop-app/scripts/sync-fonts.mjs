/**
 * 桌面端字体同步脚本（6D-4）。
 *
 * desktop-app/.gitignore 忽略 public/fonts/（「由 scripts 重新生成，不入库」），
 * 而 index.html @font-face 引 1 个字体文件——干净环境 clone 后无任何环节产出该目录，
 * 桌面端全文退化为系统字体。本脚本从 Git 追踪源补齐：
 * - NotoSansSC-Regular.otf ← 项目根 fonts/（SIL OFL 1.1，2026-11-28 弃用华为字体后改用）
 *
 * 源缺失时告警跳过不中断（与 sync-seed-data 等同口径；index.html @font-face
 * 回退 + 系统字体栈兜底）。
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findProjectRoot } from './utils.mjs';

const ROOT_FONTS = resolve(findProjectRoot(), 'fonts');
// 桌面端静态目录（vite 会把 public/ 原样复制到 dist/）
const OUT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)), 'public', 'fonts');

/** [目标文件名, 源目录]；顺序即 index.html @font-face 引用清单 */
const FONT_FILES = [
  ['NotoSansSC-Regular.otf', ROOT_FONTS],
];

/** 同步字体到 public/fonts/（源缺失告警跳过；目标已存在且源缺失时保留现状） */
export function syncFonts() {
  mkdirSync(OUT_DIR, { recursive: true });
  let copied = 0;
  for (const [name, srcDir] of FONT_FILES) {
    const src = resolve(srcDir, name);
    const dest = resolve(OUT_DIR, name);
    if (existsSync(src)) {
      copyFileSync(src, dest);
      copied++;
    } else if (!existsSync(dest)) {
      console.warn(`[fonts] 缺少字体源且无既有副本（跳过）: ${name}`);
    }
  }
  console.log(`[fonts] 已同步 ${copied}/${FONT_FILES.length} 个字体 → public/fonts/`);
}

// 允许作为命令行入口直接执行：node scripts/sync-fonts.mjs
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  syncFonts();
}
