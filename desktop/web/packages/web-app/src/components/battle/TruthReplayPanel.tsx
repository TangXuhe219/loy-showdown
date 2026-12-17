/**
 * 真值回放面板（ADR-333 P3）——用**服务端回放事实**渲染逐回合局面。
 *
 * 与 `BattleReplayPanel`（ADR-143 影子+真值双显示）的分工：
 * - 本面板只消费 `replay_facts/v1`（协议观测的回合/在场/HP/阵亡），**不驱动引擎**、
 *   不显示伤害推导——跨设备对局（只有云端记录）也能回放；
 * - 影子面板仍留在本机记录详情（有引擎帧时），两者互不取代（ADR-333 D3）。
 *
 * 渲染纪律：未观测 = 显示「未知」，不补 0；回合跳号如实显示（丢帧是事实）。
 *
 * ✅ 符合 L1-003（UI 仅渲染 + 折叠走 core 纯函数）、L2-018（复用 ReplayBar / 令牌）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check } from 'lucide-react';
import { colors, spacing, borderRadius, typography, tint } from '@loyshowdown/shared-ui';
import type { ReplayFactsPayload } from '../../api/replayFacts';
import type { TruthReplayFrame, TruthSlotState } from '../../core/truthReplay';
import { foldTruthReplay, truthReplaySummary } from '../../core/truthReplay';
import { ReplayControls } from './ReplayControls';
import type { StagePet, StageSide } from '../../types/battleStage';
import BattleStage from './BattleStage';
import { useBattleMotion } from './motion/useBattleMotion';
import { toStageMotion } from './motion/stageMotion';
import { BattleFloatLayer } from './motion/BattleFloatLayer';
import { buildSideOfPet } from './motion/battleSideOfPet';
import type { EventLike } from './motion/battleMotionPlan';
import { EVENT_DISPLAY_SPEED_MILLIS, useBattleSettingsStore } from '../../stores/battleSettingsStore';

/**
 * 2026-11-24（用户：对局历史三端都没有回放动画）：真值回放此前**只有静态表**（ADR-333 P3
 * 明确「不驱动引擎」），统一对局记录后云端记录成为主入口 ⇒ 三端都看不到攻防动作。
 * 现按「协议真值 → 舞台 + 动效」补动画：帧间 HP 下降合成 damage、在场变化合成 switch，
 * 复用 BattleReplayPanel 同一条动效管线（L2-011），真值明细表保留在下方（诊断用）。
 * 未观测字段不伪造（无 HP 的槽位不进舞台；无对阵信息时不动）。
 */
function stageSideOf(
  title: string,
  slots: TruthSlotState[],
  onField: number | null,
  maxHps: number[] = [],
): StageSide {
  const pets: StagePet[] = [];
  let currentIndex = 0;
  slots.forEach((s, i) => {
    if (!s.name) return;
    if (s.hp == null && !s.dead) return; // 未观测：不进舞台（真值表仍如实显示「未知」）
    const hp = s.hp ?? 0;
    if (onField != null && i === onField) currentIndex = pets.length;
    pets.push({
      id: `${s.name}_${i}`,
      name: s.name,
      types: [],
      hp,
      // 真值事实只有当前 HP、没有 maxHp：用整局该槽位观测到的最高 HP 作血条基准（避免恒满 100%）
      maxHp: Math.max(hp, maxHps[i] ?? 0, 1),
      energy: 0,
      energyCap: null,
      fainted: s.dead || hp <= 0,
    });
  });
  return { playerName: title, pets, currentIndex };
}

/** 整局各槽位观测到的最高 HP（真值事实缺 maxHp 时的血条基准；不猜未来值）。 */
function observedMaxHps(frames: TruthReplayFrame[], key: 'my' | 'enemy'): number[] {
  const out = Array.from({ length: 6 }, () => 0);
  for (const f of frames) {
    (key === 'my' ? f.my : f.enemy).forEach((slot, i) => {
      if (slot.hp != null && slot.hp > (out[i] ?? 0)) out[i] = slot.hp;
    });
  }
  return out;
}

/** 帧间变化 → 动效事件（damage / switch）；信息不足的侧别跳过（不猜）。 */
function motionEventsBetween(prev: TruthReplayFrame | null, next: TruthReplayFrame): EventLike[] {
  if (!prev) return [];
  const events: EventLike[] = [];
  const sides = [
    { mine: prev.my, mineOnField: prev.myOnField, cur: next.my, curOnField: next.myOnField, foeOnField: next.enemyOnField, foe: next.enemy },
    { mine: prev.enemy, mineOnField: prev.enemyOnField, cur: next.enemy, curOnField: next.enemyOnField, foeOnField: next.myOnField, foe: next.my },
  ];
  for (const s of sides) {
    // 换人：在场槽位变化 → switch（旧宠不可靠，留空）
    if (s.mineOnField != null && s.curOnField != null && s.mineOnField !== s.curOnField) {
      const newName = s.cur[s.curOnField]?.name;
      if (newName) events.push({ kind: 'switch', payload: { new_pet_id: `${newName}_${s.curOnField}`, old_pet_id: '' } });
    }
    // 掉血：同槽位 HP 下降 → damage（攻方=对侧当前在场；未知则不带头）
    const attackerName = s.foeOnField != null ? s.foe[s.foeOnField]?.name ?? null : null;
    s.cur.forEach((slot, i) => {
      const before = s.mine[i]?.hp;
      const after = slot.hp;
      if (!slot.name || before == null || after == null || after >= before) return;
      events.push({
        kind: 'damage',
        payload: {
          attacker_id: attackerName ? `${attackerName}_${s.foeOnField}` : '',
          defender_id: `${slot.name}_${i}`,
          damage: before - after,
          skill_name: '',
          is_counter_success: false,
        },
      });
    });
  }
  return events;
}

export interface TruthReplayPanelProps {
  facts: ReplayFactsPayload;
  /** 我方 6 槽名字（来自对局记录名单；缺失位 null）。 */
  myNames: Array<string | null>;
  oppNames: Array<string | null>;
  /** 我方玩家昵称（ADR-333 D1 协议源；空 ⇒ 回落「我方队伍」）。 */
  myName?: string;
  /** 对手昵称（空 ⇒ 回落「敌方队伍」）。 */
  oppName?: string;
}

const SPEEDS = [0.5, 1, 2] as const;

function HpBar({ hp, dead }: { hp: number | null; dead: boolean }): React.ReactElement {
  const { t } = useTranslation();
  if (dead) {
    return (
      <span style={{ fontSize: 12, color: colors.error, fontWeight: 700 }}>
        {t('truth_replay_dead')}
      </span>
    );
  }
  if (hp === null) {
    return (
      <span data-testid="truth_replay_hp_unknown" style={{ fontSize: 12, color: colors.textTertiary }}>
        {t('truth_replay_unknown')}
      </span>
    );
  }
  return <span style={{ fontSize: 12, color: colors.textSecondary }}>HP {hp}</span>;
}

function SideColumn({
  title,
  slots,
  onField,
  newDeaths,
  align,
}: {
  title: string;
  slots: TruthReplayFrame['my'];
  onField: number | null;
  newDeaths: number[];
  align: 'left' | 'right';
}): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div
        style={{
          ...typography.body,
          fontWeight: 700,
          color: colors.text,
          marginBottom: spacing.xs,
          textAlign: align,
        }}
      >
        {title}
      </div>
      {slots.map((slot, index) => {
        const isActive = onField === index;
        const justDied = newDeaths.includes(index);
        return (
          <div
            key={index}
            data-testid={`truth_replay_slot_${align}_${index}`}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: spacing.sm,
              padding: '4px 8px',
              marginBottom: 2,
              flexDirection: align === 'right' ? 'row-reverse' : 'row',
              borderRadius: borderRadius.sm,
              background: isActive ? tint(colors.primary, 12) : 'transparent',
              border: justDied ? `1px solid ${colors.error}` : '1px solid transparent',
            }}
          >
            <span
              style={{
                width: 18,
                fontSize: 11,
                color: colors.textTertiary,
                textAlign: 'center',
              }}
            >
              {index + 1}
            </span>
            <span
              style={{
                flex: 1,
                minWidth: 0,
                fontSize: 13,
                color: slot.name ? colors.text : colors.textTertiary,
                textAlign: align,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {slot.name ?? t('truth_replay_slot_unknown')}
              {isActive ? ` · ${t('truth_replay_on_field')}` : ''}
            </span>
            <HpBar hp={slot.hp} dead={slot.dead} />
          </div>
        );
      })}
    </div>
  );
}

export default function TruthReplayPanel({
  facts,
  myNames,
  oppNames,
  myName,
  oppName,
}: TruthReplayPanelProps): React.ReactElement {
  const { t } = useTranslation();
  const frames = useMemo(
    () => foldTruthReplay(facts, myNames, oppNames),
    [facts, myNames, oppNames],
  );
  const summary = useMemo(() => truthReplaySummary(facts), [facts]);
  const [step, setStep] = useState(0);
  const [auto, setAuto] = useState(false);
  const [speed, setSpeed] = useState<number>(1);

  const frame = frames[Math.min(step, Math.max(frames.length - 1, 0))];
  // 事件展示节拍（与 BattleReplayPanel 同源：档位毫秒 / 播放倍速）
  const eventSpeed = useBattleSettingsStore((s) => s.eventDisplaySpeed);
  const stepMs = EVENT_DISPLAY_SPEED_MILLIS[eventSpeed] / speed;
  // ── 舞台 + 动效（2026-11-24）：真值帧 → 双侧舞台；帧间变化 → damage/switch ──
  const maxHps = useMemo(
    () => ({ my: observedMaxHps(frames, 'my'), enemy: observedMaxHps(frames, 'enemy') }),
    [frames],
  );
  const stageMy = useMemo(() => (frame ? stageSideOf(myName?.trim() || t('battle_team_self'), frame.my, frame.myOnField, maxHps.my) : null), [frame, myName, t, maxHps]);
  const stageOpp = useMemo(() => (frame ? stageSideOf(oppName?.trim() || t('battle_team_enemy'), frame.enemy, frame.enemyOnField, maxHps.enemy) : null), [frame, oppName, t, maxHps]);
  const motionEvents = useMemo(
    () => (frame ? motionEventsBetween(step > 0 ? frames[step - 1] : null, frame) : []),
    [frame, frames, step],
  );
  const sideOfPet = useMemo(
    () => (stageMy && stageOpp ? buildSideOfPet(stageMy.pets, stageOpp.pets) : undefined),
    [stageMy, stageOpp],
  );
  const motion = useBattleMotion(motionEvents, sideOfPet, true, {
    stepMs,
    timeScale: speed,
  });
  // 驻留：本回合计划演完（含倍速缩放）再加一个步进换气；无动效时退回固定节拍。
  const planHoldMs = Math.max(motion.durationMs, motion.rowCount * stepMs);
  const holdMs = planHoldMs > 0 ? planHoldMs + stepMs : 1000 / speed;

  useEffect(() => {
    setStep(0);
  }, [facts]);

  // 自动播放：本回合演完才推进（旧实现固定 1000/speed 会截断动作）
  useEffect(() => {
    if (!auto || frames.length === 0) return undefined;
    if (step >= frames.length - 1) {
      setAuto(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setStep((prev) => Math.min(frames.length - 1, prev + 1)), holdMs);
    return () => window.clearTimeout(timer);
  }, [auto, speed, frames.length, step, holdMs]);

  if (!frame || !stageMy || !stageOpp) {
    return (
      <div data-testid="truth_replay_empty" style={{ ...typography.body, color: colors.textTertiary }}>
        {t('truth_replay_empty')}
      </div>
    );
  }

  return (
    <div data-testid="truth_replay_panel">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.sm,
          flexWrap: 'wrap',
        }}
      >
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
          {t('truth_replay_meta', {
            first: summary.firstTurn,
            last: summary.lastTurn,
            frames: summary.frames,
          })}
        </span>
        {summary.dropped > 0 && (
          <span style={{ ...typography.caption, color: colors.textTertiary }}>
            {t('truth_replay_dropped', { count: summary.dropped })}
          </span>
        )}
      </div>
      <div
        style={{
          marginTop: spacing.md,
          marginBottom: spacing.md,
          background: colors.backgroundSecondary,
          borderRadius: borderRadius.xl,
          padding: spacing.md,
        }}
      >
        <BattleStage
          my={stageMy}
          opp={stageOpp}
          turn={frame.turn}
          weather={null}
          isLandscape={false}
          motion={toStageMotion(motion)}
          floats={<BattleFloatLayer active={motion.activeFloats} durationMs={motion.floatDurationMs} />}
        />
      </div>
      <div style={{ display: 'flex', gap: spacing.lg, marginBottom: spacing.md }}>
        <SideColumn
          title={myName?.trim() || t('battle_team_self')}
          slots={frame.my}
          onField={frame.myOnField}
          newDeaths={frame.newDeaths.my}
          align="left"
        />
        <SideColumn
          title={oppName?.trim() || t('battle_team_enemy')}
          slots={frame.enemy}
          onField={frame.enemyOnField}
          newDeaths={frame.newDeaths.enemy}
          align="right"
        />
      </div>
      <ReplayControls
        currentStep={step}
        totalSteps={Math.max(0, frames.length - 1)}
        canBackward={step > 0}
        canForward={step < frames.length - 1}
        isAutoReplaying={auto}
        speed={speed}
        speeds={SPEEDS}
        onStepBackward={() => setStep((prev) => Math.max(0, prev - 1))}
        onStepForward={() => setStep((prev) => Math.min(frames.length - 1, prev + 1))}
        onToggleAuto={() => setAuto((prev) => !prev)}
        onJumpToStep={(next) => setStep(Math.max(0, Math.min(frames.length - 1, next)))}
        onSetSpeed={(next) => setSpeed(next)}
      />
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.xs,
          ...typography.caption,
          color: colors.textTertiary,
          marginTop: spacing.sm,
        }}
      >
        <Check size={14} aria-hidden="true" style={{ color: colors.success, flexShrink: 0 }} />
        {t('replay_calibrated_note')}
      </div>
    </div>
  );
}
