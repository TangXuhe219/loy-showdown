/**
 * AI 对战匹配页（人人匹配 UI 集；ADR-053 AD-2 / AD-3）
 *
 * - 视觉 = 共用 `BattleMatchmaking`（mode='ai'：暖橙主题 + 机器人图标 + AI 文案），
 *   与在线匹配**同一套 UI**（参考端 `matchmaking_page.dart` 单页双模式口径）。
 * - 读取玩家出战队伍（`?teamId=` 从队伍库加载，缺省取首个满编/非空队伍）
 * - 后台生成 AI 随机队伍（generateRandomAiTeam），模拟 2~4 秒匹配耗时
 * - 匹配"成功"后写入 sessionStorage 快照，跳转首发确认页（/ai-battle/ready）
 * - 取消按钮：返回首页（不进入对局中）
 * - 权限门（B10，保留）：未登录 / 无资格 / 会话过期 / 校验失败 / 网络异常 → 错误卡
 * - 不暴露"本地/离线"字样，全程表现为"AI 对战"
 * ✅ 符合 L1-003、L1-012、L1-016、L2-011、ADR-053
 */
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, useNavigationGuard, borderRadius } from '@loyshowdown/shared-ui';
import client from '../api/client';
import { getAccessToken, useAuthStore } from '../stores/authStore';
import { loadPetCatalog } from '../data/petCatalog';
import { loadSkillCatalog } from '../data/skillCatalog';
import { loadTeams } from '../data/teamStore';
import { MATCH_SNAP_KEY } from '../data/aiBattleSeed';
import { generateRandomAiTeam } from '../core/randomTeamGenerator';
import BattleMatchmaking from '../components/battle/BattleMatchmaking';

/** 模拟匹配耗时下限/上限（毫秒，对齐 Flutter _kMinWaitMs/_kMaxWaitMs） */
const MIN_WAIT_MS = 2000;
const MAX_WAIT_MS = 4000;

/** AI 对手权限校验响应（对齐 Flutter ai_opponent_permission_provider：POST /feature/ai-opponent/permission） */
interface AiPermissionResponse {
  hasPermission: boolean;
  sessionToken?: string | null;
  modelKey?: string | null;
}

/** AI 对战匹配页 */
export default function AiBattleMatchmakingPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  /** 玩家出战队伍 id（首页选队透传） */
  const teamId = searchParams.get('teamId');
  /** 测试钩子：noauto=1 禁用自动跳转（断言引擎用，保持页面稳定） */
  const noAuto = searchParams.get('noauto') === '1';
  /** 已等待秒数（仅展示） */
  const [elapsed, setElapsed] = useState(0);
  /** 玩家队伍加载失败提示 */
  const [error, setError] = useState<string | null>(null);
  /** 玩家昵称（玩家行展示，对齐人人匹配页） */
  const account = useAuthStore((s) => s.account);
  const player = useAuthStore((s) => s.player);
  const myPlayerName = player?.nickname || account?.username || '';

  useEffect(() => {
    let cancelled = false;
    // 每秒递增已等待秒数（对齐 Flutter _tickTimer）
    const tick = setInterval(() => setElapsed((s) => s + 1), 1000);
    // 测试钩子：noauto 时不自动跳转
    if (noAuto) return () => clearInterval(tick);

    (async () => {
      try {
        // 0. B10 前置服务端 AI 权限校验（对齐 Flutter AiOpponentPermissionService.check：
        //    未登录 → Denied；401 → 登录失效；hasPermission=false → 无资格；
        //    网络/非 200 → Unavailable。任一不通过 → 错误卡片并列阻塞，不进入匹配）。
        if (!getAccessToken()) {
          if (!cancelled) setError(t('ai_perm_need_login'));
          return;
        }
        try {
          const res = await client.post<AiPermissionResponse>('/feature/ai-opponent/permission');
          if (cancelled) return;
          if (!res.data?.hasPermission) {
            setError(t('ai_perm_denied'));
            return;
          }
        } catch (e) {
          if (cancelled) return;
          const status = (e as { response?: { status?: number } }).response?.status;
          if (status === 401) setError(t('ai_perm_session_expired'));
          else if (status != null) setError(t('ai_perm_check_failed', { status }));
          else setError(t('ai_perm_network'));
          return;
        }

        // 1. 加载玩家队伍（从队伍库按 teamId；缺省取首个满编队伍，无满编队伍时取首个非空
        const teams = loadTeams();
        const playerTeam = teamId
          ? teams.find((t) => t.id === teamId)
          : teams.find((t) => t.slots.filter((s) => s.pet).length === 6) ?? teams.find((t) => t.slots.some((s) => s.pet));
        if (!playerTeam) {
          setError(t('matchmaking_no_team'));
          return;
        }

        // 2. 后台生成 AI 随机队伍（真实对局环境多样，引擎结算用；失败不阻断流程）
        let aiWasmPets: Array<Record<string, unknown>> = [];
        try {
          const [catalog, skillList] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
          const skillMap = new Map(skillList.map((s) => [s.id, s]));
          aiWasmPets = generateRandomAiTeam(catalog, skillMap);
        } catch {
          aiWasmPets = [];
        }
        if (cancelled) return;

        // 3. 模拟"服务端正在匹配 AI 对手"的耗时（2~4 秒随机）
        const wait = MIN_WAIT_MS + Math.random() * (MAX_WAIT_MS - MIN_WAIT_MS);
        await new Promise((r) => setTimeout(r, wait));
        if (cancelled) return;

        // 4. 匹配"成功"：写入匹配快照（aiSource='explicit' = 主动选择 AI，不用于训练）
        sessionStorage.setItem(MATCH_SNAP_KEY, JSON.stringify({ player: playerTeam, ai: aiWasmPets, aiSource: 'explicit' }));
        clearInterval(tick);
        navigate('/ai-battle/ready');
      } catch {
        if (!cancelled) {
          setError(t('matchmaking_failed'));
        }
      }
    })();

    return () => {
      cancelled = true;
      clearInterval(tick);
    };
  }, [navigate, noAuto, teamId, t]);

  const handleCancel = () => {
    navigate('/');
  };

  // 浏览器返回守卫（对齐 Flutter PopScope canPop:false，返回即取消匹配）：
  // 匹配已失败/结束（error 态）不拦，与 Flutter 匹配结束可自由返回一致。
  useNavigationGuard({
    when: !error,
    onBlocked: ({ confirmLeave }) => confirmLeave(),
  });

  return (
    <div style={{ padding: spacing.xl }}>
      {error ? (
        <HarmonyCard style={{ maxWidth: 480, margin: '0 auto', marginTop: spacing.xl }}>
          <div data-testid="match_error" style={{ ...typography.body, color: colors.error, textAlign: 'center', padding: spacing.md }}>
            {error}
          </div>
          <button
            onClick={() => navigate('/')}
            style={{ width: '100%', padding: '10px 0', borderRadius: borderRadius.md, border: 'none', background: colors.primary, color: colors.onPrimary, cursor: 'pointer', fontWeight: 600, fontSize: 14 }}
          >
            {t('back')}
          </button>
        </HarmonyCard>
      ) : (
        <BattleMatchmaking mode="ai" elapsed={elapsed} onCancel={handleCancel} playerName={myPlayerName} />
      )}
    </div>
  );
}
