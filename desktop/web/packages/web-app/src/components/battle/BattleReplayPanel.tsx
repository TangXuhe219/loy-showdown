/**
 * 对局回放面板（ADR-143 P1/P2；ADR-496 统一回放卡）
 *
 * - 单结果呈现：以引擎逐回合状态为底、协议实测（HP/能量/出战）覆盖校准后只展示一份画面，
 *   不再向用户提供「真值 / 影子」二选一开关与差异条（内部术语只留在日志/数据层）；
 * - 复用对战 UI `BattleStage`（只读，无操作面板）+ `ReplayControls`（逐回合拖动/播放）；
 * - 无画面帧的回合如实空态（不伪造场面）；
 * - AI 赛后复盘拆到 `BattleReplayAi`（单回合即时 / 整局可保存）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L2-018（令牌/复用）、L1-019（缺数据不造）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check } from 'lucide-react';
import {
  colors,
  spacing,
  typography,
  borderRadius,
  useResponsive,
} from '@loyshowdown/shared-ui';
import type { BattleRecord } from '../../data/battleRecordStore';
import type { ReplayFrame, ReplayRecord, ReplayTruthSide } from '../../data/replayStore';
import type { StagePet, StageSide } from '../../types/battleStage';
import { useBattleLayoutMode } from '../../hooks/useBattleLayoutMode';
import BattleStage from './BattleStage';
import TurnEventBanner from './TurnEventBanner';
import { EVENT_DISPLAY_SPEED_MILLIS, useBattleSettingsStore } from '../../stores/battleSettingsStore';
import { ReplayControls } from './ReplayControls';
import { DamageDerivationToggle, derivationOf } from './DamageDerivation';
import { useBattleMotion } from './motion/useBattleMotion';
import { toStageMotion } from './motion/stageMotion';
import { BattleFloatLayer } from './motion/BattleFloatLayer';
import { buildSideOfPet } from './motion/battleSideOfPet';
import { synthesizeReplayMotionEvents } from './replayMotionFallback';

const norm = (name: string): string => (name ?? '').replace(/[\u200b-\u200d\ufeff\s]/g, '');
const EMPTY_TRUTH: ReplayTruthSide = { hpByName: {}, energyByName: {} };
const emptySide = (name: string): StageSide => ({ playerName: name, pets: [], currentIndex: -1 });

/** 协议真值 → 可渲染的舞台侧（无影子帧时用；只造真值，不补未观测字段）。 */
function truthStageSide(truth: ReplayTruthSide, playerName: string): StageSide | null {
  const names = Object.keys(truth?.hpByName ?? {});
  if (names.length === 0) return null;
  const pets: StagePet[] = names.map((name, i) => {
    const hp = truth.hpByName[name];
    return {
      id: `truth-${i}-${name}`,
      name,
      types: [],
      hp: hp.hp,
      maxHp: hp.hpMax,
      energy: truth.energyByName?.[name] ?? 0,
      energyCap: null,
      fainted: hp.hp <= 0,
    };
  });
  let currentIndex = pets.findIndex((p) => !p.fainted);
  if (currentIndex < 0) currentIndex = 0;
  if (truth.activeName) {
    const i = pets.findIndex((p) => norm(p.name) === norm(truth.activeName ?? ''));
    if (i >= 0) currentIndex = i;
  }
  return { playerName, pets, currentIndex };
}

/** 引擎天气枚举（None/Snow/Sandstorm/Rain/Thunder/Dreamland…）→ `BattleStage` 的 WEATHER_META 小写键。 */
const WEATHER_KEY: Record<string, string> = {
  snow: 'snow',
  sandstorm: 'sandstorm',
  rain: 'rain',
  sunny: 'sunny',
  thunder: 'thunder',
  dreamland: 'dreamland',
};
function stageWeather(weather: string | null): string {
  if (!weather || weather === 'None' || weather === 'none') return 'none';
  return WEATHER_KEY[weather.toLowerCase()] ?? 'none';
}

/** 真值优先：协议观测到的 HP/能量/出战覆盖影子；缺席值保持影子。 */
function mergeTruthSide(side: StageSide, truth: ReplayTruthSide): StageSide {
  const pets = side.pets.map((p) => {
    const hpKey = Object.keys(truth.hpByName).find((k) => norm(k) === norm(p.name));
    const hp = hpKey ? truth.hpByName[hpKey] : null;
    const eKey = Object.keys(truth.energyByName).find((k) => norm(k) === norm(p.name));
    const energy = eKey != null ? truth.energyByName[eKey] : null;
    if (!hp && energy == null) return p;
    return {
      ...p,
      ...(hp ? { hp: hp.hp, maxHp: hp.hpMax, fainted: hp.hp <= 0 } : {}),
      ...(energy != null ? { energy } : {}),
    };
  });
  let currentIndex = side.currentIndex;
  if (truth.activeName) {
    const i = pets.findIndex((p) => norm(p.name) === norm(truth.activeName ?? ''));
    if (i >= 0) currentIndex = i;
  }
  return { ...side, pets, currentIndex };
}

export interface BattleReplayPanelProps {
  battle: BattleRecord;
  replay: ReplayRecord;
  currentTurn: number | null;
  onSelectTurn: (turn: number) => void;
}

export default function BattleReplayPanel({
  battle,
  replay,
  currentTurn,
  onSelectTurn,
}: BattleReplayPanelProps) {
  const { t } = useTranslation();
  const { isLandscape } = useBattleLayoutMode();
  const { isCompact } = useResponsive();
  const frames = useMemo(() => [...replay.frames].sort((a, b) => a.turn - b.turn), [replay.frames]);
  const index = Math.max(0, frames.findIndex((f) => f.turn === currentTurn));
  const frame: ReplayFrame | null = frames[index] ?? null;
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  // ADR-373：回放速度只压缩横幅步进/换气间隔，不压缩动作时长（动作演完才换回合）。
  const eventSpeed = useBattleSettingsStore((s) => s.eventDisplaySpeed);
  const stepMs = EVENT_DISPLAY_SPEED_MILLIS[eventSpeed] / speed;

  if (!frame) return null;

  const truthMy = frame.truth?.my ?? EMPTY_TRUTH;
  const truthOpp = frame.truth?.opp ?? EMPTY_TRUTH;
  const shadowMy = frame.my ?? emptySide('我方');
  const shadowOpp = frame.opp ?? emptySide('敌方');
  // 回放 = 单一校准结果：引擎状态为底，实测（HP/能量/出战）覆盖缺失/偏差；不再给用户切来源。
  const mergedMy = mergeTruthSide(shadowMy, truthMy);
  const mergedOpp = mergeTruthSide(shadowOpp, truthOpp);
  // 无引擎状态（未播种/降级）时仍按实测构造舞台，进入回放即看到战斗界面（2026-10-19 用户口径）。
  const my = mergedMy.pets.length > 0 ? mergedMy : (truthStageSide(truthMy, '我方') ?? emptySide('我方'));
  const opp = mergedOpp.pets.length > 0 ? mergedOpp : (truthStageSide(truthOpp, '敌方') ?? emptySide('敌方'));
  const hasStage = my.pets.length > 0 || opp.pets.length > 0;
  const actions = (frame.actions?.length ?? 0) > 0
    ? frame.actions
    : battle.turns.find((x) => x.turn === frame.turn)?.structuredActions ?? [];

  /** 回放伤害明细行（ADR-334）：只列**带推演**的伤害事件；旧录制/无推演 ⇒ 空数组。 */
  const replayDamageRows = useMemo(() => {
    const events = frame?.events ?? [];
    if (events.length === 0) return [];
    const petName = new Map<string, string>();
    const myPetIds = new Set<string>();
    for (const pet of my.pets) {
      petName.set(pet.id, pet.name);
      myPetIds.add(pet.id);
    }
    for (const pet of opp.pets) petName.set(pet.id, pet.name);
    const rows: Array<{ text: string; side: 'my' | 'enemy' | 'none'; derivation: ReturnType<typeof derivationOf> }> = [];
    for (const ev of events) {
      if ((ev as { kind?: string }).kind !== 'damage') continue;
      const p = ((ev as { payload?: Record<string, unknown> }).payload ?? ev) as Record<string, unknown>;
      const derivation = derivationOf(p);
      // 无推演 ⇒ 不列表（宁可少一行，也不显示「算不出来」的空壳）。
      if (!derivation) continue;
      const atkId = String(p.attacker_id ?? '');
      const defId = String(p.defender_id ?? '');
      const atk = petName.get(atkId) ?? atkId;
      const def = petName.get(defId) ?? defId;
      const skill = String(p.skill_name ?? p.skill_id ?? '');
      const dmg = Number(p.damage ?? derivation.formula.damage);
      rows.push({
        text: `${atk} ${skill} → ${def} -${dmg}`,
        side: myPetIds.has(atkId) ? 'my' : 'enemy',
        derivation,
      });
    }
    return rows;
    // my/opp 由 frame 派生，依赖 frame 即可（含 events 变化）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame]);

  // ADR-336：回放动效（帧里的本回合事件驱动；旧录制无 events ⇒ 空计划 ⇒ 静止）。
  // 侧别解析同本地/在线页：一律走 buildSideOfPet（事件 id 是 `名字_槽位`，视图 id 是 instance_id）。
  const replaySideOfPet = useMemo(() => {
    const toLike = (pets: typeof my.pets) => pets.map((p) => ({ id: p.id, name: p.name }));
    // ADR-373：新录制带 frame.playerSides（p1/p2 → my/opp），共鸣/应对等只带
    // player_id 的事件才能判侧；旧帧缺省 ⇒ 这类事件不出动作（不猜）。
    return buildSideOfPet(
      toLike(my.pets),
      toLike(opp.pets),
      frame.playerSides ? { playerSides: frame.playerSides } : undefined,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame]);
  // 帧事件是弱类型 JSON（Record<string, unknown>）——按 EventLike 形状收窄；无 kind 的脏项丢弃。
  // ADR-373 首回合兜底：首回合引擎未播种/快照缺席 ⇒ frame.events 为空或只有细节事件，
  // 用协议行动行合成最小 damage/switch 事件，保证首回合也有攻防动作（横幅仍只认原始事件）。
  const replayEvents = useMemo(() => {
    const raw = (frame?.events ?? [])
      .filter((e): e is Record<string, unknown> & { kind: string } => typeof e.kind === 'string')
      .map((e) => ({ kind: e.kind, payload: (e.payload as Record<string, unknown> | undefined) ?? e }));
    const hasMotionKind = raw.some((e) =>
      ['damage', 'skill_used', 'resonance', 'switch', 'faint', 'revive', 'status_tick'].includes(e.kind),
    );
    if (hasMotionKind) return raw;
    const synthesized = synthesizeReplayMotionEvents(frame);
    return synthesized.length > 0 ? synthesized : raw;
  }, [frame]);
  const replayMotion = useBattleMotion(replayEvents, replaySideOfPet, true, {
    stepMs,
    // 用户 2026-11-20 口径：2x 也压缩动作时长（0.5x 则翻倍）。
    timeScale: speed,
  });

  // 同步事件横幅（ADR-373）：回放没有 WsBattleState，用帧内舞台数据提供名字/侧别。
  // 旧帧没有 playerSides/events ⇒ 不渲染横幅（下方仍有文本事件列表，不伪造）。
  const replayBanner = useMemo(() => {
    if (!frame?.playerSides || !frame.events || frame.events.length === 0) return null;
    const petNames = new Map<string, string>();
    for (const side of [frame.my, frame.opp]) {
      (side?.pets ?? []).forEach((pet, i) => {
        petNames.set(pet.id, pet.name);
        petNames.set(`${pet.name}_${i}`, pet.name);
      });
    }
    const myPlayerId =
      Object.keys(frame.playerSides).find((id) => frame.playerSides?.[id] === 'my') ?? null;
    if (!myPlayerId) return null;
    const playerNames = new Map<string, string>();
    for (const [id, side] of Object.entries(frame.playerSides)) {
      playerNames.set(id, side === 'my' ? frame.my.playerName : frame.opp.playerName);
    }
    return {
      eventsJson: JSON.stringify(frame.events),
      myPlayerId,
      petNameOf: (id: string) => petNames.get(id) ?? id,
      playerNameOf: (id: string) => playerNames.get(id) ?? id,
      sideOfPet: (id: string): 'me' | 'opp' | null => {
        const side = replaySideOfPet?.(id) ?? null;
        return side === 'my' ? 'me' : side;
      },
    };
  }, [frame, replaySideOfPet]);
  // 回放驻留：本回合计划演完（含慢放/浮字）或横幅揭示完，二者取大；再加一个步进换气。
  const planHoldMs = Math.max(replayMotion.durationMs, replayMotion.rowCount * stepMs);
  const holdMs = planHoldMs > 0 ? planHoldMs + stepMs : 1000 / speed;

  // 自动播放：下一回合在本回合演完后才推进（旧实现固定 1000/speed，必然截断动作）。
  useEffect(() => {
    if (!playing || frames.length <= 1) return undefined;
    if (index >= frames.length - 1) {
      setPlaying(false);
      return undefined;
    }
    const timer = window.setTimeout(() => onSelectTurn(frames[index + 1].turn), holdMs);
    return () => window.clearTimeout(timer);
  }, [playing, index, frames, holdMs, onSelectTurn]);

  const togglePlay = (): void => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (index >= frames.length - 1) onSelectTurn(frames[0].turn);
    setPlaying(true);
  };

  return (
    <div data-testid="battle_replay_panel">
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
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
            background: colors.primarySoft,
            color: colors.primary,
            ...typography.caption,
            fontWeight: 600,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {t('replay_turn_badge', { current: frame.turn, total: frames.length })}
        </span>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: isCompact ? '1fr' : 'minmax(0, 1fr) 260px',
          gap: spacing.md,
          marginTop: spacing.md,
          alignItems: 'stretch',
        }}
      >
        <div
          data-testid="replay_stage"
          style={{
            background: colors.backgroundSecondary,
            borderRadius: borderRadius.xl,
            padding: spacing.md,
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: spacing.sm,
          }}
        >
          {hasStage ? (
            <>
              <BattleStage
                my={my}
                opp={opp}
                turn={frame.turn}
                weather={stageWeather(frame.weather)}
                weatherTurns={frame.weatherTurns}
                isLandscape={isLandscape}
                motion={toStageMotion(replayMotion)}
                floats={<BattleFloatLayer active={replayMotion.activeFloats} durationMs={replayMotion.floatDurationMs} />}
                banner={
                  replayBanner ? (
                    <TurnEventBanner
                      eventsJson={replayBanner.eventsJson}
                      state={null}
                      myPlayerId={replayBanner.myPlayerId}
                      petNameOf={replayBanner.petNameOf}
                      playerNameOf={replayBanner.playerNameOf}
                      sideOfPet={replayBanner.sideOfPet}
                      stepMs={stepMs}
                    />
                  ) : undefined
                }
              />
              {frame.shadow?.degraded && (
                <div
                  style={{
                    ...typography.caption,
                    color: colors.warning,
                  }}
                >
                  {t('replay_partial_data')}
                </div>
              )}
            </>
          ) : (
            <div
              data-testid="replay_no_shadow"
              style={{
                padding: spacing.lg,
                borderRadius: borderRadius.r10,
                background: colors.surface,
                color: colors.textSecondary,
                ...typography.bodySecondary,
              }}
            >
              {t('replay_no_shadow')}
            </div>
          )}
        </div>

        <aside
          style={{
            background: colors.backgroundSecondary,
            borderRadius: borderRadius.xl,
            padding: spacing.md,
            display: 'flex',
            flexDirection: 'column',
            minWidth: 0,
          }}
        >
          <div style={{ ...typography.bodySecondary, fontWeight: 700, color: colors.text }}>
            {t('replay_actions')}
          </div>
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: spacing.s6,
              marginTop: spacing.s10,
            }}
          >
            {actions.length === 0 ? (
              <div style={{ ...typography.caption, color: colors.textTertiary }}>—</div>
            ) : (
              actions.map((a, i) => (
                <div key={`a-${i}`} style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.s6 }}>
                  <span
                    style={{
                      width: 3,
                      alignSelf: 'stretch',
                      minHeight: 15,
                      borderRadius: 2,
                      flexShrink: 0,
                      background:
                        a.side === 'enemy'
                          ? colors.accent
                          : a.side === 'my'
                            ? colors.primary
                            : colors.textTertiary,
                    }}
                  />
                  <span style={{ fontSize: 12.5, color: colors.text, lineHeight: 1.55 }}>
                    {a.text}
                  </span>
                </div>
              ))
            )}
          </div>

          {/* ADR-334：回放伤害明细。数据源 = 帧里的本回合事件；旧录制无 events ⇒ 整节不渲染。 */}
          {replayDamageRows.length > 0 && (
            <div data-testid="replay_damage_detail" style={{ marginTop: spacing.md }}>
              <div
                style={{
                  ...typography.caption,
                  fontWeight: 600,
                  color: colors.text,
                  marginBottom: spacing.xs,
                }}
              >
                {t('replay_damage_detail_title')}
              </div>
              {replayDamageRows.map((row, i) => (
                <div
                  key={`rd-${i}`}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: spacing.s6,
                    padding: '1px 0',
                    flexWrap: 'wrap',
                  }}
                >
                  <span
                    style={{
                      width: 3,
                      alignSelf: 'stretch',
                      minHeight: 15,
                      borderRadius: 2,
                      flexShrink: 0,
                      background:
                        row.side === 'enemy'
                          ? colors.accent
                          : row.side === 'my'
                            ? colors.primary
                            : colors.textTertiary,
                    }}
                  />
                  <span style={{ fontSize: 12, color: colors.text, lineHeight: 1.6 }}>{row.text}</span>
                  {row.derivation && <DamageDerivationToggle derivation={row.derivation} />}
                </div>
              ))}
            </div>
          )}

          <div
            style={{
              marginTop: 'auto',
              paddingTop: spacing.md,
              display: 'flex',
              alignItems: 'center',
              gap: spacing.xs,
              ...typography.caption,
              color: colors.textTertiary,
            }}
          >
            <Check size={14} aria-hidden="true" style={{ color: colors.success, flexShrink: 0 }} />
            {t('replay_calibrated_note')}
          </div>
        </aside>
      </div>

      <ReplayControls
        currentStep={index}
        totalSteps={Math.max(0, frames.length - 1)}
        canBackward={index > 0}
        canForward={index < frames.length - 1}
        isAutoReplaying={playing}
        speed={speed}
        onStepBackward={() => { setPlaying(false); onSelectTurn(frames[Math.max(0, index - 1)].turn); }}
        onStepForward={() => { setPlaying(false); onSelectTurn(frames[Math.min(frames.length - 1, index + 1)].turn); }}
        onToggleAuto={togglePlay}
        onJumpToStep={(step) => {
          setPlaying(false);
          const i = Math.min(frames.length - 1, Math.max(0, Math.round(step)));
          onSelectTurn(frames[i].turn);
        }}
        onSetSpeed={setSpeed}
      />

      {frames.length > 1 && (
        <div
          role="group"
          aria-label={t('replay_turn_strip_label')}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: spacing.xs,
            flexWrap: 'wrap',
            marginTop: spacing.s10,
          }}
        >
          {frames.map((f, i) => {
            const active = i === index;
            return (
              <button
                key={f.turn}
                type="button"
                onClick={() => {
                  setPlaying(false);
                  onSelectTurn(f.turn);
                }}
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: borderRadius.chip,
                  border: 'none',
                  background: active ? colors.primary : 'transparent',
                  color: active ? colors.onPrimary : colors.textTertiary,
                  fontSize: typography.caption.fontSize,
                  fontWeight: 600,
                  fontVariantNumeric: 'tabular-nums',
                  cursor: 'pointer',
                }}
              >
                {f.turn}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
