/**
 * 队伍列表页（对齐 Flutter TeamListPage · 本地存储 + 云同步）
 *
 * - 顶部「搜索栏」：队伍名 + 成员精灵名模糊搜索（含拼音，多词先 AND、全空回退 OR 统一口径）
 * - 顶部「新建队伍」按钮 + 「扫描截图导入」入口（T6）
 * - 队伍卡：名称 + 6 槽位头像预览 + 标签 + 更新时间
 * - 阵容云同步状态栏（A6，登录后显示）：上次同步时间 + 全量上传/增量上传/从云端恢复（恢复需二次确认）+ 登录自动恢复
 * - 删除分流（A8）：未分享 = 确认删除；已分享 = 「取消分享 vs 删除阵容」双选项对话框
 * - 新建队伍草稿恢复（A7）：存在未保存草稿时弹「继续上次的编辑？」对话框
 * - 符合 L1-003（UI 仅渲染，数据来自 teamStore 数据层 + api/teamSync 服务端域）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Cloud, ScanLine, CloudCheck, CloudOff, ClipboardPaste, Copy, MessageCircle, Heart, ChevronRight, Plus, ListChecks } from 'lucide-react';
import { colors, spacing, typography, HarmonyCard, tint, getTypeName, Modal, PetAvatar, RandomPetAvatar, petAvatarRadius, useToast, ResponsiveCardGrid, borderRadius } from '@loyshowdown/shared-ui';
import { petAvatarUrlBySlot, type PetFamily } from '../data/petCatalog';
import { usePetFamilyMap } from '../hooks/usePetFamilyMap';
import {
  loadTeams,
  persistTeams,
  deleteTeam,
  deleteTeams,
  markTeamDirty,
  readLastSyncAt,
  loadTeamDraft,
  clearTeamDraft,
  publishStateOf,
  type Team,
} from '../data/teamStore';
import { filterItemsWithAlias } from '../core/search/searchCore';
import { aliasesForPet, subscribePetAliases } from '../data/petAliasStore';
import { seedDataSource, type ResonanceMagicData } from '../data/seedDataSource';
import ResonanceMagicIcon from '../components/teamEdit/ResonanceMagicIcon';
import { PageFabStack } from '../components/PageFabStack';
import { useAuthStore } from '../stores/authStore';
import { socialApi, type AuthorLineup } from '../api/social';
import { deleteSharedLineup } from '../api/teamSync';
import { autoSyncTeamsAfterLocalChange, syncTeamsNow } from '../service/teamAutoSync';
import {
  hasReconciled,
  markReconciled,
  republishTeam,
  runPublishReconcile,
} from '../service/teamPublishReconcile';
import { formatDateTime } from '../utils/datetime';

/** 角标样式（低饱和底 + 同色文字，对齐 Flutter _SharedBadge/_PublishFailedBadge/_DuplicateFamilyBadge） */
function badgeStyle(color: string): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    fontSize: 10,
    fontWeight: 500,
    padding: '2px 6px',
    borderRadius: borderRadius.r6,
    background: tint(color, 12),
    color,
    flexShrink: 0,
    whiteSpace: 'nowrap',
  };
}

/**
 * 队伍卡卡头尺寸（2026-11-02 用户口径，单位 px）：
 * 标题行 24 + 标题与头像之间的间隙 16 = 右侧动作带 40（= 共鸣魔法高度）。
 * 动作带顶部对齐标题顶部、底部对齐间隙底部，因此魔法比小头像（36）大且不跨入头像行；
 * 改这三个数即改「中间多出来的行」的高度（魔法随之变化）。
 */
const CARD_TITLE_H = 24;
const CARD_HEAD_GAP = 16;
const CARD_ACTION_H = CARD_TITLE_H + CARD_HEAD_GAP;

/** 槽位小头像边长（px）：头像 / 随机位 / 空槽三处必须同尺寸，且下方卡宽算式依赖它 */
const TEAM_AVATAR_SIZE = 36;
/** 头像行内间距（px）：与 `gap: spacing.chip` 一致 */
const TEAM_AVATAR_GAP = spacing.chip;
/** 「删除」文案宽（px，fontSize 12 × 2 字 + 左右 padding 6）；文字宽度无法用令牌表达，随字号常量走 */
const TEAM_DELETE_LABEL_W = 36;

/**
 * 队伍卡最小内容宽（RM-UI-003，px）——低于它网格必须降档，否则卡片内容溢出被 `overflow:hidden` 裁掉。
 *
 * 构成（全部取令牌 / 本文件常量，改任一项自动跟随）：
 * 头像行 226（6×36 + 5×2）+ 左右栏间距 8（spacing.sm）
 * + 右栏动作带 80（删除 36 + 间距 4 + 共鸣魔法 CARD_ACTION_H 40）
 * + HarmonyCard 左右内边距 32（spacing.lg×2）+ standard 卡框 2（1px×2）≈ 348。
 *
 * 传给 `ResponsiveCardGrid` 的 `minCardWidth`：列宽 < 该值即少一列（降档而非缩内容）。
 */
const TEAM_CARD_MIN_WIDTH =
  6 * TEAM_AVATAR_SIZE +
  5 * TEAM_AVATAR_GAP +
  spacing.sm +
  (TEAM_DELETE_LABEL_W + spacing.xs + CARD_ACTION_H) +
  spacing.lg * 2 +
  2;

/** 队伍卡（对齐 Flutter LocalTeamCard：共享/发布失败/重复家族角标 + 已分享互动栏） */
function TeamCard({
  team,
  sharedLineup,
  lineupsLoading,
  magic,
  familyById,
  onEdit,
  onDelete,
  onRetry,
  retrying,
  batchMode,
  selected,
  onToggleSelect,
  onLongPress,
}: {
  team: Team;
  /** 关联的广场分享数据（按 sharedLineupId 关联；null = 未加载/无数据） */
  sharedLineup: AuthorLineup | null;
  /** 我的阵容列表加载中（显示互动栏占位，对齐 Flutter _LocalInteractionBarPlaceholder） */
  lineupsLoading: boolean;
  /** 队伍携带的共鸣魔法（magicId 解析失败时由调用方传 {name:''} 走皇冠兜底；null = 未配置不渲染） */
  magic: { name: string; icon_local_path?: unknown } | null;
  /** familyId → 家族（槽位头像形态级精确解析用；目录未就绪时退回名字级） */
  familyById: Map<number, PetFamily>;
  onEdit: () => void;
  onDelete: () => void;
  /** ADR-234 AD-3：发布失败卡片的「重新发布」（服务端幂等，重发不会造重复记录） */
  onRetry: () => void;
  /** 该卡正在重发（禁用按钮 + 文案切换） */
  retrying: boolean;
  /** 批量管理态：整卡点击 = 勾选/取消，卡内单删按钮让位给复选框 */
  batchMode: boolean;
  /** 批量管理态下本卡是否已选 */
  selected: boolean;
  /** 批量管理态：勾选/取消本卡 */
  onToggleSelect: () => void;
  /** 非批量态长按（~350ms）进入批量管理并预选本卡 */
  onLongPress: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // 重复家族校验（对齐 Flutter Team.isValid：任一成员家族重复即非法）
  const familyIds = team.slots.filter((s) => s.pet).map((s) => s.pet!.familyId);
  const hasDuplicateFamily = new Set(familyIds).size !== familyIds.length;
  const isShared = !!team.isShared;
  // ADR-234 AD-3：发布状态读显式状态（旧数据按 sharedLineupId 推断，零迁移）；
  // 不再用「isShared && !sharedLineupId」直接判失败——那只说明"没有 id"，未必失败过。
  const isPublishFailed = publishStateOf(team) === 'failed';
  // 长按进入批量管理（~350ms；移动超过 8px 或提前抬起取消；触发后抑制随后的 click 导航）。
  // 不用 HTML5 drag / contextmenu：卡片在阵容配置页没有其它长按手势，语义唯一。
  const longPressTimer = useRef<number | null>(null);
  const longPressFired = useRef(false);
  const longPressOrigin = useRef<{ x: number; y: number } | null>(null);
  const cancelLongPress = () => {
    if (longPressTimer.current != null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };
  useEffect(() => cancelLongPress, []);
  return (
    <div
      data-testid="team_card"
      style={{ height: '100%' }}
      onPointerDown={(e) => {
        if (batchMode) return;
        longPressOrigin.current = { x: e.clientX, y: e.clientY };
        longPressFired.current = false;
        cancelLongPress();
        longPressTimer.current = window.setTimeout(() => {
          longPressFired.current = true;
          onLongPress();
        }, 350);
      }}
      onPointerMove={(e) => {
        const origin = longPressOrigin.current;
        if (!origin || longPressTimer.current == null) return;
        if (Math.abs(e.clientX - origin.x) > 8 || Math.abs(e.clientY - origin.y) > 8) cancelLongPress();
      }}
      onPointerUp={cancelLongPress}
      onPointerCancel={cancelLongPress}
      onPointerLeave={cancelLongPress}
    >
      <HarmonyCard
        variant="standard"
        onClick={() => {
          if (batchMode) {
            onToggleSelect();
            return;
          }
          // 长按已进入批量态：这次 click 是长按的尾巴，不得再跳编辑页
          if (longPressFired.current) {
            longPressFired.current = false;
            return;
          }
          onEdit();
        }}
        style={{
          cursor: 'pointer',
          height: '100%',
          // 批量态选中高亮（环状描边，不改卡片自身边框/圆角，避免与 CORR-LINEUP-023 的卡头口径打架）
          boxShadow: selected ? `0 0 0 2px ${colors.primary}` : undefined,
        }}
      >
      {/* 卡片内布局（2026-11-02 用户口径）：左栏 = 标题行（24px）+ 间隙（16px）+ 6 槽头像行（间距 2）；
          右栏 = 一条 40px 高的动作带（删除 + 共鸣魔法）——**顶部对齐标题顶部、底部对齐间隙底部**，
          因此魔法高 = 标题行 + 间隙（24+16=40），比小头像 36 大，且不跨入头像行。
          与 Android `LocalTeamCard` 同形（全端统一）。 */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.sm }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ height: CARD_TITLE_H, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            {/* 共享角标（橙色，对齐 Flutter 仅 isShared 时显示） */}
            {isShared && (
              <span data-testid="shared_badge" style={badgeStyle(colors.warning)}>
                <CloudCheck size={12} />
                {t('team_list_shared_badge')}
              </span>
            )}
            {/* 发布失败角标（红色；共享模式标签保留 + 追加状态标签，用户裁决 2026-07-30）。
                ADR-234 AD-3：悬停显示失败原因与时间；旁边给「重新发布」（服务端幂等）。 */}
            {isPublishFailed && (
              <>
                <span
                  data-testid="publish_failed_badge"
                  title={
                    team.lastPublishError
                      ? t('team_list_publish_failed_hint', { msg: team.lastPublishError })
                      : undefined
                  }
                  style={badgeStyle(colors.error)}
                >
                  <CloudOff size={12} />
                  {t('team_list_publish_failed_badge')}
                </span>
                <span
                  data-testid="publish_retry_btn"
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!retrying) onRetry();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!retrying) onRetry();
                    }
                  }}
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    padding: '2px 6px',
                    borderRadius: borderRadius.r6,
                    border: `1px solid ${colors.border}`,
                    color: retrying ? colors.textTertiary : colors.primary,
                    cursor: retrying ? 'default' : 'pointer',
                    flexShrink: 0,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {retrying ? t('team_list_publish_retrying') : t('team_list_publish_retry')}
                </span>
              </>
            )}
            {/* 重复家族警告（非法阵容提示） */}
            {hasDuplicateFamily && (
              <span data-testid="duplicate_family_badge" style={badgeStyle(colors.error)}>
                {t('team_list_duplicate_family_badge')}
              </span>
            )}
            <span
              style={{
                ...typography.body,
                fontWeight: 600,
                color: colors.text,
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {team.name}
            </span>
          </div>
          {/* 6 槽位头像预览（间距 4→2 收紧）；与标题行之间的间隙 = 动作带高度的一部分。
              兜底口径（RM-UI-003，二选一取「折行」而非「按档缩放头像」）：头像恒 36px 不随档位变，
              卡片窄到一列都放不下时本行折行，绝不把头像挤扁或让内容溢出被裁。
              常规档位下本行单行放得下（最小内容宽已由 TEAM_CARD_MIN_WIDTH 参与分列判定），折行不会触发。 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: TEAM_AVATAR_GAP, marginTop: CARD_HEAD_GAP, flexWrap: 'wrap' }}>
            {team.slots.map((slot) => {
              // 随机精灵位（2026-11-01 收敛）：改用共享小头像 `RandomPetAvatar`
              // （主色淡底圆角方 + 小爪子 + 右上属性图标），替换旧「问号 + 属性文字」色块——
              // 随机位必须与小头像同层级同形（对齐 Android PetAvatarRow 随机分支）。
              if (slot.slotType === 'random') {
                return (
                  <RandomPetAvatar
                    key={slot.slotId}
                    size={TEAM_AVATAR_SIZE}
                    type={slot.randomType}
                    label={slot.randomType ? `${t('showdown_random_pet')}（${getTypeName(t, slot.randomType)}）` : t('showdown_random_pet')}
                  />
                );
              }
              const pet = slot.pet;
              if (!pet) {
                return (
                  <span
                    key={slot.slotId}
                    style={{
                      width: TEAM_AVATAR_SIZE,
                      height: TEAM_AVATAR_SIZE,
                      borderRadius: petAvatarRadius(TEAM_AVATAR_SIZE),
                      border: `1px dashed ${colors.borderStrong}`,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: colors.textTertiary,
                      fontSize: 14,
                    }}
                  >
                    +
                  </span>
                );
              }
              // 小头像（形态级精确解析 2026-09-18 修「头像串形态」P0：槽位携带 familyId + formId，
              // 经家族字典精确取形态头像，杜绝名字级兜底按字典序挑错形态）；
              // 渲染统一收敛到共享 PetAvatar（L2-011：此前本地 img + 首字占位是重复实现，
              // 圆角/兜底底色与首页、阵容广场行分叉）
              return (
                <PetAvatar
                  key={slot.slotId}
                  name={pet.name}
                  size={TEAM_AVATAR_SIZE}
                  src={petAvatarUrlBySlot(familyById, pet) ?? undefined}
                />
              );
            })}
          </div>
        </div>
        {/* 右栏动作带（40px）：删除在左、共鸣魔法在右，整带顶部对齐标题顶部、底部对齐间隙底部。
            批量管理态：删除按钮让位给复选框（同一 40px 带内，卡片宽度零变化），
            单删仍走普通态流程（批量态下整卡点击 = 勾选，不再触发单删）。 */}
        <div style={{ height: CARD_ACTION_H, display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          {batchMode ? (
            <input
              type="checkbox"
              data-testid="team_select_checkbox"
              aria-label={t('team_list_batch_select_one', { name: team.name })}
              checked={selected}
              onChange={onToggleSelect}
              onClick={(e) => e.stopPropagation()}
              style={{ width: 18, height: 18, accentColor: colors.primary, cursor: 'pointer', flexShrink: 0 }}
            />
          ) : (
            <span
              role="button"
              tabIndex={0}
              data-testid="team_delete_btn"
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  onDelete();
                }
              }}
              style={{
                fontSize: 12,
                color: colors.error,
                cursor: 'pointer',
                flexShrink: 0,
                padding: '2px 6px',
                lineHeight: 1.2,
              }}
            >
              {t('team_list_delete')}
            </span>
          )}
          {/* 共鸣魔法图标（高度 = CARD_ACTION_H = 标题行 + 间隙，故比小头像 36 大） */}
          {team.magicId != null && magic && <ResonanceMagicIcon magic={magic} size={CARD_ACTION_H} />}
        </div>
      </div>
          {team.tags.length > 0 && (
            <div style={{ display: 'flex', gap: 4, marginTop: spacing.sm, flexWrap: 'wrap' }}>
              {team.tags.map((tag) => (
                <span key={tag} style={{ fontSize: 11, padding: '2px 8px', borderRadius: borderRadius.round, background: colors.primarySoft, color: colors.primary }}>
                  {tag}
                </span>
              ))}
            </div>
          )}
          {/* 互动栏（仅已成功发布的阵容；发布失败无服务端记录不显示，对齐 Flutter _LocalInteractionBar） */}
          {isShared && team.sharedLineupId && (
            <>
              <div style={{ height: 1, background: colors.border, margin: '10px 0 8px' }} />
              {sharedLineup ? (
                <div
                  data-testid="team_interaction_bar"
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation();
                    navigate(`/lineups/${team.sharedLineupId}`);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      navigate(`/lineups/${team.sharedLineupId}`);
                    }
                  }}
                  style={{ display: 'flex', alignItems: 'center', gap: 16, fontSize: 11, color: colors.textTertiary, cursor: 'pointer' }}
                >
                  {/* 计数为 0 不显示数字（对齐 Flutter；liked_by_me 服务端 /mine 已回填，已赞爱心实心高亮，对齐 LocalTeamCard） */}
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <Copy size={14} />
                    {!!sharedLineup.copy_count && <span>{sharedLineup.copy_count}</span>}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <MessageCircle size={14} />
                    {!!sharedLineup.comment_count && <span>{sharedLineup.comment_count}</span>}
                  </span>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      color: sharedLineup.liked_by_me ? colors.primary : undefined,
                    }}
                  >
                    <Heart size={14} fill={sharedLineup.liked_by_me ? colors.primary : 'none'} />
                    {!!sharedLineup.like_count && <span>{sharedLineup.like_count}</span>}
                  </span>
                  <span style={{ flex: 1 }} />
                  <ChevronRight size={14} />
                </div>
              ) : lineupsLoading ? (
                <div data-testid="team_interaction_placeholder" style={{ display: 'flex', gap: 16, color: colors.textTertiary, opacity: 0.5 }}>
                  <Copy size={14} />
                  <MessageCircle size={14} />
                  <Heart size={14} />
                </div>
              ) : null}
            </>
          )}
      </HarmonyCard>
    </div>
  );
}

/** ISO 时间 → 统一 `YYYY年MM月DD日 HH:mm` */
function formatSyncTime(iso: string): string {
  return formatDateTime(iso);
}

/** 队伍列表页 */
export default function TeamListPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  // ?keyword= 外部带入初始搜索词（对齐 Flutter initialQuery initState 预填：trim 后进搜索态）
  const [searchParams] = useSearchParams();
  const account = useAuthStore((s) => s.account);
  const [teams, setTeams] = useState<Team[]>(() => loadTeams());
  const [query, setQuery] = useState(() => (searchParams.get('keyword') ?? '').trim());
  // ADR-129 扩展批：别名索引变更订阅（本人指认即时生效 / 他人晋升 / 启动拉取）→ 失效重算
  const [aliasRevision, setAliasRevision] = useState(0);
  useEffect(() => subscribePetAliases(() => setAliasRevision((n) => n + 1)), []);
  /** 已分享筛选（全部 / 仅已分享；对齐 Flutter 全部·已共享筛选） */
  const [sharedFilter, setSharedFilter] = useState<'all' | 'shared'>('all');
  /** 标签筛选（自动收集唯一标签） */
  const [tagFilter, setTagFilter] = useState<string | null>(null);

  // ── A6/ADR-186 队伍自动同步状态（只读呈现，无操作入口） ──
  /** 自动同步进行中（仅用于状态栏文案/进度圈） */
  const [syncing, setSyncing] = useState(false);
  /** 最近一次同步时间（ISO；null = 从未同步） */
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(() => readLastSyncAt());

  // ── A8 删除对话框状态 ──
  const [deleteTarget, setDeleteTarget] = useState<Team | null>(null);
  /** 云端软删失败 → 「仅删除本地」重试对话框（对齐 Flutter _showRetryLocalDeleteDialog） */
  const [cloudDeleteFailed, setCloudDeleteFailed] = useState<Team | null>(null);
  /** ADR-234 AD-3：正在重发发布的队伍 id（按钮禁用 + 文案切换；null = 空闲） */
  const [retryingId, setRetryingId] = useState<string | null>(null);

  // ── A7 草稿恢复对话框状态 ──
  const [draftPromptOpen, setDraftPromptOpen] = useState(false);

  // ── 批量删除（2026-11-24 用户拍板：双入口 + 已分享可选 + 下架失败保留） ──
  /** 批量管理态（整卡点击 = 勾选；头部三颗动作让位给「已选 N / 全选 / 完成」） */
  const [batchMode, setBatchMode] = useState(false);
  /** 批量态已选队伍 id */
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  /** 批量删除确认弹窗开关 */
  const [batchConfirmOpen, setBatchConfirmOpen] = useState(false);
  /** 批量删除执行中（防重复点击） */
  const [batchRunning, setBatchRunning] = useState(false);
  const exitBatchMode = () => {
    setBatchMode(false);
    setSelectedIds(new Set());
    setBatchConfirmOpen(false);
  };
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  // Esc 退出批量态（先关确认弹窗；弹窗自身的遮罩点击/Esc 由 Modal 处理，这里只兜批量态本体）
  useEffect(() => {
    if (!batchMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (batchConfirmOpen) return; // 让 Modal 先关
      exitBatchMode();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [batchMode, batchConfirmOpen]);

  // ── #17 已分享互动数据（对齐 Flutter mySharedLineupsProvider：登录后拉「我的阵容」建 id→lineup 映射） ──
  const [myLineups, setMyLineups] = useState<Map<string, AuthorLineup>>(new Map());
  const [lineupsLoading, setLineupsLoading] = useState(false);
  /** 共鸣魔法字典（item_id → 数据；队伍卡图标渲染用，#11；失败降级皇冠兜底） */
  const [magicById, setMagicById] = useState<Map<number, ResonanceMagicData>>(new Map());
  useEffect(() => {
    let alive = true;
    seedDataSource
      .loadResonanceMagics()
      .then((res) => {
        if (alive) setMagicById(new Map((res.resonance_magics ?? []).map((m) => [m.item_id, m])));
      })
      .catch(() => {
        // 尽力而为：字典缺失时卡片不渲染魔法图标
      });
    return () => {
      alive = false;
    };
  }, []);
  /** 家族字典（familyId → 家族；槽位头像形态级精确解析用，P0 修「头像串形态」） */
  const familyById = usePetFamilyMap();
  useEffect(() => {
    if (!account) {
      setMyLineups(new Map());
      return;
    }
    let alive = true;
    setLineupsLoading(true);
    socialApi
      .listMyLineups()
      .then(async (items) => {
        if (!alive) return;
        setMyLineups(new Map(items.map((l) => [l.id, l])));
        // ADR-234 AD-4：发布失败自愈（每账号每版本一次）——先把「已分享但无 id」的队伍
        // 接回广场记录；服务端确实没有的，用同一 source 键补发一次（服务端幂等，不会重复）。
        if (hasReconciled()) return;
        try {
          const { result, teams: healed } = await runPublishReconcile(loadTeams(), items, {
            republish: true,
          });
          if (!alive) return;
          if (result.healed > 0 || result.republished > 0 || result.failed > 0) {
            setTeams(healed);
            if (result.republished > 0) toast(t('team_list_publish_healed'), 'success');
          }
          markReconciled();
        } catch {
          // 对账失败不写标记：下次进页面自然重试（各步幂等）
        }
      })
      .catch(() => {
        // 尽力而为：互动计数拉取失败静默（卡片不显示互动栏）
        if (alive) setMyLineups(new Map());
      })
      .finally(() => {
        if (alive) setLineupsLoading(false);
      });
    return () => {
      alive = false;
    };
    // toast/t 为渲染期稳定引用（i18n 切换会重建组件，对账标记已写则不会重跑）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);

  /**
   * ADR-186：进页面（登录态）自动同步一次——**拉取 → 按最新修改合并 → 上传**。
   *
   * 与旧「登录自动恢复」的区别：旧实现用云端**覆盖**本地（本地新改动会丢）；现在合并，
   * 且无任何手动按钮（用户口径 2026-10-24）。
   */
  useEffect(() => {
    if (!account) return;
    let alive = true;
    setSyncing(true);
    void syncTeamsNow('boot').finally(() => {
      if (!alive) return;
      setTeams(loadTeams());
      setLastSyncAt(readLastSyncAt());
      setSyncing(false);
    });
    return () => {
      alive = false;
    };
  }, [account]);

  /** 所有标签（自动收集队伍标签并集） */
  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const t of teams) for (const tag of t.tags) set.add(tag);
    return [...set];
  }, [teams]);

  /** 过滤：已分享 + 标签先过滤，再按队伍名 + 成员精灵名搜多词（统一搜索核心：归一化 + 拼音 + 多词
   *  AND→OR 口径，空查询返回原列表；2026-10-04 用户拍板「多名字查询不再必然空结果」） */
  const filtered = useMemo(() => {
    const base = teams.filter(
      (t) =>
        (sharedFilter !== 'shared' || t.isShared) && (!tagFilter || t.tags.includes(tagFilter)),
    );
    // 统一搜索核心（ADR-121）：字段=队伍名 + 成员精灵名，口径与全应用一致；
    // ADR-129 扩展批（2026-10-17）别名兜底：主字段零命中且查询 ≥2 字时用成员精灵的
    // 社区俗称重跑（两轮制——搜「小萝」能找到带了厉毒修萝的队伍）
    return filterItemsWithAlias(
      base,
      query,
      (t) => [t.name, ...t.slots.map((s) => s.pet?.name)],
      (t) => t.slots.flatMap((s) => (s.pet ? aliasesForPet({ name: s.pet.name }) : [])),
    );
  }, [teams, query, sharedFilter, tagFilter, aliasRevision]);

  // ── A7 新建队伍入口：草稿恢复对话框（对齐 Flutter _navigateToEdit(null)） ──
  const handleCreate = () => {
    const draft = loadTeamDraft();
    if (draft) {
      setDraftPromptOpen(true);
      return;
    }
    navigate('/teams/new');
  };

  // ── A8 删除分流（对齐 Flutter _onTeamDelete） ──

  const handleDeleteClick = (team: Team) => {
    setDeleteTarget(team);
  };

  /** 本地仅切回私有（保留 sharedLineupId，可重新发布；对齐 Flutter updateTeamSocialFields(isShared=0)） */
  const unshareLocally = (id: string) => {
    setTeams((prev) => {
      const next = prev.map((tm) =>
        tm.id === id
          ? {
              ...tm,
              isShared: false,
              // ADR-234 AD-3：取消分享 = 用户撤回公开意图 ⇒ 发布状态一并归零（否则红标会残留）
              publishState: 'none' as const,
              lastPublishError: null,
              updatedAt: Date.now(),
            }
          : tm,
      );
      persistTeams(next);
      markTeamDirty(id);
      return next;
    });
  };

  /** 确认对话框主操作：取消分享 / 删除阵容 */
  const confirmDeleteAction = async (mode: 'unshare' | 'delete') => {
    const team = deleteTarget;
    if (!team) return;
    setDeleteTarget(null);
    if (mode === 'unshare') {
      if (team.sharedLineupId) {
        try {
          await deleteSharedLineup(team.sharedLineupId);
        } catch {
          // 取消分享失败：本地保持已分享（对齐 Flutter SocialError → SnackBar，不弹本地删除重试）
          toast(t('team_shared_unshare_failed'), 'error');
          return;
        }
      }
      unshareLocally(team.id);
      toast(t('team_shared_unshare_done'), 'success');
      // ADR-089：取消分享也标了脏（unshareLocally），自动推云端
      void autoSyncTeamsAfterLocalChange();
      return;
    }
    // 删除阵容
    if (team.sharedLineupId) {
      try {
        await deleteSharedLineup(team.sharedLineupId);
      } catch {
        setCloudDeleteFailed(team); // 失败仍允许仅删本地（对齐 Flutter）
        return;
      }
    }
    setTeams(deleteTeam(teams, team.id));
    // ADR-089 W4：删除后自动增量同步（把 deletes 推上云端；fire-and-forget）
    void autoSyncTeamsAfterLocalChange();
  };

  /** 云端删除失败 → 「仅删除本地」（广场记录保留，对齐 Flutter _showRetryLocalDeleteDialog） */
  const confirmLocalOnlyDelete = () => {
    const team = cloudDeleteFailed;
    setCloudDeleteFailed(null);
    if (!team) return;
    setTeams(deleteTeam(teams, team.id));
    void autoSyncTeamsAfterLocalChange();
  };

  // ── 批量删除（2026-11-24） ──

  /** 批量态已选的队伍对象（按当前 teams 解析，避免持有过期引用） */
  const batchSelectedTeams = useMemo(
    () => teams.filter((tm) => selectedIds.has(tm.id)),
    [teams, selectedIds],
  );
  /** 确认弹窗的计数拆分：已分享 = 需先从广场下架的那批（用户须在弹窗里看到差异） */
  const batchSelectedSharedCount = batchSelectedTeams.filter((tm) => !!tm.sharedLineupId).length;

  /**
   * 执行批量删除（用户拍板口径 2026-11-24）：
   * 1. 已分享的队伍先逐个 `deleteSharedLineup` 从广场下架（**并发**，服务端各自软删）；
   * 2. **下架失败的队伍连同本地一起保留**——不静默降级成「仅删本地」，否则广场上会留下
   *    与本地不一致的孤儿记录（用户口径：「失败的保留 + 汇总提示」）；
   * 3. 其余一次 `deleteTeams`（单次 persist + 单次 tombstone 写）→ `autoSyncTeamsAfterLocalChange`
   *    一次（`deletes` 数组本就支持批量，服务端一次事务 IN 删除）；
   * 4. 删完退出批量态（选择集清空），toast 汇总成功数与失败原因。
   */
  const confirmBatchDelete = async () => {
    if (batchRunning) return;
    const targets = batchSelectedTeams;
    if (targets.length === 0) {
      setBatchConfirmOpen(false);
      return;
    }
    setBatchRunning(true);
    setBatchConfirmOpen(false);
    // 先下架广场记录（失败者整队保留，不做「仅删本地」的静默降级）
    const sharedTargets = targets.filter((tm) => !!tm.sharedLineupId);
    const unshareFailed = new Set<string>();
    await Promise.all(
      sharedTargets.map(async (tm) => {
        try {
          await deleteSharedLineup(tm.sharedLineupId!);
        } catch {
          unshareFailed.add(tm.id);
        }
      }),
    );
    const deletable = targets.filter((tm) => !unshareFailed.has(tm.id));
    if (deletable.length > 0) {
      setTeams(deleteTeams(teams, deletable.map((tm) => tm.id)));
      // ADR-089 W4：一次增量同步把本批 deletes 推上云端（fire-and-forget）
      void autoSyncTeamsAfterLocalChange();
    }
    setBatchRunning(false);
    exitBatchMode();
    const removedShared = deletable.filter((tm) => !!tm.sharedLineupId).length;
    if (unshareFailed.size > 0) {
      toast(
        t('team_list_batch_failed_kept', {
          done: deletable.length,
          failed: unshareFailed.size,
        }),
        'error',
      );
    } else if (removedShared > 0) {
      toast(t('team_list_batch_done_shared', { count: deletable.length, shared: removedShared }), 'success');
    } else {
      toast(t('team_list_batch_done', { count: deletable.length }), 'success');
    }
  };

  /**
   * ADR-234 AD-3/AD-4：发布失败卡片的手动重试（与自动对账共用 `republishTeam`）。
   *
   * 服务端按 `(账号, source_team_local_id)` 幂等 ⇒ 即便上次其实已成功、只是响应丢了，
   * 这里也只会命中同一条记录，不会造重复广场数据。
   */
  const handleRepublish = async (team: Team) => {
    if (retryingId) return;
    setRetryingId(team.id);
    const r = await republishTeam(team);
    setRetryingId(null);
    setTeams(loadTeams());
    if (r.ok) {
      toast(t('team_list_publish_retry_success'), 'success');
    } else {
      toast(t('team_list_publish_retry_failed', { msg: r.error || '' }), 'error');
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.md, flexWrap: 'wrap', gap: spacing.sm }}>
        {batchMode ? (
          <>
            <span data-testid="team_batch_sel_count" style={{ ...typography.body, fontWeight: 600, color: colors.text, fontVariantNumeric: 'tabular-nums' }}>
              {t('team_list_batch_selected', { count: selectedIds.size })}
            </span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                data-testid="team_batch_select_all"
                type="button"
                onClick={() => {
                  // 全选作用于**当前筛选结果**（搜索/标签/已分享筛选后可见的卡），
                  // 避免「搜了 S8 却悄悄全选了 20 支旧队」的误删。
                  const visible = filtered.map((tm) => tm.id);
                  const allSelected = visible.length > 0 && visible.every((id) => selectedIds.has(id));
                  setSelectedIds((prev) => {
                    const next = new Set(prev);
                    visible.forEach((id) => (allSelected ? next.delete(id) : next.add(id)));
                    return next;
                  });
                }}
                style={{
                  padding: '8px 14px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.textSecondary,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {filtered.length > 0 && filtered.every((tm) => selectedIds.has(tm.id))
                  ? t('team_list_batch_deselect_all')
                  : t('team_list_batch_select_all')}
              </button>
              <button
                data-testid="team_batch_done"
                type="button"
                onClick={exitBatchMode}
                style={{
                  padding: '8px 16px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.text,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {t('team_list_batch_done_btn')}
              </button>
            </div>
          </>
        ) : (
          <>
            <span style={{ ...typography.bodySmall, color: colors.textSecondary }}>
              {filtered.length} {t('team_list_count')}
            </span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                data-testid="team_batch_entry"
                type="button"
                onClick={() => {
                  setBatchMode(true);
                  setSelectedIds(new Set());
                }}
                style={{
                  padding: '10px 16px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.text,
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <ListChecks size={16} /> {t('team_list_batch_entry')}
              </button>
            </div>
          </>
        )}
      </div>

      {/* A6 阵容云同步状态栏（登录后显示；对齐 Flutter _SyncStatusBar） */}
      {account && (
        <HarmonyCard style={{ marginBottom: spacing.md, padding: '10px 14px' }}>
          <div data-testid="sync_status_bar" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <Cloud size={20} style={{ color: colors.primary, flexShrink: 0 }} />
            <div style={{ flex: 1, minWidth: 140 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>{t('team_sync_title')}</div>
              <div style={{ fontSize: 12, color: colors.textSecondary }} data-testid="sync_last_time">
                {lastSyncAt ? t('team_sync_last', { time: formatSyncTime(lastSyncAt) }) : t('team_sync_never')}
              </div>
            </div>
            {/* ADR-186：同步是自动行为——**不提供任何按钮**，只呈现状态（用户口径）。 */}
            {syncing ? (
              <span data-testid="sync_progress" style={{ fontSize: 12, color: colors.primary }}>
                {t('team_sync_syncing')}
              </span>
            ) : null}
          </div>
        </HarmonyCard>
      )}
      {!account && (
        <div data-testid="sync_login_hint" style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.md }}>
          {t('team_sync_need_login')}
        </div>
      )}

      {/* 搜索栏（队伍名 + 成员精灵名，回车/即时过滤；对齐 Flutter HarmonySearchInput） */}
      <div style={{ marginBottom: spacing.md }}>
        <input
          data-testid="teams_search"
          type="search"
          placeholder={t('team_list_search_placeholder')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: '10px 16px',
            borderRadius: borderRadius.round,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            fontSize: 13,
            color: colors.text,
            outline: 'none',
          }}
        />
      </div>

      {/* 已分享 + 标签筛选（对齐 Flutter 全部·已共享筛选 + 标签 Wrap） */}
      {(sharedFilter !== 'all' || tagFilter != null || allTags.length > 0) && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: spacing.md }}>
          {/* 已分享切换 */}
          <span
            data-testid="shared_filter"
            role="button"
            tabIndex={0}
            onClick={() => setSharedFilter(sharedFilter === 'all' ? 'shared' : 'all')}
            style={{
              padding: '6px 12px',
              borderRadius: borderRadius.round,
              fontSize: 12,
              cursor: 'pointer',
              userSelect: 'none',
              background: sharedFilter === 'shared' ? colors.primarySoft : colors.surface,
              color: sharedFilter === 'shared' ? colors.primary : colors.textSecondary,
              border: `1px solid ${sharedFilter === 'shared' ? colors.primary : colors.border}`,
              fontWeight: sharedFilter === 'shared' ? 600 : 400,
            }}
          >
            {sharedFilter === 'shared' ? t('team_list_filter_shared') : t('team_list_filter_all')}
          </span>
          {/* 标签筛选（自动收集） */}
          {allTags.map((tag) => {
            const selected = tagFilter === tag;
            return (
              <span
                key={tag}
                role="button"
                tabIndex={0}
                onClick={() => setTagFilter(selected ? null : tag)}
                style={{
                  padding: '6px 12px',
                  borderRadius: borderRadius.round,
                  fontSize: 12,
                  cursor: 'pointer',
                  userSelect: 'none',
                  background: selected ? colors.primarySoft : colors.surface,
                  color: selected ? colors.primary : colors.textSecondary,
                  border: `1px solid ${selected ? colors.primary : colors.border}`,
                  fontWeight: selected ? 600 : 400,
                }}
              >
                {tag}
              </span>
            );
          })}
        </div>
      )}

      {teams.length === 0 ? (
        <div data-testid="empty_state" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary }}>
          {t('team_list_empty')}
        </div>
      ) : filtered.length === 0 ? (
        <div data-testid="no_match_state" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary }}>
          {t('team_list_no_match')}
        </div>
      ) : (
        <ResponsiveCardGrid minCardWidth={TEAM_CARD_MIN_WIDTH}>
          {filtered.map((tm) => (
            <TeamCard
              key={tm.id}
              team={tm}
              sharedLineup={tm.sharedLineupId ? myLineups.get(tm.sharedLineupId) ?? null : null}
              lineupsLoading={lineupsLoading}
              magic={tm.magicId != null ? magicById.get(tm.magicId) ?? { name: '' } : null}
              familyById={familyById}
              onEdit={() => navigate(`/teams/${tm.id}`)}
              onDelete={() => handleDeleteClick(tm)}
              onRetry={() => void handleRepublish(tm)}
              retrying={retryingId === tm.id}
              batchMode={batchMode}
              selected={selectedIds.has(tm.id)}
              onToggleSelect={() => toggleSelect(tm.id)}
              onLongPress={() => {
                setBatchMode(true);
                setSelectedIds(new Set([tm.id]));
              }}
            />
          ))}
        </ResponsiveCardGrid>
      )}

      {/* 批量删除确认（2026-11-24 用户拍板：本地/已分享分开计数，已分享注明将从广场下架并删除） */}
      <Modal open={batchConfirmOpen} onClose={() => setBatchConfirmOpen(false)} title={t('team_list_batch_confirm_title', { count: batchSelectedTeams.length })} maxWidth={440}>
        <div data-testid="team_batch_confirm_local" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: colors.textSecondary, marginBottom: 6 }}>
          <span>{t('team_list_batch_confirm_local', { count: batchSelectedTeams.length - batchSelectedSharedCount })}</span>
        </div>
        {batchSelectedSharedCount > 0 && (
          <div data-testid="team_batch_confirm_shared" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: colors.textSecondary, marginBottom: 6 }}>
            <Cloud size={15} style={{ color: colors.textTertiary, flexShrink: 0 }} />
            <span>{t('team_list_batch_confirm_shared', { count: batchSelectedSharedCount })}</span>
          </div>
        )}
        <div style={{ fontSize: 12, color: colors.error, marginTop: 10 }}>{t('team_list_batch_irreversible')}</div>
        <div style={{ display: 'flex', gap: spacing.sm, marginTop: spacing.md }}>
          <button
            data-testid="team_batch_cancel"
            onClick={() => setBatchConfirmOpen(false)}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('cancel')}
          </button>
          <button
            data-testid="team_batch_confirm"
            onClick={() => void confirmBatchDelete()}
            disabled={batchRunning}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.error, color: '#FFFFFF', fontSize: 14, fontWeight: 600, cursor: batchRunning ? 'default' : 'pointer', opacity: batchRunning ? 0.6 : 1 }}
          >
            {t('team_list_batch_delete_n', { count: batchSelectedTeams.length })}
          </button>
        </div>
      </Modal>

      {/* 批量态底部固定操作栏（桌面浮在内容上、移动端抬到底栏之上） */}
      {batchMode && (
        <div
          data-testid="team_batch_bottom_bar"
          style={{
            position: 'fixed',
            left: 0,
            right: 0,
            bottom: 'var(--loy-bottom-inset, 0px)',
            zIndex: 180,
            display: 'flex',
            justifyContent: 'center',
            padding: `10px ${spacing.lg}px`,
            background: colors.surface,
            borderTop: `1px solid ${colors.border}`,
            boxShadow: '0 -2px 6px rgba(0,0,0,0.06)',
          }}
        >
          <button
            data-testid="team_batch_delete_btn"
            type="button"
            disabled={selectedIds.size === 0 || batchRunning}
            onClick={() => setBatchConfirmOpen(true)}
            style={{
              width: '100%',
              maxWidth: 420,
              padding: '12px 20px',
              borderRadius: borderRadius.ctrl,
              border: 'none',
              background: colors.error,
              color: '#FFFFFF',
              fontSize: 15,
              fontWeight: 600,
              cursor: selectedIds.size === 0 || batchRunning ? 'default' : 'pointer',
              opacity: selectedIds.size === 0 || batchRunning ? 0.4 : 1,
            }}
          >
            {t('team_list_batch_delete_n', { count: selectedIds.size })}
          </button>
        </div>
      )}

      {/* 右下角三颗纵排 40px 圆球（2026-11-22 用户定稿形态，本批落码）：
          扫描截图导入 / 导入阵容码 / 新建队伍（+ 在最底=拇指可达）。
          批量态收起（让位给底部删除栏）；data-floating-anchor 见 PageFabStack 注释。 */}
      {!batchMode && (
        <PageFabStack
          testIdPrefix="team_fab"
          actions={[
            { key: 'scan', label: t('team_list_scan_entry'), icon: <ScanLine size={18} />, onClick: () => navigate('/teams/scan') },
            { key: 'import', label: t('team_edit_import_lineup'), icon: <ClipboardPaste size={18} />, onClick: () => navigate('/teams/new?import=1') },
            { key: 'new', label: t('team_list_create'), icon: <Plus size={19} />, primary: true, onClick: handleCreate },
          ]}
        />
      )}


      {/* A7 草稿恢复对话框（默认「继续」，对齐 Flutter _showDraftRecoveryDialog） */}
      <Modal open={draftPromptOpen} onClose={() => setDraftPromptOpen(false)} title={t('team_draft_title')} maxWidth={420}>
        <div style={{ fontSize: 14, color: colors.textSecondary, marginBottom: spacing.md }}>{t('team_draft_body')}</div>
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <button
            data-testid="draft_discard"
            onClick={() => {
              clearTeamDraft();
              setDraftPromptOpen(false);
              navigate('/teams/new');
            }}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('team_draft_new')}
          </button>
          <button
            data-testid="draft_restore"
            onClick={() => {
              setDraftPromptOpen(false);
              navigate('/teams/new', { state: { restoreDraft: true } });
            }}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('team_draft_continue')}
          </button>
        </div>
      </Modal>

      {/* A8 已分享阵容删除分流对话框（取消分享 vs 删除阵容；对齐 Flutter _showSharedTeamDeleteDialog） */}
      <Modal open={!!deleteTarget} onClose={() => setDeleteTarget(null)} title={deleteTarget?.isShared ? t('team_shared_delete_title') : t('team_delete_title')} maxWidth={440}>
        {deleteTarget && (
          <>
            <div style={{ fontSize: 14, color: colors.textSecondary, marginBottom: spacing.md }}>
              {deleteTarget.isShared
                ? t('team_shared_delete_body', { name: deleteTarget.name })
                : t('team_delete_confirm', { name: deleteTarget.name })}
            </div>
            {deleteTarget.isShared ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
                <button
                  data-testid="delete_cancel_btn"
                  onClick={() => setDeleteTarget(null)}
                  style={{ padding: '10px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
                >
                  {t('cancel')}
                </button>
                <button
                  data-testid="delete_unshare_btn"
                  onClick={() => void confirmDeleteAction('unshare')}
                  style={{ padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primarySoft, color: colors.primary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
                >
                  {t('team_shared_unshare')}
                </button>
                <button
                  data-testid="delete_permanent_btn"
                  onClick={() => void confirmDeleteAction('delete')}
                  style={{ padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.error, color: '#FFFFFF', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
                >
                  {t('team_shared_delete')}
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: spacing.sm }}>
                <button
                  data-testid="delete_cancel_btn"
                  onClick={() => setDeleteTarget(null)}
                  style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
                >
                  {t('cancel')}
                </button>
                <button
                  data-testid="delete_permanent_btn"
                  onClick={() => {
                    const id = deleteTarget.id;
                    setDeleteTarget(null);
                    setTeams(deleteTeam(teams, id));
                  }}
                  style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.error, color: '#FFFFFF', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
                >
                  {t('team_list_delete')}
                </button>
              </div>
            )}
          </>
        )}
      </Modal>

      {/* A8 云端删除失败重试对话框（对齐 Flutter _showRetryLocalDeleteDialog） */}
      <Modal open={!!cloudDeleteFailed} onClose={() => setCloudDeleteFailed(null)} title={t('team_cloud_delete_failed_title')} maxWidth={440}>
        <div style={{ fontSize: 14, color: colors.textSecondary, marginBottom: spacing.md }}>{t('team_cloud_delete_failed_body')}</div>
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <button
            onClick={() => setCloudDeleteFailed(null)}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('cancel')}
          </button>
          <button
            data-testid="delete_local_only_btn"
            onClick={confirmLocalOnlyDelete}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.error, color: '#FFFFFF', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('team_delete_local_only')}
          </button>
        </div>
      </Modal>
    </div>
  );
}
