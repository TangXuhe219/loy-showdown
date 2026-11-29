/**
 * 精灵数据详情页（对齐 Flutter pet_data_detail_page.dart:54-940，D1 整页移植）
 *
 * - 头部：头像 + 名称 + 梯度徽章（T0 金/T1 紫/T2 蓝/T3 灰，calculatePetTiers 百分位）
 * - 核心数据卡：2×2 统计块（使用次数/胜率(语义色)/胜场负场/使用率占比，占比分母=总对局数）
 * - 对位胜率分区：GET /analytics/matchups（仅赛季口径，min_samples=3，客户端升/降序切换），
 *   行=排名+对手+胜率(语义色)+分组小字（在线X%/助手X%，缺省回退 N次）；点击对手跳详情
 * - 常见队友 Top5：遍历含该精灵的阵容统计共现次数降序；行=排名(前3品牌色加粗)+头像36+名称(可点)+N次(P%)
 * - 热门阵容 Top10：含该精灵阵容按使用次数降序；行=排名+共鸣魔法 pill+使用次数+胜率(语义色)+40px 头像行(可点)
 * - 数据通道：analyticsApi（seasons/pets/teams/overview/matchups），空阵容显示居中空态；
 *   服务端不可达 → 离线空态 + 重试（对齐 ADR-005 口径）
 * - 跳转：本页仅持有精灵名，经图鉴按名称反查 family id 后跳 /pets/:petId（查无静默忽略，
 *   对齐 Flutter petListProvider 按名查找 + null 容错）
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（经 API 收口）、L1-007/008（令牌消费）
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowLeftRight, ArrowDown, ArrowUp, BarChart3, Trophy, PieChart, Users, Gamepad2, TrendingUp } from 'lucide-react';
import { colors, spacing, typography, HarmonyCard, EmptyState, borderRadius } from '@loyshowdown/shared-ui';
import {
  analyticsApi,
  tierSeriesApi,
  type PetUsageEntry,
  type TeamCompositionEntry,
  type MatchupEntry,
  type TimeRange,
} from '../api/analytics';
import { calculatePetTiers, type TierLevel } from '../data/tierCalculator';
import { tierSeriesFor, type TierPoint } from '../core/tierSeries';
import { MiniLineChart } from '../components/MiniLineChart';
import { loadPetCatalog, petAvatarUrlByPetName, type PetFamily } from '../data/petCatalog';
import { matchupQueryNameFor, mergeMatchupsToChainFinal } from '../core/matchupWinrate';

/** 常见队友 Top N（对齐 _kTopTeammates） */
const TOP_TEAMMATES = 5;
/** 热门阵容 Top N（对齐 _kTopFormations） */
const TOP_FORMATIONS = 10;

/** 胜率语义色（对齐 analytics_ui_utils.winRateColor：>55 绿 / <45 红 / 其余主文本色） */
function winRateColor(percent: number): string {
  if (percent > 55) return colors.success;
  if (percent < 45) return colors.error;
  return colors.text;
}

/** 梯度徽章配色（对齐 _TierBadge._tierColors：T0 金/T1 紫/T2 蓝/T3 灰） */
const TIER_BADGE_COLORS: Record<TierLevel, { bg: string; text: string }> = {
  T0: { bg: 'rgba(255, 215, 0, 0.15)', text: '#FFA000' },
  T1: { bg: 'rgba(156, 39, 176, 0.15)', text: '#9C27B0' },
  T2: { bg: 'rgba(33, 150, 243, 0.15)', text: '#2196F3' },
  T3: { bg: colors.surfaceSecondaryStrong, text: colors.textSecondary },
};

/** 梯度徽章（对齐 _TierBadge：圆角小、13px 加粗） */
function TierBadge({ tier }: { tier: TierLevel }) {
  const c = TIER_BADGE_COLORS[tier];
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '4px 12px',
        borderRadius: borderRadius.r6,
        background: c.bg,
        color: c.text,
        fontSize: 13,
        fontWeight: 700,
      }}
    >
      {tier}
    </span>
  );
}

/** 核心数据块（对齐 _StatBlock：icon 18 弱灰 + label 小字 + value 大号加粗） */
function StatBlock({ icon, label, value, valueColor }: { icon: ReactNode; label: string; value: string; valueColor?: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
      <span style={{ color: colors.textTertiary, marginTop: 2, flexShrink: 0 }}>{icon}</span>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 12, letterSpacing: '-0.14px', color: colors.textTertiary }}>{label}</div>
        <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-0.2px', color: valueColor ?? colors.text, marginTop: 2 }}>{value}</div>
      </div>
    </div>
  );
}

/** 头像（按精灵名取图鉴头像；查无显示首字占位） */
function PetAvatar({ petName, size }: { petName: string; size: number }) {
  const url = petAvatarUrlByPetName(petName);
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        overflow: 'hidden',
        background: colors.surfaceSecondaryStrong,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      {url ? (
        <img src={url} alt={petName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      ) : (
        <span style={{ fontSize: size * 0.36, fontWeight: 700, color: colors.textTertiary }}>{petName.charAt(0)}</span>
      )}
    </div>
  );
}

/** 分区标题（对齐 _buildSectionTitle：品牌色 icon 18 + 标题加粗） */
function SectionTitle({ icon, title }: { icon: ReactNode; title: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
      <span style={{ color: colors.primary, display: 'inline-flex' }}>{icon}</span>
      <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: '-0.15px', color: colors.text }}>{title}</span>
    </div>
  );
}

/** 对位胜率分区（对齐 _MatchupSection：真实对局统计，仅赛季口径）
 *
 * 展示口径（用户 2026-09-21 裁决）：低阶物种并入链最高阶——主体侧改查链最高阶、
 * 对手侧低阶名并入其链最高阶；阈值后置（min_samples=1 拉取 → 合并后按 3 场过滤）。
 * 见 `core/matchupWinrate.ts`。 */
function MatchupSection({
  petName,
  seasonId,
  catalog,
  onNavigatePet,
}: {
  petName: string;
  seasonId: number | null;
  catalog: PetFamily[];
  onNavigatePet: (name: string) => void;
}) {
  const { t } = useTranslation();
  /** 排序方向：false=胜率降序（默认），true=升序（对齐 _ascending） */
  const [ascending, setAscending] = useState(false);
  const [matchups, setMatchups] = useState<MatchupEntry[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (catalog.length === 0) return; // 图鉴未就绪：待 catalog 到位后按链合并（避免先渲染出混排行）
    let cancelled = false;
    setMatchups(null);
    setFailed(false);
    analyticsApi
      // 对位矩阵仅支持赛季查询（Flutter C2 决策）：复用活跃赛季，缺省回退 1
      .getMatchups(matchupQueryNameFor(catalog, petName), { seasonId: seasonId ?? 1, limit: 100, minSamples: 1 })
      .then(({ entries: list }) => {
        if (!cancelled) setMatchups(mergeMatchupsToChainFinal({ entries: list, catalog, minSamples: 3, limit: 50 }));
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [petName, seasonId, catalog]);

  const sorted = useMemo(() => {
    if (!matchups) return [];
    const arr = [...matchups];
    arr.sort((a, b) => (ascending ? a.win_rate - b.win_rate : b.win_rate - a.win_rate));
    return arr;
  }, [matchups, ascending]);

  /** 分组小字（对齐 _groupSubtitle：在线/助手口径均有样本时展示两者，否则回退对阵次数） */
  const groupSubtitle = (e: MatchupEntry) => {
    const parts: string[] = [];
    if (e.online_win_rate != null) parts.push(t('pet_data_detail_group_online_format', { num: Math.round(e.online_win_rate * 100) }));
    if (e.uploaded_win_rate != null) parts.push(t('pet_data_detail_group_assist_format', { num: Math.round(e.uploaded_win_rate * 100) }));
    if (parts.length === 0) return t('pet_data_detail_group_matches_format', { num: e.total_matches });
    return t('pet_data_detail_group_matches_detail_format', { num: e.total_matches, parts: parts.join(' ') });
  };

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <span style={{ color: colors.primary, display: 'inline-flex' }}>
          <ArrowLeftRight size={18} />
        </span>
        <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: '-0.15px', color: colors.text }}>{t('pet_data_detail_matchup_title')}</span>
        {/* 赛季口径标注（对位矩阵仅支持赛季查询） */}
        <span style={{ padding: '2px 6px', borderRadius: borderRadius.sm, background: colors.primarySoft, color: colors.primary, fontSize: 11 }}>
          {t('pet_data_detail_matchup_season')}
        </span>
        <span style={{ flex: 1 }} />
        {/* 升/降序切换（服务端返回降序 Top50，客户端重排，对齐 Flutter） */}
        <button
          onClick={() => setAscending((v) => !v)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            padding: '4px 8px',
            borderRadius: borderRadius.r6,
            border: 'none',
            background: 'transparent',
            color: colors.textSecondary,
            fontSize: 12,
            cursor: 'pointer',
          }}
        >
          {ascending ? <ArrowUp size={14} /> : <ArrowDown size={14} />}
          {ascending ? t('pet_data_detail_matchup_asc') : t('pet_data_detail_matchup_desc')}
        </button>
      </div>

      {matchups === null && !failed ? (
        <div style={{ padding: '16px 0', textAlign: 'center', color: colors.textTertiary, fontSize: 13 }}>{t('loading')}…</div>
      ) : failed || matchups!.length === 0 ? (
        /* 空态（对齐 _buildEmpty：灰底卡 + 图标 + 文案） */
        <div
          style={{
            width: '100%',
            padding: '20px 0',
            textAlign: 'center',
            background: colors.surfaceSecondary,
            borderRadius: borderRadius.lg,
            border: `1px solid ${colors.border}`,
          }}
        >
          <div style={{ fontSize: 30 }}>📊</div>
          <div style={{ fontSize: 13, color: colors.textTertiary, marginTop: 8 }}>
            {failed ? t('pet_data_detail_matchup_failed') : t('pet_data_detail_matchup_empty')}
          </div>
        </div>
      ) : (
        <HarmonyCard padding={spacing.sm}>
          {sorted.map((e, i) => {
            // ADR-176 修订：展示优先玩家口径胜率；判定局/账号不足显示「—」。
            const winSufficient = e.win_rate_sufficient !== false;
            const winRate = e.win_rate_player ?? e.win_rate;
            return (
              <div
                key={e.opponent_name}
                onClick={() => onNavigatePet(e.opponent_name)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '10px 12px',
                  cursor: 'pointer',
                  borderBottom: i < sorted.length - 1 ? `1px solid ${colors.border}` : 'none',
                }}
              >
                <span
                  style={{
                    width: 28,
                    textAlign: 'center',
                    fontSize: 13,
                    fontWeight: 700,
                    color: i < 3 ? colors.primary : colors.textTertiary,
                    flexShrink: 0,
                  }}
                >
                  {i + 1}
                </span>
                <span style={{ flex: 1, minWidth: 0, fontSize: 14, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {e.opponent_name}
                </span>
                <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', flexShrink: 0 }}>
                  <span
                    title={winSufficient ? undefined : t('data_hub_insufficient_sample_n_games', { n: e.win_rate_decided ?? e.win_count + e.loss_count })}
                    style={{
                      fontSize: 14,
                      fontWeight: 700,
                      color: winSufficient ? winRateColor(winRate * 100) : colors.textTertiary,
                    }}
                  >
                    {winSufficient ? `${(winRate * 100).toFixed(1)}%` : '—'}
                  </span>
                  <span style={{ fontSize: 11, color: colors.textTertiary }}>{groupSubtitle(e)}</span>
                </span>
              </div>
            );
          })}
        </HarmonyCard>
      )}
    </div>
  );
}

/** 常见队友单行（对齐 _TeammateRow：排名 + 头像36 + 名称可点 + 共现次数/占比） */
function TeammateRow({ rank, petName, coOccurrence, totalTeams, onClick }: { rank: number; petName: string; coOccurrence: number; totalTeams: number; onClick: () => void }) {
  const { t } = useTranslation();
  const sharePercent = totalTeams > 0 ? Math.round((coOccurrence / totalTeams) * 100) : 0;
  return (
    <div style={{ marginBottom: 8 }}>
      <HarmonyCard padding="10px 12px">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ width: 28, fontSize: 14, fontWeight: rank <= 3 ? 700 : 400, color: rank <= 3 ? colors.primary : colors.textSecondary, flexShrink: 0 }}>
            {rank}
          </span>
          <div onClick={onClick} style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 0, cursor: 'pointer' }}>
            <PetAvatar petName={petName} size={36} />
            <span style={{ fontSize: 14, fontWeight: 600, letterSpacing: '-0.15px', color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {petName}
            </span>
          </div>
          <span style={{ fontSize: 12, color: colors.textSecondary, flexShrink: 0 }}>
            {t('pet_data_detail_cooccurrence_format', { num: coOccurrence, percent: sharePercent })}
          </span>
        </div>
      </HarmonyCard>
    </div>
  );
}

/** 热门阵容单行（对齐 _FormationRow：排名 + 共鸣魔法 pill + 使用次数 + 胜率 + 头像行可点） */
function FormationRow({
  rank,
  formation,
  onClickMember,
}: {
  rank: number;
  formation: TeamCompositionEntry;
  onClickMember: (petName: string) => void;
}) {
  const { t } = useTranslation();
  // ADR-246 D5：热门阵容行与同页对位区同口径——玩家口径优先 + 样本闸，
  // 不得直接渲染池化 0%/100%（旧实现只读 `formation.win_rate`，绕过 `win_rate_sufficient`）。
  const winSufficient = formation.win_rate_sufficient !== false;
  const effectiveWinRate = formation.win_rate_player ?? formation.win_rate;
  const decided = formation.win_rate_decided ?? formation.win_count + formation.loss_count;
  return (
    <div style={{ marginBottom: 8 }}>
      <HarmonyCard padding={12}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ width: 28, fontSize: 16, fontWeight: rank <= 3 ? 700 : 400, color: rank <= 3 ? colors.primary : colors.textSecondary, flexShrink: 0 }}>
            {rank}
          </span>
          {formation.resonance_magic_name && (
            <span style={{ padding: '2px 6px', borderRadius: borderRadius.r6, background: colors.primarySoft, color: colors.primary, fontSize: 11 }}>
              {formation.resonance_magic_name}
            </span>
          )}
          <span style={{ flex: 1 }} />
          <span style={{ fontSize: 12, color: colors.textTertiary, flexShrink: 0 }}>{t('pet_data_detail_usage_count_format', { num: formation.usage_count })}</span>
          <span
            style={{
              marginLeft: 12,
              fontSize: 14,
              fontWeight: 700,
              flexShrink: 0,
              color: winSufficient ? winRateColor(effectiveWinRate * 100) : colors.textTertiary,
            }}
            title={winSufficient ? undefined : t('data_hub_insufficient_sample_n_games', { n: decided })}
          >
            {winSufficient ? `${(effectiveWinRate * 100).toFixed(1)}%` : '—'}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          {formation.pet_names.map((name) => (
            <div key={name} onClick={() => onClickMember(name)} style={{ cursor: 'pointer' }}>
              <PetAvatar petName={name} size={40} />
            </div>
          ))}
        </div>
      </HarmonyCard>
    </div>
  );
}

/** 精灵数据详情页 */
export default function PetDataDetailPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { petName: routePetName } = useParams<{ petName: string }>();
  const [searchParams] = useSearchParams();
  /** 精灵名（路由段解码；对齐 Flutter pet.petName） */
  const petName = decodeURIComponent(routePetName ?? '');
  /** 过滤上下文（自 DataHub 带入，保持梯度/队友/阵容与来源页同口径） */
  const range = (searchParams.get('range') as TimeRange | null) ?? 'season';
  const seasonParam = searchParams.get('season');

  const [seasonId, setSeasonId] = useState<number | null>(seasonParam ? Number(seasonParam) : null);
  const [pets, setPets] = useState<PetUsageEntry[]>([]);
  const [teams, setTeams] = useState<TeamCompositionEntry[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [loading, setLoading] = useState(true);
  /** 服务端不可达 → 离线空态 + 重试（ADR-005） */
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  /** 图鉴：精灵名 → family id（跳 /pets/:petId 反查，一次） */
  const [familyIdByName, setFamilyIdByName] = useState<Map<string, number>>(new Map());
  /** 图鉴全量（对位胜率「并入链最高阶」合并所需；见 core/matchupWinrate.ts 口径说明） */
  const [catalog, setCatalog] = useState<PetFamily[]>([]);

  // 赛季列表（一次；活跃赛季为默认，对齐 petMatchupProvider 赛季口径）
  useEffect(() => {
    let cancelled = false;
    analyticsApi
      .listSeasons()
      .then((list) => {
        if (cancelled) return;
        if (seasonParam) return; // URL 显式指定赛季时不覆盖
        const active = list.find((s) => s.is_active);
        setSeasonId(active ? active.id : null);
      })
      .catch(() => {
        // 赛季加载失败不阻塞页面（保持缺省口径）
      });
    return () => {
      cancelled = true;
    };
  }, [seasonParam]);

  // 图鉴（一次）：精灵名 → family id；同时留存全量供对位胜率按链合并
  useEffect(() => {
    let cancelled = false;
    loadPetCatalog().then((families) => {
      if (cancelled) return;
      const map = new Map<string, number>();
      for (const f of families) map.set(f.name, f.id);
      setFamilyIdByName(map);
      setCatalog(families);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // 主数据：pets + teams + overview 并行（任一失败 → loadFailed，重试整组重拉）
  useEffect(() => {
    if (!petName) return;
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    const sid = seasonId ?? 0; // 0 = 服务端用活跃赛季（对齐 DataHubPage）
    Promise.all([
      analyticsApi.listPetUsage(sid, range, 0),
      analyticsApi.listTeamCompositions(sid, range, 0),
      analyticsApi.getOverview(sid, range),
    ])
      .then(([petList, teamList, overview]) => {
        if (cancelled) return;
        setPets(petList);
        setTeams(teamList);
        setTotalMatches(overview.total_matches);
      })
      .catch(() => {
        if (!cancelled) {
          setPets([]);
          setTeams([]);
          setTotalMatches(0);
          setLoadFailed(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [petName, seasonId, range, reloadTick]);

  /** 跳精灵详情：按名称反查 family id（查无静默忽略，对齐 Flutter _findPetByName null 容错） */
  const navigateToPetDetail = (name: string) => {
    const id = familyIdByName.get(name);
    if (id == null) return;
    navigate(`/pets/${id}`);
  };

  /** 该精灵的梯度等级（对齐 _findTierLevel：calculatePetTiers 后查所属分组） */
  const tierLevel = useMemo<TierLevel | null>(() => {
    const entry = pets.find((p) => p.pet_name === petName);
    if (!entry) return null;
    for (const g of calculatePetTiers(pets)) {
      if (g.pets.some((p) => p.pet_name === petName)) return g.tier;
    }
    return null;
  }, [pets, petName]);

  // ── 梯度变化序列（ADR-133 P6）：粒度随 range 切换（7d/30d=日、season=周）──
  const [tierPoints, setTierPoints] = useState<TierPoint[]>([]);
  useEffect(() => {
    let alive = true;
    tierSeriesApi
      .get(range)
      .then((d) => {
        if (alive) setTierPoints(tierSeriesFor(d.buckets, petName));
      })
      .catch(() => {
        if (alive) setTierPoints([]);
      });
    return () => {
      alive = false;
    };
  }, [range, petName]);
  /** 梯度档位变化（首/末非空档，如 "T2 → T1"；不足两点 = null 不展示）。 */
  const tierTrendDelta = useMemo(() => {
    const tiers = tierPoints.filter((p) => p.tier != null).map((p) => String(p.tier));
    if (tiers.length < 2) return null;
    return `${tiers[0]} → ${tiers[tiers.length - 1]}`;
  }, [tierPoints]);

  /** 含该精灵的阵容（按使用次数降序；对齐 formationsContainingPet） */
  const formationsContainingPet = useMemo(() => {
    return teams
      .filter((team) => team.pet_names.includes(petName))
      .sort((a, b) => b.usage_count - a.usage_count);
  }, [teams, petName]);

  /** 常见队友 Top5（对齐 _countTeammates：共现次数降序） */
  const teammates = useMemo(() => {
    const counts = new Map<string, number>();
    for (const formation of formationsContainingPet) {
      for (const name of formation.pet_names) {
        if (name === petName) continue;
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([name, co]) => ({ petName: name, coOccurrence: co }))
      .sort((a, b) => b.coOccurrence - a.coOccurrence)
      .slice(0, TOP_TEAMMATES);
  }, [formationsContainingPet, petName]);

  const petEntry = pets.find((p) => p.pet_name === petName);
  // ADR-176 修订：展示优先玩家口径胜率（每账号 1 票 + Beta 收缩）；旧服务端回退池化值。
  const petWinRate = petEntry?.win_rate_player ?? petEntry?.win_rate ?? 0;
  // ADR-176 修订：判定局数不足时不显示胜率百分比（旧服务端无字段 ⇒ 保持既有行为）。
  const petWinSufficient = petEntry?.win_rate_sufficient !== false;
  const usageShare = totalMatches > 0 && petEntry ? ((petEntry.usage_count / totalMatches) * 100).toFixed(1) : '0.0';

  if (!petName) {
    return (
      <div style={{ maxWidth: 640, margin: '0 auto' }}>
        <EmptyState icon="⚠️" title={t('pet_data_detail_not_found')} />
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 640, margin: '0 auto', paddingBottom: 24 }}>
      {/* 顶栏（对齐 AppBar title 精灵数据） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.lg }}>
        <button
          onClick={() => navigate(-1)}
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
        <span style={{ ...typography.h3, color: colors.text }}>{t('pet_data_detail_title')}</span>
      </div>

      {loading ? (
        <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('loading')}…</div>
      ) : loadFailed ? (
        /* 服务端不可达：离线空态 + 重试（ADR-005 / 对齐 D21 模式） */
        <EmptyState icon="⚠️" title={t('data_hub_load_failed')} actionLabel={t('retry')} onAction={() => setReloadTick((v) => v + 1)} />
      ) : (
        <>
          {/* 头部：头像 64 + 名称 + 梯度徽章（对齐 _buildHeader） */}
          <HarmonyCard padding={16}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
              <PetAvatar petName={petName} size={64} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 24, fontWeight: 700, letterSpacing: '-0.2px', color: colors.text }}>{petName}</div>
                <div style={{ marginTop: 8 }}>
                  {tierLevel ? (
                    <TierBadge tier={tierLevel} />
                  ) : (
                    <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('pet_data_detail_tier_insufficient')}</span>
                  )}
                </div>
              </div>
            </div>
          </HarmonyCard>

          <div style={{ height: 16 }} />

          {/* 核心数据卡：2×2 统计块（对齐 _buildCoreStatsCard） */}
          <HarmonyCard padding={16}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <StatBlock icon={<BarChart3 size={18} />} label={t('pet_data_detail_stat_usage')} value={petEntry ? String(petEntry.usage_count) : '0'} />
              <StatBlock
                icon={<Trophy size={18} />}
                label={t('pet_data_detail_stat_winrate')}
                value={petEntry ? (petWinSufficient ? `${(petWinRate * 100).toFixed(1)}%` : '—') : '--'}
                valueColor={petEntry && petWinSufficient ? winRateColor(petWinRate * 100) : undefined}
              />
              <StatBlock
                icon={<ArrowLeftRight size={18} />}
                label={t('pet_data_detail_stat_record')}
                value={petEntry ? `${petEntry.win_count} / ${petEntry.loss_count}` : '- / -'}
              />
              <StatBlock icon={<PieChart size={18} />} label={t('pet_data_detail_stat_share')} value={`${usageShare}%`} />
            </div>
          </HarmonyCard>

          <div style={{ height: 16 }} />

          {/* 梯度变化（ADR-133 P6）：梯度综合评分随时间波动，粒度随 range 切换 */}
          {tierPoints.some((p) => p.score != null) && (
            <>
              <div style={{ height: 16 }} />
              <HarmonyCard padding={16}>
                <SectionTitle icon={<TrendingUp size={18} />} title={t('pet_data_detail_tier_trend')} />
                <div style={{ fontSize: 12, color: colors.textTertiary, margin: '4px 0 8px' }}>
                  {t('pet_data_detail_tier_trend_hint', {
                    granularity: range === 'season' ? t('type_meta_granularity_week') : t('type_meta_granularity_day'),
                  })}
                  {tierTrendDelta ? ` · ${tierTrendDelta}` : ''}
                </div>
                <MiniLineChart
                  labels={tierPoints.map((p) => p.bucket)}
                  series={[
                    {
                      label: 'tier-score',
                      values: tierPoints.map((p) => (p.score == null ? null : Math.round(p.score * 1000) / 10)),
                      color: colors.primary,
                    },
                  ]}
                />
              </HarmonyCard>
            </>
          )}

          {/* 对位胜率（真实对局统计，仅赛季口径） */}
          <MatchupSection petName={petName} seasonId={seasonId} catalog={catalog} onNavigatePet={navigateToPetDetail} />

          {teammates.length > 0 && (
            <>
              <div style={{ height: 16 }} />
              {/* 常见队友 Top5 */}
              <SectionTitle icon={<Users size={18} />} title={t('pet_data_detail_teammates')} />
              {teammates.map((tm, i) => (
                <TeammateRow
                  key={tm.petName}
                  rank={i + 1}
                  petName={tm.petName}
                  coOccurrence={tm.coOccurrence}
                  totalTeams={formationsContainingPet.length}
                  onClick={() => navigateToPetDetail(tm.petName)}
                />
              ))}
            </>
          )}

          {formationsContainingPet.length > 0 ? (
            <>
              <div style={{ height: 16 }} />
              {/* 热门阵容 Top10（含该精灵） */}
              <SectionTitle icon={<Gamepad2 size={18} />} title={t('pet_data_detail_formations', { name: petName })} />
              {formationsContainingPet.slice(0, TOP_FORMATIONS).map((formation, i) => (
                <FormationRow key={formation.team_identity} rank={i + 1} formation={formation} onClickMember={navigateToPetDetail} />
              ))}
            </>
          ) : (
            <>
              <div style={{ height: 32 }} />
              {/* 空态（对齐页尾居中文案） */}
              <div style={{ textAlign: 'center', fontSize: 14, color: colors.textTertiary }}>{t('pet_data_detail_formations_empty', { name: petName })}</div>
            </>
          )}
        </>
      )}
    </div>
  );
}
