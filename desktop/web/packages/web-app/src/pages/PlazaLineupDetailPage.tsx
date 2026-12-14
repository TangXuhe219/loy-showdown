/**
 * 阵容详情页（对齐 Flutter PlazaLineupDetailPage，匿名可浏览全部精灵与形态）
 * - 返回按钮 + 作者信息行（头像/昵称/时间线）
 * - 标题 + 描述 + 共鸣魔法 + 标签
 * - 精灵成员配置（team_snapshot.members 提取）：compact 小屏 = chips 点击展开单个配置面板
 *   （对齐 Android/小屏折叠交互）；medium/expanded 大屏 = 全成员配置面板默认完整展开
 *   （性格/个体/血脉/技能一览，2026-10-27 用户口径：Web/Windows 大屏不折叠）
 * - 互动栏：点赞/评论/复制计数
 * - 评论区：评论树（含二级回复）+ 发评论输入框（登录门禁，对齐 Flutter _requireLogin_card）；
 *   评论互动行点赞/点踩/回复（S19 2026-09-05，回复 parent 恒为顶级评论 ID）
 * - 阵容分析区（S16 2026-09-08：快照→本地图鉴反查重建，TeamAnalysisCard 六维
 *   攻向/弱点/易被克制/抵抗/打击面 + 精灵定位，对齐 Flutter _LineupAnalysisSection；
 *   本地图鉴缺失时整板跳过，不阻塞其余展示）
 * - 成员小头像 chips（快照反查 → 本地头像链 petAvatarUrl：头像→立绘缩略图→首字；不再走 Bwiki icon_url）
 * - 分享图入口（S17 2026-09-08：快照重建 Team → LineupShareModal，对齐 Flutter _onShareLineup）
 * - 作者本人 编辑/取消分享（S18 2026-09-08：API 复用 api/teamSync.ts A8/A14 已验证封装，
 *   编辑=本地 sharedLineupId 命中直跳 / 快照重建落库后跳编辑页，对齐 Flutter _onEditLineup）
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据经 socialApi 收口）、L1-007/008（样式取 shared-ui tokens）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useBreadcrumbTitle } from '../hooks/useBreadcrumbTitle';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Heart, ThumbsDown, Copy as CopyIcon, Share2 } from 'lucide-react';
import { colors, spacing, typography, HarmonyCard, SectionTitle,  useToast, ConfirmModal, typeColorMap, useWindowClass, getTypeName, borderRadius, getTypeColor } from '@loyshowdown/shared-ui';
import { socialApi, petNamesFromSnapshot, type PlazaLineup, type LineupCommentNode } from '../api/social';
import { reportComment } from '../api/commentReport';
import { UserAvatar } from '../components/UserAvatar';
import { deleteSharedLineup } from '../api/teamSync';
import { computeWebFormUid } from '../api/formationTemplates';
import { exportLineupCode } from '../data/lineupCodeService';
import { normalizeBallTypeKey } from '../data/petBuildBalls';
import type { EmbedNavigate } from '../utils/articleGameEmbed';
import { RichBody } from '../components/RichBody';
import { copyToClipboard } from '../utils/clipboard';
import { seedDataSource } from '../data/seedDataSource';
import { loadPetCatalog, petAvatarUrl, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { loadSkillCatalog, skillIconUrl, type SkillEntry } from '../data/skillCatalog';
import { loadTypeChart, type TypeChart } from '../data/typeChartCatalog';
import {
  getTeam,
  loadTeams,
  NATURES,
  persistTeams,
  saveTeam,
  type Team,
  type TeamSlot,
  type TeamSlotPet,
} from '../data/teamStore';
import type { AnalysisMember } from '../components/teamEdit/TeamAnalysisCard';
// 2026-11-23 用户口径：队伍部分复用阵容编辑槽卡（TeamSlotCardView 只读层，含整体展开态）
import { TeamSlotCardView, type TeamSlotViewData } from '../components/teamEdit/TeamSlotCardView';
import { GamescriptView, type GamescriptViewMember } from '../components/teamEdit/gamescript/GamescriptView';
import { POSITION_LABEL_KEY, ROLE_LABEL_KEY, EXT_LABEL_KEY, MARK_CLEAR_LABEL_KEY } from '../components/teamEdit/TeamAnalysisCard';
import { ivLabelsOf } from '../components/teamEdit/ivSummary';
import { analyzePetPosition } from '../core/petPosition';
// 2026-11-23 用户口径：分析区复用配队编辑的 TeamCheckSection（5 张检查卡，只读）——
// 广场此前引的是旧 TeamAnalysisCard（S16 版），ADR-380 后编辑页已升级为检查卡形态。
import { MembersToggleButton } from '../components/teamEdit/MembersToggleButton';
import { useSlotCardsExpanded } from '../hooks/useSlotCardsExpanded';
import { TeamCheckSection } from '../components/teamEdit/TeamCheckSection';
import { buildTeamCheckCards } from '../core/teamCheckViewModel';
import { useTeamLineupAnalysis } from '../components/teamEdit/useTeamLineupAnalysis';
import type { CandidateV2, ThreatV2 } from '../wasm/teamAdvisor';
import type { LineupAnalysis } from '../wasm/lineupAnalysis';
import { PET_POPULATION_STATS, analyzeTeamPositions, type PositionPetInput } from '../core/petPosition';
import { ballLabelOf } from '../data/petBuildBalls';
import { LineupShareModal } from '../components/share/LineupShareModal';
import { addBlacklistLocal } from '../data/messageStore';
import {
  CommentActionRow,
  CommentMoreMenu,
  COMMENT_THREAD_PREVIEW_COUNT,
  findCommentNode,
  mapCommentTree,
  formatCommentTime,
  sortedReplies,
} from '../components/CommentInteraction';
import { parseLineupSnapshot, type LineupSnapshotMember } from '../utils/lineupSnapshot';
import { useAuthStore } from '../stores/authStore';
import { deltaToHtml } from '../utils/deltaToHtml';
import { formatDateTime } from '../utils/datetime';

/** 服务端详情响应字段（SharedLineup 全量返回 share_count，列表 Summary 不含；api/social.ts 只读故本地扩展） */
interface PlazaLineupDetail extends PlazaLineup {
  share_count?: number;
}

/** 确认弹窗请求（ConfirmModal 统一形态，替代 window.confirm，对齐 AS 批 ArticleDetailPage 先例） */
interface ConfirmRequest {
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void;
}

/** 打击面覆盖结果（coverage_json 解析模型，对齐 Flutter CoverageResult；系别名为英文枚举名） */
interface LineupCoverage {
  covered_types?: string[];
  uncovered_types?: string[];
  advantage_matchups?: string[];
  disadvantage_matchups?: string[];
}

/**
 * 分析 hook 的稳定空入参（2026-11-24 用户反馈「阵容一直加载分析不出来」根因修复）。
 *
 * `useTeamLineupAnalysis` 的 `useEffect` 依赖 `threats` / `candidates` / `team` **引用**；
 * 广场页此前直接传内联 `[]` 与内联 `{ id: 'plaza-empty', … updatedAt: Date.now() }`，
 * 每次渲染都是新引用 ⇒ effect 每帧重跑 ⇒ 400ms 防抖计时器被无限重置（cleanup 取消），
 * 5 张检查卡永远停在「分析中」。编辑页传的是 useMemo 稳定值，所以只有广场坏。
 * 这里提到模块级常量：模块加载后引用恒定，effect 只在真实队伍变化时重跑。
 */
const PLAZA_EMPTY_TEAM: Team = {
  id: 'plaza-empty',
  name: '',
  slots: [],
  magicId: null,
  tags: [],
  description: '',
  updatedAt: 0,
};
const PLAZA_EMPTY_THREATS: ThreatV2[] = [];
const PLAZA_EMPTY_CANDIDATES: CandidateV2[] = [];

/* 展开/收起按钮与展开态单源见 components/teamEdit/MembersToggleButton 与 hooks/useSlotCardsExpanded
   （2026-11-24：编辑队伍页同款按钮 + 账号级偏好互通，本页只消费不再自带实现）。 */

/** 详情页槽位渲染模型（2026-10-28 随机槽补渲染；empty 槽在 chips/网格两档均不渲染）。 */
type PlazaDetailSlot =
  | { kind: 'member'; slotIndex: number; memberIndex: number }
  | { kind: 'random'; slotIndex: number; randomType: string | null }
  | { kind: 'empty'; slotIndex: number };

/** coverage_json（JSON 字符串）解析；空/坏数据返回 null 整板跳过（对齐 Flutter lineup.coverage 判空） */
function parseLineupCoverage(json: string | null | undefined): LineupCoverage | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as LineupCoverage | null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

// ── 快照 → 本地图鉴反查（S16 分析 / S17 分享 / S18 编辑共用，对齐 Flutter buildTeamFromSharedLineup） ──

/** 快照成员反查结果（本地图鉴命中形态 + 按名反查技能） */
interface ResolvedSnapshotMember {
  member: LineupSnapshotMember;
  family: PetFamily;
  form: PetFormEntry;
  skills: SkillEntry[];
}

/** 本地图鉴反查索引（uid 哈希 → 形态；精灵名 → 形态候选；技能名 → 技能） */
interface SnapshotReverseIndex {
  formByUid: Map<string, { family: PetFamily; form: PetFormEntry }>;
  formsByPetName: Map<string, Array<{ family: PetFamily; form: PetFormEntry }>>;
  skillByName: Map<string, SkillEntry>;
}

/**
 * 快照成员 → 本地图鉴反查（pet_form_uid 精确命中 → `(精灵名, 形态名)` **form 级**兜底 →
 * 默认形态；对齐 teamSync 恢复 A2 宽松模式）。
 *
 * 跨端 uid 不同源（Flutter/Android 库内 form_uid 与 Web `computeWebFormUid` 不互通，
 * 见 teamSync/formationTemplates 已登记的数据源差距），故必须有名称兜底；
 * 兜底按 ADR-064 AD-3 / CORR-RECOG-003 走 **form 级**——快照带 `form_name` 时精确匹配形态，
 * 仅缺失/未命中才退化默认形态（原实现无条件取默认形态，会丢失跨端快照的形态信息）。
 * 反查全失败的成员跳过。
 */
function resolveSnapshotMembers(members: LineupSnapshotMember[], idx: SnapshotReverseIndex): ResolvedSnapshotMember[] {
  const out: ResolvedSnapshotMember[] = [];
  for (const member of members) {
    let hit: { family: PetFamily; form: PetFormEntry } | undefined;
    if (member.pet_form_uid) hit = idx.formByUid.get(member.pet_form_uid);
    if (!hit && member.pet_name) {
      const candidates = idx.formsByPetName.get(member.pet_name) ?? [];
      if (member.form_name) {
        hit = candidates.find((c) => c.form.formName === member.form_name);
      }
      hit = hit ?? candidates.find((c) => !c.form.formName) ?? candidates[0];
    }
    if (!hit) continue;
    const skills = (member.skill_names ?? [])
      .map((n) => (n ? idx.skillByName.get(n) : undefined))
      .filter((s): s is SkillEntry => Boolean(s))
      .slice(0, 4);
    out.push({ member, family: hit.family, form: hit.form, skills });
  }
  return out;
}

/** 快照 IV 加点键 → Web 六维键（中文名对齐 Flutter 快照物化语义；英文键对齐 Web 发布快照） */
const SNAPSHOT_IV_KEYS: Record<string, 'hp' | 'attack' | 'magicAttack' | 'defense' | 'magicDefense' | 'speed'> = {
  hp: 'hp', attack: 'attack', magic_attack: 'magicAttack', defense: 'defense', magic_defense: 'magicDefense', speed: 'speed',
  生命: 'hp', 物攻: 'attack', 魔攻: 'magicAttack', 物防: 'defense', 魔抗: 'magicDefense', 魔防: 'magicDefense', 速度: 'speed',
};

/** 快照 IV 加点 → Web 个体值（加点项满 60，对齐 Flutter 分享语义；无加点 → undefined = 满个体兜底） */
function ivsFromSnapshot(stats: string[] | undefined): Partial<Record<'hp' | 'attack' | 'magicAttack' | 'defense' | 'magicDefense' | 'speed', number>> | undefined {
  if (!stats || stats.length === 0) return undefined;
  const ivs: Partial<Record<'hp' | 'attack' | 'magicAttack' | 'defense' | 'magicDefense' | 'speed', number>> = {};
  for (const s of stats) {
    const key = SNAPSHOT_IV_KEYS[s];
    if (key) ivs[key] = 60;
  }
  return Object.keys(ivs).length > 0 ? ivs : undefined;
}

/** 快照性格名 → Web 完整性格名（完整名 → 前缀反查，对齐 Flutter；未命中 → null 按未设置处理） */
function natureFromSnapshot(name: string | null | undefined): string | null {
  const trimmed = name?.trim();
  if (!trimmed) return null;
  return NATURES.find((n) => n === trimmed) ?? NATURES.find((n) => n.trim().split(' ')[0] === trimmed) ?? null;
}

/** 快照血脉（leader / type+element）→ Web 内部血脉（'leader' / 'type:fire'） */
function bloodlineFromSnapshot(member: LineupSnapshotMember): string | null {
  if (member.bloodline_type === 'leader') return 'leader';
  if (member.bloodline_type === 'type' && member.bloodline_element) return `type:${member.bloodline_element.toLowerCase()}`;
  return null;
}

/** 性格名解析（"固执 物攻+ 魔攻-" → 固执 / 物攻↑ / 魔攻↓，对齐 Flutter _MemberDetailCard 与分享画布 parseNature） */
function RichDescription({ text, navigate }: { text: string; navigate: EmbedNavigate }) {
  const html = useMemo(() => {
    try {
      const parsed = JSON.parse(text) as { ops?: unknown[] };
      if (parsed && Array.isArray(parsed.ops)) return deltaToHtml(parsed);
    } catch {
      // 非 Delta JSON 按纯文本处理（旧数据口径：原文原样展示，不二次解析旧标记）
    }
    return null;
  }, [text]);
  // 2026-11-24：改用 RichBody（容器空壳 + effect 注入）。
  // 原 dangerouslySetInnerHTML 在父级 state 变化（点展开/收起）时会被 React 重写 innerHTML
  // （实测相同字符串也写一次）⇒ B 站标题水合哨兵丢失 → 原始链接闪现后再解析成标题（用户反馈）。
  if (html) {
    return (
      <RichBody
        html={html}
        navigate={navigate}
        style={{ ...typography.body, color: colors.textSecondary, marginBottom: spacing.md, lineHeight: 1.7, wordBreak: 'break-word' }}
      />
    );
  }
  return (
    <p style={{ ...typography.body, color: colors.textSecondary, marginBottom: spacing.md, lineHeight: 1.7 }}>{text}</p>
  );
}

/**
 * 单条主评论卡（W-M 会话 M 2026-09-08 重构，对齐 Flutter comment_section_widget）：
 * - 三点菜单（举报/加入黑名单，7.6，对齐 Flutter CommentMoreMenu；举报=服务端无端点提示开发中）
 * - 互动行点赞/点踩/回复（S19 已落，保留）
 * - 副评论折叠区（7.9）：紧凑预览前 2 条（名称：内容 + 点赞，综合分降序），
 *   超出显示「共 N 条回复 >」入口进楼中楼页（对齐 Flutter CommentSectionCompactReplyTile +
 *   kCommentThreadPreviewCount 折叠形态；不再全量递归展开）
 */
function CommentItem({
  comment,
  rootId,
  lineupId,
  isAuthor,
  commentBusy,
  onDelete,
  onBlock,
  onReport,
  onToggleLike,
  onToggleDislike,
  onReply,
}: {
  comment: LineupCommentNode;
  /** 所属顶级评论 ID（回复二级回复时 parent 取它，服务端二级回复限制；本组件恒=comment.id） */
  rootId: string;
  /** 阵容 ID（楼中楼页路由 /lineups/:lineupId/comments/:commentId） */
  lineupId: string;
  isAuthor: boolean;
  commentBusy: boolean;
  onDelete: (commentId: string) => void;
  onBlock: (comment: LineupCommentNode) => void;
  onReport: (comment: LineupCommentNode) => void;
  onToggleLike: (comment: LineupCommentNode) => void;
  onToggleDislike: (comment: LineupCommentNode) => void;
  onReply: (comment: LineupCommentNode, rootId: string) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const replies = comment.replies ?? [];
  /** 折叠预览前 2 条（综合分降序，对齐 Flutter sortedCommentPreviews + kCommentThreadPreviewCount） */
  const previews = sortedReplies(replies).slice(0, COMMENT_THREAD_PREVIEW_COUNT);
  return (
    <div data-testid="comment_item" data-comment-id={comment.id} id={`lineup-comment-${comment.id}`} style={{ marginBottom: spacing.md }}>
      <div style={{ background: colors.surfaceSecondary, borderRadius: borderRadius.lg, padding: '10px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: 4 }}>
          {/* 头像+昵称整体可点跳作者主页（ADR-049：头像经 author_avatar_url 真实渲染，空值首字符占位） */}
          <span
            role="button"
            tabIndex={0}
            onClick={() => navigate(`/u/${comment.author_account_id}`)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                navigate(`/u/${comment.author_account_id}`);
              }
            }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', minWidth: 0 }}
          >
            <UserAvatar name={comment.author_name} url={comment.author_avatar_url} size={28} fontSize={12} />
            <span style={{ fontSize: 12, fontWeight: 600, color: colors.text }}>{comment.author_name}</span>
          </span>
          <span style={{ fontSize: 11, color: colors.textTertiary }}>{formatCommentTime(comment.created_at)}</span>
          <span style={{ flex: 1 }} />
          {isAuthor ? (
            <span
              role="button"
              tabIndex={0}
              onClick={() => onDelete(comment.id)}
              style={{ fontSize: 11, color: colors.error, cursor: 'pointer', userSelect: 'none' }}
            >
              {t('common_delete')}
            </span>
          ) : (
            // 三点菜单（7.6：举报/加入黑名单，对齐 Flutter CommentMoreMenu）
            <CommentMoreMenu onReport={() => onReport(comment)} onBlock={() => onBlock(comment)} />
          )}
        </div>
        <div style={{ fontSize: 13, color: colors.text, lineHeight: 1.6 }}>{comment.content}</div>
        {/* 互动行（S19 2026-09-05：点赞/点踩/回复，对齐 Flutter 评论区互动行） */}
        <CommentActionRow
          liked={comment.liked_by_me}
          likeCount={comment.like_count}
          disliked={comment.disliked_by_me}
          dislikeCount={comment.dislike_count}
          busy={commentBusy}
          onToggleLike={() => onToggleLike(comment)}
          onToggleDislike={() => onToggleDislike(comment)}
          onReply={() => onReply(comment, rootId)}
        />
      </div>

      {/* 副评论折叠区（紧凑预览：名称：内容 + 点赞；对齐 Flutter CommentSectionCompactReplyTile） */}
      {previews.length > 0 && (
        <div style={{ marginTop: 6, paddingLeft: 16 }}>
          {previews.map((r) => (
            <div key={r.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 8 }}>
              <div style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 1.5 }}>
                <span
                  role="button"
                  tabIndex={0}
                  onClick={() => navigate(`/u/${r.author_account_id}`)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigate(`/u/${r.author_account_id}`);
                    }
                  }}
                  style={{ fontWeight: 500, color: colors.text, cursor: 'pointer' }}
                >
                  {r.author_name}：
                </span>
                <span
                  role="button"
                  tabIndex={0}
                  data-testid="comment_thread_reply_entry"
                  onClick={() => navigate(`/lineups/${lineupId}/comments/${comment.id}?reply=${r.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigate(`/lineups/${lineupId}/comments/${comment.id}?reply=${r.id}`);
                    }
                  }}
                  style={{ color: colors.textSecondary, cursor: 'pointer', wordBreak: 'break-word' }}
                >
                  {r.content}
                </span>
              </div>
              <button
                type="button"
                data-testid="comment_preview_like"
                disabled={commentBusy}
                onClick={() => onToggleLike(r)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: commentBusy ? 'default' : 'pointer',
                  fontSize: 12,
                  color: r.liked_by_me ? colors.error : colors.textTertiary,
                  fontWeight: r.liked_by_me ? 600 : 400,
                  flexShrink: 0,
                }}
              >
                ♥ {r.like_count}
              </button>
            </div>
          ))}
          {/* 超出预览数：楼中楼入口（对齐 Flutter「共 N 条回复 >」） */}
          {replies.length > COMMENT_THREAD_PREVIEW_COUNT && (
            <span
              role="button"
              tabIndex={0}
              data-testid="comment_thread_entry"
              onClick={() => navigate(`/lineups/${lineupId}/comments/${comment.id}`)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  navigate(`/lineups/${lineupId}/comments/${comment.id}`);
                }
              }}
              style={{ display: 'inline-block', padding: '4px 0', fontSize: 12, color: colors.primary, cursor: 'pointer', userSelect: 'none' }}
            >
              {t('plaza_detail_replies_count_format', { num: replies.length })} &gt;
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** 打击面覆盖分组网格（对齐 Flutter _CoverageGrid：组标题 + 属性 TypeChip Wrap，dimmed=半透明未覆盖） */
function CoverageGrid({
  title,
  titleColor,
  typeNames,
  dimmed,
}: {
  title: string;
  titleColor: string;
  typeNames: string[];
  dimmed?: boolean;
}) {
  return (
    <div>
      <div style={{ fontSize: 13, fontWeight: 500, color: titleColor, marginBottom: 4 }}>{title}</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {typeNames.map((name, i) => {
          const info = typeColorMap[(name ?? '').toLowerCase() as keyof typeof typeColorMap];
          return (
            <span
              key={`${name}-${i}`}
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: info ? '#FFFFFF' : colors.textSecondary, // @theme-fixed: 属性徽标白字（底色为属性品牌色）
                background: info ? info.color : colors.surfaceSecondaryStrong,
                borderRadius: borderRadius.r6,
                padding: '2px 8px',
                whiteSpace: 'nowrap',
                opacity: dimmed ? 0.5 : 1,
              }}
            >
              {info ? info.label : name}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** 底栏图标按钮（图标行 + 数字行恒占位、0 不显示数字，四按钮等高等宽；对齐 Flutter _IconButtonWithCount） */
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

/** 阵容详情页 */
export default function PlazaLineupDetailPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { lineupId } = useParams<{ lineupId: string }>();
  // 4.4 深链参数（对齐 Flutter initialPetIndex/scrollToCommentId）：?pet=<成员下标> / ?comment=<评论ID>
  const [searchParams] = useSearchParams();
  const deepParams = useRef({ pet: searchParams.get('pet'), comment: searchParams.get('comment') });
  const deepScrolled = useRef(false);
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);

  const [lineup, setLineup] = useState<PlazaLineup | null>(null);
  // 面包屑末级显示阵容标题。
  useBreadcrumbTitle(lineup?.title);

  /** 解析队伍快照（lineup_extracted_build_detail：成员 chip 点击展示拆分配置；2026-10-28 增随机槽捕获） */
  const snapshot = useMemo(() => parseLineupSnapshot(lineup?.team_snapshot_json ?? null), [lineup]);
  const snapshotMembers = snapshot.members;
  const snapshotRandomSlots = snapshot.random_slots ?? [];

  /**
   * 详情页槽位模型（2026-10-28 随机槽补渲染）：6 槽位展开。
   * 成员按 slot_index 落位（旧快照缺省 → 按数组顺序，冲突先到先得），随机槽只落空槽
   * （成员优先，对齐 Android PlazaLineupDetailViewModel.prepareEdit 的重建口径）。
   * memberIndex = snapshotMembers 下标：深链 ?pet=N 与选中态按该下标寻址，随机槽不占号。
   */
  const plazaDetailSlots = useMemo<PlazaDetailSlot[]>(() => {
    const slots: PlazaDetailSlot[] = Array.from({ length: 6 }, (_, i) => ({ kind: 'empty', slotIndex: i }));
    snapshotMembers.forEach((m, seq) => {
      const idx = Math.min(5, Math.max(0, m.slot_index ?? seq));
      if (slots[idx].kind === 'empty') slots[idx] = { kind: 'member', slotIndex: idx, memberIndex: seq };
    });
    for (const rs of snapshotRandomSlots) {
      const idx = Math.min(5, Math.max(0, rs.slot_index));
      if (slots[idx].kind === 'empty') slots[idx] = { kind: 'random', slotIndex: idx, randomType: rs.random_type ?? null };
    }
    return slots;
  }, [snapshotMembers, snapshotRandomSlots]);

  // ── S16/S17/S18：本地图鉴/克制表加载 + 快照反查索引（进入页面构建一次；缺失则相关板块跳过） ──
  const [families, setFamilies] = useState<PetFamily[]>([]);
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [chart, setChart] = useState<TypeChart>({});
  const [revIdx, setRevIdx] = useState<SnapshotReverseIndex | null>(null);
  // 共鸣魔法展示名 → item_id（6.4 完整阵容码携带魔法，对齐 Flutter exportLineupCodeFromSharedLineup）
  const [magicIdMap, setMagicIdMap] = useState<Map<string, number>>(new Map());
  // 图鉴/技能目录加载已结算（成功或失败都算结算）：剧本卡只读视图等它再渲染，避免瞬态误标未识别。
  const [catalogSettled, setCatalogSettled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [catalog, skillList, typeChart] = await Promise.all([loadPetCatalog(), loadSkillCatalog(), loadTypeChart()]);
        const formByUid = new Map<string, { family: PetFamily; form: PetFormEntry }>();
        const formsByPetName = new Map<string, Array<{ family: PetFamily; form: PetFormEntry }>>();
        for (const family of catalog) {
          for (const form of family.forms) {
            const entry = { family, form };
            formByUid.set(
              await computeWebFormUid({
                petName: form.petName,
                formName: form.formName,
                primaryType: form.primaryType,
                secondaryType: form.secondaryType ?? null,
                baseStats: form.baseStats,
              }),
              entry,
            );
            const list = formsByPetName.get(form.petName) ?? [];
            list.push(entry);
            formsByPetName.set(form.petName, list);
          }
        }
        if (cancelled) return;
        setFamilies(catalog);
        setSkills(skillList);
        setChart(typeChart);
        setRevIdx({ formByUid, formsByPetName, skillByName: new Map(skillList.map((s) => [s.name, s])) });
      } catch {
        // 本地图鉴/克制表缺失：分析/分享/编辑重建整板跳过（对齐 Flutter members.isEmpty 语义），不阻塞详情
      }
      if (!cancelled) setCatalogSettled(true);
      // 共鸣魔法名 → item_id（独立兜底加载，失败不影响图鉴反查）
      try {
        const magics = await seedDataSource.loadResonanceMagics();
        if (!cancelled) setMagicIdMap(new Map(magics.resonance_magics.map((m) => [m.name, m.item_id])));
      } catch {
        // 缺失 → magicId 恒 null，导出阵容码不带魔法（与旧降级一致）
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** 快照成员反查结果（S16 分析 / S17 分享 / S18 编辑共用） */
  const resolvedMembers = useMemo(
    () => (revIdx ? resolveSnapshotMembers(snapshotMembers, revIdx) : []),
    [snapshotMembers, revIdx],
  );

  /** 剧本卡只读展示的成员表：身份引用（family_id/form_id）→ 队内显示名 + 形态级头像（CORR-LINEUP-029）。 */
  const gamescriptMembers = useMemo<GamescriptViewMember[]>(
    () =>
      resolvedMembers.map((r) => ({
        member: { family_id: r.family.id, ...(r.form.formId != null ? { form_id: r.form.formId } : {}) },
        name: r.form.petName,
        avatarUrl: petAvatarUrl(r.family.name, r.form),
      })),
    [resolvedMembers],
  );

  /**
   * 成员 → 反查结果映射（按下标对齐会错位：resolveSnapshotMembers 会跳过反查失败的成员，
   * 导致 resolvedMembers 与 snapshotMembers 下标不一一对应；按 member 引用配对才可靠）。
   */

  // 响应式档位（ADR-077 断点 600/840/1280）：compact 保留点击展开交互（对齐 Android/小屏），
  // medium/expanded 完整展开全部成员配置面板（2026-10-27 用户口径：Web/Windows 大屏不折叠）。
  // 2026-10-28：纯随机队（无成员只有随机槽）也走 wide 槽位渲染，不再落进「无成员」chips 兜底。
  const windowClass = useWindowClass();
  const hasSnapshotSlots = snapshotMembers.length > 0 || snapshotRandomSlots.length > 0;
  const wideBuildMode = windowClass !== 'compact' && hasSnapshotSlots;

  /**
   * 快照重建本地队伍（对齐 Flutter buildTeamFromSharedLineup；无可反查成员且无随机槽 → null）。
   * 2026-10-28：成员按 slot_index 落位（旧快照缺省 → 数组顺序，冲突先到先得）+ 随机槽还原
   * （slotType='random'，只落空槽）——对齐 Android PlazaLineupDetailViewModel.prepareEdit；
   * 此前按数组顺序直落 0..N，随机槽穿插时成员会整体前移占错槽。
   */
  const rebuiltTeam = useMemo<Team | null>(() => {
    if (!lineup || (resolvedMembers.length === 0 && snapshotRandomSlots.length === 0)) return null;
    const slots: TeamSlot[] = Array.from({ length: 6 }, (_, i) => ({ slotId: `plaza_${lineup.id}_${i}`, pet: null }));
    resolvedMembers.slice(0, 6).forEach((r, seq) => {
      const idx = Math.min(5, Math.max(0, r.member.slot_index ?? seq));
      if (slots[idx].pet) return;
      const pet: TeamSlotPet = {
        familyId: r.family.id,
        name: r.form.petName,
        iconUrl: petAvatarUrl(r.family.name, r.form),
        formId: r.form.formId,
        nature: natureFromSnapshot(r.member.nature_name),
        ivs: ivsFromSnapshot(r.member.iv_boosted_stats),
        bloodline: bloodlineFromSnapshot(r.member),
        ballType: normalizeBallTypeKey(r.member.ball_type),
        skills: r.skills.map((s) => s.id),
      };
      slots[idx] = { slotId: slots[idx].slotId, pet, slotType: 'normal', randomType: null };
    });
    for (const rs of snapshotRandomSlots) {
      const idx = Math.min(5, Math.max(0, rs.slot_index));
      if (!slots[idx].pet && slots[idx].slotType !== 'random') {
        slots[idx] = { slotId: slots[idx].slotId, pet: null, slotType: 'random', randomType: rs.random_type ?? null };
      }
    }
    return {
      id: `plaza_${lineup.id}`,
      name: lineup.title,
      slots,
      // 共鸣魔法（快照展示名反查 item_id；未命中 → null，编码侧兜底不编码）
      magicId: lineup.resonance_magic_name ? (magicIdMap.get(lineup.resonance_magic_name) ?? null) : null,
      tags: lineup.tags ?? [],
      description: lineup.description ?? '',
      isShared: true,
      sharedLineupId: lineup.id,
      updatedAt: Date.now(),
    };
  }, [lineup, resolvedMembers, snapshotRandomSlots, magicIdMap]);

  // ── S16：阵容分析输入（对齐 TeamEditPage analysisMembers / positionInputs 构造口径） ──
  const analysisMembers = useMemo<AnalysisMember[]>(
    () =>
      resolvedMembers.map((r) => ({
        name: r.form.petName,
        types:
          r.member.types && r.member.types.length > 0
            ? r.member.types
            : [r.form.primaryType, r.form.secondaryType].filter((x): x is string => Boolean(x)),
        skillCategories: r.skills.map((s) => s.category),
        skillTypes: r.skills.map((s) => s.type),
      })),
    [resolvedMembers],
  );

  const positionInputs = useMemo<PositionPetInput[]>(
    () =>
      resolvedMembers.map((r) => {
        const bloodline = bloodlineFromSnapshot(r.member);
        return {
          petName: r.family.name,
          baseStats: r.form.baseStats,
          types: [r.form.primaryType, r.form.secondaryType].filter((x): x is string => Boolean(x)),
          skills: r.skills,
          traitName: r.form.trait?.name ?? null,
          traitDescription: r.form.trait?.description ?? null,
          // 容器特性（契约的形状 / 稀兽花宝）按实际配置推导标签（对齐 TeamEditPage / Android PositionAnalysisInput）
          isEffectContainer: r.form.trait?.isEffectContainer ?? false,
          traitEffects: r.form.trait?.effects ?? [],
          bloodlineType: bloodline?.startsWith('type:') ? bloodline.slice(5) : null,
          // 球名走 i18n 解析（核心层不硬编码中文球名），与 nrc 原文标签在核心层归一比较
          ballLabel: r.member.ball_type ? ballLabelOf(t, r.member.ball_type) : null,
        };
      }),
    [resolvedMembers, t],
  );

  // 每槽定位（TeamSlotCardView 定位标签用；与 teamPositionSummary 同输入口径）
  const slotPositionsBySeq = useMemo<Array<ReturnType<typeof analyzePetPosition> | null>>(
    () =>
      positionInputs.map((input) =>
        input && chart ? analyzePetPosition(input, chart, positionInputs, PET_POPULATION_STATS) : null,
      ),
    [positionInputs, chart],
  );

  /** 快照成员 seq → 槽位下标（与 plazaDetailSlots 的 memberIndex 同口径） */
  const seqToSlotIndex = useMemo(() => {
    const map = new Map<number, number>();
    snapshotMembers.forEach((m, seq) => {
      map.set(seq, Math.min(5, Math.max(0, m.slot_index ?? seq)));
    });
    return map;
  }, [snapshotMembers]);

  /** 槽位 → TeamSlotViewData（只读槽卡数据；解析失败的成员落空槽占位） */
  const slotViewByIndex = useMemo(() => {
    const map = new Map<number, TeamSlotViewData>();
    resolvedMembers.forEach((r, seq) => {
      const idx = seqToSlotIndex.get(seq);
      if (idx == null || map.has(idx)) return;
      const pos = slotPositionsBySeq[seq] ?? null;
      // 定位标签在这里一次性 i18n 解析（卡只读、不挂 tooltip；对齐编辑页 PositionTags 的展示口径）
      const tags: string[] = [];
      for (const p of pos?.topPositions ?? []) tags.push(t(POSITION_LABEL_KEY[p] ?? p));
      if (pos?.teamRole) tags.push(t(ROLE_LABEL_KEY[pos.teamRole] ?? pos.teamRole));
      if (pos?.hasMarkClear) tags.push(t(MARK_CLEAR_LABEL_KEY));
      for (const ext of pos?.extensions ?? []) tags.push(t(EXT_LABEL_KEY[ext] ?? ext));
      const types =
        r.member.types && r.member.types.length > 0
          ? r.member.types
          : [r.form.primaryType, r.form.secondaryType].filter((x): x is string => Boolean(x));
      map.set(idx, {
        kind: 'pet',
        name: r.form.petName,
        artUrl: petAvatarUrl(r.family.name, r.form),
        types,
        // 血脉口径（CORR-LINEUP-032）：首领 → null（首领图标）；系别血脉 → 该系；**快照未带血脉** →
        // 按首个系别兜底（与编辑页 team.bloodline 缺省口径一致），不再落成 null 冒充首领。
        bloodlineType: r.member.bloodline_type === 'leader' ? null : (r.member.bloodline_element ?? types[0] ?? null),
        skills: (r.member.skill_names ?? []).map((nm, i) => ({
          name: nm ?? '',
          cost: r.skills[i]?.costBase ?? null,
          iconUrl: nm ? skillIconUrl(nm) : null,
        })),
        nature: r.member.nature_name ?? null,
        // 快照带的是英文契约键（attack/speed…）→ 必须走展示名单源（iv_stat_* i18n），
        // 否则展开后「个体」那行会原样印出 attack speed（2026-11-24 用户反馈）。
        ivLabels: ivLabelsOf(r.member.iv_boosted_stats, t),
        positionTags: tags,
        tintColor: getTypeColor(types[0] ?? 'normal').color,
      });
    });
    for (const rs of snapshotRandomSlots) {
      const idx = Math.min(5, Math.max(0, rs.slot_index));
      if (map.has(idx)) continue;
      map.set(idx, {
        kind: 'random',
        name: t('showdown_random_pet'),
        types: rs.random_type ? [rs.random_type] : [],
        skills: [null, null, null, null],
        randomLabel: rs.random_type ? getTypeName(t, rs.random_type) : null,
        tintColor: getTypeColor(rs.random_type ?? 'normal').color,
      });
    }
    return map;
  }, [resolvedMembers, seqToSlotIndex, slotPositionsBySeq, snapshotRandomSlots, skills, t]);

  /**
   * 整体展开/收起（用户 2026-11-23：单个按钮控制整片卡片）。
   * 2026-11-24 用户复核：只读页默认**展开**——性格 / 个体不该藏起来（「为什么不显示性格个体」）。
   * 2026-11-24 复验补充（本条取代同日上午「收起仍保留技能名/定位」的旧口径）：
   * **收起态不展示技能名称与定位标签**（只留立绘 / 名字 / 属性血脉 / 4 技能图标）；
   * 分享图 `expanded` 跟随本开关。
   * 2026-11-24 追加（账号偏好）：展开态单源 = `useSlotCardsExpanded`
   * （账号级持久化；编辑队伍页同款按钮共用——展开就都展开，收起就都收起）。
   */
  const [slotCardsExpanded, setSlotCardsExpanded] = useSlotCardsExpanded();
  /**
   * 单卡展开覆盖（双击 / 捏合 / 深链 ?pet=N）：值 = 该卡强制展开态；
   * 未覆盖的卡跟随整体开关。整体按钮点击时清空覆盖（回到「全展开/全收起」）。
   */
  const [cardExpandedOverride, setCardExpandedOverride] = useState<Map<number, boolean>>(new Map());
  /** 单卡展开态：有覆盖取覆盖，否则跟随整体。 */
  const isSlotExpanded = (idx: number) => cardExpandedOverride.get(idx) ?? slotCardsExpanded;
  const toggleSlotOverride = (idx: number) =>
    setCardExpandedOverride((prev) => {
      const next = new Map(prev);
      next.set(idx, !(prev.get(idx) ?? slotCardsExpanded));
      return next;
    });

  const teamPositionSummary = useMemo(() => {
    if (positionInputs.length === 0) return undefined;
    return analyzeTeamPositions(positionInputs, chart, PET_POPULATION_STATS);
  }, [positionInputs, chart]);

  // ── 2026-11-23：分析区升级为配队编辑的检查卡（TeamCheckSection，只读） ──
  // 数据源 = 既有 rebuiltTeam（快照重建 Team，含性格/个体/血脉/技能 id）；引擎只读分析。
  const skillsById = useMemo(() => new Map(skills.map((sk) => [sk.id, sk])), [skills]);
  /**
   * ADR-402：发布时预存的分析快照（服务端 `shared_lineup_analysis` → 详情 `analysis_json`）。
   * 命中 ⇒ 直接用，**不再跑本地引擎**（访客视角零计算）；缺失 / 解析失败 ⇒ 回退本地计算。
   */
  const storedPlazaAnalysis = useMemo<LineupAnalysis | null>(() => {
    const raw = lineup?.analysis_json;
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' ? (parsed as LineupAnalysis) : null;
    } catch {
      return null; // 坏数据不炸页面：当作未预存，走本地计算
    }
  }, [lineup?.analysis_json]);
  // 稳定入参：真实队伍非空用 rebuiltTeam（useMemo），否则落到模块级空队常量（不再每次渲染造新对象）
  const analysisTeam = rebuiltTeam ?? PLAZA_EMPTY_TEAM;
  const { analysis: computedPlazaAnalysis, status: computedPlazaStatus } = useTeamLineupAnalysis(
    {
      team: analysisTeam,
      families,
      skillMap: skillsById,
      trainingRef: null,
      threats: PLAZA_EMPTY_THREATS,
      candidates: PLAZA_EMPTY_CANDIDATES,
      resonanceMagicName: lineup?.resonance_magic_name ?? null,
    },
    // 有预存快照 ⇒ 不触发引擎（enabled=false）
    !storedPlazaAnalysis,
  );
  const plazaAnalysis = storedPlazaAnalysis ?? computedPlazaAnalysis;
  const plazaAnalysisStatus = storedPlazaAnalysis ? 'ready' : computedPlazaStatus;
  const plazaCheckCards = useMemo(
    () => buildTeamCheckCards({ analysis: plazaAnalysis, status: plazaAnalysisStatus, team: analysisTeam, skillMap: skillsById }),
    [plazaAnalysis, plazaAnalysisStatus, analysisTeam, skillsById],
  );

  // ── S17：分享图状态（对齐 Flutter _onShareLineup：空成员提示，不弹层） ──
  const [shareOpen, setShareOpen] = useState(false);
  const [shareTeam, setShareTeam] = useState<Team | null>(null);

  // ── S18：作者编辑/取消分享状态 ──
  const [unshareBusy, setUnshareBusy] = useState(false);
  const isLineupOwner = Boolean(account && lineup && account.id === lineup.author_account_id);

  const [tags, setTags] = useState<string[]>([]);
  const [comments, setComments] = useState<LineupCommentNode[]>([]);
  // 评论加载失败态（7.2：不再被 catch 静默吞掉，错误提示 + 重试，对齐 Flutter comment_section 错误形态）
  const [commentError, setCommentError] = useState(false);
  const [interactions, setInteractions] = useState<string[]>([]);
  // 统一确认弹窗请求（ConfirmModal 形态，替代 window.confirm）
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // 详情加载失败（区别于「阵容不存在」404，可重试；对齐广场配置详情页分态）
  const [loadFailed, setLoadFailed] = useState(false);
  // 重试计数（变更触发重新加载）
  const [reloadSeq, setReloadSeq] = useState(0);
  const [commentText, setCommentText] = useState('');
  const [sending, setSending] = useState(false);
  // 回复模式（S19 2026-09-05：对齐 Flutter 回复形态，parent 恒为顶级评论 ID）
  const [replyTarget, setReplyTarget] = useState<{ id: string; author: string } | null>(null);
  const commentInputRef = useRef<HTMLInputElement | null>(null);
  // 评论点赞/点踩请求进行中（防重复点击）
  const [commentBusy, setCommentBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [interactBusy, setInteractBusy] = useState(false);
  /** 选中的成员索引（null = 未选中；点击成员 chip 打开拆分配置详情，对齐 Flutter lineup_extracted_build_detail） */
  const loadSeq = useRef(0);

  /** 评论列表加载（7.2：失败置 commentError 供错误提示+重试，不再静默降级为空列表） */
  const loadComments = async () => {
    if (!lineupId) return;
    try {
      const list = await socialApi.listLineupComments(lineupId);
      setComments(list);
      setCommentError(false);
    } catch {
      setCommentError(true);
    }
  };

  // 加载详情（服务端返回扁平 SharedLineup；评论经 loadComments 单独拉取。2026-08-31 契约对齐）
  useEffect(() => {
    if (!lineupId) return;
    let cancelled = false;
    const seq = ++loadSeq.current;
    setCommentError(false);
    setLoadFailed(false);
    setLoading(true);
    socialApi
      .getLineup(lineupId)
      .then((res) => {
        if (cancelled || seq !== loadSeq.current) return;
        setLineup(res);
        setTags([]); // 服务端详情不返回 tags（2026-08-31 契约对齐）
        // 初始点赞/点踩态种子回填（对齐 plaza_lineup_detail_page.dart 底栏爱心由 lineup.likedByMe/dislikedByMe 驱动；
        // 服务端加法字段 W29 起列表路由回填，详情路由暂未覆盖时按 undefined→false 兜底）
        const seededInteractions: string[] = [];
        if (res.liked_by_me) seededInteractions.push('liked');
        if (res.disliked_by_me) seededInteractions.push('disliked');
        setInteractions(seededInteractions);
        // 4.4 深链：?pet=<下标> 自动选中成员（越界钳制到末位，对齐 Flutter initialPetIndex 边界检查）
        const petRaw = deepParams.current.pet;
        const petIdx = Number(petRaw);
        if (petRaw !== null && Number.isInteger(petIdx) && petIdx >= 0) {
          const maxIdx = parseLineupSnapshot(res.team_snapshot_json ?? null).members.length - 1;
          if (maxIdx >= 0) {
            const targetIdx = Math.min(petIdx, maxIdx);
            // 深链 ?pet=N：强制展开该卡（即使整体处于收起态）
            setCardExpandedOverride((prev) => new Map(prev).set(targetIdx, true));
          }
        }
      })
      .catch((err: unknown) => {
        if (cancelled || seq !== loadSeq.current) return;
        // 404 = 阵容不存在/已删除；其余（网络/服务端异常）= 可重试的加载失败（对齐 plaza_lineup_detail_page.dart 两态分开）
        const status = (err as { response?: { status?: number } } | null)?.response?.status;
        setError(status === 404 ? t('plaza_detail_lineup_not_found') : t('plaza_detail_lineup_load_failed'));
        setLoadFailed(status !== 404);
      })
      .finally(() => {
        if (!cancelled || seq === loadSeq.current) setLoading(false);
      });
    loadComments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineupId, reloadSeq]);

  // 4.4 深链：评论就绪后滚动定位 ?comment=<id>（仅一次；副评论落到其主评论，精确定位由楼中楼页承接）
  useEffect(() => {
    const target = deepParams.current.comment;
    if (!target || comments.length === 0 || deepScrolled.current) return;
    const direct = document.getElementById(`lineup-comment-${target}`);
    if (direct) {
      deepScrolled.current = true;
      direct.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    for (const c of comments) {
      if (findCommentNode(c.replies ?? [], target)) {
        deepScrolled.current = true;
        document.getElementById(`lineup-comment-${c.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
  }, [comments]);

  /** 互动态（对齐服务端 interactions 数组：liked / disliked） */
  const liked = interactions.includes('liked');
  const disliked = interactions.includes('disliked');

  /** 点赞/点踩切换（登录门+ 服务端返回最新计数） */
  const handleToggleInteraction = async (kind: 'like' | 'dislike') => {
    if (!lineup) return;
    if (!requireLogin(kind === 'like' ? t('plaza_detail_like') : t('plaza_detail_dislike'))) return;
    setInteractBusy(true);
    try {
      const res = kind === 'like' ? await socialApi.toggleLineupLike(lineup.id) : await socialApi.toggleLineupDislike(lineup.id);
      setInteractions((prev) => {
        const next = new Set(prev);
        if (kind === 'like') {
          if (res.liked) next.add('liked');
          else next.delete('liked');
          if (res.disliked === false) next.delete('disliked');
        } else {
          if (res.disliked) next.add('disliked');
          else next.delete('disliked');
          if (res.liked === false) next.delete('liked');
        }
        return [...next];
      });
      setLineup((l) => (l ? { ...l, like_count: res.like_count, dislike_count: res.dislike_count } : l));
    } catch {
      toast(t('plaza_detail_operation_failed'), 'error');
    } finally {
      setInteractBusy(false);
    }
  };

  /** 删除评论（登录门+ 作者校验；服务端校验归属；ConfirmModal 二次确认） */
  const handleDeleteComment = (commentId: string) => {
    if (!requireLogin(t('plaza_detail_delete'))) return;
    setConfirmReq({
      title: t('common_delete'),
      message: t('plaza_detail_confirm_delete_comment'),
      confirmText: t('common_delete'),
      onConfirm: () => {
        void (async () => {
          try {
            await socialApi.deleteLineupComment(commentId);
            await loadComments();
          } catch {
            toast(t('plaza_detail_delete_failed'), 'error');
          }
        })();
      },
    });
  };

  /** 举报评论（会话W 2026-09-08：POST /comments/report 已可用，prompt 收理由，取消=放弃） */
  const handleReportComment = async (comment: LineupCommentNode) => {
    if (!requireLogin(t('plaza_detail_report'))) return;
    const reason = window.prompt(t('comment_report_reason_prompt'));
    if (!reason) return;
    try {
      await reportComment({ commentId: comment.id, reason });
      toast(t('comment_report_success'), 'success');
    } catch {
      toast(t('comment_report_failed'), 'error');
    }
  };

  /** 拉黑评论作者（W-M0-1，2026-09-01；对齐 Flutter _onBlockCommentAuthor 二次确认，ConfirmModal 形态） */
  const handleBlockComment = (comment: LineupCommentNode) => {
    if (!requireLogin(t('plaza_detail_block'))) return;
    setConfirmReq({
      title: t('plaza_detail_block'),
      message: t('plaza_detail_block_confirm', { name: comment.author_name }),
      confirmText: t('plaza_detail_block'),
      onConfirm: () => {
        void (async () => {
          try {
            await socialApi.blockUser(comment.author_account_id);
            // 本地同步黑名单（防骚扰页立即可见 + 未登录私信链路拦截）。
            addBlacklistLocal(comment.author_account_id);
            toast(t('plaza_detail_block_ok'), 'success');
          } catch {
            toast(t('plaza_detail_operation_failed'), 'error');
          }
        })();
      },
    });
  };

  /** 从队伍快照提取精灵名（服务端返回 team_snapshot_json 字符串，优先解析；旧结构兜底） */
  const petNames = useMemo(() => {
    const fromJson = petNamesFromSnapshot(lineup?.team_snapshot_json ?? null);
    if (fromJson.length > 0) return fromJson;
    const members = lineup?.team_snapshot?.members;
    if (!Array.isArray(members)) return lineup?.pet_names ?? [];
    const names: string[] = [];
    for (const m of members) {
      const name = (m as Record<string, unknown>)['pet_name'];
      if (typeof name === 'string' && name !== '') names.push(name);
    }
    return names.length > 0 ? names : lineup?.pet_names ?? [];
  }, [lineup]);

  /** 打击面覆盖（服务端 coverage_json；缺失/坏数据 → null 整板跳过） */
  const coverage = useMemo(() => parseLineupCoverage(lineup?.coverage_json), [lineup]);
  /** 分享计数（详情响应字段，列表类型未声明；本地扩展收窄；求值先于 loading 早返回，lineup 首帧为 null 须 ?. 兜底） */
  const shareCount = (lineup as PlazaLineupDetail | null)?.share_count ?? 0;

  /** 登录门禁（对齐 Flutter _requireLogin_card；ConfirmModal 形态 + 文案迁 i18n） */
  const requireLogin = (action: string): boolean => {
    if (account) return true;
    setConfirmReq({
      title: action,
      message: t('interaction_login_confirm', { action, target: t('interaction_target_lineup') }),
      confirmText: t('common_go_login'),
      onConfirm: () => navigate('/login'),
    });
    return false;
  };

  /** 复制阵容码（6.4 完整阵容码导出：快照重建 Team → 会话 K 编解码器 exportLineupCode，
   *  生成可游戏内导入的完整阵容码（含队伍名/魔法/配置备注）；导出警告不阻塞复制，toast 降级提示；
   *  本地图鉴缺失无法重建时降级旧简化码并明示（Flutter 同场景报错，Web 保留可用性，偏差已记录）。
   *  已登录记录服务端 copy_count，匿名静默 */
  const handleCopy = async () => {
    if (!lineup) return;
    let text: string | null = null;
    let warning: string | null = null;
    let missingNames: string[] = [];
    if (rebuiltTeam && rebuiltTeam.slots.some((s) => s.pet || s.slotType === 'random')) {
      try {
        const result = await exportLineupCode(rebuiltTeam, families, skills);
        text = result.formattedCode;
        warning = result.warnings[0] ?? null;
        missingNames = result.missingNames;
      } catch {
        text = null;
      }
    }
    if (text === null) {
      const members = petNames.join('、');
      text = `${lineup.title}｜${members}｜${lineup.resonance_magic_name ? ` · ${lineup.resonance_magic_name}` : ''}`;
      warning = t('plaza_detail_copy_degraded');
    }
    // 三层降级复制（clipboard API → execCommand → 手动复制对话框），失败不再死胡同
    const ok = await copyToClipboard(text);
    // 缺槽明示优先于一般警告（缺 game_base_conf_id 的槽位未编入码，游戏导入会缺这些槽位）
    if (missingNames.length > 0) {
      toast(t('lineup_code_export_missing_slots', { count: missingNames.length, names: missingNames.join('、') }), 'warning');
    } else if (warning) {
      // 导出警告/降级明示（对齐 Flutter SnackBar 降级提示）
      toast(warning, 'warning');
    }
    if (!ok) return; // 手动复制对话框已弹出，跳过复制计数上报
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    // 已登录：上报复制（服务端幂等：同用户同阵容只计一次；成功后回读真实计数防本地恒 +1 漂移，
    // 对齐 Flutter recordCopy 成功后 invalidate 详情语义；失败静默不影响复制阵容）
    if (account) {
      socialApi.recordLineupCopy(lineup.id)
        .then(() => socialApi.getLineup(lineup.id))
        .then((fresh) => setLineup((l) => (l ? { ...l, copy_count: fresh.copy_count } : l)))
        .catch(() => {});
    }
  };

  /** 发评论（回复模式下 parent_id = 顶级评论 ID，服务端二级回复限制） */
  const handleSendComment = async () => {
    const text = commentText.trim();
    if (!text) return;
    if (!requireLogin(t('plaza_detail_comment_send'))) return;
    setSending(true);
    try {
      await socialApi.postComment(lineupId!, text, replyTarget?.id);
      setCommentText('');
      setReplyTarget(null);
      // 标题行计数即时刷新（对齐 social_provider.addComment 双失效语义：评论列表 + 详情 comment_count）
      setLineup((l) => (l ? { ...l, comment_count: (l.comment_count ?? 0) + 1 } : l));
      await loadComments();
    } catch {
      toast(t('plaza_detail_comment_failed'), 'error');
    } finally {
      setSending(false);
    }
  };

  /** 阵容评论点赞切换（S19 2026-09-05；服务端响应回填该条点赞态） */
  const handleToggleCommentLike = async (c: LineupCommentNode) => {
    if (!requireLogin(t('interaction_action_like'))) return;
    if (commentBusy) return;
    setCommentBusy(true);
    try {
      const res = await socialApi.toggleCommentLike(c.id);
      setComments((prev) => mapCommentTree(prev, c.id, (n) => ({ ...n, liked_by_me: !!res.liked, like_count: res.like_count ?? n.like_count })));
    } catch {
      toast(t('plaza_detail_operation_failed'), 'error');
    } finally {
      setCommentBusy(false);
    }
  };

  /** 阵容评论点踩切换（S19 2026-09-05） */
  const handleToggleCommentDislike = async (c: LineupCommentNode) => {
    if (!requireLogin(t('interaction_action_dislike'))) return;
    if (commentBusy) return;
    setCommentBusy(true);
    try {
      const res = await socialApi.toggleCommentDislike(c.id);
      setComments((prev) => mapCommentTree(prev, c.id, (n) => ({ ...n, disliked_by_me: !!res.disliked, dislike_count: res.dislike_count ?? n.dislike_count })));
    } catch {
      toast(t('plaza_detail_operation_failed'), 'error');
    } finally {
      setCommentBusy(false);
    }
  };

  /** 进入回复模式（回复二级回复时 parent 取顶级评论 ID，对齐 Flutter _onReplyToComment） */
  const handleCommentReply = (c: LineupCommentNode, rootId: string) => {
    if (!requireLogin(t('interaction_action_reply'))) return;
    setReplyTarget({ id: rootId, author: c.author_name });
    commentInputRef.current?.focus();
  };

  /** 打开分享图弹层（S17，对齐 Flutter _onShareLineup：本地缺精灵数据提示，不弹层） */
  const handleShare = () => {
    if (!rebuiltTeam || !rebuiltTeam.slots.some((s) => s.pet || s.slotType === 'random')) {
      toast(t('plaza_detail_share_no_data'), 'warning');
      return;
    }
    setShareTeam(rebuiltTeam);
    setShareOpen(true);
  };

  /** 编辑（S18，对齐 Flutter _onEditLineup）：本地 sharedLineupId 命中直跳编辑页；
   *  缺失则快照重建落库（保留共享关联，保存走更新链路而非新建分享） */
  const handleEditLineup = () => {
    if (!lineup) return;
    const teams = loadTeams();
    const local = teams.find((tm) => tm.sharedLineupId === lineup.id);
    if (local) {
      navigate(`/teams/${local.id}`);
      return;
    }
    if (!rebuiltTeam || !rebuiltTeam.slots.some((s) => s.pet || s.slotType === 'random')) {
      toast(t('plaza_detail_edit_no_data'), 'warning');
      return;
    }
    const next = getTeam(teams, rebuiltTeam.id) ?? rebuiltTeam;
    persistTeams(saveTeam(teams, next));
    navigate(`/teams/${next.id}`);
  };

  /** 取消分享（S18，对齐 Flutter _onDeleteLineup 二次确认，ConfirmModal 形态）：软删广场记录；
   *  本地关联队伍切回私有（保留 sharedLineupId 可重新发布，对齐 TeamListPage.unshareLocally） */
  const handleUnshareLineup = () => {
    if (!lineup || unshareBusy) return;
    const target = lineup;
    setConfirmReq({
      title: t('plaza_detail_unshare'),
      message: t('plaza_detail_unshare_confirm'),
      confirmText: t('plaza_detail_unshare'),
      onConfirm: () => {
        void (async () => {
          setUnshareBusy(true);
          try {
            await deleteSharedLineup(target.id);
            const teams = loadTeams();
            const local = teams.find((tm) => tm.sharedLineupId === target.id);
            if (local) {
              persistTeams(teams.map((tm) => (tm.id === local.id ? { ...tm, isShared: false, updatedAt: Date.now() } : tm)));
            }
            toast(t('plaza_detail_unshare_done'), 'success');
            navigate('/party');
          } catch {
            toast(t('plaza_detail_unshare_failed'), 'error');
          } finally {
            setUnshareBusy(false);
          }
        })();
      },
    });
  };

  if (loading) {
    return <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('plaza_lineup_loading')}</div>;
  }
  if (error || !lineup) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
        <div style={{ fontSize: 38, marginBottom: spacing.md }}>🃏</div>
        <div>{error ?? t('plaza_detail_lineup_not_found')}</div>
        {loadFailed && (
          <button
            data-testid="lineup_retry"
            onClick={() => setReloadSeq((n) => n + 1)}
            style={{ marginTop: spacing.md, padding: '6px 18px', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.text, fontSize: 12, cursor: 'pointer' }}
          >
            {t('plaza_detail_retry')}
          </button>
        )}
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.xl }}>
      {/* 返回按钮（对齐 Flutter _buildBackButton） */}
      <Link to="/party" data-testid="lineup_back" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
        {t('plaza_detail_back')}
      </Link>

      {/* 作者信息行（点击跳作者主页，对齐 Flutter 点击作者） */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => navigate(`/u/${lineup.author_account_id}`)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            navigate(`/u/${lineup.author_account_id}`);
          }
        }}
        style={{ display: 'flex', alignItems: 'center', gap: spacing.md, marginTop: spacing.md, marginBottom: spacing.lg, cursor: 'pointer' }}
      >
        {/* 作者头像（ADR-049 AD-4：author_avatar_url 随详情恒回；可空 → 首字符占位，禁止伪造） */}
        <UserAvatar
          name={lineup.author_name ?? t('msg_default_peer_nickname')}
          url={lineup.author_avatar_url}
          size={40}
          fontSize={16}
        />
        <div style={{ flex: 1 }}>
          <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{lineup.author_name ?? t('msg_default_peer_nickname')}</div>
          <div style={{ ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>{formatDateTime(lineup.created_at)}</div>
        </div>
        {isLineupOwner ? (
          // 作者本人操作入口（S18，对齐 Flutter AppBar 编辑/取消分享 actions）
          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            <button
              data-testid="lineup_edit"
              onClick={(e) => {
                e.stopPropagation();
                handleEditLineup();
              }}
              style={{
                padding: '6px 14px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.text,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('plaza_detail_edit')}
            </button>
            <button
              data-testid="lineup_unshare"
              onClick={(e) => {
                e.stopPropagation();
                handleUnshareLineup();
              }}
              disabled={unshareBusy}
              style={{
                padding: '6px 14px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.error,
                fontSize: 12,
                fontWeight: 600,
                cursor: unshareBusy ? 'default' : 'pointer',
                opacity: unshareBusy ? 0.6 : 1,
              }}
            >
              {t('plaza_detail_unshare')}
            </button>
          </div>
        ) : (
          <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('plaza_detail_view_author')}</span>
        )}
      </div>

      {/* 标题 + 共鸣魔法 + 标签 */}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, flexWrap: 'wrap', marginBottom: spacing.sm }}>
        <h1 data-testid="lineup_detail_title" style={{ ...typography.h2, color: colors.text, lineHeight: 1.4 }}>
          {lineup.title}
        </h1>
        {lineup.resonance_magic_name && (
          <span style={{ fontSize: 11, color: colors.primary, background: colors.primarySoft, borderRadius: borderRadius.round, padding: '2px 8px' }}>
            {lineup.resonance_magic_name}
          </span>
        )}
        {tags.map((tag) => (
          <span key={tag} style={{ fontSize: 11, color: colors.primary, background: colors.primarySoft, borderRadius: borderRadius.round, padding: '2px 8px' }}>
            {tag}
          </span>
        ))}
      </div>

      {/* 描述（可空；Delta JSON → 富文本渲染，否则纯文本，对齐 Flutter ArticleContentRender） */}
      {lineup.description && <RichDescription text={lineup.description} navigate={navigate} />}

      {/* 打法步骤（ADR-464 S2 / ADR-482 S3 广场只读渲染）：无剧本/结构非法 = 不渲染；
          goal 复用标签 chip 令牌族；成员头像形态级；降级标记显式展示（L1-019）。 */}
      {snapshot.game_script != null && (
        <GamescriptView
          raw={snapshot.game_script}
          members={gamescriptMembers}
          skills={skills}
          skillsReady={catalogSettled}
          t={t}
        />
      )}

      {/* 精灵成员：compact（小屏，对齐 Android）= chips 点击展开单个配置面板；
          medium/expanded（Web/Windows 大屏）= 全成员配置面板默认完整展开（2026-10-27 用户口径：
          大屏完整呈现性格/个体/血脉/技能，不折叠隐藏），chips 行省去（信息与面板重复）。
          两档均依赖快照数据；无快照（旧数据）时统一退回 chips 形态。 */}
      <HarmonyCard style={{ padding: spacing.lg }}>
        <SectionTitle title={t('plaza_detail_team_members')} />
        {wideBuildMode ? (
          <div data-testid="lineup_member_builds" style={{ marginTop: spacing.sm }}>
            {/* 2026-11-23 用户口径：整片展开/收起按钮（无单卡按钮/抓手；捏合可单卡翻转） */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: spacing.sm }}>
              <MembersToggleButton
                expanded={slotCardsExpanded}
                onToggle={() => {
                  setSlotCardsExpanded(!slotCardsExpanded);
                  setCardExpandedOverride(new Map());
                }}
              />
            </div>
            <div
              data-testid="lineup_member_builds_grid"
              style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: spacing.sm, alignItems: 'stretch' }}
              onPointerDown={(e) => {
                // 捏合（Android 壳）：双指距离比 >1.18 翻转单卡（touch-action 由卡内 pan-y 保证）
                if (e.pointerType === 'mouse') return;
                const target = (e.target as HTMLElement).closest('[data-slot-index]');
                if (!target) return;
                const idx = Number(target.getAttribute('data-slot-index'));
                if (Number.isNaN(idx)) return;
                target.addEventListener('pointermove', function onMove() {
                  target.removeEventListener('pointermove', onMove);
                  setCardExpandedOverride((prev) => new Map(prev).set(idx, true));
                }, { once: true });
              }}
            >
              {plazaDetailSlots.map((slot) => {
                const view = slot.kind === 'member'
                  ? slotViewByIndex.get(slot.memberIndex) ?? null
                  : slot.kind === 'random'
                    ? slotViewByIndex.get(slot.slotIndex) ?? null
                    : null;
                const key = slot.kind === 'member' ? `member_${slot.memberIndex}` : `${slot.kind}_${slot.slotIndex}`;
                const idx = slot.kind === 'random' ? slot.slotIndex : slot.kind === 'member' ? slot.memberIndex : slot.slotIndex;
                if (!view) {
                  // 空槽虚线占位（随机槽也有 view；到这里 = 真空槽）
                  return (
                    <div
                      key={`empty_${slot.slotIndex}`}
                      data-slot-index={slot.slotIndex}
                      style={{
                        minHeight: 160,
                        borderRadius: borderRadius.lg,
                        border: `1px dashed ${colors.border}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        ...typography.caption,
                        color: colors.textTertiary,
                      }}
                    >
                      {t('plaza_detail_slot_empty')}
                    </div>
                  );
                }
                const expanded = isSlotExpanded(idx);
                return (
                  <div
                    key={key}
                    data-slot-index={idx}
                    onDoubleClick={() => toggleSlotOverride(idx)}
                    style={{ minHeight: 0 }}
                  >
                    <TeamSlotCardView data={view} expanded={expanded} compact={!wideBuildMode} />
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <>
            {/* 窄屏同样挂整体展开/收起（三端体验一致；此前仅宽屏有，窄屏无处收起/展开） */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: spacing.sm }}>
              <MembersToggleButton
                expanded={slotCardsExpanded}
                onToggle={() => {
                  setSlotCardsExpanded(!slotCardsExpanded);
                  setCardExpandedOverride(new Map());
                }}
              />
            </div>
            <div
              data-testid="lineup_pets"
              style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: spacing.sm, alignItems: 'stretch', marginTop: spacing.sm }}
            >
            {plazaDetailSlots.map((slot) => {
              const view = slot.kind === 'member'
                ? slotViewByIndex.get(slot.memberIndex) ?? null
                : slot.kind === 'random'
                  ? slotViewByIndex.get(slot.slotIndex) ?? null
                  : null;
              const idx = slot.kind === 'random' ? slot.slotIndex : slot.kind === 'member' ? slot.memberIndex : slot.slotIndex;
              const key = slot.kind === 'member' ? `n_member_${slot.memberIndex}` : `${slot.kind}_${slot.slotIndex}`;
              if (!view) {
                return (
                  <div
                    key={`n_empty_${slot.slotIndex}`}
                    style={{
                      minHeight: 140,
                      borderRadius: borderRadius.lg,
                      border: `1px dashed ${colors.border}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      ...typography.caption,
                      color: colors.textTertiary,
                    }}
                  >
                    {t('plaza_detail_slot_empty')}
                  </div>
                );
              }
              const expanded = isSlotExpanded(idx);
              return (
                <div key={key} data-slot-index={idx} onDoubleClick={() => toggleSlotOverride(idx)} style={{ minHeight: 0 }}>
                  <TeamSlotCardView data={view} expanded={expanded} compact />
                </div>
              );
            })}
          </div>
          </>
        )}
      </HarmonyCard>

      {/* 阵容分析区（S16→2026-11-23 升级为检查卡；缺图鉴/反查全失败时整板跳过，
          不阻塞其余展示；纯随机队无分析输入，不渲染空分析板） */}
      {rebuiltTeam && analysisMembers.length > 0 && (
        <div data-testid="lineup_analysis" style={{ marginTop: spacing.lg }}>
          <SectionTitle title={t('plaza_detail_analysis_title')} />
          {/* ADR-402 / L1-019：预存快照必须显式告知「不是实时重算」——引擎或数据升级后
              这条阵容的分析不会自动跟着变（口径与「数值来自 Rust 引擎」并列，不隐藏来源）。 */}
          {storedPlazaAnalysis && (
            <div
              data-testid="lineup_analysis_snapshot_note"
              style={{ marginTop: 2, fontSize: typography.captionSecondary.fontSize, color: colors.textTertiary }}
            >
              {t('plaza_detail_analysis_snapshot_note')}
            </div>
          )}
          {/* 2026-11-23 用户口径：复用配队编辑的检查卡形态（ADR-380）；只读——
              跳槽回调置空（广场无编辑语义），报告弹窗入口置空（P6 报告仅编辑页，见
              「说已复用前先核对组件版本」教训：此前引的是旧 TeamAnalysisCard） */}
          <TeamCheckSection
            cards={plazaCheckCards}
            analysis={plazaAnalysis}
            status={plazaAnalysisStatus}
            errorText={storedPlazaAnalysis?.degraded ? storedPlazaAnalysis.basis || null : undefined}
            team={rebuiltTeam}
            skillMap={skillsById}
            members={analysisMembers}
            positions={teamPositionSummary}
            chart={chart}
            onOpenAnalysis={() => {}}
            onJumpToSlot={() => {}}
          />
        </div>
      )}

      {/* 打击面覆盖（服务端 coverage_json 四组网格；对齐 Flutter _buildCoverageSection：
          已覆盖/未覆盖恒展示，优势/劣势对抗仅非空展示；缺失整板跳过） */}
      {coverage && (
        <div data-testid="lineup_coverage" style={{ marginTop: spacing.lg }}>
          <HarmonyCard style={{ padding: spacing.lg }}>
            <SectionTitle title={t('plaza_detail_coverage_title')} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
              <CoverageGrid title={t('plaza_detail_coverage_covered')} titleColor={colors.text} typeNames={coverage.covered_types ?? []} />
              <CoverageGrid title={t('plaza_detail_coverage_uncovered')} titleColor={colors.textTertiary} typeNames={coverage.uncovered_types ?? []} dimmed />
              {(coverage.advantage_matchups?.length ?? 0) > 0 && (
                <CoverageGrid title={t('plaza_detail_coverage_advantage')} titleColor={colors.success} typeNames={coverage.advantage_matchups ?? []} />
              )}
              {(coverage.disadvantage_matchups?.length ?? 0) > 0 && (
                <CoverageGrid title={t('plaza_detail_coverage_disadvantage')} titleColor={colors.warning} typeNames={coverage.disadvantage_matchups ?? []} />
              )}
            </div>
          </HarmonyCard>
        </div>
      )}

      {/* 评论（标题行含计数，对齐 Flutter CommentSectionWidget；输入栏移入底部固定栏） */}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <SectionTitle title={t('plaza_detail_comment_section')} />
        <span style={{ fontSize: 13, color: colors.textTertiary }}>{lineup.comment_count}</span>
      </div>

      {/* 评论加载失败（7.2：错误提示 + 重试，不再静默吞掉） */}
      {commentError ? (
        <div data-testid="comments_error" style={{ padding: spacing.lg, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          <div style={{ marginBottom: spacing.sm }}>{t('plaza_detail_comment_load_failed')}</div>
          <button
            data-testid="comments_retry"
            onClick={() => {
              setCommentError(false);
              loadComments();
            }}
            style={{
              padding: '6px 18px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: colors.onPrimary,
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t('plaza_lineup_retry')}
          </button>
        </div>
      ) : comments.length === 0 ? (
        <div data-testid="comments_empty" style={{ padding: spacing.lg, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          {t('plaza_detail_comments_empty')}
        </div>
      ) : (
        <div data-testid="comments_list">
          {comments.map((c) => (
            <CommentItem
              key={c.id}
              comment={c}
              rootId={c.id}
              lineupId={lineup.id}
              isAuthor={account != null && account.id === c.author_account_id}
              commentBusy={commentBusy}
              onDelete={handleDeleteComment}
              onBlock={handleBlockComment}
              onReport={handleReportComment}
              onToggleLike={handleToggleCommentLike}
              onToggleDislike={handleToggleCommentDislike}
              onReply={handleCommentReply}
            />
          ))}
        </div>
      )}

      {/* 底部固定互动栏（对齐 Flutter _buildBottomBar：评论输入左半 + 点赞/点踩/复制/分享右半，
          sticky 常驻；点踩永不显示数字；分享带 share_count） */}
      <div
        data-testid="lineup_actions"
        /* 2026-11-24 用户口径：回顶球不得压住本底栏 ⇒ 标记为浮球避让锚点
           （BackToTopFab 按 data-floating-anchor 探测上沿，自动抬到底栏之上） */
        data-floating-anchor=""
        style={{
          position: 'sticky',
          bottom: 0,
          zIndex: 30,
          margin: `${spacing.lg}px -${spacing.xl}px -${spacing.xl}px`,
          padding: `${spacing.sm}px ${spacing.xl}px`,
          background: colors.background,
          borderTop: `0.5px solid ${colors.border}`,
        }}
      >
        {/* 回复模式指示条（对齐 Flutter 回复栏形态：正在回复 @作者 + ✕ 取消） */}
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
            data-testid="comment_input"
            ref={commentInputRef}
            type="text"
            placeholder={replyTarget ? t('comment_reply_placeholder', { name: replyTarget.author }) : t('plaza_detail_comment_placeholder')}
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
            data-testid="comment_send"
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
            {sending ? t('plaza_detail_comment_sending') : t('plaza_detail_comment_send')}
          </button>
          {/* 4 个互动按钮（右半等宽均分；固定高度=图标行+数字行恒占位） */}
          <div style={{ display: 'flex', alignItems: 'stretch', flex: 1, maxWidth: 260, flexShrink: 0 }}>
            {/* 点亮色统一品牌色（对齐 plaza_lineup_detail_page.dart interactiveActive=brand） */}
            <IconActionWithCount
              testid="lineup_like"
              icon={<Heart size={17} fill={liked ? colors.primary : 'none'} />}
              count={lineup.like_count ?? 0}
              active={liked}
              activeColor={colors.primary}
              disabled={interactBusy}
              onClick={() => handleToggleInteraction('like')}
            />
            {/* 点踩永远不显示数字（对齐 Flutter count:null） */}
            <IconActionWithCount
              testid="lineup_dislike"
              icon={<ThumbsDown size={17} fill={disliked ? colors.primary : 'none'} />}
              count={null}
              active={disliked}
              activeColor={colors.primary}
              disabled={interactBusy}
              onClick={() => handleToggleInteraction('dislike')}
            />
            <IconActionWithCount
              testid="lineup_copy"
              icon={<CopyIcon size={16} />}
              count={lineup.copy_count ?? 0}
              active={copied}
              activeColor={colors.primary}
              onClick={handleCopy}
            />
            {/* 分享图（S17，对齐 Flutter 底栏分享按钮：快照重建 Team → 分享图弹层；带 share_count） */}
            <IconActionWithCount
              testid="lineup_share"
              icon={<Share2 size={16} />}
              count={shareCount}
              active={false}
              activeColor={colors.primary}
              onClick={handleShare}
            />
          </div>
        </div>
      </div>

      {/* 分享预览弹层（S17：快照重建 Team → Canvas 分享图 + 二维码，复用 TeamEditPage 同款组件） */}
      {shareTeam && (
        <LineupShareModal
          open={shareOpen}
          team={shareTeam}
          families={families}
          skills={skills}
          magicName={lineup.resonance_magic_name ?? null}
          /* 2026-11-24 用户口径：分享图卡片跟随页面详略（此前漏传 ⇒ 切详细/简略分享图不变） */
          expanded={slotCardsExpanded}
          onClose={() => setShareOpen(false)}
        />
      )}

      {/* 统一确认弹窗（登录引导/删除评论/拉黑/取消分享；对齐 confirm_dialog.dart 形态） */}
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
