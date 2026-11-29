/**
 * 精灵详情页「版本调整」区块（ADR-056）。
 *
 * 呈现口径（用户拍板）：
 * ① 技能条目分散：技能改动条目按学习面归属分散——本精灵（任一形态）能学该技能
 *    （既有或公告新增）即呈现；技能名经 loadSkillCatalog 由 skillId 解析；
 * ② 精灵级汇总：同精灵多形态条目汇总一个列表，完全相同的改动合并一行 + 形态并列备注。
 *
 * 按版本降序分组；无相关条目时整块不渲染；「查看全部」链全局时间线页。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-005（经 API 收口）、L1-007/008（令牌消费）
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { loadSkillCatalog } from '../data/skillCatalog';
import type { PetFamily } from '../data/petCatalog';
import {
  patchNotesApi,
  entryMatchesFamily,
  groupForDisplay,
  type FamilyMatcherKeys,
  type PatchEntry,
} from '../api/patchNotes';
import { DirectionPill, FormChip, OldNewDiff, SeasonHeader, BatchHeader } from './patchNotesShared';

export default function PetVersionAdjustmentsSection({ family }: { family: PetFamily }) {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<PatchEntry[] | null>(null);
  const [skillNames, setSkillNames] = useState<Set<string>>(new Set());

  // 技能名解析：形态技能池只有 skillId，名称经技能目录解析（规则①数据前提）
  useEffect(() => {
    let cancelled = false;
    loadSkillCatalog().then((skills) => {
      if (cancelled) return;
      const byId = new Map(skills.map((s) => [s.id, s.name]));
      const names = new Set<string>();
      for (const form of family.forms) {
        for (const link of form.skills) {
          const name = byId.get(link.skillId);
          if (name) names.add(name);
        }
      }
      setSkillNames(names);
    });
    return () => {
      cancelled = true;
    };
  }, [family]);

  useEffect(() => {
    let cancelled = false;
    patchNotesApi.listEntries().then((list) => {
      if (!cancelled) setEntries(list);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // 家族命中键（规则①）：形态名 + 技能名并集
  const matcherKeys = useMemo<FamilyMatcherKeys>(() => {
    const formNames = new Set<string>([family.name]);
    for (const f of family.forms) {
      formNames.add(f.petName);
      if (f.formName) formNames.add(f.formName);
    }
    return { formNames, skillNames };
  }, [family, skillNames]);

  const groups = useMemo(() => {
    if (!entries) return [];
    const mine = entries.filter((e) => entryMatchesFamily(e, matcherKeys));
    return groupForDisplay(mine);
  }, [entries, matcherKeys]);

  if (!entries || groups.length === 0) return null;

  return (
    <div
      style={{
        background: colors.surface,
        borderRadius: borderRadius.xl,
        border: `1px solid ${colors.border}`,
        padding: 16,
        marginBottom: spacing.lg,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 4 }}>
        <div style={{ ...typography.body, fontWeight: 600, letterSpacing: -0.22, color: colors.text, flex: 1 }}>
          {t('pet_detail_version_adjust')}
        </div>
        <Link
          to={`/version-adjustments?pet=${encodeURIComponent(family.name)}`}
          style={{ fontSize: 12, color: colors.primary, cursor: 'pointer', textDecoration: 'none' }}
        >
          {t('version_adjust_show_all')}
        </Link>
      </div>

      {groups.map((season) => (
        <div key={String(season.seasonId ?? 'na')}>
          <SeasonHeader seasonId={season.seasonId} seasonName={season.seasonName} />
          {season.batches.map((batch) => (
            <div key={batch.key}>
              <BatchHeader
                noteTitle={batch.noteTitle}
                sourceUrl={batch.sourceUrl}
                version={batch.version}
                date={batch.date}
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {batch.rows.map((row) => {
                  const e = row.entry;
                  // stat=六维数值对比；bloodline=血脉技能替换（旧→新技能名对比，ADR-201）。
                  const isDiff = e.entry_type === 'stat' || e.entry_type === 'bloodline';
                  const isSkillEntry = e.entry_type === 'skill';
                  const skillReasonTitle = isSkillEntry
                    ? t('version_adjust_skill_reason', { skill: e.skill_name })
                    : undefined;
                  return (
                    <div
                      key={row.key}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: spacing.sm,
                        padding: '6px 8px',
                        borderRadius: borderRadius.md,
                        background: colors.surfaceSecondary,
                      }}
                    >
                      <DirectionPill direction={e.direction} title={skillReasonTitle} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
                          {isDiff && e.entry_type === 'stat' ? (
                            <span style={{ ...typography.bodySmall, color: colors.text }}>
                              {t(`version_adjust_field_${e.field}`)}
                            </span>
                          ) : null}
                          {isDiff ? (
                            <OldNewDiff oldValue={e.old_value} newValue={e.new_value} />
                          ) : (
                            <span style={{ ...typography.bodySmall, color: colors.text, lineHeight: 1.5 }}>
                              {e.content}
                            </span>
                          )}
                          {row.forms.map((f) => (
                            <FormChip key={f} name={f} />
                          ))}
                        </div>
                        {/* trait 条目附原效果（有新效果时对照展示） */}
                        {e.entry_type === 'trait' && e.old_value && e.old_value !== e.new_value && (
                          <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: 2, lineHeight: 1.5 }}>
                            {t('version_adjust_old_effect')}：{e.old_value}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
