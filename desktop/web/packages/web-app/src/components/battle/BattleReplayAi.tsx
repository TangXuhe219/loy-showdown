/**
 * 回放 · AI 赛后复盘区（ADR-143 P2 + ADR-493）
 *
 * 两件事：
 * - 单回合分析：即时流式（replayExplain 版本化提示词 + BYOK `askAdvisorWithDoc`），只存组件内存；
 * - 对局总结（结构化复盘剧本 `battle_review/v1`，ADR-493 D2）：BYOK 生成 → 严格校验门
 *   （证据引用/实体白名单/数值回查/条件门，见 core/battleReview.ts）→ 本机保存
 *   （data/battleSummaryStore，不依赖回放帧是否存在）→ 结构化展示（实测/推断分标）。
 *
 * 口径：
 * - 生成前先检查模型档案与数据；无档案不发请求（引导配置）；
 * - 模型输出校验失败最多重试一次，仍失败不落库、不展示半成品；
 * - 旧版自由文本整局分析（savedWhole）仅作为历史兼容展示保留（无结构化总结时）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-019（推断/实测分标、校验失败不伪造）、L2-018（令牌复用）
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FileText, MessageCircle, Sparkles } from 'lucide-react';
import { colors, spacing, borderRadius, typography } from '@loyshowdown/shared-ui';
import type { BattleRecord } from '../../data/battleRecordStore';
import type { ReplayFrame, ReplayAnalysis } from '../../data/replayStore';
import { askAdvisorWithDoc } from '../../core/advisorExplain';
import { buildReplayTurnDoc } from '../../core/replayExplain';
import type { BattleReview, CandidateAdvice } from '../../core/battleReview';
import { safeStorage } from '../../utils/safeStorage';
import { BATTLE_SUMMARY_UPDATED_EVENT, loadBattleSummary } from '../../data/battleSummaryStore';
import LlmModelPicker from '../aiAssistant/LlmModelPicker';
import { useFeatureLlm } from '../aiAssistant/useFeatureLlm';
import {
  BattleSummaryError,
  estimateBattleSummaryTokens,
  generateBattleSummary,
  resolveBattleSummaryProfile,
} from '../../service/battleSummaryService';

export interface BattleReplayAiProps {
  battle: BattleRecord;
  frames: ReplayFrame[];
  currentTurn: number | null;
  /** 旧版已保存的整局自由文本分析（历史兼容展示；新流程写 battleSummaryStore）。 */
  savedWhole?: ReplayAnalysis;
  /** 兼容旧调用（上层刷新 replay.analysis）；新的结构化总结落本机总结存储。 */
  onSaved?: (analysis: ReplayAnalysis) => void;
}

export default function BattleReplayAi({ battle, frames, currentTurn, savedWhole }: BattleReplayAiProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // 对局复盘 / 总结 = 独立对话位：模型 / 思考档按 battle_review 功能持久化
  const llm = useFeatureLlm('battle_review');
  const [turnTexts, setTurnTexts] = useState<Record<number, string>>({});
  const [review, setReview] = useState<BattleReview | null>(null);
  const [summarySaved, setSummarySaved] = useState(false);
  const [aiRunning, setAiRunning] = useState<'turn' | 'whole' | null>(null);
  const [aiNotice, setAiNotice] = useState('');
  const [summaryProgress, setSummaryProgress] = useState<{ chars: number; thinking: boolean } | null>(null);
  const targetTurn = currentTurn ?? frames[0]?.turn ?? 1;
  const turnAnalysis = turnTexts[targetTurn] ?? '';
  const approxTokens = useMemo(() => estimateBattleSummaryTokens(battle, frames), [battle, frames]);

  // 切换对局时读取本机已保存的对局总结（无则空态；不存在不伪造）；自动生成完成后同步刷新
  useEffect(() => {
    let alive = true;
    const reload = (): void => {
      void loadBattleSummary(battle.id).then((rec) => {
        if (!alive) return;
        setReview(rec?.review ?? null);
        setSummarySaved(Boolean(rec));
      });
    };
    reload();
    const onUpdated = (ev: Event): void => {
      const id = (ev as CustomEvent<{ battleId?: string } | undefined>).detail?.battleId;
      if (!id || id === battle.id) reload();
    };
    window.addEventListener(BATTLE_SUMMARY_UPDATED_EVENT, onUpdated);
    return () => {
      alive = false;
      window.removeEventListener(BATTLE_SUMMARY_UPDATED_EVENT, onUpdated);
    };
  }, [battle.id]);

  const startTurn = async (): Promise<void> => {
    if (aiRunning) return;
    setAiNotice('');
    if (frames.length === 0 && battle.turns.length === 0) {
      setAiNotice(t('replay_ai_no_data'));
      return;
    }
    const { profile, errorKey, thinkingLevel } = await resolveBattleSummaryProfile();
    if (!profile) {
      setAiNotice(t(errorKey ?? 'replay_ai_no_profile'));
      return;
    }
    const doc = buildReplayTurnDoc(battle, frames, targetTurn);
    setAiRunning('turn');
    setTurnTexts((prev) => ({ ...prev, [targetTurn]: '' }));
    const result = await askAdvisorWithDoc(
      doc,
      profile.id,
      {
        onDelta: (delta) => {
          setTurnTexts((prev) => ({ ...prev, [targetTurn]: (prev[targetTurn] ?? '') + delta }));
        },
        onDone: () => setAiRunning(null),
        onError: (message) => {
          // 服务端 error 事件语义 = 本次已渲染内容作废（避免把被撤回的回答当成有效分析）
          setTurnTexts((prev) => ({ ...prev, [targetTurn]: '' }));
          setAiNotice(message);
          setAiRunning(null);
        },
      },
      undefined,
      thinkingLevel,
    );
    if (!result) setAiRunning(null);
  };

  const startWhole = async (): Promise<void> => {
    if (aiRunning) return;
    setAiNotice('');
    if (frames.length === 0 && battle.turns.length === 0) {
      setAiNotice(t('replay_ai_no_data'));
      return;
    }
    const { profile, errorKey, thinkingLevel } = await resolveBattleSummaryProfile();
    if (!profile) {
      setAiNotice(t(errorKey ?? 'replay_ai_no_profile'));
      return;
    }
    setAiRunning('whole');
    setSummaryProgress({ chars: 0, thinking: false });
    try {
      const result = await generateBattleSummary({
        battle,
        frames,
        profile,
        thinkingLevel,
        save: true,
        onProgress: (p) => setSummaryProgress({ chars: p.chars, thinking: p.thinking }),
      });
      setReview(result.review);
      setSummarySaved(result.saved);
      if (!result.saved) setAiNotice(t('replay_ai_save_failed'));
    } catch (e) {
      if (e instanceof BattleSummaryError) {
        switch (e.code) {
          case 'no_data':
            setAiNotice(t('replay_ai_no_data'));
            break;
          case 'no_profile':
            setAiNotice(t('replay_ai_no_profile'));
            break;
          case 'load_failed':
            setAiNotice(t('replay_ai_load_failed'));
            break;
          case 'invalid_output':
            setAiNotice(t('replay_summary_invalid_output'));
            break;
          case 'aborted':
            break;
          default:
            setAiNotice(e.message || t('replay_summary_request_failed'));
        }
      } else {
        setAiNotice(e instanceof Error ? e.message : t('replay_summary_request_failed'));
      }
    } finally {
      setAiRunning(null);
      setSummaryProgress(null);
    }
  };

  /**
   * ADR-493 P5：候选打法采纳（复盘 → 队伍剧本）。
   * 不自动写队卡——把已校验草稿放入本机待采纳队列并打开对应队伍编辑页；由
   * TeamGamescriptCard 预填为新步骤（用户仍需手动保存队伍）。
   */
  const handleAdoptAdvice = (advice: CandidateAdvice): void => {
    const teamId = battle.myTeamId;
    if (!teamId) return;
    safeStorage.setItem(
      `loy.gamescript.pending_adopt.v1:${teamId}`,
      JSON.stringify({
        schema: 'gamescript_pending_adopt/v1',
        teamId,
        draft: advice.draft,
        createdAt: Date.now(),
      }),
    );
    navigate(`/teams/${encodeURIComponent(teamId)}`);
  };

  const legacyWholeText = savedWhole?.text ?? '';

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.s10, flexWrap: 'wrap' }}>
        <h2
          style={{
            ...typography.titleLarge,
            fontWeight: 700,
            color: colors.text,
            margin: 0,
            lineHeight: 1.3,
          }}
        >
          {t('replay_ai_title')}
        </h2>
        <span style={{ ...typography.caption, color: colors.textTertiary }}>
          {t('replay_ai_token_hint', { n: approxTokens })}
        </span>
        <span style={{ flex: 1 }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, flexWrap: 'wrap' }}>
          <LlmModelPicker
            profiles={llm.profiles}
            profileId={llm.profileId}
            thinkingLevel={llm.thinkingLevel}
            onSelectProfile={llm.setProfile}
            onSelectThinking={llm.setThinkingLevel}
            disabled={aiRunning != null}
            testId="battle_replay_model_picker"
          />
          <ActionBtn
            variant="ghost"
            icon={<MessageCircle size={15} aria-hidden="true" />}
            label={t('replay_ai_turn')}
            onClick={() => void startTurn()}
            disabled={aiRunning != null}
          />
          <ActionBtn
            variant="primary"
            icon={<Sparkles size={15} aria-hidden="true" />}
            label={review ? t('replay_summary_regenerate') : t('replay_summary_generate')}
            onClick={() => void startWhole()}
            disabled={aiRunning != null}
          />
        </div>
      </div>

      {aiNotice && (
        <div data-testid="replay_ai_notice" style={{ ...typography.caption, color: colors.warning, marginTop: spacing.xs }}>
          {aiNotice}
        </div>
      )}
      {(aiRunning === 'turn' || turnAnalysis) && (
        <div
          data-testid="replay_ai_turn_text"
          style={{
            marginTop: spacing.sm,
            ...typography.bodySecondary,
            color: colors.text,
            whiteSpace: 'pre-wrap',
            lineHeight: 1.7,
          }}
        >
          {turnAnalysis || t('replay_ai_running')}
        </div>
      )}

      {aiRunning === 'whole' && (
        <div
          data-testid="replay_summary_running"
          style={{ marginTop: spacing.sm, ...typography.bodySecondary, color: colors.textSecondary }}
        >
          {t('replay_summary_running')}
          {summaryProgress && summaryProgress.chars > 0 ? ` · ${t('replay_summary_progress', { chars: summaryProgress.chars })}` : ''}
          {summaryProgress?.thinking ? ` · ${t('replay_summary_thinking')}` : ''}
        </div>
      )}

      {review && (
        <BattleReviewView
          review={review}
          saved={summarySaved}
          canAdopt={Boolean(battle.myTeamId)}
          onAdopt={handleAdoptAdvice}
          t={t}
        />
      )}

      {/* 历史兼容：旧版自由文本整局分析（无结构化总结时仍可查看） */}
      {!review && legacyWholeText.trim() && (
        <div style={{ marginTop: spacing.sm }}>
          <div style={{ ...typography.captionSecondary, color: colors.textTertiary, marginBottom: 2 }}>
            {t('replay_ai_saved_badge')}
          </div>
          <div
            data-testid="replay_ai_whole_text"
            style={{ ...typography.bodySecondary, color: colors.text, whiteSpace: 'pre-wrap', lineHeight: 1.7 }}
          >
            {legacyWholeText}
          </div>
        </div>
      )}

      {!review && !legacyWholeText.trim() && aiRunning == null && (
        <div
          data-testid="replay_ai_empty"
          style={{
            marginTop: spacing.md,
            borderRadius: borderRadius.xl,
            background: colors.backgroundSecondary,
            padding: spacing.lg,
            display: 'flex',
            alignItems: 'center',
            gap: spacing.md,
          }}
        >
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: borderRadius.full,
              flexShrink: 0,
              background: colors.surface,
              color: colors.primary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <FileText size={20} aria-hidden="true" />
          </div>
          <div>
            <div style={{ ...typography.bodySmall, fontWeight: 600, color: colors.text }}>
              {t('replay_summary_empty_title')}
            </div>
            <div style={{ ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
              {t('replay_summary_empty_desc')}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** 结构化对局总结展示（实测/推断分标；只渲染 review 里的内容，不补造）。 */
function BattleReviewView({
  review,
  saved,
  canAdopt,
  onAdopt,
  t,
}: {
  review: BattleReview;
  saved: boolean;
  canAdopt: boolean;
  onAdopt: (advice: CandidateAdvice) => void;
  t: (key: string, opts?: Record<string, unknown>) => string;
}) {
  const hasMistakes = review.insights.my_mistakes.length > 0 || review.insights.opp_mistakes.length > 0;
  const hasIfReplay = review.insights.if_replay.length > 0;
  const patterns = review.insights.tactical_patterns ?? [];
  const gaps = review.insights.condition_gaps ?? [];
  return (
    <div data-testid="replay_ai_review" style={{ marginTop: 8, border: `1px solid ${colors.border}`, borderRadius: borderRadius.lg, padding: spacing.sm }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
        <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: borderRadius.round, background: colors.primarySoft, color: colors.primary }}>
          {t('replay_summary_inferred_badge')}
        </span>
        {saved && (
          <span style={{ fontSize: 10, color: colors.success }}>· {t('replay_ai_saved_badge')}</span>
        )}
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: 10, color: colors.textTertiary }}>
          {review.generator.model ?? review.generator.provider}
        </span>
      </div>

      <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, lineHeight: 1.6 }}>{review.summary.one_liner}</div>
      {review.summary.win_condition && (
        <div style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.6, marginTop: 2 }}>
          <span style={{ fontWeight: 600 }}>{t('replay_summary_win_condition')}：</span>
          {review.summary.win_condition}
        </div>
      )}

      {review.summary.key_rounds.length > 0 && (
        <Section title={t('replay_summary_key_rounds')}>
          {review.summary.key_rounds.map((kr, i) => (
            <div key={`kr-${i}`} style={rowStyle}>
              <span style={turnBadgeStyle}>R{kr.turn}</span>
              <span style={{ flex: 1, fontSize: 12, color: colors.text, lineHeight: 1.6 }}>{kr.reason}</span>
            </div>
          ))}
        </Section>
      )}

      {review.rounds.length > 0 && (
        <Section title={t('replay_summary_rounds')}>
          {review.rounds.map((r, i) => (
            <div key={`rr-${i}`} style={{ padding: '3px 0', borderTop: i > 0 ? `1px dashed ${colors.border}` : undefined }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
                <span style={turnBadgeStyle}>R{r.turn}</span>
                {r.turning_point && (
                  <span style={{ fontSize: 10, color: colors.warning }}>{t('replay_summary_turning_point')}</span>
                )}
                <span style={{ fontSize: 12, color: colors.text, lineHeight: 1.6 }}>
                  {[r.my_action, r.opp_action, r.outcome].filter(Boolean).join(' ｜ ')}
                </span>
              </div>
              {r.my_intent && (
                <div style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.6, paddingLeft: 28 }}>
                  {t('replay_summary_my_intent')}：{r.my_intent.text}
                  <span style={{ color: colors.textTertiary }}> · {t('replay_summary_inferred_badge')}</span>
                </div>
              )}
              {r.opp_intent && (
                <div style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.6, paddingLeft: 28 }}>
                  {t('replay_summary_opp_intent')}：{r.opp_intent.text}
                  <span style={{ color: colors.textTertiary }}> · {t('replay_summary_inferred_badge')}</span>
                </div>
              )}
            </div>
          ))}
        </Section>
      )}

      {(hasMistakes || hasIfReplay) && (
        <Section title={t('replay_summary_insights')}>
          {review.insights.my_mistakes.length > 0 && (
            <InsightList label={t('replay_summary_my_mistakes')} items={review.insights.my_mistakes.map((m) => m.text)} />
          )}
          {review.insights.opp_mistakes.length > 0 && (
            <InsightList label={t('replay_summary_opp_mistakes')} items={review.insights.opp_mistakes.map((m) => m.text)} />
          )}
          {review.insights.if_replay.length > 0 && (
            <InsightList label={t('replay_summary_if_replay')} items={review.insights.if_replay.map((m) => m.text)} />
          )}
        </Section>
      )}

      {(patterns.length > 0 || gaps.length > 0) && (
        <Section title={t('replay_summary_signals')}>
          {patterns.map((p, i) => (
            <div key={`pat-${i}`} style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.6 }}>
              · {t('replay_summary_patterns')}：{p.text}（R{p.evidence.map((e) => e.turn).join('/')}）
            </div>
          ))}
          {gaps.map((g, i) => (
            <div key={`gap-${i}`} style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.6 }}>
              · {t('replay_summary_condition_gaps')}：{g.text}（R{g.evidence.map((e) => e.turn).join('/')}）
            </div>
          ))}
        </Section>
      )}

      {review.plan_comparison && review.plan_comparison.length > 0 && (
        <Section title={t('replay_summary_plan_comparison')}>
          {review.plan_comparison.map((pc, i) => (
            <div key={`pc-${i}`} style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.6 }}>
              · {t('replay_summary_plan_step', { n: pc.step_index + 1 })} {pc.goal ?? ''}：{pc.status}
              {pc.note ? ` — ${pc.note}` : ''}
            </div>
          ))}
        </Section>
      )}

      {review.candidate_advice.length > 0 && (
        <Section title={t('replay_summary_candidate_advice')}>
          {review.candidate_advice.map((ca, i) => {
            const goal = typeof ca.draft.goal === 'string' ? ca.draft.goal : '';
            const desc = typeof ca.draft.description === 'string' ? ca.draft.description : '';
            return (
              <div
                key={`ca-${i}`}
                data-testid={`replay_candidate_advice_${i}`}
                style={{ marginTop: 4, padding: '6px 8px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surfaceSecondary }}
              >
                <div style={{ fontSize: 12, fontWeight: 600, color: colors.text }}>
                  {goal || t('replay_summary_candidate_untitled')}
                  {desc ? <span style={{ fontWeight: 400, color: colors.textSecondary }}> · {desc}</span> : null}
                </div>
                {ca.rationale && (
                  <div style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.6 }}>{ca.rationale}</div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 10, color: colors.textTertiary }}>
                    {t('replay_summary_inferred_badge')} · R{ca.evidence.map((e) => e.turn).join('/')}
                  </span>
                  <span style={{ flex: 1 }} />
                  {canAdopt ? (
                    <button
                      data-testid={`replay_adopt_advice_${i}`}
                      onClick={() => onAdopt(ca)}
                      style={{
                        padding: '3px 10px',
                        borderRadius: borderRadius.round,
                        border: `1px solid ${colors.primary}`,
                        background: colors.primarySoft,
                        color: colors.primary,
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {t('replay_summary_adopt_to_team')}
                    </button>
                  ) : (
                    <span style={{ fontSize: 10, color: colors.textTertiary }}>{t('replay_summary_adopt_no_team')}</span>
                  )}
                </div>
              </div>
            );
          })}
        </Section>
      )}

      {review.warnings.length > 0 && (
        <div style={{ marginTop: 4, fontSize: 10, color: colors.textTertiary, lineHeight: 1.5 }}>
          {review.warnings.map((w, i) => (
            <div key={`warn-${i}`}>· {w}</div>
          ))}
        </div>
      )}
      <div style={{ marginTop: 4, fontSize: 10, color: colors.textTertiary }}>
        {t('replay_summary_ai_notice')}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ marginTop: 6 }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: colors.text, marginBottom: 2 }}>{title}</div>
      {children}
    </div>
  );
}

function InsightList({ label, items }: { label: string; items: string[] }) {
  return (
    <div style={{ marginBottom: 2 }}>
      <span style={{ fontSize: 11, fontWeight: 600, color: colors.textSecondary }}>{label}：</span>
      {items.map((text, i) => (
        <div key={i} style={{ fontSize: 11, color: colors.text, lineHeight: 1.6, paddingLeft: 8 }}>· {text}</div>
      ))}
    </div>
  );
}

const rowStyle: React.CSSProperties = { display: 'flex', alignItems: 'flex-start', gap: 6, padding: '1px 0' };
const turnBadgeStyle: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  color: colors.primary,
  background: colors.primarySoft,
  borderRadius: borderRadius.sm,
  padding: '1px 5px',
  flexShrink: 0,
};

function ActionBtn(props: {
  variant: 'primary' | 'ghost';
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={props.disabled ? undefined : props.onClick}
      disabled={props.disabled}
      style={{
        height: 36,
        padding: `0 ${spacing.md}px`,
        borderRadius: borderRadius.round,
        border: 'none',
        background: props.variant === 'primary' ? colors.primary : 'transparent',
        color: props.disabled
          ? colors.textTertiary
          : props.variant === 'primary'
            ? colors.onPrimary
            : colors.textSecondary,
        display: 'inline-flex',
        alignItems: 'center',
        gap: spacing.s6,
        ...typography.bodySecondary,
        fontWeight: 600,
        opacity: props.disabled ? 0.5 : 1,
        cursor: props.disabled ? 'not-allowed' : 'pointer',
        whiteSpace: 'nowrap',
      }}
    >
      {props.icon}
      {props.label}
    </button>
  );
}
