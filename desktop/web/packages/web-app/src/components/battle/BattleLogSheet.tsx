/**
 * 完整战斗日志 sheet（B12 · 对齐 Flutter battle_detail_page.dart _TurnsList/_TurnBlock
 * + battle_feature BattleEventTile 文案）
 *
 * 数据源：OnlineBattlePage 逐回合采集的服务端事件增量（evt_turn_result.events 按
 * 上回合计长度切出的 delta，JSON 序列化存储；结构与上传契约复用同一份，不另拉状态）。
 * 展示：按回合分块（「回合 N」加粗标题，turn 0 为「开局」基线），每回合事件逐行渲染。
 *
 * 2026-09-08：事件行渲染逻辑抽至共享模块 battleEventView.tsx（B7 TurnEventBanner /
 * B18 BattleDetailPage 复用同一文案规则），本文件只保留分回合排版。
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, borderRadius, Modal } from '@loyshowdown/shared-ui';
import type { WsBattleState } from '../../data/battleWs';
import { EVENT_SIDE_COLOR, eventToView, parseEventsJson, useSkillNameResolver } from './battleEventView';
import { buildRoundActionEvents } from './battleBannerLines';
import { DamageDerivationToggle, derivationOf } from './DamageDerivation';

/** 回合日志条目（结构与 api/analyticsUpload TurnUploadEntry 的采集子集兼容） */
export interface BattleLogTurn {
  turn_no: number;
  /** JSON 序列化的本回合事件数组（元素 = {kind, payload, phase?}） */
  events_json: string;
}

/** 完整战斗日志 sheet（全量分回合） */
export default function BattleLogSheet({
  open,
  onClose,
  turns,
  state,
  myPlayerId,
}: {
  open: boolean;
  onClose: () => void;
  /** 逐回合事件条目（按回合号升序渲染） */
  turns: BattleLogTurn[];
  /** 权威对局状态（ID→名字反查；null 时事件行内 ID 兜底显示） */
  state: WsBattleState | null;
  myPlayerId: string | null;
}) {
  const { t } = useTranslation();
  // 2026-11-23（ADR-388 用户三问拍板）：默认「行动」视图，只保留共鸣/技能/换人/
  // 阵亡复活/首领化与形态变化；「详细」保留阶段头与状态/特性等全量事件（诊断用）。
  // 每次打开 sheet 重置为行动视图（避免上次的详细态粘住）。
  const [detailed, setDetailed] = useState(false);
  useEffect(() => {
    if (open) setDetailed(false);
  }, [open]);
  // N4-②：显式技能名 resolver（hook 须置于 if(!open) 早返回之前，Rules of Hooks）
  const skillNameOf = useSkillNameResolver();
  // ID→名字反查表 + 回合倒序（memo：sheet 打开期间父页飘字/倒计时高频重渲染，
  // 避免每次全量拷贝排序 + 重建反查 Map；hook 同样置于早返回之前）
  const { petNames, playerNames, sorted } = useMemo(() => {
    const petNames = new Map<string, string>();
    const playerNames = new Map<string, string>();
    for (const side of state?.sides ?? []) {
      if (side.player_id) playerNames.set(side.player_id, side.player_name);
      for (const pet of side.pets ?? []) petNames.set(pet.id, pet.name);
    }
    const sorted = [...turns].sort((a, z) => z.turn_no - a.turn_no);
    return { petNames, playerNames, sorted };
  }, [state, turns]);

  /** 精灵 id → 侧别（2026-11-10 修：`attacker_id` 是精灵 id 不是玩家 id，
   * 伤害行侧别色条此前恒为敌方色。state 缺失（本地/旧记录）⇒ 返回 null 走旧口径）。 */
  const sideOfPet = useMemo(() => {
    const sides = state?.sides ?? [];
    const myIdx = myPlayerId == null ? -1 : sides.findIndex((s) => s.player_id === myPlayerId);
    if (myIdx < 0) return undefined;
    const petSide = new Map<string, number>();
    sides.forEach((side, idx) => {
      for (const pet of side.pets ?? []) petSide.set(pet.id, idx);
    });
    return (petId: string): 'me' | 'opp' | null => {
      const idx = petSide.get(petId);
      if (idx == null) return null;
      return idx === myIdx ? 'me' : 'opp';
    };
  }, [state, myPlayerId]);
  if (!open) return null;

  // 名字反查兜底链（2026-10-30 起同时服务本地引擎事件）：本地链路（state=null）
  // 事件 pet_id = `${精灵名}_${槽位下标}`（boundary-common build_pet spec.id）、
  // player_id 固定 p1/p2（快照注入）；在线链路 id 是服务端 ID（连字符方言，
  // 不匹配下划线形状），反查表命中即走表，行为不变。
  const petNameOf = (id: string) => {
    const hit = petNames.get(id);
    if (hit) return hit;
    const local = id.match(/^(.+)_(\d+)$/);
    if (local) return local[1];
    return t('battle_unknown_pet_short', { id: id.slice(0, 4) });
  };
  const playerNameOf = (id: string) => {
    const hit = playerNames.get(id);
    if (hit) return hit;
    if (id === 'p1' || id === 'p2') return t(id === 'p1' ? 'battle_event_side_me' : 'battle_event_side_opp');
    return t('battle_unknown_player_short', { id: id.slice(0, 4) });
  };

  // 会话AR：对齐 battle_log_sheet.dart——事件倒序（最新回合在顶）+「共 N 回合」+进行中回合标记。
  // 进行中判定：权威状态 turn 超前于已归档最大回合（该回合事件尚未经 evt_turn_result 切出归档）。
  const archivedRounds = turns.filter((t) => t.turn_no > 0).length;
  const currentTurnNo = state?.turn ?? 0;
  const inProgress = currentTurnNo > archivedRounds;
  const totalRounds = archivedRounds + (inProgress ? 1 : 0);

  return (
    <Modal open onClose={onClose} title={t('online_battle_log_title')} maxWidth={560}>
      <div data-testid="online_battle_log_sheet" style={{ maxHeight: '60vh', overflow: 'auto', padding: `${spacing.sm}px 0` }}>
        {/* 顶栏：视图切换（行动/详细）+ 计数（对齐 Flutter「共 $totalRounds 回合」） */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 4px 4px' }}>
          <button
            type="button"
            data-testid="online_battle_log_mode_action"
            aria-pressed={!detailed}
            onClick={() => setDetailed(false)}
            style={{
              padding: '1px 8px',
              borderRadius: borderRadius.sm,
              border: 'none',
              background: !detailed ? colors.primarySoft : 'transparent',
              color: !detailed ? colors.primary : colors.textTertiary,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {t('battle_log_mode_action')}
          </button>
          <button
            type="button"
            data-testid="online_battle_log_mode_detail"
            aria-pressed={detailed}
            onClick={() => setDetailed(true)}
            style={{
              padding: '1px 8px',
              borderRadius: borderRadius.sm,
              border: 'none',
              background: detailed ? colors.primarySoft : 'transparent',
              color: detailed ? colors.primary : colors.textTertiary,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {t('battle_log_mode_detail')}
          </button>
          <span style={{ flex: 1 }} />
          {totalRounds > 0 && (
            <span style={{ ...typography.caption, color: colors.textTertiary }}>
              {t('online_battle_log_rounds_count', { count: totalRounds })}
            </span>
          )}
        </div>
        {sorted.length === 0 && !inProgress ? (
          <div style={{ ...typography.bodySmall, color: colors.textSecondary, textAlign: 'center', padding: spacing.lg }}>
            {t('online_battle_log_empty')}
          </div>
        ) : (
          <>
            {/* 当前回合（进行中）：我方色标题（对齐 _TurnBlock isCurrent）；事件须经 evt_turn_result 归档后可见 */}
            {inProgress && (
              <div style={{ ...typography.bodySmall, fontWeight: 700, color: colors.primary, padding: '4px 0' }}>
                {t('online_battle_log_turn_in_progress', { turn: currentTurnNo })}
              </div>
            )}
            {sorted.map((turn) => {
            // 2026-10-30（回合动态分阶段呈现）：详细模式不过滤 phase_start——阶段头按
            // 分组小标题渲染，回合内呈现「阶段 → 事件」二级结构。
            // 2026-11-23（ADR-388）：默认「行动」模式只保留行动行（buildRoundActionEvents），
            // 阶段头与状态/特性/印记/天气/骰子/跳伤等细节仅在「详细」模式呈现。
            const events = parseEventsJson(turn.events_json);
            const displayEvents = detailed ? events : buildRoundActionEvents(events);
            const noAction = !detailed && displayEvents.length === 0;
            return (
              <div key={turn.turn_no} style={{ marginBottom: 8 }}>
                {/* 回合标题（对齐 Flutter _TurnBlock「回合 N」加粗；turn 0 为开局基线） */}
                <div style={{ ...typography.bodySmall, fontWeight: 700, color: colors.textSecondary, padding: '4px 0' }}>
                  {turn.turn_no === 0 ? t('online_battle_log_turn_zero') : t('online_battle_log_turn_n', { turn: turn.turn_no })}
                </div>
                {noAction && (
                  <div style={{ ...typography.bodySmall, color: colors.textTertiary, padding: '1px 4px' }}>
                    {t('battle_log_no_action')}
                  </div>
                )}
                {displayEvents.map((ev, i) => {
                  const view = eventToView(ev, petNameOf, playerNameOf, myPlayerId, skillNameOf, sideOfPet);
                  if (view.isPhaseHeader) {
                    // 阶段头：小号加粗分组标题（无侧别色条；与事件行视觉分层）
                    return (
                      <div key={`${i}-${ev.kind}`} style={{ fontSize: 11, fontWeight: 700, color: view.color, padding: '6px 0 2px', opacity: 0.85 }}>
                        ▸ {view.text}
                      </div>
                    );
                  }
                  return (
                    <div key={`${i}-${ev.kind}`} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, padding: '1px 0', flexWrap: 'wrap' }}>
                      {/* 左侧色条：我方蓝/敌方红/中性灰 */}
                      <span style={{ width: 2, height: 14, marginTop: 3, flexShrink: 0, background: EVENT_SIDE_COLOR[view.side] }} />
                      <span style={{ fontSize: 12, lineHeight: 1.5, color: view.color, fontWeight: view.bold ? 700 : 400, whiteSpace: 'pre-wrap' }}>
                        {view.text}
                      </span>
                      {/* ADR-334：伤害行明细（仅当引擎推演随事件到达；无推演不显示入口） */}
                      {ev.kind === 'damage' && derivationOf(ev.payload ?? ev) && (
                        <DamageDerivationToggle derivation={derivationOf(ev.payload ?? ev)!} />
                      )}
                    </div>
                  );
                })}
              </div>
            );
            })}
          </>
        )}
      </div>
    </Modal>
  );
}
