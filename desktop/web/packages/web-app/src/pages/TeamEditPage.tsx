/**
 * 队伍编辑页（对齐 Flutter TeamEditPage · 网页版）
 *
 * 结构（对齐 Flutter）：
 * - 顶栏：返回 + 阵容码导入复制 + 保存/取消
 * - 模式横幅（私有阵容 · 保存在本地，仅自己可见；公开阵容，轻量视图）+ 保存提示：本地阵容请使用真实加点以便对战计算；分享到社区时，个体值将按所选加点自动加满
 * - 名称输入
 * - 6 槽位横向（2026-11-02 用户口径：小头像拖动换位；点击只切换查看配置；更换/移除在配置卡右上角；
 *   空槽点击弹图鉴选精灵；小头像不再挂叉叉、长按不再触发替换）
 * - 共鸣魔法选择
 * - 阵容分析区（攻向分布/弱点/易被克制/抵抗面/打击面）+ 队友推荐（未知 6 时）
 * - 选中槽位行内编辑面板（2026-11-21 用户口径改版）：
 *   宽屏 expanded（≥840）= 双列同显无 tab——左列「资质」（血脉下拉+性格+个体值）、右列「技能」（4 槽）；
 *   窄窗 = 2 tab（血脉并入资质 tab 顶部，原「血脉」独立 tab 仅一个下拉，合并后少一次切换）。
 *   技能（72×84 竖卡槽位 + 底部技能池浮层 SkillPoolSheet + 定位标签规则面板 PositionRuleSheet）；
 *   咕噜球常驻编辑区外（任何形态下都可见）；「使用已有配置」入口已移至选精灵弹层工具行（petBuildStore 独立配置复制进队伍）
 * - 标签 + 描述 + 保存
 *
 * 数据：teamStore + petCatalog + skillCatalog + typeChartCatalog + petBuildStore
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens） */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBreadcrumbTitle } from '../hooks/useBreadcrumbTitle';
import { useParams, useNavigate, useLocation, useSearchParams, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Lock, Maximize2 } from 'lucide-react';
import {
  colors,
  spacing,
  typography,
  HarmonyCard,
  TagEditor,
  Dropdown,
  SkillIcon,
  getTypeColor,
  getTypeName,
  Modal,
  TypeIcon,
  allElementTypes,
  borderRadius,
  tint,
  useToast,
  useNavigationGuard,
  useResponsive,
  peekPanel,
  shadows,
  type TermGlossaryEntry,
} from '@loyshowdown/shared-ui';
import {
  loadTeams,
  saveTeam,
  createTeam,
  clearTeamDraft,
  loadTeamDraft,
  saveTeamDraft,
  loadTeamEditDraft,
  saveTeamEditDraft,
  clearTeamEditDraft,
  consumeScanHandoff,
  NATURES,
  type Team,
  type TeamSlot,
} from '../data/teamStore';
import { useAuthStore } from '../stores/authStore';
import { useCounterCommentaryStore } from '../stores/counterCommentaryStore';
import { buildCounterCommentary } from '../core/counterCommentary';
import {
  buildTeamSnapshotJson,
  publishLineup,
  updatePublishedLineup,
} from '../api/teamSync';
import { MAGIC_NAME_TO_ID } from '../core/lineupCodeCore';
// ADR-048 F-3：运营埋点（`team_edit_save` 为北极星核心动作 A）。
import { trackEvent } from '../service/eventTracker';
import { TrackEvents } from '../analytics/trackEvents.generated';
import { autoSyncTeamsAfterLocalChange } from '../service/teamAutoSync';
import { chainFinalFamilies, chainKeyOf, loadPetCatalog, petAvatarUrl, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { resolveBoxPetTarget } from '../data/petBoxSource';
import { natureToStats } from '../core/natureLookup';
import { BoxSelectionDialog } from '../components/petSelection/BoxSelectionDialog';
import type { PetBoxPet } from '../api/petBox';
import { useAiAssistantStore } from '../stores/aiAssistantStore';
import { loadSkillCatalog, skillIconUrl, type SkillEntry } from '../data/skillCatalog';
import { loadTermGlossaryEntries } from '../data/termGlossary';
import { seedDataSource, type ResonanceMagicData, type TrainingReferenceData } from '../data/seedDataSource';
import { loadTypeChart, type TypeChart } from '../data/typeChartCatalog';
import { loadBuilds, type PetBuild as StoredBuild } from '../data/petBuildStore';
import { ballLabelOf } from '../data/petBuildBalls';
import {
  importLineupCode,
  exportLineupCode,
  realignGameSkillIds,
  buildSlotsFromImportResult,
  type LineupImportResult,
  type LineupImportAsk,
} from '../data/lineupCodeService';
import { teamCoverage, teamWeaknessCounts, recommendOne, effectiveStatsOf, ALL_TYPES, rankCoverageGapTypes } from '../core/teamAnalysis';
import {
  PET_POPULATION_STATS,
  analyzePetPosition,
  analyzeTeamPositions,
  type PositionPetInput,
  type PetPositionResult,
} from '../core/petPosition';
import { type AnalysisMember, POSITION_LABEL_KEY, ROLE_LABEL_KEY, RULE_KEY, MARK_CLEAR_LABEL_KEY } from '../components/teamEdit/TeamAnalysisCard';
import { TeamSlotCardGrid } from '../components/teamEdit/TeamSlotCardGrid';
import { TransmissionPreviewSection } from '../components/transmission/TransmissionPreviewSection';
import { MembersToggleButton } from '../components/teamEdit/MembersToggleButton';
import { useSlotCardsExpanded } from '../hooks/useSlotCardsExpanded';
import { TeamMagicRow, type TeamMagicRowHandle } from '../components/teamEdit/TeamMagicRow';
import { TeamCheckSection, type TeamCheckSectionHandle } from '../components/teamEdit/TeamCheckSection';
import { buildTeamCheckCards } from '../core/teamCheckViewModel';
import { computeLineupAnalysisSnapshot, useTeamLineupAnalysis } from '../components/teamEdit/useTeamLineupAnalysis';
import { type RecommendedBuild } from '../components/teamEdit/TeammateRecommendationCard';
import { initTeamAdvisor, isTeamAdvisorReady, suggestTeamEdit, type EditProposal } from '../wasm/teamAdvisor';
import { SkillDetailPopup, skillToDetailData, type SkillDetailData } from '../components/teamEdit/SkillDetailPopup';
import { NatureStatSelector, isHpBoostingNature } from '../components/NatureStatSelector';
import { SkillPoolSheet } from '../components/editor/SkillPoolSheet';
import { SkillSearchDialog } from '../components/editor/SkillSearchDialog';
import { revokeMappingCorrections, submitMappingCorrections, type MappingCorrection } from '../api/mappingCorrections';
import { PositionRuleSheet, type PositionRuleInfo } from '../components/editor/PositionRuleSheet';
import { BloodlineSelect } from '../components/editor/BloodlineSelect';
import { BallTypeSelect } from '../components/editor/BallTypeSelect';
import i18n from '../i18n';
import MarkdownEditor from '../components/MarkdownEditor';
import { IvEditor } from '../components/teamEdit/IvEditor';
import { LineupShareModal } from '../components/share/LineupShareModal';
import { LineupAnalysisModal } from '../components/teamEdit/analysis/LineupAnalysisModal';
import { AdvisorFloatBall } from '../components/teamEdit/AdvisorFloatBall';
import { CounterPickCard } from '../components/teamEdit/CounterPickCard';
import { TeamGamescriptCard } from '../components/teamEdit/TeamGamescriptCard';
import {
  deriveThreats,
  suggestCounterPickV2,
  type ThreatV2,
  type CandidateV2,
  type SkillLite,
  type CounterPickV2Op,
} from '../wasm/teamAdvisor';
import { familyByName, onThreatCatalogReady, prefetchThreatPool, threatPool } from '../services/offenderCatalog';
import { usageWeights } from '../services/popularOffenders';
import { petBuildsApi } from '../api/analytics';
import { topUsageAttackSkills, wikiBuildHints } from '../data/trainingReference';
import type { AskContextPayload, AiTeamProposalView } from '../api/aiAssistant';
import { PetSelectionDialog } from '../components/petSelection/PetSelectionDialog';
import { BuildSelectionDialog } from '../components/petSelection/BuildSelectionDialog';
import { copyToClipboard } from '../utils/clipboard';
import { ackHintForSession, dismissHintForever, isHintDismissed, IV_TIP_KEY, MODE_GUIDE_KEY } from '../core/uiHints';
import { mdToDeltaJson } from '../utils/mdToDelta';
import { useSortableDrag } from '../hooks/useSortableDrag';
import type { IvStat, SlotIvs } from '../data/teamStore';
import { natureStorageString, wikiRecommendationPriors, type RecommendationPriors } from '../data/trainingReference';

/* 槽位小头像已由 `components/teamEdit/TeamSlotCard` 内联（ADR-380 卡片化）；原 SlotPetAvatar 移除。 */

/* 选精灵弹层：已抽为共享组件 components/petSelection/PetSelectionDialog.tsx（L2-011 组件复用） */

/**
 * 随机精灵「指定属性」二级选择弹层（对齐 Android RandomPetTypeSheet）：
 * 选精灵弹层点「随机精灵」→ 本弹层（18 系属性 chips + 「不指定属性」）→ 点「确定」入槽。
 * randomType 为英文枚举名（shared-ui allElementTypes，与阵容码 unit_type 编解码 round-trip）；
 * null = 不指定属性（纯随机）。
 */
function RandomTypePickerModal({
  onConfirm,
  onClose,
}: {
  /** 确认回调（randomType：选中属性英文名；null = 不指定属性） */
  onConfirm: (randomType: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<string | null>(null);


  return (
    <div
      data-testid="random_type_picker"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.4)', // @theme-fixed: 弹层遮罩（固定不透明度，不随主题）
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 210,
        padding: spacing.lg,
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 520,
          background: colors.surface,
          borderRadius: borderRadius.xl,
          padding: spacing.md,
        }}
      >
        <div style={{ fontSize: 16, fontWeight: 700, color: colors.text, marginBottom: 2 }}>
          {t('team_edit_random_type_title')}
        </div>
        <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: spacing.md }}>
          {t('team_edit_random_type_desc')}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {/* 「不指定属性」：纯随机位（阵容码 unit_type=0 哨兵语义） */}
          <button
            onClick={() => setSelected(null)}
            style={{
              padding: '6px 12px',
              borderRadius: borderRadius.round,
              border: selected === null ? `1.5px solid ${colors.primary}` : `1px solid ${colors.border}`,
              background: selected === null ? colors.primarySoft : colors.surface,
              color: selected === null ? colors.primary : colors.textSecondary,
              fontWeight: selected === null ? 600 : 400,
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            {t('team_edit_no_type_specified')}
          </button>
          {allElementTypes.map((type) => {
            const info = getTypeColor(type);
            const active = selected === type;
            return (
              <button
                key={type}
                onClick={() => setSelected(type)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 12px',
                  borderRadius: borderRadius.round,
                  border: active ? `1.5px solid ${colors.primary}` : `1px solid ${colors.border}`,
                  background: active ? colors.primarySoft : colors.surface,
                  color: active ? colors.primary : info.color,
                  fontWeight: active ? 600 : 400,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                <TypeIcon type={type} size={16} />
                {info.label}
              </button>
            );
          })}
        </div>

        <button
          data-testid="random_type_confirm"
          onClick={() => onConfirm(selected)}
          style={{
            width: '100%',
            marginTop: spacing.md,
            padding: '12px 0',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primary,
            color: colors.onPrimary,
            fontSize: 15,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {t('confirm')}
        </button>
      </div>
    </div>
  );
}

/** 「不再提示」标记的读写全部走 `core/uiHints`（2026-11-21 改版）：
 *  - 勾选后确认 → 账号级持久化（服务端 /settings/ui-hints + localStorage 镜像）；
 *  - 未勾选确认 → 只在当前会话内抑制，下次启动仍会弹（不落任何持久化标记）。
 *  镜像键沿用改造前的 v1 键，老用户历史「已读」不回归。 */

/** 公开发布描述最低字数（ADR-368 D5 / 用户 2026-11-20：公开内容至少能讲清核心打法/技巧/应对） */
const MIN_PUBLIC_DESC_CHARS = 20;

/** 描述纯文本字数：去掉 Markdown 标记与空白，避免用符号凑字数。 */
function descriptionCharCount(description: string): number {
  return description
    .replace(/```[\s\S]*?```/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#*_>`~\-|]/g, '')
    .replace(/\s+/g, '')
    .length;
}

/** 队伍编辑页 */
/** 可写布尔 ref（React 19 的 RefObject.current 已可变；显式结构类型避免 @types 版本差异） */
type BooleanRef = { current: boolean };

/**
 * 视图 props（由加载器 `TeamEditPage` 注入）。
 *
 * ⚠️ `team` 为**非空契约**：加载器只在取到队伍后才挂载本视图，故本组件内不存在
 * 「首帧无数据 → 异步取到后第二帧」这条 hook 数量变化的路径（React #310 根因，见下方组件注释）。
 */
interface TeamEditViewProps {
  team: Team;
  setTeam: React.Dispatch<React.SetStateAction<Team | null>>;
  /** 本地队伍列表（自动命名编号 + 保存后回写） */
  teams: Team[];
  setTeams: React.Dispatch<React.SetStateAction<Team[]>>;
  families: PetFamily[];
  skills: SkillEntry[];
  terms: TermGlossaryEntry[];
  magics: ResonanceMagicData[];
  chart: TypeChart;
  storedBuilds: StoredBuild[];
  isSharedMode: boolean;
  setIsSharedMode: React.Dispatch<React.SetStateAction<boolean>>;
  /** 保存成功标记（加载器持有：草稿持久化 effect 与退出结算共用同一 ref） */
  savedRef: BooleanRef;
  isNew: boolean;
  teamId: string | undefined;
  /**
   * 扫码导入的完整解析结果（2026-10-27）：非空时挂载后按一次 `applyImportPreview` 落槽，
   * 让扫码与粘贴共用同一条修正闭环（警告 / 缺失补选 / 错配询问 / 撤销自动票）。
   */
  scanImport?: LineupImportResult | null;
  /** 扫码原图缩略 dataURL（修正向导顶部展示，对照原图逐条核对；无图 = null） */
  scanSourceImage?: string | null;
}

/** 6 精灵槽的固定槽位 id（位置不变，换位只改槽内精灵；ADR-386 共享拖拽原语） */
const SLOT_KEYS = ['slot-0', 'slot-1', 'slot-2', 'slot-3', 'slot-4', 'slot-5'] as const;
/** 4 技能槽的固定槽位 id（同上） */
const SKILL_KEYS = ['skill-0', 'skill-1', 'skill-2', 'skill-3'] as const;

/**
 * 阵容编辑视图（`team` 非空）。
 *
 * **为什么必须拆成「加载器 + 视图」两个组件（结构性约束，勿合并回单组件）**：
 * 单组件时 `if (!team)` 早退会落在 hook 之后——首帧 `team=null` 早退（N 个 hook），
 * effect 异步取到队伍后第二帧越过早退（N+16 个 hook），React 抛 #310
 * 「Rendered more hooks than during the previous render」→ 路由 ErrorBoundary 白屏。
 * 该缺陷 2026-09-10 修过一次（useNavigationGuard），2026-09-16 / 09-19 又被新增 hook
 * 重新引入两次（AI 引擎初始化 effect、触摸拖拽 hook），故改为硬边界：
 * **加载器只做数据加载 + 空态早退（早退前不遗漏、早退后不声明任何 hook）；编辑态一律下沉本视图。**
 */
function TeamEditView({
  team,
  setTeam,
  teams,
  setTeams,
  families,
  skills,
  terms,
  magics,
  chart,
  storedBuilds,
  isSharedMode,
  setIsSharedMode,
  savedRef,
  isNew,
  teamId,
  scanImport,
  scanSourceImage,
}: TeamEditViewProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  /** 个体值加点说明弹窗（未落账号级「不再提示」标记时展示；首帧判定，避免先渲染再弹出的闪烁）。
   *  2026-11-21 改版：勾选框默认不勾；勾选 +「我知道了」才永久关闭（账号级），
   *  未勾选只在本会话内不再弹。 */
  const [ivTipOpen, setIvTipOpen] = useState(() => !isHintDismissed(IV_TIP_KEY));
  /** IV 弹窗内「不再提示」勾选（默认不勾；只有勾选后确认才落标记） */
  const [ivTipDontShow, setIvTipDontShow] = useState(false);

  /** 关闭个体值加点说明（点按钮或点遮罩）：勾选 → 账号级永久关闭；未勾选 → 仅本会话抑制 */
  const dismissIvTip = () => {
    if (ivTipDontShow) dismissHintForever(IV_TIP_KEY);
    else ackHintForSession(IV_TIP_KEY);
    setIvTipDontShow(false);
    setIvTipOpen(false);
  };
  /** 公开/私有切换引导弹窗（2026-11-20）：点击模式横幅且未落「不再提示」标记时弹出 */
  const [modeGuideOpen, setModeGuideOpen] = useState(false);
  /** 引导弹窗内「不再提示」勾选（默认不勾；勾选后确认才落账号级标记，取消不落） */
  const [modeGuideDontShow, setModeGuideDontShow] = useState(false);
  /** 随机精灵「指定属性」二级弹层（选精灵面板点「随机精灵」后弹出） */
  const [pickingRandomType, setPickingRandomType] = useState(false);
  /** 6 槽位容器（ADR-386：共享拖拽原语按固定槽位几何判落点） */
  const slotsRowRef = useRef<HTMLDivElement | null>(null);
  /** 精灵槽拖拽（桌面鼠标 / 触摸同源；横向激活保留纵向滚动；松手才换位） */
  const slotDrag = useSortableDrag({
    ids: SLOT_KEYS,
    containerRef: slotsRowRef,
    onReorder: (from, to) => reorderSlots(from, to),
    canDrag: (i) => (team.slots[i]?.pet ?? null) != null || team.slots[i]?.slotType === 'random',
    activationAxis: 'x',
    touchLongPressMs: 0,
    commit: 'drop',
  });
  /** 技能详情浮窗（null = 不显示） */
  const [detailSkill, setDetailSkill] = useState<SkillDetailData | null>(null);
  /** 队伍检查浮层（选中精灵时收起，互斥） */
  const checkSectionRef = useRef<TeamCheckSectionHandle | null>(null);
  /** 共鸣魔法菜单（打开时收起编辑器；点精灵/检查时关闭，单层互斥） */
  const magicRowRef = useRef<TeamMagicRowHandle | null>(null);
  /** 卡片技能图标悬停：移出后延迟清除顶部技能详情窗 */
  const cardSkillHoverTimer = useRef<number | null>(null);
  /** 当前由卡片悬停打开的技能名（延迟清除只清自己，不误清编辑面板打开的详情） */
  const cardSkillHoverName = useRef<string | null>(null);
  /** 技能选择浮层（底部半屏共享组件；点击空技能槽打开，仅关闭钮可关，对齐 Flutter onSkillPanelOpen） */
  const [skillPanelOpen, setSkillPanelOpen] = useState(false);
  /** 定位规则底部面板（点击定位标签弹出，对齐 Flutter showPositionRuleSheet） */
  const [ruleSheet, setRuleSheet] = useState<PositionRuleInfo | null>(null);
  /**
   * 「换一个」已排除**条目** id（队友推荐；条目级 = 仅排除被否掉的那一条候选，
   * 区别于「已上阵同链」的链级排除）
   */
  const [excludedEntryIds, setExcludedEntryIds] = useState<Set<number>>(new Set());
  /** AI 完善提案（ADR-040 · 引擎就绪时可用；null = 未生成 / 引擎不可用） */
  const [aiProposal, setAiProposal] = useState<EditProposal | null>(null);
  /** AI 提案「换一个」已排除家族 id */
  const [aiRotateIds, setAiRotateIds] = useState<number[]>([]);
  /** 威胁图鉴池就绪信号（v2.0 derive_threats 数据面） */
  const [threatCatalogReady, setThreatCatalogReady] = useState(false);
  /** v2 反制推荐「换一个」排除集（family_id） */
  const [v2RotateIds, setV2RotateIds] = useState<Set<number>>(new Set());
  /** 使用已有配置弹窗 */
  const [buildPickerOpen, setBuildPickerOpen] = useState(false);
  // 从盒子选择（ADR-301，2026-11-07）：选精灵弹层工具行入口 → 二级 BoxSelectionDialog
  const [boxPickerOpen, setBoxPickerOpen] = useState(false);
  /** 编辑面板 tab（资质/技能；2026-11-21 用户口径：血脉并入资质 tab，原「血脉」独立 tab 撤销。
   *  仅窄窗（<840，非 expanded）渲染 tab 切换；宽屏 expanded 双列同显无 tab（见下方编辑区 JSX）。
   *  默认资质 tab：选精灵/换形态/应用配置后回到资质（血脉在资质 tab 顶部，原「先配血脉」的
   *  引导语义由合并后的 tab 内区块顺序承担：血脉→性格→个体值）。 */
  const [editTab, setEditTab] = useState<'qualification' | 'skill'>('qualification');
  /** 窗口档位（tokens.breakpoints 600/840；expanded=桌面/平板横屏）。宽屏编辑面板双列同显。 */
  const { isDesktop } = useResponsive();
  // ── A9 导入预览 / A14 发布对话框 ──
  /** 阵容码导入粘贴对话框（出输入框粘贴为主路径，读取剪贴板仅快捷路径，2026-09-24 用户拍板） */
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  /** 粘贴框文本 */
  const [importText, setImportText] = useState('');
  /** 阵容码导入预览（null = 关闭；确认后 applyImportPreview 填槽） */
  const [importPreview, setImportPreview] = useState<LineupImportResult | null>(null);
  /** 导入警告逐条弹窗（对齐 Flutter _showImportWarnings AlertDialog；替代单条 toast 塞不下多条警告） */
  const [importWarnings, setImportWarnings] = useState<string[] | null>(null);
  /** 扫码原图放大查看（修正向导内缩略图点击展开；2026-10-27） */
  const [importImageOpen, setImportImageOpen] = useState(false);
  // ADR-057 映射手动更正：结构化缺失（导入警告 Modal 的补选入口数据源）+ 待上报队列
  // slotViews：解码槽位视图（6 头像队列 + 每精灵技能槽名顺序），弹窗上下文展示真相源
  const [importMissing, setImportMissing] = useState<{
    pets: LineupImportResult['missingPets'];
    skills: LineupImportResult['missingSkills'];
    slotViews: LineupImportResult['slotViews'];
  } | null>(null);
  const [pickingCorrectionPet, setPickingCorrectionPet] = useState(false);
  const [correctionSkillTarget, setCorrectionSkillTarget] = useState<LineupImportResult['missingSkills'][number] | null>(null);
  // 2026-09-28 向导式逐条修正：cursor=当前呈现的缺失项下标；total=本次导入的缺失总数（进度分母固定）；
  // correctionPetTarget=正在补选的精灵缺失项（多精灵缺失时定位到当前条，落槽按其 petIndex）
  const [missingCursor, setMissingCursor] = useState(0);
  const [missingTotal, setMissingTotal] = useState(0);
  const [correctionPetTarget, setCorrectionPetTarget] = useState<LineupImportResult['missingPets'][number] | null>(null);
  const [pendingCorrections, setPendingCorrections] = useState<MappingCorrection[]>([]);
  /**
   * ADR-066 D4 冲突/错配询问项（导入后弹出；三选一：保持映射 / 采用备注 / 手动指定）。
   * 与「缺失补选」并列不同：缺失是 id 与名都没救回来，询问是**已救回来但存在分歧**。
   */
  const [importAsks, setImportAsks] = useState<LineupImportAsk[] | null>(null);
  /** ADR-066 D1/D2 本次导入自动落的票键（撤销入口按 (type, game_id) 寻址） */
  const [autoVoteKeys, setAutoVoteKeys] = useState<Array<{ correction_type: 'pet' | 'skill'; game_id: number }>>([]);
  /** 「手动指定」目标：正在为哪条询问项挑目标（复用既有补选弹层） */
  const [askManualTarget, setAskManualTarget] = useState<LineupImportAsk | null>(null);
  /** 导入阵容码短哈希（补选上报追溯用；ref 避免跨渲染周期闭包过期） */
  const importLineupHashRef = useRef<string | null>(null);
  /** 发布确认对话框（公开模式点「发布」弹出） */
  const [publishConfirmOpen, setPublishConfirmOpen] = useState(false);
  /** 未登录引导对话框（发布公开阵容前置门禁） */
  const [loginGuideOpen, setLoginGuideOpen] = useState(false);
  /** 保存/发布进行中（对齐 Flutter _saving：按钮禁用 + loading，防重复提交） */
  const [saving, setSaving] = useState(false);
  /** 描述全屏编辑器（对齐 Flutter _FullScreenDescriptionEditor，#30） */
  const [descFullOpen, setDescFullOpen] = useState(false);
  /** 保存前校验确认（未配魔法/缺技能；「否」高亮引导返回修正，对齐 Flutter _showValidationConfirmDialog，#38） */
  const [validationConfirm, setValidationConfirm] = useState<string | null>(null);
  /** 分享预览弹层（T8：Canvas 分享图 + 二维码，对齐 Flutter LineupSharePage） */
  const [shareModalOpen, setShareModalOpen] = useState(false);
  /** 配队分析报告（ADR-368：整队打法 + 字段级建议） */
  const [lineupAnalysisOpen, setLineupAnalysisOpen] = useState(false);
  /** 赛前对位：选中的敌方队伍（本地已保存队伍；空 = 只做配队分析） */
  const [lineupOpponentId, setLineupOpponentId] = useState('');
  const account = useAuthStore((s) => s.account);
  /** 当前选中魔法对象（全量查找：未上线历史 id 也能回显名称/图标） */
  const currentMagic = team?.magicId != null ? magics.find((m) => m.item_id === team.magicId) ?? null : null;

  // 「导入阵容码」入口深链（/teams/new?import=1，对齐 Flutter _navigateToEditWithClipboard：
  // 列表页导入按钮跳入后自动弹出粘贴导入对话框，仅一次，触发即清参）
  const [searchParams, setSearchParams] = useSearchParams();
  const autoImportDoneRef = useRef(false);
  useEffect(() => {
    if (!isNew || searchParams.get('import') !== '1' || autoImportDoneRef.current) return;
    autoImportDoneRef.current = true;
    setSearchParams({}, { replace: true });
    openImportDialog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNew, searchParams]);

  // 浏览器返回守卫（对齐 Flutter team_edit_page.dart PopScope）：页内返回 Link/取消按钮走
  // exitToParty 自带草稿语义不受影响；系统返回此前绕过草稿逻辑直接丢编辑内容，此处补齐。
  // 保存中放行，对齐 Flutter canPop: _saving。
  // N8 原注释（守卫曾须上移到 `if (!team)` 早退之前以规避 React#310）：本视图由加载器保证
  // team 非空（加载阶段根本不挂载本组件），故 `when` 只看 saving——hook 顺序约束改由
  // 「加载器 / 视图」结构承担，不再依赖调用位置（见组件头注释）。
  useNavigationGuard({
    when: !saving,
    onBlocked: ({ confirmLeave }) => {
      settleDraftOnExit();
      confirmLeave();
    },
  });

  // ── 派生状态（hooks 必须在 return 之前，无条件调用）──
  const selectedSlot: TeamSlot | undefined =
    team && selectedIndex != null ? team.slots[selectedIndex] : undefined;
  const slotFamily = selectedSlot?.pet
    ? families.find((f) => f.id === selectedSlot.pet!.familyId)
    : null;
  /** 当前槽位实际形态（formId 缺省 = 主形态） */
  const slotForm: PetFormEntry | null = (() => {
    if (!slotFamily) return null;
    const pid = selectedSlot?.pet;
    if (pid?.formId != null) {
      const f = slotFamily.forms.find((ff) => ff.formId === pid.formId);
      if (f) return f;
    }
    return slotFamily.mainForm;
  })();
  /** 可选形态（排除首领形态/leader） */
  const selectableForms: PetFormEntry[] = slotFamily
    ? slotFamily.forms.filter((f) => f.formType !== 'leader')
    : [];
  /** 当前形态技能池（含学习方式；全部/基础/技能石/血脉筛选由 SkillPoolSheet 内部承担） */
  const slotSkillPool = useMemo(() => {
    if (!slotForm || skills.length === 0) return [];
    const skillMap = new Map(skills.map((s) => [s.id, s]));
    const list: Array<{ skill: SkillEntry; method: string }> = [];
    for (const link of slotForm.skills) {
      const skill = skillMap.get(link.skillId);
      if (skill) list.push({ skill, method: link.learnMethod });
    }
    return list;
  }, [slotForm, skills]);

  const skillMapMemo = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);
  /** 游戏技能 ID → 本地技能（从盒子预填技能用，ADR-301；键空间与阵容码 game_skill_id 一致） */
  const skillByGameIdMemo = useMemo(() => new Map(skills.map((s) => [s.gameSkillId, s])), [skills]);
  /** familyId → 家族（槽位头像形态级精确解析用；目录未加载时槽位退回已存 iconUrl） */
  /** 槽位存的 `pet.familyId` 是**图鉴条目 id**，链级判定需回查目录取链键（见 chainKeyOf） */
  const chainKeyByEntryId = useMemo(
    () => new Map(families.map((f) => [f.id, chainKeyOf(f)])),
    [families],
  );
  /** 链键 → 同链全部条目 id（AI 提案排除集按链展开用；目录未就绪时单条目兜底） */
  const entryIdsByChainKey = useMemo(() => {
    const m = new Map<string, number[]>();
    for (const f of families) {
      const key = chainKeyOf(f);
      const list = m.get(key);
      if (list) list.push(f.id);
      else m.set(key, [f.id]);
    }
    return m;
  }, [families]);
  /** 条目 id → 链键（目录查不到该条目时退化为条目自身，与 chainKeyOf 的无链口径一致） */
  const chainKeyOfEntryId = useCallback(
    (entryId: number): string => chainKeyByEntryId.get(entryId) ?? `entry:${entryId}`,
    [chainKeyByEntryId],
  );

  /**
   * 定位分析输入（与 team.slots 等长；空槽/目录缺失 = null）。
   * 卡片需要「每槽」定位标签，不能再用过滤后的紧凑数组按下标硬对（空槽会把下标错位）。
   */
  const positionInputsBySlot = useMemo<Array<PositionPetInput | null>>(() => {
    if (!team) return [];
    const byFamily = new Map(families.map((f) => [f.id, f]));
    return team.slots.map((s) => {
      if (!s.pet) return null;
      const family = byFamily.get(s.pet.familyId);
      if (!family) return null;
      const form = family.forms.find((f) => f.formId === s.pet!.formId) ?? family.mainForm;
      const petSkills = s.pet.skills.map((sid) => skillMapMemo.get(sid)).filter((x): x is SkillEntry => Boolean(x));
      return {
        petName: family.name,
        baseStats: form.baseStats,
        types: [form.primaryType, form.secondaryType].filter((t): t is string => Boolean(t)),
        skills: petSkills,
        traitName: form.trait?.name ?? null,
        traitDescription: form.trait?.description ?? null,
        // 容器特性（契约的形状 / 稀兽花宝）按实际配置的效果条目推导标签（对齐 Android PositionAnalysisInput）
        isEffectContainer: form.trait?.isEffectContainer ?? false,
        traitEffects: form.trait?.effects ?? [],
        bloodlineType: s.pet.bloodline?.startsWith('type:') ? s.pet.bloodline.slice(5) : null,
        ballLabel: s.pet.ballType ? ballLabelOf(t, s.pet.ballType) : null,
      } satisfies PositionPetInput;
    });
  }, [team, families, skillMapMemo, t]);

  /** 队伍定位分析上下文（过滤空槽；`analyzePetPosition` 的队伍上下文口径不变） */
  const positionInputs = useMemo(
    () => positionInputsBySlot.filter((x): x is PositionPetInput => Boolean(x)),
    [positionInputsBySlot],
  );

  /** 每槽定位结果（与 team.slots 等长；空槽 null）——卡面「全部定位标签」消费 */
  const slotPositions = useMemo<Array<PetPositionResult | null>>(
    () => positionInputsBySlot.map((input) => (input && chart ? analyzePetPosition(input, chart, positionInputs, PET_POPULATION_STATS) : null)),
    [positionInputsBySlot, positionInputs, chart],
  );

  /** 队伍定位聚合（阵容分析「精灵定位」板块） */
  const teamPositionSummary = useMemo(
    () => analyzeTeamPositions(positionInputs, chart, PET_POPULATION_STATS),
    [positionInputs, chart],
  );

  /** 当前选中槽位的定位分析（含队伍上下文，联攻联防判定） */
  const slotPosition: PetPositionResult | null = useMemo(() => {
    if (selectedIndex == null || positionInputs.length === 0) return null;
    const self = positionInputsBySlot[selectedIndex];
    if (!self) return null;
    return analyzePetPosition(self, chart, positionInputs, PET_POPULATION_STATS);
  }, [selectedIndex, positionInputsBySlot, positionInputs, chart]);

  /** 阵容分析成员（槽位精灵属性 + 技能维度，供分析卡消费） */
  const analysisMembers = useMemo<AnalysisMember[]>(() => {
    if (!team) return [];
    const byFamily = new Map(families.map((f) => [f.id, f]));
    const result: AnalysisMember[] = [];
    for (const s of team.slots) {
      if (!s.pet) continue;
      const family = byFamily.get(s.pet.familyId);
      if (!family) continue;
      /* 双属性/形态按槽位实际形态取（旧实现取 mainForm，多形态精灵会串属性） */
      const form = family.forms.find((f) => f.formId === s.pet!.formId) ?? family.mainForm;
      const types = [form.primaryType, form.secondaryType].filter((t): t is string => Boolean(t));
      const skillCategories: string[] = [];
      const skillTypes: string[] = [];
      for (const sid of s.pet.skills) {
        const skill = skillMapMemo.get(sid);
        if (!skill) continue;
        skillCategories.push(skill.category);
        skillTypes.push(skill.type);
      }
      result.push({ name: s.pet.name, types, skillCategories, skillTypes });
    }
    return result;
  }, [team, families, skillMapMemo]);


  /** wiki「培养参考」使用率数据（ADR-093 中间层；'loading'=拉取中，null=无文件/加载失败）。
   *  只做对手假设/推荐参考，禁止回填用户槽位养成（CORR-LINEUP-003）。
   *
   *  排序约束（2026-10-17 修复）：**必须声明在下方 `recommendation` useMemo 之前**。
   *  该 memo 工厂在渲染期同步执行（deps 变化即重算），若 state 声明在其后，
   *  工厂读到的是尚未初始化的 const 绑定（TDZ）→ 打包态报
   *  "Cannot access 'xx' before initialization" → 路由 ErrorBoundary 白屏。
   *  用户反馈触发路径：选精灵带入使队伍 1~5 只 → 推荐 memo 穿过早退守卫开始计算 → 崩。 */
  const [trainingRef, setTrainingRef] = useState<TrainingReferenceData | null | 'loading'>('loading');
  useEffect(() => {
    let cancelled = false;
    void seedDataSource.loadTrainingReference()
      .then((d) => { if (!cancelled) setTrainingRef(d); })
      .catch(() => { if (!cancelled) setTrainingRef(null); });
    return () => { cancelled = true; };
  }, []);

  /** 队友推荐（未满 6 只时，补打击面；「换一个」排除集触发重算）
   *  返回候选 + 推荐配置（性格/IV/血）：支持多词、模糊搜索（精灵 / 特性 / 技能）+ 有效种族值（对齐 Flutter TeammateRecommendation） */
  const recommendation = useMemo<{
    rec: NonNullable<ReturnType<typeof recommendOne>>;
    recommendedBuild: RecommendedBuild;
    effectiveStats: number;
    skills: number[];
  } | null>(() => {
    if (!team) return null;
    // 有效成员 = 普通精灵位 + 随机精灵位（随机位计入「已满6」判断，避免满队仍推荐）
    const filled = team.slots.filter((s) => s.pet || s.slotType === 'random');
    if (filled.length === 0 || filled.length >= 6 || families.length === 0 || skills.length === 0) return null;
    const coverage = teamCoverage(chart, analysisMembers.flatMap((m) => m.skillTypes));
    const uncovered = new Set<string>();
    for (const t of ALL_TYPES) {
      if (!coverage.covered.has(t)) uncovered.add(t);
    }
    // 同链排除（2026-09-21 修复）：按进化链键去重，而非图鉴条目 id——否则队里已有
    // 花衣蝶时仍会推荐同链的小草虫 / 草衣虫（对齐 Flutter/Android 的链级排除）
    const excludeChainKeys = new Set(filled.filter((s) => s.pet).map((s) => chainKeyOfEntryId(s.pet!.familyId)));
    const rec = recommendOne({
      chart,
      uncovered,
      candidatePool: families,
      excludeChainKeys,
      skillMap: skillMapMemo,
      excludedEntryIds,
    });
    if (!rec) return null;
    const config = buildRecommendedConfig(rec.family, skillMapMemo, rec.family.mainForm,
      wikiRecommendationPriors(trainingRef === 'loading' ? null : trainingRef, rec.family.mainForm));
    return { rec, ...config };
  }, [team, families, skills, chart, analysisMembers, excludedEntryIds, skillMapMemo, chainKeyOfEntryId, trainingRef]);

  const slot = team.slots[selectedIndex ?? -1];

  /** 更新队伍（局部） */
  const patchTeam = (patch: Partial<Team>) => {
    setTeam((t) => (t ? { ...t, ...patch, updatedAt: Date.now() } : t));
  };

  /** 选精灵填入槽位（含同家族校验）。
   *
   *  养成交接口径（2026-09-24 用户拍板）：图鉴直填**只落形态**（familyId/name/iconUrl/formId），
   *  性格 / 个体值 / 血脉 / 技能**四项均不预置**，由用户在编辑面板自行配置
   *  （对齐 Android `TeamEditViewModel.assignPetToSlot` —— 该端同样只写 petFormId）。
   *  历史：5B-1 曾在此调 `buildRecommendedConfig` 预填四项、注释称「对齐 Flutter createDefaultPetBuild」，
   *  实为**误对齐**——参考端该工厂返回 `skillSlots: List.filled(4, null)`（技能位一律留空），
   *  会填技能的是另一条 `createRecommendedPetBuild` 推荐链路。
   *  推荐技能预填只保留在「队友推荐 / AI 提案采纳」链路（`addRecommended`），不回流本入口。 */
  /**
   * 按技能反查后选中精灵 → **该技能随精灵一并入槽**（用户 2026-11-07 需求）。
   *
   * 边界：这是用户在浮窗里显式「按技能找精灵」的结果，技能由用户选定（或来自多条件搜索里
   * **唯一匹配**的确定技能），不是编辑器臆造预置——CORR-LINEUP-003 的「四项不预置」针对
   * 图鉴直填/交接等**无意图**路径，本入口属显式意图，允许带技能（其余三项仍不预置）。
   * gameSkillIds 同步写入（ADR-065 D6 导出保真）。
   */
  const handlePickPetWithSkills = (f: PetFamily, pickedSkills: SkillEntry[]) => {
    if (selectedIndex == null) return;
    if (isSameChainConflict(f, selectedIndex)) {
      toast(t('team_edit_same_family_conflict'), 'warning');
      return;
    }
    const cap = pickedSkills.slice(0, 4);
    const nextSlots = [...team.slots];
    nextSlots[selectedIndex] = {
      slotId: team.slots[selectedIndex].slotId,
      pet: {
        familyId: f.id,
        name: f.mainForm.petName,
        iconUrl: petAvatarUrl(f.name, f.mainForm),
        formId: f.mainForm.formId,
        nature: null,
        skills: cap.map((s) => s.id),
        gameSkillIds: cap.map((s) => s.gameSkillId),
      },
      slotType: 'normal',
      randomType: null,
    };
    patchTeam({ slots: nextSlots });
    setPicking(false);
    setEditTab('qualification');
  };

  const handlePickPet = (f: PetFamily) => {
    if (selectedIndex == null) return;
    if (isSameChainConflict(f, selectedIndex)) {
      toast(t('team_edit_same_family_conflict'), 'warning');
      return;
    }
    const nextSlots = [...team.slots];
    nextSlots[selectedIndex] = {
      slotId: team.slots[selectedIndex].slotId,
      pet: {
        familyId: f.id,
        name: f.mainForm.petName,
        iconUrl: petAvatarUrl(f.name, f.mainForm),
        formId: f.mainForm.formId,
        nature: null,
        skills: [],
      },
      slotType: 'normal',
      randomType: null,
    };
    patchTeam({ slots: nextSlots });
    setPicking(false);
    // 切换精灵后重置到资质（对齐 Flutter initState 默认 tab 逻辑）
    setEditTab('qualification');
  };

  /** 设置随机精灵槽位（大师以下可携带；randomType 英文枚举名或 null=不指定属性） */
  const handleSetRandomSlot = (randomType: string | null) => {
    if (selectedIndex == null) return;
    const nextSlots = [...team.slots];
    nextSlots[selectedIndex] = {
      slotId: team.slots[selectedIndex].slotId,
      pet: null,
      slotType: 'random',
      randomType,
    };
    patchTeam({ slots: nextSlots });
    setPickingRandomType(false);
    // 随机槽位无具体精灵：不展开编辑面板（仅选中）
    setSelectedIndex(null);
  };

  /**
   * 同家族（进化链）校验——队伍内不允许同家族精灵（用户确认 2026-07-27）。
   *
   * 2026-09-21 修复：原按**图鉴条目 id** 比较（`pt.familyId === family.id`），而 Web 的
   * `PetFamily` 是单物种条目 ⇒ 只有同名物种被拦，链上低阶物种（草衣虫）可与其最终进化
   * （花衣蝶）同上阵。现按 [chainKeyOf]（链键）比较，对齐 Flutter
   * `team_edit_page.dart`（`existing.pet.familyId == selected.familyId`）与 Android
   * `TeamEditViewModel`（g2 同家族拦截 · `it.familyId == target.familyId`，二者均为链级键）。
   */
  const isSameChainConflict = (family: PetFamily, skipSlotIndex?: number): boolean => {
    const key = chainKeyOf(family);
    for (let i = 0; i < 6; i++) {
      if (i === skipSlotIndex) continue;
      const pet = team?.slots[i]?.pet;
      if (pet && chainKeyOfEntryId(pet.familyId) === key) return true;
    }
    return false;
  };

  /** 采纳队友推荐（同家族/同链校验 + 写入首个空槽） */
  const addRecommended = (r: NonNullable<typeof recommendation>) => {
    const family = r.rec.family;
    // 本次写入空槽，同链判定跨全部槽位（不跳过任何槽）
    if (isSameChainConflict(family)) {
      toast(t('team_edit_same_family_conflict'), 'warning');
      return;
    }
    const emptyIndex = team.slots.findIndex((s) => !s.pet && s.slotType !== 'random');
    if (emptyIndex < 0) return;
    const nextSlots = [...team.slots];
    nextSlots[emptyIndex] = {
      slotId: team.slots[emptyIndex].slotId,
      pet: {
        familyId: family.id,
        name: family.mainForm.petName,
        iconUrl: petAvatarUrl(family.name, family.mainForm),
        formId: family.mainForm.formId,
        nature: r.recommendedBuild.nature,
        ivs: r.recommendedBuild.ivs,
        bloodline: r.recommendedBuild.bloodline,
        skills: r.skills,
      },
      slotType: 'normal',
      randomType: null,
    };
    patchTeam({ slots: nextSlots });
    setSelectedIndex(emptyIndex);
  };

  /** 「换一个」：把该条目加入排除集，触发推荐重算 */
  const excludeRecommended = (familyId: number) => {
    setExcludedEntryIds((prev) => {
      const next = new Set(prev);
      next.add(familyId);
      return next;
    });
  };

  // ── v2 反制推荐（ADR-060 v2.0 · AD-12：伤害实证+唯一推荐+配好+理由；合并旧队友推荐/AI完善入口） ──

  /** 技能池取高威力攻击技（form 关联 → skillMap 查，威力降序截断） */
  const topAttackSkills = (form: PetFormEntry, limit: number): SkillLite[] => {
    const list: SkillLite[] = [];
    for (const link of form.skills) {
      const sk = skillMapMemo.get(link.skillId);
      if (!sk || sk.power == null || sk.power <= 0) continue;
      if (sk.category !== 'physical' && sk.category !== 'magical') continue;
      list.push({ name: sk.name, type_name: sk.type, category: sk.category, power: sk.power });
    }
    list.sort((a, b) => b.power - a.power);
    return list.slice(0, limit);
  };

  /** PVP 使用率参考攻击技（ADR-093）：无参考数据返回 null → 调用方回退图鉴威力口径 */
  const wikiTopAttackSkills = (form: PetFormEntry, limit: number): SkillLite[] | null =>
    trainingRef === 'loading' || trainingRef === null
      ? null
      : topUsageAttackSkills(form, trainingRef, skillMapMemo, limit);

  /** 对方技假设口径缓存（ADR-060 v2.1 实战携带率 → ADR-092 口径戳 → ADR-093 三档阶梯）。
   *  阶梯（禁止静默混用，L1-019）：`live` 实战主流 build（pet-builds 闸门通过）→
   *  `wiki` PVP 使用率参考（BWIKI 培养参考，第三方聚合样本）→ 未命中缓存 = `dex`
   *  图鉴最高威力假设。key=petName。share/usageCount 仅供 live 档徽章明细。 */
  const [petBuildsCache, setPetBuildsCache] = useState<Record<string, { skills: SkillLite[]; source: 'live' | 'wiki' | 'dex'; share?: number; usageCount?: number }>>({});

  /** 拉取威胁精灵的对方技口径（ADR-093 三档阶梯：live 实战 → wiki 使用率参考 →
   *  未命中回退图鉴高威力——不冒充实战口径，L1-019）。携带率闸门：总 usage≥10 且
   *  头名 share≥30% 才用实战，否则降档。 */
  const threatBuildsReady = useRef(0);
  const loadThreatBuilds = async (names: string[]) => {
    const missing = names.filter((n) => !(n in petBuildsCache));
    if (missing.length === 0) return;
    const fetched: Record<string, { skills: SkillLite[]; source: 'live' | 'wiki' | 'dex'; share?: number; usageCount?: number }> = {};
    await Promise.all(missing.map(async (name) => {
      try {
        const entries = await petBuildsApi.list(name);
        const total = entries.reduce((sum, e) => sum + e.usage_count, 0);
        const top = entries[0];
        if (total >= 10 && top && top.share >= 0.3) {
          // 实战 build #1 的技能 → SkillLite（form 关联反查 type/category/power）
          const fam = familyByName(name);
          if (fam) {
            const dex = new Map(topAttackSkills(fam.mainForm, 30).map((sk) => [sk.name, sk]));
            const live = top.skills
              .map((n) => dex.get(n))
              .filter((x): x is SkillLite => Boolean(x));
            if (live.length > 0) {
              fetched[name] = { skills: live, source: 'live', share: top.share, usageCount: total };
              return;
            }
          }
        }
      } catch {
        // 端点失败按无数据处理（降档）
      }
      // live 未命中（数据薄/端点失败）→ wiki PVP 使用率参考（ADR-093 中间层）
      if (name in fetched) return;
      const fam = familyByName(name);
      const wikiSkills = fam ? wikiTopAttackSkills(fam.mainForm, 4) : null;
      if (wikiSkills && wikiSkills.length > 0) {
        fetched[name] = { skills: wikiSkills, source: 'wiki' };
      }
    }));
    if (Object.keys(fetched).length > 0) {
      threatBuildsReady.current += 1;
      setPetBuildsCache((prev) => ({ ...prev, ...fetched }));
    }
  };

  /** 阵容感知威胁（derive_threats）→ 补六维+代表技（ThreatV2[]，供伤害实证） */
  const v2Threats: ThreatV2[] = useMemo(() => {
    if (!threatCatalogReady || analysisMembers.length === 0) return [];
    const pool = threatPool();
    if (!pool) return [];
    const weights = usageWeights();
    const weighted = weights.size > 0
      ? pool.map((x) => ({ ...x, usage_weight: weights.get(x.pet_name) ?? 0.15 }))
      : pool;
    const derived = deriveThreats({
      members: analysisMembers.map((m) => ({ defensive_types: m.types, attack_skill_types: m.skillTypes })),
      pool: weighted,
      top_n: 6,
    });
    const out: ThreatV2[] = [];
    for (const d of derived ?? []) {
      const fam = familyByName(d.pet_name);
      if (!fam) continue;
      // 代表技：实战主流 build 优先（v2.1）；无实战数据回退图鉴高威力
      const live = petBuildsCache[d.pet_name];
      out.push({
        family_id: d.family_id,
        pet_name: d.pet_name,
        defensive_types: d.defensive_types,
        stats: {
          hp: fam.mainForm.baseStats.hp,
          attack: fam.mainForm.baseStats.attack,
          magic_attack: fam.mainForm.baseStats.magicAttack,
          defense: fam.mainForm.baseStats.defense,
          magic_defense: fam.mainForm.baseStats.magicDefense,
          speed: fam.mainForm.baseStats.speed,
        },
        // 代表技阶梯（ADR-093）：live 实战 build → wiki 使用率参考 → 图鉴高威力；
        // 未命中缓存（live/wiki 均无）即第三档
        attack_skills: live?.skills ?? topAttackSkills(fam.mainForm, 4),
        // 假设配装（ADR-093 二批，2026-10-10 拍板）：wiki 众数性格 + 天分三维 →
        // 引擎对方侧实证按「常见配装」计算；无参考数据走个体0/无性格保守基准
        ...(wikiBuildHints(trainingRef === 'loading' ? null : trainingRef, fam.mainForm) ?? {}),
        // 交叉威胁透传（2026-10-06）：配队上下文「环境分析」块消费
        max_multiplier: d.max_multiplier,
        threatens: d.threatens,
        beaten_by_labels: d.beaten_by_labels,
      });
    }
    return out;
    // petBuildsCache 入依赖（2026-10-06 审计 P2-4）：实战主流 build 拉回（loadThreatBuilds
    // setPetBuildsCache）后须重算，否则代表技/伤害实证一直用图鉴高威力口径
  }, [analysisMembers, threatCatalogReady, skillMapMemo, petBuildsCache]);

  /** 实战 build 拉取（v2.1：威胁名单成型后拉一次;名字串为依赖防循环）。
   *  trainingRef 入依赖（ADR-093）：参考数据晚于首次拉取到位时，未缓存的威胁名
   *  需重跑一次才能落到 wiki 档（否则永久停在图鉴假设）。 */
  const v2ThreatNames = v2Threats.map((t) => t.pet_name).join(',');
  useEffect(() => {
    if (v2ThreatNames) void loadThreatBuilds(v2ThreatNames.split(','));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v2ThreatNames, trainingRef]);

  /** 候选池（全图鉴排除已上阵链 + 换一个排除）→ CandidateV2[] */
  const v2Candidates: CandidateV2[] = useMemo(() => {
    if (!threatCatalogReady || families.length === 0) return [];
    const occupiedChainKeys = new Set(
      team.slots
        .map((sl) => families.find((f) => f.id === sl.pet?.familyId)?.familyId ?? '')
        .filter(Boolean),
    );
    const occupiedSpecies = new Set(
      team.slots
        .map((sl) => { const fid = sl.pet?.familyId; return fid != null ? families.find((f) => f.id === fid)?.mainForm.pokedexNo : undefined; })
        .filter((x): x is number => Boolean(x)),
    );
    const out: CandidateV2[] = [];
    // 候选池同威胁池口径（Android L702-704 同步，2026-10-06）：链级收敛取常驻最高阶、
    // 排除首领——低阶物种入池会挤占候选位，且实战基本不携带低阶。
    for (const f of chainFinalFamilies(families)) {
      if (v2RotateIds.has(f.id)) continue;
      if (f.familyId && occupiedChainKeys.has(f.familyId)) continue;
      if (occupiedSpecies.has(f.mainForm.pokedexNo)) continue;
      // 候选配装（ADR-093 二批，2026-10-10 拍板「也可以按照流行度」）：
      // PVP 使用率参考排序优先、零命中回退图鉴威力
      const skills = wikiTopAttackSkills(f.mainForm, 6) ?? topAttackSkills(f.mainForm, 6);
      if (skills.length === 0) continue;
      out.push({
        family_id: f.id,
        pet_name: f.name,
        defensive_types: [f.mainForm.primaryType, f.mainForm.secondaryType].filter((x): x is string => Boolean(x)),
        stats: {
          hp: f.mainForm.baseStats.hp,
          attack: f.mainForm.baseStats.attack,
          magic_attack: f.mainForm.baseStats.magicAttack,
          defense: f.mainForm.baseStats.defense,
          magic_defense: f.mainForm.baseStats.magicDefense,
          speed: f.mainForm.baseStats.speed,
        },
        attack_skills: skills,
      });
    }
    return out;
  }, [families, team.slots, threatCatalogReady, v2RotateIds, skillMapMemo]);

  /** v2 推荐（伤害实证 Top-3）：[0] 供页面推荐卡；全量供配队上下文推荐块（Top-1 只给名
   *  字时 LLM 缺六维/技能信息做不出对比，2026-10-06 用户反馈「AI 幻觉严重」加深深上下文） */
  const v2Picks: CounterPickV2Op[] = useMemo(() => {
    if (v2Threats.length === 0 || v2Candidates.length === 0 || !isTeamAdvisorReady()) return [];
    const proposal = suggestCounterPickV2({
      members: analysisMembers.map((m) => ({ defensive_types: m.types, attack_skill_types: m.skillTypes })),
      threats: v2Threats,
      candidates: v2Candidates,
      exclude_family_ids: [],
      top_n: 3,
    });
    return proposal?.candidates ?? [];
  }, [v2Threats, v2Candidates, analysisMembers]);
  const v2Pick: CounterPickV2Op | null = v2Picks[0] ?? null;

  /* 队伍检查（ADR-380）：引擎 lineup_analyze 的 5 卡摘要；debounce 400ms，本地 WASM 零网络。 */
  const { analysis: lineupAnalysis, status: lineupStatus, error: lineupError } = useTeamLineupAnalysis({
    team,
    families,
    skillMap: skillMapMemo,
    trainingRef: trainingRef === 'loading' ? null : trainingRef,
    threats: v2Threats,
    candidates: v2Candidates,
    resonanceMagicName: currentMagic?.name ?? null,
  });
  const checkCards = useMemo(
    () => buildTeamCheckCards({ analysis: lineupAnalysis, status: lineupStatus, team, skillMap: skillMapMemo }),
    [lineupAnalysis, lineupStatus, team, skillMapMemo],
  );

  /** 卡片技能悬停：复用现有顶部 SkillDetailPopup（不新造详情窗）
   *  2026-11-28 P1：全部改 useCallback —— 原为每次渲染新建的函数，传给 memo 化的槽卡网格
   *  会使其 props 恒变（memo 失效），6 张卡随任意输入全量重渲染。 */
  const clearCardSkillTimer = useCallback(() => {
    if (cardSkillHoverTimer.current != null) {
      window.clearTimeout(cardSkillHoverTimer.current);
      cardSkillHoverTimer.current = null;
    }
  }, []);
  const handleCardSkillHoverStart = useCallback((skill: SkillEntry) => {
    clearCardSkillTimer();
    checkSectionRef.current?.close(); /* 与检查卡浮层互斥：同一时间只留一层 */
    magicRowRef.current?.close(); /* 与魔法菜单互斥 */
    cardSkillHoverName.current = skill.name;
    setDetailSkill(skillToDetailData(skill));
  }, [clearCardSkillTimer]);
  const handleCardSkillHoverEnd = useCallback(() => {
    clearCardSkillTimer();
    const hoveredName = cardSkillHoverName.current;
    if (!hoveredName) return;
    cardSkillHoverTimer.current = window.setTimeout(() => {
      cardSkillHoverTimer.current = null;
      setDetailSkill((prev) => (prev && prev.name === hoveredName ? null : prev));
    }, peekPanel.hoverCloseDelayMs);
  }, [clearCardSkillTimer]);
  const handleCardSkillSelect = useCallback((skill: SkillEntry) => {
    /* 点击固定：不清除，直到用户点详情窗关闭 */
    clearCardSkillTimer();
    cardSkillHoverName.current = null;
    setDetailSkill(skillToDetailData(skill));
  }, [clearCardSkillTimer]);
  useEffect(() => () => clearCardSkillTimer(), [clearCardSkillTimer]);

  /** 精灵卡点击：保持原语义（选中查看配置；空槽同时开选精灵弹层），并收起检查浮层。
   *  用 ref 读最新 team，使回调引用稳定（否则每次队伍编辑都换函数 ⇒ 网格整片重渲染）。 */
  const teamRefForClick = useRef(team);
  teamRefForClick.current = team;
  const handleSlotClick = useCallback((index: number) => {
    checkSectionRef.current?.close();
    magicRowRef.current?.close();
    setSelectedIndex(index);
    const slot = teamRefForClick.current.slots[index];
    if (!slot?.pet && slot?.slotType !== 'random') setPicking(true);
  }, []);

  /** 槽位拖拽绑定（稳定引用：原为内联箭头，每渲染新建 ⇒ 网格与其 6 张卡全部重渲染） */
  const getSlotBinding = useCallback(
    (index: number) => slotDrag.getItemBinding(SLOT_KEYS[index]),
    // slotDrag.getItemBinding 由 useSortableDrag 内部 useCallback 提供，引用稳定
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [slotDrag.getItemBinding],
  );

  /** 检查区回调（稳定引用，供 memo 化 TeamCheckSection 生效） */
  const handleOpenAnalysis = useCallback(() => {
    magicRowRef.current?.close();
    setLineupAnalysisOpen(true);
  }, []);
  const handleJumpToSlot = useCallback((index: number) => {
    magicRowRef.current?.close();
    setSelectedIndex(index);
    requestAnimationFrame(() => {
      document.querySelector('[data-testid="slot_edit_panel"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }, []);
  const handleBeforePin = useCallback(() => {
    magicRowRef.current?.close();
    setSelectedIndex(null);
  }, []);

  /** 共鸣魔法菜单展开：收起精灵编辑面板与检查浮层（单层互斥；用户 2026-11-21 补充） */
  const handleMagicOpen = () => {
    checkSectionRef.current?.close();
    setDetailSkill(null);
    clearCardSkillTimer();
    setSelectedIndex(null);
  };

  // ── AI 解读（ADR-092 A 批 · LLM 解说层）：引擎实证 + 口径戳喂服务端直答链
  //    （advisor_explain：跳意图链/提案链），数字唯一来源 = 引擎材料（F8），只解读不提案。 ──
  const commentary = useCounterCommentaryStore((s) => s.commentary);
  const askCommentaryAction = useCounterCommentaryStore((s) => s.askCommentary);
  const stopCommentary = useCounterCommentaryStore((s) => s.stopCommentary);
  const loadAiProfiles = useAiAssistantStore((s) => s.loadProfiles);
  const handleAskCommentary = useCallback(() => {
    if (!v2Pick) return;
    // 档案解析（E-27 镜像：会话绑定 → 全局默认）：本页不预载档案列表，空时兜一次拉取；
    // 仍无档案传空 id，store 落 no_profile（卡片渲染引导文案，不静默）
    const aiState = useAiAssistantStore.getState();
    let profileId = aiState.activeProfileId ?? aiState.profiles[0]?.id ?? null;
    if (!profileId) {
      void loadAiProfiles().then(() => {
        const fresh = useAiAssistantStore.getState();
        const id = fresh.activeProfileId ?? fresh.profiles[0]?.id ?? '';
        const payload = buildCounterCommentary({ op: v2Pick, threatBuilds: petBuildsCache });
        void askCommentaryAction({ petName: v2Pick.pet_name, question: payload.question, context: payload.context, modelProfileId: id });
      });
      return;
    }
    const payload = buildCounterCommentary({ op: v2Pick, threatBuilds: petBuildsCache });
    void askCommentaryAction({ petName: v2Pick.pet_name, question: payload.question, context: payload.context, modelProfileId: profileId });
  }, [v2Pick, petBuildsCache, askCommentaryAction, loadAiProfiles]);

  /** 配队 AI 接地上下文（ADR-076 P2）：完整队伍配置（精灵/性格/个体/血脉/技能，含空槽）
   *  + 引擎弱点/覆盖分析——悬浮球军师经 ask 的 context 字段注入服务端【用户上下文】块，
   *  取代旧的 3 行 question 前缀（受 1000 字符闸限制且丢技能/性格/个体配置）。 */
  const advisorTeamContext = useMemo<AskContextPayload | null>(() => {
    if (!team || analysisMembers.length === 0) return null;
    const byFamily = new Map(families.map((f) => [f.id, f]));
    const ivLabels: Record<string, string> = {
      hp: t('iv_stat_hp'),
      attack: t('iv_stat_attack'),
      magicAttack: t('iv_stat_magic_attack'),
      defense: t('iv_stat_defense'),
      magicDefense: t('iv_stat_magic_defense'),
      speed: t('iv_stat_speed'),
    };
    const bloodlineLabel = (blood: string | null | undefined): string => {
      if (blood == null || blood === '') return '无';
      if (blood === 'leader') return '首领血脉';
      // 血脉名 = 属性中文名 +「系血脉」（CORR-LINEUP-001 同口径）
      return blood.startsWith('type:') ? `${getTypeName(t, blood.slice(5))}系血脉` : blood;
    };
    const rosterLines = team.slots.map((s, idx) => {
      const pet = s.pet;
      if (!pet) {
        if (s.slotType === 'random') {
          const rt = s.randomType ? `·${getTypeName(t, s.randomType)}` : '';
          return `槽${idx + 1}：（随机精灵${rt}，不绑定具体精灵）`;
        }
        return `槽${idx + 1}：（空）`;
      }
      const family = byFamily.get(pet.familyId);
      // 槽位实际形态（formId 命中的 variant 形态优先，缺省 mainForm）——属性与特性都是形态级的
      const form = (pet.formId != null
        ? family?.forms.find((x) => x.formId === pet.formId)
        : undefined) ?? family?.mainForm;
      const types = form
        ? [form.primaryType, form.secondaryType]
            .filter((ty): ty is string => Boolean(ty))
            .map((ty) => getTypeName(t, ty))
            .join('/')
        : '';
      const skillNames = pet.skills
        .map((sid) => skillMapMemo.get(sid)?.name)
        .filter((n): n is string => Boolean(n));
      const ivEntries = Object.entries(pet.ivs ?? {})
        .filter(([, v]) => typeof v === 'number' && v > 0)
        .map(([stat, v]) => `${ivLabels[stat] ?? stat}${v}`);
      return `槽${idx + 1}：${pet.name}（${types}｜特性：${
        form?.trait?.name ?? '未登记'
      }｜性格：${pet.nature ?? '未设置'}｜个体：${
        ivEntries.length ? ivEntries.join('、') : '未设置'
      }｜血脉：${bloodlineLabel(pet.bloodline)}｜技能：${skillNames.length ? skillNames.join('、') : '未配置'}）`;
    });
    const weakness = teamWeaknessCounts(chart, analysisMembers);
    const coverage = teamCoverage(chart, analysisMembers.flatMap((m) => m.skillTypes));
    const weakLines = Object.entries(weakness)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([ty, c]) => `- ${getTypeName(t, ty)}系：${c} 只被克制`);
    const uncovered = ALL_TYPES.filter((ty) => !coverage.covered.has(ty) && !coverage.superEffective.has(ty));
    // 打击缺口攻击属性（2026-10-06 根修）：引擎属性键（locale 无关）按价值降序上行——
    // 服务端对 team_edit 无条件取保底候选池，意图路由失手（「帮我补一只」无实体可提）时
    // 模型仍持有合法精灵词汇表（提案契约 pet_name 来源）；全覆盖 = 空数组不上送。
    const gapTypes = rankCoverageGapTypes(chart, analysisMembers.flatMap((m) => m.skillTypes), 3);
    // 共鸣魔法（队伍级，2026-10-06 补入——此前上下文只覆盖槽位，LLM 看不到共鸣魔法）
    const magicLine = `队伍共鸣魔法：${
      currentMagic
        ? `${currentMagic.name}（${currentMagic.description.replace(/\s+/g, ' ').slice(0, 60)}）`
        : '未设置'
    }`;
    // 环境分析块（2026-10-06 补入）：高威胁 Top6 附六维/代表技/对我队克制关系——
    // LLM 此前只有「被克制热点」计数，缺环境实体细节，推荐论证只能靠通用经验
    const envLines = v2Threats.slice(0, 6).map((th) => {
      const thFam = byFamily.get(th.family_id);
      const types = th.defensive_types.map((ty) => getTypeName(t, ty)).join('/');
      const stats = `HP${th.stats.hp}｜物攻${th.stats.attack}｜魔攻${th.stats.magic_attack}｜速度${th.stats.speed}`;
      const trait = thFam?.mainForm.trait?.name ? `｜特性：${thFam.mainForm.trait.name}` : '';
      const skills = th.attack_skills.slice(0, 3).map((s) => s.name).join('、');
      const threat = (th.threatens ?? []).slice(0, 2).map((x) => `${x.type_label}×${x.multiplier}`).join('、');
      const counter = (th.beaten_by_labels ?? []).slice(0, 4).join('、');
      return `- ${th.pet_name}（${types}｜${stats}${trait}｜代表技：${skills || '未知'}｜对我队威胁：${
        threat || '无克制点'
      }｜我方可克属性：${counter || '无'}）`;
    });
    // 本地引擎反制推荐（伤害实证）注入上下文（2026-09-30 用户反馈「对话与页面推荐割裂」）：
    // LLM 分析时可引用并与本地引擎结论互相印证——两条推荐链（本地引擎 / LLM）数据同源呈现。
    // 2026-10-06 加深：Top-3 且附种族六维——此前只给 Top-1 名字，LLM 无六维与技能信息
    // 可供对比论证（实机回复原话「当前数据中没有这 4 只的六维与技能信息」）
    const recLines = v2Picks.map((p) => {
      const fam = byFamily.get(p.family_id);
      const st = fam?.mainForm.baseStats;
      const stats = st ? `｜种族：HP${st.hp}/物攻${st.attack}/魔攻${st.magicAttack}/速度${st.speed}` : '';
      const trait = fam?.mainForm.trait?.name ? `｜特性：${fam.mainForm.trait.name}` : '';
      return `推荐精灵：${p.pet_name}（${p.direction === 'magical' ? '魔攻向' : '物攻向'}${stats}${trait}｜配装：${
        p.skills.join('、') || '未定'
      }｜理由：${p.reasons.slice(0, 3).join('；')}）`;
    });
    return {
      kind: 'team_edit',
      ...(gapTypes.length > 0 ? { gap_types: gapTypes } : {}),
      blocks: [
        {
          title: '本队阵容（完整配置，用户实时编辑态）',
          body: [magicLine, ...rosterLines].join('\n'),
        },
        {
          title: '弱点与打击面分析（本地引擎计算）',
          body: [
            weakLines.length ? `被克制热点（按数量降序）：\n${weakLines.join('\n')}` : '无明显属性弱点热点',
            `打击面未覆盖属性：${uncovered.length ? uncovered.map((ty) => getTypeName(t, ty)).join('、') : '无（全覆盖）'}`,
          ].join('\n'),
        },
        {
          title: '当前环境高威胁精灵（本地引擎按实战使用率与阵容克制推导 Top6，均为常驻最高阶非首领形态）',
          body: envLines.length ? envLines.join('\n') : '（威胁数据未就绪）',
        },
        {
          title: '本地引擎反制推荐（伤害实证，可引用印证；你有更优数据支撑时可给出不同结论并说明）',
          body: recLines.length ? recLines.join('\n') : '（当前无引擎推荐——队满或威胁数据未就绪）',
        },
      ],
    };
  }, [team, families, skillMapMemo, analysisMembers, chart, t, v2Picks, v2Threats, currentMagic]);

  /** 采纳 v2 推荐：同链校验 → direction 配性格/个体/血脉 + 引擎技能名单 → 写入首个空槽 */
  const adoptV2Pick = () => {
    if (!v2Pick || !team) return;
    const family = families.find((f) => f.id === v2Pick.family_id);
    if (!family) return;
    if (isSameChainConflict(family)) {
      toast(t('team_edit_same_family_conflict'), 'warning');
      return;
    }
    const emptyIndex = team.slots.findIndex((sl) => !sl.pet && sl.slotType !== 'random');
    if (emptyIndex < 0) return;
    const dir = v2Pick.direction;
    const nature = dir === 'magical' ? i18n.t('team_edit_rec_nature_magical') : i18n.t('team_edit_rec_nature_physical');
    const ivs: SlotIvs = dir === 'magical'
      ? { hp: 60, magicAttack: 60, speed: 60 }
      : { hp: 60, attack: 60, speed: 60 };
    const nameToId = new Map<string, number>();
    for (const link of family.mainForm.skills) {
      const sk = skillMapMemo.get(link.skillId);
      if (sk) nameToId.set(sk.name, sk.id);
    }
    const skillIds = v2Pick.skills.map((n) => nameToId.get(n)).filter((x): x is number => Boolean(x));
    const nextSlots = [...team.slots];
    nextSlots[emptyIndex] = {
      slotId: team.slots[emptyIndex].slotId,
      pet: {
        familyId: family.id,
        name: family.mainForm.petName,
        iconUrl: petAvatarUrl(family.name, family.mainForm),
        formId: family.mainForm.formId,
        nature,
        ivs,
        bloodline: `type:${family.mainForm.primaryType}`,
        skills: skillIds,
      },
      slotType: 'normal',
      randomType: null,
    };
    patchTeam({ slots: nextSlots });
    setSelectedIndex(emptyIndex);
    setV2RotateIds(new Set());
  };

  /** 采纳 AI 配队提案（ADR-076 P3a）：服务端已校验（精灵存在/技能在学习面/性格合法、
   *  六维与属性为 DB 真值）；本地补同链校验、性格 id→全名、槽位选择与 IV/血脉推荐默认。
   *  槽位：slot_index（1 基）有效用之 → 首个空槽 → 当前选中槽（替换语义，用户在编辑页可视）。 */
  const adoptProposal = (p: AiTeamProposalView) => {
    if (!team) return;
    const family = families.find((f) => f.id === p.family_id);
    if (!family) {
      toast(t('team_edit_proposal_pet_missing'), 'warning');
      return;
    }
    let idx = p.slot_index >= 1 && p.slot_index <= team.slots.length ? p.slot_index - 1 : -1;
    // 随机槽不可被直写覆盖（审计 P2-3）：slot_index 命中随机槽（上下文里标为「随机」，
    // LLM 无从区分普通空槽与随机槽）时改投首个空普通槽
    if (idx >= 0 && team.slots[idx].slotType === 'random') idx = -1;
    if (idx < 0) idx = team.slots.findIndex((sl) => !sl.pet && sl.slotType !== 'random');
    if (idx < 0) idx = selectedIndex ?? 0;
    // 同链冲突带 skipSlotIndex（审计 C-P3-5）：replace 语义指向占用槽时，目标槽的本链
    // 精灵正是要被替换的对象——不带豁免会把「低阶换最高阶」类合法替换误拦死
    if (isSameChainConflict(family, idx)) {
      toast(t('team_edit_same_family_conflict'), 'warning');
      return;
    }
    const form = family.forms.find((f) => f.formId === p.form_id) ?? family.mainForm;
    // 性格：nature_id 校验合法的短名 → NATURES 全名（30 性格短名前缀唯一）；
    // 提案未给 → 按攻向默认（与 adoptV2Pick 同款推荐默认）
    const nature =
      (p.nature ? NATURES.find((n) => n.startsWith(p.nature!)) : undefined) ??
      (p.direction === 'magical'
        ? i18n.t('team_edit_rec_nature_magical')
        : i18n.t('team_edit_rec_nature_physical'));
    const ivs: SlotIvs =
      p.direction === 'magical'
        ? { hp: 60, magicAttack: 60, speed: 60 }
        : { hp: 60, attack: 60, speed: 60 };
    const nextSlots = [...team.slots];
    nextSlots[idx] = {
      slotId: team.slots[idx].slotId,
      pet: {
        familyId: family.id,
        name: form.petName,
        iconUrl: petAvatarUrl(family.name, form),
        formId: form.formId,
        nature,
        ivs,
        bloodline: `type:${form.primaryType}`,
        // 服务端已校验在学习面且为 DB 技能 id（零反查）；截 4 与槽位上限对齐（双保险）
        skills: p.skills.slice(0, 4).map((s) => s.id),
      },
      slotType: 'normal',
      randomType: null,
    };
    patchTeam({ slots: nextSlots });
    setSelectedIndex(idx);
  };

  /** 「换一个」：排除当前推荐重算（排除累积） */
  const rotateV2Pick = () => {
    if (!v2Pick) return;
    setV2RotateIds((prev) => new Set(prev).add(v2Pick.family_id));
  };

  // ── AI 完善（ADR-040 · WASM 引擎提案；纯本地计算零计费） ──

  /** 引擎初始化（loader 带缓存，重复调用无副作用）+ 威胁图鉴池预热（v2.0） */
  useEffect(() => {
    void initTeamAdvisor();
    prefetchThreatPool();
    return onThreatCatalogReady(() => setThreatCatalogReady(true));
  }, []);

  /** 生成 / 刷新 AI 提案：装配属性摘要（引擎口径）→ suggest_team_edit */
  const generateAiProposal = (rotate: number[] = []) => {
    if (!team || !isTeamAdvisorReady()) return;
    const filled = team.slots.filter((s) => s.pet || s.slotType === 'random');
    if (filled.length >= 6) return;
    // 同链排除（2026-09-21 修复）：已上阵槽位占用的**整条进化链**全部条目入排除集
    // （引擎契约 `exclude_family_ids` 的 id 空间仍是条目 id，故按链展开而非换键）；
    // 否则队里已有花衣蝶时，提案仍可能给出同链的小草虫 / 草衣虫。
    const exclude = new Set<number>();
    for (const s of filled) {
      const pet = s.pet;
      if (!pet) continue;
      const chainKey = chainKeyOfEntryId(pet.familyId);
      for (const id of entryIdsByChainKey.get(chainKey) ?? [pet.familyId]) exclude.add(id);
    }
    // 成员摘要：防御属性 + 已选攻击技能属性（引擎口径，petCatalog/skill 数据即引擎命名）
    const members = analysisMembers.map((m) => ({
      defensive_types: m.types,
      attack_skill_types: m.skillTypes,
    }));
    // 候选摘要：家族全形态攻击技能属性去重（category ∈ physical/magical）
    const candidates = families
      .filter((f) => !exclude.has(f.id))
      .map((f) => {
        const atkTypes = new Set<string>();
        for (const form of f.forms) {
          for (const link of form.skills) {
            const skill = skillMapMemo.get(link.skillId);
            if (!skill) continue;
            if (skill.category === 'physical' || skill.category === 'magical') {
              atkTypes.add(skill.type);
            }
          }
        }
        return { family_id: f.id, attack_skill_types: [...atkTypes] };
      });
    const p = suggestTeamEdit({
      members,
      candidates,
      exclude_family_ids: [...exclude],
      rotate_family_ids: rotate,
      intent: { kind: 'fill_empty_slot' },
    });
    setAiProposal(p);
  };

  /** 采纳 AI 提案：引擎选谁（set_slot_pet）+ TS 推荐配置（Q-B 二期下沉）→ 复用队友推荐写槽链 */
  void excludeRecommended; void addRecommended; // 旧入口保留（能力层），UI 已合并至 CounterPickCard

  const adoptAiProposal = () => {
    const op = aiProposal?.ops[0];
    if (!op) return;
    const family = families.find((f) => f.id === op.family_id);
    if (!family) return;
    const config = buildRecommendedConfig(family, skillMapMemo, family.mainForm,
      wikiRecommendationPriors(trainingRef === 'loading' ? null : trainingRef, family.mainForm));
    addRecommended({
      rec: { family, score: op.score, superEffective: op.super_effective },
      recommendedBuild: config.recommendedBuild,
      effectiveStats: config.effectiveStats,
      skills: config.skills,
    });
    setAiProposal(null);
    setAiRotateIds([]);
  };

  /** AI 提案「换一个」：排除当前提案家族并重新生成 */
  const rotateAiProposal = () => {
    const op = aiProposal?.ops[0];
    if (!op) return;
    const next = [...aiRotateIds, op.family_id];
    setAiRotateIds(next);
    generateAiProposal(next);
  };

  void adoptAiProposal; void rotateAiProposal; void generateAiProposal; // 旧入口保留（能力层），UI 已合并至 CounterPickCard

  /** 使用已有独立配置（从 petBuildStore 复制进槽位）
   *  入口已移入选精灵弹层工具行 → 选中配置后两级弹层一并关闭（对齐 Flutter：子对话框返回结果即 pop 父弹层） */
  const applyStoredBuild = (build: StoredBuild) => {
    if (selectedIndex == null) return;
    const family = families.find((f) => f.id === build.petId);
    // 图鉴未加载完 / 该家族不在目录：显式反馈并关闭两级弹层（此前为静默 return，点选无任何响应）
    if (!family) {
      toast(t('calculator_build_pet_missing'), 'warning');
      setBuildPickerOpen(false);
      setPicking(false);
      return;
    }
    if (isSameChainConflict(family, selectedIndex)) {
      toast(t('team_edit_same_family_conflict'), 'warning');
      setBuildPickerOpen(false);
      setPicking(false);
      return;
    }
    const nextSlots = [...team.slots];
    nextSlots[selectedIndex] = {
      slotId: team.slots[selectedIndex].slotId,
      pet: {
        familyId: family.id,
        name: family.mainForm.petName,
        iconUrl: petAvatarUrl(family.name, family.mainForm),
        formId: build.formId ?? family.mainForm.formId,
        nature: build.nature,
        skills: build.skills.slice(0, 4),
        ivs: build.ivs,
        bloodline: build.bloodline,
        ballType: build.ballType,
      },
    };
    patchTeam({ slots: nextSlots });
    setBuildPickerOpen(false);
    setPicking(false);
    // 应用已有配置后重置到资质（对齐 Flutter initState 默认 tab 逻辑）
    setEditTab('qualification');
  };

  /** 从盒子选择精灵填入槽位（ADR-301，2026-11-07）。
   *
   * 预填边界：盒子 = 协议直采的**用户真实精灵**，非臆造推荐——CORR-LINEUP-003「编辑器不得
   * 代用户预置养成」针对臆造/推荐口径，本入口预填的是真实数据（性格/血脉/技能）。
   * - 性格：nature_name（短名）→ 完整功能存储串「名 属性+ 属性-」；解析失败不预填（L1-019）。
   * - 血脉：「火系血脉」→ 'type:fire'（CORR-LINEUP-001 contains 反解，getTypeName 单一真相源）。
   * - 技能：游戏技能 ID → 本地技能，skills 与 gameSkillIds 平行紧凑同序（对齐 lineupCodeService
   *   导入/导出按槽位配对约定）；未映射技能不入本地选择面（与阵容码导入同语义）。
   * - **个体值不预填**：盒子 talent = 个体值 0~31（pet_box.rs f2 注释），槽位 ivs = 加点
   *   7/8/9/10×6 模型，两套口径不同禁止强行换算（L1-019）；留空 = 战斗按满个体兜底（PVP 假设）。
   */
  const handlePickBoxPet = (boxPet: PetBoxPet) => {
    if (selectedIndex == null) return;
    const target = resolveBoxPetTarget(families, boxPet);
    if (!target) {
      toast(t('team_edit_box_unmapped_toast'), 'warning');
      return;
    }
    const { family, form } = target;
    if (isSameChainConflict(family, selectedIndex)) {
      toast(t('team_edit_same_family_conflict'), 'warning');
      return;
    }
    const natureStats = natureToStats(boxPet.nature_name);
    const nature =
      boxPet.nature_name && natureStats ? natureStorageString(boxPet.nature_name, natureStats[0], natureStats[1]) : null;
    const bloodline = boxPetBloodlineOf(boxPet.blood_name, t);
    const nextSkills: number[] = [];
    const nextGameSkillIds: Array<number | null> = [];
    for (const bs of [...boxPet.skills].sort((a, b) => a.slot - b.slot)) {
      if (bs.skill_id === 0) continue; // 空槽哨兵（对齐阵容码导入 gid===0 跳过）
      const tool = skillByGameIdMemo.get(bs.skill_id);
      if (tool) {
        nextSkills.push(tool.id);
        nextGameSkillIds.push(bs.skill_id);
      }
    }
    const nextSlots = [...team.slots];
    nextSlots[selectedIndex] = {
      slotId: team.slots[selectedIndex].slotId,
      pet: {
        familyId: family.id,
        name: form.petName,
        iconUrl: petAvatarUrl(family.name, form),
        formId: form.formId,
        nature,
        ivs: undefined,
        bloodline,
        skills: nextSkills,
        // 导出保真（ADR-065 D6）：盒子条目的 base_conf_id 即游戏侧真实 ID，导出优先复用
        gameBaseConfId: boxPet.base_conf_id ?? null,
        gameSkillIds: nextGameSkillIds.length > 0 ? nextGameSkillIds : null,
      },
      slotType: 'normal',
      randomType: null,
    };
    patchTeam({ slots: nextSlots });
    setBoxPickerOpen(false);
    setPicking(false);
    setEditTab('qualification');
  };

  /** 打开「粘贴阵容码」导入对话框（用户 2026-09-24 拍板：出输入框粘贴为主路径——
   *  Ctrl+V / paste 事件零权限、任意上下文可用；自动读剪贴板仅作快捷路径，
   *  WebView2 / 非安全上下文下 navigator.clipboard.readText 常被拒，失败不再死胡同报错） */
  const openImportDialog = () => {
    setImportText('');
    setImportDialogOpen(true);
  };

  /** 快捷路径：尝试自动读取剪贴板填入输入框（失败仅提示手动粘贴，不阻断） */
  const fillFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        toast(t('team_edit_clipboard_empty'), 'warning');
        return;
      }
      setImportText(text);
    } catch {
      toast(t('team_edit_clipboard_read_hint'), 'warning');
    }
  };

  /** 解析输入框阵容码：解码 → 预览确认对话框（A9）→ 确认后全量替换填槽 */
  const parseImportText = async () => {
    const text = importText.trim();
    if (!text) {
      toast(t('team_edit_clipboard_empty'), 'warning');
      return;
    }
    try {
      const res = await importLineupCode(text);
      if (res.pets.length === 0 && res.randomSlots.length === 0) {
        toast(t('team_edit_lineup_parse_failed'), 'error');
        return;
      }
      importLineupHashRef.current = res.lineupHash;
      setImportDialogOpen(false);
      setImportPreview(res); // 预览确认（对齐 Flutter _showImportConfirmDialog）
    } catch (err) {
      // ADR-322（2026-11-09）：不再裸吞错误——1.0.28 打包缺 wasm 胶水时，编解码器不可用被
      // 这里吞成「解析失败或未匹配到精灵」，用户与开发者都无从诊断。带上具体原因再弹。
      const detail = err instanceof Error ? err.message.trim() : String(err ?? '').trim();
      toast(detail ? `${t('team_edit_lineup_parse_failed')}：${detail}` : t('team_edit_lineup_parse_failed'), 'error');
    }
  };

  /** 导入预览展示用共鸣魔法名（枚举名 → item_id → resonance_magics 展示名） */
  const importMagicName = (res: LineupImportResult): string => {
    if (!res.resonanceMagic) return t('team_edit_no_magic');
    const itemId = MAGIC_NAME_TO_ID[res.resonanceMagic];
    return (itemId != null ? magics.find((m) => m.item_id === itemId)?.name : null) ?? res.resonanceMagic;
  };

  /**
   * 缺失项向导队列（2026-09-28）：按解码槽位顺序交错展开（每槽先精灵缺失、后该槽技能缺失），
   * 供警告弹窗「逐条修正」呈现——一次只显示一条，修正/跳过后前进。从 importMissing 派生：
   * 修正成功会把项从 importMissing 移除 ⇒ 队列自动缩短，cursor 停留原地即指向下一条。
   */
  type MissingQueueItem =
    | { type: 'pet'; petIndex: number; gameId: number }
    | { type: 'skill'; petIndex: number; slotIndex: number; gameId: number; petName?: string };
  const missingQueue: MissingQueueItem[] = useMemo(() => {
    if (!importMissing) return [];
    const items: MissingQueueItem[] = [];
    const petByIndex = new Map(importMissing.pets.map((p) => [p.petIndex, p] as const));
    const skillsByIndex = new Map<number, LineupImportResult['missingSkills']>();
    for (const s of importMissing.skills) {
      const arr = skillsByIndex.get(s.petIndex);
      if (arr) arr.push(s);
      else skillsByIndex.set(s.petIndex, [s]);
    }
    importMissing.slotViews.forEach((_, i) => {
      const p = petByIndex.get(i);
      if (p) items.push({ type: 'pet', petIndex: p.petIndex, gameId: p.gameId });
      for (const s of skillsByIndex.get(i) ?? []) {
        items.push({ type: 'skill', petIndex: s.petIndex, slotIndex: s.slotIndex, gameId: s.gameId, petName: s.petName });
      }
    });
    return items;
  }, [importMissing]);
  const missingCurrent: MissingQueueItem | null = missingQueue[Math.min(missingCursor, Math.max(missingQueue.length - 1, 0))] ?? null;
  const missingDone = missingQueue.length === 0 || missingCursor >= missingQueue.length;

  /** 确认导入：全量替换 6 槽 + 共鸣魔法 + 取消选中（对齐 Flutter _doImportLineupCode） */
  const applyImportPreview = (res: LineupImportResult) => {
    setImportPreview(null);
    // 落槽走单一实现（buildSlotsFromImportResult，2026-10-27）：粘贴导入与扫码导入同口径
    patchTeam({
      slots: buildSlotsFromImportResult(res),
      magicId: res.resonanceMagic ? MAGIC_NAME_TO_ID[res.resonanceMagic] ?? null : null,
    });
    setSelectedIndex(null);
    if (res.warnings.length > 0) {
      // 多条警告改逐条列表弹窗（对齐 Flutter _showImportWarnings AlertDialog）
      setImportWarnings(res.warnings);
      // ADR-057：结构化缺失同步入 state（警告 Modal 内生成「手动补选」入口）
      setImportMissing(
        res.missingPets.length > 0 || res.missingSkills.length > 0
          ? { pets: res.missingPets, skills: res.missingSkills, slotViews: res.slotViews }
          : null,
      );
      // 向导式逐条修正（2026-09-28）：每次导入重置进度，分母 = 本次缺失总数
      setMissingCursor(0);
      setMissingTotal(res.missingPets.length + res.missingSkills.length);
    } else {
      toast(t('team_edit_import_success', { count: res.pets.length }), 'success');
    }
    // ADR-066 D1/D4：冲突/错配询问行 + 本次自动落票键
    // （有询问项时即使零警告也要弹窗——否则用户永远看不到「映射可能要改」的提示）
    setImportAsks(res.asks.length > 0 ? res.asks : null);
    setAutoVoteKeys(res.autoVoteKeys);
    if (res.warnings.length === 0 && res.asks.length > 0) {
      setImportWarnings([]);
    }
  };

  /**
   * 扫码导入接入修正闭环（2026-10-27）：扫码页交接带上完整解析结果时，在此按一次
   * `applyImportPreview` 落槽并发布警告 / 缺失补选 / 错配询问 / 撤销自动票。
   * 此前扫码只交接 slots 后静默预填，自愈算完即丢 —— 粘贴有修正页、扫码没有。
   * 一次性消费：视图重渲染、StrictMode 双跑 effect 都不得重复落槽或重复弹窗。
   */
  const scanImportAppliedRef = useRef(false);
  useEffect(() => {
    if (!scanImport || scanImportAppliedRef.current) return;
    scanImportAppliedRef.current = true;
    applyImportPreview(scanImport);
    // applyImportPreview 是渲染期新建闭包，纳入依赖会每次渲染重跑；一次性由 ref 守卫
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanImport]);

  // ── ADR-066 冲突询问（保持映射 / 采用备注 / 手动指定）+ 撤销本次自动上报 ──

  /**
   * 询问项落票（`human_pick`，ADR-066 D2/D4）+ 本次导入该槽位的落值调整。
   *
   * 三个选项的语义：
   * - 保持映射：不改槽位（沿用现行映射结果），票指向**现行映射目标**；
   * - 采用备注：槽位换成备注指定的本地目标，票指向该目标；
   * - 手动指定：复用既有补选弹层选目标，票指向所选目标。
   *
   * 票一旦提交（本人票更新更晚，D1）→ 后续导入静默采用，不再重复询问。
   */
  const voteForAsk = (ask: LineupImportAsk, targetUid: string, targetName: string): void => {
    setPendingCorrections((prev) => [
      ...prev,
      {
        type: ask.correctionType,
        gameId: ask.gameId,
        ...(ask.correctionType === 'pet' ? { targetFormUid: targetUid } : { targetSkillUid: targetUid }),
        targetName,
        lineupHash: importLineupHashRef.current,
        evidenceKind: 'human_pick',
      },
    ]);

  };

  /** 询问·保持映射：槽位不动，票指向现行映射目标 */
  const handleAskKeep = (ask: LineupImportAsk): void => {
    if (ask.effectiveUid) voteForAsk(ask, ask.effectiveUid, ask.effectiveName ?? '');
    removeAsk(ask);
  };

  /** 询问·采用备注：槽位换成备注指定的本地目标（技能按名 / 精灵按名），票指向该目标 */
  const handleAskUseRemark = (ask: LineupImportAsk): void => {
    if (!ask.remarkName) return;
    if (ask.correctionType === 'skill') {
      const picked = skills.find((s) => s.name === ask.remarkName);
      if (!picked) {
        toast(t('lineup_code_correction_slot_missing'), 'warning');
        return;
      }
      applySkillToSlot(ask.petIndex, ask.slotIndex ?? 0, picked);
      if (picked.skillUid) voteForAsk(ask, picked.skillUid, picked.name);
    } else {
      const entry = families
        .flatMap((f) => f.forms.map((form) => ({ family: f, form })))
        .find((x) => x.form.petName === ask.remarkName);
      if (!entry) {
        toast(t('lineup_code_correction_slot_missing'), 'warning');
        return;
      }
      applyPetToSlot(ask.petIndex, entry.family, entry.form);
      if (entry.form.formUid) voteForAsk(ask, entry.form.formUid, entry.form.petName);
    }
    removeAsk(ask);
  };

  /** 询问·手动指定：打开既有补选弹层（技能搜索 / 全图鉴），选择后落槽 + 落票 */
  const handleAskManual = (ask: LineupImportAsk): void => {
    setAskManualTarget(ask);
    if (ask.correctionType === 'skill') {
      setCorrectionSkillTarget({
        petIndex: ask.petIndex,
        slotIndex: ask.slotIndex ?? 0,
        gameId: ask.gameId,
        petName: ask.petName ?? undefined,
      });
    } else {
      setPickingCorrectionPet(true);
    }
  };

  /** 从询问列表移除一条（全部处理完后自动关闭弹窗） */
  const removeAsk = (ask: LineupImportAsk): void => {
    setImportAsks((prev) => {
      const next = (prev ?? []).filter(
        (a) => !(a.gameId === ask.gameId && a.correctionType === ask.correctionType && a.slotIndex === ask.slotIndex),
      );
      return next.length > 0 ? next : null;
    });
  };

  /** 把技能写入指定精灵槽（询问·采用备注 / 手动指定用；保持 4 槽上限与去重语义） */
  const applySkillToSlot = (petIndex: number, slotIndex: number, skill: SkillEntry): void => {
    const slot = team.slots[petIndex];
    if (!slot?.pet) return;
    const next = [...slot.pet.skills];
    next[slotIndex] = skill.id;
    const cleaned = Array.from(new Set(next.filter((id) => id > 0))).slice(0, 4);
    const nextSlots = [...team.slots];
    nextSlots[petIndex] = {
      ...slot,
      pet: {
        ...slot.pet,
        skills: cleaned,
        // 技能槽变更 → 同步重建保留的原游戏 ID 配对（ADR-065 D6）
        gameSkillIds: realignGameSkillIds(slot.pet.skills, slot.pet.gameSkillIds, cleaned, skillMapMemo),
      },
    };
    patchTeam({ slots: nextSlots });
  };

  /** 把精灵写入指定槽（询问·采用备注 / 手动指定用；替换整槽，不保留旧养成） */
  const applyPetToSlot = (petIndex: number, family: PetFamily, form: PetFormEntry): void => {
    const slot = team.slots[petIndex];
    if (!slot) return;
    const nextSlots = [...team.slots];
    nextSlots[petIndex] = {
      slotId: slot.slotId,
      pet: {
        familyId: family.id,
        name: form.petName,
        iconUrl: petAvatarUrl(family.name, form),
        formId: form.formId,
        nature: null,
        skills: [],
        bloodline: form.primaryType ? `type:${form.primaryType}` : null,
        // ADR-066 D6 导出保真：询问指定的是「这个 game id 对应谁」，故保留原 game id
        gameBaseConfId: slot.pet?.gameBaseConfId ?? null,
      },
      slotType: 'normal',
      randomType: null,
    };
    patchTeam({ slots: nextSlots });
  };

  /** 撤销本次导入自动落下的票（ADR-066 D4；按 (type, game_id) 键寻址，仅本人票可撤） */
  const handleRevokeAutoVotes = async (): Promise<void> => {
    const revoked = await revokeMappingCorrections([], autoVoteKeys);
    setAutoVoteKeys([]);
    toast(
      revoked > 0
        ? t('lineup_code_autovote_revoked', { count: revoked })
        : t('lineup_code_autovote_revoke_empty'),
      revoked > 0 ? 'success' : 'warning',
    );
  };

  // ── ADR-057 映射手动更正：补选回调（入口在导入警告 Modal；保存队伍时批量上报） ──

  /** 补选精灵落槽：写入缺失项对应槽位（主形态 + 主系血脉兜底，保持导入语义最小预填） */
  const handleCorrectionPickPet = (family: PetFamily) => {
    setPickingCorrectionPet(false);
    // 向导式逐条修正（2026-09-28）：定位到当前呈现的缺失条（多精灵缺失时不再默认取第一条）
    const firstMissing = correctionPetTarget ?? importMissing?.pets[0];
    setCorrectionPetTarget(null);
    // ADR-066 D4：询问项的「手动指定」→ 直接替换该槽精灵并投 human_pick 票
    const manualAsk = askManualTarget;
    if (manualAsk && manualAsk.correctionType === 'pet') {
      applyPetToSlot(manualAsk.petIndex, family, family.mainForm);
      if (family.mainForm.formUid) voteForAsk(manualAsk, family.mainForm.formUid, family.mainForm.petName);
      removeAsk(manualAsk);
      setAskManualTarget(null);
      toast(t('lineup_code_correction_recorded', { name: family.mainForm.petName }), 'success');
      return;
    }
    if (!firstMissing) return;
    // 落回缺失位对应槽（petIndex = 解码槽位号，即弹窗头像队列的「?」位，2026-09-28），
    // 替代旧「第一个空普通槽」——补选结果必须落在码内原位，保持阵容顺序
    const targetIdx = firstMissing.petIndex;
    const targetSlot = team.slots[targetIdx];
    if (!targetSlot || targetSlot.slotType === 'random') {
      toast(t('lineup_code_correction_slot_missing'), 'warning');
      return;
    }
    const mainForm = family.mainForm;
    const nextSlots = [...team.slots];
    nextSlots[targetIdx] = {
      slotId: targetSlot.slotId,
      pet: {
        familyId: family.id,
        name: mainForm.petName,
        iconUrl: petAvatarUrl(mainForm.petName, mainForm),
        nature: null,
        bloodline: mainForm.primaryType ? `type:${mainForm.primaryType}` : null,
        skills: [],
      },
      slotType: 'normal',
      randomType: null,
    };
    patchTeam({ slots: nextSlots });
    setPendingCorrections((prev) => [
      ...prev,
      {
        type: 'pet',
        gameId: firstMissing.gameId,
        targetFormUid: mainForm.formUid ?? '',
        targetName: mainForm.petName,
        lineupHash: importLineupHashRef.current,
      },
    ]);
    setImportMissing((m) => (m ? { ...m, pets: m.pets.filter((p) => p.gameId !== firstMissing.gameId) } : m));
    toast(t('lineup_code_correction_recorded', { name: mainForm.petName }), 'success');
  };

  /** 补选技能落槽：写入缺失项对应精灵槽的技能列表尾部（≤4 去重） */
  const handleCorrectionPickSkill = (skill: SkillEntry) => {
    const target = correctionSkillTarget;
    setCorrectionSkillTarget(null);
    if (!target) return;
    const slot = team.slots[target.petIndex];
    if (!slot?.pet) {
      toast(t('lineup_code_correction_slot_missing'), 'warning');
      return;
    }
    // ADR-066 D4：询问项的「手动指定」→ 落该槽位并投 human_pick 票（而非追加到第一个缺失槽）
    const manualAsk = askManualTarget;
    if (manualAsk && manualAsk.petIndex === target.petIndex) {
      applySkillToSlot(target.petIndex, manualAsk.slotIndex ?? 0, skill);
      if (skill.skillUid) voteForAsk(manualAsk, skill.skillUid, skill.name);
      removeAsk(manualAsk);
      setAskManualTarget(null);
      toast(t('lineup_code_correction_recorded', { name: skill.name }), 'success');
      return;
    }
    const nextSkills = slot.pet.skills.includes(skill.id) || slot.pet.skills.length >= 4
      ? slot.pet.skills
      : [...slot.pet.skills, skill.id];
    const nextSlots = [...team.slots];
    // ADR-065 D6：新增技能须同步重建「原游戏技能 ID」配对（保持同序同位）
    const nextGameSkillIds = realignGameSkillIds(slot.pet.skills, slot.pet.gameSkillIds, nextSkills, skillMapMemo);
    nextSlots[target.petIndex] = {
      ...slot,
      pet: { ...slot.pet, skills: nextSkills, gameSkillIds: nextGameSkillIds },
    };
    patchTeam({ slots: nextSlots });
    setPendingCorrections((prev) => [
      ...prev,
      {
        type: 'skill',
        gameId: target.gameId,
        targetSkillUid: skill.skillUid ?? '',
        targetName: skill.name,
        lineupHash: importLineupHashRef.current,
      },
    ]);
    setImportMissing((m) => (m ? { ...m, skills: m.skills.filter((s) => s.gameId !== target.gameId) } : m));
    toast(t('lineup_code_correction_recorded', { name: skill.name }), 'success');
  };

  /** 分享阵容（T8：打开分享预览弹层——Canvas 分享图 + 二维码 + 复制阵容码） */
  const shareTeam = () => {
    // 有效成员 = 普通精灵位 + 随机精灵位（随机位可编码回游戏阵容码）
    const members = team.slots.filter((s) => s.pet || s.slotType === 'random');
    if (members.length === 0) {
      toast(t('team_edit_select_pet_first'), 'warning');
      return;
    }
    // Flutter：_onShareLineup 空槽守卫 → _showShareOptions → LineupSharePage 生成图片+QR；
    // Web 弹层内合并承载（图片下载 + 链接二维码 + 复制阵容码）
    setShareModalOpen(true);
  };

  /** 复制阵容码（对齐 Flutter _onCopyLineupCode：空成员前置校验 + 剪贴板降级 + 警告计数） */
  const copyLineupCode = async () => {
    // 空成员前置校验（普通位 + 随机位均计入，随机位可编码回游戏阵容码）
    const members = team.slots.filter((s) => s.pet || s.slotType === 'random');
    if (members.length === 0) {
      toast(t('team_edit_copy_need_member'), 'warning');
      return;
    }
    try {
      const res = await exportLineupCode(team, families, skills);
      // 三层降级：clipboard API → execCommand → 手动复制对话框（失败时对话框已弹出）
      const ok = await copyToClipboard(res.formattedCode);
      if (!ok) return;
      if (res.missingNames.length > 0) {
        // 缺槽明示（2026-09-24）：缺 game_base_conf_id 的槽位未编入码，游戏导入会丢
        toast(t('lineup_code_export_missing_slots', { count: res.missingNames.length, names: res.missingNames.join('、') }), 'warning');
      } else if (res.warnings.length > 0) {
        toast(t('team_edit_lineup_copied_warnings', { count: res.warnings.length }), 'success');
      } else {
        toast(t('team_edit_lineup_copied'), 'success');
      }
    } catch {
      toast(t('team_edit_copy_failed'), 'error');
    }
  };

  /** 模式切换（私有/公开；对齐 Flutter 2026-07-27 修订：点击直接切换，点保存/发布时才执行对应操作）。
   *  2026-11-20 引导拦截：未落「不再提示」标记的用户点击模式横幅时先弹确认弹窗讲清两种模式语义，
   *  确认后才真正切换（用户反馈：部分用户不知道横幅可点、不清楚公开/私有差异而不敢公开发布）；
   *  已落标记（或本会话已确认过）的用户保持旧口径直接切换。 */
  const toggleSharedMode = () => {
    if (isHintDismissed(MODE_GUIDE_KEY)) {
      setIsSharedMode((v) => !v);
      return;
    }
    setModeGuideOpen(true);
  };

  /** 引导弹窗「确认切换」：勾选「不再提示」→ 落账号级标记；未勾选 → 仅本会话不再弹 */
  const confirmModeToggle = (dontShowAgain: boolean) => {
    if (dontShowAgain) dismissHintForever(MODE_GUIDE_KEY);
    else ackHintForSession(MODE_GUIDE_KEY);
    setModeGuideDontShow(false);
    setModeGuideOpen(false);
    setIsSharedMode((v) => !v);
  };

  /** 移除槽位精灵 */
  const clearSlot = (i: number) => {
    const nextSlots = [...team.slots];
    nextSlots[i] = { slotId: team.slots[i].slotId, pet: null, slotType: 'normal', randomType: null };
    patchTeam({ slots: nextSlots });
    if (selectedIndex === i) setSelectedIndex(null);
  };

  /** 拖拽重排槽位（移动元素到目标位置；选中项跟随移动，避免排序后配置卡莫名收起） */
  const reorderSlots = (from: number, to: number) => {
    const nextSlots = [...team.slots];
    const [moved] = nextSlots.splice(from, 1);
    nextSlots.splice(to, 0, moved);
    patchTeam({ slots: nextSlots });
    setSelectedIndex((cur) => {
      if (cur == null) return null;
      if (cur === from) return to;
      // 移动是「取出 from 再插入 to」：区间内其它槽位整体反向平移一位
      if (from < to && cur > from && cur <= to) return cur - 1;
      if (from > to && cur >= to && cur < from) return cur + 1;
      return cur;
    });
  };

  /** 切换技能选择（对齐 Flutter _onSkillPoolTapped 2026-07-29 修订：同名取消 / 血脉最多1个自动替换 +
   *  自动切血脉提示 / canDuplicateSkills 重复携带，血脉「最多1个」优先级高于 canDuplicate） */
  const toggleSkill = (skillId: number) => {
    if (!slot?.pet || selectedIndex == null || !slotForm) return;
    const nextSlots = [...team.slots];
    const pet = { ...nextSlots[selectedIndex].pet! };
    const cur = pet.skills;
    const skill = skillMapMemo.get(skillId);
    const isBlood = isBloodlineSkill(slotForm, skillId);
    const canDuplicate = canDuplicateSkillsOf(slotFamily);

    // 1. 同名技能已存在且不可重复 → 取消选中（不切血脉）；同时弹该技能详情（对齐 Flutter _commitSkillChange 置顶详情）
    if (cur.includes(skillId) && !canDuplicate) {
      pet.skills = cur.filter((s) => s !== skillId);
      // ADR-065 D6：技能槽变更须同步重建「原游戏技能 ID」配对（否则保留的原 ID 错配到别的技能）
      pet.gameSkillIds = realignGameSkillIds(cur, pet.gameSkillIds, pet.skills, skillMapMemo);
      nextSlots[selectedIndex] = { ...nextSlots[selectedIndex], pet };
      patchTeam({ slots: nextSlots });
      if (skill) setDetailSkill(skillToDetailData(skill));
      return;
    }

    let switchToast: string | null = null;
    if (isBlood) {
      // 2. 血脉技能：清除其他血脉技能（保留同名防 canDuplicate 绕过），再填入
      const kept = cur.filter((s) => s === skillId || !isBloodlineSkill(slotForm, s));
      pet.skills = kept.length >= 4 ? kept : [...kept, skillId];
      // 3. 自动切血脉：技能血脉类型 = 技能自身属性（对齐 Flutter bloodlineSkills 按 skill.type 分组）；
      //    已是同属性血脉则只替换技能不提示
      const curBloodType = pet.bloodline?.startsWith('type:') ? pet.bloodline.slice(5) : null;
      if (skill && curBloodType !== skill.type) {
        pet.bloodline = `type:${skill.type}`;
        switchToast = t('team_edit_auto_switched_bloodline', { type: getTypeColor(skill.type)?.label ?? skill.type });
      }
    } else {
      // 4. 非血脉技能：按顺序填补；已满则提示并仅弹详情（对齐 Flutter：满槽报错 + setState 置顶详情）
      if (cur.length >= 4) {
        toast(t('team_edit_skill_slot_full'), 'warning');
        if (skill) setDetailSkill(skillToDetailData(skill));
        return;
      }
      pet.skills = [...cur, skillId];
    }
    // ADR-065 D6：技能槽变更须同步重建「原游戏技能 ID」配对（见 realignGameSkillIds 注释）
    pet.gameSkillIds = realignGameSkillIds(cur, pet.gameSkillIds, pet.skills, skillMapMemo);
    nextSlots[selectedIndex] = { ...nextSlots[selectedIndex], pet };
    patchTeam({ slots: nextSlots });
    if (skill) setDetailSkill(skillToDetailData(skill));
    if (switchToast) toast(switchToast, 'warning');
  };

  /** 切换形态（对齐 Flutter _onFormChanged：清空技能+ 调整血脉） */
  const handleFormChange = (formId: number) => {
    if (selectedIndex == null || !slotFamily || !slot?.pet) return;
    const newForm = slotFamily.forms.find((f) => f.formId === formId);
    if (!newForm) return;
    const nextSlots = [...team.slots];
    const pet = { ...nextSlots[selectedIndex].pet! };
    pet.formId = formId;
    pet.skills = []; // 新形态技能池不同，清空技能
    // 血脉调整（对齐 Flutter）：首领血脉保留；系别血脉不在新形态属性中回退；无血脉回退到主属性血脉
    const formTypes = [newForm.primaryType, newForm.secondaryType].filter((t): t is string => Boolean(t));
    const isLeader = pet.bloodline === 'leader';
    const curType = pet.bloodline?.startsWith('type:') ? pet.bloodline.slice(5) : null;
    if (!isLeader && (curType == null || !formTypes.includes(curType))) {
      pet.bloodline = `type:${newForm.primaryType}`;
    }
    nextSlots[selectedIndex] = { ...nextSlots[selectedIndex], pet };
    patchTeam({ slots: nextSlots });
  };

  /** 切换咕噜球 */
  const handleBallTypeChange = (v: string) => {
    if (selectedIndex == null || !slot?.pet) return;
    const nextSlots = [...team.slots];
    const pet = { ...nextSlots[selectedIndex].pet! };
    pet.ballType = v || null;
    nextSlots[selectedIndex] = { ...nextSlots[selectedIndex], pet };
    patchTeam({ slots: nextSlots });
  };

  /** 切换血脉（对齐 Flutter _onBloodlineChanged：自动移除不再可用的血脉技能）
   *  注：Web 无「技能→属性血脉」映射数据，保守移除全部血脉技能 */
  const handleBloodlineChange = (v: string) => {
    if (selectedIndex == null || !slot?.pet || !slotForm) return;
    const nextSlots = [...team.slots];
    const pet = { ...nextSlots[selectedIndex].pet! };
    // 游戏不存在「无血脉」：空值按形态首个系别兜底（2026-11-20 用户口径）
    pet.bloodline = v || (slotForm.primaryType ? `type:${slotForm.primaryType}` : null);
    const removed: number[] = [];
    pet.skills = pet.skills.filter((s) => {
      if (isBloodlineSkill(slotForm, s)) {
        removed.push(s);
        return false;
      }
      return true;
    });
    nextSlots[selectedIndex] = { ...nextSlots[selectedIndex], pet };
    patchTeam({ slots: nextSlots });
    if (removed.length > 0) {
      const names = removed.map((sid) => skillMapMemo.get(sid)?.name).filter(Boolean).join('、');
      toast(t('team_edit_auto_removed_skills', { names }), 'warning');
    }
  };

  /** 移除指定槽位的技能（对齐 Flutter _removeSkills） */
  const removeSkillAt = (index: number) => {
    if (!slot?.pet || selectedIndex == null) return;
    const nextSlots = [...team.slots];
    const pet = { ...nextSlots[selectedIndex].pet! };
    const cur = [...pet.skills];
    cur.splice(index, 1);
    pet.skills = cur;
    nextSlots[selectedIndex] = { ...nextSlots[selectedIndex], pet };
    patchTeam({ slots: nextSlots });
  };

  /** 技能槽拖拽重排（removeAt+insert 语义，照抄 PetBuildEditPage HTML5 DnD 先例；对齐 Flutter _onSkillReorder） */
  const reorderSkills = (from: number, to: number) => {
    if (!slot?.pet || selectedIndex == null || from === to) return;
    const nextSlots = [...team.slots];
    const pet = { ...nextSlots[selectedIndex].pet! };
    const cur = [...pet.skills];
    const [moved] = cur.splice(from, 1);
    if (moved == null) return;
    cur.splice(to, 0, moved);
    pet.skills = cur;
    nextSlots[selectedIndex] = { ...nextSlots[selectedIndex], pet };
    patchTeam({ slots: nextSlots });
  };

  /** 4 技能槽容器（ADR-386：与工具页/传动/计算器/精灵搭建共用同一拖拽原语） */
  const skillSlotsRef = useRef<HTMLDivElement | null>(null);
  /**
   * 分享图展开态（2026-11-23 用户口径：跟随当前界面）：本页暂无整体展开按钮 ⇒ 固定 false；
   * 接入整体展开/收起后把该值换成真实状态即可（分享弹窗内不做开关）。
   */
  const skillDrag = useSortableDrag({
    ids: SKILL_KEYS,
    containerRef: skillSlotsRef,
    onReorder: (from, to) => reorderSkills(from, to),
    canDrag: (i) => (slot?.pet?.skills?.[i] ?? null) != null,
    activationAxis: 'x',
    // 2026-11-23 用户口径：技能格要**直接拖动**，不要长按等待；
    // 横轴门控（activationAxis='x'）保证纵向手势仍交给页面滚动。
    touchLongPressMs: 0,
    commit: 'drop',
  });

  /** 名称处理（对齐 Flutter：空名称自动生成「队伍N」，N 取本地未占用最小编号；
      正则同时匹配中英文命名，避免跨语言改名后编号复用） */
  const autoTeamName = (candidate: string, all: Team[]): string => {
    const name = candidate.trim();
    if (name) return name;
    const used = new Set(
      all.map((x) => {
        const m = /^(?:队伍|Team\s*)(\d+)$/.exec(x.name);
        return m ? Number(m[1]) : 0;
      }),
    );
    let n = 1;
    while (used.has(n)) n++;
    return t('team_edit_auto_name', { n });
  };

  /** 校验通过后的私有保存（本地落库 + 清草稿；云同步由列表页手动/增量执行） */
  const doSavePrivate = (resolvedName: string) => {
    const next = saveTeam(teams, { ...team, name: resolvedName, isShared: false });
    setTeams(next);
    finishAndLeave();
    toast(t('team_edit_saved'), 'success');
  };

  /** 校验通过后的公开发布（A14：本地保存 → POST/PUT /social/lineups → 回写 sharedLineupId） */
  const doSaveAndPublish = async () => {
    setPublishConfirmOpen(false);
    setSaving(true); // 对齐 Flutter _saving：发布期间禁用保存/取消按钮
    const resolvedName = autoTeamName(team.name, teams);
    const base: Team = { ...team, name: resolvedName, isShared: true };
    const next = saveTeam(teams, base);
    setTeams(next);
    const isUpdate = Boolean(base.sharedLineupId);
    let publishOk = false;
    try {
      const snapshotJson = await buildTeamSnapshotJson(base);
      const magicName = base.magicId != null ? magics.find((m) => m.item_id === base.magicId)?.name ?? null : null;
      // ADR-402：发布时把「队伍检查」用的引擎分析一并上送 —— 广场详情直接读快照，
      // 不再每个访客打开都跑一遍 lineup_analyze（用户 2026-11-24：「服务器可以预存」）。
      // 计算失败返回 null ⇒ 不上传（读面回退本地计算），绝不因此阻塞发布。
      const analysisJson = await computeLineupAnalysisSnapshot({
        team: base,
        families,
        skillMap: skillMapMemo,
        trainingRef: trainingRef === 'loading' ? null : trainingRef,
        threats: v2Threats,
        candidates: v2Candidates,
        resonanceMagicName: magicName,
      });
      const params = {
        title: resolvedName,
        // 描述上送 **Delta JSON 字符串**（对齐 Flutter team_edit_page.dart:1630-1634 的
        // _publishDescriptionJson：v1 富文本化，展示端 plaza_lineup_detail_page._buildDescriptionSection
        // 只识别 Delta JSON / 纯文本两种形态）。
        // 修复 W-P1-2：此前直传 Markdown 原文，导致广场详情把 `**加粗**`、`【精灵:…】` 原样露出。
        // 本地 Team.description 仍保存 Markdown（编辑器 value 直接消费），仅在发布时编码。
        description: base.description.trim() ? mdToDeltaJson(base.description.trim()) : null,
        teamSnapshotJson: snapshotJson,
        resonanceMagicName: magicName,
        tags: base.tags,
        // ADR-234 AD-2：幂等键（服务端按「账号 + 本地队伍 id」判重，重试不再造重复记录）
        sourceTeamLocalId: base.id,
        // ADR-402：分析快照（null = 本次没算出来，服务端不覆盖；读面回退本地计算）
        analysisJson,
      };
      const publishedAt = Date.now();
      if (isUpdate && base.sharedLineupId) {
        await updatePublishedLineup(base.sharedLineupId, params);
        setTeams(
          saveTeam(next, {
            ...base,
            publishState: 'ok',
            lastPublishError: null,
            lastPublishAtMs: publishedAt,
          }),
        );
        toast(t('team_edit_update_success'), 'success');
      } else {
        const res = await publishLineup(params);
        // 服务端 lineup id 回写本地（后续编辑走 PUT、删除走 DELETE）
        setTeams(
          saveTeam(next, {
            ...base,
            sharedLineupId: res.id,
            publishState: 'ok',
            lastPublishError: null,
            lastPublishAtMs: publishedAt,
          }),
        );
        if (res.coin_reward && res.coin_reward.awarded > 0) {
          toast(t('team_edit_publish_success_reward', { coin: res.coin_reward.awarded }), 'success');
        } else {
          toast(t('team_edit_publish_success'), 'success');
        }
      }
      publishOk = true;
    } catch (err) {
      // 广场同步失败不回滚本地（对齐 Flutter：本地已保存，但广场同步失败：$errorMsg——带服务端原因）
      const e = err as { response?: { data?: { message?: string } }; message?: string } | null;
      const reason = e?.response?.data?.message || e?.message || '';
      // ADR-234 AD-3：失败原因落本地（徽标据此显示「为什么失败 + 多久了」，并作为自愈重试的依据）
      setTeams(
        saveTeam(next, {
          ...base,
          publishState: 'failed',
          lastPublishError: reason || null,
          lastPublishAtMs: Date.now(),
        }),
      );
      toast(t('team_edit_publish_sync_failed_reason', { msg: reason }), 'warning');
    }
    // ADR-089 阵容漏斗第 3 层：广场发布埋点（保存/发布共用的 team_edit_save 在 finishAndLeave）。
    // 失败单次上报不带 retry（ok=false + 归因粗分类），成功/失败各一条即可算「保存→发布」转化。
    trackEvent(TrackEvents.TEAM_PUBLISH_PLAZA, {
      pet_count: base.slots.filter((s) => s.pet || s.slotType === 'random').length,
      is_update: isUpdate,
      ok: publishOk,
      ...(publishOk ? {} : { error_kind: 'server' }),
    });
    finishAndLeave();
  };

  /** 保存/发布收尾：清草稿 + 返回列表（对齐 Flutter _teamSaved=true → pop） */
  const finishAndLeave = () => {
    savedRef.current = true;
    // ADR-057：手动更正批量上报（用户口径「保存后自动提交，即使仅本地保存」；
    // fire-and-forget 幂等，失败静默不影响保存流程；两处保存唯一收尾点 ⇒ 单点接线）
    if (pendingCorrections.length > 0) {
      submitMappingCorrections(pendingCorrections);
      setPendingCorrections([]);
    }
    // ADR-048 F-3：阵容保存埋点（**核心动作 A**，北极星口径）。
    // 挂此处而非两个保存函数各写一处：这是私有保存与公开发布**共用的唯一收尾点**
    // （本文件仅此二处调用它，无取消路径）。核心动作少记会直接压低北极星指标，
    // 且不报错、不丢数据、只是数字偏小——两处分别实现必然随时间漂移。
    // 公开发布同步失败时本地已保存且不回滚（见 doSaveAndPublish 注释），故仍计入。
    // pet_count 沿用本页既有的「有效成员」口径（普通位 + 随机位），不另造判断。
    trackEvent(TrackEvents.TEAM_EDIT_SAVE, {
      pet_count: team.slots.filter((s) => s.pet || s.slotType === 'random').length,
      is_new: isNew,
    });
    // ADR-089 W4：保存后自动增量云同步（fire-and-forget；私有保存与发布保存的共用收尾点，
    // 发布路径的 sharedLineupId 回写在调用前完成 ⇒ 脏标已含全部变更）。未登录内部静默跳过。
    void autoSyncTeamsAfterLocalChange();
    if (isNew) clearTeamDraft();
    // 编辑已有阵容：内容已落正式存档，清除编辑草稿（防与存档内容分叉）
    else clearTeamEditDraft();
    navigate('/party');
  };

  const handleSave = () => {
    if (saving) return;
    // 有效成员 = 普通精灵位 + 随机精灵位（随机位计入「已选」校验；无技能校验仅针对普通位）
    const members = team.slots.filter((s) => s.pet || s.slotType === 'random');
    // 保存前合理性校验（对齐 Flutter _onSave；确认对话框改自绘 Modal，#38「否」高亮引导）
    if (members.length === 0) {
      toast(t('team_edit_select_at_least_one'), 'warning');
      return;
    }
    if (!team.magicId) {
      setValidationConfirm(t('team_edit_no_magic_confirm'));
      return;
    }
    // 随机槽没有具体精灵与技能，跳过技能校验（否则 s.pet! 解引用 null 直接抛异常）。
    const noSkillMembers = members.filter((s) => s.slotType !== 'random' && (!s.pet || s.pet.skills.length === 0));
    if (noSkillMembers.length > 0) {
      const petNames = noSkillMembers.map((s) => s.pet!.name).join('、');
      setValidationConfirm(t('team_edit_no_skill_confirm', { names: petNames }));
      return;
    }
    proceedSave();
  };

  /** 校验通过（或用户确认继续）后的保存分流：公开=发布确认弹窗，私有=直接落库 */
  const proceedSave = () => {
    const resolvedName = autoTeamName(team.name, teams);
    if (isSharedMode) {
      // A14 登录门禁（对齐 Flutter：未登录引导登录并中止，避免「本地已保存但广场同步失败」歧义）
      if (!account) {
        setLoginGuideOpen(true);
        return;
      }
      // ADR-368 D5：公开发布必须能讲清核心打法/关键技巧/应对；纯符号/空白不算字数。
      const descCount = descriptionCharCount(team.description);
      if (descCount < MIN_PUBLIC_DESC_CHARS) {
        toast(
          t('team_edit_publish_desc_too_short', {
            min: MIN_PUBLIC_DESC_CHARS,
            count: descCount,
          }),
          'warning',
        );
        return;
      }
      setPublishConfirmOpen(true);
      return;
    }
    doSavePrivate(resolvedName);
  };

  /** 直接返回（顶栏返回/取消按钮；对齐 Flutter PopScope 草稿语义）：
   * 新建未保存 → 有内容存草稿（下次新建时提示恢复）；保存成功 → 清草稿；编辑已有 → 不动草稿 */
  const settleDraftOnExit = () => {
    if (isNew && !savedRef.current) {
      saveTeamDraft({
        teamName: team.name,
        tags: team.tags,
        magicId: team.magicId,
        isSharedMode,
        description: team.description,
        slots: team.slots,
        savedAt: Date.now(),
      });
    } else if (isNew && savedRef.current) {
      clearTeamDraft();
    }
  };

  const exitToParty = () => {
    settleDraftOnExit();
    navigate('/party');
  };

  // ── 编辑面板三区块（2026-11-21 改版）：宽屏双列同显与窄屏 2-tab 消费同一段 JSX（L2-011 禁止复制两份）。
  // 必须是**惰性函数**而非 const JSX：区块内直接读 slot.pet（slot = team.slots[selectedIndex ?? -1]，
  // 未选中时 undefined），const 写法会在组件每次渲染时急切求值——首屏（无选中槽位）即抛
  // 「Cannot read properties of undefined (reading 'pet')」。函数仅在下方 slot?.pet 守卫内被调用。
  // slot.pet! 断言安全性依据：调用点都在 `slot?.pet && selectedIndex != null` 守卫内（宽窄两形态皆如此），
  // 守卫收窄无法穿透函数定义（TS 限制），沿用本文件 slot.pet!.skills 既有断言习惯。
  /** 血脉区块（系别血脉/首领血脉；游戏不存在「无血脉」——未设置时按形态首个系别兜底显示） */
  const bloodlineSection = () => (
    <div style={{ marginBottom: spacing.md }}>
      <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('team_edit_tab_bloodline')}</div>
      <BloodlineSelect
        value={slot.pet!.bloodline ?? (slotForm?.primaryType ? `type:${slotForm.primaryType}` : '')}
        options={bloodlineOptions(slotFamily ?? null, t)}
        onChange={handleBloodlineChange}
      />
    </div>
  );
  /** 资质区块：性格（#20 形态共享组件）+ 个体值编辑 */
  const qualificationSection = () => (
    <>
      {/* 性格选择（#20 形态：名 chip + 加/减属性 popup + 冲突自动换算；共享组件对齐 PetBuildEditPage） */}
      <div style={{ marginBottom: spacing.md }}>
        <div data-testid="nature_label" style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('team_edit_nature')}</div>
        <NatureStatSelector
          value={slot.pet!.nature}
          ivs={(slot.pet!.ivs ?? {}) as Record<string, number | undefined>}
          notSelectedText={t('team_edit_not_selected')}
          plusText={t('team_edit_nature_plus')}
          minusText={t('team_edit_nature_minus')}
          onChange={(v) => {
            if (selectedIndex == null) return;
            const nextSlots = [...team.slots];
            const pet = { ...nextSlots[selectedIndex].pet! };
            pet.nature = v || null;
            // 加生命性格自动填充个体值（HP/物防/魔防）；X#20 autofill 行为待裁决，保持既有实现不动
            if (v && isHpBoostingNature(v)) {
              pet.ivs = { hp: 60, defense: 60, magicDefense: 60 };
            }
            nextSlots[selectedIndex] = { ...nextSlots[selectedIndex], pet };
            patchTeam({ slots: nextSlots });
          }}
        />
      </div>
      {/* 个体值编辑 */}
      <div style={{ marginBottom: spacing.md }}>
        <IvEditor
          value={(slot.pet!.ivs ?? {}) as SlotIvs}
          onChange={(ivs) => {
            if (selectedIndex == null) return;
            const nextSlots = [...team.slots];
            const pet = { ...nextSlots[selectedIndex].pet! };
            pet.ivs = ivs;
            nextSlots[selectedIndex] = { ...nextSlots[selectedIndex], pet };
            patchTeam({ slots: nextSlots });
          }}
        />
      </div>
    </>
  );
  /** 技能区块：4 槽位（72×84 竖卡）+ 可重复携带提示；点空槽开 SkillPoolSheet 底部浮层 */
  const skillSection = () => (
    <div data-testid="skills_section">
      <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: 6 }}>
        {t('team_edit_skill')}（{slot.pet!.skills.length}/4）</div>
      {/* 可重复携带提示行（对齐 Flutter team_member_editor:1293-1307 canDuplicateSkills info 行） */}
      {canDuplicateSkillsOf(slotFamily) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 8, fontSize: 12, color: colors.error }}>
          <span aria-hidden>ℹ️</span>
          <span>{t('editor_skill_dup_hint')}</span>
        </div>
      )}
      {/* 4 技能槽位（72×84 竖卡：图标 36 置顶 + 品牌色 12% 名称带 + 右上叉叉；
          点击空槽开技能池浮层 / 填充槽看详情 / 拖拽排序，对齐 Flutter _buildHorizontalSlot） */}
      <div ref={skillSlotsRef} style={{ display: 'flex', gap: 8 }}>
        {[0, 1, 2, 3].map((i) => {
          const sid = slot.pet!.skills[i];
          const skill = sid != null ? skillMapMemo.get(sid) : undefined;
          const dragBinding = skillDrag.getItemBinding(SKILL_KEYS[i]);
          return (
            <div
              key={i}
              {...dragBinding}
              data-testid="skill_slot"
              // 2026-11-23：技能格内是 <img>，桌面/触屏 web 会触发原生图片拖拽与
              // 长按「保存图片」菜单，把自定义拖动整段吃掉 —— 容器上显式阻断。
              draggable={false}
              onDragStart={(e) => e.preventDefault()}
              onContextMenu={(e) => e.preventDefault()}
              onClick={() => {
                if (skill) setDetailSkill(skillToDetailData(skill));
                else {
                  setDetailSkill(null);
                  setSkillPanelOpen(true);
                }
              }}
              onKeyDown={(e) => {
                dragBinding.onKeyDown(e);
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (skill) setDetailSkill(skillToDetailData(skill));
                  else {
                    setDetailSkill(null);
                    setSkillPanelOpen(true);
                  }
                }
              }}
              style={{
                position: 'relative',
                width: 72,
                height: 84,
                borderRadius: borderRadius.md,
                border: skill ? `1px solid ${colors.border}` : `1px dashed ${colors.border}`,
                background: colors.surface,
                outline:
                  skillDrag.overIndex === i && skillDrag.draggingId !== SKILL_KEYS[i]
                    ? `2px solid ${colors.primary}`
                    : 'none',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                overflow: 'hidden',
                cursor: 'pointer',
                flexShrink: 0,
                boxSizing: 'border-box',
                fontSize: 24,
                color: colors.textTertiary,
                userSelect: 'none',
                // iOS/Android WebView：长按不弹「存储图像」；触摸手势不进浏览器默认行为
                WebkitTouchCallout: 'none',
                WebkitUserSelect: 'none',
                touchAction: 'pan-y',
              }}
            >
              {skill ? (
                <>
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', paddingTop: 4 }}>
                    <SkillIcon iconUrl={skillIconUrl(skill.name)} name={skill.name} size={36} showLabel={false} />
                  </div>
                  <div style={{ width: '100%', padding: '3px 2px', background: `${colors.primary}1f`, textAlign: 'center', boxSizing: 'border-box' }}>
                    <span style={{ display: 'block', fontSize: 10, fontWeight: 600, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {skill.name}
                    </span>
                  </div>
                  <button
                    data-testid="skill_slot_remove"
                    aria-label={`${t('pet_build_detail_delete')} ${skill.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      removeSkillAt(i);
                    }}
                    style={{
                      position: 'absolute',
                      top: 2,
                      right: 2,
                      width: 18,
                      height: 18,
                      borderRadius: '50%',
                      border: 'none',
                      background: colors.textTertiary,
                      color: '#fff',
                      fontSize: 11,
                      lineHeight: 1,
                      cursor: 'pointer',
                      padding: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    ✕
                  </button>
                </>
              ) : (
                <span>+</span>
              )}
            </div>
          );
        })}
      </div>
      {/* 传动模拟卡片（ADR-408 AD-1 / 2026-11-28 v1.1）：4 槽全满且任一技能传动 > 0 才渲染
          （组件内部判定，全无传动 / 槽未满整块不渲染）。技能**自动代入**当前 4 槽并按槽序
          组装入参——拖动排序后表格实时重算；计算只走 wasm battle_transmission_simulate
          （ADR-335），表格与工具页同一共享组件。v1.1 起卡内默认展开，不再跳工具页。 */}
      <TransmissionPreviewSection
        skills={[0, 1, 2, 3].map((i) => {
          const sid = slot.pet!.skills[i];
          return sid != null ? skillMapMemo.get(sid) ?? null : null;
        })}
      />
    </div>
  );

  /**
   * 成员卡片组展开态（2026-11-24 用户口径：编辑队伍页也要有「展开/收起全部配置」，
   * 且与阵容广场**互通**、账号级持久化——展开就都展开，收起就都收起）。
   * 单源 = `useSlotCardsExpanded`（core/slotCardsPreference：localStorage 镜像 + /settings/ui-hints）；
   * 收起 = 只留立绘/名字/属性血脉/4 技能图标（定位标签不渲染）。
   */
  const [membersExpanded, setMembersExpanded] = useSlotCardsExpanded();
  /** 分享图展开态（2026-11-23 用户口径：跟随当前界面；现由上面真实状态驱动，此前固定 false） */
  const shareExpanded = membersExpanded;
  /**
   * 分享图右侧信息卡（跟随界面）：取技能检查卡的引擎均值构造「平均能耗」。
   * cards 未就绪（loading/error）⇒ null = 右侧不画信息卡（二维码仍在，L1-019）。
   */
  const shareInfoCard = useMemo(() => {
    const skillCard = checkCards.find((c) => c.key === 'skill');
    if (!skillCard || skillCard.status !== 'ready' || skillCard.avgCost == null) return null;
    const lines = [
      `全队平均能耗 ${skillCard.avgCost.toFixed(2)}`,
      ...(skillCard.highCostCount != null ? [`${skillCard.highCostCount} 个 ≥4 费技能`] : []),
      ...(skillCard.incompleteSlots?.length ? [`${skillCard.incompleteSlots.length} 个槽位待检查`] : []),
    ];
    // 柱状：全队技能按 0/1/2/3/4+ 五档计数（pet.skills → skillMap 反查能耗）
    const buckets = [0, 0, 0, 0, 0];
    for (const slot of team.slots) {
      for (const id of slot.pet?.skills ?? []) {
        const cost = skillMapMemo.get(id)?.costBase;
        if (cost == null) continue;
        buckets[Math.min(cost, 4)] += 1;
      }
    }
    const hasBars = buckets.some((v) => v > 0);
    return { title: '平均能耗', lines, ...(hasBars ? { bars: buckets } : {}) };
  }, [checkCards]);

  return (
    <div style={{ padding: spacing.xl }}>
        {/* 顶栏（ADR-380）：只保留返回 + 导入阵容；复制/分享移到底部保存左侧，配队分析入口进威胁卡 */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.md }}>
          <Link
            to="/party"
            data-testid="back_link"
            onClick={(e) => {
              e.preventDefault();
              exitToParty();
            }}
            style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}
          >
            {t('team_edit_back_to_party')}
          </Link>
          <div style={{ display: 'flex', gap: 8 }}>
            <button data-testid="import_code_btn" onClick={openImportDialog} style={topBtn()} title={t('team_edit_import_lineup')}>
              📋 {t('team_edit_import_lineup')}</button>
          </div>
        </div>

      <div style={{ marginTop: spacing.md }}>
        {/* 名称输入与私有/公开切换已按 ADR-380 下移：名称在标签描述上方，模式切换在保存上一行 */}

        {/* 6 槽位卡片（ADR-380）：列数按容器宽 3/2/1；点击/拖拽/空槽/随机槽语义不变 */}
        <div data-testid="slots_section">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm }}>
            <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{t('team_edit_lineup_slots')}</span>
            {/* 展开/收起全部配置（2026-11-24：与阵容广场共用账号偏好，一处切换两处一致） */}
            <MembersToggleButton
              expanded={membersExpanded}
              onToggle={() => setMembersExpanded(!membersExpanded)}
              testId="team_edit_members_toggle"
            />
          </div>
          <TeamSlotCardGrid
            team={team}
            families={families}
            skillMap={skillMapMemo}
            slotPositions={slotPositions}
            selectedIndex={selectedIndex}
            rowRef={slotsRowRef}
            getSlotBinding={getSlotBinding}
            overIndex={slotDrag.overIndex}
            draggingId={slotDrag.draggingId}
            expanded={membersExpanded}
            onSlotClick={handleSlotClick}
            onSkillHoverStart={handleCardSkillHoverStart}
            onSkillHoverEnd={handleCardSkillHoverEnd}
            onSkillSelect={handleCardSkillSelect}
            t={t}
          />
        </div>

        {/* 选中槽位编辑面板（血脉/资质/技能） */}
        {slot?.pet && selectedIndex != null && (
          // 2026-11-24 用户反馈（图二红框）：面板此前无上间距，直接贴住 6 槽网格最后一行；
          // HarmonyCard 只带自己的内距，间距必须由这一层给（spacing.md 与网格内部 gap 同档）。
          <div data-testid="slot_edit_panel" style={{ marginTop: spacing.md }}>
          <HarmonyCard style={{ marginBottom: spacing.md }}>
            {/* 头部：配置对象名 + 右上动作（2026-11-02 用户口径：更换精灵 / 移除精灵统一在此，
                小头像不再挂叉叉，也不再用「再点 / 长按槽位」开选精灵） */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, marginBottom: spacing.md, flexWrap: 'wrap' }}>
              <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{t('team_edit_config')} {slot.pet.name}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                <button
                  data-testid="slot_replace_btn"
                  onClick={() => setPicking(true)}
                  style={slotActionBtnStyle(colors.primary)}
                >
                  {t('team_edit_replace_pet')}
                </button>
                <button
                  data-testid="slot_remove_btn"
                  onClick={() => {
                    if (selectedIndex != null) clearSlot(selectedIndex);
                  }}
                  style={slotActionBtnStyle(colors.error)}
                >
                  {t('team_edit_remove_pet')}
                </button>
              </div>
            </div>
            {/* 定位标签（主定位/联攻联防/倾泻，点击看规则；标签/规则 key 与 TeamAnalysisCard 共用） */}
            {slotPosition &&
              (slotPosition.topPositions.length > 0 || slotPosition.teamRole || slotPosition.hasMarkClear) && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: spacing.md }}>
                  {slotPosition.topPositions.map((p) => (
                    <span
                      key={p}
                      onClick={() => setRuleSheet({ label: t(POSITION_LABEL_KEY[p]), category: 'main', ruleText: t(RULE_KEY[p]), score: slotPosition.scoreDetails[p] })}
                      style={posTagStyle(colors.primary)}
                    >
                      {t(POSITION_LABEL_KEY[p])}
                    </span>
                  ))}
                  {slotPosition.teamRole && (
                    <span
                      onClick={() => setRuleSheet({ label: t(ROLE_LABEL_KEY[slotPosition.teamRole!]), category: 'role', ruleText: t(RULE_KEY[slotPosition.teamRole!]) })}
                      style={posTagStyle(colors.success)}
                    >
                      {t(ROLE_LABEL_KEY[slotPosition.teamRole])}
                    </span>
                  )}
                  {slotPosition.hasMarkClear && (
                    <span
                      onClick={() => setRuleSheet({ label: t(MARK_CLEAR_LABEL_KEY), category: 'mark', ruleText: t(RULE_KEY.clear) })}
                      style={posTagStyle(colors.warning)}
                    >
                      {t(MARK_CLEAR_LABEL_KEY)}
                    </span>
                  )}
                </div>
              )}
            {/* 形态选择（仅多形态精灵；首领形态不在阵容配置展示） */}
            {selectableForms.length > 1 && (
              <div style={{ marginBottom: spacing.md }}>
                <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('team_edit_form')}</div>
                <Dropdown
                  value={String(slotForm?.formId ?? slotFamily?.mainForm.formId ?? '')}
                  options={selectableForms.map((f) => ({
                    value: String(f.formId),
                    label: f.formType === 'leader' ? t('team_edit_leader_format', { name: f.petName }) : (f.formName || f.petName),
                  }))}
                  onChange={(v) => handleFormChange(Number(v))}
                  style={{ width: '100%' }}
                />
              </div>
            )}
            {/* 编辑区（2026-11-21 用户口径改版，取代原「血脉/资质/技能」3-tab）：
                宽屏 expanded（≥840）：双列同显无 tab——左列「资质」= 血脉+性格+个体值，右列「技能」= 4 槽，一屏看全免切换；
                窄窗：2 tab（资质 tab 顶部 = 血脉区 / 技能 tab 原样），切一次即达全部配置。
                Android SlotEditorPanel 同批 2-tab 化（CORR-GOV-004 多端收敛；Flutter 参考端 3-tab 形态
                按「冻结三义拆分」不再构成上限——本域按需求契约演进，登记 ADR-376）。 */}
            {isDesktop ? (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                  gap: spacing.lg,
                  alignItems: 'start',
                }}
              >
                {/* 左列：资质（血脉 → 性格 → 个体值，区块间距由各区块自带 marginBottom 承担） */}
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
                    {t('team_edit_tab_qualification')}
                  </div>
                  {bloodlineSection()}
                  {qualificationSection()}
                </div>
                {/* 右列：技能（skillSection 自带「技能（n/4）」标题行，与左列标题同级加粗） */}
                <div>{skillSection()}</div>
              </div>
            ) : (
              <>
                {/* Tab 切换栏（窄屏 2 tab，选中态品牌色） */}
                <div style={{ display: 'flex', gap: 0, marginBottom: spacing.md, borderBottom: `1px solid ${colors.border}` }}>
                  {([
                    { key: 'qualification' as const, label: t('team_edit_tab_qualification') },
                    { key: 'skill' as const, label: t('team_edit_tab_skill') },
                  ]).map((tab) => {
                    const active = editTab === tab.key;
                    return (
                      <button
                        key={tab.key}
                        onClick={() => setEditTab(tab.key)}
                        style={{
                          flex: 1,
                          padding: '8px 0',
                          border: 'none',
                          borderBottom: active ? `2px solid ${colors.primary}` : '2px solid transparent',
                          background: 'transparent',
                          fontSize: 13,
                          fontWeight: active ? 600 : 400,
                          color: active ? colors.primary : colors.textSecondary,
                          cursor: 'pointer',
                        }}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
                {/* Tab 内容（资质 tab 顶部 = 血脉区；原「血脉」tab 并入，editTab 仅剩 2 值） */}
                {editTab === 'qualification' && (
                  <div>
                    {bloodlineSection()}
                    {qualificationSection()}
                  </div>
                )}
                {editTab === 'skill' && skillSection()}
              </>
            )}
            {/* 咕噜球（仅「契约的形状」特性精灵；置于编辑区之后常驻——宽屏双列与窄屏任一 tab 下都可见，
                对齐 Flutter team_member_editor.dart:314-317 _buildBallSelector 位置修订；
                2026-10-15 抽取 BallTypeSelect 共享组件（内部自门控特性显隐），选秀反制配置同源消费） */}
            <BallTypeSelect family={slotFamily} value={slot.pet.ballType ?? ''} onChange={handleBallTypeChange} />
          </HarmonyCard>
          </div>
        )}

        {/* 随机精灵位配置卡（2026-11-02 用户口径：随机槽也要保留这张卡片，只做与其他精灵的
            UI 对齐——卡头同形（配置 XXX + 更换/移除），**卡体无内容**（随机槽不绑定具体精灵，
            无血脉/资质/技能可配）。这样去掉小头像叉叉后仍能改/删该槽位，页面也不会跳空。） */}
        {selectedIndex != null && selectedSlot?.slotType === 'random' && !selectedSlot.pet && (
          // 同类缺陷一并修（L2-010）：随机槽面板与精灵编辑面板同位置，同样缺上间距。
          <div data-testid="random_slot_panel" style={{ marginTop: spacing.md }}>
          <HarmonyCard style={{ marginBottom: spacing.md }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, marginBottom: spacing.md, flexWrap: 'wrap' }}>
              <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>
                {t('team_edit_config')} {t('team_edit_random_pet')}
                {selectedSlot.randomType ? `（${getTypeColor(selectedSlot.randomType).label}系）` : ''}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                <button
                  data-testid="random_slot_replace_btn"
                  onClick={() => setPicking(true)}
                  style={slotActionBtnStyle(colors.primary)}
                >
                  {t('team_edit_replace_pet')}
                </button>
                <button
                  data-testid="random_slot_remove_btn"
                  onClick={() => clearSlot(selectedIndex)}
                  style={slotActionBtnStyle(colors.error)}
                >
                  {t('team_edit_remove_pet')}
                </button>
              </div>
            </div>
          </HarmonyCard>
          </div>
        )}

        {/* 队伍共鸣魔法（ADR-380：编辑面板之后、检查区之前；单独一行保留图标；点击走现有选择器，不悬停） */}
        <TeamMagicRow
          ref={magicRowRef}
          magics={magics}
          value={team.magicId ?? null}
          onChange={(id) => patchTeam({ magicId: id })}
          onOpen={handleMagicOpen}
          t={t}
        />

        {/* 队伍检查（ADR-380：5 张摘要卡 + 悬停/点击详情；数值来自引擎 lineup_analyze） */}
        <TeamCheckSection
          ref={checkSectionRef}
          cards={checkCards}
          analysis={lineupAnalysis}
          status={lineupStatus}
          errorText={lineupError}
          team={team}
          skillMap={skillMapMemo}
          members={analysisMembers}
          positions={teamPositionSummary}
          chart={chart}
          onOpenAnalysis={handleOpenAnalysis}
          onJumpToSlot={handleJumpToSlot}
          onBeforePin={handleBeforePin}
        />

        {/* AI 反制推荐（ADR-060 v2.0 · AD-12 唯一推荐入口：伤害实证+配好+理由；
            合并旧「队友推荐/拦截倾泻」与「AI 完善」两入口——v2.0 用户裁定） */}
        {analysisMembers.length > 0 && (
          <CounterPickCard
            op={v2Pick}
            onAdopt={adoptV2Pick}
            onRotate={rotateV2Pick}
            threatBuilds={petBuildsCache}
            commentary={commentary && commentary.petName === v2Pick?.pet_name ? commentary : null}
            onAskCommentary={handleAskCommentary}
            onStopCommentary={stopCommentary}
          />
        )}

        {/* 队伍名称（ADR-380：从顶部下移到标签描述上方） */}
        <div data-testid="team_name_block" style={{ marginBottom: spacing.md }}>
          <div style={{ fontSize: typography.bodySmall.fontSize, fontWeight: 700, color: colors.text, marginBottom: spacing.xs }}>
            {t('team_edit_team_name')}
          </div>
          <input
            data-testid="team_name"
            value={team.name}
            onChange={(e) => patchTeam({ name: e.target.value })}
            placeholder={t('team_edit_name_placeholder')}
            style={{
              width: '100%',
              padding: '12px 16px',
              borderRadius: borderRadius.lg,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              fontSize: 18,
              fontWeight: 600,
              color: colors.text,
              outline: 'none',
              boxSizing: 'border-box',
            }}
          />
        </div>

        {/* 标签 + 描述（TagEditor 受控组件） */}
        <div data-testid="tags_desc_card">
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <TagEditor
            labelText={t('team_edit_tags')}
            selectedTags={new Set(team.tags)}
            // 候选 = 队伍用途标签（本地组织）+ 广场系统标签（与 PlazaLineupListPage SYSTEM_TAG_VALUES
            // 同值，用于广场筛选命中）+「搬运」（2026-11-21 用户裁定：搬运/转载语义同义，打任一词
            // 筛选任一词都要能搜到；服务端 expand_tag_synonyms 展开，此处只保证两头候选对称）。
            defaultTags={[
              t('team_edit_tag_main'),
              'PVP',
              'PVE',
              t('team_edit_tag_backup'),
              t('team_edit_tag_test'),
              '平衡队',
              '体系队',
              '科研',
              '原创',
              '转载',
              '搬运',
            ]}
            onChanged={(next) => patchTeam({ tags: [...next] })}
          />
          <div style={{ marginTop: spacing.md }} data-testid="team_description">
            {/* 展开按钮行（对齐 Flutter 描述右上角 fullscreen 图标按钮，#30） */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 2 }}>
              <button
                type="button"
                data-testid="desc_fullscreen_btn"
                title={t('team_edit_desc_expand')}
                onClick={() => setDescFullOpen(true)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  border: 'none',
                  background: 'none',
                  color: colors.textTertiary,
                  fontSize: 12,
                  cursor: 'pointer',
                  padding: '2px 6px',
                }}
              >
                <Maximize2 size={14} />
                {t('team_edit_desc_expand')}
              </button>
            </div>
            {/* 富文本描述（复用文章编辑器 MarkdownEditor：加粗/斜体/删除线/列表/引用/链接 +
                资源引用标记【精灵:xx】等，存纯文本标记串与 Flutter v1.6 语义一致，#29） */}
            <MarkdownEditor
              value={team.description}
              onChange={(v) => patchTeam({ description: v })}
              placeholder={t('team_edit_desc_placeholder')}
              minHeight={96}
              labels={{ edit: t('team_edit_desc_edit'), preview: t('team_edit_desc_preview') }}
            />
            {isSharedMode && (
              <div
                style={{
                  marginTop: 4,
                  fontSize: 11,
                  color:
                    descriptionCharCount(team.description) >= MIN_PUBLIC_DESC_CHARS
                      ? colors.success
                      : colors.warning,
                }}
              >
                {t('team_edit_desc_min_hint', {
                  count: descriptionCharCount(team.description),
                  min: MIN_PUBLIC_DESC_CHARS,
                })}
              </div>
            )}
          </div>
          {/* 打法步骤（ADR-464 S2 · 2026-12-12 用户裁定移入标签描述卡内：描述散文之后，
              语义同属「这支队怎么打」；goal/道具自由输入、词表只作提示——人工输入通道第一目的） */}
          <div style={{ marginTop: spacing.md }} data-testid="gamescript_embed">
            <TeamGamescriptCard
              team={team}
              value={team.gameScript ?? null}
              onChange={(next) => patchTeam({ gameScript: next })}
              onDescriptionChange={(next) => patchTeam({ description: next })}
              t={t}
            />
          </div>
        </HarmonyCard>
        </div>

        {/* 私有/公开切换（ADR-380：放在保存上一行；点击整行或右侧按钮都触发原 toggleSharedMode 引导） */}
        <div
          data-testid="mode_banner"
          role="button"
          tabIndex={0}
          onClick={toggleSharedMode}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            toggleSharedMode();
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.sm,
            marginTop: spacing.md,
            padding: `${spacing.s10}px ${spacing.md}px`,
            borderRadius: borderRadius.lg,
            background: isSharedMode ? tint(colors.warning, 10) : colors.surface,
            border: `1px solid ${isSharedMode ? tint(colors.warning, 40) : colors.border}`,
            boxShadow: shadows.card,
            cursor: 'pointer',
            fontSize: typography.caption.fontSize,
            fontWeight: 600,
            color: isSharedMode ? colors.warning : colors.textSecondary,
          }}
        >
          <span>{isSharedMode ? t('team_edit_mode_shared') : t('team_edit_mode_private')}</span>
          <span
            style={{
              padding: `${spacing.xs}px ${spacing.s10}px`,
              borderRadius: borderRadius.round,
              background: isSharedMode ? tint(colors.warning, 20) : colors.surfaceSecondary,
              fontSize: typography.captionSecondary.fontSize,
              whiteSpace: 'nowrap',
            }}
          >
            {isSharedMode ? t('team_edit_switch_private') : t('team_edit_switch_shared')}
          </span>
        </div>

        {/* 动作条（ADR-380）：复制阵容码/分享在保存左侧；保存/取消保留原动作 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginTop: spacing.md, flexWrap: 'wrap' }}>
          <button data-testid="copy_code_btn" onClick={copyLineupCode} style={topBtn()} title={t('team_edit_copy_lineup')}>
            📄 {t('team_edit_copy_lineup')}</button>
          <button data-testid="share_btn" onClick={shareTeam} style={topBtn()} title={t('team_edit_share')}>
            🔗 {t('team_edit_share')}
          </button>
          <span style={{ flex: 1 }} />
          <button
            data-testid="save_button"
            onClick={handleSave}
            disabled={saving}
            style={{
              minWidth: 160,
              padding: '14px 24px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: colors.onPrimary,
              fontSize: 16,
              fontWeight: 600,
              cursor: saving ? 'not-allowed' : 'pointer',
              opacity: saving ? 0.6 : 1,
            }}
          >
            {/* 文案随模式切换（#5 + 对齐 team_edit_page.dart：公开/共享模式=「发布」、私有新建=「创建」、私有编辑=「保存」）；保存中=loading 文案 + 禁用 */}
            {saving ? t('team_edit_saving') : isSharedMode ? t('team_edit_publish') : isNew ? t('team_edit_create') : t('team_edit_save')}
          </button>
          <button
            data-testid="cancel_button"
            onClick={exitToParty}
            disabled={saving}
            style={{
              padding: '14px 28px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.textSecondary,
              fontSize: 16,
              fontWeight: 600,
              cursor: saving ? 'not-allowed' : 'pointer',
              opacity: saving ? 0.6 : 1,
            }}
          >
            {t('cancel')}
          </button>
        </div>
      </div>

      {/* 选精灵弹层（共享组件，对齐 Flutter PetSelectionDialog；含顶部「随机精灵」入口 +
          工具行「使用已有配置」二级入口；testId="pet_picker" 与文案「选择精灵」为走查契约，不可改） */}
      <PetSelectionDialog
        open={picking}
        families={families}
        onPick={handlePickPet}
        onPickWithSkills={handlePickPetWithSkills}
        onPickRandom={() => {
          setPicking(false);
          setPickingRandomType(true);
        }}
        onPickExistingBuild={() => setBuildPickerOpen(true)}
        onPickFromBox={() => setBoxPickerOpen(true)}
        onClose={() => setPicking(false)}
        titleKey="team_edit_select_pet"
        searchPlaceholderKey="pet_picker_search_placeholder"
        emptyKey="pet_build_edit_picker_empty"
        countKey="pet_build_edit_picker_count"
        clearTypesKey="pet_build_edit_picker_clear_types"
        testId="pet_picker"
      />

      {/* 从盒子选择二级弹层（ADR-301）：live→saved→cloud 自装载，选中经 handlePickBoxPet 预填真实养成 */}
      <BoxSelectionDialog
        open={boxPickerOpen}
        onSelect={handlePickBoxPet}
        onClose={() => setBoxPickerOpen(false)}
      />

      {/* 随机精灵「指定属性」二级弹层（2026-08-24） */}
      {pickingRandomType && (
        <RandomTypePickerModal
          onConfirm={handleSetRandomSlot}
          onClose={() => setPickingRandomType(false)}
        />
      )}

      {/* 技能详情浮窗（对齐 Flutter SkillDetailPopup）
          术语表 + 形态 id 传入：描述里的「传动」可点击弹解释并带跳转按钮（跳传动模拟页）
          onBeforeNavigate：跳转前兜底落一次编辑草稿（编辑已有阵容时），保证跳走瞬间内容一定在草稿里 */}
      {detailSkill && (
        <SkillDetailPopup
          skill={detailSkill}
          terms={terms}
          formId={slotForm?.formId ?? null}
          onBeforeNavigate={() => {
            if (isNew || !team || !teamId) return;
            saveTeamEditDraft({ teamId, team, isSharedMode, savedAt: Date.now() });
          }}
          onClose={() => setDetailSkill(null)}
        />
      )}

      {/* 技能选择浮层（点击空技能槽打开；关闭联动清除详情，对齐 Flutter _closeSkillPanel。
          血脉技能全属性展示且选时自动切血脉，对齐 Flutter 2026-07-29 修订） */}
      {skillPanelOpen && slot?.pet && (
        <SkillPoolSheet
          pool={slotSkillPool}
          bloodlineType={slot.pet.bloodline?.startsWith('type:') ? slot.pet.bloodline.slice(5) : null}
          showAllBloodlineSkills
          selectedIds={slot.pet.skills}
          onToggle={(skill) => toggleSkill(skill.id)}
          onClose={() => {
            setSkillPanelOpen(false);
            setDetailSkill(null);
          }}
        />
      )}

      {/* 定位规则底部面板（点击定位标签弹出，对齐 Flutter showPositionRuleSheet） */}
      {ruleSheet && <PositionRuleSheet info={ruleSheet} onClose={() => setRuleSheet(null)} />}

      {/* 阵容码导入：粘贴输入框（主路径，零剪贴板权限）+ 读取剪贴板（快捷路径，2026-09-24 用户拍板） */}
      <Modal open={importDialogOpen} onClose={() => setImportDialogOpen(false)} title={t('team_edit_import_paste_title')} maxWidth={440}>
        <div data-testid="import_paste_desc" style={{ fontSize: 14, color: colors.text, marginBottom: spacing.sm }}>
          {t('team_edit_import_paste_desc')}
        </div>
        <textarea
          data-testid="import_paste_input"
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
          placeholder={t('team_edit_import_paste_placeholder')}
          style={{ width: '100%', height: 96, padding: spacing.sm, borderRadius: borderRadius.ctrl, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.text, fontSize: 13, resize: 'none', boxSizing: 'border-box', fontFamily: 'inherit', marginBottom: spacing.sm }}
        />
        <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.md }}>
          {t('team_edit_import_paste_hint')}
        </div>
        <button
          data-testid="import_read_clipboard_btn"
          onClick={fillFromClipboard}
          style={{ width: '100%', padding: '10px 0', borderRadius: borderRadius.pill, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: 'pointer', marginBottom: spacing.sm }}
        >
          {t('team_edit_import_read_clipboard')}
        </button>
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <button
            onClick={() => setImportDialogOpen(false)}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.pill, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('cancel')}
          </button>
          <button
            data-testid="import_parse_btn"
            onClick={parseImportText}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.pill, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('team_edit_import_parse')}
          </button>
        </div>
      </Modal>

      {/* A9 阵容码导入预览确认（对齐 Flutter _showImportConfirmDialog） */}
      <Modal open={!!importPreview} onClose={() => setImportPreview(null)} title={t('team_edit_import_preview_title')} maxWidth={440}>
        {importPreview && (
          <>
            <div data-testid="import_preview_body" style={{ fontSize: 14, color: colors.text, marginBottom: spacing.sm }}>
              {t('team_edit_import_preview_body')}
            </div>
            <div style={{ fontSize: 13, color: colors.textSecondary, lineHeight: 1.8 }}>
              <div data-testid="import_preview_pets">{t('team_edit_import_pet_count', { count: importPreview.pets.length })}</div>
              <div data-testid="import_preview_randoms">{t('team_edit_import_random_count', { count: importPreview.randomSlots.length })}</div>
              <div data-testid="import_preview_magic">{t('team_edit_import_magic', { name: importMagicName(importPreview) })}</div>
            </div>
            <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: spacing.sm, marginBottom: spacing.md }}>
              {t('team_edit_import_hint')}
            </div>
            <div style={{ display: 'flex', gap: spacing.sm }}>
              <button
                onClick={() => setImportPreview(null)}
                style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
              >
                {t('cancel')}
              </button>
              <button
                data-testid="import_confirm_btn"
                onClick={() => applyImportPreview(importPreview)}
                style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
              >
                {t('team_edit_import_confirm')}
              </button>
            </div>
          </>
        )}
      </Modal>

      {/* 导入警告逐条列表弹窗（对齐 Flutter _showImportWarnings AlertDialog：警告图标 + 逐条文本 + 知道了；
          ADR-057：缺失项升级为可操作行——手动补选正确目标，保存队伍时自动上报映射更正） */}
      <Modal open={!!importWarnings} onClose={() => setImportWarnings(null)} title={t('team_edit_import_warnings_title')} maxWidth={440}>
        {importWarnings && (
          <>
            {scanSourceImage && (
              // 扫码原图对照（2026-10-27）：图片导入比粘贴多出的能力——缺失位可与原图逐条核对。
              // 缩略图点击放大；无图（粘贴/旧交接/缩略失败）不占位。
              <div data-testid="import_source_image" style={{ marginBottom: spacing.md }}>
                <img
                  src={scanSourceImage}
                  alt={t('team_scan_source_image_hint')}
                  onClick={() => setImportImageOpen(true)}
                  style={{
                    display: 'block',
                    width: '100%',
                    maxHeight: 180,
                    objectFit: 'contain',
                    borderRadius: borderRadius.md,
                    border: `1px solid ${colors.border}`,
                    background: colors.surface,
                    cursor: 'zoom-in',
                  }}
                />
                <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 4 }}>
                  {t('team_scan_source_image_hint')}
                </div>
              </div>
            )}
            <div data-testid="import_warnings_list" style={{ maxHeight: 320, overflowY: 'auto', marginBottom: spacing.md }}>
              {importWarnings.map((w, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, marginBottom: 4 }}>
                  <span style={{ color: colors.warning, fontSize: 14, lineHeight: 1.5, flexShrink: 0 }}>⚠️</span>
                  <span style={{ fontSize: 13, color: colors.text, lineHeight: 1.6, wordBreak: 'break-word' }}>{w}</span>
                </div>
              ))}
            </div>
            {importAsks && importAsks.length > 0 && (
              <div
                data-testid="import_asks_list"
                style={{ padding: spacing.sm, borderRadius: borderRadius.lg, background: tint(colors.warning, 0.08), marginBottom: spacing.md }}
              >
                <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: 4 }}>
                  {t('lineup_code_ask_title')}
                </div>
                <div style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.6, marginBottom: spacing.sm }}>
                  {t('lineup_code_ask_hint')}
                </div>
                {importAsks.map((ask) => (
                  <div
                    key={`${ask.correctionType}_${ask.gameId}_${ask.slotIndex ?? 'pet'}`}
                    data-testid="import_ask_row"
                    style={{ padding: '6px 0', borderTop: `1px solid ${tint(colors.warning, 0.25)}` }}
                  >
                    <div style={{ fontSize: 13, color: colors.text, marginBottom: 4, wordBreak: 'break-word' }}>
                      {ask.kind === 'conflict'
                        ? t('lineup_code_ask_conflict', {
                            name: ask.petName ?? '',
                            remark: ask.remarkName ?? '-',
                            mine: ask.mineName ?? '-',
                            effective: ask.effectiveName ?? '-',
                          })
                        : t('lineup_code_ask_mismatch', {
                            name: ask.petName ?? '',
                            remark: ask.remarkName ?? '-',
                            effective: ask.effectiveName ?? '-',
                          })}
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        data-testid="import_ask_keep"
                        onClick={() => handleAskKeep(ask)}
                        disabled={!ask.effectiveUid}
                        style={{ padding: '4px 12px', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 12, fontWeight: 600, cursor: ask.effectiveUid ? 'pointer' : 'not-allowed', opacity: ask.effectiveUid ? 1 : 0.5 }}
                      >
                        {t('lineup_code_ask_keep')}
                      </button>
                      <button
                        type="button"
                        data-testid="import_ask_use_remark"
                        onClick={() => handleAskUseRemark(ask)}
                        disabled={!ask.remarkName}
                        style={{ padding: '4px 12px', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 12, fontWeight: 600, cursor: ask.remarkName ? 'pointer' : 'not-allowed', opacity: ask.remarkName ? 1 : 0.5 }}
                      >
                        {t('lineup_code_ask_use_remark')}
                      </button>
                      <button
                        type="button"
                        data-testid="import_ask_manual"
                        onClick={() => handleAskManual(ask)}
                        style={{ padding: '4px 12px', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                      >
                        {ask.correctionType === 'pet'
                          ? t('lineup_code_missing_pick_pet')
                          : t('lineup_code_missing_pick_skill')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {autoVoteKeys.length > 0 && (
              <button
                type="button"
                data-testid="import_autovote_revoke"
                onClick={() => void handleRevokeAutoVotes()}
                style={{ width: '100%', padding: '8px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: 'transparent', color: colors.textSecondary, fontSize: 12, cursor: 'pointer', marginBottom: spacing.sm }}
              >
                {t('lineup_code_autovote_revoke', { count: autoVoteKeys.length })}
              </button>
            )}
            {importMissing && (importMissing.pets.length > 0 || importMissing.skills.length > 0) && (
              <div
                data-testid="import_missing_list"
                style={{ padding: spacing.sm, borderRadius: borderRadius.lg, background: tint(colors.warning, 0.08), marginBottom: spacing.md }}
              >
                <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: 4 }}>
                  {t('lineup_code_missing_manual_title')}
                </div>
                {/* 汇总（2026-09-28 用户口径）：「共有 x 个精灵、x 个技能未匹配到」，按精灵/技能有无组合文案 */}
                <div data-testid="import_missing_summary" style={{ fontSize: 13, fontWeight: 600, color: colors.warning, marginBottom: 4 }}>
                  {importMissing.pets.length > 0 && importMissing.skills.length > 0
                    ? t('lineup_code_missing_summary_both', { pets: importMissing.pets.length, skills: importMissing.skills.length })
                    : importMissing.pets.length > 0
                      ? t('lineup_code_missing_summary_pets', { pets: importMissing.pets.length })
                      : t('lineup_code_missing_summary_skills', { skills: importMissing.skills.length })}
                </div>
                <div style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.6, marginBottom: spacing.sm }}>
                  {t('lineup_code_missing_manual_hint')}
                </div>
                {/* 6 槽头像队列（解码顺序，2026-09-28）：未识别精灵「?」虚线占位——玩家按位置对号，
                    替代旧「只给游戏 ID」的裸文案（正常玩家不知道游戏内部 id）；
                    向导当前条对应槽位主色描边（多精灵/多技能缺失时指示正在处理哪一位） */}
                <div
                  data-testid="import_missing_slot_strip"
                  style={{ display: 'flex', gap: 6, justifyContent: 'center', marginBottom: spacing.sm }}
                >
                  {importMissing.slotViews.map((view, i) => {
                    const isActive = !missingDone && missingCurrent?.petIndex === i;
                    return (
                      <div
                        key={`strip_${i}`}
                        title={
                          view.name ??
                          (view.kind === 'random'
                            ? t('team_edit_random_pet')
                            : view.kind === 'missing_pet'
                              ? t('lineup_code_missing_unknown_slot')
                              : '')
                        }
                        style={{
                          width: 40,
                          height: 40,
                          borderRadius: '50%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 16,
                          fontWeight: 600,
                          overflow: 'hidden',
                          flexShrink: 0,
                          border: isActive
                            ? `2px solid ${colors.primary}`
                            : view.kind === 'missing_pet'
                              ? `2px dashed ${colors.warning}`
                              : `1px solid ${colors.border}`,
                          background: view.kind === 'missing_pet' ? tint(colors.warning, 0.12) : colors.surface,
                          color: view.kind === 'missing_pet' ? colors.warning : colors.textTertiary,
                          boxShadow: isActive ? `0 0 0 2px ${tint(colors.primary, 0.25)}` : 'none',
                        }}
                      >
                        {view.iconUrl ? (
                          <img src={view.iconUrl} alt={view.name ?? ''} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        ) : view.kind === 'random' ? (
                          <span style={{ fontSize: 12 }}>{t('team_edit_random_pet').slice(0, 1)}</span>
                        ) : (
                          '?'
                        )}
                      </div>
                    );
                  })}
                </div>
                {missingDone ? (
                  <div data-testid="import_missing_done" style={{ fontSize: 13, color: colors.textSecondary, textAlign: 'center', padding: `${spacing.xs}px 0` }}>
                    {t('lineup_code_missing_all_done')}
                  </div>
                ) : missingCurrent && (
                  <>
                    {/* 进度行：一次只呈现一条，修正/跳过后自动进入下一条（2026-09-28 用户口径） */}
                    <div data-testid="import_missing_progress" style={{ fontSize: 12, color: colors.textTertiary, textAlign: 'center', marginBottom: 4 }}>
                      {t('lineup_code_missing_progress', { current: Math.min(missingCursor + 1, missingTotal), total: missingTotal })}
                    </div>
                    <div
                      data-testid="import_missing_current"
                      style={{ padding: spacing.sm, borderRadius: borderRadius.lg, background: colors.surface, border: `1px solid ${colors.border}`, marginBottom: spacing.sm }}
                    >
                      {missingCurrent.type === 'pet' ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ flex: 1, fontSize: 13, color: colors.text }}>
                            {t('lineup_code_missing_pet_item', { position: missingCurrent.petIndex + 1, id: missingCurrent.gameId })}
                          </span>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          {importMissing.slotViews[missingCurrent.petIndex]?.iconUrl && (
                            <img
                              src={importMissing.slotViews[missingCurrent.petIndex].iconUrl!}
                              alt={missingCurrent.petName ?? importMissing.slotViews[missingCurrent.petIndex]?.name ?? ''}
                              style={{ width: 28, height: 28, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
                            />
                          )}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 13, color: colors.text }}>
                              {t('lineup_code_missing_skill_item', {
                                name: missingCurrent.petName ?? importMissing.slotViews[missingCurrent.petIndex]?.name ?? '',
                                position: missingCurrent.slotIndex + 1,
                                id: missingCurrent.gameId,
                              })}
                            </div>
                            {/* 4 技能槽顺序 chips（未识别槽「?」橙色高亮）：凭「位置 + 前后技能」判断未知 id */}
                            <div data-testid="import_missing_skill_slots" style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 2 }}>
                              {(importMissing.slotViews[missingCurrent.petIndex]?.skills.length
                                ? importMissing.slotViews[missingCurrent.petIndex].skills
                                : [null]
                              ).map((sName, si) => (
                                <span
                                  key={si}
                                  style={{
                                    fontSize: 11,
                                    lineHeight: 1.5,
                                    padding: '1px 6px',
                                    borderRadius: borderRadius.chip,
                                    border: si === missingCurrent.slotIndex ? `1px solid ${colors.warning}` : `1px solid ${colors.border}`,
                                    background: si === missingCurrent.slotIndex ? tint(colors.warning, 0.15) : colors.surface,
                                    color: sName == null ? colors.warning : colors.textSecondary,
                                    fontWeight: si === missingCurrent.slotIndex ? 600 : 400,
                                  }}
                                >
                                  {sName == null ? '?' : sName === '' ? '—' : sName}
                                </span>
                              ))}
                            </div>
                          </div>
                        </div>
                      )}
                      {/* 操作区：主行动（选择精灵/技能）+ 跳过此条（快速修正可整体「我知道了」跳过） */}
                      <div style={{ display: 'flex', gap: 6, marginTop: spacing.sm }}>
                        <button
                          data-testid={missingCurrent.type === 'pet' ? 'import_missing_pick_pet' : 'import_missing_pick_skill'}
                          onClick={() => {
                            if (missingCurrent.type === 'pet') {
                              setCorrectionPetTarget({ petIndex: missingCurrent.petIndex, gameId: missingCurrent.gameId });
                              setPickingCorrectionPet(true);
                            } else {
                              setCorrectionSkillTarget({
                                petIndex: missingCurrent.petIndex,
                                slotIndex: missingCurrent.slotIndex,
                                gameId: missingCurrent.gameId,
                                petName: missingCurrent.petName,
                              });
                            }
                          }}
                          style={{ flex: 1, padding: '8px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                        >
                          {missingCurrent.type === 'pet' ? t('lineup_code_missing_pick_pet') : t('lineup_code_missing_pick_skill')}
                        </button>
                        <button
                          type="button"
                          data-testid="import_missing_skip"
                          onClick={() => setMissingCursor((c) => Math.min(c + 1, missingQueue.length))}
                          style={{ flex: 1, padding: '8px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                        >
                          {t('lineup_code_missing_skip')}
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
            <button
              data-testid="import_warnings_ok"
              onClick={() => setImportWarnings(null)}
              style={{ width: '100%', padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
            >
              {t('team_edit_import_warnings_ok')}
            </button>
          </>
        )}
      </Modal>

      {/* 扫码原图放大（2026-10-27）：修正向导内缩略图点击展开，点任意处关闭 */}
      {importImageOpen && scanSourceImage && (
        <div
          data-testid="import_source_image_zoom"
          onClick={() => setImportImageOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 3000,
            background: 'rgba(0,0,0,0.78)', // @theme-fixed: 全屏遮罩（固定不透明度，不随主题）
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: spacing.lg,
            cursor: 'zoom-out',
          }}
        >
          <img
            src={scanSourceImage}
            alt={t('team_scan_source_image_hint')}
            style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: borderRadius.md }}
          />
        </div>
      )}

      {/* ADR-057 缺失精灵补选（复用共享全图鉴弹层；不带随机/已有配置入口） */}
      <PetSelectionDialog
        open={pickingCorrectionPet}
        families={families}
        onPick={handleCorrectionPickPet}
        onClose={() => setPickingCorrectionPet(false)}
        titleKey="lineup_code_missing_pick_pet"
        searchPlaceholderKey="pet_picker_search_placeholder"
        emptyKey="pet_build_edit_picker_empty"
        countKey="pet_build_edit_picker_count"
        clearTypesKey="pet_build_edit_picker_clear_types"
        testId="correction_pet_picker"
      />

      {/* ADR-057 缺失技能补选（全局技能目录搜索） */}
      <SkillSearchDialog
        open={correctionSkillTarget != null}
        skills={skills}
        selectedIds={correctionSkillTarget ? (team.slots[correctionSkillTarget.petIndex]?.pet?.skills ?? []) : []}
        onPick={handleCorrectionPickSkill}
        onClose={() => setCorrectionSkillTarget(null)}
      />

      {/* #38 保存前校验确认（对齐 Flutter _showValidationConfirmDialog：无标题，「否」高亮在左引导返回修正，「是，保存」次要） */}
      <Modal open={!!validationConfirm} onClose={() => setValidationConfirm(null)} maxWidth={420}>
        {validationConfirm && (
          <>
            <div data-testid="validation_confirm_body" style={{ display: 'flex', alignItems: 'flex-start', gap: 10, fontSize: 14, color: colors.text, marginBottom: spacing.md }}>
              <span style={{ color: colors.warning, fontSize: 20, lineHeight: 1.2 }}>⚠️</span>
              <span style={{ lineHeight: 1.6 }}>{validationConfirm}</span>
            </div>
            <div style={{ display: 'flex', gap: spacing.sm }}>
              {/* 否：高亮（主按钮）在左，作为推荐选项引导用户返回修正配置 */}
              <button
                data-testid="validation_no_btn"
                onClick={() => setValidationConfirm(null)}
                style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
              >
                {t('team_edit_validation_no')}
              </button>
              {/* 是，保存：次要操作（无底色文字按钮）在右 */}
              <button
                data-testid="validation_yes_btn"
                onClick={() => {
                  setValidationConfirm(null);
                  proceedSave();
                }}
                style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: 'none', color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
              >
                {t('team_edit_validation_yes_save')}
              </button>
            </div>
          </>
        )}
      </Modal>

      {/* #30 描述全屏编辑器（对齐 Flutter _FullScreenDescriptionEditor：大编辑区 + 「完成」关闭） */}
      <Modal open={descFullOpen} onClose={() => setDescFullOpen(false)} title={t('team_edit_desc_editor_title')} maxWidth={860}>
        <MarkdownEditor
          value={team.description}
          onChange={(v) => patchTeam({ description: v })}
          placeholder={t('team_edit_desc_placeholder')}
          minHeight={420}
          labels={{ edit: t('team_edit_desc_edit'), preview: t('team_edit_desc_preview') }}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: spacing.md }}>
          <button
            data-testid="desc_fullscreen_done"
            onClick={() => setDescFullOpen(false)}
            style={{ padding: '10px 32px', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('team_edit_done')}
          </button>
        </div>
      </Modal>

      {/* A14 发布确认对话框（对齐 Flutter _showPublishConfirmDialog） */}
      <Modal open={publishConfirmOpen} onClose={() => setPublishConfirmOpen(false)} title={t('team_edit_publish_confirm_title')} maxWidth={440}>
        <div data-testid="publish_confirm_body" style={{ fontSize: 14, color: colors.textSecondary, marginBottom: spacing.md }}>
          {t('team_edit_publish_confirm_body')}
        </div>
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <button
            onClick={() => setPublishConfirmOpen(false)}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('cancel')}
          </button>
          <button
            data-testid="publish_confirm_btn"
            onClick={() => void doSaveAndPublish()}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('team_edit_publish_confirm_ok')}
          </button>
        </div>
      </Modal>

      {/* 个体值加点说明（2026-11-21 改版）：勾选框默认不勾，勾选 +「我知道了」才永久关闭
          （账号级，换设备/重装不回来）；未勾选确认只在本会话内不再弹（不落任何标记）。
          用户 2026-09-21 拍板：该说明原为 IvEditor 常驻提示行（阵容编辑 / 伤害计算器 / 速度线 /
          队友推荐卡四处皆显示），现改为阵容编辑弹窗，其余页面不再出现提示文字 */}
      <Modal open={ivTipOpen} onClose={dismissIvTip} title={t('iv_warning_title')} maxWidth={440}>
        <div data-testid="iv_tip_body" style={{ fontSize: 14, color: colors.textSecondary, marginBottom: spacing.md }}>
          {t('iv_warning')}
        </div>
        <label
          style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, fontSize: 13, color: colors.textTertiary, cursor: 'pointer', marginBottom: spacing.md }}
        >
          <input
            type="checkbox"
            checked={ivTipDontShow}
            onChange={(e) => setIvTipDontShow(e.target.checked)}
            style={{ accentColor: colors.primary }}
            data-testid="iv_tip_dont_show"
          />
          {t('iv_warning_dont_show')}
        </label>
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <button
            data-testid="iv_tip_ok_btn"
            onClick={dismissIvTip}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('iv_warning_ok')}
          </button>
        </div>
      </Modal>

      {/* 公开/私有切换引导（2026-11-20 / 2026-11-21 改版）：未落「不再提示」标记的用户点击模式横幅时弹出，
          讲清两种模式语义（公开=发布到广场所有人可见 / 私有=本地和云端仅自己可见）；
          勾选「不再提示」后确认切换 → 落账号级标记，此后点击横幅直接切换；
          未勾选确认 → 仅本会话不再弹；取消/遮罩关闭 = 不切换也不抑制（下次点击仍弹）。 */}
      <Modal
        open={modeGuideOpen}
        onClose={() => {
          setModeGuideDontShow(false);
          setModeGuideOpen(false);
        }}
        title={t('team_edit_mode_guide_title')}
        maxWidth={440}
      >
        <div data-testid="mode_guide_body" style={{ fontSize: 14, color: colors.textSecondary, marginBottom: spacing.md, lineHeight: 1.7 }}>
          {t('team_edit_mode_guide_body')}
        </div>
        <label
          style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, fontSize: 13, color: colors.textTertiary, cursor: 'pointer', marginBottom: spacing.md }}
        >
          <input
            type="checkbox"
            checked={modeGuideDontShow}
            onChange={(e) => setModeGuideDontShow(e.target.checked)}
            style={{ accentColor: colors.primary }}
            data-testid="mode_guide_dont_show"
          />
          {t('team_edit_mode_guide_dont_show')}
        </label>
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <button
            onClick={() => {
              setModeGuideDontShow(false);
              setModeGuideOpen(false);
            }}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('cancel')}
          </button>
          <button
            data-testid="mode_guide_confirm_btn"
            onClick={() => confirmModeToggle(modeGuideDontShow)}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('team_edit_mode_guide_ok')}
          </button>
        </div>
      </Modal>

      {/* A14 未登录引导对话框（对齐 Flutter _showLoginGuideDialog） */}
      <Modal open={loginGuideOpen} onClose={() => setLoginGuideOpen(false)} title={t('team_edit_login_guide_title')} maxWidth={400}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md, textAlign: 'center' }}>
          <Lock size={32} style={{ color: colors.textTertiary }} />
          <div data-testid="login_guide_body" style={{ fontSize: 14, color: colors.textSecondary }}>
            {t('team_edit_login_guide_body')}
          </div>
        </div>
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <button
            onClick={() => setLoginGuideOpen(false)}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('cancel')}
          </button>
          <button
            data-testid="login_guide_go_btn"
            onClick={() => {
              setLoginGuideOpen(false);
              navigate('/login');
            }}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('team_edit_go_login')}
          </button>
        </div>
      </Modal>

      {/* 使用已有配置（独立配置列表，支持搜索 + 属性筛选；由选精灵弹层工具行打开，列表点选后复制进当前槽位） */}
      <BuildSelectionDialog
        open={buildPickerOpen}
        builds={storedBuilds}
        onSelect={applyStoredBuild}
        onClose={() => setBuildPickerOpen(false)}
        titleKey="team_edit_select_build"
        emptyKey="calculator_build_empty"
        searchPlaceholderKey="pet_picker_search_placeholder"
        clearTypesKey="pet_build_edit_picker_clear_types"
      />

      {/* 分享预览弹层（T8：Canvas 分享图 + 二维码，对齐 Flutter LineupSharePage；S17 广场详情后续复用） */}
      <LineupShareModal
        open={shareModalOpen}
        team={team}
        families={families}
        skills={skills}
        magicName={team.magicId != null ? magics.find((m) => m.item_id === team.magicId)?.name ?? null : null}
        expanded={shareExpanded}
        infoCard={shareInfoCard}
        onClose={() => setShareModalOpen(false)}
      />

      {/* 配队分析报告（ADR-368：整队打法 + 字段级建议；本地 WASM，离线零计费） */}
      <LineupAnalysisModal
        open={lineupAnalysisOpen}
        team={team}
        opponentTeams={teams.filter((t) => t.id !== team.id)}
        opponentTeamId={lineupOpponentId}
        onOpponentTeamChange={setLineupOpponentId}
        families={families}
        skills={skills}
        trainingRef={trainingRef === 'loading' ? null : trainingRef}
        threats={v2Threats}
        candidates={v2Candidates}
        onClose={() => setLineupAnalysisOpen(false)}
        onApplyTeam={(next) => setTeam(next)}
      />

      {/* AI 军师悬浮球（ADR-060 M4 · AD-7：漫画气泡拟人化 + 输入框回车发送；赛前域） */}
      {chart && (
        <AdvisorFloatBall
          chart={chart}
          members={analysisMembers}
          teamContext={advisorTeamContext}
          onAdoptProposal={adoptProposal}
        />
      )}
    </div>
  );
}

/** 顶栏按钮样式 */
function topBtn(): React.CSSProperties {
  return {
    padding: '6px 12px',
    borderRadius: borderRadius.md,
    border: `1px solid ${colors.borderStrong}`,
    background: colors.surface,
    color: colors.textSecondary,
    cursor: 'pointer',
    fontSize: 12,
  };
}

/** 血脉选择选项（18 属性系别血脉（含普通）+ 首领血脉（仅首领形态家族）；
 *  游戏不存在「无血脉」：未设置时按形态首个系别兜底（2026-11-20 用户口径），故不提供空选项；
 *  icon：null=首领 / 字符串=属性名，供 BloodlineSelect 渲染 BloodlineIcon） */
function bloodlineOptions(family: PetFamily | null, t: (key: string) => string): Array<{ value: string; label: string; icon?: string | null }> {
  const options: Array<{ value: string; label: string; icon?: string | null }> = [];
  for (const type of allElementTypes) {
    // 血脉名 = 属性中文名 + 「系血脉」（血脉由属性衍生，与属性名同口径；经 getTypeName 单一真相源取词，
    // 禁止自建属性文案表：未登记属性会回退英文枚举名 → 中英混合）
    options.push({ value: `type:${type}`, label: `${getTypeName(t, type)}${t('team_edit_bloodline_suffix')}`, icon: type });
  }
  // 首领血脉：仅家族存在首领形态时可选（对齐 Flutter pet.hasLeaderFormData）
  if (family && family.forms.some((f) => f.formType === 'leader')) {
    options.push({ value: 'leader', label: t('team_edit_bloodline_leader'), icon: null });
  }
  return options;
}

/**
 * 盒子血脉名 → 槽位血脉值（ADR-301，2026-11-07）。
 *
 * 反向解析按 CORR-LINEUP-001：中文关键字 contains 反查（经 getTypeName 单一真相源取词）；
 * ground 兼容旧写法「石」（地/石混写的旧存档阵容码往返口径）；首领血脉独立判。
 * 无法解析返回 null（不预填，L1-019——禁止按名模糊猜测落错血脉）。
 */
function boxPetBloodlineOf(bloodName: string | null, t: (key: string) => string): string | null {
  if (!bloodName) return null;
  if (bloodName.includes('首领血脉')) return 'leader';
  for (const type of allElementTypes) {
    if (bloodName.includes(getTypeName(t, type)) || (type === 'ground' && bloodName.includes('石'))) {
      return `type:${type}`;
    }
  }
  return null;
}

/** 咕噜球选择/特性判定已抽共享组件（components/editor/BallTypeSelect.tsx，2026-10-15）。 */

/** 技能是否为血脉技能（learn_method === 'bloodline'，对齐 Flutter SkillPool.bloodlineTypeOf） */
function isBloodlineSkill(form: PetFormEntry, skillId: number): boolean {
  return form.skills.some((l) => l.skillId === skillId && l.learnMethod === 'bloodline');
}

/**
 * 允许重复携带技能的家族（牵线木偶/帅帅魔偶）。
 * 双套判断对齐 Flutter pet_provider：pokedexNo 主判（373/374，旧数据缺失兜底 family.id）+
 * 名字兜底（「牵线木偶」「帅帅魔偶」）。配合的技能白名单语义见 Flutter isDuplicateAllowed。
 */
function canDuplicateSkillsOf(family: PetFamily | null | undefined): boolean {
  if (!family) return false;
  const pokedexNos = new Set([373, 374]);
  const names = new Set(['牵线木偶', '帅帅魔偶']);
  return (
    pokedexNos.has(family.mainForm.pokedexNo) ||
    pokedexNos.has(family.id) ||
    names.has(family.name) ||
    names.has(family.mainForm.petName)
  );
}

/** 定位标签样式（品牌色/成功警示色低饱和底，对齐 3 色约束） */
function posTagStyle(color: string): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '3px 8px',
    borderRadius: borderRadius.round,
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    background: tint(color, 10),
    color,
  };
}

/**
 * 配置卡右上动作按钮（纯文本，不带底色；2026-11-02 槽位交互收敛）：
 * 更换精灵 = 主色，移除精灵 = 危险色。尺寸与「配置 XXX」标题同排，移动端窄屏由头部 flexWrap 换行。
 */
function slotActionBtnStyle(color: string): React.CSSProperties {
  return {
    border: 'none',
    background: 'transparent',
    color,
    fontSize: 13,
    fontWeight: 600,
    padding: '2px 6px',
    borderRadius: borderRadius.r6,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

/**
 * 按候选家族生成推荐配置（Web 无常见配置数据源，按攻向生成默认养成配置；对齐 Flutter commonBuild 的展示结构，加入阵容时直接写入槽位。TODO-API：用户分享/实战抽取数据源接入中）
 *
 * 消费边界（CORR-LINEUP-003 / ADR-063 D8 注释纠偏）：本函数**只允许**在显式推荐
 * 链路调用（队友推荐 `addRecommended` / AI 提案采纳 `adoptAiProposal`）。
 * 图鉴直填（`handlePickPet`）与临时阵容「去编辑」交接**不经过本函数**——两者只落
 * 形态、性格/个体值/血脉/技能四项全空（2026-09-24 已纠正，原 5B-1 注释称
 * 「图鉴直填/临时阵容交接共用本链路预填」系误对齐遗留表述，勿按旧注释恢复预填）。
 * `form` 缺省主形态；临时阵容场景传当前查看形态（variant 形态技能池可能不同）。
 */
export function buildRecommendedConfig(
  family: PetFamily,
  skillMap: Map<number, SkillEntry>,
  form: PetFormEntry = family.mainForm,
  priors?: RecommendationPriors | null,
): { recommendedBuild: RecommendedBuild; effectiveStats: number; skills: number[] } {
  // 攻向：从形态技能池统计物攻/魔攻技能数
  let phys = 0;
  let mag = 0;
  const pool: SkillEntry[] = [];
  for (const link of form.skills) {
    const s = skillMap.get(link.skillId);
    if (!s) continue;
    pool.push(s);
    if (s.category === 'physical') phys++;
    else if (s.category === 'magical') mag++;
  }
  const dir: 'physical' | 'magical' | 'mixed' | 'none' =
    phys > 0 && mag > 0 ? 'mixed' : phys > 0 ? 'physical' : mag > 0 ? 'magical' : 'none';

  // 推荐性格（ADR-093 三批）：wiki PVP 众数性格优先（培养参考 = 玩家实际选择），
  // 缺省/与攻向冲突（升维不是本方向攻击维）回退攻向默认。性格名前缀为功能性存储
  // 格式须保持中文（「名称 升+ 降-」）；i18n 单例取词：本函数为模块级导出、外部页共用，
  // 不能挂 useTranslation。
  const guardUp = dir === 'physical' ? ['attack']
    : dir === 'magical' ? ['magic_attack']
    : dir === 'mixed' ? ['attack', 'magic_attack'] : [];
  const wikiNatureOk = Boolean(priors?.natureName)
    && (guardUp.length === 0 || guardUp.includes(priors!.natureUp));
  const nature = wikiNatureOk
    ? natureStorageString(priors!.natureName, priors!.natureUp, priors!.natureDown)
    : dir === 'physical' ? i18n.t('team_edit_rec_nature_physical')
    : dir === 'magical' ? i18n.t('team_edit_rec_nature_magical')
    : dir === 'mixed' ? i18n.t('team_edit_rec_nature_mixed')
    : i18n.t('team_edit_rec_nature_none');

  // 推荐个体值（3 项满点，内部 ×6）：ADR-093 三批 wiki 天分 top-3 优先，
  // 并保证含攻向攻击维（防「魔攻向不加魔攻个体」自相矛盾）；缺省回退攻向默认三件套
  const wikiIvs = (): SlotIvs | null => {
    if (!priors || priors.talentStats.length === 0) return null;
    const keyOf: Record<string, IvStat> = {
      hp: 'hp', attack: 'attack', magic_attack: 'magicAttack',
      defense: 'defense', magic_defense: 'magicDefense', speed: 'speed',
    };
    const trio: IvStat[] = priors.talentStats.map((k) => keyOf[k]).filter((x): x is IvStat => Boolean(x));
    const required: IvStat[] = dir === 'physical' ? ['attack']
      : dir === 'magical' ? ['magicAttack']
      : dir === 'mixed' ? ['attack', 'magicAttack'] : [];
    for (const r of required) {
      if (trio.includes(r)) continue;
      if (trio.length < 3) trio.push(r);
      else trio[trio.length - 1] = r;
    }
    const out: SlotIvs = {};
    for (const k of trio.slice(0, 3)) out[k] = 60;
    return Object.keys(out).length > 0 ? out : null;
  };
  const ivs: SlotIvs = wikiIvs() ?? (
    dir === 'physical' ? { hp: 60, attack: 60, speed: 60 }
    : dir === 'magical' ? { hp: 60, magicAttack: 60, speed: 60 }
    : dir === 'mixed' ? { attack: 60, magicAttack: 60, speed: 60 }
    : { hp: 60, defense: 60, magicDefense: 60 }
  );
  // 推荐血脉：主属性系别血
  const bloodline = `type:${form.primaryType}`;
  // 推荐技能（ADR-093 三批）：攻击类按 PVP 携带率降序（同分威力降序→名称升序）取 4，
  // 无参考数据回退威力降序；无攻击技能则取技能池前 4
  const atk = pool.filter((s) => s.category === 'physical' || s.category === 'magical');
  const usage = priors?.skillCountById;
  const usageHits = atk.reduce((n, s) => n + ((usage?.get(s.id) ?? 0) > 0 ? 1 : 0), 0);
  const sorted = usage && usageHits > 0
    ? [...atk].sort((a, b) => (usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0)
        || (b.power ?? 0) - (a.power ?? 0) || a.name.localeCompare(b.name))
    : [...atk].sort((a, b) => (b.power ?? 0) - (a.power ?? 0));
  const picked = (atk.length > 0 ? sorted : pool).slice(0, 4);
  return {
    recommendedBuild: { nature, ivs, bloodline, skillNames: picked.map((s) => s.name) },
    effectiveStats: effectiveStatsOf(form.baseStats, dir),
    skills: picked.map((s) => s.id),
  };
}

/**
 * 阵容编辑路由页（**加载器**）：只做数据加载 + 空态，取到队伍后才挂载 `TeamEditView`。
 *
 * ⚠️ 结构性约束（React #310 防线，改本组件前必读）：
 * 1. 本组件所有 hook 必须在下方 `if (!team)` 早退**之前**声明；
 * 2. 早退之后只允许 `return <TeamEditView ... />`，**不得再声明任何 hook**；
 * 3. 编辑态（选中槽位 / 各种弹层 / 草稿 UI 状态）一律下沉 `TeamEditView`，不要上移到这里。
 * 违反任一条即重现「首帧 team=null 走早退（N 个 hook）→ effect 异步取到队伍后第二帧（N+16 个
 * hook）→ React #310 白屏」的历史事故（详见视图组件头注释与 docs 纠偏记录）。
 */
export default function TeamEditPage() {
  const { t } = useTranslation();
  const { teamId: teamIdParam } = useParams<{ teamId: string }>();
  const location = useLocation();
  // 静态路由 /teams/new（T6 扫码交接 + 新建入口）不携带 :teamId 参数，按路径兜底识别
  // （App.tsx 同时注册 /teams/new 与 /teams/:teamId 时静态段优先，useParams 为空）
  const teamId = teamIdParam ?? (location.pathname.endsWith('/teams/new') ? 'new' : undefined);
  /** 新建模式（/teams/new；草稿/扫描交接仅此模式消费） */
  const isNew = teamId === 'new';
  const [teams, setTeams] = useState<Team[]>([]);
  /** 新建模式首帧即持空白队伍（草稿/扫描交接由 effect 补灌；不入库直到保存） */
  const [team, setTeam] = useState<Team | null>(() => (isNew ? createTeam() : null));
  // 面包屑末级显示队伍名（随编辑实时更新）。
  useBreadcrumbTitle(team?.name);
  const [families, setFamilies] = useState<PetFamily[]>([]);
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  /** 术语表（技能描述里的 <desc_id> / <term_uid> 标记点击弹解释，含「传动」跳转按钮） */
  const [terms, setTerms] = useState<TermGlossaryEntry[]>([]);
  const [magics, setMagics] = useState<ResonanceMagicData[]>([]);
  /** 属性克制表（阵容分析用） */
  const [chart, setChart] = useState<TypeChart>({});
  /** 独立配置列表（petBuildStore） */
  const [storedBuilds, setStoredBuilds] = useState<StoredBuild[]>([]);
  /** 编辑模式：true = 公开阵容（发布到广场），false = 私有阵容 */
  const [isSharedMode, setIsSharedMode] = useState(false);
  /** 保存成功标记（视图「保存」写、下方草稿 effect 读，故由加载器持有并下发） */
  const savedRef: BooleanRef = useRef(false);
  /**
   * 扫码导入的完整解析结果（2026-10-27）：交接消费后下发视图，由 `applyImportPreview`
   * 按一次落槽 + 发布修正闭环（警告 / 缺失补选 / 错配询问 / 撤销自动票）。
   * 声明在 `if (!team)` 早退之前（React #310 防线，见组件头注释）。
   */
  const [scanImport, setScanImport] = useState<LineupImportResult | null>(null);
  /** 扫码原图缩略（2026-10-27，同上：声明在早退之前） */
  const [scanSourceImage, setScanSourceImage] = useState<string | null>(null);

  // 加载数据（队伍 + 图鉴 + 技能 + 共鸣魔法 + 克制关系 + 独立配置，请先在「精灵配置」页创建）
  useEffect(() => {
    Promise.all([loadPetCatalog(), loadSkillCatalog(), seedDataSource.loadResonanceMagics(), loadTypeChart()])
      .then(([c, s, m, ch]) => {
        setFamilies(c);
        setSkills(s);
        setMagics((m.resonance_magics ?? []) as ResonanceMagicData[]);
        setChart(ch);
      })
      .catch(() => {});
    setStoredBuilds(loadBuilds());
  }, []);

  // 换队伍清空悬浮球隔离消息（2026-10-06 审计 C-P2-5②）：防旧队伍的提案卡残留可被
  // 采纳进新队伍（隔离消息无服务端会话绑定，本地清理即彻底）
  useEffect(() => {
    useAiAssistantStore.getState().pruneIsolatedMessages();
  }, [teamId]);

  // 加载术语表（技能描述富文本点击弹解释；失败降级为空 = 标记按纯文本渲染，不阻断编辑）
  useEffect(() => {
    loadTermGlossaryEntries()
      .then(setTerms)
      .catch(() => setTerms([]));
  }, []);

  // 加载队伍（new 模式：空白队伍 + 草稿恢复（A7）/ 扫描交接静默预填（T6），不入库）
  // 守卫：同一 teamId 只初始化一次，防止 location.state 变化重置用户编辑中状态
  const initializedTeamIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (initializedTeamIdRef.current === teamId) return;
    initializedTeamIdRef.current = teamId ?? null;
    if (teamId === 'new') {
      setTeams(loadTeams());
      savedRef.current = false;
      const blank = createTeam();
      const handoff = consumeScanHandoff();
      const handedOffImport = handoff?.importResult ?? null;
      if (handoff) {
        // 扫描结果静默预填（对齐 Flutter initialScanResult：无交互直接填充）
        blank.name = handoff.name || blank.name;
        if (!handedOffImport) {
          // 旧交接（无解析结果）只能落槽兜底：临时阵容交接 / 桌面助手首发识别出口
          blank.slots = handoff.slots;
          blank.magicId = handoff.magicId;
        }
      } else if ((location.state as { restoreDraft?: boolean } | null)?.restoreDraft) {
        // 草稿恢复（列表页「继续上次的编辑」入口）
        const draft = loadTeamDraft();
        if (draft) {
          blank.name = draft.teamName || blank.name;
          blank.slots = draft.slots;
          blank.magicId = draft.magicId;
          blank.tags = draft.tags;
          blank.description = draft.description;
          setIsSharedMode(draft.isSharedMode);
        }
      }
      setTeam(blank);
      // 带解析结果的交接：槽位与共鸣魔法由视图的 applyImportPreview 统一落
      // （与粘贴导入同口径），修正闭环也随之发布
      if (handedOffImport) {
        setScanImport(handedOffImport);
        if (handoff?.sourceImage) setScanSourceImage(handoff.sourceImage);
      }
      return;
    }
    const all = loadTeams();
    setTeams(all);
    // 「返回」回跳（传动模拟页 FAB → navigate(from, { state: { restoreDraft: true } })）：
    // 编辑草稿归属队伍与本页编辑目标一致时优先还原未保存的编辑内容（第七轮拍板：不丢已编辑内容）；
    // 从阵容列表正常进入（无该标记）一律读已保存版本 —— 草稿是未保存中间态，不污染正常编辑流。
    const restoreDraft = Boolean((location.state as { restoreDraft?: boolean } | null)?.restoreDraft);
    const editDraft = restoreDraft ? loadTeamEditDraft() : null;
    if (editDraft && editDraft.teamId === teamId) {
      setTeam(JSON.parse(JSON.stringify(editDraft.team)) as Team); // 深拷贝避免改到草稿对象
      setIsSharedMode(editDraft.isSharedMode);
      return;
    }
    const found = all.find((t) => t.id === teamId);
    if (found) {
      setTeam(JSON.parse(JSON.stringify(found)) as Team); // 深拷贝避免直接改存储引用
      // 对齐 Flutter：编辑已公开队伍 默认公开模式
      setIsSharedMode(found.isShared ?? false);
    }
  }, [teamId, location.state]);

  /**
   * 编辑过程持续自动落盘（第七轮拍板，仅「编辑已有阵容」；新建由 teamDraft 独立承担）。
   * 编辑态全在视图 useState 内、页面卸载即丢，故每次改动都把当前整队快照写进编辑草稿，
   * 供从传动模拟页「返回{页面名}」回跳时还原（与跳转前一次性落盘互为兜底）。
   */
  useEffect(() => {
    if (isNew || !team || savedRef.current || !teamId) return;
    saveTeamEditDraft({ teamId, team, isSharedMode, savedAt: Date.now() });
  }, [isNew, team, isSharedMode, teamId]);

  if (!team) {
    return (
      <div style={{ padding: spacing.xl, color: colors.textSecondary }}>
        {t('team_edit_not_exist')}
        <div style={{ marginTop: spacing.md }}>
          <Link to="/party" style={{ color: colors.primary, textDecoration: 'none' }}>
            {t('team_edit_back_to_party')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <TeamEditView
      team={team}
      setTeam={setTeam}
      teams={teams}
      setTeams={setTeams}
      families={families}
      skills={skills}
      terms={terms}
      magics={magics}
      chart={chart}
      storedBuilds={storedBuilds}
      isSharedMode={isSharedMode}
      setIsSharedMode={setIsSharedMode}
      savedRef={savedRef}
      isNew={isNew}
      teamId={teamId}
      scanImport={scanImport}
      scanSourceImage={scanSourceImage}
    />
  );
}
