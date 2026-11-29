import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // 2026-08-31：生产部署到 /app/（nginx location ^~ /app 静态服务，见
  // deploy/nginx/loyshowdown.com.conf）。base 影响静态资源与 SW 注册前缀
  // （import.meta.env.BASE_URL → /app/）。API 走绝对路径 /api，不受 base 影响。
  base: '/app/',
  server: {
    port: 1421,
    strictPort: true,
    proxy: {
      '/api': {
        // 默认指向本地 battle-server：8787（与 deploy/docker-compose.dev.yml、
        // docs/本地开发测试标准流程.md、admin_web/vite.config.ts 一致；battle-server
        // 自身裸默认是 8080）。可用 VITE_PROXY_TARGET 覆盖。
        // 2026-09-12：此前默认是过期的 3000（本机无进程监听）→ 裸启动 vite 时所有
        // /api 代理返回 500 → AI 助手连通性自检误报「平台服务未就绪」，故改为 8787。
        target: process.env.VITE_PROXY_TARGET ?? 'http://localhost:8787',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/api/, ''),
      },
      // WebSocket 对战入口（同源代理 → battle-server /ws?token=...）
      '/ws': {
        target: process.env.VITE_WS_PROXY_TARGET ?? 'http://localhost:8787',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  envPrefix: ['VITE_'],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@loyshowdown/shared-ui': path.resolve(__dirname, '../shared-ui/src'),
      // Host Bridge v1 契约（ADR-385）：源码直连，无独立构建产物
      '@loyshowdown/host-contract': path.resolve(__dirname, '../host-contract/src'),
    },
  },
  build: {
    target: ['es2021', 'chrome100', 'safari13'],
    minify: 'esbuild',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'react-router-dom'],
          state: ['zustand'],
          api: ['axios'],
        },
      },
    },
  },
});