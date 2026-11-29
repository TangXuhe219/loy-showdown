/**
 * 触发浏览器下载（单一实现 —— L2-011 禁止复制粘贴）。
 *
 * 抽取自两处既有重复实现：components/share/LineupShareModal（分享图 PNG blob）
 * 与 pages/TypeChartPage（属性表导出 PNG dataURL），+ 彩蛋页静态资源下载。
 *
 * 实现：创建临时 <a download> → **挂到 DOM** → click → 立即移除。
 * 挂 DOM 的原因：部分浏览器（Firefox 历史行为）对未挂载的 `<a>.click()`
 * 不保证触发下载；挂载后同步移除，对用户无感知。
 *
 * 参数：
 * - url：同源静态路径（经 assetUrl 拼过 BASE_URL）、object URL 或 data URL；
 *   跨源 URL 的 download 属性会被浏览器忽略（退化为直接打开），调用方自行斟酌。
 * - fileName：下载文件名；省略时由浏览器按 URL 末段命名。
 *
 * ✅ 符合 L1-016（下载动作单点收敛）、L2-011（公共能力抽离 utils）
 */
export function triggerDownload(url: string, fileName?: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  // 空字符串是「用 URL 末段命名」的显式写法；同源资源必须有 download 才进入下载而非导航
  anchor.download = fileName ?? '';
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}
