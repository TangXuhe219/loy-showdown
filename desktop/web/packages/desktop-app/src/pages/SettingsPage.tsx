/**
 * SettingsPage 桌面端设置页（批B 对齐 Flutter settings_page.dart，2026-09-08）
 *
 * 内容（纯离线）：
 * - B1 主题三态：浅色/深色/跟随系统（themeStore preference 三态，对齐 theme_provider.dart；
 *   App.tsx 消费的 mode 为解析后值，无需改动）
 * - B3 检查更新：9E-2 接真协议（2026-09-10）——Rust check_app_update 拉服务端
 *   global_min_app_version 比对，低版本启动时另有原生强更模态（lib.rs run_startup_version_gate）
 * - B4 界面语言切换：@web/i18n useLanguage（ADR-010，与 Web 设置页同逻辑）
 * - B2 清理缓存：A15 白名单版（移植自 web SettingsPage；teams.json 为 Tauri 文件，不在 localStorage 清理范围）
 * - B5 悬浮战斗助手组：目标进程名配置（复用 W7 lib/assistantCapture.ts 互通键，
 *   保存即同步 Rust capture_window 的 process_name；热键项待悬浮窗落地，仅禁用占位）
 * - 关于 / 数据存储说明（既有）
 * - W9（设置页补全批，2026-09-08）Edit 追加：
 *   H1 服务器/网关组（gatewayConfig 相位2 配置 UI，P0 桌面在线最后一公里）/
 *   H2 账号安全（邮箱绑定，移植 web EmailBindingCard）/ H3 隐私组（hide_leaderboard +
 *   ADR-028 细粒度撤回 + 隐私政策入口）/ H4 数据分析与社区提案入口 / H5 热键行激活（替换「待开放」占位）；
 *   登录态组（H2/H3/H4）未登录整组隐藏（任务验收口径）
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens） */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { colors, spacing, typography, HarmonyCard, Modal, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { useThemeStore } from '@web/stores/themeStore';
import { ThemePickerModal } from '@web/components/ThemePickerModal';
import type { ThemePreference } from '@web/stores/themeStore';
import { useLanguage } from '@web/i18n/useLanguage';
import {
  loadHotkeySettings,
  saveHotkeySettings,
  hotkeyLabel,
  readStarterInspectScope,
  writeStarterInspectScope,
  isSampleContributionEnabled,
  setSampleContributionEnabled,
  // ADR-437：画面识别总开关（Rust 单源；关闭 = 纯协议模式，释放 WGC 采集会话）
  refreshVisionCaptureEnabled,
  setVisionCaptureEnabled,
  diagLog,
  isTauri,
  // ADR-118 D5/D6：关闭主窗行为（本地键 + Rust 同步）与开机自启（真相源=注册表）
  getCloseBehavior,
  setCloseBehavior,
  // ADR-436 D3：浮窗字号百分比（Rust 单源跨 profile 持久化 + 实时广播）
  getOverlayFontScale,
  setOverlayFontScale,
  type CloseBehavior,
  type HotkeySettings,
  type StarterInspectScope,
} from '../lib/assistantCapture';
import {
  OVERLAY_FONT_SCALE_DEFAULT,
  OVERLAY_FONT_SCALE_MAX,
  OVERLAY_FONT_SCALE_MIN,
  OVERLAY_FONT_SCALE_STEP,
  previewMainFontPx,
} from '../overlay/overlayFontScale';
// W9/H2+H3：登录态与隐私/账号数据层复用 @web（与 web SettingsPage 同源照用）
import { useAuthStore } from '@web/stores/authStore';
import { useUiPreferencesStore } from '@web/stores/uiPreferencesStore';
import { usePrivacyConsentStore } from '@web/stores/privacyConsentStore';
import { useRevokeSettingsStore, REMEMBERED_CREDENTIALS_KEY } from '@web/stores/revokeSettingsStore';
import { settingsApi } from '@web/api/settings';
import { authApi } from '@web/api/auth';
// ADR-365：一键日志包（与反馈页同源实现；桌面端打包上传，浏览器端 unsupported）
import { LogUploadError, uploadLogBundle } from '@web/api/logUpload';
// 批9C-1（2026-09-10）：清缓存 removeItem / 记住凭据清除收敛 safeStorage（对齐 @web 版 :483/:524 口径）
import { safeStorage } from '@web/utils/safeStorage';
import { invoke } from '@tauri-apps/api/core';
// ADR-182：存储位置（分类占用 / 改位置 / 分类清理 / 重启完成迁移）
import { StorageLocationCard } from '../components/StorageLocationCard';
import { getVersion } from '@tauri-apps/api/app';
import { checkAppUpdate, openReleaseDownload } from '@/lib/appUpdate';
import { readAdvisorMode, writeAdvisorMode, type AdvisorMode } from '@web/core/advisorMode';
// #75：桌面端档位的真相在 Rust（主窗 / 浮窗不共享 localStorage）。写入照常调 writeAdvisorMode
// （窗口根已把它转交 Rust），这里只负责：选中态跟随别处的改动、挂载时与 Rust 对齐一次。
import { subscribeAdvisorMode, syncAdvisorModeFromHost } from '../lib/advisorModeHost';
// ★ 2026-11-26：推断页「视角自动跟随」开关（用户口径：默认开，可关）。
import { readFocusAutoFollow, writeFocusAutoFollow } from '@web/core/overlayFocusAuto';
import { LoySwitch } from '@web/components/ui/LoySwitch';
// W4（在线对战域，相位2，2026-09-08）：战斗设置组（W2 落地后按分派 Edit 追加）
import {
  useBattleSettingsStore,
  EVENT_DISPLAY_SPEED_MILLIS,
  type EventDisplaySpeed,
} from '@web/stores/battleSettingsStore';
import {
  BASE_PERSISTED_KEY_PREFIXES,
  BASE_PERSISTED_KEYS,
  cleanRenewableCache,
  estimateUsage,
  formatBytes,
} from '@web/core/settingsStorage';
// ADR-143：对局回放（IndexedDB）空间上限/占用/清空；与 localStorage 清缓存白名单互不影响。
import { clearReplays, getReplayCapMb, getReplayUsage, setReplayCapMb } from '@web/data/replayStore';
// ADR-177 D4：记录模式（隐藏球窗 + 启动闸）；运行中禁止切换（先结束当前对局）。
import { getAssistantAutoLoopState, setAssistantRecordMode } from '../lib/assistantAutoPoller';
import { loadPanelForm, readPanelForm, readInteractModifier, subscribePanelForm, writePanelForm, writeInteractModifier, type PanelForm, type InteractModifier } from '../lib/assistantPanelForm';
// 2026-12-01（ADR-438 D1/D2）：beta 闸退役，开发者模式改由 devGate 单点（ADR-323 保留）。
import { readDevAllowed, subscribeDevAllowed } from '../lib/devGate';

/**
 * 2026-10-28 用户口径（CORR-BETA-002）：截图热键冻结退化——协议全自动采集已无需手动
 * 截图；标定走开发侧 RegionCalibratorPage（自带 capture_window，不依赖热键）。
 * 置 false 可整体恢复热键设置入口（还需同步恢复 assistantCapture 启动同步的注册调用）。
 */
const ASSISTANT_HOTKEY_FROZEN = true;

// ── B2：清缓存白名单/估算/执行单源 @web/core/settingsStorage（2026-10-02 收敛，
// 原移植自 web SettingsPage A15 的逐字副本已删）。本页只补桌面增量键：
// 'loyshowdown_desktop_assistant'（W7 悬浮助手配置）前缀 + W3 桌面网关基地址独立键。 ──
const DESKTOP_PERSISTED_KEY_PREFIXES = [...BASE_PERSISTED_KEY_PREFIXES, 'loyshowdown_desktop_assistant'];
const DESKTOP_PERSISTED_KEYS = [...BASE_PERSISTED_KEYS, 'loy_desktop_gateway_server_url'];

/** B1 主题三态选项（themeStore preference，标签复用 @web/i18n 既有键） */
const THEME_OPTIONS: Array<{ value: ThemePreference; labelKey: string; testid: string }> = [
  { value: 'light', labelKey: 'theme_light', testid: 'settings_theme_light' },
  { value: 'dark', labelKey: 'theme_dark', testid: 'settings_theme_dark' },
  { value: 'system', labelKey: 'theme_system', testid: 'settings_theme_system' },
];

export default function SettingsPage() {
  // 10C-6①（2026-09-10）：ToastProvider 已挂根（main.tsx W8 G2），原页内局部包裹是 W1 相位期
  // 「壳层未挂」兼容产物，随死注释一并清理（嵌套 Provider 会让 toast 渲染进页内，非预期层级）
  return <SettingsContent />;
}

function SettingsContent() {
  const { toast } = useToast();
  const { t, language, setLanguage } = useLanguage();
  // 技能选择分类方式（2026-10-04，与 web SettingsPage 同源 store）：learn_method / category
  const skillGroupMode = useUiPreferencesStore((s) => s.skillGroupMode);
  const setSkillGroupMode = useUiPreferencesStore((s) => s.setSkillGroupMode);
  // B1：preference 三态（light/dark/system）+ 解析后 mode（仅用于「当前生效」提示）
  const themePreference = useThemeStore((s) => s.preference);
  const setThemePreference = useThemeStore((s) => s.setPreference);
  const themeMode = useThemeStore((s) => s.mode);
  const [themePickerOpen, setThemePickerOpen] = useState(false);
  const [version, setVersion] = useState<string>('dev');
  // 悬浮助手 · AI 军师模式三档（用户 2026-09-29：设置页显式切换；canonical 键与浮窗同源）
  const [advisorMode, setAdvisorMode] = useState<AdvisorMode>(() => readAdvisorMode());
  // #75：档位真相在 Rust——挂载时对齐一次，并订阅广播（浮窗里的讲解 ⇄ 深度快捷切换、自对战页军师区的
  // 快捷切换都要回到这里的选中态）。先订阅、后同步，避免漏掉中间的广播。
  useEffect(() => {
    let alive = true;
    const un = subscribeAdvisorMode((m) => {
      if (alive) setAdvisorMode(m);
    });
    void syncAdvisorModeFromHost('main').then(() => {
      if (alive) setAdvisorMode(readAdvisorMode());
    });
    return () => {
      alive = false;
      un();
    };
  }, []);
  /** ★ 2026-11-26 用户口径：推断页视角自动跟随（默认开；关闭后保持点选，阵亡才回场上）。 */
  const [focusAuto, setFocusAuto] = useState<boolean>(() => readFocusAutoFollow());
  // B2：源占用估算（null = 未知，如 estimate API 不可用）
  const [cacheUsage, setCacheUsage] = useState<number | null>(null);
  const [cleaningCache, setCleaningCache] = useState(false);
  // ADR-365：一键日志包（设置页入口；反馈页同源，见 web-app/api/logUpload）
  const [logUploading, setLogUploading] = useState(false);
  const [logUploadId, setLogUploadId] = useState<string | null>(null);
  // ADR-143：对局回放空间（IndexedDB；默认 50MB，可配置）
  const [replayCap, setReplayCapState] = useState<number>(() => getReplayCapMb());
  const [replayUsage, setReplayUsage] = useState<{ bytes: number; count: number }>({ bytes: 0, count: 0 });
  const [replayBusy, setReplayBusy] = useState(false);
  const [replayClearOpen, setReplayClearOpen] = useState(false);
  // 2026-10-28 用户口径：用户不需要知道游戏进程名 ⇒ 设置页进程名输入已移除
  //（采集仍用 lib 内部默认值 NRC-Win64-Shipping，见 assistantCapture）。
  // ADR-438 D1（2026-12-01）：助手 = 平台能力，助手分区恒渲染（不再有内测资格门）。
  // ADR-323：开发者模式（服务端只对 admin/maintainer 置 true）。null/失败一律按未授权，
  // 两个调试入口在未授权时整行不渲染（普通用户看不到协议窗/视觉对账窗）。
  const [devAllowed, setDevAllowed] = useState<boolean | null>(readDevAllowed());
  useEffect(() => subscribeDevAllowed(setDevAllowed), []);
  // ADR-351 P1（2026-11-17）：面板样式（IA 档位）切换随 Windows A 档（5page）下线删除——
  // B（三页）为唯一档；紧凑 HUD（C）入口 = 下方「面板形态」行（assistantPanelForm 单源）。
  // 旧存储键 `loyshowdown_desktop_assistant.overlay.ia` 废弃：存量 '5page' 不再读取、不迁移。
  // ADR-177 D4：记录模式（Rust 持久化；切换立即显隐球窗 + 更新启动闸）。
  const [recordMode, setRecordModeState] = useState(false);
  const [recordModeBusy, setRecordModeBusy] = useState(false);
  // ADR-214：自动开局 / 手动开局（Rust 持久化；缺省自动。前端每次 0x3bc 现读现判，无需重启）。
  const [autoStartMode, setAutoStartModeState] = useState(true);
  // ADR-437：画面识别总开关（Rust 持久化，缺省开）——关闭 = 纯协议模式，Rust 释放 WGC
  // 采集会话（Windows 11 的黄色「正在被采集」边框消失）；协议采集/上报不受影响。
  const [visionCapture, setVisionCaptureState] = useState(true);
  const [visionCaptureBusy, setVisionCaptureBusy] = useState(false);
  /** PVE 野怪卡开关（只影响 PVE，不影响 PVP）。 */
  const [wildCardEnabled, setWildCardEnabledState] = useState(true);
  const [wildCardBusy, setWildCardBusy] = useState(false);
  const [autoStartModeBusy, setAutoStartModeBusy] = useState(false);
  // ADR-223 D1 二次修订（2026-10-30）：面板形态（'hud' 分散叠层 / 'full' 完整面板）。
  // 真相源 = Rust `assistant_mode.json`（三个 WebView2 profile 各自 localStorage 会分叉）；
  // 本页挂载先拉一次，并订阅广播（浮窗/技能池窗切档后本页即时跟随）。
  const [panelForm, setPanelFormState] = useState<PanelForm>(() => readPanelForm());
  useEffect(() => {
    let alive = true;
    void loadPanelForm().then((f) => {
      if (alive) setPanelFormState(f);
    });
    const un = subscribePanelForm((f) => setPanelFormState(f));
    return () => {
      alive = false;
      un();
    };
  }, []);
  // ADR-436 D3：浮窗字号百分比（80%~150%，默认 100%，叠加在按屏幕分辨率自适应的默认字号上）。
  const [overlayFontScale, setOverlayFontScaleState] = useState<number>(OVERLAY_FONT_SCALE_DEFAULT);
  useEffect(() => {
    let alive = true;
    void getOverlayFontScale().then((v) => {
      if (alive) setOverlayFontScaleState(v);
    });
    return () => {
      alive = false;
    };
  }, []);
  const handleOverlayFontScaleChange = useCallback((next: number) => {
    setOverlayFontScaleState(next);
    void setOverlayFontScale(next);
  }, []);

  // ADR-223：HUD 交互修饰键（按住临时接管点击；缺省 Alt）
  /** ADR-223 三次修订：原生 HUD 未开放时**整行不呈现**（用户 2026-10-30：新 UI 先不给用户）。 */
  const [hudNativeAllowed, setHudNativeAllowed] = useState(false);
  useEffect(() => {
    void invoke<boolean>('hud_native_available')
      .then((ok) => setHudNativeAllowed(ok === true))
      .catch(() => setHudNativeAllowed(false));
  }, []);
  const [interactMod, setInteractModState] = useState<InteractModifier>(() => readInteractModifier());
  const [modProbeNote, setModProbeNote] = useState('');
  const handlePickModifier = useCallback(async (v: InteractModifier) => {
    setInteractModState(v);
    writeInteractModifier(v);
    if (v === 'None') {
      setModProbeNote('已关闭按住交互（HUD 全穿透，不做任何交互）');
      return;
    }
    // 冲突探测：RegisterHotKey 试注册（仅提示，不阻止——按住式轮询本身不与应用冲突）
    try {
      const free = await invoke<boolean>('overlay_probe_modifier', { vk: v === 'Alt' ? 0x12 : v === 'Ctrl' ? 0x11 : 0x10 });
      setModProbeNote(free ? `${v} 未被其它程序占用` : `${v} 已被其它程序注册为热键，按住式交互可能受干扰（可换键）`);
    } catch {
      setModProbeNote('占用探测失败（不影响使用）');
    }
  }, []);
  const handleTogglePanelForm = useCallback(() => {
    setPanelFormState((prev) => {
      const next: PanelForm = prev === 'hud' ? 'full' : 'hud';
      writePanelForm(next, { source: 'settings-row' });
      diagLog('panel-form', `面板形态切换 → ${next}`);
      return next;
    });
  }, []);
  // ADR-086 AD-4：首发配置读取范围两档（默认 all=全部 6 只，用户 2026-10-05 拍板）。
  const [starterScope, setStarterScope] = useState<StarterInspectScope>(() => readStarterInspectScope());
  // ADR-118 D6：关闭主窗口行为（tray=最小化到托盘（默认）/ exit=退出应用）。本地键为真相源，
  // 变更即同步 Rust（on_window_event 二分消费）。
  const [closeBehavior, setCloseBehaviorState] = useState<CloseBehavior>(() => getCloseBehavior());
  // ADR-118 D5：开机自启（真相源=注册表；null = 非 Tauri 环境/读取失败——禁以假值冒充）。
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [autostartBusy, setAutostartBusy] = useState(false);
  // W4：战斗设置（允许匹配 AI / 接收对战挑战 / 事件展示速度；对齐 Android SettingsDataStore）
  const battle = useBattleSettingsStore();
  // W9（H2/H3/H4）：登录态门——账号安全/隐私/数据分析/社区提案组未登录整组隐藏
  const account = useAuthStore((s) => s.account);
  // W9（H5）：截图热键设置（读写走 W7 assistantCapture 单一真相源；变更实时重注册 Rust 热键）
  const [hotkey, setHotkey] = useState<HotkeySettings>(() => loadHotkeySettings());
  const [hotkeyBusy, setHotkeyBusy] = useState(false);
  const [hotkeyRecording, setHotkeyRecording] = useState(false);
  // 样本贡献开关（ADR-109 · 2026-10-13 用户拍板默认开；lib 层为单一真相源，
  // 此处仅 UI 镜像，切换即写 lib 键并即时生效——贡献器每次 flush 现读）。
  const [sampleContribution, setSampleContributionState] = useState(() => isSampleContributionEnabled());

  // ADR-098：视觉对账调试窗开关（可见性为准的非持久状态；切换失败 diagLog 留痕不静默吞）
  const [visionDebugVisible, setVisionDebugVisible] = useState(false);
  const [visionDebugBusy, setVisionDebugBusy] = useState(false);
  useEffect(() => {
    // ADR-323：未授权不探测（Rust 侧同样 fail-closed，这里避免无谓的失败日志）。
    if (devAllowed !== true) {
      setVisionDebugVisible(false);
      return;
    }
    let alive = true;
    invoke<boolean>('vision_debug_visible')
      .then((v) => {
        if (alive) setVisionDebugVisible(v);
      })
      .catch(() => { /* 非 Tauri 环境兜底关 */ });
    return () => {
      alive = false;
    };
  }, [devAllowed]);
  const toggleVisionDebug = async (): Promise<void> => {
    setVisionDebugBusy(true);
    try {
      if (visionDebugVisible) {
        await invoke('vision_debug_hide');
        setVisionDebugVisible(false);
      } else {
        await invoke('vision_debug_show');
        setVisionDebugVisible(true);
      }
    } catch (e) {
      diagLog('vision-debug', `对账窗切换失败：${String(e)}`);
    } finally {
      setVisionDebugBusy(false);
    }
  };

  // ADR-213：协议开发者视图开关（与视觉对账窗同口径：可见性为准、非持久、失败留痕）。
  // 主入口是全局热键 Ctrl+Shift+F12；本开关只在热键被占用/注册失败时兜底。
  const [protocolDevVisible, setProtocolDevVisible] = useState(false);
  const [protocolDevBusy, setProtocolDevBusy] = useState(false);
  useEffect(() => {
    // ADR-323：未授权不探测（Rust 侧同样 fail-closed）。
    if (devAllowed !== true) {
      setProtocolDevVisible(false);
      return;
    }
    let alive = true;
    invoke<boolean>('protocol_dev_visible')
      .then((v) => {
        if (alive) setProtocolDevVisible(v);
      })
      .catch(() => { /* 非 Tauri 环境兜底关 */ });
    return () => {
      alive = false;
    };
  }, [devAllowed]);
  const toggleProtocolDev = async (): Promise<void> => {
    setProtocolDevBusy(true);
    try {
      if (protocolDevVisible) {
        await invoke('protocol_dev_hide');
        setProtocolDevVisible(false);
      } else {
        await invoke('protocol_dev_show');
        setProtocolDevVisible(true);
      }
    } catch (e) {
      diagLog('protocol-dev', `协议开发者视图切换失败：${String(e)}`);
    } finally {
      setProtocolDevBusy(false);
    }
  };

  /** 调试窗开关行（视觉对账 ADR-098 / 协议开发者视图 ADR-213 共用同一形态，2026-10-29
      抽出——两处同构标记不复制，L2-011）。 */
  const renderDebugWindowRow = (opts: {
    icon: string;
    title: string;
    desc: string;
    testId: string;
    checked: boolean;
    busy: boolean;
    onToggle: () => void;
  }): ReactNode => (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, padding: '10px 0' }}>
      <span style={{ minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
          {opts.icon} {opts.title}
        </span>
        <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
          {opts.desc}
        </span>
      </span>
      <button
        data-testid={opts.testId}
        role="switch"
        aria-checked={opts.checked}
        disabled={opts.busy}
        onClick={opts.onToggle}
        style={{
          width: 44,
          height: 24,
          borderRadius: borderRadius.round,
          border: 'none',
          background: opts.checked ? colors.primary : colors.borderStrong,
          position: 'relative',
          cursor: opts.busy ? 'wait' : 'pointer',
          flexShrink: 0,
          opacity: opts.busy ? 0.7 : 1,
          transition: 'background 0.15s ease',
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 2,
            left: opts.checked ? 22 : 2,
            width: 20,
            height: 20,
            borderRadius: '50%',
            background: '#FFFFFF', /* @theme-fixed: 切换开关滑块（Material 开关惯例纯白，不随主题） */
            transition: 'left 0.15s ease',
          }}
        />
      </button>
    </div>
  );

  // W4：进页读取持久化战斗设置（含旧 key 迁移；存储键 loy.battle_settings.v2 在 B2 清缓存白名单 'loy.' 前缀内）
  useEffect(() => {
    battle.init(); // eslint-disable-line react-hooks/exhaustive-deps
  }, []);

  // 读取应用版本（非 Tauri 环境时失败兜底 'dev'）
  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => setVersion('dev'));
  }, []);

  // B2：进入页面估算缓存占用（对齐 Flutter cacheSizeProvider / web A15）
  useEffect(() => {
    let alive = true;
    estimateUsage().then(({ usage }) => {
      if (alive) setCacheUsage(usage);
    });
    return () => {
      alive = false;
    };
  }, []);

  // ADR-143：进入页面读取回放占用（IndexedDB 异步；失败按 0 显示，不阻断设置页）
  useEffect(() => {
    let alive = true;
    void getReplayUsage().then((usage) => {
      if (alive) setReplayUsage(usage);
    });
    return () => {
      alive = false;
    };
  }, []);

  // ADR-177 D4：读取记录模式（Rust 持久化；失败按关闭处理，不阻断设置页）。
  useEffect(() => {
    void invoke<boolean>('assistant_get_record_mode')
      .then((enabled) => {
        setRecordModeState(enabled === true);
        setAssistantRecordMode(enabled === true);
      })
      .catch(() => {});
  }, []);

  // ADR-214：读取自动开局开关（失败按缺省 true——与 Rust 缺省同口径，不把「读不到」误呈现成手动）。
  useEffect(() => {
    void invoke<boolean>('assistant_get_auto_start_mode')
      .then((enabled) => setAutoStartModeState(enabled !== false))
      .catch(() => {});
  }, []);

  // ADR-437：读取画面识别总开关（失败保持缺省 true——与 Rust 缺省同口径；
  // 保存走 setVisionCaptureEnabled，Rust 落盘 + 执行侧立即生效）。
  useEffect(() => {
    void refreshVisionCaptureEnabled().then((enabled) => setVisionCaptureState(enabled));
  }, []);


  // PVE 野怪卡开关（独立于 PVP）
  useEffect(() => {
    void invoke<boolean>('assistant_get_wild_card_enabled')
      .then((enabled) => setWildCardEnabledState(enabled !== false))
      .catch(() => {});
  }, []);

  /** B3→9E-2（2026-09-10）：检查更新接真协议——invoke check_app_update 复用启动门禁逻辑
   *  （Rust 侧拉 {gateway}/api/config 的 global_min_app_version 做 semver 比对，单一实现）。
   *  2026-09-25（ADR-069）：同时拉取 app_releases 的最新桌面版本 ⇒ 发现新版本时弹
   *  「查看更新 + 一键下载」弹窗（此前只有「请到官网下载」一句提示、没有入口）。 */
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  // 发现新版本弹窗（null = 不展示）
  const [updateInfo, setUpdateInfo] = useState<{
    localVersion: string;
    latestVersion: string;
    downloadUrl: string | null;
    releaseNotes: string | null;
    isForce: boolean;
  } | null>(null);

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      const res = await checkAppUpdate();
      if (res.error) {
        toast(t('win_settings_check_update_failed', { message: res.error }), 'error');
      } else if (!res.gatewayConfigured) {
        toast(t('win_settings_check_update_no_gateway'), 'error');
      } else if (res.hasUpdate || res.updateRequired) {
        // 发现新版本（含「低于最低版本」）⇒ 弹窗给出下载入口；无下载地址时退化为提示
        setUpdateInfo({
          localVersion: res.localVersion,
          latestVersion: res.latestVersion ?? res.minVersion,
          downloadUrl: res.latestDownloadUrl,
          releaseNotes: res.latestReleaseNotes,
          isForce: res.latestIsForce === true || res.updateRequired,
        });
      } else {
        toast(t('win_settings_check_update_done', { version: res.localVersion }), 'success');
      }
    } catch (e) {
      toast(t('win_settings_check_update_failed', { message: (e as Error).message }), 'error');
    } finally {
      setCheckingUpdate(false);
    }
  };

  /** 打开下载直链（Rust 侧已做 http(s) + 公网 host 校验；失败必须提示，避免「点了没反应」）。 */
  const handleOpenDownload = async () => {
    const url = updateInfo?.downloadUrl;
    if (!url) {
      toast(t('win_update_no_url'), 'error');
      return;
    }
    try {
      await openReleaseDownload(url);
    } catch (e) {
      toast(t('win_update_open_failed', { message: (e as Error).message }), 'error');
    }
  };

  /** B2：清理缓存（白名单保留持久化数据，仅清除白名单外的可再生缓存键）+ 释放字节反馈
   *  对齐 Flutter settings_page.dart _cleanCache：清理后提示释放的空间大小，0 视为「缓存已是最新」。
   *  teams.json（Tauri 文件）不在 localStorage 清理范围，天然不触碰；白名单外键清除后均可再生。 */
  const handleCleanCache = async () => {
    setCleaningCache(true);
    try {
      // 清理执行体单源 @web/core/settingsStorage，传入桌面增量白名单
      //（teams.json 为 Tauri 文件不在 localStorage 范围，天然不触碰）
      const { afterUsage, freed } = await cleanRenewableCache(
        DESKTOP_PERSISTED_KEY_PREFIXES,
        DESKTOP_PERSISTED_KEYS,
      );
      setCacheUsage(afterUsage);
      toast(
        freed > 0 ? t('settings_cache_freed_format', { size: formatBytes(freed) }) : t('settings_cache_up_to_date'),
        'success',
      );
    } catch (e) {
      toast(t('settings_cache_clean_failed', { message: (e as Error).message }), 'error');
    } finally {
      setCleaningCache(false);
    }
  };

  /** ADR-143：保存回放空间上限（钳制 10~2000MB）并立即按最旧淘汰，刷新占用。 */
  const handleSaveReplayCap = async () => {
    setReplayBusy(true);
    try {
      const next = await setReplayCapMb(replayCap);
      setReplayCapState(next);
      setReplayUsage(await getReplayUsage());
      toast(t('win_settings_replay_cap_saved'), 'success');
    } catch (e) {
      toast(t('settings_cache_clean_failed', { message: (e as Error).message }), 'error');
    } finally {
      setReplayBusy(false);
    }
  };

  /** ADR-143：清空全部回放（只影响回放缓存，不触碰对局记录）。 */
  const handleClearReplays = async () => {
    if (replayUsage.count === 0) return;
    setReplayClearOpen(false);
    setReplayBusy(true);
    try {
      await clearReplays();
      setReplayUsage(await getReplayUsage());
      toast(t('win_settings_replay_cleared'), 'success');
    } finally {
      setReplayBusy(false);
    }
  };

  /**
   * ADR-365：一键日志包（设置页入口）。
   * 与反馈页共用 `@web/api/logUpload`（单一实现）；失败按错误码给不同文案。
   */
  const handleUploadLogs = async () => {
    setLogUploading(true);
    setLogUploadId(null);
    try {
      const result = await uploadLogBundle({ source: 'settings' });
      setLogUploadId(result.uploadId);
      toast(t('win_settings_log_upload_ok', { id: result.uploadId }), 'success');
    } catch (e) {
      if (e instanceof LogUploadError) {
        const key =
          e.code === 'unsupported'
            ? 'feedback_log_unsupported'
            : e.code === 'not_entitled'
              ? 'feedback_log_not_entitled'
              : e.code === 'too_large'
                ? 'feedback_log_too_large'
                : 'feedback_log_failed';
        toast(key === 'feedback_log_failed' ? t(key, { message: e.detail }) : t(key), 'error');
      } else {
        toast(t('feedback_log_failed', { message: String(e) }), 'error');
      }
    } finally {
      setLogUploading(false);
    }
  };

  /** ADR-177 D4：切换记录模式（运行中禁止——先结束当前对局，避免切模式把会话打断）。 */
  const handleToggleRecordMode = async () => {
    if (getAssistantAutoLoopState().running) {
      toast(t('win_assistant_record_mode_running'), 'error');
      return;
    }
    const next = !recordMode;
    setRecordModeBusy(true);
    try {
      await invoke('assistant_set_record_mode', { enabled: next });
      setRecordModeState(next);
      setAssistantRecordMode(next);
      toast(t(next ? 'win_assistant_record_mode_on_toast' : 'win_assistant_record_mode_off_toast'), 'success');
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setRecordModeBusy(false);
    }
  };

  /**
   * ADR-437：切换画面识别总开关。
   *
   * 与记录模式不同**不做运行中拦截**：关闭时 Rust 立即释放采集会话，前端视觉链在下一拍
   * 自行停止（横幅监听 / 轮询视觉段 / 后台取样各自有闸），协议链全程无感。失败必须把
   * 错误抛给用户——静默失败会留下「设置显示已关、黄框还在」的假象（L1-019）。
   */
  const handleToggleVisionCapture = async () => {
    if (visionCaptureBusy) return;
    const next = !visionCapture;
    setVisionCaptureBusy(true);
    try {
      const actual = await setVisionCaptureEnabled(next);
      setVisionCaptureState(actual);
      diagLog('vision', `画面识别 → ${actual ? '开（读屏识别可用）' : '关（纯协议模式，采集会话已释放）'}`);
      toast(
        t(actual ? 'win_assistant_vision_capture_on_toast' : 'win_assistant_vision_capture_off_toast'),
        'success',
      );
    } catch (e) {
      toast(t('win_assistant_vision_capture_fail', { message: String(e) }), 'error');
    } finally {
      setVisionCaptureBusy(false);
    }
  };

  /**
   * ADR-214：切换自动开局 / 手动开局。
   *
   * 不限制「运行中切换」：与记录模式不同，自动开局的判定发生在**每次 0x3bc**，
   * 切到手动只影响下一局，不会打断当前会话（L1-016：判定点单一，无需同步机制）。
   */
  const handleToggleAutoStartMode = async () => {
    const next = !autoStartMode;
    setAutoStartModeBusy(true);
    try {
      await invoke('assistant_set_auto_start_mode', { enabled: next });
      setAutoStartModeState(next);
      toast(t(next ? 'win_assistant_auto_start_mode_on_toast' : 'win_assistant_auto_start_mode_off_toast'), 'success');
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setAutoStartModeBusy(false);
    }
  };

  /** PVE 野怪卡开关（只影响 PVE 野怪卡，不触碰 PVP 面板/悬浮行为）。 */
  const handleToggleWildCard = async () => {
    const next = !wildCardEnabled;
    setWildCardBusy(true);
    try {
      const actual = await invoke<boolean>('assistant_set_wild_card_enabled', { enabled: next });
      setWildCardEnabledState(actual !== false);
      toast(t(actual ? 'win_assistant_wild_card_on_toast' : 'win_assistant_wild_card_off_toast'), 'success');
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setWildCardBusy(false);
    }
  };


  /** ADR-118 D5：挂载时读注册表（真相源）校准开机自启开关；非 Tauri 环境保持 null（不渲染假态）。 */
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    void invoke<boolean>('assistant_get_autostart')
      .then((v) => {
        if (alive) setAutostart(v);
      })
      .catch(() => {
        if (alive) setAutostart(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  /** ADR-118 D6：切换关闭主窗行为（本地写入 + 直调 Rust 同步；失败仅留痕——启动同步会再对齐）。 */
  const handleCloseBehaviorChange = (v: CloseBehavior) => {
    setCloseBehavior(v);
    setCloseBehaviorState(v);
    void invoke('set_assistant_close_behavior', { behavior: v }).catch(() => {
      diagLog('settings', `关闭行为同步 Rust 失败（${v}）`);
    });
  };

  /** ADR-118 D5：切换开机自启（写注册表；返回落库实际态回写开关——注册表为唯一真相源）。 */
  const handleToggleAutostart = () => {
    if (autostart === null || autostartBusy) return;
    const next = !autostart;
    setAutostartBusy(true);
    void invoke<boolean>('assistant_set_autostart', { enabled: next })
      .then((actual) => setAutostart(actual))
      .catch((e) => {
        toast(t('win_settings_autostart_fail', { err: String(e) }), 'error');
      })
      .finally(() => setAutostartBusy(false));
  };

  /** W9/H5：热键开关（乐观更新 → Rust 实时重注册；失败回滚并提示，对齐 W7 引导页交互）。
   *  直接 invoke set_assistant_hotkey 而非 syncAssistantConfigToRust：后者按 lib 契约静默吞错，
   *  热键被占用等失败需要独立反馈（lib 层禁改，故在消费侧直调同一命令）。 */
  const toggleHotkey = async () => {
    if (hotkeyBusy) return;
    const prev = hotkey;
    const next: HotkeySettings = { ...prev, enabled: !prev.enabled };
    setHotkey(next);
    saveHotkeySettings(next);
    setHotkeyBusy(true);
    try {
      await invoke('set_assistant_hotkey', { enabled: next.enabled, modifiers: next.modifiers, key: next.key });
      toast(
        next.enabled
          ? t('win_assistant_hotkey_enabled', { hotkey: hotkeyLabel(next) })
          : t('win_assistant_hotkey_disabled'),
        'success',
      );
    } catch (e) {
      setHotkey(prev);
      saveHotkeySettings(prev);
      toast(t('win_assistant_hotkey_fail', { message: String(e) }), 'error');
    } finally {
      setHotkeyBusy(false);
    }
  };

  /** W9/H5：录制组合保存（同开关语义；Rust 契约 = ≥1 修饰键 + 单个字母数字主键，见 assistant_overlay.rs） */
  const saveHotkeyCombo = async (next: HotkeySettings) => {
    setHotkeyRecording(false);
    if (hotkeyBusy) return;
    const prev = hotkey;
    setHotkey(next);
    saveHotkeySettings(next);
    setHotkeyBusy(true);
    try {
      await invoke('set_assistant_hotkey', { enabled: next.enabled, modifiers: next.modifiers, key: next.key });
      toast(t('win_assistant_hotkey_enabled', { hotkey: hotkeyLabel(next) }), 'success');
    } catch (e) {
      setHotkey(prev);
      saveHotkeySettings(prev);
      toast(t('win_assistant_hotkey_fail', { message: String(e) }), 'error');
    } finally {
      setHotkeyBusy(false);
    }
  };

  /** B2：缓存占用副标题（对齐 Flutter _cacheSizeText：占用/为空/未知） */
  const cacheSizeText =
    cacheUsage == null
      ? t('settings_cache_unknown')
      : cacheUsage <= 0
        ? t('settings_cache_empty')
        : t('settings_cache_usage_format', { size: formatBytes(cacheUsage) });

  return (
    <div style={{ padding: spacing.xl, maxWidth: 840, margin: '0 auto' }}>
      <h1 style={{ ...typography.h2, color: colors.text, marginBottom: spacing.xl }}>{t('settings')}</h1>

      {/* ── 外观（B1 主题三态，对齐 Flutter ThemeMode 浅/深/跟随系统）── */}
      <HarmonyCard style={{ marginBottom: spacing.lg }}>
        <div style={{ padding: `${spacing.sm}px 0` }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: colors.text }}>{t('settings_theme')}</div>
          <div style={{ fontSize: 13, color: colors.textSecondary, marginTop: 2 }}>
            {t('win_settings_theme_current', {
              mode: themeMode === 'dark' ? t('theme_dark') : t('theme_light'),
            })}
            {t('win_settings_theme_persist_hint')}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            {THEME_OPTIONS.map((opt) => {
              const active = themePreference === opt.value;
              return (
                <button
                  key={opt.value}
                  data-testid={opt.testid}
                  onClick={() => setThemePreference(opt.value)}
                  style={{
                    padding: '6px 18px',
                    borderRadius: borderRadius.round,
                    border: `1px solid ${active ? colors.primary : colors.borderStrong}`,
                    background: active ? colors.primarySoft : colors.surface,
                    color: active ? colors.primary : colors.text,
                    fontSize: 13,
                    cursor: 'pointer',
                    fontFamily: "'HarmonyOS Sans','HarmonyOS Sans SC',sans-serif",
                  }}
                >
                  {t(opt.labelKey)}
                </button>
              );
            })}
          </div>
          {/* ADR-274 P1：主题包选择（与 Web 同一弹窗实现；模式三态仍走上方 chips） */}
          <button
            type="button"
            data-testid="settings_theme_packs"
            onClick={() => setThemePickerOpen(true)}
            style={{
              marginTop: 10,
              padding: '6px 16px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.borderStrong}`,
              background: colors.surface,
              color: colors.text,
              fontSize: 13,
              cursor: 'pointer',
              fontFamily: "'HarmonyOS Sans','HarmonyOS Sans SC',sans-serif",
            }}
          >
            {t('theme_picker_packs')} · {t('theme_picker_advanced')}
          </button>
        </div>
      </HarmonyCard>

      {themePickerOpen && (
        <ThemePickerModal
          value={themePreference}
          onSelect={(mode) => setThemePreference(mode)}
          onClose={() => setThemePickerOpen(false)}
        />
      )}

      {/* 服务器地址已固定（2026-10-28 用户口径：在线功能不需要配置），连通性由
          lib/serverHealth 自动检测并在壳层横幅报错——本页不再有任何网关配置/测试入口。 */}

      {/* ── 通用 AI 助手 · 模型管理入口（E-23 双入口之②；① 为会话内模型弹层底部固定按钮）。
              页面与 Web 同源（@web/pages/AiModelProfilesPage）：BYOK 档案的协议 / 端点 / 思考强度，
              API Key 由服务端加密落库、读接口只回掩码（ADR-045 AD-2）── */}
      <HarmonyCard style={{ marginBottom: spacing.lg }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, marginBottom: spacing.md }}>{t('ai_assistant_title')}</div>
        <LinkRow to="/ai-assistant/models" label={t('ai_model_manage_title')} desc={t('settings_model_manage_desc')} />
      </HarmonyCard>

      {/* ── 悬浮助手 · AI 军师模式三档（用户 2026-09-29 口径：设置页显式切换，浮窗讲解区
              实时联动；ADR-071 D1 档位。canonical 键 assistant_advisor_mode，与浮窗同源）── */}
      <HarmonyCard style={{ marginBottom: spacing.lg }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, marginBottom: spacing.xs }}>
          {t('win_settings_advisor_mode_title')}
        </div>
        <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: spacing.md }}>
          {t('win_settings_advisor_mode_desc')}
        </div>
        <div data-testid="settings_advisor_mode_group">
          {(['local', 'explain', 'deep'] as const).map((m) => (
            <label
              key={m}
              data-testid={`settings_advisor_mode_${m}`}
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 10,
                padding: '10px 0',
                borderBottom: m === 'deep' ? 'none' : `1px solid ${colors.border}`,
                cursor: 'pointer',
              }}
            >
              <input
                type="radio"
                name="advisor_mode"
                checked={advisorMode === m}
                onChange={() => {
                  // #75：窗口根已把 writeAdvisorMode 转交 Rust（落盘 + 广播给浮窗），这里照常调它即可。
                  writeAdvisorMode(m);
                  setAdvisorMode(m);
                }}
                style={{ marginTop: 3 }}
              />
              <span>
                <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
                  {t(`win_settings_advisor_mode_${m}`)}
                </span>
                <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
                  {t(`win_settings_advisor_mode_${m}_desc`)}
                </span>
              </span>
            </label>
          ))}
        </div>
      </HarmonyCard>

      {/* ── 悬浮助手 · 推断页视角（2026-11-26 用户口径：「回合推进了视角会自动切，可以在设置
              开启或关闭视角自动，默认开启」）——
              开：任一侧换人 ⇒ 选中视角回到该侧场上精灵；关：保持点选，只有被点选那只阵亡才回场上。
              键 `assistant_overlay_focus_auto`（@web/core/overlayFocusAuto 单点），主窗随 DTO 下发。 */}
      <HarmonyCard style={{ marginBottom: spacing.lg }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, marginBottom: spacing.xs }}>
          {t('win_settings_overlay_focus_auto_title')}
        </div>
        <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: spacing.md }}>
          {t('win_settings_overlay_focus_auto_desc')}
        </div>
        <div
          data-testid="settings_overlay_focus_auto_row"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.md,
            padding: '4px 0',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, color: colors.text, fontWeight: 500 }}>
              {t('win_settings_overlay_focus_auto_label')}
            </div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2, lineHeight: 1.5 }}>
              {focusAuto
                ? t('win_settings_overlay_focus_auto_on_desc')
                : t('win_settings_overlay_focus_auto_off_desc')}
            </div>
          </div>
          <LoySwitch
            checked={focusAuto}
            ariaLabel={t('win_settings_overlay_focus_auto_label')}
            testId="settings_overlay_focus_auto_switch"
            onChange={(next) => {
              writeFocusAutoFollow(next);
              setFocusAuto(next);
            }}
          />
        </div>
      </HarmonyCard>

      {/* ── 关于（B3 检查更新 + B4 界面语言 + 既有入口组）── */}
      {/* ── 样本贡献（ADR-109 · 2026-10-13 用户拍板：默认开 + 提示可关闭——不上传
              敏感信息（client_id 脱敏），开才合理；远端总闸保留，服务端可一键全关）── */}
      <HarmonyCard style={{ marginBottom: spacing.lg }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, marginBottom: spacing.xs }}>
          {t('win_settings_sample_contrib_title')}
        </div>
        <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: spacing.md }}>
          {t('win_settings_sample_contrib_desc')}
        </div>
        <div
          data-testid="settings_sample_contrib_group"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 0',
          }}
        >
          <span style={{ fontSize: 14, color: colors.text, fontWeight: 500 }}>
            {t('win_settings_sample_contrib_switch')}
          </span>
          <span style={{ display: 'flex', gap: 8 }}>
            <Chip
              active={sampleContribution}
              testid="settings_sample_contrib_on"
              onClick={() => {
                setSampleContributionEnabled(true);
                setSampleContributionState(true);
              }}
            >
              {t('win_settings_sample_contrib_on')}
            </Chip>
            <Chip
              active={!sampleContribution}
              testid="settings_sample_contrib_off"
              onClick={() => {
                setSampleContributionEnabled(false);
                setSampleContributionState(false);
              }}
            >
              {t('win_settings_sample_contrib_off')}
            </Chip>
          </span>
        </div>
      </HarmonyCard>

      <HarmonyCard style={{ marginBottom: spacing.lg }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, marginBottom: spacing.md }}>{t('about_title')}</div>
        <InfoRow label={t('win_settings_app_version')} value={version} />
        {/* B3→9E-2：手动检查更新走真协议（Rust check_app_update 门禁比对，见 handleCheckUpdate） */}
        <ActionRow
          testid="settings_check_update"
          title={t('settings_check_update')}
          desc={t('win_settings_check_update_desc')}
          actionLabel={t('settings_check_update_action')}
          onAction={handleCheckUpdate}
          disabled={checkingUpdate}
        />
        {/* 产品名属品牌常量，不键化（与 index.html title 同源） */}
        <InfoRow label={t('win_settings_app_name')} value="Loy Showdown（洛奕对战平台）" />
        {/* B4：界面语言切换（ADR-010，与 Web 设置页同逻辑：useLanguage 全局生效并持久化） */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 0',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span>
            <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
              {t('settings_language')}
            </span>
            <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
              {language === 'zh-CN' ? t('language_chinese') : t('language_english')}
            </span>
          </span>
          <span style={{ display: 'flex', gap: 8 }}>
            <Chip active={language === 'zh-CN'} testid="settings_lang_zh" onClick={() => setLanguage('zh-CN')}>
              {t('language_chinese')}
            </Chip>
            <Chip active={language !== 'zh-CN'} testid="settings_lang_en" onClick={() => setLanguage('en-US')}>
              {t('language_english')}
            </Chip>
          </span>
        </div>
        {/* 技能选择分类方式（2026-10-04）：技能选择浮层分组维度，选项文案带分组示例（用户拍板「两处都要」）。
            store 与 web 设置页/@web SkillPoolSheet 同源，桌面改这里即全局生效 */}
        <div
          style={{
            padding: '10px 0',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
            ⚔️ {t('settings_skill_group_mode')}
          </span>
          <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
            {t('settings_skill_group_mode_desc', { label: t(`settings_skill_group_mode_${skillGroupMode}`) })}
          </span>
          <span style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            {(['learn_method', 'category'] as const).map((mode) => (
              <Chip
                key={mode}
                active={skillGroupMode === mode}
                testid={`settings_skill_group_${mode}`}
                onClick={() => setSkillGroupMode(mode)}
              >
                {t(`settings_skill_group_mode_${mode}`)}
              </Chip>
            ))}
          </span>
        </div>
        {/* 2026-11-22 去重（与 Web 设置页同批）：「关于 / 公告 / 反馈」已在「我的」页
            （关于与支持 / 公告 / 反馈直达行）持有唯一入口，桌面设置不再重复挂载；
            仅保留桌面专属的数据提案入口。 */}
        <LinkRow to="/data-proposals" label={t('win_settings_link_proposals')} desc={t('win_settings_link_proposals_desc')} />
      </HarmonyCard>

      {/* ── 存储（B2 清理缓存 A15 白名单版 + 数据存储说明；teams.json 为 Tauri 文件不触碰）── */}
      <HarmonyCard style={{ marginBottom: spacing.lg }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, marginBottom: spacing.md }}>{t('win_settings_storage_title')}</div>
        <ActionRow
          testid="settings_clear_cache"
          title={t('settings_clear_cache')}
          desc={cleaningCache ? t('settings_cleaning') : cacheSizeText}
          actionLabel={t('win_settings_clean_cache_action')}
          onAction={() => void handleCleanCache()}
          disabled={cleaningCache}
        />
        {/* ADR-143：对局回放空间（IndexedDB 独立于 localStorage 清缓存白名单） */}
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: `1px solid ${colors.border}` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>{t('win_settings_replay_title')}</span>
            <span style={{ fontSize: 12, color: colors.textSecondary }}>
              {t('win_settings_replay_usage', {
                used: (replayUsage.bytes / (1024 * 1024)).toFixed(1),
                count: replayUsage.count,
              })}
            </span>
            <span style={{ flex: 1 }} />
            <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('win_settings_replay_cap_label')}</span>
            <input
              data-testid="settings_replay_cap"
              type="number"
              min={10}
              max={2000}
              value={replayCap}
              onChange={(e) => setReplayCapState(Number(e.target.value))}
              style={{
                width: 90,
                padding: '6px 8px',
                borderRadius: borderRadius.md,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.text,
                fontSize: 12,
              }}
            />
            <button
              data-testid="settings_replay_cap_save"
              onClick={() => void handleSaveReplayCap()}
              disabled={replayBusy}
              style={{
                padding: '6px 12px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.primary}`,
                background: colors.primarySoft,
                color: colors.primary,
                fontSize: 12,
                cursor: replayBusy ? 'not-allowed' : 'pointer',
              }}
            >
              {t('win_settings_replay_save')}
            </button>
            <button
              data-testid="settings_replay_clear"
              onClick={() => setReplayClearOpen(true)}
              disabled={replayBusy || replayUsage.count === 0}
              style={{
                padding: '6px 12px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.border}`,
                background: 'transparent',
                color: replayUsage.count === 0 ? colors.textTertiary : colors.error,
                fontSize: 12,
                cursor: replayBusy || replayUsage.count === 0 ? 'not-allowed' : 'pointer',
              }}
            >
              {t('win_settings_replay_clear')}
            </button>
          </div>
          <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 4, lineHeight: 1.6 }}>
            {t('win_settings_replay_desc')}
          </div>
          <Modal
            open={replayClearOpen}
            onClose={() => setReplayClearOpen(false)}
            title={t('win_settings_replay_clear')}
            maxWidth={420}
            footer={
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm }}>
                <button
                  type="button"
                  onClick={() => setReplayClearOpen(false)}
                  style={{ padding: '8px 16px', borderRadius: borderRadius.round, border: 'none', background: colors.surfaceSecondaryStrong, color: colors.textSecondary, fontSize: 13, cursor: 'pointer' }}
                >
                  {t('win_update_action_later')}
                </button>
                <button
                  type="button"
                  data-testid="settings_replay_clear_confirm"
                  onClick={() => void handleClearReplays()}
                  style={{ padding: '7px 16px', borderRadius: 999, border: 'none', background: colors.error, color: '#FFFFFF', /* @theme-fixed: 错误按钮上的固定白字 */ fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                >
                  {t('win_settings_replay_clear')}
                </button>
              </div>
            }
          >
            <div style={{ fontSize: 13, color: colors.text, lineHeight: 1.8 }}>{t('win_settings_replay_clear_confirm')}</div>
          </Modal>
        </div>
        <div style={{ fontSize: 13, color: colors.textSecondary, lineHeight: 1.8, paddingTop: 10 }}>
          {t('win_settings_storage_desc_whitelist')}
          <br />
          {t('win_settings_storage_desc_seed')}
          <br />
          {t('win_settings_storage_desc_teams')}
        </div>
        {/* ADR-182：存储位置（独立小节，与「清缓存/回放」同卡但语义分开） */}
        <div style={{ marginTop: 14, paddingTop: 12, borderTop: `1px solid ${colors.border}` }}>
          <StorageLocationCard />
          {/* ADR-365：一键日志包（排障用；与反馈页同源，上传后回显编号） */}
          <div style={{ marginTop: 14, paddingTop: 12, borderTop: `1px solid ${colors.border}` }}>
            <ActionRow
              testid="settings_log_upload"
              title={t('win_settings_log_upload')}
              desc={t('win_settings_log_upload_desc')}
              actionLabel={logUploading ? t('win_settings_log_uploading') : t('win_settings_log_upload_button')}
              onAction={() => void handleUploadLogs()}
              disabled={logUploading}
            />
            {logUploadId && (
              <div
                data-testid="settings_log_upload_id"
                style={{
                  marginTop: 8,
                  fontSize: 12,
                  color: colors.textSecondary,
                  fontFamily: 'monospace',
                  wordBreak: 'break-all',
                }}
              >
                {t('win_settings_log_upload_ok', { id: logUploadId })}
              </div>
            )}
          </div>
        </div>
      </HarmonyCard>

      {/* ── W9/H2+H3+H4 登录态组：账号安全（邮箱绑定）/ 隐私 / 数据分析与社区提案入口；
          未登录整组隐藏（桌面验收口径；web 对应节同有登录门）── */}
      {account && (
        <>
          <AccountSecurityGroup />
          <PrivacyGroup />
          <AnalyticsEntriesGroup />
        </>
      )}

      {/* ── 悬浮战斗助手（B5 目标进程名可用；W9/H5 热键行已激活）── */}
      <HarmonyCard>
        <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, marginBottom: spacing.md }}>
          {t('win_assistant_group')}
        </div>
        {/* 2026-12-01（ADR-438 D1）：beta 资格提示已移除——助手分区恒渲染、能力恒可用。 */}
        {/* 2026-10-19 用户口径：启动顺序是助手可用的前置条件（已有用户不再走首次引导，设置页也须提示）。 */}
        <div
          data-testid="assistant_launch_order_hint"
          style={{
            display: 'flex',
            gap: spacing.sm,
            marginBottom: spacing.md,
            padding: '8px 10px',
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.warningBorder}`,
            background: colors.warningBg,
            fontSize: 12,
            lineHeight: 1.6,
            color: colors.text,
          }}
        >
          <span style={{ color: colors.warning, fontWeight: 700, flexShrink: 0 }}>
            {t('win_assistant_launch_order_title')}
          </span>
          <span>{t('win_assistant_launch_order_short')}</span>
        </div>
        {/* ADR-437（2026-12-01）：画面识别总开关——关闭 = 纯协议模式。
            用户口径：既有用户问「屏幕上黄黄的框是什么」——那是 Windows 11 对「窗口正在被
            读取画面」的系统提示（不是本应用画的），关闭本项即释放采集会话，框当场消失；
            顺带作为「不依赖画面识别」能力的独立验证入口（协议链全程不受影响）。 */}
        <div
          data-testid="assistant_vision_capture_row"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.md,
            padding: '10px 0',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span style={{ minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
              {t('win_assistant_vision_capture_title')}
            </span>
            <span
              style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2, lineHeight: 1.6 }}
            >
              {t(
                visionCapture
                  ? 'win_assistant_vision_capture_desc_on'
                  : 'win_assistant_vision_capture_desc_off',
              )}
            </span>
          </span>
          <button
            data-testid="assistant_vision_capture_toggle"
            onClick={() => void handleToggleVisionCapture()}
            disabled={visionCaptureBusy}
            style={{
              padding: '6px 16px',
              borderRadius: borderRadius.round,
              border: `1px solid ${visionCapture ? colors.primary : colors.border}`,
              background: visionCapture ? colors.primarySoft : colors.surfaceSecondaryStrong,
              color: visionCapture ? colors.primary : colors.textSecondary,
              fontSize: 13,
              cursor: visionCaptureBusy ? 'not-allowed' : 'pointer',
              flexShrink: 0,
            }}
          >
            {t(
              visionCapture
                ? 'win_assistant_vision_capture_action_on'
                : 'win_assistant_vision_capture_action_off',
            )}
          </button>
        </div>
        {/* ADR-177 D4：记录模式（隐藏悬浮球 + 不启动局内识别；采集/上报照常） */}
        <div
          data-testid="assistant_record_mode_row"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.md,
            padding: '10px 0',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span style={{ minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
              {t('win_assistant_record_mode_title')}
            </span>
            <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
              {t('win_assistant_record_mode_desc')}
            </span>
          </span>
          <button
            data-testid="assistant_record_mode_toggle"
            onClick={() => void handleToggleRecordMode()}
            disabled={recordModeBusy}
            style={{
              padding: '6px 16px',
              borderRadius: borderRadius.round,
              border: `1px solid ${recordMode ? colors.success : colors.primary}`,
              background: recordMode ? colors.surfaceSecondaryStrong : colors.primarySoft,
              color: recordMode ? colors.textSecondary : colors.primary,
              fontSize: 13,
              cursor: recordModeBusy ? 'not-allowed' : 'pointer',
              flexShrink: 0,
            }}
          >
            {t(recordMode ? 'win_assistant_record_mode_off' : 'win_assistant_record_mode_on')}
          </button>
        </div>
        {/* ADR-214：自动开局 / 手动开局（0x3bc + 首发 6 只呈现后自动起会话；记录模式下不生效） */}
        <div
          data-testid="assistant_auto_start_mode_row"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.md,
            padding: '10px 0',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span style={{ minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
              {t('win_assistant_auto_start_mode_title')}
            </span>
            <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
              {t('win_assistant_auto_start_mode_desc')}
            </span>
          </span>
          <button
            data-testid="assistant_auto_start_mode_toggle"
            onClick={() => void handleToggleAutoStartMode()}
            disabled={autoStartModeBusy || recordMode}
            title={recordMode ? t('win_assistant_auto_start_mode_title') : undefined}
            style={{
              padding: '6px 16px',
              borderRadius: borderRadius.round,
              border: `1px solid ${autoStartMode && !recordMode ? colors.success : colors.primary}`,
              background: autoStartMode && !recordMode ? colors.surfaceSecondaryStrong : colors.primarySoft,
              color: autoStartMode && !recordMode ? colors.textSecondary : colors.primary,
              fontSize: 13,
              cursor: autoStartModeBusy || recordMode ? 'not-allowed' : 'pointer',
              opacity: recordMode ? 0.5 : 1,
              flexShrink: 0,
            }}
          >
            {t(autoStartMode ? 'win_assistant_auto_start_mode_off' : 'win_assistant_auto_start_mode_on')}
          </button>
        </div>
        {/* PVE 野怪卡开关（用户 2026-11-06：独立于 PVP；仿 Android 悬浮助手开关——开关影响文案）。 */}
        <div
          data-testid="assistant_wild_card_row"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.md,
            padding: '10px 0',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span style={{ minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
              {t('win_assistant_wild_card_title')} · {t(wildCardEnabled ? 'win_assistant_wild_card_state_on' : 'win_assistant_wild_card_state_off')}
            </span>
            <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
              {t(wildCardEnabled ? 'win_assistant_wild_card_desc_on' : 'win_assistant_wild_card_desc_off')}
            </span>
          </span>
          <button
            data-testid="assistant_wild_card_toggle"
            role="switch"
            aria-checked={wildCardEnabled}
            onClick={() => void handleToggleWildCard()}
            disabled={wildCardBusy}
            title={t(wildCardEnabled ? 'win_assistant_wild_card_action_off' : 'win_assistant_wild_card_action_on')}
            style={{
              width: 46,
              height: 26,
              borderRadius: 13,
              border: `1px solid ${wildCardEnabled ? colors.success : colors.border}`,
              background: wildCardEnabled ? colors.success : colors.surfaceSecondaryStrong,
              cursor: wildCardBusy ? 'not-allowed' : 'pointer',
              position: 'relative',
              flexShrink: 0,
              padding: 0,
              transition: 'background 120ms ease',
            }}
          >
            <span
              style={{
                position: 'absolute',
                top: 2,
                left: wildCardEnabled ? 22 : 2,
                width: 20,
                height: 20,
                borderRadius: 10,
                background: '#FFFFFF',
                transition: 'left 120ms ease',
              }}
            />
          </button>
        </div>
        {/* ADR-223 D1（H-P1）：面板形态两档——战场 HUD / 完整面板。
            2026-10-30 三次修订：原生 HUD 未验证通过前**整行不呈现**（hudNativeAllowed=false）。 */}
        {hudNativeAllowed && (
        <div
          data-testid="assistant_panel_form_row"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.md,
            padding: '10px 0',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span style={{ minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
              {t('win_assistant_panel_form_title')}
            </span>
            <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
              {t('win_assistant_panel_form_desc')}
            </span>
          </span>
          <button
            data-testid="assistant_panel_form_toggle"
            onClick={handleTogglePanelForm}
            style={{
              padding: '6px 16px',
              borderRadius: borderRadius.round,
              border: `1px solid ${panelForm === 'hud' ? colors.success : colors.primary}`,
              background: panelForm === 'hud' ? colors.surfaceSecondaryStrong : colors.primarySoft,
              color: panelForm === 'hud' ? colors.textSecondary : colors.primary,
              fontSize: 13,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            {t(panelForm === 'hud' ? 'win_assistant_panel_form_full' : 'win_assistant_panel_form_hud')}
          </button>
        </div>
        )}
        {/* ADR-436 D3：浮窗字号滑块 + 百分比组合（默认按当前屏幕/游戏分辨率比例自适应） */}
        <div
          data-testid="assistant_overlay_font_scale_row"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: spacing.xs,
            padding: '10px 0',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md }}>
            <span style={{ minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
                战斗浮窗字号
              </span>
              <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
                默认按屏幕分辨率自动贴合游戏字号；拖动滑块微调（主读数当前约{' '}
                {previewMainFontPx(
                  typeof window !== 'undefined' ? window.screen.height : 1080,
                  overlayFontScale,
                )}
                px），改完立即生效。
              </span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: spacing.xs, flexShrink: 0 }}>
              <span
                data-testid="assistant_overlay_font_scale_pct"
                style={{
                  minWidth: 44,
                  textAlign: 'right',
                  fontSize: 13,
                  fontWeight: 700,
                  color: colors.primary,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {overlayFontScale}%
              </span>
              {overlayFontScale !== OVERLAY_FONT_SCALE_DEFAULT && (
                <button
                  type="button"
                  data-testid="assistant_overlay_font_scale_reset"
                  onClick={() => handleOverlayFontScaleChange(OVERLAY_FONT_SCALE_DEFAULT)}
                  style={{
                    padding: '3px 10px',
                    borderRadius: borderRadius.round,
                    border: `1px solid ${colors.border}`,
                    background: colors.surfaceSecondaryStrong,
                    color: colors.textSecondary,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  重置
                </button>
              )}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
            <span style={{ fontSize: 11, color: colors.textTertiary, fontVariantNumeric: 'tabular-nums' }}>
              {OVERLAY_FONT_SCALE_MIN}%
            </span>
            <input
              type="range"
              data-testid="assistant_overlay_font_scale_slider"
              aria-label="战斗浮窗字号百分比"
              min={OVERLAY_FONT_SCALE_MIN}
              max={OVERLAY_FONT_SCALE_MAX}
              step={OVERLAY_FONT_SCALE_STEP}
              value={overlayFontScale}
              onChange={(e) => handleOverlayFontScaleChange(Number(e.target.value))}
              style={{ flex: 1, accentColor: colors.primary, cursor: 'pointer' }}
            />
            <span style={{ fontSize: 11, color: colors.textTertiary, fontVariantNumeric: 'tabular-nums' }}>
              {OVERLAY_FONT_SCALE_MAX}%
            </span>
          </div>
        </div>
        {/* ADR-223：HUD 交互修饰键——HUD 平时整窗穿透（不挡游戏点击），按住该键临时接管交互 */}
        <div
          data-testid="assistant_hud_modifier_row"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.md,
            padding: '10px 0',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span style={{ minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
              战场 HUD 交互键
            </span>
            <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
              HUD 默认整窗穿透、不挡游戏操作；按住该键时临时接管点击（滚动技能池）。
              {modProbeNote ? ` ${modProbeNote}` : ''}
            </span>
          </span>
          <span style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            {(['Alt', 'Ctrl', 'Shift', 'None'] as const).map((m) => (
              <button
                key={m}
                data-testid={`assistant_hud_modifier_${m}`}
                onClick={() => void handlePickModifier(m)}
                style={{
                  padding: '6px 12px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${interactMod === m ? colors.success : colors.primary}`,
                  background: interactMod === m ? colors.surfaceSecondaryStrong : colors.primarySoft,
                  color: interactMod === m ? colors.textSecondary : colors.primary,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                {m === 'None' ? '关闭' : m}
              </button>
            ))}
          </span>
        </div>
        {/* ADR-086 AD-4（2026-10-05）：首发配置读取范围两档。自动接管在首发面板弹出后
            每会话一次（开始/完成有浮窗提示，不碰「确认首发」）；all=全部 6 只（默认，
            阵容代入错误也能用局内真值二次纠正）；random_only=仅带问号槽（更快）。 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: spacing.md,
            padding: '10px 0',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span style={{ minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
              {t('win_settings_starter_scope_title')}
            </span>
            <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
              {t('win_settings_starter_scope_desc')}
            </span>
          </span>
          <span
            data-testid="settings_starter_scope_group"
            style={{ display: 'flex', gap: 8, flexShrink: 0 }}
          >
            {(['all', 'random_only'] as const).map((s) => (
              <Chip
                key={s}
                active={starterScope === s}
                testid={`settings_starter_scope_${s}`}
                onClick={() => {
                  writeStarterInspectScope(s);
                  setStarterScope(s);
                }}
              >
                {t(`win_settings_starter_scope_${s}`)}
              </Chip>
            ))}
          </span>
        </div>
        {/* ADR-118 D6（2026-10-15 用户拍板默认「最小化到托盘」）：关闭主窗口行为二选一。
            与托盘图标配套——托盘档下关窗进程继续（对局记录/热键不受影响），托盘是找回入口；
            退出档下关窗即 app.exit(0)（Rust 走 stop_for_exit 释放 pcap，不留采集僵尸）。 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: spacing.md,
            padding: '10px 0',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span style={{ minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
              {t('win_settings_close_behavior_title')}
            </span>
            <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
              {t('win_settings_close_behavior_desc')}
            </span>
          </span>
          <span
            data-testid="settings_close_behavior_group"
            style={{ display: 'flex', gap: 8, flexShrink: 0 }}
          >
            {(['tray', 'exit'] as const).map((v) => (
              <Chip
                key={v}
                active={closeBehavior === v}
                testid={`settings_close_behavior_${v}`}
                onClick={() => handleCloseBehaviorChange(v)}
              >
                {t(`win_settings_close_behavior_${v}`)}
              </Chip>
            ))}
          </span>
        </div>
        {/* ADR-118 D5：开机自启（真相源=注册表，与托盘右键勾选共用；autostart=null 时禁用——
            非 Tauri/读取失败不渲染假态）。 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.md,
            padding: '10px 0',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span style={{ minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
              {t('win_settings_autostart_title')}
            </span>
            <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
              {t('win_settings_autostart_desc')}
            </span>
          </span>
          <button
            data-testid="settings_autostart_toggle"
            role="switch"
            aria-checked={autostart === true}
            disabled={autostart === null || autostartBusy}
            onClick={handleToggleAutostart}
            style={{
              width: 44,
              height: 24,
              borderRadius: borderRadius.round,
              border: 'none',
              background: autostart ? colors.primary : colors.borderStrong,
              position: 'relative',
              cursor: autostart === null || autostartBusy ? 'not-allowed' : 'pointer',
              flexShrink: 0,
              opacity: autostart === null ? 0.5 : autostartBusy ? 0.7 : 1,
              transition: 'background 0.15s ease',
            }}
          >
            <span
              style={{
                position: 'absolute',
                top: 2,
                left: autostart ? 22 : 2,
                width: 20,
                height: 20,
                borderRadius: '50%',
                background: '#FFFFFF', /* @theme-fixed: 切换开关滑块（Material 开关惯例纯白，不随主题） */
                transition: 'left 0.15s ease',
              }}
            />
          </button>
        </div>
        {/* W9/H5 截图热键（原「待开放」占位激活）：开关 + 组合录制，保存实时重注册 Rust 热键
            （语义对齐 Flutter settings_page 悬浮组 Windows 分支：开关 + 快捷键组合录制行）。
            2026-10-28 用户口径（CORR-BETA-002）：热键**冻结退化**——采集已是协议全自动，
            标定由开发侧完成，保留入口只会造成「必须开启」误解；入口隐藏，启动同步也不再注册
            （见 assistantCapture.syncAssistantConfigToRust）。置 false 可整体恢复。 */}
        {!ASSISTANT_HOTKEY_FROZEN && (
          <>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.md,
            padding: '10px 0',
            borderBottom: hotkey.enabled ? `1px solid ${colors.border}` : 'none',
          }}
        >
          <span style={{ minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
              ⌨️ {t('win_assistant_hotkeys')}
            </span>
            <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
              {t('win_assistant_hotkey_toggle_desc')}
            </span>
          </span>
          <button
            data-testid="assistant_hotkey_toggle"
            role="switch"
            aria-checked={hotkey.enabled}
            disabled={hotkeyBusy}
            onClick={() => void toggleHotkey()}
            style={{
              width: 44,
              height: 24,
              borderRadius: borderRadius.round,
              border: 'none',
              background: hotkey.enabled ? colors.primary : colors.borderStrong,
              position: 'relative',
              cursor: hotkeyBusy ? 'wait' : 'pointer',
              flexShrink: 0,
              opacity: hotkeyBusy ? 0.7 : 1,
              transition: 'background 0.15s ease',
            }}
          >
            <span
              style={{
                position: 'absolute',
                top: 2,
                left: hotkey.enabled ? 22 : 2,
                width: 20,
                height: 20,
                borderRadius: '50%',
                background: '#FFFFFF', /* @theme-fixed: 切换开关滑块（Material 开关惯例纯白，不随主题） */
                transition: 'left 0.15s ease',
              }}
            />
          </button>
        </div>
        {hotkey.enabled && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, padding: '10px 0' }}>
            <span style={{ minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
                {t('win_assistant_hotkey_combo')}
              </span>
              <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
                {hotkeyLabel(hotkey)}
              </span>
            </span>
            <button
              data-testid="assistant_hotkey_record"
              onClick={() => setHotkeyRecording(true)}
              style={{
                padding: '6px 16px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.text,
                fontSize: 13,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              {t('win_assistant_hotkey_modify')}
            </button>
          </div>
        )}
          </>
        )}
        {/* ADR-323（2026-11-09）：两个调试入口仅在服务端下发 developerMode=true（admin/
            maintainer）时渲染；普通用户整行不出现，热键也不会注册。 */}
        {devAllowed === true && (
          <>
            {/* ADR-098（2026-10-11）：视觉对账调试窗——开发期人工对账（视觉原始识别值 × 协议
                同刻快照三档 diff + 横幅 OCR 原文；识别流同时落 JSONL 供离线对表）。窗口
                grant 后预建初始隐藏，此开关只做 show/hide（可见性查询为准，非持久配置）。 */}
            {renderDebugWindowRow({
              icon: '🔍',
              title: t('win_settings_vision_debug_title'),
              desc: t('win_settings_vision_debug_desc'),
              testId: 'vision_debug_toggle',
              checked: visionDebugVisible,
              busy: visionDebugBusy,
              onToggle: () => void toggleVisionDebug(),
            })}
            {/* ADR-213（2026-10-29）/ ADR-323（2026-11-09）：协议开发者视图——逐帧解码流 +
                通用字段树 + 解析状态快照 + 字段三栏对照。主入口是全局热键 Ctrl+Shift+F12；
                本开关是热键被其他程序占用时的兜底入口。 */}
            {renderDebugWindowRow({
              icon: '🧪',
              title: t('win_settings_protocol_dev_title'),
              desc: t('win_settings_protocol_dev_desc'),
              testId: 'protocol_dev_toggle',
              checked: protocolDevVisible,
              busy: protocolDevBusy,
              onToggle: () => void toggleProtocolDev(),
            })}
          </>
        )}
      </HarmonyCard>

      {/* ── W4 战斗设置（相位2，2026-09-08，W2 落地后 Edit 追加；对齐 Flutter settings_page 战斗组
          与 web SettingsPage 已验收实现）：允许匹配 AI（B8 入队 allow_ai 真实消费）/
          接收对战挑战（OnlineChannel+ChallengeToast 共用键）/ 事件展示速度（B7 三档）── */}
      <HarmonyCard>
        <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, marginBottom: spacing.md }}>
          {t('settings_battle')}
        </div>
        {([
          {
                icon: '🤖',
                title: t('settings_allow_ai'),
                desc: battle.allowAiOpponent ? t('settings_allow_ai_on') : t('settings_allow_ai_off'),
                checked: battle.allowAiOpponent,
                onChange: battle.setAllowAiOpponent,
                testId: 'settings_allow_ai',
              },
              {
                icon: '🔔',
                title: t('settings_accept_challenge'),
                desc: battle.acceptChallengeEnabled ? t('settings_challenge_on') : t('settings_challenge_off'),
                checked: battle.acceptChallengeEnabled,
                onChange: battle.setAcceptChallengeEnabled,
                testId: 'settings_accept_challenge',
              },
              {
                icon: '📝',
                title: t('settings_auto_battle_summary'),
                desc: t('settings_auto_battle_summary_desc'),
                checked: battle.autoBattleSummary,
                onChange: battle.setAutoBattleSummary,
                testId: 'settings_auto_battle_summary',
              },
        ] as Array<{ icon: string; title: string; desc: string; checked: boolean; onChange: (v: boolean) => void; testId: string }>).map(
          (row, i, arr) => (
            <div
              key={row.testId}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: spacing.md,
                padding: '10px 0',
                borderBottom: i < arr.length - 1 ? `1px solid ${colors.border}` : 'none',
              }}
            >
              <span style={{ minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
                  {row.icon} {row.title}
                </span>
                <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>{row.desc}</span>
              </span>
              <button
                data-testid={row.testId}
                role="switch"
                aria-checked={row.checked}
                onClick={() => row.onChange(!row.checked)}
                style={{
                  width: 44,
                  height: 24,
                  borderRadius: borderRadius.round,
                  border: 'none',
                  background: row.checked ? colors.primary : colors.borderStrong,
                  position: 'relative',
                  cursor: 'pointer',
                  flexShrink: 0,
                  transition: 'background 0.15s ease',
                }}
              >
                <span
                  style={{
                    position: 'absolute',
                    top: 2,
                    left: row.checked ? 22 : 2,
                    width: 20,
                    height: 20,
                    borderRadius: '50%',
                    background: '#FFFFFF', /* @theme-fixed: 切换开关滑块（Material 开关惯例纯白，不随主题） */
                    transition: 'left 0.15s ease',
                  }}
                />
              </button>
            </div>
          ),
        )}
        {/* 事件展示速度（B7 · 对齐 Flutter battle_settings_page._EventSpeedTile：TurnEventBanner 逐条展示间隔） */}
        <div style={{ paddingTop: 10 }}>
          <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
            ⚡ {t('settings_event_speed')}
          </span>
          <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
            {t('settings_event_speed_desc', { label: t(`settings_event_speed_${battle.eventDisplaySpeed}`) })}
          </span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            {(Object.keys(EVENT_DISPLAY_SPEED_MILLIS) as Array<EventDisplaySpeed>).map((sp) => (
              <button
                key={sp}
                data-testid={`settings_event_speed_${sp}`}
                onClick={() => battle.setEventDisplaySpeed(sp)}
                style={{
                  padding: '6px 14px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${battle.eventDisplaySpeed === sp ? colors.primary : colors.borderStrong}`,
                  background: battle.eventDisplaySpeed === sp ? colors.primarySoft : colors.surface,
                  color: battle.eventDisplaySpeed === sp ? colors.primary : colors.text,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                {t(`settings_event_speed_${sp}`)}
              </button>
            ))}
          </div>
        </div>
      </HarmonyCard>

      {/* W9/H5：热键录制弹层（Flutter _showHotkeyRecordDialog 桌面形态） */}
      {hotkeyRecording && (
        <HotkeyRecordDialog
          current={hotkey}
          onCancel={() => setHotkeyRecording(false)}
          onSave={(next) => void saveHotkeyCombo(next)}
        />
      )}

      {/* ADR-069：发现新版本弹窗（版本对比 + 更新说明 + 一键下载） */}
      <UpdateAvailableDialog
        info={updateInfo}
        onClose={() => setUpdateInfo(null)}
        onDownload={handleOpenDownload}
      />
    </div>
  );
}

/**
 * 「发现新版本」弹窗（ADR-069 桌面端消费）。
 *
 * 形态对齐 Android `AppUpdateDialogs`（当前版本 → 最新版本 + 更新说明 + 下载按钮），
 * 差异：桌面端不做应用内下载/静默安装，而是打开 CDN 直链由用户安装（Windows 惯例）。
 */
function UpdateAvailableDialog({
  info,
  onClose,
  onDownload,
}: {
  info: {
    localVersion: string;
    latestVersion: string;
    downloadUrl: string | null;
    releaseNotes: string | null;
    isForce: boolean;
  } | null;
  onClose: () => void;
  onDownload: () => void;
}) {
  const { t } = useLanguage();
  if (!info) return null;
  const buttonStyle = (primary: boolean) => ({
    padding: '10px 20px',
    borderRadius: borderRadius.round,
    border: 'none',
    background: primary ? colors.primary : colors.surfaceSecondaryStrong,
    color: primary ? colors.onPrimary : colors.textSecondary,
    fontSize: 14,
    fontWeight: primary ? 600 : 500,
    cursor: 'pointer',
  } as const);
  return (
    <Modal
      open
      onClose={onClose}
      title={t('win_update_found_title', { version: info.latestVersion })}
      maxWidth={460}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm }}>
          <button type="button" style={buttonStyle(false)} onClick={onClose}>
            {t('win_update_action_later')}
          </button>
          <button
            type="button"
            data-testid="win_update_download"
            style={buttonStyle(true)}
            onClick={onDownload}
          >
            {t('win_update_action_download')}
          </button>
        </div>
      }
    >
      <div style={{ fontSize: 13, color: colors.text, lineHeight: 1.9 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <span style={{ color: colors.textSecondary, minWidth: 64 }}>{t('win_update_current')}</span>
          <span>{info.localVersion}</span>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <span style={{ color: colors.textSecondary, minWidth: 64 }}>{t('win_update_latest')}</span>
          <span style={{ fontWeight: 600, color: colors.primary }}>{info.latestVersion}</span>
        </div>
      </div>
      {info.releaseNotes ? (
        <div style={{ marginTop: spacing.md }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: colors.textSecondary, marginBottom: 6 }}>
            {t('win_update_notes')}
          </div>
          <div
            style={{
              fontSize: 13,
              color: colors.text,
              lineHeight: 1.8,
              whiteSpace: 'pre-wrap',
              maxHeight: 200,
              overflowY: 'auto',
            }}
          >
            {info.releaseNotes}
          </div>
        </div>
      ) : null}
      <div style={{ marginTop: spacing.md, fontSize: 12, color: colors.textTertiary, lineHeight: 1.7 }}>
        {info.downloadUrl ? t('win_update_install_hint') : t('win_update_no_url')}
      </div>
    </Modal>
  );
}

/** 信息行（只读展示） */
function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        padding: '8px 0',
        borderBottom: `1px solid ${colors.border}`,
      }}
    >
      <span style={{ fontSize: 13, color: colors.textSecondary }}>{label}</span>
      <span style={{ fontSize: 13, color: colors.text, fontWeight: 500 }}>{value}</span>
    </div>
  );
}

/** 动作行（左标题+说明，右按钮；对齐 Flutter settings_page 检查更新/清理缓存行的桌面形态） */
function ActionRow({
  testid,
  title,
  desc,
  actionLabel,
  onAction,
  disabled,
}: {
  testid: string;
  title: string;
  desc: string;
  actionLabel: string;
  onAction: () => void;
  disabled?: boolean;
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: spacing.md,
        padding: '10px 0',
        borderBottom: `1px solid ${colors.border}`,
      }}
    >
      <span style={{ minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>{title}</span>
        <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>{desc}</span>
      </span>
      <button
        data-testid={testid}
        onClick={onAction}
        disabled={disabled}
        style={{
          padding: '6px 18px',
          borderRadius: borderRadius.round,
          border: `1px solid ${colors.border}`,
          background: colors.surface,
          color: colors.text,
          fontSize: 13,
          cursor: disabled ? 'default' : 'pointer',
          opacity: disabled ? 0.6 : 1,
          flexShrink: 0,
          fontFamily: "'HarmonyOS Sans','HarmonyOS Sans SC',sans-serif",
        }}
      >
        {actionLabel}
      </button>
    </div>
  );
}

/** 三态选择按钮（主题/语言共用形态） */
function Chip({
  active,
  onClick,
  testid,
  children,
}: {
  active: boolean;
  onClick: () => void;
  testid: string;
  children: ReactNode;
}) {
  return (
    <button
      data-testid={testid}
      onClick={onClick}
      style={{
        padding: '6px 14px',
        borderRadius: borderRadius.round,
        border: `1px solid ${active ? colors.primary : colors.borderStrong}`,
        background: active ? colors.primarySoft : colors.surface,
        color: active ? colors.primary : colors.text,
        fontSize: 12,
        cursor: 'pointer',
        fontFamily: "'HarmonyOS Sans','HarmonyOS Sans SC',sans-serif",
      }}
    >
      {children}
    </button>
  );
}

/** 入口行（左标题+说明，右箭头；对齐 Web SettingsRow 的桌面简化形态） */
function LinkRow({ to, label, desc }: { to: string; label: string; desc: string }) {
  return (
    <Link
      to={to}
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '10px 0',
        borderBottom: `1px solid ${colors.border}`,
        textDecoration: 'none',
      }}
    >
      <span>
        <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>{label}</span>
        <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>{desc}</span>
      </span>
      <span style={{ fontSize: 13, color: colors.textSecondary }}>›</span>
    </Link>
  );
}

/* ══════════════ W9 批H（2026-09-08）追加组件（设置页补全批，以下为本会话名下新增） ══════════════ */

/** 发送验证码错误映射（移植 web SettingsPage；服务端 {error} 错误，email_taken 优先） */
function sendCodeErrorMessage(e: unknown, t: (key: string) => string): string {
  const resp = (e as { response?: { data?: { error?: string }; status?: number } }).response;
  if (resp?.status === 409 || resp?.data?.error === 'email_taken') {
    return t('settings_email_taken_error');
  }
  switch (resp?.data?.error) {
    case 'rate_limited':
      return t('settings_rate_limited');
    case 'daily_limit_exceeded':
      return t('settings_daily_limit');
    case 'mail_send_failed':
      return t('settings_mail_unavailable');
    case 'invalid_email':
      return t('settings_invalid_email');
    default:
      return t('settings_code_send_failed');
  }
}

/** W9/H2 账号安全组：邮箱绑定/换绑双模式（10C-1 回灌 web SettingsPage EmailBindingCard，
 *  对齐参考端 auth_api_client.dart bindEmail/changeEmail 前置条件）。
 *  未绑定（account.email 为空）→ 绑定流：POST /auth/email/send-bind-code + /auth/email/bind；
 *  已绑定 → 换绑流：POST /auth/email/send-code{purpose:"change"} + /auth/email/change
 *  （需当前密码确认；换绑 400 不区分密码错/验证码无效，服务端同为裸 400）。组级登录门由调用方保证 */
function AccountSecurityGroup() {
  const { t } = useLanguage();
  const account = useAuthStore((s) => s.account);
  const setAccount = useAuthStore((s) => s.setAccount);
  // 已绑定邮箱 → 换绑模式（需当前密码 + 发往新邮箱的 change 验证码）
  const isChangeMode = !!account?.email;
  const [email, setEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [code, setCode] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sending, setSending] = useState(false);
  const [binding, setBinding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  // 发送冷却倒计时（setTimeout 链替代 web 的 interval，卸载自动清理）
  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const sendCode = async () => {
    const target = email.trim();
    if (!target || !target.includes('@')) {
      setError(t('settings_email_invalid'));
      return;
    }
    setSending(true);
    setError(null);
    setInfo(null);
    try {
      if (isChangeMode) {
        await authApi.sendChangeCode(target);
      } else {
        await authApi.sendBindCode(target);
      }
      setInfo(t('settings_code_sent'));
      setCountdown(60);
    } catch (e) {
      setError(sendCodeErrorMessage(e, t));
    } finally {
      setSending(false);
    }
  };

  const bind = async () => {
    const target = email.trim();
    if (!target || !code.trim()) {
      setError(t('settings_fill_email_and_code'));
      return;
    }
    if (isChangeMode && !currentPassword) {
      setError(t('settings_fill_current_password'));
      return;
    }
    setBinding(true);
    setError(null);
    try {
      if (isChangeMode) {
        // 换绑成功响应仅 {changed:true}，重新拉账号信息同步 authStore
        // （邮箱变更后「仅作者」判定等依赖它，对齐 web EmailBindingCard）
        await authApi.changeEmail(currentPassword, target, code.trim());
        const updated = await authApi.fetchMe();
        setAccount(updated);
        setCurrentPassword('');
      } else {
        const updated = await authApi.bindEmail(target, code.trim());
        setAccount(updated);
      }
      setEmail('');
      setCode('');
      setInfo(isChangeMode ? t('settings_change_success') : t('settings_bind_success'));
    } catch (e) {
      const status = (e as { response?: { status?: number } }).response?.status;
      if (isChangeMode) {
        // 换绑 400 不区分密码错/验证码无效（服务端裸 400）；409 新邮箱被占用
        setError(
          status === 400 ? t('settings_change_invalid') : status === 409 ? t('settings_email_taken') : t('settings_change_failed'),
        );
      } else {
        setError(
          status === 400 ? t('settings_code_invalid') : status === 409 ? t('settings_email_taken') : t('settings_bind_failed'),
        );
      }
    } finally {
      setBinding(false);
    }
  };

  return (
    <HarmonyCard style={{ marginBottom: spacing.lg }}>
      <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, marginBottom: spacing.md }}>
        {t('settings_account_security')}
      </div>
      <div style={{ fontSize: 13, color: colors.text, fontWeight: 500, marginBottom: 4 }}>
        {t('settings_current_email', { email: account?.email || t('settings_email_not_set') })}
      </div>
      <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 10 }}>
        {isChangeMode ? t('settings_email_change_hint') : t('settings_email_bind_hint')}
      </div>
      {isChangeMode && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
          <input
            data-testid="change_current_password_input"
            type="password"
            placeholder={t('settings_current_password_placeholder')}
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            style={{
              flex: 1,
              padding: '8px 12px',
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              fontSize: 13,
            }}
          />
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
        <input
          data-testid="bind_email_input"
          type="email"
          placeholder={t('settings_email_placeholder')}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          style={{
            flex: 1,
            padding: '8px 12px',
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.text,
            fontSize: 13,
          }}
        />
        <button
          data-testid="send_bind_code"
          onClick={() => void sendCode()}
          disabled={countdown > 0 || sending}
          style={{
            padding: '8px 14px',
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.primary}`,
            background: countdown > 0 || sending ? colors.surface : colors.primarySoft,
            color: countdown > 0 || sending ? colors.textTertiary : colors.primary,
            fontSize: 12,
            cursor: countdown > 0 || sending ? 'not-allowed' : 'pointer',
            flexShrink: 0,
            whiteSpace: 'nowrap',
          }}
        >
          {sending ? t('settings_sending') : countdown > 0 ? t('settings_resend_format', { seconds: countdown }) : t('settings_send_code')}
        </button>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          data-testid="bind_code_input"
          placeholder={t('settings_code_placeholder')}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          style={{
            flex: 1,
            padding: '8px 12px',
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.text,
            fontSize: 13,
          }}
        />
        <button
          data-testid="bind_email_submit"
          onClick={() => void bind()}
          disabled={binding}
          style={{
            padding: '8px 20px',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primary,
            color: colors.onPrimary,
            fontSize: 13,
            fontWeight: 600,
            cursor: binding ? 'default' : 'pointer',
            opacity: binding ? 0.6 : 1,
            flexShrink: 0,
          }}
        >
          {binding
            ? isChangeMode
              ? t('settings_changing')
              : t('settings_binding')
            : isChangeMode
              ? t('settings_change')
              : t('settings_bind')}
        </button>
      </div>
      {info && (
        <div data-testid="bind_info" style={{ fontSize: 12, color: colors.success, marginTop: 6 }}>
          {info}
        </div>
      )}
      {error && (
        <div data-testid="bind_error" style={{ fontSize: 12, color: colors.error, marginTop: 6 }}>
          {error}
        </div>
      )}
    </HarmonyCard>
  );
}

/** W9 开关行（H3 隐私组用；形态对齐 W4 战斗组开关行与 Flutter SwitchListTile） */
function ToggleRow({
  icon,
  title,
  subtitle,
  checked,
  onChange,
  testId,
  disabled,
}: {
  icon: string;
  title: string;
  subtitle: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  testId: string;
  disabled?: boolean;
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: spacing.md,
        padding: '10px 0',
        borderBottom: `1px solid ${colors.border}`,
      }}
    >
      <span style={{ minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 14, color: colors.text, fontWeight: 500 }}>
          {icon} {title}
        </span>
        <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>{subtitle}</span>
      </span>
      <button
        data-testid={testId}
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        style={{
          width: 44,
          height: 24,
          borderRadius: borderRadius.round,
          border: 'none',
          background: checked ? colors.primary : colors.borderStrong,
          position: 'relative',
          cursor: disabled ? 'default' : 'pointer',
          flexShrink: 0,
          transition: 'background 0.15s ease',
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 2,
            left: checked ? 22 : 2,
            width: 20,
            height: 20,
            borderRadius: '50%',
            background: '#FFFFFF', /* @theme-fixed: 切换开关滑块（Material 开关惯例纯白，不随主题） */
            transition: 'left 0.15s ease',
          }}
        />
      </button>
    </div>
  );
}

/** W9/H3 隐私组：hide_leaderboard 服务端开关 + ADR-028 细粒度撤回（记住密码/反馈截图两开关，
 *  Web 特化口径：无样本管线的「样本贡献/推送标识」不落桌面）+ ADR-027 隐私政策入口（→/privacy 文档页）。
 *  照移植 web SettingsPage:647-696；对局数据上传闸门随隐私政策同意态（fetchConsent 同步）。 */
function PrivacyGroup() {
  const { t } = useLanguage();
  const { toast } = useToast();
  const account = useAuthStore((s) => s.account);
  const [hideLeaderboard, setHideLeaderboard] = useState(false);
  const [privacyLoaded, setPrivacyLoaded] = useState(false);
  // ADR-493 D6：「上传对局总结帮助改进 AI」（opt-in，默认关；与 web SettingsPage 同口径）
  const [summaryUploadOptIn, setSummaryUploadOptIn] = useState(false);
  const [summaryUploadLoaded, setSummaryUploadLoaded] = useState(false);
  const [summaryUploadUpdating, setSummaryUploadUpdating] = useState(false);
  const { consented } = usePrivacyConsentStore();
  const revoke = useRevokeSettingsStore();

  useEffect(() => {
    revoke.init(); // eslint-disable-line react-hooks/exhaustive-deps
  }, []);

  // 登录态变化时拉取服务端隐私设置 + 同步隐私政策同意态（web 同款）
  useEffect(() => {
    if (!account) return;
    let cancelled = false;
    void usePrivacyConsentStore.getState().fetchConsent();
    settingsApi
      .getPrivacy()
      .then((res) => {
        if (cancelled) return;
        setHideLeaderboard(res.hide_leaderboard);
        setPrivacyLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setPrivacyLoaded(true); // 加载失败保持默认 false，可再次切换重试
      });
    // ADR-493 D6：对局总结上传开关（opt-in；失败保持默认关）
    settingsApi
      .getBattleSummaryUpload()
      .then((res) => {
        if (cancelled) return;
        setSummaryUploadOptIn(res.opt_in === true);
        setSummaryUploadLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setSummaryUploadLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [account]);

  /** hide_leaderboard 切换（服务端保存失败回滚，web 同款） */
  const handlePrivacyChange = async (v: boolean) => {
    setHideLeaderboard(v);
    try {
      await settingsApi.updatePrivacy(v);
    } catch {
      toast(t('settings_privacy_save_failed'), 'error');
      setHideLeaderboard(!v);
    }
  };

  /** ADR-493 D6：切换「上传对局总结帮助改进 AI」（乐观更新 + 回滚，web 同款）。 */
  const handleSummaryUploadChange = async (v: boolean) => {
    if (summaryUploadUpdating) return;
    setSummaryUploadOptIn(v);
    setSummaryUploadUpdating(true);
    try {
      await settingsApi.updateBattleSummaryUpload(v);
      toast(t('settings_training_consent_updated'), 'success');
    } catch {
      toast(t('settings_training_consent_save_failed'), 'error');
      setSummaryUploadOptIn(!v);
    } finally {
      setSummaryUploadUpdating(false);
    }
  };

  /** 细粒度撤回：记住密码关闭时清除本地记住的用户名（A4；仅存用户名，密码从不落盘） */
  const handleRememberPasswordChange = (v: boolean) => {
    revoke.setRememberPassword(v);
    if (!v) safeStorage.removeItem(REMEMBERED_CREDENTIALS_KEY);
  };

  return (
    <HarmonyCard style={{ marginBottom: spacing.lg }}>
      <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, marginBottom: spacing.md }}>
        {t('settings_privacy')}
      </div>
      <ToggleRow
        icon="🛡"
        testId="settings_hide_leaderboard"
        title={t('settings_hide_leaderboard')}
        subtitle={hideLeaderboard ? t('settings_hide_leaderboard_desc') : t('settings_hide_leaderboard_off')}
        checked={privacyLoaded && hideLeaderboard}
        onChange={(v) => void handlePrivacyChange(v)}
      />
      {/* ADR-493 D6：对局总结上传训练贡献（opt-in，默认关；上传原样、训练导出脱敏） */}
      <ToggleRow
        icon="📝"
        testId="settings_summary_upload_consent"
        title={t('settings_summary_upload_consent')}
        subtitle={t('settings_summary_upload_consent_desc')}
        checked={summaryUploadLoaded && summaryUploadOptIn}
        onChange={(v) => void handleSummaryUploadChange(v)}
        disabled={!summaryUploadLoaded || summaryUploadUpdating}
      />
      <ToggleRow
        icon="🔑"
        testId="settings_remember_password"
        title={t('settings_remember_password')}
        subtitle={t('settings_remember_password_desc')}
        checked={revoke.rememberPassword}
        onChange={handleRememberPasswordChange}
      />
      <ToggleRow
        icon="🖼"
        testId="settings_feedback_screenshot"
        title={t('settings_feedback_screenshot')}
        subtitle={t('settings_feedback_screenshot_desc')}
        checked={revoke.feedbackScreenshot}
        onChange={(v) => revoke.setFeedbackScreenshot(v)}
      />
      {/* ADR-027：隐私政策入口（跳转文档页；同意/撤回动作随文档，无显式开关） */}
      <LinkRow
        to="/privacy"
        label={t('settings_privacy_policy')}
        desc={consented ? t('privacy_consented') : t('privacy_not_consented')}
      />
    </HarmonyCard>
  );
}

/** 社区提案入口组（数据分析入口已下线：与工具页「数据 Hub」重复，ADR-241 附录）；
 *  组级登录门由调用方保证——未登录整组隐藏的桌面验收口径 */
function AnalyticsEntriesGroup() {
  const { t } = useLanguage();
  return (
    <>
      <HarmonyCard style={{ marginBottom: spacing.lg }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, marginBottom: spacing.md }}>
          {t('settings_community_proposals')}
        </div>
        <LinkRow
          to="/proposals"
          label={`📋 ${t('settings_proposal_center')}`}
          desc={t('settings_proposal_desc_login')}
        />
      </HarmonyCard>
    </>
  );
}

/** keydown code → Rust 热键契约主键（小写字母/数字/f1~f24，见 assistant_overlay.rs normalize_combo）；不可映射返回 null */
function keyFromCode(code: string): string | null {
  const fMatch = code.match(/^F([1-9]|1[0-9]|2[0-4])$/);
  if (fMatch) return code.toLowerCase();
  const keyMatch = code.match(/^Key([A-Z])$/);
  if (keyMatch) return keyMatch[1].toLowerCase();
  const digitMatch = code.match(/^Digit([0-9])$/);
  if (digitMatch) return digitMatch[1];
  return null;
}

/** W9/H5 热键录制弹层（Flutter settings_page._showHotkeyRecordDialog 桌面形态：
 *  修饰键按下即累计、非修饰键捕获为主键；可重录；保存需 ≥1 修饰键 + 主键（Rust 注册契约）） */
function HotkeyRecordDialog({
  current,
  onCancel,
  onSave,
}: {
  current: HotkeySettings;
  onCancel: () => void;
  onSave: (next: HotkeySettings) => void;
}) {
  const { t } = useLanguage();
  const [modifiers, setModifiers] = useState<string[]>(current.modifiers);
  const [mainKey, setMainKey] = useState<string | null>(current.key || null);
  const captureRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    captureRef.current?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.code === 'Escape') {
      onCancel();
      return;
    }
    const mods: string[] = [];
    if (e.ctrlKey) mods.push('ctrl');
    if (e.altKey) mods.push('alt');
    if (e.shiftKey) mods.push('shift');
    if (e.metaKey) mods.push('super');
    setModifiers(mods);
    const key = keyFromCode(e.code);
    if (key) setMainKey(key);
  };

  const canSave = mainKey != null && modifiers.length > 0;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.45)', /* @theme-fixed: 弹层遮罩（固定不透明度） */
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
      }}
      onClick={onCancel}
    >
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          padding: spacing.lg,
          width: 320,
          maxWidth: '90vw',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ fontSize: 15, fontWeight: 600, color: colors.text }}>{t('win_assistant_hotkey_record_title')}</div>
        <div
          ref={captureRef}
          tabIndex={0}
          data-testid="assistant_hotkey_capture"
          onKeyDown={handleKeyDown}
          style={{
            marginTop: 10,
            padding: '14px 12px',
            border: `1px solid ${colors.border}`,
            borderRadius: borderRadius.md,
            textAlign: 'center',
            fontSize: 16,
            fontWeight: 600,
            color: colors.text,
            outline: 'none',
            userSelect: 'none',
          }}
        >
          {mainKey ? hotkeyLabel({ enabled: true, modifiers, key: mainKey }) : '—'}
        </div>
        <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 8 }}>
          {mainKey ? t('win_assistant_hotkey_record_captured') : t('win_assistant_hotkey_record_hint')}
        </div>
        {mainKey != null && !canSave && (
          <div style={{ fontSize: 12, color: colors.error, marginTop: 4 }}>{t('win_assistant_hotkey_record_need_modifier')}</div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: spacing.md }}>
          <button
            onClick={onCancel}
            style={{
              padding: '6px 14px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            {t('win_assistant_hotkey_record_cancel')}
          </button>
          <button
            onClick={() => {
              setModifiers([]);
              setMainKey(null);
              captureRef.current?.focus();
            }}
            style={{
              padding: '6px 14px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            {t('win_assistant_hotkey_record_reset')}
          </button>
          <button
            data-testid="assistant_hotkey_save"
            disabled={!canSave}
            onClick={() => {
              if (canSave && mainKey) onSave({ ...current, modifiers, key: mainKey });
            }}
            style={{
              padding: '6px 18px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: colors.onPrimary,
              fontSize: 13,
              fontWeight: 600,
              cursor: canSave ? 'pointer' : 'default',
              opacity: canSave ? 1 : 0.5,
            }}
          >
            {t('win_assistant_hotkey_record_save')}
          </button>
        </div>
      </div>
    </div>
  );
}
