/**
 * 精灵综合评价排行榜视图（对齐 Flutter evaluation_ranking_view.dart 可复用组件）
 *
 * - 排序维度切换（物攻输出/魔攻输出/物防耐久/魔防耐久/速度，ChoiceChip）
 * - 排行榜列表（排名徽章 + 头像 + 精灵形态名 + 能力条 + 分数）
 * - 空数/加载失败降级展示
 *
 * 数据来源：evaluationCatalog（public/data/evaluation_ranking.json，只读离线评价结果）
 * 复用场景：DataHubPage「精灵」第 3 个子 Tab（综合评价榜单）。
 * 头像匹配（对齐 Flutter _resolveForm）：评价条目为形态级 (petName, formName)，
 * 按二键查本地头像链（头像→立绘缩略图；不走 Bwiki icon_url），查无显示首字占位。
 * ✅ 符合 L1-003（UI 仅渲染）、L2-011（可复用组件，禁止复制粘贴）
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, ranking, spacing, typography, EmptyState, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog, petAvatarUrl, petAvatarUrlByPetName, petHeadUrlByPetNameForm } from '../data/petCatalog';
import {
  loadEvaluationRanking,
  EVALUATION_SORT_MODES,
  type EvaluationSortMode,
  type PetEvaluation,
} from '../data/evaluationCatalog';

/** 当前排序维度的分值 */
function sortValueOf(e: PetEvaluation, mode: EvaluationSortMode): number {
  switch (mode) {
    case 'physicalAttack':
      return e.physicalAttack.solo.normalizedScore;
    case 'magicAttack':
      return e.magicAttack.solo.normalizedScore;
    case 'physicalDurability':
      return e.physicalDurability.score;
    case 'magicDurability':
      return e.magicDurability.score;
    case 'speed':
      return e.speed.score;
  }
}

/** 排名徽章（前 3 金银铜，其余灰底数字） */
function RankBadge({ rank }: { rank: number }) {
  const medal = rank === 1 ? ranking.medalGold : rank === 2 ? ranking.medalSilver : rank === 3 ? ranking.medalBronze : null;
  return (
    <span
      style={{
        width: 32,
        height: 32,
        borderRadius: '50%',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: 14,
        fontWeight: 700,
        flexShrink: 0,
        color: medal ? '#FFFFFF' : colors.textSecondary, // @theme-fixed: 奖牌色上的固定白字（金/银/铜均为中亮度，白字达标）
        background: medal ?? colors.surfaceSecondaryStrong,
      }}
    >
      {rank}
    </span>
  );
}

/** 综合评价规则说明（对齐 Flutter _showRuleDialog 文案精简版） */
function RuleDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)' /* @theme-fixed: 弹层遮罩（固定不透明度） */, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200, padding: spacing.lg }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: 480, maxHeight: '80vh', background: colors.surface, borderRadius: borderRadius.xl, padding: spacing.lg, overflowY: 'auto' }}
      >
        <div style={{ fontSize: 16, fontWeight: 700, color: colors.text, marginBottom: spacing.md }}>{t('evaluation_rule_title')}</div>
        <div style={{ fontSize: 13, color: colors.textSecondary, lineHeight: 1.8, whiteSpace: 'pre-line' }}>
          {t('evaluation_rule_body')}
        </div>
        <div style={{ textAlign: 'right', marginTop: spacing.md }}>
          <button
            onClick={onClose}
            style={{ padding: '6px 18px', borderRadius: borderRadius.md, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 13, cursor: 'pointer' }}
          >
            {t('about_got_it')}          </button>
        </div>
      </div>
    </div>
  );
}

/** 排行展示条目（模型 + 派生展示字段） */
interface RankDisplayEntry extends PetEvaluation {
  /** 当前排序维度分数 */
  score: number;
  /** 头像 URL（图鉴匹配，查无为 null） */
  avatarUrl: string | null;
}

/** 单行排行项（排名 + 头像 + 精灵 + 形态名 + 能力条 + 分数；onClick：D2 点击进综合评价详情页） */
function RankRow({ eval: ev, rank, ratio, onClick }: { eval: RankDisplayEntry; rank: number; ratio: number; onClick: () => void }) {
  return (
    <div
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 12px',
        borderRadius: borderRadius.lg,
        border: `1px solid ${colors.border}`,
        background: colors.surface,
        marginBottom: 8,
        cursor: 'pointer',
      }}
    >
      <RankBadge rank={rank} />
      {/* 头像（按形ai_petName 匹配图鉴；查无显示首字占位） */}
      <div
        style={{
          width: 44,
          height: 44,
          borderRadius: '50%',
          overflow: 'hidden',
          background: colors.surfaceSecondaryStrong,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        {ev.avatarUrl ? (
          <img src={ev.avatarUrl} alt={ev.petName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        ) : (
          <span style={{ fontSize: 16, fontWeight: 700, color: colors.textTertiary }}>{ev.petName.charAt(0)}</span>
        )}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {ev.petName}
        </div>
        {ev.formName && (
          <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 1 }}>{ev.formName}</div>
        )}
        <div style={{ height: 6, borderRadius: borderRadius.sm, background: `${colors.primarySoft}`, marginTop: 6, overflow: 'hidden' }}>
          <div style={{ height: '100%', borderRadius: borderRadius.sm, background: colors.primary, width: `${Math.max(0, Math.min(1, ratio)) * 100}%` }} />
        </div>
      </div>
      <div style={{ fontSize: 20, fontWeight: 700, color: colors.primary, flexShrink: 0 }}>{Math.round(ev.score)}</div>
    </div>
  );
}

/** 精灵综合评价排行榜视图 */
export default function EvaluationRankingView() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [mode, setMode] = useState<EvaluationSortMode>('physicalAttack');
  const [rank, setRank] = useState<PetEvaluation[] | null>(null);
  /** 加载失败标记（对齐 Flutter evaluation_ranking_view error 分支「评价数据加载失败」+ 重试） */
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [showRule, setShowRule] = useState(false);

  // 加载图鉴头像反查表（一次）：key = `{petName}|{formName}` → 本地头像链（头像→立绘缩略图），
  // 与评价条目的 (petName, formName) 形态级键一一对应（首领/变体不会退化成基础形态的图）。
  const [avatarByFormKey, setAvatarByFormKey] = useState<Map<string, string | null>>(new Map());
  useEffect(() => {
    let cancelled = false;
    loadPetCatalog().then((families) => {
      if (cancelled) return;
      const map = new Map<string, string | null>();
      for (const f of families) {
        for (const form of f.forms) {
          const key = `${form.petName}|${form.formName ?? ''}`;
          if (!map.has(key)) map.set(key, petAvatarUrl(f.name, form));
        }
      }
      setAvatarByFormKey(map);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // 按维度加载排行榜（切换维度重新排序；失败降级错误态+重试，重试经 reloadTick 重触发）
  useEffect(() => {
    let cancelled = false;
    setLoadFailed(false);
    loadEvaluationRanking(mode)
      .then((list) => {
        if (cancelled) return;
        setRank(list);
      })
      .catch(() => {
        if (!cancelled) {
          setRank([]);
          setLoadFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mode, reloadTick]);

  const maxScore = useMemo(() => {
    if (!rank || rank.length === 0) return 0;
    return rank.reduce((a, b) => (sortValueOf(b, mode) > a ? sortValueOf(b, mode) : a), 0);
  }, [rank, mode]);

  return (
    <div data-testid="evaluation_ranking" style={{ display: 'flex', flexDirection: 'column', minHeight: 200 }}>
      {/* 排序维度切换（对齐 Flutter ChoiceChip 横向滚动 + 规则说明按钮） */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 4px',
          borderBottom: `1px solid ${colors.border}`,
          marginBottom: spacing.md,
        }}
      >
        <div style={{ flex: 1, display: 'flex', gap: 6, overflowX: 'auto' }}>
          {EVALUATION_SORT_MODES.map((m) => (
            <span
              key={m.key}
              role="button"
              tabIndex={0}
              onClick={() => setMode(m.key)}
              style={{
                padding: '4px 12px',
                borderRadius: borderRadius.round,
                fontSize: 12,
                cursor: 'pointer',
                userSelect: 'none',
                whiteSpace: 'nowrap',
                background: mode === m.key ? colors.primary : colors.surface,
                color: mode === m.key ? colors.onPrimary : colors.textSecondary,
                fontWeight: mode === m.key ? 600 : 400,
              }}
            >
              {m.label}
            </span>
          ))}
        </div>
        <button
          data-testid="evaluation_rule_btn"
          onClick={() => setShowRule(true)}
          aria-label={t('evaluation_rule_title')}
          style={{
            width: 26,
            height: 26,
            borderRadius: '50%',
            border: `1px solid ${colors.borderStrong}`,
            background: colors.surface,
            color: colors.textSecondary,
            fontSize: 14,
            cursor: 'pointer',
            flexShrink: 0,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          ?
        </button>
      </div>

      {/* 排行榜列 / 失败 / 空 / 加载（失败态对齐 Flutter _buildErrorState「评价数据加载失败」，web 惯用 EmptyState 承接+重试） */}
      {loadFailed ? (
        <div data-testid="evaluation_load_failed">
          <EmptyState icon="⚠️" title={t('evaluation_load_failed')} actionLabel={t('retry')} onAction={() => setReloadTick((v) => v + 1)} />
        </div>
      ) : rank === null ? (
        <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('loading')}</div>
      ) : rank.length === 0 ? (
        <div style={{ textAlign: 'center', padding: spacing.xxl }}>
          <div style={{ fontSize: 38 }}>📊</div>
          <div style={{ ...typography.body, color: colors.textSecondary, marginTop: spacing.md }}>{t('evaluation_empty')}</div>
          <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: 4 }}>
            {t('evaluation_empty_hint')}          </div>
        </div>
      ) : (
        rank.map((ev, i) => {
          const score = sortValueOf(ev, mode);
          return (
            <RankRow
              key={`${ev.petName}|${ev.formName ?? ''}`}
              eval={{
                ...ev,
                score,
                // 形态级优先（2026-11-06，CORR-LINEUP-029）：头像表缺失时也要按「名字 + 形态名」
                // 取图，否则同一图鉴号的多形态（圣代甜甜 9 种口味等）全画默认形态。
                avatarUrl: avatarByFormKey.get(`${ev.petName}|${ev.formName ?? ''}`)
                  ?? (ev.formName ? petHeadUrlByPetNameForm(ev.petName, ev.formName) : null)
                  ?? petAvatarUrlByPetName(ev.petName),
              }}
              rank={i + 1}
              ratio={maxScore > 0 ? score / maxScore : 0}
              onClick={() => {
                // D2：进综合评价详情页（formName 经 query 携带，详情页按 形态级名称 精确匹配）
                const formQ = ev.formName ? `?form=${encodeURIComponent(ev.formName)}` : '';
                navigate(`/data/evaluation/${encodeURIComponent(ev.petName)}${formQ}`);
              }}
            />
          );
        })
      )}

      {/* 规则说明弹窗 */}
      {showRule && <RuleDialog onClose={() => setShowRule(false)} />}
    </div>
  );
}
