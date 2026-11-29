/**
 * 精灵综合评价详情页（对齐 Flutter evaluation_detail_page.dart:36-351，D2 整页移植）
 *
 * - 五维雷达图（物攻/魔攻/物防/魔防/速度，normalizedScore/100 映射 0-1 尺标）
 * - 耐久评分卡（物防/魔防：百分制分 + 原始分）
 * - Solo / 有队友 Tab 切换（无队友数据时仅 Solo 单 Tab）；队友收益提示卡（teammateNote）
 * - 操作路径表（对齐 EvaluationPathView：标题行+综合分、最优性格 chip、汇总 chips、
 *   逐回合头部+步骤行+事件备注小字）
 * - 数据源：loadEvaluations()（public/data/evaluation_ranking.json，只读离线评价结果）。
 *   5B-3 起操作路径表数据由 public/data/evaluation_detail/<petName__formName>.json
 *   按需单文件拉取（sync-evaluation-data.mjs 产出，~9KB/条含 turns/raw_dps）；
 *   拉取失败/记录无 turns 时路径表回退「暂无操作路径数据」空态，不阻断其余分区。
 * - 入口：EvaluationRankingView 排行行点击（D2）；空数据/未找到 → EmptyState 兜底
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（令牌消费）、L2-011（子组件可复用）
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft } from 'lucide-react';
import { colors, spacing, tint, typography, HarmonyCard, EmptyState, RadarChart, type RadarDimension, borderRadius } from '@loyshowdown/shared-ui';
import { loadEvaluations, type PetEvaluation } from '../data/evaluationCatalog';

// ── 操作路径模型（对齐 Flutter models/evaluation.dart TurnDamageRecord/PathStep） ──

/** 路径单步（对齐 PathStep；v2 真实对战 stateNote 承载事件文本） */
interface EvalPathStep {
  turn: number;
  /** 主攻手/队友1/队友2/敌方 */
  actor: string;
  /** 使用技能/换人/待机 */
  action: string;
  skillName: string | null;
  damage: number | null;
  killsAfter: number | null;
  stateNote: string | null;
}

/** 单回合累计记录（对齐 TurnDamageRecord；path 为累计序列） */
interface EvalTurnRecord {
  turn: number;
  maxDamage: number;
  killedCount: number;
  path: EvalPathStep[];
}

// ── 评价详情文件（5B-3：evaluation_detail/<key>.json 原始 snake_case 契约） ──

/** 路径单步原始形状（skill_name/damage v2 数据缺省 → null，同 Flutter PathStep.fromJson） */
interface RawPathStep {
  turn: number;
  actor: string;
  action: string;
  skill_name?: string | null;
  damage?: number | null;
  kills_after?: number | null;
  state_note?: string | null;
}

/** 单回合原始形状 */
interface RawTurnRecord {
  turn: number;
  max_damage: number;
  killed_count: number;
  path?: RawPathStep[];
}

/** 原始逐回合数组 → 页面模型（缺省字段回退空态口径） */
function toTurnRecords(turns: RawTurnRecord[] | undefined | null): EvalTurnRecord[] {
  if (!Array.isArray(turns)) return [];
  return turns.map((t) => ({
    turn: t.turn,
    maxDamage: t.max_damage,
    killedCount: t.killed_count,
    path: (t.path ?? []).map((s) => ({
      turn: s.turn,
      actor: s.actor,
      action: s.action,
      skillName: s.skill_name ?? null,
      damage: s.damage ?? null,
      killsAfter: s.kills_after ?? null,
      stateNote: s.state_note ?? null,
    })),
  }));
}

/** 四路操作路径（物攻/魔攻 × Solo/有队友；null = 该维度无数据） */
interface EvalTurnsBundle {
  physSolo: EvalTurnRecord[];
  magiSolo: EvalTurnRecord[];
  physMate: EvalTurnRecord[] | null;
  magiMate: EvalTurnRecord[] | null;
}

/**
 * 详情文件会话缓存（ADR-096，2026-10-11）：文件按精灵名键、内容随构建不可变，
 * 会话内同精灵零重拉；HTTP 层放开默认缓存（原先 `no-cache` 每次挂载强制重验）。
 * value 含 null（拉取失败也缓存，避免失败态反复重试闪烁）。
 */
const evalDetailCache = new Map<string, EvalTurnsBundle | null>();

/** 详情文件原始形状（snake_case 契约，四路 turns） */
interface RawEvalDetail {
  physical_attack?: { solo?: { turns?: RawTurnRecord[] }; with_teammate?: { turns?: RawTurnRecord[] } };
  magic_attack?: { solo?: { turns?: RawTurnRecord[] }; with_teammate?: { turns?: RawTurnRecord[] } };
}

/** 拉取并解析逐精灵详情文件（会话缓存优先） */
function loadEvalTurnsBundle(petName: string, formName: string): Promise<EvalTurnsBundle | null> {
  const cacheKey = `${petName}__${formName}`;
  const cached = evalDetailCache.get(cacheKey);
  if (cached !== undefined) return Promise.resolve(cached);
  const key = encodeURIComponent(cacheKey);
  return fetch(`${import.meta.env.BASE_URL}data/evaluation_detail/${key}.json`)
    .then((resp) => (resp.ok ? resp.json() : null))
    .then((raw: RawEvalDetail | null) => {
      const bundle: EvalTurnsBundle | null = raw
        ? {
            physSolo: toTurnRecords(raw?.physical_attack?.solo?.turns),
            magiSolo: toTurnRecords(raw?.magic_attack?.solo?.turns),
            physMate: raw?.physical_attack?.with_teammate ? toTurnRecords(raw.physical_attack.with_teammate.turns) : null,
            magiMate: raw?.magic_attack?.with_teammate ? toTurnRecords(raw.magic_attack.with_teammate.turns) : null,
          }
        : null;
      evalDetailCache.set(cacheKey, bundle);
      return bundle;
    })
    .catch(() => {
      evalDetailCache.set(cacheKey, null);
      return null;
    });
}

// ── 子组件 ──

/** 汇总小标签（对齐 _SummaryChip：8% 底色 + label 灰 + value 彩色加粗） */
function SummaryChip({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: borderRadius.sm, background: tint(color, 8) }}>
      <span style={{ fontSize: 11, color: colors.textTertiary }}>{label}</span>
      <span style={{ fontSize: 11, fontWeight: 700, color: color }}>{value}</span>
    </span>
  );
}

/**
 * 评价操作路径展示（对齐 Flutter EvaluationPathView widgets/evaluation_path_view.dart:20-313）。
 * 标题行（标题+综合分）→ 最优性格 chip → 汇总 chips（回合/总伤害/击杀）→ 逐回合段+步骤行。
 */
function EvaluationPathView({
  turns,
  title,
  bestNature,
  finalScore,
}: {
  turns: EvalTurnRecord[];
  title: string;
  bestNature?: string | null;
  finalScore?: number | null;
}) {
  const { t } = useTranslation();

  if (turns.length === 0) {
    return (
      <HarmonyCard padding={16}>
        <div style={{ textAlign: 'center', fontSize: 14, color: `${colors.text}66` }}>{t('eval_detail_path_empty')}</div>
      </HarmonyCard>
    );
  }

  const last = turns[turns.length - 1];
  const totalTurns = turns.length;
  const totalDamage = last.maxDamage;
  const totalKills = last.killedCount;

  return (
    <HarmonyCard padding={12}>
      {/* 标题行（标题 + 综合分） */}
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>{title}</span>
        {finalScore != null && (
          <span style={{ flex: 1, textAlign: 'right', fontSize: 12, fontWeight: 600, color: colors.primary }}>
            {t('eval_detail_final_score', { value: finalScore.toFixed(1) })}
          </span>
        )}
      </div>
      {/* 最优性格 chip */}
      {bestNature && (
        <div style={{ marginTop: 4, marginBottom: 4 }}>
          <span style={{ display: 'inline-block', padding: '2px 10px', borderRadius: borderRadius.round, background: `${colors.primary}14`, fontSize: 11, fontWeight: 600, color: colors.primary }}>
            {t('eval_detail_best_nature', { name: bestNature })}
          </span>
        </div>
      )}
      <div style={{ height: 8 }} />
      {/* 汇总行 */}
      <div style={{ display: 'flex', gap: 8 }}>
        <SummaryChip label={t('eval_detail_turns')} value={String(totalTurns)} color={colors.primary} />
        <SummaryChip label={t('eval_detail_total_damage')} value={String(totalDamage)} color={colors.success} />
        <SummaryChip label={t('eval_detail_kills')} value={String(totalKills)} color={colors.warning} />
      </div>
      <div style={{ height: 12 }} />
      {/* 逐回合路径段 */}
      {turns.map((record) => (
        <div key={record.turn} style={{ marginBottom: 8 }}>
          {/* 回合头（累计伤害/击杀口径，对齐 _buildTurnSection） */}
          <div style={{ width: '100%', padding: '4px 8px', borderRadius: borderRadius.sm, background: `${colors.border}4D`, fontSize: 11, fontWeight: 600, color: `${colors.text}99` }}>
            {t('eval_detail_turn_header', { turn: record.turn, damage: record.maxDamage, kills: record.killedCount })}
          </div>
          {/* 路径步（累计序列仅筛本回合新增步骤） */}
          {record.path
            .filter((s) => s.turn === record.turn)
            .map((step, i) => (
              <div key={i} style={{ padding: '2px 4px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 0 }}>
                  <span style={{ width: 48, fontSize: 11, color: `${colors.text}99`, flexShrink: 0 }}>{step.actor}</span>
                  <span style={{ width: 56, fontSize: 11, fontWeight: 600, color: colors.text, flexShrink: 0 }}>{step.action}</span>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 11, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {step.skillName ?? '-'}
                  </span>
                  <span
                    style={{
                      width: 48,
                      textAlign: 'right',
                      fontSize: 11,
                      flexShrink: 0,
                      fontWeight: step.damage != null && step.damage > 0 ? 600 : 400,
                      color: step.damage != null && step.damage > 0 ? colors.error : colors.text,
                    }}
                  >
                    {step.damage ?? '-'}
                  </span>
                  <span style={{ width: 32, textAlign: 'right', fontSize: 11, fontWeight: step.killsAfter != null && step.killsAfter > 0 ? 600 : 400, color: colors.text, flexShrink: 0 }}>
                    {step.killsAfter ?? '-'}
                  </span>
                </div>
                {/* v2 真实对战事件文本（主伤害行下方浅色小字） */}
                {step.stateNote && (
                  <div style={{ paddingLeft: 104, fontSize: 11, color: `${colors.text}73`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {step.stateNote}
                  </div>
                )}
              </div>
            ))}
        </div>
      ))}
    </HarmonyCard>
  );
}

/** 区块小标题（对齐 titleSmall w600） */
function SectionLabel({ children }: { children: ReactNode }) {
  return <div style={{ fontSize: 14, fontWeight: 600, color: colors.text, marginBottom: 8 }}>{children}</div>;
}

// ── 页面 ──

/** 精灵综合评价详情页 */
export default function EvaluationDetailPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { petName: routePetName } = useParams<{ petName: string }>();
  const [searchParams] = useSearchParams();
  const petName = decodeURIComponent(routePetName ?? '');
  const formParam = searchParams.get('form');

  const [evalData, setEvalData] = useState<PetEvaluation | null | undefined>(undefined); // undefined=加载中
  /** Solo / 有队友 Tab（对齐 _tabController） */
  const [activeTab, setActiveTab] = useState<'solo' | 'teammate'>('solo');
  /** 操作路径数据（5B-3 按需详情文件；null=未拉取/拉取失败 → 路径表空态） */
  const [turns, setTurns] = useState<EvalTurnsBundle | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadEvaluations().then((list) => {
      if (cancelled) return;
      const found = list.find((e) => e.petName === petName && (e.formName ?? '') === (formParam ?? ''));
      setEvalData(found ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [petName, formParam]);

  // 5B-3：命中排行记录后按需拉取逐精灵详情文件（ADR-096 起经会话缓存，见 loadEvalTurnsBundle）
  useEffect(() => {
    if (!evalData) return;
    let cancelled = false;
    loadEvalTurnsBundle(evalData.petName, evalData.formName ?? '').then((bundle) => {
      if (!cancelled) setTurns(bundle);
    });
    return () => {
      cancelled = true;
    };
  }, [evalData]);

  /** 是否有队友数据（对齐 _hasTeammate：任一攻击维度有队友结果 → 双 Tab） */
  const hasTeammate = useMemo(() => {
    if (!evalData) return false;
    return evalData.physicalAttack.withTeammate != null || evalData.magicAttack.withTeammate != null;
  }, [evalData]);

  const radarDimensions = useMemo<RadarDimension[]>(() => {
    if (!evalData) return [];
    // P3 起五维已归一化到 0-100，直接 /100 映射（对齐 _buildRadarSection）
    const dim = (label: string, score: number): RadarDimension => ({
      label,
      normalizedValue: Math.max(0, Math.min(1, score / 100)),
      displayValue: score.toFixed(0),
    });
    return [
      dim(t('eval_detail_dim_phys_atk'), evalData.physicalAttack.solo.normalizedScore),
      dim(t('eval_detail_dim_magi_atk'), evalData.magicAttack.solo.normalizedScore),
      dim(t('eval_detail_dim_phys_def'), evalData.physicalDurability.score),
      dim(t('eval_detail_dim_magi_def'), evalData.magicDurability.score),
      dim(t('eval_detail_dim_speed'), evalData.speed.score),
    ];
  }, [evalData, t]);

  if (evalData === undefined) {
    return (
      <div style={{ maxWidth: 640, margin: '0 auto' }}>
        <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('loading')}…</div>
      </div>
    );
  }

  if (evalData === null) {
    return (
      <div style={{ maxWidth: 640, margin: '0 auto' }}>
        <TopBar title={petName || t('eval_detail_title')} onBack={() => navigate(-1)} />
        <EmptyState icon="📊" title={t('eval_detail_not_found')} subtitle={t('eval_detail_not_found_hint')} />
      </div>
    );
  }

  const evalTitle = evalData.formName ? `${evalData.petName} · ${evalData.formName}` : evalData.petName;
  const physNote = evalData.physicalAttack.teammateNote;
  const magiNote = evalData.magicAttack.teammateNote;

  return (
    <div style={{ maxWidth: 640, margin: '0 auto', paddingBottom: 24 }}>
      {/* 顶栏（对齐 AppBar centerTitle title） */}
      <TopBar title={evalTitle} onBack={() => navigate(-1)} />

      {/* ── 五维雷达图 ── */}
      <SectionLabel>{t('eval_detail_five_dims')}</SectionLabel>
      <div style={{ width: 280, maxWidth: '100%' }}>
        <RadarChart nVertices={5} dimensions={radarDimensions} size={280} />
      </div>

      <div style={{ height: 12 }} />

      {/* ── 耐久评分（对齐 _buildDurabilitySection：双卡并列） ── */}
      <SectionLabel>{t('eval_detail_durability')}</SectionLabel>
      <div style={{ display: 'flex', gap: 8 }}>
        {(
          [
            { label: t('eval_detail_phys_durability'), dur: evalData.physicalDurability },
            { label: t('eval_detail_magi_durability'), dur: evalData.magicDurability },
          ] as const
        ).map(({ label, dur }) => (
          <HarmonyCard key={label} padding={12}>
            <div style={{ fontSize: 12, color: `${colors.text}99` }}>{label}</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: colors.primary, marginTop: 4 }}>{dur.score.toFixed(0)} {t('eval_detail_points')}</div>
            <div style={{ fontSize: 12, color: `${colors.text}66`, marginTop: 2 }}>{t('eval_detail_raw_score', { value: dur.raw.toFixed(0) })}</div>
          </HarmonyCard>
        ))}
      </div>

      <div style={{ height: 12 }} />

      {/* ── Solo / 有队友 Tab（对齐 _buildTabs） ── */}
      <div style={{ display: 'flex', gap: 4, borderBottom: `1px solid ${colors.border}`, marginBottom: 8 }}>
        {(['solo', ...(hasTeammate ? (['teammate'] as const) : [])] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            style={{
              padding: '8px 16px',
              border: 'none',
              borderBottom: `2px solid ${activeTab === tab ? colors.primary : 'transparent'}`,
              background: 'transparent',
              color: activeTab === tab ? colors.primary : colors.textSecondary,
              fontWeight: activeTab === tab ? 600 : 400,
              fontSize: 14,
              cursor: 'pointer',
            }}
          >
            {tab === 'solo' ? t('eval_detail_tab_solo') : t('eval_detail_tab_teammate')}
          </button>
        ))}
      </div>

      {/* v2 队友收益较低提示（2v1 收益不高于 Solo 时展示原因；对齐 _buildTabs 提示卡常显于 Tab 区内） */}
      {(physNote || magiNote) && (
        <HarmonyCard padding="8px 12px">
          <div style={{ fontSize: 11, color: `${colors.text}8C`, lineHeight: 1.8, whiteSpace: 'pre-line' }}>
            {[physNote ? `${t('eval_detail_dim_phys_atk')}：${physNote}` : '', magiNote ? `${t('eval_detail_dim_magi_atk')}：${magiNote}` : '']
              .filter(Boolean)
              .join('\n')}
          </div>
        </HarmonyCard>
      )}

      <div style={{ height: 8 }} />

      {activeTab === 'solo' ? (
        <>
          {/* 物攻 Solo */}
          <div style={{ marginBottom: 12 }}>
            <EvaluationPathView
              title={t('eval_detail_phys_output')}
              turns={turns?.physSolo ?? []}
              finalScore={evalData.physicalAttack.solo.finalScore}
              bestNature={evalData.physicalAttack.bestNature}
            />
          </div>
          {/* 魔攻 Solo */}
          <EvaluationPathView
            title={t('eval_detail_magi_output')}
            turns={turns?.magiSolo ?? []}
            finalScore={evalData.magicAttack.solo.finalScore}
            bestNature={evalData.magicAttack.bestNature}
          />
        </>
      ) : (
        <>
          {/* 物攻 · 队友 */}
          {evalData.physicalAttack.withTeammate && (
            <div style={{ marginBottom: 12 }}>
              <EvaluationPathView
                title={`${t('eval_detail_phys_output')} · ${t('eval_detail_teammate', { name: evalData.physicalAttack.withTeammate.teammatePetName })}`}
                turns={turns?.physMate ?? []}
                finalScore={evalData.physicalAttack.withTeammate.finalScore}
              />
            </div>
          )}
          {/* 魔攻 · 队友 */}
          {evalData.magicAttack.withTeammate && (
            <EvaluationPathView
              title={`${t('eval_detail_magi_output')} · ${t('eval_detail_teammate', { name: evalData.magicAttack.withTeammate.teammatePetName })}`}
              turns={turns?.magiMate ?? []}
              finalScore={evalData.magicAttack.withTeammate.finalScore}
            />
          )}
        </>
      )}
    </div>
  );
}

/** 顶栏（返回 + 标题，随 PetVersionAdjustmentsPage 既有模式） */
function TopBar({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.lg }}>
      <button
        onClick={onBack}
        style={{
          width: 36,
          height: 36,
          borderRadius: borderRadius.r18,
          border: 'none',
          background: colors.surfaceSecondary,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        <ArrowLeft size={18} color={colors.text} />
      </button>
      <span style={{ ...typography.h3, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
    </div>
  );
}
