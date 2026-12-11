/**
 * 精灵详情页（对齐 Flutter PetDetailPage，页面一致规格）
 *
 * Tab 结构（对齐规格 ai_pet_detail_page.spec.json）：
 * - 资料：立绘 + 更多形态切换 + 精灵图鉴导航 + 特性/属性克制关系/进化链 + 基本信息 + 广告/删除评论
 * - 技能：技能池（全部/基础技能/技能石/技能血脉 Tab），选中→再点进详情（两步交互）
 * - 配置：养成 + 加入阵容 Tab（养成Tab实战数据分区已用本地对局库实装，无服务端协议依赖；
 *   原「先占位 + TODO-API」注释已过期，2026-09-10 更正）
 * - 数据：理想实战模式切换 + 对位说明（劣势/优势/均势）+ 对位列表
 * 结构/功能级一致（用户决策 2026-08-22：不要求像素级外观）
 * 平台差异契约（spec.platform_variants）：Web 内容 max-width 1120 居中（allowed）
 * 临时阵容 FAB（D3，2026-09-07 落地）：右下角悬浮，未加入=「+」加入/已加入或已满=管理弹窗；
 * 首领形态加入回退主形态（Web 槽位契约，差异见元素级检查表）
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据来自 petCatalog/skillCatalog/typeChartCatalog）
 * ✅ 符合 L1-007/008（样式取 shared-ui tokens） */
import { useEffect, useMemo, useState } from 'react';
import { useBreadcrumbTitle } from '../hooks/useBreadcrumbTitle';
import { trackEvent } from '../service/eventTracker';
import { TrackEvents } from '../analytics/trackEvents.generated';

import { useTranslation } from 'react-i18next';
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { List, Plus, ChevronDown, ChevronUp } from 'lucide-react';
import { colors, spacing, typography, shadows, HarmonyCard, TypeIcon, RadarChart, TraitIcon, SkillIcon, Skeleton, TermRichText, tint, battleState, getTypeColor, getTypeName, typeColorMap, useToast, ResponsiveCardGrid, type RadarDimension, type TermGlossaryEntry, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog, petAvatarUrl, traitIconUrl, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { loadSkillCatalog, categoryLabels, skillIconUrl, type SkillEntry } from '../data/skillCatalog';
import { fetchSkillFeedbackCounts } from '../api/skillFeedback';
import SkillFeedbackSpontaneousDialog from '../components/SkillFeedbackSpontaneousDialog';
import { ballLabelOf, normalizeBallTypeKey } from '../data/petBuildBalls';
import { loadTypeChart, type TypeChart } from '../data/typeChartCatalog';
import { loadTermGlossaryEntries } from '../data/termGlossary';
// 「传动」术语跳转按钮（弹窗标题行右侧图标按钮；非「传动」术语不渲染）
import { TermTransmissionAction } from '../components/term/TermTransmissionAction';
import { seedDataSource } from '../data/seedDataSource';
import { assetUrl } from '../utils/assetPath';
import { type MatchupResult, type MatchupSummary } from '../core/matchupAnalyzer';
import { getIdealMatchupSummary } from '../core/matchupCache';
import { analyzeRealMatchups, type RealMatchupEnemySource } from '../core/realMatchup';
import { matchupQueryNameFor, mergeMatchupsToChainFinal } from '../core/matchupWinrate';
import { initBattleWasm } from '../wasm/battleCore';
import { EFFECTIVE_STATS_PROFILES, effectiveStatsProfile, type EffectiveStatsProfileKey } from '../core/teamAnalysis';
import { PetSpriteImage } from '../components/PetSpriteImage';
import { DexQuoteCard } from '../components/DexQuoteCard';
import { DexTagChips } from '../components/DexTagChips';
import { petTargetId } from '../lib/dexTags';
import PetVersionAdjustmentsSection from '../components/PetVersionAdjustmentsSection';
import { UserAvatar } from '../components/UserAvatar';
import EvolutionChain from '../components/EvolutionChain';
import { TempLineupModal } from '../components/TempLineupPanel';
import { PetTrainingReferenceSection } from '../components/PetTrainingReferenceSection';
// ADR-124 P4（2026-10-15）：实战数据 wiki 兜底卡 + 实战模式敌方携带率（BWIKI 培养参考同源）。
import { PetBattleDataWikiFallback } from '../components/PetBattleDataWikiFallback';
import { SourceKindBadge } from '../components/SourceKindBadge';
import { loadTrainingReferenceCached, wikiCommonBuild } from '../data/trainingReference';
import type { TrainingReferenceData } from '../data/seedDataSource';
import { useTemporaryLineupStore } from '../data/temporaryLineupStore';
import { analyticsApi, type MatchupEntry } from '../api/analytics';
import { loadBattleRecords, type BattleRecord } from '../data/battleRecordStore';
import {
  socialApi,
  petNamesFromSnapshot,
  type PetBuildShareSummary,
  type PlazaLineup,
  type LineupExtractedPetBuild,
} from '../api/social';
import { useAuthStore } from '../stores/authStore';
import { loadEvaluations } from '../data/evaluationCatalog';
import {
  loadPetDimensionScores,
  loadSkillScores,
  buildRatingRadarDims,
  ratingTierOf,
  type PetDimensionScores,
  type SkillScoreEntry,
  type TraitDimScore,
} from '../data/petDimensionScores';
import { fetchTraitRatingDetail, type TraitRatingDetail } from '../api/traitQuiz';
import { SkillFormulaScoreBadges } from '../components/SkillFormulaScoreBadges';
// ADR-408 AD-2：特性行特性评级入口（渐进引导 + 纯净评价卡，与评级页共用投票区组件）
import { TraitRatingEntry } from '../components/trait/TraitRatingEntry';
import { formatDateTime } from '../utils/datetime';

/** 种族值归一化上增益*/
const STAT_MAX = 200;

/** 六维中文标签（雷达图维度顺序：生命顶→魔攻右上→魔防右下→速度底→物防左下→物攻左上） */
const STAT_KEYS: Array<{ key: keyof BaseStats; i18nKey: string }> = [
  { key: 'hp', i18nKey: 'pet_detail_stat_hp' },
  { key: 'magicAttack', i18nKey: 'pet_detail_stat_magic_attack' },
  { key: 'magicDefense', i18nKey: 'pet_detail_stat_magic_defense' },
  { key: 'speed', i18nKey: 'pet_detail_stat_speed' },
  { key: 'defense', i18nKey: 'pet_detail_stat_defense' },
  { key: 'attack', i18nKey: 'pet_detail_stat_attack' },
];

type BaseStats = PetFamily['mainForm']['baseStats'];

/** 雷达图非满权维度线条/数值色（对齐 Flutter AppColors.radarNormal 橙黄 #FF9800） */
const RADAR_NORMAL = '#FF9800'; // @theme-fixed: 雷达图非满权维度橙黄（数据可视化固定语义，不走主题）

/** 评级雷达六维 i18n 键（顺序：输出→耐久→速度→特性→技能→属性，ADR-111 §2.1）。 */
const RATING_DIM_I18N: Record<'output' | 'durability' | 'speed' | 'trait' | 'skill' | 'type', string> = {
  output: 'pet_detail_rating_dim_output',
  durability: 'pet_detail_rating_dim_durability',
  speed: 'pet_detail_rating_dim_speed',
  trait: 'pet_detail_rating_dim_trait',
  skill: 'pet_detail_rating_dim_skill',
  type: 'pet_detail_rating_dim_type',
};

/** 原始六维最低项（先天短板；平局按 生命>物攻>魔攻>物防>魔防>速度 枚举序，
 * 对齐 Flutter EffectiveStatsCalculator._findWeakestStat） */
function weakestStatOf(stats: BaseStats): keyof BaseStats {
  const order: Array<keyof BaseStats> = ['hp', 'attack', 'magicAttack', 'defense', 'magicDefense', 'speed'];
  let weakest: keyof BaseStats = 'hp';
  for (const k of order) {
    if (stats[k] < stats[weakest]) weakest = k;
  }
  return weakest;
}

/** 视角满权维度集合（权重 ≥ 1.0 判定满权绿；
 * 与 core/teamAnalysis weightsForProfile 同源推导，改权重须两处同步） */
function fullWeightStatsOf(stats: BaseStats, profile: EffectiveStatsProfileKey): Set<keyof BaseStats> {
  switch (profile) {
    case 'default': {
      // 综合平衡：HP/速度恒满权；双攻、双防各取高项（1.28）为满权
      const full: Set<keyof BaseStats> = new Set(['hp', 'speed']);
      full.add(stats.attack >= stats.magicAttack ? 'attack' : 'magicAttack');
      full.add(stats.defense >= stats.magicDefense ? 'defense' : 'magicDefense');
      return full;
    }
    case 'physicalAttack':
      // 主攻 1.5 满权；副攻 ≤80 时 0.5、双防 0.3 均不满权
      return new Set<keyof BaseStats>(['hp', 'attack', 'speed']);
    case 'magicAttack':
      return new Set<keyof BaseStats>(['hp', 'magicAttack', 'speed']);
    case 'physicalDefense':
      // 主防 1.0 满权；副防 0.5、速度 0.7、双攻 ≤0.3 不满权
      return new Set<keyof BaseStats>(['hp', 'defense']);
    case 'magicDefense':
      return new Set<keyof BaseStats>(['hp', 'magicDefense']);
  }
}

const TAB_DEFS = ['pet_detail_tab_profile', 'pet_detail_tab_skills', 'pet_detail_tab_data', 'pet_detail_tab_config'] as const;
type TabKey = typeof TAB_DEFS[number];

/** 立绘（本地精灵图，属性色背景/首字兜底，不经过 Bwiki iconUrl） */
function DetailSprite({
  familyName,
  form,
  size,
}: {
  familyName: string;
  form: PetFamily['forms'][number];
  size: number;
}) {
  const bg = getTypeColor(form.primaryType).background;
  const fg = getTypeColor(form.primaryType).color;
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: borderRadius.xxl,
        background: bg,
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <PetSpriteImage familyName={familyName} form={form} fallbackBg={fg} />
    </div>
  );
}

/** 区块卡片（圆角 16px + 标题栏） */
function SectionCard({ title, children }: { title: string; children: React.ReactNode }) {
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
      <div style={{ ...typography.body, fontWeight: 600, letterSpacing: -0.22, color: colors.text, marginBottom: 8 }}>
        {title}
      </div>
      {children}
    </div>
  );
}

/** 反馈 / 版本调整入口（小字号、右对齐、随页滚动；BUG-4：反馈接数据提案提交页并预填当前形态；
 * D15：版本调整入口带当前精灵名，详情页按精灵过滤展示；
 * AL：详细评价直达入口（对齐 Flutter pet_detail_page.dart _PetEvalDetailButton——
 * 评价数据命中当前精灵时显示「详细评价」，跳 /data/evaluation/:petName，未命中不占位） */
function TabTopActions({ form, familyName }: { form: PetFormEntry; familyName: string }) {
  const { t } = useTranslation();
  // AL：评价数据按形态级 petName 命中（对齐 evaluationDetailProvider(pokedexNo) 语义；
  // loadEvaluations 内存缓存，重复挂载零开销）
  const [evalFormName, setEvalFormName] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadEvaluations().then((list) => {
      if (cancelled) return;
      const hit = list.find((e) => e.petName === form.petName);
      setEvalFormName(hit ? (hit.formName ?? '') : null);
    });
    return () => {
      cancelled = true;
    };
  }, [form.petName]);
  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.md, marginBottom: spacing.sm }}>
      <Link
        to={`/data-proposals/submit?target_type=pet_form&target_id=${form.formId}&target_name=${encodeURIComponent(form.petName)}`}
        style={{ fontSize: 12, color: colors.textSecondary, cursor: 'pointer', textDecoration: 'none' }}
      >
        {t('pet_detail_feedback')}
      </Link>
      <Link
        to={`/version-adjustments?pet=${encodeURIComponent(familyName)}`}
        style={{ fontSize: 12, color: colors.textSecondary, cursor: 'pointer', textDecoration: 'none' }}
      >
        {t('pet_detail_version_adjust')}
      </Link>
      {/* D16（对齐 Flutter pet_detail_page.dart:1444-1492 排行榜 TextButton）：综合评价排行榜入口；本文件属会话 B，本次仅此一处入口增补 */}
      <Link
        to="/data?tab=evaluation"
        style={{ fontSize: 12, color: colors.textSecondary, cursor: 'pointer', textDecoration: 'none' }}
      >
        {t('pet_detail_evaluation_rank')}
      </Link>
      {/* AL（对齐 Flutter _PetEvalDetailButton）：当前精灵有评价数据时显示详细评价直达（formName 经 query 携带，
          详情页按形态级名称精确匹配，与 EvaluationRankingView 跳转契约一致） */}
      {evalFormName !== null && (
        <Link
          to={`/data/evaluation/${encodeURIComponent(form.petName)}${evalFormName ? `?form=${encodeURIComponent(evalFormName)}` : ''}`}
          style={{ fontSize: 12, color: colors.primary, cursor: 'pointer', textDecoration: 'none', fontWeight: 600 }}
        >
          {t('pet_detail_evaluation_detail')}
        </Link>
      )}
    </div>
  );
}

/** 图鉴导航（← 前一/后一 →，边界禁用） */
function DexNavigator({ catalog, family }: { catalog: PetFamily[]; family: PetFamily }) {
  // 前后项按**图鉴编号数值 ±1** 直查（对齐 Android PetDetailViewModel.findNeighborPet
  // 的 `pokedexNo ± 1` 与 Flutter _DexNavigator 口径），与 catalog 数组顺序解耦。
  // 背景（2026-09-19 用户报告）：原实现用 catalog.findIndex + 下标 ±1，
  // 而 seed 聚合 pets.json 的数组顺序曾是分片文件名字符串序（"1" < "10" < "100" ...），
  // 导致「小浣蛋 No.459 的下一只」跳到卡瓦重 No.46、进化链在相邻项上断层。
  // 数据管线已改为按编号数值序（tools/sync_seed_data.py），此处再按编号直查做双重保证，
  // 两端导航契约同名同义（L1-012）。
  const prev = catalog.find((f) => f.id === family.id - 1) ?? null;
  const next = catalog.find((f) => f.id === family.id + 1) ?? null;
  const navLink = (to: string, text: string) => (
    <Link
      to={to}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        fontSize: 13,
        color: colors.primary,
        textDecoration: 'none',
      }}
    >
      {text}
    </Link>
  );
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.lg }}>
      <div style={{ minWidth: 96 }}>
        {prev ? navLink(`/pets/${prev.id}`, `← ${prev.name}`) : <span />}
      </div>
      <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>
        No.{String(family.id).padStart(3, '0')}
      </span>
      <div style={{ minWidth: 96, textAlign: 'right' }}>
        {next ? navLink(`/pets/${next.id}`, `${next.name} →`) : <span />}
      </div>
    </div>
  );
}

/**
 * 防守视角复合倍率（对齐 Flutter damage_core TypeChart.multiplierAgainst →
 * calculateTypeModifier，type_chart.dart:61-62 规则注释）：
 * - 克制加法叠加：1 + weakCount × 100%（双克 = 3x，非乘算 4x）
 * - 抵抗乘法叠加：× 0.5 ^ resistCount（双抗 = 0.25x）
 * - 一克一抗先加后乘：(1+100%) × 50% = 1x 自然抵消
 * 缺省 1.0（normal 不参与计数）。type_chart.json 数值域仅 2.0/0.5/缺省。
 */
function compositeDefMultiplier(chart: TypeChart, atkType: string, defTypes: string[]): number {
  let weakCount = 0;
  let resistCount = 0;
  for (const def of defTypes) {
    const v = chart[atkType]?.[def] ?? 1;
    if (v > 1) weakCount++;
    else if (v > 0 && v < 1) resistCount++;
  }
  return (1 + weakCount) * Math.pow(0.5, resistCount);
}

/** 克制关系区（弱化 4x/3x/2x + 抵抗 0.5x/0.25x + 无效 0x 六组；双属性复合计算） */
function TypeEffectiveness({ form, chart }: {
  form: PetFamily['forms'][number]; chart: TypeChart }) {
  const { t } = useTranslation();
  const allTypes = Object.keys(chart);
  // 防守视角（敌方打我方的倍率）——副属性参与复合（P1-5 口径修复），
  // 与 fullTypeChart.multiplierAgainst(defenderTypes) 语义一致
  const defTypes = [form.primaryType, form.secondaryType].filter((ty): ty is string => Boolean(ty));
  const def = allTypes.map((atkType) => ({
    type: atkType,
    multiplier: compositeDefMultiplier(chart, atkType, defTypes),
  }));

  const groups: { label: string; color: string; types: string[] }[] = [];
  const collect = (label: string, color: string, pred: (m: number) => boolean) => {
    const types = def.filter((e) => pred(e.multiplier)).map((e) => e.type);
    if (types.length > 0) groups.push({ label, color, types });
  };
  collect(t('pet_detail_weakness_4x'), battleState.weak, (m) => m >= 4);
  collect(t('pet_detail_weakness_3x'), battleState.weak, (m) => m >= 3 && m < 4);
  collect(t('pet_detail_weakness_2x'), battleState.weak, (m) => m >= 2 && m < 3);
  collect(t('pet_detail_resist_0_5x'), battleState.resist, (m) => m >= 0.5 && m < 1 && m > 0.26);
  collect(t('pet_detail_resist_0_25x'), battleState.resist, (m) => m > 0 && m <= 0.26);
  collect(t('pet_detail_immune_0x'), colors.textTertiary, (m) => m <= 0.001);

  if (groups.length === 0) {
    return <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('pet_detail_no_effectiveness')}</span>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {groups.map((g) => (
        <div key={g.label} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: g.color, minWidth: 72 }}>{g.label}</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {g.types.map((t) => (
              <TypeIcon key={t} type={t} size={14} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * 临时阵容快捷 FAB（D3，对齐 Flutter pet_detail_page.dart:250-314 _TempLineupFab，右下角小号）。
 *
 * 功能逻辑：
 * - 监听临时阵容 store 实时判断当前精灵是否已在阵容（家族去重，空 familyId 回退图鉴号）
 * - 未在阵容且未满：显示「+」→ 点击加入（成功轻提示；失败=竞态重复/已满 → 回退管理弹窗）
 * - 已在阵容或已满：显示管理图标 → 点击弹管理弹窗
 *
 * 平台契约差异：首领形态不可随阵容携带（TeamSlotPet 契约，TeamEditPage 形态选择器
 * 亦排除 leader），加入时若当前查看的是首领形态则回退主形态（Flutter 无此限制，
 * 差异已在元素级检查表 E-FAB 组单列）。
 */
function TempLineupFab({ family, form }: { family: PetFamily; form: PetFormEntry }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const isInLineup = useTemporaryLineupStore((s) => s.contains(family));
  const isFull = useTemporaryLineupStore((s) => s.isFull());
  const add = useTemporaryLineupStore((s) => s.add);
  const [manageOpen, setManageOpen] = useState(false);

  // 已在阵容 或 已满 → 管理图标；否则 → 加号（对齐 Flutter showManage）
  const showManage = isInLineup || isFull;

  const onTap = () => {
    if (showManage) {
      setManageOpen(true);
      return;
    }
    // 首领形态回退主形态（Web 槽位契约；普通形态按当前查看形态精确加入）
    const target = form.formType === 'leader' ? family.mainForm : form;
    const ok = add(family, target);
    if (ok) {
      toast(t('temp_lineup_added', { name: target.petName }), 'success');
    } else {
      // 竞态导致重复/已满：回退管理弹窗（对齐 Flutter _onTap else 分支）
      setManageOpen(true);
    }
  };

  return (
    <>
      <button
        type="button"
        data-testid="temp_lineup_fab"
        // 右下角浮层锚点：供 BackToTopFab 垂直堆叠避让
        data-floating-anchor
        aria-label={t('pet_list_temp_lineup')}
        title={t('pet_list_temp_lineup')}
        onClick={onTap}
        style={{
          position: 'fixed',
          right: 24,
          // 抬到移动端底部导航（84px）之上：固定定位相对视口，不会随 <main> 被顶起
          bottom: 'calc(24px + var(--loy-bottom-inset, 0px))',
          zIndex: 190,
          width: 44,
          height: 44,
          borderRadius: '50%',
          border: 'none',
          background: colors.primary,
          color: colors.onPrimary,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          boxShadow: shadows.md,
        }}
      >
        {showManage ? <List size={20} /> : <Plus size={20} />}
      </button>
      {/* 管理弹窗（模态，对齐 showTempLineupSheet：遮罩点击关闭，无图钉/关闭按钮） */}
      <TempLineupModal open={manageOpen} onClose={() => setManageOpen(false)} />
    </>
  );
}

/** 基本信息区（身高/体重/星光值/洛克贝） */
function BasicInfo({ form, terms }: {
  form: PetFamily['forms'][number]; terms: TermGlossaryEntry[] }) {
  const { t } = useTranslation();
  const fmtHeight = () => {
    const { heightMin: min, heightMax: max } = form;
    if (min == null && max == null) return t('pet_detail_unknown');
    if (min != null && max != null) {
      if (min === max) return `${(min / 100).toFixed(2)} m`;
      return `${(min / 100).toFixed(2)}-${(max / 100).toFixed(2)} m`;
    }
    const v = (min ?? max)!;
    return `${(v / 100).toFixed(2)} m`;
  };
  const fmtWeight = () => {
    const { weightMin: min, weightMax: max } = form;
    if (min == null && max == null) return t('pet_detail_unknown');
    if (min != null && max != null) {
      if (min === max) return `${(min / 1000).toFixed(2)} kg`;
      return `${(min / 1000).toFixed(2)}-${(max / 1000).toFixed(2)} kg`;
    }
    const v = (min ?? max)!;
    return `${(v / 1000).toFixed(2)} kg`;
  };

  const row = (label: string, value: string) => (
    <div key={label} style={{ display: 'flex', padding: '3px 0' }}>
      <span style={{ width: 80, flexShrink: 0, fontSize: 13, color: colors.textSecondary }}>{label}</span>
      <span style={{ fontSize: 13, color: colors.text }}>{value}</span>
    </div>
  );

  return (
    <SectionCard title={t('pet_detail_basic_info')}>
      {form.description && (
        <p style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.md, lineHeight: 1.6 }}>
          {/* 精灵形态页处于形态上下文 → 传动跳转带 formId（形态级，不带技能） */}
          <TermRichText
            text={form.description}
            terms={terms}
            renderTermAction={(entry) => <TermTransmissionAction entry={entry} formId={form.formId} />}
          />
        </p>
      )}
      {row(t('pet_detail_height'), fmtHeight())}
      {row(t('pet_detail_weight'), fmtWeight())}
      {/* 物品图标行（对齐 pet_detail_page.dart:1700-1740：星光值/洛克贝各带 20×20 物品图标，
          参考端图标即标签无文字；web 保留 i18n 文字标签属超集。值 null → 未知） */}
      <div style={{ display: 'flex', gap: spacing.xl, marginTop: spacing.sm }}>
        <span style={{ fontSize: 13, color: colors.text, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <img src={assetUrl('/assets/icons/items/starlight.webp') ?? ''} alt="" width={20} height={20} />
          {t('pet_detail_star_value')}<b>{form.starValue?.toString() ?? t('pet_detail_unknown')}</b>
        </span>
        <span style={{ fontSize: 13, color: colors.text, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <img src={assetUrl('/assets/icons/items/locke_coin.webp') ?? ''} alt="" width={20} height={20} />
          {t('pet_detail_locoins')}<b>{form.reviewPrice?.toString() ?? t('pet_detail_unknown')}</b>
        </span>
      </div>
    </SectionCard>
  );
}

/** 广告位（占位） */
function AdCard() {
  const { t } = useTranslation();
  return (
    <SectionCard title={t('pet_detail_ad')}>
      <div style={{ height: 72, borderRadius: borderRadius.lg, background: colors.surfaceSecondaryStrong, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: colors.textTertiary }}>
        {t('pet_detail_ad_placeholder')}      </div>
    </SectionCard>
  );
}

/** 资料 Tab（区块顺序） */
function ProfileTab({
  family,
  formIndex,
  setFormIndex,
  chart,
  terms,
  catalog,
}: {
  family: PetFamily;
  formIndex: number;
  setFormIndex: (i: number) => void;
  chart: TypeChart | null;
  terms: TermGlossaryEntry[];
  catalog: PetFamily[];
}) {
  const { t } = useTranslation();
  const form = family.forms[formIndex] ?? family.mainForm;
  const stats = form.baseStats;
  const navigate = useNavigate();
  // ADR-463 S3：标签/评论 target_id 单一取值点（familyId 优先，空则 pokedexNo 兜底；
  // 引用卡、完整评论页、标签 chips 必须同源，避免卡片与列表指向不同评论区）。
  const dexTargetId = petTargetId(family.familyId, family.mainForm.pokedexNo);
  // 有效种族值视角循环（5 视角；数据 = 每维 floor(种族值 × 视角权重) 求和，与阵容分析/队友推荐同一算法族）
  const PROFILES = EFFECTIVE_STATS_PROFILES;
  const [profileIdx, setProfileIdx] = useState(0);
  // ── 评级雷达（ADR-111）：种族值 ⇄ 百分制六维评级，点击雷达或模式 chip 切换 ──
  const [radarMode, setRadarMode] = useState<'stats' | 'rating'>('stats');
  const [dimRows, setDimRows] = useState<Map<string, PetDimensionScores> | null>(null);
  useEffect(() => {
    loadPetDimensionScores()
      .then(setDimRows)
      .catch(() => setDimRows(new Map()));
  }, []);
  const traitName = form.trait?.name ?? null;
  /**
   * 特性评级详情（ADR-111 雷达特性维 + ADR-408 AD-2 特性行评级入口**共用的同一次拉取**）：
   * 响应内既有聚合分 `consensus_score`，也有 `my_tier` / `tier_labels` / 分布，
   * 因此不再按雷达模式门控——进到形态详情就取，供特性行判断「是否已评」。
   * 2026-11-25 前此处只在 rating 雷达模式下才请求，特性行因此读不到 my_tier。
   */
  const [traitDetail, setTraitDetail] = useState<TraitRatingDetail | null>(null);
  /** 评级提交后递增 → 重取详情，让新票的聚合分回流雷达特性维（既有聚合 v2，零算法改动） */
  const [traitDetailTick, setTraitDetailTick] = useState(0);
  useEffect(() => {
    if (!traitName) {
      setTraitDetail(null);
      return;
    }
    let alive = true;
    fetchTraitRatingDetail(traitName).then((d) => {
      if (alive) setTraitDetail(d);
    });
    return () => {
      alive = false;
    };
  }, [traitName, traitDetailTick]);
  /** 只认与当前特性同名的响应（形态切换后旧响应尚未回来时不串档） */
  const currentTraitDetail = traitDetail && traitDetail.trait.name === traitName ? traitDetail : null;
  const effectiveTotal = effectiveStatsProfile(stats, PROFILES[profileIdx].key);
  // 雷达图按当前有效种族值视角着色（对齐 Flutter pet_detail_page.dart:1274-1323）：
  // - 最低项（先天短板）优先：线条保持橙黄、仅数值标红（即使同时满权也不绿）
  // - 满权维度（视角权重 ≥ 1.0）：线条/顶点/数值绿
  // - 其余维度：橙黄
  const weakestStat = weakestStatOf(stats);
  const fullStats = fullWeightStatsOf(stats, PROFILES[profileIdx].key);
  const radarDims: RadarDimension[] = STAT_KEYS.map((s) => {
    const isWeakest = s.key === weakestStat;
    const isFull = fullStats.has(s.key);
    return {
      label: t(s.i18nKey),
      normalizedValue: stats[s.key] / STAT_MAX,
      displayValue: String(stats[s.key]),
      color: isWeakest ? RADAR_NORMAL : isFull ? colors.success : RADAR_NORMAL,
      textColor: isWeakest ? colors.warning : isFull ? colors.success : RADAR_NORMAL,
    };
  });
  // 评级态数据装配（ADR-111 §2.4 合并规则：公式五维本地产物 + 特性维服务端聚合分；
  // 特性无票/拉取失败 → 该维 null → 灰态「?」，禁止 0 分顶替）。
  const ratingRow = form.formUid ? (dimRows?.get(form.formUid) ?? null) : null;
  // 特性维聚合分从同一次详情拉取派生（consensus_score 旧服务端未部署时缺 → null 灰态兜底）
  const traitDim: TraitDimScore | null =
    currentTraitDetail && currentTraitDetail.consensus_score != null
      ? {
          consensusScore: currentTraitDetail.consensus_score,
          votes: currentTraitDetail.trait.total_votes ?? 0,
          confidence: currentTraitDetail.confidence ?? null,
        }
      : null;
  const ratingDims: RadarDimension[] | null = ratingRow
    ? buildRatingRadarDims(ratingRow, traitDim).map((d) => {
        const tierColor =
          d.score == null
            ? colors.textTertiary
            : ratingTierOf(d.score) === 'strong'
              ? colors.success
              : ratingTierOf(d.score) === 'mid'
                ? RADAR_NORMAL
                : colors.warning;
        // 耐久偏科角标（2026-10-14 均值口径批）：两侧生存回合差 ≥1.4 倍 →
        // 轴标签尾部标「物薄/魔薄」，方差信息不随主分均值化丢失。
        const weakSuffix =
          d.key === 'durability' && ratingRow.detail.durabilityWeakSide
            ? `·${t(
                ratingRow.detail.durabilityWeakSide === 'physical'
                  ? 'pet_detail_rating_durability_weak_physical'
                  : 'pet_detail_rating_durability_weak_magic',
              )}`
            : '';
        return {
          label: `${t(RATING_DIM_I18N[d.key])}${weakSuffix}`,
          normalizedValue: (d.score ?? 0) / 100,
          displayValue: d.score == null ? '?' : String(d.score),
          color: tierColor,
          textColor: tierColor,
        };
      })
    : null;
  // 特性维脚注（社区票数 + 低置信提示；公式五维口径说明）
  const traitMetaLine = !traitName
    ? ''
    : traitDim?.consensusScore != null
      ? `${t('pet_detail_rating_dim_trait')} · ${t('pet_detail_rating_trait_votes', { count: traitDim.votes })}${traitDim.confidence === 'low' ? ` · ${t('pet_detail_rating_trait_low_confidence')}` : ''}`
      : `${t('pet_detail_rating_dim_trait')} · ${t('pet_detail_rating_trait_no_votes')}`;
  // 耐久两端分备注（2026-10-14 用户拍板：主分两侧均值，两端单独算的分数列在
  // 旁边消歧；旧产物缺字段（0）不展示）
  const durabilityEndsLine =
    ratingRow && ratingRow.detail.durabilityPhysPct > 0
      ? t('pet_detail_rating_durability_ends', {
          phys: Math.round(ratingRow.detail.durabilityPhysPct),
          mag: Math.round(ratingRow.detail.durabilityMagicPct),
        })
      : '';

  return (
    <div>
      <TabTopActions form={form} familyName={family.name} />
      {/* 立绘卡（左：形态标签 + 放大立绘 + 特性；右：雷达图 + 克制关系） */}
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ display: 'flex', gap: spacing.xl, flexWrap: 'wrap' }}>
          {/* 左栏：形态标签 + 立绘 + 特性 */}
          <div style={{ flex: '1 1 320px', minWidth: 0 }}>
            {/* 形态标签 + {t('pet_detail_pet_compare')}入口 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: spacing.md }}>
              <TypeIcon type={form.primaryType} size={16} />
              {form.secondaryType && <TypeIcon type={form.secondaryType} size={16} />}
              <div style={{ flex: 1 }} />
              <span
                role="button"
                tabIndex={0}
                onClick={() => navigate(`/compare/select?forms=${form.formId}`)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    navigate(`/compare/select?forms=${form.formId}`);
                  }
                }}
                style={{ fontSize: 13, color: colors.primary, cursor: 'pointer', userSelect: 'none' }}
              >
                {t('pet_detail_pet_compare')}
              </span>
            </div>
            {/* 放大立绘 */}
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: spacing.md }}>
              <DetailSprite familyName={family.name} form={form} size={220} />
            </div>
            {/* 特性（从独立卡片移入） */}
            {form.trait && (
              <div>
                <div style={{ ...typography.body, fontWeight: 600, color: colors.text, marginBottom: 8 }}>{t('pet_detail_trait')}</div>
                <div style={{ display: 'flex', gap: spacing.md, alignItems: 'flex-start' }}>
                  <TraitIcon iconUrl={traitIconUrl(form.trait.iconId ?? null)} name={form.trait.name} size={44} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{form.trait.name}</div>
                    <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginTop: 4 }}>
                      {/* 术语富文本：特性描述同样含 <desc_id> 标记，对齐本页 form.description / 技能描述口径 */}
                      <TermRichText
                        text={form.trait.description}
                        terms={terms}
                        renderTermAction={(entry) => <TermTransmissionAction entry={entry} formId={form.formId} />}
                      />
                    </div>
                    {form.trait.effects.length > 0 && (
                      <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {form.trait.effects.map((e) => (
                          <div key={e.index} style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                            {e.label && (
                              <span
                                style={{
                                  fontSize: 13,
                                  fontWeight: 700,
                                  color: colors.text,
                                  flexShrink: 0,
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {e.label}
                              </span>
                            )}
                            <span style={{ fontSize: 13, color: colors.textSecondary, lineHeight: 1.5 }}>
                              {/* 效果条目文本偶含术语标记（trait_effects.json 15 处），同走富文本解析 */}
                              <TermRichText text={e.text} terms={terms} />
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {/* 特性评级入口（ADR-408 AD-2）：未登录不渲染；未评 → 1.5s 后浮现「给这个特性评级」；
                      已评 → 「我的评级：X」chip + 修改评级。评前不展示他人分布（盲评）。
                      提交后本块回填 my_tier，并递增 tick 让聚合分回流雷达特性维（零算法改动）。 */}
                  {traitName && (
                    <TraitRatingEntry
                      traitName={traitName}
                      detail={currentTraitDetail}
                      onRated={(result) => {
                        setTraitDetail((prev) =>
                          prev && prev.trait.name === result.trait_name
                            ? {
                                ...prev,
                                my_tier: result.my_tier,
                                distribution: result.distribution ?? prev.distribution,
                                results_hidden: result.results_hidden ?? prev.results_hidden,
                                trait: { ...prev.trait, total_votes: result.total_votes },
                              }
                            : prev,
                        );
                        setTraitDetailTick((v) => v + 1);
                      }}
                    />
                  )}
                </div>
              </div>
            )}
          </div>
          {/* 右栏：雷达图（种族值 ⇄ 评级可切换，ADR-111）+ 克制关系 */}
          <div style={{ flex: '1 1 280px', minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            {/* 模式 chip（与点击雷达本体同效；role=tablist 双 chip） */}
            <div style={{ display: 'flex', gap: 6, marginBottom: spacing.sm }}>
              {(['stats', 'rating'] as const).map((m) => {
                const active = radarMode === m;
                return (
                  <span
                    key={m}
                    role="button"
                    tabIndex={0}
                    onClick={() => setRadarMode(m)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setRadarMode(m);
                      }
                    }}
                    style={{
                      padding: '4px 12px',
                      borderRadius: borderRadius.round,
                      fontSize: 12,
                      cursor: 'pointer',
                      userSelect: 'none',
                      border: `1.5px solid ${active ? colors.primary : colors.border}`,
                      background: active ? colors.primarySoft : colors.surface,
                      color: active ? colors.primary : colors.textSecondary,
                      fontWeight: active ? 600 : 400,
                    }}
                  >
                    {t(m === 'stats' ? 'pet_detail_radar_mode_stats' : 'pet_detail_radar_mode_rating')}
                  </span>
                );
              })}
            </div>
            {radarMode === 'stats' ? (
              <div
                role="button"
                tabIndex={0}
                title={t('pet_detail_radar_toggle_hint')}
                aria-label={t('pet_detail_radar_toggle_hint')}
                onClick={() => setRadarMode('rating')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setRadarMode('rating');
                  }
                }}
                style={{ cursor: 'pointer' }}
              >
                <RadarChart nVertices={6} dimensions={radarDims} size={240} />
              </div>
            ) : ratingDims ? (
              <div
                role="button"
                tabIndex={0}
                title={t('pet_detail_radar_toggle_hint')}
                aria-label={t('pet_detail_radar_toggle_hint')}
                onClick={() => setRadarMode('stats')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setRadarMode('stats');
                  }
                }}
                style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center' }}
              >
                <RadarChart nVertices={6} dimensions={ratingDims} size={240} />
                {(traitMetaLine || durabilityEndsLine) && (
                  <div style={{ fontSize: 11, color: colors.textTertiary, textAlign: 'center', marginTop: 4, lineHeight: 1.6 }}>
                    {traitMetaLine}
                    {traitMetaLine && durabilityEndsLine && <br />}
                    {durabilityEndsLine}
                  </div>
                )}
              </div>
            ) : (
              <div
                style={{
                  height: 240,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 13,
                  color: colors.textTertiary,
                }}
              >
                {t('pet_detail_rating_no_data')}
              </div>
            )}
            {chart && (
              <div style={{ width: '100%', marginTop: spacing.md }}>
                <div style={{ ...typography.body, fontWeight: 600, color: colors.text, marginBottom: 8 }}>{t('pet_detail_effectiveness')}</div>
                <TypeEffectiveness form={form} chart={chart} />
              </div>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.md, marginTop: spacing.sm }}>
          <span
            style={{ fontSize: 13, color: colors.primary, cursor: 'pointer', userSelect: 'none' }}
            title={t('pet_detail_click_detail')}
            onClick={() => setProfileIdx((i) => (i + 1) % PROFILES.length)}
          >
            {t('pet_detail_effective_bst')}（{t(PROFILES[profileIdx].label)}）：{effectiveTotal}
          </span>
          <span style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>
            {t('pet_detail_bst_sum')}：{stats.hp + stats.attack + stats.magicAttack + stats.defense + stats.magicDefense + stats.speed}
          </span>
        </div>
      </HarmonyCard>

      {/* 图鉴导航 */}
      <DexNavigator catalog={catalog} family={family} />

      {/* 形态切换（P1-8：首领形态 chip 用 accent 强调色区分，对齐 Flutter 首领 chip tertiary 色 +「首领 · 」前缀） */}
      {family.forms.length > 1 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: spacing.lg }}>
          {family.forms.map((f, i) => {
            const selected = i === formIndex;
            const isLeader = f.formType === 'leader';
            const label = isLeader
              ? t('pet_detail_leader_chip_label', { name: f.petName })
              : f.formName || f.petName;
            // 首领 chip：未选 accent 字色 / 选中 accent 底白字（Flutter tertiary/onTertiary 语义）
            const chipColor = isLeader ? colors.accent : selected ? colors.primary : colors.textSecondary;
            return (
              <span
                key={f.formId}
                role="button"
                tabIndex={0}
                onClick={() => setFormIndex(i)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setFormIndex(i);
                  }
                }}
                style={{
                  padding: '6px 14px',
                  borderRadius: borderRadius.round,
                  fontSize: 13,
                  cursor: 'pointer',
                  userSelect: 'none',
                  border: `1.5px solid ${selected ? chipColor : isLeader ? tint(colors.accent, 33) : colors.border}`,
                  background: selected ? (isLeader ? colors.accent : colors.primarySoft) : colors.surface,
                  color: selected && isLeader ? '#FFFFFF' : chipColor, // @theme-fixed: 属性色徽标上的白字（底色为属性品牌色，非主色）
                  fontWeight: selected || isLeader ? 600 : 400,
                }}
              >
                {label}
              </span>
            );
          })}
        </div>
      )}

      {/* ADR-463 S3（2026-12-12 用户反馈）：引用卡与标签移到基础资料卡下方、进化链上方，居中 */}
      <div
        style={{
          maxWidth: 760,
          margin: '0 auto',
          display: 'flex',
          flexDirection: 'column',
          gap: spacing.md,
          marginBottom: spacing.lg,
        }}
      >
        <DexTagChips targetType="pet" targetId={dexTargetId} showTraitGroups />
        <SectionCard title={t('pet_detail_comments')}>
          {/* targetId 与标签 chips 同源（dexTargetId）：家族级共享评论区，跨形态/跨端互通 */}
          <DexQuoteCard targetType="pet" targetId={dexTargetId} />
        </SectionCard>
      </div>

      {/* 进化链（D4 重写：家族级森林 + 单线路径 + 条件列表 + 树形弹窗 + deep-link） */}
      <EvolutionChain family={family} catalog={catalog} currentFormId={form.formId} />

      {/* 基本信息 */}
      <BasicInfo form={form} terms={terms} />

      {/* 版本调整（ADR-056：技能条目按学习面分散 + 精灵级汇总/形态备注；无条目整块不渲染） */}
      <PetVersionAdjustmentsSection family={family} />

      {/* 广告（评论引用卡已移至基础资料卡下方、进化链上方） */}
      <AdCard />
    </div>
  );
}

/** 技能 Tab（两步选中交互：先选中再进详情） */
function SkillsTab({ family, formIndex, terms }: {
  family: PetFamily; formIndex: number; terms: TermGlossaryEntry[] }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [skills, setSkills] = useState<SkillEntry[] | null>(null);
  const [selectedSkill, setSelectedSkill] = useState<SkillEntry | null>(null);
  const [poolTab, setPoolTab] = useState(0);
  /** 学习等级（D19：基础技能行 Lv 标签；key = `${formId}:${skillId}`） */
  const [learnLevels, setLearnLevels] = useState<Map<string, number | null>>(new Map());
  // 全技能评分（ADR-111 技能原子化评分体系可见面：行角标 + 池概要）
  const [skillScores, setSkillScores] = useState<Map<number, SkillScoreEntry> | null>(null);
  const [poolRow, setPoolRow] = useState<PetDimensionScores | null>(null);
  // ADR-115 技能公式分校准：中性计数徽章（skill_id → 已收反馈条数，不带方向）+
  // 自发反馈弹窗对象（详情浮窗「评价这个分」入口打开）。
  const [feedbackCounts, setFeedbackCounts] = useState<Map<number, number>>(new Map());
  const [feedbackSkill, setFeedbackSkill] = useState<SkillEntry | null>(null);
  const form = family.forms[formIndex] ?? family.mainForm;

  useEffect(() => {
    loadSkillCatalog().then(setSkills).catch(() => setSkills([]));
    loadSkillScores()
      .then(setSkillScores)
      .catch(() => setSkillScores(new Map()));
    // 学习等级直读 pets.json 原始链接（petCatalog 映射层不透出 learn_level；
    // pets.json 已被图鉴目录加载，seedDataSource 内存缓存命中，无二次网络开销）
    seedDataSource
      .loadPets()
      .then((data) => {
        const map = new Map<string, number | null>();
        const pets = data.pets as unknown as Array<{
          forms?: Array<{ id: number; skills?: Array<{ skill_id: number; learn_level?: number | null }> }>;
        }>;
        for (const p of pets) {
          for (const f of p.forms ?? []) {
            for (const sk of f.skills ?? []) {
              map.set(`${f.id}:${sk.skill_id}`, sk.learn_level ?? null);
            }
          }
        }
        setLearnLevels(map);
      })
      .catch(() => setLearnLevels(new Map()));
  }, []);

  // 技能池概要（当前形态评级产物行；形态切换联动）
  useEffect(() => {
    const uid = form.formUid;
    if (!uid) {
      setPoolRow(null);
      return;
    }
    loadPetDimensionScores()
      .then((m) => setPoolRow(m.get(uid) ?? null))
      .catch(() => setPoolRow(null));
  }, [form.formUid]);

  // 中性计数徽章批量拉取（ADR-115：当前形态技能池 ids 一次拉，≤100 上限服务端截断；
  // 失败静默空 Map = 不显徽章，不阻塞技能 Tab）。
  useEffect(() => {
    const ids = form.skills.map((l) => l.skillId).filter((v, i, arr) => arr.indexOf(v) === i);
    if (ids.length === 0) return;
    fetchSkillFeedbackCounts(ids).then(setFeedbackCounts);
  }, [form.skills]);

  /** 技能池分组（全部按名去重，base→stone→blood 顺序；level_up 附带学习等级） */
  const pool = useMemo(() => {
    const empty = {
      all: [] as SkillEntry[],
      base: [] as SkillEntry[],
      stone: [] as SkillEntry[],
      blood: [] as SkillEntry[],
      levels: new Map<number, number | null>(),
    };
    if (!skills) return empty;
    const skillMap = new Map(skills.map((s) => [s.id, s]));
    const base: SkillEntry[] = [];
    const stone: SkillEntry[] = [];
    const blood: SkillEntry[] = [];
    const levels = new Map<number, number | null>();
    for (const link of form.skills) {
      const s = skillMap.get(link.skillId);
      if (!s) continue;
      if (link.learnMethod === 'level_up' && !base.some((x) => x.name === s.name)) {
        base.push(s);
        levels.set(s.id, learnLevels.get(`${form.formId}:${link.skillId}`) ?? null);
      } else if (link.learnMethod === 'skill_stone' && !stone.some((x) => x.name === s.name)) stone.push(s);
      else if (link.learnMethod === 'bloodline' && !blood.some((x) => x.name === s.name)) blood.push(s);
    }
    const all: SkillEntry[] = [];
    for (const group of [base, stone, blood]) {
      for (const s of group) if (!all.some((x) => x.name === s.name)) all.push(s);
    }
    return { all, base, stone, blood, levels };
  }, [skills, form, learnLevels]);

  const activeList = useMemo(() => {
    const lists = [pool.all, pool.base, pool.stone, pool.blood];
    return lists[poolTab] ?? pool.all;
  }, [pool, poolTab]);

  /** 两步交互（先点击选中（浮窗）；再点同一卡片进详情） */
  const onSkillTap = (s: SkillEntry) => {
    if (selectedSkill?.id === s.id) {
      navigate(`/skills/${s.id}`);
      return;
    }
    setSelectedSkill(s);
  };

  const tabs = [
    { title: t('pet_detail_pool_all'), list: pool.all },
    { title: t('pet_detail_pool_base'), list: pool.base },
    { title: t('pet_detail_pool_stone'), list: pool.stone },
    { title: t('pet_detail_pool_blood'), list: pool.blood },
  ].filter((t) => t.list.length > 0);

  if (!skills) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} height={60} />
        ))}
      </div>
    );
  }

  return (
    <>
      {/* 选中技能浮窗（position: fixed：滚动技能池时始终停留可见，对齐 Flutter SkillDetailPopup 浮层意图）
          两步交互：点击技能卡片选中→浮窗展示；再点同一卡片进技能详情页 */}
      {selectedSkill && (
        <div
          data-testid="pet_dex_skill_detail_popup"
          style={{
            position: 'fixed',
            top: 8,
            left: '50%',
            transform: 'translateX(-50%)',
            width: 'calc(100% - 32px)',
            maxWidth: 460,
            zIndex: 300,
            background: colors.surface,
            borderRadius: borderRadius.lg,
            border: `1px solid ${colors.primary}66`,
            boxShadow: '0 8px 24px rgba(0,0,0,0.18)', // @theme-fixed: 浮层投影（固定深度，不随主题）
            padding: spacing.md,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
            <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{selectedSkill.name}</span>
            <span
              role="button"
              tabIndex={0}
              onClick={() => setSelectedSkill(null)}
              style={{ marginLeft: 'auto', fontSize: 12, color: colors.primary, cursor: 'pointer', userSelect: 'none' }}
            >
              {t('pet_detail_close')}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginTop: spacing.sm }}>
            <TypeIcon type={selectedSkill.type} size={14} />
            <span style={{ fontSize: 12, color: colors.textSecondary }}>
              {categoryLabels[selectedSkill.category]} · {t('pet_detail_power')} {selectedSkill.power ?? ''} · {t('pet_detail_cost')} {selectedSkill.costBase}
            </span>
          </div>
          {/* 技能描述（compact 浮窗仍渲染，3 行钳制；<desc_id> 术语标记可点击，对齐 skill_detail_popup.dart + skill_detail_header.dart） */}
          <div
            style={{
              marginTop: spacing.sm,
              ...typography.body,
              color: colors.text,
              lineHeight: 1.6,
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: 3,
              overflow: 'hidden',
            }}
          >
            {/* 精灵技能列表来源 → 传动跳转带当前形态 formId（形态级，不带技能） */}
            <TermRichText
              text={selectedSkill.description}
              terms={terms}
              renderTermAction={(entry) => <TermTransmissionAction entry={entry} formId={form.formId} />}
            />
          </div>
          {/* ADR-115 公式分校准入口：本地有该行公式分才可评（seen_score 锚定源） */}
          {/* D1 拍板（2026-10-25）：主分保持排名语义，合模比 + 分支双分在此展示 */}
          <SkillFormulaScoreBadges entry={skillScores?.get(selectedSkill.id) ?? null} />
          {skillScores?.get(selectedSkill.id)?.score != null ? (
            <div style={{ marginTop: spacing.sm }}>
              <button
                data-testid={`skill_feedback_entry_${selectedSkill.id}`}
                onClick={() => setFeedbackSkill(selectedSkill)}
                style={{
                  border: `1px solid ${colors.primary}`,
                  background: 'transparent',
                  color: colors.primary,
                  borderRadius: borderRadius.r10,
                  padding: '6px 12px',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {t('skill_feedback_entry')}
              </button>
            </div>
          ) : null}
          <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: spacing.sm }}>
            {t('pet_detail_click_detail')}
          </div>
        </div>
      )}

      {/* 自发反馈弹窗（source=spontaneous；提交后揭晓，反馈面纯净） */}
      {feedbackSkill ? (
        <SkillFeedbackSpontaneousDialog
          skill={{
            id: feedbackSkill.id,
            name: feedbackSkill.name,
            type: feedbackSkill.type,
            category: feedbackSkill.category,
            power: feedbackSkill.power ?? null,
            costBase: feedbackSkill.costBase ?? null,
            description: feedbackSkill.description,
          }}
          offlineBase={skillScores?.get(feedbackSkill.id)?.score ?? null}
          onClose={() => setFeedbackSkill(null)}
        />
      ) : null}

      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
      {/* 反馈/版本调整（对齐 Flutter：技能 Tab 顶部同样有 TabTopActions） */}
      <TabTopActions form={form} familyName={family.name} />

      {/* 技能池（子 Tab 结构） */}
      <SectionCard title={t('pet_detail_skill_pool')}>
        {poolRow && (
          <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: spacing.md }}>
            {t('pet_detail_pool_rating', { score: poolRow.dims.skill, count: poolRow.detail.skillCoverage })}
          </div>
        )}
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: poolRow ? 0 : spacing.md }}>
          {tabs.map((t, i) => {
            const active = i === poolTab;
            return (
              <span
                key={t.title}
                role="button"
                tabIndex={0}
                onClick={() => setPoolTab(i)}
                style={{
                  padding: '6px 12px',
                  borderRadius: borderRadius.round,
                  fontSize: 12,
                  cursor: 'pointer',
                  userSelect: 'none',
                  border: `1.5px solid ${active ? colors.primary : colors.border}`,
                  background: active ? colors.primarySoft : colors.surface,
                  color: active ? colors.primary : colors.textSecondary,
                  fontWeight: active ? 600 : 400,
                }}
              >
                {t.title}（{t.list.length}）
              </span>
            );
          })}
        </div>
        {activeList.length === 0 ? (
          <div style={{ fontSize: 13, color: colors.textTertiary }}>{t('pet_detail_no_skill_data')}</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
            {activeList.map((skill) => {
              const selected = selectedSkill?.id === skill.id;
              const learnLevel = pool.levels.get(skill.id) ?? null;
              return (
                <HarmonyCard
                  key={skill.id}
                  variant="standard"
                  onClick={() => onSkillTap(skill)}
                  style={{ border: selected ? `1.5px solid ${colors.primary}` : undefined }}
                  leading={
                    <SkillIcon
                      iconUrl={skillIconUrl(skill.name)}
                      name={skill.name}
                      size={36}
                      showLabel={false}
                    />
                  }
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
                    <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{skill.name}</span>
                    {/* 学习等级标签（D19 对齐 Flutter：仅基础技能有；primary 底白字小圆角） */}
                    {learnLevel != null && (
                      <span
                        style={{
                          padding: '1px 4px',
                          borderRadius: borderRadius.sm,
                          background: colors.primary,
                          color: colors.onPrimary,
                          fontSize: 10,
                          fontWeight: 600,
                          flexShrink: 0,
                        }}
                      >
                        Lv.{learnLevel}
                      </span>
                    )}
                    <TypeIcon type={skill.type} size={14} />
                    <span style={{ fontSize: 12, color: colors.textSecondary }}>{categoryLabels[skill.category]}</span>
                    <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('pet_detail_power')} {skill.power ?? ''}</span>
                    <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('pet_detail_cost')} {skill.costBase}</span>
                    {/* 技能评分角标（ADR-111 全技能评分体系；百分位 0-100） */}
                    {(() => {
                      const sc = skillScores?.get(skill.id)?.score;
                      if (sc == null) return null;
                      const tierColor =
                        ratingTierOf(sc) === 'strong'
                          ? colors.success
                          : ratingTierOf(sc) === 'weak'
                            ? colors.warning
                            : RADAR_NORMAL;
                      return (
                        <span
                          style={{
                            padding: '1px 6px',
                            borderRadius: borderRadius.sm,
                            fontSize: 10,
                            fontWeight: 700,
                            flexShrink: 0,
                            color: tierColor,
                            border: `1px solid ${tierColor}66`,
                          }}
                        >
                          {t('pet_detail_skill_score', { score: sc })}
                        </span>
                      );
                    })()}
                    {/* ADR-115 中性计数徽章（用户拍板）：只显条数不带方向——
                        方向只进提交后揭晓面，图鉴列表禁从众引导 */}
                    {(() => {
                      const n = feedbackCounts.get(skill.id) ?? 0;
                      if (n <= 0) return null;
                      return (
                        <span
                          data-testid={`skill_feedback_count_${skill.id}`}
                          style={{
                            padding: '1px 6px',
                            borderRadius: borderRadius.sm,
                            fontSize: 10,
                            fontWeight: 600,
                            flexShrink: 0,
                            color: colors.textTertiary,
                          }}
                        >
                          {t('skill_feedback_count_badge', { count: n })}
                        </span>
                      );
                    })()}
                  </div>
                </HarmonyCard>
              );
            })}
          </div>
        )}
      </SectionCard>
    </div>
    </>
  );
}

/** 对位分组计数标题（BUG-10：括号闭合；4.2 sticky：滚动到顶固定，对齐 Flutter
 * SliverPersistentHeader(pinned)，背景不透明防内容透视） */
function MatchupGroupHeader({ title, count, color }: { title: string; count: number; color: string }) {
  return (
    <div
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 20,
        background: colors.background,
        padding: '8px 0',
        ...typography.body,
        fontWeight: 600,
        color,
      }}
    >
      {title}（{count}）
    </div>
  );
}

/** 对位分组展开/收起切换（D14 对齐 Flutter：仅条数超出预览数时显示） */
function MatchupExpandToggle({ expanded, count, onToggle }: { expanded: boolean; count: number; onToggle: () => void }) {
  const { t } = useTranslation();
  const toggle = () => onToggle();
  return (
    <span
      role="button"
      tabIndex={0}
      onClick={toggle}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
      }}
      style={{ display: 'inline-block', fontSize: 13, color: colors.primary, cursor: 'pointer', userSelect: 'none', marginBottom: spacing.lg }}
    >
      {expanded ? t('collapse') : t('pet_detail_matchup_expand_all', { count })}
    </span>
  );
}

/** 关系徽章（对齐 Flutter _RelationshipChip：Check/Counter 绿、被 Check/被 Counter 红、均势灰） */
function relationshipBadge(relationship: string, label: string): { label: string; color: string } {
  switch (relationship) {
    case 'counter': return { label: 'Counter', color: battleState.resist };
    case 'check': return { label: 'Check', color: colors.success };
    case 'counteredBy': return { label: 'Countered', color: battleState.weak };
    case 'checkedBy': return { label: 'Checked', color: '#C46964' }; // @theme-fixed: 对战关系第四态色（暂无令牌，待 battleState 扩展）
    default: return { label, color: colors.textSecondary };
  }
}

/**
 * 对位行（P1-9 对齐 Flutter matchup_list_tile.dart：主行点击展开详情）。
 *
 * 展开区四段（对齐 _buildExpandedDetails）：
 * ① 我方→对方：最佳技能 / 伤害（原值+百分比）/ 击杀所需（无法击杀兜底）
 * ② 对方→我方：同上
 * ③ 速度对比：我方（先手/后手同速）/ 对方
 * ④ 换入吃一击后：HP %（存活/阵亡）
 */
function MatchupRow({ r, enemyCarryRef }: { r: MatchupResult; enemyCarryRef?: TrainingReferenceData | null }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const badge = relationshipBadge(r.relationship, t('pet_detail_matchup_neutral'));

  /**
   * 实战模式敌方技能携带率（ADR-124 P4，2026-10-15；用户口径「实战模式敌方携带率」）。
   *
   * 数据源 = BWIKI 培养参考 pvp 场景（`wikiCommonBuild`，ADR-093 同源第三方聚合样本）；
   * 仅展开时计算（未展开的行不做查表）；该形态无 pvp 样本 / 技能无携带记录 → null ⇒
   * 不渲染该行（**不给 0**，L1-019）；口径戳 = 行内〔参考〕徽章（title 承载近似声明）。
   */
  const enemyCarry = useMemo(() => {
    if (!expanded || !enemyCarryRef) return null;
    const build = wikiCommonBuild(enemyCarryRef, r.attackerForm);
    if (!build || build.skills.length === 0) return null;
    const pct = (share: number) => Math.round(share * 1000) / 10;
    const best = r.attackerBestSkillName
      ? build.skills.find((s) => s.name === r.attackerBestSkillName)
      : undefined;
    return {
      bestPercent: best ? pct(best.share) : null,
      /** 常见携带 top3（携带率降序，快照原序） */
      top: build.skills.slice(0, 3).map((s) => `${s.name} ${pct(s.share)}%`),
    };
  }, [expanded, enemyCarryRef, r.attackerForm, r.attackerBestSkillName]);

  const detailRow = (label: string, value: React.ReactNode, key: string) => (
    <div key={key} style={{ display: 'flex', padding: '1px 0', fontSize: 12 }}>
      <span style={{ width: 96, flexShrink: 0, color: colors.textSecondary }}>{label}</span>
      <span style={{ flex: 1, minWidth: 0, color: colors.text, fontWeight: 600 }}>{value}</span>
    </div>
  );

  return (
    <div
      style={{
        borderRadius: borderRadius.lg,
        border: `1px solid ${colors.border}`,
        background: colors.surface,
        marginBottom: spacing.sm,
        overflow: 'hidden',
      }}
    >
      {/* 主行：头像 + 名称 + 徽标 + 关键数据（点击展开/收起） */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.md,
          padding: '10px 12px',
          cursor: 'pointer',
        }}
      >
        {/* 对方精灵立绘（对齐 Flutter MatchupListTile：PetSpriteImage(pet, form)）。
            2026-09-10：原实现用 Bwiki `iconUrl`（petCatalog.ts 已注明该字段「数据错配 + 非立绘」），
            现改用全站同源的本地立绘解析链（本地 → 家族 default → CDN → 首字）。 */}
        <div style={{ width: 40, height: 40, borderRadius: borderRadius.r10, overflow: 'hidden', flexShrink: 0 }}>
          <PetSpriteImage
            familyName={r.familyName}
            form={r.attackerForm}
            preferThumb
            fallbackBg={getTypeColor(r.attackerForm.primaryType).background}
            fallbackFg={getTypeColor(r.attackerForm.primaryType).color}
          />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
            <span style={{ ...typography.body, fontWeight: 600, color: colors.text, whiteSpace: 'nowrap' }}>{r.name}</span>
            <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: borderRadius.round, background: badge.color, color: '#FFF', fontWeight: 600 }}> 
              {badge.label}
            </span>
            <span style={{ fontSize: 11, color: colors.textSecondary, flexShrink: 0 }}>
              {r.defenderIsFaster ? t('pet_detail_first_strike') : t('pet_detail_second_strike')}
            </span>
          </div>
          <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 3 }}>
            {t('pet_detail_matchup_our_damage', { percent: r.defenderToAttackerDamagePercent.toFixed(0) })}（{r.defenderKoHits ?? ''}{t('pet_detail_matchup_hits')}） · {t('pet_detail_matchup_their_damage', { percent: r.attackerToDefenderDamagePercent.toFixed(0) })}（{r.attackerKoHits ?? ''}{t('pet_detail_matchup_hits')}）
            <span style={{ color: r.defenderHpPercentAfterSwitchIn > 66 ? colors.success : r.defenderHpPercentAfterSwitchIn > 0 ? colors.warning : colors.error }}>
              · {t('pet_detail_matchup_switch_hp', { hp: r.defenderHpPercentAfterSwitchIn.toFixed(0) })}
            </span>
          </div>
        </div>
        {/* 展开/收起箭头（对齐 Flutter keyboard_arrow_up/down） */}
        <span style={{ color: colors.textTertiary, flexShrink: 0, display: 'inline-flex' }}>
          {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </span>
      </div>
      {/* 展开详情（对齐 _buildExpandedDetails 四段） */}
      {expanded && (
        <div style={{ borderTop: `1px solid ${colors.border}`, padding: '8px 12px 10px' }}>
          {detailRow(t('pet_detail_matchup_our_best_skill'), r.defenderBestSkillName, 'our-skill')}
          {detailRow(t('pet_detail_matchup_damage'), t('pet_detail_matchup_damage_value', { damage: r.defenderToAttackerDamage, percent: r.defenderToAttackerDamagePercent.toFixed(1) }), 'our-damage')}
          {detailRow(t('pet_detail_matchup_ko_required'), r.defenderKoHits != null ? t('pet_detail_matchup_ko_hits_value', { hits: r.defenderKoHits }) : t('pet_detail_matchup_cannot_kill'), 'our-ko')}
          {detailRow(
            t('pet_detail_matchup_their_best_skill'),
            enemyCarry?.bestPercent != null
              ? t('pet_detail_matchup_skill_with_carry', { skill: r.attackerBestSkillName, percent: enemyCarry.bestPercent })
              : r.attackerBestSkillName,
            'their-skill',
          )}
          {detailRow(t('pet_detail_matchup_damage'), t('pet_detail_matchup_damage_value', { damage: r.attackerToDefenderDamage, percent: r.attackerToDefenderDamagePercent.toFixed(1) }), 'their-damage')}
          {detailRow(t('pet_detail_matchup_ko_required'), r.attackerKoHits != null ? t('pet_detail_matchup_ko_hits_value', { hits: r.attackerKoHits }) : t('pet_detail_matchup_cannot_kill'), 'their-ko')}
          {enemyCarry != null && enemyCarry.top.length > 0 && (
            detailRow(
              t('pet_detail_matchup_enemy_common_carry'),
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                <SourceKindBadge kind="wiki" />
                <span>{enemyCarry.top.join('、')}</span>
              </span>,
              'their-carry',
            )
          )}
          <div style={{ height: 6 }} />
          {detailRow(t('pet_detail_matchup_our_speed'), `${r.defenderSpeed}（${r.defenderIsFaster ? t('pet_detail_first_strike') : t('pet_detail_matchup_speed_tie')}）`, 'our-speed')}
          {detailRow(t('pet_detail_matchup_their_speed'), String(r.attackerSpeed), 'their-speed')}
          <div style={{ height: 6 }} />
          {detailRow(
            t('pet_detail_matchup_switch_in_tank'),
            t('pet_detail_matchup_survive_state', {
              hp: r.defenderHpPercentAfterSwitchIn.toFixed(0),
              state: r.defenderHpAfterSwitchIn > 0 ? t('pet_detail_alive') : t('pet_detail_fainted'),
            }),
            'switch-in',
          )}
        </div>
      )}
    </div>
  );
}

/** 对位分组预览条数（对齐 Flutter _kPreviewCount：默认前 3，超出可展开） */
const MATCHUP_PREVIEW_COUNT = 3;

/** 数据 Tab（理想/实战模式 + 说明 + 劣势/优势/均势） */
function MatchupTab({
  family,
  formIndex,
  catalog,
}: {
  family: PetFamily;
  formIndex: number;
  catalog: PetFamily[];
}) {
  const { t } = useTranslation();
  const [skills, setSkills] = useState<SkillEntry[] | null>(null);
  const [chart, setChart] = useState<TypeChart | null>(null);
  const [mode, setMode] = useState<'ideal' | 'real'>('ideal');
  // D14 对齐 Flutter：劣势/优势默认仅展示前 3 条，可展开/收起；均势默认折叠
  const [predatorsExpanded, setPredatorsExpanded] = useState(false);
  const [preysExpanded, setPreysExpanded] = useState(false);
  const [neutralsExpanded, setNeutralsExpanded] = useState(false);
  // 实战对位胜率（服务端 /analytics/matchups 真实数据；需登录，未登录不请求）
  const account = useAuthStore((s) => s.account);
  const [matchups, setMatchups] = useState<MatchupEntry[] | null>(null);
  const [matchupLoading, setMatchupLoading] = useState(false);
  /** BWIKI 培养参考（实战模式敌方携带率数据源；模块级 Promise 缓存，一次加载） */
  const [trainRef, setTrainRef] = useState<TrainingReferenceData | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadTrainingReferenceCached().then((d) => {
      if (!cancelled) setTrainRef(d);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    Promise.all([loadSkillCatalog(), loadTypeChart()])
      .then(([s, t]) => {
        setSkills(s);
        setChart(t);
      })
      .catch(() => {});
  }, []);

  // 实战模式：拉取当前精灵（基础名）的真实对位胜率；/analytics/matchups 为保护路由，匿名 401 会触发登录跳转
  // 数据为「该精灵对局记录中的胜率」，与本地静态估算（克制关系/伤害%）互补展示
  //
  // 展示口径（用户 2026-09-21 裁决）：低阶物种并入链最高阶——① 主体侧：查看低阶物种时改查链最高阶
  // （实测非最高阶多为萌化退化所致）；② 对手侧：低阶对手名并入其链最高阶并计数相加；
  // ③ 阈值后置：服务端 min_samples 作用于合并前单名计数，故改以 min_samples=1 拉取、
  // 合并后再按 5 场过滤（否则被并入的低阶行会被提前丢弃）。
  useEffect(() => {
    if (mode !== 'real' || !account || catalog.length === 0) {
      setMatchups(null);
      setMatchupLoading(false);
      return;
    }
    let cancelled = false;
    setMatchupLoading(true);
    const queryName = matchupQueryNameFor(catalog, family.mainForm.petName);
    analyticsApi
      .getMatchups(queryName, { limit: 100, minSamples: 1 })
      .then(({ entries }) => {
        if (!cancelled) setMatchups(mergeMatchupsToChainFinal({ entries, catalog, minSamples: 5, limit: 20 }));
      })
      .catch(() => {
        if (!cancelled) setMatchups(null);
      })
      .finally(() => {
        if (!cancelled) setMatchupLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, family, account, catalog]);

  const form = family.forms[formIndex] ?? family.mainForm;

  /**
   * 理想模式结果（ADR-096 缓存优先，2026-10-11）：进 tab 先查缓存（数据包版本/算法版本/
   * 形态未变 → 直接复用），未命中才全量计算并落缓存。原实现为 useMemo 每次挂载全量重算。
   * 计算前幂等初始化 WASM（battlePreviewDamageBetween 依赖；单例，命中缓存时跳过重载）；
   * 计算经分帧入口（链间让出主线程 + 进度回调，首次全量不再冻结页面）。
   */
  const [idealSummary, setIdealSummary] = useState<MatchupSummary | null>(null);
  const [idealLoading, setIdealLoading] = useState(true);
  const [idealProgress, setIdealProgress] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    if (!skills || !chart) {
      return;
    }
    let cancelled = false;
    setIdealLoading(true);
    setIdealProgress(null);
    void (async () => {
      try {
        await initBattleWasm().catch(() => false);
        const skillMap = new Map(skills.map((s) => [s.id, s]));
        const result = await getIdealMatchupSummary(family, form, catalog, skillMap, {
          onProgress: (done, total) => {
            if (!cancelled) setIdealProgress({ done, total });
          },
        });
        if (!cancelled) setIdealSummary(result);
      } catch {
        if (!cancelled) setIdealSummary(null);
      } finally {
        if (!cancelled) setIdealLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [family, form, catalog, skills, chart]);

  /** 实战模式汇总（我方本地配置 + 敌方服务端常见配置 + top-10 截断模拟；
   *  ADR-096 起内部带结果缓存——指纹命中直接复用，不重算；分帧进度见 [realProgress]）；
   *  null = 服务端常见配置不可用（未登录/请求失败）→ 渲染层回退理想口径 */
  const [realSummary, setRealSummary] = useState<MatchupSummary | null>(null);
  /** 敌方配装数据源（wiki/mixed = 实战数据不足，wiki 培养参考兜底；口径戳 L1-019） */
  const [realEnemySource, setRealEnemySource] = useState<RealMatchupEnemySource | null>(null);
  const [realLoading, setRealLoading] = useState(false);
  const [realProgress, setRealProgress] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    if (mode !== 'real' || !skills || !chart) {
      setRealSummary(null);
      setRealEnemySource(null);
      setRealLoading(false);
      setRealProgress(null);
      return;
    }
    let cancelled = false;
    setRealLoading(true);
    setRealProgress(null);
    void (async () => {
      try {
        // WASM 引擎按需初始化（top-10 截断模拟需要）；失败静默 → 模拟升级自动跳过
        await initBattleWasm().catch(() => false);
        const skillMap = new Map(skills.map((s) => [s.id, s]));
        const skillByName = new Map(skills.map((s) => [s.name, s]));
        const result = await analyzeRealMatchups({
          subjectFamily: family,
          subjectForm: form,
          allFamilies: catalog,
          skillMap,
          skillByName,
          onProgress: (done, total) => {
            if (!cancelled) setRealProgress({ done, total });
          },
        });
        if (!cancelled) {
          setRealSummary(result?.summary ?? null);
          setRealEnemySource(result?.enemySource ?? null);
        }
      } catch {
        if (!cancelled) {
          setRealSummary(null);
          setRealEnemySource(null);
        }
      } finally {
        if (!cancelled) setRealLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, family, form, catalog, skills, chart]);

  /** 计算进度后缀（如「 42%」；无进度信息时为空） */
  const progressSuffix = (p: { done: number; total: number } | null) =>
    p && p.total > 0 ? ` ${Math.floor((p.done / p.total) * 100)}%` : '';

  const summary = useMemo(() => {
    if (!skills || !chart) return null;
    // 实战模式：服务端常见配置就绪后用「带配置 + 截断模拟」结果；
    // 未就绪（加载中 / 未登录 / 请求失败）以理想口径占位，避免表格空白
    if (mode === 'real' && realSummary) return realSummary;
    return idealSummary;
  }, [skills, chart, mode, realSummary, idealSummary]);

  /** 敌方携带率仅「实战模式」注入（ADR-124 P4 用户口径；理想模式不展示 wiki 参考） */
  const enemyCarryRef = mode === 'real' ? trainRef : null;

  if (!skills || !chart || !summary) {
    return (
      <div style={{ fontSize: 13, color: colors.textTertiary }}>
        {idealLoading ? `${t('loading')}…${progressSuffix(idealProgress)}` : t('pet_detail_no_matchup_data')}
      </div>
    );
  }

  return (
    <div>
      {/* 理想/实战模式切换 */}
      <div style={{ display: 'flex', gap: 8, marginBottom: spacing.md }}>
        {(['ideal', 'real'] as const).map((m) => {
          const active = mode === m;
          return (
            <span
              key={m}
              role="button"
              tabIndex={0}
              onClick={() => setMode(m)}
              style={{
                flex: 1,
                textAlign: 'center',
                padding: '8px 0',
                borderRadius: borderRadius.round,
                fontSize: 13,
                cursor: 'pointer',
                userSelect: 'none',
                border: `1.5px solid ${active ? colors.primary : colors.border}`,
                background: active ? colors.primarySoft : colors.surface,
                color: active ? colors.primary : colors.textSecondary,
                fontWeight: active ? 600 : 400,
              }}
            >
              {m === 'ideal' ? t('pet_detail_ideal') : t('pet_detail_real')}
            </span>
          );
        })}
      </div>
      {/* 实战模式：计算中提示 / 不可用提示（未登录或服务端数据不可用 → 当前为理想口径） */}
      {mode === 'real' && realLoading && (
        <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.sm }}>
          {t('loading')}…{progressSuffix(realProgress)}
        </div>
      )}
      {mode === 'real' && !realLoading && realSummary === null && (
        <div style={{ fontSize: 12, color: colors.warning, marginBottom: spacing.sm }}>
          {t('pet_detail_real_unavailable')}
        </div>
      )}
      {/* wiki 兜底口径戳（实战数据不足时敌方配装按 wiki 培养参考；L1-019 禁止静默混用） */}
      {mode === 'real' && !realLoading && realSummary != null && realEnemySource != null && realEnemySource !== 'server' && (
        <div style={{ fontSize: 12, color: colors.warning, marginBottom: spacing.sm }}>
          {realEnemySource === 'wiki' ? t('pet_detail_real_wiki_note') : t('pet_detail_real_wiki_mixed_note')}
        </div>
      )}
      {/* 说明卡片 */}
      <SectionCard title={t('pet_detail_mode_desc')}>
        <div style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.7 }}>
          {mode === 'ideal'
            ? t('pet_detail_mode_ideal_desc')
            : t('pet_detail_mode_real_desc')}
          {t('pet_detail_matchup_description')}        </div>
      </SectionCard>

      {/* 劣势列表（BUG-10 括号闭合；D14 默认预览 3 条 + 展开/收起） */}
      <MatchupGroupHeader title={t('pet_detail_weakness_count')} count={summary.predators.length} color={battleState.weak} />
      {summary.predators.length === 0 ? (
        <div style={{ fontSize: 13, color: colors.textTertiary, marginBottom: spacing.lg }}>{t('pet_detail_no_predators')}</div>
      ) : (
        <>
          <div style={{ marginBottom: spacing.sm }}>
            {(predatorsExpanded ? summary.predators : summary.predators.slice(0, MATCHUP_PREVIEW_COUNT)).map((r) => (
              <MatchupRow key={r.familyId} r={r} enemyCarryRef={enemyCarryRef} />
            ))}
          </div>
          {summary.predators.length > MATCHUP_PREVIEW_COUNT && (
            <MatchupExpandToggle
              expanded={predatorsExpanded}
              count={summary.predators.length}
              onToggle={() => setPredatorsExpanded((v) => !v)}
            />
          )}
        </>
      )}

      {/* 优势列表（D14 默认预览 3 条 + 展开/收起） */}
      <MatchupGroupHeader title={t('pet_detail_advantage_count')} count={summary.preys.length} color={battleState.resist} />
      {summary.preys.length === 0 ? (
        <div style={{ fontSize: 13, color: colors.textTertiary, marginBottom: spacing.lg }}>{t('pet_detail_no_prey')}</div>
      ) : (
        <>
          <div style={{ marginBottom: spacing.sm }}>
            {(preysExpanded ? summary.preys : summary.preys.slice(0, MATCHUP_PREVIEW_COUNT)).map((r) => (
              <MatchupRow key={r.familyId} r={r} enemyCarryRef={enemyCarryRef} />
            ))}
          </div>
          {summary.preys.length > MATCHUP_PREVIEW_COUNT && (
            <MatchupExpandToggle
              expanded={preysExpanded}
              count={summary.preys.length}
              onToggle={() => setPreysExpanded((v) => !v)}
            />
          )}
        </>
      )}

      {/* 均势列表（D14 收尾对齐 Flutter：默认折叠，可展开/收起，展开显示全部） */}
      {summary.neutrals.length > 0 && (
        <>
          <MatchupGroupHeader
            title={t('pet_detail_matchup_neutral')}
            count={summary.neutrals.length}
            color={colors.textSecondary}
          />
          {neutralsExpanded && (
            <div style={{ marginBottom: spacing.sm }}>{summary.neutrals.map((r) => <MatchupRow key={r.familyId} r={r} enemyCarryRef={enemyCarryRef} />)}</div>
          )}
          <MatchupExpandToggle
            expanded={neutralsExpanded}
            count={summary.neutrals.length}
            onToggle={() => setNeutralsExpanded((v) => !v)}
          />
        </>
      )}

      {/* 实战对位胜率（服务端真实对局数据；仅实战模式，需登录） */}
      {mode === 'real' && (
        <SectionCard title={t('pet_detail_realtime_winrate')}>
          {!account ? (
            <div style={{ fontSize: 12, color: colors.textSecondary }}>
              {t('pet_detail_login_required')}            </div>
          ) : matchupLoading ? (
            <div style={{ fontSize: 12, color: colors.textTertiary }}>{t('pet_detail_winrate_loading')}</div>
          ) : matchups && matchups.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {matchups.map((m) => {
                // ADR-246 D5：与 DataHub / 精灵数据详情同口径——玩家口径优先，
                // `win_rate_sufficient=false` 显示「—」，不得渲染 0%/100% 假精确。
                const sufficient = m.win_rate_sufficient !== false;
                const effective = m.win_rate_player ?? m.win_rate;
                const rate = effective * 100;
                const decided = m.win_rate_decided ?? m.win_count + m.loss_count;
                const color = !sufficient
                  ? colors.textTertiary
                  : rate > 55
                    ? colors.success
                    : rate >= 45
                      ? colors.warning
                      : colors.error;
                return (
                  <div key={m.opponent_name} style={{ display: 'flex', alignItems: 'center', gap: spacing.md, fontSize: 13 }}>
                    <span style={{ color: colors.text, flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.opponent_name}</span>
                    <span
                      style={{ color, fontWeight: 600, flexShrink: 0 }}
                      title={sufficient ? undefined : t('data_hub_insufficient_sample_n_games', { n: decided })}
                    >
                      {sufficient ? `${rate.toFixed(0)}%` : '—'}
                    </span>
                    <span style={{ color: colors.textTertiary, fontSize: 11, flexShrink: 0 }}>
                      {decided > 0 ? t('pet_detail_matchup_decided_games', { n: decided }) : m.total_matches}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: colors.textTertiary }}>
              {t('pet_detail_no_winrate_data')}            </div>
          )}
        </SectionCard>
      )}
    </div>
  );
}

// ── 实战数据分区公共件（AL 对齐 Flutter pet_config_tab.dart 养成Tab分区3 + 阵容Tab分区2）──
//
// 数据源 = 本地对局库 battleRecordStore 的 myTeamSnapshot / opponentTeamSnapshot（TeamSpec JSON），
// 无服务端协议依赖；解析容错对齐 Flutter pet_config_provider（JSON 失败跳过该记录）。
// 胜负口径对齐 Flutter：精灵在我方 → record.result（我方视角），在对方 → 反转（win↔loss）；
// 一场对局双方都含该精灵 → 两条记录。

/** TeamSpec 快照 → 精灵对象列表（解析失败返回空，对齐 Flutter _parseTeamSnapshot 容错） */
function petsOfTeamSnapshot(snapshotJson: string | undefined | null): Array<Record<string, unknown>> {
  if (!snapshotJson) return [];
  try {
    const decoded = JSON.parse(snapshotJson) as { pets?: unknown };
    if (!Array.isArray(decoded.pets)) return [];
    return decoded.pets.filter(
      (p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object',
    );
  } catch {
    return [];
  }
}

/** TeamSpec 快照 → 精灵名列表（对齐 Flutter _extractPetNames：name 字符串非空） */
function petNamesOfTeamSnapshot(snapshotJson: string | undefined | null): string[] {
  return petsOfTeamSnapshot(snapshotJson)
    .map((p) => (typeof p.name === 'string' ? p.name : ''))
    .filter((n) => n.length > 0);
}

/** 实战数据对局类型白名单（对齐 Flutter _battleDataMatchTypes 三值；
 * local_sim = Web 存量旧 ai 值读侧归一化，语义同为本地 AI 对战故并入） */
function isBattleDataMatchType(matchType: BattleRecord['matchType']): boolean {
  return (
    matchType === 'pvp_ai' ||
    matchType === 'pvp_human' ||
    matchType === 'assistant_sim' ||
    matchType === 'local_sim'
  );
}

/** 对局类型 → 来源标签 i18n key（对齐 Flutter _sourceLabel / _matchTypeLabel） */
function battleSourceLabelKey(matchType: BattleRecord['matchType']): string {
  switch (matchType) {
    case 'pvp_ai':
    case 'local_sim':
      return 'pet_config_battle_source_ai';
    case 'pvp_human':
      return 'pet_config_battle_source_human';
    case 'assistant_sim':
      return 'pet_config_battle_source_assistant';
    default:
      return 'pet_config_battle_source_manual';
  }
}

/** 对局结果反转（精灵在对方侧时，该精灵视角的胜负取反；未判定保持未判定，ADR-252） */
function invertBattleResult(result: BattleRecord['result']): BattleRecord['result'] {
  if (result === 'win') return 'loss';
  if (result === 'loss') return 'win';
  return 'unknown';
}

/** 对局时间（统一 `YYYY年MM月DD日 HH:mm`；原相对时间口径已按 2026-10-27 收敛）。 */
function battleTime(endedAtMs: number): string {
  return formatDateTime(endedAtMs);
}

/** 实战数据卡 · 来源标签（底色胶囊，对齐 Flutter DisplayTagChip 风格） */
function BattleSourceChip({ label }: { label: string }) {
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '2px 8px',
        borderRadius: borderRadius.round,
        background: colors.primarySoft,
        color: colors.primary,
        fontSize: 11,
        fontWeight: 600,
      }}
    >
      {label}
    </span>
  );
}

/** 实战数据卡 · 对局结果标签（胜绿/负红/未判定灰，ADR-252；
 * 注意 textTertiary 是 CSS var 不能拼 1A 透明度，未判定底色用中性 rgba） */
function BattleResultChip({ result }: { result: BattleRecord['result'] }) {
  const { t } = useTranslation();
  const color = result === 'win' ? colors.success : result === 'loss' ? colors.error : colors.textTertiary;
  const bg = result === 'win' || result === 'loss' ? tint(color, 10) : 'rgba(128, 128, 128, 0.12)' /* @theme-fixed: 无对局数据的中性占位底（非语义色） */;
  const label =
    result === 'win'
      ? t('pet_config_battle_result_win')
      : result === 'loss'
        ? t('pet_config_battle_result_loss')
        : t('pet_config_battle_result_unknown');
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '2px 8px',
        borderRadius: borderRadius.sm,
        background: bg,
        color,
        fontSize: 11,
        fontWeight: 500,
      }}
    >
      {label}
    </span>
  );
}

/** 实战数据卡 · 配置信息 Chip（性格/特性/血脉，对齐 Flutter _ConfigChip：无 # 前缀信息标签） */
function BattleConfigChip({ label }: { label: string }) {
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '2px 8px',
        borderRadius: borderRadius.sm,
        background: colors.surfaceSecondaryStrong,
        color: colors.textSecondary,
        fontSize: 11,
      }}
    >
      {label}
    </span>
  );
}

/** 实战数据精灵配置卡（AL 对齐 Flutter BattleDataPetBuildCard：来源+结果 / 配置标签 / 技能 / 时间） */
function BattleDataPetBuildCard({
  matchType,
  result,
  natureName,
  traitName,
  bloodlineType,
  bloodlineElement,
  skillNames,
  endedAt,
}: {
  matchType: BattleRecord['matchType'];
  result: BattleRecord['result'];
  natureName: string;
  traitName: string;
  bloodlineType: string | null;
  bloodlineElement: string | null;
  skillNames: string[];
  endedAt: number;
}) {
  const { t } = useTranslation();
  // 血脉标签（对齐 Flutter _bloodlineLabel：leader→首领，系别→原值；null=不展示）
  const bloodlineLabel =
    bloodlineType === 'leader'
      ? t('pet_config_battle_chip_bloodline_leader')
      : bloodlineType === 'type' && bloodlineElement
        ? t('pet_config_battle_chip_bloodline_element', { element: getTypeName(t, bloodlineElement) })
        : null;
  return (
    <HarmonyCard style={{ marginBottom: spacing.sm }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
        <BattleSourceChip label={t(battleSourceLabelKey(matchType))} />
        <span style={{ flex: 1 }} />
        <BattleResultChip result={result} />
      </div>
      {(natureName || traitName || bloodlineLabel) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: spacing.sm }}>
          {natureName ? <BattleConfigChip label={t('pet_config_battle_chip_nature', { value: natureName })} /> : null}
          {traitName ? <BattleConfigChip label={t('pet_config_battle_chip_trait', { value: traitName })} /> : null}
          {bloodlineLabel ? <BattleConfigChip label={bloodlineLabel} /> : null}
        </div>
      )}
      {skillNames.length > 0 && (
        <div
          style={{
            fontSize: 12,
            color: colors.textSecondary,
            marginTop: spacing.sm,
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
          }}
        >
          {t('pet_config_battle_chip_skills', { skills: skillNames.join(' / ') })}
        </div>
      )}
      <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: spacing.xs }}>
        {battleTime(endedAt)}
      </div>
    </HarmonyCard>
  );
}

/** 实战数据阵容卡（AL 对齐 Flutter BattleDataLineupCard：来源+结果 / 我方·对方阵容行 / 时间；
 * 快照无头像 URL，经图鉴目录按形态名反查本地小头像（petAvatarUrl：头像→立绘缩略图），查无回退首字圆标） */
function BattleDataLineupCard({
  matchType,
  result,
  myPetNames,
  opponentPetNames,
  endedAt,
  iconByName,
}: {
  matchType: BattleRecord['matchType'];
  result: BattleRecord['result'];
  myPetNames: string[];
  opponentPetNames: string[];
  endedAt: number;
  iconByName: Map<string, string | null>;
}) {
  const { t } = useTranslation();
  const avatarRow = (names: string[], keyPrefix: string) => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {names.map((n, i) => {
        const iconUrl = iconByName.get(n) ?? null;
        return (
          <span
            key={`${keyPrefix}_${i}`}
            title={n}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px 2px 2px', borderRadius: borderRadius.round, background: colors.surfaceSecondaryStrong }}
          >
            {iconUrl ? (
              <img src={iconUrl} alt={n} style={{ width: 20, height: 20, borderRadius: '50%', objectFit: 'cover' }} />
            ) : (
              <span
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: '50%',
                  background: colors.primarySoft,
                  color: colors.primary,
                  fontSize: 10,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                {n.charAt(0)}
              </span>
            )}
            <span style={{ fontSize: 12, color: colors.textSecondary, maxWidth: 72, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {n}
            </span>
          </span>
        );
      })}
    </div>
  );
  return (
    <HarmonyCard style={{ marginBottom: spacing.sm }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
        <BattleSourceChip label={t(battleSourceLabelKey(matchType))} />
        <span style={{ flex: 1 }} />
        <BattleResultChip result={result} />
      </div>
      {myPetNames.length > 0 && (
        <>
          <div style={{ fontSize: 11, fontWeight: 500, color: colors.textTertiary, marginTop: spacing.sm, marginBottom: 4 }}>
            {t('pet_config_battle_my_side')}
          </div>
          {avatarRow(myPetNames, 'my')}
        </>
      )}
      {opponentPetNames.length > 0 && (
        <>
          <div style={{ fontSize: 11, fontWeight: 500, color: colors.textTertiary, marginTop: spacing.sm, marginBottom: 4 }}>
            {t('pet_config_battle_opponent_side')}
          </div>
          {avatarRow(opponentPetNames, 'opp')}
        </>
      )}
      <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: spacing.xs }}>
        {battleTime(endedAt)}
      </div>
    </HarmonyCard>
  );
}

/**
 * 配置 Tab（对齐 Flutter PetConfigTab：养成 + 加入阵容双子 Tab）。
 *
 * 实际实现效果（D10 对齐 pet_config_tab.dart:123-253,479-565）：
 * - 养成·用户分享：GET /social/pet-builds?search=<宠物名>（服务端 search 匹配 pet_name/title）
 * - 养成·阵容拆分：GET /social/lineup-pets?pet_name=<宠物名>（服务端物化索引 shared_lineup_pets；
 *   pet_form_uid 精确匹配 Web 侧无 formUid 标识，仅走 pet_name 兜底口径）
 * - 阵容：GET /social/lineups?pet_name=<宠物名>（服务端 team_snapshot_json 匹配）；
 * - 实战数据分区（AL 对齐 Flutter 养成Tab分区3 + 阵容Tab分区2）：数据源 = 本地对局库
 *   battleRecordStore 的 myTeamSnapshot/opponentTeamSnapshot（TeamSpec JSON）按精灵名反查，
 *   无服务端协议依赖，本地数据不受登录门控
 * - 三类卡片作者行点击跳 /u/:userId；拆分卡点击跳来源阵容详情
 * - 未登录显示登录提示（仅服务端分区）；空数据 / 加载失败各有兜底文案。
 */
function ConfigTab({ petName, family, form, catalog }: {
  petName: string;
  family: PetFamily;
  /** 当前选中形态（培养参考按形态定位，getFormTrainingRef 三级兜底） */
  form: PetFormEntry;
  catalog: PetFamily[];
}) {
  const { t } = useTranslation();
  const [subTab, setSubTab] = useState(0);
  const navigate = useNavigate();
  const isLoggedIn = useAuthStore((s) => s.account !== null);

  // ── 实战数据（AL：本地对局库，无服务端依赖；精灵匹配名集 = 家族名 + 全形态名） ──
  const matchNames = useMemo(() => {
    const set = new Set<string>([petName]);
    for (const f of family.forms) set.add(f.petName);
    return set;
  }, [petName, family]);
  /** 形态名 → 小头像 URL 反查表（快照无头像，阵容卡头像行消费；对齐 Flutter PetAvatarRow 经图鉴反查） */
  const iconByName = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const f of catalog) {
      for (const form of f.forms) map.set(form.petName, petAvatarUrl(f.name, form));
    }
    return map;
  }, [catalog]);
  const battleRecords = useMemo(
    () => loadBattleRecords().filter((r) => isBattleDataMatchType(r.matchType)),
    // petName 变化即重读（本地库写入在他页完成，进入本页时一次性快照）
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [petName],
  );
  /** 养成Tab实战数据：双方快照中含该精灵的（对局, 精灵, 该精灵视角胜负）条目（双方都在 → 两条，对齐 Flutter） */
  const battleBuilds = useMemo(() => {
    const out: Array<{ record: BattleRecord; pet: Record<string, unknown>; result: BattleRecord['result'] }> = [];
    for (const record of battleRecords) {
      const myPet = petsOfTeamSnapshot(record.myTeamSnapshot).find((p) => typeof p.name === 'string' && matchNames.has(p.name));
      if (myPet) out.push({ record, pet: myPet, result: record.result });
      const oppPet = petsOfTeamSnapshot(record.opponentTeamSnapshot).find((p) => typeof p.name === 'string' && matchNames.has(p.name));
      if (oppPet) out.push({ record, pet: oppPet, result: invertBattleResult(record.result) });
    }
    return out;
  }, [battleRecords, matchNames]);
  /** 阵容Tab实战数据：双方任一精灵命中即收录（整卡展示双方全阵容，对齐 Flutter BattleDataLineupCard） */
  const battleLineups = useMemo(
    () =>
      battleRecords.filter((record) =>
        [...petNamesOfTeamSnapshot(record.myTeamSnapshot), ...petNamesOfTeamSnapshot(record.opponentTeamSnapshot)].some((n) =>
          matchNames.has(n),
        ),
      ),
    [battleRecords, matchNames],
  );

  const [builds, setBuilds] = useState<PetBuildShareSummary[] | null>(null);
  const [extracted, setExtracted] = useState<LineupExtractedPetBuild[] | null>(null);
  const [lineups, setLineups] = useState<PlazaLineup[] | null>(null);
  const [buildFailed, setBuildFailed] = useState(false);
  const [extractedFailed, setExtractedFailed] = useState(false);
  const [lineupFailed, setLineupFailed] = useState(false);
  /** 拆分卡行内展开明细（对齐 Flutter lineup_extracted_build_detail_page 配置详情卡；单卡手风琴） */
  const [extractedExpandedId, setExtractedExpandedId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setBuilds(null);
    setBuildFailed(false);
    socialApi
      .listPetBuilds({ search: petName, pageSize: 20 })
      .then((list) => !cancelled && setBuilds(list))
      .catch(() => !cancelled && setBuildFailed(true));
    return () => {
      cancelled = true;
    };
  }, [petName]);

  // 养成·阵容拆分（D10：/social/lineup-pets 物化索引，替代客户端拆分）
  useEffect(() => {
    let cancelled = false;
    setExtracted(null);
    setExtractedFailed(false);
    socialApi
      .listLineupPets({ petName })
      .then((list) => !cancelled && setExtracted(list))
      .catch(() => !cancelled && setExtractedFailed(true));
    return () => {
      cancelled = true;
    };
  }, [petName]);

  useEffect(() => {
    let cancelled = false;
    setLineups(null);
    setLineupFailed(false);
    socialApi
      .listLineups({ petName, pageSize: 20 })
      .then((list) => !cancelled && setLineups(list))
      .catch(() => !cancelled && setLineupFailed(true));
    return () => {
      cancelled = true;
    };
  }, [petName]);

  /** 简短时间展示（统一 `YYYY年MM月DD日 HH:mm`）。 */
  const fmtDate = (iso: string) => formatDateTime(iso, '');

  const loginHint = isLoggedIn ? null : (
    <div style={{ fontSize: 12, color: colors.textTertiary, padding: '16px 0' }}>
      {t('pet_config_login_hint')}
    </div>
  );

  /** 卡片作者行（D10 对齐 Flutter onAuthorTap：仅头像/用户名可点击跳作者主页，不触发卡片跳转）。 */
  const authorRow = (authorAccountId: string, authorName: string | null, createdAt: string, authorAvatarUrl?: string | null) => (
    <div
      role="button"
      tabIndex={0}
      onClick={(e) => {
        e.stopPropagation();
        navigate(`/u/${authorAccountId}`);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          navigate(`/u/${authorAccountId}`);
        }
      }}
      style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm, cursor: 'pointer' }}
    >
      {/* 作者头像（ADR-049：阵容/投稿两域已回填 author_avatar_url；空值回落 '·' 首字符占位） */}
      <UserAvatar name={authorName ?? '·'} url={authorAvatarUrl} size={24} fontSize={11} />
      <span
        style={{
          fontSize: 12,
          fontWeight: 500,
          color: colors.text,
          flex: 1,
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {authorName ?? t('plaza_detail_view_author')}
      </span>
      <span style={{ fontSize: 11, color: colors.textTertiary, flexShrink: 0 }}>{fmtDate(createdAt)}</span>
    </div>
  );

  /** 拆分卡信息标签（对齐 Flutter _InfoChip：性格/血脉/个体加点）。 */
  const infoChip = (label: string) => (
    <span
      style={{
        display: 'inline-block',
        padding: '2px 8px',
        borderRadius: borderRadius.round,
        background: colors.surfaceSecondaryStrong,
        fontSize: 11,
        color: colors.textSecondary,
      }}
    >
      {label}
    </span>
  );

  /** 拆分卡展开明细行（对齐 Flutter lineup_extracted_build_detail_page _InfoRow；value 空不渲染）。 */
  const detailRow = (label: string, value: string | null | undefined) =>
    value ? (
      <div key={label} style={{ display: 'flex', gap: spacing.sm, fontSize: 12, marginBottom: 4 }}>
        <span style={{ color: colors.textTertiary, flexShrink: 0 }}>{label}</span>
        <span style={{ color: colors.text, minWidth: 0, overflowWrap: 'anywhere' }}>{value}</span>
      </div>
    ) : null;

  /** 拆分卡成员快照字段（Web/Flutter 发布字段命名有差异，除 pet_name 外一律兜底可缺）：
   *  Flutter：nature_name/skill_names/iv_boosted_stats/bloodline_type/types/skill_types/ball_type；
   *  Web：nature/skills/bloodline（Web 发布无 types/IV 加点名/球类型，对应项不展示）。 */
  const memberInfo = (snapshot: Record<string, unknown> | null) => {
    if (!snapshot) return null;
    const strList = (...vs: unknown[]): string[] => {
      const out: string[] = [];
      for (const v of vs) {
        if (Array.isArray(v)) out.push(...v.filter((n): n is string => typeof n === 'string'));
      }
      return out;
    };
    return {
      natureName:
        (typeof snapshot.nature_name === 'string' && snapshot.nature_name) ||
        (typeof snapshot.nature === 'string' ? snapshot.nature : '') ||
        '',
      skillNames: strList(snapshot.skill_names, snapshot.skill_ids, snapshot.skills),
      skillTypes: strList(snapshot.skill_types),
      ivBoosted: strList(snapshot.iv_boosted_stats),
      types: strList(snapshot.types),
      bloodlineType: typeof snapshot.bloodline_type === 'string' ? snapshot.bloodline_type : null,
      bloodlineElement: typeof snapshot.bloodline_element === 'string' ? snapshot.bloodline_element : null,
      ballType: normalizeBallTypeKey(typeof snapshot.ball_type === 'string' ? snapshot.ball_type : null),
    };
  };

  /** 拆分卡属性名 → 枚举反查（Flutter 发布 types 为中文标签如「电」；未知枚举原样兜底）。 */
  const resolveTypeEnum = (raw: string): string | null => {
    if (raw in typeColorMap) return raw;
    const hit = Object.entries(typeColorMap).find(([, info]) => info.label === raw);
    return hit ? hit[0] : null;
  };

  return (
    <div>
      <div style={{ display: 'flex', gap: 4, marginBottom: spacing.md, borderBottom: `1px solid ${colors.border}` }}>
        {[t('pet_detail_training'), t('pet_detail_lineup')].map((label, i) => (
          <button
            key={label}
            onClick={() => setSubTab(i)}
            style={{
              padding: '10px 18px',
              border: 'none',
              borderBottom: `2px solid ${subTab === i ? colors.primary : 'transparent'}`,
              background: 'transparent',
              color: subTab === i ? colors.primary : colors.textSecondary,
              fontWeight: subTab === i ? 600 : 400,
              fontSize: 14,
              cursor: 'pointer',
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab === 0 ? (
        /* ── 养成子 Tab：精灵培养投稿 ── */
        <div>
          {/* ── 分区 0：培养参考（ADR-093 wiki 使用分布，2026-10-14 自工具-数据迁入；
              当前形态无参考样本时整个分区自隐藏，无登录门控） ── */}
          <PetTrainingReferenceSection form={form} />
          <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 2 }}>{t('pet_config_share_header')}</div>
          <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.sm }}>
            {t('pet_config_share_desc')}
          </div>
          {loginHint}
          {buildFailed ? (
            <div style={{ fontSize: 13, color: colors.textTertiary, padding: '16px 0' }}>{t('pet_config_load_failed')}</div>
          ) : builds === null ? (
            <div style={{ fontSize: 13, color: colors.textTertiary, padding: '16px 0' }}>{t('pet_config_loading')}</div>
          ) : builds.length === 0 ? (
            <div style={{ fontSize: 13, color: colors.textTertiary, padding: '16px 0' }}>{t('pet_config_empty_training')}</div>
          ) : (
            builds.map((b) => (
              <HarmonyCard
                key={b.id}
                onClick={() => navigate(`/builds/${b.id}`)}
                style={{ marginBottom: spacing.sm }}
              >
                {authorRow(b.author_account_id, b.author_name, b.created_at, b.author_avatar_url)}
                <div style={{ fontWeight: 600, fontSize: 15 }}>{b.title}</div>
                <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4 }}>
                  {b.pet_name}
                  {b.pet_types ? ` · ${b.pet_types}` : ''}
                </div>
                <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 4 }}>
                  {t('pet_config_like')} {b.like_count} · {t('pet_config_comment')} {b.comment_count}
                </div>
              </HarmonyCard>
            ))
          )}

          {/* ── 分区 2：阵容拆分（D10 对齐 Flutter 服务端拆分 /social/lineup-pets） ── */}
          <div style={{ fontWeight: 600, fontSize: 15, marginTop: spacing.lg, marginBottom: 2 }}>
            {t('pet_config_extract_header')}
          </div>
          <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.sm }}>
            {t('pet_config_extract_desc')}
          </div>
          {loginHint}
          {extractedFailed ? (
            <div style={{ fontSize: 13, color: colors.textTertiary, padding: '16px 0' }}>{t('pet_config_load_failed')}</div>
          ) : extracted === null ? (
            <div style={{ fontSize: 13, color: colors.textTertiary, padding: '16px 0' }}>{t('pet_config_loading')}</div>
          ) : extracted.length === 0 ? (
            <div style={{ fontSize: 13, color: colors.textTertiary, padding: '16px 0' }}>{t('pet_config_extract_empty')}</div>
          ) : (
            extracted.map((x) => {
              const member = memberInfo(x.member_snapshot);
              const isExpanded = extractedExpandedId === x.id;
              const bloodlineLabel =
                member?.bloodlineType === 'leader'
                  ? t('pet_config_bloodline_leader')
                  : member?.bloodlineType === 'type'
                    ? t('pet_config_bloodline_type', { element: getTypeName(t, member.bloodlineElement ?? '') })
                    : member?.bloodlineType != null
                      ? t('pet_config_bloodline_none')
                      : null;
              return (
                <HarmonyCard
                  key={x.id}
                  onClick={() => navigate(`/lineups/${x.lineup_id}?pet=${x.member_index}`)}
                  style={{ marginBottom: spacing.sm }}
                >
                  {/* 来源阵容标签（点击跳来源阵容详情并深链到本精灵成员，?pet= 对齐 Flutter initialPetIndex） */}
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate(`/lineups/${x.lineup_id}?pet=${x.member_index}`);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        navigate(`/lineups/${x.lineup_id}?pet=${x.member_index}`);
                      }
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      maxWidth: '100%',
                      padding: '2px 8px',
                      borderRadius: borderRadius.sm,
                      background: colors.primarySoft,
                      color: colors.primary,
                      fontSize: 11,
                      marginBottom: spacing.sm,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                    }}
                  >
                    {t('pet_config_source_lineup')}：{x.lineup_title}
                  </span>
                  {authorRow(x.author_account_id, x.author_name || null, x.created_at, x.author_avatar_url)}
                  <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
                    <span style={{ fontWeight: 600, fontSize: 15 }}>{x.pet_name}</span>
                    {member?.types.map((ty) => {
                      const enumKey = resolveTypeEnum(ty);
                      return enumKey ? <TypeIcon key={ty} type={enumKey} size={14} /> : null;
                    })}
                    <span style={{ flex: 1 }} />
                    {/* 行内展开明细（对齐 Flutter 独立详情页的低成本替代：配置详情卡字段；点击不触发卡片跳转） */}
                    <button
                      data-testid={`extract_detail_toggle_${x.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setExtractedExpandedId((cur) => (cur === x.id ? null : x.id));
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 2,
                        border: 'none',
                        background: 'transparent',
                        color: colors.primary,
                        fontSize: 12,
                        cursor: 'pointer',
                        padding: 0,
                        flexShrink: 0,
                      }}
                    >
                      {isExpanded ? t('collapse') : t('expand')}
                      {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                    </button>
                  </div>
                  {!isExpanded && (member?.natureName || bloodlineLabel || (member?.ivBoosted.length ?? 0) > 0) && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: spacing.sm }}>
                      {member?.natureName ? infoChip(member.natureName) : null}
                      {bloodlineLabel ? infoChip(bloodlineLabel) : null}
                      {member?.ivBoosted.map((s) => (
                        <span key={s}>{infoChip(s)}</span>
                      ))}
                    </div>
                  )}
                  {!isExpanded && member && member.skillNames.length > 0 && (
                    <div
                      style={{
                        fontSize: 12,
                        color: colors.textSecondary,
                        marginTop: spacing.sm,
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                    >
                      {member.skillNames.join(' / ')}
                    </div>
                  )}
                  {isExpanded && (
                    /* 展开明细（对齐 Flutter lineup_extracted_build_detail_page _buildDetailCard：性格/个体加点/血脉/咕噜球 + 技能逐条带属性图标） */
                    <div style={{ marginTop: spacing.sm, paddingTop: spacing.sm, borderTop: `1px dashed ${colors.border}` }}>
                      {member && (
                        <>
                          {detailRow(t('pet_build_edit_nature'), member.natureName || null)}
                          {detailRow(t('pet_build_detail_iv_label'), member.ivBoosted.length > 0 ? member.ivBoosted.join('  ') : null)}
                          {detailRow(t('pet_build_edit_bloodline'), bloodlineLabel)}
                          {detailRow(t('pet_build_detail_ball_label'), member.ballType ? ballLabelOf(t, member.ballType) : null)}
                        </>
                      )}
                      {member && member.skillNames.length > 0 && (
                        <div style={{ marginTop: 6 }}>
                          <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: 4 }}>{t('pet_build_edit_skill')}</div>
                          {member.skillNames.map((name, i) => {
                            const enumKey = member.skillTypes.length > i ? resolveTypeEnum(member.skillTypes[i]) : null;
                            return (
                              <div key={`${name}-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: colors.textSecondary, marginBottom: 2 }}>
                                {enumKey ? <TypeIcon type={enumKey} size={13} /> : null}
                                <span>{name}</span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </HarmonyCard>
              );
            })
          )}

          {/* ── 分区 3：实战数据（AL 对齐 Flutter pet_config_tab.dart:226-251；数据源=本地对局库，无登录门控） ── */}
          <div style={{ fontWeight: 600, fontSize: 15, marginTop: spacing.lg, marginBottom: 2 }}>
            {t('pet_config_battle_data_header')}
          </div>
          <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.sm }}>
            {t('pet_config_battle_data_desc_builds')}
          </div>
          {battleBuilds.length === 0 ? (
            <>
              <div style={{ fontSize: 13, color: colors.textTertiary, padding: '16px 0' }}>
                {t('pet_config_battle_data_empty')}
              </div>
              {/* ADR-124 P4（2026-10-15）：本地无该精灵对局 → BWIKI 参考配装兜底
                  （〔参考〕口径戳 + 样本数；无 pvp 样本时组件自隐藏，不出空壳） */}
              <PetBattleDataWikiFallback form={form} />
            </>
          ) : (
            battleBuilds.map(({ record, pet, result }, i) => {
              const rawSkills = Array.isArray(pet.skills) ? pet.skills : [];
              const skillNames = rawSkills
                .map((s) =>
                  s && typeof s === 'object' && typeof (s as Record<string, unknown>).name === 'string'
                    ? ((s as Record<string, unknown>).name as string)
                    : '',
                )
                .filter((n) => n.length > 0);
              return (
                <BattleDataPetBuildCard
                  key={`battle_build_${record.id}_${i}`}
                  matchType={record.matchType}
                  result={result}
                  natureName={typeof pet.nature_name === 'string' ? pet.nature_name : ''}
                  traitName={typeof pet.trait_name === 'string' ? pet.trait_name : ''}
                  bloodlineType={typeof pet.bloodline_type === 'string' ? pet.bloodline_type : null}
                  bloodlineElement={typeof pet.bloodline_element === 'string' ? pet.bloodline_element : null}
                  skillNames={skillNames}
                  endedAt={record.endedAt}
                />
              );
            })
          )}
        </div>
      ) : (
        /* ── 阵容子 Tab：包含该精灵的公开阵容 ── */
        <div>
          <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 2 }}>{t('pet_config_lineup_header')}</div>
          <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.sm }}>
            {t('pet_config_lineup_desc')}
          </div>
          {loginHint}
          {lineupFailed ? (
            <div style={{ fontSize: 13, color: colors.textTertiary, padding: '16px 0' }}>{t('pet_config_load_failed')}</div>
          ) : lineups === null ? (
            <div style={{ fontSize: 13, color: colors.textTertiary, padding: '16px 0' }}>{t('pet_config_loading')}</div>
          ) : lineups.length === 0 ? (
            <div style={{ fontSize: 13, color: colors.textTertiary, padding: '16px 0' }}>{t('pet_config_empty_lineup')}</div>
          ) : (
            /* ADR-090：宽屏网格化（compact 1 / medium 2 / expanded 3，同行等高）；「实战数据」区保持单列 */
            <ResponsiveCardGrid>
              {lineups.map((l) => {
                const pets = petNamesFromSnapshot(l.team_snapshot_json ?? null);
                return (
                  <HarmonyCard
                    key={l.id}
                    onClick={() => navigate(`/lineups/${l.id}`)}
                    style={{ height: '100%' }}
                  >
                    {authorRow(l.author_account_id, l.author_name ?? null, l.created_at, l.author_avatar_url)}
                    <div style={{ fontWeight: 600, fontSize: 15 }}>{l.title}</div>
                    <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {pets.join('、')}
                    </div>
                    <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 4 }}>
                      {t('pet_config_like')} {l.like_count} · {t('pet_config_comment')} {l.comment_count}
                    </div>
                  </HarmonyCard>
                );
              })}
            </ResponsiveCardGrid>
          )}

          {/* ── 分区 2：实战数据（AL 对齐 Flutter pet_config_tab.dart:535-565；本地对局库阵容快照，可能残缺仅供参考） ── */}
          <div style={{ fontWeight: 600, fontSize: 15, marginTop: spacing.lg, marginBottom: 2 }}>
            {t('pet_config_battle_data_header')}
          </div>
          <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.sm }}>
            {t('pet_config_battle_data_desc_lineups')}
          </div>
          {battleLineups.length === 0 ? (
            <div style={{ fontSize: 13, color: colors.textTertiary, padding: '16px 0' }}>
              {t('pet_config_battle_data_empty')}
            </div>
          ) : (
            battleLineups.map((record) => (
              <BattleDataLineupCard
                key={`battle_lineup_${record.id}`}
                matchType={record.matchType}
                result={record.result}
                myPetNames={petNamesOfTeamSnapshot(record.myTeamSnapshot)}
                opponentPetNames={petNamesOfTeamSnapshot(record.opponentTeamSnapshot)}
                endedAt={record.endedAt}
                iconByName={iconByName}
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}

/** 精灵详情*/
export default function PetDetailPage() {
  const { t } = useTranslation();
  const { petId } = useParams<{ petId: string }>();
  // ADR-048 F-1：精灵详情浏览（实体级事件；page_view 只有页面维度）。
  useEffect(() => {
    if (petId) trackEvent(TrackEvents.PET_DETAIL_VIEW, { pet_id: petId });
  }, [petId]);
  // deep-link：?form={formId} 定位到指定形态（D4 进化链节点跳转入口）
  const [searchParams] = useSearchParams();
  const formParam = Number(searchParams.get('form'));
  const [catalog, setCatalog] = useState<PetFamily[] | null>(null);
  const [chart, setChart] = useState<TypeChart | null>(null);
  const [terms, setTerms] = useState<TermGlossaryEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [formIndex, setFormIndex] = useState(0);
  const [tab, setTab] = useState<TabKey>('pet_detail_tab_profile');

  useEffect(() => {
    loadTermGlossaryEntries().then(setTerms).catch(() => setTerms([]));
  }, []);

  useEffect(() => {
    Promise.all([loadPetCatalog(), loadTypeChart()])
      .then(([c, t]) => {
        setCatalog(c);
        setChart(t);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const family = useMemo(
    () => catalog?.find((f) => f.id === Number(petId)) ?? null,
    [catalog, petId],
  );
  // 面包屑末级显示精灵名（路由表只能给出「精灵详情」这类通用文案）。
  useBreadcrumbTitle(family?.name);

  // 切换精灵 / deep-link form 参数变化时重置形态与 Tab（form 参数命中形态则定位之）
  useEffect(() => {
    const idx =
      family && Number.isFinite(formParam) && formParam > 0
        ? family.forms.findIndex((f) => f.formId === formParam)
        : -1;
    // 2026-11-24：无 form 参数时默认停**主形态**（isPrimaryForm→default→first，petCatalog
    // 已算好），禁止写死下标 0——11-22 补形态后部分族系 forms[0] 是「首领形态」，
    // 「白金独角兽」页会默认打开「伊里斯·首领形态」（首领形态不是最高阶，用户已裁定）。
    const mainIdx = family ? family.forms.indexOf(family.mainForm) : -1;
    setFormIndex(idx >= 0 ? idx : mainIdx >= 0 ? mainIdx : 0);
    setTab('pet_detail_tab_profile');
  }, [family, formParam]);

  if (error) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.error }}>
        {t('loading')} {error}
      </div>
    );
  }
  if (!catalog) {
    return <div style={{ padding: spacing.xl, color: colors.textSecondary }}>{t('loading')}</div>;
  }
  if (!family) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary }}>
        {t('pet_detail_not_found')}        <div style={{ marginTop: spacing.md }}>
          <Link to="/pets" style={{ color: colors.primary, textDecoration: 'none' }}>
            {t('back')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.xl, maxWidth: 1120, margin: '0 auto' }}>
      <Link to="/pets" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
        {t('pet_detail_back_to_dex')}
      </Link>

      {/* 临时阵容快捷 FAB（D3，右下角悬浮） */}
      <TempLineupFab family={family} form={family.forms[formIndex] ?? family.mainForm} />

      {/* 页面名称标题（当前形态名称） */}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginTop: spacing.md, flexWrap: 'wrap' }}>
        <h1 style={{ ...typography.h2, color: colors.text }}>{family.forms[formIndex]?.petName ?? family.name}</h1>
        {family.forms[formIndex]?.formName && (
          <span style={{ ...typography.body, color: colors.textSecondary }}>
            {family.forms[formIndex]?.formName}
          </span>
        )}
      </div>

      {/* 4-Tab 切换 */}
      <div
        style={{
          display: 'flex',
          gap: 4,
          marginTop: spacing.sm,
          marginBottom: spacing.lg,
          borderBottom: `1px solid ${colors.border}`,
        }}
      >
        {TAB_DEFS.map((key) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            style={{
              padding: '10px 18px',
              border: 'none',
              borderBottom: `2px solid ${tab === key ? colors.primary : 'transparent'}`,
              background: 'transparent',
              color: tab === key ? colors.primary : colors.textSecondary,
              fontWeight: tab === key ? 600 : 400,
              fontSize: 14,
              cursor: 'pointer',
            }}
          >
            {t(key)}
          </button>
        ))}
      </div>

      {tab === 'pet_detail_tab_profile' && (
        <ProfileTab family={family} formIndex={formIndex} setFormIndex={setFormIndex} chart={chart} terms={terms} catalog={catalog} />
      )}
      {tab === 'pet_detail_tab_skills' && <SkillsTab family={family} formIndex={formIndex} terms={terms} />}
      {tab === 'pet_detail_tab_data' && <MatchupTab family={family} formIndex={formIndex} catalog={catalog} />}
      {tab === 'pet_detail_tab_config' && (
        <ConfigTab
          petName={family.name}
          family={family}
          form={family.forms[formIndex] ?? family.mainForm}
          catalog={catalog}
        />
      )}
    </div>
  );
}
