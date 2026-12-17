/**
 * 对局公开分享页（ADR-493 D5 / P4）：`/s/battle/:token`
 *
 * 匿名只读：不登录、无写操作；数据来自服务端脱敏快照 `battle_share/v1`
 * （已剥账号/昵称/battle_uid 等关联键；review 为 AI 推断并显式标注）。
 * 404 = 不存在或已撤销；410 = 已过期（均显示明确空态，不伪造内容）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-019（缺失/错误显式不伪造）、L2-018（令牌）
 */
import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, HarmonyCard } from '@loyshowdown/shared-ui';
import type { BattleDigest, BattleDigestTeamPet } from '../core/battleDigest';
import type { BattleReview } from '../core/battleReview';
import { battleShareHighlightsOf } from '../components/share/battleShareCanvas';
import { fetchBattleShare } from '../api/battleSummaryApi';

interface PublicShareSnapshot {
  schema: string;
  created_at: string;
  expires_at: string;
  hide_names: boolean;
  digest: BattleDigest;
  review: BattleReview | null;
  frames: unknown[] | null;
  frames_omitted?: boolean;
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; reason: 'not_found' | 'expired' | 'failed' }
  | { kind: 'ready'; snapshot: PublicShareSnapshot };

export default function PublicBattleSharePage() {
  const { token } = useParams<{ token: string }>();
  const { t } = useTranslation();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    let alive = true;
    setState({ kind: 'loading' });
    if (!token) {
      setState({ kind: 'error', reason: 'not_found' });
      return () => { alive = false; };
    }
    void (async () => {
      try {
        const data = (await fetchBattleShare(token)) as unknown as PublicShareSnapshot;
        if (!alive) return;
        if (!data || data.schema !== 'battle_share/v1' || !data.digest) {
          setState({ kind: 'error', reason: 'failed' });
          return;
        }
        setState({ kind: 'ready', snapshot: data });
      } catch (e) {
        if (!alive) return;
        const status = (e as { response?: { status?: number } })?.response?.status;
        if (status === 404) setState({ kind: 'error', reason: 'not_found' });
        else if (status === 410) setState({ kind: 'error', reason: 'expired' });
        else setState({ kind: 'error', reason: 'failed' });
      }
    })();
    return () => { alive = false; };
  }, [token]);

  if (state.kind === 'loading') {
    return (
      <div data-testid="public_battle_share" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary }}>
        {t('public_battle_share_loading')}
      </div>
    );
  }
  if (state.kind === 'error') {
    const msgKey =
      state.reason === 'not_found'
        ? 'public_battle_share_not_found'
        : state.reason === 'expired'
          ? 'public_battle_share_expired'
          : 'public_battle_share_failed';
    return (
      <div data-testid="public_battle_share_error" style={{ padding: spacing.xl, textAlign: 'center' }}>
        <div style={{ fontSize: 16, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
          {t('public_battle_share_title')}
        </div>
        <div style={{ fontSize: 13, color: colors.textSecondary }}>{t(msgKey)}</div>
        <div style={{ marginTop: spacing.lg }}>
          <Link to="/" style={{ color: colors.primary, fontSize: 13 }}>{t('public_battle_share_home')}</Link>
        </div>
      </div>
    );
  }

  const { snapshot } = state;
  const digest = snapshot.digest;
  const review = snapshot.review;
  const highlights = battleShareHighlightsOf(digest, review);
  const resultLabel =
    digest.result === 'win'
      ? t('battle_result_win')
      : digest.result === 'loss'
        ? t('battle_result_lose')
        : t('battle_result_unknown');
  const resultColor =
    digest.result === 'win' ? colors.success : digest.result === 'loss' ? colors.error : colors.textTertiary;

  return (
    <div data-testid="public_battle_share" style={{ maxWidth: 720, margin: '0 auto', padding: spacing.lg }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 20, fontWeight: 700, color: colors.text }}>{t('public_battle_share_title')}</span>
        <span
          style={{
            padding: '3px 10px',
            borderRadius: borderRadius.round,
            background: `${resultColor}26`,
            color: resultColor,
            fontSize: 12,
            fontWeight: 700,
          }}
        >
          {resultLabel}
        </span>
        <span style={{ fontSize: 12, color: colors.textSecondary }}>
          {t('public_battle_share_rounds_count', { n: digest.total_turns })}
          {digest.duration_s !== null ? ` · ${t('public_battle_share_seconds', { n: digest.duration_s })}` : ''}
          {digest.battle_ref.match_type ? ` · ${digest.battle_ref.match_type}` : ''}
        </span>
      </div>

      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ padding: spacing.md }}>
          <SectionTitle text={t('public_battle_share_lineups')} />
          <TeamLine label={t('public_battle_share_my_team')} team={digest.teams.my} order={digest.appearance_order.my} basis={digest.appearance_order.basis} />
          <TeamLine label={t('public_battle_share_opp_team')} team={digest.teams.opp} order={digest.appearance_order.opp} basis={digest.appearance_order.basis} />
        </div>
      </HarmonyCard>

      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ padding: spacing.md }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: spacing.sm }}>
            <SectionTitle text={t('public_battle_share_highlights')} />
            <span style={{ flex: 1 }} />
            <span
              data-testid="public_battle_share_source"
              style={{
                fontSize: 10,
                padding: '1px 6px',
                borderRadius: borderRadius.round,
                background: colors.primarySoft,
                color: colors.primary,
              }}
            >
              {highlights.source === 'ai' ? t('replay_summary_inferred_badge') : t('public_battle_share_deterministic')}
            </span>
          </div>
          <div style={{ fontSize: 14, fontWeight: 600, color: colors.text, marginBottom: 4 }}>{highlights.headline}</div>
          {highlights.bullets.map((b, i) => (
            <div key={`hl-${i}`} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, padding: '2px 0' }}>
              {b.evidence?.[0]?.turn != null && (
                <span style={{ fontSize: 10, fontWeight: 600, color: colors.primary, background: colors.primarySoft, borderRadius: borderRadius.sm, padding: '1px 5px', flexShrink: 0 }}>
                  R{b.evidence[0].turn}
                </span>
              )}
              <span style={{ fontSize: 13, color: colors.text, lineHeight: 1.6 }}>{b.text}</span>
            </div>
          ))}
          {review?.summary.one_liner && (
            <div style={{ marginTop: 6, fontSize: 12, color: colors.textSecondary, lineHeight: 1.6 }}>
              {review.summary.one_liner}
              {review.summary.win_condition ? `（${review.summary.win_condition}）` : ''}
            </div>
          )}
        </div>
      </HarmonyCard>

      {review && review.summary.key_rounds.length > 0 && (
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <div style={{ padding: spacing.md }}>
            <SectionTitle text={t('replay_summary_key_rounds')} />
            {review.summary.key_rounds.map((kr, i) => (
              <div key={`kr-${i}`} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, padding: '2px 0' }}>
                <span style={{ fontSize: 10, fontWeight: 600, color: colors.primary, background: colors.primarySoft, borderRadius: borderRadius.sm, padding: '1px 5px', flexShrink: 0 }}>
                  R{kr.turn}
                </span>
                <span style={{ fontSize: 12, color: colors.text, lineHeight: 1.6 }}>{kr.reason}</span>
              </div>
            ))}
          </div>
        </HarmonyCard>
      )}

      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ padding: spacing.md }}>
          <SectionTitle text={t('public_battle_share_rounds')} />
          {digest.rounds.length === 0 ? (
            <div style={{ fontSize: 12, color: colors.textTertiary }}>—</div>
          ) : (
            digest.rounds.map((r) => (
              <div key={`r-${r.turn}`} style={{ padding: '4px 0', borderTop: `1px dashed ${colors.border}` }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: colors.textSecondary, marginRight: 6 }}>R{r.turn}</span>
                <span style={{ fontSize: 12, color: colors.text, lineHeight: 1.7 }}>
                  {r.actions.length > 0
                    ? r.actions.map((a) => a.text).filter(Boolean).join('；')
                    : r.deaths.length > 0
                      ? r.deaths.map((d) => `${d.side === 'my' ? t('public_battle_share_my_team') : t('public_battle_share_opp_team')} ${d.name} ${t('public_battle_share_fainted')}`).join('；')
                      : '—'}
                </span>
              </div>
            ))
          )}
        </div>
      </HarmonyCard>

      {review && (
        <div style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.6, marginBottom: spacing.md }}>
          {t('public_battle_share_ai_hint')}
          {review.generator?.model ? ` (${review.generator.model})` : ''}
        </div>
      )}

      <div style={{ textAlign: 'center', fontSize: 12, color: colors.textTertiary, padding: `${spacing.md} 0` }}>
        {t('public_battle_share_powered')}
      </div>
    </div>
  );
}

function SectionTitle({ text }: { text: string }) {
  return <div style={{ fontSize: 13, fontWeight: 700, color: colors.text, marginBottom: 6 }}>{text}</div>;
}

function TeamLine({
  label,
  team,
  order,
  basis,
}: {
  label: string;
  team: BattleDigestTeamPet[];
  order: string[];
  basis: BattleDigest['appearance_order']['basis'];
}) {
  const { t } = useTranslation();
  return (
    <div style={{ marginBottom: spacing.sm }}>
      <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>
        {label}
        {basis !== 'none' && order.length > 0 ? ` · ${t('public_battle_share_actual_order')}：${order.join(' → ')}` : ''}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {team.length === 0 && <span style={{ fontSize: 12, color: colors.textTertiary }}>—</span>}
        {team.map((pet) => {
          const unplayed = pet.appeared === false;
          return (
            <span
              key={`${pet.slot}-${pet.name}`}
              style={{
                fontSize: 12,
                padding: '3px 8px',
                borderRadius: borderRadius.sm,
                border: `1px solid ${unplayed ? colors.border : colors.primarySoft}`,
                background: unplayed ? colors.surfaceSecondary : colors.surface,
                color: unplayed ? colors.textTertiary : colors.text,
              }}
            >
              {pet.name}
              {unplayed ? `（${t('public_battle_share_unplayed')}）` : ''}
            </span>
          );
        })}
      </div>
    </div>
  );
}
