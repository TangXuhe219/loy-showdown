/**
 * 配队分析报告面板（ADR-368 批 1）。
 *
 * 交互：打开即本地分析（WASM，离线零计费）→ 报告 + 字段级建议 → 单项/批量应用 → 自动重跑。
 * 仅屏幕面板；竖屏/窄屏单列（flexWrap 自然降级），不导出长图（按用户 2026-11-20 拍板）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import type { Team } from '../../../data/teamStore';
import type { PetFamily } from '../../../data/petCatalog';
import type { SkillEntry } from '../../../data/skillCatalog';
import type { TrainingReferenceData } from '../../../data/trainingReference';
import type { ThreatV2, CandidateV2 } from '../../../wasm/teamAdvisor';
import { initTeamAdvisor, isLineupAnalysisReady, lineupAnalyze } from '../../../wasm/teamAdvisor';
import type { LineupAnalysis, LineupAnalysisInput, Optimization } from '../../../wasm/lineupAnalysis';
import { buildLineupAnalysisInput } from '../../../core/lineupAnalysisInput';
import { applyLineupOptimization, resolveOptimizationSelection } from '../../../core/lineupAnalysisPatch';
import { OptimizationList } from './OptimizationList';
import { AiNarrativeSection } from './AiNarrativeSection';
import {
  DataQualitySection,
  MatchupSectionView,
  PackageSection,
  PlaybookSection,
  TacticalSection,
  PetGrid,
  PlanSectionView,
  RuleModifierSection,
  SectionCard,
  SpeedSectionView,
  SummarySection,
  ThreatSectionView,
} from './ReportSections';
import { TeamShapeSection } from './TeamShapeSection';

export interface LineupAnalysisModalProps {
  open: boolean;
  team: Team;
  /** 赛前对位：可选的敌方队伍（来自本地已保存/已导入队伍）。 */
  opponentTeams?: Team[];
  /** 共鸣魔法名（如「愿力强化」）：愿力经济学按引擎口径消费（ADR-368 P5）。 */
  resonanceMagicName?: string | null;
  opponentTeamId?: string;
  onOpponentTeamChange?: (id: string) => void;
  families: PetFamily[];
  skills: SkillEntry[];
  trainingRef: TrainingReferenceData | null;
  threats: ThreatV2[];
  candidates: CandidateV2[];
  onClose: () => void;
  onApplyTeam: (team: Team) => void;
}

type Status = 'idle' | 'loading' | 'ready' | 'error';

export function LineupAnalysisModal({
  open,
  team,
  opponentTeams = [],
  resonanceMagicName = null,
  opponentTeamId = '',
  onOpponentTeamChange,
  families,
  skills,
  trainingRef,
  threats,
  candidates,
  onClose,
  onApplyTeam,
}: LineupAnalysisModalProps) {
  const skillMap = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);
  const opponentTeam = useMemo(
    () => opponentTeams.find((t) => t.id === opponentTeamId) ?? null,
    [opponentTeams, opponentTeamId],
  );
  const [workingTeam, setWorkingTeam] = useState<Team>(team);
  const [analysis, setAnalysis] = useState<LineupAnalysis | null>(null);
  const [input, setInput] = useState<LineupAnalysisInput | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [snapshot, setSnapshot] = useState<Team | null>(null);
  const [busy, setBusy] = useState(false);
  const lastOpponentRef = useRef<string>('');

  const run = useCallback(
    async (target: Team) => {
      setStatus('loading');
      setError(null);
      try {
        const ready = await initTeamAdvisor();
        if (!ready || !isLineupAnalysisReady()) {
          setStatus('error');
          setError('分析引擎未就绪（当前 WASM 产物不含 lineup_analyze，请重新构建 Web/WASM）');
          return;
        }
        const built = buildLineupAnalysisInput({
          team: target,
          opponentTeam,
          families,
          skillMap,
          trainingRef,
          threats,
          candidates,
          resonanceMagicName,
        });
        const raw = lineupAnalyze(built);
        if (!raw) {
          setStatus('error');
          setError('分析调用失败（引擎抛错或未就绪）');
          return;
        }
        const result = raw as LineupAnalysis;
        setInput(built);
        setAnalysis(result);
        if (result.degraded) {
          setStatus('error');
          setError(result.basis || '分析降级：输入不足');
          return;
        }
        setSelected(new Set(result.optimizations.filter((o) => o.category !== 'pet_swap').map((o) => o.id)));
        setStatus('ready');
      } catch (e) {
        setStatus('error');
        setError(e instanceof Error ? e.message : '分析失败');
      }
    },
    [families, skillMap, trainingRef, threats, candidates, opponentTeam],
  );

  useEffect(() => {
    if (!open) return;
    setWorkingTeam(team);
    setSnapshot(null);
    setError(null);
    lastOpponentRef.current = opponentTeam?.id ?? '';
    void run(team);
    // 仅在打开时分析一次；后续应用/重跑由动作显式触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 切换敌方队伍后重跑（保留当前 workingTeam）；打开时由上面的 effect 负责，不重复跑。
  useEffect(() => {
    if (!open) return;
    const key = opponentTeam?.id ?? '';
    if (key === lastOpponentRef.current) return;
    lastOpponentRef.current = key;
    void run(workingTeam);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, opponentTeam?.id]);

  const applyOne = async (opt: Optimization) => {
    if (!input || busy) return;
    setBusy(true);
    setError(null);
    const prev = workingTeam;
    const res = applyLineupOptimization({ team: workingTeam, inputTeam: input.team, families, skillMap, opt });
    if (res.error) {
      setError(res.error);
      setBusy(false);
      return;
    }
    setSnapshot((s) => s ?? prev);
    setWorkingTeam(res.team);
    onApplyTeam(res.team);
    await run(res.team);
    setBusy(false);
  };

  const applySelected = async () => {
    if (!analysis || !input || busy) return;
    const chosen = resolveOptimizationSelection(analysis.optimizations, selected);
    if (chosen.length === 0) return;
    setBusy(true);
    setError(null);
    const prev = workingTeam;
    let current = workingTeam;
    // 换宠单独应用（会改变后续建议的依据）；配置类可同批应用。
    const petSwap = chosen.find((o) => o.category === 'pet_swap');
    const list = petSwap ? [petSwap] : chosen;
    for (const opt of list) {
      const res = applyLineupOptimization({
        team: current,
        inputTeam: input.team,
        families,
        skillMap,
        opt,
        skipFingerprint: true,
      });
      if (res.error) {
        setError(res.error);
        break;
      }
      current = res.team;
    }
    if (current !== prev) {
      setSnapshot((s) => s ?? prev);
      setWorkingTeam(current);
      onApplyTeam(current);
      await run(current);
    }
    setBusy(false);
  };

  const undo = async () => {
    if (!snapshot || busy) return;
    const prev = snapshot;
    setSnapshot(null);
    setWorkingTeam(prev);
    onApplyTeam(prev);
    await run(prev);
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = (checked: boolean) => {
    setSelected(checked ? new Set(analysis?.optimizations.map((o) => o.id) ?? []) : new Set());
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="配队分析"
      onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 260, /* 高于 AI 军师悬浮球（220）/ 气泡（219）、低于术语弹层（300）：报告打开时不被悬浮球遮挡（用户 2026-11-20 实机反馈） */
        background: 'rgba(0,0,0,0.45)', /* @theme-fixed: 浮层遮罩 */
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: spacing.md,
      }}
    >
      <div
        data-testid="lineup_analysis_modal"
        style={{
          width: '96vw',
          maxWidth: 1120,
          maxHeight: '92vh',
          background: colors.background,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 18px 50px rgba(0,0,0,0.28)', /* @theme-fixed: 浮层投影 */
        }}
      >
        <div style={{ padding: spacing.md, borderBottom: `1px solid ${colors.border}`, display: 'flex', alignItems: 'center', gap: spacing.sm }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 16, fontWeight: 800, color: colors.text }}>配队分析</div>
            <div style={{ fontSize: 11, color: colors.textSecondary }}>
              {analysis ? `引擎 ${analysis.engine_rev} · ${analysis.analysis_id.slice(0, 19)}…` : '整队打法定位 + 字段级建议'}
            </div>
          </div>
          {opponentTeams.length > 0 && onOpponentTeamChange && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: colors.textSecondary }}>
              对阵队伍
              <select
                data-testid="lineup_opponent_team"
                value={opponentTeamId}
                onChange={(e) => onOpponentTeamChange(e.target.value)}
                style={{
                  maxWidth: 180,
                  padding: '4px 6px',
                  borderRadius: borderRadius.md,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.text,
                  fontSize: 12,
                }}
              >
                <option value="">不分析敌方</option>
                {opponentTeams.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            </label>
          )}
          <button type="button" onClick={onClose} style={btn('ghost')} aria-label="关闭配队分析">关闭</button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: spacing.md }}>
          {status === 'loading' && (
            <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
              正在分析：读取阵容 → 计算速度/伤害阈值 → 生成建议…
            </div>
          )}
          {error && (
            <div style={{ marginBottom: spacing.md, padding: spacing.sm, background: colors.errorBg, border: `1px solid ${colors.errorBorder}`, borderRadius: borderRadius.md, color: colors.error, fontSize: 12 }}>
              {error}
              <button type="button" onClick={() => void run(workingTeam)} style={{ ...btn('ghost'), marginLeft: spacing.sm }}>重试</button>
            </div>
          )}
          {analysis && status !== 'loading' && !analysis.degraded && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.md, alignItems: 'flex-start' }}>
              <div style={{ flex: '1 1 540px', minWidth: 0 }}>
                <SummarySection analysis={analysis} />
                <TeamShapeSection analysis={analysis} />
                <AiNarrativeSection
                  analysis={analysis}
                  team={input?.team}
                  analysisInput={input}
                  onApplyOptimization={(opt) => void applyOne(opt)}
                  busy={busy}
                />
                <PackageSection analysis={analysis} />
                <TacticalSection analysis={analysis} />
                <PlaybookSection analysis={analysis} />
                <PetGrid analysis={analysis} team={workingTeam} skillMap={skillMap} />
                <SpeedSectionView analysis={analysis} />
                <ThreatSectionView analysis={analysis} />
                <MatchupSectionView analysis={analysis} />
                <PlanSectionView analysis={analysis} />
                <RuleModifierSection analysis={analysis} />
                <DataQualitySection analysis={analysis} />
              </div>
              <div style={{ flex: '1 1 360px', minWidth: 0 }}>
                <SectionCard title="修改建议" testId="lineup_optimization_section">
                  <OptimizationList
                    optimizations={analysis.optimizations}
                    selected={selected}
                    onToggle={toggle}
                    onSelectAll={selectAll}
                    onApplyOne={(opt) => void applyOne(opt)}
                    busy={busy}
                  />
                </SectionCard>
              </div>
            </div>
          )}
          {analysis && status === 'ready' && analysis.degraded && (
            <div style={{ fontSize: 12, color: colors.textSecondary }}>{analysis.basis}</div>
          )}
        </div>

        <div style={{ padding: spacing.sm, borderTop: `1px solid ${colors.border}`, display: 'flex', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' }}>
          <span style={{ flex: 1, fontSize: 11, color: colors.textTertiary }}>
            建议来自引擎确定性口径；应用后自动重新分析。换宠会改变后续依据，单独应用。
          </span>
          <button type="button" onClick={() => void run(workingTeam)} style={btn('ghost')} disabled={busy || status === 'loading'}>重新分析</button>
          <button type="button" onClick={() => void undo()} style={btn('ghost')} disabled={!snapshot || busy}>撤销本次应用</button>
          <button type="button" onClick={() => void applySelected()} style={btn('primary')} disabled={busy || selected.size === 0}>
            应用选中（{selected.size}）
          </button>
        </div>
      </div>
    </div>
  );
}

function btn(kind: 'primary' | 'ghost'): CSSProperties {
  return {
    padding: '6px 12px',
    borderRadius: borderRadius.md,
    border: `1px solid ${kind === 'primary' ? colors.primary : colors.borderStrong}`,
    background: kind === 'primary' ? colors.primary : 'transparent',
    color: kind === 'primary' ? colors.onPrimary : colors.text,
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  };
}
