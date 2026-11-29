/**
 * 我的页（2026-09-30 方案C「强收纳」重排，拍板：design/profile_ia_decisions_20260930）
 * 结构：
 * - 用户信息卡（未登录：登录引导入口；已登录：整卡点击进个人主页，profile_page.dart:388-497）
 * - AI 高级助手横幅（保持用户卡正下方，D4 拍板=现状）
 * - 快捷统计 3 卡（对局/排行/胜率，D5 拍板=A 保留三卡）
 * - 高频直达 3 行（2026-09-30 用户拍板，迭代方案C）：公告 / 邀请有礼（红点随迁）/ 反馈——
 *   从关于页「移动」而来（二次拍板：关于页同名入口已整区移除，移动而非复制）
 * - 通用入口 2 行（D1 拍板=C 强收纳）：设置（外观/账号/战斗/隐私收纳进设置页）、
 *   关于与支持（关于页保留功能介绍/检查更新/支持作者/法律条款）
 * - 已删除的重复/收纳入口：个人主页行（用户卡即入口）、邮箱行（设置页账号安全）、
 *   外观行（设置页关于区已有）、更多设置行、回到首页链接（底部 Tab 常驻首页）；
 *   退出登录移至设置页账号安全区（D3 拍板=收纳）；
 *   邀请有礼/反馈直达行曾随方案C删除，2026-09-30 用户拍板恢复直达（高频优先于收纳）
 *
 * 说明：登录、账号同步需服务端 API（battle-server）；深色主题通过 CSS 变量（data-theme）全局切换
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens）
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { User, Settings, Info, ScrollText, Trophy, Percent, Sparkles, Megaphone, MessageSquare, Users } from 'lucide-react';
import { colors, spacing, typography, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { useAuthStore, getAccessToken } from '../stores/authStore';
import { socialApi } from '../api/social';
import { loadBattleRecords } from '../data/battleRecordStore';
import { listMyPvpRecords } from '../api/pvpHistory';
import { listMyClientBattleRecords } from '../api/battleRecords';
import { computeUnifiedBattleCount, modeOfLocal } from '../core/battleHistory';
import { analyticsApi } from '../api/analytics';
import { loadLocalAvatar } from './EditProfilePage';
import { UserAvatar } from '../components/UserAvatar';

/**
 * 外观弹窗（ADR-274 P1）：实现已抽到 `components/ThemePickerModal`（shared-ui 纯展示 + store 绑定），
 * 此处仅保留再导出，避免 SettingsPage 等既有导入路径改动（L2-011 不复制）。
 */
export { ThemePickerModal } from '../components/ThemePickerModal';

/** 设置列表行（对齐 Flutter _SettingsEntry：icon + 标题 + 副标签 + 箭头 + 可选红点）*/
function SettingsRow({
  Icon,
  title,
  subtitle,
  onClick,
  showDot,
}: {
  Icon: import('react').ElementType;
  title: string;
  /** 副标题说明（可省——高频直达行保持一行紧凑，2026-09-30 用户拍板三入口直达） */
  subtitle?: string;
  onClick?: () => void;
  showDot?: boolean;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick?.();
        }
      }}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.md,
        padding: '14px 16px',
        background: colors.surface,
        cursor: onClick ? 'pointer' : 'default',
      }}
    >
      <Icon size={18} style={{ color: colors.primary, flexShrink: 0 }} />
      <span style={{ flex: 1 }}>
        <span style={{ display: 'block', ...typography.body, fontWeight: 500, color: colors.text }}>{title}</span>
        {subtitle && (
          <span style={{ display: 'block', ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
            {subtitle}
          </span>
        )}
      </span>
      {showDot && (
        <span
          data-testid="profile_red_dot"
          style={{ width: 8, height: 8, borderRadius: '50%', background: colors.error, flexShrink: 0 }}
        />
      )}
      <span style={{ color: colors.textTertiary }}></span>
    </div>
  );
}

/** 快捷统计卡（对齐 Flutter _StatCard：icon 24 + 数theadlineSmall bold primary + 标签*/
function StatCard({
  Icon,
  iconColor,
  label,
  value,
  onClick,
  testId,
}: {
  Icon: import('react').ElementType;
  iconColor?: string;
  label: string;
  value: string;
  onClick?: () => void;
  testId: string;
}) {
  return (
    <div
      data-testid={testId}
      style={{ flex: '1 1 0', minWidth: 100, cursor: onClick ? 'pointer' : 'default' }}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
    >
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.r18,
          border: `1px solid ${colors.border}`,
          padding: spacing.lg,
          textAlign: 'center',
          height: '100%',
          boxSizing: 'border-box',
        }}
      >
        <Icon size={24} style={{ color: iconColor ?? colors.primary }} />
        <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: -0.375, color: colors.primary, marginTop: 10 }}>
          {value}
        </div>
        <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4 }}>{label}</div>
      </div>
    </div>
  );
}

/** 我的队伍*/
export default function ProfilePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const account = useAuthStore((s) => s.account);
  /** 我的排行榜排名（登录后从 /leaderboard/me 读取；null = 未上榜未登录） */
  const [myRank, setMyRank] = useState<number | null>(null);
  /** 对局胜率（从 getMyRank 响应中提取，避免额外请求） */
  const [winRate, setWinRate] = useState<number | null>(null);
  /** 洛奕币余额（GET /social/profiles/me；null = 未登录/未加载成功不显示，对齐 Flutter profile?.coins） */
  const [coins, setCoins] = useState<number | null>(null);
  /** 服务端头像 URL（GET /social/profiles/me 响应；ADR-049 AD-2 起头像真实落库，登录态为权威真值） */
  const [serverAvatarUrl, setServerAvatarUrl] = useState<string | null>(null);
  /** 头像真值：登录态**服务端优先**（ADR-049 修复了上传端点空操作，服务端已是权威写入方；
   *  本地 dataURL 仅作服务端为空时的兜底——含未登录态与上传失败/离线场景），最后首字母占位 */
  // 优先级：authStore.avatarUrl（保存后即时同步，2026-10 修复）→ 服务端拉取 → 本地兜底 → 首字符占位
  const storeAvatarUrl = useAuthStore((s) => s.avatarUrl);
  const avatarSrc = account
    ? (storeAvatarUrl || serverAvatarUrl || loadLocalAvatar())
    : loadLocalAvatar();
  // 登录后加载我的排名（排行榜卡展示 #rank，修复此前用评分顶替排名的语义错误）
  useEffect(() => {
    if (!account) {
      setMyRank(null);
      setWinRate(null);
      return;
    }
    let cancelled = false;
    analyticsApi
      .getMyRank()
      .then((r) => {
        if (!cancelled) {
          setMyRank(r.rank);
          setWinRate(r.win_rate);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMyRank(null);
          setWinRate(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [account]);

  // S14：洛奕币余额（profile 未加载成功时不显示，对齐 Flutter myProfileProvider）；顺带取服务端头像
  useEffect(() => {
    if (!account) {
      setCoins(null);
      setServerAvatarUrl(null);
      return;
    }
    let cancelled = false;
    socialApi
      .getMyProfile()
      .then((p) => {
        if (!cancelled) {
          setCoins(typeof p.coins === 'number' ? p.coins : null);
          setServerAvatarUrl(p.avatar_url || null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCoins(null);
          setServerAvatarUrl(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [account]);


  /**
   * 已完成对局场次（只读一次，避免 StatCard 渲染时重复执行）。
   *
   * ADR-293 / ADR-296：「对局记录」= 云端 PVP 总数 + 云端全模式记录总数（两条通道都由服务端
   * COUNT，跨端一致）。本机记录**不再额外累加**——它们已同步进全模式通道（按 recordUid 幂等），
   * 再加会重复计数。**近似声明**：尚未同步成功的本机记录（离线/未登录）不计入，但仍在列表可见
   * （只少不多，不重复；ADR-293 §6 / ADR-296 §5 已登记）。
   *
   * 降级：未登录 → 本机记录数；PVP 失败 → 本机记录数；仅全模式通道失败 → PVP 总数 + 本机非助手数
   * （旧口径兜底，避免整卡掉成 0）。
   */
  const localRecords = useMemo(() => loadBattleRecords(), []);
  const localBattleCount = localRecords.length;
  const [cloudTotals, setCloudTotals] = useState<{ pvp: number | null; client: number | null }>({
    pvp: null,
    client: null,
  });
  useEffect(() => {
    let cancelled = false;
    if (!account || !getAccessToken()) {
      setCloudTotals({ pvp: null, client: null });
      return () => { cancelled = true; };
    }
    const settle = (pvp: number | null, client: number | null) => {
      if (!cancelled) setCloudTotals({ pvp, client });
    };
    void Promise.allSettled([listMyPvpRecords({ limit: 1 }), listMyClientBattleRecords({ limit: 1 })])
      .then(([pvpRes, clientRes]) => {
        settle(
          pvpRes.status === 'fulfilled' ? pvpRes.value.totalCount : null,
          clientRes.status === 'fulfilled' ? clientRes.value.totalCount : null,
        );
      })
      .catch(() => settle(null, null));
    return () => { cancelled = true; };
  }, [account]);
  const battleCount = computeUnifiedBattleCount({
    pvpTotal: cloudTotals.pvp,
    clientTotal: cloudTotals.client,
    localTotal: localBattleCount,
    localOnly: localRecords.filter((r) => modeOfLocal(r.matchType) !== 'pvp_assistant').length,
  });

  return (
    <div style={{ padding: spacing.xl }}>
      <h1 style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>{t('profile_title')}</h1>

      {/* 用户信息卡（登录 / 未登录）· G3-5：整卡可点（登录→个人主页 /u/:id，未登录→登录页；
          对齐 profile_page.dart:400-415；右侧按钮/链接 stopPropagation 与整卡导航并存） */}
      <div
        data-testid="account_card"
        role="button"
        tabIndex={0}
        onClick={() => navigate(account ? `/u/${account.id}` : '/login')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            navigate(account ? `/u/${account.id}` : '/login');
          }
        }}
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          padding: spacing.lg,
          display: 'flex',
          alignItems: 'center',
          gap: spacing.md,
          marginBottom: spacing.lg,
          cursor: 'pointer',
        }}
      >
        {account ? (
          /* 登录头像（服务端权威 → 本地兜底 → 首字符；渲染收敛于共享 UserAvatar） */
          <UserAvatar name={account.username} url={avatarSrc} size={64} fontSize={26} />
        ) : (
          /* 未登录：中性底 + 用户图标（保持登出形态不变） */
          <div
            style={{
              width: 64,
              height: 64,
              borderRadius: '50%',
              background: colors.surfaceSecondaryStrong,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: colors.textTertiary,
            }}
          >
            <User size={26} />
          </div>
        )}
        <div style={{ flex: 1 }}>
          <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>
            {account ? account.username : t('profile_not_logged_in')}
          </div>
          {/* 用户名下方唯一副标题 = 洛奕币余额（2026-11-22 用户口径：不再展示角色与评分；
              余额未加载成功时显示「—」，避免整行消失导致卡片高度跳动）。
              testid 沿用 profile_coins，既有统计/看板选择器不受影响。
              ADR-422：登录态下可点进 /coins 明细（stopPropagation 与整卡「进个人主页」并存）。 */}
          <div
            data-testid="profile_coins"
            role={account ? 'button' : undefined}
            tabIndex={account ? 0 : undefined}
            onClick={
              account
                ? (e) => {
                    e.stopPropagation();
                    navigate('/coins');
                  }
                : undefined
            }
            onKeyDown={
              account
                ? (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      navigate('/coins');
                    }
                  }
                : undefined
            }
            style={{
              ...typography.caption,
              color: colors.textSecondary,
              marginTop: 2,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              cursor: account ? 'pointer' : 'default',
            }}
          >
            {account ? t('profile_coins_value', { coins: coins ?? '—' }) : t('profile_login_desc')}
            {account && <span style={{ fontSize: 11, color: colors.textTertiary }}>›</span>}
          </div>
        </div>
        {!account && (
          <Link
            to="/login"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            style={{
              padding: '10px 20px',
              borderRadius: borderRadius.round,
              background: colors.primary,
              color: '#FFFFFF',
              fontSize: 14,
              fontWeight: 500,
              textDecoration: 'none',
            }}
          >
            {t('profile_login')}
          </Link>
        )}
      </div>

      {/* AI 包月条幅（对齐 Flutter _SubscriptionBanner：品牌色纯背景+点击 toast，功能未上线占位） */}
      <div
        data-testid="profile_ai_banner"
        role="button"
        tabIndex={0}
        onClick={() => toast(t('profile_ai_banner_toast'))}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toast(t('profile_ai_banner_toast'));
          }
        }}
        style={{
          background: colors.primary,
          borderRadius: borderRadius.r18,
          padding: '14px 20px',
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          cursor: 'pointer',
          marginBottom: spacing.lg,
        }}
      >
        <Sparkles size={22} color="#FFFFFF" aria-hidden /> 
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: '#FFFFFF', letterSpacing: -0.15 }}> 
            {t('profile_ai_banner_title')}
          </span>
          <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.8)', letterSpacing: -0.12, marginTop: 2 }}>
            {t('profile_ai_banner_subtitle')}
          </span>
        </div>
        <span
          style={{
            padding: '4px 10px',
            borderRadius: borderRadius.round,
            background: 'rgba(255,255,255,0.2)',
            color: '#FFFFFF',
            fontSize: 11,
            fontWeight: 600,
          }}
        >
          {t('coming_soon')}
        </span>
      </div>

      {/* 快捷统计（对局记录 + 排行榜 + 胜率 3 卡，可点击进入对应页） */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.lg }}>
        <StatCard
          testId="stat_battles"
          Icon={ScrollText}
          label={t('profile_battle_history')}
          value={battleCount > 0 ? String(battleCount) : '--'}
          onClick={() => navigate('/battles')}
        />
        <StatCard
          testId="stat_leaderboard"
          Icon={Trophy}
          label={t('profile_leaderboard')}
          value={account ? (myRank != null ? `#${myRank}` : t('profile_not_ranked')) : '--'}
          onClick={() => navigate('/leaderboard')}
        />
        <StatCard
          testId="stat_winrate"
          Icon={Percent}
          iconColor={winRate != null ? (winRate >= 0.5 ? colors.success : winRate >= 0.4 ? colors.warning : colors.error) : undefined}
          label={t('profile_win_rate')}
          value={account ? (winRate != null ? `${(winRate * 100).toFixed(0)}%` : '--') : '--'}
          onClick={() => navigate('/leaderboard')}
        />
      </div>

      {/* 高频直达（2026-09-30 用户拍板：公告/邀请有礼/反馈从关于页提为「我的」页直达行；
          邀请红点随迁到直达行——红点语义 =「有可领权益」指向邀请页本身，不再经关于页中转） */}
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          overflow: 'hidden',
          marginBottom: spacing.lg,
        }}
      >
        <SettingsRow Icon={Megaphone} title={t('about_announcements')} onClick={() => navigate('/announcements')} />
        <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
        <SettingsRow Icon={MessageSquare} title={t('about_feedback')} onClick={() => navigate('/feedback')} />
        {/* 加入社群（2026-10-25 社群入口批）：QQ/微信/TG/Discord 加群渠道，与公告/反馈同属运营触达入口 */}
        <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
        <SettingsRow Icon={Users} title={t('community_title')} onClick={() => navigate('/community')} />
      </div>

      {/* 通用入口（2026-09-30 方案C强收纳：两行聚合，详情收纳进各自页内部） */}
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          overflow: 'hidden',
        }}
      >
        <SettingsRow Icon={Settings} title={t('settings')} subtitle={t('profile_settings_entry_desc')} onClick={() => navigate('/settings')} />
        <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
        {/* 关于与支持（邀请红点已迁直达行，此处不再挂点） */}
        <SettingsRow Icon={Info} title={t('profile_about_support')} subtitle={t('profile_about_support_desc')} onClick={() => navigate('/about')} />
      </div>
    </div>
  );
}
