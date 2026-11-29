/**
 * Npcap 缺失降级提示条（2026-10-16 用户拍板「随包安装器 + 一键直接安装」方案）。
 *
 * 触发链路（A 方案，2026-10-16 用户拍板「打开应用即提示，不等降级」）：启动挂载即
 * 主动探测 `assistant_npcap_installed`（Rust 侧真加载 wpcap.dll + 符号齐全断言，比查
 * 文件存在更准）——缺失**立即**显示提示条；运行期 `degraded` status 事件
 * （`degradedReason` 含 `NPCAP_INSTALL_HINT`）作为补充触发（覆盖运行中被卸载等场景）。
 * 按钮 invoke `assistant_install_npcap` → ShellExecuteW("runas") 拉起随包安装器 GUI
 * （UAC 提权即知情确认点；勾选「WinPcap API-compatible Mode」由用户在 GUI 内完成——
 * 静默参数是禁选的，见 Rust 命令文档）。
 *
 * 恢复语义：装完 Npcap 后采集线程退避重试自动开流 → Rust 发非 degraded status 事件
 * → 本组件自动收起；「知道了」仅隐藏到本次恢复为止（再次缺失重新提醒）。
 *
 * 数据来源三路（防漏）：① 挂载时 `assistant_npcap_installed` 主动探测（权威——
 * 打开应用即知，不等流量采集失败）；② 挂载时 `assistant_protocol_capture_status` 直查
 * （启动期首个 degraded 事件可能早于本组件订阅）；③ 常驻订阅 EVENT_PROTOCOL_FEED
 * 增量更新（与 protocolFeed 接缝同一事件，多个监听器互不干扰）。
 *
 * ✅ 符合 L1-005（UI 仅渲染 + 状态在接缝）、L1-007/008（样式取 shared-ui tokens）
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { colors, spacing, borderRadius, useToast } from '@loyshowdown/shared-ui';
import { isTauri } from '../lib/assistantCapture';
import { EVENT_PROTOCOL_FEED } from '../lib/protocolFeed';

/** 本组件只消费的载荷切片（status 仅 status 类事件携带，数据帧为 undefined）。 */
interface ProtocolStatusPayload {
  status?: string;
  degradedReason?: string | null;
}

/** 降级且原因为数据组件不可用（其他降级原因如 key_missing 不弹本提示条）。
 *  2026-10-29：除「数据组件」外，补「本地回环」——驱动服务缺失时采集侧的真实降级
 *  原因是「检测到的通道全部为本地回环」，旧匹配会漏掉这条（届时只剩启动期探测兜底）。 */
function isNpcapMissing(p: ProtocolStatusPayload): boolean {
  return (
    p.status === 'degraded' &&
    typeof p.degradedReason === 'string' &&
    (p.degradedReason.includes('数据组件') || p.degradedReason.includes('本地回环'))
  );
}

export function NpcapInstallBanner() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [missing, setMissing] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);

  // 状态订阅（仅 Tauri 桌面端有采集链路）。
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    let unlisten: (() => void) | null = null;
    // ① 启动期主动探测（A 方案核心）：不等流量采集降级，打开应用即判定 Npcap 缺失。
    //    探测为权威来源——真加载 wpcap.dll + 符号断言，缺失即提示。
    void invoke<boolean>('assistant_npcap_installed')
      .then((installed) => {
        if (alive && installed === false) setMissing(true);
      })
      .catch(() => {
        // 命令不可用（非 Windows / 老版本壳）静默：退回后两路判定
      });
    // ② 初始直查：autostart 在 Rust setup 即起采，首个 degraded 事件可能早于订阅。
    //    只进不出（缺失即置位、不因非 degraded 状态抹掉①的探测结论），收起只走③恢复信号。
    void invoke<ProtocolStatusPayload>('assistant_protocol_capture_status')
      .then((s) => {
        if (alive && s && isNpcapMissing(s)) setMissing(true);
      })
      .catch(() => {
        // 查询失败（命令不可用等）静默：提示条宁缺勿误报
      });
    // ③ 事件增量：degraded+Npcap 置位；**仅 `running` 才收起**（采集线程退避重试开流成功
    //    = Npcap 已装好，恢复语义闭环）。其余状态（starting / idle / 其他降级）不动，
    //    防误抹探测结论（如 key_missing 降级不代表 Npcap 已装）。
    void listen<ProtocolStatusPayload>(EVENT_PROTOCOL_FEED, (e) => {
      const p = e.payload;
      if (!alive || typeof p?.status !== 'string') return;
      if (isNpcapMissing(p)) setMissing(true);
      else if (p.status === 'running') setMissing(false);
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  // 恢复后重置「知道了」：下次再缺时重新提醒（否则一次忽略 = 永久失明）。
  useEffect(() => {
    if (!missing) setDismissed(false);
  }, [missing]);

  const install = useCallback(async () => {
    setBusy(true);
    try {
      await invoke('assistant_install_npcap');
      // 拉起即返回（不等安装完成）；装完采集线程自动恢复，本条自动收起。
      toast(t('win_npcap_install_launched'), 'success');
      setDismissed(true);
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusy(false);
    }
  }, [t, toast]);

  if (!missing || dismissed) return null;

  return (
    <div
      data-testid="npcap_missing_banner"
      style={{
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        gap: spacing.md,
        padding: `${spacing.sm}px ${spacing.xxl}px`,
        background: colors.warningBg,
        borderBottom: `1px solid ${colors.warningBorder}`,
        fontSize: 13,
        color: colors.text,
      }}
    >
      <span style={{ flex: 1, minWidth: 0, lineHeight: 1.5 }}>
        <strong style={{ color: colors.warning }}>{t('win_npcap_missing_title')}</strong>
        <span style={{ color: colors.textSecondary, marginLeft: spacing.sm }}>
          {t('win_npcap_missing_desc')}
        </span>
      </span>
      <button
        onClick={() => void install()}
        disabled={busy}
        style={{
          flexShrink: 0,
          padding: '6px 16px',
          borderRadius: borderRadius.md,
          border: 'none',
          background: colors.primary,
          color: colors.onPrimary,
          fontSize: 13,
          fontWeight: 600,
          cursor: busy ? 'default' : 'pointer',
          opacity: busy ? 0.6 : 1,
        }}
      >
        {t('win_npcap_install_btn')}
      </button>
      <button
        onClick={() => setDismissed(true)}
        aria-label={t('win_npcap_dismiss')}
        title={t('win_npcap_dismiss')}
        style={{
          flexShrink: 0,
          width: 28,
          height: 28,
          padding: 0,
          borderRadius: borderRadius.md,
          border: 'none',
          background: 'transparent',
          color: colors.textSecondary,
          fontSize: 16,
          cursor: 'pointer',
        }}
      >
        ✕
      </button>
    </div>
  );
}
