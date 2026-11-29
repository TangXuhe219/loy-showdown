/**
 * 配队编辑页队伍检查的引擎调用（ADR-380）。
 *
 * 复用 `buildLineupAnalysisInput` + `lineup_analyze`（ADR-368 同一契约）：
 * 队伍变更后 debounce 400ms 重跑（本地 WASM，无网络），离开页面取消。
 * 引擎未就绪 / 抛错 → status=error，UI 显示中性态，不出假数字。
 *
 * ✅ 符合 L1-003（UI 不复制规则）、L1-018（数值唯一真相源 = 引擎）
 */
import { useEffect, useRef, useState } from 'react';
import { initTeamAdvisor, isLineupAnalysisReady, lineupAnalyze, type CandidateV2, type ThreatV2 } from '../../wasm/teamAdvisor';
import type { LineupAnalysis } from '../../wasm/lineupAnalysis';
import { buildLineupAnalysisInput } from '../../core/lineupAnalysisInput';
import type { Team } from '../../data/teamStore';
import type { PetFamily } from '../../data/petCatalog';
import type { SkillEntry } from '../../data/skillCatalog';
import type { TrainingReferenceData } from '../../data/trainingReference';

export type TeamLineupStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface TeamLineupAnalysisResult {
  analysis: LineupAnalysis | null;
  status: TeamLineupStatus;
  error: string | null;
}

/** 队伍变更 → 引擎分析的 debounce 间隔（毫秒） */
export const TEAM_LINEUP_DEBOUNCE_MS = 400;

/**
 * 分析输入指纹（**只按内容比较，不用对象引用**）。
 *
 * 2026-11-28 用户报「检查总是加载半天，有时候又秒加载」的根因：原 effect 依赖
 * `team / families / threats / candidates` 的**引用**，而配队页每次编辑（点技能、改个体、
 * 换形态…）都会新建 team 对象 ⇒ 每次输入都 `setStatus('loading')` + 400ms debounce +
 * 重跑 `lineup_analyze`；热态（wasm 已在内存）表现为 0.7s，冷态（damage-core 18MB
 * 首次加载）表现为「加载半天」。改为内容指纹后，只有**真正影响分析**的变化才重算。
 * candidates 只取数量（其内容由队伍占用决定，已由 slots 覆盖），避免对上千条全图鉴做 JSON。
 */
/** 指纹异常兜底序号（非加密用途：只用于让指纹必然变化以触发重算；避免 Math.random 的弱随机告警） */
let fingerprintFallbackSeq = 0;

function fingerprintOf(p: TeamLineupAnalysisParams): string {
  try {
    return JSON.stringify({
      magic: p.resonanceMagicName ?? null,
      training: p.trainingRef ? 1 : 0,
      threats: p.threats.map((t) => t.pet_name),
      candidates: p.candidates.length,
      slots: p.team.slots.map((s) =>
        s.pet
          ? [
              s.pet.familyId,
              s.pet.formId ?? null,
              s.pet.nature ?? null,
              s.pet.bloodline ?? null,
              s.pet.ivs
                ? [s.pet.ivs.hp, s.pet.ivs.attack, s.pet.ivs.magicAttack, s.pet.ivs.defense, s.pet.ivs.magicDefense, s.pet.ivs.speed]
                : null,
              s.pet.skills,
            ]
          : null,
      ),
    });
  } catch {
    // 极端异常数据（循环引用等）：退化为每次重算，保证有结果而不是崩
    fingerprintFallbackSeq += 1;
    return `fallback-${fingerprintFallbackSeq}`;
  }
}

/** 分析输入（hook 与「发布时一次性快照」共用同一形状，防两处口径漂移）。 */
export interface TeamLineupAnalysisParams {
  team: Team;
  families: PetFamily[];
  skillMap: Map<number, SkillEntry>;
  trainingRef: TrainingReferenceData | null;
  threats: ThreatV2[];
  candidates: CandidateV2[];
  resonanceMagicName?: string | null;
}

/**
 * @param enabled `false` = 完全不触发引擎（ADR-402：广场读面已有「发布时预存」的分析快照时用，
 *   此时不应再白跑一遍 WASM）；缺省 `true`。
 */
export function useTeamLineupAnalysis(
  params: TeamLineupAnalysisParams,
  enabled = true,
): TeamLineupAnalysisResult {
  // 只有队伍参与「是否需要分析」判断；其余入参在 effect 内从 latestParams.current 读最新值
  const { team } = params;
  const [analysis, setAnalysis] = useState<LineupAnalysis | null>(null);
  const [status, setStatus] = useState<TeamLineupStatus>('idle');
  const [error, setError] = useState<string | null>(null);

  const hasPets = team.slots.some((slot) => Boolean(slot.pet));

  /** 最新入参：effect 按内容指纹重跑时读它，避免闭包拿到旧对象 */
  const latestParams = useRef(params);
  latestParams.current = params;
  /** 分析输入内容指纹（引用无关）。槽位只有 6 个、威胁 ≤6，逐渲染字符串化开销可忽略。 */
  const inputFingerprint = fingerprintOf(params);

  useEffect(() => {
    if (!enabled || !hasPets) {
      setAnalysis(null);
      setStatus('idle');
      setError(null);
      return;
    }

    let cancelled = false;
    setStatus('loading');
    setError(null);

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const ready = await initTeamAdvisor();
          if (cancelled) return;
          if (!ready || !isLineupAnalysisReady()) {
            setStatus('error');
            setError('分析引擎未就绪（WASM 产物缺少 lineup_analyze）');
            return;
          }
          // 读 ref 里的**最新**入参：effect 只按内容指纹重跑，避免闭包拿到旧值
          const p = latestParams.current;
          const input = buildLineupAnalysisInput({
            team: p.team,
            families: p.families,
            skillMap: p.skillMap,
            trainingRef: p.trainingRef,
            threats: p.threats,
            candidates: p.candidates,
            resonanceMagicName: p.resonanceMagicName,
          });
          const raw = lineupAnalyze(input);
          if (cancelled) return;
          if (!raw) {
            setStatus('error');
            setError('分析调用失败（引擎抛错或未就绪）');
            return;
          }
          const result = raw as LineupAnalysis;
          setAnalysis(result);
          setStatus('ready');
          setError(result.degraded ? result.basis || '分析降级：输入不足' : null);
        } catch (e) {
          if (cancelled) return;
          setStatus('error');
          setError(e instanceof Error ? e.message : '分析失败');
        }
      })();
    }, TEAM_LINEUP_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // 依赖**内容指纹**而非对象引用（2026-11-28 修「检查总是加载半天」）：
    // team/threats/candidates 每次编辑都是新引用，按引用比较会导致每次输入都重算。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, hasPets, inputFingerprint]);

  return { analysis, status, error };
}

/**
 * 一次性同步算出分析快照 JSON（ADR-402：发布时上送，广场读面免跑引擎）。
 *
 * 与 hook 同一输入构造（`buildLineupAnalysisInput`）+ 同一引擎（`lineup_analyze`），
 * 唯一区别是不 debounce、不落状态。失败一律返回 null —— 上传是**增强**，
 * 失败不能阻塞发布（读面缺快照会回退本地计算，不是坏数据）。
 */
export async function computeLineupAnalysisSnapshot(
  params: TeamLineupAnalysisParams,
): Promise<string | null> {
  try {
    const ready = await initTeamAdvisor();
    if (!ready || !isLineupAnalysisReady()) return null;
    const input = buildLineupAnalysisInput(params);
    const raw = lineupAnalyze(input);
    if (!raw) return null;
    return JSON.stringify(raw);
  } catch {
    return null;
  }
}
