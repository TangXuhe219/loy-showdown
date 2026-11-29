/**
 * 彩蛋（隐藏界面）配置 —— 客户端只保留「界面需要知道的东西」。
 *
 * **这里刻意没有口令，也没有素材地址**（ADR-088 §七）：
 * - 口令搬到服务端（`EASTER_EGG_PASSCODE`）：客户端提交用户输入、由服务端裁定，
 *   bundle 内不再有口令字符串，反编译也拿不到；
 * - 素材改为服务端鉴权端点下发（`GET /easter-egg/files/{slot}`）：客户端只声明
 *   **槽位号**，素材地址与文件名都由服务端决定，站点里不再有可直连下载的公开副本。
 *
 * **也刻意没有路由常量**：彩蛋界面不是路由，而是关于页内的全屏覆盖层
 * （components/EasterEggOverlay.tsx）。没有地址 = 无法通过链接直接进入、
 * 也无法用浏览器前进/后退回到它。
 *
 * 两条结构性约束由单测把守（tests/easter-egg.test.ts 的「结构闸」）：
 * 本模块不得导出 `EASTER_EGG_PASSCODE`，也不得导出 `EASTER_EGG_ROUTE`。
 */

/** 彩蛋下载项（客户端视角：只有槽位与展示文案） */
export interface EasterEggDownload {
  /** 稳定 id（React key / 单测锚点） */
  id: string;
  /** 标题 i18n 键 */
  titleKey: string;
  /** 说明 i18n 键 */
  descKey: string;
  /**
   * 服务端素材槽位号（对应 server 端 `routes/easter_egg.rs` 的 `SLOTS` 白名单）。
   * 客户端传槽位而非文件名 —— 路径穿越在服务端从根上不存在，也避免两端文件名耦合。
   */
  slot: number;
  /**
   * 建议保存文件名。仅用于「服务端没给 Content-Disposition」时的兜底命名，
   * 正常情况下以响应头为准。**同时是跨端素材存在性断言的锚点**：
   * tests/easter-egg.test.ts 会核对 `deploy/rust/easter_egg/{fileName}` 真实存在，
   * 防止「服务端换了文件名 / 删了素材而客户端不知道」。
   */
  fileName: string;
}

/**
 * 彩蛋界面的两个下载项。
 *
 * [TODO] 当前为占位素材（deploy/rust/easter_egg/），待用户提供真实内容后覆盖同名文件；
 * 换素材后需重新构建并部署服务端镜像（素材烤在镜像里，见 deploy/rust/Dockerfile 注释）。
 */
export const EASTER_EGG_DOWNLOADS: readonly EasterEggDownload[] = [
  {
    id: 'fun-thing-1',
    titleKey: 'easter_download_1_title',
    descKey: 'easter_download_1_desc',
    slot: 1,
    fileName: 'interesting-thing-1.txt',
  },
  {
    id: 'fun-thing-2',
    titleKey: 'easter_download_2_title',
    descKey: 'easter_download_2_desc',
    slot: 2,
    fileName: 'interesting-thing-2.txt',
  },
];
