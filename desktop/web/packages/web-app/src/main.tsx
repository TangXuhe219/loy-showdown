/// <reference types="vite/client" />

/**
 * Web App 入口
 *
 * 初始化流程：
 * 1. 创建 React 根实例
 * 2. 挂载 Router + App
 * 3. 启动 Web 版本探针（自动更新检测）
 *
 * ✅ 符合 L1-001~003（UI 层仅渲染，无业务逻辑）
 * ✅ 符合 L1-009（不在渲染入口创建大对象）
 * ✅ 符合 ADR-Web-017（版本探针）
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { ToastProvider } from '@loyshowdown/shared-ui';
import App from './App';
import { startWebUpdateChecker } from './utils/webUpdateChecker';
import { installNativeHostGate, shouldUseWebUpdateAndSw } from './host/installNativeGate';
// 2026-11-28 黑匣子：全局硬错误上报 + chunk / SW 自愈（对标 Windows 报错快照）
import { installGlobalErrorReporting, installServiceWorkerReload } from './core/globalErrorReport';
// 文章正文富文本排版（Delta→HTML 注入容器）
import './styles/article-content.css';
// 全站动效消费层（路由转场 / 悬停抬升 / 视图切换 / 弹层进场；取值全部来自动画令牌）
import './styles/motion.css';
// 精灵表格视图（sticky 首列 / 容器内滚动 / 移动端密度收紧，需媒体查询故独立成文件）
import './styles/pet-table.css';

const root = document.getElementById('root');
if (!root) throw new Error('Root element not found');

// 部署子路径（vite base = '/app/'，nginx location ^~ /app 静态服务）。
// BrowserRouter 必须显式设置 basename，否则部署在 /app/ 下路由全部
// 不匹配（此前直接访问 /app/ 空白、仅根路径可渲染，2026-08-31 修复）。
const APP_BASE = import.meta.env.BASE_URL.replace(/\/$/, '') || '/';

// 原生壳本地打包资源：把早于本模块创建的 axios 实例接管到宿主 apiBase
// （纯 Web / 桌面旧路径无 apiBase ⇒ 空操作，行为不变）。
installNativeHostGate();

// 2026-11-28：全局错误捕获先装（早于 React 挂载，能抓住首帧异常与懒加载 chunk 失败）；
// SW 接管自愈只在已有 controller 时生效（首次安装不刷新页面）。
installGlobalErrorReporting();
installServiceWorkerReload();

createRoot(root).render(
  <StrictMode>
    <BrowserRouter basename={APP_BASE}>
      <ToastProvider>
        <App />
      </ToastProvider>
    </BrowserRouter>
  </StrictMode>,
);

// 启动 Web 版本探针（首帧后异步执行，不阻塞渲染）
// 遵循 ADR-Web-017：应用层版本探针 + 强制硬刷新
if (import.meta.env.PROD && shouldUseWebUpdateAndSw()) {
  setTimeout(() => startWebUpdateChecker(), 1000);
}

// 注册 Service Worker（PWA 离线缓存，仅生产环境）
// 路径基于 BASE_URL，支持部署到任意子路径前缀（如 /app/）
// 原生壳打包资源：跳过 SW（随 APK 更新，避免旧缓存压新包）
if (import.meta.env.PROD && shouldUseWebUpdateAndSw() && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`)
      .catch((err) => console.warn('[SW] 注册失败', err));
  });
}