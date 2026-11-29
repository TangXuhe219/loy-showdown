/**
 * 首发面板「本局至多推送一次」门禁（对齐 Android
 * `MainActivity.lineupPanelShownForThisSession`，:1866-1903）。
 *
 * 为何是独立叶子模块：`assistantAutoPoller` 已单向依赖 `assistantLineupFlow`
 * （poller → flow，见 assistantAutoPoller.ts import 区），门禁状态无论落在哪一侧，
 * 另一侧引用都会形成 ESM 循环导入。故抽为零依赖叶子模块，两侧各自单向引用。
 *
 * 事故（2026-09-18 用户实跑）：一次首发等待期间 `starter_select` 场景反复稳定
 * （滑窗 `stable` 每次都重新命中），旧实现每轮无条件推送 result ⇒ 面板重推 +
 * 阵容被**第二次（已过窗口期的错帧）识别结果覆盖** ⇒ 12 槽全错并污染引擎种子
 * （症状：进入战斗后又弹一次首发界面、精灵全错、战斗浮窗因种子失败不再出现）。
 *
 * 口径与 Android 一致（`MainActivity.kt:1893-1901` 在**识别结果层**统一置位，
 * 覆盖自动链与手动链）：
 * - 置位：推送首发 result 面板**之前**（自动链 / 即时链共用同一状态）；
 * - 复位：① 结算场景（`:1874` battle_result）；② 识别结果被清空 / 新对局进入
 *   （`:1877-1880`，Windows 等价落点为循环启停与对局边界）。
 *
 * **存储后端 = localStorage（2026-09-22 批2 修正）**：内存态门禁曾在实机（2026-09-21
 * 23:57 局）出现「主窗 start 复位了门禁、3 秒后即时链仍报『本局首发面板已推送』」——
 * 两个消费链的**模块实例不一致**（双 webview / 双模块实例，L-11 同类）时，一边复位
 * 另一边永远看不见，第二局首发面板被永久门禁压制（用户症状「重新开一局点击就是
 * 不出现首发识别」）。localStorage 在同源多 webview 间共享且随应用生命周期清零，
 * 恰好匹配「本次启动内按局复位」语义；降级链：无 localStorage（node 冒烟 / 隐私
 * 模式）→ 内存态（单上下文语义不变）。读写均 try/catch（safeStorage 先例），
 * 保持零依赖叶子模块（循环导入约束不变）。
 */
const STORAGE_KEY = 'loyshowdown_desktop_assistant.lineupPanelShown';

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null; // 隐私模式/存储禁用：降级内存态
  }
}

/** 内存降级态（storage 不可用时生效）。 */
let memShown = false;

/**
 * F-84（2026-10-16）· 本局「首发窗口」是否已关闭（**首个真实战斗卡推送后置位**）。
 *
 * 为什么需要：面板推送（协议即推 / 视觉链）与战斗卡推送是两条独立异步链，通道 FIFO 只保证
 * 「先发的先到」——点球即推面板先于 poller 起步（`startAssistantAutoLoopNow` 内面板推在前、
 * `poller.start()` 在后），正常时序面板先到；但「点球时名单未齐（面板被跳过）→ 战斗卡先到
 * → 名单后到触发重推」时，面板会以**不可见态**推给浮窗（阶段已 battle，`lineupShowing`
 * 要求 starter），而 `markLineupPanelShownForThisSession()` 已置位 ⇒ 视觉链整体让位、
 * 本局面板永久不可达（2026-10-16 实机批根因之一：面板不显示但已被标记「已交付」；
 * 实机日志 17:24:51「首发识别跳过：本局首发面板已推送（门禁）」即此）。
 * 语义：**本局出过真实战斗卡 ⇒ 首发窗口结束**，面板不再新开（已在屏面板的名单更新重推
 * 不受影响，见 `repushLineupProtocolNames` 的可见性判据 `getLastLineupPanelAt() > 0`）。
 *
 * 置位单点 = 主窗桥 `pushBattleState`（唯一真实卡推送漏斗；边界清屏走 hide 通道，不经本函数）；
 * 复位 = `resetLineupPanelGate`（与新局 0x3bc / 结算 / 停止边界同源）。
 */
let panelWindowClosed = false;

/** 本局是否已推送过首发 result 面板。 */
export function isLineupPanelShownForThisSession(): boolean {
  const s = storage();
  if (!s) return memShown;
  try {
    return s.getItem(STORAGE_KEY) === '1';
  } catch {
    return memShown;
  }
}

/** 推送首发 result 面板前置位（幂等；须在 `showLineupPanel` 之前调用）。 */
export function markLineupPanelShownForThisSession(): void {
  memShown = true;
  const s = storage();
  if (!s) return;
  try {
    s.setItem(STORAGE_KEY, '1');
  } catch {
    /* 存储写失败：内存态已置位，本上下文行为不变 */
  }
}

/** 复位门禁（结算场景 / 新对局边界 / 循环启停）。 */
export function resetLineupPanelGate(): void {
  memShown = false;
  panelWindowClosed = false; // F-84：首发窗口随边界重开（与一次性门禁同源复位）
  const s = storage();
  if (!s) return;
  try {
    s.removeItem(STORAGE_KEY);
  } catch {
    /* 存储写失败：内存态已复位 */
  }
}

/** 关闭本局首发窗口（F-84：首个真实战斗卡推送后调用；幂等）。 */
export function closeLineupPanelWindow(): void {
  panelWindowClosed = true;
}

/** 本局首发窗口是否已关闭（面板不再新开）。 */
export function isLineupPanelWindowClosed(): boolean {
  return panelWindowClosed;
}


// ── V23：最近一次首发面板载荷（手动链/自动链共用；白名单后到重推用） ──────────

/** 最近一次成功推送的首发面板 JSON（null = 本局未推送）。 */
let lastLineupPanelJson: string | null = null;

/** 登记（两条推送链各自推送后调用）。 */
export function setLastLineupPanelJson(json: string): void {
  lastLineupPanelJson = json;
}

/** 读取（重推订阅用）。 */
export function getLastLineupPanelJson(): string | null {
  return lastLineupPanelJson;
}

/** 会话边界清空（本局结束/新局）。 */
export function clearLastLineupPanelJson(): void {
  lastLineupPanelJson = null;
}
