/**
 * Web 构建共享工具（脚本间复用，避免重复逻辑）
 *
 * - findProjectRoot：向上查找项目根（以 assets/seed_data 为锚点）
 * - getBuildId：计算构建版本号（env 优先 → git-sha+日期+时刻 → dev 兜底）
 * - readEnvFile：解析 vite .env 格式文件（KEY=VALUE）
 *
 * ✅ 符合 L2-011（提取公共逻辑，禁止复制粘贴）
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * 向上查找项目根目录（loy_showdown/），以 assets/seed_data 存在为锚点。
 * 脚本放在 packages/web-app/scripts/ 下也能正确定位。
 */
export function findProjectRoot() {
  let root = resolve(MODULE_DIR);
  while (root !== dirname(root)) {
    if (existsSync(resolve(root, 'assets', 'seed_data'))) return root;
    root = dirname(root);
  }
  throw new Error('[build] 未找到项目根（assets/seed_data 不存在）');
}

/**
 * 计算构建版本号 build_id（探针比对用，见 webUpdateChecker.ts）：
 * 1. 优先取环境变量 VITE_APP_BUILD_ID（CI/手动覆盖）
 * 2. 否则 git-sha 短码 + 日期 + 时刻（形如 02638d50-20260914-153012）
 * 3. 兜底 'dev'（本地开发，探针在 PROD 才启用，无影响）
 *
 * 必须「每次构建唯一」（2026-09-14 修复缓存缺陷）：build_id 同时是
 *   a) sw.js 的 CACHE_NAME 命名空间（postbuild 经 __BUILD_ID__ 注入，见 public/sw.js L24）
 *   b) version.json 的探针比对值（webUpdateChecker.ts L102）
 * 旧实现只到「日期」粒度，同日重建 → build_id 不变 → CACHE_NAME 不变 →
 * activate 不淘汰旧缓存（sw.js L45）+ 探针 version.build_id !== BUILD_ID 恒假 ⇒
 * 部署后首次访问仍拿旧 data/*.json，且自动硬刷新失灵。
 * 故追加到秒级时刻，保证任何一次重建都产生新 build_id。
 */
export function getBuildId() {
  if (process.env.VITE_APP_BUILD_ID) return process.env.VITE_APP_BUILD_ID;
  try {
    const sha = execSync('git rev-parse --short HEAD', {
      cwd: findProjectRoot(),
      encoding: 'utf8',
    }).trim();
    // 2026-09-14T15:30:12.345Z → 20260914-153012（UTC，避免本地时区漂移导致 diff 噪音）
    const stamp = new Date()
      .toISOString()
      .slice(0, 19)
      .replace('T', '-')
      .replace(/[-:]/g, '');
    return `${sha}-${stamp}`;
  } catch {
    return 'dev';
  }
}

/**
 * 解析 vite .env 格式文件为对象。
 * .env.local 由 prebuild.mjs 写入、postbuild.mjs 读取，保证同一次构建 build_id 一致。
 */
export function readEnvFile(envPath) {
  if (!existsSync(envPath)) return {};
  const out = {};
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}
