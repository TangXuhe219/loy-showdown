/**
 * WASM 产物同步脚本（桌面端）
 *
 * 复用 web-app 已构建的 Rust Core WASM 产物（core/wasm → web-app/public/wasm），
 * 使桌面端伤害计算/战斗引擎可加载真实 Rust Core（ADR-005 §3.3）。
 *
 * 说明：wasm 产物由 core/wasm 构建（wasm-pack），web-app 随包发布；
 * 桌面复用同一产物，保证与 Web 同口径。若 core/wasm 升级需同步重构建。
 *
 * ADR-322（2026-11-09 事故）：**胶水与二进制必须成对**。Windows 1.0.28 的干净 worktree 里
 * `web-app/public/wasm/` 只补了两个 `*_bg.wasm`，本脚本原样拷走后打包出"半套 wasm"，
 * 打包态 `import('/wasm/damage-core.js')` 404 ⇒ 阵容码 / 战斗引擎 / 伤害计算 / 军师全部不可用
 * （页面还把错误吞成「阵容码解析失败」）。因此这里不再"源缺失就 warn 跳过"：
 * - 源目录整个不存在 → warn 跳过（UI 开发可无 wasm 起 dev，行为与既有兜底一致）；
 * - 源目录**有二进制但缺胶水** → 直接抛错（这就是事故形态，静默拷走等于复现事故）。
 * 权威校验（8 文件 + 关键导出标记）见 `tools/check_wasm_artifacts.py`，发布构建前置必跑。
 */
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// web-app 已构建的 WASM 产物目录（来源）
const SRC = resolve(fileURLToPath(new URL('..', import.meta.url)), '../web-app/public/wasm');
// 桌面端静态目录（vite 会把 public/ 原样复制到 dist/）
const OUT = resolve(fileURLToPath(new URL('..', import.meta.url)), 'public', 'wasm');

/** 同步 WASM 产物到 public/wasm/（幂等；源不完整时抛错，见文件头 ADR-322 说明） */
export function syncWasm() {
  if (!existsSync(SRC)) {
    console.warn(`[wasm] web-app WASM 产物目录不存在，跳过: ${SRC}`);
    return;
  }
  const pairs = ['damage-core', 'battle-core'];
  const incomplete = pairs.filter(
    (base) => existsSync(resolve(SRC, `${base}_bg.wasm`)) && !existsSync(resolve(SRC, `${base}.js`)),
  );
  if (incomplete.length > 0) {
    throw new Error(
      `[wasm] 产物不完整：${incomplete.map((b) => b + '_bg.wasm 存在但 ' + b + '.js 缺失').join('；')}\n` +
        '  ⇒ wasm-bindgen 胶水与二进制必须成对；先跑 core\\wasm\\build.ps1 重新生成，' +
        '禁止手工只拷 *_bg.wasm（ADR-322，Windows 1.0.28 事故根因）。',
    );
  }
  mkdirSync(OUT, { recursive: true });
  cpSync(SRC, OUT, { recursive: true });
  console.log('[wasm] 已同步 Rust Core WASM 产物 → public/wasm/');
}

// 允许作为命令行入口直接执行：node scripts/sync-wasm.mjs
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  syncWasm();
}
