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
 * **Windows 桌面端的主窗与浮窗不共享 localStorage**（各自独立的 WebView2 数据目录）：桌面端
 * 写档位一律走 `desktop-app/src/lib/advisorModeHost.ts`（Rust 单源 + 广播，再把值镜像回
 * 本窗 localStorage），本模块的读点照常读 localStorage（#75）。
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

export function writeAdvisorMode(mode: AdvisorMode): void {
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
