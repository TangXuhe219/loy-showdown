/**
 * PVE 野怪性格推算工作台（2026-10-26 重做 · 独立档位）。
 *
 * 用户口径（按顺序）：
 * 1. 选目标性格 + 野怪精灵/等级 → 依据已有精灵配置推荐该用哪只精灵验证；
 * 2. 选我方精灵（可代入精灵配置）、性格/个体/培养/技能 → 自动算实际面板（折叠）；
 * 3. 野怪精灵与等级和目标放在一起（PveTargetSection）；
 * 4. 逐回合录入观测（我方/野怪出手技能+伤害、状态变化标记、剩余血量%）→ 推算
 *    （2026-11-05 重做：野怪用防御可记录，血量按血条整数百分比录入）。
 *
 * 计算真源：Rust Core `infer_wild_nature`（推定）+ `plan_nature_verification`（推荐）；
 * 本组件只做状态编排与呈现（L1-003）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HarmonyCard, colors, spacing, typography } from '@loyshowdown/shared-ui';
import type { PetFamily } from '../../../data/petCatalog';
import type { SkillEntry } from '../../../data/skillCatalog';
import type { TypeChart } from '../../../data/typeChartCatalog';
import { loadBuilds, type PetBuild } from '../../../data/petBuildStore';
import {
  inferShellNature,
  inferWildNature,
  initWasm,
  isWasmReady,
  planNatureVerification,
  type NatureModifier,
  type PveInferenceOutput,
  type PveObservation,
  type ShellInferenceOutput,
  type StatType,
} from '../../../wasm/damageCore';
import { PveTargetSection } from './PveTargetSection';
import { PveRecommendationList } from './PveRecommendationList';
import { PveMyConfigSection } from './PveMyConfigSection';
import { PveBuffSection } from './PveBuffSection';
import { PveObservationSection } from './PveObservationSection';
import { PveResultSection } from './PveResultSection';
import {
  EMPTY_ACTUAL_NATURE,
  PveActualNatureLabel,
  type ActualNatureLabelValue,
} from './PveActualNatureLabel';
import { recordPveSample, type PveSampleLabel } from './pveSample';
import {
  attackPoolOfForm,
  allSkillsOfForm,
  buildObservations,
  candidateFromBuild,
  candidateFromConfig,
  configFromBuild,
  configStats,
  configTitle,
  DEFAULT_SIDE_BUFFS,
  statSnake,
  emptyPveConfig,
  emptyRoundRow,
  formOfFamily,
  isAttackSkill,
  typesOfForm,
  type PveFirstMover,
  type PveMyConfig,
  type PveRoundRow,
  type PveSideBuffs,
} from './pveModel';

export interface PveNatureWorkbenchProps {
  families: PetFamily[];
  skills: SkillEntry[];
  chart: TypeChart | null;
}

export function PveNatureWorkbench({ families, skills, chart }: PveNatureWorkbenchProps) {
  const { t } = useTranslation();
  const [targetIncreased, setTargetIncreased] = useState<StatType | null>(null);
  /** 减项可选（用户 2026-10-26：想抓的精灵通常只需要性格正面对了即可） */
  const [targetDecreased, setTargetDecreased] = useState<StatType | null>(null);
  const [wildFamilyId, setWildFamilyId] = useState<number | null>(null);
  const [wildLevel, setWildLevel] = useState(30);
  /** 模式 A（已知目标）/ B（实战先记录、击杀后指定野怪）；2026-11-06 用户口径 */
  const [mode, setMode] = useState<'A' | 'B'>('B');
  /** 野怪类型：`普通` = 普通野怪走 inferWildNature；其余 4 值走壳子 `inferShellNature`。
   *  取代旧的 wildHpMultiplier（奇遇倍率由壳子形态内置，不再手填，2026-11-07）。 */
  const [shellKind, setShellKind] = useState<string>('普通');
  const [myConfig, setMyConfig] = useState<PveMyConfig>(emptyPveConfig);
  const [builds] = useState<PetBuild[]>(() => loadBuilds());
  /** 回合观测（2026-11-05 重做：逐回合录入，默认一回合） */
  const [rounds, setRounds] = useState<PveRoundRow[]>([emptyRoundRow()]);
  const [firstMover, setFirstMover] = useState<PveFirstMover>('unknown');
  /** 双方增益/减益（骰子效果目录；勾选变化整体重算，2026-11-06 用户口径） */
  const [ourBuffs, setOurBuffs] = useState<PveSideBuffs>(DEFAULT_SIDE_BUFFS);
  const [enemyBuffs, setEnemyBuffs] = useState<PveSideBuffs>(DEFAULT_SIDE_BUFFS);
  /** WASM 就绪态（页面 boot 已调 initWasm；这里兜底等待，避免持久 PVE 档首屏永远读到未就绪） */
  const [wasmReady, setWasmReady] = useState(isWasmReady());
  useEffect(() => {
    if (wasmReady) return;
    let alive = true;
    void initWasm().then((ok) => {
      if (alive) setWasmReady(ok);
    });
    return () => {
      alive = false;
    };
  }, [wasmReady]);

  const skillMap = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);
  const wild = wildFamilyId != null ? families.find((f) => f.id === wildFamilyId) ?? null : null;
  const wildForm = formOfFamily(wild, 0);
  const wildTypes = typesOfForm(wildForm);
  const myFamily = myConfig.familyId != null ? families.find((f) => f.id === myConfig.familyId) ?? null : null;
  const myForm = formOfFamily(myFamily, myConfig.formIndex);
  const myTypes = typesOfForm(myForm);
  const myStats = useMemo(() => configStats(myConfig, myFamily), [myConfig, myFamily]);
  const target: NatureModifier = { increased: targetIncreased, decreased: targetDecreased };
  /** 回合观测下拉：我方 = 配置技能全集（含状态技）；野怪 = 形态技能全集（含防御/状态技），
   *  图鉴缺技能挂接时回退全量攻击技能，避免观测入口不可用 */
  /** 我方技能下拉：优先配置技能；未配置（模式 B 先记录时没选精灵）回退全量攻击技能，
   *  避免「不先定精灵就没法选技能」（2026-11-06 用户口径）*/
  /** 我方技能下拉 = 当前形态可学攻击技能池（不再只限已配置的 4 个）；
   *  未选精灵时回退全量攻击技能（2026-11-06 用户口径：技能池范围更小更好选，且要能搜索）*/
  const myFormPool = attackPoolOfForm(myForm, skillMap).map((e) => e.skill);
  const mySkills = myFormPool.length > 0 ? myFormPool : skills.filter(isAttackSkill);
  const wildSkillsAll = allSkillsOfForm(wildForm, skillMap);
  const wildSkills = wildSkillsAll.length > 0 ? wildSkillsAll : skills.filter(isAttackSkill);

  /** 推荐候选：已保存配置（显式动作才代入）+ 当前手动配置 */
  const plannerOutput = useMemo(() => {
    if (!wildForm || !wasmReady) return null;
    const currentId = myConfig.sourceId ?? 'current';
    const candidates = builds
      .filter((b) => b.id !== myConfig.sourceId)
      .map((b) => candidateFromBuild(b, families, skillMap, chart, wildTypes))
      .filter((c): c is NonNullable<typeof c> => c != null);
    if (myFamily) {
      const current = candidateFromConfig(
        myConfig,
        myFamily,
        skillMap,
        chart,
        wildTypes,
        currentId,
        t('pve_current_config_name', { name: configTitle(myConfig, myFamily) }),
      );
      if (current) candidates.unshift(current);
    }
    return planNatureVerification({
      wild_base: wildForm.baseStats,
      wild_level: wildLevel,
      target_nature: target,
      candidates,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wildForm, wildTypes.join(','), wildLevel, targetIncreased, targetDecreased, builds, myConfig, myFamily, skillMap, chart, wasmReady, t]);

  /** 回合观测 → 引擎观测 + 同序语义标签（构建逻辑在 pveModel，本组件只编排状态） */
  const { observations, observationLabels } = useMemo(() => {
    if (!myStats || !wildForm) return { observations: [] as PveObservation[], observationLabels: [] };
    const bundle = buildObservations({
      config: myConfig,
      stats: myStats,
      rounds,
      firstMover,
      myTypes,
      wildTypes,
      skillMap,
      chart,
      ourBuffs,
      enemyBuffs,
      ourTraitOnSe: (myForm as { trait?: { name?: string } } | null)?.trait?.name === '最好的伙伴',
    });
    return { observations: bundle.observations, observationLabels: bundle.labels };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rounds, firstMover, myStats, myConfig, myTypes.join(','), wildTypes.join(','), skillMap, chart, wildForm, ourBuffs, enemyBuffs]);

  /**
   * 推算入参快照（**只是拼装，不调引擎**）。
   *
   * 它存在的唯一目的是做「输入是否变更」的指纹：用户点过「推算」后再改任何输入，
   * 指纹变化 ⇒ 结果区显示「已过期」，且**不自动重算**。
   */
  const inferenceSignature = useMemo(() => {
    if (!wildForm) return null;
    return JSON.stringify({
      w: wildForm.baseStats,
      l: wildLevel,
      k: shellKind,
      o: observations,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wildForm, wildLevel, shellKind, observations]);

  /**
   * 已提交的推算结果（ADR-311 硬规则 1）。
   *
   * **未点「推算」前恒为 null ⇒ 结果区一片空态**。这里刻意不做任何实时计算：
   * 若结果随输入实时出现，用户就不会点「推算」，采样点随之失效。
   */
  const [committed, setCommitted] = useState<{
    signature: string;
    result: PveInferenceOutput | ShellInferenceOutput | null;
    isShell: boolean;
  } | null>(null);
  const [running, setRunning] = useState(false);

  /** 「推算」= 唯一的结论产出点，也是唯一的采样触发点。 */
  const runInference = () => {
    if (!wildForm || !wasmReady || inferenceSignature == null || running) return;
    const isShell = shellKind !== '普通';
    setRunning(true);
    try {
      const result = isShell
        ? inferShellNature({
            wild_base: wildForm.baseStats,
            wild_level: wildLevel,
            shell_kind: shellKind,
            observations,
          })
        : inferWildNature({
            wild_base: wildForm.baseStats,
            wild_level: wildLevel,
            wild_hp_multiplier: 1,
            observations,
          });
      setCommitted({ signature: inferenceSignature, result, isShell });
      // 采样（本地必存 + 隐私同意后上传）；失败不影响推算结果。
      // 标签**不进推断**，只在采样时随行走（ADR-311 真值标签铁律 1）。
      const sampleArgs = {
        isShell,
        shellKind,
        wildBase: wildForm.baseStats,
        wildLevel,
        observations,
        observationLabels,
        myConfig,
        rounds,
        firstMover,
        ourBuffs,
        enemyBuffs,
        result,
      };
      lastSampleArgsRef.current = sampleArgs;
      recordPveSample({ ...sampleArgs, label: currentLabel() });
    } finally {
      setRunning(false);
    }
  };

  /**
   * 实机确认的真性格（可选；ADR-311 真值标签）。
   *
   * 初始必为空——**不从推算结果预填**（默认选中模型给的性格会让用户直接接受，
   * 收到一堆「永远正确」的假标签）。
   */
  const [actualNature, setActualNature] = useState<ActualNatureLabelValue>(EMPTY_ACTUAL_NATURE);
  /** 上次「推算」的采样参数快照：用户事后补真性格时用它重记一条带标签样本。 */
  const lastSampleArgsRef = useRef<Omit<Parameters<typeof recordPveSample>[0], 'label'> | null>(null);

  /** 当前标签 → 采样载荷字段；未填提升维则为 null（盲样本）。 */
  const currentLabel = (): PveSampleLabel | null => {
    if (actualNature.increased == null) return null;
    return {
      increased: statSnake(actualNature.increased),
      decreased: actualNature.decreased ? statSnake(actualNature.decreased) : null,
      source: actualNature.source,
      filled_after_inference: actualNature.filledAfterInference,
    };
  };

  /** 标签变更：若已有推算结果则标记「看过结果才填」（钉死，不随后续变动回退），并补记样本。 */
  const onActualNatureChange = (next: ActualNatureLabelValue) => {
    const anchored = next.increased != null && committed != null;
    const value: ActualNatureLabelValue = {
      ...next,
      filledAfterInference: next.filledAfterInference || anchored,
    };
    setActualNature(value);
    if (value.increased != null && lastSampleArgsRef.current) {
      recordPveSample({
        ...lastSampleArgsRef.current,
        label: {
          increased: statSnake(value.increased),
          decreased: value.decreased ? statSnake(value.decreased) : null,
          source: value.source,
          filled_after_inference: value.filledAfterInference,
        },
      });
    }
  };

  const resultIsStale = committed != null && committed.signature !== inferenceSignature;
  /** 结果区只在「已提交且未过期」时拿到结果；否则拿到 null（空态/过期态由结果区呈现）。 */
  const visibleResult = committed != null && !resultIsStale ? committed.result : null;

  const useRecommendation = (candidateId: string) => {
    const build = builds.find((b) => b.id === candidateId);
    if (!build) return;
    const next = configFromBuild(build, families);
    if (next) setMyConfig(next);
  };

  const wildRanges = plannerOutput?.wild_ranges ?? null;

  return (
    <div data-testid="pve_workbench">
      <div style={{ ...typography.h2, color: colors.text, marginBottom: spacing.sm }}>
        {t('pve_panel_title')}
      </div>

      {/* 模式切换（2026-11-06）：A = 已知目标先定性格/野怪；B = 实战先记回合、击杀后指定野怪 */}
      <div style={{ display: 'flex', gap: 8, marginBottom: spacing.md, flexWrap: 'wrap' }} data-testid="pve_mode_switch">
        {(['A', 'B'] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setMode(m)}
            data-testid={`pve_mode_${m}`}
            style={{
              flex: '1 1 260px',
              padding: '8px 12px',
              borderRadius: 8,
              border: `1px solid ${mode === m ? colors.primary : colors.border}`,
              background: mode === m ? `${colors.primary}14` : colors.surface,
              color: mode === m ? colors.primary : colors.textSecondary,
              fontSize: 12,
              textAlign: 'left',
              cursor: 'pointer',
            }}
          >
            {mode === m ? '★ ' : ''}
            {t(m === 'A' ? 'pve_mode_a' : 'pve_mode_b')}
          </button>
        ))}
      </div>

      {mode === 'A' && (
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <PveTargetSection
          targetIncreased={targetIncreased}
          targetDecreased={targetDecreased}
          onTargetNatureChange={(increased, decreased) => {
            setTargetIncreased(increased);
            setTargetDecreased(decreased);
          }}
          wildFamilyId={wildFamilyId}
          onWildFamilyChange={setWildFamilyId}
          wildLevel={wildLevel}
          onWildLevelChange={setWildLevel}
          shellKind={shellKind}
          onShellKindChange={setShellKind}
          families={families}
          wildRanges={wildRanges}
        />
      </HarmonyCard>
      )}


      {mode === 'A' && (
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <PveRecommendationList
          output={plannerOutput}
          currentCandidateId={myConfig.sourceId ?? (myFamily ? 'current' : null)}
          onUse={(rec) => useRecommendation(rec.candidate_id)}
          hasTarget={targetIncreased != null}
          hasWild={wildForm != null}
          wasmReady={wasmReady}
        />
      </HarmonyCard>
      )}

      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <PveMyConfigSection
          config={myConfig}
          onPatch={(patch) => setMyConfig((c) => ({ ...c, ...patch }))}
          onReplace={setMyConfig}
          families={families}
          skills={skills}
          builds={builds}
          stats={myStats}
        />
      </HarmonyCard>

      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <PveBuffSection
          ourBuffs={ourBuffs}
          enemyBuffs={enemyBuffs}
          onOurChange={setOurBuffs}
          onEnemyChange={setEnemyBuffs}
        />
      </HarmonyCard>

      {!wildForm && rounds.some((r) => r.ourSkillId != null || r.ourDamage > 0 || r.remainingPercent > 0) && (
        <div
          data-testid="pve_mode_b_notice"
          style={{
            marginBottom: spacing.md,
            padding: '8px 10px',
            borderRadius: 8,
            border: `1px solid ${colors.border}`,
            background: colors.surfaceSecondary,
            fontSize: 12,
            color: colors.text,
          }}
        >
          {t('pve_mode_b_notice', { n: rounds.length })}
        </div>
      )}

      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <PveObservationSection
          rounds={rounds}
          onRoundsChange={setRounds}
          firstMover={firstMover}
          onFirstMoverChange={setFirstMover}
          mySkills={mySkills}
          wildSkills={wildSkills}
          /* 模式 B（2026-11-06）：击杀前不知道野怪是谁也能先录回合——野怪留空时只保存观测、
             不推理（infer 在 !wildForm 时返回 null）；击杀后补填野怪身份即整体重算。 */
          disabled={!myStats}
        />
      </HarmonyCard>

      {mode === 'B' && (
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 8 }}>{t('pve_mode_b_wild_hint')}</div>
          <PveTargetSection
            targetIncreased={targetIncreased}
            targetDecreased={targetDecreased}
            onTargetNatureChange={(i2, d2) => { setTargetIncreased(i2); setTargetDecreased(d2); }}
            wildFamilyId={wildFamilyId}
            onWildFamilyChange={setWildFamilyId}
            wildLevel={wildLevel}
            onWildLevelChange={setWildLevel}
            shellKind={shellKind}
            onShellKindChange={setShellKind}
            families={families}
            wildRanges={wildRanges}
          />
        </HarmonyCard>
      )}

      <HarmonyCard>
        {/* 「推算」= 唯一结论产出点（ADR-311 硬规则 1）。未点之前结果区一片空态。 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={runInference}
            disabled={!wildForm || !wasmReady || running}
            data-testid="pve_run_inference"
            style={{
              padding: '8px 18px',
              borderRadius: 8,
              border: `1px solid ${!wildForm || !wasmReady ? colors.border : colors.primary}`,
              background: !wildForm || !wasmReady ? colors.surfaceSecondary : colors.primary,
              color: !wildForm || !wasmReady ? colors.textSecondary : colors.surface,
              fontSize: 13,
              fontWeight: 600,
              cursor: !wildForm || !wasmReady ? 'not-allowed' : 'pointer',
            }}
          >
            {running ? t('pve_run_inference_running') : t('pve_run_inference')}
          </button>
          {!wildForm && <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('pve_run_need_wild')}</span>}
          {wildForm && !wasmReady && (
            <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('pve_run_need_wasm')}</span>
          )}
          {resultIsStale && (
            <span data-testid="pve_result_stale" style={{ fontSize: 12, color: colors.primary }}>
              {t('pve_result_stale')}
            </span>
          )}
        </div>
        <PveResultSection
          result={visibleResult}
          neverRun={committed == null}
          targetIncreased={targetIncreased}
          targetDecreased={targetDecreased}
          observationCount={observations.length}
          observationLabels={observationLabels}
          wasmReady={wasmReady}
        />
        {/* 真值标签：算过之后才出现（没结果时用户也没必要填） */}
        {committed != null && (
          <PveActualNatureLabel value={actualNature} onChange={onActualNatureChange} />
        )}
      </HarmonyCard>
    </div>
  );
}
