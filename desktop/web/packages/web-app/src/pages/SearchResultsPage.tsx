/**
 * 统一搜索结果页（/search?q=）——2026-11-22 首页 IA 重排 v2 拍板落码。
 *
 * 首页单一搜索框「查看全部结果 ›」的落点（样稿定稿：分组结果页，不再走 /tools?q=）。
 * 四分区全量分组展示（精灵 / 技能 / 名词 / 队伍），行组件与首页下拉共用
 * （`components/home/SearchResultRows`，L2-011），搜索语义 = `data/homeSearch` 单一实现。
 */
import { useEffect, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, EmptyState, HarmonyCard } from '@loyshowdown/shared-ui';
import { searchHomeAll, EMPTY_HOME_SEARCH, type HomeSearchResults } from '../data/homeSearch';
import { PetHitRow, SkillHitRow, TermHitRow, TeamHitRow, SearchGroupLabel } from '../components/home/SearchResultRows';

export default function SearchResultsPage(): React.ReactElement {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const q = (params.get('q') ?? '').trim();
  const [results, setResults] = useState<HomeSearchResults>(EMPTY_HOME_SEARCH);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!q) {
      setResults(EMPTY_HOME_SEARCH);
      setLoading(false);
      return;
    }
    setLoading(true);
    let cancelled = false;
    void searchHomeAll(q).then((res) => {
      if (!cancelled) {
        setResults(res);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [q]);

  const total = results.pets.length + results.skills.length + results.terms.length + results.teams.length;

  return (
    <div style={{ padding: spacing.xl, maxWidth: 720, margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: spacing.md, flexWrap: 'wrap' }}>
        <h1 style={{ ...typography.h2, color: colors.text, margin: 0 }}>
          {t('home_search_results_title')}
        </h1>
        <span style={{ ...typography.bodySmall, color: colors.textSecondary }}>
          {q ? `“${q}”` : ''}
        </span>
      </div>
      <div style={{ marginTop: spacing.lg }}>
        {loading ? (
          <HarmonyCard style={{ padding: '40px 16px' }}>
            <div style={{ textAlign: 'center', ...typography.bodySmall, color: colors.textTertiary }}>{t('loading')}</div>
          </HarmonyCard>
        ) : !q ? (
          <EmptyState
            title={t('home_search_placeholder')}
            subtitle={t('home_search_empty')}
          />
        ) : total === 0 ? (
          <EmptyState
            title={t('home_search_results_title')}
            subtitle={t('home_search_empty')}
          />
        ) : (
          <>
            {results.pets.length > 0 && (
              <section data-testid="search_group_pets" style={{ marginBottom: spacing.lg }}>
                <SearchGroupLabel>{t('home_search_group_pets')} · {results.pets.length}</SearchGroupLabel>
                {results.pets.map((hit) => (
                  <PetHitRow key={hit.familyId} hit={hit} />
                ))}
              </section>
            )}
            {results.skills.length > 0 && (
              <section data-testid="search_group_skills" style={{ marginBottom: spacing.lg }}>
                <SearchGroupLabel>{t('home_search_group_skills')} · {results.skills.length}</SearchGroupLabel>
                {results.skills.map((skill) => (
                  <SkillHitRow key={skill.id} skill={skill} />
                ))}
              </section>
            )}
            {results.terms.length > 0 && (
              <section data-testid="search_group_terms" style={{ marginBottom: spacing.lg }}>
                <SearchGroupLabel>{t('home_search_group_terms')} · {results.terms.length}</SearchGroupLabel>
                {results.terms.map((term) => (
                  <TermHitRow key={term.uid} term={term} />
                ))}
              </section>
            )}
            {results.teams.length > 0 && (
              <section data-testid="search_group_teams" style={{ marginBottom: spacing.lg }}>
                <SearchGroupLabel>{t('home_search_group_teams')} · {results.teams.length}</SearchGroupLabel>
                {results.teams.map((hit) => (
                  <TeamHitRow key={hit.team.id} hit={hit} />
                ))}
              </section>
            )}
          </>
        )}
      </div>
      <div style={{ marginTop: spacing.xl, textAlign: 'center' }}>
        <Link to="/" style={{ ...typography.bodySmall, color: colors.primary }}>
          {t('home_search_results_back')}
        </Link>
      </div>
    </div>
  );
}
