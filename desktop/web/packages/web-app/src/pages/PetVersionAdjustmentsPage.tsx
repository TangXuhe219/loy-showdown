/**
 * 版本调整时间线页（ADR-056 新数据链）
 *
 * 数据源：GET /patch-notes/entries（已发布公告的 visible 条目，匿名公开）。
 * 分组：精灵条目按 pet_name 分组（精灵级汇总，规则②聚合 + 形态备注）；
 *       无归属的技能条目归「技能调整」、机制条目归「全局机制」两个伪组。
 * 过滤：?pet=精灵名 时按规则①分散口径过滤（形态名 + 家族技能池并集命中），
 *       与精灵详情页「版本调整」区块同口径。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（经 API 收口）、L1-007/008（令牌消费）
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, EmptyState, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog, type PetFamily } from '../data/petCatalog';
import { loadSkillCatalog } from '../data/skillCatalog';
import {
  patchNotesApi,
  entryMatchesFamily,
  groupForDisplay,
  groupByVersion,
  type FamilyMatcherKeys,
  type PatchEntry,
} from '../api/patchNotes';
import { DirectionPill, FormChip, OldNewDiff, SeasonHeader, BatchHeader } from '../components/patchNotesShared';

/** 分组桶：精灵组（可链详情）+ 技能/机制伪组 */
interface DisplayGroup {
  key: string;
  title: string;
  family: PetFamily | null;
  entries: PatchEntry[];
}

/** 批次内的精灵/技能/机制分组（时间线项构建） */
function buildPetGroups(entries: PatchEntry[], families: PetFamily[], t: (k: string) => string): DisplayGroup[] {
  const byPet = new Map<string, PatchEntry[]>();
  const skillBucket: PatchEntry[] = [];
  const mechanismBucket: PatchEntry[] = [];
  for (const e of entries) {
    if (e.pet_name) {
      const bucket = byPet.get(e.pet_name) ?? [];
      bucket.push(e);
      byPet.set(e.pet_name, bucket);
    } else if (e.entry_type === 'skill') {
      skillBucket.push(e);
    } else {
      mechanismBucket.push(e);
    }
  }
  const petNameToFamily = new Map<string, PetFamily>();
  for (const f of families) {
    petNameToFamily.set(f.name, f);
    for (const fm of f.forms) petNameToFamily.set(fm.petName, f);
  }
  const out: DisplayGroup[] = [...byPet.entries()].map(([name, es]) => ({
    key: `pet:${name}`,
    title: name,
    family: petNameToFamily.get(name) ?? null,
    entries: es,
  }));
  if (skillBucket.length > 0) {
    out.push({ key: 'skills', title: t('version_adjust_global_skills'), family: null, entries: skillBucket });
  }
  if (mechanismBucket.length > 0) {
    out.push({ key: 'mechanism', title: t('version_adjust_global_mechanism'), family: null, entries: mechanismBucket });
  }
  return out;
}

export default function PetVersionAdjustmentsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [entries, setEntries] = useState<PatchEntry[]>([]);
  const [families, setFamilies] = useState<PetFamily[]>([]);
  const [matcherKeys, setMatcherKeys] = useState<FamilyMatcherKeys | null>(null);
  // D15 对齐：精灵详情页入口带 ?pet=，按规则①分散口径过滤（与详情页区块同口径）
  const petFilter = searchParams.get('pet')?.trim() ?? '';

  useEffect(() => {
    let cancelled = false;
    Promise.all([patchNotesApi.listEntries(), loadPetCatalog(), loadSkillCatalog()])
      .then(([list, catalog, skills]) => {
        if (cancelled) return;
        setEntries(list);
        setFamilies(catalog);
        if (petFilter) {
          // 规则①：形态名集合 + 家族技能池并集（技能名经技能目录由 skillId 解析）
          const byId = new Map(skills.map((s) => [s.id, s.name]));
          const family = catalog.find(
            (f) => f.name === petFilter || f.forms.some((fm) => fm.petName === petFilter),
          );
          if (family) {
            const formNames = new Set<string>([family.name]);
            const skillNames = new Set<string>();
            for (const fm of family.forms) {
              formNames.add(fm.petName);
              if (fm.formName) formNames.add(fm.formName);
              for (const link of fm.skills) {
                const name = byId.get(link.skillId);
                if (name) skillNames.add(name);
              }
            }
            setMatcherKeys({ formNames, skillNames });
          }
        } else {
          setMatcherKeys(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError(true);
          toast(t('version_adjust_load_failed'), 'error');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [t, toast, petFilter]);

  /** 赛季 → 批次 两级展示分组（ADR-056 §十三）；批次内精灵分组在渲染时构建 */
  const display = useMemo(
    () => groupForDisplay(matcherKeys ? entries.filter((e) => entryMatchesFamily(e, matcherKeys)) : entries),
    [entries, matcherKeys],
  );
  const hasContent = display.some((s) => s.batches.length > 0);

  return (
    <div style={{ maxWidth: 640, margin: '0 auto' }}>
      {/* 顶栏 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.lg }}>
        <button
          onClick={() => navigate(-1)}
          style={{
            width: 36, height: 36, borderRadius: borderRadius.r18, border: 'none',
            background: colors.surfaceSecondary,
            display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0,
          }}
        >
          <ArrowLeft size={18} color={colors.text} />
        </button>
        <span style={{ ...typography.h3, color: colors.text }}>{t('pet_detail_version_adjust')}</span>
      </div>

      {/* 过滤提示（带 ?pet= 进入时按规则①过滤，可一键回全量） */}
      {petFilter && (
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, marginBottom: spacing.md, fontSize: 13, color: colors.textSecondary }}>
          <span>{t('version_adjust_filtering', { name: petFilter })}</span>
          <span
            role="button"
            tabIndex={0}
            onClick={() => setSearchParams({})}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setSearchParams({});
              }
            }}
            style={{ color: colors.primary, cursor: 'pointer', userSelect: 'none' }}
          >
            {t('version_adjust_show_all')}
          </span>
        </div>
      )}

      {/* 内容区 */}
      {loading ? (
        <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          {t('loading')}…
        </div>
      ) : error ? (
        <EmptyState
          icon="⚠️"
          title={t('version_adjust_load_failed')}
          actionLabel={t('retry')}
          onAction={() => window.location.reload()}
        />
      ) : !hasContent ? (
        <EmptyState
          icon="📋"
          title={t('version_adjust_empty_title')}
          subtitle={t('version_adjust_empty_subtitle')}
        />
      ) : (
        <div>
          {display.map((season) => (
            <section key={String(season.seasonId ?? 'na')}>
              <SeasonHeader seasonId={season.seasonId} seasonName={season.seasonName} />
              {season.batches.map((batch) => (
                <div key={batch.key} style={{ marginBottom: spacing.lg }}>
                  <BatchHeader
                    noteTitle={batch.noteTitle}
                    sourceUrl={batch.sourceUrl}
                    version={batch.version}
                    date={batch.date}
                  />
                  {buildPetGroups(batch.entries, families, t).map((g) => (
                    <PetTimelineGroup key={g.key} group={g} />
                  ))}
                </div>
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

/** 批次内的精灵分组时间线项（左列标题 + 圆点竖线 + 右列版本组行） */
function PetTimelineGroup({ group }: { group: DisplayGroup }) {
  const { t } = useTranslation();
  const versionGroups = groupByVersion(group.entries);
  return (
    <div style={{ display: 'flex', gap: spacing.md, marginBottom: spacing.xl }}>
      {/* 左列：最新版本号 + 分组标题（精灵组可跳详情） */}
      <div style={{ width: 88, flexShrink: 0, textAlign: 'right', paddingTop: 2 }}>
        <div style={{ ...typography.caption, color: colors.textTertiary }}>
          {versionGroups[0]?.version}
        </div>
        {group.family ? (
          <Link
            to={`/pets/${group.family.id}`}
            style={{ ...typography.bodySmall, color: colors.primary, cursor: 'pointer', fontWeight: 600, textDecoration: 'none' }}
          >
            {group.title}
          </Link>
        ) : (
          <div style={{ ...typography.bodySmall, fontWeight: 600, color: colors.text }}>{group.title}</div>
        )}
      </div>

      {/* 中间：时间线圆点 + 竖线 */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 16, flexShrink: 0 }}>
        <div style={{ width: 10, height: 10, borderRadius: borderRadius.sm, background: colors.primary, marginTop: 4 }} />
        <div style={{ width: 2, flex: 1, background: colors.border, marginTop: 4 }} />
      </div>

      {/* 右侧：按版本分组的条目（规则②聚合 + 形态备注） */}
      <div style={{ flex: 1, minWidth: 0 }}>
        {versionGroups.map((vg) => (
          <div key={vg.version} style={{ marginBottom: spacing.sm }}>
            <div style={{ ...typography.caption, color: colors.textTertiary, marginBottom: 4 }}>
              {vg.date} {vg.version}
            </div>
            {vg.rows.map((row) => {
              const e = row.entry;
              const isDiff = e.entry_type === 'stat';
              return (
                <div key={row.key} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, marginBottom: 4, flexWrap: 'wrap' }}>
                  <DirectionPill direction={e.direction} />
                  {isDiff ? (
                    <>
                      <span style={{ ...typography.bodySmall, color: colors.textSecondary }}>
                        {t(`version_adjust_field_${e.field}`)}
                      </span>
                      <OldNewDiff oldValue={e.old_value} newValue={e.new_value} />
                    </>
                  ) : (
                    <span style={{ ...typography.bodySmall, color: colors.text, lineHeight: 1.5 }}>
                      {e.content}
                    </span>
                  )}
                  {row.forms.map((f) => (
                    <FormChip key={f} name={f} />
                  ))}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
