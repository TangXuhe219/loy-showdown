/**
 * 在线匹配页（人人匹配 UI 集；ADR-053 AD-2 / AD-3）
 *
 * 流程：进入即入队（出战阵容取自 Hub 选定：`?teamId=` → 上次出战 → 首个可用队伍）
 *      → POST /match/queue → 轮询 /match/queue/wait 直至 matched（room_id + player_id）
 *      → 写入 store → 跳转 /online-battle
 * 取消：POST /match/queue/leave 退队并回首页；卸载时退队（防幽灵排队）
 *
 * 视觉 = 共用 `BattleMatchmaking`（mode='online'：主色 + 搜索图标 + 「搜索对手中...」），
 * **不再有页级标题与选队阶段**（参考端选队在 Showdown Hub，ADR-053 AD-3 禁止项）。
 * AI 回退（服务端 `ai_fallback`）：不暴露 AI 标识，静默转本地 AI 对战（匹配快照 aiSource='fallback'）。
 * 版本门（B19，保留）：探测到需更新 → 阻断弹窗，不进入队列。
 * ✅ 符合 L1-005、L1-010、L1-014、L1-016、L2-011、ADR-053
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, Modal, borderRadius } from '@loyshowdown/shared-ui';
import { loadTeams } from '../data/teamStore';
import { loadLastSelectedTeamId, saveLastSelectedTeamId } from '../utils/selectedTeamMemory';
import { loadPetCatalog } from '../data/petCatalog';
import { loadSkillCatalog } from '../data/skillCatalog';
import { resonanceMagicName } from '../data/lineupCodeService';
import { teamToServerSpec } from '../core/teamToServerSpec';
import { readyPetsFromTeam } from '../core/readyPetSynthesis';
import { freezeTeamCard } from '../core/battleTeamCard';
import { generateRandomAiTeam } from '../core/randomTeamGenerator';
import { MATCH_SNAP_KEY } from '../data/aiBattleSeed';
import { joinQueue, waitQueue, leaveQueue } from '../api/battle';
import { getAccessToken, useAuthStore } from '../stores/authStore';
import { useBattleSettingsStore } from '../stores/battleSettingsStore';
import { useOnlineBattleStore } from '../stores/onlineBattleStore';
import { checkWebUpdateBlocked } from '../utils/webUpdateChecker';
import BattleMatchmaking from '../components/battle/BattleMatchmaking';

/** 撮合轮询间隔（毫秒） */
const POLL_INTERVAL_MS = 1500;

/** 在线匹配页 */
export default function OnlineMatchmakingPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const setMatched = useOnlineBattleStore((s) => s.setMatched);
  const setError = useOnlineBattleStore((s) => s.setError);
  const reset = useOnlineBattleStore((s) => s.reset);
  const setReadyPets = useOnlineBattleStore((s) => s.setReadyPets);
  /** 设置页「允许匹配 AI」开关（入队 allow_ai 真实消费） */
  const allowAiOpponent = useBattleSettingsStore((s) => s.allowAiOpponent);
  /** 玩家行「玩家：昵称」（真实注册昵称） */
  const account = useAuthStore((s) => s.account);
  const player = useAuthStore((s) => s.player);
  const myPlayerName = player?.nickname || account?.username || '';

  /** 已等待秒数（仅展示） */
  const [elapsed, setElapsed] = useState(0);
  /** 撮合中/错误两态（选队阶段已按 ADR-053 移除） */
  const [stage, setStage] = useState<'queuing' | 'error'>('queuing');
  const [localError, setLocalError] = useState<string | null>(null);
  // 版本不一致阻断弹窗（B19：对战入口版本校验）
  const [versionBlocked, setVersionBlocked] = useState(false);
  /** 自动入队只跑一次（StrictMode 双挂载 / 依赖变化不重复入队） */
  const startedRef = useRef(false);

  // 页面卸载时退出队列（防幽灵排队）
  useEffect(() => {
    return () => {
      leaveQueue().catch(() => undefined);
    };
  }, []);

  // 排队计时
  useEffect(() => {
    if (stage !== 'queuing') return;
    const tick = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(tick);
  }, [stage]);

  /** 开始匹配：版本校验 → 入队 → 轮询撮合（进入本页自动触发；重试按钮复用） */
  const handleStart = async () => {
    const token = getAccessToken();
    if (!token) {
      navigate('/login');
      return;
    }
    setStage('queuing');
    setElapsed(0);
    setLocalError(null);
    try {
      // B19 版本校验（对齐 Flutter _blockedByVersionMismatch：需更新 → 阻断弹窗；
      // 探测失败/离线乐观放行，服务端兜底）
      const version = await checkWebUpdateBlocked();
      if (version.blocked) {
        setVersionBlocked(true);
        return;
      }

      // 3v3 选秀真人局（2026-10-15 规划 §3/§4）：format 贯穿同格式撮合；
      // 无队伍门槛（征召页现场配队），不回退本地 AI（真人匹配纯真人）。
      const isDraft3v3 = searchParams.get('format') === 'draft3v3';

      // 出战阵容：URL 透传 → 上次出战（队伍已删则回退）→ 首个可用队伍（Hub 已选定，本页不再选队）
      const teams = loadTeams();
      const lastId = loadLastSelectedTeamId();
      const selectedTeam =
        teams.find((tm) => tm.id === searchParams.get('teamId')) ??
        teams.find((tm) => tm.id === lastId) ??
        teams.find((tm) => tm.slots.filter((s) => s.pet).length >= 2) ??
        teams[0] ??
        null;
      if (!selectedTeam && !isDraft3v3) {
        setStage('error');
        setLocalError(t('online_match_no_team'));
        return;
      }
      if (selectedTeam) saveLastSelectedTeamId(selectedTeam.id);
      // ADR-493 P5：开局冻结我方队伍 id + 队卡快照（选秀 3v3 现场配队无真实队卡 ⇒ 清空）
      if (!isDraft3v3 && selectedTeam) {
        const frozen = freezeTeamCard(selectedTeam);
        useOnlineBattleStore.getState().setMyTeamCard(frozen.teamId, frozen.gamescriptSnapshot);
      } else {
        useOnlineBattleStore.getState().setMyTeamCard(null, null);
      }

      // 1. 队伍 → 服务端 TeamSpec（图鉴/技能目录解析六维与技能）；选秀局入队只需占位
      //    （征召完成后由征召页装配真实队伍）。
      const [forms, skills] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
      const formMap = new Map<number, (typeof forms)[number]['forms'][number]>();
      forms.forEach((fam) => fam.forms.forEach((f) => formMap.set(f.formId, f)));
      const skillMap = new Map(skills.map((s) => [s.id, s]));
      const spec = isDraft3v3
        ? { name: t('draft_live_title'), pets: [], resonance_magic: null }
        : teamToServerSpec(
            selectedTeam!,
            formMap as never,
            skillMap,
            // ADR-405 D8：共鸣魔法随 spec 上传（未配置 ⇒ null）。
            selectedTeam!.magicId != null ? await resonanceMagicName(selectedTeam!.magicId) : null,
          );
      if (!spec) {
        setStage('error');
        setLocalError(t('online_match_no_usable_pet'));
        return;
      }

      // 持久化我方出战精灵到 store（首发确认 + 详情卡数据源；选秀局由征召完成后写入）
      if (!isDraft3v3) setReadyPets(readyPetsFromTeam(selectedTeam!, forms, formMap as never, skillMap));

      // 2. 入队（可能直接撮合成功；allow_ai 消费设置页开关，关闭后超时不回退 AI）
      const q = await joinQueue({
        player_name: isDraft3v3 ? t('draft_live_title') : selectedTeam!.name,
        team: spec,
        format: isDraft3v3 ? 'draft3v3' : 'singles66',
        allow_ai: isDraft3v3 ? false : allowAiOpponent,
      });
      if (q.status === 'matched' && q.room_id && q.player_id) {
        setMatched(q.room_id, q.player_id, null);
        navigate(isDraft3v3 ? '/draft-live' : '/online-battle');
        return;
      }
      if (q.status !== 'queued') {
        throw new Error(q.message ?? t('online_match_queue_error', { status: q.status }));
      }

      // 3. 轮询撮合（超时兜底 60s，对齐 Dart 匹配等待上限）
      const deadline = Date.now() + 60000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
        const w = await waitQueue();
        if (w.status === 'matched' && w.room_id && w.player_id) {
          setMatched(w.room_id, w.player_id, null);
          navigate(isDraft3v3 ? '/draft-live' : '/online-battle');
          return;
        }
        if (w.status === 'ai_fallback') {
          // E3 静默回退：真人暂不可得 → 不暴露 AI 标识，无缝转入本地 AI 对战。
          let aiWasmPets: Array<Record<string, unknown>> = [];
          try {
            aiWasmPets = generateRandomAiTeam(forms, skillMap);
          } catch {
            aiWasmPets = [];
          }
          sessionStorage.setItem(MATCH_SNAP_KEY, JSON.stringify({ player: selectedTeam, ai: aiWasmPets, aiSource: 'fallback' }));
          navigate('/ai-battle/ready');
          return;
        }
        if (w.status !== 'queued' && w.status !== 'unmatched') {
          throw new Error(w.message ?? t('matchmaking_error_status_format', { status: w.status }));
        }
      }
      throw new Error(t('online_match_timeout'));
    } catch (e) {
      setStage('error');
      setLocalError(e instanceof Error ? e.message : t('online_match_failed'));
      setError(e instanceof Error ? e.message : t('online_match_failed_short'));
    }
  };

  // 进入本页即入队（参考端 Hub「开始匹配」→ 匹配页 postFrame 立即入队同口径）
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void handleStart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 取消排队 / 返回 */
  const handleCancel = () => {
    leaveQueue().catch(() => undefined);
    reset();
    navigate('/');
  };

  return (
    <div style={{ padding: spacing.xl }}>
      {stage === 'queuing' && (
        <BattleMatchmaking
          mode="online"
          elapsed={elapsed}
          onCancel={handleCancel}
          playerName={myPlayerName}
          showBroadcastHint={allowAiOpponent && elapsed >= 3}
        />
      )}

      {stage === 'error' && (
        <HarmonyCard style={{ maxWidth: 480, margin: '0 auto', marginTop: spacing.xl }}>
          <div data-testid="online_error_card" style={{ ...typography.body, color: colors.error, textAlign: 'center', padding: spacing.md }}>
            {localError}
          </div>
          <div style={{ display: 'flex', gap: spacing.sm }}>
            <button
              data-testid="online_retry"
              onClick={() => void handleStart()}
              style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.md, border: `1px solid ${colors.borderStrong}`, background: colors.surface, color: colors.text, cursor: 'pointer', fontSize: 14 }}
            >
              {t('online_match_retry')}
            </button>
            <button
              onClick={() => navigate('/')}
              style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.md, border: 'none', background: colors.primary, color: colors.onPrimary, cursor: 'pointer', fontWeight: 600, fontSize: 14 }}
            >
              {t('online_match_back_home')}
            </button>
          </div>
        </HarmonyCard>
      )}

      {/* 版本不一致阻断弹窗（B19：新版本时阻止入队；去更新 = 立即刷新拉取新版本） */}
      <Modal open={versionBlocked} onClose={() => navigate('/')} title={t('version_mismatch_title')} maxWidth={380}>
        <div style={{ ...typography.body, color: colors.textSecondary, lineHeight: 1.7, marginBottom: 18 }}>
          {t('version_mismatch_web_desc')}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm }}>
          <button
            onClick={() => navigate('/')}
            style={{ padding: '10px 20px', borderRadius: borderRadius.round, border: `1px solid ${colors.borderStrong}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, cursor: 'pointer' }}
          >
            {t('home_cancel')}
          </button>
          <button
            data-testid="online_version_reload"
            onClick={() => window.location.reload()}
            style={{ padding: '10px 20px', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('version_mismatch_go_update')}
          </button>
        </div>
      </Modal>
    </div>
  );
}
