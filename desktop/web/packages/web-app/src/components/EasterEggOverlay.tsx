/**
 * 彩蛋界面（全屏覆盖层，**没有路由 / 没有地址**）—— Web 平台适配版。
 *
 * 为什么是覆盖层而不是一条路由（用户 2026-10-06 拍板「走最彻底真保护」）：
 * 路由必然有地址，有地址就能被直接输入、也能被浏览器前进/后退命中，客户端无论怎么
 * 加判断都能绕过。本组件由关于页在**服务端放行之后**就地渲染（且关于页此时不渲染
 * 自身内容），于是：① 地址栏里没有任何彩蛋地址可输；② 没有历史记录项，前进/后退
 * 回不到这里；③ 关闭即销毁，必须重新走一次服务端口令校验才能再进。
 *
 * 覆盖范围：position: fixed 铺满视口（含桌面端顶栏），自带场景底与黑化加尔水印 ——
 * 与 Android 端 EasterEggScreen（独立 Scaffold 全屏页）形态一致。
 *
 * 下载：素材**没有公开地址**了，故必须带 token 请求 /easter-egg/files/{slot}，
 * 拿到字节后本地落盘（不能再用 <a href>，否则鉴权形同虚设）。
 *
 * 退出路径只有两条：左上角「返回」按钮、Esc 键；两者都回到关于页。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens）、L1-013（IO 收敛 api 层）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Download, Sparkles } from 'lucide-react';
import { Button, colors, HarmonyCard, spacing, typography, useToast } from '@loyshowdown/shared-ui';
import { EASTER_EGG_DOWNLOADS } from '../config/easterEgg';
import { fetchEasterEggFile } from '../api/easterEgg';
import { triggerDownload } from '../utils/downloadFile';
import { GlobalBackdrop } from './GlobalBackdrop';

/** 覆盖层 z-index：低于共享 Modal(1000) / Toast(1100)，高于壳层内容与导航 */
const OVERLAY_Z_INDEX = 800;

export interface EasterEggOverlayProps {
  /** 关闭并回到关于页（本界面唯一的退出路径） */
  onClose: () => void;
}

export default function EasterEggOverlay({ onClose }: EasterEggOverlayProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  /** 正在下载的槽位（同时只允许一个下载在飞，按钮显示 loading） */
  const [downloadingSlot, setDownloadingSlot] = useState<number | null>(null);

  // Esc 退出（与共享 Modal 同语义：键盘用户不必去找按钮）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  /**
   * 下载：带 token 取回字节 → 本地落盘。
   *
   * 失败一律显式提示（不静默）——最常见的一类是 token 失效（401 已被 axios 拦截器
   * 自动刷新过一轮）或服务端未配置素材。
   */
  const handleDownload = async (slot: number, fallbackName: string) => {
    if (downloadingSlot !== null) return;
    setDownloadingSlot(slot);
    try {
      const { blob, fileName } = await fetchEasterEggFile(slot);
      const url = URL.createObjectURL(blob);
      triggerDownload(url, fileName ?? fallbackName);
      URL.revokeObjectURL(url);
    } catch {
      toast(t('easter_download_failed'), 'error');
    } finally {
      setDownloadingSlot(null);
    }
  };

  return (
    <section
      aria-label={t('easter_title')}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: OVERLAY_Z_INDEX,
        // 场景底取令牌（跟随用户明暗主题）；不透明，避免与壳层常规水印叠在一起
        background: colors.background,
        overflowY: 'auto',
      }}
    >
      {/* 背景立绘层：复用壳层同一实现，只换形态（黑化加尔） */}
      <GlobalBackdrop variant="easter" />

      <div
        style={{
          position: 'relative',
          zIndex: 1,
          padding: spacing.xl,
          maxWidth: 720,
          margin: '0 auto',
        }}
      >
        {/* ── 返回：唯一出口，回到关于页。
            本界面无地址、无历史项，所以「回到关于后想再进来」只能重新走一次服务端校验 ── */}
        <Button
          variant="ghost"
          size="sm"
          icon={<ArrowLeft size={16} />}
          onClick={onClose}
          autoFocus
          style={{ marginBottom: spacing.lg }}
        >
          {t('easter_back')}
        </Button>

        {/* ── 页头 ── */}
        <div style={{ textAlign: 'center', paddingBottom: spacing.xl }}>
          <Sparkles size={32} style={{ color: colors.accent }} aria-hidden />
          <h1 style={{ ...typography.h2, color: colors.text, margin: `${spacing.sm}px 0 ${spacing.xs}px` }}>
            {t('easter_title')}
          </h1>
          <p style={{ ...typography.bodySmall, color: colors.textSecondary, margin: 0 }}>
            {t('easter_subtitle')}
          </p>
        </div>

        {/* ── 两个下载项（数据驱动渲染，新增 / 换素材只改 config + 服务端素材目录） ── */}
        {EASTER_EGG_DOWNLOADS.map((item) => (
          <HarmonyCard key={item.id} padding="16px" style={{ marginBottom: spacing.md }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>
                  {t(item.titleKey)}
                </div>
                <div style={{ ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
                  {t(item.descKey)}
                </div>
              </div>
              <Button
                icon={<Download size={16} />}
                loading={downloadingSlot === item.slot}
                onClick={() => void handleDownload(item.slot, item.fileName)}
                data-testid={`easter_download_${item.id}`}
              >
                {t('easter_download_action')}
              </Button>
            </div>
          </HarmonyCard>
        ))}
      </div>
    </section>
  );
}
