/**
 * 提案页（对齐服务端 /social/proposals 端点，登录可见）
 *
 * - 列表视图：提案卡（分类 / 状态：赞成 vs 反对 / 时间线）；「新建提案」（登录门禁）
 * - 新建表单：标题 + 内容 + 分类 chips（新功能 / 规则 / 其他）
 * - 详情视图：内容 + 投票区（赞成 / 反对，可改票，投票记录计入时间线）
 * - 交互态：未登录点击投票 / 新建时引导登录；加载失败可重试；空态展示
 *
 * 服务端无「我是否已投票」标记，投票后重新拉详情刷新计数（不做本地猜测）
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据经 proposalsApi 收口）、L1-007/008（样式取自 shared-ui tokens）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, typography, HarmonyCard, SectionTitle, useToast, ConfirmModal, borderRadius } from '@loyshowdown/shared-ui';
import { proposalsApi, type Proposal, type TimelineEvent } from '../api/proposals';
import { formatDateTime } from '../utils/datetime';
import { useAuthStore } from '../stores/authStore';

/** 确认弹窗请求（ConfirmModal 统一形态，替代 window.confirm，对齐 AS 批 ArticleDetailPage 先例） */
interface ConfirmRequest {
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void;
}

/** 状态徽章文案与语义色（对齐服务端 status 取值；底色用 var(--loy-surfaceSecondaryStrong)） */
function statusMeta(status: string, t: (key: string) => string): { label: string; color: string; bg: string } {
  switch (status) {
    case 'voting':
      return { label: t('proposal_status_voting'), color: colors.primary, bg: colors.primarySoft };
    case 'approved':
      return { label: t('proposal_status_approved'), color: colors.success, bg: colors.surfaceSecondaryStrong };
    case 'rejected':
      return { label: t('proposal_status_rejected'), color: colors.error, bg: colors.surfaceSecondaryStrong };
    case 'implemented':
      return { label: t('proposal_status_implemented'), color: colors.success, bg: colors.surfaceSecondaryStrong };
    default:
      return { label: t('proposal_status_draft'), color: colors.textTertiary, bg: colors.surfaceSecondaryStrong };
  }
}

/** 分类选项（对齐服务端 category 取值） */
function getCategoryOptions(t: (key: string) => string): Array<{ value: string; label: string }> {
  return [
    { value: 'balance', label: t('proposal_category_balance') },
    { value: 'feature', label: t('proposal_category_feature') },
    { value: 'rule', label: t('proposal_category_rule') },
    { value: 'other', label: t('proposal_category_other') },
  ];
}

function categoryLabel(value: string, t: (key: string) => string): string {
  return getCategoryOptions(t).find((c) => c.value === value)?.label ?? t('proposal_category_other');
}

/** 时间格式化（统一 `YYYY年MM月DD日 HH:mm`） */
function fmtTime(iso: string): string {
  return formatDateTime(iso);
}

/** 单张提案卡（点击进入详情） */
function ProposalCard({ proposal, onClick, t }: { proposal: Proposal; onClick: () => void; t: (key: string) => string }) {
  const status = statusMeta(proposal.status, t);
  return (
    <div data-testid="proposal_card" onClick={onClick} style={{ cursor: 'pointer' }}>
      <HarmonyCard variant="standard" style={{ padding: '14px 16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: 6, flexWrap: 'wrap' }}>
          <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{proposal.title}</span>
          <span style={{ fontSize: 11, color: colors.textTertiary, background: colors.surfaceSecondaryStrong, borderRadius: borderRadius.round, padding: '2px 8px' }}>
            {categoryLabel(proposal.category, t)}
          </span>
          <span style={{ fontSize: 11, color: status.color, background: status.bg, borderRadius: borderRadius.round, padding: '2px 8px' }}>
            {status.label}
          </span>
        </div>
        <div style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.5, marginBottom: 8, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
          {proposal.content}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, fontSize: 11, color: colors.textTertiary }}>
          <span>{proposal.author_name}</span>
          <span style={{ flex: 1 }} />
          <span>👍 {proposal.votes_for} · 👎 {proposal.votes_against}</span>
          <span>{fmtTime(proposal.created_at)}</span>
        </div>
      </HarmonyCard>
    </div>
  );
}

/** 提案详情视图（内容 + 投票 + 时间线） */
function ProposalDetail({
  proposalId,
  onBack,
  t,
}: {
  proposalId: string;
  onBack: () => void;
  t: (key: string) => string;
}) {
  const { toast } = useToast();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [timeline, setTimeline] = useState<TimelineEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [voting, setVoting] = useState(false);
  // 统一确认弹窗请求（ConfirmModal 形态，替代 window.confirm）
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);

  const load = () => {
    setLoading(true);
    setError(null);
    Promise.all([proposalsApi.getProposal(proposalId), proposalsApi.getTimeline(proposalId)])
      .then(([p, tl]) => {
        setProposal(p);
        setTimeline(tl);
      })
      .catch(() => setError(t('proposal_detail_load_failed')))
      .finally(() => setLoading(false));
  };

  useEffect(load, [proposalId]);

  /** 投票（登录门禁（ConfirmModal）；成功后重新拉详情刷新计数与时间线） */
  const handleVote = (vote: boolean) => {
    if (!account) {
      setConfirmReq({
        title: t('proposal_detail_vote_for'),
        message: t('proposal_list_login_confirm'),
        confirmText: t('common_go_login'),
        onConfirm: () => navigate('/login'),
      });
      return;
    }
    if (voting || !proposal) return;
    void (async () => {
      setVoting(true);
      try {
        await proposalsApi.voteProposal(proposalId, vote, account.id, account.username);
        const [p, tl] = await Promise.all([proposalsApi.getProposal(proposalId), proposalsApi.getTimeline(proposalId)]);
        setProposal(p);
        setTimeline(tl);
      } catch {
        toast(t('proposal_list_vote_failed'), 'error');
      } finally {
        setVoting(false);
      }
    })();
  };

  if (loading) {
    return <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('loading')}</div>;
  }
  if (error || !proposal) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center' }}>
        <div style={{ fontSize: 38, marginBottom: spacing.md }}>📭</div>
        <div style={{ color: colors.textSecondary, fontSize: 13, marginBottom: spacing.md }}>{error ?? t('proposal_detail_not_found')}</div>
        <button onClick={onBack} style={{ padding: '8px 18px', borderRadius: borderRadius.round, border: 'none', background: colors.primarySoft, color: colors.primary, fontSize: 13, cursor: 'pointer' }}>
          {t('back')}
        </button>
      </div>
    );
  }

  const status = statusMeta(proposal.status, t);

  return (
    <div>
      <button onClick={onBack} style={{ color: colors.textSecondary, fontSize: 13, background: 'none', border: 'none', cursor: 'pointer', padding: 0, marginBottom: spacing.md }}>
      {t('proposal_detail_back')}
      </button>

      <HarmonyCard style={{ padding: spacing.xl }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: 8, flexWrap: 'wrap' }}>
          <h1 data-testid="proposal_detail_title" style={{ ...typography.h2, color: colors.text, margin: 0 }}>{proposal.title}</h1>
          <span style={{ fontSize: 11, color: status.color, background: status.bg, borderRadius: borderRadius.round, padding: '2px 8px' }}>{status.label}</span>
        </div>
        <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: spacing.lg }}>
          {proposal.author_name} · {categoryLabel(proposal.category, t)} · {fmtTime(proposal.created_at)}
        </div>
        <div data-testid="proposal_content" style={{ fontSize: 14, lineHeight: 1.9, color: colors.text, whiteSpace: 'pre-wrap' }}>
          {proposal.content}
        </div>

        {/* 投票区 */}
        <div data-testid="proposal_vote_area" style={{ display: 'flex', gap: spacing.sm, alignItems: 'center', marginTop: spacing.lg }}>
          <button
            data-testid="vote_for"
            onClick={() => handleVote(true)}
            disabled={voting}
            style={{ padding: '10px 24px', borderRadius: borderRadius.round, border: 'none', background: colors.surfaceSecondaryStrong, color: colors.success, fontSize: 13, fontWeight: 600, cursor: voting ? 'default' : 'pointer' }}
          >
            {t('proposal_detail_vote_for')} {proposal.votes_for}
          </button>
          <button
            data-testid="vote_against"
            onClick={() => handleVote(false)}
            disabled={voting}
            style={{ padding: '10px 24px', borderRadius: borderRadius.round, border: 'none', background: colors.surfaceSecondaryStrong, color: colors.error, fontSize: 13, fontWeight: 600, cursor: voting ? 'default' : 'pointer' }}
          >
            {t('proposal_detail_vote_against')} {proposal.votes_against}
          </button>
          <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('proposal_detail_vote_hint')}</span>
        </div>
      </HarmonyCard>

      {/* 时间线 */}
      <SectionTitle title={t('proposal_detail_timeline')} />
      {timeline.length === 0 ? (
        <div style={{ padding: spacing.lg, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('proposal_detail_timeline_empty')}</div>
      ) : (
        <div data-testid="proposal_timeline" style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          {timeline.map((ev) => (
            <HarmonyCard key={ev.id} variant="standard" style={{ padding: '10px 14px' }}>
              <div style={{ fontSize: 13, color: colors.text }}>{ev.content ?? ev.event_type}</div>
              <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 2 }}>{ev.user_name} · {fmtTime(ev.created_at)}</div>
            </HarmonyCard>
          ))}
        </div>
      )}

      {/* 统一确认弹窗（投票登录引导；对齐 confirm_dialog.dart 形态） */}
      <ConfirmModal
        open={confirmReq !== null}
        title={confirmReq?.title ?? ''}
        message={confirmReq?.message ?? ''}
        confirmText={confirmReq?.confirmText ?? t('confirm')}
        cancelText={t('cancel')}
        onConfirm={() => {
          confirmReq?.onConfirm();
          setConfirmReq(null);
        }}
        onClose={() => setConfirmReq(null)}
      />
    </div>
  );
}

/** 提案列表视图（含新建表单展开 ▾） */
function ProposalList({ onCreate }: { onCreate: (p: Proposal) => void }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState('feature');
  const [submitting, setSubmitting] = useState(false);
  const [myTab, setMyTab] = useState<'all' | 'mine'>('all');
  // 统一确认弹窗请求（ConfirmModal 形态，替代 window.confirm）
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);

  const categoryOptions = getCategoryOptions(t);
  const filteredProposals = myTab === 'mine' && account
    ? proposals.filter((p) => p.author_id === account.id)
    : proposals;

  const load = () => {
    setLoading(true);
    setError(null);
    proposalsApi
      .listProposals()
      .then(setProposals)
      .catch(() => setError(t('proposal_list_load_failed') || t('loading_failed')))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  /** 新建提案（登录门禁；成功后关闭表单并刷新列表） */
  const handleCreate = () => {
    if (!account) {
      setConfirmReq({
        title: t('proposal_list_publish_btn'),
        message: t('proposal_list_publish_confirm'),
        confirmText: t('common_go_login'),
        onConfirm: () => navigate('/login'),
      });
      return;
    }
    const tt = title.trim();
    const c = content.trim();
    if (!tt || !c) {
      toast(t('proposal_list_empty_hint'), 'warning');
      return;
    }
    setSubmitting(true);
    void (async () => {
      try {
        const p = await proposalsApi.createProposal({ title: tt, content: c, category, authorId: account.id, authorName: account.username });
        onCreate(p);
        setShowCreate(false);
        setTitle('');
        setContent('');
        setCategory('feature');
        load();
      } catch {
        toast(t('proposal_list_publish_failed'), 'error');
      } finally {
        setSubmitting(false);
      }
    })();
  };

  if (selectedId) {
    return <ProposalDetail proposalId={selectedId} onBack={() => setSelectedId(null)} t={t} />;
  }

  return (
    <div>
      {/* 头部操作 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.md }}>
        <SectionTitle title={t('settings_proposal_center')} />
        <button
          data-testid="new_proposal"
          onClick={() => setShowCreate((v) => !v)}
          style={{ padding: '8px 18px', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
        >
          {showCreate ? t('proposal_collapse') : '＋ ' + t('proposal_list_publish_btn')}
        </button>
      </div>

      {/* 全部 / 我的 切换 */}
      <div style={{ display: 'flex', gap: 6, marginBottom: spacing.md }}>
        {(['all', 'mine'] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setMyTab(tab)}
            style={{
              padding: '6px 14px',
              borderRadius: borderRadius.round,
              border: 'none',
              fontSize: 12,
              background: myTab === tab ? colors.primary : colors.surfaceSecondaryStrong,
              color: myTab === tab ? '#FFFFFF' : colors.textSecondary,
              cursor: 'pointer',
            }}
          >
            {tab === 'all' ? t('proposal_tab_all') : t('proposal_my_proposals')}
          </button>
        ))}
      </div>

      {/* 新建表单 */}
      {showCreate && (
        <HarmonyCard style={{ padding: spacing.lg, marginBottom: spacing.lg }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
            <input
              data-testid="proposal_title_input"
              type="text"
              placeholder={t('proposal_list_title_placeholder')}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              style={{ padding: '10px 12px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.text, fontSize: 14, outline: 'none' }}
            />
            <textarea
              data-testid="proposal_content_input"
              placeholder={t('proposal_list_content_placeholder')}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={4}
              style={{ padding: '10px 12px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.text, fontSize: 14, outline: 'none', resize: 'vertical', fontFamily: 'inherit' }}
            />
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {categoryOptions.map((opt) => {
                const active = category === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setCategory(opt.value)}
                    style={{ padding: '6px 14px', borderRadius: borderRadius.round, border: 'none', fontSize: 12, background: active ? colors.primary : colors.surfaceSecondaryStrong, color: active ? '#FFFFFF' : colors.textSecondary, cursor: 'pointer' }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <button
              data-testid="proposal_submit"
              onClick={handleCreate}
              disabled={submitting}
              style={{ alignSelf: 'flex-end', padding: '10px 24px', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 13, fontWeight: 600, cursor: submitting ? 'default' : 'pointer', opacity: submitting ? 0.6 : 1 }}
            >
              {submitting ? t('proposal_list_publishing') : t('proposal_list_publish_btn')}
            </button>
          </div>
        </HarmonyCard>
      )}

      {/* 列表 / 加载 / 错误 / 空态 */}
      {loading ? (
        <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('loading')}</div>
      ) : error ? (
        <div style={{ padding: spacing.xl, textAlign: 'center' }}>
          <div style={{ color: colors.textSecondary, fontSize: 13, marginBottom: spacing.md }}>{error}</div>
          <button onClick={load} style={{ padding: '8px 18px', borderRadius: borderRadius.round, border: 'none', background: colors.primarySoft, color: colors.primary, fontSize: 13, cursor: 'pointer' }}>
            {t('leaderboard_retry')}
          </button>
        </div>
      ) : myTab === 'mine' && !account ? (
        <div style={{ padding: spacing.xl, textAlign: 'center' }}>
          <div style={{ fontSize: 38, marginBottom: spacing.md }}>🔒</div>
          <div style={{ color: colors.textSecondary, fontSize: 13, marginBottom: spacing.md }}>{t('proposal_list_login_confirm')}</div>
          <button onClick={() => navigate('/login')} style={{ padding: '8px 18px', borderRadius: borderRadius.round, border: 'none', background: colors.primarySoft, color: colors.primary, fontSize: 13, cursor: 'pointer' }}>
            {t('login')}
          </button>
        </div>
      ) : filteredProposals.length === 0 ? (
        <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          <div style={{ fontSize: 38, marginBottom: spacing.md }}>📋</div>
          {t('proposal_list_empty_hint')}
        </div>
      ) : (
        <div data-testid="proposal_list" style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          {filteredProposals.map((p) => (
            <ProposalCard key={p.id} proposal={p} onClick={() => setSelectedId(p.id)} t={t} />
          ))}
        </div>
      )}

      {/* 统一确认弹窗（新建提案登录引导；对齐 confirm_dialog.dart 形态） */}
      <ConfirmModal
        open={confirmReq !== null}
        title={confirmReq?.title ?? ''}
        message={confirmReq?.message ?? ''}
        confirmText={confirmReq?.confirmText ?? t('confirm')}
        cancelText={t('cancel')}
        onConfirm={() => {
          confirmReq?.onConfirm();
          setConfirmReq(null);
        }}
        onClose={() => setConfirmReq(null)}
      />
    </div>
  );
}

/** 提案页入口 */
export default function ProposalPage() {
  return <ProposalList onCreate={() => undefined} />;
}
