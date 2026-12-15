/**
 * 对局详情页（对齐 Flutter BattleDetailPage / Android BattleDetailScreen）
 * - 顶部对局信息卡：我方/胜负徽章/对手 + 回合数 · 结束原因 · 对局来源
 * - 回合事件列表：按回合分组的事件流（引擎真实日志，见 battleRecordStore.buildTurnsFromLog）
 *
 * 数据源（2026-08-25 接真实数据）：本地 battles 存储（battleRecordStore），对局结束自动写入
 * （AI 对战 / 左右互搏 / 在线）。移除此前本地种子演示回退；记录不存在时展示空态
 * （对齐 Android「未找到对战记录」），空回放展示占位（对齐 Android EmptyTurnsPlaceholder）。
 * ✅ 符合 L1-003（UI 仅渲染）、L1-008（配置集中管理）
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, EmptyState, borderRadius } from '@loyshowdown/shared-ui';
import { getBattleRecord, type BattleRecord } from '../data/battleRecordStore';
// ADR-143：对局回放（IndexedDB 影子帧；对战 UI 逐回合拖动）
import { getReplay, saveReplay, type ReplayRecord } from '../data/replayStore';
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
import { PetSlotRow } from '../components/battle/battleCardShared';
// ADR-293：云端记录详情（三端共享的助手实战局；本机无记录时回退云端）
import { getMyPvpRecord, type CloudBattleRecord, type CloudBattleRankSide } from '../api/pvpHistory';
import {
  deleteMyClientBattleRecord,
  getMyClientBattleRecord,
  type ClientBattleRecord,
} from '../api/battleRecords';
import { modeOfLocal, slotsFromClientPayload, slotsFromCloudPets } from '../core/battleHistory';
import { getAccessToken, useAuthStore } from '../stores/authStore';
// B18：结构化事件 tile 渲染（文案/配色对齐 Flutter battle_event_tile.dart，共享同一实现）
import { EVENT_SIDE_COLOR, eventToView, parseEventsJson, useSkillNameResolver } from '../components/battle/battleEventView';
import { buildRoundActionEvents } from '../components/battle/battleBannerLines';
import { DamageDerivationToggle, derivationOf } from '../components/battle/DamageDerivation';
import { BattleFeedbackButton } from '../components/battle/BattleFeedbackButton';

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
 *  解析失败/快照缺失 ⇒ 全 null（真值面板显示未知，不伪造，L1-019）。 */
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

/** 对局详情 */
export default function BattleDetailPage() {
  const { battleId } = useParams();
  const navigate = useNavigate();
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
  // ADR-143：回放帧异步读取（IndexedDB）；无回放/读失败 = 不显示回放入口（不阻断详情页）。
  const [replay, setReplay] = useState<ReplayRecord | null>(null);
  const [replayOpen, setReplayOpen] = useState(false);
  const [replayTurn, setReplayTurn] = useState<number | null>(null);
  // 2026-11-23（ADR-388）：回合记录默认「行动」视图（只保留行动行）；
  // 「详细」保留阶段头与状态/特性等全量事件（诊断用）。
  const [detailedTurns, setDetailedTurns] = useState(false);
  useEffect(() => {
    let alive = true;
    setReplay(null);
    setReplayOpen(false);
    setReplayTurn(null);
    if (!battleId) return () => { alive = false; };
    // 2026-11-24（用户口径：本机与云端必须互相兜底，不能“云端没有本地有就看不到”）：
    // 本机影子帧（键=记录 id）→ 云端影子帧（键=游戏 battleId，拉到即落本机缓存）→ 都没有走真值回放。
    void (async () => {
      const gameBattleId = (battle?.battleId ?? '').trim() || battleId;
      let usable = await getReplay(battleId).catch(() => null);
      if (!usable || usable.frames.length === 0) {
        const fetched = await fetchReplayFrames(gameBattleId);
        if (fetched) {
          await saveReplay({ battleId, endedAt: Date.now(), frames: fetched.frames }).catch(() => false);
          usable = await getReplay(battleId).catch(() => null);
        }
      }
      if (!alive) return;
      const rec = usable && usable.frames.length > 0 ? usable : null;
      setReplay(rec);
      // 2026-10-19 用户口径：进入对局即展开回放并落在第一回合，不再额外点一次「回放」。
      if (rec) {
        setReplayOpen(true);
        setReplayTurn(rec.frames[0]?.turn ?? null);
      }
    })();
    return () => { alive = false; };
  }, [battleId, battle?.battleId]);

  // 2026-11-24：本机真值事实（本机采集时已在本地落库，键=游戏 battleId）→ 云端真值事实（老局兜底）。
  // 影子帧缺席时用真值回放呈现（有舞台动效），不再“本机什么都没有”。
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
        <h1 data-testid="battle_detail_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
          {t('battle_detail_title')}
        </h1>
        {cloudLoading ? (
          <div data-testid="battle_detail_cloud_loading" style={{ ...typography.body, color: colors.textSecondary }}>
            {t('battle_detail_cloud_loading')}
          </div>
        ) : (
          <EmptyState
            icon="⚔️"
            title={t('battle_detail_not_found')}
            subtitle={cloudError ? t('battle_list_cloud_failed') : t('battle_detail_deleted_hint')}
            actionLabel={t('battle_detail_back_to_list')}
            onAction={() => navigate('/battles')}
          />
        )}
      </div>
    );
  }

  const isWin = battle.result === 'win';
  const isLoss = battle.result === 'loss';
  // ADR-252：未判定 = 中性色（不是第三种胜负结果，是判定失败信号）。
  const resultColor = isWin ? colors.success : isLoss ? colors.error : colors.textTertiary;
  const resultLabel = isWin
    ? t('battle_result_win')
    : isLoss
      ? t('battle_result_lose')
      : t('battle_result_unknown');
  // 我方/对手名兜底（AI 对局 playerName 为空串，对齐 Android myTeamName.ifBlank{...}）
  const playerName = battle.playerName || t('battle_team_self');
  const opponentName = battle.opponentName || t('battle_team_enemy');
  // B18：结构化事件 tile 的 ID→名字反查表（对局落盘时随记录写入；旧记录为空 → 兜底前缀名）
  const nameLookup = battle.nameLookup ?? {};

  return (
    <div style={{ padding: spacing.xl }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.lg }}>
        <h1 data-testid="battle_detail_title" style={{ ...typography.h2, color: colors.text, margin: 0, flex: 1 }}>
          {t('battle_detail_title')}
        </h1>
        {/* ADR-337：回看历史对局也能反馈（载荷带该局逐回合事件；旧记录无事件则只带版本与描述） */}
        <BattleFeedbackButton
          surface="battle-detail"
          turns={feedbackTurns}
          finalState={battle}
          battleKind={battle?.matchType ?? null}
        />
      </div>

      {/* 顶部对局信息卡（对齐 Flutter _BattleHeader） */}
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div data-testid="battle_header" style={{ padding: spacing.sm }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
            <span style={{ flex: 1, ...typography.body, fontWeight: 700, color: colors.text }}>{playerName}</span>
            <span
              data-testid="battle_result_badge"
              style={{
                padding: '4px 12px',
                borderRadius: borderRadius.lg,
                // 对齐 Flutter battle_detail_page L119-135：15% 透明底 + 同色文字（同列表页 color26 先例）
                background: `${resultColor}26`,
                color: resultColor,
                fontWeight: 700,
                fontSize: 13,
              }}
            >
              {resultLabel}
            </span>
            <span style={{ flex: 1, ...typography.body, fontWeight: 700, color: colors.text, textAlign: 'right' }}>
              {opponentName}
            </span>
          </div>
          <div data-testid="battle_meta" style={{ marginTop: spacing.sm, fontSize: 12, color: colors.textSecondary }}>
            {t('battle_turns_label')}：{battle.totalTurns}　·　{t('battle_end_reason_label')}：{endReasonLabel(battle.endReason, t)}　·　{t('battle_match_source_label')}：
            {matchTypeLabel(battle.matchType, battle.source, t)}
          </div>
          {/* ADR-296 Q4 闭环：本机记录在云端有同步副本 ⇒ 可删除云端副本（本机记录不动） */}
          {localCloudCopy && (
            <div
              data-testid="battle_detail_client_copy_row"
              style={{ marginTop: spacing.sm, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
            >
              <span style={{ fontSize: 11, color: colors.textTertiary }}>
                {t('battle_detail_client_copy_hint')}
              </span>
              <button
                data-testid="battle_detail_client_delete_local"
                onClick={() => void deleteLocalCloudCopy()}
                disabled={deletingLocalCloud}
                style={{
                  padding: '3px 10px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${colors.error}`,
                  background: colors.surface,
                  color: colors.error,
                  fontSize: 11,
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
            <div style={{ marginTop: 4, fontSize: 11, color: colors.textTertiary }}>
              {t('battle_detail_client_copy_deleted')}
            </div>
          )}
          {localCloudDeleteError && (
            <div style={{ marginTop: 4, fontSize: 11, color: colors.error }}>{localCloudDeleteError}</div>
          )}
          {replay && (
            <div style={{ marginTop: spacing.sm, display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                data-testid="battle_replay_entry"
                onClick={() => {
                  setReplayOpen((prev) => !prev);
                  if (replayTurn == null) setReplayTurn(replay.frames[0]?.turn ?? null);
                }}
                style={{
                  padding: '4px 12px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${colors.primary}`,
                  background: replayOpen ? colors.primary : colors.primarySoft,
                  color: replayOpen ? '#fff' : colors.primary,
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {replayOpen ? t('replay_collapse') : t('replay_entry')}
              </button>
              <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('replay_entry_hint')}</span>
            </div>
          )}
        </div>
      </HarmonyCard>

      {/* 2026-11-27：双方阵容「已知信息」（本机快照；逐槽标来源，未知显示「未采集」）。
          仅在至少一侧有配置时渲染——全是对手名-only 时不铺空字段（保持信息密度）。 */}
      {(anyRosterDetails(myRoster) || anyRosterDetails(oppRoster)) && (
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <div
            style={{
              padding: spacing.sm,
              display: 'flex',
              flexDirection: 'column',
              gap: spacing.sm,
            }}
          >
            <BattleTeamRoster title={t('battle_detail_cloud_my_team')} slots={myRoster} />
            <BattleTeamRoster
              title={t('battle_detail_cloud_enemy_team')}
              slots={oppRoster}
              compact
            />
          </div>
        </HarmonyCard>
      )}

      {replayOpen && replay && (
        <BattleReplayPanel
          battle={battle}
          replay={replay}
          currentTurn={replayTurn}
          onSelectTurn={setReplayTurn}
          onClose={() => setReplayOpen(false)}
          onAnalysisSaved={(analysis) =>
            setReplay((prev) =>
              prev ? { ...prev, analysis: { ...(prev.analysis ?? {}), wholeGame: analysis } } : prev,
            )
          }
        />
      )}

      {/* 2026-11-24（用户口径：本机采集=本机最全）：影子帧缺席时用本机/云端真值事实回放，
          不再“本机什么都没有”。名字从本机阵容快照解析（快照 JSON 与 buildSideSnapshotJson 同形）。 */}
      {!replay && localFacts && (localFacts.turns?.length ?? 0) > 0 && (
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <div style={{ padding: spacing.sm }}>
            <TruthReplayPanel
              facts={localFacts}
              myNames={namesFromTeamSnapshot(battle.myTeamSnapshot)}
              oppNames={namesFromTeamSnapshot(battle.opponentTeamSnapshot)}
              myName={battle.playerName || undefined}
              oppName={battle.opponentName || undefined}
            />
          </div>
        </HarmonyCard>
      )}

      {/* 回合事件列表（对齐 Flutter _TurnsList / _TurnBlock）
          B18：带 structuredEvents 的回合按协议事件渲染彩色 tile（ID→名字反查 +
          BattleEventTile 文案规则）；旧记录 / 引擎日志型回合回退文本行 */}
      <HarmonyCard>
        <div data-testid="turns_list" style={{ padding: spacing.sm }}>
          {/* ADR-388：行动/详细视图切换（默认行动；详细保留阶段头与细节事件） */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 0 6px' }}>
            <button
              type="button"
              data-testid="turns_mode_action"
              aria-pressed={!detailedTurns}
              onClick={() => setDetailedTurns(false)}
              style={{
                padding: '1px 8px',
                borderRadius: borderRadius.sm,
                border: 'none',
                background: !detailedTurns ? colors.primarySoft : 'transparent',
                color: !detailedTurns ? colors.primary : colors.textTertiary,
                fontSize: 11,
                fontWeight: 700,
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
                padding: '1px 8px',
                borderRadius: borderRadius.sm,
                border: 'none',
                background: detailedTurns ? colors.primarySoft : 'transparent',
                color: detailedTurns ? colors.primary : colors.textTertiary,
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {t('battle_log_mode_detail')}
            </button>
          </div>
          {battle.turns.length === 0 ? (
            // 空回放占位（对齐 Android EmptyTurnsPlaceholder：早期对局或本地模拟未落 turns）
            <div data-testid="turns_empty" style={{ padding: `${spacing.xl} 0`, textAlign: 'center' }}>
              <div style={{ fontSize: 38, marginBottom: spacing.sm }}>🎞️</div>
              <div style={{ ...typography.body, color: colors.textSecondary }}>{t('battle_no_replay')}</div>
              <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 4 }}>{t('battle_no_replay_hint')}</div>
            </div>
          ) : (
            battle.turns.map((turn) => {
              // B18：结构化事件反查（每项 = 单个协议事件的 JSON 串；脏数据容错跳过）
              const structured = (turn.structuredEvents ?? [])
                .map((raw) => parseEventsJson(`[${raw}]`)[0])
                .filter((e): e is NonNullable<typeof e> => Boolean(e));
              // ADR-388：默认只留行动行（共鸣/技能/换人/阵亡复活/首领化与形态变化）；
              // 详细模式保留阶段头与全部细节事件。
              const displayStructured = detailedTurns ? structured : buildRoundActionEvents(structured);
              // 2026-10-18：悬浮助手实战局 = 协议回合账本结构化动作（侧色条 + 伤害/剩血原文），
              // 优先于服务端事件与纯文本；旧记录无该字段不受影响。
              const assistantActions = turn.structuredActions ?? [];
              // ADR-143：回放开启时，带帧的回合卡可点击定位到对应回合。
              const jumpable = replayOpen && Boolean(replay?.frames.some((f) => f.turn === turn.turn));
              const activeTurn = replayOpen && replayTurn === turn.turn;
              return (
                <div
                  key={turn.turn}
                  data-testid="turn_block"
                  onClick={jumpable ? () => setReplayTurn(turn.turn) : undefined}
                  style={{
                    marginBottom: spacing.md,
                    cursor: jumpable ? 'pointer' : undefined,
                    ...(activeTurn ? { outline: `2px solid ${colors.primary}`, outlineOffset: 2, borderRadius: borderRadius.r6 } : {}),
                  }}
                >
                  <div data-testid="turn_label" style={{ fontSize: 13, fontWeight: 700, color: colors.textSecondary, marginBottom: 4 }}>
                    {t('battle_turn_n', { count: turn.turn })}
                  </div>
                  {assistantActions.length > 0
                    ? assistantActions.map((a, i) => (
                        <div key={`a-${i}`} data-testid="turn_action_tile" style={{ display: 'flex', alignItems: 'flex-start', gap: 6, padding: '2px 0' }}>
                          <span
                            style={{
                              width: 2,
                              height: 14,
                              marginTop: 3,
                              flexShrink: 0,
                              background:
                                a.side === 'enemy'
                                  ? EVENT_SIDE_COLOR.opp
                                  : a.side === 'my'
                                    ? EVENT_SIDE_COLOR.me
                                    : EVENT_SIDE_COLOR.none,
                            }}
                          />
                          <span style={{ fontSize: 13, lineHeight: 1.6, color: colors.text }}>{a.text}</span>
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
                          <div key={`t-${i}`} data-testid="turn_event_tile" style={{ display: 'flex', alignItems: 'flex-start', gap: 6, padding: '2px 0', flexWrap: 'wrap' }}>
                            <span style={{ width: 2, height: 14, marginTop: 3, flexShrink: 0, background: EVENT_SIDE_COLOR[view.side] }} />
                            <span style={{ fontSize: 13, lineHeight: 1.6, color: view.color, fontWeight: view.bold ? 700 : 400 }}>{view.text}</span>
                            {/* ADR-334：伤害明细（仅当历史载荷带引擎推演时出现；旧记录无此字段 ⇒ 不显示） */}
                            {ev.kind === 'damage' && derivationOf(ev.payload ?? ev) && (
                              <DamageDerivationToggle derivation={derivationOf(ev.payload ?? ev)!} />
                            )}
                          </div>
                        );
                      })
                      : (
                        <div data-testid="turn_no_action" style={{ fontSize: 12, color: colors.textTertiary, padding: '2px 0' }}>
                          {t('battle_log_no_action')}
                        </div>
                      )
                    : turn.events.map((ev, i) => (
                        <div
                          key={i}
                          data-testid="turn_event"
                          style={{ fontSize: 13, color: colors.text, padding: '2px 0', lineHeight: 1.6 }}
                        >
                          · {ev}
                        </div>
                      ))}
                </div>
              );
            })
          )}
        </div>
      </HarmonyCard>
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
    <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
      <span style={{ minWidth: 64, ...typography.caption, color: colors.textTertiary }}>{label}</span>
      <span style={{ flex: 1, ...typography.body, color: colors.text }}>{text}</span>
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
  const resultColor = isWin ? colors.success : isLoss ? colors.error : colors.textTertiary;
  const resultLabel = isWin
    ? t('battle_result_win')
    : isLoss
      ? t('battle_result_lose')
      : t('battle_result_unknown');
  const mySlots = slotsFromCloudPets(record.pets, 'my');
  const oppSlots = slotsFromCloudPets(record.pets, 'enemy');
  // ADR-419 云端分支：详情端点回的 `lineup` 块（旧记录为 null）→ 富阵容视图。
  // 敌方按名字匹配 `adversaryObserved`（旧记录 slot 为上传数组下标；新记录为簇定槽号，统一按名匹配）。
  const cloudRoster = useMemo(
    () => rosterFromCloudLineup(record.pets, record.lineup ?? null),
    [record.pets, record.lineup],
  );
  const hasMy = mySlots.some(Boolean);
  const hasOpp = oppSlots.some(Boolean);
  // ADR-333 P3：拉本局回放事实（服务端 `replay_facts/v1`）。404 = 该局无回放数据（旧局 /
  // 非协议局），是**正常空态**，显式提示而不是留白（ADR-333 D4）。
  const [facts, setFacts] = useState<ReplayFactsPayload | null>(null);
  const [factsLoading, setFactsLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    setFactsLoading(true);
    setFacts(null);
    void (async () => {
      // 2026-11-24 缓存优先：本机真值事实（本机采集落库）→ 云端（老局/跨设备）。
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
  // 2026-11-24（用户口径：云端回放要与本机影子回放完全一致，缓存优先）：
  // 影子帧加载链 = 本机 IndexedDB（含此前已缓存的云局）→ 服务端影子帧（拉到后落缓存）；
  // 两处都没有才退回真值回放（降级不阻断，L1-019 显式空态）。
  const [shadow, setShadow] = useState<ReplayRecord | null>(null);
  const [shadowTurn, setShadowTurn] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    setShadow(null);
    setShadowTurn(null);
    void (async () => {
      let rec = await getReplay(record.battleId).catch(() => null);
      if (!rec || rec.frames.length === 0) {
        const fetched = await fetchReplayFrames(record.battleId);
        if (fetched) {
          const now = Date.now();
          await saveReplay({ battleId: record.battleId, endedAt: now, frames: fetched.frames }).catch(() => false);
          rec = await getReplay(record.battleId).catch(() => null);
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
  // 影子回放面板需要 BattleRecord 形参（仅 `turns` 参与横幅行匹配，云局无本机回合 ⇒ 空数组）。
  const shadowBattle: BattleRecord = useMemo(
    () => ({
      id: record.battleId,
      playerName: record.myNickname ?? '',
      opponentName: record.opponentName ?? '',
      result: isWin ? 'win' : isLoss ? 'loss' : 'unknown',
      totalTurns: shadow?.frames.length ?? 0,
      endReason: '',
      endedAt: Date.now(),
      turns: [],
    }),
    [record.battleId, record.myNickname, record.opponentName, isWin, isLoss, shadow],
  );
  const metaParts: string[] = [];
  if (typeof record.rounds === 'number') {
    metaParts.push(`${t('battle_detail_cloud_rounds')}：${record.rounds}`);
  }
  if (typeof record.seconds === 'number') {
    metaParts.push(`${t('battle_detail_cloud_seconds')}：${record.seconds}`);
  }
  if (record.platform) {
    metaParts.push(`${t('battle_detail_cloud_platform')}：${record.platform}`);
  }
  metaParts.push(`${t('battle_detail_cloud_battle_id')}：${record.battleId}`);

  return (
    <div style={{ padding: spacing.xl }}>
      <h1 data-testid="battle_detail_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
        {t('battle_detail_title')}
      </h1>

      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div data-testid="battle_header" style={{ padding: spacing.sm }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
            <span style={{ flex: 1, ...typography.body, fontWeight: 700, color: colors.text }}>
              {t('battle_team_self')}
            </span>
            <span
              data-testid="battle_result_badge"
              style={{
                padding: '4px 12px',
                borderRadius: borderRadius.lg,
                background: `${resultColor}26`,
                color: resultColor,
                fontWeight: 700,
                fontSize: 13,
              }}
            >
              {resultLabel}
            </span>
            <span style={{ flex: 1, ...typography.body, fontWeight: 700, color: colors.text, textAlign: 'right' }}>
              {record.opponentName || t('battle_team_enemy')}
            </span>
          </div>
          <div data-testid="battle_meta" style={{ marginTop: spacing.sm, fontSize: 12, color: colors.textSecondary }}>
            {metaParts.join('　·　')}
          </div>
          {record.attributionStatus === 'spectate_confirmed' && (
            <div style={{ marginTop: 4, fontSize: 12, color: colors.textTertiary }}>
              {t('battle_detail_cloud_spectate')}
            </div>
          )}
          <div style={{ marginTop: spacing.sm, fontSize: 12, color: colors.textTertiary }}>
            {t('battle_detail_cloud_note')}
          </div>
        </div>
      </HarmonyCard>

      {/* ADR-343：双方段位（均为开局前快照，2026-11-14 用户裁定；无 f22 ⇒ 整块不渲染） */}
      {record.ranks && (
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <div
            data-testid="battle_detail_ranks"
            style={{ padding: spacing.sm, display: 'flex', flexDirection: 'column', gap: spacing.xs }}
          >
            <DetailRankRow side={record.ranks.my} label={t('battle_detail_cloud_my_team')} />
            {record.ranks.opponent && (
              <DetailRankRow side={record.ranks.opponent} label={t('battle_detail_cloud_enemy_team')} />
            )}
          </div>
        </HarmonyCard>
      )}

      {(hasMy || hasOpp) && (
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <div style={{ padding: spacing.sm, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
            <div>
              <div style={{ ...typography.caption, color: colors.textSecondary, marginBottom: 6 }}>
                {t('battle_detail_cloud_my_team')}
              </div>
              <PetSlotRow slots={mySlots} />
            </div>
            <div>
              <div style={{ ...typography.caption, color: colors.textSecondary, marginBottom: 6 }}>
                {t('battle_detail_cloud_enemy_team')}
              </div>
              <PetSlotRow slots={oppSlots} />
            </div>
            {/* ADR-419：已知配置（性格/血脉/技能 + 逐槽来源标注）。旧记录无 lineup ⇒ 不渲染。 */}
            {(anyRosterDetails(cloudRoster.my) || anyRosterDetails(cloudRoster.opp)) && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
                <BattleTeamRoster
                  title={t('battle_detail_cloud_known_config')}
                  slots={cloudRoster.my}
                />
                <BattleTeamRoster
                  title={t('battle_detail_cloud_known_config_opp')}
                  slots={cloudRoster.opp}
                  compact
                />
                {cloudRoster.resonanceMagic && (
                  <div style={{ fontSize: 11, color: colors.textTertiary }}>
                    {t('roster_resonance_magic')}：{cloudRoster.resonanceMagic}
                  </div>
                )}
              </div>
            )}
            {!hasMy && (
              <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('battle_detail_cloud_unassigned')}</div>
            )}
          </div>
        </HarmonyCard>
      )}

      {/* 2026-11-24（用户口径：云端回放与本机影子回放完全一致，缓存优先）：
          有影子帧 ⇒ 完整影子回放（含技能/横幅/应对编排）；无 ⇒ 退回下方真值回放。 */}
      {shadow && (
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <div style={{ padding: spacing.sm }}>
            <BattleReplayPanel
              battle={shadowBattle}
              replay={shadow}
              currentTurn={shadowTurn}
              onSelectTurn={setShadowTurn}
              onClose={() => setShadow(null)}
              onAnalysisSaved={() => undefined}
            />
          </div>
        </HarmonyCard>
      )}

      {/* ADR-333 P3：真值回放（协议事实；跨设备局也能看）。
          - 有事实 ⇒ 面板；- 无事实（旧局/非协议局）⇒ 显式「该局无回放数据」；- 加载中 ⇒ 短提示。
          - 2026-11-24：影子帧存在时本卡片隐藏（影子回放优先，真值仅兜底）。 */}
      {!shadow && (
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ padding: spacing.sm }}>
          {factsLoading ? (
            <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('truth_replay_loading')}</div>
          ) : facts && (facts.turns?.length ?? 0) > 0 ? (
            <TruthReplayPanel
              facts={facts}
              myNames={mySlots.map((slot) => slot?.name ?? null)}
              oppNames={oppSlots.map((slot) => slot?.name ?? null)}
              myName={record.myNickname ?? undefined}
              oppName={record.opponentName ?? undefined}
            />
          ) : (
            <div data-testid="truth_replay_missing" style={{ fontSize: 12, color: colors.textTertiary }}>
              {t('truth_replay_missing')}
            </div>
          )}
        </div>
      </HarmonyCard>
      )}

      <button
        onClick={onBack}
        style={{
          padding: '8px 20px',
          borderRadius: borderRadius.round,
          border: `1px solid ${colors.border}`,
          background: colors.surface,
          color: colors.primary,
          fontSize: 13,
          cursor: 'pointer',
        }}
      >
        {t('battle_detail_back_to_list')}
      </button>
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
  const resultColor = isWin ? colors.success : isLoss ? colors.error : colors.textTertiary;
  const resultLabel = isWin
    ? t('battle_result_win')
    : isLoss
      ? t('battle_result_lose')
      : t('battle_result_unknown');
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
      onDeleted();
    } catch {
      setDeleteError(t('battle_detail_client_delete_failed'));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div style={{ padding: spacing.xl }}>
      <h1 data-testid="battle_detail_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
        {t('battle_detail_title')}
      </h1>

      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div data-testid="battle_header" style={{ padding: spacing.sm }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
            <span style={{ flex: 1, ...typography.body, fontWeight: 700, color: colors.text }}>
              {record.myName || t('battle_team_self')}
            </span>
            <span
              data-testid="battle_result_badge"
              style={{
                padding: '4px 12px',
                borderRadius: borderRadius.lg,
                background: `${resultColor}26`,
                color: resultColor,
                fontWeight: 700,
                fontSize: 13,
              }}
            >
              {resultLabel}
            </span>
            <span style={{ flex: 1, ...typography.body, fontWeight: 700, color: colors.text, textAlign: 'right' }}>
              {record.opponentName || t('battle_team_enemy')}
            </span>
          </div>
          <div data-testid="battle_meta" style={{ marginTop: spacing.sm, fontSize: 12, color: colors.textSecondary }}>
            {t(`battle_list_mode_${mode}`)}　·　{metaParts.join('　·　')}
          </div>
          <div style={{ marginTop: spacing.sm, fontSize: 12, color: colors.textTertiary }}>
            {t('battle_detail_client_note')}
          </div>
        </div>
      </HarmonyCard>

      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ padding: spacing.sm, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <div>
            <div style={{ ...typography.caption, color: colors.textSecondary, marginBottom: 6 }}>
              {t('battle_detail_cloud_my_team')}
            </div>
            <PetSlotRow slots={mySlots} />
          </div>
          <div>
            <div style={{ ...typography.caption, color: colors.textSecondary, marginBottom: 6 }}>
              {t('battle_detail_cloud_enemy_team')}
            </div>
            <PetSlotRow slots={oppSlots} />
          </div>
        </div>
      </HarmonyCard>

      {deleteError && (
        <div style={{ marginBottom: spacing.sm, fontSize: 12, color: colors.error }}>{deleteError}</div>
      )}

      <div style={{ display: 'flex', gap: spacing.sm }}>
        <button
          onClick={onBack}
          style={{
            padding: '8px 20px',
            borderRadius: borderRadius.round,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.primary,
            fontSize: 13,
            cursor: 'pointer',
          }}
        >
          {t('battle_detail_back_to_list')}
        </button>
        <button
          data-testid="battle_detail_client_delete"
          onClick={() => void handleDelete()}
          disabled={deleting}
          style={{
            padding: '8px 20px',
            borderRadius: borderRadius.round,
            border: `1px solid ${colors.error}`,
            background: colors.surface,
            color: colors.error,
            fontSize: 13,
            cursor: deleting ? 'default' : 'pointer',
          }}
        >
          {deleting ? t('battle_detail_client_deleting') : t('battle_detail_client_delete')}
        </button>
      </div>
    </div>
  );
}
