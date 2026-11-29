/**
 * 对局回放面板（ADR-143 P1/P2）
 *
 * - 复用对战 UI `BattleStage`（只读，无操作面板）+ `ReplayBar`（逐回合拖动/播放）；
 * - 默认「真值优先」：协议观测到的 HP/能量/出战覆盖影子；可切「只看影子」；
 * - 逐宠差异条列出「真 vs 影」；无影子帧的回合如实空态（不伪造场面）；
 * - AI 赛后复盘拆到 `BattleReplayAi`（单回合即时 / 整局可保存）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L2-018（令牌/复用）、L1-019（真值/影分标）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import type { BattleRecord } from '../../data/battleRecordStore';
import type { ReplayAnalysis, ReplayFrame, ReplayRecord, ReplayTruthSide } from '../../data/replayStore';
import type { StagePet, StageSide } from '../../types/battleStage';
import { useBattleLayoutMode } from '../../hooks/useBattleLayoutMode';
import BattleStage from './BattleStage';
import BattleReplayAi from './BattleReplayAi';
import TurnEventBanner from './TurnEventBanner';
import { EVENT_DISPLAY_SPEED_MILLIS, useBattleSettingsStore } from '../../stores/battleSettingsStore';
import { ReplayBar } from '../selfCombat/ReplayBar';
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

/** 真/影差异（只列有协议观测且不一致的项）。 */
function diffRows(side: StageSide, truth: ReplayTruthSide): string[] {
  const rows: string[] = [];
  for (const p of side.pets) {
    const hpKey = Object.keys(truth.hpByName).find((k) => norm(k) === norm(p.name));
    const hp = hpKey ? truth.hpByName[hpKey] : null;
    if (hp && hp.hp !== p.hp) rows.push(`${p.name} HP 真${hp.hp}/${hp.hpMax} / 影${p.hp}/${p.maxHp}`);
    const eKey = Object.keys(truth.energyByName).find((k) => norm(k) === norm(p.name));
    const energy = eKey != null ? truth.energyByName[eKey] : null;
    if (energy != null && energy !== p.energy) rows.push(`${p.name} 能量 真${energy} / 影${p.energy}`);
  }
  return rows;
}

export interface BattleReplayPanelProps {
  battle: BattleRecord;
  replay: ReplayRecord;
  currentTurn: number | null;
  onSelectTurn: (turn: number) => void;
  onClose: () => void;
  /** 整局分析保存成功 → 上层刷新 replay.analysis（关闭再开仍可见）。 */
  onAnalysisSaved?: (analysis: ReplayAnalysis) => void;
}

export default function BattleReplayPanel({
  battle,
  replay,
  currentTurn,
  onSelectTurn,
  onClose,
  onAnalysisSaved,
}: BattleReplayPanelProps) {
  const { t } = useTranslation();
  const { isLandscape } = useBattleLayoutMode();
  const frames = useMemo(() => [...replay.frames].sort((a, b) => a.turn - b.turn), [replay.frames]);
  const index = Math.max(0, frames.findIndex((f) => f.turn === currentTurn));
  const frame: ReplayFrame | null = frames[index] ?? null;
  const [mode, setMode] = useState<'truth' | 'shadow'>('truth');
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
  const mergedMy = mode === 'truth' ? mergeTruthSide(shadowMy, truthMy) : shadowMy;
  const mergedOpp = mode === 'truth' ? mergeTruthSide(shadowOpp, truthOpp) : shadowOpp;
  // 无影子帧（引擎未播种/降级）时不能只给一句空态：协议真值已有双方 HP/能量/出战/名单，
  // 直接用真值构造舞台，进入回放即看到战斗界面（2026-10-19 用户口径）。
  const my = mergedMy.pets.length > 0 ? mergedMy : (truthStageSide(truthMy, '我方') ?? emptySide('我方'));
  const opp = mergedOpp.pets.length > 0 ? mergedOpp : (truthStageSide(truthOpp, '敌方') ?? emptySide('敌方'));
  const hasStage = my.pets.length > 0 || opp.pets.length > 0;
  const hasShadow = Boolean(frame.shadow?.available);
  const diffs = [...diffRows(shadowMy, truthMy), ...diffRows(shadowOpp, truthOpp)];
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
    <div data-testid="battle_replay_panel" style={{ marginBottom: spacing.md }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: spacing.sm, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 14, fontWeight: 700, color: colors.text }}>{t('replay_title')}</span>
        <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('replay_legend')}</span>
        <span style={{ flex: 1 }} />
        <SegBtn active={mode === 'truth'} onClick={() => setMode('truth')} label={t('replay_mode_truth')} />
        <SegBtn active={mode === 'shadow'} onClick={() => setMode('shadow')} label={t('replay_mode_shadow')} />
        <button
          onClick={onClose}
          style={{ border: 'none', background: 'transparent', color: colors.textSecondary, cursor: 'pointer', fontSize: 12 }}
        >
          {t('replay_close')}
        </button>
      </div>

      <ReplayBar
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

      {hasStage ? (
        <div data-testid="replay_stage" style={{ background: colors.surface, borderRadius: borderRadius.lg, padding: spacing.sm }}>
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
          {!hasShadow && (
            <div data-testid="replay_truth_only" style={{ fontSize: 11, color: colors.textSecondary, marginTop: 4 }}>
              {t('replay_truth_only')}
            </div>
          )}
          {hasShadow && frame.shadow.degraded && (
            <div style={{ fontSize: 11, color: colors.warning, marginTop: 4 }}>{t('replay_degraded')}</div>
          )}
        </div>
      ) : (
        <div data-testid="replay_no_shadow" style={{ padding: spacing.md, borderRadius: borderRadius.r10, background: colors.surfaceSecondary, color: colors.textSecondary, fontSize: 12 }}>
          {t('replay_no_shadow')}
        </div>
      )}

      {hasShadow && (
        <div style={{ marginTop: spacing.sm, fontSize: 11, color: colors.textSecondary, lineHeight: 1.7 }}>
          <span style={{ fontWeight: 600, color: colors.text }}>{t('replay_truth_diff')}</span>
          {diffs.length === 0 ? (
            <span style={{ marginLeft: 6 }}>{t('replay_truth_consistent')}</span>
          ) : (
            diffs.map((row, i) => (
              <div key={`d-${i}`} data-testid="replay_truth_diff_row" style={{ paddingLeft: 8 }}>· {row}</div>
            ))
          )}
        </div>
      )}

      <div style={{ marginTop: spacing.sm }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: colors.text, marginBottom: 3 }}>{t('replay_actions')}</div>
        {actions.length === 0 ? (
          <div style={{ fontSize: 11, color: colors.textTertiary }}>—</div>
        ) : (
          actions.map((a, i) => (
            <div key={`a-${i}`} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, padding: '1px 0' }}>
              <span style={{ width: 2, height: 13, marginTop: 4, flexShrink: 0, background: a.side === 'enemy' ? colors.error : a.side === 'my' ? colors.primary : colors.borderStrong }} />
              <span style={{ fontSize: 12, color: colors.text, lineHeight: 1.6 }}>{a.text}</span>
            </div>
          ))
        )}
      </div>

      {/* ADR-334：回放伤害明细。数据源 = 帧里的本回合事件（采集端按回合切片存储）；
          旧录制无 events 字段 ⇒ 本节整体不渲染（不显示空入口、不前端重算）。 */}
      {replayDamageRows.length > 0 && (
        <div data-testid="replay_damage_detail" style={{ marginTop: spacing.sm }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: colors.text, marginBottom: 3 }}>
            {t('replay_damage_detail_title')}
          </div>
          {replayDamageRows.map((row, i) => (
            <div key={`rd-${i}`} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, padding: '1px 0', flexWrap: 'wrap' }}>
              <span
                style={{
                  width: 2,
                  height: 13,
                  marginTop: 4,
                  flexShrink: 0,
                  background: row.side === 'enemy' ? colors.error : row.side === 'my' ? colors.primary : colors.borderStrong,
                }}
              />
              <span style={{ fontSize: 12, color: colors.text, lineHeight: 1.6 }}>{row.text}</span>
              {row.derivation && <DamageDerivationToggle derivation={row.derivation} />}
            </div>
          ))}
        </div>
      )}

      <BattleReplayAi
        battle={battle}
        frames={frames}
        currentTurn={frame.turn}
        savedWhole={replay.analysis?.wholeGame}
        onSaved={onAnalysisSaved}
      />
    </div>
  );
}

function SegBtn(props: { active: boolean; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      onClick={props.disabled ? undefined : props.onClick}
      disabled={props.disabled}
      style={{
        padding: '3px 10px',
        borderRadius: borderRadius.round,
        fontSize: 11,
        cursor: props.disabled ? 'not-allowed' : 'pointer',
        border: `1px solid ${props.active ? colors.primary : colors.border}`,
        background: props.active ? colors.primarySoft : 'transparent',
        color: props.disabled ? colors.textTertiary : props.active ? colors.primary : colors.textSecondary,
      }}
    >
      {props.label}
    </button>
  );
}
