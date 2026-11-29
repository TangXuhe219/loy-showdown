/**
 * 悬浮助手 · 截图捕获 Hook（W7/E2）。
 *
 * 统一两条捕获路径的 UI 反馈：
 * - 手动：调 capture_target_window（Rust 复用 capture_window 同一管道）
 * - 热键：监听 Rust `loy:assistant:capture` / `capture-error` 广播（ADR-018 一键截图）
 * 成功/失败均经 useToast 提示；结果交调用方渲染（lastCapture / onCaptured）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listen } from '@tauri-apps/api/event';
import { useToast } from '@loyshowdown/shared-ui';
import {
  EV_ASSISTANT_CAPTURE,
  EV_ASSISTANT_CAPTURE_ERROR,
  captureTargetWindow,
  getTargetProcessName,
  isTauri,
  type WindowCapture,
} from '@/lib/assistantCapture';

export function useAssistantCapture(onCaptured?: (cap: WindowCapture) => void) {
  const { toast } = useToast();
  const { t } = useTranslation();
  const [capturing, setCapturing] = useState(false);
  const [lastCapture, setLastCapture] = useState<WindowCapture | null>(null);

  // 回调经 ref 透传，避免监听器因调用方闭包变化反复重挂
  const capturedRef = useRef(onCaptured);
  capturedRef.current = onCaptured;

  const report = useCallback(
    (cap: WindowCapture | null, errMessage?: string) => {
      if (cap) {
        setLastCapture(cap);
        capturedRef.current?.(cap);
        toast(t('win_assistant_capture_ok', { title: cap.title }), 'success');
      } else {
        toast(t('win_assistant_capture_fail', { message: errMessage ?? '' }), 'error');
      }
    },
    [t, toast],
  );

  /** 手动截取目标窗口（进程名读 localStorage 配置，默认 NRC-Win64-Shipping） */
  const capture = useCallback(async () => {
    if (capturing) return;
    setCapturing(true);
    try {
      const cap = await captureTargetWindow(getTargetProcessName());
      report(cap);
    } catch (e) {
      report(null, String(e));
    } finally {
      setCapturing(false);
    }
  }, [capturing, report]);

  /** 外部捕获结果并入同一渲染管线（如整屏截图 capture_screen 直调方） */
  const applyCapture = useCallback((cap: WindowCapture) => report(cap), [report]);

  // 热键路径：Rust 触发的截图广播同样进本 Hook（成功/失败提示 + 结果渲染）
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const unlistens: Array<() => void> = [];
    const reg = async () => {
      const unOk = await listen<WindowCapture>(EV_ASSISTANT_CAPTURE, (e) => report(e.payload));
      const unErr = await listen<{ message: string }>(EV_ASSISTANT_CAPTURE_ERROR, (e) =>
        report(null, e.payload?.message),
      );
      if (disposed) {
        unOk();
        unErr();
      } else {
        unlistens.push(unOk, unErr);
      }
    };
    void reg();
    return () => {
      disposed = true;
      unlistens.forEach((u) => u());
    };
  }, [report]);

  return { capturing, lastCapture, capture, applyCapture };
}
