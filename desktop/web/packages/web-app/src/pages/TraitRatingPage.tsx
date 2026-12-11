/**
 * 特性评级图鉴页（/trait-rating · 2026-10-14 社区评级改版，速度线式独立板块）
 *
 * 结构仿速度线（SpeedRankingPage）：sticky 分级色阶条（锚点跳转）+ 档区间列表。
 * 差异口径（用户 2026-10-13/14 拍板）：
 * - **评价解锁制 + 指定评价**（ADR-130，2026-10-15）：未评特性渲染为全量置灰瓦片
 *   （图标置灰 + 可点击 + 可搜索，随机排列防排序泄漏——盲评延伸），点开**纯净评价
 *   卡**直接评价（不再只能刷卡队列一题一题刷）；评过即点亮归位档区；评满触发完成
 *   仪式横幅（替代历史 1000 币）；
 * - 档区按**共识分**（ADR-111 聚合 v2）反推档位分组（客观分→档，对齐速度线）；
 * - 瓦片 = **特性图 + 特性名**（2026-10-14 再简化：去精灵头像角标减小评价干扰；
 *   携带精灵信息只在浮窗内作为进图鉴入口）；点击瓦片弹**技能详情式浮窗**（特性
 *   描述 + 我的评级 + 分布 + 改票 + 代表精灵行），浮窗内再点代表精灵行进**图鉴
 *   详情页**（两步交互，对齐 PetDetailPage 技能浮窗范式）；
 * - 保留「快速评价」刷卡入口（TraitRatingFlashDialog 批量结算链复用）。
 * ✅ 符合 L1-003（仅渲染）、L1-005（数据经 traitQuizApi）、L1-007/008（令牌取值）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, colorsStatic, spacing, tint, typography, useToast, Modal, speedTier, borderRadius } from '@loyshowdown/shared-ui';
import { Lock } from 'lucide-react';
import {
  fetchTraitRatings,
  putTraitRating,
  postTraitFlashSettle,
  type TraitRatingRow,
  type TraitTierLabel,
} from '../api/traitQuiz';
import {
  loadPetCatalog,
  petAvatarUrlByFormId,
  traitIconUrl,
  type PetFamily,
} from '../data/petCatalog';
import { stripTermMarkup } from '../data/termGlossary';
import { matchField } from '../core/search/searchCore';
import { getAccessToken } from '../stores/authStore';
import {
  buildRatingBoard,
  computeShareTileLayout,
  orderUnratedPool,
  shuffleUnrated,
  SHARE_CARD_W,
  SHARE_CARD_H,
  type RatingBoardMode,
} from '../components/traitRatingBoard';
import { triggerDownload } from '../utils/downloadFile';
import QRCode from 'qrcode';
import TraitRatingFlashDialog from '../components/TraitRatingFlashDialog';
// ADR-408 AD-2：档色与投票区抽到共享层，评级页与图鉴特性行纯净评价卡同源消费
import { TraitRatingVotePanel } from '../components/trait/TraitRatingVotePanel';
import { RATING_TIER_COLORS } from '../components/trait/traitTierColors';
// ADR-463 S3：代表精灵 → 家族引用卡（只读引用入口，与每日投票窗口零关系）
import { DexQuoteCard } from '../components/DexQuoteCard';
import { petTargetId } from '../lib/dexTags';

/** 分享卡专用静态色（2026-10-14：html2canvas 报 "unsupported color function var"
 * ——tokens 的 colors.* 运行时均为 var(--loy-*, fallback) 形式，分享卡为离屏
 * 导出专用 DOM，全部改用 light 主题 fallback 实值，不走主题变量）。 */
const SHARE_COLORS = {
  background: colorsStatic.background,
  text: colorsStatic.text,
  textSecondary: colorsStatic.textSecondary,
  textTertiary: colorsStatic.textTertiary,
  primary: colorsStatic.primary,
};
/** 分享卡档色（speedTier 前四色为静态 hex；1 档 colors.primary 是 var → 实值）。 */
const SHARE_TIER_COLORS: Record<number, string> = {
  5: speedTier.high,
  4: speedTier.midHigh,
  3: speedTier.mid,
  2: speedTier.midLow,
  1: colorsStatic.primary,
};

/**
 * 导出卡 / 浮层用的固定中性色与投影（ADR-274 §9.12）。
 *
 * 这些值**必须固定**、不能走主题变量：分享卡是离屏 DOM 经 html2canvas 导出，
 * `var()` 会报 "unsupported color function var"；投影与半透明黑是导出卡的版式语言，
 * 不随主题变化。逐条登记以便门禁审计（新增同类值必须在此申报）。
 */
const QR_DARK = '#1A1F36'; // @theme-fixed: 二维码深色（扫码对比度要求）
const SHARE_SHADOW_24 = '0 8px 24px rgba(0,0,0,0.18)'; // @theme-fixed: 导出卡固定投影（离屏 DOM）
const SHARE_SHADOW_16 = '0 4px 16px rgba(0,0,0,0.18)'; // @theme-fixed: 导出卡固定投影（离屏 DOM）
const SHARE_SHADOW_4 = '0 1px 4px rgba(0,0,0,0.25)'; // @theme-fixed: 徽标固定投影（离屏 DOM）
const SHARE_SHADOW_3 = '0 1px 3px rgba(0,0,0,0.2)'; // @theme-fixed: 徽标固定投影（离屏 DOM）
const SHARE_SCRIM_10 = 'rgba(0,0,0,0.10)'; // @theme-fixed: 导出卡禁用态底衬（中性遮罩）
const SHARE_SCRIM_25 = 'rgba(0,0,0,0.25)'; // @theme-fixed: 导出卡档位底衬（中性遮罩）

/** 服务端 tier_labels（5~1 档名）本地缓存形态：tier → label。 */
function labelMap(labels: TraitTierLabel[]): Record<number, string> {
  const m: Record<number, string> = {};
  for (const l of labels) m[l.tier] = l.label;
  return m;
}

/** 代表精灵 → 家族与形态（petName/formName 反查；头像与图鉴路由共用——
 * 2026-10-14 修「首领形态头像显示成基础形态」：改用 petAvatarUrlByFormId
 * 形态感知解析（治头像串形态 P0 同款根因），查不到回 null）。 */
function findPetForm(
  catalog: PetFamily[],
  petName: string | null,
  formName: string | null,
): { family: PetFamily; formId: number } | null {
  if (!petName) return null;
  for (const f of catalog) {
    const hit = f.forms.find(
      (fm) => fm.petName === petName && (!formName || fm.formName === formName),
    );
    if (hit) return { family: f, formId: hit.formId };
  }
  return null;
}

/** 代表精灵 → 头像（形态感知解析链；瓦片白圈与浮窗共用）。 */
function repAvatarUrl(catalog: PetFamily[], rep: { pet_name: string | null; form_name: string | null } | null): string | null {
  const hit = rep ? findPetForm(catalog, rep.pet_name, rep.form_name) : null;
  return hit ? petAvatarUrlByFormId(hit.family, hit.formId) : null;
}

export default function TraitRatingPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const loggedIn = !!getAccessToken();
  const [labels, setLabels] = useState<TraitTierLabel[]>([]);
  const [rows, setRows] = useState<TraitRatingRow[] | null>(null);
  const [catalog, setCatalog] = useState<PetFamily[]>([]);
  const [search, setSearch] = useState('');
  const [flashOpen, setFlashOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [voting, setVoting] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  /** 视角：community=社区共识分层（默认）；mine=按我的评级档分组（系统性改票）。 */
  const [mode, setMode] = useState<RatingBoardMode>('community');
  const [sharing, setSharing] = useState(false);
  /** 选择分享模式（2026-10-14 用户拍板：我的评价视角下勾选部分特性，生成只含
   * 这些特性的分享图）：瓦片点击转为勾选，底部操作条生成/取消。 */
  const [selectMode, setSelectMode] = useState(false);
  const [selectedNames, setSelectedNames] = useState<Set<string>>(new Set());
  /** 分享卡渲染子集（null=全量 board；导出瞬间置为选中集，导出完清空）。 */
  const [shareSubset, setShareSubset] = useState<string[] | null>(null);
  const shareCardRef = useRef<HTMLDivElement | null>(null);
  /** 分享卡二维码（2026-10-14 用户拍板：扫码进站；生成失败 → null 页脚不渲染，
   * 不阻断导出。范式复用 lineupShareCanvas QRCode.toDataURL 同参）。 */
  const [shareQrUrl, setShareQrUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL('https://loyshowdown.com', {
      margin: 1,
      width: 220,
      errorCorrectionLevel: 'M',
      color: { dark: QR_DARK, light: colorsStatic.surface },
    })
      .then((url) => {
        if (!cancelled) setShareQrUrl(url);
      })
      .catch(() => {
        /* 生成失败保持 null：页脚回落纯文字 */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchTraitRatings().then((list) => {
      if (cancelled) return;
      if (list) {
        setLabels(list.tier_labels);
        setRows(list.ratings);
      } else {
        setRows([]);
      }
    });
    loadPetCatalog().then((c) => {
      if (!cancelled) setCatalog(c);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const board = useMemo(() => buildRatingBoard(rows ?? [], mode), [rows, mode]);
  /**
   * 疑似评反对（2026-10-14 用户拍板，两类）：
   * ① 首领化对——首领化特性是同家族最高阶基础特性的升级，leader 档 < base 档即评反
   *   （配对推导：family 内 leader 形态 trait ↔ 非 leader 最高进化阶形态 trait；
   *   注意 catalog 按 pets.json 条目展开，跨条目同 family 时各条目内自配即可命中）；
   * ② 递进对——「完全X」是「X」的升级（如完全偏振/偏振）：同档合理（并列呈现），
   *   仅当完全版档位**低于**原版时提示（强迫症玩家自然会做级差，同档不打扰）。
   */
  const suspectPairs = useMemo(() => {
    const myTier = new Map((rows ?? []).map((r) => [r.trait_name, r.my_tier]));
    const out: { kind: 'leader' | 'prefix'; higher: string; lower: string }[] = [];
    const pushIf = (kind: 'leader' | 'prefix', hi: string, lo: string) => {
      const a = myTier.get(hi);
      const b = myTier.get(lo);
      if (a != null && b != null && a < b) out.push({ kind, higher: hi, lower: lo });
    };
    for (const f of catalog) {
      const base = f.forms
        .filter((fm) => fm.formType !== 'leader' && fm.trait)
        .sort((a, b) => (b.evolutionStage ?? 0) - (a.evolutionStage ?? 0))[0];
      if (!base?.trait) continue;
      for (const lf of f.forms) {
        const lt = lf.trait;
        if (lf.formType === 'leader' && lt && lt.name !== base.trait!.name) {
          pushIf('leader', lt.name, base.trait!.name);
        }
      }
    }
    for (const name of myTier.keys()) {
      if (name.startsWith('完全') && name.length > 2) {
        const plain = name.slice(2);
        if (plain !== name && myTier.has(plain)) pushIf('prefix', name, plain);
      }
    }
    return out;
  }, [catalog, rows]);

  /** 搜索定位（速度线口径：不过滤全量，命中高亮 + 回车滚动定位第一个命中瓦片）。
   * ADR-130 口径③：命中域含未评特性（指定评价的前提是搜得到）。 */
  const matchCount = useMemo(() => {
    if (!rows) return 0;
    // 统一搜索核心（ADR-121）：字段=特性名，口径与全应用一致（空查询不命中，语义=命中条数）
    return rows.filter((r) => matchField(r.trait_name, search)).length;
  }, [rows, search]);

  const locateFirstMatch = (kw: string) => {
    // 统一搜索核心（ADR-121）：字段=特性名（与 matchCount 同口径；空串不命中即直接返回）
    const first = (rows ?? []).find((r) => matchField(r.trait_name, kw));
    if (!first) return;
    document
      .querySelector(`[data-testid="trait_board_tile_${first.trait_name}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  /** 特性名 → 图标 URL（扫 catalog 形态 trait；SelfCombatPage 同款先例）。 */
  const traitIconMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const f of catalog) {
      for (const fm of f.forms) {
        if (fm.trait && !m.has(fm.trait.name)) {
          const url = traitIconUrl(fm.trait.iconId ?? null);
          if (url) m.set(fm.trait.name, url);
        }
      }
    }
    return m;
  }, [catalog]);
  const pending = useMemo(
    () => (rows ?? []).filter((r) => r.my_tier == null || r.needs_recheck).length,
    [rows],
  );
  const labelOf = useMemo(() => labelMap(labels), [labels]);
  const selectedRow = useMemo(
    () => (rows ?? []).find((r) => r.trait_name === selected) ?? null,
    [rows, selected],
  );

  /** 未评瓦片随机序（ADR-130 口径①）：进页洗牌一次（名字→序号），此后投票只把该
   * 条移出未评池、不重排剩余——避免每投一票整墙跳动。洗牌本身是防泄漏（排序即
   * 评分信息）；后来新增的名字排到最前（序号缺省 0），属可接受边缘。
   * 2026-10-25 用户拍板：爆料期特性未评时整体置顶（orderUnratedPool），组内仍随机。 */
  const shuffleOrderRef = useRef<Map<string, number>>(new Map());
  const unrated = useMemo(() => {
    const list = (rows ?? []).filter((r) => r.my_tier == null);
    if (shuffleOrderRef.current.size === 0 && list.length > 0) {
      shuffleUnrated(list).forEach((r, i) => shuffleOrderRef.current.set(r.trait_name, i));
    }
    return orderUnratedPool(list, shuffleOrderRef.current);
  }, [rows]);

  /** 改票/刷卡共回写（含盲评揭晓字段与共识分刷新面）。 */
  const applyVote = (
    traitName: string,
    result: {
      my_tier: number;
      distribution?: TraitRatingRow['distribution'];
      total_votes: number;
      consensus_tier?: number | null;
      results_hidden?: boolean;
      changed_at?: string | null;
      needs_recheck?: boolean;
    },
  ) => {
    setRows((prev) =>
      (prev ?? []).map((r) =>
        r.trait_name === traitName
          ? {
              ...r,
              my_tier: result.my_tier,
              distribution: result.distribution ?? null,
              total_votes: result.total_votes,
              consensus_tier: result.consensus_tier ?? null,
              results_hidden: result.results_hidden ?? false,
              ...(result.changed_at !== undefined ? { changed_at: result.changed_at } : {}),
              ...(result.needs_recheck !== undefined ? { needs_recheck: result.needs_recheck } : {}),
            }
          : r,
      ),
    );
  };

  const vote = async (row: TraitRatingRow, tier: number) => {
    if (voting) return;
    setVoting(true);
    try {
      const result = await putTraitRating(row.trait_name, tier);
      applyVote(row.trait_name, result);
      // 首评奖励批量结算（ADR-130 口径④）：put_rating 首评只落 pending 标记、由
      // flash-settle 幂等转正；此前只有刷卡弹窗调 settle——纯指定评价路径会让首评
      // 奖励滞留。改票/复评本就不发，settle 只转正 pending，无双发面。
      void postTraitFlashSettle().catch(() => undefined);
      toast(t('trait_rating_saved'), 'success');
    } catch {
      toast(t('trait_rating_vote_failed'), 'error');
    } finally {
      setVoting(false);
    }
  };

  /** 导出分享大图（固定竖版 3:4 = 900×1200 @2x；html2canvas 动态加载，TypeChart 同款范式）。
   * 内容 = 离屏分享卡（标题 + 按档瓦片墙 + 落款），瓦片尺寸/间距随总量自适应铺满画幅。 */
  /** 分享卡实际渲染的板：子集模式只含选中特性（mine 视角档位）。 */
  const shareBoard = useMemo(
    () =>
      shareSubset
        ? buildRatingBoard(
            (rows ?? []).filter((r) => shareSubset.includes(r.trait_name)),
            'mine',
          )
        : board,
    [board, rows, shareSubset],
  );

  /** 固定画幅布局参数（纯函数按各档数量求最大瓦片尺寸；密度过高切纯图标墙）。 */
  const shareLayout = useMemo(
    () => computeShareTileLayout(shareBoard.sections.map((s) => s.entries.length)),
    [shareBoard],
  );

  /** 勾选切换（选择模式）。 */
  const toggleSelected = (name: string) => {
    setSelectedNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const exportShareImage = async (subset: string[] | null = null) => {
    if (sharing || !shareCardRef.current) return;
    setSharing(true);
    if (subset) setShareSubset(subset);
    try {
      // 等离屏卡按子集重渲完成（两帧）再截图
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      const html2canvas = (await import('html2canvas')).default;
      const canvas = await html2canvas(shareCardRef.current, {
        backgroundColor: SHARE_COLORS.background,
        scale: 2,
      });
      const url = canvas.toDataURL('image/png');
      triggerDownload(url, `trait_ratings_${Date.now()}.png`);
      toast(t('trait_board_share_success'), 'success');
    } catch (e) {
      toast(t('trait_board_share_fail', { message: e instanceof Error ? e.message : String(e) }), 'error');
    } finally {
      setSharing(false);
      setShareSubset(null);
    }
  };

  if (rows === null) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
        {t('data_hub_loading')}
      </div>
    );
  }

  return (
    <div data-testid="trait_rating_page" style={{ paddingBottom: spacing.xl }}>
      {/* 页头：标题 + 解锁计数 + 说明 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: spacing.md, maxWidth: 760, margin: '0 auto', flexWrap: 'wrap' }}>
        <div style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>{t('trait_board_title')}</div>
        <div style={{ fontSize: 12, color: colors.textSecondary }}>
          {t('trait_board_unlock_progress', { rated: board.ratedCount, total: rows.length })}
        </div>
        <div style={{ flex: 1 }} />
        {/* 视角切换（2026-10-14 用户拍板）：社区评价 / 我的评价（按我评的档分组，
            系统性回顾+点击瓦片进浮窗改票即时归位） */}
        <div style={{ display: 'flex', background: colors.border, borderRadius: borderRadius.round, padding: 2 }}>
          {(['community', 'mine'] as const).map((m) => (
            <button
              key={m}
              data-testid={`trait_board_mode_${m}`}
              onClick={() => setMode(m)}
              style={{
                border: 'none', cursor: 'pointer', borderRadius: borderRadius.round, padding: '4px 12px',
                fontSize: 12, fontWeight: 600,
                background: mode === m ? colors.surface : 'transparent',
                color: mode === m ? colors.primary : colors.textSecondary,
              }}
            >
              {t(m === 'community' ? 'trait_board_mode_community' : 'trait_board_mode_mine')}
            </button>
          ))}
        </div>
        {mode === 'mine' && !selectMode ? (
          <button
            data-testid="trait_board_select_start"
            onClick={() => {
              setSelectMode(true);
              setSelectedNames(new Set());
            }}
            title={t('trait_board_select_share')}
            style={{
              height: 30, borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, cursor: 'pointer',
              background: colors.surface, color: colors.textSecondary, fontSize: 12, fontWeight: 600, padding: '0 12px',
            }}
          >
            {t('trait_board_select_share')}
          </button>
        ) : null}
        {!selectMode ? (
        <button
          onClick={() => void exportShareImage()}
          disabled={sharing}
          title={t('trait_board_share')}
          style={{
            width: 30, height: 30, borderRadius: '50%', border: 'none', cursor: 'pointer',
            background: colors.primarySoft, color: colors.primary, fontSize: 13, fontWeight: 700,
          }}
        >
          ⇪
        </button>
        ) : null}
        <button
          onClick={() => setShowHelp(true)}
          aria-label={t('trait_board_help')}
          style={{
            width: 28, height: 28, borderRadius: '50%', border: 'none', cursor: 'pointer',
            background: colors.primarySoft, color: colors.primary, fontSize: 13, fontWeight: 700,
          }}
        >
          i
        </button>
      </div>

      {/* 评满完成仪式（替代历史 1000 币奖励）：全部解锁常驻横幅 */}
      {board.allUnlocked ? (
        <div
          data-testid="trait_board_all_unlocked"
          style={{
            margin: `0 auto ${spacing.md}`, maxWidth: 760,
            background: tint(colors.primary, 14), borderRadius: borderRadius.lg, padding: '10px 16px',
            textAlign: 'center', fontSize: 13, fontWeight: 700, color: colors.primary,
          }}
        >
          🎉 {t('trait_board_all_unlocked')}
        </div>
      ) : null}

      {/* 疑似评反对置顶（首领化被评低于其基础特性 / 「完全X」被评低于「X」） */}
      {/* 用户口径（2026-10-14）：存疑提示只在「我的评价」视角显示（社区视角与分享图不带） */}
      {mode === 'mine' && suspectPairs.length > 0 ? (
        <div
          data-testid="trait_board_suspect_pairs"
          style={{
            margin: `0 auto ${spacing.md}`, maxWidth: 760,
            background: colors.errorBg, borderRadius: borderRadius.lg, padding: '10px 14px',
            fontSize: 12, color: colors.text, lineHeight: 1.7,
          }}
        >
          <div style={{ fontWeight: 700, color: speedTier.high }}>
            ⚠️ {t('trait_board_suspect_title', { count: suspectPairs.length })}
          </div>
          {suspectPairs.slice(0, 3).map((p) => (
            <div key={`${p.kind}-${p.higher}`}>
              {p.kind === 'leader'
                ? t('trait_board_suspect_leader', { higher: p.higher, lower: p.lower })
                : t('trait_board_suspect_prefix', { higher: p.higher, lower: p.lower })}
            </div>
          ))}
          {suspectPairs.length > 3 ? `… +${suspectPairs.length - 3}` : null}
        </div>
      ) : null}

      {/* 搜索（速度线口径：不过滤只高亮定位）+ 快速评价入口 */}
      <div style={{ display: 'flex', gap: 8, padding: `0 ${spacing.md}`, maxWidth: 760, margin: `0 auto ${spacing.md}`, flexWrap: 'wrap' }}>
        <input
          data-testid="trait_board_search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') locateFirstMatch(e.currentTarget.value);
          }}
          placeholder={t('trait_rating_search_placeholder')}
          style={{
            flex: '0 1 320px', minWidth: 0, padding: '8px 12px', borderRadius: borderRadius.r10,
            border: `1px solid ${colors.border}`, background: colors.surface,
            color: colors.text, fontSize: 13,
          }}
        />
        {search.trim() ? (
          <span style={{ fontSize: 12, color: colors.textSecondary, alignSelf: 'center' }}>
            {t('trait_board_match_count', { count: matchCount })}
          </span>
        ) : null}
        <button
          data-testid="trait_rating_flash_open"
          disabled={!loggedIn}
          title={!loggedIn ? t('trait_rating_login_hint') : undefined}
          onClick={() => setFlashOpen(true)}
          style={{
            padding: '8px 14px', borderRadius: borderRadius.r10,
            border: `1px solid ${loggedIn ? colors.primary : colors.border}`,
            background: colors.surface,
            color: loggedIn ? colors.primary : colors.textSecondary,
            fontSize: 13, fontWeight: 600, cursor: loggedIn ? 'pointer' : 'default',
            opacity: loggedIn ? 1 : 0.6, flexShrink: 0,
          }}
        >
          {pending > 0
            ? t('trait_rating_flash_button_with_count', { count: pending })
            : t('trait_rating_flash_button')}
        </button>
      </div>
      {/* sticky 分级色阶条（速度线 HorizontalTierBar 同构：恒 5 档 + 暂无共识段，
          空档也显示（第二行条目数），点击锚点跳转——空档无目标静默，与速度线一致） */}
      <div
        style={{
          position: 'sticky', top: 0, zIndex: 50, background: colors.background,
          display: 'flex', gap: 4, padding: '8px 0', maxWidth: 760, margin: '0 auto',
        }}
      >
        {[5, 4, 3, 2, 1].map((tier) => {
          const section = board.sections.find((x) => x.tier === tier);
          return (
            <div
              key={tier}
              role="button"
              tabIndex={0}
              onClick={() => document.getElementById(`trait-tier-${tier}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  document.getElementById(`trait-tier-${tier}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
              }}
              style={{
                flex: 1, borderRadius: borderRadius.r6, background: RATING_TIER_COLORS[tier],
                color: colorsStatic.surface, textAlign: 'center', cursor: 'pointer',
                padding: '6px 2px', fontSize: 11, fontWeight: 600, userSelect: 'none',
                minWidth: 52,
              }}
            >
              {labelOf[tier]}
              <div style={{ fontSize: 10, fontWeight: 400, opacity: 0.9, marginTop: 1 }}>
                {section ? section.entries.length : 0}
              </div>
            </div>
          );
        })}
      </div>

      {/* 档区间列表 */}
      <div style={{ maxWidth: 760, margin: '0 auto', padding: `0 ${spacing.md}`, display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
        {board.sections.length === 0 ? (
          <div style={{ textAlign: 'center', color: colors.textSecondary, fontSize: 13, padding: spacing.xl }}>
            {loggedIn ? t('trait_board_empty_locked') : t('trait_rating_login_hint')}
          </div>
        ) : null}
        {board.sections.map((s) => (
          <section key={s.tier} id={`trait-tier-${s.tier}`}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: spacing.sm }}>
              <span
                style={{
                  padding: '3px 12px', borderRadius: borderRadius.round, fontSize: 12, fontWeight: 700,
                  background: RATING_TIER_COLORS[s.tier],
                  color: colorsStatic.surface,
                }}
              >
                {labelOf[s.tier]}
              </span>
              <span style={{ fontSize: 12, color: colors.textSecondary }}>
                {t('trait_board_section_count', { count: s.entries.length })}
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {s.entries.map((r) => (
                <TraitTile
                  key={r.trait_name}
                  row={r}
                  highlight={
                    // 统一搜索核心（ADR-121）：字段=特性名/代表精灵名/代表形态名，
                    // 口径与全应用一致（归一化 + 拼音；空查询自然不命中，无需前置判空）
                    matchField(r.trait_name, search) ||
                    matchField(r.representative_pet?.pet_name, search) ||
                    matchField(r.representative_pet?.form_name, search)
                  }
                  myTierLabel={r.my_tier != null ? labelOf[r.my_tier] : null}
                  iconUrl={r.spoiler_icon_url ?? traitIconMap.get(r.trait_name) ?? null}
                  avatarUrl={repAvatarUrl(catalog, r.representative_pet)}
                  selectMode={selectMode}
                  checked={selectedNames.has(r.trait_name)}
                  onSelect={() =>
                    selectMode ? toggleSelected(r.trait_name) : setSelected(r.trait_name)
                  }
                />
              ))}
            </div>
          </section>
        ))}

        {/* 未评区（ADR-130 口径①）：全量置灰瓦片——图标置灰 + 可点击 + 可搜索、
            随机排列（洗牌防排序泄漏）；点开纯净评价卡直接指定评价，评过即点亮
            归位档区。分享卡/选择模式仍只含已评瓦片（selectMode 恒 false）。 */}
        {board.lockedCount > 0 ? (
          <section style={{ opacity: 0.85 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: spacing.sm }}>
              <Lock size={14} color={colors.textTertiary} />
              <span style={{ fontSize: 12, color: colors.textTertiary }}>
                {t('trait_board_locked_count', { count: board.lockedCount })}
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {unrated.map((r) => (
                <TraitTile
                  key={r.trait_name}
                  row={r}
                  dim
                  highlight={
                    matchField(r.trait_name, search) ||
                    matchField(r.representative_pet?.pet_name, search) ||
                    matchField(r.representative_pet?.form_name, search)
                  }
                  myTierLabel={null}
                  iconUrl={r.spoiler_icon_url ?? traitIconMap.get(r.trait_name) ?? null}
                  avatarUrl={repAvatarUrl(catalog, r.representative_pet)}
                  selectMode={false}
                  checked={false}
                  onSelect={() => setSelected(r.trait_name)}
                />
              ))}
            </div>
          </section>
        ) : null}
      </div>

      {/* 特性详情浮窗（技能详情式：两步交互——点组弹浮窗，再点代表精灵进图鉴） */}
      {selectedRow ? (
        <div
          data-testid="trait_board_detail_popup"
          style={{
            position: 'fixed', top: 8, left: '50%', transform: 'translateX(-50%)',
            width: 'calc(100% - 32px)', maxWidth: 460, zIndex: 300,
            background: colors.surface, borderRadius: borderRadius.lg,
            border: `1px solid ${colors.primary}66`, boxShadow: SHARE_SHADOW_24,
            padding: spacing.md,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <TraitIconBadge traitName={selectedRow.trait_name} iconUrl={selectedRow.spoiler_icon_url ?? traitIconMap.get(selectedRow.trait_name) ?? null} />
            <span style={{ ...typography.body, fontWeight: 700, color: colors.text }}>
              {selectedRow.trait_name}
            </span>
            {/* ADR-130 口径②：纯净评价卡——评前不揭晓共识分/置信度（盲评延伸）；
                投票成功 applyVote 回写 my_tier 后切完整态揭晓。 */}
            {selectedRow.my_tier != null && selectedRow.consensus_score != null ? (
              <span style={{ fontSize: 11, color: colors.primary, fontWeight: 700 }}>
                {t('trait_board_score', { score: selectedRow.consensus_score })}
                <span style={{ fontWeight: 400, color: colors.textTertiary }}>
                  {' '}· {t(`trait_board_confidence_${selectedRow.confidence ?? 'low'}`)}
                </span>
              </span>
            ) : null}
            <span
              role="button"
              tabIndex={0}
              onClick={() => setSelected(null)}
              style={{ marginLeft: 'auto', fontSize: 12, color: colors.primary, cursor: 'pointer', userSelect: 'none' }}
            >
              {t('pet_detail_close')}
            </span>
          </div>
          <div style={{ ...typography.bodySmall, color: colors.text, marginTop: spacing.sm, lineHeight: 1.6 }}>
            {stripTermMarkup(selectedRow.description)}
          </div>
          {/* 代表精灵行（两步交互第二步：点击进图鉴详情页） */}
          {(() => {
            const rep = selectedRow.representative_pet;
            const form = rep ? findPetForm(catalog, rep.pet_name, rep.form_name) : null;
            const avatar = form ? petAvatarUrlByFormId(form.family, form.formId) : null;
            if (!rep) return null;
            // ADR-463 S3：代表精灵解析到 familyId 才显示引用卡（解析不到 = 不渲染、不发请求）；
            // 只读引用入口，与每日投票窗口零关系（ADR-463 D1）。
            const familyTargetId = form
              ? petTargetId(form.family.familyId, form.family.mainForm.pokedexNo)
              : '';
            return (
              <>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => form && navigate(`/pets/${form.family.id}?form=${form.formId}`)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8, marginTop: spacing.sm,
                    padding: '6px 10px', borderRadius: borderRadius.r10, background: colors.background,
                    cursor: form ? 'pointer' : 'default',
                  }}
                >
                  {avatar ? (
                    <img src={avatar} alt={rep.pet_name} style={{ width: 28, height: 28, borderRadius: borderRadius.md, objectFit: 'cover' }} />
                  ) : null}
                  <span style={{ fontSize: 12, color: colors.text, fontWeight: 600 }}>{rep.pet_name}</span>
                  {rep.form_name ? (
                    <span style={{ fontSize: 11, color: colors.textSecondary }}>{rep.form_name}</span>
                  ) : null}
                  <span style={{ marginLeft: 'auto', fontSize: 11, color: colors.primary }}>
                    {t('trait_board_goto_dex')} →
                  </span>
                </div>
                {familyTargetId ? (
                  <div style={{ marginTop: spacing.sm }}>
                    <DexQuoteCard
                      targetType="pet"
                      targetId={familyTargetId}
                      compact
                      hideWhenEmpty
                      fromPath="/trait-rating"
                    />
                  </div>
                ) : null}
              </>
            );
          })()}
          {/* 我的评级 + 分布 + 改票（ADR-130 口径②：票数/我的评级评前不显示——
              票数也是他人行为信息；distribution 走 results_hidden 服务端闸）。
              ADR-408 AD-2 起投票区抽为共享组件，图鉴特性行的纯净评价卡消费同一实现。 */}
          <TraitRatingVotePanel
            myTier={selectedRow.my_tier}
            totalVotes={selectedRow.total_votes}
            distribution={selectedRow.distribution}
            resultsHidden={selectedRow.results_hidden}
            labels={labels}
            loggedIn={loggedIn}
            voting={voting}
            onVote={(tier) => {
              void vote(selectedRow, tier);
            }}
          />
        </div>
      ) : null}

      {/* 说明弹窗（口径：解锁规则 + 只评特性本身 + 防污染） */}
      <Modal open={showHelp} onClose={() => setShowHelp(false)} title={t('trait_board_help_title')}>
        <div style={{ ...typography.bodySmall, color: colors.text, lineHeight: 1.8, whiteSpace: 'pre-line' }}>
          {t('trait_board_help_body')}
        </div>
      </Modal>

      {/* 选择分享操作条（选择模式常驻底部）：已选计数 + 生成 + 取消（2026-10-14） */}
      {selectMode ? (
        <div
          data-testid="trait_board_select_bar"
          style={{
            position: 'fixed', left: '50%', transform: 'translateX(-50%)', bottom: spacing.md,
            zIndex: 200, display: 'flex', alignItems: 'center', gap: 10,
            background: colors.surface, borderRadius: borderRadius.round, padding: '8px 8px 8px 16px',
            boxShadow: SHARE_SHADOW_16, border: `1px solid ${colors.border}`,
          }}
        >
          <span style={{ fontSize: 12, color: colors.textSecondary }}>
            {t('trait_board_selected_count', { count: selectedNames.size })}
          </span>
          <button
            data-testid="trait_board_select_export"
            disabled={selectedNames.size === 0 || sharing}
            onClick={() => void exportShareImage([...selectedNames])}
            style={{
              border: 'none', borderRadius: borderRadius.round, padding: '8px 16px', fontSize: 12, fontWeight: 700,
              background: selectedNames.size === 0 ? SHARE_SCRIM_10 : colors.primary,
              color: selectedNames.size === 0 ? colors.textSecondary : colorsStatic.surface,
              cursor: selectedNames.size === 0 ? 'default' : 'pointer',
            }}
          >
            {t('trait_board_select_generate')}
          </button>
          <button
            onClick={() => {
              setSelectMode(false);
              setSelectedNames(new Set());
            }}
            style={{
              border: 'none', background: 'transparent', color: colors.textTertiary,
              fontSize: 12, cursor: 'pointer', padding: '4px 8px',
            }}
          >
            {t('web_update_dismiss')}
          </button>
        </div>
      ) : null}

{/* 离屏分享卡（固定竖版 3:4 = 900×1200 导出源；left:-9999 不可见但可渲染截图） */}
      <div
        ref={shareCardRef}
        style={{
          /* 固定 3:4 画幅（2026-10-14 用户拍板）：瓦片尺寸/间距随总量自适应
           * （computeShareTileLayout 纯函数），剩余空间按档区 space-evenly 铺满；
           * 密度超极限切纯图标墙，画幅完整不裁切内容。 */
          position: 'fixed', left: -9999, top: 0,
          width: SHARE_CARD_W, height: SHARE_CARD_H, overflow: 'hidden',
          background: SHARE_COLORS.background,
          display: 'flex', flexDirection: 'column', padding: 36, boxSizing: 'border-box',
        }}
      >
        <div style={{ fontSize: 38, fontWeight: 800, color: SHARE_COLORS.text }}>
          {t('trait_board_title')}
        </div>
        <div style={{ fontSize: 18, color: SHARE_COLORS.textSecondary, marginTop: 6 }}>
          {t('trait_board_unlock_progress', { rated: shareBoard.ratedCount, total: rows.length })}
          {' · '}
          {t(mode === 'community' ? 'trait_board_mode_community' : 'trait_board_mode_mine')}
        </div>
        {/* 瓦片按 5 档分区呈现；flex:1 + space-evenly 把剩余高度摊进档区间（铺满） */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-evenly' }}>
          {shareBoard.sections.map((sec) => (
            <div key={sec.tier}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                <span
                  style={{
                    fontSize: 16, fontWeight: 700, color: colorsStatic.surface,
                    background: sec.tier === 0 ? SHARE_SCRIM_25 : SHARE_TIER_COLORS[sec.tier],
                    borderRadius: borderRadius.round, padding: '4px 16px',
                  }}
                >
                  {sec.tier === 0 ? t('trait_board_no_consensus') : labelOf[sec.tier]}
                </span>
                <span style={{ fontSize: 13, color: SHARE_COLORS.textSecondary }}>
                  {t('trait_board_section_count', { count: sec.entries.length })}
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: shareLayout.gap }}>
                {sec.entries.map((r) => {
                  const s = shareLayout.iconSize;
                  return (
                    <div key={r.trait_name} style={{ width: shareLayout.cellWidth, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                      <div style={{ position: 'relative', width: s, height: s }}>
                        <TraitIconBadge traitName={r.trait_name} iconUrl={r.spoiler_icon_url ?? traitIconMap.get(r.trait_name) ?? null} size={s} staticColors />
                        {(() => {
                          const avatar = repAvatarUrl(catalog, r.representative_pet);
                          return avatar ? (
                            <span style={{ position: 'absolute', right: -Math.round(s * 0.19), bottom: -Math.round(s * 0.16), width: Math.round(s * 0.58), height: Math.round(s * 0.58), borderRadius: '50%', background: colorsStatic.surface, boxShadow: SHARE_SHADOW_4, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <img src={avatar} alt="" style={{ width: Math.round(s * 0.62), height: Math.round(s * 0.62), borderRadius: '50%', objectFit: 'cover', marginTop: Math.round(s * 0.05) }} />
                            </span>
                          ) : null;
                        })()}
                      </div>
                      {shareLayout.showNames ? (
                        <span style={{ fontSize: s >= 56 ? 13 : s >= 44 ? 12 : 11, color: SHARE_COLORS.text, maxWidth: shareLayout.cellWidth, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 4 }}>
                          {r.trait_name}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        {/* 页脚：品牌字 + 二维码（扫码进站；QR 生成失败回落纯文字） */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 8 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <span style={{ fontSize: 16, fontWeight: 700, color: SHARE_COLORS.text }}>洛奕对战</span>
            <span style={{ fontSize: 12, color: SHARE_COLORS.textTertiary }}>loyshowdown.com</span>
          </div>
          {shareQrUrl ? (
            <img src={shareQrUrl} alt="loyshowdown.com" width={66} height={66} style={{ borderRadius: borderRadius.r6, flexShrink: 0 }} />
          ) : null}
        </div>
      </div>

            {/* 刷卡弹窗（批量结算链复用；完成后回写解锁行 */}
      {flashOpen ? (
        <TraitRatingFlashDialog
          rows={rows}
          labels={labels}
          onClose={() => setFlashOpen(false)}
          onVoted={applyVote}
        />
      ) : null}
    </div>
  );
}

/** 特性图标（iconUrl 由调用方从 traitIconMap 查；无图标回退特性名首字块）。 */
function TraitIconBadge(props: { traitName: string; size?: number; iconUrl?: string | null; staticColors?: boolean }) {
  const size = props.size ?? 50;
  // staticColors=分享卡导出场景：兜底色用静态值（html2canvas 不支持 var）。
  const url = props.iconUrl ?? null;
  return url ? (
    <img src={url} alt={props.traitName} style={{ width: size, height: size, borderRadius: borderRadius.r10, objectFit: 'cover' }} />
  ) : (
    <div
      style={{
        width: size, height: size, borderRadius: borderRadius.r10,
        background: props.staticColors ? tint(colorsStatic.primary, 20) : colors.primarySoft,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontSize: size * 0.36, color: props.staticColors ? colorsStatic.primary : colors.primary, fontWeight: 700,
      }}
    >
      {props.traitName.slice(0, 1)}
    </div>
  );
}

/** 特性瓦片：特性图标 + 最高阶头像成组（右下角叠徽），点击弹浮窗。
 * dim=true = 未评置灰瓦片（ADR-130 口径①：图标置灰、名字灰阶，识别层解锁的
 * 「未点亮」态；可点击进纯净评价卡，评后由父层换回亮色常态）。 */
function TraitTile(props: {
  row: TraitRatingRow;
  highlight: boolean;
  myTierLabel: string | null;
  iconUrl: string | null;
  avatarUrl: string | null;
  onSelect: () => void;
  /** 选择分享模式（2026-10-14 用户拍板）：点击转为勾选而非弹浮窗；
   * checked=已勾选（主色描边 + ✓ 角标）。 */
  selectMode?: boolean;
  checked?: boolean;
  dim?: boolean;
}) {
  const checked = props.checked ?? false;
  const { t } = useTranslation();
  const { row, highlight, iconUrl, avatarUrl } = props;
  const spoiler = row.is_spoiler ?? false;
  const rep = row.representative_pet;
  return (
    <button
      data-testid={`trait_board_tile_${row.trait_name}`}
      onClick={props.onSelect}
      style={{
        width: 82, border: 'none', cursor: 'pointer', background: 'transparent',
        padding: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
      }}
    >
      <div
        style={{
          position: 'relative', width: 58, height: 58,
          // 置灰 = 只灰图标（用户口径「图标置灰」）；头像/角标是身份信息保留
          filter: props.dim ? 'grayscale(1)' : 'none',
          opacity: props.dim ? 0.85 : 1,
        }}
      >
        <TraitIconBadge traitName={row.trait_name} iconUrl={iconUrl} />
        {props.selectMode && checked ? (
          <span
            style={{
              position: 'absolute', left: -6, top: -6, width: 20, height: 20,
              borderRadius: '50%', background: colors.primary, color: colorsStatic.surface,
              fontSize: 12, fontWeight: 800, display: 'flex', alignItems: 'center',
              justifyContent: 'center', border: `2px solid ${colors.background}`,
            }}
          >
            ✓
          </span>
        ) : null}
        {/* 最高阶精灵头像：白圈底托 + 放大头像略高出圈（2026-10-14 用户拍板 UI：
            图鉴是结果页，头像保留以呈现完整信息；评价界面才是防干扰面） */}
        {/* 爆料瓦片「爆」角标（版本未上线；正式瓦片的档位信息由档区区头承载） */}
        {spoiler ? (
          <span
            style={{
              position: 'absolute', left: -4, top: -4,
              fontSize: 10, fontWeight: 700, color: colorsStatic.surface,
              background: speedTier.high, borderRadius: borderRadius.r6, padding: '1px 6px',
              boxShadow: SHARE_SHADOW_3,
            }}
          >
            {t('trait_spoiler_badge_short')}
          </span>
        ) : null}
        {/* 最高阶精灵头像：白圈底托，头像居中偏下且微微超出圆圈（2026-10-14
            用户细化观感）；档位信息由档区区头承载，瓦片不再带个人档角标 */}
        {avatarUrl ? (
          <span
            style={{
              position: 'absolute', right: -11, bottom: -9, width: 34, height: 34,
              borderRadius: '50%', background: colorsStatic.surface,
              boxShadow: SHARE_SHADOW_4,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}
          >
            <img
              src={avatarUrl}
              alt={rep?.pet_name ?? ''}
              style={{
                width: 36, height: 36, borderRadius: '50%', objectFit: 'cover',
                marginTop: 3,
              }}
            />
          </span>
        ) : null}
      </div>
      <span
        style={{
          fontSize: 11, color: props.dim ? colors.textTertiary : colors.text, maxWidth: 78,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          outline: highlight || (props.selectMode && checked) ? `2px solid ${colors.primary}` : 'none',
          borderRadius: borderRadius.sm,
        }}
      >
        {row.trait_name}
      </span>
    </button>
  );
}
