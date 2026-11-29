/**
 * 8B-3 热更链降级路径冒烟：网关未配置（离线）→ checkAndApplyRemoteTemplates
 * 必须返回 { applied:false } 且不抛错；节流窗内第二次调用直接短路。
 * 运行方式同 smoke_8b.ts（esbuild alias 桩掉 tauri/gateway/authStore）。
 */
import { checkAndApplyRemoteTemplates, resetTemplateUpdateThrottle } from './src/lib/assistantTemplateUpdater';

// node 无 localStorage：垫最小全局（gatewayConfig 模块顶同步读；真实 webview 环境自带）
const store = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

// 离线场景：localStorage 桩（gatewayConfig 读到未配置）已由 alias 注入网关桩=null
let failed = false;
try {
  resetTemplateUpdateThrottle();
  const r = await checkAndApplyRemoteTemplates();
  if (r.applied !== false) {
    console.error(`FAIL offline should not apply, got ${JSON.stringify(r)}`);
    failed = true;
  }
  if (!r.reason) {
    console.error('FAIL offline should carry a reason');
    failed = true;
  }
  // 节流：第二次调用（即使换配置）12h 内短路
  const r2 = await checkAndApplyRemoteTemplates();
  if (!r2.reason?.includes('节流')) {
    console.error(`FAIL throttle window expected, got ${JSON.stringify(r2)}`);
    failed = true;
  }
} catch (e) {
  console.error(`FAIL offline must not throw: ${String(e)}`);
  failed = true;
}

console.log(failed ? 'updater smoke: FAILED' : 'updater smoke: 2 assertions passed');
if (failed) process.exitCode = 1;
