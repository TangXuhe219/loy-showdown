/**
 * AI 军师模式三档（用户 2026-09-29 口径：设置页显式切换，浮窗联动；2026-10-04 起
 * Web 对战助手同样消费——本模块为 Web/Windows **单一共享实现**（L1-016），desktop-app
 * 经 `@web/core/advisorMode` 引用，原 `desktop-app/src/lib/advisorMode.ts` 已删除，
 * 禁止再建第二份）。
 *
 * 档位（ADR-071 D1）：
 * - 'local'  纯本地：MCTS 引擎决策，零上传（LLM 讲解区收起）——**默认档**（用户
 *   2026-12-07 裁定「默认纯小模型」，与 ADR-071 D1 一致；此前代码默认 'explain'，与 ADR 不符）；
 * - 'explain' 本地决策 + LLM 讲解：须在设置页显式选择；
 * - 'deep'   LLM 深度参与：LLM 在引擎合法动作集内选招 + 校验回落 + 偏好上报
 *   （Web 端上报服务端，2026-10-04 用户拍板修订 ADR-074 D3；Windows 浮窗维持本地
 *   JSONL 落盘）。
 *
 * 存储：localStorage 键 `assistant_advisor_mode`（canonical，设置页 / 浮窗 / Web 对战
 * 助手页同键读写；Web 端同源标签页共享）。旧键 `assistant_deep_mode`（'1'=deep）只作
 * 读取迁移与双写兼容，禁止新读点直接消费旧键。
 * **Windows 桌面端的主窗与浮窗不共享 localStorage**（各自独立的 WebView2 数据目录）：`writeAdvisorMode`
 * 写完会广播 `ADVISOR_MODE_WRITTEN_EVENT`，桌面壳各窗的根监听它并把这次写入转交 Rust 单源
 * （`desktop-app/src/lib/advisorModeHost.ts`）。所以**全仓的档位写入只有 `writeAdvisorMode` 这一个
 * 入口**，哪个窗口里的哪个组件调它都行，不必（也不许）另写一套桌面专用写法；Rust 的值镜像回本窗
 * 走 `mirrorAdvisorMode`（#75）。
 *
 * 默认规则（当前实现）：`assistant_advisor_mode` 不存在或值不是三档之一 = 用户没选过
 * ⇒ 'local'；唯一例外是旧键 `assistant_deep_mode === '1'`（三档上线前开过深度模式）
 * ⇒ 'deep'。localStorage 不可用（读取抛异常）⇒ 'local'（此时只有本机引擎能工作）。
 */
export type AdvisorMode = 'local' | 'explain' | 'deep';

const MODE_KEY = 'assistant_advisor_mode';
const LEGACY_DEEP_KEY = 'assistant_deep_mode';

export function readAdvisorMode(): AdvisorMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    if (v === 'local' || v === 'explain' || v === 'deep') return v;
    // 没选过 = 默认档 'local'（见文件头「默认规则」）；旧 deep 开关若开过则迁移为 deep 档。
    return localStorage.getItem(LEGACY_DEEP_KEY) === '1' ? 'deep' : 'local';
  } catch {
    // 存储不可用：只有本机引擎能工作
    return 'local';
  }
}

/**
 * 显式选择过的档位：三档之一，或旧深度开关为 '1'；没选过 / 存储不可用 ⇒ null。
 * 与 `readAdvisorMode` 的区别：缺省值不算「选过」。桌面端跨窗同步用它判断要不要替用户把
 * 已有的选择交给 Rust（#75）——没选过的用户不落一条记录，缺省规则改了也能跟着变。
 */
export function readExplicitAdvisorMode(): AdvisorMode | null {
  try {
    const v = localStorage.getItem(MODE_KEY);
    if (v === 'local' || v === 'explain' || v === 'deep') return v;
    return localStorage.getItem(LEGACY_DEEP_KEY) === '1' ? 'deep' : null;
  } catch {
    return null;
  }
}

/** 只写本窗存储，不广播事件。 */
function persistAdvisorMode(mode: AdvisorMode): void {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    /* 存储不可用：内存态照常生效 */
  }
  // 双写旧键（S3 前的读点/降级路径），防新旧分叉。
  try {
    localStorage.setItem(LEGACY_DEEP_KEY, mode === 'deep' ? '1' : '0');
  } catch {
    /* 同上 */
  }
}

/**
 * `writeAdvisorMode` 写完本窗存储后在 `window` 上广播的事件（`detail` = 档位）。
 * 用途只有一个：桌面壳各窗的根（`desktop-app/src/lib/advisorModeHost.ts`）监听它，把用户的直接写入
 * 转交 Rust——这样全仓的档位写点不必逐个改成桌面专用写法，新增写点也不会漏。Web 端没有监听方。
 */
export const ADVISOR_MODE_WRITTEN_EVENT = 'loy:advisor-mode-written';

/**
 * 用户切档的唯一写入口：写本窗存储并广播 `ADVISOR_MODE_WRITTEN_EVENT`。
 * 桌面端由各窗的根把这次写入转交 Rust（落盘 + 广播给全部窗口），本窗的同步读点立即生效。
 */
export function writeAdvisorMode(mode: AdvisorMode): void {
  persistAdvisorMode(mode);
  try {
    window.dispatchEvent(new CustomEvent(ADVISOR_MODE_WRITTEN_EVENT, { detail: mode }));
  } catch {
    /* 非浏览器环境（单测）：没有事件总线，存储已写完 */
  }
}

/**
 * 把 Rust 的值镜像进本窗存储：只写存储、**不**广播事件。
 * 镜像不是用户的直接操作，不能再转交回 Rust——否则会「广播 → 镜像 → 转交 → 再广播」循环。
 */
export function mirrorAdvisorMode(mode: AdvisorMode): void {
  persistAdvisorMode(mode);
}
