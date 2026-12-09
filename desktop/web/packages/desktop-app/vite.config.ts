import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

// W4（在线对战域，相位2，2026-09-08）：web-app 内部以相对路径导入 data/battleWs（同源 WS
// 基址），相对导入无法用 resolve.alias 拦截——在 resolveId 阶段把桌面构建内所有 battleWs
// 解析重定向到桌面适配层 battleWsDesktopShim（运行时按网关配置推导 WS 基址，见其头注释）。
function desktopBattleWsShim(): Plugin {
  return {
    name: 'desktop-battle-ws-shim',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || importer.includes('battleWsDesktopShim')) return null;
      if (/[/\\]data[/\\]battleWs(\.ts)?$/.test(source)) {
        return path.resolve(__dirname, 'src/lib/battleWsDesktopShim.ts');
      }
      return null;
    },
  };
}

// W11 J2（2026-09-08）：浮窗战斗卡生产端——web-app 页面以相对路径导入 wasm/battleCore（状态
// 变更函数 battleStart/battleStep/... 无外发事件），相对导入无法用 resolve.alias 拦截——同 W4
// 模式在 resolveId 阶段把桌面构建内所有 battleCore 解析重定向到 assistantBattleMirror（透传 +
// 状态变更函数调用真实实现后镜像快照到浮窗，见其头注释）。
function desktopBattleCoreShim(): Plugin {
  return {
    name: 'desktop-battle-core-shim',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || importer.includes('assistantBattleMirror')) return null;
      if (/[/\\]wasm[/\\]battleCore(\.ts)?$/.test(source)) {
        return path.resolve(__dirname, 'src/lib/assistantBattleMirror.ts');
      }
      return null;
    },
  };
}

// W27 5A-2（2026-09-09）：web-app public/assets 图标树桌面镜像——桌面此前整树缺失（vite 不解析
// 跨包 public），技能/属性/共鸣魔法/术语 buff 图标全 404（skillCatalog/typeChartCatalog/
// termGlossary/ResonanceMagicIcon/petCatalog 均拼 BASE_URL 下 /assets/**；分享图 logo 亦取
// /favicon.svg）。dev 经中间件直读 web-app public（零拷贝）；build 在 closeBundle 复制进
// dist/assets（tauri frontendDist=dist，随包进 resource，满足打包态硬约束）。
const WEB_PUBLIC_ASSETS_DIR = path.resolve(__dirname, '../web-app/public/assets');
// 2026-10-31（实机「可能携带」恒空根因）：web-app public/data（培养参考等种子 JSON）
// 此前**未镜像**进桌面 dist —— training_reference.json 在 Web/Android 都在、桌面缺位，
// 先验第②级（BWIKI 使用率）在桌面恒空。与 assets 同源同规则镜像。
const DIST_ASSETS_DIR = path.resolve(__dirname, 'dist', 'assets');
const ASSET_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

function desktopWebPublicAssets(): Plugin {
  return {
    name: 'desktop-web-public-assets',
    configureServer(server) {
      // dev 直读 web-app public：assets 树 + models（价值网 ONNX，2026-12-10 补——dev 下
      // 同样要能 fetch 到，否则 dev 环境的军师两岗也恒回退）。
      const PUBLIC_ROOT = path.resolve(WEB_PUBLIC_ASSETS_DIR, '..');
      const ROUTES: Array<{ prefix: string; dir: string; mime: string | null }> = [
        { prefix: '/assets/', dir: WEB_PUBLIC_ASSETS_DIR, mime: null },
        { prefix: '/models/', dir: path.resolve(PUBLIC_ROOT, 'models'), mime: 'application/octet-stream' },
      ];
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        const url = (req.url ?? '').split('?')[0];
        const route = ROUTES.find((r) => url.startsWith(r.prefix));
        if (!route) return next();
        let filePath: string;
        try {
          filePath = path.resolve(route.dir, decodeURIComponent(url.slice(route.prefix.length)));
        } catch {
          return next();
        }
        // 路径逃逸守卫：解析后必须仍在对应根内
        if (!filePath.startsWith(route.dir + path.sep)) return next();
        const mime = route.mime ?? ASSET_MIME[path.extname(filePath).toLowerCase()];
        if (!existsSync(filePath) || !mime) return next();
        try {
          const body = readFileSync(filePath);
          res.setHeader('Content-Type', mime);
          res.setHeader('Content-Length', body.length);
          res.end(req.method === 'HEAD' ? undefined : body);
        } catch {
          next();
        }
      });
    },
    closeBundle() {
      if (!existsSync(WEB_PUBLIC_ASSETS_DIR)) {
        console.warn(`[web-public-assets] 源目录不存在，跳过: ${WEB_PUBLIC_ASSETS_DIR}`);
        return;
      }
      cpSync(WEB_PUBLIC_ASSETS_DIR, DIST_ASSETS_DIR, { recursive: true });
      console.log('[web-public-assets] web-app public/assets 已镜像 → dist/assets（打包进 resource）');
      // 2026-10-31：data 镜像（培养参考/评估等种子 JSON；详见常量区注释）。
      const webDataDir = path.resolve(WEB_PUBLIC_ASSETS_DIR, '..', 'data');
      if (existsSync(webDataDir)) {
        cpSync(webDataDir, path.resolve(DIST_ASSETS_DIR, '..', 'data'), { recursive: true });
        console.log('[web-public-assets] web-app public/data 已镜像 → dist/data');
      }
      // 2026-12-10（实机 nets=cell:0/leaf:0 定因）：**价值网 ONNX 未镜像**——干净 worktree
      // 出包时 dist/models 缺失，主窗与搜索 Worker 的两岗价值网全部回退（格子岗回 rollout、
      // 叶岗回随机 rollout）。权重不入库（.gitignore），由 build_branch 从主树补水到
      // worktree 的 web-app/public/models；这里与 assets/data 同规则镜像进 dist。
      const webModelsDir = path.resolve(WEB_PUBLIC_ASSETS_DIR, '..', 'models');
      if (existsSync(webModelsDir)) {
        cpSync(webModelsDir, path.resolve(DIST_ASSETS_DIR, '..', 'models'), { recursive: true });
        console.log('[web-public-assets] web-app public/models 已镜像 → dist/models（价值网两岗）');
      } else {
        console.warn(`[web-public-assets] public/models 缺失（权重不入库，需主树补齐）: ${webModelsDir}`);
      }
    },
  };
}

// W27 5A-4① + 5A-6（2026-09-09）：构建期版本注入——
// ① define 注入 VITE_APP_BUILD_ID（取 desktop-app package.json version，仅 build 生效，
//    dev 维持 'dev' 关闭探针语义）：AboutPage 版本号显真值、webUpdateChecker/
//    checkWebUpdateBlocked（HomeBattlePanel 对战入口版本门禁）不再恒空转。
// ② closeBundle 生成 dist/version.json（与 web postbuild.mjs 同构 {build_id}）：
//    AboutPage「检查更新」此前对 404 死按钮，现比对相等 → 「已是最新版本」。
//    桌面无 web 强更投放语义（dist 自带 version.json 恒等 → 永不触发刷新），属有意。
function desktopBuildStamp(): Plugin {
  const version = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')).version as string;
  return {
    name: 'desktop-build-stamp',
    apply: 'build',
    config() {
      return { define: { 'import.meta.env.VITE_APP_BUILD_ID': JSON.stringify(version) } };
    },
    closeBundle() {
      writeFileSync(
        path.resolve(__dirname, 'dist', 'version.json'),
        JSON.stringify({ build_id: version }, null, 2),
        'utf8',
      );
      console.log(`[build-stamp] version.json 已生成 build_id=${version}`);
    },
  };
}

export default defineConfig({
  plugins: [react(), desktopBattleWsShim(), desktopBattleCoreShim(), desktopWebPublicAssets(), desktopBuildStamp()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // 2026-09-18：关闭 HMR / 全量热更——浮窗与悬浮球两个 webview 由同一 dev server 供给，
    // 任一源文件变更都会触发双窗整页热更（日志实证：同秒成对「浮窗根挂载 overlay + assistant_ball」），
    // 而前端对局状态（poller running / 引擎会话 / 球运行态）全在模块级内存中，热更即复位
    // ⇒ 用户表现为「对局跑到一半悬浮球自动退出对局」。改源文件后需手动重启/刷新。
    hmr: false,
    watch: null,
    // W4：本地联机拓扑——桌面网关（W3 offlineApiGate）把 API/WS 发往「配置的基地址」；
    // 本地冒烟把基地址配成 dev 自身 origin，由这里承担生产 nginx 的同形反代
    // （/api 剥前缀 → battle-server 根路由，/ws 原样 WebSocket 升级）。
    // 默认指向本地 battle-server：8787（与 web-app / admin_web 一致；battle-server
    // 自身裸默认是 8080）。2026-09-12：此前默认是过期的 3000（本机无进程监听），
    // 裸启动 vite 会让所有 /api 代理返回 500。可用 VITE_PROXY_TARGET 覆盖。
    proxy: {
      '/api': {
        target: process.env.VITE_PROXY_TARGET ?? 'http://localhost:8787',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/api/, ''),
      },
      '/ws': {
        target: process.env.VITE_WS_PROXY_TARGET ?? 'http://localhost:8787',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  envPrefix: ['VITE_', 'TAURI_'],
  // 别名：@ → 桌面本地；@web → web-app 源码（复用数据/核心/页面，ADR-005 §3.1）；shared-ui → 源码（与 web 一致）
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@web': path.resolve(__dirname, '../web-app/src'),
      '@loyshowdown/shared-ui': path.resolve(__dirname, '../shared-ui/src'),
    },
  },
  build: {
    target: ['es2021', 'chrome100', 'safari13'],
    minify: !process.env.TAURI_DEBUG ? 'esbuild' : false,
    sourcemap: !!process.env.TAURI_DEBUG,
    // 多入口：主应用 index.html + 悬浮助手浮窗 overlay.html（Tauri 第二窗口加载，W7/E1）
    // + 视觉对账调试窗 vision-debug.html（ADR-098 独立浮窗，2026-10-11）
    // + 协议开发者视图 protocol-dev.html（ADR-213 独立浮窗，2026-10-29）
    // 手动对局记录窗已于 2026-10-19 整体退役（入口/窗口/命令一并删除）。
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        overlay: path.resolve(__dirname, 'overlay.html'),
        'vision-debug': path.resolve(__dirname, 'vision-debug.html'),
        'protocol-dev': path.resolve(__dirname, 'protocol-dev.html'),
      },
      // O-6（ADR-047）：vendor/state/api 分包对齐 web-app vite.config manualChunks 策略。
      // 采用函数式而非对象式：zustand 在依赖去重后仅由 @web/* 源码（web-app 的 stores）引入，
      // 非本包直依赖，对象式 `state: ['zustand']` 需从项目根解析入口会失败；函数式按已解析
      // 模块 id 归类，天然覆盖经 @web 带入的第三方模块。
      output: {
        manualChunks(id: string): string | undefined {
          if (!id.includes('node_modules')) return undefined;
          const seg = id.split(/[/\\]node_modules[/\\]/).pop() ?? '';
          const pkg = seg.startsWith('@') ? seg.split('/').slice(0, 2).join('/') : seg.split('/')[0];
          if (pkg === 'react' || pkg === 'react-dom' || pkg === 'react-router' || pkg === 'react-router-dom' || pkg === 'scheduler') return 'vendor';
          if (pkg === 'zustand') return 'state';
          if (pkg === 'axios') return 'api';
          return undefined;
        },
      },
    },
  },
});
