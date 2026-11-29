/**
 * 热点采集模式向导卡（ADR-355 批 2 / docs/规划_热点采集模式_v1.md §3）。
 *
 * 【当前实际实现效果】
 * - 状态机（规划 §3 的 S0~S4 / E1~E2，实现细化见 RM-OVL-011）：
 *   S0 关闭 →「开启热点采集模式」进向导（**尚未**切采集源）→ S1 热点未开（可一键开热点 /
 *   手动引导）→ S2 等待手机连接（SSID/密码 + 关移动数据提醒）→ S3 已连接（「开始热点采集」
 *   一次落「模式 + 选卡」）→ S4 采集中（可停止切回本机）。
 *   E1 = 开热点失败（可重试）；E2 = 本机不支持移动热点（备选说明）。
 * - 采集源**互斥单源**（D2）：`capture_mode` 是唯一真相源；开始 / 停止都经
 *   `assistant_protocol_set_capture_mode`（Rust 侧停止旧会话并重新起采）。
 * - 采集中卡片持续轮询环境快照（3s），热点断开 / 手机断开时以契约提示码给可行动文案
 *   （`phoneModeHintCode/Text`，同一份文案也供健康度附注消费）。
 * - E3（Npcap 缺失）归「环境预检」卡，不在本卡重复。
 */
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { borderRadius, colors, spacing, typography } from '@loyshowdown/shared-ui';
import { isTauri } from '../lib/assistantCapture';
import {
  DEGRADED_HOTSPOT_UNSUPPORTED,
  extractHotspotErrorCode,
  getCaptureMode,
  notePhoneHotspotEnv,
  phoneHotspot,
  phoneHotspotEnv,
  phoneModeHintCode,
  phoneModeHintText,
  setCaptureMode,
  type CaptureMode,
  type PhoneHotspotEnv,
} from '../lib/phoneHotspot';

const actionStyle: CSSProperties = {
  border: `1px solid ${colors.border}`,
  background: 'transparent',
  color: colors.text,
  borderRadius: borderRadius.md,
  padding: '6px 12px',
  fontSize: 12,
  cursor: 'pointer',
};

const primaryActionStyle: CSSProperties = {
  ...actionStyle,
  background: colors.primary,
  color: colors.onPrimary,
  borderColor: colors.primary,
};

type ViewState = 'closed' | 'loading' | 's1' | 's2' | 's3' | 'active' | 'e1' | 'e2';

export function HotspotModeCard() {
  const [mode, setMode] = useState<CaptureMode | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [env, setEnv] = useState<PhoneHotspotEnv | null>(null);
  const [busy, setBusy] = useState<'' | 'hotspot' | 'apply'>('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const refreshEnv = useCallback(async () => {
    try {
      const next = await phoneHotspotEnv();
      notePhoneHotspotEnv(next);
      setEnv(next);
    } catch {
      // 探测失败由下次轮询重试；不在此编造状态（L1-019）。
    }
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    void getCaptureMode().then(setMode).catch(() => setMode('local'));
    void refreshEnv();
  }, [refreshEnv]);

  // 向导打开或已启用热点采集时轮询环境（3s；卡片体积小，重建代价可忽略）。
  useEffect(() => {
    if (!isTauri() || (!wizardOpen && mode !== 'phone')) return;
    const timer = setInterval(() => void refreshEnv(), 3_000);
    return () => clearInterval(timer);
  }, [wizardOpen, mode, refreshEnv]);

  const unsupported = extractHotspotErrorCode(error) === DEGRADED_HOTSPOT_UNSUPPORTED;
  const view: ViewState =
    mode === 'phone'
      ? 'active'
      : !wizardOpen
        ? 'closed'
        : unsupported
          ? 'e2'
          : error
            ? 'e1'
            : !env
              ? 'loading'
              : !env.hotspotActive
                ? 's1'
                : env.clients.length === 0
                  ? 's2'
                  : 's3';

  const toggleHotspot = useCallback(
    async (on: boolean) => {
      setBusy('hotspot');
      setError('');
      try {
        const st = await phoneHotspot(on ? 'on' : 'off');
        if (!st.ok) setError(st.error || (on ? '开启热点失败' : '关闭热点失败'));
      } catch (e) {
        setError(String(e));
      } finally {
        setBusy('');
        await refreshEnv();
      }
    },
    [refreshEnv],
  );

  /** S3「开始热点采集」：一次重启落「模式 + 选卡」（iface 为 wpcap 设备名时才带上）。 */
  const applyStart = useCallback(async () => {
    setBusy('apply');
    setError('');
    try {
      const wan = env?.wanName ?? '';
      const iface = wan.startsWith('\\Device\\NPF') ? wan : undefined;
      await setCaptureMode('phone', iface);
      setMode('phone');
      setWizardOpen(false);
      setNote('已切换到热点采集并重启读取；请在手机上完全退出游戏客户端后重新登录，否则本局无法解密。');
      await refreshEnv();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy('');
    }
  }, [env?.wanName, refreshEnv]);

  /** S4「停止」：切回本机采集（互斥单源，D2）。 */
  const stopMode = useCallback(async () => {
    setBusy('apply');
    setError('');
    try {
      await setCaptureMode('local');
      setMode('local');
      setWizardOpen(false);
      setNote('已切回本机采集；如需再用热点采集，重新点「开启热点采集模式」。');
      await refreshEnv();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy('');
    }
  }, [refreshEnv]);

  if (!isTauri() || mode === null) return null;

  const hint = env ? phoneModeHintCode(env) : '';

  return (
    <div
      data-testid="hotspot_mode_card"
      style={{
        border: `1px solid ${colors.border}`,
        background: colors.surface,
        borderRadius: borderRadius.md,
        padding: spacing.lg,
        color: colors.text,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
        <span style={{ ...typography.body, fontWeight: 700 }}>热点采集模式</span>
        <span
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: view === 'active' ? colors.success : colors.textSecondary,
          }}
        >
          {view === 'active' ? '采集中（手机流量经电脑读取）' : '未启用'}
        </span>
        <span style={{ flex: 1 }} />
        {view === 'closed' && (
          <button
            data-testid="hotspot_mode_start_wizard"
            onClick={() => {
              setWizardOpen(true);
              setError('');
              setNote('');
              void refreshEnv();
            }}
            style={primaryActionStyle}
          >
            开启热点采集模式
          </button>
        )}
        {view === 'active' && (
          <button data-testid="hotspot_mode_stop" onClick={() => void stopMode()} disabled={busy !== ''} style={actionStyle}>
            {busy === 'apply' ? '切换中…' : '停止（切回本机采集）'}
          </button>
        )}
      </div>

      <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginTop: 6, lineHeight: 1.7 }}>
        游戏在手机上玩也能用助手：电脑开热点、手机连上来正常玩，游戏流量经电脑读取——手机什么都不用装。
      </div>

      {view === 'loading' && (
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginTop: spacing.sm }}>
          正在探测热点环境…
        </div>
      )}

      {view === 's1' && env && (
        <div data-testid="hotspot_mode_s1" style={{ marginTop: spacing.sm, fontSize: 12, lineHeight: 1.8 }}>
          <div>热点未开启：点「开启热点」后，用手机连上它。</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button data-testid="hotspot_mode_hotspot_on" onClick={() => void toggleHotspot(true)} disabled={busy !== ''} style={primaryActionStyle}>
              {busy === 'hotspot' ? '开启中…' : '开启热点'}
            </button>
            <button onClick={() => setWizardOpen(false)} style={actionStyle}>
              返回
            </button>
          </div>
          <div style={{ color: colors.textSecondary, marginTop: 6 }}>
            也可自行打开 Windows「设置 → 网络和 Internet → 移动热点」手动开启。
          </div>
        </div>
      )}

      {view === 's2' && env && (
        <div data-testid="hotspot_mode_s2" style={{ marginTop: spacing.sm, fontSize: 12, lineHeight: 1.8 }}>
          <div>
            热点已开（{env.hotspotIp || '192.168.137.1'}），等待手机连接…（连上后这里会显示手机 IP）
          </div>
          <div style={{ color: colors.textSecondary, marginTop: 4 }}>
            请用手机连上这个热点，并关掉手机的移动数据（否则流量会切回蜂窝，电脑收不到）。
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button onClick={() => void toggleHotspot(false)} disabled={busy !== ''} style={actionStyle}>
              {busy === 'hotspot' ? '关闭中…' : '关闭热点'}
            </button>
            <button onClick={() => setWizardOpen(false)} style={actionStyle}>
              返回
            </button>
          </div>
        </div>
      )}

      {view === 's3' && env && (
        <div data-testid="hotspot_mode_s3" style={{ marginTop: spacing.sm, fontSize: 12, lineHeight: 1.8 }}>
          <div>
            手机已连上：{env.clients.map((c) => c.ip).join('、')}
            {env.wanName ? `（将抓 ${env.wanName}）` : ''}
          </div>
          <div style={{ color: colors.textSecondary, marginTop: 4 }}>
            开始读取后，手机上的游戏需完全退出并重新登录，否则本局无法解密。
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button data-testid="hotspot_mode_apply" onClick={() => void applyStart()} disabled={busy !== ''} style={primaryActionStyle}>
              {busy === 'apply' ? '切换中…' : '开始热点采集'}
            </button>
            <button onClick={() => setWizardOpen(false)} style={actionStyle}>
              返回
            </button>
          </div>
        </div>
      )}

      {view === 'active' && env && (
        <div data-testid="hotspot_mode_active" style={{ marginTop: spacing.sm, fontSize: 12, lineHeight: 1.8 }}>
          <div>
            {env.clients.length > 0
              ? `手机在线：${env.clients.map((c) => c.ip).join('、')}`
              : '手机未连接'}
            {env.wanName ? `（读取 ${env.wanName}）` : ''}
          </div>
          {hint && <div style={{ color: colors.warning, marginTop: 4 }}>{phoneModeHintText(hint)}</div>}
        </div>
      )}

      {view === 'e1' && (
        <div data-testid="hotspot_mode_e1" style={{ marginTop: spacing.sm, fontSize: 12, lineHeight: 1.8 }}>
          <div style={{ color: colors.warning }}>热点操作失败：{error}</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button onClick={() => void toggleHotspot(true)} disabled={busy !== ''} style={primaryActionStyle}>
              重试
            </button>
            <button
              onClick={() => {
                setError('');
                setWizardOpen(false);
              }}
              style={actionStyle}
            >
              返回
            </button>
          </div>
        </div>
      )}

      {view === 'e2' && (
        <div data-testid="hotspot_mode_e2" style={{ marginTop: spacing.sm, fontSize: 12, lineHeight: 1.8 }}>
          <div style={{ color: colors.warning }}>这台电脑无法开启移动热点：{error}</div>
          <div style={{ color: colors.textSecondary, marginTop: 4 }}>
            备选：USB 网络共享引流（已登记，暂未实现）；Android 手机可用手机端本机采集。
          </div>
          <button
            onClick={() => {
              setError('');
              setWizardOpen(false);
            }}
            style={{ ...actionStyle, marginTop: 8 }}
          >
            返回
          </button>
        </div>
      )}

      {note && (
        <div data-testid="hotspot_mode_note" style={{ ...typography.bodySmall, color: colors.textSecondary, marginTop: spacing.sm }}>
          {note}
        </div>
      )}
    </div>
  );
}

export default HotspotModeCard;
