/**
 * 点亮许愿瓶（ADR-566）：捐赠页情绪化计数组件。
 *
 * 实际实现效果：
 * - canvas 场景（wishBottleScene）：卡通瓶 + 糖果色圆角星，计数/标的全来自服务端；
 * - 两段式情绪链路：登记成功 → `my_pending` 驱动瓶口半透明星（待核对），
 *   管理员点亮后 `total_stars` 增量触发落星弹跳动画；
 * - 署名墙：当月点灯人昵称（服务端已滤匿名行）；翻月且当月为 0 时开屏播上月小结卡；
 * - 登记入口：未登录 → 跳 /login；可勾选署名墙匿名；409 视为已登记兜底。
 *
 * 数据流：api/wishBottle.ts（L1-005 经 API 层）→ 本组件仅渲染（L1-003）；
 * 动画状态全在场景引擎内，逐帧不触发 React 重建（L1-011）。
 *
 * ✅ 符合 L1-003/005/007（文案走 i18n、样式走 shared-ui 令牌）、L2-008、L2-018
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  colors,
  spacing,
  typography,
  HarmonyCard,
  useToast,
  borderRadius,
} from '@loyshowdown/shared-ui';
import { useAuthStore } from '../../stores/authStore';
import { usePrefersReducedMotion } from '../battle/motion/usePrefersReducedMotion';
import { wishBottleApi, type WishSummary } from '../../api/wishBottle';
import {
  createWishBottleScene,
  type SceneLabels,
  type WishBottleScene,
} from './wishBottleScene';

/** 上月小结卡展示时长（ms） */
const SUMMARY_CARD_MS = 4000;

interface SummaryCardData {
  month: string;
  stars: number;
  lighters: number;
  pct: number;
}

export default function WishBottle() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const account = useAuthStore((s) => s.account);
  const reducedMotion = usePrefersReducedMotion();

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<WishBottleScene | null>(null);
  const summaryRef = useRef<WishSummary | null>(null);
  const syncedOnceRef = useRef(false);
  const summaryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [summary, setSummary] = useState<WishSummary | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [summaryCard, setSummaryCard] = useState<SummaryCardData | null>(null);

  /** 画布文案（i18n 注入；语言切换时 setLabels 热更新，不重建场景） */
  const labels = useMemo<SceneLabels>(
    () => ({
      cost: t('support_wish_cost_label'),
      costTarget: (n: number) => t('support_wish_cost_target', { n }),
      pending: t('support_wish_pending'),
    }),
    [t],
  );
  const labelsRef = useRef(labels);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      setSummary(await wishBottleApi.summary());
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 语言 → 画布文案热更新
  useEffect(() => {
    labelsRef.current = labels;
    sceneRef.current?.setLabels(labels);
  }, [labels]);

  // 场景生命周期（reduced-motion 变化时重建并回灌最新数据）
  useEffect(() => {
    if (!canvasRef.current) return;
    const scene = createWishBottleScene(canvasRef.current, reducedMotion, labelsRef.current);
    sceneRef.current = scene;
    const s = summaryRef.current;
    if (s) {
      scene.setTarget(s.target_stars || 120);
      scene.setTotal(s.total_stars, syncedOnceRef.current);
      scene.setPending(s.my_pending === true);
    }
    return () => {
      scene.destroy();
      sceneRef.current = null;
    };
  }, [reducedMotion]);

  // 数据 → 场景同步（首载直灌；其后差值走落星动画）
  useEffect(() => {
    if (!summary) return;
    summaryRef.current = summary;
    const scene = sceneRef.current;
    if (scene) {
      scene.setTarget(summary.target_stars || 120);
      scene.setTotal(summary.total_stars, syncedOnceRef.current);
      scene.setPending(summary.my_pending === true);
    }
    if (!syncedOnceRef.current) {
      syncedOnceRef.current = true;
      // 翻月小结：上月有星且当月为 0 → 开屏播上月小结卡
      const prev = summary.prev_month;
      if (prev && prev.total_stars > 0 && summary.total_stars === 0) {
        setSummaryCard({
          month: prev.month,
          stars: prev.total_stars,
          lighters: prev.lighter_count,
          pct:
            summary.target_stars > 0
              ? Math.min(199, Math.round((prev.total_stars / summary.target_stars) * 100))
              : 0,
        });
        if (summaryTimerRef.current) clearTimeout(summaryTimerRef.current);
        summaryTimerRef.current = setTimeout(() => setSummaryCard(null), SUMMARY_CARD_MS);
      }
    }
  }, [summary]);

  useEffect(
    () => () => {
      if (summaryTimerRef.current) clearTimeout(summaryTimerRef.current);
    },
    [],
  );

  const pct =
    summary && summary.target_stars > 0
      ? Math.min(199, Math.round((summary.total_stars / summary.target_stars) * 100))
      : 0;
  const covered =
    !!summary && summary.target_stars > 0 && summary.total_stars >= summary.target_stars;
  const statusText = summary
    ? t('support_wish_status', {
        lighters: summary.lighter_count,
        stars: summary.total_stars,
        pct,
      })
    : '';

  const handleRegister = async () => {
    if (!account) {
      navigate('/login');
      return;
    }
    if (registering || summary?.my_pending) return;
    setRegistering(true);
    try {
      await wishBottleApi.register(anonymous);
      setSummary((prev) => (prev ? { ...prev, my_pending: true } : prev));
      toast(t('support_wish_register_success'), 'success');
    } catch (e) {
      const status = (e as { response?: { status?: number } })?.response?.status;
      if (status === 409) {
        // 并发下已登记（服务端唯一索引兜底）→ 按已登记处理
        setSummary((prev) => (prev ? { ...prev, my_pending: true } : prev));
        toast(t('support_wish_register_success'), 'success');
      } else {
        toast(t('support_wish_register_error'), 'error');
      }
    } finally {
      setRegistering(false);
    }
  };

  return (
    <div style={{ marginBottom: spacing.xl }}>
      <div
        style={{
          ...typography.caption,
          color: colors.textTertiary,
          marginBottom: spacing.xs,
        }}
      >
        {t('support_wish_title')}
      </div>
      <HarmonyCard padding="16px" style={{ textAlign: 'center' }}>
        <div
          style={{
            ...typography.caption,
            color: colors.textSecondary,
            marginBottom: spacing.sm,
          }}
        >
          {t('support_wish_subtitle')}
        </div>

        {/* 场景画布（夜色恒定， artwork 配色在场景模块内） */}
        <div
          style={{
            position: 'relative',
            borderRadius: borderRadius.lg,
            overflow: 'hidden',
            background: '#1b2140',
          }}
        >
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={statusText || t('support_wish_title')}
            data-testid="wish_bottle_canvas"
            style={{ display: 'block', width: '100%', height: 'auto' }}
          />
          {covered && (
            <div
              style={{
                position: 'absolute',
                top: 8,
                right: 10,
                background: 'linear-gradient(135deg,#ffd76e,#ffb545)',
                color: '#4a3410',
                fontSize: 12,
                fontWeight: 500,
                padding: '5px 12px',
                borderRadius: 999,
                fontFamily: "'ZCOOL KuaiLe','Noto Sans SC',sans-serif",
              }}
            >
              {t('support_wish_badge')}
            </div>
          )}
          {summaryCard && (
            <div
              style={{
                position: 'absolute',
                left: 24,
                right: 24,
                bottom: 38,
                background: 'rgba(20,24,48,0.92)',
                color: '#ffe9b8',
                borderRadius: 14,
                padding: '12px 14px',
                fontSize: 13,
                lineHeight: 1.5,
              }}
            >
              <div
                style={{
                  fontFamily: "'ZCOOL KuaiLe','Noto Sans SC',sans-serif",
                  fontSize: 14,
                  marginBottom: 3,
                }}
              >
                {t('support_wish_summary_title', { month: summaryCard.month })}
              </div>
              <div>
                {t('support_wish_summary_body', {
                  stars: summaryCard.stars,
                  lighters: summaryCard.lighters,
                  pct: summaryCard.pct,
                })}
              </div>
            </div>
          )}
        </div>

        {/* 状态行 / 加载错误 */}
        {loadError ? (
          <div style={{ marginTop: spacing.sm }}>
            <div style={{ ...typography.caption, color: colors.error, marginBottom: spacing.xs }}>
              {t('support_wish_error')}
            </div>
            <button
              type="button"
              onClick={() => void load()}
              style={{
                background: colors.surfaceSecondary,
                color: colors.text,
                border: `1px solid ${colors.border}`,
                borderRadius: borderRadius.md,
                padding: '6px 16px',
                ...typography.bodySmall,
                cursor: 'pointer',
              }}
            >
              {t('support_wish_retry')}
            </button>
          </div>
        ) : (
          statusText && (
            <div
              style={{
                ...typography.caption,
                color: colors.textSecondary,
                marginTop: spacing.sm,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {statusText}
            </div>
          )
        )}

        {/* 登记入口（两段式第一段） */}
        <div style={{ marginTop: spacing.md }}>
          {summary?.my_pending ? (
            <div
              data-testid="wish_registered_pill"
              style={{
                display: 'inline-block',
                background: colors.primarySoft,
                color: colors.primary,
                borderRadius: 999,
                padding: '7px 16px',
                ...typography.bodySmall,
                fontWeight: 500,
              }}
            >
              {t('support_wish_registered')}
            </div>
          ) : (
            <div
              style={{
                display: 'flex',
                gap: spacing.md,
                alignItems: 'center',
                justifyContent: 'center',
                flexWrap: 'wrap',
              }}
            >
              <label
                style={{
                  display: 'flex',
                  gap: 6,
                  alignItems: 'center',
                  ...typography.caption,
                  color: colors.textSecondary,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={anonymous}
                  onChange={(e) => setAnonymous(e.target.checked)}
                  style={{ cursor: 'pointer' }}
                />
                {t('support_wish_anonymous')}
              </label>
              <button
                type="button"
                data-testid="wish_register_btn"
                onClick={() => void handleRegister()}
                disabled={registering || !summary}
                style={{
                  background: colors.primary,
                  color: colors.onPrimary,
                  border: 'none',
                  borderRadius: borderRadius.md,
                  padding: '8px 20px',
                  ...typography.bodySmall,
                  fontWeight: 500,
                  cursor: registering ? 'default' : 'pointer',
                  opacity: registering || !summary ? 0.6 : 1,
                }}
              >
                {t('support_wish_register')}
              </button>
            </div>
          )}
        </div>

        {/* 署名墙（服务端已滤匿名行） */}
        {summary && summary.lighters.length > 0 && (
          <div style={{ marginTop: spacing.md }}>
            <div style={{ ...typography.caption, color: colors.textTertiary, marginBottom: spacing.xs }}>
              {t('support_wish_wall_title')}
            </div>
            <div
              data-testid="wish_wall"
              style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'center' }}
            >
              {summary.lighters.map((l) => (
                <span
                  key={l.nickname}
                  style={{
                    background: colors.surfaceSecondary,
                    color: colors.text,
                    borderRadius: 999,
                    padding: '3px 10px',
                    ...typography.caption,
                  }}
                >
                  {l.nickname}
                </span>
              ))}
            </div>
          </div>
        )}
        {summary && summary.lighters.length === 0 && summary.total_stars === 0 && (
          <div
            style={{
              ...typography.caption,
              color: colors.textTertiary,
              marginTop: spacing.md,
            }}
          >
            {t('support_wish_wall_empty')}
          </div>
        )}

        {/* 自愿声明（ADR-566 D5 固定包含） */}
        <div
          style={{
            ...typography.caption,
            color: colors.textTertiary,
            marginTop: spacing.md,
          }}
        >
          {t('support_wish_disclaimer')}
        </div>
      </HarmonyCard>
    </div>
  );
}
