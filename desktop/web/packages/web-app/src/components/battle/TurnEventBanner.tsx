// @theme-fixed: 战斗域固定视觉语言（血条/伤害描边字/天气与技能图标），不随应用主题；主题相关取色仍走 colors.*（ADR-274 §9.12）
/**
 * 回合事件临时通知浮层（B7 · 对齐 Flutter battle_feature turn_event_banner.dart；
 * ADR-373 · 2026-11-20 用户口径：横幅不要太长，结构对齐游戏内「战斗动态栏」；
 * 2026-11-23 收窄（ADR-388）：行动行只保留 共鸣/技能/换人/阵亡复活/首领化与形态变化，
 * 持续伤害跳伤不保留；折叠阈值 3→6——一个自然回合的行动通常 4~6 条，整回合可完整呈现）。
 *
 * 新回合结算（evt_turn_result 增量事件）到达时在战场顶部弹出：
 * - **只展示行动行**（damage/skill_used/resonance/switch/faint/revive/
 *   leader_transform/form_transform），过滤阶段头/状态/特性/印记/天气/骰子/跳伤等细节
 *   （完整战报在 BattleLogSheet 的「详细模式」，不在瞬时横幅里堆）；
 * - 默认**折叠 6 行**（整回合行动），超过 6 行点「展开」看本回合全部行动（最高 45vh，内部滚动）；
 * - 行动行按源事件的横幅行号 `atMs` 揭示，与立绘动作/浮字**同刻**（同一套
 *   `firstRowAtMs + row*step` 口径）；
 * - 全部行动揭示完毕 2 秒后自动隐藏；可点「快进」立即全显、点 × 立即关闭；
 * - 我方/敌方通过左侧色条区分（蓝/红），文案复用共享 battleEventView。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, tint, borderRadius } from '@loyshowdown/shared-ui';
import { useBattleSettingsStore, EVENT_DISPLAY_SPEED_MILLIS } from '../../stores/battleSettingsStore';
import type { WsBattleState } from '../../data/battleWs';
import { EVENT_SIDE_COLOR, eventToView, parseEventsJson, useSkillNameResolver } from './battleEventView';
import { buildBannerActionLines } from './battleBannerLines';

/** 全部行动展示完毕后的自动隐藏延迟（对齐 Flutter _autoHideDelay = 2s） */
const AUTO_HIDE_MS = 2000;
/** 浮层最大高度（展开态；对齐 Flutter _maxHeightRatio = 0.45） */
const MAX_HEIGHT_VH = 0.45;
/** 折叠态保留的最新行动行数（2026-11-23 ADR-388：一个自然回合通常 4~6 条行动，
 *  默认整回合可见；超过 6 条才折叠）。 */
const COLLAPSED_ROWS = 6;

export default function TurnEventBanner({
  eventsJson,
  state,
  myPlayerId,
  petNameOf: petNameOfProp,
  playerNameOf: playerNameOfProp,
  sideOfPet: sideOfPetProp,
  stepMs: stepMsProp,
}: {
  /** 本回合事件增量（JSON 序列化数组；每次新回合结算引用变化触发弹出） */
  eventsJson: string | null;
  /** 权威对局状态（ID→名字反查） */
  state: WsBattleState | null;
  /** 本机玩家 ID（区分我方/敌方色条） */
  myPlayerId: string | null;
  /**
   * 回放页解析器（ADR-373）：回放没有 WsBattleState，用帧内舞台数据提供
   * 名字/侧别；不传则退回 state 反查（在线/本地实战零改动）。
   */
  petNameOf?: (id: string) => string;
  playerNameOf?: (id: string) => string;
  sideOfPet?: (petId: string) => 'me' | 'opp' | null;
  /** 覆盖逐条揭示步进（回放按 ReplayBar 速度换算；缺省 = 用户事件展示速度）。 */
  stepMs?: number;
}) {
  const speed = useBattleSettingsStore((s) => s.eventDisplaySpeed);
  const { t } = useTranslation();
  // N4-②：显式技能名 resolver（不裸依赖全局注册，冷启动/早到事件也能解析）
  const skillNameOf = useSkillNameResolver();
  /** 弹出时固定的事件列表（新回合到达前不随 props 变化） */
  const [displayedJson, setDisplayedJson] = useState<string | null>(null);
  /** 已揭示的行动行数（渐进式展示进度） */
  const [revealed, setRevealed] = useState(0);
  const [visible, setVisible] = useState(false);
  /** 展开/收缩（默认折叠 3 行；游戏「战斗动态栏」可展开）。 */
  const [expanded, setExpanded] = useState(false);
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stepMs = stepMsProp ?? EVENT_DISPLAY_SPEED_MILLIS[speed];
  // Web 横幅第 0 行在 step 后出现（Android 是 0；组件各自持有自己的口径）。
  const firstRowAtMs = stepMs;

  const clearTimers = (): void => {
    for (const timer of timersRef.current) clearTimeout(timer);
    timersRef.current = [];
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  /** 新回合事件到达：固定本次展示的 JSON，重置进度/折叠态并弹出。 */
  useEffect(() => {
    if (!eventsJson) return;
    const parsed = parseEventsJson(eventsJson).filter((e) => e.kind !== 'phase_start');
    if (parsed.length === 0) return;
    clearTimers();
    setDisplayedJson(eventsJson);
    setRevealed(0);
    setExpanded(false);
    setVisible(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventsJson]);

  /** 按行动行的 atMs 揭示（与动效计划同一行号/时刻口径）。 */
  useEffect(() => {
    if (!displayedJson) return undefined;
    clearTimers();
    const lines = buildBannerActionLines(parseEventsJson(displayedJson), stepMs, firstRowAtMs);
    setRevealed(0);
    if (lines.length === 0) {
      // 本回合只有细节事件（状态/特性等）：显式「无行动」，不伪造行。
      setRevealed(1);
      hideTimerRef.current = setTimeout(() => setVisible(false), AUTO_HIDE_MS);
      return undefined;
    }
    let cancelled = false;
    lines.forEach((line, index) => {
      timersRef.current.push(
        setTimeout(() => {
          if (cancelled) return;
          setRevealed(index + 1);
          if (index === lines.length - 1) {
            hideTimerRef.current = setTimeout(() => setVisible(false), AUTO_HIDE_MS);
          }
        }, Math.max(0, line.atMs)),
      );
    });
    return () => {
      cancelled = true;
      clearTimers();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayedJson, stepMs, firstRowAtMs]);

  const lines = useMemo(
    () => (displayedJson ? buildBannerActionLines(parseEventsJson(displayedJson), stepMs, firstRowAtMs) : []),
    [displayedJson, stepMs, firstRowAtMs],
  );
  const total = lines.length;
  const revealedLines = lines.slice(0, revealed);
  const shownLines = expanded ? revealedLines : revealedLines.slice(-COLLAPSED_ROWS);
  const hasMore = revealed < total;
  const canExpand = total > COLLAPSED_ROWS;
  const noAction = total === 0 && revealed > 0;

  if (!visible || !displayedJson) return null;

  const fastForward = (): void => {
    clearTimers();
    setRevealed(total > 0 ? total : 1);
    hideTimerRef.current = setTimeout(() => setVisible(false), AUTO_HIDE_MS);
  };

  // ID→名字反查表（一次性构建，对齐 Flutter _IdLookup.fromState）
  const petNames = new Map<string, string>();
  const playerNames = new Map<string, string>();
  for (const side of state?.sides ?? []) {
    if (side.player_id) playerNames.set(side.player_id, side.player_name);
    for (const pet of side.pets ?? []) petNames.set(pet.id, pet.name);
  }
  const petNameOf =
    petNameOfProp ??
    ((id: string) => petNames.get(id) ?? t('battle_unknown_pet_short', { id: id.slice(0, 4) }));
  const playerNameOf =
    playerNameOfProp ??
    ((id: string) => playerNames.get(id) ?? t('battle_unknown_player_short', { id: id.slice(0, 4) }));
  /** 精灵 id → 侧别（2026-11-10 修：`attacker_id` 是精灵 id，伤害行侧别此前恒为敌方色）。
   * state 缺失（本地/旧记录）⇒ undefined 走旧口径；runtime 开销可忽略（每回合 ≤10 行）。 */
  const sideOfPet = (() => {
    if (sideOfPetProp) return sideOfPetProp;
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
  })();

  return (
    <div
      data-testid="turn_event_banner"
      style={{
        position: 'absolute',
        top: 4,
        left: 8,
        width: 300,
        zIndex: 30,
        // 展开态才限高滚动；折叠态 3 行自然高度（游戏「战斗动态栏」收缩态）。
        maxHeight: expanded ? `${MAX_HEIGHT_VH * 100}vh` : undefined,
        overflow: expanded ? 'auto' : 'visible',
        // 浮层底色/文字迁 tokens 语义色（会话AZ 暗色适配）
        background: tint(colors.surface, 97),
        border: `1.2px solid ${colors.primary}`,
        borderRadius: borderRadius.md,
        boxShadow: '0 2px 8px rgba(0,0,0,0.18)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
        padding: '8px 8px 8px 12px',
      }}
    >
      {/* 头部：标题 + 进度 + 展开/收缩 + 快进 + 关闭 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: colors.textSecondary }}>{t('battle_banner_title')}</span>
        {total > 0 && (
          <span style={{ fontSize: 10, color: colors.textTertiary }}>
            {revealed}/{total}
          </span>
        )}
        {canExpand && (
          <button
            data-testid="turn_event_banner_expand"
            onClick={() => setExpanded((value) => !value)}
            style={{ padding: '1px 6px', borderRadius: borderRadius.sm, border: 'none', background: colors.primarySoft, color: colors.primary, fontSize: 10, cursor: 'pointer' }}
          >
            {expanded ? t('battle_banner_collapse') : t('battle_banner_expand')}
          </button>
        )}
        {hasMore && (
          <button
            data-testid="turn_event_banner_skip"
            onClick={fastForward}
            style={{ padding: '1px 6px', borderRadius: borderRadius.sm, border: 'none', background: colors.primarySoft, color: colors.primary, fontSize: 10, cursor: 'pointer' }}
          >
            {t('battle_banner_fast_forward')}
          </button>
        )}
        <button
          data-testid="turn_event_banner_close"
          onClick={() => {
            clearTimers();
            setVisible(false);
          }}
          style={{ marginLeft: 'auto', padding: '2px 6px', border: 'none', background: 'transparent', color: colors.textTertiary, fontSize: 13, cursor: 'pointer', lineHeight: 1 }}
        >
          ×
        </button>
      </div>
      {/* 行动行（默认最新 3 行；展开看全部） */}
      {noAction && (
        <div data-testid="turn_event_banner_no_action" style={{ fontSize: 12, color: colors.textTertiary, padding: '1px 0' }}>
          {t('battle_banner_no_action')}
        </div>
      )}
      {shownLines.map((line, i) => {
        const view = eventToView(line.ev, petNameOf, playerNameOf, myPlayerId, skillNameOf, sideOfPet);
        return (
          <div key={`${line.row}-${i}-${line.ev.kind}`} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, padding: '1px 0' }}>
            <span style={{ width: 2, height: 14, marginTop: 3, flexShrink: 0, background: EVENT_SIDE_COLOR[view.side] }} />
            <span style={{ fontSize: 12, lineHeight: 1.5, color: view.color, fontWeight: view.bold ? 700 : 400, whiteSpace: 'pre-wrap' }}>{view.text}</span>
          </div>
        );
      })}
    </div>
  );
}
