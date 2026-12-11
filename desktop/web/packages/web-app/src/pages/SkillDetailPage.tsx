/**
 * 技能详情页（忠实复制 Flutter SkillDetailPage）
 *
 * 结构（对照 lib/pages/skill_detail_page.dart + skill_detail_header.dart）：
 * 1. 头部：居中技能图标 + 名称 + 四属性深色卡（耗能/分类/系别/威力，深底竖分隔线）+ 描述
 * 2. 防御效果区（仅防御技能）：parchment 灰底无边框区块（弱化层级）
 * 3. 应对效果区（counter_type != none）：parchment 区块（当前数据全部 none，自动隐藏）
 * 4. {t('skill_detail_learners')}区（白底卡强调）：「{t('skill_detail_highest_only')}」开关 + 分组 ChoiceChip
 *    （全部/基础/技能石/血脉 + 数量）+ 精灵网格（parchment 底，64 宽瓦片）
 *
 * 分区感（Flutter 注释）：主信息白卡片 / 次要信息 parchment 区块 / 学习精灵白卡，
 * 通过表面色变化制造节奏，无边框弱化层级。
 * - 符合 L1-003（UI 仅渲染，数据来自 skillCatalog/petCatalog 数据层）
 * - 符合 L1-007/008（样式取自 shared-ui tokens）
 */
import { useEffect, useMemo, useState } from 'react';
import { useBreadcrumbTitle } from '../hooks/useBreadcrumbTitle';
import { trackEvent } from '../service/eventTracker';
import { TrackEvents } from '../analytics/trackEvents.generated';

import { useTranslation } from 'react-i18next';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { colors, spacing, typography, Skeleton, TermRichText, getTypeColor, SkillIcon, HarmonyCard, typeColorMap, battleState, borderRadius } from '@loyshowdown/shared-ui';
import { loadSkillCatalog, categoryLabels, skillIconUrl, type SkillEntry } from '../data/skillCatalog';
import {
  loadPetCatalog,
  findSkillLearners,
  filterHighestStageLearners,
  type PetFamily,
  type SkillLearner,
} from '../data/petCatalog';
import { loadTermGlossaryEntries } from '../data/termGlossary';
// 「传动」术语跳转按钮（弹窗标题行右侧图标按钮；非「传动」术语不渲染）
import { TermTransmissionAction } from '../components/term/TermTransmissionAction';
import type { TermGlossaryEntry } from '@loyshowdown/shared-ui';
import { DexQuoteCard } from '../components/DexQuoteCard';
import { DexTagChips } from '../components/DexTagChips';
import { skillTargetId } from '../lib/dexTags';
import { PetSpriteImage } from '../components/PetSpriteImage';
import SkillFeedbackSpontaneousDialog from '../components/SkillFeedbackSpontaneousDialog';
import { loadSkillScores, type SkillScoreEntry } from '../data/petDimensionScores';
import { SkillFormulaScoreBadges } from '../components/SkillFormulaScoreBadges';

/** 四属性深色卡底色（对齐 Flutter inverseSurface 深底色） */
const INVERSE_BG = '#2E3033';

/** 头部：图鉴序号 + 名称 + 四属性深色卡 + 描述（对齐 SkillDetailPage header） */
function SkillDetailHeader({ skill, terms }: {
  skill: SkillEntry; terms: TermGlossaryEntry[] }) {
  const { t } = useTranslation();
  // 威力展示：fixed→value；variable→base+；null→
  const powerText =
    skill.power != null ? String(skill.power) : '-'
  const deepText = 'rgba(255,255,255,0.92)';
  const deepLabel = 'rgba(255,255,255,0.7)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      {/* 图标（2026-08-24 真实接入：JN_{拼音}.webp + 失败回退属性色块） */}
      <SkillIcon iconUrl={skillIconUrl(skill.name)} name={skill.name} size={96} showLabel={false} />
      <div style={{ ...typography.h2, color: colors.text, marginTop: spacing.md, fontWeight: 700 }}>
        {skill.name}
      </div>
      <div style={{ margin: `${spacing.xl}px 0`, width: '100%' }}>
        {/* 四属性深色卡（inverseSurface 深底 + 竖分隔线*/}
        <div
          style={{
            background: INVERSE_BG,
            borderRadius: borderRadius.xl,
            padding: '20px 8px',
            display: 'flex',
            alignItems: 'flex-start',
          }}
        >
          <StatColumn label={t('skill_detail_cost')} deepLabel={deepLabel}>
            <span style={{ color: deepText, fontWeight: 700, fontSize: 14, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {/* 耗能星形（对齐 skill_detail_header.dart:178-186 Icons.star 18vp #FFC107；历轮清理误删 glyph，2026-09-10 BV 补回） */}
              <span style={{ color: battleState.gold, fontSize: 18, lineHeight: 1 }}>★</span>
              {skill.costBase}
            </span>
          </StatColumn>
          <VDivider />
          <StatColumn label={t('skill_detail_category')} deepLabel={deepLabel}>
            <span style={{ color: deepText, fontWeight: 700, fontSize: 14 }}>
              {categoryLabels[skill.category]}
            </span>
          </StatColumn>
          <VDivider />
          <StatColumn label={t('skill_detail_element')} deepLabel={deepLabel}>
            <span style={{ color: deepText, fontWeight: 700, fontSize: 14 }}>
              {typeColorMap[skill.type as keyof typeof typeColorMap]?.label ?? skill.type}
            </span>
          </StatColumn>
          <VDivider />
          <StatColumn label={t('skill_detail_power')} deepLabel={deepLabel}>
            <span style={{ color: deepText, fontWeight: 700, fontSize: 14 }}>{powerText}</span>
          </StatColumn>
        </div>
      </div>
      {skill.description && (
        <p style={{ ...typography.body, color: colors.textSecondary, lineHeight: 1.6, alignSelf: 'stretch' }}>
          {/* 术语富文本：<desc_id> 高亮为可点击链接（对齐 TermRichText） */}
          {/* 技能详情来源 → 传动跳转不带上下文（不传 formId，传动模拟页按未选精灵起步） */}
          <TermRichText
            text={skill.description}
            terms={terms}
            renderTermAction={(entry) => <TermTransmissionAction entry={entry} />}
          />
        </p>
      )}
    </div>
  );
}

/** 单列属性（标签在上，值在下） */
function StatColumn({ label, deepLabel, children }: { label: string; deepLabel: string; children: React.ReactNode }) {
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
      <span style={{ fontSize: 12, color: deepLabel }}>{label}</span>
      {children}
    </div>
  );
}

/** 列间竖向分隔线（对齐 Flutter _VerticalDivider） */
function VDivider() {
  return <div style={{ width: 1, height: 40, background: 'rgba(255,255,255,0.2)', flexShrink: 0, alignSelf: 'center' }} />;
}

/** parchment 次要信息区块（灰底无边框，弱化层级；对齐 _InfoGroup） */
function InfoGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div
      style={{
        width: '100%',
        padding: 16,
        borderRadius: borderRadius.lg,
        background: colors.surfaceSecondary,
      }}
    >
      <div style={{ ...typography.body, fontWeight: 600, letterSpacing: -0.22, color: colors.textSecondary }}>
        {title}
      </div>
      <div style={{ marginTop: 8 }}>{children}</div>
    </div>
  );
}

/** 信息行（label 80px 固定 + 值；对齐 _InfoRow） */
function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', padding: '3px 0' }}>
      <span style={{ width: 80, flexShrink: 0, fontSize: 13, color: colors.textSecondary }}>{label}</span>
      <span style={{ fontSize: 13, color: colors.text }}>{value}</span>
    </div>
  );
}

/**
 * 精灵瓦片（**形态级**；对齐 Flutter PetFormTile：64 宽 + 56 立绘 + 名 + 形态名；
 * 2026-08-24 改用本地立绘，弃用 Bwiki iconUrl）。
 *
 * - 名称：优先形态名（首领形态 petName 与家族名不同），否则家族名（对齐 Flutter displayName）。
 * - 形态名（2026-09-13 用户裁定「保留形态级 + 显示形态名」）：formName 非空时在名下以次要色展示，
 *   让学习面与速度线等形态级工具能对上号（原家族级聚合 + 不显示形态名会掩盖「同家族仅部分形态学习」）。
 * - deep-link：跳转携带 `?form={formId}`，定位到本瓦片所示形态，避免 PetDetailPage 回落 formIndex=0。
 */
function PetTile({ learner }: { learner: SkillLearner }) {
  const navigate = useNavigate();
  const { family, form } = learner;
  const detailPath = `/pets/${family.id}?form=${form.formId}`;
  const displayName = form.petName || family.name;
  const hasFormName = form.formName != null && form.formName !== '';
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => navigate(detailPath)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          navigate(detailPath);
        }
      }}
      style={{ width: 64, cursor: 'pointer' }}
    >
      <div
        style={{
          width: 56,
          height: 56,
          borderRadius: borderRadius.lg,
          background: getTypeColor(form.primaryType).background,
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <PetSpriteImage familyName={family.name} form={form} contain preferThumb />
      </div>
      <div
        style={{
          marginTop: 4,
          fontSize: 12,
          color: colors.text,
          textAlign: 'center',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {displayName}
      </div>
      {hasFormName && (
        <div
          style={{
            fontSize: 10,
            color: colors.textTertiary,
            textAlign: 'center',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {form.formName}
        </div>
      )}
    </div>
  );
}

/** 学习该技能的精灵区（对齐 _SkillLearnersSection） */
function SkillLearnersSection({ skillId }: {
  skillId: number }) {
  const { t } = useTranslation();
  const [catalog, setCatalog] = useState<PetFamily[] | null>(null);
  /** 加载失败标记（P1-11：原实现无 catch，失败即永久骨架屏） */
  const [loadError, setLoadError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [onlyHighest, setOnlyHighest] = useState(true);
  const [tabIndex, setTabIndex] = useState(0);

  useEffect(() => {
    let alive = true;
    setCatalog(null);
    setLoadError(false);
    loadPetCatalog()
      .then((c) => {
        if (alive) setCatalog(c);
      })
      .catch(() => {
        if (alive) setLoadError(true);
      });
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  /** 分组 tab（**形态级**；对齐 Flutter：全部置顶，其后按基础/技能石/血脉） */
  const tabs = useMemo(() => {
    if (!catalog) return [];
    const learners = findSkillLearners(catalog, skillId);
    const filter = onlyHighest ? filterHighestStageLearners : (l: SkillLearner[]) => l;
    const result: Array<{ title: string; learners: SkillLearner[] }> = [];
    if (learners.all.length > 0) result.push({ title: t('pet_detail_pool_all'), learners: filter(learners.all) });
    if (learners.base.length > 0) result.push({ title: t('pet_detail_pool_base'), learners: filter(learners.base) });
    if (learners.stone.length > 0) result.push({ title: t('pet_detail_pool_stone'), learners: filter(learners.stone) });
    if (learners.bloodline.length > 0) result.push({ title: t('pet_detail_pool_blood'), learners: filter(learners.bloodline) });
    return result;
  }, [catalog, skillId, onlyHighest]);

  // 数据变化时保证索引有
  const safeIndex = tabs.length === 0 ? 0 : Math.min(tabIndex, tabs.length - 1);
  const current = tabs[safeIndex];

  return (
    <div
      style={{
        background: colors.surface,
        borderRadius: borderRadius.xl,
        border: `1px solid ${colors.border}`,
        padding: 16,
      }}
    >
      <div style={{ ...typography.body, fontWeight: 600, letterSpacing: -0.22, color: colors.text }}>
        {t('skill_detail_learners')}
      </div>
      <div style={{ marginTop: 8 }}>
        {loadError ? (
          /* 错误态 + 重试（P1-11：学习精灵加载失败区分于骨架屏） */
          <div data-testid="learners_error" style={{ padding: '8px 0', textAlign: 'center' }}>
            <div style={{ fontSize: 13, color: colors.error }}>{t('skill_detail_learners_load_failed')}</div>
            <button
              type="button"
              data-testid="learners_retry"
              onClick={() => setReloadTick((v) => v + 1)}
              style={{
                marginTop: 8,
                padding: '6px 18px',
                borderRadius: borderRadius.md,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.text,
                cursor: 'pointer',
                fontSize: 12,
              }}
            >
              {t('retry')}
            </button>
          </div>
        ) : !catalog ? (
          /* 骨架屏：6 个圆形占位 + 名字（对齐 Flutter 脉冲） */
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} style={{ width: 64, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                <Skeleton circle width={56} />
                <div style={{ marginTop: 4 }}>
                  <Skeleton width={48} height={10} />
                </div>
              </div>
            ))}
          </div>
        ) : tabs.length === 0 ? (
          <span style={{ fontSize: 13, color: colors.textTertiary }}>{t('skill_detail_no_learners')}</span>
        ) : (
          <>
            {/* 仅显示最高阶开关（对齐 Flutter Switch） */}
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', marginBottom: 8, width: 'fit-content' }}>
              <input
                type="checkbox"
                checked={onlyHighest}
                onChange={(e) => setOnlyHighest(e.target.checked)}
                style={{ accentColor: colors.primary, width: 18, height: 18 }}
              />
              <span style={{ fontSize: 13, color: colors.text }}>{t('skill_detail_highest_only')}</span>
            </label>
            {/* 分组 ChoiceChip（标签 + 数量） */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, rowGap: 4, marginBottom: 8 }}>
              {tabs.map((t, i) => (
                <span
                  key={t.title}
                  role="button"
                  tabIndex={0}
                  onClick={() => setTabIndex(i)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setTabIndex(i);
                    }
                  }}
                  style={{
                    padding: '4px 14px',
                    borderRadius: borderRadius.round,
                    fontSize: 12,
                    cursor: 'pointer',
                    userSelect: 'none',
                    border: `1.5px solid ${i === safeIndex ? colors.primary : colors.border}`,
                    background: i === safeIndex ? colors.primarySoft : colors.surface,
                    color: i === safeIndex ? colors.primary : colors.textSecondary,
                    fontWeight: i === safeIndex ? 600 : 400,
                  }}
                >
                  {t.title} {t.learners.length}
                </span>
              ))}
            </div>
            {/* 精灵网格（parchment 底，Wrap 自动换行） */}
            <div
              style={{
                width: '100%',
                background: colors.surfaceSecondary,
                borderRadius: borderRadius.md,
                border: `1px solid ${colors.border}`,
                padding: 8,
                display: 'flex',
                flexWrap: 'wrap',
                gap: 8,
                rowGap: 8,
              }}
            >
              {current.learners.map((l) => (
                <PetTile key={l.form.formId} learner={l} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** 技能详情页 */
export default function SkillDetailPage() {
  const { t } = useTranslation();
  const { skillId } = useParams<{ skillId: string }>();
  // ADR-048 F-1：技能详情浏览。
  useEffect(() => {
    if (skillId) trackEvent(TrackEvents.SKILL_DETAIL_VIEW, { skill_id: skillId });
  }, [skillId]);
  const [skill, setSkill] = useState<SkillEntry | null>(null);
  // 面包屑末级显示技能名。
  useBreadcrumbTitle(skill?.name);
  const [terms, setTerms] = useState<TermGlossaryEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** 错误态重试触发器 */
  const [reloadTick, setReloadTick] = useState(0);

  // 术语数据存储（供 desc_id 标记解析用）
  useEffect(() => {
    loadTermGlossaryEntries().then(setTerms).catch(() => setTerms([]));
  }, []);

  /** 指定评价入口（ADR-130 口径⑤，2026-10-15）：公式分存在才显示入口（seen_score
   * 需要锚定值）；取数 skill_scores.json 键=skill_id（5 个重名技能禁 name 键）；
   * seen_version 由弹窗侧 getSkillScoresVersion 版本锚定。
   * 2026-10-25 D1 拍板：主分保持排名语义，合模比 + 分支双分在头部展示。 */
  const [scoreEntry, setScoreEntry] = useState<SkillScoreEntry | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    loadSkillScores()
      .then((m) => {
        if (alive) setScoreEntry(m.get(Number(skillId)) ?? null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [skillId]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    loadSkillCatalog()
      .then((skills) => {
        const found = skills.find((s) => s.id === Number(skillId));
        if (alive) {
          setSkill(found ?? null);
          setLoading(false);
        }
      })
      .catch((e) => {
        if (alive) {
          setError(e instanceof Error ? e.message : String(e));
          setLoading(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [skillId, reloadTick]);

  if (error) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.error, fontSize: 13 }}>
        <div data-testid="skill_detail_error">{t('loading_failed')} {error}</div>
        <button
          type="button"
          data-testid="skill_detail_retry"
          onClick={() => setReloadTick((v) => v + 1)}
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
  if (loading) {
    return <div style={{ padding: spacing.xl, color: colors.textSecondary }}>{t('loading')}</div>;
  }
  if (!skill) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary }}>
        {t('skill_detail_not_found')}
        <div style={{ marginTop: spacing.md }}>
          <Link to="/skills" style={{ color: colors.primary, textDecoration: 'none' }}>
            {t('skill_detail_back_to_dex')}
          </Link>
        </div>
      </div>
    );
  }

  const isDefense = skill.category === 'defense';
  const hasCounter = skill.counterType !== undefined && skill.counterType !== 'none';
  // ADR-463 S3：标签/引用卡 target_id 单一取值点（skillUid 优先，空则 gameSkillId 兜底）。
  const dexTargetId = skillTargetId(skill.skillUid, skill.gameSkillId);

  return (
    <div style={{ padding: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Link to="/skills" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
          {t('skill_detail_back_to_dex')}
        </Link>
        {/* 数据反馈入口（BUG-4/D15：对齐 Flutter skill_detail_page._onFeedbackTap，跳提案提交页并预填技能目标） */}
        <Link
          to={`/data-proposals/submit?target_type=skill&target_id=${skill.id}&target_name=${encodeURIComponent(skill.name)}`}
          style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 12 }}
        >
          {t('pet_detail_feedback')}
        </Link>
      </div>

      {/* 页面标题（对齐 Flutter AppBar title：技能名称） */}
      <h1 style={{ ...typography.h2, color: colors.text, margin: '12px 0' }}>{skill.name}</h1>

      {/* 1. 头部 */}
      <div data-testid="header_card" style={{ marginTop: spacing.md }}>
        <SkillDetailHeader skill={skill} terms={terms} />
      </div>

      {/* ADR-463 S3：技能标签（auto/derived/community 按来源分段；空 = 显式降级） */}
      <div style={{ marginTop: spacing.md }}>
        <DexTagChips targetType="skill" targetId={dexTargetId} />
      </div>

      {/* 公式分展示（2026-10-25 D1 拍板）：主分（排名）+ 合模比 + 应对/明暗分支双分 */}
      <SkillFormulaScoreBadges entry={scoreEntry} />

      {/* 指定评价入口（ADR-130 口径⑤）：任意技能直达三态反馈（source=spontaneous，
          服务端不校验当日队列）；纯净反馈面/提交/揭晓复用 SkillFeedbackSpontaneousDialog。
          ADR-462 D4：缺合模分的技能也可评价（默认 50）→ 入口不再被本地分有无门控。 */}
      <div style={{ marginTop: spacing.md }}>
        <button
          data-testid={`skill_feedback_entry_${skill.id}`}
          onClick={() => setFeedbackOpen(true)}
          style={{
            border: `1px solid ${colors.primary}`,
            background: colors.surface,
            color: colors.primary,
            borderRadius: borderRadius.round,
            padding: '6px 14px',
            fontSize: 12,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          {t('skill_feedback_entry')}
        </button>
      </div>
      {feedbackOpen ? (
        <SkillFeedbackSpontaneousDialog
          skill={{
            id: skill.id,
            name: skill.name,
            type: skill.type,
            category: skill.category,
            power: skill.power ?? null,
            costBase: skill.costBase ?? null,
            description: skill.description,
          }}
          offlineBase={scoreEntry?.score ?? null}
          onClose={() => setFeedbackOpen(false)}
        />
      ) : null}

      {/* 1.5 效果条目（2026-08-25 新增：结构化效果，对齐 Flutter SkillDetailPopup 的 SkillEffect 条目展示） */}
      {skill.effects.length > 0 && (
        <>
          <div style={{ height: 1, background: colors.border, margin: '20px 0 16px' }} />
          <div data-testid="skill_effects">
            <InfoGroup title={t('skill_detail_effect')}>
              {skill.effects.map((e) => (
                <div key={e.index} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, padding: '3px 0' }}>
                  {/* effectLabel 加粗前缀（对齐 Flutter：label 加粗 + effect 文本） */}
                  {e.label && (
                    <span style={{ fontSize: 13, fontWeight: 700, color: colors.text, flexShrink: 0, whiteSpace: 'nowrap' }}>
                      {e.label}
                    </span>
                  )}
                  <span style={{ fontSize: 13, color: colors.text, lineHeight: 1.5 }}>{e.text}</span>
                  {/* effectTypes 小标签（debuff/counter，仅非空展示） */}
                  {e.types.length > 0 && (
                    <span style={{ display: 'flex', gap: 4, flexShrink: 0, marginLeft: 'auto' }}>
                      {e.types.map((t) => (
                        <span
                          key={t}
                          style={{
                            fontSize: 11,
                            padding: '1px 6px',
                            borderRadius: borderRadius.round,
                            background: colors.surfaceSecondary,
                            color: colors.textTertiary,
                            border: `1px solid ${colors.border}`,
                          }}
                        >
                          {t}
                        </span>
                      ))}
                    </span>
                  )}
                </div>
              ))}
            </InfoGroup>
          </div>
        </>
      )}

      {/* 2. 防御效果（仅防御技能，parchment 弱化层级） */}
      {isDefense && (
        <>
          <div style={{ height: 1, background: colors.border, margin: '20px 0 16px' }} />
          <div data-testid="defense_effect">
            <InfoGroup title={t('skill_detail_defense_effect')}>
              <InfoRow label={t('skill_detail_damage_reduction')} value={`${Math.round((skill.defenseDamageReduction ?? 0) * 100)}%`} />
            </InfoGroup>
          </div>
        </>
      )}

      {/* 3. 应对效果（counter_type != none） */}
      {hasCounter && (
        <>
          {isDefense && <div style={{ height: 12 }} />}
          <div data-testid="counter_effect">
            <InfoGroup title={t('skill_detail_counter_effect')}>
              <InfoRow label={t('skill_detail_counter_type')} value={skill.counterTypeLabel ?? String(skill.counterType)} />
              {(skill.counterDamageMultiplier ?? 1) !== 1 && (
                <InfoRow label={t('skill_detail_counter_damage')} value={`${skill.counterDamageMultiplier}x`} />
              )}
              {(skill.counterPowerBonus ?? 0) !== 0 && (
                <InfoRow label={t('skill_detail_counter_power_bonus')} value={`+${skill.counterPowerBonus}`} />
              )}
              {(skill.counterHitMultiplier ?? 1) !== 1 && (
                <InfoRow label={t('skill_detail_counter_hit_multi')} value={`${skill.counterHitMultiplier}x`} />
              )}
              {skill.counterHitOverride != null && (
                <InfoRow label={t('skill_detail_counter_hits')} value={`${skill.counterHitOverride}`} />
              )}
            </InfoGroup>
          </div>
        </>
      )}

      {/* 4. 学习该技能的精灵区（白卡强调） */}
      <div style={{ height: 1, background: colors.border, margin: '20px 0 16px' }} />
      <div data-testid="learners_section">
        <SkillLearnersSection skillId={skill.id} />
      </div>

      {/* 5. 评论引用卡（ADR-463 D2：详情页改为引用卡入口，全量列表在完整评论页） */}
      <div style={{ height: 1, background: colors.border, margin: '20px 0 16px' }} />
      <div data-testid="skill_comments">
        <HarmonyCard>
          <div style={{ ...typography.body, fontWeight: 600, color: colors.text, marginBottom: spacing.md }}>{t('pet_detail_comments')}</div>
          {/* targetId 契约 = 标签 chips 同源（skillUid 优先，gameSkillId 兜底）；
              与 pet= familyId 口径同理用稳定键，防跨端/跨数据版本串评论区 */}
          <DexQuoteCard targetType="skill" targetId={dexTargetId} />
        </HarmonyCard>
      </div>
    </div>
  );
}
