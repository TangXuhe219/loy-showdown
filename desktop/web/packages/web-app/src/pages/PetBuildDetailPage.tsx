/**
 * 精灵配置详情页（对齐 Flutter PetBuildDetailPage）
 * - 本地配置（buildId 命中 localStorage）→ 本地详情 + 编辑入口
 * - 广场投稿（本地未命中 GET /social/pet-builds/{id}）→ 投稿详情
 *   作者行（点击跳主页）+ 标题/投稿描述/标签 + 配置快照（性格/个体加点/血脉/咕噜球/技能）
 *   + 点赞/点踩/复制互动 + 评论区（作者头像/名称跳主页、非作者 more_vert 举报/拉黑）
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据经 petBuildStore / socialApi 收口） */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, EmptyState, getTypeColor, getTypeName, useToast, ConfirmModal, TypeIcon, borderRadius } from '@loyshowdown/shared-ui';
import { Heart, ThumbsDown, Copy as CopyIcon, Share2 } from 'lucide-react';
import { loadBuilds, type PetBuild } from '../data/petBuildStore';
import { ballLabelOf } from '../data/petBuildBalls';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
import { socialApi, type PetBuildCommentNode, type PetBuildShareDetail } from '../api/social';
import { reportComment } from '../api/commentReport';
import { addBlacklistLocal } from '../data/messageStore';
import { findCommentNode } from '../components/CommentInteraction';
import { UserAvatar } from '../components/UserAvatar';
import { copyToClipboard } from '../utils/clipboard';
import { buildShareUrl } from '../utils/shareUrl';
import { formatDateTime } from '../utils/datetime';
import { useAuthStore } from '../stores/authStore';

/** 快照解析（Web 端快照结构：pet_name/types/nature/ivs/bloodline/ball_type/skills；
 * 兼容兜底 Flutter 客户端发布的同域快照字段：iv_boosted_stats/bloodline_type/bloodline_element/skill_names） */
interface SnapshotData {
  pet_name?: string;
  form_name?: string;
  types?: string[];
  nature?: string | null;
  /** Web 端 ivs（camelCase 键，内部 ×6；>0 视为已加点） */
  ivs?: Record<string, number>;
  /** Flutter 端 ivs（中文属性名数组，如 ["生命","物防"]） */
  iv_boosted_stats?: string[];
  bloodline?: string | null;
  bloodline_type?: string | null;
  bloodline_element?: string | null;
  ball_type?: string | null;
  /** Web 端技能 id 列表 */
  skills?: number[];
  /** Flutter 端技能名列表（含 null 占位） */
  skill_names?: Array<string | null>;
}

/** 快照 ivs 键 → 属性名 i18n 键（与编辑页六维键一致） */
const IV_STAT_LABEL_KEYS: Record<string, string> = {
  hp: 'pet_build_edit_stat_hp',
  attack: 'pet_build_edit_stat_attack',
  magicAttack: 'pet_build_edit_stat_magic_attack',
  defense: 'pet_build_edit_stat_defense',
  magicDefense: 'pet_build_edit_stat_magic_defense',
  speed: 'pet_build_edit_stat_speed',
};

/** 确认弹窗请求（ConfirmModal 统一形态，替代 window.confirm，对齐 AS 批 ArticleDetailPage 先例） */
interface ConfirmRequest {
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void;
}

/** 扁平评论转为二级树（对齐服务端 replies 语义） */
function buildCommentTree(list: PetBuildCommentNode[]): PetBuildCommentNode[] {
  const map = new Map<string, PetBuildCommentNode & { _children?: PetBuildCommentNode[] }>();
  for (const c of list) map.set(c.id, { ...c, replies: [] });
  const roots: PetBuildCommentNode[] = [];
  for (const c of map.values()) {
    if (c.parent_comment_id && map.has(c.parent_comment_id)) {
      map.get(c.parent_comment_id)!.replies!.push(c);
    } else {
      roots.push(c);
    }
  }
  return roots;
}

/** 底栏图标按钮（图标行 + 数字行恒占位、0 不显示数字，四按钮等高等宽；对齐 Flutter _IconButtonWithCount，与广场详情页同款） */
function IconActionWithCount({
  testid,
  icon,
  count,
  active,
  activeColor,
  disabled,
  onClick,
}: {
  testid: string;
  icon: React.ReactNode;
  /** null = 该按钮永不显示数字（点踩口径） */
  count: number | null;
  active?: boolean;
  activeColor: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      data-testid={testid}
      onClick={onClick}
      disabled={disabled}
      style={{
        flex: '1 1 0',
        minWidth: 40,
        border: 'none',
        background: 'transparent',
        padding: '4px 0',
        cursor: disabled ? 'default' : 'pointer',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 2,
        opacity: disabled ? 0.6 : 1,
      }}
    >
      <span style={{ display: 'inline-flex', lineHeight: 0, color: active ? activeColor : colors.textSecondary }}>{icon}</span>
      <span style={{ fontSize: 10, lineHeight: '12px', height: 12, color: active ? activeColor : colors.textTertiary, fontWeight: active ? 600 : 400 }}>
        {count != null && count > 0 ? count : ''}
      </span>
    </button>
  );
}

/** 单条评论（作者可删；非作者 more_vert 举报/拉黑；互动行=时间+点赞+回复，对齐 Flutter _CommentTile） */
function CommentItem({ comment, isAuthor, onDelete, onBlock, onReport, onReply }: { comment: PetBuildCommentNode; isAuthor: boolean; onDelete: (id: string) => void; onBlock: (c: PetBuildCommentNode) => void; onReport: (c: PetBuildCommentNode) => void; onReply: (c: PetBuildCommentNode, rootId: string) => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const authorName = comment.author_name ?? t('pet_build_detail_unknown_user');
  const goProfile = () => navigate(`/u/${comment.author_account_id}`);
  // 回复 parent 恒为顶级评论 ID（服务端一级嵌套；对齐广场详情 _onReplyToComment 口径）
  const rootId = comment.parent_comment_id ?? comment.id;
  return (
    <div id={`pb-comment-${comment.id}`} style={{ marginBottom: spacing.sm }}>
      <div style={{ background: colors.surfaceSecondary, borderRadius: borderRadius.lg, padding: '10px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: 4 }}>
          {/* 作者头像+名称（整体可点跳作者主页，对齐 Flutter openUserProfile）；
              ADR-049 AD-4：投稿评论已回填 author_avatar_url，空值首字符占位 */}
          <span
            role="button"
            tabIndex={0}
            onClick={goProfile}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goProfile(); }
            }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', minWidth: 0 }}
          >
            <UserAvatar name={authorName} url={comment.author_avatar_url} size={28} fontSize={12} />
            <span style={{ fontSize: 12, fontWeight: 600, color: colors.text }}>{authorName}</span>
          </span>
          <span style={{ flex: 1 }} />
          {isAuthor ? (
            <span role="button" tabIndex={0} onClick={() => onDelete(comment.id)} style={{ fontSize: 11, color: colors.error, cursor: 'pointer' }}>
              {t('pet_build_detail_delete')}
            </span>
          ) : (
            <span style={{ position: 'relative', flexShrink: 0 }}>
              <span
                role="button"
                tabIndex={0}
                aria-label={t('pet_build_detail_more_actions')}
                onClick={() => setMenuOpen((v) => !v)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMenuOpen((v) => !v); }
                }}
                style={{ fontSize: 14, lineHeight: 1, color: colors.textTertiary, cursor: 'pointer', userSelect: 'none', padding: '0 2px' }}
              >
                ⋮
              </span>
              {menuOpen && (
                <>
                  <div style={{ position: 'fixed', inset: 0, zIndex: 60 }} onClick={() => setMenuOpen(false)} />
                  <div style={{ position: 'absolute', right: 0, top: 20, zIndex: 61, background: colors.surface, border: `1px solid ${colors.border}`, borderRadius: 10, boxShadow: '0 4px 16px rgba(0,0,0,0.12)', overflow: 'hidden', whiteSpace: 'nowrap' }}> {/* @theme-fixed: 浮层投影（固定深度，不随主题） */}
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => { setMenuOpen(false); onReport(comment); }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMenuOpen(false); onReport(comment); }
                      }}
                      style={{ padding: '8px 16px', fontSize: 12, color: colors.text, cursor: 'pointer' }}
                    >
                      {t('pet_build_detail_report')}
                    </div>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => { setMenuOpen(false); onBlock(comment); }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMenuOpen(false); onBlock(comment); }
                      }}
                      style={{ padding: '8px 16px', fontSize: 12, color: colors.error, cursor: 'pointer', borderTop: `1px solid ${colors.border}` }}
                    >
                      {t('pet_build_detail_block')}
                    </div>
                  </div>
                </>
              )}
            </span>
          )}
        </div>
        <div style={{ fontSize: 13, color: colors.text, lineHeight: 1.6 }}>{comment.content}</div>
        {/* 互动行：时间 + 点赞 + 回复（对齐 Flutter _CommentTile；评论点赞服务端无 toggle 端点，
            Flutter 侧同为 TODO 占位，此处仅展示计数/态） */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 4 }}>
          <span style={{ fontSize: 11, color: colors.textTertiary }}>{formatDateTime(comment.created_at)}</span>
          <span style={{ flex: 1 }} />
          <span
            aria-label={t('pet_build_detail_like')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, color: comment.liked_by_me ? colors.error : colors.textTertiary, userSelect: 'none' }}
          >
            <Heart size={13} fill={comment.liked_by_me ? colors.error : 'none'} />
            {comment.like_count > 0 ? comment.like_count : ''}
          </span>
          <span
            role="button"
            tabIndex={0}
            onClick={() => onReply(comment, rootId)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onReply(comment, rootId); }
            }}
            style={{ fontSize: 11, color: colors.textTertiary, cursor: 'pointer', userSelect: 'none' }}
          >
            {t('interaction_action_reply')}
          </span>
        </div>
      </div>
      {comment.replies && comment.replies.length > 0 && (
        <div style={{ marginLeft: 24, marginTop: 4 }}>
          {comment.replies.map((r) => (
            <CommentItem key={r.id} comment={r} isAuthor={isAuthor} onDelete={onDelete} onBlock={onBlock} onReport={onReport} onReply={onReply} />
          ))}
        </div>
      )}
    </div>
  );
}

/** 精灵配置详情页 */
export default function PetBuildDetailPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { buildId } = useParams<{ buildId: string }>();
  const navigate = useNavigate();
  // ?comment= 深链（对齐 Flutter scrollToCommentId：消息通知跳转定位评论）
  const [searchParams] = useSearchParams();
  const deepCommentId = useRef(searchParams.get('comment'));
  const deepScrolled = useRef(false);
  const account = useAuthStore((s) => s.account);

  // 本地配置（命中则走本地详情）
  const [localBuild, setLocalBuild] = useState<PetBuild | null>(null);
  // 广场投稿（本地未命中则尝试服务端）
  const [shared, setShared] = useState<PetBuildShareDetail | null>(null);
  // 服务端加载失败（区别于「投稿不存在」，可重试；对齐 Flutter error → EmptyState+重试）
  const [loadFailed, setLoadFailed] = useState(false);
  // 重试计数（变更触发重新加载）
  const [reloadSeq, setReloadSeq] = useState(0);
  const [comments, setComments] = useState<PetBuildCommentNode[]>([]);
  // 评论列表加载失败（区别于空态，可重试；#23 对齐 Flutter 评论加载错误态）
  const [commentsFailed, setCommentsFailed] = useState(false);
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [commentText, setCommentText] = useState('');
  const [sending, setSending] = useState(false);
  // 回复模式（对齐广场详情：parent 恒为顶级评论 ID，输入框聚焦+占位提示）
  const [replyTarget, setReplyTarget] = useState<{ id: string; author: string } | null>(null);
  const commentInputRef = useRef<HTMLInputElement | null>(null);
  const [liked, setLiked] = useState(false);
  const [disliked, setDisliked] = useState(false);
  // 统一确认弹窗请求（ConfirmModal 形态，替代 window.confirm）
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [copied, setCopied] = useState(false);
  const [interactBusy, setInteractBusy] = useState(false);

  useEffect(() => {
    loadSkillCatalog().then(setSkills).catch(() => setSkills([]));
  }, []);

  // 加载：先本地，未命中再请求服务端（404 → 投稿不存在；其他错误 → 加载失败可重试）
  useEffect(() => {
    if (!buildId) return;
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    const found = loadBuilds().find((b) => b.id === buildId);
    if (found) {
      setLocalBuild(found);
      setLoading(false);
      return;
    }
    socialApi
      .getPetBuild(buildId)
      .then(async (detail) => {
        if (cancelled) return;
        setShared(detail);
        // 初始点赞/点踩态种子回填（对齐 pet_build_detail_page.dart 底栏由 petBuild.likedByMe/dislikedByMe 驱动；
        // 服务端 SharedPetBuild 恒带该字段但按用户回填未覆盖详情路由，false/undefined 兜底）
        const ext = detail as PetBuildShareDetail & { liked_by_me?: boolean; disliked_by_me?: boolean };
        setLiked(ext.liked_by_me === true);
        setDisliked(ext.disliked_by_me === true);
        loadComments(buildId, () => cancelled);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setShared(null);
        const status = (err as { response?: { status?: number } } | null)?.response?.status;
        // 404 = 投稿不存在/已撤回；其余（网络/服务端异常）= 可重试的加载失败
        setLoadFailed(status !== 404);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [buildId, reloadSeq]);

  /** 评论列表加载（#23：失败不再静默置空，置 commentsFailed 展示错误+重试） */
  const loadComments = (id: string, getCancelled: () => boolean = () => false) => {
    setCommentsFailed(false);
    socialApi
      .listPetBuildComments(id)
      .then((list) => {
        if (!getCancelled()) setComments(buildCommentTree(list));
      })
      .catch(() => {
        if (!getCancelled()) setCommentsFailed(true);
      });
  };

  // ?comment= 深链定位（评论就绪后滚动一次；目标为副评论时落到其主评论，对齐广场详情先例）
  useEffect(() => {
    const target = deepCommentId.current;
    if (!target || comments.length === 0 || deepScrolled.current) return;
    const direct = document.getElementById(`pb-comment-${target}`);
    if (direct) {
      deepScrolled.current = true;
      direct.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    for (const c of comments) {
      if (findCommentNode(c.replies ?? [], target)) {
        deepScrolled.current = true;
        document.getElementById(`pb-comment-${c.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
  }, [comments]);

  /** 快照解析 */
  const snapshot: SnapshotData = useMemo(() => {
    if (!shared) return {};
    try {
      return JSON.parse(shared.build_snapshot_json) as SnapshotData;
    } catch {
      return {};
    }
  }, [shared]);

  const skillMap = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);
  /** 技能条目（名称 + 属性；对齐 Flutter _SkillRow：chips 前带 TypeIcon。Flutter 客户端快照仅 skill_names 无属性） */
  const skillItems = useMemo<Array<{ name: string; type: string | null }>>(() => {
    if (localBuild) {
      return localBuild.skills.map((id) => skillMap.get(id)).filter((s): s is SkillEntry => !!s).map((s) => ({ name: s.name, type: s.type }));
    }
    const ids = snapshot.skills ?? [];
    if (ids.length > 0) {
      return ids.map((id) => skillMap.get(id)).filter((s): s is SkillEntry => !!s).map((s) => ({ name: s.name, type: s.type }));
    }
    // Flutter 客户端发布的快照无技能 id，回退 skill_names（null 占位过滤）
    return (snapshot.skill_names ?? []).filter((n): n is string => !!n).map((n) => ({ name: n, type: null }));
  }, [localBuild, snapshot, skillMap]);

  /** 个体加点标签（只显示属性名，不显示数值；对齐 Flutter ivBoostedStats 行） */
  const ivBoostedLabels = useMemo(() => {
    const ivs = snapshot.ivs;
    if (ivs && Object.keys(ivs).length > 0) {
      return Object.entries(ivs)
        .filter(([, v]) => (v ?? 0) > 0)
        .map(([k]) => t(IV_STAT_LABEL_KEYS[k] ?? k));
    }
    return snapshot.iv_boosted_stats ?? [];
  }, [snapshot, t]);

  /** 血脉文本（首领血脉 / {属性}系血脉；无血脉不渲染该行，对齐 Flutter _bloodlineText） */
  const bloodlineText = useMemo(() => {
    const bl =
      snapshot.bloodline ??
      (snapshot.bloodline_type === 'leader'
        ? 'leader'
        : snapshot.bloodline_type === 'type'
          ? `type:${snapshot.bloodline_element ?? ''}`
          : null);
    if (!bl) return null;
    if (bl === 'leader') return t('pet_build_edit_bloodline_leader');
    if (bl.startsWith('type:')) return `${getTypeName(t, bl.slice(5))}${t('pet_build_edit_bloodline_suffix')}`;
    return null;
  }, [snapshot, t]);

  /** 咕噜球行（仅快照带 ball_type 时渲染） */
  const ballText = useMemo(() => (snapshot.ball_type ? ballLabelOf(t, snapshot.ball_type) : null), [snapshot, t]);

  /** 标签解析（tags 是 JSON 字符串；修复旧判断 shared.tags.length > 2 误用字符串长度的缺陷） */
  const tagList = useMemo(() => {
    try {
      const arr = JSON.parse(shared?.tags ?? '[]');
      return Array.isArray(arr) ? (arr as string[]).filter((x) => typeof x === 'string' && x.length > 0) : [];
    } catch {
      return [];
    }
  }, [shared]);

  const isOwn = shared != null && account != null && shared.author_account_id === account.id;

  /** 点赞/点踩切换 */
  const handleToggle = async (kind: 'like' | 'dislike') => {
    if (!shared || !account) {
      setConfirmReq({
        title: kind === 'like' ? t('pet_build_detail_like') : t('pet_build_detail_dislike'),
        message: t('pet_build_detail_interact_login_confirm'),
        confirmText: t('common_go_login'),
        onConfirm: () => navigate('/login'),
      });
      return;
    }
    setInteractBusy(true);
    try {
      const raw = kind === 'like' ? await socialApi.togglePetBuildLike(shared.id) : await socialApi.togglePetBuildDislike(shared.id);
      // 契约④：服务端 pet_builds toggle 实际响应为 {active: 刚加上=true, count: 新计数}，
      // api/social.ts 的 ToggleInteractionResponse 声明（liked/like_count）已过期，此处消费点收窄。
      const res = raw as unknown as { active?: boolean | null; count?: number };
      const active = res.active === true;
      const count = typeof res.count === 'number' ? res.count : null;
      if (kind === 'like') {
        setLiked(active);
        setShared((s) => (s && count != null ? { ...s, like_count: count } : s));
      } else {
        setDisliked(active);
        setShared((s) => (s && count != null ? { ...s, dislike_count: count } : s));
      }
    } catch {
      toast(t('pet_build_detail_operation_failed'), 'error');
    } finally {
      setInteractBusy(false);
    }
  };

  /** 复制（本地简化文案 + 已登录上报复制；BC：三层降级复制，失败时手动复制对话框已弹出，
   *  对齐 Flutter clipboard_copy.dart 失败兜底，不再裸 toast「复制失败」） */
  const handleCopy = () => {
    if (!shared) return;
    const types = (snapshot.types ?? []).join('/');
    const text = `${shared.title}（${shared.pet_name}${types ? ` · ${types}` : ''}）`;
    void copyToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      if (account) {
        // 服务端幂等（同用户同投稿只计一次）：上报成功后回读真实计数防本地恒 +1 漂移
        socialApi.recordPetBuildCopy(shared.id)
          .then(() => socialApi.getPetBuild(shared.id))
          .then((fresh) => setShared((s) => (s ? { ...s, copy_count: fresh.copy_count } : s)))
          .catch(() => {});
      }
    });
  };

  /** 分享（对齐 Flutter 底栏分享按钮 UI 块含 share_count；Flutter onTap 为 TODO，Web 落复制链接；三层降级复制）
   *  2026-10-17：链接改走 buildShareUrl（复制出的是 Web 端公开深链 `https://loyshowdown.com/
   *  app/builds/{id}`；旧写法拼成 `/builds/{id}` 漏 `/app` 前缀，浏览器打开是 JSON/404 原文） */
  const handleShareLink = () => {
    if (!shared) return;
    const url = buildShareUrl(`builds/${shared.id}`);
    void copyToClipboard(url).then((ok) => {
      if (ok) toast(t('pet_build_detail_link_copied'), 'success');
    });
  };

  /** 撤回投稿（作者；软删除；ConfirmModal 二次确认） */
  const handleWithdraw = () => {
    if (!shared || !isOwn) return;
    setConfirmReq({
      title: t('pet_build_detail_withdraw'),
      message: t('pet_build_detail_withdraw_confirm'),
      confirmText: t('pet_build_detail_withdraw'),
      onConfirm: () => {
        void (async () => {
          try {
            await socialApi.deletePetBuild(shared.id);
            toast(t('pet_build_detail_withdraw_success'), 'success');
            navigate('/builds');
          } catch {
            toast(t('pet_build_detail_withdraw_failed'), 'error');
          }
        })();
      },
    });
  };

  /** 发评论（replyTarget 存在时作为二级回复：parent_comment_id=顶级评论 ID；登录门 ConfirmModal） */
  const handleSendComment = async () => {
    const text = commentText.trim();
    if (!text || !shared) return;
    if (!account) {
      setConfirmReq({
        title: t('pet_build_detail_comment'),
        message: t('pet_build_detail_comment_login_confirm'),
        confirmText: t('common_go_login'),
        onConfirm: () => navigate('/login'),
      });
      return;
    }
    setSending(true);
    try {
      await socialApi.postPetBuildComment(shared.id, text, replyTarget?.id);
      setCommentText('');
      setReplyTarget(null);
      // 标题行计数即时刷新（对齐 social_provider.addComment 双失效语义：评论列表 + 详情 comment_count）
      setShared((s) => (s ? { ...s, comment_count: s.comment_count + 1 } : s));
      setComments(buildCommentTree(await socialApi.listPetBuildComments(shared.id)));
    } catch {
      toast(t('pet_build_detail_comment_failed'), 'error');
    } finally {
      setSending(false);
    }
  };

  /** 进入回复模式（登录门禁 + 聚焦吸底输入框；对齐广场详情 handleCommentReply） */
  const handleCommentReply = (c: PetBuildCommentNode, rootId: string) => {
    if (!account) {
      setConfirmReq({
        title: t('pet_build_detail_comment'),
        message: t('pet_build_detail_comment_login_confirm'),
        confirmText: t('common_go_login'),
        onConfirm: () => navigate('/login'),
      });
      return;
    }
    setReplyTarget({ id: rootId, author: c.author_name ?? t('pet_build_detail_unknown_user') });
    commentInputRef.current?.focus();
  };

  /** 删除评论（ConfirmModal 二次确认） */
  const handleDeleteComment = (commentId: string) => {
    setConfirmReq({
      title: t('common_delete'),
      message: t('pet_build_detail_delete_comment_confirm'),
      confirmText: t('common_delete'),
      onConfirm: () => {
        void (async () => {
          try {
            await socialApi.deletePetBuildComment(commentId);
            if (shared) setComments(buildCommentTree(await socialApi.listPetBuildComments(shared.id)));
          } catch {
            toast(t('pet_build_detail_delete_comment_failed'), 'error');
          }
        })();
      },
    });
  };

  /** 举报评论（会话W 2026-09-08：POST /comments/report 已可用，prompt 收理由，取消=放弃；登录门 ConfirmModal） */
  const handleReportComment = async (comment: PetBuildCommentNode) => {
    if (!account) {
      setConfirmReq({
        title: t('pet_build_detail_report'),
        message: t('pet_build_detail_interact_login_confirm'),
        confirmText: t('common_go_login'),
        onConfirm: () => navigate('/login'),
      });
      return;
    }
    const reason = window.prompt(t('comment_report_reason_prompt'));
    if (!reason) return;
    try {
      await reportComment({ commentId: comment.id, reason });
      toast(t('comment_report_success'), 'success');
    } catch {
      toast(t('comment_report_failed'), 'error');
    }
  };

  /** 拉黑评论作者（W-M0-1，2026-09-01；登录门 ConfirmModal + 二次确认 + 本地黑名单同步） */
  const handleBlockComment = (comment: PetBuildCommentNode) => {
    if (!account) {
      setConfirmReq({
        title: t('pet_build_detail_block'),
        message: t('pet_build_detail_interact_login_confirm'),
        confirmText: t('common_go_login'),
        onConfirm: () => navigate('/login'),
      });
      return;
    }
    setConfirmReq({
      title: t('pet_build_detail_block'),
      message: t('pet_build_detail_block_confirm', { name: comment.author_name ?? t('pet_build_detail_unknown_user') }),
      confirmText: t('pet_build_detail_block'),
      onConfirm: () => {
        void (async () => {
          try {
            await socialApi.blockUser(comment.author_account_id);
            addBlacklistLocal(comment.author_account_id);
            toast(t('pet_build_detail_block_ok'), 'success');
          } catch {
            toast(t('pet_build_detail_operation_failed'), 'error');
          }
        })();
      },
    });
  };

  if (loading) {
    return <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('pet_build_detail_loading')}</div>;
  }

  // ── 服务端加载失败（可重试；对齐 Flutter EmptyState cloud_off + 重试） ──
  if (!localBuild && !shared && loadFailed) {
    return (
      <div style={{ padding: spacing.xl }}>
        <Link to="/builds" data-testid="detail_back" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
          {t('pet_build_detail_back')}
        </Link>
        <EmptyState
          icon="☁️"
          title={t('pet_build_detail_load_failed')}
          subtitle={t('pet_build_detail_load_failed_sub')}
          actionLabel={t('pet_build_detail_retry')}
          onAction={() => setReloadSeq((n) => n + 1)}
          data-testid="detail_load_failed"
        />
      </div>
    );
  }

  // ── 本地配置详情（原有语义保留） ──
  if (localBuild) {
    const typeInfo = getTypeColor(localBuild.type);
    return (
      <div style={{ padding: spacing.xl }}>
        <Link to="/builds" data-testid="detail_back" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
          {t('pet_build_detail_back')}
        </Link>
        <div data-testid="build_detail" style={{ marginTop: spacing.md, maxWidth: 640 }}>
          <HarmonyCard>
            <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, marginBottom: spacing.md }}>
              <span style={{ width: 56, height: 56, borderRadius: borderRadius.lg, background: typeInfo.background, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: typeInfo.color, fontSize: 24, fontWeight: 700 }}>
                {localBuild.petName.charAt(0)}
              </span>
              <div style={{ flex: 1 }}>
                <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>
                  {localBuild.petName}
                  {localBuild.isShared && (
                    <span style={{ fontSize: 11, color: '#ED6F21', background: 'rgba(237,111,33,0.1)', borderRadius: borderRadius.round, padding: '1px 6px', marginLeft: 6 }}>{t('pet_build_detail_shared')}</span>
                  )}
                </div>
                <div style={{ fontSize: 12, color: colors.textSecondary }}>{localBuild.type}</div>
              </div>
              <Link to={`/builds/edit?buildId=${localBuild.id}`} data-testid="detail_edit" style={{ fontSize: 13, color: colors.primary, textDecoration: 'none' }}>
                {t('pet_build_detail_edit')}
              </Link>
            </div>

            <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: spacing.sm }}>
              <span style={{ width: 56, fontSize: 12, color: colors.textSecondary, flexShrink: 0 }}>{t('pet_build_detail_nature')}</span>
              <span data-testid="detail_nature" style={{ fontSize: 14, color: colors.text }}>{localBuild.nature || t('pet_build_detail_not_selected')}</span>
            </div>

            <div style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.sm, marginBottom: spacing.sm }}>
              <span style={{ width: 56, fontSize: 12, color: colors.textSecondary, flexShrink: 0 }}>{t('pet_build_detail_skill_short')}</span>
              <div data-testid="detail_skills" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {skillItems.map((s, i) => (
                  <span key={`${s.name}-${i}`} style={{ fontSize: 12, padding: '4px 10px', borderRadius: borderRadius.md, background: colors.primarySoft, color: colors.primary, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {s.type && <TypeIcon type={s.type} size={18} />}
                    {s.name}
                  </span>
                ))}
                {skillItems.length === 0 && <span style={{ fontSize: 13, color: colors.textTertiary }}>{t('pet_build_detail_no_skills')}</span>}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.sm }}>
              <span style={{ width: 56, fontSize: 12, color: colors.textSecondary, flexShrink: 0 }}>{t('pet_build_detail_description')}</span>
              <span data-testid="detail_description" style={{ fontSize: 14, color: colors.textSecondary, lineHeight: 1.6 }}>
                {localBuild.description || ''}
              </span>
            </div>
          </HarmonyCard>
        </div>
      </div>
    );
  }

  // ── 广场投稿不存在（404；对齐 Flutter EmptyState search_off） ──
  if (!shared) {
    return (
      <div style={{ padding: spacing.xl }}>
        <Link to="/builds" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
          ← {t('pet_build_detail_back')}
        </Link>
        <EmptyState icon="🔍" title={t('pet_build_detail_not_found')} subtitle={t('pet_build_detail_not_found_sub')} data-testid="detail_not_found" />
      </div>
    );
  }

  const types = snapshot.types ?? [];
  const typeInfo = getTypeColor(types[0] ?? 'normal');

  return (
    <div style={{ padding: spacing.xl }}>
      <Link to="/builds" data-testid="detail_back" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
        {t('pet_build_detail_back')}
      </Link>

      <div data-testid="build_detail" style={{ marginTop: spacing.md, maxWidth: 640 }}>
        {/* 作者行（点击跳作者主页） */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => navigate(`/u/${shared.author_account_id}`)}
          style={{ display: 'flex', alignItems: 'center', gap: spacing.md, marginBottom: spacing.md, cursor: 'pointer' }}
        >
          {/* 作者头像 + 名称（ADR-049 AD-4：详情端点已回填 author_name / author_avatar_url；
              修复此前用「精灵名首字」冒充作者头像、且不显示作者名的缺陷） */}
          <UserAvatar name={shared.author_name ?? t('msg_default_peer_nickname')} url={shared.author_avatar_url} size={40} fontSize={16} />
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>{shared.author_name ?? t('msg_default_peer_nickname')}</div>
            <div style={{ fontSize: 12, color: colors.textSecondary }}>{`${t('pet_build_detail_author_post')} · ${formatDateTime(shared.created_at)}`}</div>
          </div>
          <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('pet_build_detail_view_author')}</span>
        </div>

        {/* 投稿标题 + 描述 + 标签 */}
        <h1 data-testid="shared_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.sm }}>
          {shared.title}
        </h1>
        {shared.description && (
          <p style={{ ...typography.body, color: colors.textSecondary, marginBottom: spacing.md, lineHeight: 1.7 }}>{shared.description}</p>
        )}
        {tagList.length > 0 && (
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: spacing.md }}>
            {tagList.map((tag) => (
              <span key={tag} style={{ fontSize: 11, color: colors.primary, background: colors.primarySoft, borderRadius: borderRadius.round, padding: '2px 8px' }}>
                {tag}
              </span>
            ))}
          </div>
        )}

        {/* 配置快照（性格/IV/血脉/技能） */}
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, marginBottom: spacing.md }}>
            <span style={{ width: 56, height: 56, borderRadius: borderRadius.lg, background: typeInfo.background, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: typeInfo.color, fontSize: 24, fontWeight: 700 }}>
              {(snapshot.pet_name ?? shared.pet_name ?? '').charAt(0)}
            </span>
            <div>
              <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>
                {snapshot.pet_name ?? shared.pet_name}
                {snapshot.form_name && <span style={{ fontSize: 12, color: colors.textSecondary }}>（{snapshot.form_name}</span>}
              </div>
              <div style={{ fontSize: 12, color: colors.textSecondary, display: 'flex', alignItems: 'center', gap: 6 }}>
                {types.length > 0
                  ? types.map((tp) => (
                      <span key={tp} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {/* 属性图标 + 中文名（ui.md §3.3：禁止纯文字属性展示） */}
                        <TypeIcon type={tp} size={16} />
                        <span>{getTypeName(t, tp)}</span>
                      </span>
                    ))
                  : shared.pet_types}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: spacing.sm }}>
            <span style={{ width: 56, fontSize: 12, color: colors.textSecondary, flexShrink: 0 }}>{t('pet_build_detail_nature')}</span>
            <span data-testid="shared_nature" style={{ fontSize: 14, color: colors.text }}>{snapshot.nature || t('pet_build_detail_not_selected')}</span>
          </div>

          {/* 个体加点（只显示属性名不显示数值；对齐 Flutter ivBoostedStats 行） */}
          {ivBoostedLabels.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.sm, marginBottom: spacing.sm }}>
              <span style={{ width: 56, fontSize: 12, color: colors.textSecondary, flexShrink: 0 }}>{t('pet_build_detail_iv_label')}</span>
              <span data-testid="shared_ivs" style={{ fontSize: 14, color: colors.text }}>{ivBoostedLabels.join('　')}</span>
            </div>
          )}

          {/* 血脉（仅已选血脉时渲染，对齐 Flutter） */}
          {bloodlineText && (
            <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: spacing.sm }}>
              <span style={{ width: 56, fontSize: 12, color: colors.textSecondary, flexShrink: 0 }}>{t('pet_build_detail_bloodline_label')}</span>
              <span data-testid="shared_bloodline" style={{ fontSize: 14, color: colors.text }}>{bloodlineText}</span>
            </div>
          )}

          {/* 咕噜球（仅快照带 ball_type 时渲染，对齐 Flutter） */}
          {ballText && (
            <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: spacing.sm }}>
              <span style={{ width: 56, fontSize: 12, color: colors.textSecondary, flexShrink: 0 }}>{t('pet_build_detail_ball_label')}</span>
              <span data-testid="shared_ball" style={{ fontSize: 14, color: colors.text }}>{ballText}</span>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.sm, marginBottom: spacing.sm }}>
            <span style={{ width: 56, fontSize: 12, color: colors.textSecondary, flexShrink: 0 }}>{t('pet_build_detail_skill_short')}</span>
            <div data-testid="shared_skills" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {skillItems.map((s, i) => (
                <span key={`${s.name}-${i}`} style={{ fontSize: 12, padding: '4px 10px', borderRadius: borderRadius.md, background: colors.primarySoft, color: colors.primary, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  {s.type && <TypeIcon type={s.type} size={18} />}
                  {s.name}
                </span>
              ))}
              {skillItems.length === 0 && <span style={{ fontSize: 13, color: colors.textTertiary }}>{t('pet_build_detail_no_skills')}</span>}
            </div>
          </div>
        </HarmonyCard>

        {/* 作者操作：撤回投稿（Web 专属软删除能力；Flutter 底栏无此按钮，保留文档流不入吸底栏） */}
        {isOwn && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', margin: `${spacing.lg}px 0 ${spacing.sm}px` }}>
            <button
              data-testid="shared_withdraw"
              onClick={handleWithdraw}
              style={{ padding: '8px 16px', borderRadius: borderRadius.round, border: `1px solid ${colors.error}`, background: 'transparent', color: colors.error, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
            >
              {t('pet_build_detail_withdraw')}
            </button>
          </div>
        )}

        {/* 评论区（标题带评论数；原 💬 文本计数并入此处） */}
        <div style={{ ...typography.body, fontWeight: 600, color: colors.text, marginBottom: spacing.md }}>
          {t('pet_build_detail_comment')}
          {shared.comment_count > 0 ? `（${shared.comment_count}）` : ''}
        </div>
        {/* 评论输入已并入底部吸底栏（对齐 Flutter _buildBottomBar） */}
        {commentsFailed ? (
          <div data-testid="shared_comments_failed" style={{ padding: spacing.lg, textAlign: 'center', fontSize: 13 }}>
            <div style={{ color: colors.textSecondary }}>{t('pet_build_detail_comments_load_failed')}</div>
            <button
              data-testid="shared_comments_retry"
              onClick={() => buildId && loadComments(buildId)}
              style={{ marginTop: 8, padding: '6px 18px', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surfaceSecondary, color: colors.text, fontSize: 12, cursor: 'pointer' }}
            >
              {t('pet_build_detail_retry')}
            </button>
          </div>
        ) : comments.length === 0 ? (
          <div data-testid="shared_comments_empty" style={{ padding: spacing.lg, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
            {t('pet_build_detail_comments_empty')}
          </div>
        ) : (
          <div data-testid="shared_comments_list">
            {comments.map((c) => (
              <CommentItem key={c.id} comment={c} isAuthor={account != null && account.id === c.author_account_id} onDelete={handleDeleteComment} onBlock={handleBlockComment} onReport={handleReportComment} onReply={handleCommentReply} />
            ))}
          </div>
        )}
      </div>

      {/* 底部吸底互动栏（对齐 Flutter _buildBottomBar：评论输入左半 + 点赞/点踩/复制/分享右半常驻；
          sticky 先例照广场详情页，与内容列同宽 640 对齐） */}
      <div
        data-testid="shared_actions"
        style={{
          position: 'sticky',
          bottom: 0,
          zIndex: 30,
          maxWidth: 640,
          margin: `${spacing.lg}px 0 -${spacing.xl}px`,
          padding: `${spacing.sm}px 0`,
          background: colors.background,
          borderTop: `0.5px solid ${colors.border}`,
        }}
      >
        {/* 回复模式指示条（正在回复 @作者 + ✕ 取消） */}
        {replyTarget && (
          <div data-testid="reply_indicator" style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, fontSize: 12, color: colors.primary }}>
            <span>{t('comment_replying_to', { name: replyTarget.author })}</span>
            <span
              role="button"
              tabIndex={0}
              aria-label={t('comment_cancel_reply')}
              onClick={() => setReplyTarget(null)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setReplyTarget(null);
                }
              }}
              style={{ cursor: 'pointer', color: colors.textTertiary, userSelect: 'none' }}
            >
              ✕
            </span>
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
          {/* 评论输入（左半，对齐 Flutter Expanded flex:1） */}
          <input
            data-testid="shared_comment_input"
            ref={commentInputRef}
            type="text"
            placeholder={replyTarget ? t('comment_reply_placeholder', { name: replyTarget.author }) : t('pet_build_detail_comment_placeholder')}
            value={commentText}
            onChange={(e) => setCommentText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleSendComment();
            }}
            style={{
              flex: 1,
              minWidth: 0,
              padding: '10px 14px',
              borderRadius: borderRadius.round,
              border: `1px solid ${replyTarget ? colors.primary : colors.border}`,
              background: colors.surface,
              fontSize: 13,
              color: colors.text,
              outline: 'none',
            }}
          />
          <button
            data-testid="shared_comment_send"
            onClick={handleSendComment}
            disabled={sending || !commentText.trim()}
            style={{
              padding: '10px 18px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: '#FFFFFF',
              fontSize: 13,
              fontWeight: 600,
              cursor: sending || !commentText.trim() ? 'default' : 'pointer',
              opacity: sending || !commentText.trim() ? 0.5 : 1,
              flexShrink: 0,
            }}
          >
            {sending ? t('pet_build_detail_comment_sending') : t('pet_build_detail_comment_button')}
          </button>
          {/* 4 个互动按钮（右半等宽均分；固定高度=图标行+数字行恒占位） */}
          <div style={{ display: 'flex', alignItems: 'stretch', flex: 1, maxWidth: 260, flexShrink: 0 }}>
            {/* 点亮色统一品牌色（对齐 pet_build_detail_page.dart interactiveActive=brand） */}
            <IconActionWithCount
              testid="shared_like"
              icon={<Heart size={17} fill={liked ? colors.primary : 'none'} />}
              count={shared.like_count}
              active={liked}
              activeColor={colors.primary}
              disabled={interactBusy}
              onClick={() => handleToggle('like')}
            />
            {/* 点踩永远不显示数字（对齐 Flutter count:null 口径） */}
            <IconActionWithCount
              testid="shared_dislike"
              icon={<ThumbsDown size={17} fill={disliked ? colors.primary : 'none'} />}
              count={null}
              active={disliked}
              activeColor={colors.primary}
              disabled={interactBusy}
              onClick={() => handleToggle('dislike')}
            />
            <IconActionWithCount
              testid="shared_copy"
              icon={<CopyIcon size={16} />}
              count={shared.copy_count}
              active={copied}
              activeColor={colors.primary}
              onClick={handleCopy}
            />
            {/* 分享（对齐 Flutter 底栏分享按钮块：UI + share_count；点按复制链接） */}
            <IconActionWithCount
              testid="shared_share"
              icon={<Share2 size={16} />}
              count={shared.share_count}
              active={false}
              activeColor={colors.primary}
              onClick={handleShareLink}
            />
          </div>
        </div>
      </div>

      {/* 统一确认弹窗（登录引导/撤回/删除评论/拉黑；对齐 confirm_dialog.dart 形态） */}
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
