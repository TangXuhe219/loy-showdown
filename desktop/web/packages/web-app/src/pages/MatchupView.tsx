/**
 * DataHub 精灵对位胜率查询视图（ADR-060 v1.9 遗留处理 · meta 天敌榜查询形态）。
 *
 * 选一只精灵 → 拉 `/analytics/matchups?pet_name=X` → 按「天敌优先」（该精灵胜率升序，
 * 打谁最输=谁克它）或「克制优先」（降序）排列表格。数据源 = 实战对位矩阵
 * （matchup_matrix，min_samples=5 服务端已滤），L1-018/L1-016 单一真相源。
 *
 * 合规：L1-003（UI 仅渲染）/ L2-005（const 优先）；本组件自带数据拉取
 * （页面私有数据域，与 EvaluationRankingView 同型的独立板块）。
 */
import { useEffect, useMemo, useState } from 'react';
import { colors, spacing, HarmonyCard, borderRadius } from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';
import { analyticsApi, type MatchupEntry, type PetUsageEntry, type PetUsageMeta } from '../api/analytics';
import { DataProvenanceBar } from '../components/DataProvenanceBar';

export interface MatchupViewProps {
  /** ADR-303 D2：对位随数据页时间筛选（此前恒赛季窗口）。 */
  timeRange?: 'season' | '7d' | '30d';
  /** 候选精灵（页面已加载的使用率榜，做选择器数据源） */
  pets: PetUsageEntry[];
  seasonId: number | null;
}

export function MatchupView({ pets, seasonId, timeRange }: MatchupViewProps) {
  const { t } = useTranslation();
  const [petName, setPetName] = useState('');
  const [entries, setEntries] = useState<MatchupEntry[] | null>(null);
  /** ADR-303 D2：对位窗口元数据（信息条）。 */
  const [provenance, setProvenance] = useState<PetUsageMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [nemesisFirst, setNemesisFirst] = useState(true);

  // 默认选使用率最高的精灵（pets 按使用率降序到达）
  useEffect(() => {
    if (!petName && pets.length > 0) setPetName(pets[0].pet_name);
  }, [pets, petName]);

  useEffect(() => {
    if (!petName) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    analyticsApi
      .getMatchups(petName, { seasonId: seasonId ?? undefined, timeRange, limit: 200 })
      .then(({ entries: list, meta }) => {
        if (cancelled) return;
        setEntries(list);
        setProvenance(meta);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setProvenance(null);
        if (cancelled) return;
        setFailed(true);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [petName, seasonId, timeRange]);

  const sorted = useMemo(() => {
    if (!entries) return [];
    const rate = (e: (typeof entries)[number]) => e.win_rate_player ?? e.win_rate;
    return [...entries].sort((a, b) => (nemesisFirst ? rate(a) - rate(b) : rate(b) - rate(a)));
  }, [entries, nemesisFirst]);

  return (
    <HarmonyCard style={{ marginBottom: spacing.md }}>
      <div data-testid="matchup_view" style={{ padding: spacing.md }}>
        {/* ADR-176 修订：公开对位 = 真实对局（pvp_frames），胜率为玩家口径。 */}
        <div style={{ fontSize: 11, color: colors.textTertiary, marginBottom: spacing.sm }}>
          {t('data_hub_dataset_pvp_frames')} · {t('data_hub_winrate_player_note')}
        </div>
        {/* 选择行：精灵下拉 + 排序切换 */}
        <div style={{ display: 'flex', gap: spacing.sm, alignItems: 'center', flexWrap: 'wrap', marginBottom: spacing.sm }}>
          <select
            data-testid="matchup_pet_select"
            value={petName}
            onChange={(e) => setPetName(e.target.value)}
            style={{
              padding: '6px 10px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`,
              background: colors.surface, color: colors.text, fontSize: 13, maxWidth: 220,
            }}
          >
            {pets.map((p) => (
              <option key={p.pet_name} value={p.pet_name}>{p.pet_name}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setNemesisFirst((v) => !v)}
            style={{
              padding: '6px 10px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`,
              background: colors.surfaceSecondary, color: colors.textSecondary, fontSize: 12, cursor: 'pointer',
            }}
          >
            {nemesisFirst ? t('data_hub_matchup_nemesis_first') : t('data_hub_matchup_beaten_first')}
          </button>
          {loading && <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('data_hub_loading')}</span>}
        </div>

        {failed ? (
          <div style={{ padding: spacing.lg, textAlign: 'center', color: colors.textTertiary, fontSize: 13 }}>
            {t('data_hub_matchup_failed')}
          </div>
        ) : !loading && sorted.length === 0 ? (
          <div style={{ padding: spacing.lg, textAlign: 'center', color: colors.textTertiary, fontSize: 13 }}>
            {t('data_hub_matchup_empty')}
          </div>
        ) : (
          <table data-testid="matchup_table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ color: colors.textTertiary, fontSize: 12 }}>
                <th style={{ textAlign: 'left', padding: '6px 8px' }}>#</th>
                <th style={{ textAlign: 'left', padding: '6px 8px' }}>{t('data_hub_matchup_col_opponent')}</th>
                <th style={{ textAlign: 'right', padding: '6px 8px' }}>{t('data_hub_matchup_col_matches')}</th>
                <th style={{ textAlign: 'right', padding: '6px 8px' }}>{t('data_hub_matchup_col_win_rate')}</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((m, i) => {
                // ADR-176 修订：展示优先玩家口径胜率；判定局/账号不足显示「—」。
                const winSufficient = m.win_rate_sufficient !== false;
                const winRate = m.win_rate_player ?? m.win_rate;
                return (
                  <tr key={m.opponent_name} style={{ borderTop: `1px solid ${colors.border}` }}>
                    <td style={{ padding: '6px 8px', color: colors.textTertiary }}>{i + 1}</td>
                    <td style={{ padding: '6px 8px', fontWeight: 500, color: colors.text }}>{m.opponent_name}</td>
                    <td style={{ padding: '6px 8px', textAlign: 'right', color: colors.textSecondary }}>{m.total_matches}</td>
                    <td
                      title={winSufficient ? undefined : t('data_hub_insufficient_sample_n_games', { n: m.win_rate_decided ?? m.win_count + m.loss_count })}
                      style={{
                        padding: '6px 8px',
                        textAlign: 'right',
                        fontWeight: 600,
                        color: winSufficient ? (winRate >= 0.5 ? colors.success : colors.error) : colors.textTertiary,
                      }}
                    >
                      {winSufficient ? `${(winRate * 100).toFixed(1)}%` : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {/* ADR-303 D2：对位数据来源信息条 */}
      {provenance ? (
        <DataProvenanceBar
          windowSince={provenance.window_since}
          windowUntil={provenance.window_until}
          countedGames={provenance.counted_games}
          activeUsers={provenance.active_users}
        />
      ) : null}
    </HarmonyCard>
  );
}

