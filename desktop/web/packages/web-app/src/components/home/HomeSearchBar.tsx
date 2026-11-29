/**
 * 首页统一搜索框（精灵 / 技能 / 名词 / 队伍）——2026-11-22 首页 IA 重排 v2 拍板落码。
 *
 * 形态（样稿 home-layout-preview.html 屏①）：单输入框 + 分组下拉预览
 * （精灵 3 条 / 技能 2 条 / 名词 2 条 / 队伍 2 条）+ 底部「查看全部结果 ›」→ /search?q=；
 * 空态「没有匹配结果，试试「精灵名 / 技能名」」；下拉可 × 关闭，Esc 关闭，失焦延迟关闭。
 *
 * 2026-11-24（用户口径）：本框从「独占一整行」改为**内联进品牌行**（品牌块右侧空白处，邮件按钮左侧），
 * 省一整行纵向空间；移动端同款（品牌块固定 + 本框占满剩余宽度，故放宽 shared-ui 的 `minWidth:220`
 * 下限，否则 390 宽会横向溢出）。下拉浮层随之改口径：右对齐输入框、宽度取
 * `min(max(100%, 320px), 100vw - 96px)`（96 = 左右页内边距 20×2 + 邮件按钮 44 + 间隙 12），
 * 保证窄屏下拉不被视口裁掉、宽屏仍与输入框同宽。
 *
 * 搜索语义单一实现 = `data/homeSearch`（与 /search 结果页共用，L2-011）。
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, typography, SearchFilterBar, useWindowClass } from '@loyshowdown/shared-ui';
import { searchHomeAll, EMPTY_HOME_SEARCH, type HomeSearchResults } from '../../data/homeSearch';
import { PetHitRow, SkillHitRow, TermHitRow, TeamHitRow, SearchGroupLabel } from './SearchResultRows';

const DROPDOWN_CAPS = { pets: 3, skills: 2, terms: 2, teams: 2 };

export function HomeSearchBar(): React.ReactElement {
  const { t } = useTranslation();
  const navigate = useNavigate();
  /** 窄屏（compact <600，见 shared-ui useWindowClass）：内联进品牌行后可用宽度只剩 ~110~215px，
   *  完整占位「搜精灵 / 技能 / 名词 / 队伍」会被硬裁成半截字 ⇒ 换短占位「搜索」；
   *  600+ 仍用完整占位（不丢「能搜什么」的提示）。 */
  const windowClass = useWindowClass();
  const placeholder = windowClass === 'compact'
    ? t('home_search_placeholder_compact')
    : t('home_search_placeholder');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<HomeSearchResults>(EMPTY_HOME_SEARCH);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  // 失焦延迟关闭（给行点击留出 navigate 窗口）
  const blurTimer = useRef<number | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults(EMPTY_HOME_SEARCH);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = window.setTimeout(() => {
      void searchHomeAll(q).then((res) => {
        setResults(res);
        setSearching(false);
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  const goToResults = () => {
    const q = query.trim();
    if (!q) return;
    setOpen(false);
    navigate(`/search?q=${encodeURIComponent(q)}`);
  };

  const hasHits = results.pets.length + results.skills.length + results.terms.length + results.teams.length > 0;

  return (
    <div style={{ position: 'relative', flex: 1, minWidth: 0 }} data-testid="home_search_bar">
      <div onFocus={() => setOpen(true)} onBlur={() => {
        if (blurTimer.current) window.clearTimeout(blurTimer.current);
        blurTimer.current = window.setTimeout(() => setOpen(false), 160);
      }}>
        <SearchFilterBar
          value={query}
          placeholder={placeholder}
          clearLabel={t('search_clear')}
          onChange={(v) => {
            setQuery(v);
            setOpen(true);
          }}
          onSubmit={goToResults}
          /* 内联进品牌行：解除 shared-ui 的 minWidth:220（390 宽时可用宽度约 210，否则横向溢出） */
          style={{ minWidth: 0 }}
        />
      </div>
      {open && query.trim() !== '' && (
        <div
          data-testid="home_search_dropdown"
          style={{
            position: 'absolute',
            zIndex: 120,
            top: 'calc(100% + 6px)',
            /* 右对齐输入框 + 宽度夹取：窄屏放得下、宽屏与输入框同宽（见文件头 2026-11-24 说明） */
            right: 0,
            width: 'min(max(100%, 320px), calc(100vw - 96px))',
            background: colors.surface,
            border: `1px solid ${colors.border}`,
            borderRadius: borderRadius.r14,
            boxShadow: '0 8px 24px rgba(0,0,0,0.12)', // @theme-fixed: 下拉浮层投影（固定不透明度）
            maxHeight: 420,
            overflowY: 'auto',
            padding: spacing.sm,
          }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              data-testid="home_search_dropdown_close"
              aria-label={t('close')}
              onClick={() => setOpen(false)}
              style={{ border: 'none', background: 'transparent', color: colors.textTertiary, fontSize: 16, cursor: 'pointer', padding: '2px 8px' }}
            >
              ×
            </button>
          </div>
          {searching ? (
            <div style={{ ...typography.caption, color: colors.textTertiary, padding: spacing.sm, textAlign: 'center' }}>
              {t('loading')}
            </div>
          ) : !hasHits ? (
            <div data-testid="home_search_empty" style={{ ...typography.caption, color: colors.textTertiary, padding: spacing.md, textAlign: 'center' }}>
              {t('home_search_empty')}
            </div>
          ) : (
            <>
              {results.pets.length > 0 && (
                <>
                  <SearchGroupLabel>{t('home_search_group_pets')}</SearchGroupLabel>
                  {results.pets.slice(0, DROPDOWN_CAPS.pets).map((hit) => (
                    <PetHitRow key={hit.familyId} hit={hit} />
                  ))}
                </>
              )}
              {results.skills.length > 0 && (
                <>
                  <SearchGroupLabel>{t('home_search_group_skills')}</SearchGroupLabel>
                  {results.skills.slice(0, DROPDOWN_CAPS.skills).map((skill) => (
                    <SkillHitRow key={skill.id} skill={skill} />
                  ))}
                </>
              )}
              {results.terms.length > 0 && (
                <>
                  <SearchGroupLabel>{t('home_search_group_terms')}</SearchGroupLabel>
                  {results.terms.slice(0, DROPDOWN_CAPS.terms).map((term) => (
                    <TermHitRow key={term.uid} term={term} />
                  ))}
                </>
              )}
              {results.teams.length > 0 && (
                <>
                  <SearchGroupLabel>{t('home_search_group_teams')}</SearchGroupLabel>
                  {results.teams.slice(0, DROPDOWN_CAPS.teams).map((hit) => (
                    <TeamHitRow key={hit.team.id} hit={hit} />
                  ))}
                </>
              )}
            </>
          )}
          <button
            type="button"
            data-testid="home_search_view_all"
            onClick={goToResults}
            style={{
              width: '100%',
              border: 'none',
              borderTop: `1px solid ${colors.border}`,
              background: 'transparent',
              color: colors.primary,
              ...typography.bodySmall,
              padding: `${spacing.md}px 4px ${spacing.sm}px`,
              cursor: 'pointer',
              textAlign: 'right',
            }}
          >
            {t('home_search_view_all')}
          </button>
        </div>
      )}
    </div>
  );
}
