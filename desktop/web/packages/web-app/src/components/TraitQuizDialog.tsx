/**
 * 每日合并推题弹窗（ADR-075 特性快评 + ADR-115 技能综合分校准；ADR-462 D3 恢复）
 *
 * 当前实际实现效果（ADR-462 D3/D4/D5，2026-12-10 拍板）：
 * - 队列 = **1 条特性五档**（原流程/奖励不动，文案改「评价这个特性」）→ **2 条技能
 *   三态反馈**（旧 3 槽分配日服务端原样下发 3 条，队列按 N 条通用处理，不删行）；
 * - **任一类有题就出现**（撤销 ADR-413「无特性题 → 整个窗口不出现」）；
 *   无特性题但有技能题 → 直接进技能队列；
 * - 技能卡主数字 = **技能综合分**（服务端 8 字段下发；缺合模分 → 「默认分」徽标
 *   且**仍可评价**）；旁挂问号浮窗（分数怎么来的 + 对规则提意见，SkillScoreHelp）；
 * - 版本锚定（ADR-462 D7）：seen_score = 综合分；seen_version =
 *   `{score_version}:{correction_version}` 组合锚（compositeAnchor；服务端目录缺失
 *   时回落本地产物版本——票只进原始净偏差 summary，不进校正样本，显式降级）；
 * - 发币（ADR-462 D5）：三态首评 5 币、≥10 字理由首现 +5；toast 按
 *   awarded+reason_bonus_awarded 合计展示；改票/复评 0 币不弹 toast；
 * - 「跳过」= 关闭整个窗口 + 持久化当日日期（localStorage，当日刷新/重开不再弹，
 *   2026-10-25 用户口径；跨日自然重置）；提交成功逐题推进；
 * - 账号级开关：设置「不再弹出每日评价」（daily_quiz_opt_out）勾选后连 today
 *   都不拉（整体开关沿用，不做细分——ADR-462 D3）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-005（数据经 api 层）、L1-007/008（令牌取值）、L2-008（队列纯函数另立）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, useToast, borderRadius } from '@loyshowdown/shared-ui';
import {
  answerTraitQuiz,
  fetchTraitQuizToday,
  type TraitQuizToday,
} from '../api/traitQuiz';
import {
  compositeAnchor,
  fetchSkillFeedbackToday,
  submitSkillFeedback,
  type SkillFeedbackItem,
  type SkillFeedbackToday,
} from '../api/skillFeedback';
import { getSkillScoresVersion, loadSkillScores } from '../data/petDimensionScores';
import { canonicalSkillGameId } from '../data/skillNameFixes';
import { TraitQuizCard, TraitObjectivityNote, TraitTierOptions } from './TraitQuizParts';
import { SkillFeedbackCard, SkillFeedbackReveal, SkillObjectivityNote, VerdictOptions } from './SkillFeedbackParts';
import { beginImmersiveSession, endImmersiveSession } from '../utils/immersiveSession';
import { getDailyQuizOptOut } from '../core/dailyQuizPreference';
import {
  initialQuizPhase,
  phaseAfterReveal,
  phaseAfterSkillSubmit,
  phaseAfterTrait,
  type QuizPhase,
} from '../utils/dailyQuizQueue';

/** 五档色阶单点已移至 TraitQuizParts；此处 re-export 维持既有 import 路径（TraitRatingView 等）。 */
export { TIER_LADDER } from './TraitQuizParts';

/** 会话级标记：一次 JS 会话最多拉一次（服务端幂等双保险）。 */
let fetchedThisSession = false;

/** 当日跳过持久化键（值 = 本地 ISO 日期 yyyy-MM-dd；跨日不匹配自然重置）。 */
const SKIP_STORAGE_KEY = 'loy_daily_quiz_skipped_date_v1';

/** 本地时区当日日期（ISO yyyy-MM-dd；不用 toISOString 因其按 UTC 取日，时区边缘会偏一天）。 */
function todayString(): string {
  const d = new Date();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

/** 当日是否已被用户跳过（localStorage 不可用时视为未跳过，降级回会话级守卫）。 */
function skippedToday(): boolean {
  try {
    return localStorage.getItem(SKIP_STORAGE_KEY) === todayString();
  } catch {
    return false;
  }
}

/** 记录当日跳过（localStorage 不可用时静默——仅本 JS 会话生效）。 */
function markSkippedToday(): void {
  try {
    localStorage.setItem(SKIP_STORAGE_KEY, todayString());
  } catch {
    // 隐私模式等场景写入失败：忽略，跳过退化为会话级
  }
}

export default function TraitQuizDialog() {
  const { t } = useTranslation();

  // 沉浸会话（2026-10-14）：弹窗打开期间抑制全局干扰（新版本提示条）。
  useEffect(() => {
    beginImmersiveSession();
    return () => endImmersiveSession();
  }, []);
  const { toast } = useToast();
  const [traitQuiz, setTraitQuiz] = useState<TraitQuizToday | null>(null);
  const [skillToday, setSkillToday] = useState<SkillFeedbackToday | null>(null);
  const [phase, setPhase] = useState<QuizPhase | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [verdict, setVerdict] = useState<'low' | 'ok' | 'high' | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  /** 本地合模分表（skill_id → score；离线回退显示源）。 */
  const [scoreMap, setScoreMap] = useState<Map<number, number> | null>(null);

  /** 待答技能题（answered ∧ my_verdict 双判——改票重进不重复打扰；取一次后按索引推进）。 */
  const pendingSkills: SkillFeedbackItem[] = (skillToday?.items ?? []).filter(
    (i) => !i.answered && !i.my_verdict,
  );

  useEffect(() => {
    if (fetchedThisSession) return;
    fetchedThisSession = true;
    // 当日已跳过（持久化标记）→ 两个 today 请求都不发，静默到次日（2026-10-25 用户口径）。
    if (skippedToday()) return;
    // 账号级「不再弹出每日评价」→ 连 today 都不拉（换设备后由 boot 同步恢复标记）。
    if (getDailyQuizOptOut()) return;
    Promise.all([fetchTraitQuizToday(), fetchSkillFeedbackToday(), loadSkillScores()]).then(
      ([traitQ, skillQ, scores]) => {
        setScoreMap(new Map([...scores.entries()].map(([id, s]) => [id, s.score])));
        setTraitQuiz(traitQ);
        setSkillToday(skillQ);
        // ADR-462 D3：任一类有题即弹（撤销「无特性题 → 整窗不出现」）。
        const traitPending = Boolean(traitQ?.trait) && !traitQ!.answered;
        const skillsPending = (skillQ?.items ?? []).some((i) => !i.answered && !i.my_verdict);
        if (!traitPending && !skillsPending) return;
        setPhase(
          initialQuizPhase(
            traitPending,
            skillsPending ? skillQ!.items.filter((i) => !i.answered && !i.my_verdict).length : 0,
          ),
        );
      },
    );
  }, []);

  /** 跳过/关闭：持久化当日日期（当日刷新/重开不再弹）+ 收起窗口。 */
  const close = () => {
    markSkippedToday();
    setPhase(null);
  };

  const submitTrait = async () => {
    if (selected == null || submitting) return;
    setSubmitting(true);
    try {
      const result = await answerTraitQuiz(selected);
      if (result.already_answered) {
        // 多端同开弹窗的陈旧提交：另一端已答，服务端幂等回 200——安静收场不报错
        //（用户 2026-09-30 多端口径：一端操作过，另一端不显示/不报错）。
        toast(t('trait_quiz_answered_elsewhere'), 'info');
      } else if (result.awarded && result.awarded > 0) {
        toast(t('win_daily_coins_toast', { amount: result.awarded }), 'success');
      } else {
        toast(t('trait_quiz_answered_toast'), 'success');
      }
      // 特性完成 → 进技能队列（无待答技能则收尾）。
      setPhase(phaseAfterTrait(pendingSkills.length));
    } catch {
      toast(t('trait_quiz_submit_failed'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  /** 技能题 seen_version：组合锚优先；服务端目录缺失 → 回落本地产物版本（显式降级：
   * 票只进原始净偏差 summary，不进校正样本——L1-019）。 */
  const anchorOf = (item: SkillFeedbackItem): string =>
    compositeAnchor(item) ?? getSkillScoresVersion() ?? 'unknown';

  const submitSkill = async () => {
    if (phase?.kind !== 'skill' || verdict == null || submitting) return;
    const item = pendingSkills[phase.index];
    if (!item) return;
    setSubmitting(true);
    try {
      const result = await submitSkillFeedback({
        skill_id: item.skill_id,
        verdict,
        reason: reason || undefined,
        // ADR-462 D7：锚定综合分（缺合模分 → 服务端按默认 50 计的 composite_score）。
        seen_score: item.composite_score,
        seen_version: anchorOf(item),
        source: 'daily',
      });
      // 发币 toast（ADR-462 D5）：合计 5（首评）/ 10（首评 + 足字理由）；0 币不弹。
      const coins = result.awarded + result.reason_bonus_awarded;
      if (coins > 0) toast(t('skill_feedback_coins_toast', { amount: coins }), 'success');
      setVerdict(null);
      setReason('');
      setPhase(phaseAfterSkillSubmit(phase.index, result));
    } catch {
      toast(t('skill_feedback_submit_failed'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  /** 揭晓后进下一题；最后一题 → 完成态（纯函数推进）。 */
  const nextSkill = () => {
    if (phase?.kind !== 'reveal') return;
    setPhase(phaseAfterReveal(phase.index, pendingSkills.length));
  };

  if (!phase || phase.kind === 'done') return null;

  const shell = (children: React.ReactNode) => (
    <div
      data-testid="trait_quiz_dialog"
      // ADR-387（2026-11-22 用户拍板）：全屏弹层的「点空白」= 关闭（等价于「跳过」，同为 close）。
      onClick={close}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.4)', /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 220,
        padding: spacing.lg,
      }}
    >
      <div
        // 卡片内点击不透传到遮罩（对齐 DevProgressPopup 遮罩仅点击背景关闭的语义）
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 400,
          background: colors.surface,
          borderRadius: borderRadius.card,
          padding: spacing.lg,
          maxHeight: '86vh',
          overflowY: 'auto',
        }}
      >
        {children}
      </div>
    </div>
  );

  const skipRow = (onSkip: () => void, submitLabel: string, onSubmit: () => void, submitDisabled: boolean) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: spacing.md }}>
      <button
        onClick={onSkip}
        style={{
          border: 'none',
          background: 'transparent',
          color: colors.textSecondary,
          fontSize: 13,
          cursor: 'pointer',
          padding: '8px 4px',
        }}
      >
        {t('trait_quiz_skip')}
      </button>
      <button
        data-testid="trait_quiz_submit"
        onClick={onSubmit}
        disabled={submitDisabled}
        style={{
          flex: 1,
          background: submitDisabled ? 'rgba(0,0,0,0.10)' : colors.primary, /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
          color: submitDisabled ? colors.textSecondary : '#FFFFFF',
          border: 'none',
          borderRadius: borderRadius.lg,
          padding: 12,
          fontSize: 15,
          fontWeight: 700,
          cursor: submitDisabled ? 'default' : 'pointer',
        }}
      >
        {submitLabel}
      </button>
    </div>
  );

  // ── 特性题（原流程不动；文案改「评价这个特性」，ADR-462 D3） ──
  if (phase.kind === 'trait' && traitQuiz?.trait) {
    return shell(
      <>
        <div style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>{t('trait_quiz_title')}</div>
        <div style={{ fontSize: 13, color: colors.textSecondary, marginTop: 4, lineHeight: 1.6 }}>
          {t('trait_quiz_sub', { amount: traitQuiz.reward_coins })}
        </div>
        <TraitObjectivityNote />
        <TraitQuizCard
          name={traitQuiz.trait.name}
          description={traitQuiz.trait.description}
          rep={traitQuiz.trait.representative_pet}
          isSpoiler={(traitQuiz.trait as { is_spoiler?: boolean }).is_spoiler ?? false}
        />
        <TraitTierOptions
          labels={traitQuiz.tier_labels}
          selected={selected}
          onSelect={setSelected}
          testidPrefix="trait_quiz_tier"
        />
        {skipRow(close, t('trait_quiz_submit'), submitTrait, selected == null || submitting)}
      </>,
    );
  }

  // ── 技能反馈题（ADR-462 D4：主数字 = 综合分；缺分可评；问号浮窗） ──
  if (phase.kind === 'skill') {
    const item = pendingSkills[phase.index];
    if (!item) return null;
    const labels = skillToday?.verdict_labels ?? [];
    const reward = skillToday?.reward;
    // 2026-12-25：服务端题面仍是旧 7999xxx id；本地评分表/目录已按协议 id 归一 → 查分前归一。
    const skillKey = canonicalSkillGameId(item.skill_id) || item.skill_id;
    return shell(
      <>
        <div style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>
          {t('skill_feedback_daily_title', { current: phase.index + 1, total: pendingSkills.length })}
        </div>
        <div style={{ fontSize: 13, color: colors.textSecondary, marginTop: 4, lineHeight: 1.6 }}>
          {t('skill_feedback_daily_sub')}
        </div>
        <SkillObjectivityNote />
        <SkillFeedbackCard
          name={item.name}
          type={item.type}
          category={item.category}
          power={item.power}
          cost={item.cost}
          description={item.description}
          composite={item}
          offlineBase={scoreMap?.get(skillKey) ?? null}
        />
        <VerdictOptions
          labels={labels}
          selected={verdict}
          onSelect={setVerdict}
          testidPrefix="skill_feedback_verdict"
        />
        <textarea
          data-testid="skill_feedback_reason"
          value={reason}
          onChange={(e) => setReason(e.target.value.slice(0, 200))}
          placeholder={t('skill_feedback_reason_placeholder')}
          rows={2}
          style={{
            width: '100%',
            marginTop: spacing.sm,
            border: `1px solid ${colors.border}`,
            borderRadius: borderRadius.r10,
            padding: '8px 10px',
            fontSize: 13,
            color: colors.text,
            background: colors.background,
            resize: 'none',
            fontFamily: 'inherit',
          }}
        />
        {/* 理由奖励提示（数值取服务端 reward 块下发，禁硬编码——L1-018；每日题不受日上限）。 */}
        {reward ? (
          <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 4 }}>
            {t('skill_feedback_reason_bonus_hint', {
              chars: reward.reason_min_chars,
              coins: reward.reason_bonus_coins,
            })}
          </div>
        ) : null}
        {skipRow(close, t('skill_feedback_submit'), submitSkill, verdict == null || submitting)}
      </>,
    );
  }

  // ── 揭晓面（你的意见 vs 群体净偏差；继续 → 下一题/收尾） ──
  if (phase.kind === 'reveal') {
    const r = phase.result;
    return shell(
      <>
        <div style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>
          {t('skill_feedback_reveal_title')}
        </div>
        <SkillFeedbackReveal summary={r.summary} myVerdict={r.my_verdict} labels={r.verdict_labels} />
        <div style={{ display: 'flex', marginTop: spacing.md }}>
          <button
            data-testid="skill_feedback_next"
            onClick={nextSkill}
            style={{
              flex: 1,
              background: colors.primary,
              color: '#FFFFFF',
              border: 'none',
              borderRadius: borderRadius.lg,
              padding: 12,
              fontSize: 15,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {t('skill_feedback_next')}
          </button>
        </div>
      </>,
    );
  }

  return null;
}
