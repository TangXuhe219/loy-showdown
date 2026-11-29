/**
 * 桌面端构建共享工具。
 *
 * findProjectRoot 复用 web-app 的实现（避免复制粘贴，L2-011）。
 * 脚本间共享的模块级常量也集中在此。
 */
export { findProjectRoot } from '../../web-app/scripts/utils.mjs';
