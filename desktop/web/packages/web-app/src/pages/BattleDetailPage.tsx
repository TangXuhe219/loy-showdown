/**
 * 对局详情页（ADR-496 页面重做；数据源对齐 ADR-143/293/296/333/419/493）
 *
 * 布局（2026-12-16 用户确认稿件）：
 * - 顶行：返回对局历史 + 分享 / 反馈（统一按钮体系）；
 * - 头部 Hero 卡：结果色块 + 双方队名与 6 槽头像 + 可折叠「双方配置」；
 * - 主区顺序：回放（或显式空态）→ 对局总结 → 回合记录；
 * - 回放是单一校准结果（不再暴露「真值 / 影子」二选一与差异术语）；
 * - 本机 / 云端 PVP / 云端全模式三种详情共用同一 Hero 外壳（BattleDetailHero）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-008/L2-018（令牌化）、L1-016（多形态收敛）、L1-019（缺数据不造）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, FileText, Film, Share2 } from 'lucide-react';
import {
  colors,
  spacing,
  typography,
  HarmonyCard,
  EmptyState,
  borderRadius,
  tint,
} from '@loyshowdown/shared-ui';
import { getBattleRecord, type BattleRecord } from '../data/battleRecordStore';
// ADR-143：对局回放（IndexedDB 影子帧；对战 UI 逐回合拖动）
import { getReplayForBattle, saveReplay, type ReplayRecord } from '../data/replayStore';
import BattleReplayPanel from '../components/battle/BattleReplayPanel';
// ADR-333 P3：真值回放（服务端 replay_facts/v1；跨设备对局也能回放）
import TruthReplayPanel from '../components/battle/TruthReplayPanel';
import { fetchReplayFacts, type ReplayFactsPayload } from '../api/replayFacts';
// 2026-11-24：影子帧云端存储（云端回放 = 本机影子回放；缓存优先）
import { fetchReplayFrames } from '../api/replayFrames';
// 2026-11-24（用户口径：本机采集=本机最全）：真值事实本机落库（上传失败也不丢本机回放）
import { getLocalReplayFacts } from '../data/replayFactsStore';
import { petNamesOf } from '../core/battleSnapshot';
import { anyRosterDetails, richSlotsFromSnapshot, rosterFromCloudLineup } from '../core/battleRoster';
import BattleTeamRoster from '../components/battle/BattleTeamRoster';
import BattleDetailHero from '../components/battle/BattleDetailHero';
import { MiniTag, splitEndedAt } from '../components/battle/battleCardShared';
// ADR-293：云端记录详情（三端共享的助手实战局；本机无记录时回退云端）
import { getMyPvpRecord, type CloudBattleRecord, type CloudBattleRankSide } from '../api/pvpHistory';
import {
  deleteMyClientBattleRecord,
  getMyClientBattleRecord,
  type ClientBattleRecord,
} from '../api/battleRecords';
import {
  modeOfLocal,
  slotsFromClientPayload,
  slotsFromCloudPets,
  slotsFromLocalSnapshot,
} from '../core/battleHistory';
import { getAccessToken, useAuthStore } from '../stores/authStore';
// B18：结构化事件 tile 渲染（文案/配色对齐 Flutter battle_event_tile.dart，共享同一实现）
import { EVENT_SIDE_COLOR, eventToView, parseEventsJson, useSkillNameResolver } from '../components/battle/battleEventView';
import { buildRoundActionEvents } from '../components/battle/battleBannerLines';
import { DamageDerivationToggle, derivationOf } from '../components/battle/DamageDerivation';
import { BattleFeedbackButton } from '../components/battle/BattleFeedbackButton';
import BattleShareModal from '../components/share/BattleShareModal';
import BattleReplayAi from '../components/battle/BattleReplayAi';
import { deleteBattleReviewByRecord } from '../api/battleSummaryApi';

/** 结束原因标签（对齐 Flutter _endReasonLabel，i18n 化） */
function endReasonLabel(reason: string, t: (key: string) => string): string {
  switch (reason) {
    case 'lives_depleted':
      return t('battle_end_reason_lives_depleted');
    case 'forfeit':
      return t('battle_end_reason_forfeit');
    // W35/6C-6：服务端拆分断线判负（超时/通道关闭）与主动投降。
    case 'disconnect_timeout':
      return t('battle_end_reason_disconnect_timeout');
    case 'disconnect':
      return t('battle_end_reason_disconnect');
    case 'all_pets_fainted':
      return t('battle_end_reason_all_fainted');
    case 'max_turns':
      return t('battle_end_reason_max_turns');
    default:
      return reason;
  }
}

/** 从本机阵容快照 JSON 解析 6 槽精灵名（`buildSideSnapshotJson` 产物：`[{name},...]`）；
 *  解析失败/快照缺失 ⇒ 全 null（回放面板显示未知，不伪造，L1-019）。 */
function namesFromTeamSnapshot(json: string | undefined): Array<string | null> {
  const empty = Array.from({ length: 6 }, () => null as string | null);
  if (!json) return empty;
  try {
    const arr = JSON.parse(json) as Array<Record<string, unknown>>;
    if (!Array.isArray(arr)) return empty;
    const names = petNamesOf(arr);
    return Array.from({ length: 6 }, (_, i) => names[i] ?? null);
  } catch {
    return empty;
  }
}

/** 对局来源标签（对齐 Android BattleRecord.matchTypeLabel；i18n 化）。
 * 2026-09-01 契约修正：本地 AI 对战落库 pvp_ai + source=local_sim（对齐 Flutter），
 * 标签需按 source 区分「本地 AI 对战」与「在线 AI 对战」（Android 统一标「AI 对战」，Web 更细）。 */
function matchTypeLabel(type: BattleRecord['matchType'], source: BattleRecord['source'], t: (key: string) => string): string {
  switch (type) {
    case 'pvp_ai':
      return source === 'local_sim' ? t('battle_match_type_pvp_ai_local') : t('battle_match_type_pvp_ai');
    case 'pvp_human':
      return t('battle_match_type_pvp_human');
    case 'assistant_sim':
      return t('battle_match_type_assistant_sim');
    case 'manual_record':
      return t('battle_match_type_manual_record');
    case 'local_sim':
      return t('battle_match_type_local_sim');
    case 'draft_pve':
      return t('battle_match_type_draft_pve');
    case 'draft_pvp':
      // ADR-293：此前缺该分支 ⇒ 3v3 选秀真人局被误显为「本地模拟」。
      return t('battle_match_type_draft_pvp');
    default:
      return t('battle_match_type_local_sim');
  }
}

function resultShortLabel(result: BattleRecord['result'], t: (key: string) => string): string {
  return result === 'win'
    ? t('battle_list_result_win_short')
    : result === 'loss'
      ? t('battle_list_result_loss_short')
      : t('battle_list_result_unknown_short');
}

/** 回放无画面空态卡（本机旧记录 / 云端无回放共用）。 */
function ReplayEmptyCard({
  note,
  hasTurns,
  onShowTurns,
  testId,
}: {
  note: string;
  hasTurns?: boolean;
  onShowTurns?: () => void;
  testId?: string;
}): React.ReactElement {
  const { t } = useTranslation();
  return (
    <HarmonyCard style={{ marginBottom: spacing.md }} padding={spacing.lg}>
      <div data-testid={testId}>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.s10, flexWrap: 'wrap' }}>
          <h2
            style={{
              ...typography.titleLarge,
              fontWeight: 700,
              color: colors.text,
              margin: 0,
              lineHeight: 1.3,
            }}
          >
            {t('replay_title')}
          </h2>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              height: 24,
              padding: `0 ${spacing.s10}px`,
              borderRadius: borderRadius.round,
              background: colors.backgroundSecondary,
              color: colors.textSecondary,
              ...typography.caption,
              fontWeight: 600,
              whiteSpace: 'nowrap',
            }}
          >
            {t('replay_no_view_badge')}
          </span>
        </div>
        <div
          style={{
            marginTop: spacing.md,
            background: colors.backgroundSecondary,
            borderRadius: borderRadius.xl,
            padding: `${spacing.xxl}px ${spacing.lg}px`,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            textAlign: 'center',
            gap: spacing.xs,
          }}
        >
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: borderRadius.full,
              background: colors.surface,
              color: colors.textSecondary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: spacing.xs,
            }}
          >
            <Film size={20} aria-hidden="true" />
          </div>
          <div style={{ ...typography.bodySmall, fontWeight: 600, color: colors.text }}>
            {t('battle_detail_replay_empty_title')}
          </div>
          <div style={{ ...typography.caption, color: colors.textSecondary, maxWidth: 420 }}>
            {note}
          </div>
          {hasTurns && onShowTurns && (
            <button
              type="button"
              onClick={onShowTurns}
              style={{
                marginTop: spacing.sm,
                height: 36,
                padding: `0 ${spacing.lg}px`,
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.primarySoft,
                color: colors.primary,
                ...typography.bodySecondary,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('battle_detail_show_turns')}
            </button>
          )}
        </div>
      </div>
    </HarmonyCard>
  );
}

/** 顶部操作按钮统一外观（分享 / 反馈 / 删除等）。 */
function topButtonStyle(primary = false): React.CSSProperties {
  return {
    height: 36,
    padding: `0 ${spacing.s14}px`,
    borderRadius: borderRadius.round,
    border: 'none',
    background: primary ? colors.primarySoft : 'transparent',
    color: primary ? colors.primary : colors.textSecondary,
    display: 'inline-flex',
    alignItems: 'center',
    gap: spacing.s6,
    ...typography.bodySecondary,
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

/** 对局详情 */
export default function BattleDetailPage() {
  const { battleId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { t } = useTranslation();
  const account = useAuthStore((s) => s.account);
  // 数据通道：本地 battles 存储（对局结束自动写入，见 battleRecordStore）；无记录不回退演示数据。
  // ADR-293：云端分页项的 id 是游戏 battleId，桌面助手本地记录 id 为 `gb_<battleId>` ⇒ 两种都查。
  const battle = useMemo(
    () => (battleId ? getBattleRecord(battleId) ?? getBattleRecord(`gb_${battleId}`) : undefined),
    [battleId],
  );

  // 2026-11-27：双方阵容「已知信息」——本机快照全键读取（旧读取器只取名字，把
  // nature_name/bloodline_*/trait_name/skills 全丢了）。助手实战局/本地 AI 局有配置，
  // AI 种子队只有名字 ⇒ 组件按槽标注来源，未知显示「未采集」。
  const myRoster = useMemo(
    () => richSlotsFromSnapshot(battle?.myTeamSnapshot),
    [battle?.myTeamSnapshot],
  );
  const oppRoster = useMemo(
    () => richSlotsFromSnapshot(battle?.opponentTeamSnapshot),
    [battle?.opponentTeamSnapshot],
  );
  // 头部 6 槽头像用统一视图投影（含随机位真实形态）；与阵容详情共用同一份快照。
  const mySlots = useMemo(
    () => slotsFromLocalSnapshot(battle?.myTeamSnapshot),
    [battle?.myTeamSnapshot],
  );
  const oppSlots = useMemo(
    () => slotsFromLocalSnapshot(battle?.opponentTeamSnapshot),
    [battle?.opponentTeamSnapshot],
  );

  /** ADR-337：反馈载荷用的逐回合事件（记录里存的是 JSON 字符串数组；旧记录无此字段 ⇒ 空）。 */
  const feedbackTurns = useMemo(
    () =>
      (battle?.turns ?? [])
        .filter((t) => (t.structuredEvents?.length ?? 0) > 0)
        .map((t) => ({
          turn: t.turn,
          events: (t.structuredEvents ?? [])
            .map((raw) => parseEventsJson(`[${raw}]`)[0])
            .filter((e): e is NonNullable<typeof e> => Boolean(e)),
        })),
    [battle],
  );
  // 本机无记录 ⇒ 回退云端单条（详情深链；未登录/不存在如实空态）。
  const [cloudRecord, setCloudRecord] = useState<CloudBattleRecord | null>(null);
  // ADR-296：云端全模式记录（其他设备同步来的本地模式局）
  const [clientRecord, setClientRecord] = useState<ClientBattleRecord | null>(null);
  // ADR-296 Q4 闭环：本机记录在云端也有同步副本 ⇒ 本机详情里也能删除云端副本
  const [localCloudCopy, setLocalCloudCopy] = useState<ClientBattleRecord | null>(null);
  const [localCloudDeleted, setLocalCloudDeleted] = useState(false);
  const [deletingLocalCloud, setDeletingLocalCloud] = useState(false);
  const [localCloudDeleteError, setLocalCloudDeleteError] = useState<string | null>(null);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudError, setCloudError] = useState(false);
  useEffect(() => {
    let alive = true;
    setCloudRecord(null);
    setClientRecord(null);
    setCloudError(false);
    if (!battleId || battle || !account || !getAccessToken()) {
      setCloudLoading(false);
      return () => { alive = false; };
    }
    setCloudLoading(true);
    void (async () => {
      try {
        const pvp = await getMyPvpRecord(battleId);
        if (!alive) return;
        if (pvp) {
          setCloudRecord(pvp);
          return;
        }
        // PVP 通道没有 ⇒ 再查全模式记录通道（ADR-296；recordUid 深链）
        const clientRow = await getMyClientBattleRecord(battleId);
        if (alive) setClientRecord(clientRow);
      } catch {
        if (alive) setCloudError(true);
      } finally {
        if (alive) setCloudLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [battleId, battle, account]);
  // ADR-296 Q4 闭环：本机命中时按 local.id 查一次全模式通道（recordUid == 本机记录 id）
  useEffect(() => {
    let alive = true;
    setLocalCloudCopy(null);
    setLocalCloudDeleted(false);
    setLocalCloudDeleteError(null);
    if (!battle || !account || !getAccessToken()) return () => { alive = false; };
    void getMyClientBattleRecord(battle.id)
      .then((row) => {
        if (alive) setLocalCloudCopy(row);
      })
      .catch(() => {
        // 查询失败只影响「删除云端副本」入口，不影响详情
      });
    return () => { alive = false; };
  }, [battle, account]);

  /** 删除本机记录对应的云端副本（仅云端；本机记录不动）。 */
  const deleteLocalCloudCopy = async (): Promise<void> => {
    if (!localCloudCopy) return;
    if (!window.confirm(t('battle_detail_client_delete_confirm'))) return;
    setDeletingLocalCloud(true);
    setLocalCloudDeleteError(null);
    try {
      await deleteMyClientBattleRecord(localCloudCopy.recordUid);
      // ADR-493 D7：删除对局记录联动删除已上传的对局总结（best-effort，失败不阻断删除）
      void deleteBattleReviewByRecord(localCloudCopy.recordUid).catch(() => undefined);
      setLocalCloudCopy(null);
      setLocalCloudDeleted(true);
    } catch {
      setLocalCloudDeleteError(t('battle_detail_client_delete_failed'));
    } finally {
      setDeletingLocalCloud(false);
    }
  };
  // N4-②：显式技能名 resolver（冷启动直进本页时无全局注册器；hook 须置于 if(!battle) 早返回之前）
  const skillNameOf = useSkillNameResolver();
  // ADR-143：回放帧异步读取（IndexedDB）；无回放/读失败 = 不显示回放区（不阻断详情页）。
  const [replay, setReplay] = useState<ReplayRecord | null>(null);
  const [replayTurn, setReplayTurn] = useState<number | null>(null);
  // 2026-12-25：从对局总结通知/反馈问题跳入时定位到对局总结区块（?summary=1[&turn=N]）
  useEffect(() => {
    if (searchParams.get('summary') !== '1') return;
    const turnRaw = searchParams.get('turn');
    const turnNum = turnRaw ? Number(turnRaw) : NaN;
    if (Number.isInteger(turnNum) && turnNum > 0) setReplayTurn(turnNum);
    const timer = window.setTimeout(() => {
      document.getElementById('battle-summary')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [searchParams, battleId]);
  // ADR-493：对局概况分享卡弹层
  const [shareOpen, setShareOpen] = useState(false);
  // 2026-11-23（ADR-388）：回合记录默认「行动」视图（只保留行动行）；
  // 「详细」保留阶段头与状态/特性等全量事件（诊断用）。
  const [detailedTurns, setDetailedTurns] = useState(false);
  const turnsRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    let alive = true;
    setReplay(null);
    setReplayTurn(null);
    if (!battleId) return () => { alive = false; };
    // 2026-11-24（用户口径：本机与云端必须互相兜底，不能“云端没有本地有就看不到”）：
    // 本机回放帧（键=记录 id）→ 云端回放帧（键=游戏 battleId，拉到即落本机缓存）→ 都没有走回放事实。
    void (async () => {
      const gameBattleId = (battle?.battleId ?? '').trim() || battleId;
      let usable = await getReplayForBattle(battle?.id ?? battleId).catch(() => null);
      if (!usable || usable.frames.length === 0) {
        const fetched = await fetchReplayFrames(gameBattleId);
        if (fetched) {
          await saveReplay({ battleId, endedAt: Date.now(), frames: fetched.frames }).catch(() => false);
          usable = await getReplayForBattle(battle?.id ?? battleId).catch(() => null);
        }
      }
      if (!alive) return;
      const rec = usable && usable.frames.length > 0 ? usable : null;
      setReplay(rec);
      // 2026-10-19 用户口径：进入对局即落在第一回合，不再额外点一次「回放」。
      if (rec) setReplayTurn(rec.frames[0]?.turn ?? null);
    })();
    return () => { alive = false; };
  }, [battleId, battle?.battleId]);

  // 2026-11-24：本机回放事实（本机采集时已在本地落库，键=游戏 battleId）→ 云端回放事实（老局兜底）。
  // 回放帧缺席时用回放事实呈现（有舞台动效），不再“本机什么都没有”。
  const [localFacts, setLocalFacts] = useState<ReplayFactsPayload | null>(null);
  useEffect(() => {
    let alive = true;
    setLocalFacts(null);
    if (!battleId) return () => { alive = false; };
    void (async () => {
      const gameBattleId = (battle?.battleId ?? '').trim() || battleId;
      const local = await getLocalReplayFacts(gameBattleId);
      if (local?.turns?.length) {
        if (alive) setLocalFacts(local);
        return;
      }
      const cloud = await fetchReplayFacts(gameBattleId);
      if (alive && cloud?.turns?.length) setLocalFacts(cloud);
    })();
    return () => { alive = false; };
  }, [battleId, battle?.battleId]);

  // 记录不存在（deep link / 记录被清除）→ 先看云端，再落空态（对齐 Android「未找到对战记录」）
  if (!battle) {
    if (cloudRecord) {
      return <CloudBattleDetail record={cloudRecord} onBack={() => navigate('/battles')} />;
    }
    // ADR-296：其他设备同步来的本地模式局（可删除云端副本）
    if (clientRecord) {
      return (
        <CloudClientBattleDetail
          record={clientRecord}
          onBack={() => navigate('/battles')}
          onDeleted={() => navigate('/battles')}
        />
      );
    }
    return (
      <div style={{ padding: spacing.xl }}>
        <div style={{ marginBottom: spacing.md }}>
          <button
            type="button"
            data-testid="battle_detail_back"
            onClick={() => navigate('/battles')}
            style={topButtonStyle(false)}
          >
            <ArrowLeft size={16} aria-hidden="true" />
            {t('battle_list_title')}
          </button>
        </div>
        <h1 data-testid="battle_detail_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
          {t('battle_detail_title')}
        </h1>
        {cloudLoading ? (
          <div data-testid="battle_detail_cloud_loading" style={{ ...typography.body, color: colors.textSecondary }}>
            {t('battle_detail_cloud_loading')}
          </div>
        ) : (
          <EmptyState
            title={t('battle_detail_not_found')}
            subtitle={cloudError ? t('battle_list_cloud_failed') : t('battle_detail_deleted_hint')}
            actionLabel={t('battle_detail_back_to_list')}
            onAction={() => navigate('/battles')}
          />
        )}
      </div>
    );
  }

  // 我方/对手名兜底（AI 对局 playerName 为空串，对齐 Android myTeamName.ifBlank{...}）
  const playerName = battle.playerName || t('battle_team_self');
  const opponentName = battle.opponentName || t('battle_team_enemy');
  // B18：结构化事件 tile 的 ID→名字反查表（对局落盘时随记录写入；旧记录为空 → 兜底前缀名）
  const nameLookup = battle.nameLookup ?? {};
  const hasRoster = anyRosterDetails(myRoster) || anyRosterDetails(oppRoster);
  const ended = Number.isFinite(battle.endedAt) && battle.endedAt > 0 ? splitEndedAt(battle.endedAt) : null;

  return (
    <div style={{ padding: spacing.xl }}>
      <BattleDetailHero
        title={t('battle_detail_title')}
        backLabel={t('battle_list_title')}
        onBack={() => navigate('/battles')}
        result={battle.result}
        resultLabel={resultShortLabel(battle.result, t)}
        myName={playerName}
        oppName={opponentName}
        mySlots={mySlots}
        oppSlots={oppSlots}
        actions={
          <>
            {/* ADR-493：对局概况分享卡入口 */}
            <button
              type="button"
              data-testid="battle_share_entry"
              onClick={() => setShareOpen(true)}
              style={topButtonStyle(true)}
            >
              <Share2 size={15} aria-hidden="true" />
              {t('battle_share_open')}
            </button>
            {/* ADR-337：回看历史对局也能反馈（载荷带该局逐回合事件；旧记录无事件则只带版本与描述） */}
            <BattleFeedbackButton
              surface="battle-detail"
              turns={feedbackTurns}
              finalState={battle}
              battleKind={battle?.matchType ?? null}
              compact={false}
            />
          </>
        }
        meta={
          <>
            <MiniTag label={matchTypeLabel(battle.matchType, battle.source, t)} tone="neutral" />
            <span>{t('battle_turns_label')}：{battle.totalTurns}</span>
            <span style={{ color: colors.textTertiary }}>·</span>
            <span>{t('battle_end_reason_label')}：{endReasonLabel(battle.endReason, t)}</span>
            {ended && (
              <>
                <span style={{ color: colors.textTertiary }}>·</span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{ended.date} {ended.clock}</span>
              </>
            )}
          </>
        }
        extra={
          <>
            {/* ADR-296 Q4 闭环：本机记录在云端有同步副本 ⇒ 可删除云端副本（本机记录不动） */}
            {localCloudCopy && (
              <div
                data-testid="battle_detail_client_copy_row"
                style={{
                  marginTop: spacing.sm,
                  display: 'flex',
                  alignItems: 'center',
                  gap: spacing.sm,
                  flexWrap: 'wrap',
                  ...typography.caption,
                  color: colors.textTertiary,
                }}
              >
                <span>{t('battle_detail_client_copy_hint')}</span>
                <button
                  type="button"
                  data-testid="battle_detail_client_delete_local"
                  onClick={() => void deleteLocalCloudCopy()}
                  disabled={deletingLocalCloud}
                  style={{
                    padding: `3px ${spacing.s10}px`,
                    borderRadius: borderRadius.round,
                    border: 'none',
                    background: colors.errorBg,
                    color: colors.error,
                    ...typography.caption,
                    cursor: deletingLocalCloud ? 'default' : 'pointer',
                  }}
                >
                  {deletingLocalCloud
                    ? t('battle_detail_client_deleting')
                    : t('battle_detail_client_delete')}
                </button>
              </div>
            )}
            {localCloudDeleted && (
              <div style={{ marginTop: spacing.xs, ...typography.caption, color: colors.textTertiary }}>
                {t('battle_detail_client_copy_deleted')}
              </div>
            )}
            {localCloudDeleteError && (
              <div style={{ marginTop: spacing.xs, ...typography.caption, color: colors.error }}>
                {localCloudDeleteError}
              </div>
            )}
          </>
        }
        rosterMy={hasRoster ? <BattleTeamRoster title={t('battle_detail_cloud_my_team')} slots={myRoster} /> : null}
        rosterOpp={hasRoster ? <BattleTeamRoster title={t('battle_detail_cloud_enemy_team')} slots={oppRoster} /> : null}
      />

      {/* 回放区：有帧 / 有回放事实 / 显式空态（三态统一在同一位置） */}
      {replay ? (
        <HarmonyCard style={{ marginBottom: spacing.md }} padding={spacing.lg}>
          <BattleReplayPanel
            battle={battle}
            replay={replay}
            currentTurn={replayTurn}
            onSelectTurn={setReplayTurn}
          />
        </HarmonyCard>
      ) : localFacts && (localFacts.turns?.length ?? 0) > 0 ? (
        <HarmonyCard style={{ marginBottom: spacing.md }} padding={spacing.lg}>
          <TruthReplayPanel
            facts={localFacts}
            myNames={namesFromTeamSnapshot(battle.myTeamSnapshot)}
            oppNames={namesFromTeamSnapshot(battle.opponentTeamSnapshot)}
            myName={battle.playerName || undefined}
            oppName={battle.opponentName || undefined}
          />
        </HarmonyCard>
      ) : (
        <ReplayEmptyCard
          note={t('battle_detail_replay_empty_note')}
          hasTurns={battle.turns.length > 0}
          onShowTurns={() => turnsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
        />
      )}

      {/* ADR-493 D3：对局总结常驻入口（无回放帧也可见；放在回放之后、回合记录之前） */}
      <div id="battle-summary">
        <HarmonyCard style={{ marginBottom: spacing.md }} padding={spacing.lg}>
          <BattleReplayAi
            battle={battle}
            frames={replay?.frames ?? []}
            currentTurn={replayTurn}
            savedWhole={replay?.analysis?.wholeGame}
          />
        </HarmonyCard>
      </div>

      {/* 回合事件列表（B18 结构化事件 tile；旧记录回退文本行） */}
      <HarmonyCard padding={spacing.lg}>
        <div data-testid="turns_list" ref={turnsRef}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' }}>
            <h2
              style={{
                ...typography.titleLarge,
                fontWeight: 700,
                color: colors.text,
                margin: 0,
                lineHeight: 1.3,
              }}
            >
              {t('battle_log_title')}
            </h2>
            {/* ADR-388：行动/详细视图切换（默认行动；详细保留阶段头与细节事件） */}
            <div
              role="group"
              aria-label={t('battle_log_mode_label')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                padding: 3,
                borderRadius: borderRadius.round,
                background: colors.backgroundSecondary,
              }}
            >
              <button
                type="button"
                data-testid="turns_mode_action"
                aria-pressed={!detailedTurns}
                onClick={() => setDetailedTurns(false)}
                style={{
                  border: 'none',
                  background: !detailedTurns ? colors.surface : 'transparent',
                  color: !detailedTurns ? colors.primary : colors.textSecondary,
                  padding: `5px ${spacing.md}px`,
                  borderRadius: borderRadius.round,
                  ...typography.caption,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {t('battle_log_mode_action')}
              </button>
              <button
                type="button"
                data-testid="turns_mode_detail"
                aria-pressed={detailedTurns}
                onClick={() => setDetailedTurns(true)}
                style={{
                  border: 'none',
                  background: detailedTurns ? colors.surface : 'transparent',
                  color: detailedTurns ? colors.primary : colors.textSecondary,
                  padding: `5px ${spacing.md}px`,
                  borderRadius: borderRadius.round,
                  ...typography.caption,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {t('battle_log_mode_detail')}
              </button>
            </div>
          </div>

          {battle.turns.length === 0 ? (
            <div
              data-testid="turns_empty"
              style={{
                padding: `${spacing.xxl}px ${spacing.lg}px`,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                textAlign: 'center',
                gap: spacing.xs,
              }}
            >
              <div
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: borderRadius.full,
                  background: colors.backgroundSecondary,
                  color: colors.textTertiary,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginBottom: spacing.xs,
                }}
              >
                <FileText size={20} aria-hidden="true" />
              </div>
              <div style={{ ...typography.bodySmall, fontWeight: 600, color: colors.textSecondary }}>
                {t('battle_no_replay')}
              </div>
              <div style={{ ...typography.caption, color: colors.textTertiary }}>
                {t('battle_no_replay_hint')}
              </div>
            </div>
          ) : (
            <div style={{ marginTop: spacing.md }}>
              {battle.turns.map((turn) => {
                // B18：结构化事件反查（每项 = 单个协议事件的 JSON 串；脏数据容错跳过）
                const structured = (turn.structuredEvents ?? [])
                  .map((raw) => parseEventsJson(`[${raw}]`)[0])
                  .filter((e): e is NonNullable<typeof e> => Boolean(e));
                // ADR-388：默认只留行动行；详细模式保留阶段头与全部细节事件。
                const displayStructured = detailedTurns ? structured : buildRoundActionEvents(structured);
                // 2026-10-18：悬浮助手实战局 = 协议回合账本结构化动作，优先于服务端事件与纯文本。
                const assistantActions = turn.structuredActions ?? [];
                // ADR-143：有回放帧的回合可点击定位到对应回合。
                const jumpable = Boolean(replay?.frames.some((f) => f.turn === turn.turn));
                const activeTurn = Boolean(replay) && replayTurn === turn.turn;
                return (
                  <div
                    key={turn.turn}
                    data-testid="turn_block"
                    onClick={jumpable ? () => setReplayTurn(turn.turn) : undefined}
                    style={{
                      background: activeTurn ? tint(colors.primary, 8) : colors.backgroundSecondary,
                      borderRadius: borderRadius.r14,
                      padding: `${spacing.md}px ${spacing.s14}px`,
                      marginTop: spacing.sm,
                      cursor: jumpable ? 'pointer' : undefined,
                    }}
                  >
                    <div
                      data-testid="turn_label"
                      style={{
                        ...typography.caption,
                        fontWeight: 700,
                        color: colors.textSecondary,
                        marginBottom: spacing.xs,
                      }}
                    >
                      {t('battle_turn_n', { count: turn.turn })}
                    </div>
                    {assistantActions.length > 0
                      ? assistantActions.map((a, i) => (
                          <div
                            key={`a-${i}`}
                            data-testid="turn_action_tile"
                            style={{
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: spacing.s6,
                              padding: '2px 0',
                            }}
                          >
                            <span
                              style={{
                                width: 3,
                                alignSelf: 'stretch',
                                minHeight: 15,
                                flexShrink: 0,
                                borderRadius: 2,
                                background:
                                  a.side === 'enemy'
                                    ? colors.accent
                                    : a.side === 'my'
                                      ? colors.primary
                                      : colors.textTertiary,
                              }}
                            />
                            <span style={{ ...typography.bodySecondary, color: colors.text }}>
                              {a.text}
                            </span>
                          </div>
                        ))
                      : structured.length > 0
                        ? displayStructured.length > 0
                          ? displayStructured.map((ev, i) => {
                              const view = eventToView(
                                ev,
                                (id) => nameLookup[id] ?? t('battle_unknown_pet_short', { id: id.slice(0, 4) }),
                                (id) => nameLookup[id] ?? t('battle_unknown_player_short', { id: id.slice(0, 4) }),
                                null,
                                skillNameOf,
                              );
                              return (
                                <div
                                  key={`t-${i}`}
                                  data-testid="turn_event_tile"
                                  style={{
                                    display: 'flex',
                                    alignItems: 'flex-start',
                                    gap: spacing.s6,
                                    padding: '2px 0',
                                    flexWrap: 'wrap',
                                  }}
                                >
                                  <span
                                    style={{
                                      width: 3,
                                      alignSelf: 'stretch',
                                      minHeight: 15,
                                      flexShrink: 0,
                                      borderRadius: 2,
                                      background: EVENT_SIDE_COLOR[view.side],
                                    }}
                                  />
                                  <span
                                    style={{
                                      ...typography.bodySecondary,
                                      color: view.color,
                                      fontWeight: view.bold ? 700 : 400,
                                    }}
                                  >
                                    {view.text}
                                  </span>
                                  {/* ADR-334：伤害明细（仅当历史载荷带推演时出现；旧记录无此字段 ⇒ 不显示） */}
                                  {ev.kind === 'damage' && derivationOf(ev.payload ?? ev) && (
                                    <DamageDerivationToggle derivation={derivationOf(ev.payload ?? ev)!} />
                                  )}
                                </div>
                              );
                            })
                          : (
                            <div
                              data-testid="turn_no_action"
                              style={{ ...typography.caption, color: colors.textTertiary, padding: '2px 0' }}
                            >
                              {t('battle_log_no_action')}
                            </div>
                          )
                        : turn.events.map((ev, i) => (
                            <div
                              key={i}
                              data-testid="turn_event"
                              style={{ ...typography.bodySecondary, color: colors.text, padding: '2px 0' }}
                            >
                              · {ev}
                            </div>
                          ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </HarmonyCard>

      {/* ADR-493 D4：对局概况分享卡（本机生成；无 LLM/无总结时走确定性亮点） */}
      <BattleShareModal
        open={shareOpen}
        battle={battle}
        frames={replay?.frames ?? []}
        onClose={() => setShareOpen(false)}
      />
    </div>
  );
}

/**
 * 云端对局详情（ADR-293）——本机无记录时展示三端共享的助手实战局。
 *
 * 展示范围 = 云端读面已有字段：结果 / 对手 / 回合数 / 时长 / 平台 / 对局 id +
 * 双方 6 槽名单（随机位 = 真实形态 + 左上「?」）。
 * **不伪造逐回合**：云端记录不含逐回合回放，显式说明（L1-019）。
 */
/** ADR-343：详情页单侧段位行（大师 = 名 · 胜点 · 名次；低段 = 名 · x/y 星）。
 *
 * 与列表卡片同口径：`null` 值显示「未采集」（不显示 0）；双方都是**开局前**快照（2026-11-14
 * 用户裁定）⇒ 标「赛前」。
 */
function DetailRankRow({
  side,
  label,
}: {
  side: CloudBattleRankSide;
  label: string;
}): React.ReactElement {
  const { t } = useTranslation();
  const missing = t('battle_rank_missing');
  const text = side.isMaster
    ? t('battle_rank_master', {
        name: side.rankName ?? missing,
        score: side.masterScore !== null ? String(side.masterScore) : missing,
        order: side.rankOrder !== null ? String(side.rankOrder) : missing,
      })
    : t('battle_rank_star', {
        name: side.rankName ?? missing,
        num: side.starNum ?? 0,
        total: side.starTotal ?? 0,
      });
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
      <span style={{ minWidth: 64, ...typography.caption, color: colors.textTertiary }}>{label}</span>
      <span style={{ flex: 1, ...typography.bodySecondary, color: colors.text }}>{text}</span>
      <span style={{ ...typography.caption, color: colors.textTertiary }}>
        {side.source === 'pre_settle' ? t('battle_rank_pre_tag') : t('battle_rank_post_tag')}
      </span>
    </div>
  );
}

function CloudBattleDetail({
  record,
  onBack,
}: {
  record: CloudBattleRecord;
  onBack: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const isWin = record.outcome === 'win';
  const isLoss = record.outcome === 'loss';
  const result = isWin ? 'win' : isLoss ? 'loss' : 'unknown';
  const mySlots = slotsFromCloudPets(record.pets, 'my');
  const oppSlots = slotsFromCloudPets(record.pets, 'enemy');
  // ADR-419 云端分支：详情端点回的 `lineup` 块（旧记录为 null）→ 富阵容视图。
  const cloudRoster = useMemo(
    () => rosterFromCloudLineup(record.pets, record.lineup ?? null),
    [record.pets, record.lineup],
  );
  const hasMy = mySlots.some(Boolean);
  const hasRoster = anyRosterDetails(cloudRoster.my) || anyRosterDetails(cloudRoster.opp);
  // ADR-333 P3：拉本局回放事实（服务端 `replay_facts/v1`）。404 = 该局无回放数据（旧局 /
  // 非协议局），是**正常空态**，显式提示而不是留白（ADR-333 D4）。
  const [facts, setFacts] = useState<ReplayFactsPayload | null>(null);
  const [factsLoading, setFactsLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    setFactsLoading(true);
    setFacts(null);
    void (async () => {
      // 2026-11-24 缓存优先：本机回放事实（本机采集落库）→ 云端（老局/跨设备）。
      const local = await getLocalReplayFacts(record.battleId);
      if (alive && local?.turns?.length) {
        setFacts(local);
        setFactsLoading(false);
        return;
      }
      const next = await fetchReplayFacts(record.battleId).catch(() => null);
      if (!alive) return;
      setFacts(next);
      setFactsLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [record.battleId]);
  // 2026-11-24（用户口径：云端回放要与本机回放完全一致，缓存优先）：
  // 回放帧加载链 = 本机 IndexedDB（含此前已缓存的云局）→ 服务端回放帧（拉到后落缓存）；
  // 两处都没有才退回回放事实（降级不阻断，L1-019 显式空态）。
  const [shadow, setShadow] = useState<ReplayRecord | null>(null);
  const [shadowTurn, setShadowTurn] = useState<number | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    setShadow(null);
    setShadowTurn(null);
    void (async () => {
      // 云端记录 id 为纯数字；本机缓存键为 `gb_<id>` / `floating_<id>` ⇒ 用互通查找
      let rec = await getReplayForBattle(record.battleId).catch(() => null);
      if (!rec || rec.frames.length === 0) {
        const fetched = await fetchReplayFrames(record.battleId);
        if (fetched) {
          const now = Date.now();
          await saveReplay({ battleId: record.battleId, endedAt: now, frames: fetched.frames }).catch(() => false);
          rec = await getReplayForBattle(record.battleId).catch(() => null);
        }
      }
      if (alive && rec && rec.frames.length > 0) {
        setShadow(rec);
        setShadowTurn(rec.frames[0]?.turn ?? null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [record.battleId]);
  const cloudFrames = useMemo(() => shadow?.frames ?? [], [shadow]);
  // 云端记录无 turns 字段：由回放帧的协议动作行还原回合记录（横幅/回合列表/总结输入共用）
  const cloudTurns = useMemo(
    () =>
      cloudFrames.map((f) => ({
        turn: f.turn,
        events: (f.actions ?? []).map((a) => a.text),
        structuredActions: f.actions ?? [],
      })),
    [cloudFrames],
  );
  // 回放面板/对局总结/分享卡需要 BattleRecord 形参（id 与助手局本地记录同源 gb_<battleId>）。
  const shadowBattle: BattleRecord = useMemo(() => {
    const parsedAt = Date.parse(record.clientTimestamp || record.serverReceivedAt || '');
    return {
      id: `gb_${record.battleId}`,
      battleId: record.battleId,
      playerName: record.myNickname ?? '',
      opponentName: record.opponentName ?? '',
      result,
      totalTurns: record.rounds ?? cloudFrames.length,
      endReason: '',
      endedAt: Number.isFinite(parsedAt) ? parsedAt : Date.now(),
      turns: cloudTurns,
      matchType: 'pvp_human',
      source: 'online',
    };
  }, [record, result, cloudFrames.length, cloudTurns]);
  const metaParts: string[] = [];
  if (typeof record.rounds === 'number') metaParts.push(`${t('battle_detail_cloud_rounds')}：${record.rounds}`);
  if (typeof record.seconds === 'number') metaParts.push(`${t('battle_detail_cloud_seconds')}：${record.seconds}`);
  if (record.platform) metaParts.push(`${t('battle_detail_cloud_platform')}：${record.platform}`);
  metaParts.push(`${t('battle_detail_cloud_battle_id')}：${record.battleId}`);
  const myName = record.myNickname?.trim() || t('battle_team_self');
  const oppName = record.opponentName || t('battle_team_enemy');

  return (
    <div style={{ padding: spacing.xl }}>
      <BattleDetailHero
        title={t('battle_detail_title')}
        backLabel={t('battle_list_title')}
        onBack={onBack}
        result={result}
        resultLabel={resultShortLabel(result, t)}
        myName={myName}
        oppName={oppName}
        mySlots={mySlots}
        oppSlots={oppSlots}
        actions={
          <>
            {/* ADR-493：对局概况分享卡入口（云端 PVP 详情同样可用；无帧/无总结走确定性亮点） */}
            <button
              type="button"
              data-testid="battle_share_entry"
              onClick={() => setShareOpen(true)}
              style={topButtonStyle(true)}
            >
              <Share2 size={15} aria-hidden="true" />
              {t('battle_share_open')}
            </button>
            <BattleFeedbackButton
              surface="battle-detail"
              turns={cloudTurns}
              finalState={shadowBattle}
              battleKind="pvp_human"
              compact={false}
            />
          </>
        }
        meta={
          <>
            <MiniTag label={t('battle_list_source_cloud')} tone="neutral" />
            <span>{metaParts.join(' · ')}</span>
          </>
        }
        extra={
          <>
            {record.attributionStatus === 'spectate_confirmed' && (
              <div style={{ marginTop: spacing.sm, ...typography.caption, color: colors.textTertiary }}>
                {t('battle_detail_cloud_spectate')}
              </div>
            )}
            {/* ADR-343：双方段位（均为开局前快照，2026-11-14 用户裁定；无 f22 ⇒ 整块不渲染） */}
            {record.ranks && (
              <div
                data-testid="battle_detail_ranks"
                style={{
                  marginTop: spacing.sm,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: spacing.xs,
                }}
              >
                <DetailRankRow side={record.ranks.my} label={t('battle_detail_cloud_my_team')} />
                {record.ranks.opponent && (
                  <DetailRankRow side={record.ranks.opponent} label={t('battle_detail_cloud_enemy_team')} />
                )}
              </div>
            )}
            {!hasMy && (
              <div style={{ marginTop: spacing.sm, ...typography.caption, color: colors.textTertiary }}>
                {t('battle_detail_cloud_unassigned')}
              </div>
            )}
          </>
        }
        rosterMy={hasRoster ? <BattleTeamRoster title={t('battle_detail_cloud_known_config')} slots={cloudRoster.my} /> : null}
        rosterOpp={hasRoster ? <BattleTeamRoster title={t('battle_detail_cloud_known_config_opp')} slots={cloudRoster.opp} /> : null}
        rosterFooter={
          cloudRoster.resonanceMagic ? (
            <div style={{ ...typography.caption, color: colors.textTertiary }}>
              {t('roster_resonance_magic')}：{cloudRoster.resonanceMagic}
            </div>
          ) : undefined
        }
      />

      {shadow ? (
        <HarmonyCard style={{ marginBottom: spacing.md }} padding={spacing.lg}>
          <BattleReplayPanel
            battle={shadowBattle}
            replay={shadow}
            currentTurn={shadowTurn}
            onSelectTurn={setShadowTurn}
          />
        </HarmonyCard>
      ) : factsLoading ? (
        <HarmonyCard style={{ marginBottom: spacing.md }} padding={spacing.lg}>
          <div style={{ ...typography.bodySecondary, color: colors.textTertiary }}>
            {t('truth_replay_loading')}
          </div>
        </HarmonyCard>
      ) : facts && (facts.turns?.length ?? 0) > 0 ? (
        <HarmonyCard style={{ marginBottom: spacing.md }} padding={spacing.lg}>
          <TruthReplayPanel
            facts={facts}
            myNames={mySlots.map((slot) => slot?.name ?? null)}
            oppNames={oppSlots.map((slot) => slot?.name ?? null)}
            myName={record.myNickname ?? undefined}
            oppName={record.opponentName ?? undefined}
          />
        </HarmonyCard>
      ) : (
        <ReplayEmptyCard note={t('battle_detail_cloud_note')} testId="truth_replay_missing" />
      )}

      {/* ADR-496：主区顺序 回放 → 对局总结 → 回合记录（云端详情同样呈现） */}
      <div id="battle-summary">
        <HarmonyCard style={{ marginBottom: spacing.md }} padding={spacing.lg}>
          <BattleReplayAi
            battle={shadowBattle}
            frames={cloudFrames}
            currentTurn={shadowTurn}
            savedWhole={shadow?.analysis?.wholeGame}
          />
        </HarmonyCard>
      </div>

      {cloudTurns.length > 0 && (
        <HarmonyCard padding={spacing.lg}>
          <div data-testid="turns_list">
            <h2
              style={{
                ...typography.titleLarge,
                fontWeight: 700,
                color: colors.text,
                margin: 0,
                marginBottom: spacing.sm,
                lineHeight: 1.3,
              }}
            >
              {t('battle_log_title')}
            </h2>
            {cloudTurns.map((turn) => (
              <div
                key={turn.turn}
                data-testid="turn_block"
                onClick={shadow ? () => setShadowTurn(turn.turn) : undefined}
                style={{
                  background: shadow && shadowTurn === turn.turn ? tint(colors.primary, 8) : colors.backgroundSecondary,
                  borderRadius: borderRadius.r14,
                  padding: `${spacing.md}px ${spacing.s14}px`,
                  marginTop: spacing.sm,
                  cursor: shadow ? 'pointer' : undefined,
                }}
              >
                <div
                  data-testid="turn_label"
                  style={{
                    ...typography.caption,
                    fontWeight: 700,
                    color: colors.textSecondary,
                    marginBottom: spacing.xs,
                  }}
                >
                  {t('battle_turn_n', { count: turn.turn })}
                </div>
                {(turn.structuredActions ?? []).map((a, i) => (
                  <div
                    key={`a-${i}`}
                    data-testid="turn_action_tile"
                    style={{ ...typography.bodySecondary, color: colors.text, padding: '2px 0' }}
                  >
                    {a.text}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </HarmonyCard>
      )}

      <BattleShareModal
        open={shareOpen}
        battle={shadowBattle}
        frames={cloudFrames}
        onClose={() => setShareOpen(false)}
      />
    </div>
  );
}

/**
 * 云端全模式记录详情（ADR-296）——其他设备同步来的本地 AI / 左右互搏 / 选秀 / 在线局。
 *
 * 内容 = 摘要 + 双方 6 槽（随机位仍显示真实形态 + 「?」）；无逐回合回放（同步不含 turns）。
 * 提供「删除云端记录」（本人单条硬删；只影响云端副本，本机原盘记录不动）。
 */
function CloudClientBattleDetail({
  record,
  onBack,
  onDeleted,
}: {
  record: ClientBattleRecord;
  onBack: () => void;
  onDeleted: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const mode = modeOfLocal(record.mode);
  const isWin = record.result === 'win';
  const isLoss = record.result === 'loss';
  const result = isWin ? 'win' : isLoss ? 'loss' : 'unknown';
  const mySlots = slotsFromClientPayload(record.mySlots);
  const oppSlots = slotsFromClientPayload(record.enemySlots);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const metaParts: string[] = [];
  if (typeof record.rounds === 'number') metaParts.push(`${t('battle_detail_cloud_rounds')}：${record.rounds}`);
  if (record.platform) metaParts.push(`${t('battle_detail_cloud_platform')}：${record.platform}`);
  metaParts.push(`${t('battle_detail_cloud_battle_id')}：${record.recordUid}`);

  const handleDelete = async (): Promise<void> => {
    if (!window.confirm(t('battle_detail_client_delete_confirm'))) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteMyClientBattleRecord(record.recordUid);
      // ADR-493 D7：删除对局记录联动删除已上传的对局总结（best-effort，失败不阻断删除）
      void deleteBattleReviewByRecord(record.recordUid).catch(() => undefined);
      onDeleted();
    } catch {
      setDeleteError(t('battle_detail_client_delete_failed'));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div style={{ padding: spacing.xl }}>
      <BattleDetailHero
        title={t('battle_detail_title')}
        backLabel={t('battle_list_title')}
        onBack={onBack}
        result={result}
        resultLabel={resultShortLabel(result, t)}
        myName={record.myName || t('battle_team_self')}
        oppName={record.opponentName || t('battle_team_enemy')}
        mySlots={mySlots}
        oppSlots={oppSlots}
        meta={
          <>
            <MiniTag label={t(`battle_list_mode_${mode}`)} tone="neutral" />
            <span>{metaParts.join(' · ')}</span>
          </>
        }
        extra={
          <>
            {deleteError && (
              <div style={{ marginTop: spacing.sm, ...typography.caption, color: colors.error }}>
                {deleteError}
              </div>
            )}
            <div style={{ marginTop: spacing.sm, display: 'flex', gap: spacing.sm, flexWrap: 'wrap' }}>
              <button
                type="button"
                data-testid="battle_detail_client_delete"
                onClick={() => void handleDelete()}
                disabled={deleting}
                style={{
                  height: 36,
                  padding: `0 ${spacing.lg}px`,
                  borderRadius: borderRadius.round,
                  border: 'none',
                  background: colors.errorBg,
                  color: colors.error,
                  ...typography.bodySecondary,
                  fontWeight: 600,
                  opacity: deleting ? 0.6 : 1,
                  cursor: deleting ? 'default' : 'pointer',
                }}
              >
                {deleting ? t('battle_detail_client_deleting') : t('battle_detail_client_delete')}
              </button>
            </div>
          </>
        }
      />
      <ReplayEmptyCard note={t('battle_detail_client_note')} />
    </div>
  );
}
