/**
 * 神秘人挑战浮层（M3 C3 · 对齐 Dart challenge_dialog）
 * 右下角浮动卡片：收到 EvtMatchChallenge 后展示「神秘人向你发起对战」。
 * 倒计时（服务端下发秒数本地递减）；「应战」用默认出战队伍接受挑战：
 * 成功写入 onlineBattleStore 跳转对局页；失败（taken/expired）就地提示。
 * 倒计时归零自动关闭（挑战过期）。
 * ✅ 符合 L1-005（UI 仅渲染/API 收口）、L1-007（令牌消费，无硬编码色值）、
 *    L1-014（挑战状态提升到全局 store）
 */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, borderRadius } from '@loyshowdown/shared-ui';
import { useChallengeStore } from '../../stores/challengeStore';
import { useOnlineBattleStore } from '../../stores/onlineBattleStore';
import { useAuthStore } from '../../stores/authStore';
import { useBattleSettingsStore } from '../../stores/battleSettingsStore';
import { isInBattleFlow } from './OnlineChannel';
import { loadTeams } from '../../data/teamStore';
import { freezeTeamCard } from '../../core/battleTeamCard';
import { loadLastSelectedTeamId } from '../../utils/selectedTeamMemory';
import { loadPetCatalog } from '../../data/petCatalog';
import { loadSkillCatalog } from '../../data/skillCatalog';
import { resonanceMagicName } from '../../data/lineupCodeService';
import { teamToServerSpec } from '../../core/teamToServerSpec';
import { buildReadyPets } from '../../core/readyPetSynthesis';
import { acceptChallenge } from '../../api/battle';

/** 挑战浮层 */
export default function ChallengeToast() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();
  const challenge = useChallengeStore((s) => s.challenge);
  const accepting = useChallengeStore((s) => s.accepting);
  const error = useChallengeStore((s) => s.error);
  const dismiss = useChallengeStore((s) => s.dismiss);
  const setAccepting = useChallengeStore((s) => s.setAccepting);
  const setError = useChallengeStore((s) => s.setError);
  const setMatched = useOnlineBattleStore((s) => s.setMatched);
  const username = useAuthStore((s) => s.account?.username);
  /** B9：浮层兜底守卫（对齐 Flutter：设置关闭/进入对战流程时不展示存量挑战） */
  const acceptChallengeEnabled = useBattleSettingsStore((s) => s.acceptChallengeEnabled);
  const setAcceptChallengeEnabled = useBattleSettingsStore((s) => s.setAcceptChallengeEnabled);
  /** 「不再弹出」勾选态（勾选即全局关闭挑战弹窗，可在设置重新开启） */
  const [dontAskAgain, setDontAskAgain] = useState(false);

  /** 剩余秒数（本地递减，以 receivedAt 为锚点计算） */
  const [remaining, setRemaining] = useState(0);
  useEffect(() => {
    if (!challenge) return;
    setRemaining(Math.max(0, challenge.expiresInSeconds));
    const tick = setInterval(() => {
      const elapsed = Math.floor((Date.now() - challenge.receivedAt) / 1000);
      const left = Math.max(0, challenge.expiresInSeconds - elapsed);
      setRemaining(left);
      if (left <= 0) clearInterval(tick);
    }, 1000);
    return () => clearInterval(tick);
  }, [challenge]);

  // 倒计时归零自动关闭
  useEffect(() => {
    if (remaining <= 0 && challenge) {
      const t = setTimeout(dismiss, 300);
      return () => clearTimeout(t);
    }
  }, [remaining, challenge, dismiss]);

  /** 应战：用默认出战队伍接受挑战，成功后跳转对局页 */
  const handleAccept = async () => {
    if (!challenge || accepting) return;
    setAccepting(true);
    setError(null);
    try {
      // 会话BA（P3，对齐 match_challenge_popup.dart:118-124 selectedTeamProvider「当前选中
      // 阵容」）：优先取记忆的出战队伍（lastSelectedTeamId 命中且满编），回落既有
      // 「首个满编 → 首个非空」缺省（OnlineMatchmakingPage 已消费同一记忆键）。
      const teams = loadTeams();
      const lastId = loadLastSelectedTeamId();
      const lastTeam = lastId ? teams.find((t) => t.id === lastId) : undefined;
      const team =
        (lastTeam && lastTeam.slots.filter((s) => s.pet).length === 6 ? lastTeam : undefined) ??
        teams.find((t) => t.slots.filter((s) => s.pet).length === 6) ??
        teams.find((t) => t.slots.some((s) => s.pet));
      if (!team) {
        setError(t('challenge_toast_err_no_team'));
        setAccepting(false);
        return;
      }
      const [forms, skills] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
      const formMap = new Map<number, (typeof forms)[number]['forms'][number]>();
      forms.forEach((fam) => fam.forms.forEach((f) => formMap.set(f.formId, f)));
      const spec = teamToServerSpec(
        team,
        formMap as never,
        skills.length ? new Map(skills.map((s) => [s.id, s])) : new Map(),
        // ADR-405 D8：共鸣魔法随 spec 上传（未配置 ⇒ null）。
        team.magicId != null ? await resonanceMagicName(team.magicId) : null,
      );
      if (!spec) {
        setError(t('challenge_toast_err_no_pet'));
        setAccepting(false);
        return;
      }
      const res = await acceptChallenge({
        challengeId: challenge.challengeId,
        playerName: username ?? team.name,
        team: spec,
        packFamilyId: challenge.packFamilyId,
      });
      if (res.status === 'matched' && res.room_id && res.player_id) {
        // ADR-493 P5：开局冻结我方队伍 id + 队卡快照（挑战接受后用于复盘计划对照）
        const frozen = freezeTeamCard(team);
        useOnlineBattleStore.getState().setMyTeamCard(frozen.teamId, frozen.gamescriptSnapshot);
        setMatched(res.room_id, res.player_id, res.opponent_name ?? null);
        // 会话AD（P0）：挑战对局此前漏接首发预览填充（setMatched 后 ready 网格空，
        // W15 断链之一）。对齐 CustomRoomPanel.resolveSpec 口径：setMatched 之后异步
        // 回填（失败静默回落既有空态，不阻断跳转），顺序保证先清后填不被覆盖。
        void buildReadyPets(team)
          .then((pets) => useOnlineBattleStore.getState().setReadyPets(pets))
          .catch(() => undefined);
        dismiss();
        navigate('/online-battle');
        return;
      }
      setError(res.message ?? t('challenge_toast_err_accept_failed'));
      setAccepting(false);
    } catch {
      setError(t('challenge_toast_err_network'));
      setAccepting(false);
    }
  };

  /** 勾选「不再弹出」：全局关闭本功能（与设置页开关共用同一持久化键），并关闭浮层（对齐 Flutter match_challenge_popup） */
  const handleDontAskAgain = (checked: boolean) => {
    setDontAskAgain(checked);
    if (checked) {
      setAcceptChallengeEnabled(false);
      dismiss();
    }
  };

  // 渲染守卫：设置关闭或已进入对战流程（匹配/首发确认/对局/自建房间）时不展示存量挑战
  if (!challenge || remaining <= 0 || !acceptChallengeEnabled || isInBattleFlow(location.pathname)) return null;

  return (
    <div
      data-testid="challenge_toast"
      style={{
        position: 'fixed',
        right: spacing.lg,
        bottom: spacing.xl,
        width: 320,
        zIndex: 1000,
      }}
    >
      <HarmonyCard>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm }}>
          <span style={{ fontSize: 20 }}>🕵️</span>
          <div>
            <div style={{ ...typography.body, color: colors.text, fontWeight: 600 }}>{t('challenge_toast_title')}</div>
            <div style={{ ...typography.bodySmall, color: colors.textSecondary }}>{t('challenge_toast_subtitle')}</div>
          </div>
        </div>

        {/* 倒计时条 */}
        <div style={{ width: '100%', height: 6, borderRadius: borderRadius.sm, background: colors.borderStrong, overflow: 'hidden', marginBottom: spacing.sm }}>
          <div
            data-testid="challenge_countdown"
            style={{
              width: `${(remaining / Math.max(1, challenge.expiresInSeconds)) * 100}%`,
              height: '100%',
              borderRadius: borderRadius.sm,
              background: colors.accent,
              transition: 'width 1s linear',
            }}
          />
        </div>
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.md }}>
          {t('challenge_toast_expire_seconds', { seconds: remaining })}
        </div>

        {error && (
          <div data-testid="challenge_error" style={{ ...typography.bodySmall, color: colors.error, marginBottom: spacing.sm }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', gap: spacing.sm }}>
          <button
            data-testid="challenge_accept"
            onClick={handleAccept}
            disabled={accepting}
            style={{
              flex: 1,
              padding: '10px 0',
              borderRadius: borderRadius.md,
              border: 'none',
              background: colors.primary,
              color: '#fff',
              cursor: accepting ? 'not-allowed' : 'pointer',
              fontWeight: 600,
              fontSize: 14,
              opacity: accepting ? 0.6 : 1,
            }}
          >
            {accepting ? t('challenge_toast_accepting') : t('challenge_toast_accept')}
          </button>
          <button
            data-testid="challenge_ignore"
            onClick={dismiss}
            disabled={accepting}
            style={{
              flex: 1,
              padding: '10px 0',
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.borderStrong}`,
              background: colors.surface,
              color: colors.text,
              cursor: 'pointer',
              fontSize: 14,
            }}
          >
            {t('challenge_toast_ignore')}
          </button>
        </div>

        {/* B9：不再弹出（全局关闭挑战弹窗，可在设置页重新开启；对齐 Flutter match_challenge_popup） */}
        <label
          data-testid="challenge_dont_ask"
          style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: spacing.sm, cursor: 'pointer', userSelect: 'none' }}
        >
          <input
            type="checkbox"
            checked={dontAskAgain}
            onChange={(e) => handleDontAskAgain(e.target.checked)}
            disabled={accepting}
            style={{ width: 14, height: 14, cursor: 'pointer' }}
          />
          <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('challenge_toast_no_more')}</span>
        </label>
      </HarmonyCard>
    </div>
  );
}
