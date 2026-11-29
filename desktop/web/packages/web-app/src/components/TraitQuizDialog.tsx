/**
 * 每日特性快评弹窗（ADR-075；2026-11-26 起**只含 1 条特性题**）
 *
 * 当前实际实现效果：
 * - 登录态出现后每 JS 会话拉一次 `GET /social/trait-quiz/today`；**未答且有题**才弹；
 * - **无题态不弹**：服务端在「题库评满且无已生效公告变动」时回 `trait: null`
 *   （`no_question`）⇒ 整个每日窗口都不出现（不再有技能题伴生，见下条）；
 * - **账号级开关**：设置「不再弹出每日特性评价」勾选后（`core/dailyQuizPreference`
 *   → `/settings/ui-hints` 键 `daily_quiz_opt_out`）连 today 都不拉，不打扰；
 * - **技能公式分校准题不再进每日窗口**（2026-11-26 用户拍板）：每日只评特性；
 *   图鉴 / 技能详情页的「自发反馈」入口（SkillFeedbackSpontaneousDialog）保留；
 * - 「跳过」= 关闭窗口 + 持久化当日日期（localStorage，当日刷新/重开不再弹，
 *   2026-10-25 用户口径；跨日自然重置）；提交成功即关闭（服务端 answered 兜底）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-005（数据经 traitQuizApi）、L1-007/008（令牌取值）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, useToast, borderRadius } from '@loyshowdown/shared-ui';
import {
  answerTraitQuiz,
  fetchTraitQuizToday,
  type TraitQuizToday,
} from '../api/traitQuiz';
import { TraitQuizCard, TraitObjectivityNote, TraitTierOptions } from './TraitQuizParts';
import { beginImmersiveSession, endImmersiveSession } from '../utils/immersiveSession';
import { getDailyQuizOptOut } from '../core/dailyQuizPreference';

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

/** 弹窗可见性（null = 不弹）。每日窗口只有特性题一种内容。 */
type Phase = 'trait' | null;

export default function TraitQuizDialog() {
  const { t } = useTranslation();

  // 沉浸会话（2026-10-14）：弹窗打开期间抑制全局干扰（新版本提示条）。
  useEffect(() => {
    beginImmersiveSession();
    return () => endImmersiveSession();
  }, []);
  const { toast } = useToast();
  const [quiz, setQuiz] = useState<TraitQuizToday | null>(null);
  const [phase, setPhase] = useState<Phase>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (fetchedThisSession) return;
    fetchedThisSession = true;
    // 当日已跳过（持久化标记）→ 不发请求，静默到次日。
    if (skippedToday()) return;
    // 账号级「不再弹出每日特性评价」→ 连 today 都不拉（换设备后由 boot 同步恢复标记）。
    if (getDailyQuizOptOut()) return;
    fetchTraitQuizToday().then((today) => {
      // 无题（评满且无已生效公告变动）/ 当日已答 → 整窗不出现。
      if (!today?.trait || today.answered) return;
      setQuiz(today);
      setPhase('trait');
    });
  }, []);

  /** 跳过/关闭：持久化当日日期（当日刷新/重开不再弹）+ 收起窗口。 */
  const close = () => {
    markSkippedToday();
    setPhase(null);
  };

  const submit = async () => {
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
      setPhase(null);
    } catch {
      toast(t('trait_quiz_submit_failed'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  if (phase !== 'trait' || !quiz?.trait) return null;

  return (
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
        <div style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>{t('trait_quiz_title')}</div>
        <div style={{ fontSize: 13, color: colors.textSecondary, marginTop: 4, lineHeight: 1.6 }}>
          {t('trait_quiz_sub', { amount: quiz.reward_coins })}
        </div>
        <TraitObjectivityNote />
        <TraitQuizCard
          name={quiz.trait.name}
          description={quiz.trait.description}
          rep={quiz.trait.representative_pet}
          isSpoiler={(quiz.trait as { is_spoiler?: boolean }).is_spoiler ?? false}
        />
        <TraitTierOptions
          labels={quiz.tier_labels}
          selected={selected}
          onSelect={setSelected}
          testidPrefix="trait_quiz_tier"
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: spacing.md }}>
          <button
            onClick={close}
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
            onClick={() => void submit()}
            disabled={selected == null || submitting}
            style={{
              flex: 1,
              background: selected == null || submitting ? 'rgba(0,0,0,0.10)' : colors.primary, /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
              color: selected == null || submitting ? colors.textSecondary : '#FFFFFF',
              border: 'none',
              borderRadius: borderRadius.lg,
              padding: 12,
              fontSize: 15,
              fontWeight: 700,
              cursor: selected == null || submitting ? 'default' : 'pointer',
            }}
          >
            {t('trait_quiz_submit')}
          </button>
        </div>
      </div>
    </div>
  );
}
