/**
 * /ai-battle 桌面离线匹配页（W1 批A A3，2026-09-08；2026-09-21 ADR-053 B2 收敛为共用 UI）
 *
 * 为什么仍需桌面侧独立页（不复用 web AiBattleMatchmakingPage）：
 * - web 版前置 B10 登录门（getAccessToken 为空 → 「需要登录」错误卡），桌面无登录态必死；
 * - 权限端点（POST /feature/ai-opponent/permission）即使被 offlineApiGate 拒绝，其 catch
 *   分支也是 setError 后 return（无本地降级逻辑），实测/读码均确认不可用作兜底。
 * 故保留本页作为**桌面离线变体**，但**视觉与元素不再复制**：改用与在线匹配同一套
 * `BattleMatchmaking`（mode='ai'，ADR-053 AD-2/AD-3），仅保留「跳过登录/权限校验」差异。
 *
 * ✅ 符合 L1-003、L1-012、L1-016、L2-011（复用共用组件，不再复制 markup）、ADR-053
 */
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, useNavigationGuard, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog } from '@web/data/petCatalog';
import { loadSkillCatalog } from '@web/data/skillCatalog';
import { loadTeams } from '@web/data/teamStore';
import { MATCH_SNAP_KEY } from '@web/data/aiBattleSeed';
import { generateRandomAiTeam } from '@web/core/randomTeamGenerator';
import { useAuthStore } from '@web/stores/authStore';
import BattleMatchmaking from '@web/components/battle/BattleMatchmaking';

/** 模拟匹配耗时下限/上限（毫秒，与 web AiBattleMatchmakingPage 同口径） */
const MIN_WAIT_MS = 2000;
const MAX_WAIT_MS = 4000;

/** 桌面离线 AI 匹配页 */
export default function AiBattleMatchmakingLocalPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  /** 玩家出战队伍 id（首页透传；缺省取首个满编/非空队伍） */
  const teamId = searchParams.get('teamId');
  /** 已等待秒数（仅展示） */
  const [elapsed, setElapsed] = useState(0);
  /** 匹配失败提示（无队伍/本地流程异常） */
  const [error, setError] = useState<string | null>(null);
  /** 玩家昵称（已登录时展示玩家行；桌面离线可为空） */
  const account = useAuthStore((s) => s.account);
  const player = useAuthStore((s) => s.player);
  const myPlayerName = player?.nickname || account?.username || '';

  useEffect(() => {
    let cancelled = false;
    // 每秒递增已等待秒数（对齐 web 匹配页 _tickTimer 语义）
    const tick = setInterval(() => setElapsed((s) => s + 1), 1000);

    (async () => {
      try {
        // 1. 选队口径与 web 匹配页一致：teamId 优先，缺省取首个满编队伍（无满编取首个非空）
        const teams = loadTeams();
        const playerTeam = teamId
          ? teams.find((x) => x.id === teamId)
          : teams.find((x) => x.slots.filter((s) => s.pet).length === 6) ?? teams.find((x) => x.slots.some((s) => s.pet));
        if (!playerTeam) {
          if (!cancelled) setError(t('matchmaking_no_team'));
          return;
        }

        // 2. 本地生成 AI 随机队伍（引擎结算用；失败不阻断，与 web 同为空数组兜底）
        let aiWasmPets: Array<Record<string, unknown>> = [];
        try {
          const [catalog, skillList] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
          const skillMap = new Map(skillList.map((s) => [s.id, s]));
          aiWasmPets = generateRandomAiTeam(catalog, skillMap);
        } catch {
          aiWasmPets = [];
        }
        if (cancelled) return;

        // 3. 模拟匹配耗时（2~4 秒随机，对齐 Flutter _kMinWaitMs/_kMaxWaitMs）
        const wait = MIN_WAIT_MS + Math.random() * (MAX_WAIT_MS - MIN_WAIT_MS);
        await new Promise((r) => setTimeout(r, wait));
        if (cancelled) return;

        // 4. 写匹配快照（aiSource='explicit' = 主动选择 AI，不用于训练）→ 首发确认页
        sessionStorage.setItem(MATCH_SNAP_KEY, JSON.stringify({ player: playerTeam, ai: aiWasmPets, aiSource: 'explicit' }));
        clearInterval(tick);
        navigate('/ai-battle/ready');
      } catch {
        if (!cancelled) setError(t('matchmaking_failed'));
      }
    })();

    return () => {
      cancelled = true;
      clearInterval(tick);
    };
  }, [navigate, teamId, t]);

  const handleCancel = () => {
    navigate('/');
  };

  // 浏览器返回守卫（对齐 Flutter ai_battle_matchmaking_page.dart PopScope canPop:false，
  // 返回即取消匹配）：confirmLeave 触发的卸载会置 cancelled 终止匹配链路；error 态不拦。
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
          <button onClick={() => navigate('/')} style={{ width: '100%', padding: '10px 0', borderRadius: borderRadius.md, border: 'none', background: colors.primary, color: colors.onPrimary, cursor: 'pointer', fontWeight: 600, fontSize: 14 }}>
            {t('back')}
          </button>
        </HarmonyCard>
      ) : (
        <BattleMatchmaking mode="ai" elapsed={elapsed} onCancel={handleCancel} playerName={myPlayerName} />
      )}
    </div>
  );
}
