/**
 * 术语详情页（对齐 Flutter TermGlossaryDetailPage）
 *
 * 结构：
 * - 返回链接 + 术语描述卡（分组标签 + 图标 + 别名 + 完整描述 TermRichText 可点击）
 * - 关联实体反向查找分区（2026-09-08 对齐 Flutter v50/v51 拆分）：
 *   ①「多效果特性命中」小标题分区（matchedEffect != null，如稀兽花蕾容器特性的单条效果命中）
 *   ②「关联精灵」标准分区（普通整条描述命中；buff/debuff 术语前展示「特性增益/减益」提示条）
 *   ③「多效果技能命中」/「关联技能」同理拆分
 *   遍历特性与技能的结构化效果条目、<desc_id>/<term_uid> 标记及术语名词（2026-08-24 接入场恢复）
 * 2026-08-24 数据接全：按 uid（desc_xxxx）从完整 221 条数据查找（loadTermGlossaryList）；
 * 关联实体经 rank_score/termRelated.findTermRelatedEntities 实时反向查找。
 * - 符合 L1-003（UI 仅渲染，数据来自 termGlossary / termRelated 数据层）
 */
import { useEffect, useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Info, Layers } from 'lucide-react';
import { colors, spacing, typography, HarmonyCard, BuffIcon, SkillIcon, TermRichText, borderRadius } from '@loyshowdown/shared-ui';
import type { TermGlossaryEntry } from '@loyshowdown/shared-ui';
import { loadTermGlossaryList, loadTermGlossaryEntries, buffIconUrl, type TermGlossary } from '../data/termGlossary';
import { findTermRelatedEntities, type TermRelatedEntities, type TermRelatedPet, type TermRelatedSkill } from '../core/termRelated';
import { skillIconUrl, categoryLabels } from '../data/skillCatalog';
import { PetSpriteImage } from '../components/PetSpriteImage';
// 「传动」术语跳转按钮（弹窗标题行右侧图标按钮；非「传动」术语不渲染）
import { TermTransmissionAction } from '../components/term/TermTransmissionAction';

/** 术语详情*/
export default function TermGlossaryDetailPage() {
  const { t } = useTranslation();
  const { termId } = useParams<{ termId: string }>();
  const navigate = useNavigate();
  const [term, setTerm] = useState<TermGlossary | null | undefined>(undefined);
  /** 加载失败标记（P1-15：与「未找到」区分，提供重试） */
  const [loadError, setLoadError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [related, setRelated] = useState<TermRelatedEntities | null>(null);
  // 相关术语（related_uids 反查，数据层已就绪，详情页展示用）
  const [relatedTerms, setRelatedTerms] = useState<TermGlossary[]>([]);
  // 术语条目（TermRichText 标记解析用，描述/命中效果文本中的名词可点击）
  const [terms, setTerms] = useState<TermGlossaryEntry[]>([]);

  useEffect(() => {
    loadTermGlossaryEntries().then(setTerms).catch(() => setTerms([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    (async () => {
      try {
        const list = await loadTermGlossaryList();
        if (cancelled) return;
        const found = list.find((t) => t.uid === termId) ?? null;
        setTerm(found);
        // 相关术语：按 relatedUids 从完整列表反查（去重、容错缺省）
        if (found?.relatedUids?.length) {
          const seen = new Set<string>();
          const resolved: TermGlossary[] = [];
          for (const uid of found.relatedUids) {
            const target = list.find((x) => x.uid === uid);
            if (target && !seen.has(target.uid)) {
              seen.add(target.uid);
              resolved.push(target);
            }
          }
          setRelatedTerms(resolved);
        } else {
          setRelatedTerms([]);
        }
        // 关联实体反向查找（特 技能描述匹配）
        if (found) {
          const entities = await findTermRelatedEntities(found);
          if (!cancelled) setRelated(entities);
        }
      } catch {
        if (!cancelled) {
          setTerm(null);
          setLoadError(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [termId, reloadTick]);

  if (term === undefined) {
    return <div style={{ padding: spacing.xl, color: colors.textSecondary }}>{t('loading')}</div>;
  }

  if (!term) {
    if (loadError) {
      // 加载失败（区别于「未找到」：错误提示 + 重试）
      return (
        <div style={{ padding: spacing.xl, textAlign: 'center', fontSize: 13 }}>
          <div data-testid="term_error" style={{ color: colors.error }}>{t('term_glossary_load_failed')}</div>
          <button
            type="button"
            data-testid="term_retry"
            onClick={() => {
              setTerm(undefined);
              setReloadTick((v) => v + 1);
            }}
            style={{
              marginTop: spacing.md,
              padding: '6px 20px',
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              cursor: 'pointer',
              fontSize: 13,
            }}
          >
            {t('retry')}
          </button>
        </div>
      );
    }
    return (
      <div style={{ padding: spacing.xl, color: colors.textSecondary }}>
        {t('term_glossary_not_found')}
        <div style={{ marginTop: spacing.md }}>
          <Link to="/terms" data-testid="back_link" style={{ color: colors.primary, textDecoration: 'none' }}>
            {t('term_glossary_back')}
          </Link>
        </div>
      </div>
    );
  }

  // v50/v51 对齐：容器命中（matchedEffect != null）与普通命中（整条描述/名称匹配）拆分展示
  // 最高阶物种 + isPrimaryForm + 首领形态豁免的过滤已下沉到 findTermRelatedEntities
  // （2026-09-14，数据层单一真相源）；UI 不再重复过滤，避免 variant_leader 被 formType 白名单漏掉
  const containerPets = related?.pets.filter((p) => p.matchedEffect != null) ?? [];
  const regularPets = related?.pets.filter((p) => p.matchedEffect == null) ?? [];
  const containerSkills = related?.skills.filter((s) => s.matchedEffect != null) ?? [];
  const regularSkills = related?.skills.filter((s) => s.matchedEffect == null) ?? [];
  const isBuffDebuff = term.group === 'buff' || term.group === 'debuff';

  return (
    <div style={{ padding: spacing.xl }}>
      <Link to="/terms" data-testid="back_link" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
        {t('term_glossary_back')}
      </Link>

      <div data-testid="term_desc_card" style={{ marginTop: spacing.md }}>
        <HarmonyCard style={{ padding: spacing.lg }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm }}>
            {/* 图标 + 分组标签（对齐 Flutter _GroupBadge，2026-08-24 真实接入 BuffIcon） */}
            <BuffIcon iconUrl={buffIconUrl(term.iconPath)} name={term.term} displayGroup={term.group} size={56} />
            <span data-testid="group_badge" style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: borderRadius.r6, background: colors.primarySoft, color: colors.primary }}>
              {term.groupLabel}
            </span>
            {term.alias.length > 0 && (
              <span style={{ fontSize: 12, color: colors.textTertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {t('term_glossary_alias')}{term.alias.slice(0, 3).join(' / ')}{term.alias.length > 3 ? ' …' : ''}
              </span>
            )}
          </div>
          <h1 data-testid="term_name" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.sm }}>
            {term.term}
          </h1>
          <div data-testid="term_description" style={{ ...typography.body, color: colors.textSecondary, lineHeight: 1.7 }}>
            {/* 完整描述富文本：标记名词可点击弹解释（对齐 Flutter TermDescriptionText） */}
            <TermRichText
              text={term.description}
              terms={terms}
              style={{ color: colors.textSecondary }}
              renderTermAction={(entry) => <TermTransmissionAction entry={entry} />}
            />
          </div>
        </HarmonyCard>
      </div>

      {/* 相关术语（related_uids 反查，对齐 Flutter termRelatedTerms） */}
      {relatedTerms.length > 0 && (
        <div data-testid="related_terms" style={{ marginTop: spacing.lg }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: spacing.sm }}>
            <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{t('term_glossary_related_terms')}</span>
            <span style={{ fontSize: 12, color: colors.textSecondary }}>{relatedTerms.length}</span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
            {relatedTerms.map((rt) => (
              <button
                key={rt.uid}
                onClick={() => navigate(`/terms/${rt.uid}`)}
                data-testid="related_term_card"
                style={{ textAlign: 'left', cursor: 'pointer', border: `1px solid ${colors.border}`, background: colors.surface, borderRadius: borderRadius.lg, padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 8 }}
              >
                <BuffIcon iconUrl={buffIconUrl(rt.iconPath)} name={rt.term} displayGroup={rt.group} size={28} />
                <span style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>{rt.term}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {related && (
        <>
          {/* ① 多效果特性命中（容器特性单条效果命中，对齐 Flutter v50 小标题分区） */}
          {containerPets.length > 0 && (
            <div data-testid="container_pet_hits" style={{ marginTop: spacing.lg }}>
              <ContainerHitsHeader
                title={t('term_glossary_container_pets_title')}
                subtitle={t('term_glossary_container_pets_sub')}
                count={containerPets.length}
              />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: spacing.sm }}>
                {containerPets.map((item) => (
                  <RelatedPetCard key={familyKey(item)} item={item} terms={terms} onOpen={() => navigate(`/pets/${item.family.id}?form=${item.form.formId}`)} />
                ))}
              </div>
            </div>
          )}

          {/* ② 普通关联精灵（整条特性描述匹配；buff/debuff 术语展示提示条，对齐 Flutter v49） */}
          {regularPets.length > 0 && (
            <div data-testid="related_pets" style={{ marginTop: spacing.lg }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: spacing.sm }}>
                <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{t('term_glossary_related_pets')}</span>
                <span style={{ fontSize: 12, color: colors.textSecondary }}>{regularPets.length}</span>
              </div>
              {isBuffDebuff && (
                <div data-testid="trait_match_hint" style={{ display: 'flex', alignItems: 'flex-start', gap: 6, padding: '4px 10px', marginBottom: spacing.sm, borderRadius: borderRadius.r6, background: colors.surfaceSecondary, border: `0.5px solid ${colors.border}` }}>
                  <Info size={14} color={colors.textTertiary} style={{ flexShrink: 0, marginTop: 2 }} />
                  <span style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.4 }}>
                    {t('term_glossary_trait_hint', { label: term.group === 'buff' ? t('term_glossary_trait_buff') : t('term_glossary_trait_debuff') })}
                  </span>
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: spacing.sm }}>
                {regularPets.map((item) => (
                  <RelatedPetCard key={familyKey(item)} item={item} terms={terms} onOpen={() => navigate(`/pets/${item.family.id}?form=${item.form.formId}`)} />
                ))}
              </div>
            </div>
          )}

          {/* ③ 多效果技能命中（容器技能单条效果命中，对齐 Flutter v51） */}
          {containerSkills.length > 0 && (
            <div data-testid="container_skill_hits" style={{ marginTop: spacing.lg }}>
              <ContainerHitsHeader
                title={t('term_glossary_container_skills_title')}
                subtitle={t('term_glossary_container_skills_sub')}
                count={containerSkills.length}
              />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: spacing.sm }}>
                {containerSkills.map((item) => (
                  <RelatedSkillCard key={item.skill.id} item={item} terms={terms} onOpen={() => navigate(`/skills/${item.skill.id}`)} />
                ))}
              </div>
            </div>
          )}

          {/* ④ 普通关联技能 */}
          {regularSkills.length > 0 && (
            <div data-testid="related_skills" style={{ marginTop: spacing.lg }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: spacing.sm }}>
                <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{t('term_glossary_related_skills')}</span>
                <span style={{ fontSize: 12, color: colors.textSecondary }}>{regularSkills.length}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: spacing.sm }}>
                {regularSkills.map((item) => (
                  <RelatedSkillCard key={item.skill.id} item={item} terms={terms} onOpen={() => navigate(`/skills/${item.skill.id}`)} />
                ))}
              </div>
            </div>
          )}

          {related.pets.length === 0 && related.skills.length === 0 && (
            <div data-testid="related_empty" style={{ marginTop: spacing.lg, padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
              <div style={{ fontSize: 30, marginBottom: spacing.sm }}>🔗</div>
              {t('term_glossary_no_related')}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** 关联精灵卡片去重键：家族 + 形态 + 命中效果正文。
 * 同一形态在容器特性下可能因多条 effect 分别命中同一术语而生成多条（对齐 Flutter v50），
 * 故键必须含命中效果正文，避免 React 重复 key。 */
function familyKey(item: TermRelatedPet): string {
  return `${item.family.id}:${item.form.formId}:${item.matchedEffect?.text ?? ''}`;
}

/** 容器命中分区小标题（对齐 Flutter _buildContainerHitsHeader：轻量标题 + 计数 + 副标题） */
function ContainerHitsHeader({ title, subtitle, count }: { title: string; subtitle: string; count: number }) {
  return (
    <div style={{ marginBottom: spacing.sm }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <Layers size={14} color={colors.textSecondary} />
        <span style={{ fontSize: 12, fontWeight: 600, color: colors.textSecondary }}>{title}</span>
        <span style={{ fontSize: 11, color: colors.textTertiary }}>{count}</span>
      </div>
      <div style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.4, marginTop: 2 }}>{subtitle}</div>
    </div>
  );
}

/** 命中效果区块（对齐 Flutter _MatchedEffectBlock：容器命中时展示具体效果条目，标记名词可点击） */
function MatchedEffectBlock({ label, text, terms }: { label: string; text: string; terms: TermGlossaryEntry[] }) {
  const { t } = useTranslation();
  return (
    <div style={{ marginTop: 6, padding: '4px 8px', borderRadius: borderRadius.r6, background: colors.surfaceSecondary, border: `0.5px solid ${colors.border}` }}>
      <div style={{ fontSize: 10, fontWeight: 600, color: colors.textTertiary, marginBottom: 2 }}>
        {label ? `${label} · ` : ''}{t('term_glossary_matched_effect')}
      </div>
      <div style={{ fontSize: 11, color: colors.textSecondary, lineHeight: 1.4 }}>
        <TermRichText
          text={text}
          terms={terms}
          style={{ color: colors.textSecondary, fontSize: 11 }}
          renderTermAction={(entry) => <TermTransmissionAction entry={entry} />}
        />
      </div>
    </div>
  );
}

/** 关联精灵卡片（立绘 + 名称 + 特性名 + 可选命中效果） */
function RelatedPetCard({
  item,
  terms,
  onOpen,
}: {
  item: TermRelatedPet;
  terms: TermGlossaryEntry[];
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { family, form, traitName } = item;
  return (
    <button
      onClick={onOpen}
      style={{ textAlign: 'left', cursor: 'pointer', border: `1px solid ${colors.border}`, background: colors.surface, borderRadius: borderRadius.lg, padding: 10 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ width: 44, height: 44, borderRadius: borderRadius.r10, overflow: 'hidden', background: colors.surfaceSecondaryStrong, flexShrink: 0 }}>
          <PetSpriteImage familyName={family.name} form={form} contain preferThumb />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {form.petName || form.formName || family.name}
          </div>
          <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {t('term_glossary_trait')}{traitName}
          </div>
        </div>
      </div>
      {item.matchedEffect && (
        <MatchedEffectBlock label={item.matchedEffect.label} text={item.matchedEffect.text} terms={terms} />
      )}
    </button>
  );
}

/** 关联技能卡片（图标 + 名称 + 分类/属性 + 可选命中效果） */
function RelatedSkillCard({
  item,
  terms,
  onOpen,
}: {
  item: TermRelatedSkill;
  terms: TermGlossaryEntry[];
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { skill } = item;
  return (
    <button
      onClick={onOpen}
      style={{ textAlign: 'left', cursor: 'pointer', border: `1px solid ${colors.border}`, background: colors.surface, borderRadius: borderRadius.lg, padding: 10 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <SkillIcon iconUrl={skillIconUrl(skill.name)} name={skill.name} size={36} showLabel={false} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {skill.name}
          </div>
          <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {categoryLabels[skill.category]} · {t('type_name_' + skill.type)}
          </div>
        </div>
      </div>
      {item.matchedEffect && (
        <MatchedEffectBlock label={item.matchedEffect.label} text={item.matchedEffect.text} terms={terms} />
      )}
    </button>
  );
}
