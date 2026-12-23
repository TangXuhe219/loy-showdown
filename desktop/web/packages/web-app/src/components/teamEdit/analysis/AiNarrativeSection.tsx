/**
 * 报告内 AI 参谋（ADR-368 P6 · 定位 C）：
 * - 只用引擎已算出的队伍档案 + 引擎建议 + 种子/社区知识；
 * - AI 从引擎建议里挑最多 3 条（picks），应用仍走引擎 patch 管线；
 * - 支持 3~5 轮追问（客户端历史进上下文，服务端仍 ephemeral，不落会话历史）；
 * - 不把原始帧 / 截图 / OCR 交给 LLM（L1-020 视觉零权级）；不训练。
 */
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import { AiAssistantHttpError, askAssistant } from '../../../api/aiAssistant';
import type {
  LineupAnalysis,
  LineupAnalysisInput,
  LineupPatch,
  LineupPetInput,
  Optimization,
  PatchEvaluation,
} from '../../../wasm/lineupAnalysis';
import { lineupEvaluatePatch } from '../../../wasm/teamAdvisor';
import {
  aiPatchToOptimization,
  buildTeamAiDossier,
  evaluateTeamAiAnswer,
  resolveAiPicks,
  type AiPick,
} from '../../../core/teamAiDossier';
import LlmModelPicker from '../../aiAssistant/LlmModelPicker';
import { useFeatureLlm } from '../../aiAssistant/useFeatureLlm';
import { readFeatureLlm } from '../../../stores/llmFeatureSelection';

// 约束文案由服务端 system 后缀单源持有（ADR-421 P1④ / CORR-AI-004）：
// 客户端只发任务与上下文，不再手抄 picks/patches 契约（两份手抄曾漂移并互相冲突）。
const QUESTION = '请基于【用户上下文】中的引擎分析与打法知识，生成这套配队的分析报告。';

const SUGGESTIONS = [
  '最大风险具体怎么处理？',
  '首发为什么是它？',
  '如果换掉一只，换谁最划算？',
  '打雪天/星陨应该怎么开？',
];

const CATEGORY_LABEL: Record<string, string> = {
  pet_swap: '精灵',
  nature: '性格',
  iv: '个体',
  bloodline: '血脉',
  skill: '技能',
};

interface FollowUp {
  question: string;
  answer: string;
}

export function AiNarrativeSection({
  analysis,
  team = [],
  analysisInput = null,
  onApplyOptimization,
  busy = false,
}: {
  analysis: LineupAnalysis;
  team?: LineupPetInput[];
  /** 引擎输入（含 threats/candidates/learnable）：AI 自由 patch 的 validate + evaluate_patch 依据。 */
  analysisInput?: LineupAnalysisInput | null;
  /** 定位 C：AI 从引擎建议/自由 patch 中挑出的条目，应用仍走父组件的 patch 管线（引擎复算）。 */
  onApplyOptimization?: (opt: Optimization) => void;
  busy?: boolean;
}) {
  const { t } = useTranslation();
  // 配队参谋 = 独立对话位：模型 / 思考档按 team_analysis 功能持久化
  const llm = useFeatureLlm('team_analysis');
  const profile = llm.profile;
  const profilesLoading = llm.profilesLoading;
  const [text, setText] = useState('');
  const [picks, setPicks] = useState<AiPick[]>([]);
  const [thinking, setThinking] = useState('');
  const [status, setStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [followUps, setFollowUps] = useState<FollowUp[]>([]);
  const [aiPatches, setAiPatches] = useState<Array<{ patch: LineupPatch; why: string; evaluation: PatchEvaluation }>>([]);
  const [rejectedPatches, setRejectedPatches] = useState(0);
  const [rejectedPicks, setRejectedPicks] = useState(0);
  const [draft, setDraft] = useState('');
  const [followLoading, setFollowLoading] = useState(false);
  const [input, setInput] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const rawRef = useRef('');

  useEffect(() => () => abortRef.current?.abort(), []);

  // 分析变了（应用建议后重跑）⇒ 旧 AI 推荐与追问全部失效，避免拿旧 id 应用。
  useEffect(() => {
    abortRef.current?.abort();
    rawRef.current = '';
    setText('');
    setPicks([]);
    setThinking('');
    setError(null);
    setStatus('idle');
    setFollowUps([]);
    setAiPatches([]);
    setRejectedPatches(0);
    setRejectedPicks(0);
    setDraft('');
    setFollowLoading(false);
    setInput('');
  }, [analysis.analysis_id]);

  const baseBlocks = () => [
    { title: '队伍档案与引擎建议（客户端实时状态）', body: buildTeamAiDossier(analysis, team) },
    {
      // 服务端 RAG 检索键（ADR-368 P4 续）：只放包/精灵/原型，不放数值。
      title: 'lineup_signature',
      body: JSON.stringify({
        packages: (analysis.packages ?? []).map((p) => p.id),
        pets: analysis.pets.map((p) => p.name),
        skills: [...new Set(team.flatMap((p) => p.skills.map((s) => s.name)))],
        archetype: analysis.summary.archetype.primary.key,
      }),
    },
  ];

  const historyForContext = () => {
    const rows: Array<{ question: string; answer: string }> = [];
    if (text) rows.push({ question: QUESTION, answer: text });
    for (const f of followUps) rows.push({ question: f.question, answer: f.answer });
    // 只带最近 4 轮：够接上话，又不把上下文撑爆。
    return rows.slice(-4);
  };

  const blocksFor = (history: Array<{ question: string; answer: string }>) => {
    const blocks = baseBlocks();
    if (history.length > 0) {
      blocks.push({
        title: '对话历史（模型上一轮回答，仅作参考，不是事实源）',
        body: JSON.stringify(history),
      });
    }
    return blocks;
  };

  /** 发送一次请求；旧服务端不认 lineup_analysis 时回退 team_edit（仍是即时对话）。 */
  const askWithFallback = async (
    question: string,
    blocks: Array<{ title: string; body: string }>,
    onDelta: (raw: string) => void,
    onDone: (raw: string) => void,
    onFail: (message: string) => void,
  ) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    rawRef.current = '';
    const handlers = {
      onMeta: () => {},
      onDelta: (chunk: string) => {
        rawRef.current += chunk;
        onDelta(rawRef.current);
      },
      onThinking: (chunk: string) => setThinking((prev) => prev + chunk),
      onDone: () => onDone(rawRef.current),
      onStreamError: (msg: string) => onFail(msg || 'AI 请求失败'),
    };
    const call = (kind: 'lineup_analysis' | 'team_edit') => {
      const sel = readFeatureLlm('team_analysis');
      if (!sel.profileId) throw new Error('未配置模型档案');
      return askAssistant(
        {
          modelProfileId: sel.profileId,
          thinkingLevel: sel.thinkingLevel,
          question,
          style: 'advisor',
          ephemeral: true,
          historyLimit: 0,
          context: { kind, blocks },
        },
        handlers,
        ctrl.signal,
      );
    };
    try {
      await call('lineup_analysis');
    } catch (e) {
      if (!(e instanceof AiAssistantHttpError) || e.status !== 400) throw e;
      rawRef.current = '';
      onDelta('');
      await call('team_edit');
    }
  };

  const runInitial = async () => {
    if (!profile) {
      setError('需先在 AI 助手页配置模型档案（BYOK），报告本身不依赖它');
      setStatus('error');
      return;
    }
    setText('');
    setPicks([]);
    setFollowUps([]);
    setAiPatches([]);
    setRejectedPatches(0);
    setRejectedPicks(0);
    setDraft('');
    setFollowLoading(false);
    setThinking('');
    setError(null);
    setStatus('loading');
    try {
      await askWithFallback(
        QUESTION,
        blocksFor([]),
        (raw) => setText(raw),
        (raw) => {
          const result = evaluateTeamAiAnswer(
            raw,
            analysis,
            analysisInput,
            (input, patch) => lineupEvaluatePatch(input, patch) as PatchEvaluation | null,
          );
          setText(result.narrative);
          setPicks(result.picks);
          setAiPatches(result.patches);
          setRejectedPatches(result.rejectedPatches);
          setRejectedPicks(result.rejectedPicks);
          setStatus('done');
        },
        (msg) => {
          setError(msg);
          setStatus('error');
        },
      );
    } catch (e) {
      if (abortRef.current?.signal.aborted) return;
      setError(e instanceof Error ? e.message : 'AI 解读失败');
      setStatus('error');
    }
  };

  const runFollowUp = async (question: string) => {
    const q = question.trim();
    if (!profile || !q || followLoading) return;
    setFollowLoading(true);
    setDraft('');
    setThinking('');
    setError(null);
    try {
      await askWithFallback(
        q,
        blocksFor(historyForContext()),
        (raw) => setDraft(raw),
        (raw) => {
          const result = evaluateTeamAiAnswer(
            raw,
            analysis,
            analysisInput,
            (input, patch) => lineupEvaluatePatch(input, patch) as PatchEvaluation | null,
          );
          setFollowUps((prev) => [...prev, { question: q, answer: result.narrative }]);
          setPicks(result.picks);
          setAiPatches(result.patches);
          setRejectedPatches(result.rejectedPatches);
          setRejectedPicks(result.rejectedPicks);
          setDraft('');
          setInput('');
          setFollowLoading(false);
        },
        (msg) => {
          setError(msg);
          setFollowLoading(false);
        },
      );
    } catch (e) {
      if (abortRef.current?.signal.aborted) {
        setFollowLoading(false);
        return;
      }
      setError(e instanceof Error ? e.message : 'AI 追问失败');
      setFollowLoading(false);
    }
  };

  const stop = () => {
    abortRef.current?.abort();
    if (followLoading) {
      setFollowLoading(false);
      setDraft('');
      return;
    }
    setStatus(text ? 'done' : 'idle');
  };

  const asking = status === 'loading' || followLoading;
  const latestThinking = thinking && asking;

  return (
    <section
      data-testid="lineup_ai_narrative"
      style={{
        background: colors.surface,
        border: `1px solid ${colors.border}`,
        borderRadius: borderRadius.lg,
        padding: spacing.md,
        marginBottom: spacing.md,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 160 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: colors.text }}>AI 参谋</div>
          <div style={{ fontSize: 11, color: colors.textSecondary }}>
            从引擎建议中挑最多 3 条并解释；可追问 3~5 轮，应用仍走引擎复算
          </div>
        </div>
        <LlmModelPicker
          profiles={llm.profiles}
          profileId={llm.profileId}
          thinkingLevel={llm.thinkingLevel}
          onSelectProfile={llm.setProfile}
          onSelectThinking={llm.setThinkingLevel}
          disabled={asking}
          testId="lineup_ai_model_picker"
        />
        {asking ? (
          <button type="button" onClick={stop} style={btn(colors.error)}>停止</button>
        ) : (
          <button type="button" onClick={() => void runInitial()} disabled={profilesLoading} style={btn(colors.primary)}>
            {text ? '重新解读' : 'AI 解读'}
          </button>
        )}
      </div>

      {!profile && !profilesLoading && (
        <div style={{ fontSize: 11, color: colors.warning, marginTop: spacing.sm }}>
          未配置模型档案：AI 解读不可用，报告其余部分不受影响。
        </div>
      )}
      {error && (
        <div style={{ fontSize: 11, color: colors.error, marginTop: spacing.sm }}>
          {error}
          {!profile && '（请到「AI 助手」配置 BYOK 模型档案）'}
        </div>
      )}
      {latestThinking && (
        <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: spacing.sm, maxHeight: 80, overflowY: 'auto', whiteSpace: 'pre-wrap' }}>
          {thinking}
        </div>
      )}
      {text && (
        <div
          data-testid="lineup_ai_narrative_text"
          style={{ fontSize: 12, color: colors.text, marginTop: spacing.sm, lineHeight: 1.7, whiteSpace: 'pre-wrap' }}
        >
          {text}
        </div>
      )}
      {followUps.map((f, i) => (
        <div key={`${i}-${f.question}`} data-testid={`lineup_ai_followup_${i}`} style={{ marginTop: spacing.sm }}>
          <div style={{ fontSize: 11, color: colors.textSecondary, fontWeight: 700 }}>你：{f.question}</div>
          <div style={{ fontSize: 12, color: colors.text, marginTop: 2, lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>
            {f.answer}
          </div>
        </div>
      ))}
      {followLoading && (
        <div data-testid="lineup_ai_followup_stream" style={{ marginTop: spacing.sm }}>
          <div style={{ fontSize: 11, color: colors.textSecondary, fontWeight: 700 }}>AI：</div>
          <div style={{ fontSize: 12, color: colors.text, marginTop: 2, lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>
            {draft || t('assistant_floatball_thinking')}
          </div>
        </div>
      )}

      {picks.length > 0 && (
        <div data-testid="lineup_ai_picks" style={{ marginTop: spacing.sm }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: colors.text, marginBottom: spacing.xs }}>
            AI 推荐应用（从引擎建议中选）
          </div>
          {resolveAiPicks(picks, analysis.optimizations).map(({ opt, why }) => (
            <div
              key={opt.id}
              data-testid={`lineup_ai_pick_${opt.id}`}
              style={{
                border: `1px solid ${colors.primary}`,
                borderRadius: borderRadius.md,
                padding: spacing.sm,
                marginBottom: spacing.xs,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 700, color: colors.text }}>
                {CATEGORY_LABEL[opt.category] ?? opt.category} · 槽{opt.slot + 1} {opt.pet}
              </div>
              <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2 }}>
                {opt.before} → {opt.after}
              </div>
              {why && (
                <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2, lineHeight: 1.55 }}>
                  {why}
                </div>
              )}
              <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 2 }}>{opt.expected_gain}</div>
              {onApplyOptimization && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onApplyOptimization(opt)}
                  style={{ ...btn(colors.primary), marginTop: spacing.xs, opacity: busy ? 0.6 : 1 }}
                >
                  应用
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {aiPatches.length > 0 && analysisInput && (
        <div data-testid="lineup_ai_patches" style={{ marginTop: spacing.sm }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: colors.text, marginBottom: spacing.xs }}>
            AI 提案（引擎复算通过）
          </div>
          {aiPatches.map(({ patch, why, evaluation }, i) => {
            const opt = aiPatchToOptimization(patch, why, analysisInput, evaluation);
            if (!opt) return null;
            return (
              <div
                key={`${opt.id}-${i}`}
                data-testid={`lineup_ai_patch_${opt.id}`}
                style={{
                  border: `1px solid ${colors.success}`,
                  borderRadius: borderRadius.md,
                  padding: spacing.sm,
                  marginBottom: spacing.xs,
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 700, color: colors.text }}>
                  {CATEGORY_LABEL[opt.category] ?? opt.category} · 槽{opt.slot + 1} {opt.pet}
                </div>
                <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2 }}>
                  {opt.before} → {opt.after}
                </div>
                {why && (
                  <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2, lineHeight: 1.55 }}>
                    {why}
                  </div>
                )}
                <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 2 }}>{opt.expected_gain}</div>
                {onApplyOptimization && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onApplyOptimization(opt)}
                    style={{ ...btn(colors.success), marginTop: spacing.xs, opacity: busy ? 0.6 : 1 }}
                  >
                    应用
                  </button>
                )}
              </div>
            );
          })}
          {rejectedPatches > 0 && (
            <div style={{ fontSize: 10, color: colors.warning }}>
              另有 {rejectedPatches} 条 AI 提案未通过引擎复算（非法或负收益），已丢弃。
            </div>
          )}
          {rejectedPicks > 0 && (
            <div style={{ fontSize: 10, color: colors.warning }}>
              另有 {rejectedPicks} 条 AI 推荐引用了不存在的引擎建议，已丢弃。
            </div>
          )}
        </div>
      )}

      {(text || followUps.length > 0) && profile && (
        <div data-testid="lineup_ai_followup_input" style={{ marginTop: spacing.sm }}>
          <div style={{ display: 'flex', gap: spacing.xs }}>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void runFollowUp(input);
                }
              }}
              placeholder="继续追问（3~5 轮内）…"
              style={{
                flex: 1,
                minWidth: 0,
                padding: '6px 10px',
                borderRadius: borderRadius.md,
                border: `1px solid ${colors.border}`,
                background: colors.surfaceSecondary,
                color: colors.text,
                fontSize: 12,
              }}
            />
            <button
              type="button"
              disabled={followLoading || !input.trim()}
              onClick={() => void runFollowUp(input)}
              style={{ ...btn(colors.primary), opacity: followLoading || !input.trim() ? 0.6 : 1 }}
            >
              发送
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.xs, marginTop: spacing.xs }}>
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setInput(s)}
                style={{
                  padding: '3px 8px',
                  borderRadius: borderRadius.full,
                  border: `1px solid ${colors.border}`,
                  background: colors.surfaceSecondary,
                  color: colors.textSecondary,
                  fontSize: 10,
                  cursor: 'pointer',
                }}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      )}

      {status === 'loading' && !text && !thinking && (
        <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: spacing.sm }}>{t('assistant_floatball_thinking')}</div>
      )}
    </section>
  );
}

function btn(color: string): CSSProperties {
  return {
    padding: '5px 12px',
    borderRadius: borderRadius.md,
    border: `1px solid ${color}`,
    background: color,
    color: '#fff',
    cursor: 'pointer',
    fontSize: 12,
    fontWeight: 600,
  };
}
