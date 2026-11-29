/**
 * 连续评价刷卡弹窗（快速评价 · anki 式，社区评级搜索栏入口）
 *
 * 交互（用户 2026-10-13 拍板口径）：像刷 anki 卡片——出一张特性卡，点五档之一
 * 即提交并弹下一张；无提交/跳过按钮，仅五档评价 + 右上角 × 关闭。出卡顺序 =
 * 未评价优先（段内爆料 → 最近变动 → 票少，2026-11-05 拍板）→ 我的票比公告旧的
 * （needs_recheck，服务端回填，跨会话续刷）。
 *
 * 发币（2026-10-13 晚间修订：**批量结算**，用户拍板「不要即时，一批评价完了一次
 * 发放」）：刷卡过程不即时入账——PUT 回 first_rating 供本弹窗计数；完成态调
 * POST flash-settle 一次性结算并展示「本次共评价 N 个，获得 X 洛奕币」（X 为
 * 服务端真值，可能含此前退出/断网遗留的待结算）；中途退出时对已评部分 fire
 * 一次结算（失败静默——遗留自动留存，下次进入刷卡结算时兜底补发）。
 * 提交失败 toast 并停留当前卡可重点。卡片与五档选项复用 TraitQuizParts
 * （与每日问答弹窗同视觉）。
 * ✅ 符合 L1-003（仅渲染）、L1-005（数据经 traitQuizApi）、L1-007/008（令牌取值）
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, useToast, borderRadius } from '@loyshowdown/shared-ui';
import {
  postTraitFlashSettle,
  putTraitRating,
  type TraitFlashSettleResult,
  type TraitRatingRow,
  type TraitTierLabel,
} from '../api/traitQuiz';
import { TraitQuizCard, TraitObjectivityNote, TraitTierOptions } from './TraitQuizParts';
import { beginImmersiveSession, endImmersiveSession } from '../utils/immersiveSession';
import { buildFlashQueue, flashDone } from './traitRatingFlash';

/** 批量结算的三态：未决（结算中）/ 已入账 / 失败（遗留留存，下次兜底）。 */
type SettleState =
  | { kind: 'pending' }
  | { kind: 'done'; result: TraitFlashSettleResult }
  | { kind: 'failed' };

export default function TraitRatingFlashDialog(props: {
  rows: TraitRatingRow[];
  labels: TraitTierLabel[];
  onClose: () => void;
  /** 提交成功回写（与列表改票同一字段集，父层更新行数据）。 */
  onVoted: (traitName: string, result: {
    my_tier: number;
    distribution?: TraitRatingRow['distribution'];
    total_votes: number;
    consensus_tier?: number | null;
    results_hidden?: boolean;
    changed_at?: string | null;
    needs_recheck?: boolean;
  }) => void;
}) {
  const { t } = useTranslation();

  // 沉浸会话（2026-10-14）：弹窗打开期间抑制全局干扰（新版本提示条）。
  useEffect(() => {
    beginImmersiveSession();
    return () => endImmersiveSession();
  }, []);
  const { toast } = useToast();
  const [queue] = useState<string[]>(() => buildFlashQueue(props.rows).names);
  const [index, setIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  /** 本次会话首评计数（PUT first_rating 累计——奖励在完成/退出时批量结算）。 */
  const [firstCount, setFirstCount] = useState(0);
  const [settle, setSettle] = useState<SettleState>({ kind: 'pending' });
  const settleFired = useRef(false);

  const row = props.rows.find((r) => r.trait_name === queue[index]) ?? null;
  const done = flashDone(index, queue);

  /** 批量结算（幂等防重入）：fire 版供退出兜底（失败静默，遗留下次补）。 */
  const runSettle = (silent: boolean) => {
    if (settleFired.current) return;
    settleFired.current = true;
    postTraitFlashSettle()
      .then((result) => {
        setSettle({ kind: 'done', result });
        if (result.awarded > 0) {
          toast(t('trait_rating_flash_settled_toast', { amount: result.awarded }), 'success');
        }
      })
      .catch(() => {
        setSettle({ kind: 'failed' });
        if (!silent) toast(t('trait_rating_flash_settle_failed'), 'error');
      });
  };

  // 完成态触发结算（一次）。
  useEffect(() => {
    if (done) runSettle(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);

  const submitTier = async (tier: number) => {
    if (submitting || !row) return;
    setSubmitting(true);
    try {
      const result = await putTraitRating(row.trait_name, tier);
      props.onVoted(row.trait_name, result);
      if (result.first_rating) {
        setFirstCount((n) => n + 1);
      }
      setIndex((i) => i + 1);
    } catch {
      toast(t('trait_rating_vote_failed'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  /** 退出：已评过首评且未结算 → fire 结算兜底（失败静默，pending 自动留存下次补）。 */
  const handleClose = () => {
    if (firstCount > 0) runSettle(true);
    props.onClose();
  };

  return (
    <div
      data-testid="trait_flash_dialog"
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ fontSize: 18, fontWeight: 700, color: colors.text, flex: 1 }}>
            {t('trait_rating_flash_title')}
          </div>
          {!done ? (
            <span data-testid="trait_flash_remaining" style={{ fontSize: 12, color: colors.textSecondary }}>
              {t('trait_rating_flash_remaining', { count: queue.length - index })}
            </span>
          ) : null}
          <button
            data-testid="trait_flash_exit"
            onClick={handleClose}
            aria-label={t('trait_rating_flash_close')}
            style={{
              border: 'none',
              background: 'transparent',
              color: colors.textSecondary,
              fontSize: 20,
              lineHeight: 1,
              cursor: 'pointer',
              padding: '2px 6px',
            }}
          >
            ×
          </button>
        </div>
        <div style={{ fontSize: 13, color: colors.textSecondary, marginTop: 4, lineHeight: 1.6 }}>
          {t('trait_rating_flash_sub')}
        </div>

        {/* 客观性常驻备注（2026-10-14 群友讨论拍板）：只评特性本身，勿掺携带精灵强度 */}
        <TraitObjectivityNote />

        {done ? (
          <div
            data-testid="trait_flash_done"
            style={{
              background: colors.background,
              borderRadius: borderRadius.xl,
              padding: `${spacing.xl}px ${spacing.md}px`,
              margin: `${spacing.md}px 0`,
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: 30 }}>🎉</div>
            <div style={{ fontSize: 15, fontWeight: 700, color: colors.text, marginTop: 6, lineHeight: 1.6 }}>
              {t('trait_rating_flash_done_title')}
            </div>
            {settle.kind === 'done' && settle.result.awarded > 0 ? (
              <div
                data-testid="trait_flash_earned"
                style={{
                  display: 'inline-block',
                  fontSize: 13,
                  fontWeight: 700,
                  color: colors.primary,
                  background: 'tint(colors.primary, 14)',
                  borderRadius: borderRadius.round,
                  padding: '3px 12px',
                  marginTop: 8,
                }}
              >
                {t('trait_rating_flash_earned', { count: firstCount, amount: settle.result.awarded })}
              </div>
            ) : settle.kind === 'done' ? (
              <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4, lineHeight: 1.6 }}>
                {t('trait_rating_flash_done_no_reward')}
              </div>
            ) : settle.kind === 'failed' ? (
              <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4, lineHeight: 1.6 }}>
                {t('trait_rating_flash_settle_failed')}
              </div>
            ) : null}
          </div>
        ) : (
          <>
            {/* 特性卡：名称 + 官方描述 + 代表精灵（TraitQuizParts 共享，与每日问答同视觉） */}
            <TraitQuizCard
              name={row?.trait_name ?? ''}
              description={row?.description ?? ''}
              rep={row?.representative_pet ?? null}
              isSpoiler={row?.is_spoiler ?? false}
            />

            {/* 五档选项：点档即提交并弹下一张；回退卡的当前档显示为选中态 */}
            <TraitTierOptions
              labels={props.labels}
              selected={row?.my_tier ?? null}
              onSelect={submitTier}
              testidPrefix="trait_flash_tier"
              disabled={submitting}
            />

            {/* 上一张（2026-10-14 用户拍板）：点错档可回退重评——服务端改票语义
                以最后为准（不重复发币，pending 标记不变），重评点档即前进。 */}
            {index > 0 ? (
              <div style={{ display: 'flex', justifyContent: 'center', marginTop: spacing.md }}>
                <button
                  data-testid="trait_flash_prev"
                  onClick={() => setIndex((i) => Math.max(0, i - 1))}
                  disabled={submitting}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: colors.textSecondary,
                    fontSize: 13,
                    cursor: 'pointer',
                    padding: '8px 16px',
                  }}
                >
                  ← {t('trait_rating_flash_prev')}
                </button>
              </div>
            ) : null}
          </>
        )}

        {done ? (
          <>
          {/* 完成态也允许回退重评最后几张（改票幂等，重评后再完成时 settle 0 币无害） */}
          {queue.length > 0 ? (
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 6 }}>
              <button
                data-testid="trait_flash_prev_done"
                onClick={() => setIndex(queue.length - 1)}
                style={{
                  border: 'none', background: 'transparent',
                  color: colors.textSecondary, fontSize: 12,
                  cursor: 'pointer', padding: '4px 12px',
                }}
              >
                ← {t('trait_rating_flash_prev')}
              </button>
            </div>
          ) : null}
          <button
            data-testid="trait_flash_close"
            onClick={handleClose}
            style={{
              width: '100%',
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
            {t('trait_rating_flash_close')}
          </button>
          </>
        ) : null}
      </div>
    </div>
  );
}
