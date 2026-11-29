/**
 * Showdown 首页（2026-11-22 首页 IA 重排 v2 拍板落码；此前为 Editorial v1 简化版）。
 * 布局（自上而下，全部区块满宽共用右边界，主 CTA 满宽）：
 * - 品牌行：洛奕（大标题）+ Loy Showdown（小字英文标签）→ 右上只留邮件入口（无头像/个人主页）
 * - 文章专区：小标签 + 「我要发帖」+「查看全部 ›」+ 横滑文章卡（去大标题）
 * - 单一搜索框：精灵 / 技能 / 名词 / 队伍 合一（分组下拉 + 「查看全部结果 ›」→ /search）
 * - 悬浮助手：单行卡（按宿主分流：Web/Windows=「打开」/assistant；Android=开关 + 未开放轻提示）
 * - 对局历史：单行卡 → /battles
 * - 在线对战：赛制 × 对手下拉 + 当前出战阵容 · 队名（同排「换队」）+ 出战行 + 「开始匹配」满宽
 *   （★「对局历史 / 排行榜 / 胜率」三项移除——「我的」页已有入口）
 * - 体验版提示：弹窗「今日内不再弹」（loy.betaNotice.dismissedDate）
 *
 * 2026-11-24（用户三问）：
 * ① 出战阵容由「6 列换行两排（56px）」改为**固定一行 7 格 = 6 精灵 + 1 共鸣魔法**，
 *    按容器宽等比收缩、上限 56px（宽屏不放大），窄屏不再折行、把纵向空间还给下方区块；
 * ② 纵向间距整体收紧（区块间隔 20→16、单行卡上下留白 14→10、标签与内容缝 14→10 / 6→4）；
 * ③ 悬浮助手 + 对局历史两块**上移到「在线对战」之前**——对战块本身很高，排在其后会被挤出首屏，
 *    用户点名「不至于看不见页面的完整功能」。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens/规范色）、L2-011（单行卡/槽位盒单一实现）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, typography, sectionLabel, brandTitle, Modal, PetAvatar, RandomPetAvatar, getTypeName, petAvatarRadius, useToast, Dropdown } from '@loyshowdown/shared-ui';
import ResonanceMagicIcon from '../components/teamEdit/ResonanceMagicIcon';
import { useResonanceMagics } from '../hooks/useResonanceMagics';
import { articleApi, type Article } from '../api/articles';
import { loadTeams, type Team } from '../data/teamStore';
import { loadLastSelectedTeamId, saveLastSelectedTeamId } from '../utils/selectedTeamMemory';
import { useUnreadSummary } from '../data/messageStore';
import { petAvatarUrlBySlot } from '../data/petCatalog';
import { usePetFamilyMap } from '../hooks/usePetFamilyMap';
import { useAuthStore } from '../stores/authStore';
import { useCustomRoomStore } from '../stores/customRoomStore';
import { leaveRoom } from '../api/rooms';
import { checkWebUpdateBlocked } from '../utils/webUpdateChecker';
import { assistantSetEnabled, assistantStatus, hasNativeAssistantRow, hostHasMethod, hostInvoke, isAssistantEnabledHost } from '../host/hostBridge';
import CustomRoomPanel from '../components/customRoom/CustomRoomPanel';
import { ArticleSection } from '../components/home/ArticleSection';
import { HomeSearchBar } from '../components/home/HomeSearchBar';
import { Brain, ChevronRight, ScrollText } from 'lucide-react';
import { LoySwitch } from '../components/ui/LoySwitch';

/** 暖色点缀（仅首页小面积使用；对齐 Flutter _kWarm #C17A5E）*/
const WARM = '#C17A5E'; // @theme-fixed: 首页暖色点缀（品牌小面积装饰，不参与主题）

// ── 出战阵容行（2026-11-24 用户口径：7 个图标固定一行，有大小上限）──────────────
/** 一行格数 = 6 精灵槽 + 1 共鸣魔法（第 7 格） */
const LINEUP_CELL_COUNT = 7;
/** 格间距（沿用原槽位行 6px） */
const LINEUP_CELL_GAP = spacing.s6;
/** 图标边长上限 = 原固定尺寸，宽屏不再放大 */
const LINEUP_CELL_MAX = 56;
/**
 * 整行宽上限 = 7×56 + 6×6 = 428。
 *
 * 纯 CSS 定尺（网格 7 等分 + 格子 `aspect-ratio: 1` + 行宽上限），**不做 JS 测量**：
 * 窄屏每格 = (行宽-36)/7 自动收缩到 ~42，宽屏封顶 56；无需 ResizeObserver / rAF 参与，
 * 首帧即正确（曾用 shared-ui `useContainerWidth`，但 rAF/RO 不触发时格子会被 flex 挤压成
 * 非正方形并裁掉头像——测量依赖不可靠，故改为纯 CSS 口径）。
 */
const LINEUP_ROW_MAX_WIDTH = LINEUP_CELL_COUNT * LINEUP_CELL_MAX + LINEUP_CELL_GAP * (LINEUP_CELL_COUNT - 1);

/**
 * 槽位外框：精灵 / 随机槽 / 空槽 / 共鸣魔法四态共用同一外壳（L2-011 单一实现）。
 * 尺寸由外层网格决定（宽 100% + 1:1 正方形），**组件不收 size**——避免尺寸分叉。
 */
function SlotBox({
  title,
  dashed,
  tint,
  testId,
  children,
}: {
  title?: string;
  dashed?: boolean;
  /** 底色覆盖（共鸣魔法格用 primarySoft 与精灵格区分） */
  tint?: string;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      title={title}
      style={{
        boxSizing: 'border-box',
        width: '100%',
        aspectRatio: '1 / 1',
        borderRadius: borderRadius.lg,
        border: `1px ${dashed ? 'dashed' : 'solid'} ${dashed ? colors.borderStrong : colors.border}`,
        background: tint ?? colors.surface,
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {children}
    </div>
  );
}

/** 宿主是否**具备**悬浮助手能力（平台能力，非账号资格）。 */
const ASSISTANT_ENABLED = isAssistantEnabledHost();
/**
 * 宿主是否走**原生悬浮球**（有 `assistantSetEnabled` 桥方法）。
 *
 * 2026-11-25（ADR-385 §6.8 永久原生边界补口）：悬浮助手在 Android 是原生服务
 * （悬浮窗/无障碍/VPN），Web 壳只做开关入口；账号能否用由 `assistantStatus.capabilityAllowed`
 * 决定（服务端 entitlement，fail-closed）。Web/Windows 无原生球 ⇒ 仍走 /assistant 网页版。
 */
const NATIVE_ASSISTANT = ASSISTANT_ENABLED && hostHasMethod('assistantSetEnabled');

/**
 * 宿主是否**自带原生助手行**（2026-11-27 用户拍板 B）：Android 壳在首页顶部渲染原生
 * 开关 + 权限入口（离线可用、不随 web 版本漂移）⇒ 页面隐藏自己的助手行，避免重复。
 * 能力缺失（Web/Windows/老壳）⇒ 仍按 ①/②/③ 渲染。
 */
const NATIVE_ASSISTANT_ROW = hasNativeAssistantRow();

/**
 * 章节面板标签（对齐 Flutter _PanelLabel：上 1.5px 粗线 + titleLarge w600 -0.3）。
 *
 * 2026-11-03（B4-8 像素级对齐批）：数值改由 tokens.json `sectionLabel` 消费
 * （原为页面内硬编码，Android 无从对齐；现两端同源）。
 */
function PanelLabel({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <div
      data-testid={testId}
      style={{
        borderTop: `${sectionLabel.topBorderWidth}px solid ${colors.borderStrong}`,
        paddingTop: sectionLabel.paddingTop,
      }}
    >
      <span
        style={{
          fontSize: sectionLabel.fontSize,
          fontWeight: sectionLabel.fontWeight,
          letterSpacing: sectionLabel.letterSpacing,
          color: colors.text,
        }}
      >
        {children}
      </span>
    </div>
  );
}

/**
 * 单行卡（悬浮助手 / 对局历史）：图标块 + 标题/描述 + 右侧动作或箭头。
 * 2026-11-22 IA 重排：两张单行卡与文章区共用同一右边界。
 */
function HomeLinkRow({
  Icon,
  title,
  desc,
  actionLabel,
  right,
  onClick,
  testId,
}: {
  Icon: import('react').ElementType;
  title: string;
  desc: string;
  actionLabel?: string;
  /** 自定义右侧控件（如开关）；优先于 actionLabel/箭头（2026-11-24 悬浮助手行改开关） */
  right?: React.ReactNode;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.md,
        width: '100%',
        padding: `${spacing.s10}px 2px`,
        border: 'none',
        borderBottom: `1px solid ${colors.border}`,
        background: 'transparent',
        cursor: 'pointer',
        textAlign: 'left',
      }}
    >
      <span
        style={{
          width: 36,
          height: 36,
          borderRadius: borderRadius.lg,
          background: colors.primarySoft,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <Icon size={20} />
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', ...typography.body, fontWeight: 600, color: colors.text }}>{title}</span>
        <span style={{ display: 'block', ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>{desc}</span>
      </span>
      {right ?? (actionLabel ? (
        <span
          style={{
            flexShrink: 0,
            padding: '6px 14px',
            borderRadius: borderRadius.round,
            border: `1px solid ${colors.borderStrong}`,
            ...typography.caption,
            fontWeight: 600,
            color: colors.text,
          }}
        >
          {actionLabel}
        </span>
      ) : (
        <ChevronRight size={16} style={{ color: colors.textTertiary, flexShrink: 0 }} />
      ))}
    </button>
  );
}

/** 对战模式面板（赛制 × 对手下拉 + 当前出战阵容 + 开始匹配；v1：AI 对战接入本地引擎 /ai-battle） */
function BattlePanel() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  // 登录态（B10 登录门：在线对战模式要求登录，对齐 Flutter startMatchWithTeam）
  const account = useAuthStore((s) => s.account);
  /** 对战格式 × 对手类型 两级入口（2026-10-15 拍板 D4=a）：先选格式（6v6 / 3v3 选秀），
   *  格式内选对手（AI / 真人匹配 / 自建房间）；mode = 二者派生的有效模式键。
   *  2026-11-05（ADR-283）：左右互搏并入 66 组第 4 个玩法，不再单独占一个首页入口。 */
  const [format, setFormat] = useState<'singles66' | 'draft3v3'>('singles66');
  const [opponent, setOpponent] = useState<'ai' | 'pvp' | 'room' | 'self'>('ai');
  const mode =
    format === 'draft3v3'
      ? opponent === 'ai' ? 'draftBattle' : opponent === 'pvp' ? 'draftPvp' : 'draftRoom'
      : opponent === 'ai' ? 'aiBattle' : opponent === 'pvp' ? 'singles66' : opponent === 'room' ? 'customRoom' : 'selfCombat';
  const needsTeam = format === 'singles66' && opponent !== 'self';
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamPickerOpen, setTeamPickerOpen] = useState(false);
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  // 版本不一致阻断弹窗（B19：在线对战入口版本校验）
  const [versionDialogOpen, setVersionDialogOpen] = useState(false);

  // 加载队伍库：默认恢复上次出战（仍存在时）→ 首个满编 → 首个非空
  // （2026-10-26 房间/匹配/AI 统一以 Hub 选中队伍为准，选择结果在此单点持久化）
  useEffect(() => {
    const loaded = loadTeams();
    setTeams(loaded);
    const lastId = loadLastSelectedTeamId();
    const last = lastId ? loaded.find((t) => t.id === lastId) : undefined;
    const firstFull = loaded.find((t) => t.slots.filter((s) => s.pet).length === 6);
    const firstNonEmpty = loaded.find((t) => t.slots.some((s) => s.pet));
    setSelectedTeamId((last ?? firstFull ?? firstNonEmpty)?.id ?? null);
  }, []);

  /** 当前出战队伍（选中队伍；缺省取首个满编/非空队伍） */
  const selectedTeam = teams.find((t) => t.id === selectedTeamId) ?? null;
  /** 出战成员（选中队伍中的槽位） */
  // 2026-10-27：保留原槽位顺序（含随机槽），禁止 filter 造成后续槽位前移。
  const selectedMembers = selectedTeam ? selectedTeam.slots.slice(0, 6) : [];
  /** 家族字典（槽位头像形态级解析用；P0 修「头像串形态」） */
  const familyById = usePetFamilyMap();
  /** 槽位头像：形态级精确解析，家族目录未就绪 / 查不到家族时退回名字级 */
  const slotAvatarUrl = (pet: { familyId: number; formId?: number | null; name: string }): string | undefined =>
    petAvatarUrlBySlot(familyById, pet) ?? undefined;

  // ── 出战阵容行：7 格固定一行（6 精灵 + 1 共鸣魔法），尺寸交给 CSS 网格（见 LINEUP_* 常量）──
  /** 共鸣魔法表（magicId → name / icon_local_path） */
  const magics = useResonanceMagics();
  /** 当前队伍的共鸣魔法（magicId 即道具 item_id；未设置 / 表未就绪 → null） */
  const currentMagic = selectedTeam?.magicId != null
    ? (magics.find((m) => m.item_id === selectedTeam.magicId) ?? null)
    : null;

  /** 切换格式/对手（两级入口）：离开自建房间模式时关闭/销毁房间（对齐 Flutter 切模式
   *  notifier.close）；进入房间模式校验登录（未登录 toast 拦截）。
   *  左右互搏仅为 66 玩法：切到 3v3 时若仍在 self，回落 AI（避免出现无对应模式键的组合）。 */
  const switchTo = (nextFormat: 'singles66' | 'draft3v3', nextOpponent: 'ai' | 'pvp' | 'room' | 'self') => {
    const effectiveOpponent = nextFormat === 'draft3v3' && nextOpponent === 'self' ? 'ai' : nextOpponent;
    if (effectiveOpponent === 'room' && !account) {
      toast(t('battle_login_required'), 'error');
      return;
    }
    if (opponent === 'room' && effectiveOpponent !== 'room') {
      const s = useCustomRoomStore.getState();
      if (s.stage === 'active' && s.roomId) {
        // 先 DELETE 离开（房主销毁/客端退出），再本地复位；失败静默（卸载防悬挂兜底）
        leaveRoom(s.roomId).catch(() => undefined);
      }
      useCustomRoomStore.getState().reset();
    }
    setFormat(nextFormat);
    setOpponent(effectiveOpponent);
  };

  /** 开始匹配（AI/在线匹配用；自建房间模式由 CustomRoomPanel 接管，不再跳页）
   * 门禁顺序对齐 Flutter startMatchWithTeam：队伍 → 登录 → （66 单打）版本校验。
   * ADR-113 选秀挑战：不需要满编队伍（盲选 3 只现场配置），分流在队伍门禁之前。
   * ADR-283 左右互搏：本地双人推演，无队伍 / 无登录门槛（页面内自选双方阵容）。 */
  const handleStartMatch = () => {
    if (mode === 'selfCombat') {
      navigate('/self-combat');
      return;
    }
    if (mode === 'draftBattle') {
      // 登录门（生成端点需 AuthUser；无队伍要求——本模式卖点即零门槛）
      if (!account) {
        toast(t('battle_login_required'), 'error');
        return;
      }
      navigate('/draft');
      return;
    }
    if (mode === 'draftPvp') {
      // 3v3 选秀真人匹配（2026-10-15）：登录门 + 无队伍门槛；征召页现场配队。
      if (!account) {
        toast(t('battle_login_required'), 'error');
        return;
      }
      navigate('/online-match?format=draft3v3');
      return;
    }
    if (!selectedTeam) {
      // 3v3 分支在上方已提前返回（现场配队无队伍门槛）；此处仅 6v6 需出战阵容。
      setTeamPickerOpen(true); // 无队伍：弹窗引导选队
      return;
    }
    // B10 登录门：在线对战（66 单打 / AI 对战）均要求登录，防匿名滥用与评分污染
    if (!account) {
      toast(t('battle_login_required'), 'error');
      return;
    }
    if (mode === 'singles66') {
      void startOnlineMatch(selectedTeam.id);
      return;
    }
    if (mode !== 'aiBattle') return;
    navigate(`/ai-battle?teamId=${encodeURIComponent(selectedTeam.id)}`);
  };

  /** 66 单打入口版本校验（B19，对齐 Flutter _blockedByVersionMismatch：新版本 → 阻断弹窗） */
  const startOnlineMatch = async (teamId: string) => {
    const check = await checkWebUpdateBlocked();
    if (check.blocked) {
      setVersionDialogOpen(true);
      return;
    }
    navigate(`/online-match?teamId=${encodeURIComponent(teamId)}`);
  };

  return (
    <div>
      {/* 赛制 × 对手 两级下拉入口（2026-11-05 用户口径 / ADR-282：原「两排胶囊 chips +
          主推玩法横幅」共 7 个并列入口，认知负担过重 → 收为两个下拉：
          左「赛制」（6v6 单打 / 3v3 选秀）+ 右「对手」（AI 对战 / 真人匹配 / 自建房间）。
          复用 shared-ui `Dropdown`（L2-009/011/018：不自建菜单），视觉规格由
          tokens.json `controlDropdown` 驱动（L1-007/008）。 */}
      <div
        data-testid="battle_mode"
        style={{ maxWidth: 460, display: 'flex', gap: spacing.sm, flexWrap: 'wrap', alignItems: 'flex-end' }}
      >
        <Dropdown
          testId="format_select"
          label={t('home_format_label')}
          value={format}
          options={[
            { value: 'singles66', label: t('home_format_singles66') },
            { value: 'draft3v3', label: t('home_format_draft3v3') },
          ]}
          onChange={(next) => switchTo(next, opponent)}
          style={{ flex: '1 1 140px', minWidth: 140 }}
        />
        <Dropdown
          testId="opponent_select"
          label={t('home_opponent_label')}
          value={opponent}
          options={[
            { value: 'ai', label: t('home_mode_ai_battle') },
            { value: 'pvp', label: t('home_opponent_pvp') },
            { value: 'room', label: t('home_mode_custom_room') },
            /* 左右互搏 = 66 组第 4 个玩法（ADR-283）：3v3 选秀无对应模式，故按赛制过滤 */
            ...(format === 'singles66' ? [{ value: 'self' as const, label: t('home_tool_self_battle') }] : []),
          ]}
          onChange={(next) => switchTo(format, next)}
          style={{ flex: '1 1 140px', minWidth: 140 }}
        />
      </div>
      {/* 3v3 选秀说明：原「主推玩法」独立横幅已收进本处（同文案、仅选中 3v3 时出现） */}
      {format === 'draft3v3' && (
        <div
          data-testid="format_hint"
          style={{ ...typography.caption, color: colors.textTertiary, marginTop: spacing.xs, maxWidth: 460 }}
        >
          {t('home_draft_promo_text')}
        </div>
      )}
      {opponent === 'room' ? (
        /* 自建房间：首页内嵌房间面板（对齐 Flutter CustomRoomBanner「Hub 内浮窗、不跳页」语义） */
        <div data-testid="custom_room_embedded" style={{ marginTop: spacing.xs }}>
          <CustomRoomPanel
            initialTeamId={selectedTeamId}
            wrapCard={false}
            format={format}
            onNeedTeam={() => setTeamPickerOpen(true)}
            onExit={() => {
              /* 离开/关闭房间后：store 已复位 idle，面板自动回到创建/加入视图（无需跳转） */
            }}
          />
        </div>
      ) : (
        <>
          {/* 当前出战阵容（2026-11-22 IA 重排）：标题独立一行「当前出战阵容 · <队名>」+ 同排「换队」；
              标题或头像行都进队伍编辑页（点队伍名/头像行进编辑）；未选队伍时同一入口改「新建队伍」。
              队名不再写在头像旁边（原「主队」二字出现在头像行被点名去掉）。
              3v3 选秀现场配队，无需出战阵容。 */}
          {needsTeam && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, marginTop: spacing.sm }}>
                <button
                  type="button"
                  data-testid="current_lineup_edit"
                  title={selectedTeam ? t('showdown_edit_team') : t('team_list_create')}
                  onClick={() => navigate(selectedTeam ? `/teams/${selectedTeam.id}` : '/teams/new')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    border: 'none',
                    background: 'transparent',
                    padding: 0,
                    ...typography.bodySmall,
                    color: colors.textSecondary,
                    cursor: 'pointer',
                  }}
                >
                  {selectedTeam
                    ? t('home_lineup_title_format', { name: selectedTeam.name })
                    : t('home_current_lineup')}
                  <span style={{ color: colors.primary, marginLeft: 6 }}>
                    {selectedTeam ? '' : t('team_list_create')}
                  </span>
                  <ChevronRight size={14} style={{ color: colors.textTertiary }} />
                </button>
                <button
                  type="button"
                  data-testid="pick_team"
                  onClick={() => setTeamPickerOpen(true)}
                  style={{
                    flexShrink: 0,
                    padding: '5px 12px',
                    borderRadius: borderRadius.round,
                    border: `1px solid ${colors.borderStrong}`,
                    background: colors.surface,
                    color: colors.textSecondary,
                    ...typography.caption,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {t('home_switch_team')}
                </button>
              </div>
              {/* 出战行（2026-11-24）：6 精灵槽 + 1 共鸣魔法 = **固定一行 7 格**（网格 7 等分，
                  窄屏等比收缩、宽屏封顶 56 / 整行封顶 428），把原两排（56×2 + 间距）的纵向空间让给下方区块。 */}
              <div
                data-testid="team_slots"
                title={selectedTeam ? t('showdown_edit_team') : t('team_list_create')}
                onClick={() => navigate(selectedTeam ? `/teams/${selectedTeam.id}` : '/teams/new')}
                style={{ width: '100%', cursor: 'pointer', marginTop: spacing.s6 }}
              >
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: `repeat(${LINEUP_CELL_COUNT}, minmax(0, 1fr))`,
                    gap: LINEUP_CELL_GAP,
                    maxWidth: LINEUP_ROW_MAX_WIDTH,
                    alignItems: 'start',
                  }}
                >
                  {Array.from({ length: 6 }, (_, i) => {
                    const member = selectedMembers[i];
                    if (member?.slotType === 'random') {
                      // 随机精灵槽位（2026-11-01）：共享 `RandomPetAvatar` = 实心爪印 + 右上真实属性图标
                      const randomLabel = member.randomType
                        ? `${t('showdown_random_pet')}（${getTypeName(t, member.randomType)}）`
                        : t('showdown_random_pet');
                      return (
                        <SlotBox key={i} title={randomLabel}>
                          <RandomPetAvatar fluid type={member.randomType} label={randomLabel} />
                        </SlotBox>
                      );
                    }
                    return member?.pet ? (
                      // 已填槽位 = 槽位外框 + 精灵小头像（圆角方形 + 1px 描边）
                      <SlotBox key={i} title={member.pet!.name}>
                        <PetAvatar fluid name={member.pet!.name} src={slotAvatarUrl(member.pet!)} />
                      </SlotBox>
                    ) : (
                      <SlotBox key={i} dashed>
                        <span style={{ fontSize: 18, lineHeight: 1, color: colors.textTertiary }}>+</span>
                      </SlotBox>
                    );
                  })}
                  {/* 第 7 格 = 队伍共鸣魔法（Team.magicId → resonance_magics.json）。
                      未携带 / 表未就绪 → ✦ 占位（保持 7 格宽度稳定，不隐藏格子）；
                      底色用 primarySoft 与 6 个精灵格区分（队伍级配置，不是第 7 只精灵）。 */}
                  <SlotBox
                    testId="lineup_magic_slot"
                    title={`${t('team_edit_magic_row_label')}：${currentMagic ? currentMagic.name : t('team_edit_magic_none')}`}
                    tint={currentMagic ? colors.primarySoft : undefined}
                    dashed={!currentMagic}
                  >
                    {currentMagic ? (
                      <span style={{ width: '62%', height: '62%', display: 'inline-flex' }}>
                        <ResonanceMagicIcon magic={currentMagic} fluid />
                      </span>
                    ) : (
                      <span style={{ fontSize: 16, lineHeight: 1, color: colors.textTertiary }}>✦</span>
                    )}
                  </SlotBox>
                </div>
              </div>
            </>
          )}
          {/* 开始匹配（满宽主 CTA，位于阵容块下方——2026-11-22 IA 重排顺序） */}
          <button
            data-testid="start_match_button"
            onClick={handleStartMatch}
            style={{
              width: '100%',
              padding: '14px 0',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: colors.onPrimary,
              fontSize: 16,
              fontWeight: 600,
              cursor: 'pointer',
              marginTop: spacing.sm,
              marginBottom: spacing.md,
              transition: 'background 0.15s ease',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = colors.primaryHover;
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = colors.primary;
            }}
          >
            {mode === 'selfCombat' ? t('home_start_self_combat') : t('home_start_match')}
          </button>
        </>
      )}

      {/* 队伍选择弹窗（开始匹配/ 换队用） */}
      <Modal open={teamPickerOpen} onClose={() => setTeamPickerOpen(false)} title={t('home_select_team')} maxWidth={460}>
        {teams.length === 0 ? (
          <div style={{ ...typography.body, color: colors.textTertiary, textAlign: 'center', padding: spacing.lg }}>
            {t('home_no_team')}
          </div>
        ) : (
          teams.map((team) => {
            const count = team.slots.filter((s) => s.pet).length;
            const isSelected = team.id === selectedTeamId;
            return (
              <button
                key={team.id}
                data-testid="team_opt"
                onClick={() => {
                  setSelectedTeamId(team.id);
                  saveLastSelectedTeamId(team.id);
                  setTeamPickerOpen(false);
                }}
                style={{
                  width: '100%',
                  padding: 12,
                  borderRadius: borderRadius.r10,
                  border: `1px solid ${isSelected ? colors.primary : colors.border}`,
                  background: isSelected ? colors.primarySoft : colors.surfaceSecondaryStrong,
                  cursor: 'pointer',
                  marginBottom: spacing.sm,
                  textAlign: 'left',
                }}
              >
                <div style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>
                  {t('home_team_count_format', { name: team.name, count })}{isSelected && ' ✓'}
                </div>
                <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
                  {Array.from({ length: 6 }, (_, i) =>
                    team.slots[i]?.pet ? (
                      <PetAvatar key={team.slots[i].slotId} name={team.slots[i].pet!.name} size={26} src={slotAvatarUrl(team.slots[i].pet!)} />
                    ) : (
                      <div key={i} style={{ width: 26, height: 26, borderRadius: petAvatarRadius(26), border: `1px dashed ${colors.border}` }} />
                    ),
                  )}
                </div>
              </button>
            );
          })
        )}
      </Modal>

      {/* 版本不一致阻断弹窗（B19：检测到新版本时阻止进入在线匹配） */}
      <Modal open={versionDialogOpen} onClose={() => setVersionDialogOpen(false)} title={t('version_mismatch_title')} maxWidth={380}>
        <div style={{ ...typography.body, color: colors.textSecondary, lineHeight: 1.7, marginBottom: 18 }}>
          {t('version_mismatch_web_desc')}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm }}>
          <button
            onClick={() => setVersionDialogOpen(false)}
            style={{ padding: '10px 20px', borderRadius: borderRadius.round, border: `1px solid ${colors.borderStrong}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, cursor: 'pointer' }}
          >
            {t('home_cancel')}
          </button>
          <button
            data-testid="version_reload"
            onClick={() => window.location.reload()}
            style={{ padding: '10px 20px', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('version_mismatch_go_update')}
          </button>
        </div>
      </Modal>
    </div>
  );
}

/** Showdown 首页 */
export default function HomePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const unread = useUnreadSummary();
  const account = useAuthStore((s) => s.account);
  // 悬浮助手开关的「功能暂未开放」轻提示（2026-11-24）
  const { toast } = useToast();
  // 最新攻略（横滑文章卡；加载失败保持空态）
  const [articles, setArticles] = useState<Article[]>([]);
  const [articlesLoading, setArticlesLoading] = useState(true);

  // ── 悬浮助手（原生球）状态：账号资格 + 运行态（2026-11-25）──
  // 仅 NATIVE_ASSISTANT（Android 壳）时查询；Web/Windows 走 /assistant 网页版，不需要。
  // null = 尚未查询/查询失败（开关禁用，防「点了个未知状态的开关」）。
  const [assistant, setAssistant] = useState<import('@loyshowdown/host-contract').AssistantStatus | null>(null);
  // 2026-11-25 实测：关闭后到系统侧 VPN 消失有 ~0.4–1.5s 尾巴。这段时间开关若按
  // assistantStatus 回弹成「开」，用户会以为点击没生效再点一次（实测就是这样连点的）。
  // 语义改为：关闭发出后进入「关闭中…」态（开关压为关且禁用），轮询到 VPN 真消失再解锁。
  const [assistantStopping, setAssistantStopping] = useState(false);
  const stoppingTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!NATIVE_ASSISTANT) return;
    const res = assistantStatus();
    if (res?.ok) setAssistant(res.data);
  }, []);
  // 离开首页时清掉「关闭中」轮询，避免定时器泄漏。
  useEffect(() => () => {
    if (stoppingTimerRef.current !== null) {
      window.clearTimeout(stoppingTimerRef.current);
      stoppingTimerRef.current = null;
    }
  }, []);

  /** 原生悬浮球启停（开关命中区独立，不触发行点击）。 */
  const handleAssistantToggle = (next: boolean) => {
    const res = assistantSetEnabled(next);
    if (!res) {
      toast(t('home_assistant_unavailable'));
      return;
    }
    if (!res.ok) {
      // denied = 宿主侧账号门禁（BetaAccessGate）拒绝；其余按通用失败提示。
      toast(res.error.code === 'denied' ? t('home_assistant_no_beta') : t('home_assistant_unavailable'));
      setAssistant((s) => (s ? { ...s, running: false } : s));
      return;
    }
    // 返回的 running 是乐观值（球是否真的起、VPN 是否起来要回读实况）——
    // 2026-11-25「有球没 VPN」教训：只信返回值会把「球起了采集没起」显示成运行中。
    setAssistant((s) => (s ? { ...s, running: res.data.running } : s));
    window.setTimeout(() => {
      const fresh = assistantStatus();
      if (fresh?.ok) setAssistant(fresh.data);
    }, 800);
    if (next) return;
    // 关闭：进入「关闭中」态并轮询到系统侧 VPN 真消失（原生侧 +4s 还会自动重试一次）。
    if (stoppingTimerRef.current !== null) window.clearTimeout(stoppingTimerRef.current);
    setAssistantStopping(true);
    const startedAt = Date.now();
    const poll = () => {
      const fresh = assistantStatus();
      if (fresh?.ok) {
        setAssistant(fresh.data);
        const stillUp = fresh.data.vpnRunning || Boolean(fresh.data.vpnSystemUp);
        if (!stillUp) {
          setAssistantStopping(false);
          stoppingTimerRef.current = null;
          return;
        }
      }
      if (Date.now() - startedAt >= 6000) {
        setAssistantStopping(false);
        stoppingTimerRef.current = null;
        toast(t('home_assistant_vpn_still_on'));
        return;
      }
      stoppingTimerRef.current = window.setTimeout(poll, 400);
    };
    stoppingTimerRef.current = window.setTimeout(poll, 400);
  };

  // ── 权限缺口（悬浮窗/无障碍/VPN）——缺哪项给哪项的修复入口 ──
  const assistantMissingPerms = useMemo(() => {
    const perms = assistant?.permissions;
    if (!perms) return [];
    const rows: Array<{
      key: string;
      label: string;
      fixLabel: string;
      onFix: () => void;
    }> = [];
    if (!perms.overlay) {
      rows.push({
        key: 'overlay',
        label: t('home_assistant_perm_overlay'),
        fixLabel: t('home_assistant_perm_fix_open'),
        onFix: () => hostInvoke<{ result: string }>('harvestOpenPermissionSettings', { target: 'overlay' }),
      });
    }
    if (!perms.accessibility) {
      rows.push({
        key: 'accessibility',
        label: t('home_assistant_perm_accessibility'),
        fixLabel: t('home_assistant_perm_fix_settings'),
        onFix: () => hostInvoke<{ result: string }>('harvestOpenPermissionSettings', { target: 'accessibility' }),
      });
    }
    if (!perms.vpnConsent) {
      rows.push({
        key: 'vpn',
        label: t('home_assistant_perm_vpn'),
        fixLabel: t('home_assistant_perm_fix_vpn'),
        onFix: () => hostInvoke<{ result: string }>('harvestVpnConsent'),
      });
    }
    return rows;
  }, [assistant, t]);

  // ── 状态描述（对齐旧原生 FloatingAssistantCard 的 desc 分档）──
  const assistantDesc = useMemo(() => {
    if (!assistant) return t('home_assistant_native_desc');
    // 「关闭中…」优先于其它分档：这一两秒内任何「运行中/未运行」都是瞬态，如实说正在断开。
    if (assistantStopping) return t('home_assistant_desc_stopping');
    if (!assistant.capabilityAllowed) return t('home_assistant_no_beta');
    // 缺权限优先于「在跑」：否则无障碍没开时会误显示「可开启 VPN」。
    if (assistantMissingPerms.length > 0) {
      return t('home_assistant_desc_missing_perms', { count: assistantMissingPerms.length });
    }
    if (assistant.running) {
      // 2026-11-25 实机「有球没 VPN」：球在跑但采集没起必须如实说，不能笼统「运行中」。
      return assistant.vpnRunning
        ? t('home_assistant_desc_running')
        : t('home_assistant_desc_ball_only');
    }
    // 2026-11-25 二次报障：球已关、系统侧 VPN 仍在（服务销毁但接口被持有）——
    // 必须如实呈现，开关也保持「开」态，让用户/原生自审有重试入口。
    if (assistant.vpnRunning) return t('home_assistant_desc_vpn_leak');
    return t('home_assistant_native_desc');
  }, [assistant, assistantMissingPerms, assistantStopping, t]);

  /** 消息入口：按登录态分流（对齐 Flutter _MessageEntryButton：已登录 返回消息中心；未登录 未登录页） */
  const handleOpenMessages = () => {
    if (account) {
      navigate('/messages');
    } else {
      navigate('/login');
    }
  };

  useEffect(() => {
    let cancelled = false;
    articleApi
      .listArticles({ sortBy: 'popular', page: 1, pageSize: 8 })
      .then((res) => {
        if (!cancelled) setArticles(res.articles);
      })
      .catch(() => {
        // 加载失败保持空
      })
      .finally(() => {
        if (!cancelled) setArticlesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div style={{ padding: `${spacing.lg}px ${spacing.xl}px` }}>

      {/* 品牌行：洛奕（大标题）+ Loy Showdown（小字英文标签）+ **统一搜索** → 右上只留邮件入口。
          2026-11-24 二轮（用户口径）：「搜索移到品牌右侧这片空白，省一行纵向空间；移动端也可以放」⇒
          **所有宽度都把搜索并进本行**（不是仅宽屏）：品牌块固定宽、搜索占剩余（宽屏封顶 560 右对齐、
          窄屏吃掉余量），`HomeSearchBar` 内部解除 shared-ui 的 minWidth:220 下限以免 390 宽横向溢出。
          原「文章区下方的独立搜索行」已删除。 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
        <div style={{ flex: '0 0 auto', minWidth: 0 }}>
          <div data-testid="brand_main" style={{ fontSize: brandTitle.fontSize, fontWeight: brandTitle.fontWeight, letterSpacing: brandTitle.letterSpacing, color: colors.text }}>洛奕</div>
          <div data-testid="brand_sub" style={{ fontSize: 12, fontWeight: 600, letterSpacing: 1.2, color: WARM, marginTop: 4 }}>
            Loy Showdown
          </div>
        </div>
        <div
          data-testid="brand_search_inline"
          style={{ flex: '1 1 560px', minWidth: 0, maxWidth: 560, marginLeft: 'auto' }}
        >
          <HomeSearchBar />
        </div>
        <button
          data-testid="message_entry"
          aria-label={t('msg_center_title')}
          title={t('msg_center_title')}
          onClick={handleOpenMessages}
          style={{
            position: 'relative',
            width: 44,
            height: 44,
            borderRadius: '50%',
            border: 'none',
            background: 'transparent',
            color: colors.text,
            fontSize: 20,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <span aria-hidden>✉️</span>
          {/* 未读角标（合并互动通知 + 官方消息） */}
          {unread.replyAndMention + unread.like + unread.follow + unread.official > 0 && (
            <span
              style={{
                position: 'absolute',
                top: 2,
                right: 0,
                minWidth: 16,
                padding: '1px 4px',
                borderRadius: borderRadius.md,
                background: colors.error,
                color: '#fff', // @theme-fixed: 错误徽标白字（error 底上的固定白，双模式均达标）
                fontSize: 10,
                fontWeight: 600,
                textAlign: 'center',
                border: `1.5px solid ${colors.surface}`,
              }}
            >
              {unread.replyAndMention + unread.like + unread.follow + unread.official > 99
                ? '99+'
                : unread.replyAndMention + unread.like + unread.follow + unread.official}
            </span>
          )}
        </button>
      </div>

      {/* 文章专区（小标签 + 我要发帖 + 查看全部 + 横滑卡；2026-11-22 去大标题） */}
      <ArticleSection articles={articles} loading={articlesLoading} />

      {/* 单一搜索框已并进上方品牌行（2026-11-24 二轮），此处不再单独占一行 */}

      {/* 悬浮助手单行卡（2026-11-24 上移到「在线对战」之前；2026-11-25 补原生球启停）。
          三种形态：
          ① NATIVE_ASSISTANT（Android 壳）= 开关控制**原生悬浮球**（assistantSetEnabled），
             账号资格由 assistantStatus.capabilityAllowed 决定（服务端 entitlement，fail-closed）；
             开关未就绪（查询中/失败）时禁用，防点了个未知状态的开关。
          ② Web/Windows（有能力但无原生球）=「打开」→ /assistant 网页版助手。
          ③ 平台无能力 = 轻提示（现状保留，正常不应再出现）。 */}
      {!NATIVE_ASSISTANT_ROW && (
        <div style={{ marginTop: spacing.lg }}>
          <PanelLabel testId="assistant_panel_label">{t('home_assistant_soon_title')}</PanelLabel>
        <div style={{ height: spacing.xs }} />
        {NATIVE_ASSISTANT ? (
          <HomeLinkRow
            testId="home_assistant_row"
            Icon={Brain}
            title={t('home_assistant_soon_title')}
            desc={assistantDesc}
            right={
              <LoySwitch
                // 2026-11-25：开关 = 球在跑 **或** 系统侧 VPN 仍在（见 assistantStatus.vpnRunning）。
                // 旧写法只看球 ⇒「球关了 VPN 没断」时开关已显示关闭，用户失去关第二次的入口。
                // 关闭中（assistantStopping）= 压为关并禁用，直到系统侧 VPN 真消失；
                // 否则回读到的瞬态「VPN 还在」会把开关弹回开，诱发用户重复点击。
                checked={!assistantStopping && Boolean(assistant?.running || assistant?.vpnRunning)}
                disabled={assistant === null || assistantStopping}
                onChange={handleAssistantToggle}
                ariaLabel={t('home_assistant_soon_title')}
                testId="home_assistant_switch"
              />
            }
            onClick={() => {
              // 对齐旧原生 FloatingAssistantCard.onOpenPage：**整卡 = 进权限检查页**（独立页面，
              // 非内嵌块）。用户 2026-11-25 纠偏：无资格者不该被引导去开无障碍，故页面进入
              // 也受门禁——无资格时给轻提示，不导航。
              if (assistant === null) return;
              if (!assistant.capabilityAllowed) {
                toast(t('home_assistant_no_beta'));
                return;
              }
              navigate('/assistant/permissions');
            }}
          />
        ) : (
          <HomeLinkRow
            testId="home_assistant_row"
            Icon={Brain}
            title={t('home_assistant_soon_title')}
            desc={t(ASSISTANT_ENABLED ? 'home_assistant_web_desc' : 'home_assistant_soon_desc')}
            actionLabel={ASSISTANT_ENABLED ? t('home_assistant_action_open') : undefined}
            right={
              ASSISTANT_ENABLED ? undefined : (
                <LoySwitch
                  checked={false}
                  onChange={() => toast(t('home_assistant_unavailable'))}
                  ariaLabel={t('home_assistant_soon_title')}
                  testId="home_assistant_switch"
                />
              )
            }
            onClick={() => {
              if (ASSISTANT_ENABLED) {
                navigate('/assistant');
              } else {
                toast(t('home_assistant_unavailable'));
              }
            }}
          />
        )}
        </div>
      )}

      {/* 对局历史单行卡（图标 + 描述 + 箭头；本地对局历史与结构化战报）——同样上移到对战块之前 */}
      <div style={{ marginTop: spacing.lg }}>
        <PanelLabel testId="battle_history_panel_label">{t('battle_list_title')}</PanelLabel>
        <div style={{ height: spacing.xs }} />
        <HomeLinkRow
          testId="home_battle_history_row"
          Icon={ScrollText}
          title={t('battle_list_title')}
          desc={t('home_battle_history_desc')}
          onClick={() => navigate('/battles')}
        />
      </div>

      {/* 在线对战（窄屏也常展开，不收起；对局历史/排行榜/胜率三项已移除——「我的」页有入口） */}
      <div data-testid="battle_panel" style={{ marginTop: spacing.lg }}>
        <PanelLabel testId="battle_panel_label">{t('home_battle_panel')}</PanelLabel>
        <div style={{ height: spacing.s10 }} />
        <BattlePanel />
      </div>
    </div>
  );
}
