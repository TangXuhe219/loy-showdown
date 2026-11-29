/**
 * /assistant/onboarding 首次启用引导页（W7/E3，B-5 桌面等价；2026-09-16 改口为唯一入口）。
 *
 * Flutter 参考端「悬浮窗权限」= Android 显示在其他应用上层 / 媒体投影授权（main.dart
 * onAuthRequired → 手动「获取截屏授权」页）；桌面无该权限模型，等价语义 =
 * ①确认目标进程 ②开启全局截图热键 ③显示悬浮球并进入「一键跟局」形态（ADR-018 链路）。
 *
 * 2026-09-16 入口改口（用户裁定）：Hub「战斗助手」卡直进本页（原经 /assistant 桌面工具条页，
 * 该页已移除）；完成后**留在本页**显示完成态，不再跳转（引导页即助手域落地页）。
 * 第 3 步语义：球为应用启动即常驻的窗口，本步只做「确认在屏 + 确保可见」，
 * 之后用户点球一次 = 开始自动跟局，直到对局结束或再次点球手动结束（链路见 assistantAutoPoller）。
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Gamepad2, MousePointerClick, Rocket, Target } from 'lucide-react';
import { colors, spacing, typography, borderRadius, HarmonyCard, ToastProvider, useToast } from '@loyshowdown/shared-ui';
import {
  isTauri,
  setOnboarded,
} from '@/lib/assistantCapture';
import { isAssistantBallVisible, showAssistantBall, startAssistantOverlayBridge } from '@/lib/assistantOverlayBridge';
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { getBetaGateState, onBetaGateChange } from '@/lib/betaGate';
// 2026-10-22 用户口径：环境预检入口常驻本页（替代原左下角浮按钮）。
// 2026-10-28：第 1 步完成态改吃预检就绪 hook（进程名输入框已移除）。
import { AssistantPreflightSection, useAssistantPreflightReady } from '@/components/AssistantPreflightGate';
// 热点采集模式（ADR-355 批 2）：手机玩也能用助手的向导卡，常驻本页环境预检之下。
import HotspotModeCard from '@/components/HotspotModeCard';
// 2026-10-28 用户口径：未获批用户不得看到「已可用」形态的引导正文。
import BetaAccessNotice from '@/components/BetaAccessNotice';

function OnboardBody({ autoStart }: { autoStart: boolean }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  // 2026-10-28 用户口径：用户不需要知道游戏进程名 ⇒ 移除此处的进程名输入，
  // 第 1 步完成态改吃环境预检真值（数据组件 / 权限 / 数据读取）。
  const preflightReady = useAssistantPreflightReady();
  /** 悬浮球可见性（null = 尚未查询；false = 未检测到，引导页提示用户重新显示） */
  const [ballVisible, setBallVisible] = useState<boolean | null>(null);
  const [ballBusy, setBallBusy] = useState(false);
  /** 引导完成态（完成后留在本页，不再跳转） */
  const [finished, setFinished] = useState(false);
  /** 启动顺序确认（必须先开应用、再开游戏；游戏已开需重启）。 */
  const [launchOrderAck, setLaunchOrderAck] = useState(false);
  /** 查询球窗可见性（挂载 + 点「显示悬浮球」后各查一次） */
  const refreshBallVisible = useCallback(async () => {
    setBallVisible(await isAssistantBallVisible());
  }, []);

  useEffect(() => {
    startAssistantOverlayBridge();
    void refreshBallVisible();
  }, [refreshBallVisible]);

  /** 显示悬浮球（幂等）：球窗常驻，本操作仅确保可见 + 重申置顶，随后重查状态 */
  const launchOverlay = async () => {
    setBallBusy(true);
    try {
      await showAssistantBall();
      await refreshBallVisible(); // 状态行（步骤 3 内联文案）即为成功反馈，不再另弹 toast
    } catch (e) {
      toast(t('win_assistant_onboard_ball_fail', { message: String(e) }), 'error');
    } finally {
      setBallBusy(false);
    }
  };

  /** 完成引导：写 ONBOARDED_KEY + 置完成态（留在本页，用户随即点球开始跟局） */
  const finish = () => {
    if (!launchOrderAck) return;
    setOnboarded();
    setFinished(true);
  };

  // 2026-10-28 用户口径（CORR-BETA-002）：热键步骤冻结移除——采集已是协议全自动；
  // 引导收敛为真实流程的后三步：①确认权限与环境 ②开启游戏 ③首发界面点击悬浮球。
  const stepDone = [
    // 第 1 步 = 环境预检真值（此前是「进程名非空」，恒真且暴露了用户不需要的进程名）
    preflightReady === true,
    launchOrderAck,
    ballVisible === true, // 步骤 3：确认球在屏上（未检测到则引导用户重新显示）
  ];

  return (
    <HarmonyCard style={{ padding: spacing.xxl }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
        {/* 步骤 1：确认权限与环境（2026-10-28 用户口径：不展示游戏进程名，
            也不让用户填——状态直接取上方环境预检的真值） */}
        <Section index={1} title={t('win_assistant_onboard_step1')} done={!!stepDone[0]} icon={<Target size={16} />}>
          <span style={{ ...typography.bodySmall, color: colors.text, lineHeight: 1.7 }}>
            {t('win_assistant_onboard_step1_hint')}
          </span>
        </Section>

        {/* 步骤 2：开启游戏（启动顺序是识别可用的前置条件；游戏先开会错过登录握手） */}
        <Section index={2} title={t('win_assistant_onboard_step2')} done={!!stepDone[1]} icon={<Gamepad2 size={16} />}>
          <span style={{ ...typography.bodySmall, color: colors.text, lineHeight: 1.7 }}>
            {t('win_assistant_onboard_launch_order_body')}
          </span>
          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: spacing.sm,
              cursor: 'pointer',
              ...typography.bodySmall,
              color: colors.text,
            }}
          >
            <input
              data-testid="onboard_launch_order_ack"
              type="checkbox"
              checked={launchOrderAck}
              onChange={(e) => setLaunchOrderAck(e.target.checked)}
              style={{ marginTop: 2, accentColor: colors.primary, flexShrink: 0 }}
            />
            <span>{t('win_assistant_onboard_launch_order_ack')}</span>
          </label>
        </Section>

        {/* 步骤 3：选首发界面点击悬浮球（球为常驻窗，本步确认在屏；一点即自动跟局） */}
        <Section index={3} title={t(autoStart ? 'win_assistant_onboard_step3_auto' : 'win_assistant_onboard_step3')} done={stepDone[2] === true} icon={<MousePointerClick size={16} />}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, flexWrap: 'wrap' }}>
            <button
              data-testid="onboard_launch_overlay"
              onClick={() => void launchOverlay()}
              disabled={!isTauri() || ballBusy}
              style={{
                padding: '8px 18px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.primary,
                color: colors.onPrimary,
                fontSize: 13,
                fontWeight: 600,
                cursor: isTauri() && !ballBusy ? 'pointer' : 'not-allowed',
              }}
            >
              {t('win_assistant_onboard_launch')}
            </button>
            <span
              data-testid="onboard_ball_status"
              data-visible={ballVisible === true ? '1' : '0'}
              style={{
                ...typography.bodySmall,
                color: ballVisible === true ? colors.success : colors.textSecondary,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              {ballVisible === true && <Check size={14} />}
              {ballVisible === true
                ? t('win_assistant_onboard_ball_visible')
                : t('win_assistant_onboard_ball_missing')}
            </span>
          </div>
          <span style={{ ...typography.caption, color: colors.textSecondary }}>
            {t(autoStart ? 'win_assistant_onboard_ball_hint_auto' : 'win_assistant_onboard_ball_hint')}
          </span>
        </Section>

        {/* 完成 / 完成态：完成后留在本页（引导页即助手域落地页） */}
        {finished ? (
          <div
            data-testid="onboard_finished"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: spacing.sm,
              padding: spacing.lg,
              borderRadius: borderRadius.lg,
              border: `1px solid ${colors.success}`,
              background: colors.surface,
            }}
          >
            <span
              style={{ ...typography.bodySmall, fontWeight: 600, color: colors.success, display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <Rocket size={16} /> {t('win_assistant_onboard_finished_title')}
            </span>
            <span style={{ ...typography.caption, color: colors.textSecondary }}>
              {t('win_assistant_onboard_finished_hint')}
            </span>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, flexWrap: 'wrap' }}>
            <button
              data-testid="onboard_done"
              onClick={finish}
              disabled={!launchOrderAck}
              style={{
                alignSelf: 'flex-start',
                padding: '10px 28px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: launchOrderAck ? colors.primary : colors.surfaceSecondaryStrong,
                color: launchOrderAck ? colors.onPrimary : colors.textSecondary,
                fontSize: 14,
                fontWeight: 600,
                cursor: launchOrderAck ? 'pointer' : 'not-allowed',
                opacity: launchOrderAck ? 1 : 0.7,
              }}
            >
              {t('win_assistant_onboard_done')}
            </button>
            {!launchOrderAck && (
              <span
                data-testid="onboard_launch_order_required"
                style={{ ...typography.caption, color: colors.warning }}
              >
                {t('win_assistant_onboard_launch_order_required')}
              </span>
            )}
          </div>
        )}
      </div>
    </HarmonyCard>
  );
}

/** 步骤分区（编号 + 完成态勾标） */
function Section({
  index,
  title,
  done,
  icon,
  children,
}: {
  index: number;
  title: string;
  done: boolean;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.sm,
        padding: spacing.lg,
        borderRadius: borderRadius.lg,
        border: `1px solid ${colors.border}`,
        background: colors.surface,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
        <span
          style={{
            width: 24,
            height: 24,
            borderRadius: '50%',
            background: done ? colors.success : colors.surfaceSecondaryStrong,
            color: done ? '#fff' : colors.textSecondary, /* @theme-fixed: 成功圆圈上的固定白勾 */
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 12,
            fontWeight: 700,
            flexShrink: 0,
          }}
        >
          {done ? <Check size={13} /> : index}
        </span>
        <span style={{ ...typography.bodySmall, fontWeight: 600, color: colors.text }}>{title}</span>
        <span style={{ color: done ? colors.success : colors.textTertiary, display: 'inline-flex' }}>{icon}</span>
      </div>
      {children}
    </div>
  );
}

/** /assistant/onboarding 桌面路由组件（E3） */
export default function AssistantOnboardingPage() {
  const { t } = useTranslation();
  // 2026-10-28 用户口径：启用页曾给未获批用户「已可用」错觉（步骤全绿 + 悬浮球在屏）。
  // 入口守卫（BetaEntryGuard）之外，本页自身也跟随授权态：未确认/未通过时把引导正文
  // **整体替换**为未开通提示（fail-closed；null = 启动闸尚在核对，同样不呈现可用形态）。
  const [gate, setGate] = useState<boolean | null>(getBetaGateState());
  useEffect(() => onBetaGateChange(setGate), []);
  const gated = gate !== true;
  /** 2026-11-03（用户口径「机制变了文案必须跟着变」）：引导文字**从自动开局设置派生**——
   *  不再硬编码「点悬浮球」旧机制（ADR-214 自动开局已是默认档）。默认 true = Rust 默认档。 */
  const [autoStart, setAutoStart] = useState(true);
  useEffect(() => {
    if (!isTauri()) return;
    void tauriInvoke<boolean>('assistant_get_auto_start_mode')
      .then((v) => setAutoStart(v !== false))
      .catch(() => setAutoStart(true));
  }, []);

  return (
    <ToastProvider>
      <div style={{ padding: spacing.xl }}>
        <h1
          data-testid="onboard_title"
          style={{ ...typography.h2, color: colors.text, marginBottom: spacing.sm }}
        >
          {t('win_assistant_onboard_title')}
        </h1>
        {gated ? (
          <BetaAccessNotice />
        ) : (
          <>
            {/* 2026-10-28 用户口径：引导按真实全流程做强——前三步发生在官网/等待通知，
                本页承载后三步；用户应清楚自己处在流程哪一段。 */}
            <div
              data-testid="onboard_flow"
              style={{
                marginBottom: spacing.lg,
                padding: spacing.lg,
                borderRadius: borderRadius.md,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
              }}
            >
              <div style={{ ...typography.bodySmall, fontWeight: 700, color: colors.text, marginBottom: 6 }}>
                {t('win_assistant_onboard_flow_title')}
              </div>
              <div style={{ ...typography.bodySmall, color: colors.textSecondary, whiteSpace: 'pre-line', lineHeight: 1.8 }}>
                {t('win_assistant_onboard_flow')}
              </div>
            </div>
            <p style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.lg }}>
              {t(autoStart ? 'win_assistant_onboard_desc_auto' : 'win_assistant_onboard_desc')}
            </p>
            {/* 2026-10-22 用户口径：环境预检常驻本页（替代原左下角浮按钮「一会儿显示一会儿消失」）。 */}
            <div style={{ marginBottom: spacing.lg }}>
              <AssistantPreflightSection />
            </div>
            {/* 热点采集模式（ADR-355 批 2）：手机/鸿蒙玩家取流向导，紧随环境预检。 */}
            <div style={{ marginBottom: spacing.lg }}>
              <HotspotModeCard />
            </div>
            <OnboardBody autoStart={autoStart} />
            {/* 2026-10-28（用户反馈「除了问题怎么处理」）：桌面端补一段排查顺序，
                与 Android 预检面板的「开了还是不行？」同一口径（三端同步 §6.6）。 */}
            <div
              data-testid="onboard_troubleshoot"
              style={{
                marginTop: spacing.xl,
                padding: spacing.lg,
                borderRadius: borderRadius.md,
                background: colors.warningBg,
                border: `1px solid ${colors.warningBorder}`,
              }}
            >
              <div style={{ ...typography.bodySmall, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
                {t('win_assistant_troubleshoot_title')}
              </div>
              <div style={{ ...typography.bodySmall, color: colors.textSecondary, whiteSpace: 'pre-line' }}>
                {t('win_assistant_troubleshoot_steps')}
              </div>
            </div>
          </>
        )}
      </div>
    </ToastProvider>
  );
}
