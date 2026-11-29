/**
 * 统一搜索结果行（精灵 / 技能 / 名词 / 队伍）——首页下拉与 /search 结果页共用（L2-011）。
 *
 * 行规格（样稿 home-layout-preview.html 屏①）：左 = 名称；右 = 属性图标（精灵/技能）
 * 或「术语」标签（名词）或「N 只 · 含X」元信息（队伍）。点击行进对应详情。
 */
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, typography, TypeIcon, PetAvatar } from '@loyshowdown/shared-ui';
import type { PetSearchHit } from '../../core/globalSearch';
import type { SkillEntry } from '../../data/skillCatalog';
import type { TermGlossary } from '../../data/termGlossary';
import type { TeamSearchHit } from '../../data/homeSearch';

const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: spacing.sm,
  width: '100%',
  padding: '9px 4px',
  border: 'none',
  borderBottom: `1px solid ${colors.border}`,
  background: 'transparent',
  cursor: 'pointer',
  textAlign: 'left',
};

const nameStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  ...typography.body,
  color: colors.text,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};

const rightStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  flexShrink: 0,
  ...typography.caption,
  color: colors.textSecondary,
};

export function PetHitRow({ hit }: { hit: PetSearchHit }): React.ReactElement {
  const navigate = useNavigate();
  return (
    <button type="button" data-testid="search_pet_row" style={rowStyle} onClick={() => navigate(`/pets/${hit.familyId}`)}>
      <PetAvatar name={hit.petName} size={28} src={hit.iconUrl ?? undefined} />
      <span style={nameStyle}>{hit.petName}</span>
      <span style={rightStyle}>
        <TypeIcon type={hit.type} size={14} />
      </span>
    </button>
  );
}

export function SkillHitRow({ skill }: { skill: SkillEntry }): React.ReactElement {
  const navigate = useNavigate();
  return (
    <button type="button" data-testid="search_skill_row" style={rowStyle} onClick={() => navigate(`/skills/${skill.id}`)}>
      <span style={nameStyle}>{skill.name}</span>
      <span style={rightStyle}>
        <TypeIcon type={skill.type} size={14} />
      </span>
    </button>
  );
}

export function TermHitRow({ term }: { term: TermGlossary }): React.ReactElement {
  const navigate = useNavigate();
  const { t } = useTranslation();
  return (
    <button type="button" data-testid="search_term_row" style={rowStyle} onClick={() => navigate(`/terms/${term.uid}`)}>
      <span style={nameStyle}>{term.term}</span>
      <span
        style={{
          ...rightStyle,
          padding: '1px 8px',
          borderRadius: borderRadius.round,
          background: colors.surfaceSecondaryStrong,
        }}
      >
        {t('home_search_term_badge')}
      </span>
    </button>
  );
}

export function TeamHitRow({ hit }: { hit: TeamSearchHit }): React.ReactElement {
  const navigate = useNavigate();
  const { t } = useTranslation();
  return (
    <button type="button" data-testid="search_team_row" style={rowStyle} onClick={() => navigate(`/teams/${hit.team.id}`)}>
      <span style={nameStyle}>{hit.team.name}</span>
      <span style={rightStyle}>
        {hit.matchedPetName
          ? t('home_search_team_meta_with', { count: hit.count, name: hit.matchedPetName })
          : t('home_search_team_meta', { count: hit.count })}
      </span>
    </button>
  );
}

/** 分组标题（精灵 / 技能 / 名词 / 队伍） */
export function SearchGroupLabel({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div
      style={{
        ...typography.caption,
        fontWeight: 700,
        color: colors.textSecondary,
        padding: `${spacing.sm}px 4px 4px`,
      }}
    >
      {children}
    </div>
  );
}
