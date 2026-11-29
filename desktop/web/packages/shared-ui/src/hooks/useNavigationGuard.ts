/**
 * useNavigationGuard — 浏览器返回键拦截守卫（对齐 Flutter PopScope）。
 *
 * 参考形态：
 * - team_edit_page.dart:262-276：新建未保存返回→自动存草稿；保存过返回→清草稿；保存中(canPop)放行
 * - ai_battle_matchmaking_page.dart:145-149：canPop:false，返回即取消匹配
 *
 * 实现说明（shared-ui 无 react-router 依赖，且 Web 端为声明式 BrowserRouter——
 * react-router v7 useBlocker 仅 data router 可用，故走 history popstate + 哨兵条目）：
 * - 守卫激活时 push 一条「哨兵」历史条目（URL 与当前页相同）；用户按浏览器返回
 *   只会弹出到哨兵（同 URL，页面不闪），popstate 触发 onBlocked 回调；
 * - onBlocked 拿到 confirmLeave()/stay()：confirmLeave 再 back 一次完成真正离开
 *   （Flutter「先收尾再 pop」语义）；stay 重推哨兵留在本页；
 * - 程序化导航（navigate/Link）不触发 popstate，守卫不拦截——页内按钮自带语义，
 *   与 Flutter「canPop:false 只拦系统返回，页内按钮自己 pop」一致；
 * - 程序化导航离开后哨兵条目残留栈中：模块级 skipper 监听 popstate，落到已失效
 *   哨兵时 go(-2) 连同其宿主页面条目一并跳过，用户一次返回直达真实上一页，
 *   不复活已离开的页面（也避免 cleanup 里 back() 与随后 pushState 的遍历竞态）；
 * - StrictMode 双挂载（effect→cleanup→effect 同步连跑）：cleanup 不立即注销守卫 id，
 *   而是延后一拍（setTimeout 0），若 effect 立即重入则复用既有哨兵不重复压栈。
 *
 * 已知限制：守卫页在其上再 push 更深页面后按返回，会连跳两级到守卫页的上一页
 * （残留哨兵跳过无法区分「宿主已主动离开」与「向更深页导航」）；
 * 当前两消费位（队伍编辑器/AI 匹配页）均无「编辑中再深入子页」形态。
 */

import { useEffect, useRef } from 'react';

/** 哨兵 state 标记键 */
const GUARD_FLAG = '__loyNavGuardId';

/** 存活的守卫实例 id（skipper 据此区分「现役哨兵」与「残留哨兵」） */
const activeGuardIds = new Set<number>();
let guardSeq = 0;
let skipperInstalled = false;

/** 模块级一次性 skipper：popstate 落到已失效守卫的哨兵条目时，连跳两级。 */
function installSentinelSkipper(): void {
  if (skipperInstalled || typeof window === 'undefined') return;
  skipperInstalled = true;
  window.addEventListener('popstate', (e: PopStateEvent) => {
    const id = (e.state as Record<string, unknown> | null)?.[GUARD_FLAG];
    if (typeof id === 'number' && !activeGuardIds.has(id)) {
      window.history.go(-2);
    }
  });
}

export interface NavigationGuardBlockedApi {
  /** 完成被拦截的返回（再 back 一次离开当前页；调用前先做收尾如存草稿/取消匹配） */
  confirmLeave: () => void;
  /** 留在当前页（重推哨兵，后续返回仍被拦截） */
  stay: () => void;
}

export interface UseNavigationGuardOptions {
  /** 是否拦截返回（false=放行，如保存中/匹配已结束） */
  when: boolean;
  /** 返回被拦截时的回调（同步收尾后调 confirmLeave；异步弹窗场景可先 stay 再决策） */
  onBlocked: (api: NavigationGuardBlockedApi) => void;
}

/**
 * 浏览器返回守卫。`when` 为 true 期间按浏览器返回触发 onBlocked；
 * 页内 Link/navigate 不受影响。
 */
export function useNavigationGuard({ when, onBlocked }: UseNavigationGuardOptions): void {
  // 回调经 ref 透传：onBlocked 变化不重装哨兵（避免每次渲染重压历史条目）
  const onBlockedRef = useRef(onBlocked);
  onBlockedRef.current = onBlocked;
  const settledRef = useRef(false);
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!when || typeof window === 'undefined') return;
    installSentinelSkipper();

    // 依当前历史条目状态决定哨兵处置，保证任一时刻至多一层哨兵：
    // - 现役哨兵在顶（StrictMode 立即重入）→ 复用其 id，不压栈
    // - 残留哨兵在顶（when 关-开未消费）→ replaceState 原地换新，不叠层
    // - 普通条目 → 新压一条哨兵
    const currentState = (window.history.state as Record<string, unknown> | null) ?? {};
    const currentStateId = currentState[GUARD_FLAG];
    let guardId: number;
    if (typeof currentStateId === 'number' && activeGuardIds.has(currentStateId)) {
      guardId = currentStateId;
    } else if (typeof currentStateId === 'number') {
      guardId = ++guardSeq;
      window.history.replaceState({ [GUARD_FLAG]: guardId }, '');
    } else {
      guardId = ++guardSeq;
      // 哨兵压在当前页之上：第一次返回只弹到哨兵（同 URL 不换页），交 onBlocked 处置
      window.history.pushState({ [GUARD_FLAG]: guardId }, '');
    }

    if (releaseTimerRef.current) {
      // StrictMode：cleanup 排期的注销尚未执行——撤销之，哨兵继续服役
      clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }
    activeGuardIds.add(guardId);
    settledRef.current = false;

    const handlePop = () => {
      if (settledRef.current) return;
      onBlockedRef.current({
        confirmLeave: () => {
          settledRef.current = true;
          activeGuardIds.delete(guardId);
          window.history.back();
        },
        stay: () => {
          window.history.pushState({ [GUARD_FLAG]: guardId }, '');
        },
      });
    };

    window.addEventListener('popstate', handlePop);
    return () => {
      window.removeEventListener('popstate', handlePop);
      // 不在 cleanup 里操作历史；id 延后一拍注销：StrictMode 重入时撤销，
      // 真卸载时哨兵转为残留、由 skipper 兜底跳过
      releaseTimerRef.current = setTimeout(() => {
        activeGuardIds.delete(guardId);
        releaseTimerRef.current = null;
      }, 0);
    };
  }, [when]);
}
