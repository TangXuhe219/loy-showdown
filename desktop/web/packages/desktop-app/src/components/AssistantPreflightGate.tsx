/**
 * 悬浮助手环境预检（2026-10-20 用户口径：入口先检查环境，不要等进了对局发现
 * 「纯视觉」才排查；2026-10-22 用户口径：入口**常驻**在「启用悬浮战斗助手」页内，
 * 不要左下角浮按钮「一会儿显示一会儿消失」）。
 *
 * 形态：
 * - [`AssistantPreflightSection`]：内联常驻卡（状态摘要 + 检查项 + 硬问题警示），
 *   置于 onboarding 页，任何时刻可见可查；
 * - 弹窗：完整交互（一键装 Npcap / 自动检测并切换网卡 / 以管理员重启），由内联卡「详情」打开；
 * - [`AssistantPreflightGate`]：保留为路由壳（纯透传）——历史挂在 `/assistant/scan` 与
 *   `/assistant/onboarding` 两路由，浮按钮已按用户口径移除。
 *
 * 检查项：
 * - Npcap 是否安装（可一键拉起随包安装器）；
 * - 当前是否管理员（Npcap 默认只允许管理员流量采集）；
 * - 协议采集状态 / 降级原因；
 * - 当前网卡 + 帧数（多网卡/VPN/Tailscale 时可选网卡、自动探测流量）；
 * - 会话密钥 keyReady（**不作为环境就绪门槛**：游戏还没开时 key 必然缺席，
 *   该状态由 `awaitingLogin` 表出，属于「开启游戏」这一步的自动结果）；
 * - 登录顺序：采集启动时游戏已在运行 ⇒ 0x1002 登录握手已错过，需重启游戏客户端。
 *
 * 全部命令只在桌面端 Tauri 可用；Web 端直接放行（无协议采集）。
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { borderRadius, colors, spacing, typography, ConfirmModal } from '@loyshowdown/shared-ui';
import { isTauri } from '../lib/assistantCapture';
import { EVENT_PROTOCOL_FEED } from '../lib/protocolFeed';

/**
 * 预检就绪状态（2026-10-28）。
 *
 * 引导页「第 1 步 · 确认权限与环境」此前靠一个「目标进程名输入框」判完成——
 * 进程名对用户无意义（用户口径：不需要知道游戏进程名），输入框已移除。
 * 改为直接消费预检真值：数据组件已装 + 已提权 + 数据读取运行中 = 环境就绪。
 * （登录会话属于第 2 步「开启游戏」的时序要求，不参与第 1 步判定。）
 */
let preflightReady: boolean | null = null;
const preflightReadyListeners = new Set<() => void>();

function publishPreflightReady(next: boolean | null): void {
  if (next === preflightReady) return;
  preflightReady = next;
  preflightReadyListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      /* 监听器异常不影响预检主流程 */
    }
  });
}

/** 订阅预检就绪态（null = 尚未检测出结果）。 */
export function useAssistantPreflightReady(): boolean | null {
  return useSyncExternalStore(
    (cb) => {
      preflightReadyListeners.add(cb);
      return () => preflightReadyListeners.delete(cb);
    },
    () => preflightReady,
    () => preflightReady,
  );
}

interface IfaceInfo {
  name: string;
  description: string;
  loopback: boolean;
  /** Wi-Fi Direct / Hyper-V / VPN 隧道等虚拟适配器：不承载游戏流量 */
  virtual?: boolean;
  /** 可作为游戏流量通道（非 loopback、非虚拟） */
  capturable?: boolean;
  /** 持有可用 IPv4（未插网线 / 虚拟适配器通常为 false）；仅用于选道排序与诊断 */
  hasIpv4?: boolean;
}

/**
 * 上次安装/修复结果（脚本写回 `npcap_repair_result.json`，预检以 `lastRepair` 透传）。
 *
 * 为什么需要：公开版 Npcap 安装器没有静默安装，只能拉起 GUI；用户取消 / 安装失败
 * 过去在界面上与“什么都没发生”无法区分（exit=2 被当成已拉起）。现在如实回显。
 */
interface RepairResult {
  ts?: string;
  mode?: string;
  ok?: boolean;
  exitCode?: number;
  service?: string;
  physicalIfaces?: number;
  componentsRemoved?: string[];
  rebootPending?: boolean;
  message?: string;
}

interface PreflightData {
  /** 兼容旧字段：仅表示 wpcap.dll 可加载（诊断用）；就绪判定看 capability。 */
  npcapInstalled: boolean;
  /** 能力判定：ok = 服务在跑 + 有物理网卡 + 能打开；repair = 可修复；missing = 需安装。 */
  capability: 'ok' | 'repair' | 'missing';
  capabilityDetail: string;
  driverService: boolean;
  physicalIfaceCount: number;
  /** 待重启队列含“删除 npcap 驱动”的陈旧条目：重启会把已装好的驱动删掉。 */
  pendingNpcapDelete: boolean;
  lastRepair: RepairResult | null;
  elevated: boolean;
  status: string;
  degradedReason: string | null;
  ifaces: IfaceInfo[];
  selectedIface: string;
  defaultIface: string;
  /**
   * 通道不可用（虚拟/回环）时建议切换的目标：由 Rust 侧 `pick_capture_iface` 给出
   * （与起采回落同源，前端不另写启发式）。空串 = 没有可切换的物理网卡。
   */
  suggestedIface?: string;
  totalFrames: number;
  hitFrames: number;
  keyReady: boolean;
  /**
   * 已起采、只是在等游戏登录握手（`key_missing` 的预期态）。
   * 2026-10-31 用户口径：组件与网卡正常即「权限已就绪」，此状态不属于故障，
   * 也不应把「尚未捕获会话密钥（0x1002）」这种内部术语摆给用户。
   */
  awaitingLogin: boolean;
  /**
   * 本次会话曾采到过密钥、现在没有（中途丢钥/换局失效）。
   * 与 `awaitingLogin` 互斥：这是故障，必须提示重新登录，不能显示「权限已就绪」。
   */
  keyLost: boolean;
  gameRunning: boolean;
  gameRunningAtStart: boolean;
  loginOrderWarning: boolean;
  targetProcess: string;
}

interface ProbeRow {
  name: string;
  description: string;
  frames: number;
  error?: string | null;
}

function statusText(status: string): string {
  switch (status) {
    case 'running': return '读取中';
    case 'starting': return '启动中';
    case 'degraded': return '降级';
    case 'idle': return '未启动';
    default: return status || '-';
  }
}

function ifaceLabel(i: IfaceInfo): string {
  const desc = (i.description || '').trim();
  const base = desc ? `${desc}（${i.name}）` : i.name;
  // 虚拟适配器不会承载游戏流量：选中必然是「已连接但累计 0 条」（实机事故）
  return i.capturable === false ? `${base} — 虚拟，无游戏流量` : base;
}

/** 当前选中的数据通道是否可用（虚拟/回环适配器不承载游戏流量）。 */
function isChannelUsable(ifaces: IfaceInfo[], selected: string): boolean {
  const cur = ifaces.find((i) => i.name === selected);
  return !cur || (cur.capturable !== false && !cur.virtual && !cur.loopback);
}

/**
 * 检查项三态（2026-10-31 用户口径）：
 * - `ok` / `fail` = 环境门槛，必须处理；
 * - `pending` = 开启游戏后会自动完成（如游戏登录），不计入「需处理」。
 */
type CheckState = 'ok' | 'pending' | 'fail';

interface CheckRow {
  state: CheckState;
  label: string;
  detail: string;
}

function checkGlyph(state: CheckState): string {
  return state === 'ok' ? '✓' : state === 'pending' ? '○' : '!';
}

function checkColor(state: CheckState): string {
  return state === 'ok' ? colors.success : state === 'pending' ? colors.textSecondary : colors.warning;
}

/**
 * 环境预检 · 内联常驻卡（onboarding 页入口）。
 * 自持取数与弹窗；桌面端之外直接不渲染。
 */
export function AssistantPreflightSection() {
  const [detailOpen, setDetailOpen] = useState(false);
  const [data, setData] = useState<PreflightData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const [probing, setProbing] = useState(false);
  const [probeRows, setProbeRows] = useState<ProbeRow[]>([]);
  const [applying, setApplying] = useState(false);
  const [note, setNote] = useState('');

  /** 取预检快照。`silent` = 后台静默刷新（状态事件触发，不闪「检测中」）。 */
  const load = useCallback(async (opts?: { silent?: boolean }) => {
    if (!isTauri()) return;
    if (!opts?.silent) setLoading(true);
    setError('');
    try {
      const raw = await invoke<string>('assistant_protocol_preflight');
      const next = JSON.parse(raw) as PreflightData;
      setData(next);
      setSelected((prev) => prev || next.selectedIface || next.defaultIface || '');
    } catch (e) {
      setError(String(e));
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, []);

  // 挂载即检测一次（常驻卡需自证状态；不弹窗、不打扰）。
  useEffect(() => {
    if (isTauri()) void load();
  }, [load]);

  // 2026-10-31：游戏登录后采集状态会从 `degraded(key_missing)` 迁到 `running`
  // （transition_to 只在迁移时发 status 事件）。订阅后静默刷新，让「游戏登录」
  // 自动变绿、就绪横幅自动切到「数据正在读取」——否则用户会以为登录了也不生效。
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    let unlisten: (() => void) | null = null;
    void listen<{ status?: string }>(EVENT_PROTOCOL_FEED, (e) => {
      if (!alive || typeof e.payload?.status !== 'string') return;
      void load({ silent: true });
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [load]);

  /**
   * 安装 / 修复数据组件（2026-10-29 收敛为同一条流程）。
   *
   * 公开版 Npcap 安装器**不支持 /S**（OEM 才支持），且应用运行时占用 wpcap.dll。
   * 所以这一步必然：本应用退出 → 提权脚本清理旧 netcfg 组件（0x800700b7 的根因）
   * → 打开安装器向导（用户点选）→ 装完自动重开应用并做能力验证。
   * 结果由脚本写入 npcap_repair_result.json，预检以 lastRepair 回显。
   */
  const [repairConfirmOpen, setRepairConfirmOpen] = useState(false);

  const doRepairNpcap = useCallback(async () => {
    setRepairConfirmOpen(false);
    try {
      setNote(
        '正在关闭应用并打开安装向导：请勾选「WinPcap API-compatible Mode」，不要勾「仅管理员」；装完会自动重新打开并验证。',
      );
      await invoke(data?.capability === 'missing' ? 'assistant_install_npcap' : 'assistant_repair_npcap');
    } catch (e) {
      setError(String(e));
      setNote('');
    }
  }, [data?.capability]);

  const probe = useCallback(async () => {
    setProbing(true);
    setNote('正在探测各网卡 1.2 秒；建议在对局中执行。');
    try {
      const raw = await invoke<string>('assistant_protocol_probe_ifaces');
      const rows = JSON.parse(raw) as ProbeRow[];
      setProbeRows(rows);
      const best = [...rows].sort((a, b) => b.frames - a.frames)[0];
      if (best && best.frames > 0) {
        setSelected(best.name);
        setNote(`检测到数据最多的是「${best.description || best.name}」（${best.frames} 条），可点「应用通道」切换。`);
      } else {
        setNote('各网卡均未读到数据；请先进入一局真实对局再点「自动检测」。');
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setProbing(false);
    }
  }, []);

  const applyIface = useCallback(async () => {
    if (!selected) return;
    setApplying(true);
    try {
      await invoke('assistant_protocol_set_iface', { name: selected });
      setNote('已切换网卡并重启读取；请退出游戏客户端后重新登录。');
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setApplying(false);
    }
  }, [selected, load]);

  /**
   * 一键切到 Rust 侧建议的可用通道（`suggestedIface`）。
   *
   * 2026-11-03 用户反馈：自动选到虚拟网卡时，旧文案只让用户「自己去下面改选」——
   * 引导多了用户也不会做。目标通道由 `pick_capture_iface` 给出，与起采回落同源。
   */
  const fixChannel = useCallback(async () => {
    const target = data?.suggestedIface;
    if (!target) return;
    setApplying(true);
    setError('');
    try {
      await invoke('assistant_protocol_set_iface', { name: target });
      setNote(
        '已切换到可用物理网卡并重启读取；请完全退出游戏客户端后重新登录，否则本次登录的会话无法解密。',
      );
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setApplying(false);
    }
  }, [data?.suggestedIface, load]);

  const checks = useMemo<CheckRow[]>(() => {
    if (!data) return [];
    const rows: CheckRow[] = [];
    rows.push({
      state: data.capability === 'ok' ? 'ok' : 'fail',
      label: '数据组件',
      detail: data.capability === 'ok' ? '正常' : data.capabilityDetail,
    });
    // 2026-10-31 用户口径：`key_missing` 是「游戏还没开」的预期状态，不是故障。
    // 「数据读取」只判读取线程在不在；游戏登录单独一行、开启游戏后自动完成。
    const readerStarted =
      data.status === 'running' || data.awaitingLogin === true || data.keyLost === true;
    rows.push({
      state: readerStarted ? 'ok' : 'fail',
      label: '数据读取',
      detail:
        data.status === 'running'
          ? `读取中${data.totalFrames > 0 ? `（累计 ${data.totalFrames} 条）` : ''}`
          : data.awaitingLogin
            ? `已启动，等待游戏登录后自动接入${data.totalFrames > 0 ? `（累计 ${data.totalFrames} 条）` : ''}`
            : data.keyLost
              ? `读取中，但登录会话已失效（中途丢钥）${data.totalFrames > 0 ? `（累计 ${data.totalFrames} 条）` : ''}`
              : `${statusText(data.status)}${data.degradedReason ? `：${data.degradedReason}` : ''}${
                  data.totalFrames > 0 ? `（累计 ${data.totalFrames} 条）` : ''
                }`,
    });
    rows.push({
      state: data.physicalIfaceCount > 0 ? 'ok' : 'fail',
      label: '可流量采集网卡',
      detail:
        data.physicalIfaceCount === 0
          ? '枚举不到物理网卡（只剩回环）'
          : !isChannelUsable(data.ifaces, data.selectedIface)
            ? // 2026-11-03：不要写成「3 块，当前 <虚拟网卡>」——那会让人以为虚拟网卡也是可流量采集网卡之一。
              `${data.physicalIfaceCount} 块可用（当前通道不在其中，见下方通道类型）`
            : `${data.physicalIfaceCount} 块${data.selectedIface ? `，当前 ${data.selectedIface}` : ''}`,
    });
    // 游戏登录 = 第 2 步「开启游戏」的结果，不计入环境门槛：
    // 未登录（且不是启动顺序错）呈中性待完成，不再显示「尚未捕获会话密钥（0x1002）」
    // 这类内部术语（用户没有能力判断它，只会以为权限没配好）。
    rows.push({
      state: data.keyReady
        ? 'ok'
        : data.keyLost || data.loginOrderWarning
          ? 'fail'
          : 'pending',
      label: '游戏登录',
      detail: data.keyReady
        ? '已接入，对局数据可读取'
        : data.keyLost
          ? '登录会话已失效（读取中途丢钥）⇒ 请完全退出游戏客户端，保持本应用运行后重新登录'
          : data.loginOrderWarning
            ? '读取启动时游戏已在登录 ⇒ 本次登录已错过；请完全退出游戏客户端，保持本应用运行后重新登录'
            : data.awaitingLogin
              ? data.gameRunning
                ? '游戏已启动，登录后自动完成（无需操作）'
                : '开启游戏并登录后自动完成（无需操作）'
              : '数据读取启动后，开启游戏并登录即自动完成',
    });
    if (data.pendingNpcapDelete) {
      rows.push({
        state: 'fail',
        label: '待重启操作',
        detail: '检测到失败安装残留：现在重启会删除数据组件驱动，请先点「修复数据组件」',
      });
    }
    // 2026-10-30 实机：通道落在虚拟适配器（Wi-Fi Direct / Hyper-V / VPN 隧道）时，
    // 表现为「已连接但累计 0 条」且永远抓不到 0x1002 登录握手。这里直接给结论，
    // 不让用户自己猜"是不是组件没生效"。
    const curIface = data.ifaces.find((i) => i.name === data.selectedIface);
    if (curIface && (curIface.capturable === false || curIface.virtual || curIface.loopback)) {
      rows.push({
        state: 'fail',
        label: '通道类型',
        detail: `当前通道是虚拟/回环适配器（${curIface.description || curIface.name}），不承载游戏流量 —— ${
          data.suggestedIface
            ? '点「自动切换通道」改用物理网卡（以太网 / Wi-Fi）'
            : '请在下方「数据通道」里改选物理网卡（以太网 / Wi-Fi）'
        }`,
      });
    }
    return rows;
  }, [data]);

  const failCount = checks.filter((c) => c.state === 'fail').length;
  const pendingCount = checks.filter((c) => c.state === 'pending').length;

  // 环境就绪（2026-10-31 用户口径）= 组件 + 可流量采集网卡 + 数据读取已启动；
  // **不等会话密钥**——游戏还没开时 key 必然缺席，那属于第 2 步「开启游戏」。
  const environmentReady =
    data != null &&
    data.capability === 'ok' &&
    !data.pendingNpcapDelete &&
    data.physicalIfaceCount > 0 &&
    isChannelUsable(data.ifaces, data.selectedIface) &&
    (data.status === 'running' || data.awaitingLogin === true || data.keyLost === true);

  // 2026-10-29：就绪判定只看能力与读取状态；`elevated` 不再参与（AdminOnly=0 时运行
  // 不需要管理员）。安装期的一次 UAC 属于安装向导，不是运行期门槛。
  // 2026-10-31：`awaitingLogin` 不再算硬问题；启动顺序错仍必须警示。
  const hardIssue =
    data != null &&
    (data.capability !== 'ok' ||
      data.pendingNpcapDelete ||
      (data.status === 'degraded' && data.awaitingLogin !== true && data.keyLost !== true) ||
      data.loginOrderWarning ||
      data.keyLost);
  // 需要走安装/修复流程：能力不完整，或存在“重启会删驱动”的陈旧待重启条目。
  const capabilityBroken = data != null && (data.capability !== 'ok' || data.pendingNpcapDelete);

  // 把「环境就绪」真值发布给引导页第 1 步（替代原来的进程名输入框判定）。
  useEffect(() => {
    if (!data) {
      publishPreflightReady(null);
      return;
    }
    publishPreflightReady(environmentReady);
  }, [data, environmentReady]);

  // 通道不可用时的一键修复条（列表卡与弹窗共用同一段 UI，避免两处口径分叉）。
  const currentIface = data?.ifaces.find((i) => i.name === data?.selectedIface);
  const suggestedInfo = data?.ifaces.find((i) => i.name === data?.suggestedIface);
  const channelFixBanner =
    data && !isChannelUsable(data.ifaces, data.selectedIface) ? (
      <div
        data-testid="assistant_preflight_channel_fix"
        style={{
          marginTop: spacing.sm,
          padding: 10,
          borderRadius: borderRadius.md,
          background: colors.warningBg,
          border: `1px solid ${colors.warningBorder}`,
          fontSize: 12,
          lineHeight: 1.7,
        }}
      >
        <b>当前通道不可用</b>（{currentIface?.description || currentIface?.name || data.selectedIface || '未选择'}）。
        {data.suggestedIface && suggestedInfo ? (
          <>
            {' '}已检测到可用物理网卡「{suggestedInfo.description || suggestedInfo.name}」。
            <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                data-testid="assistant_preflight_fix_channel"
                onClick={() => void fixChannel()}
                disabled={applying}
                style={{ ...actionStyle, background: colors.primary, color: colors.onPrimary, borderColor: colors.primary }}
              >
                {applying ? '切换中…' : '自动切换通道'}
              </button>
              <span style={{ color: colors.textSecondary }}>
                切换会重启读取，之后需完全退出游戏再重新登录。
              </span>
            </div>
          </>
        ) : (
          <> 未找到可用的物理网卡，请在下方「数据通道」里手动选择。</>
        )}
      </div>
    ) : null;

  if (!isTauri()) return null;

  return (
    <>
      <ConfirmModal
        open={repairConfirmOpen}
        title="安装 / 修复数据组件"
        message={
          <div style={{ lineHeight: 1.8 }}>
            <div>
              本应用会先<b>完全关闭</b>，然后打开 Npcap 安装向导（公开版无静默安装，需要你点几下）。
            </div>
            <div style={{ marginTop: 8 }}>
              向导里请勾选 <b>WinPcap API-compatible Mode</b>，<b>不要</b>勾「仅管理员」。
            </div>
            <div style={{ marginTop: 8, color: colors.textSecondary, fontSize: 12 }}>
              装完后会自动重新打开应用并验证；若向导被取消，下次检测仍会提示。
            </div>
          </div>
        }
        confirmText="关闭应用并继续"
        cancelText="取消"
        onConfirm={() => void doRepairNpcap()}
        onClose={() => setRepairConfirmOpen(false)}
      />
      <div
        data-testid="assistant_preflight_section"
        style={{
          border: `1px solid ${hardIssue ? colors.warningBorder : colors.border}`,
          background: hardIssue ? colors.warningBg : colors.surface,
          borderRadius: borderRadius.md,
          padding: spacing.lg,
          color: colors.text,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
          <span style={{ ...typography.body, fontWeight: 700 }}>环境预检</span>
          <span style={{ fontSize: 10, fontWeight: 800, color: colors.onPrimary, background: colors.warning, borderRadius: borderRadius.round, padding: '2px 8px' }}>BETA</span> 
          {data && (
            <span
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: failCount > 0 ? colors.warning : colors.success,
              }}
            >
              {failCount > 0
                ? `需处理 ${failCount} 项`
                : pendingCount > 0
                  ? `已就绪（${pendingCount} 项将在开启游戏后自动完成）`
                  : `全部通过（${checks.length}/${checks.length}）`}
            </span>
          )}
          <span style={{ flex: 1 }} />
          {capabilityBroken && (
            <button
              data-testid="assistant_preflight_repair"
              onClick={() => setRepairConfirmOpen(true)}
              style={{ ...actionStyle, background: colors.primary, color: colors.onPrimary, borderColor: colors.primary }}
            >
              {data?.capability === 'missing' ? '安装数据组件' : '修复数据组件'}
            </button>
          )}
          <button
            data-testid="assistant_preflight_refresh"
            onClick={() => void load()}
            disabled={loading}
            style={actionStyle}
          >
            {loading ? '检测中…' : '重新检测'}
          </button>
          <button
            data-testid="assistant_preflight_open"
            onClick={() => {
              setDetailOpen(true);
              void load();
            }}
            style={actionStyle}
          >
            详情与修复
          </button>
        </div>

        <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginTop: 6, lineHeight: 1.7 }}>
          先确认数据读取链路，再进对局。纯视觉通常不是面板问题，而是数据组件 / 数据读取 / 登录顺序之一。
        </div>

        {/* 2026-10-31 用户口径：组件与可流量采集网卡正常 = 权限已就绪，下一步就是开启游戏。
            启动顺序错（登录已错过）不在这里说「可以开游戏」，走下方专门警示。 */}
        {data && environmentReady && !data.loginOrderWarning && !data.keyLost && (
          <div
            data-testid="assistant_preflight_ready"
            style={{
              marginTop: spacing.sm,
              padding: 10,
              borderRadius: borderRadius.md,
              background: colors.surface,
              border: `1px solid ${colors.success}`,
              color: colors.text,
              fontSize: 12,
              lineHeight: 1.7,
            }}
          >
            {data.keyReady ? (
              <>
                <b>权限与环境已就绪</b>，对局数据正在读取。
              </>
            ) : data.gameRunning ? (
              <>
                <b>权限与环境已就绪 → 游戏已启动，请登录</b>，登录后会自动接入对局数据。
              </>
            ) : (
              <>
                <b>权限与环境已就绪 → 现在开启游戏</b>（请保持本应用运行），登录后会自动接入对局数据。
              </>
            )}
          </div>
        )}

        {error && (
          <div style={{ marginTop: spacing.sm, padding: 10, borderRadius: borderRadius.md, background: colors.surfaceSecondary, color: colors.error, fontSize: 12 }}>
            {error}
          </div>
        )}

        {data && (
          <div style={{ marginTop: spacing.sm, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {checks.map((c) => (
              <div key={c.label} style={{ display: 'flex', gap: 8, fontSize: 12, lineHeight: 1.6 }}>
                <span style={{ color: checkColor(c.state), fontWeight: 700, width: 16 }}>{checkGlyph(c.state)}</span>
                <span style={{ minWidth: 84, fontWeight: 600 }}>{c.label}</span>
                <span style={{ color: c.state === 'fail' ? colors.text : colors.textSecondary }}>{c.detail}</span>
              </div>
            ))}
          </div>
        )}

        {channelFixBanner}

        {data?.loginOrderWarning && (
          <div style={{ marginTop: spacing.sm, padding: 10, borderRadius: borderRadius.md, background: colors.warningBg, border: `1px solid ${colors.warningBorder}`, fontSize: 12, lineHeight: 1.7 }}>
            <b>登录顺序有问题：</b>读取启动时游戏客户端已经在运行，本次登录的会话已经错过。
            请<b>完全退出游戏客户端</b>（不是只退到登录页）→ 保持本软件运行 → 重新启动游戏并登录。
          </div>
        )}

        {data?.lastRepair && data.lastRepair.ok === false && (
          <div style={{ marginTop: spacing.sm, padding: 10, borderRadius: borderRadius.md, background: colors.surfaceSecondary, border: `1px solid ${colors.warningBorder}`, color: colors.text, fontSize: 12, lineHeight: 1.7 }}>
            <b>上次安装/修复未完成：</b>
            {data.lastRepair.message || '未知原因'}
            {typeof data.lastRepair.exitCode === 'number' && data.lastRepair.exitCode >= 0
              ? `（安装器退出码 ${data.lastRepair.exitCode}）`
              : ''}
          </div>
        )}

        {note && (
          <div style={{ marginTop: spacing.sm, fontSize: 12, color: colors.textSecondary, lineHeight: 1.7 }}>{note}</div>
        )}
      </div>

      {detailOpen && (
        <div
          data-testid="assistant_preflight_modal"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 50,
            background: 'rgba(8,14,24,0.62)', /* @theme-fixed: 深色玻璃面板底（固定，非主题表面） */
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: spacing.lg,
          }}
        >
          <div
            style={{
              width: 'min(680px, 96vw)',
              maxHeight: '88vh',
              overflowY: 'auto',
              background: colors.surface,
              border: `1px solid ${colors.border}`,
              borderRadius: borderRadius.md,
              padding: spacing.xl,
              color: colors.text,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ ...typography.h3, margin: 0 }}>悬浮助手环境预检</div>
              <span style={{ fontSize: 10, fontWeight: 800, color: colors.onPrimary, background: colors.warning, borderRadius: borderRadius.round, padding: '2px 8px' }}>BETA</span> 
            </div>
            <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginTop: 6, lineHeight: 1.7 }}>
              先确认数据读取链路，再进对局。纯视觉通常不是面板问题，而是数据组件 / 数据读取 / 登录顺序之一。
            </div>

            {loading && <div style={{ marginTop: spacing.md, color: colors.textSecondary }}>检测中…</div>}
            {error && (
              <div style={{ marginTop: spacing.md, padding: 10, borderRadius: borderRadius.md, background: colors.surfaceSecondary, color: colors.error, fontSize: 12 }}>
                {error}
              </div>
            )}

            {data && (
              <>
                <div style={{ marginTop: spacing.md, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {checks.map((c) => (
                    <div key={c.label} style={{ display: 'flex', gap: 8, fontSize: 12, lineHeight: 1.6 }}>
                      <span style={{ color: checkColor(c.state), fontWeight: 700, width: 16 }}>{checkGlyph(c.state)}</span>
                      <span style={{ minWidth: 110, fontWeight: 600 }}>{c.label}</span>
                      <span style={{ color: c.state === 'fail' ? colors.text : colors.textSecondary }}>{c.detail}</span>
                    </div>
                  ))}
                </div>

                {channelFixBanner}

                {data.loginOrderWarning && (
                  <div style={{ marginTop: spacing.md, padding: 10, borderRadius: borderRadius.md, background: colors.warningBg, border: `1px solid ${colors.warningBorder}`, fontSize: 12, lineHeight: 1.7 }}>
                    <b>登录顺序有问题：</b>读取启动时游戏客户端已经在运行，本次登录的会话已经错过。
                    请<b>完全退出游戏客户端</b>（不是只退到登录页）→ 保持悬浮助手运行 → 重新启动游戏并登录。
                  </div>
                )}

                {capabilityBroken && (
                  <div style={{ marginTop: spacing.md }}>
                    <button
                      onClick={() => setRepairConfirmOpen(true)}
                      style={{ ...actionStyle, background: colors.primary, color: colors.onPrimary, borderColor: colors.primary }}
                    >
                      {data.capability === 'missing' ? '安装数据组件' : '修复数据组件'}
                    </button>
                    <div style={{ marginTop: 8, fontSize: 11, color: colors.textSecondary, lineHeight: 1.6 }}>
                      会先关闭本应用（安装器要覆盖被占用的文件），再打开 Npcap 安装向导；
                      向导里勾选「WinPcap API-compatible Mode」，装完自动重开并验证。
                    </div>
                  </div>
                )}

                {data.lastRepair && data.lastRepair.ok === false && (
                  <div style={{ marginTop: spacing.md, padding: 10, borderRadius: borderRadius.md, background: colors.surfaceSecondary, border: `1px solid ${colors.warningBorder}`, fontSize: 12, lineHeight: 1.7 }}>
                    <b>上次安装/修复未完成：</b>
                    {data.lastRepair.message || '未知原因'}
                    {typeof data.lastRepair.exitCode === 'number' && data.lastRepair.exitCode >= 0
                      ? `（安装器退出码 ${data.lastRepair.exitCode}）`
                      : ''}
                  </div>
                )}

                <details style={{ marginTop: spacing.lg, paddingTop: spacing.md, borderTop: `1px solid ${colors.border}` }}>
                  <summary style={{ ...typography.body, fontWeight: 700, cursor: 'pointer' }}>
                    高级：手动选择网卡（通常不需要）
                  </summary>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: spacing.sm }}>
                    <select
                      value={selected}
                      onChange={(e) => setSelected(e.target.value)}
                      style={{
                        flex: 1,
                        minWidth: 260,
                        background: colors.surfaceSecondary ?? colors.surface,
                        color: colors.text,
                        border: `1px solid ${colors.border}`,
                        borderRadius: borderRadius.md,
                        padding: '8px 8px',
                        fontSize: 12,
                      }}
                    >
                      <option value="">（选择网卡）</option>
                      {data.ifaces
                        .filter((i) => i.capturable !== false && !i.loopback)
                        .map((i) => (
                          <option key={i.name} value={i.name}>{ifaceLabel(i)}</option>
                        ))}
                      {/* 当前通道若不可用（虚拟/回环），单独保留一项并标注，避免“选中项消失” */}
                      {data.ifaces
                        .filter((i) => (i.capturable === false || i.loopback) && i.name === selected)
                        .map((i) => (
                          <option key={`cur-${i.name}`} value={i.name}>{ifaceLabel(i)}</option>
                        ))}
                    </select>
                    <button onClick={() => void probe()} disabled={probing} style={actionStyle}>
                      {probing ? '探测中…' : '自动检测'}
                    </button>
                    <button
                      onClick={() => void applyIface()}
                      disabled={!selected || applying || selected === data.selectedIface}
                      style={actionStyle}
                    >
                      {applying ? '切换中…' : '应用网卡'}
                    </button>
                  </div>
                  <div style={{ ...typography.caption, color: colors.textSecondary, marginTop: 6, lineHeight: 1.7 }}>
                    系统默认使用上次保存的网卡；多网卡/加速器/Tailscale 下选错会导致「读取在跑但没有数据」。
                    自动检测请在对局中执行；切换网卡会重启读取，之后必须退出游戏客户端重新登录。
                  </div>
                  {probeRows.length > 0 && (
                    <div style={{ marginTop: 6, fontSize: 11, color: colors.textSecondary, lineHeight: 1.6 }}>
                      {probeRows.map((r) => (
                        <div key={r.name}>
                          {r.frames} 条/1.2s · {r.description || r.name}{r.error ? ` · ${r.error}` : ''}
                        </div>
                      ))}
                    </div>
                  )}
                </details>

                {note && (
                  <div style={{ marginTop: spacing.md, fontSize: 12, color: colors.textSecondary, lineHeight: 1.7 }}>
                    {note}
                  </div>
                )}
              </>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: spacing.lg }}>
              <button onClick={() => void load()} disabled={loading} style={actionStyle}>重新检测</button>
              <button
                onClick={() => setDetailOpen(false)}
                style={{
                  ...actionStyle,
                  background: hardIssue ? colors.surfaceSecondary ?? colors.surface : colors.primary,
                  color: hardIssue ? colors.text : colors.onPrimary,
                  borderColor: hardIssue ? colors.border : colors.primary,
                }}
              >
                {hardIssue ? '仍然进入（仅视觉）' : '关闭'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * 路由壳（历史挂在 `/assistant/scan` 与 `/assistant/onboarding`）。
 *
 * 2026-10-22 用户口径：左下角浮按钮「一会儿显示一会儿消失」不好用 ⇒ 移除浮按钮与
 * 自动弹窗，预检入口改为 [`AssistantPreflightSection`] 常驻在「启用悬浮战斗助手」页内。
 * 本组件保留仅为兼容既有路由挂载点（纯透传）。
 */
export default function AssistantPreflightGate({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

const actionStyle: CSSProperties = {
  border: `1px solid ${colors.border}`,
  background: 'transparent',
  color: colors.text,
  borderRadius: borderRadius.md,
  padding: '6px 12px',
  fontSize: 12,
  cursor: 'pointer',
};
