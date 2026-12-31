// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * 悬浮助手浮窗根组件（W7/E1，W32 扩展浮窗域骨架，W38/7A 五窗体系 + 结算视图）。
 *
 * 事件桥语义（通道映射表见 src-tauri/src/assistant_overlay.rs 模块注释）：
 * - 接收：battle-state（状态镜像 JSON）/ battle-hide / lineup-show（首发面板四态载荷）/
 *   lineup-hide / who-first-show（击杀预判）/ who-first-hide / brief-note（6s 自动消失）/
 *   assistant-foreground（W38 前台检测，切屏隐藏/恢复）
 * - 回传：lineup-confirm / lineup-cancel / lineup-analyze / who-first-selected /
 *   who-first-closed / ready（就绪，主窗重推最近状态）。
 *   注：7A-2 的 user-action 通道（{action:'fixHp'|...}）已随五窗纯展示化在本组件停用；
 *   主窗侧 assistantBattleMirror 仍保留分派器（fixHp 被 assistantAutoPoller 内部识别通道复用）。
 * - 窗口行为：任一面板可见且前台活跃 → overlay_show；全部隐藏或切屏 → overlay_hide
 *   （对齐 _maybeHideWindow + ADR-13 前台检测）；仅 brief-note（非交互）时点击穿透
 *   到底层游戏（对齐 uiMode=inactive），其余面板恢复交互。
 *
 * 三页 IA（**ADR-351 P1，2026-11-17 起 B 档（3page）= Windows 唯一档**）：推断 /
 * 速度线 / AI军师 三页 + 页头「诊断」（回合动态/血能场面修正入口）；观战/判定中 =
 * **纯文字头行「观战模式 · 不进行推算」+ 只渲染「回合动态」一段**（ADR-414 AD-3 二轮
 * 修订：血能与场面也砍、隐藏区不渲染也不留说明行、无任何角标/pill、无面板手动仲裁）。
 * unknown（判定落定前）只渲染模式无关的「回合动态」，不显示任何模式声明/「判定中」文案。
 * 旧五区 A 档（5page：我方技能/敌方技能·配置推断/
 * AI军师/回合动态/血能与场面 + 纵向全览）已整档下线删除；localStorage 旧键
 * `overlay.ia` 的存量 '5page' 值不再读取（键废弃，不迁移）。
 * **无任何对局操作按钮**（不选技能/不换人/不确认操作）；用户可用的操作只有
 * 页切换、聚焦精灵、拖拽、隐藏。浮窗仅做「展示」，对局操作走游戏本体。
 * finished → 标题条追加「· 我方胜 / · 敌方胜 / · 已结束」（对齐 Android HeaderBar），
 * 不渲染结算视图。
 * DTO 双读：参考端 camelCase 全量 DTO 为主，旧扁平 {my_name,...}（扫描页生产端）归一化
 * 到空技能/空静态的五窗视图渲染。
 *
 * 悬浮球分支（7A-7）：窗口 label = assistant_ball 时渲染 48px 球载体（常驻，全程可见），
 * 单击 = 未运行则开一局 / 运行中则弹「结束对局？」确认；双击 = 复显浮窗战斗卡；
 * 按下后位移越阈值 = 拖拽球窗（自实现，见 BallCard 的 dragRef 注释：不可挂 data-tauri-drag-region，
 * 否则真实鼠标单击会被 Tauri 拖拽逻辑吞掉 click）。
 *
 * 心跳看门狗（7A-6）：每 5s invoke overlay_heartbeat，Rust 侧静默 15s 且窗口可见 →
 * 热重启 webview（对齐 Flutter battle_overlay_channel.dart 5s/15s）。
 *
 * 热键闭环：挂载时启动 assistantLineupFlow（6A-1）——浮窗常驻且直达截图广播，
 * 热键截图 → 场景识别 → 首发面板在此窗口内闭环。
 *
 * 视觉基准：Flutter 参考端 ThemeData.dark + `Color(0xFF1F2933)`——浮窗独立入口无壳层主题体系，
 * 固定暗色为有意决策（样式演进冲突待裁决时以参考端为准）。
 */
import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BattleHud } from './BattleHud';
import SkillPoolWindow from './SkillPoolWindow';
import { buildHudSnapshot, loadHudBindings } from './hudLayout';
import {
  isInternalEffectName,
  samePetFamily,
  // ADR-367：名字级正名（旧名→正名）+ 名→战斗元数据（category——治「攻击技显示变化」）
  canonSkillName,
  getSkillMetaByName,
  // ADR-377 G27-2：变形槽来源（借用/复写/取念 → 本回合随机到的队友技能）——技能格/号位板标注
  getProtocolMorphSlotInfo,
  // ADR-367：id 级正名（带入配置带 id 时精确，规避同名歧义）
  protocolSkillNameOf,
} from '../lib/protocolTruthFeed';
// ADR-363：技能格组合分配（k 收敛/随机占格/威胁压缩；纯函数）
import { composeSkillSlots } from '../lib/skillSlotComposition';
// ★ ADR-404 G+H：技能条新增格的纯视图函数（随机技格 / 敌方愿力威胁格 / 奉献标注 / DTO 解析）
import {
  parseDevotionConsumers,
  parseRandomSkill,
  parseSelectionPreview,
  parseWishThreat,
  randomSkillCells,
  wishThreatCell,
} from './pageModel';
// 性格 id → 中文名（生成物；供给区 7/8/9 槽呈现协议 nature，个体仍未知）。
import { NATURE_ID_TO_NAME } from '@web/core/lineupTables.generated';
import { cachePanelForm, loadPanelForm, readPanelForm, writePanelForm, type PanelForm } from '../lib/assistantPanelForm';
import { installAdvisorModeBridge } from '../lib/advisorModeHost';
import { weatherI18nKey } from '../lib/battleWeather';
// ADR-456 P0：状态结算视图（主窗 Rust 单点产出；浮窗只渲染）
import type { StatusSettlementView } from '../lib/statusSettlement';
// ADR-456 P0：技能附带异常层数（官方文案解析；P1 换引擎）
import { parseSkillStatusDelta } from '../lib/skillStatusDelta';
import { adviceBestActionName, groupLegalActions } from '../lib/assistantAdviceBlocks';
import { buildMockBattleState, readHudPreviewVariant } from '../lib/hudPreviewFeed';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { trackEvent } from '@web/service/eventTracker';
import { TrackEvents } from '@web/analytics/trackEvents.generated';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import {
  EV_ASSISTANT_AUTO_STATE,
  EV_ASSISTANT_PANEL_FORM,
  EV_OVERLAY_FONT_SCALE,
  EV_ASSISTANT_CAPTURE_ERROR,
  EV_ASSISTANT_TARGET_MISSING,
  EV_OVERLAY_BATTLE_HIDE,
  EV_OVERLAY_BATTLE_STATE,
  EV_OVERLAY_BRIEF_NOTE,
  EV_OVERLAY_END_CONFIRM,
  EV_OVERLAY_FEEDBACK_PROMPT,
  EV_OVERLAY_LINEUP_ANALYZE,
  EV_OVERLAY_LINEUP_CANCEL,
  EV_OVERLAY_LINEUP_HIDE,
  EV_OVERLAY_LINEUP_SHOW,
  EV_OVERLAY_READY,
  EV_OVERLAY_SIZE_MODE,
  EV_OVERLAY_SKILL_VARIANTS,
  EV_OVERLAY_USER_ACTION,
  EV_OVERLAY_WHO_FIRST_CLOSED,
  EV_OVERLAY_WHO_FIRST_HIDE,
  EV_OVERLAY_WHO_FIRST_SELECTED,
  EV_OVERLAY_WHO_FIRST_SHOW,
  diagLog,
  getOverlayFontScale,
  isTauri,
} from '../lib/assistantCapture';
import { EV_ASSISTANT_FOREGROUND, EV_OVERLAY_REOPEN } from '../lib/assistantOverlayBridge';
// ADR-118 §2.1：敌方槽位视角（钉选名称归一 = 纯函数模块，带冒烟）
import { normViewName } from '../lib/enemyViewSlot';
import { ADVISOR_LLM_VISIBILITY_ACTION } from '../lib/advisorLlmPipeline';
// 2026-12-24 反馈引导批：首启引导气泡 + 局末补充卡片（词表/规范化/正文拼装纯函数单源）
import {
  FEEDBACK_NOTE_MAX_CHARS,
  FEEDBACK_PRESET_TAGS,
  normalizeFeedbackTags,
} from '../lib/overlayFeedbackNote';
// 第 2 条（2026-10-13）：修正弹层候选池并入协议通用动作名（聚能等）——共享数据单源。
import { PROTOCOL_BUILTIN_SKILL_NAMES } from '../data/protocolBuiltinSkills';
// ADR-095 D3：startAssistantLineupFlow 已回主窗（assistantBackgroundBoot）——浮窗不再挂生产链。
// 批10续（2026-09-22 用户反馈）：存活面板小头像（首字不直观；与 LineupPanel 队伍预览条同源）
import { petHeadUrlByPetName, petHeadUrlByPetNameForm, loadPetCatalog, normalizeNameForLookup } from '@web/data/petCatalog';
import { loadSkillCatalog } from '@web/data/skillCatalog';
// （ADR-351 P1：A 档技能区（悬停防御联动/候选表）随 5page 下线删除——
//  defenseCandidates.ts 的浮窗消费方已清零，监督台修正候选池另走组件内技能图鉴加载。）
// 2026-10-18 用户口径「吸血/印记用对战域同一套图标，禁止自造」：复用战斗页的
// statusIcons 静态映射 + 同一批 assets/icons/buffs 资产（含管理端 override 能力）。
import { statBuffIconFile, markIconFile, statusIconUrl, effectIconUrl, STATUS_ICON_FILE } from '@web/core/statusIcons';
// ADR-121：统一搜索核心（修正弹层候选过滤——归一化/拼音/多关键词口径与全应用一致）
import { filterItems } from '@web/core/search/searchCore';
// V40：协议真值（操作区动作/魔法提示 + 出战名徽标）
// F-78（2026-10-11）：本文件不再 import protocolTruthFeed——回合头/操作区/归属/dump 全部
// 改读 DTO 协议真值块 + user-action 事件回路（主窗权威；本地实例回合机在浮窗无 wasm 恒死，
// 实机「回合恒 0」根因）。LineupPanel 的形态/确认名单仍读本地实例（其 poll 在浮窗仍活，
// 完整退役 = P2 批次）。
// 线 B1 / B1-4：显示值溯源三态（零依赖叶子模块；仅类型 + 徽标文案消费，不参与显示值选择）
import type { DisplaySource } from '../lib/assistantProtocolSeam';
import LineupPanel, { type LineupPayload } from './LineupPanel';
import WhoFirstPanel, { type WhoFirstPayload } from './WhoFirstPanel';
import WildcardWindow from './WildcardWindow';
// ADR-206 B2：推断页（三页 IA 第 1 页；纯组件，只吃页模型 + 回调）。
import InferencePage, { type AttackDirection, type VariantsRequest } from './InferencePage';
import { SpeedPage } from './SpeedPage';
// ADR-436 D2：浮窗宽/高偏好解析（含 v3 迁移 440→760）；纯函数，单测见 tests/overlay_width_pref.test.ts。
import {
  OVERLAY_HEIGHT_DEFAULT,
  OVERLAY_HEIGHT_MIN,
  OVERLAY_WIDTH_DEFAULT,
  OVERLAY_WIDTH_MIN,
  OVERLAY_WIDTH_PREF_KEY,
  resolveOverlayHeight,
  resolveOverlayWidth,
  saveOverlayHeight,
} from './overlayWidthPref';
// ADR-436 D3：浮窗字号分辨率自适应与滑块倍率纯函数（单测见 tests/overlay_font_scale.test.ts）。
import { effectiveOverlayFontK } from './overlayFontScale';
// ADR-404 E：窗口高度只跟随推断页（纯函数，单测见 tests/overlay_fixed_height.test.ts）
import { loadInferenceBase, nextOverlayHeight, saveInferenceBase } from './overlayFixedHeight';
import { AdvisorPage, buildAdvisorPageModel, type AdvisorPremise } from './AdvisorPage';
import type {
  AdvisorPageModel,
  BenchEntryPreviews,
  InferencePageModel,
  InferencePet,
  RandomSkillView,
  SelectionPreviewView,
  SkillCell,
  SkillEvidence,
  SkillMarker,
  SpeedRow,
  VariantsResponse,
  WishThreatView,
} from './pageModel';
// ADR-404 B：应对伤害键（判据单点，实时预览 / 愿力 / 替补行共用）
import { counterDamageKey } from './pageModel';
// ADR-367：类别归一（纯函数单点）；目录回查在下方 categoryOfSkill 叠加
import { normalizeSkillCategory } from './pageModel';
// ADR-377 G27-6 / CORR-RECOG-065 §4：愿力格保留条件（用满 2 次 ⇒ 不画）
import { isWishCellPossible } from './pageModel';
import type { DefenseScenarioPreview, DevotionConsumerRule, SkillVariantsPreview, TeamPlanLineView } from '@web/wasm/battleCore';
// ★ ADR-404 G+H：属性中文名（「威胁最高·武系」标注）——属性名单一真相源 = shared-ui `typeColorMap`
// （CORR-LINEUP-001：禁止另造表；与培养参考、draft 等消费方同一入口）。
import { typeColorMap } from '@loyshowdown/shared-ui';
// ADR-101：浮窗尺寸模式（自动量高 / 手动拖拽优先）+ 分区上限随模式收放
import { SizeModeContext, useSectionCap, type SizeMode } from './sizeMode';
// ADR-071 S1：LLM 军师讲解档（BYOK 链复用；本地建议零依赖）
import AdvisorExplainSection from './AdvisorExplainSection';
import DiagnosisPage from './DiagnosisPage';
import { isNoiseStatusName } from '../lib/statusDisplayPolicy';
// ADR-362：敌方先验技能面渲染前过占位名单源闸（水1/撞击类不上屏）
import { isPlaceholderSkillName } from '../lib/skillNameGuards';
// ADR-452 S4：E 层派生块类型（provenance/range/stale；消费侧只读）
import type { DerivedState } from '../lib/derivedState';
// ADR-438 D2：付费模型闸口（单点；当前恒 free，locked 仅在付费上线后出现）。
import { getFeatureState, type FeatureState } from '../lib/featureGate';
// ADR-351 P3 Batch C（2026-11-17）：PanelSnapshot/v2 消费视图（B2/B3/B5/B6/B10 显示串/
// 折算/焦点裁决只读快照，禁止本地推导副本——L1-016）。
import {
  panelFromJson,
  type PanelFocusSentView,
  type PanelSnapshotView,
} from './panelSnapshot';

/** 短暂提示展示时长（对齐 overlay_main_windows.dart 6s Timer） */
const BRIEF_NOTE_MS = 6000;
/**
 * 战斗卡默认页（2026-11-04 修正）：按 **section id** 求索引，不再用裸数字 0
 * （页签顺序调整不再悄悄改变默认落点，L1-016：默认页只有一处定义）。
 * ADR-351 P1（2026-11-17）：A 档（5page）下线后 B 三页为唯一 IA。
 */
function defaultTabFor(): number {
  const i = PAGES_3.indexOf('inference');
  return i >= 0 ? i : 0;
}

/** 页选择记忆（存 section id；-1 全收起不写入）。新局只重置内容，不重置页（ADR-265 D5）。 */
const ACTIVE_SECTION_KEY = 'loyshowdown_desktop_assistant.overlay.activeSection.v1';
/**
 * 记忆页 → tab 索引（-1 = 无记忆 / 该页不属本 IA）。
 * 旧 IA 档位键 `overlay.ia`（'3page'/'5page'）随 A 档下线废弃：存量 '5page' 不再读取、
 * 不写迁移（ADR-351 拍板 2）。
 */
function tabIndexForSection(id: string | null): number {
  if (!id) return -1;
  return PAGES_3.indexOf(id as SectionId);
}
/** 心跳周期（对齐 Flutter battle_overlay_channel.dart 每 5s 上报） */
const HEARTBEAT_MS = 5000;
/** 悬浮球单击判定窗口（ms）：延迟至此执行单击动作，窗口内二次点击视为双击（复显战斗卡）。 */
const BALL_CLICK_MS = 260;
/**
 * 悬浮球拖拽判定阈值（px）：按下后位移超过该值即视为拖拽球窗（对齐 Android 球可拖动）。
 *
 * 2026-09-17 由 4 提到 10，并与 Android 语义对齐（`FloatingBallService.CLICK_THRESHOLD_PX = 10`，
 * 欧氏距离 `dx²+dy² > 阈值²`）：4px 时单击手抖即越阈值触发 `startDragging`，球被拖到鼠标处
 * ——实测「点了战斗助手之后看不到球」即由此把球拖离设计位（本机实测 y 从设计位 576 逻辑偏移到 41）。
 */
const BALL_DRAG_THRESHOLD = 10;
/**
 * 悬浮球图标边长（px，含在 48px 圆底内；Android 取 `BALL_ICON_RATIO = 0.68` 同口径）。
 * 源图字形仅占画布 ~92% 高，故实际字形约占球径 63%。
 */
const BALL_ICON_SIZE = 32;
/**
 * 悬浮球图标滤镜（两态均在运行时派生，不新增灰色图片资源）。
 *
 * 源图 `public/ball_icon.png` = Android `mipmap-xxxhdpi/ic_launcher_transparent.png`（字形级透明，
 * 主体单色蓝 `#2256E7`）。直接压在蓝底圆上会与底色糊成一片 ⇒ 先 `brightness(0)` 抹平原色、
 * 再 `invert()` 得到**白色剪影**（alpha 保留，透明区域不受影响）。
 *
 * 为什么未运行态不用 `grayscale(1)`：源图是单一蓝，灰度化后落在 `#646464` 深灰，
 * 压在半透明灰底上遇深色桌面会与底色同亮度（对比 ≈1:1）而消失；改为一档亮度收窄
 * ⇒ 得到浅灰剪影（即「灰色版本」），在深/浅桌面下都仍可辨。
 */
const BALL_ICON_FILTER_ON = 'brightness(0) invert(1)';
const BALL_ICON_FILTER_OFF = 'brightness(0) invert(0.72)';

/** 浮窗固定暗色（对齐参考端 ThemeData.dark / 0xFF1F2933，无主题体系的有意决策） */
const C = {
  panel: 'rgba(31, 41, 51, 0.94)',
  card: '#1E2A3A',
  cardBorder: '#3A4A63',
  rowBg: '#263548',
  text: '#E8EDF2',
  textBody: '#B7C2D6',
  textDim: '#9AA7B4',
  brand: '#4FA3F7',
  accent: '#4A90D9',
  hp: '#57C777',
  hpBarMy: '#4A90D9',
  hpBarEnemy: '#E05A5A',
  warn: '#F0C94A',
  danger: '#E05A5A',
  good: '#5CB85C',
} as const;

// （ADR-351 P1：TYPE_COLORS 属性色表随 A 档技能区/SkillRows 渲染器下线成为孤儿，删除。）

// ── 状态镜像视图（浮窗侧宽松解析：参考端 DTO 为主，旧扁平形状归一化） ──

/** 听桥/硬门反伤范围（wasm `battle_preview_counter_damage` 出参；2026-10-19）。 */
interface CounterPreview {
  damage: number;
  damage_min: number;
  damage_max: number;
  hp_percent: number;
  hp_percent_min: number;
  hp_percent_max: number;
}

/** 单技能视图（UI 消费侧） */
interface SkillView {
  index: number;
  name: string;
  type: string;
  category?: string;
  mostLikely: number;
  min: number;
  max: number;
  hpPct: number;
  selected: boolean;
  power: number;
  energyCost: number;
  fixed: boolean;
  /** 2026-10-19：被对侧听桥/硬门应对时的反伤（威力=本技能威力）。 */
  counter?: CounterPreview;
  /** 2026-10-19：硬门固定 90 威力反伤（不随本技能威力变化）。 */
  counterFixed?: CounterPreview;
  /** 2026-10-19：本技能**应对成功**伤害（引擎 preview counter_*；可能结果，不依赖对侧实际动作）。 */
  counterDamage?: number;
  counterHpPct?: number;
  counterHpPctMin?: number;
  counterHpPctMax?: number;
  counterCapable?: boolean;
  /** 2026-10-20（ADR-170 / 落雷）：引擎实际计算用有效威力（基础+固定加威+永久增量）。 */
  effectivePower?: number;
  /** 永久威力增量累计（落雷每次离场 +40；0 = 无）。 */
  powerDelta?: number;
  /** 2026-10-19：本行来源（用于「使用率补位」小标签；配置/观测不额外标注）。 */
  origin?: 'configured' | 'observed' | 'usage' | 'engine' | 'learnset';
  /** ★ ADR-451 D3：剩余冷却回合（引擎 `skill_cooldowns` 直出；>0 ⇒ 灰显+角标）。 */
  cooldown?: number;
  /** ADR-457：星陨斩杀构成（preview v2 行；缺省 = 无星陨层/旧 wasm）。 */
  starfall?: import('../lib/starfallCell').SkillCellStarfall;
  /** ADR-457：应对成功视图的星陨构成（缺省 = 无应对分支）。 */
  counterStarfall?: import('../lib/starfallCell').SkillCellStarfall;
}

/** 2026-10-19：传动/号位面板（主窗 wasm 产出；含替补）。 */
interface SkillBoardSkillView {
  slot: number;
  skillIndex: number;
  name: string;
  type: string;
  category: string;
  power: number;
  energyCost: number;
  transmission: number;
  positionPowerBonus: number;
  permanentPowerDelta: number;
  effectivePower: number;
  positionCostDelta: number;
  permanentCostDelta: number;
  effectiveEnergyCost: number;
  /** ★ ADR-377 G27-2：变形槽来源短签（借用/复写/取念）——该行是本回合随机到的队友技。
   *  与 `pageModel.ts` 同名同义（本文件另有一份历史本地定义，待收敛）。 */
  morphTag?: string;
}
interface SkillBoardView {
  side: 'my' | 'enemy';
  petIndex: number;
  petName: string;
  isActive: boolean;
  order: number[];
  skills: SkillBoardSkillView[];
  previewOrders: number[][];
  previewNames: string[][];
  /** 2026-10-19：本回合实际号位校准信息。 */
  turn?: number;
  /** 场下号位冻结（引擎只对 current_pet 执行传动阶段）。 */
  slotOrderFrozen?: boolean;
  lastTransmissionChanges?: string[];
  transmissionConsumed?: number;
  extraTransmissionThisTurn?: number;
  extraTransmissionPosition?: number;
}

/** 2026-10-19：PVP 使用率技能面（前 4 携带 + 剩余候选）。 */
interface UsageSkillFaceView {
  name: string;
  type: string;
  category?: string;
  power: number;
  energyCost: number;
  count?: number;
}

/** 单侧视图（我方/敌方同构；血量两侧语义不对称，见 hp/hpPct 注释） */
interface SideView {
  activeName: string;
  activeForm: string;
  /** ★ 2026-11-28：出战槽（0 基；协议真值，-1/缺省 = 未判定）——推断页跟随换人用它。 */
  activeSlot?: number;
  /**
   * ★ ADR-423 P0.5：薄预估（键 = 名单槽 0 基 → skillId → 估算行）。
   * 引擎真值预估缺席时技能格用它兜底，并标「估算」；只读展示。
   */
  quickDamage?: Record<
    string,
    {
      byId?: Record<string, { totalDamage: number; hpPercent: number; assumptions?: string[] }>;
      byName?: Record<string, { totalDamage: number; hpPercent: number; assumptions?: string[] }>;
    }
  >;
  /** ★ ADR-364：出战名物种桥（昵称/形态名 → 图鉴物种名；主窗解析、DTO 携带——
   *  浮窗生产者已退役，浮窗侧不得自行解析）。 */
  activeSpeciesName?: string;
  /**
   * ★ ADR-377 G27-1（2026-11-21 用户裁定）：出战宠是否**首领化形态**（= 技能上限 7）。
   * 主窗按图鉴 `isLeaderForm` 判定后随 DTO 下发；缺省 = 未判定（按常规 4 技处理，不猜）。
   */
  activeIsLeaderForm?: boolean;
  /**
   * ★ ADR-377 G27-1：本侧**任一只**首领化过（含已换下）——队伍级共鸣证据。
   * 一队只有一种共鸣魔法 ⇒ 出现过首领化（进化之力）⇒ 全队不可能带愿力强化。
   */
  hasLeaderForm?: boolean;
  /**
   * ★ 2026-12-15：本侧已观测到非愿力强化的共鸣魔法施放（et=29 角色技：光合治愈 / 进化之力
   * 等）⇒ 一队一种共鸣 ⇒ 不可能携带愿力强化 ⇒ 呈现层不画愿力格（ADR-313 D4）。
   */
  wishForbidden?: boolean;
  /** ★ ADR-367：供给区归属者（机幕方舟）已阵亡 ⇒ 随机 3 只不可再换入（引擎规则A 已
   *  强制），面板隐藏供给区尾部（用户裁定「方舟阵亡后可以移除 3 只随机精灵的呈现」）。 */
  supplyOwnerFainted?: boolean;
  /**
   * ★ 2026-11-14 供给区（机幕方舟随机 3 只，789 槽）：主窗 truth feed 产出、随镜像
   * 快照下发——浮窗生产者已退役（overlayMain ADR-095 D4），**禁止**在浮窗直接调
   * getProtocolSupplyPets（浮窗实例恒空，789 槽不显示的实锤根因）。
   */
  supply?: Array<{
    cluster: number;
    name: string;
    hp: number;
    hpMax: number;
    nature?: number | null;
    /** 2026-12-14：有效性格 id（nature + f56/f57 覆盖；缺 = 回退 nature 原文）。 */
    effectiveNature?: number | null;
    skillIds?: number[];
    onField?: boolean;
    confId?: number;
  }>;
  /** 2026-10-20（F-153）：出战名尚未由协议观测确认——显示加「（待判定）」。
   *  （2026-11-01 用词纠正：不叫「先验」——「先验」在本项目指依据形态/名单推断配置或
   *   对手出招意图的策略先验，与「还没读到出战位」不是一回事。） */
  activeGuess?: boolean;
  /**
   * ADR-258（2026-11-02 实机）：出战身份未确认（0x131a onField 非恰好 1 只）。
   * 此时技能区/伤害/合法动作一律不得按「场上」展示（错误身份会污染全链）。
   */
  activeUnconfirmed?: boolean;
  /** 引擎当前形态名（萌化退化后与协议名单名不同；moe>0 时显示层优先）。 */
  engineActiveName?: string;
  /** 萌化层数（0/缺省 = 未萌化）。 */
  moeStacks?: number;
  /** 瞬态全技能减能（换人清除）。 */
  costReduction?: number;
  /** 永久全技能减能（赤子之心；换人保留/击鼓传花继承）。 */
  permanentCostReduction?: number;
  /**
   * ADR-340 D3：**战斗内当前等级**（协议 `state.f91` / 引擎三通道；缺省 = 旧产物，回退不显示）。
   * 用户口径：不必解释机制，显示等级本身即可让人理解伤害变化。
   */
  battleLevel?: number;
  /** 降级层数（恶龙的奢望；>0 时 UI 加 ↓）。 */
  levelDownStacks?: number;
  /** ADR-390：队伍级奉献累计（协议 kind→层数；缺省/空 = 本局未见，不显示）。 */
  devotions?: Record<string, number>;
  /** ★ ADR-404 D：该侧是否与奉献相关（主窗镜像按引擎名单 × 图鉴判定）；来源证据文案。 */
  devotionRelevant?: boolean;
  devotionSource?: string | null;
  /** 引擎当前六维（退化/进化后为真实生效值）。 */
  engineStats?: {
    hp: number;
    attack: number;
    magic_attack: number;
    defense: number;
    magic_defense: number;
    speed: number;
  } | null;
  /** 当前血量：我方=**绝对值**（识别/纠偏真值），敌方=引擎值（识别只给百分比，无绝对值真值） */
  hp: number;
  /** 血量上限（我方绝对值展示分母；0 = 未知） */
  hpMax: number;
  /** 血量百分比（敌方主展示；我方在 hpMax 已知时由 hp/hpMax 反推） */
  hpPct: number;
  hpSource: string;
  /**
   * HP 来源置信度（0~1，2026-11-04 P2.3b）。
   *
   * 镜像 DTO 一直在产（`assistantBattleMirror.ts: hpConfidence`），但旧 `sideFromJson`
   * 从不解析 ⇒ **产出即丢弃**——面板只能标「实测」，标不出「实测 92%」。
   * 这正是「协议确定、面板却说不清可信度」的典型：不是没数据，是边界上被扔掉。
   */
  hpConfidence?: number;
  skills: SkillView[];
  /** 2026-10-18：技能面来源——protocol=0x131a 实际携带；engine=队伍配置/预填（首回合待协议）。 */
  skillsSource?: 'protocol' | 'engine';
  /** ★ 2026-12-23（ADR-514 修）：敌方协议面整面替换时随 DTO 附带的引擎先验候选技名（兜底候选）。 */
  priorSkillNames?: string[];
  /** ADR-258：技能面由战斗技能栏 OCR 4 技校准。 */
  skillsVisual?: boolean;
  /** 2026-10-19：本帧技能面为空、沿用上一帧非空集合（回合边界/池帧空档）。 */
  skillsCached?: boolean;
  /** 生命格（剩余可出战数）；null = 未知（旧扁平扫描载荷无该数据，禁以 0 冒充） */
  aliveCount: number | null;
  pinnedSkills: string[];
  switchPetIndices: number[];
  switchPetNames: string[];
  resonanceMagicName: string | null;
  canUseResonance: boolean;
  /** ADR-114 A2（方案 A）：愿力冲击替换提示（出战 creature 动态技能栏 77000xx；
   *  null = 无替换/无数据——不渲染）。 */
  wishReplacement?: { name: string; short: string; slot: number | null } | null;
  /** 2026-10-31：愿力冲击决策期技能面（引擎 state_json 可选键 `wish_strike`；
   *  缺省 = 当前出战精灵无此授予技 ⇒ 技能行数不变，不渲染额外行）。 */
  wishStrike?: {
    name: string;
    type: string;
    power: number;
    energyCost: number;
    usable: boolean;
    /** ★ ADR-451 修正：共鸣剩余冷却回合（引擎直出；>0 ⇒ 该格灰显+CD 角标）。 */
    cooldown?: number;
    /** ADR-313 D1：行动面下标（= `runtime_skills_for_side` 末位；与预览数组同索引空间）。 */
    index?: number;
    /** 未应对伤害（% 受击方最大生命）。 */
    hpPct?: number;
    hpPctMin?: number;
    hpPctMax?: number;
    /** ★ 2026-11-20：未应对伤害**绝对值**（技能行 typical 同口径；愿力格双口径显示）。 */
    damage?: number;
    /** 应对成功（对手使用状态技，威力 +150%）伤害。 */
    counterHpPct?: number;
    counterHpPctMin?: number;
    counterHpPctMax?: number;
    /** ★ ADR-404 B：应对成功伤害**绝对值**（技能格默认呈现应对值时与普通值同构）。 */
    counterDamage?: number;
    /** ★ CORR-RECOG-065 §4：本侧共鸣剩余次数（=0 ⇒ 我方愿力格不画；缺省 = 旧载荷按仍可能）。 */
    usesLeft?: number;
  } | null;
  /**
   * ★ ADR-404 G+H：随机技格数据（主窗镜像按协议 / 图鉴 / 使用率 / 引擎装配，针对**当前选中的
   * 精灵**；缺省 = 该精灵无变形技）。形状 = `morphRandomCandidates.RandomSkillDto`。
   */
  randomSkill?: RandomSkillView;
  /**
   * ★ ADR-404 G+H：愿力冲击「威胁最高」格数据（敌方血脉不可见 ⇒ 全属性取最高；主窗针对当前
   * 选中的受击精灵算）。缺省 = 精灵位未知 / 旧载荷。
   */
  wishThreat?: WishThreatView;
  /**
   * ★ ADR-404 G+H：`randomSkill` / `wishThreat` 是按本侧哪个名单槽（0 基）算的；null = 跟随场上。
   * 浮窗只在该槽与当前选中槽一致时使用这两类格（回流异步 / 事件丢失时防错）。缺省 = 旧载荷，按跟随场上。
   */
  stripFocusSlot?: number | null;
  /** ★ 2026-11-26：选中对（本侧选中攻方 × 对侧选中受方）的逐技预估（板行同序）。 */
  selectionPreview?: SelectionPreviewView;
  /** 批8 存活状态面板：全 roster（名称+阵亡态+协议形态名）。 */
  roster: Array<{ name: string; fainted: boolean; form?: string; speciesName?: string; traitName?: string; natureName?: string; ivText?: string; level?: number }>;
  /** 第 5 条（2026-10-13 用户反馈）：性格/个体推算（ADR-097 P2 信念解；仅敌方）。
   *  ADR-112 批：+ configs 加点配置摘要（性格候选 + 逐维个体区间）。 */
  belief?: {
    petName?: string;
    hasBelief?: boolean;
    applied?: number;
    contradictions?: number;
    rejected?: number;
    lastReason?: string;
    solutions: number;
    extremes: { min: Record<string, number>; max: Record<string, number> } | null;
    configs?: {
      natures: Array<{ increased: string | null; decreased: string | null }>;
      iv_ranges: Record<string, [number, number]>;
    } | null;
  } | null;
  /** ADR-112 批：全槽位推算（点 roster chips 看对应精灵推断配置，没有就没有）。 */
  beliefsBySlot?: Array<{
    name: string;
    hasBelief?: boolean;
    applied?: number;
    contradictions?: number;
    rejected?: number;
    lastReason?: string;
    solutions: number;
    extremes: { min: Record<string, number>; max: Record<string, number> } | null;
    configs: {
      natures: Array<{ increased: string | null; decreased: string | null }>;
      iv_ranges: Record<string, [number, number]>;
    } | null;
  } | null>;
}

/** 五窗视图（解析失败回落原始串展示） */
/**
 * ADR-206 B2：浮窗 DTO → InferencePageModel（浮窗侧纯组装，不调 wasm）。
 * 我方 7 格 = skills（镜像已含伤害/协议优先面）＋引擎面回填；敌方 7 格 =
 * 协议已观测 + 先验池候选（B2：候选池沿用镜像 skillsSource 面即引擎注入面，
 * 完整闭集 E3 透传随主窗接线升级）。
 */

/**
 * **名单外场上精灵**追加为临时位（2026-11-13 局8 · 用户裁决）。
 *
 * 背景：随机/变形可能让场上出现**不在本局 6 只名单里**的精灵（实机：方舟随机到「水灵」）。
 * 旧实现只渲染 roster ⇒ 该精灵完全没有位置可呈现，用户看到「上场了却不显示」。
 * 规则：`activeName` 非空且不在名单内 ⇒ 追加一条 `slot = roster.length` 的临时卡，
 * `onField=true`、`obsBasis='场上·名单外'`；不改 6 宫格布局（用户裁定「追加临时位」）。
 */
function withOutsideRosterPet(side: SideView, pets: InferencePet[]): InferencePet[] {
  const active = (side.activeName ?? '').trim();
  if (!active) return pets;
  /**
   * ★ 2026-11-28（用户「敌方精灵有重复的」）：**出战槽已知 ⇒ 它必然在名单内，不追加临时位**。
   *
   * 旧实现只靠名字/物种桥判断「在不在名单里」；敌方换人后若 `activeName` 是帧内昵称而名单
   * 仍是物种名（或反之），识别失败 ⇒ 同一只再追加一格（7 号位重复）。`activeSlot` 是协议
   * 真值（出战槽 0..5），比名字可靠——有此键就直接返回原名单位置。
   */
  if (typeof side.activeSlot === 'number' && side.activeSlot >= 0 && side.activeSlot < pets.length) {
    return pets;
  }
  const k = normalizeNameForLookup(active);
  // ★ 2026-11-14 局12（用户：敌方同时出现「小独角兽」和「白金独角兽」，后者还排在第 7 格）：
  // 旧判据只比**字符串全等** ⇒ 出战名是进化后/实形态名（白金独角兽）、名单里是上一形态
  // （小独角兽）时被当成「名单外的一只」再追加一格 ⇒ 名单 6 格变 7 格、同一只出现两次。
  // 现口径：**同一进化族即视为同一只**（samePetFamily 走图鉴 family，只认静态联立不猜），
  // 命中则不追加。
  // ★ ADR-364（局25 实机「敌方场上精灵又跑到 7 槽位」再犯定因）：「同一只」的判定必须
  // **跨命名空间**——场上名可能是昵称（罗隐）/形态名（单只海葵的样子），名单名是图鉴
  // 物种名（翠顶夫人/加油蟹）。旧判据只比 p.name 全等，且 samePetFamily 依赖的
  // petFamilyByName 只在主窗 startProtocolTruthFeed 加载（浮窗实例恒空 ⇒ 家族判定静默
  // 失效——2026-11-14 的家族修复从未在浮窗真正生效，「又跑到 7 槽位」的机制性根因）。
  // 现口径：名/显示名/物种桥三键交集任一命中即同一只（物种桥由主窗解析随 DTO 携带）。
  const activeKeys = new Set(
    [active, side.activeSpeciesName ?? '', side.activeForm ?? '']
      .map((n) => normalizeNameForLookup(n))
      .filter(Boolean),
  );
  const hitActive = (p: { name?: string; displayName?: string; speciesName?: string }): boolean =>
    [p.name ?? '', p.displayName ?? '', p.speciesName ?? ''].some((n) => {
      const kk = normalizeNameForLookup(n);
      return !!kk && activeKeys.has(kk);
    });
  const inRoster = pets.some(
    (p) => (!!p.name && hitActive(p)) || (!!p.name && samePetFamily(p.name, active)),
  );
  if (inRoster) return pets;
  // ★ 2026-11-14 供给区联动（机幕方舟随机候选）：场上出战的「名单外」精灵若命中供给区
  // （displayOnly 行），按**供给·上场**标注（不是「名单外」——它就是随机到的那只），
  // 且供给区尾部不再重复渲染该只。数据走镜像视图（side.supply）——浮窗生产者已退役。
  const supply = side.supply ?? [];
  const supplyHit = supply.find(
    (p) => normalizeNameForLookup(p.name) === k || hitActive(p) || samePetFamily(p.name, active),
  );
  return [
    ...pets,
    {
      slot: pets.length,
      name: supplyHit?.name ?? active,
      displayName: supplyHit?.name ?? active,
      // 物种桥随卡携带：头像回落查找（昵称卡显示物种头像）与后续匹配同源。
      ...(side.activeSpeciesName ? { speciesName: side.activeSpeciesName } : {}),
      types: [],
      onField: true,
      fainted: false,
      traitName: null,
      natureKnown: false,
      speedKnown: false,
      obsBasis: supplyHit ? '供给·上场' : '场上·名单外',
    },
  ];
}

/**
 * ★ 2026-11-14 供给区尾部（用户问「机幕方舟随机 3 只 789 区看不到」）：
 * 协议 0x132c displayOnly 行（簇 7-9 我方 / 407+ 敌方）经 getProtocolSupplyPets 分流供出。
 * 追加在 6 宫格（含临时位）之后，`onField=false`、obsBasis=供给·候选；已死（hp≤0）标
 * fainted。与「供给·上场」临时位联动：已上场的供给宠不再在尾部重复。
 */
function withSupplyPets(pets: InferencePet[], side?: SideView): InferencePet[] {
  // ★ ADR-367（用户裁定：方舟阵亡后无法换上随机 3 只 ⇒ 移除其呈现）：归属者已阵亡 ⇒
  // 供给区尾部整体隐藏（引擎规则A 已把它们剔出换入候选，呈现同步）。
  if (side?.supplyOwnerFainted) return pets;
  // ★ 数据源=镜像视图（side.supply，主窗 truth feed 产出）——浮窗生产者已退役，
  // 浮窗实例的 getProtocolSupplyPets 恒空（789 槽不显示的根因）。
  const supply = side?.supply ?? [];
  if (supply.length === 0) return pets;
  const shown = new Set(pets.map((p) => normalizeNameForLookup(p.name ?? '')).filter(Boolean));
  // ★ ADR-423 D3：供给侧去重必须**跨命名空间**——场上名可能是昵称（罗隐）/形态名，
  // 供给候选取的是图鉴物种名 ⇒ 旧实现只比显示名，同一只被当成「7 号位供给候选」
  // 与场上重复（2026-11-27 机幕方舟局问题 1 的呈现层兜底）。
  const activeNorm = normalizeNameForLookup(side?.activeName ?? '');
  const activeSpeciesNorm = normalizeNameForLookup(side?.activeSpeciesName ?? '');
  const tail = supply
    .filter((p) => {
      const nn = normalizeNameForLookup(p.name);
      if (!nn) return false;
      if (shown.has(nn)) return false;
      if (activeNorm && nn === activeNorm) return false;
      if (activeSpeciesNorm && nn === activeSpeciesNorm) return false;
      if (side?.activeName && samePetFamily(p.name, side.activeName)) return false;
      return true;
    })
    .filter((p) => !pets.some((q) => q.obsBasis === '供给·上场' && (q.name === p.name || samePetFamily(q.name, p.name))))
    .map((p, i) => ({
      slot: pets.length + i,
      name: p.name,
      displayName: p.name,
      types: [],
      onField: false,
      fainted: p.hpMax > 0 && p.hp <= 0,
      traitName: null,
      // ★ 性格协议有（creature nature；2026-12-14 有效性格 effectiveNature 优先）——
      // 照实呈现；个体协议不下发，保持未知（不猜）。
      natureKnown: (p.effectiveNature ?? p.nature) != null,
      natureText: (() => {
        const nat = p.effectiveNature ?? p.nature;
        return nat != null ? (NATURE_ID_TO_NAME[nat] ?? `性格#${nat}`) : undefined;
      })(),
      speedKnown: false,
      obsBasis: '供给·候选',
    }));
  return tail.length > 0 ? [...pets, ...tail] : pets;
}

function buildInferenceModelFromView(s: BattleStateView): InferencePageModel | null {
  const toPet = (
    r: { name: string; fainted: boolean; form?: string; speciesName?: string; traitName?: string; natureName?: string; ivText?: string; level?: number },
    i: number,
    side: 'my' | 'enemy',
    activeName: string,
    speed?: number,
    belief?: NonNullable<SideView['beliefsBySlot']>[number] | undefined,
    activeSpeciesName?: string,
    /** ★ ADR-450 D1：协议 truth 出战槽（0 基；>=0 时**只认它**，不再用 legacy activeName）。 */
    activeSlot?: number,
  ): InferencePet => ({
    slot: i,
    name: r.name,
    // ★ ADR-340/ADR-350 C：战斗内当前等级（全槽常显；缺值不补键，角标显 —）。
    ...(typeof r.level === 'number' && r.level > 0 ? { level: r.level } : {}),
    // 2026-11-10（用户口径）：战斗显示用形态/物种真名；name 仍是键（HP/能量/头像查表）。
    displayName: r.form || r.name,
    // RM-UI-030：协议形态名透传（推断页头像按物种名+形态名精确解析，避免名字索引字典序选错形态）。
    ...(r.form ? { formName: r.form } : {}),
    // ★ ADR-364：物种桥（昵称/形态名 → 图鉴物种名）——头像回落查找与「同一只」匹配用。
    ...(r.speciesName ? { speciesName: r.speciesName } : {}),
    types: [],
    // ★ ADR-450 D1（2026-12-03 速度线「不是场上精灵」）：出战判定**单源 = truth activeSlot**；
    // 名字匹配只作 activeSlot 缺席（未判定）时的降级，且 fainted 槽永不 onField。
    // 旧实现只比 legacy activeName（truth-diff 已证与 truth 分歧）⇒ 速度线高亮错位。
    onField:
      !!r.name &&
      (typeof activeSlot === 'number' && activeSlot >= 0
        ? i === activeSlot && !r.fainted
        : r.name === activeName
          || (!!activeSpeciesName && !!r.speciesName && r.speciesName === activeSpeciesName)),
    fainted: r.fainted,
    traitName: r.traitName ?? null,
    // 我方配置来自带入队（roster 透传）；敌方接 belief 推算（2026-11-12 局2 #8：B 版此前
    // 写死 natureKnown=false、belief 数据在 DTO 却不进页模型 ⇒ 恒显「性格未知/个体推断中」）。
    natureKnown:
      side === 'my'
        ? !!r.natureName
        : (belief?.configs?.natures?.length ?? 0) === 1,
    natureText:
      side === 'my'
        ? r.natureName
        : belief?.configs?.natures && belief.configs.natures.length > 0
          ? belief.configs.natures.length === 1
            ? `性格 ${belief.configs.natures[0].increased || '?'}+/${belief.configs.natures[0].decreased || '?'}-`
            : `性格候选×${belief.configs.natures.length}`
          : undefined,
    ivText:
      side === 'my'
        ? r.ivText
        // ★ 2026-12-01（用户「从来没看到过敌方性格个体推断」的显示层定因一）：
        // 旧实现把 belief 的 `iv_ranges` 按**内部刻度 0..60** 原样拼前三维输出，推断页
        // 又只读恒空的 `obsBasis` ⇒ 算出来的区间永远不上屏。现按用户刻度（÷6，0~10）
        // 输出**已收窄**的维度（全开 0~10 的维不占位），推断页直接消费。
        : (() => {
            const ranges = belief?.configs?.iv_ranges;
            if (!ranges) return undefined;
            const labels: Record<string, string> = {
              hp: '生命', attack: '物攻', magic_attack: '魔攻', defense: '物防', magic_defense: '魔防', speed: '速度',
            };
            const parts: string[] = [];
            for (const k of ['hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed']) {
              const raw = ranges[k];
              if (!raw) continue;
              const [lo, hi] = ivRangeUser(raw as readonly [number, number]);
              if (lo <= 0 && hi >= 10) continue;
              parts.push(`${labels[k]}${lo === hi ? lo : `${lo}~${hi}`}`);
            }
            return parts.length > 0 ? `个体 ${parts.join(' ')}` : undefined;
          })(),
    speedKnown: (speed ?? 0) > 0,
    speed: speed && speed > 0 ? speed : undefined,
    traitNameByForm: side === 'enemy' ? (r.traitName ?? undefined) : undefined,
    obsBasis: side === 'enemy' && !r.name ? '未揭示' : undefined,
    // 局3 #8/#9：推算计数透传（B 补齐「敌方配置推算」区块；缺省=无推算）。
    ...(side === 'enemy' && belief
      ? {
          beliefSolutions: belief.solutions,
          beliefApplied: belief.applied ?? 0,
          beliefContradictions: belief.contradictions ?? 0,
          beliefRejected: belief.rejected ?? 0,
        }
      : {}),
  });
  const mySpeeds = new Map(
    s.staticInfo.speedLine.filter((p) => !p.isEnemy && p.speed > 0).map((p) => [p.name, p.speed]),
  );
  const enSpeeds = new Map(
    s.staticInfo.speedLine.filter((p) => p.isEnemy).map((p) => [p.name, p.speedMin ?? 0]),
  );
  /**
   * ★ ADR-367：技能类别解析单点——引擎类别（physical/magical/defense/status）优先，
   * 缺省按名查技能目录（canonSkillName 正名后）。都查不到 = undefined（渲染「—」）。
   * 旧实现 bareCell/wishCell 硬编码 'status' ⇒ 蝙蝠/火云车/极限撕裂/愿力冲击全显「变化」。
   */
  const categoryOfSkill = (name: string, hint?: string | null): SkillCell['category'] | undefined =>
    normalizeSkillCategory(hint) ?? normalizeSkillCategory(getSkillMetaByName(name)?.category);
  /** 引擎属性键 → 中文名（未知键原样返回，不猜）。 */
  const elementLabelOf = (element: string): string =>
    (typeColorMap as Record<string, { label: string }>)[element]?.label ?? element;
  /**
   * ★ ADR-377 G27-2（2026-11-21 实机「深蓝鲸面板为什么有毒囊」）：**变形槽标注**。
   *
   * 该宠携带面含借用/复写/取念时，本回合随机到的队友技能会**替换**变形槽上屏——
   * 数据是协议真值（借用描述：「每回合随机变成己方队伍中其他精灵的技能」），但旧实现
   * 把它当「已携带」呈现 ⇒ 用户读作跨宠串档。这里只补呈现字段（morphTag/来源文案），
   * 不改名字/数值/任何真值（L1-020 同款零权级）。查不到（无变形/未下发随机）⇒ 原样。
   */
  const markMorphCells = (
    side: 'my' | 'enemy',
    petName: string | undefined,
    cells: SkillCell[],
  ): SkillCell[] => {
    const info = getProtocolMorphSlotInfo(side, petName ?? '');
    if (!info?.rollName) return cells;
    const rollKey = canonSkillName(info.rollName);
    return cells.map((c) =>
      canonSkillName(c.name) === rollKey
        ? {
            ...c,
            morphTag: info.morphName,
            sourceText: info.ruleText
              ? `${info.morphName}变形（${info.ruleText}）`
              : `${info.morphName}变形（本回合随机到的队友技能）`,
          }
        : c,
    );
  };
  const skillCell = (
    sk: SkillView,
    marker: SkillMarker,
    evidence: SkillEvidence,
    sourceText: string,
  ): SkillCell => {
    // ★ ADR-367：名字级正名单点（7070290 图鉴旧名「相位移动」→ 现名「过山车」；
    // 旧名在带入配置/使用率统计里仍在流通，不正名则按名匹配伤害预估全 miss）。
    const name = canonSkillName(sk.name);
    const delta = parseSkillStatusDelta(getSkillMetaByName(name)?.description);
    return {
      key: `${marker}|${name}`,
      name,
      iconKey: name,
      type: sk.type ?? '',
      category: categoryOfSkill(name, sk.category),
      // 能耗未知时不带键（渲染不画徽章）——旧实现 ?? 0 把未知冒充 0。
      ...(typeof sk.energyCost === 'number' ? { energyCost: sk.energyCost } : {}),
      marker,
      evidence,
      sourceText,
      // ADR-456 P0：本次施放新增异常层数（图鉴文案估算；缺省 = 未计入）。
      ...(delta ? { statusDelta: delta } : {}),
      // 2026-11-20：保留引擎槽下标，号位板据此对齐伤害预览（名字可能被图鉴旧名污染）。
      ...(typeof sk.index === 'number' ? { skillIndex: sk.index } : {}),
      // ★ ADR-451 D3：剩余冷却（>0 ⇒ 格灰显 + 角标；引擎直出，不本地推断）。
      ...(typeof sk.cooldown === 'number' && sk.cooldown > 0 ? { cooldown: sk.cooldown } : {}),
      // ADR-457：0 伤害攻击技也能触发星陨引爆（引擎口径）⇒ 有 starfall 时保留 damage 壳。
      damage: sk.mostLikely > 0 || sk.starfall
        ? {
            typical: sk.mostLikely,
            pct: sk.hpPct ?? 0,
            // ★ ADR-367：pctMin/pctMax = wasm **HP% 区间**（hp_percent_min/max），两者 >0
            // 才带。旧实现 `min || mostLikely` 在无 pv（fixDamage 纠偏）时把绝对值塞进
            // 百分比区间 ⇒ 实机「50（12.1~12.6）」「341（87.8~124.8）」单位错位。
            ...(sk.min > 0 && sk.max > 0 ? { pctMin: sk.min, pctMax: sk.max } : {}),
            ...counterDamageKey(sk, { typical: sk.mostLikely, pct: sk.hpPct ?? 0 }),
            ...(sk.starfall ? { starfall: sk.starfall } : {}),
          }
        : undefined,
    };
  };
  // ── 技能面（2026-11-12 局2 重构，用户排序裁定）────────────────────────────
  // 顺序 = ① 实际携带（协议 / 带入配置）→ ② 使用率补位（排除已携带；本服 → BWIKI）→
  // ③ 愿力冲击（敌方共鸣魔法未揭示前恒占一格；我方共鸣已揭示放实际魔法）。
  // 上限 7 技能格（3×3 网格另含 2 控制格 = 用户口径「7~8 槽」）。
  // 旧实现的问题（局2 #2/#4）：协议面缺席时直接把引擎预填面（图鉴/先验）当唯一格子源
  // 且全标 confirmed；我方带入配置不接、自动代入 5/6 未命中时同样吃预填面 ⇒ 绿灯鱼
  // 显示「倾泻/加大功率」这类可学技能还标「已携带」。
  const wishCell = (sourceText: string): SkillCell => {
    const name = '愿力冲击';
    return {
      key: `wish|${name}`,
      name,
      iconKey: name,
      type: '',
      category: categoryOfSkill(name),
      // ★ ADR-367：能耗/伤害未知 ⇒ 不画能耗徽章（旧实现 0 冒充已知）。
      marker: 'extra',
      evidence: 'prior',
      sourceText,
      shareText: undefined,
      damage: undefined,
    };
  };
  const bareCell = (
    nameRaw: string,
    marker: SkillMarker,
    evidence: SkillEvidence,
    sourceText: string,
  ): SkillCell => {
    const name = canonSkillName(nameRaw);
    const meta = getSkillMetaByName(name);
    const delta = parseSkillStatusDelta(meta?.description);
    return {
      key: `${marker}|${name}`,
      name,
      iconKey: name,
      type: meta?.type ?? '',
      // ★ ADR-367：目录未命中 = undefined（「—」）；调用方有真值时可覆写。
      category: categoryOfSkill(name),
      // 能耗未知不带键；调用方带真值时覆写（带入配置/使用率/威胁候选条目）。
      marker,
      evidence,
      sourceText,
      shareText: undefined,
      damage: undefined,
      // ADR-456 P0：本次施放新增异常层数（图鉴文案估算；缺省 = 未计入）。
      ...(delta ? { statusDelta: delta } : {}),
    };
  };
  /** ★ ADR-367：「＋N 更多」折叠格——中性渲染（无来源短签/无能耗/无「变化」）。 */
  const collapsedCell = (n: number, sourceText: string): SkillCell => ({
    key: `collapsed|${n}`,
    name: `＋${n} 更多`,
    iconKey: '',
    type: '',
    marker: 'extra',
    evidence: 'learnset',
    sourceText,
    shareText: undefined,
    damage: undefined,
    collapsed: true,
  });
  /**
   * ADR-439 D4-①（2026-12-01 用户「只有愿力冲击有伤害预估」定因）：
   * 同名格若已存在且**没有** damage（bare 格：带入配置 / 使用率 / 威胁候选先占名），
   * 用带预估的引擎行**补 damage**，而不是被 `seenHas` 直接跳过整行。
   * 旧实现 bare 先 markSeen ⇒ 后续带 `mostLikely/hpPct` 的 skillCell 被丢弃 ⇒ 整列「—」。
   * 保留原来源文案（「已携带（带入配置）」等）与能耗，只补伤害与引擎槽下标。
   */
  const mergeDamageIntoExisting = (list: SkillCell[], cell: SkillCell): boolean => {
    if (!cell.damage) return false;
    const idx = list.findIndex((c) => canonSkillName(c.name) === canonSkillName(cell.name));
    if (idx < 0) return false;
    const prev = list[idx];
    if (prev.damage) return true;
    list[idx] = {
      ...prev,
      damage: cell.damage,
      ...(typeof cell.skillIndex === 'number' ? { skillIndex: cell.skillIndex } : {}),
      ...(typeof cell.energyCost === 'number' && typeof prev.energyCost !== 'number'
        ? { energyCost: cell.energyCost }
        : {}),
    };
    return true;
  };
  /**
   * ★ ADR-404 G+H（用户 2026-11-25：「即使协议里有，我们也不应该呈现随机技能的本身，而是呈现
   * 某个威胁最高的或符合随机条件的技能」）：变形技（借用 / 复写 / 取念）本体不占技能格，
   * 它的格位由「随机 · 威胁最高」候选格接管（[`randomCellsOf`]）。主窗没给出随机格数据时
   * （旧载荷 / 协议-only 卡）保留原格——不丢信息。
   */
  const isMorphReplaced = (name: string, random: RandomSkillView | undefined): boolean =>
    !!random && canonSkillName(name) === random.morphName;
  /**
   * ★ ADR-404 G+H：出战宠拼装面可用的随机技格数据。主窗回显为钉选槽（`stripFocusSlot` 非空）时，
   * `randomSkill` 属于**场下那只**——拼装面是按出战那只组装的，不能拿它隐藏出战宠的格或往里加格。
   */
  const activeRandomOf = (sv: SideView): RandomSkillView | undefined =>
    sv.stripFocusSlot == null ? sv.randomSkill : undefined;
  /**
   * ★ ADR-404 G+H：随机技格 = 变形技可能变成的**威胁最高**一技（主窗已按「对当前选中的精灵」
   * 的预估伤害排好序；装配单点 `randomSkillCells`）。候选取第一个还没在本技能条出现的；取到后
   * 把名字记入去重集——使用率 / 威胁参考里的同名技让位（同一技不出现两格）。
   */
  const randomCellsOf = (random: RandomSkillView | undefined, seen: Set<string>): SkillCell[] => {
    const cells = randomSkillCells(
      random ?? null,
      (n) => seen.has(canonSkillName(n)),
    );
    const top = cells[0];
    if (top && top.marker === 'random' && top.key !== `random|${random?.morphName}|empty`) {
      seen.add(canonSkillName(top.name));
    }
    return cells;
  };
  // 多键查表（出战名 → 形态名）：旧实现只按 activeName 精确键查，排位局形态名对不上
  // 统计键时本服/BWIKI 全 miss ⇒ 整面落到图鉴兜底（局2 #2「敌方呈图鉴学习面」一因）。
  const usageFace = (
    keys: string[],
    side: 'my' | 'enemy',
  ): { server: { skill_name: string; share: number }[] } | { wiki: UsageSkillFaceView[] } | null => {
    for (const k of keys) {
      if (!k) continue;
      const server = s.protocol?.skillUsageByPet?.[k];
      if (server && server.entries.length > 0) return { server: server.entries };
      const wiki = s.protocol?.usageSkillsBySide?.[side]?.[k];
      if (wiki && wiki.length > 0) return { wiki };
    }
    return null;
  };
  const mySkills: SkillCell[] = (() => {
    const activeName = s.my.activeName;
    const activePet = s.my.roster.find((r) => r.name === activeName);
    // ★ ADR-364：查找键含物种桥（昵称出战名 ↔ 物种键；主窗多挂键、浮窗多键查）。
    const keys = [activeName, activePet?.form, s.my.activeSpeciesName].filter((x): x is string => !!x && x.length > 0);
    const seen = new Set<string>();
    // ★ ADR-363（2026-11-19：技能格组合按 CORR-RECOG-035 + 三页重构 §3.2 + 11-12 裁定
    // 合成，见 skillSlotComposition.ts）：分桶 → composeSkillSlots 统一分配（k 收敛/
    // 随机占格/威胁压缩/愿力最后格），不再各写一套计数。
    const observed: SkillCell[] = [];
    const usageCells: SkillCell[] = [];
    const extraCells: SkillCell[] = [];
    // ① 实际携带：带入配置（用户队伍真值）→ 协议面；引擎面不冒充携带
    //（CORR-RECOG-035「引擎预填/猜测不得压过真值」；F-133 阶梯：已观测→使用率→引擎→图鉴）。
    let imported: Array<{ name: string; type?: string; energyCost?: number; id?: number }> | null = null;
    for (const k of keys) {
      const face = s.protocol?.importedSkillsByPet?.[k];
      if (face && face.length > 0) {
        imported = face;
        break;
      }
    }
    // ★ ADR-367：去重集一律存**正名**（旧名与正名混用时集合去重失效 ⇒ 同一技两格）。
    const seenHas = (n: string): boolean => seen.has(canonSkillName(n));
    const markSeen = (n: string): void => {
      seen.add(canonSkillName(n));
    };
    if (imported) {
      for (const im of imported) {
        // ★ ADR-367：带入配置带 id ⇒ 按 id 正名（精确，免疫旧图鉴名与同名歧义）。
        const nm = im.id != null ? protocolSkillNameOf(im.id) ?? canonSkillName(im.name) : canonSkillName(im.name);
        if (isPlaceholderSkillName(nm) || seenHas(nm) || isMorphReplaced(nm, activeRandomOf(s.my))) continue;
        markSeen(nm);
        observed.push({
          ...bareCell(nm, 'confirmed', 'observed', '已携带（带入配置）'),
          type: im.type ?? '',
          // 带入配置能耗未知时不带键（旧实现 ?? 0 冒充）。
          ...(typeof im.energyCost === 'number' ? { energyCost: im.energyCost } : {}),
        });
      }
      // ★ ADR-369 全展（首领化 7 技）：带入面只有 4 技；主窗已把动态技能栏（进化后
      // 7 技真值）有而面里没有的技能并入 s.my.skills ⇒ 这里一并上格（来源如实标动态面）。
      for (const sk of s.my.skills) {
        if (isPlaceholderSkillName(sk.name) || isMorphReplaced(sk.name, activeRandomOf(s.my))) continue;
        // ★ ADR-439 D4-①：同名已在带入面（bare 无预估）⇒ 补 damage 而不是整行丢弃。
        if (seenHas(sk.name)) {
          mergeDamageIntoExisting(observed, skillCell(sk, 'confirmed', 'observed', '已观测（协议/动态面）'));
          continue;
        }
        markSeen(sk.name);
        observed.push(skillCell(sk, 'confirmed', 'observed', '已观测（协议/动态面）'));
      }
    } else if (s.my.skillsSource === 'protocol') {
      for (const sk of s.my.skills) {
        if (isPlaceholderSkillName(sk.name) || seenHas(sk.name) || isMorphReplaced(sk.name, activeRandomOf(s.my))) continue;
        markSeen(sk.name);
        observed.push(skillCell(sk, 'confirmed', 'observed', '已携带（协议）'));
      }
    }
    // ①b 随机技格（★ ADR-404 G+H）：紧随携带面参与组合，先于使用率补位占格。
    const randomCells = randomCellsOf(activeRandomOf(s.my), seen);
    // ② 使用率补位（本服 → BWIKI；排除已携带）。
    // ★ 2026-12-02（用户实机「我方已配置阵容，为什么还出现天洪」）：带入队伍 = 用户配置的
    // **完整技能面金标准**（4 技；首领化 7 技走 s.my.skills 动态面另并入），此时不得再用
    // 本服/BWIKI 使用率补位——补出来的是「这只精灵能学但本局没带」的候选，会和用户配置
    // 混成一排，看起来像自己带了没配的技能（椰浆布丁配 4 技却出现天洪即此）。敌方仍保留
    // 补位（敌方配置未知，候选属诚实推断）。
    const usage = imported ? null : usageFace(keys, 'my');
    if (usage && 'server' in usage) {
      for (const e of usage.server) {
        const nm = canonSkillName(e.skill_name);
        if (seen.has(nm)) continue;
        seen.add(nm);
        usageCells.push({
          ...bareCell(nm, 'unknown', 'server', `本服 ${Math.round(e.share * 100)}%`),
          shareText: `本服 ${Math.round(e.share * 100)}%`,
        });
      }
    } else if (usage && 'wiki' in usage) {
      for (const f of usage.wiki) {
        const nm = canonSkillName(f.name);
        if (seen.has(nm)) continue;
        seen.add(nm);
        usageCells.push(bareCell(nm, 'unknown', 'prior', '参考'));
      }
    }
    // ②b 引擎/图鉴补位（阶梯末位；未校准，不冒充携带——带入/协议面缺席时才轮到它）。
    if (s.my.skillsSource !== 'protocol' && !imported) {
      for (const sk of s.my.skills) {
        if (isPlaceholderSkillName(sk.name) || seenHas(sk.name) || isMorphReplaced(sk.name, activeRandomOf(s.my))) continue;
        markSeen(sk.name);
        usageCells.push(skillCell(sk, 'unknown', 'learnset', '引擎面（未校准）'));
      }
    }
    // ③ 我方共鸣：已揭示放实际魔法；未配置放愿力冲击（11-12 裁定：恒占最后一格）。
    const myMagic = (s as { resonanceMagicName?: string | null }).resonanceMagicName ?? null;
    // ★ 2026-11-20（用户裁定）：愿力冲击（共鸣「愿力强化」授予）带引擎伤害预估上格；
    // 未授予时保持占位格（无伤害——不猜）。
    const myWish = s.my.wishStrike;
    // ★ CORR-RECOG-065 §4（2026-11-21 用户裁定）：愿力强化用满 2 次 ⇒ 该格不画
    //（不是灰显占位）；旧载荷无 usesLeft ⇒ 按「仍可能」保留（行为不变）。
    const myWishPossible = isWishCellPossible(myWish);
    if (myWish && myWishPossible) {
      const wPct = myWish.hpPct ?? 0;
      extraCells.push({
        key: `wish|${myWish.name}`,
        name: myWish.name,
        iconKey: myWish.name,
        type: myWish.type,
        // 愿力冲击 = 攻击技（引擎未给 category 也按攻击显示，不冒充「变化」）
        category: 'attack',
        // 能耗未知不画徽章（不显示假 0；能耗见技能行注释区）
        marker: 'extra',
        // ★ ADR-377 G27-6：决策期授予技标记——技能格在号位板行之后追加这一格
        //（板行 = 携带面，愿力冲击不在其中；无此标记则 B 页技能格永远不出现该格）。
        isWishStrike: true,
        evidence: 'observed',
        sourceText: '共鸣·愿力强化（引擎预估）',
        // ★ ADR-451 修正：共鸣冷却 >0 ⇒ 灰显 + 「CD n」角标（只灰真在冷却的）。
        ...(typeof myWish.cooldown === 'number' && myWish.cooldown > 0
          ? { cooldown: myWish.cooldown }
          : {}),
        damage: (myWish.damage ?? 0) > 0 || wPct > 0
          ? {
              typical: myWish.damage ?? 0,
              pct: wPct,
              ...(typeof myWish.hpPctMin === 'number' && typeof myWish.hpPctMax === 'number'
                && myWish.hpPctMin > 0 && myWish.hpPctMax > 0
                ? { pctMin: myWish.hpPctMin, pctMax: myWish.hpPctMax }
                : {}),
              // ADR-404 B：愿力冲击应对成功 +150%（引擎注册表）⇒ 恒有应对形态。
              ...counterDamageKey(
                { ...myWish, counterCapable: true },
                { typical: myWish.damage ?? 0, pct: wPct },
              ),
            }
          : undefined,
      });
    } else if (!myWish && myMagic) {
      extraCells.push(bareCell(myMagic, 'confirmed', 'observed', '共鸣·已携带'));
    } else if (!myWish) {
      extraCells.push(wishCell('愿力冲击（共鸣·未配置）'));
    }
    // myWish 存在但已用满 ⇒ 不画（不倒退回共鸣魔法格/占位——该格按用户裁定消失）。
    // ★ ADR-404 G+H：顺序 = 携带 → 愿力 → 随机 → 参考（composeSkillSlots 单点）；
    // 两个交互格（随机范围 / 本回合）已按用户 2026-11-25 拍板删除，每侧最多 7 格。
    const { slots, collapsed } = composeSkillSlots({
      observed,
      usage: usageCells,
      random: randomCells,
      threat: [],
      extra: extraCells,
    });
    const cells = slots.map((x) => x.item);
    if (collapsed.length > 0) {
      // ★ ADR-367：折叠格中性渲染（旧实现走 bareCell ⇒ 显「愿力/变化/0」三处假数据）。
      cells.push(collapsedCell(collapsed.length, '额外/候选折叠（点开查看）'));
    }
    return markMorphCells('my', s.my.activeName, cells).slice(0, 7);
  })();
  /**
   * 敌方 7 格（ADR-363 组合，合成自 CORR-RECOG-035 + 三页重构 §3.2 + 11-12 裁定；
   * ★ ADR-404 G+H 调整顺序与随机格）：分桶 = ① 已观测真携带（✓）→ ② 使用率常见
   * （？·本服/BWIKI/引擎先验，排除已观测）→ ③ 随机（↻；变形技可能变成的**威胁最高一技**，
   * 主窗装配、点击看候选列表）→ ④ 威胁候选（!）→ ⑤ 愿力冲击（真愿力面 / 威胁最高预估）；
   * 上屏顺序由 composeSkillSlots 统一裁定：**携带 → 愿力 → 随机 → 使用率 → 威胁**
   * （maxSkills=4/7：面完整后不再补参考候选，见 skillSlotComposition.ts）。首领化队伍无愿力格。
   */
  const enemySkills: SkillCell[] = (() => {
    const activeName = s.enemy.activeName;
    const activePet = s.enemy.roster.find((r) => r.name === activeName);
    // ★ ADR-364：查找键含物种桥（昵称出战名 ↔ 物种键；主窗多挂键、浮窗多键查）。
    const keys = [activeName, activePet?.form, s.enemy.activeSpeciesName].filter((x): x is string => !!x && x.length > 0);
    const seen = new Set<string>();
    const observed: SkillCell[] = [];
    const usageCells: SkillCell[] = [];
    const threatCells: SkillCell[] = [];
    const extraCells: SkillCell[] = [];
    // ★ ADR-367：去重集一律存**正名**（旧名与正名混用会让去重失效 ⇒ 同一技两格）。
    const seenHas = (n: string): boolean => seen.has(canonSkillName(n));
    const markSeen = (n: string): void => {
      seen.add(canonSkillName(n));
    };
    // ① 已观测真携带（协议/回合动态确认）——CORR-RECOG-035「真技能优先显示真技能」。
    if (s.enemy.skillsSource === 'protocol') {
      for (const sk of s.enemy.skills) {
        if (isPlaceholderSkillName(sk.name) || seenHas(sk.name) || isMorphReplaced(sk.name, activeRandomOf(s.enemy))) continue;
        markSeen(sk.name);
        observed.push(skillCell(sk, 'confirmed', 'observed', '已携带（协议）'));
      }
    }
    // ①b 随机技格（★ ADR-404 G+H）：变形技本体不呈现，呈现它可能变成的威胁最高一技
    //   （主窗取候选：归属精灵携带面协议确证 ⇒ 全保留；未揭示 ⇒ 按使用率前 6）。
    //   紧随携带面参与组合，先于使用率补位占格（同名参考技让位）。点击弹出候选二级卡。
    const randomCells = randomCellsOf(activeRandomOf(s.enemy), seen);
    // ② 使用率常见：本服 → BWIKI → 引擎先验面（ADR-362：同源使用率 top-4 推断面，
    //    排在使用率来源之后——引擎预填不得压真值）。
    const usage = usageFace(keys, 'enemy');
    if (usage && 'server' in usage) {
      for (const e of usage.server) {
        const nm = canonSkillName(e.skill_name);
        if (seen.has(nm)) continue;
        seen.add(nm);
        usageCells.push({
          ...bareCell(nm, 'unknown', 'server', `本服 ${Math.round(e.share * 100)}%`),
          shareText: `本服 ${Math.round(e.share * 100)}%`,
        });
      }
    } else if (usage && 'wiki' in usage) {
      for (const f of usage.wiki) {
        const nm = canonSkillName(f.name);
        if (seen.has(nm)) continue;
        seen.add(nm);
        usageCells.push(bareCell(nm, 'unknown', 'prior', '参考'));
      }
    }
    if (s.enemy.skillsSource !== 'protocol') {
      for (const sk of s.enemy.skills) {
        if (isPlaceholderSkillName(sk.name) || isMorphReplaced(sk.name, activeRandomOf(s.enemy))) continue;
        // ★ ADR-439 D4-①：使用率 bare 格先占名时，引擎面带预估的行补 damage（不再整行丢弃）。
        if (seenHas(sk.name)) {
          mergeDamageIntoExisting(usageCells, skillCell(sk, 'unknown', 'prior', '引擎推演（使用率先验）'));
          continue;
        }
        markSeen(sk.name);
        usageCells.push(skillCell(sk, 'unknown', 'prior', '引擎推演（使用率先验）'));
      }
    }
    // ★ 2026-12-01（ADR-441 / F2）：常见配装候选（未观测携带）——使用率/引擎面缺席时的
    // 诚实候选面：只说明「按该形态最常见配装，可能带这些」，不冒充携带，数字走主窗薄预估。
    for (const k of keys) {
      const common = s.protocol?.commonSkillsBySide?.enemy?.[k] ?? [];
      for (const rawName of common) {
        const nm = canonSkillName(rawName);
        if (!nm || seen.has(nm) || isPlaceholderSkillName(nm) || isMorphReplaced(nm, activeRandomOf(s.enemy))) continue;
        seen.add(nm);
        usageCells.push(bareCell(nm, 'unknown', 'prior', '常见配装（未观测携带）'));
      }
    }
    // ★ 2026-12-23（ADR-514 修）：敌方协议面附带先验候选（引擎先验 top-4 中不在协议面的技名）——
    // 排在「本服/BWIKI/引擎面/常见配装」之后，只作兜底候选，不压前面的来源。
    for (const rawName of s.enemy.priorSkillNames ?? []) {
      const nm = canonSkillName(rawName);
      if (!nm || seen.has(nm) || isPlaceholderSkillName(nm) || isMorphReplaced(nm, activeRandomOf(s.enemy))) continue;
      seen.add(nm);
      usageCells.push(bareCell(nm, 'unknown', 'prior', '使用率先验（推断）'));
    }
    if (usageCells.length === 0 && observed.length === 0) {
      // 2026-11-13 局11（用户：「有 Bwiki 使用率，怎么能到图鉴」）：**不再拿图鉴学习面
      // 冒充"敌方可能携带"**。图鉴学习面 = 该宠可学的全部技能（40+ 条里挑 5 条），与对面
      // 真实配装无关；使用率/引擎面全缺席时唯一诚实的表达是「不知道」（L1-019）。
      usageCells.push(bareCell('配置未知（无使用率数据）', 'unknown', 'prior', '无使用率数据'));
    }
    // ③ 随机候选（↻）：★ ADR-404 G+H 起由主窗装配（`s.enemy.randomSkill`，见 ①b）——浮窗不再
    //    自己按名字推候选：旧路径只会出「候选名」，没有图鉴学习面、没有伤害预估，也没法按
    //    「对所选精灵的威胁」排序；复写池在浮窗侧恒空。现统一走主窗 `assistantSkillStrip`。
    // ④ 威胁候选（!）：usageSkillFaces 候选 = 高威力攻击≤2 + 防御≤1（三页重构「威胁组
    //    必须保 ≥1 防御」的数据源已内建）。
    for (const k of keys) {
      const candidates = s.protocol?.candidateSkillsBySide?.enemy?.[k] ?? [];
      for (const cand of candidates) {
        const nm = canonSkillName(cand.name);
        if (seen.has(nm)) continue;
        seen.add(nm);
        threatCells.push({
          ...bareCell(nm, 'threat', 'prior', '威胁候选'),
          type: cand.type ?? '',
          // ★ ADR-367：能耗未知不带键（旧实现 ?? 0 冒充已知 ⇒ 实机满屏「0」徽章）。
          ...(typeof cand.energyCost === 'number' ? { energyCost: cand.energyCost } : {}),
        });
      }
    }
    // ⑤ 愿力冲击（★ ADR-404 G+H：紧随携带面，第 5 格；任何敌方出战精灵恒占一格——真愿力面
    //    优先，否则「威胁最高」预估）。首领化队伍例外（一队一种共鸣 ⇒ 不可能带愿力强化）。
    // ★ 2026-11-20：共鸣「愿力强化」授予时带引擎预览伤害（敌方视角 evidence=prior）。
    // ★ 2026-11-21 用户裁定（ADR-377 G27-1）：本侧**出现过首领化** ⇒ 该队共鸣 =
    //   进化之力（一队一种）⇒ 不可能同时带愿力强化 ⇒ 连「未揭示」占位格都不画（余格
    //   留给随机候选；7 技精灵 k=6 时那一格只展示随机候选）。
    // ★ 2026-12-15（实机：敌方使用光合治愈后仍显示愿力冲击）：观测到敌方施放非愿力强化的
    //   共鸣魔法（et=29 角色技：光合治愈 / 进化之力等）⇒ 一队一种共鸣 ⇒ 同样排除愿力格
    //   （`wishForbidden`，ADR-313 D4）。
    if (s.enemy.hasLeaderForm !== true && s.enemy.wishForbidden !== true) {
      const enWish = s.enemy.wishStrike;
      // ★ CORR-RECOG-065 §4 的「用满 2 次」**不适用于敌方**：敌方共鸣次数在引擎里是推断值
      //（`0x130c` 仅我方 ack；按愿力冲击施放计数会被迪莫四特性整场替换首技混淆）⇒ 拿推断
      // 值隐藏敌方格子 = 近似当真值（L1-019）。敌方只在「有真愿力面」时画；用满判定待协议
      // 侧证据（登记在 V-WIN-078 备注）。
      if (enWish) {
        const wPct = enWish.hpPct ?? 0;
        extraCells.push({
          key: `wish|${enWish.name}`,
          name: enWish.name,
          iconKey: enWish.name,
          type: enWish.type,
          category: 'attack',
          marker: 'extra',
          // ★ ADR-377 G27-6：同我方——有真愿力面时技能格追加该格（占位「未揭示」格不标，
          // 避免在板行之外凭空多一格无数据占位）。
          isWishStrike: true,
          evidence: 'prior',
          sourceText: '共鸣·愿力强化（引擎预估）',
          damage: (enWish.damage ?? 0) > 0 || wPct > 0
            ? {
                typical: enWish.damage ?? 0,
                pct: wPct,
                ...(typeof enWish.hpPctMin === 'number' && typeof enWish.hpPctMax === 'number'
                  && enWish.hpPctMin > 0 && enWish.hpPctMax > 0
                  ? { pctMin: enWish.hpPctMin, pctMax: enWish.hpPctMax }
                  : {}),
                // ADR-404 B：敌方愿力同理——默认呈现应对成功值（威胁按保守算）。
                ...counterDamageKey(
                  { ...enWish, counterCapable: true },
                  { typical: enWish.damage ?? 0, pct: wPct },
                ),
              }
            : undefined,
        });
      } else {
        // ★ ADR-404 G+H（用户 2026-11-25：「任何敌方出战精灵都恒占一格」）：未观测到真愿力面时
        //   不再只放「未揭示」占位——敌方血脉游戏内不可见，主窗对全属性各算一遍取**威胁最高**
        //   （对当前选中的我方精灵，默认应对成功伤害），并带回属性供标注；算不出时如实写原因。
        const threat = s.enemy.wishThreat;
        const threatCell = threat ? wishThreatCell(threat, elementLabelOf) : null;
        if (threatCell) {
          extraCells.push(threatCell);
        } else if (!threat) {
          // 旧载荷 / 精灵位未知：保留占位（不编数字）。
          extraCells.push(wishCell('愿力冲击（共鸣·未揭示）'));
        } else {
          extraCells.push(
            wishCell(
              threat.state === 'not_granted'
                ? '愿力冲击（该精灵不授予：首领血脉 / 不可战）'
                : '愿力冲击（暂不可算：演算引擎未就绪）',
            ),
          );
        }
      }
    }
    const { slots, collapsed } = composeSkillSlots({
      observed,
      usage: usageCells,
      random: randomCells,
      threat: threatCells,
      extra: extraCells,
      // ★ 2026-11-21 用户裁定（ADR-377 G27-1）：常规精灵上限 4 技；首领化 7 技（全展）。
      // 「面完整」后余格口径由 composeSkillSlots 单点裁定（不再补使用率/威胁参考）。
      maxSkills: s.enemy.activeIsLeaderForm === true ? 7 : 4,
    });
    const cells = slots.map((x) => x.item);
    if (collapsed.length > 0) {
      // ★ ADR-367：折叠格中性渲染（旧实现走 bareCell ⇒ 显「愿力/变化/0」三处假数据）。
      cells.push(collapsedCell(collapsed.length, '额外/候选折叠（点开查看）'));
    }
    return markMorphCells('enemy', s.enemy.activeName, cells).slice(0, 7);
  })();
  // ADR-452 S4（G-Stale）：派生值相对当前 P 快照过期 ⇒ 不当当前值传给页面（诚实空态）。
  const freshQuickDamage = (side: 'my' | 'enemy') => {
    const meta = s.derived?.fields?.[`quickDamage.${side}`];
    if (meta?.stale) return undefined;
    return side === 'my' ? s.my.quickDamage : s.enemy.quickDamage;
  };
  return {
    turn: s.turn ?? 0,
    weather: (s.weather as InferencePageModel['weather']) || 'none',
    // ADR-456 P0：本回合末状态结算（双方在场精灵；受方取对侧）。
    ...(s.statusSettlement ? { statusSettlement: s.statusSettlement } : {}),
    // ADR-452 D10：先手规则由 Rust 规则内核产出（UI 不再自判天气反转；缺省 = unknown）。
    firstMoveRule: s.firstMoveRule ?? 'unknown',
    // ★ ADR-450 D2：阵亡强制换人窗口（焦点联动数据源；缺省 = 无窗口）。
    ...(s.forcedSwitch ? { forcedSwitch: s.forcedSwitch } : {}),
    mySide: {
      pets: withSupplyPets(withOutsideRosterPet(s.my, s.my.roster.map((r, i) => toPet(r, i, 'my', s.my.activeName, mySpeeds.get(r.name), undefined, s.my.activeSpeciesName, s.my.activeSlot))), s.my),
      // ★ 2026-11-28：出战槽（协议真值；-1/缺省 = 未判定 ⇒ 页内按 onField 回落）。
      ...(typeof s.my.activeSlot === 'number' && s.my.activeSlot >= 0 ? { activeSlot: s.my.activeSlot } : {}),
      ...(freshQuickDamage('my') ? { quickDamage: freshQuickDamage('my') } : {}),
      devotions: s.my.devotions,
      ...(s.my.devotionRelevant ? { devotionRelevant: true, devotionSource: s.my.devotionSource ?? null } : {}),
    },
    enemySide: {
      pets: withSupplyPets(withOutsideRosterPet(s.enemy, s.enemy.roster.map((r, i) =>
        toPet(
          r,
          i,
          'enemy',
          s.enemy.activeName,
          enSpeeds.get(r.name),
          // 局2 #8：敌方推算接线——belief 按 name（图鉴物种键）匹配，形态名兜底。
          (s.enemy.beliefsBySlot ?? []).find(
            (b) => b && (b.name === r.name || b.name === r.form),
          ) ?? undefined,
          s.enemy.activeSpeciesName,
          s.enemy.activeSlot,
        ),
      )), s.enemy),
      ...(typeof s.enemy.activeSlot === 'number' && s.enemy.activeSlot >= 0 ? { activeSlot: s.enemy.activeSlot } : {}),
      ...(freshQuickDamage('enemy') ? { quickDamage: freshQuickDamage('enemy') } : {}),
      devotions: s.enemy.devotions,
      ...(s.enemy.devotionRelevant
        ? { devotionRelevant: true, devotionSource: s.enemy.devotionSource ?? null }
        : {}),
    },
    mySkills,
    enemySkills,
    // ★ ADR-404 G+H：随机技格数据（点击随机格弹候选二级卡）与奉献消费方规则——均由主窗装配。
    myRandomSkill: s.my.randomSkill ?? null,
    enemyRandomSkill: s.enemy.randomSkill ?? null,
    devotionConsumers: s.devotionConsumers ?? null,
    // ★ 2026-11-26：选中对的逐技预估（板行同序；页内按回显槽位闸门消费）。
    mySelectionPreview: s.my.selectionPreview ?? null,
    enemySelectionPreview: s.enemy.selectionPreview ?? null,
    // ★ ADR-404 G+H：主窗回显「技能条附加数据按哪个槽算的」（null = 跟随场上），页内做一致性校验。
    stripFocusSlot: {
      my: s.my.stripFocusSlot ?? null,
      enemy: s.enemy.stripFocusSlot ?? null,
    },
    // ★ 2026-11-26：视角自动跟随（缺省 = 开，与设置页默认一致）。
    focusAutoFollow: s.focusAutoFollow !== false,
    // ★ ADR-363：每槽技能面来源（板行证据分级；carried/pool=确认，其余=推断）。
    panelSkillsKind: s.panelSkillsKind,
    // ★ ADR-379（局27 G27-3）：**协议面名**（ADR-370 锚定后的面）——板行逐行判证据。
    // 只认 `skillsSource='protocol'` 的面：引擎面/先验面不是协议证据（L1-019），给定空
    //（空 ⇒ 回落 panelSkillsKind/旧口径，不改变既有行为）。
    skillFaceNames: {
      my: s.my.skillsSource === 'protocol' ? (s.my.skills ?? []).map((x) => x.name) : [],
      enemy: s.enemy.skillsSource === 'protocol' ? (s.enemy.skills ?? []).map((x) => x.name) : [],
    },
    // ADR-316 D3：受击威胁条（Rust 单点直出；已排序截断，UI 只渲染）。
    threatRows: s.supervision?.threatTable ?? [],
    // ADR-316 D4：号位/传动板按侧分组（点头像开二级窗；缺失即不画该段）。
    // ★ ADR-377 G27-2：变形槽行标注来源（该行 = 借用/复写/取念本回合随机到的队友技）——
    // 号位板此前把随机结果当普通携带技写「已携带」，用户读作串宠（深蓝鲸→毒囊）。
    skillBoards: (() => {
      const annotate = (
        side: 'my' | 'enemy',
        boards: Record<string, SkillBoardView> | undefined,
      ): Record<string, SkillBoardView> => {
        const out: Record<string, SkillBoardView> = {};
        for (const [slot, b] of Object.entries(boards ?? {})) {
          const info = getProtocolMorphSlotInfo(side, b?.petName ?? '');
          if (!info?.rollName) {
            out[slot] = b;
            continue;
          }
          const rollKey = canonSkillName(info.rollName);
          out[slot] = {
            ...b,
            skills: (b.skills ?? []).map((sk) =>
              canonSkillName(sk.name) === rollKey
                ? { ...sk, morphTag: info.morphName }
                : sk,
            ),
          };
        }
        return out;
      };
      return {
        my: annotate('my', s.skillBoards?.my),
        enemy: annotate('enemy', s.skillBoards?.enemy),
      };
    })(),
    // ADR-383：替补入场预估（DTO 直出；浮窗只透传，不重算）。
    benchEntryPreviews: s.benchEntryPreviews ?? undefined,
  };
}

export interface BattleStateView {  turn: number | null;
  /** ★ ADR-363：每槽技能面来源（槽 1..6 字符串键——DTO JSON 轮转后键恒为字符串）。 */
  panelSkillsKind?: { my?: Record<string, string>; enemy?: Record<string, string> };
  weather: string;
  /**
   * ADR-456 P0：双方在场精灵的本回合末状态结算（主窗 Rust 单点算好随 DTO 下发）。
   * 键 = 精灵所属侧；B 面板每列取**受方**对侧。缺省 = 旧 DTO/无会话（显示不可用）。
   */
  statusSettlement?: { my: StatusSettlementView | null; enemy: StatusSettlementView | null };
  /** ADR-452 S4 / D10：先手规则（主窗按 Rust 规则内核算；缺省 = 旧 DTO ⇒ unknown）。 */
  firstMoveRule?: 'normal' | 'reversed' | 'unknown';
  /** ADR-452 S4：E 层派生块（每字段 provenance/basedOn/stale；缺省 = 旧 DTO）。 */
  derived?: DerivedState;
  phase: string;
  /** RM-LINEUP-007 B：我方剧本计划线（主窗 Rust 计算；缺省 = 无剧本/旧 DTO）。 */
  planLine?: TeamPlanLineView | null;
  /** RM-AI-031 呈现路：确定性重规划建议（wasm replanAdvice 透传；缺省/无触发 ⇒ 不渲染）。 */
  planReplanAdvice?: import('../lib/assistantBattleMirror').PlanReplanAdviceView | null;
  /**
   * ADR-244 D3/D5：阵亡/脱离补位窗口（双源取先到）。
   * 缺省/undefined = 无窗口；`null` 同义。候选与估值来自 wasm，前端只渲染。
   */
  /** ADR-244 D4②：牺牲计划（换 A 送掉 → 强制阵亡接 B）。 */
  sacrificePlans?: Array<{ sacrifice: string; successor: string; winRate: number }> | null;
  forcedSwitch?: {
    active: boolean;
    deadPet: string;
    source: 'engine' | 'protocol' | 'both';
    rankSource: 'value_net' | 'unranked' | 'pending';
    note: string;
    candidates: Array<{ pet: string; petIndex: number; hpPct: number; speed: number; winRate: number | null }>;
    /** 2026-12-24：faint=阵亡补位 / detach=技能脱离强制换人（风隐等）。 */
    kind?: 'faint' | 'detach' | 'force';
    reason?: string;
    bothSides?: boolean;
    enemyCandidates?: Array<{ pet: string; petIndex: number; hpPct: number; speed: number; winRate: number | null }>;
  } | null;
  /**
   * 2026-10-20（实机「结算后点球出现战斗面板」）：主窗会话相位是否处于真对局
   * （battle/result）。false ⇒ 战斗卡不可见（点球重开但未进对局时不得复活假面板）。
   * 旧载荷缺省 true（本地对局页/旧版本兼容）。
   */
  battleLive?: boolean;
  /**
   * ADR-223 H-P0：合成态预览标记（**仅 dev 构建**的 `/hud-preview` 会置 true）。
   * 用途：让预览载荷绕过 F-84「显示会话」渲染闸（闸的本意是防真实数据自行开视图，
   * 而预览是开发者显式动作）。生产构建里该键无消费者（`import.meta.env.DEV` 才判）。
   */
  preview?: boolean;
  /**
   * ADR-221 D2（2026-10-29）：显示层模式三态。`spectate`/`unknown` = 观战简化面板
   * （只开验证面两段 + 侧别标签换「观战目标方/对手方」）；旧载荷缺省 undefined
   * ⇒ 按 participate 兼容（行为不变）。
   */
  viewMode?: 'unknown' | 'participate' | 'spectate';
  /** ADR-221 D2：手动锁定态（高亮「我在打/我在看」；null = 自动）。 */
  viewModeOverride?: 'unknown' | 'participate' | 'spectate' | null;
  /** ★ 2026-11-26：推断页视角自动跟随（缺省/true = 换人回到场上；false = 保持点选）。 */
  focusAutoFollow?: boolean;
  my: SideView;
  enemy: SideView;
  /** ADR-206 B4：速度线页 DTO（槽序配对 + 引擎区间）；null = 无数据。 */
  speedPage?: { dreamland: boolean; rows: SpeedRow[] } | null;
  /** ADR-206 D4/B5：E4 敌方动作价值表（我方视角胜率 + 最优应对）。 */
  enemyActionValues?: {
    enemy_actions: Array<{
      action_id: string;
      label: string;
      my_win_rate: number;
      best_response_label: string;
    }>;
  } | null;
  /**
   * ADR-257 D1：逐只协议携带面（`PetData.f12 is_equipped`）。技能区**最高优先级**；
   * 缺省/空 = 帧内无该字段（回落动态栏/簇面/配置/使用率/学习面，逐级标注）。
   */
  carriedSkillsByPetBySide?: {
    my: Record<string, Array<{ id: number; name: string; type: string; power: number; energyCost: number }>>;
    enemy: Record<string, Array<{ id: number; name: string; type: string; power: number; energyCost: number }>>;
  } | null;
  /** ★ ADR-404 G+H：引擎导出的「受奉献加成技能」规则（旧载荷 ⇒ undefined = 不做奉献标注）。 */
  devotionConsumers?: DevotionConsumerRule[] | null;
  /**
   * ADR-257 D3：引擎合法动作全集（只读投影，与 FFI `battle_legal_actions_json` 同名同义）。
   * 面板按 CORR-UI-020 分阶段（共鸣/换人/技能/等待）呈现，不做完整序列排序。
   */
  legalActions?: {
    my: Array<{
      action_id: string;
      label: string;
      energy_cost: number;
      note: string | null;
      is_forced_switch: boolean;
      affordable: boolean;
      /** ADR-263：该侧技能面是否真值面（缺键 = 旧引擎，按已校准处理）。 */
      skill_face_calibrated?: boolean;
    }>;
    enemy: Array<{
      action_id: string;
      label: string;
      energy_cost: number;
      note: string | null;
      is_forced_switch: boolean;
      affordable: boolean;
      skill_face_calibrated?: boolean;
    }>;
  } | null;
  staticInfo: {
    buildInferences: string[];
    /** V42e：`speed` = 已知速度（0 = 未知）；未知时 `speedMin/Max` = 图鉴/信念区间。 */
    speedLine: Array<{ name: string; speed: number; isEnemy: boolean; speedMin?: number; speedMax?: number; speedSource?: 'exact' | 'dex' | 'belief'; /** RM-UI-030：协议形态名。 */ form?: string }>;
    bestPlay: string;
  };
  advice: { thinking: boolean; summary: string; bestAction: string; myWinRate: number | null; myWinRateDelta: number | null; alternatives: Array<{ name: string; winRate: number | null }>; actionValues: Array<{ name: string; winRate: number | null; delta: number | null; actionId: string | null; visits: number | null; sufficiency: 'insufficient' | 'normal' | 'high_confidence' | null }>; longTermWinRate: number | null; state: 'ok' | 'unavailable'; enemyPrediction: string; tendency: string; risk: string; annotations: string[]; degraded: boolean; degradedReason: 'misalign' | 'skill_sync' | 'skill_uncalibrated' | null; unavailableReason: 'skill_face_uncalibrated' | 'engine_desync' | 'state_incomplete' | 'decision_point_mismatch' | 'decision_point_unknown' | 'capability_unsupported' | null; winRateUncalibrated: boolean; /** ADR-460 D4：Rust 判定结果映射（TS 不自判）。 */ bestActionId: string | null; bestActionLabel: string; searchStatus: 'running' | 'finished'; sufficiency: 'insufficient' | 'sufficient' | 'converged' | null; recommendationReady: boolean; /** ADR-474 D2：载荷带 `recommendation_ready` 键（旧载荷 false）。 */ readinessKnown: boolean; simulations: number | null; rootVisits: number | null; tieBreakApplied: boolean; tieBreakNote: string | null; minVisitsForRate: number | null; sufficientSims: number | null; /** ADR-460 D7：本建议对应的决策点回合（审计用；缺省 = 未知）。 */ decisionTurn?: number | null; /** ADR-460 D1.5/D7：决策点事件序号（审计去重键）。 */ decisionSeq?: number };
  /**
   * ★ ADR-423 D2：能力矩阵（模式 × 功能可用性 + **一句结论**）。
   *
   * 浮窗只渲染 `conclusionText`（文案由装配端单点生成，浮窗不做映射）；`rows` 供诊断页/
   * 机判读取。缺省 = 旧载荷/未采（按「未知」处理，不冒充全部可用）。
   */
  capability?: {
    mode: string;
    conclusion: string;
    conclusionText?: string;
    rows: Array<{ feature: string; status: 'available' | 'conditional' | 'unsupported' }>;
    facts?: Record<string, unknown>;
  } | null;
  confirmAvailable: boolean;
  finished: boolean;
  winner: number | null;
  /** B1-4 溯源（D-06 混源收敛）：本显示值是否消费了协议真值（缺省 false，见 assistantProtocolSeam 契约） */
  truth_used: boolean;
  /** B1-4 溯源：显示值来源三态（缺省 'vision'）；仅用于标注，不参与显示值选择 */
  display_source: DisplaySource;
  /** NEW-1 对局动态：最近完成回合的横幅事件（poller 推进点回填；null = 本局尚无完成回合） */
  turnEcho: { turn: number | null; actions: Array<{ side: string; kind: string; text: string }> } | null;
  /**
   * F-78（2026-10-11 实机验收根修）：协议回合真值块——**主窗权威**（随战斗卡 DTO 捎带）。
   * 回合头/操作区自此只读本块，不再读本 webview 的 protocolTruthFeed 实例（其回合机在
   * 浮窗无 wasm ⇒ 实机「回合恒 0」；决策单源 = 主窗 Rust round_assembly）。
   * null = 旧载荷兼容（回落引擎 turn）。
   */
  protocol: {
    roundNo: number;
    /**
     * 面板数据缺口（P2.3d）：Rust `PanelSnapshot.gaps` 机读码，由主窗随 DTO 捎带。
     * 浮窗只翻译成文案，**不据此补值**（L1-019）。
     */
    panelGaps?: string[];
    /** A1：每槽技能面来源（`PanelSnapshot.skillsKind`；键=槽号字符串）。 */
    panelSkillsKind?: { my?: Record<string, string>; enemy?: Record<string, string> };
    lastAction: string | null;
    lastMagic: string | null;
    roundActions: Array<{
      side: string;
      kind: string;
      text: string;
      /** ADR-104：伤害行结构化值 / buff 行效果 id（渲染与修正交互）。 */
      damageLine?: boolean;
      damage?: number | null;
      hpAfter?: number | null;
      effectId?: number | null;
    }>;
    /** 2026-10-20（F-155）：本回合进行中动作（未收束桶；浮窗实时呈现）。 */
    roundInProgress?: {
      round: number;
      actions: Array<{
        side: string;
        kind: string;
        text: string;
        damageLine?: boolean;
        damage?: number | null;
        hpAfter?: number | null;
        effectId?: number | null;
      }>;
    };
    /**
     * 2026-10-20（F-170 补显）：最近 3 个已收束回合（含迟到补记行）。
     * 强制换人/阵亡归因可能落在**上一回合**，只读 roundActions（最后一回合）会让补记行
     * 「完全不显示」；这里给回合动态一个有限历史窗，保留行归属又可见。
     */
    recentRounds?: Array<{
      round: number;
      actions: Array<{
        side: string;
        kind: string;
        text: string;
        damageLine?: boolean;
        damage?: number | null;
        hpAfter?: number | null;
        effectId?: number | null;
      }>;
    }>;
    pending: Array<{ skillId: number; name: string }>;
    /** 用户口径 2026-10-13：能力等级状态栏（「物攻10」净层数；换人/阵亡清零，引擎规则一致）。 */
    statStages?: {
      my?: Array<{ pet: string; stat: string; value: number }>;
      enemy?: Array<{ pet: string; stat: string; value: number }>;
    };
    /** 2026-10-14 状态栏 v2（增益/减益/特性/印记/效果全族）。 */
    statusBoard?: {
      my?: Array<{ pet: string; kind: string; label: string; stacks?: number; icon?: string }>;
      enemy?: Array<{ pet: string; kind: string; label: string; stacks?: number; icon?: string }>;
    };
    /** 2026-10-15 用户口径：逐宠已知技能面（配置推算联动「点哪只看哪只」；替补宠如实功率/能耗）。 */
    skillsByPet?: Record<string, Array<{ name: string; type: string; power: number; energyCost: number }>>;
    /** 2026-10-19：按侧逐宠技能面（镜像同名隔离；技能区按侧取池）。 */
    skillsByPetBySide?: {
      my: Record<string, Array<{ name: string; type: string; power: number; energyCost: number }>>;
      enemy: Record<string, Array<{ name: string; type: string; power: number; energyCost: number }>>;
    };
    /** 2026-10-19：我方带入配置的逐宠 4 技（替补显示配置，不落图鉴学习面）。 */
    importedSkillsByPet?: Record<string, Array<{ name: string; type: string; power: number; energyCost: number }>>;
    /** 2026-10-19：进化显示名 → 旧名候选（按侧；查配置/观测/使用率时回溯旧键）。 */
    petAliasCandidatesBySide?: {
      my: Record<string, string[]>;
      enemy: Record<string, string[]>;
    };
    /** 2026-10-19：仅进化旧名（不含昵称修正；进化新增技能区只认此表）。 */
    petEvolutionAliasesBySide?: {
      my: Record<string, string[]>;
      enemy: Record<string, string[]>;
    };
    /** 2026-10-19：PVP 使用率前 4 技（配置/观测缺席时兜底）。 */
    usageSkillsBySide?: {
      my: Record<string, UsageSkillFaceView[]>;
      enemy: Record<string, UsageSkillFaceView[]>;
    };
    /** 2026-10-19：使用率剩余候选（高威胁攻击 + 防御，最多 3）。 */
    candidateSkillsBySide?: {
      my: Record<string, UsageSkillFaceView[]>;
      enemy: Record<string, UsageSkillFaceView[]>;
    };
    /** ★ 2026-12-01（ADR-441 / F2）：敌方常见配装技能名（按名单名）——作候选格呈现
     *  （「常见配装·未观测携带」）；数字来自主窗薄预估（byName）。 */
    commonSkillsBySide?: {
      enemy: Record<string, string[]>;
    };
    /**
     * ADR-206 D7 第一级：本服真实单技能携带率（`/analytics/pet-skill-usage`）。
     *
     * 只有 `sample_sufficient=true` 的精灵才会出现在这里（阈值以下不下发百分比，
     * L1-019）；键 = 精灵名，缺省 = 走 BWIKI 参考 / 学习面。
     */
    skillUsageByPet?: Record<
      string,
      { sufficient: boolean; accounts: number; entries: Array<{ skill_name: string; share: number }> }
    >;
    /** ADR-105：逐宠协议血量/能量（petCard 协议叠加——血条能量不再只读引擎）。 */
    hpByName?: Record<string, { hp: number; hpMax: number }>;
    energyByName?: Record<string, number>;
    /** 2026-10-18：按侧血/能（镜像局同名隔离——两侧各取各的，禁合并表）。 */
    hpBySide?: {
      my: Record<string, { hp: number; hpMax: number }>;
      enemy: Record<string, { hp: number; hpMax: number }>;
    };
    energyBySide?: { my: Record<string, number>; enemy: Record<string, number> };
    /**
     * ADR-351 P3 Batch C（2026-11-17）：PanelSnapshot/v2（主窗 wasm 装配，契约 =
     * core/protocol-wire panel_truth.rs）。B2 速度行/B3 伤害折算/B5 HP 拼串/B6 回合
     * 动态/B10 焦点裁决**只消费本快照**；null/缺席（旧载荷、wasm 失败、error 形态）
     * ⇒ 消费端按 unknown 渲染（`—`/跳过），禁止回落本地推导副本（L1-016）。
     */
    panel?: PanelSnapshotView | null;
    /** B10「本拍所发钉选」回执（槽 1..=6；null = 跟随）——快照裁决采纳的守卫输入。 */
    panelFocusSent?: PanelFocusSentView | null;
    /** ★ ADR-369：战前分析（军师 tab 常驻区；主窗留存经 DTO 下发）。 */
    starterAnalysis?: {
      at: number;
      mySummary: string;
      enemySummary: string;
      recommendedSlot: number | null;
      text: string;
      dataNotes: string[];
      sections: Array<{ title: string; lines: string[] }>;
      history: Array<{ at: number; mySummary: string; enemySummary: string; recommendedSlot: number | null }>;
    } | null;
  } | null;
  /** F-51 B/C 段 · 监督台⑦回合 tab 数据（随卡捎带；缺席 = 旧载荷兼容空面板） */
  supervision?: {    fieldState?: unknown;
    rounds?: Array<{
      round: number;
      actions: Array<{
        side: string;
        kind: string;
        text: string;
        damageLine?: boolean;
        damage?: number | null;
        hpAfter?: number | null;
        effectId?: number | null;
      }>;
    }>;
    lastDiff?: string;
    /* ── 采集健康 + 受击威胁表（ADR-316：此前只在 SupervisionPanel 的 props 里声明，
       DTO 早已随卡透传；补进 DTO 类型后，推断页威胁条与诊断页不再需要宽化取值） ── */
    captureTotalFrames?: number;
    captureIface?: string;
    capturePsDrop?: number | null;
    capturePsRecv?: number | null;
    captureReason?: string;
    threatTable?: Array<{
      name: string;
      damage: number;
      min: number;
      max: number;
      hpPctMin: number;
      hpPctMax: number;
      koTurns: number | null;
    }>;
  } | null;
  /** 2026-10-19：两侧 6 槽号位/传动面板（键=名单槽位；缺省=旧载荷/无引擎）。 */
  skillBoards?: {
    my: Record<string, SkillBoardView>;
    enemy: Record<string, SkillBoardView>;
  } | null;
  /** ADR-383：替补入场预估（键=名单槽位；仅 bench + changed 渲染）。 */
  benchEntryPreviews?: BenchEntryPreviews | null;
  raw: string;
}

function emptySide(): SideView {
  return {
    activeName: '', activeForm: '', hp: 0, hpMax: 0, hpPct: 0, hpSource: 'engine', skills: [], aliveCount: null,
    pinnedSkills: [], switchPetIndices: [], switchPetNames: [], resonanceMagicName: null,
    canUseResonance: false, roster: [],
  };
}

function sideFromJson(obj: Record<string, unknown> | undefined): SideView {
  const base = emptySide();
  if (!obj) return base;
  const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const numArr = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : []);
  const priorSkillNames = strArr(obj.priorSkillNames);
  const skills: SkillView[] = (Array.isArray(obj.skills) ? obj.skills : [])
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
    .map((s) => ({
      index: typeof s.index === 'number' ? s.index : 0,
      name: typeof s.name === 'string' ? s.name : '',
      type: typeof s.type === 'string' ? s.type : 'normal',
      mostLikely: typeof s.mostLikely === 'number' ? s.mostLikely : 0,
      min: typeof s.min === 'number' ? s.min : 0,
      max: typeof s.max === 'number' ? s.max : 0,
      hpPct: typeof s.hpPct === 'number' ? s.hpPct : 0,
      selected: s.selected === true,
      power: typeof s.power === 'number' ? s.power : 0,
      ...(typeof s.effectivePower === 'number' ? { effectivePower: s.effectivePower } : {}),
      ...(typeof s.powerDelta === 'number' && s.powerDelta !== 0 ? { powerDelta: s.powerDelta } : {}),
      ...(typeof s.category === 'string' ? { category: s.category } : {}),
      energyCost: typeof s.energyCost === 'number' ? s.energyCost : 0,
      fixed: s.fixed === true,
      // 2026-10-19：本技能应对成功伤害（可能结果；引擎 preview counter_*）。
      ...(typeof s.counterDamage === 'number' ? { counterDamage: s.counterDamage } : {}),
      ...(typeof s.counterHpPct === 'number' ? { counterHpPct: s.counterHpPct } : {}),
      ...(typeof s.counterHpPctMin === 'number' ? { counterHpPctMin: s.counterHpPctMin } : {}),
      ...(typeof s.counterHpPctMax === 'number' ? { counterHpPctMax: s.counterHpPctMax } : {}),
      ...(s.counterCapable === true ? { counterCapable: true } : {}),
      ...(s.counter && typeof s.counter === 'object' ? { counter: s.counter as CounterPreview } : {}),
      ...(s.counterFixed && typeof s.counterFixed === 'object'
        ? { counterFixed: s.counterFixed as CounterPreview }
        : {}),
      ...(s.starfall && typeof s.starfall === 'object'
        ? { starfall: s.starfall as import('../lib/starfallCell').SkillCellStarfall }
        : {}),
      ...(s.counterStarfall && typeof s.counterStarfall === 'object'
        ? { counterStarfall: s.counterStarfall as import('../lib/starfallCell').SkillCellStarfall }
        : {}),
    }));
  const statNum = (v: unknown): number => (typeof v === 'number' ? v : 0);
  const engineStatsRaw = obj.engineStats && typeof obj.engineStats === 'object'
    ? (obj.engineStats as Record<string, unknown>)
    : null;
  // 2026-10-31：愿力冲击决策期技能面（镜像新增可选键 wishStrike；旧载荷无该键 ⇒ null）。
  // ★ 2026-11-20（用户裁定「愿力冲击没有呈现伤害预估」定因）：旧解析**只抄了
  // name/type/power/energyCost/usable**，把镜像已携带的伤害字段（hpPct/区间/绝对值）
  // 整段丢弃 ⇒ 愿力格恒无伤害。现全量透传（含 damage 绝对值）。
  const wishRaw = (obj as { wishStrike?: unknown }).wishStrike;
  const wishStrike = (() => {
    if (!wishRaw || typeof wishRaw !== 'object') return null;
    const w = wishRaw as Record<string, unknown>;
    if (typeof w.name !== 'string' || !w.name) return null;
    return {
      name: w.name,
      type: typeof w.type === 'string' ? w.type : 'normal',
      power: typeof w.power === 'number' ? w.power : 0,
      energyCost: typeof w.energyCost === 'number' ? w.energyCost : 0,
      usable: w.usable === true,
      ...(typeof w.hpPct === 'number' ? { hpPct: w.hpPct } : {}),
      ...(typeof w.hpPctMin === 'number' ? { hpPctMin: w.hpPctMin } : {}),
      ...(typeof w.hpPctMax === 'number' ? { hpPctMax: w.hpPctMax } : {}),
      ...(typeof w.damage === 'number' ? { damage: w.damage } : {}),
      ...(typeof w.counterDamage === 'number' ? { counterDamage: w.counterDamage } : {}),
      ...(typeof w.counterHpPct === 'number' ? { counterHpPct: w.counterHpPct } : {}),
      ...(typeof w.counterHpPctMin === 'number' ? { counterHpPctMin: w.counterHpPctMin } : {}),
      ...(typeof w.counterHpPctMax === 'number' ? { counterHpPctMax: w.counterHpPctMax } : {}),
      // ★ CORR-RECOG-065 §4：共鸣剩余次数（=0 ⇒ 该格不画；缺省 = 旧载荷按仍可能）。
      ...(typeof w.usesLeft === 'number' ? { usesLeft: w.usesLeft } : {}),
      // ★ ADR-451 修正：共鸣冷却 >0 ⇒ 愿力格灰显（与普通技能同口径：只灰真在冷却的）。
      ...(typeof w.cooldown === 'number' && w.cooldown > 0 ? { cooldown: w.cooldown } : {}),
    };
  })();
  return {
    activeName: typeof obj.activeName === 'string' ? obj.activeName : '',
    activeForm: typeof obj.activeForm === 'string' ? obj.activeForm : '',
    // ★ 2026-11-28：出战槽（协议真值）——推断页跟随换人/取当前对不再靠名字匹配。
    ...(typeof obj.activeSlot === 'number' && obj.activeSlot >= 0
      ? { activeSlot: obj.activeSlot }
      : {}),
    // ★ ADR-423 P0.5：薄预估透传（键/形状校验后原样携带；页面按 skillId 取）。
    ...(obj.quickDamage && typeof obj.quickDamage === 'object'
      ? { quickDamage: obj.quickDamage as SideView['quickDamage'] }
      : {}),
    // ★ ADR-364：物种桥透传（主窗解析；浮窗按它与 roster.speciesName 对齐「同一只」）。
    ...(typeof obj.activeSpeciesName === 'string' && obj.activeSpeciesName
      ? { activeSpeciesName: obj.activeSpeciesName }
      : {}),
    // ★ ADR-377 G27-1（2026-11-21）：首领化形态标记（7 技上限 + 该侧无愿力格）透传。
    ...(obj.activeIsLeaderForm === true ? { activeIsLeaderForm: true } : {}),
    ...(obj.hasLeaderForm === true ? { hasLeaderForm: true } : {}),
    // ★ 2026-12-15：观测到非愿力强化的共鸣施放 ⇒ 愿力格不画（透传主窗字段）。
    ...(obj.wishForbidden === true ? { wishForbidden: true } : {}),
    // ★ ADR-367：供给区归属者（机幕方舟）阵亡标记透传。
    ...(obj.supplyOwnerFainted === true ? { supplyOwnerFainted: true } : {}),
    ...(obj.activeGuess === true ? { activeGuess: true } : {}),
    ...(obj.activeUnconfirmed === true ? { activeUnconfirmed: true } : {}),
    ...(obj.skillsVisual === true ? { skillsVisual: true } : {}),
    ...(typeof obj.engineActiveName === 'string' && obj.engineActiveName
      ? { engineActiveName: obj.engineActiveName }
      : {}),
    ...(typeof obj.moeStacks === 'number' && obj.moeStacks > 0 ? { moeStacks: obj.moeStacks } : {}),
    ...(typeof obj.costReduction === 'number' && obj.costReduction > 0
      ? { costReduction: obj.costReduction }
      : {}),
    ...(typeof obj.permanentCostReduction === 'number' && obj.permanentCostReduction > 0
      ? { permanentCostReduction: obj.permanentCostReduction }
      : {}),
    ...(engineStatsRaw
      ? {
          engineStats: {
            hp: statNum(engineStatsRaw.hp),
            attack: statNum(engineStatsRaw.attack),
            magic_attack: statNum(engineStatsRaw.magic_attack),
            defense: statNum(engineStatsRaw.defense),
            magic_defense: statNum(engineStatsRaw.magic_defense),
            speed: statNum(engineStatsRaw.speed),
          },
        }
      : {}),
    hp: typeof obj.hp === 'number' ? obj.hp : 0,
    hpMax: typeof obj.hpMax === 'number' ? obj.hpMax : 0,
    hpPct: typeof obj.hpPct === 'number' ? obj.hpPct : 0,
    // ADR-390：队伍级奉献累计（只保留正数；旧载荷无该键 ⇒ undefined）。
    ...(obj.devotions && typeof obj.devotions === 'object'
      ? {
          devotions: Object.fromEntries(
            Object.entries(obj.devotions as Record<string, unknown>)
              .filter(([, v]) => typeof v === 'number' && (v as number) > 0)
              .map(([k, v]) => [k, v as number]),
          ),
        }
      : {}),
    // ADR-404 D：该侧是否与奉献相关（主窗镜像判定；只发 positive）。
    ...(obj.devotionRelevant === true ? { devotionRelevant: true } : {}),
    ...(typeof obj.devotionSource === 'string' && obj.devotionSource ? { devotionSource: obj.devotionSource } : {}),
    roster: Array.isArray(obj.roster)
      ? (obj.roster as Array<{ name?: unknown; fainted?: unknown; form?: unknown; speciesName?: unknown; natureName?: unknown; ivText?: unknown; level?: unknown }>)
          .filter((r) => typeof r?.name === 'string')
          .map((r) => ({
            name: String(r.name),
            fainted: r.fainted === true,
            // ★ ADR-340/ADR-350 C：战斗内当前等级（f91/引擎）；缺值不补键（角标显 —）。
            ...(typeof r.level === 'number' && r.level > 0 ? { level: r.level } : {}),
            // ★ ADR-364：物种桥透传（昵称/形态名 → 图鉴物种名；主窗解析）。
            ...(typeof r.speciesName === 'string' && r.speciesName ? { speciesName: r.speciesName } : {}),
            // V42：协议形态名（0x132c confId → 图鉴 form；空 = 无名，不渲染括号）
            ...(typeof r.form === 'string' && r.form ? { form: r.form } : {}),
            // ADR-223 P1-2：HUD 左块「性格/个体」行（此前类型里声明了但解析时丢弃 ⇒ 恒不渲染）
            ...(typeof r.natureName === 'string' && r.natureName ? { natureName: r.natureName } : {}),
            ...(typeof r.ivText === 'string' && r.ivText ? { ivText: r.ivText } : {}),
          }))
      : [],
    hpSource: typeof obj.hpSource === 'string' ? obj.hpSource : 'engine',
    // P2.3b：置信度不再在边界丢弃（0/缺省 = 不显示百分比，保持既有观感）。
    ...(typeof obj.hpConfidence === 'number' && obj.hpConfidence > 0 && obj.hpConfidence < 1
      ? { hpConfidence: obj.hpConfidence }
      : {}),
    skills,
    skillsSource: obj.skillsSource === 'protocol' ? 'protocol' : 'engine',
    ...(priorSkillNames.length > 0 ? { priorSkillNames } : {}),
    aliveCount: typeof obj.aliveCount === 'number' ? obj.aliveCount : null,
    pinnedSkills: strArr(obj.pinnedSkills),
    switchPetIndices: numArr(obj.switchPetIndices),
    switchPetNames: strArr(obj.switchPetNames),
    resonanceMagicName: typeof obj.resonanceMagicName === 'string' ? obj.resonanceMagicName : null,
    canUseResonance: obj.canUseResonance === true,
    // 2026-10-31：愿力冲击决策期技能面（缺省 = 不渲染额外技能行）。
    wishStrike,
    // ★ ADR-404 G+H：随机技格 / 愿力「威胁最高」格（主窗针对**当前选中的精灵**装配；旧载荷无键）。
    ...(() => {
      const randomSkill = parseRandomSkill((obj as { randomSkill?: unknown }).randomSkill);
      const wishThreat = parseWishThreat((obj as { wishThreat?: unknown }).wishThreat);
      // ★ 2026-11-26：选中对的逐技预估（板行同序；旧载荷无键 ⇒ 不出现）。
      const selectionPreview = parseSelectionPreview(
        (obj as { selectionPreview?: unknown }).selectionPreview,
      );
      const rawFocus = (obj as { stripFocusSlot?: unknown }).stripFocusSlot;
      return {
        ...(randomSkill ? { randomSkill } : {}),
        ...(wishThreat ? { wishThreat } : {}),
        ...(selectionPreview ? { selectionPreview } : {}),
        ...(rawFocus !== undefined
          ? {
              stripFocusSlot:
                typeof rawFocus === 'number' && Number.isInteger(rawFocus) && rawFocus >= 0 ? rawFocus : null,
            }
          : {}),
      };
    })(),
    // 第 5 条（2026-10-13）：敌方性格/个体推算透传（旧载荷无该键 ⇒ null）。
    belief:
      obj.belief && typeof obj.belief === 'object'
        ? {
            petName: typeof (obj.belief as { petName?: unknown }).petName === 'string' ? (obj.belief as { petName: string }).petName : undefined,
            hasBelief: (obj.belief as { hasBelief?: unknown }).hasBelief === true,
            applied: typeof (obj.belief as { applied?: unknown }).applied === 'number' ? (obj.belief as { applied: number }).applied : 0,
            contradictions: typeof (obj.belief as { contradictions?: unknown }).contradictions === 'number' ? (obj.belief as { contradictions: number }).contradictions : 0,
            rejected: typeof (obj.belief as { rejected?: unknown }).rejected === 'number' ? (obj.belief as { rejected: number }).rejected : 0,
            lastReason: typeof (obj.belief as { lastReason?: unknown }).lastReason === 'string' ? (obj.belief as { lastReason: string }).lastReason : '',
            solutions: typeof (obj.belief as { solutions?: unknown }).solutions === 'number' ? (obj.belief as { solutions: number }).solutions : 0,
            extremes: ((obj.belief as { extremes?: unknown }).extremes ?? null) as { min: Record<string, number>; max: Record<string, number> } | null,
            configs: ((obj.belief as { configs?: unknown }).configs ?? null) as {
              natures: Array<{ increased: string | null; decreased: string | null }>;
              iv_ranges: Record<string, [number, number]>;
            } | null,
          }
        : null,
    // ADR-112 批：全槽位推算（chips 点选消费；旧载荷无该键 ⇒ undefined）。
    beliefsBySlot: Array.isArray((obj as { beliefsBySlot?: unknown }).beliefsBySlot)
      ? ((obj as { beliefsBySlot: unknown[] }).beliefsBySlot as Array<{
          name: string;
          hasBelief?: boolean;
          applied?: number;
          contradictions?: number;
          rejected?: number;
          lastReason?: string;
          solutions: number;
          extremes: { min: Record<string, number>; max: Record<string, number> } | null;
          configs: {
            natures: Array<{ increased: string | null; decreased: string | null }>;
            iv_ranges: Record<string, [number, number]>;
          } | null;
        } | null>)
      : undefined,
  };
}

// （ADR-351 P1：图鉴目录 useOverlayCatalog 及 CatalogSkillView/OverlayCatalog/toCatalogSkill
//  随 A 档技能区下线成为孤儿，一并删除——监督台修正候选池的技能/图鉴加载在其组件内自有调用。）

/** 钳制为 0-100 整数（血条宽度 / 百分比展示用）。 */
function pct0to100(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** ADR-112 批：性格候选渲染（increased/decreased = 属性键名；null=中性）。
 *  形如「物攻↑物防↓」/「中性」；属性键名 → 中文短标签。 */
function natureLabel(n: { increased: string | null; decreased: string | null }): string {
  const tag = (k: string | null): string =>
    k === 'hp' ? '生命' : k === 'attack' ? '物攻' : k === 'magic_attack' ? '魔攻'
    : k === 'defense' ? '物防' : k === 'magic_defense' ? '魔防' : k === 'speed' ? '速度' : '';
  const inc = tag(n.increased);
  const dec = tag(n.decreased);
  if (!inc && !dec) return '中性';
  return `${inc ? `${inc}↑` : ''}${dec ? `${dec}↓` : ''}`;
}

/**
 * 反解内部个体刻度 0..60 → **游戏/编辑器用户刻度 0~10**（7/8/9/10；UI 内部值 = ×6，
 * 见 `IvEditor` OPTIONS 与 `teamToWasm.slotIvsToStats`）。面板必须按用户刻度显示，
 * 否则会把「个体 10」显示成 60（用户口径 2026-10-18：加点值 7/8/9/10）。
 */
function ivRangeUser(range: readonly [number, number]): [number, number] {
  const toUser = (v: number): number => Math.max(0, Math.min(10, Math.round(v / 6)));
  return [toUser(range[0]), toUser(range[1])];
}

/**
 * 2026-10-18（用户口径「吸血/印记使用和对战域相同的图标，禁止自己造图标」）：
 * 直接复用 battle 页 `core/statusIcons` 的静态映射 + `assets/icons/buffs/*` 资产：
 * - 印记（湿润/龙噬/…）→ `markIconFile`
 * - 吸血 / 属性增减 / 能耗 / 连击 → `statBuffIconFile`
 * - 异常状态（Poison/Burn/…）→ `STATUS_ICON_FILE`
 * 未命中 = 文字兜底（对战页同款行为：不画自造图标）。
 */
const STATUS_DEBUG_TO_KEY: Record<string, string> = {
  Poison: 'poison',
  Burn: 'burn',
  Freeze: 'freeze',
  Parasite: 'parasite',
  Stun: 'stun',
  Paralysis: 'paralysis',
};
function EffectIcon({ label, kind, icon }: { label: string; kind: string; icon?: string }): React.ReactElement {
  // 2026-10-31：优先**官方效果帧**（按 buffId 命中，ADR-199 图集；id 未命中回落
  // 文字规则映射——45 张 buffs/ 为旧的部分接线，保留兜底）。
  const official = icon ? effectIconUrl(icon) : null;
  const statusKey = STATUS_DEBUG_TO_KEY[label];
  const file =
    (statusKey ? STATUS_ICON_FILE[statusKey] : null) ??
    (label.includes('印记') || label === '引电' ? markIconFile(label) : null) ??
    statBuffIconFile(label, kind);
  const url = official ?? (file ? statusIconUrl(file) : null);
  if (url) {
    return <img src={url} alt={label} style={{ width: 12, height: 12, objectFit: 'contain', flexShrink: 0 }} />;
  }
  // 2026-11-02 实机（用户：「呈现的是 迪莫 最好 最好的伙伴 ×1」）：旧实现无图标时把
  // `label.slice(0,2)` 当文字图标渲染（「最好的伙伴」→「最好」），与紧随其后的完整名
  // **重复**，读起来像两条。改为：无图标就不占位（标签本身已表达含义）。
  return <></>;
}

/** 血条填充百分比：我方优先由**绝对值** hp/hpMax 反推（hpMax 未知时回落 hpPct），敌方恒 hpPct。 */
function barPct(side: SideView, isMy: boolean): number {
  if (isMy && side.hpMax > 0) return pct0to100((side.hp / side.hpMax) * 100);
  return pct0to100(side.hpPct);
}

/**
 * 血量文本：我方为**绝对值**（hpMax 已知时 `hp / hpMax`，否则仅 `hp`，均未知示 `—`）；
 * 敌方为**百分比**。两侧语义不对称，禁统一加 `%` 后缀（见我方 338 被误作 338%）。
 */
function hpText(side: SideView, isMy: boolean): string {
  if (!isMy) return `${pct0to100(side.hpPct)}%`;
  if (side.hpMax > 0) return `${Math.round(side.hp)} / ${Math.round(side.hpMax)}`;
  return side.hp > 0 ? `${Math.round(side.hp)}` : '—';
}

/**
 * ADR-221 D3（2026-10-29）：观战态侧别标签治理——动作行文本由 feed 以「我方/敌方」
 * 前缀成文（数据真值不动，修正/回放不受影响），观战态在**渲染层**替换：
 * 我方 → 观战目标方（视角假设：协议 my 侧 ≡ 被观战玩家；假设证伪只改这一处映射）；
 * 敌方 → 对手方。前缀解析双词表兼容（旧行/新行都能取到精灵名与伤害段）。
 */
const SPECTATE_SIDE_LABELS: Array<[RegExp, string]> = [
  [/^我方/, '观战目标方'],
  [/^敌方/, '对手方'],
];
function relabelSpectateText(t: string): string {
  for (const [re, to] of SPECTATE_SIDE_LABELS) {
    if (re.test(t)) return t.replace(re, to);
  }
  return t;
}
/** 前缀提取（双词表：我方/敌方/观战目标方/对手方；无前缀 = ''）。 */
function sidePrefixOf(t: string): string {
  for (const p of ['观战目标方', '对手方', '我方', '敌方']) {
    if (t.startsWith(p)) return p;
  }
  return '';
}

/** B1-4：溯源三态归一化（未知/缺失 ⇒ 缺省 'vision'，不推测来源；见 L1-019 禁近似回填）。 */
function asDisplaySource(v: unknown): DisplaySource {
  return v === 'protocol' || v === 'vision+protocol' ? v : 'vision';
}

/** 从状态 JSON 提取五窗视图（参考端 DTO 为主；旧扁平镜像/扫描载荷归一化到空面板）。 */
function parseBattleState(json: string): BattleStateView {
  const fallback: BattleStateView = {
    turn: null, weather: 'none', phase: '', my: emptySide(), enemy: emptySide(),
    staticInfo: { buildInferences: [], speedLine: [], bestPlay: '' },
    advice: { thinking: false, summary: '', bestAction: '', myWinRate: null, myWinRateDelta: null, alternatives: [], actionValues: [], bestActionId: null, bestActionLabel: '', searchStatus: 'finished', sufficiency: null, recommendationReady: false, readinessKnown: false, simulations: null, rootVisits: null, tieBreakApplied: false, tieBreakNote: null, minVisitsForRate: null, sufficientSims: null, longTermWinRate: null, state: 'unavailable', enemyPrediction: '', tendency: '', risk: '', annotations: [], degraded: false, degradedReason: null, unavailableReason: null, winRateUncalibrated: false },
    confirmAvailable: false, finished: false, winner: null,
    truth_used: false, display_source: 'vision', raw: json,
    turnEcho: null,
    protocol: null,
  };
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return fallback;
  }
  if (!obj || typeof obj !== 'object') return fallback;
  const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const view: BattleStateView = { ...fallback, raw: json };
  // 参考端全量 DTO：my/enemy 为对象
  if (obj.my && typeof obj.my === 'object') {
    view.turn = num(obj.turn);
    view.weather = str(obj.weather) || 'none';
    // ADR-456 P0：状态结算块透传（主窗已解析为对象；缺省 = 旧 DTO/无会话）。
    if (obj.statusSettlement && typeof obj.statusSettlement === 'object') {
      view.statusSettlement = obj.statusSettlement as BattleStateView['statusSettlement'];
    }
    // ADR-452 S4：先手规则/派生块随 DTO 透传（旧载荷缺省 = unknown/无派生，不猜）。
    if (obj.firstMoveRule === 'normal' || obj.firstMoveRule === 'reversed' || obj.firstMoveRule === 'unknown') {
      view.firstMoveRule = obj.firstMoveRule;
    }
    if (obj.derived && typeof obj.derived === 'object') {
      view.derived = obj.derived as DerivedState;
    }
    view.phase = str(obj.phase);
    // RM-LINEUP-007 B：计划线视图（主窗 Rust 计算；缺省 = 无剧本/旧 DTO ⇒ 不渲染）
    if (obj.planLine && typeof obj.planLine === 'object') {
      view.planLine = obj.planLine as TeamPlanLineView;
    }
    // RM-AI-031 呈现路：确定性重规划建议（wasm replanAdvice 透传；旧 DTO 缺省 ⇒ 不渲染）
    if (obj.planReplanAdvice && typeof obj.planReplanAdvice === 'object') {
      const ra = obj.planReplanAdvice as Record<string, unknown>;
      if (typeof ra.detail === 'string' && ra.detail) {
        view.planReplanAdvice = ra as unknown as import('../lib/assistantBattleMirror').PlanReplanAdviceView;
      }
    }
    // 2026-12-24（风隐实机）：强制换人窗口此前解析器**从未透传**（主窗已发 DTO 的
    // `forcedSwitch`，OverlayRoot 解析时丢掉 ⇒ 阵亡/脱离补位面板永远不显示）。
    // 逐字段白名单透传：阵亡补位 + 协议脱离（风隐等）+ 双方换人时的敌方候选。
    {
      const fsRaw = obj.forcedSwitch as Record<string, unknown> | undefined;
      if (fsRaw && typeof fsRaw === 'object' && fsRaw.active === true) {
        const parseCand = (c: unknown): { pet: string; petIndex: number; hpPct: number; speed: number; winRate: number | null } | null => {
          if (!c || typeof c !== 'object') return null;
          const r = c as Record<string, unknown>;
          return {
            pet: typeof r.pet === 'string' ? r.pet : '',
            petIndex: typeof r.petIndex === 'number' ? r.petIndex : -1,
            hpPct: typeof r.hpPct === 'number' ? r.hpPct : 0,
            speed: typeof r.speed === 'number' ? r.speed : 0,
            winRate: typeof r.winRate === 'number' ? r.winRate : null,
          };
        };
        const mapCands = (v: unknown) =>
          Array.isArray(v) ? v.map(parseCand).filter((x): x is NonNullable<typeof x> => x !== null) : [];
        const kindRaw = fsRaw.kind;
        view.forcedSwitch = {
          active: true,
          deadPet: typeof fsRaw.deadPet === 'string' ? fsRaw.deadPet : '',
          source: fsRaw.source === 'both' ? 'both' : fsRaw.source === 'protocol' ? 'protocol' : 'engine',
          rankSource:
            fsRaw.rankSource === 'value_net' || fsRaw.rankSource === 'unranked'
              ? fsRaw.rankSource
              : 'pending',
          note: typeof fsRaw.note === 'string' ? fsRaw.note : '',
          candidates: mapCands(fsRaw.candidates),
          kind: kindRaw === 'detach' ? 'detach' : kindRaw === 'force' ? 'force' : 'faint',
          ...(typeof fsRaw.reason === 'string' && fsRaw.reason ? { reason: fsRaw.reason } : {}),
          ...(fsRaw.bothSides === true ? { bothSides: true } : {}),
          ...(Array.isArray(fsRaw.enemyCandidates)
            ? { enemyCandidates: mapCands(fsRaw.enemyCandidates) }
            : {}),
        };
      }
    }
    view.battleLive = obj.battleLive !== false;
    // ADR-223：合成态预览标记（**顶层**字段，仅 /hud-preview 置位；见渲染闸的 dev 旁路）
    if (obj.preview === true) view.preview = true;
    view.my = sideFromJson(obj.my as Record<string, unknown>);
    view.enemy = sideFromJson(obj.enemy as Record<string, unknown>);
    // ★ 2026-11-14 供给区：镜像顶层 supply.{my,enemy} 分发到各侧视图（789 槽数据源）。
    const supZone = obj.supply as Record<string, unknown> | undefined;
    if (supZone && typeof supZone === 'object') {
      if (Array.isArray(supZone.my)) view.my.supply = supZone.my as SideView['supply'];
      if (Array.isArray(supZone.enemy)) view.enemy.supply = supZone.enemy as SideView['supply'];
    }
    // ★ ADR-439 D4-③（2026-12-01 定因）：薄预估由主窗写在**顶层** `quickDamage.{my,enemy}`
    // （语义侧 + 引擎下标键控，`assistantBattleMirror.buildQuickDamage`），而页面按**每侧**
    // 读（`mySide.quickDamage[slot]`）⇒ 此前整条兜底零消费点。照 supply 同款分发到侧。
    const qdZone = obj.quickDamage as Record<string, unknown> | undefined;
    if (qdZone && typeof qdZone === 'object') {
      if (qdZone.my && typeof qdZone.my === 'object') {
        view.my.quickDamage = qdZone.my as SideView['quickDamage'];
      }
      if (qdZone.enemy && typeof qdZone.enemy === 'object') {
        view.enemy.quickDamage = qdZone.enemy as SideView['quickDamage'];
      }
    }
    // ★ ADR-423 D2：能力矩阵（顶层；旧载荷无该键 ⇒ null = 未知，不冒充可用）。
    if (obj.capability && typeof obj.capability === 'object') {
      const cap = obj.capability as Record<string, unknown>;
      view.capability = {
        mode: typeof cap.mode === 'string' ? cap.mode : 'unknown',
        conclusion: typeof cap.conclusion === 'string' ? cap.conclusion : 'unknown',
        ...(typeof cap.conclusionText === 'string' ? { conclusionText: cap.conclusionText } : {}),
        rows: Array.isArray(cap.rows)
          ? (cap.rows as Array<Record<string, unknown>>)
              .filter((r) => typeof r?.feature === 'string')
              .map((r) => ({
                feature: r.feature as string,
                status:
                  r.status === 'available' || r.status === 'conditional' || r.status === 'unsupported'
                    ? r.status
                    : ('conditional' as const),
              }))
          : [],
        ...(cap.facts && typeof cap.facts === 'object'
          ? { facts: cap.facts as Record<string, unknown> }
          : {}),
      };
    } else {
      view.capability = null;
    }
    // ADR-257 D1/D3：逐只携带面 + 合法动作全集（旧载荷缺省 ⇒ undefined，面板回落空态）。
    if (obj.carriedSkillsByPetBySide && typeof obj.carriedSkillsByPetBySide === 'object') {
      view.carriedSkillsByPetBySide =
        obj.carriedSkillsByPetBySide as BattleStateView['carriedSkillsByPetBySide'];
    }
    // ★ ADR-404 G+H：受奉献加成技能的规则（根字段；旧载荷 / 无该键 ⇒ undefined，技能格不标奉献）。
    if (obj.devotionConsumers !== undefined) {
      view.devotionConsumers = parseDevotionConsumers(obj.devotionConsumers);
    }
    if (obj.legalActions && typeof obj.legalActions === 'object') {
      view.legalActions = obj.legalActions as BattleStateView['legalActions'];
    }
    // NEW-1 对局动态（最近完成回合的横幅事件）
    const te = obj.turnEcho as Record<string, unknown> | undefined;
    view.turnEcho =
      te && typeof te === 'object'
        ? {
            turn: typeof te.turn === 'number' ? te.turn : null,
            actions: (Array.isArray(te.actions) ? te.actions : [])
              .filter(
                (x): x is { side: string; kind: string; text: string } =>
                  typeof x === 'object' && x !== null && typeof (x as { text?: unknown }).text === 'string',
              ),
          }
        : null;
    // F-51 B/C 段：监督台数据透传（旧载荷无该键 ⇒ undefined，面板回落空态）。
    const sup = obj.supervision as Record<string, unknown> | undefined;
    if (sup && typeof sup === 'object') {
      view.supervision = {
        fieldState: (sup.fieldState ?? null) as unknown,
        rounds: (Array.isArray(sup.rounds) ? sup.rounds : [])
          .filter(
            (
              x,
            ): x is {
              round: number;
              actions: Array<{ side: string; kind: string; text: string; t?: number; damageLine?: boolean; damage?: number | null; hpAfter?: number | null; effectId?: number | null }>;
            } =>
              typeof x === 'object' && x !== null && typeof (x as { round?: unknown }).round === 'number',
          ),
        lastDiff: typeof sup.lastDiff === 'string' ? sup.lastDiff : '',
      };
    }
    // F-78：协议回合真值块透传（主窗权威回合号/动作区；旧载荷无该键 ⇒ null 回落引擎 turn）。
    const pr = obj.protocol as Record<string, unknown> | undefined;
    if (pr && typeof pr === 'object' && typeof pr.roundNo === 'number') {
      view.protocol = {
        roundNo: pr.roundNo,
        // ADR-351 P3 Batch C：PanelSnapshot/v2 透传（缺席/error ⇒ null = unknown 渲染；
        // normalizer 在 panelSnapshot.ts 单点容错，此处零推导）。
        ...(pr.panel !== undefined ? { panel: panelFromJson(pr.panel) } : {}),
        ...(pr.panelFocusSent && typeof pr.panelFocusSent === 'object'
          ? {
              panelFocusSent: {
                my: typeof (pr.panelFocusSent as { my?: unknown }).my === 'number' ? (pr.panelFocusSent as { my: number }).my : null,
                enemy: typeof (pr.panelFocusSent as { enemy?: unknown }).enemy === 'number' ? (pr.panelFocusSent as { enemy: number }).enemy : null,
              },
            }
          : {}),
        // P2.3d：缺口码原样透传（空/缺省 = 无缺口）
        ...(Array.isArray(pr.panelGaps)
          ? { panelGaps: pr.panelGaps.filter((g): g is string => typeof g === 'string') }
          : {}),
        ...(pr.panelSkillsKind && typeof pr.panelSkillsKind === 'object'
          ? {
              panelSkillsKind: pr.panelSkillsKind as {
                my?: Record<string, string>;
                enemy?: Record<string, string>;
              },
            }
          : {}),
        // ★ ADR-369：战前分析透传（军师 tab 常驻区；主窗留存经 DTO 下发）。
        ...(() => {
          const a = (pr as Record<string, unknown>).starterAnalysis;
          if (!a || typeof a !== 'object') return {};
          const o = a as Record<string, unknown>;
          if (typeof o.text !== 'string') return {};
          const strArr = (v: unknown): string[] =>
            Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
          const sections = Array.isArray(o.sections)
            ? (o.sections as Array<Record<string, unknown>>)
                .filter((s) => s && typeof s.title === 'string')
                .map((s) => ({ title: String(s.title), lines: strArr(s.lines) }))
            : [];
          const history = Array.isArray(o.history)
            ? (o.history as Array<Record<string, unknown>>)
                .filter((h) => h && typeof h.at === 'number')
                .map((h) => ({
                  at: h.at as number,
                  mySummary: typeof h.mySummary === 'string' ? h.mySummary : '',
                  enemySummary: typeof h.enemySummary === 'string' ? h.enemySummary : '',
                  recommendedSlot: typeof h.recommendedSlot === 'number' ? h.recommendedSlot : null,
                }))
            : [];
          return {
            starterAnalysis: {
              at: typeof o.at === 'number' ? o.at : 0,
              mySummary: typeof o.mySummary === 'string' ? o.mySummary : '',
              enemySummary: typeof o.enemySummary === 'string' ? o.enemySummary : '',
              recommendedSlot: typeof o.recommendedSlot === 'number' ? o.recommendedSlot : null,
              text: o.text,
              dataNotes: strArr(o.dataNotes),
              sections,
              history,
            },
          };
        })(),
        lastAction: typeof pr.lastAction === 'string' ? pr.lastAction : null,
        lastMagic: typeof pr.lastMagic === 'string' ? pr.lastMagic : null,
        roundActions: (Array.isArray(pr.roundActions) ? pr.roundActions : [])
          .filter(
            (
              x,
            ): x is { side: string; kind: string; text: string; damageLine?: boolean; damage?: number | null; hpAfter?: number | null; effectId?: number | null } =>
              typeof x === 'object' && x !== null && typeof (x as { text?: unknown }).text === 'string',
          ),
        ...(() => {
          const ip = (pr as Record<string, unknown>).roundInProgress;
          if (!ip || typeof ip !== 'object') return {};
          const r = (ip as { round?: unknown; actions?: unknown }).round;
          const acts = (ip as { actions?: unknown }).actions;
          if (!Array.isArray(acts)) return {};
          return {
            roundInProgress: {
              round: typeof r === 'number' ? r : 0,
              actions: acts.filter(
                (x): x is { side: string; kind: string; text: string } =>
                  typeof x === 'object' && x !== null && typeof (x as { text?: unknown }).text === 'string',
              ),
            },
          };
        })(),
        ...(() => {
          const rr = (pr as Record<string, unknown>).recentRounds;
          if (!Array.isArray(rr)) return {};
          const rounds = rr
            .filter(
              (x): x is { round: number; actions: unknown[] } =>
                typeof x === 'object'
                && x !== null
                && typeof (x as { round?: unknown }).round === 'number'
                && Array.isArray((x as { actions?: unknown }).actions),
            )
            .map((x) => ({
              round: x.round,
              open: (x as { open?: unknown }).open === true,
              actions: (x.actions as unknown[]).filter(
                (a): a is { side: string; kind: string; text: string } =>
                  typeof a === 'object' && a !== null && typeof (a as { text?: unknown }).text === 'string',
              ),
            }));
          return rounds.length > 0 ? { recentRounds: rounds } : {};
        })(),
        pending: (Array.isArray(pr.pending) ? pr.pending : [])
          .filter(
            (x): x is { skillId: number; name: string } =>
              typeof x === 'object' && x !== null && typeof (x as { skillId?: unknown }).skillId === 'number',
          ),
        // 用户口径 2026-10-13：能力等级状态栏透传（旧载荷无该键 ⇒ 空态）。
        statStages: {
          my: Array.isArray((pr.statStages as Record<string, unknown> | undefined)?.my)
            ? ((pr.statStages as { my: Array<{ pet: string; stat: string; value: number }> }).my)
            : [],
          enemy: Array.isArray((pr.statStages as Record<string, unknown> | undefined)?.enemy)
            ? ((pr.statStages as { enemy: Array<{ pet: string; stat: string; value: number }> }).enemy)
            : [],
        },
        // 2026-10-14 状态栏 v2（增益/减益/特性/印记/效果全族；旧载荷无该键 ⇒ 空态回落）。
        statusBoard: {
          my: Array.isArray((pr.statusBoard as Record<string, unknown> | undefined)?.my)
            ? ((pr.statusBoard as { my: Array<{ pet: string; kind: string; label: string; stacks?: number; icon?: string }> }).my)
            : [],
          enemy: Array.isArray((pr.statusBoard as Record<string, unknown> | undefined)?.enemy)
            ? ((pr.statusBoard as { enemy: Array<{ pet: string; kind: string; label: string; stacks?: number; icon?: string }> }).enemy)
            : [],
        },
        // 2026-10-15：逐宠技能面透传（配置推算联动）。2026-10-19：按侧池（镜像同名隔离）。
        skillsByPet: ((pr.skillsByPet ?? {}) as Record<string, Array<{ name: string; type: string; power: number; energyCost: number }>>),
        skillsByPetBySide: (pr.skillsByPetBySide ?? undefined) as
          | {
              my: Record<string, Array<{ name: string; type: string; power: number; energyCost: number }>>;
              enemy: Record<string, Array<{ name: string; type: string; power: number; energyCost: number }>>;
            }
          | undefined,
        // 2026-10-19：我方带入配置技能面（替补技能区显示配置的 4 技）。
        importedSkillsByPet: (pr.importedSkillsByPet ?? undefined) as
          | Record<string, Array<{ name: string; type: string; power: number; energyCost: number }>>
          | undefined,
        petAliasCandidatesBySide: (pr.petAliasCandidatesBySide ?? undefined) as
          | { my: Record<string, string[]>; enemy: Record<string, string[]> }
          | undefined,
        petEvolutionAliasesBySide: (pr.petEvolutionAliasesBySide ?? undefined) as
          | { my: Record<string, string[]>; enemy: Record<string, string[]> }
          | undefined,
        // 2026-10-19：PVP 使用率前 4 + 剩余候选。
        usageSkillsBySide: (pr.usageSkillsBySide ?? undefined) as
          | { my: Record<string, UsageSkillFaceView[]>; enemy: Record<string, UsageSkillFaceView[]> }
          | undefined,
        candidateSkillsBySide: (pr.candidateSkillsBySide ?? undefined) as
          | { my: Record<string, UsageSkillFaceView[]>; enemy: Record<string, UsageSkillFaceView[]> }
          | undefined,
        // ★ ADR-441 / F2：敌方常见配装技能名（候选格呈现；不冒充携带面）。
        commonSkillsBySide: (pr.commonSkillsBySide ?? undefined) as
          | { enemy: Record<string, string[]> }
          | undefined,
        // ADR-105：血量/能量透传。
        hpByName: (pr.hpByName ?? {}) as Record<string, { hp: number; hpMax: number }>,
        energyByName: (pr.energyByName ?? {}) as Record<string, number>,
        // 2026-10-18：按侧血/能（同名镜像隔离）。
        hpBySide: (pr.hpBySide ?? { my: {}, enemy: {} }) as {
          my: Record<string, { hp: number; hpMax: number }>;
          enemy: Record<string, { hp: number; hpMax: number }>;
        },
        energyBySide: (pr.energyBySide ?? { my: {}, enemy: {} }) as {
          my: Record<string, number>;
          enemy: Record<string, number>;
        },
      };
    }
    const si = (obj.staticInfo ?? {}) as Record<string, unknown>;
    view.staticInfo = {
      buildInferences: (Array.isArray(si.buildInferences) ? si.buildInferences : []).filter((x): x is string => typeof x === 'string'),
      speedLine: (Array.isArray(si.speedLine) ? si.speedLine : [])
        .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')
        .map((p) => ({
          name: typeof p.name === 'string' ? p.name : '',
          speed: typeof p.speed === 'number' ? p.speed : 0,
          isEnemy: p.isEnemy === true,
          // V53 修复（2026-10-01 实锤「速度线整排 —」）：V42e 在 DTO 加了区间字段，
          // 但本解析器从未透传 ⇒ 协议卡推的 12 点区间全部被剥成「—」。补透传。
          ...(typeof p.speedMin === 'number' ? { speedMin: p.speedMin } : {}),
          ...(typeof p.speedMax === 'number' ? { speedMax: p.speedMax } : {}),
          ...(p.speedSource === 'exact' || p.speedSource === 'dex' || p.speedSource === 'belief'
            ? { speedSource: p.speedSource }
            : {}),
          // RM-UI-030：协议形态名透传（旧载荷缺席 ⇒ 不带键，渲染端回落名字链）。
          ...(typeof p.form === 'string' && p.form ? { form: p.form } : {}),
        })),
      bestPlay: typeof si.bestPlay === 'string' ? si.bestPlay : '',
    };
    // ADR-221 D2：模式三态透传（旧载荷无该键 ⇒ participate 兼容）。
    view.viewMode =
      obj.viewMode === 'spectate' || obj.viewMode === 'unknown' ? obj.viewMode : 'participate';
    view.viewModeOverride =
      obj.viewModeOverride === 'participate' || obj.viewModeOverride === 'spectate' || obj.viewModeOverride === 'unknown'
        ? obj.viewModeOverride
        : null;
    // ★ 2026-11-26：推断页视角自动跟随（旧载荷无该键 ⇒ 缺省 = 开，行为不变）。
    view.focusAutoFollow = obj.focusAutoFollow !== false;
    const ad = (obj.advice ?? {}) as Record<string, unknown>;
    view.advice = {
      thinking: ad.thinking === true,
      // ADR-460 D7：决策点回合 / 事件序号透传（旧载荷无键 ⇒ 未知，不伪造）。
      decisionTurn:
        typeof ad.decisionTurn === 'number' && Number.isFinite(ad.decisionTurn)
          ? ad.decisionTurn
          : null,
      decisionSeq:
        typeof ad.decisionSeq === 'number' && Number.isFinite(ad.decisionSeq)
          ? ad.decisionSeq
          : undefined,
      summary: typeof ad.summary === 'string' ? ad.summary : '',
      bestAction: typeof ad.bestAction === 'string' ? ad.bestAction : '',
      myWinRate:
        typeof ad.myWinRate === 'number' && Number.isFinite(ad.myWinRate) ? ad.myWinRate : null,
      winRateUncalibrated: ad.winRateUncalibrated === true,
      // ADR-460 D4：Rust 呈现判定字段（可展示性 / 平局 / 充分性）逐字段透传——漏一个就等于丢掉。
      bestActionId:
        typeof ad.bestActionId === 'string' && ad.bestActionId ? ad.bestActionId : null,
      bestActionLabel: typeof ad.bestActionLabel === 'string' ? ad.bestActionLabel : '',
      searchStatus: ad.searchStatus === 'running' ? 'running' : 'finished',
      sufficiency:
        ad.sufficiency === 'insufficient' ||
        ad.sufficiency === 'sufficient' ||
        ad.sufficiency === 'converged'
          ? ad.sufficiency
          : null,
      recommendationReady: ad.recommendationReady === true,
      // ADR-474 D2：就绪判定是否可知（旧载荷无该键 ⇒ false，保持旧行为）。
      readinessKnown: ad.readinessKnown === true,
      simulations:
        typeof ad.simulations === 'number' && Number.isFinite(ad.simulations)
          ? ad.simulations
          : null,
      rootVisits:
        typeof ad.rootVisits === 'number' && Number.isFinite(ad.rootVisits)
          ? ad.rootVisits
          : null,
      tieBreakApplied: ad.tieBreakApplied === true,
      tieBreakNote: typeof ad.tieBreakNote === 'string' ? ad.tieBreakNote : null,
      minVisitsForRate:
        typeof ad.minVisitsForRate === 'number' && Number.isFinite(ad.minVisitsForRate)
          ? ad.minVisitsForRate
          : null,
      sufficientSims:
        typeof ad.sufficientSims === 'number' && Number.isFinite(ad.sufficientSims)
          ? ad.sufficientSims
          : null,
      myWinRateDelta:
        typeof ad.myWinRateDelta === 'number' && Number.isFinite(ad.myWinRateDelta)
          ? ad.myWinRateDelta
          : null,
      // 2026-10-14 动作价值表透传（我方/敌方预估同款解析纪律——旧只透传 summary 系
      // 字段，「每个操作的价值」在载荷解析处被剥掉）。
      alternatives: Array.isArray(ad.alternatives)
        ? (ad.alternatives as Array<Record<string, unknown>>)
            .map((a) => ({
              name: typeof a.name === 'string' ? a.name : '',
              winRate:
                typeof a.winRate === 'number' && Number.isFinite(a.winRate) ? a.winRate : null,
            }))
            .filter((a) => a.name)
        : [],
      // 2026-10-14「item3 做完整」：全量动作价值 + 长期胜率 + 诚实状态透传。
      actionValues: Array.isArray(ad.actionValues)
        ? (ad.actionValues as Array<Record<string, unknown>>)
            .map((a) => ({
              name: typeof a.name === 'string' ? a.name : '',
              winRate:
                typeof a.winRate === 'number' && Number.isFinite(a.winRate) ? a.winRate : null,
              delta:
                typeof a.delta === 'number' && Number.isFinite(a.delta) ? a.delta : null,
              // ADR-460 D4：行级呈现字段（Rust 逐动作判定，旧载荷缺键 ⇒ null）。
              actionId:
                typeof a.actionId === 'string' && a.actionId ? a.actionId : null,
              visits:
                typeof a.visits === 'number' &&
                Number.isFinite(a.visits) &&
                a.visits >= 0 &&
                Number.isInteger(a.visits)
                  ? a.visits
                  : null,
              sufficiency:
                a.sufficiency === 'insufficient' ||
                a.sufficiency === 'normal' ||
                a.sufficiency === 'high_confidence'
                  ? (a.sufficiency as 'insufficient' | 'normal' | 'high_confidence')
                  : null,
            }))
            .filter((a) => a.name)
        : [],
      longTermWinRate:
        typeof ad.longTermWinRate === 'number' && Number.isFinite(ad.longTermWinRate)
          ? ad.longTermWinRate
          : null,
      state: ad.state === 'ok' ? 'ok' : 'unavailable',
      enemyPrediction: typeof ad.enemyPrediction === 'string' ? ad.enemyPrediction : '',
      tendency: typeof ad.tendency === 'string' ? ad.tendency : '',
      risk: typeof ad.risk === 'string' ? ad.risk : '',
      // ADR-122 标注层透传（Rust 直出中文事实提示）。
      annotations: Array.isArray(ad.annotations)
        ? (ad.annotations as unknown[]).filter((n): n is string => typeof n === 'string' && n.length > 0)
        : [],
      degraded: ad.degraded === true,
      // 2026-11-01（报障 #53）：降级理由透传——`skill_sync` = 技能面未落地（引擎面仍是图鉴/
      // 带入面），与「引擎错位」是两种根因，文案必须分开（否则用户以为识别又坏了）。
      degradedReason:
        ad.degraded !== true
          ? null
          : ad.degradedReason === 'skill_sync'
            ? 'skill_sync'
            : ad.degradedReason === 'skill_uncalibrated'
              ? 'skill_uncalibrated'
              : 'misalign',
      // ADR-459 D5：引擎停发原因必须端到端到达页面（旧实现 DTO 不带该键 ⇒ 五因被压成
      // 「暂无引擎建议」；原因由主窗装配层给出，未知值一律 null 不冒充）。
      unavailableReason:
        ad.unavailableReason === 'skill_face_uncalibrated' ||
        ad.unavailableReason === 'engine_desync' ||
        ad.unavailableReason === 'state_incomplete' ||
        ad.unavailableReason === 'decision_point_mismatch' ||
        ad.unavailableReason === 'decision_point_unknown' ||
        ad.unavailableReason === 'capability_unsupported'
          ? ad.unavailableReason
          : null,
    };
    // 2026-10-19：号位/传动面板透传（主窗 wasm 产出；旧载荷无该键 ⇒ undefined）。
    const sb = obj.skillBoards as { my?: unknown; enemy?: unknown } | undefined;
    if (sb && typeof sb === 'object') {
      const parseBoards = (raw: unknown): Record<string, SkillBoardView> => {
        const out: Record<string, SkillBoardView> = {};
        if (!raw || typeof raw !== 'object') return out;
        for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
          if (!val || typeof val !== 'object') continue;
          const b = val as Partial<SkillBoardView>;
          if (!Array.isArray(b.skills)) continue;
          out[key] = b as SkillBoardView;
        }
        return out;
      };
      view.skillBoards = { my: parseBoards(sb.my), enemy: parseBoards(sb.enemy) };
    }
    // ADR-206 B4/D4（2026-10-29 断链修复）：速度线页与 E4 敌方动作价值表由主窗镜像产出
    // （assistantBattleMirror 顶层键 speedPage / enemyActionValues），本解析器此前从未
    // 透传 ⇒ 三页 IA 速度线恒「未在局」、军师右列恒「暂无价值估算」（tsc 因字段可选全绿，
    // B4/B5 验收漏网）。与 skillBoards 同款宽松透传：形状不符保持 undefined（走既有空态）。
    const sp = obj.speedPage as { dreamland?: unknown; rows?: unknown } | undefined;
    if (sp && typeof sp === 'object' && Array.isArray(sp.rows)) {
      view.speedPage = {
        dreamland: sp.dreamland === true,
        rows: (sp.rows as unknown[])
          .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
          .map((r, i) => ({
            myIdx: typeof r.myIdx === 'number' ? r.myIdx : i,
            enemyIdx: typeof r.enemyIdx === 'number' ? r.enemyIdx : i,
            myName: typeof r.myName === 'string' ? r.myName : '',
            enemyName: typeof r.enemyName === 'string' ? r.enemyName : '',
            // RM-UI-030：协议形态名透传（速度线页头像精确形态；旧载荷缺席 ⇒ 不带键）。
            ...(typeof r.myForm === 'string' && r.myForm ? { myForm: r.myForm } : {}),
            ...(typeof r.enemyForm === 'string' && r.enemyForm ? { enemyForm: r.enemyForm } : {}),
            uncertain: r.uncertain === true,
            mySpeed: typeof r.mySpeed === 'number' ? r.mySpeed : undefined,
            enemyTheoryMin: typeof r.enemyTheoryMin === 'number' ? r.enemyTheoryMin : 0,
            enemyTheoryMax: typeof r.enemyTheoryMax === 'number' ? r.enemyTheoryMax : 0,
            enemyObsMin: typeof r.enemyObsMin === 'number' ? r.enemyObsMin : undefined,
            enemyObsMax: typeof r.enemyObsMax === 'number' ? r.enemyObsMax : undefined,
            obsBasis: typeof r.obsBasis === 'string' ? r.obsBasis : undefined,
            // ★ ADR-442：特性速度档位字段必须透传——旧解析逐字段重建，生产端写了也会
            // 在这里被丢掉（「速度线没有 +N」的直接原因）。
            ...(typeof r.myTraitName === 'string' ? { myTraitName: r.myTraitName } : {}),
            ...(typeof r.mySpeedBonus === 'number' ? { mySpeedBonus: r.mySpeedBonus } : {}),
            ...(typeof r.mySpeedEffective === 'number' ? { mySpeedEffective: r.mySpeedEffective } : {}),
            ...(typeof r.enemyTraitName === 'string' ? { enemyTraitName: r.enemyTraitName } : {}),
            ...(typeof r.enemyTraitBonusText === 'string' ? { enemyTraitBonusText: r.enemyTraitBonusText } : {}),
            ...(typeof r.enemyTheoryMinEffective === 'number' ? { enemyTheoryMinEffective: r.enemyTheoryMinEffective } : {}),
            ...(typeof r.enemyTheoryMaxEffective === 'number' ? { enemyTheoryMaxEffective: r.enemyTheoryMaxEffective } : {}),
            ...(typeof r.enemyObsMinEffective === 'number' ? { enemyObsMinEffective: r.enemyObsMinEffective } : {}),
            ...(typeof r.enemyObsMaxEffective === 'number' ? { enemyObsMaxEffective: r.enemyObsMaxEffective } : {}),
          })),
      };
    }
    const eav = obj.enemyActionValues as { enemy_actions?: unknown } | undefined;
    if (eav && typeof eav === 'object' && Array.isArray(eav.enemy_actions)) {
      view.enemyActionValues = {
        enemy_actions: (eav.enemy_actions as unknown[])
          .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
          .map((r) => ({
            action_id: typeof r.action_id === 'string' ? r.action_id : '',
            label: typeof r.label === 'string' ? r.label : '',
            my_win_rate: typeof r.my_win_rate === 'number' ? r.my_win_rate : 0,
            best_response_label: typeof r.best_response_label === 'string' ? r.best_response_label : '',
          })),
      };
    }
    view.confirmAvailable = obj.confirmAvailable === true;
    view.finished = obj.finished === true;
    view.winner = num(obj.winner);
    // B1-4 溯源（全量 DTO：assistantBattleMirror / assistantLineupFlow 产出，键恒 snake_case）
    view.truth_used = obj.truth_used === true;
    view.display_source = asDisplaySource(obj.display_source);
    return view;
  }
  // 旧扁平镜像（扫描页 fieldToBattleStateJson 等）：字段名 snake/camel 双兼容
  const flatStr = (...keys: string[]): string => {
    for (const k of keys) if (typeof obj[k] === 'string') return obj[k] as string;
    return '';
  };
  const flatNum = (...keys: string[]): number | null => {
    for (const k of keys) if (typeof obj[k] === 'number') return obj[k] as number;
    return null;
  };
  view.turn = flatNum('turn', 'turn_no');
  view.weather = flatStr('weather') || 'none';
  view.phase = flatStr('phase');
  view.battleLive = obj.battleLive !== false;
  view.finished = obj.finished === true;
  view.winner = flatNum('winner');
  // B1-4 溯源（扁平识别载荷：battleFieldRecognition 产出 snake_case；旧载荷无字段 ⇒ 缺省）
  view.truth_used = obj.truth_used === true || obj.truthUsed === true;
  view.display_source = asDisplaySource(obj.display_source ?? obj.displaySource);
  // 两侧血量语义不对称（同识别层标定档）：我方为**绝对值** `my_hp`（不设 0-100 上限，
  // 旧载荷兼容 `my_hp_percent`），敌方为**百分比** `enemy_hp_percent`；生命格载荷无该字段 → null。
  const myHp = flatNum('my_hp', 'myHp');
  const myHpMax = flatNum('my_hp_max', 'myHpMax');
  view.my = {
    ...emptySide(),
    activeName: flatStr('my_name', 'myName'),
    hp: myHp ?? 0,
    hpMax: myHpMax ?? 0,
    hpPct: myHp != null && myHpMax != null && myHpMax > 0
      ? pct0to100((myHp / myHpMax) * 100)
      : pct0to100(flatNum('my_hp_percent', 'myHpPercent') ?? 0),
    aliveCount: flatNum('my_lives', 'myLives'),
  };
  view.enemy = {
    ...emptySide(),
    activeName: flatStr('enemy_name', 'enemyName'),
    hpPct: pct0to100(flatNum('enemy_hp_percent', 'enemyHpPercent') ?? 0),
    aliveCount: flatNum('enemy_lives', 'enemyLives'),
  };
  return view;
}

// ── 悬浮球分支（7A-7；窗口 label = assistant_ball） ──

/** 错误边界：浮窗 webview 渲染崩溃直接画到浮窗上（崩溃即整窗透明消失，远程排障无反馈） */
class OverlayErrorBoundary extends Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    // eslint-disable-next-line no-console
    console.error('[overlay] render crash', error);
  }
  render() {
    if (this.state.error) {
      return (
        <div
          data-testid="overlay_crash"
          style={{
            margin: 8,
            padding: 10,
            borderRadius: 10,
            background: 'rgba(120,20,20,0.95)',
            color: '#FFFFFF',
            fontSize: 11,
            fontFamily: 'Consolas, monospace',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-all',
            maxHeight: 300,
            overflowY: 'auto',
          }}
        >
          {`overlay crash: ${this.state.error.message}`}
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * 悬浮球（**常驻**；对齐 Android FloatingBallService 的手动启停语义）。
 *
 * - 单击：循环未运行 → 开一局（`overlay_auto_loop { action:'start' }` —— 显式意图非盲切，
 *   主窗已在运行时忽略并回推真态，防球窗本地态脱节误停对局；⇔ Android 点球 captureScreen）；
 *   运行中 → 请求「结束对局？」确认（`action:'end-confirm'` ⇔ Android showEndBattleConfirm）。
 * - 双击：复显战斗卡（`overlay_reopen_battle`；桌面保留的原球语义，Android 无此手势）。
 * - 两态配色对齐 Android 球 onDraw：未启动 = 灰 `0x668C8C8C`、进行中 = 蓝 `0xCC4A90D9`。
 * - 球心图标对齐 Android：同一份字形级透明 PNG（原为各端文字「助」/「B」），见 `BALL_ICON_*`。
 *
 * 运行态来自主窗经 Rust fan-out 的 `EV_ASSISTANT_AUTO_STATE`（球窗与主窗 JS 上下文不共享，
 * 不能直接读主窗状态）；挂载时经 `overlay_auto_loop { action:'query' }` 索取一次，防球窗看门狗热重启后脱节。
 */
function BallCard(): React.ReactElement {
  const { t } = useTranslation();
  /** 自动循环是否运行中（两态配色 + 单击语义判定） */
  const [running, setRunning] = useState(false);
  /** 单击延迟判定定时器（双击时取消单击，避免「复显」误触发启停） */
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * 拖拽态：按下时的屏幕坐标 + 是否已越过阈值转为拖拽。
   * 为什么自实现而不挂 `data-tauri-drag-region`：Tauri 内置 drag.js 在 document 级 mousedown
   * （detail 1/2）对拖拽区一律 preventDefault + stopImmediatePropagation + start_dragging，
   * 真实鼠标按下即进入系统拖拽模态循环，mouseup 被非客户区吞掉 ⇒ click 事件永不产生：
   * 单击「没动静」，而第二击（detail=2 走 internal_toggle_maximize、无模态循环）的 mouseup
   * 才正常派发 click ⇒ 表现为「只有双击才启停」。自实现后短按走 click、位移超阈值才拖窗。
   */
  const dragRef = useRef<{ x: number; y: number; dragging: boolean } | null>(null);

  // 悬浮球与浮窗共用看门狗心跳；顺带回索取一次运行态。
  // 球窗只靠主窗 `EV_ASSISTANT_AUTO_STATE` 广播获知运行态（JS 上下文不共享），广播丢失或本窗
  // 热重启后即脱节；脱节会让单击语义判反（旧口径下球以为「未运行」而发 toggle，主窗实为运行中
  // ⇒ 停循环 + 对局中兜底 draw 收尾，见 BallCard.singleClick 注释）。心跳周期重取一次即自愈。
  useEffect(() => {
    if (!isTauri()) return;
    const sync = () => {
      void invoke('overlay_heartbeat').catch(() => {});
      void invoke('overlay_auto_loop', { action: 'query' }).catch(() => {});
    };
    const timer = setInterval(sync, HEARTBEAT_MS);
    sync();
    return () => clearInterval(timer);
  }, []);

  // 运行态订阅（主窗广播）+ 挂载索取一次（球先于主窗就绪时无广播，需主动拉）
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let un: (() => void) | null = null;
    void (async () => {
      un = await listen<{ json?: string }>(EV_ASSISTANT_AUTO_STATE, (event) => {
        const json = event.payload?.json;
        if (typeof json !== 'string') return;
        try {
          setRunning((JSON.parse(json) as { running?: boolean })?.running === true);
        } catch {
          /* 载荷解析失败保持原态（下次广播自愈） */
        }
      });
      if (disposed) {
        un();
        return;
      }
      void invoke('overlay_auto_loop', { action: 'query' }).catch(() => {});
    })();
    return () => {
      disposed = true;
      un?.();
      if (clickTimer.current) clearTimeout(clickTimer.current);
    };
  }, []);

  /** 单击动作（对齐 Android onBallClick：未在局 → 开一局；在局 → 结束确认） */
  const singleClick = () => {
    // 点球是「首发面板未出现 / 卡顿」的观测起点，此处起埋点串联跨窗时序（2026-09-16）。
    if (running) {
      diagLog('ball', '单击：运行中 → 结束确认');
      void invoke('overlay_auto_loop', { action: 'end-confirm' }).catch(() => {});
    } else {
      // 「开一局」走**显式 intent**（非 toggle）：本窗 running 为本地镜像，可能与主窗真态脱节
      // （广播丢失 / 热重启后 query 未回推）。旧口径发 toggle，主窗实际运行中时会转入停止路径
      // ⇒ 对局中兜底 draw 收尾，即「对局到一半悬浮球自动退出了对局」（2026-09-18 缺陷修复）。
      diagLog('ball', '单击：未运行 → 开一局（start）');
      void invoke('overlay_auto_loop', { action: 'start' }).catch(() => {});
    }
  };

  /** 点球：延迟判定单击；判定窗口内二次点击 → 双击（复显战斗卡） */
  const onBallClick = () => {
    const st = dragRef.current;
    dragRef.current = null;
    // 本次是拖拽（位移已越阈值）：吞掉 click，避免拖完球顺手触发启停
    if (st?.dragging) return;
    if (clickTimer.current) {
      clearTimeout(clickTimer.current);
      clickTimer.current = null;
      void invoke('overlay_reopen_battle').catch(() => {});
      return;
    }
    clickTimer.current = setTimeout(() => {
      clickTimer.current = null;
      singleClick();
    }, BALL_CLICK_MS);
  };

  /** 按下：只记录起点（不拦截默认行为，保证 click 正常派发） */
  const onBallMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    dragRef.current = { x: e.screenX, y: e.screenY, dragging: false };
  };

  /** 移动：位移越过阈值才转为窗口拖拽（交给系统接管移动逻辑；判定口径对齐 Android 欧氏距离） */
  const onBallMouseMove = (e: React.MouseEvent) => {
    const st = dragRef.current;
    if (!st || st.dragging) return;
    const dx = e.screenX - st.x;
    const dy = e.screenY - st.y;
    if (dx * dx + dy * dy <= BALL_DRAG_THRESHOLD * BALL_DRAG_THRESHOLD) return;
    st.dragging = true;
    void getCurrentWebviewWindow().startDragging().catch(() => {});
  };

  return (
    <div
      data-testid="overlay_ball"
      data-running={running ? '1' : '0'}
      onClick={onBallClick}
      onMouseDown={onBallMouseDown}
      onMouseMove={onBallMouseMove}
      // 不用 `title`（2026-09-21 实机）：`title` 会触发 Windows 原生悬停提示——一个白底小方框，
      // 悬停/拖动后出现、几秒后自隐，用户报告为「拖动后又出现没清干净的框」。改用 aria-label
      // （无障碍等价信息，但不产生原生提示框）。
      aria-label={t('win_overlay_title')}
      style={{
        width: 48,
        height: 48,
        borderRadius: '50%',
        // 两态对齐 Android 球绘制色（灰 = 未启动 0x668C8C8C / 蓝 = 进行中 0xCC4A90D9）
        // 2026-09-17：未运行态由 0.4 提到 0.65 + 深色描边 —— 原 0.4 灰 + 半透明白描边
        // 在亮色桌面背景上几乎不可见（实测截屏仅余一个极淡圆点），用户误判为「球没显示」。
        background: running ? 'rgba(74, 144, 217, 0.8)' : 'rgba(140, 140, 140, 0.65)',
        border: running
          ? '2px solid rgba(255,255,255,0.35)'
          : '2px solid rgba(50, 50, 50, 0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        cursor: 'pointer',
        userSelect: 'none',
        // 阴影用 inset（2026-09-21 实机）：球窗被强制为 **恰好球体尺寸**（Rust `force_ball_size`
        // 绕过系统最小窗宽），外投阴影（0 2px 8px）落在窗外会被窗口边界硬切，只在球体包围盒的
        // 四个圆角外侧留下一块淡色方形 —— 即用户报告的「没清干净的框」。改 inset 后立体感保留，
        // 且不向窗外绘制像素（窗口矩形外的遮挡采样/像素都干净）。
        boxShadow: 'inset 0 -2px 6px rgba(0,0,0,0.28)',
        boxSizing: 'border-box',
      }}
    >
      {/* 球心图标（2026-09-17 替换原 i18n 文字「助」，对齐 Android 球改为应用图标）：
          绝对路径 `/ball_icon.png` 由 vite publicDir（desktop-app/public）托管，dev 直供、
          build 复制进 dist（Tauri frontendDist=dist ⇒ 打包态同样可取，与 /favicon.svg 同通道）。
          `draggable=false` + `pointerEvents:'none'`：图片在 webview 内默认可拖，会抢走
          HTML5 拖拽并吞掉球的 mousedown/mousemove ⇒ 球拖不动、单击失效。 */}
      <img
        src="/ball_icon.png"
        alt={t('win_overlay_ball_label')}
        draggable={false}
        style={{
          width: BALL_ICON_SIZE,
          height: BALL_ICON_SIZE,
          pointerEvents: 'none',
          filter: running ? BALL_ICON_FILTER_ON : BALL_ICON_FILTER_OFF,
        }}
      />
    </div>
  );
}

// ── 浮窗主组件 ──

export default function OverlayRoot() {
  /**
   * 悬浮球分支：assistant_ball 窗口渲染球载体（非 Tauri dev 恒走浮窗主分支）。
   *
   * 2026-09-16 修复「点球后不出现首发纠正页」根因之一：标签必须在**首次渲染**就同步取得。
   * 旧实现 `useState('overlay')` + `useEffect` 内 `setLabel(...)` ⇒ 球窗**首帧误挂
   * `OverlayMain`**（完整浮窗主组件）。该误挂实例会①向 `overlay` 窗口发
   * `overlay_show/overlay_hide`，与浮窗自身的 `syncWindow` 争夺窗口显隐（首发面板刚推
   * 即被另一实例隐藏）；②注册截图监听，而本组件 cleanup 只解绑监听、不调
   * `stopAssistantLineupFlow`，故 `assistantLineupFlow` 的整条链在球窗内二次启动，
   * 与浮窗链路双跑抢帧。
   * `getCurrentWebviewWindow().label` 为**同步读取**（`__TAURI_INTERNALS__.metadata`，
   * 不走 IPC），故可作惰性初值；异常/非 Tauri 回落 `'overlay'`（浏览器 dev 走浮窗主分支）。
   */
  const [label] = useState<string>(() => {
    if (!isTauri()) return 'overlay';
    try {
      return getCurrentWebviewWindow().label;
    } catch {
      return 'overlay';
    }
  });
  // 跨窗链路定位埋点（2026-09-16）：浮窗与球窗同载 overlay.html、仅由 label 分流，日志必须
  // 留痕「哪个窗挂了哪棵树」——历史事故中球窗首帧误挂 OverlayMain，会双跑识别链并抢窗口显隐。
  useEffect(() => {
    diagLog('overlay', `浮窗根挂载 label=${label} 分支=${label === 'assistant_ball' ? 'ball' : 'main'}`);
  }, [label]);
  return (
    <OverlayErrorBoundary>
      {label === 'assistant_ball' ? <BallCard /> : <OverlayMain />}
    </OverlayErrorBoundary>
  );
}

function OverlayMain() {
  const { t } = useTranslation();
  /**
   * F-55 · 显示生命周期阶段状态机（用户口径 2026-10-08：点「好」首发使命即结束、结算
   * 战斗使命即结束——「数据有用但显示不需要」）。面板 = 无状态投影：可见性由 phase 派生，
   * 旧内容复活在结构上不可能（phase 过 = 视图不存在；store 空 = 面板空）。
   * 转移：new-game(0x3bc) → starter；点好/首发收起/首个战斗推送 → battle；结算隐藏 → idle。
   * **F-84（2026-10-16）修订**：`starter → battle` 的「首个战斗推送」另需**本局已由用户入场**
   *（`sessionEnteredRef` = 主窗 running，点球开局才有）——数据到达不得自行开视图（详见 unState
   * 内注释）；且面板载荷到达（unLineupShow）即开首发展示窗口（idle → starter，0x3bc 广播缺失
   * 时面板也须可渲染）。
   */
  const [phase, setPhase] = useState<'idle' | 'starter' | 'battle'>('idle');
  /** F-56②：phase 的同步镜像（事件监听闭包内读最新值，避免陈旧闭包判错阶段）。 */
  const phaseRef = useRef<'idle' | 'starter' | 'battle'>('idle');
  const setPhaseSync = (p: 'idle' | 'starter' | 'battle') => { phaseRef.current = p; setPhase(p); };
  /** 战斗状态镜像（null = 无内容，对齐 _battleState） */
  const [battleState, setBattleState] = useState<BattleStateView | null>(null);
  const [battleVisible, setBattleVisible] = useState(false);
  /** 首发选择面板（对齐 _lineupPayload + _lineupVisible；隐藏仅清可见，载荷保留） */
  const [lineupPayload, setLineupPayload] = useState<LineupPayload | null>(null);
  const [lineupVisible, setLineupVisible] = useState(false);
  // 2026-10-14 修复「首发没改完被战斗浮层顶掉」：战斗卡监听器**一次性注册**，闭包里的
  // lineupVisible 是注册时的陈旧值（恒 false）⇒ ADR-100「面板还挂着就保持 starter」
  // 守卫形同虚设。ref 镜像随 state 同步，守卫改读 ref。
  const lineupVisibleRef = useRef(false);
  /** 2026-11-01：首发面板展示起点（ms；30s 强制切换兜底用）。 */
  const lineupShownAtRef = useRef(0);
  /** 2026-11-01：「已开打但出战位未读到」留痕去重。 */
  const lastLineupWaitLoggedRef = useRef('');
  useEffect(() => {
    lineupVisibleRef.current = lineupVisible;
  }, [lineupVisible]);
  /**
   * F-84（2026-10-16）· 「用户入场」正向门控（「点球 = 每局唯一会话入口」在**显示侧**的落点）。
   * 来源 = 主窗运行态广播 `EV_ASSISTANT_AUTO_STATE`（running=true 只在用户点球开局后；结算/停止
   * 置 false；浮窗就绪时主窗回推一次，热重启自愈）。语义：**数据到达不得自行开视图**——只有
   * 本局已由用户入场，才允许「战斗卡数据到达 ⇒ 阶段切 battle」（见 unState）。旧守卫是负向
   * 条件（`!lineupVisible`）——区分不了「面板还没送达」与「用户已处置面板」，清屏空卡/迟到卡
   * 每到一次就把阶段翻走，首发面板（要求 starter）随即整局不可达（实机 17:24:48 铁证）。
   */
  const sessionEnteredRef = useRef(false);
  // F-85 晚批 #6（2026-10-16 实机「结算后浮层复活」）：入场门控的**状态镜像**——
  // battleCardVisible 需随入场态翻转重渲染（ref 单独更新不触发渲染）；结算/停止后
  //（球灰 = 未入场）任何在飞/迟到载荷都不得再点亮战斗卡拉窗。
  const [sessionEntered, setSessionEntered] = useState(false);
  /** 谁先手弹窗（对齐 _whoFirstPayload + _whoFirstVisible） */
  const [whoFirstPayload, setWhoFirstPayload] = useState<WhoFirstPayload | null>(null);
  const [whoFirstVisible, setWhoFirstVisible] = useState(false);
  /** 短暂提示（对齐 _briefNote + 6s Timer） */
  const [briefNote, setBriefNote] = useState<string | null>(null);
  const briefTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** 前台检测（ADR-13：切屏隐藏/恢复；null = 检测器未上报，按活跃处理） */
  const [fgActive, setFgActive] = useState<boolean | null>(null);
  /** 用户手动隐藏战斗卡（前台恢复不越过用户意图；新状态推送时清除） */
  const userHidRef = useRef(false);
  /** 2026-10-15 用户口径「隐藏改成折叠，折成一行」：折叠态只留标题行（新局复位展开）。 */
  const [cardCollapsed, setCardCollapsed] = useState(false);
  // ADR-206 B2：收起态镜像 ref（事件回调里读最新值，免闭包旧值）。
  const cardCollapsedRef = useRef(false);
  const toggleCardCollapsed = useCallback((v?: boolean | undefined) => {
    const next = typeof v === 'boolean' ? v : undefined;
    setCardCollapsed((prev) => {
      const nv = next ?? !prev;
      cardCollapsedRef.current = nv;
      return nv;
    });
  }, []);
  /** 悬浮球点击复显（用户明确意图：越过前台门禁与手动隐藏强制渲染，新状态推送时清除） */
  const [ballReopen, setBallReopen] = useState(false);
  /** 「结束对局？」确认弹窗（运行中点球 → Rust 中转 → 本窗渲染，对齐 Android showEndBattleConfirm） */
  const [endConfirm, setEndConfirm] = useState(false);
  // ── 2026-12-24 反馈引导批 ──
  /** 首启引导气泡（战斗卡首次呈现且无一次性标记时展示；点钮/点🐞/10s 超时消失并写标记）。 */
  const [reportHintVisible, setReportHintVisible] = useState(false);
  /** 本次浮窗进程内已展示过引导（防止同进程内反复弹；跨进程靠 localStorage 标记）。 */
  const reportHintShownRef = useRef(false);
  /**
   * 局末「补充描述」卡片（本局点过🐞 ⇒ 结算时主窗延迟 hide 并发
   * EV_OVERLAY_FEEDBACK_PROMPT；本窗在战斗卡可见时弹卡，提交/跳过回传 reportIssueNote）。
   */
  const [feedbackPromptOpen, setFeedbackPromptOpen] = useState(false);
  /** battleCardVisible 的事件时点镜像（prompt 到达时读最新值，免闭包旧值；见下方同步 effect）。 */
  const battleCardVisibleRef = useRef(false);

  // ── 五窗本地 UI 态（纯展示：唯一交互是 tab 展开/收起，对齐 Android BattleOverlayPanel） ──
  /** 激活 tab：0=推断 1=速度线 2=AI军师；-1=全部收起（仅 tab 条）。 */
  const [activeTab, setActiveTab] = useState<number>(() => {
    // 恢复上次页（按 section id）；无记忆/不属本 IA ⇒ 回默认页（推断）。
    const restored = tabIndexForSection(localStorage.getItem(ACTIVE_SECTION_KEY));
    return restored >= 0 ? restored : defaultTabFor();
  });
  /**
   * 敌方槽位视角（ADR-118 §2.1，D1~D3 已拍板）：`null` = **跟随场上**（② 面板显示当前
   * 场上敌方）；数字 = **钉选**该敌方槽位（② 面板整体切到该只，存活面板 chips 同步标
   * 「查看」，实际场上标「场上」）。入口两处共用本状态：存活面板 chips + ② 面板头行名
   * （D2）；新对局广播（0x3bc）重置为 null（D3：不跨局保留，见下方 unNewGame）。
   */
  const [pinnedEnemySlot, setPinnedEnemySlot] = useState<number | null>(null);
  /**
   * ★ ADR-351 B10（P3 Batch C，2026-11-17）：钉选回落裁决**改由快照 focus 解析**——
   * 原 ADR-132 L5 / F-96 本地「槽亡回落」effect 删除，规则单点 = Rust
   * `panel_truth::resolve_focus`（钉选槽阵亡/缺席 ⇒ followActive）。本窗只保留
   * **钉选 UI 状态** + 回流通道 + 「本拍所发」守卫（Android `applySnapshotFocus`
   * 同款：holder 与回执一致 = 快照确实以当前钉选为输入 ⇒ 采纳其裁决；不一致 = 新
   * 点击还没进快照 ⇒ 跳过本拍，防陈旧裁决覆盖新钉选）。
   */
  useEffect(() => {
    if (!isTauri()) return;
    // 回流：钉选变化 → 主窗 mirror PanelInput.focus（契约槽 1..=6；浮窗 0 基 +1；
    // null = 跟随场上）。事件延迟毫秒级可接受（下一拍快照即携带）。
    void emit(
      EV_OVERLAY_USER_ACTION,
      { json: JSON.stringify({ action: 'panelFocusEnemy', slot: pinnedEnemySlot == null ? null : pinnedEnemySlot + 1 }) },
    ).catch(() => {});
  }, [pinnedEnemySlot]);
  useEffect(() => {
    // 快照裁决消费（显示决议）：followActive + 本拍发过钉选 ⇒ 被判回落（阵亡/槽缺席）。
    const focus = battleState?.protocol?.panel?.focus;
    const sent = battleState?.protocol?.panelFocusSent;
    if (!focus || !sent) return;
    if (pinnedEnemySlot == null) return;
    if (sent.enemy !== pinnedEnemySlot + 1) return; // 本拍所发守卫
    if (focus.kind === 'pinned' && focus.side === 'enemy') return; // 钉住成立
    if (focus.kind === 'followActive') {
      setPinnedEnemySlot(null);
      console.info(
        `[overlay] 敌方钉选已被快照裁决回落（阵亡/槽缺席，ADR-132 L5 · ADR-351 B10）→ 跟随场上`,
      );
    }
  }, [battleState, pinnedEnemySlot]);
  // ADR-351 P1（2026-11-17）：stack 纵向全览属旧五区 A 档（5page）专属能力，随 A 档下线
  // 一并删除——B 三页只做页切换（ADR-316 §2 口径），battleLayout 状态不再存在；
  // IA 开关（'3page'/'5page'）与 storage 监听随档位概念一并删除（键废弃，不迁移）。
  /**
   * ADR-436 D2：浮窗宽/高偏好持久化（横宽默认 760×500，宽 ≥640 走横宽左右双列，<640 切窄竖单列）。
   * 建窗后回灌一次宽+高，拖拽缩放结束 400ms 防抖落盘，重启保持用户自定义宽高。
   */
  useEffect(() => {
    if (!isTauri()) return;
    const KEY = OVERLAY_WIDTH_PREF_KEY;
    const { effective: effW } = resolveOverlayWidth(localStorage);
    const { effective: effH } = resolveOverlayHeight(localStorage);
    if (Number.isFinite(effW) && effW >= OVERLAY_WIDTH_MIN) {
      // ADR-436 D2：按默认 760×500 或用户已保存宽高精确恢复并交由手动态管理，
      // 防止旧自动量高下限（600）把横宽默认 760×500 强行拉高。
      sizeModeRef.current = 'manual';
      setSizeMode('manual');
      void invoke('overlay_set_size', {
        width: effW,
        height: effH,
        manual: true,
      }).catch(() => {});
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onResize = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const w = Math.round(window.innerWidth);
        const h = Math.round(window.innerHeight);
        if (w >= OVERLAY_WIDTH_MIN) localStorage.setItem(KEY, String(w));
        // 收起态缩窗高度（~116px）绝不覆盖用户保存的展开高度偏好
        if (!cardCollapsedRef.current && h >= OVERLAY_HEIGHT_MIN) {
          saveOverlayHeight(localStorage, h);
        }
      }, 400);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (timer) clearTimeout(timer);
    };
  }, []);

  /**
   * ADR-436 D3：浮窗字号自适应（按屏幕分辨率锚定游戏字号）+ 设置页滑块百分比跨窗同步。
   * 写入 `:root` CSS 变量 `--ov-fs-k`，驱动全浮窗 5 档字号实时缩放（下限 ≥11px）。
   */
  useEffect(() => {
    let alive = true;
    let userPct = 100;
    const apply = () => {
      const screenH = typeof window !== 'undefined' ? window.screen.height : 1080;
      const k = effectiveOverlayFontK(screenH, userPct);
      document.documentElement.style.setProperty('--ov-fs-k', String(k));
    };
    apply();
    let unlisten: (() => void) | null = null;
    if (isTauri()) {
      void getOverlayFontScale().then((pct) => {
        if (!alive) return;
        userPct = pct;
        apply();
      });
      void listen<{ scale?: number }>(EV_OVERLAY_FONT_SCALE, (ev) => {
        if (!alive) return;
        const sc = ev.payload?.scale;
        if (typeof sc === 'number' && Number.isFinite(sc)) {
          userPct = sc;
          apply();
        }
      })
        .then((u) => {
          if (alive) unlisten = u;
          else u();
        })
        .catch(() => {});
    }
    window.addEventListener('resize', apply);
    return () => {
      alive = false;
      window.removeEventListener('resize', apply);
      if (unlisten) unlisten();
    };
  }, []);
  // ADR-223 D1（H-P1）：面板形态开关（'hud' 战场 HUD 紧凑档 / 'full' 完整面板）。
  // 真相源 = lib/assistantPanelForm（设置页同一实现，L1-016 单源）；缺省 'full'。
  // 设置页改动经 EV_ASSISTANT_PANEL_FORM 事件同步到本窗（不同 webview，不共用内存态）。
  const [panelForm, setPanelForm] = useState<PanelForm>(() => readPanelForm());
  /**
   * ADR-223 D1 三次修订：**新 HUD 未验证前不对用户呈现**（用户 2026-10-30 口径）。
   * 原生 HUD 是否可用由 Rust 判定（`%TEMP%/loy_hud_native_preview` 标记文件）；
   * 不可用 ⇒ 档位按 `full` 运行（用户无感，设置页也不呈现该行）。
   */
  const [hudNativeAllowed, setHudNativeAllowed] = useState(false);
  useEffect(() => {
    if (!isTauri()) return;
    void invoke<boolean>('hud_native_available')
      .then((ok) => setHudNativeAllowed(ok === true))
      .catch(() => setHudNativeAllowed(false));
  }, []);
  /** 实际生效的档位（用户可见口径）：未开放时恒为 `full`。 */
  const effectiveForm: PanelForm = panelForm === 'hud' && hudNativeAllowed ? 'hud' : 'full';

  /** ADR-223 预览模式：开档期间只接受带 preview 标记的载荷（见状态监听顶部）。 */
  const previewModeRef = useRef(false);
  /**
   * 预览载荷是否允许绕过 F-84 显示会话闸。
   * - dev 构建：恒 true（走查便利）；
   * - release：仅当本机存在 `%TEMP%/loy_hud_preview` 标记文件（Rust `debug_hud_preview_enabled`）
   *   —— 用于在 release 上验证 HUD 渲染（dev 浮窗本机不呈现像素，见走查记录）。
   */
  const [previewAllowed, setPreviewAllowed] = useState(import.meta.env.DEV);
  /**
   * ADR-223 D1 **二次修订**（2026-10-30）：独立小窗只承载「敌方技能池」
   *（`overlay.html?panel=skillpool`）。HUD 信息块回到透明叠层（分散），由本窗自身渲染。
   * 兼容旧 `panel=hud`（历史窗口/书签）——同样按技能池处理，不再当整块 HUD。
   */
  /** 卡片 HUD 窗（`overlay.html?panel=hud`）：1.0.25 既有形态，新 UI 未开放时的用户可见档。 */
  const hudCardOnly =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('panel') === 'hud';
  /** 技能池独立窗（新 UI 组成；仅 `loy_hud_native_preview` 开放时由 Rust 创建）。 */
  const skillPoolOnly =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('panel') === 'skillpool';
  /** PVE 野怪卡独立小窗（ADR-291 §十：不透明窗口，与 PVP 完全隔离）。 */
  const wildcardOnly =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('panel') === 'wildcard';
  /** ADR-288 §八：PVE 野怪卡数据（只有主浮窗订阅；子窗不承载本卡）。 */
  const togglePanelForm = useCallback(() => {
    setPanelForm((prev) => {
      const next: PanelForm = prev === 'hud' ? 'full' : 'hud';
      // 预览模式下切档必须**保留 preview 标记**：否则切到完整面板会关掉预览旁路 ⇒
      // 无显示会话 ⇒ 窗口被隐藏（2026-10-29 实机「点了推送直接不显示」）。
      // 2026-10-30：写入走 Rust 单源（跨 profile 广播），失败已在内部兜底。
      void writePanelForm(next, { preview: previewModeRef.current, source: 'overlay-toggle' });
      diagLog('overlay', `面板形态切换 → ${next}${previewModeRef.current ? '（预览模式）' : ''}`);
      return next;
    });
  }, []);
  // 档位真相在 Rust（三个 WebView2 profile 各自 localStorage 会分叉）：挂载先拉一次，
  // 再订阅广播。缺省 full，拉取失败不阻断渲染。
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    void loadPanelForm().then((form) => {
      if (!alive) return;
      setPanelForm(form);
      diagLog('overlay', `面板形态（Rust 单源加载）→ ${form}`);
    });
    return () => {
      alive = false;
    };
  }, []);
  // #75：AI 军师档位同理（真相在 Rust，主窗 / 浮窗不共享 localStorage）。窗口级的桥接一次装好：
  // 本窗里对 writeAdvisorMode 的调用（讲解块的快捷开关）转交 Rust；Rust 广播收到即镜像到本窗
  // localStorage，浮窗内所有 readAdvisorMode 读点（审计行、讲解块）随之生效；挂载时与 Rust 对齐一次。
  // 本窗若存着旧版本留下的显式选择，报给主窗裁决——只有主浮窗面板参与：用户只可能在它里面切档，
  // 卡片 HUD / 技能池 / 野怪卡小窗里存的是镜像。拉取失败不阻断渲染（浮窗仍按自己的 localStorage 工作）。
  useEffect(() => {
    if (!isTauri()) return;
    const panel = new URLSearchParams(window.location.search).get('panel');
    const reportsLegacyChoice = panel !== 'hud' && panel !== 'skillpool' && panel !== 'wildcard';
    let alive = true;
    let dispose: (() => void) | undefined;
    void installAdvisorModeBridge('overlay', {
      reportsLegacyChoice,
      onMirrored: (mode) => diagLog('overlay', `军师档位（Rust 广播）→ ${mode}`),
      onSynced: (mode) => diagLog('overlay', `军师档位（Rust 单源对齐后）→ ${mode}`),
    }).then((un) => {
      if (alive) dispose = un;
      else un();
    });
    return () => {
      alive = false;
      dispose?.();
    };
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    let un: (() => void) | null = null;
    let disposed = false;
    void (async () => {
      un = await listen<{ form?: string; preview?: boolean; source?: string }>(
        EV_ASSISTANT_PANEL_FORM,
        (e) => {
          const form = e.payload?.form === 'hud' ? 'hud' : 'full';
          setPanelForm(form);
          cachePanelForm(form);
          previewModeRef.current = e.payload?.preview === true;
          diagLog(
            'overlay',
            `面板形态（跨窗同步）→ ${form}${previewModeRef.current ? '（预览模式）' : ''} source=${e.payload?.source ?? '?'}`,
          );
        },
      );
      if (disposed) un();
    })();
    return () => {
      disposed = true;
      if (un) un();
    };
  }, []);
  /**
   * 页签点击（ADR-265 D5）：点同名 tab = 收起（-1），否则切页并写入记忆。
   * 记忆只在**有效页**写入——收起态不覆盖用户上次选择。
   */
  const selectTab = useCallback((i: number) => {
    setActiveTab((prev) => {
      const next = prev === i ? -1 : i;
      if (next >= 0) {
        const id = PAGES_3[next];
        if (id) localStorage.setItem(ACTIVE_SECTION_KEY, id);
      }
      return next;
    });
  }, []);
  // 推断页模型：浮窗 DTO 直接组装（ADR-095 纯视图；数据主窗已备好——roster 含
  // E9 逐宠 traitName，skills 含伤害面）。B2 口径：我方 7 格取 skills 前 4 携带 +
  // 引擎面回填；敌方 7 格 = 协议已观测 + 先验池（威胁排序待主窗 E2 透传，B2 后续）。
  const inferenceModel = useMemo<InferencePageModel | null>(() => {
    if (!battleState) return null;
    return buildInferenceModelFromView(battleState);
  }, [battleState]);
  // 军师页模型（ADR-206 D4 · B5）：建议 + E4 敌方价值 + 账本证据，纯视图侧组装。
  const [advisorMode, setAdvisorMode] = useState<'command' | 'analysis'>('command');
  /**
   * ★ 2026-11-13 局9：**军师前提**（用户口径：让军师吃有效前提，并让用户看见它基于什么）。
   *
   * 只从**当前 DTO 已有的事实**推，不新造真值：
   * - 身份：双方出战名是否已确认（`activeUnconfirmed` / 空名 = unknown）
   * - 技能面：`skillsSource`（protocol = 强证据；engine = 引擎推演，属 degraded）
   * - 名单：敌方已揭示数量（<6 = 推断成分大）
   * - 缺口：`protocol.panelGaps` 非空 ⇒ 至少一项 degraded
   */
  const advisorPremises = useMemo<AdvisorPremise[]>(() => {
    const out: AdvisorPremise[] = [];
    const myName = (battleState?.my.activeName ?? '').trim();
    const enName = (battleState?.enemy.activeName ?? '').trim();
    const unconfirmed =
      battleState?.my.activeUnconfirmed === true || battleState?.enemy.activeUnconfirmed === true;
    out.push({
      key: 'identity',
      label: '出战身份',
      status: !myName || !enName ? 'unknown' : unconfirmed ? 'degraded' : 'ok',
      detail: !myName || !enName
        ? '一方出战位尚未判定'
        : unconfirmed
          ? '0x131a onField 非恰好一只，身份待确认'
          : `我=${myName} 敌=${enName}`,
    });
    const mySrc = battleState?.my.skillsSource;
    out.push({
      key: 'skillFace',
      label: '技能面',
      status: mySrc === 'protocol' ? 'ok' : mySrc === 'engine' ? 'degraded' : 'unknown',
      detail:
        mySrc === 'protocol'
          ? '协议携带面（f12/簇面）'
          : mySrc === 'engine'
            ? '引擎推演面（未获协议校准，可能含猜测）'
            : '无技能面证据',
    });
    const revealed = (battleState?.enemy.roster ?? []).filter((r) => (r.name ?? '').trim()).length;
    out.push({
      key: 'roster',
      label: `敌方揭示 ${revealed}/6`,
      status: revealed >= 6 ? 'ok' : revealed >= 3 ? 'degraded' : 'unknown',
      detail: revealed >= 6 ? '六只全揭示' : '未揭示部分只能按先验/使用率推断',
    });
    if ((battleState?.protocol?.panelGaps ?? []).length > 0) {
      out.push({
        key: 'gaps',
        label: '数据缺口',
        status: 'degraded',
        detail: (battleState?.protocol?.panelGaps ?? []).join(' · '),
      });
    }
    return out;
  }, [battleState]);

  const advisorModel = useMemo<AdvisorPageModel | null>(() => {
    if (!battleState) return null;
    const ledger = (battleState.supervision?.rounds ?? []).map((r) => {
      const enemyRow = r.actions.find(
        (a) => a.side === 'enemy' && (a.kind === 'cast' || a.kind === 'switch' || a.kind === 'magic'),
      );
      return { round: r.round, enemyAction: enemyRow ? enemyRow.text : '' };
    });
    // ★ ADR-423 D2：能力矩阵军师门槛（与主窗 advice 门禁同源）——停发时双列价值表整体
    // 不渲染，只留一句结论（本地模拟态不得继续呈现我方/敌方胜率数字）。
    const advisorStatus = battleState.capability?.rows.find((r) => r.feature === 'advisor')?.status;
    return buildAdvisorPageModel({
      advice: battleState.advice,
      enemyActionValues: battleState.enemyActionValues ?? null,
      ledger,
      // ADR-316 D5：Windows 具备 BYOK 讲解链（服务端档案 + 流式 + 深档校验回路）
      explainAvailable: true,
      // ★ ADR-369：战前分析常驻区（开局生成、对局后保留可回看）
      starterAnalysis: battleState.protocol?.starterAnalysis ?? null,
      blockedConclusion:
        advisorStatus != null && advisorStatus !== 'available'
          ? battleState.capability?.conclusionText ?? '证据不足：军师建议停发'
          : null,
    });
  }, [battleState]);

  // E1 二级窗回调：浮窗纯视图（ADR-095）⇒ 请求经事件回主窗；主窗未接线前
  // 返回 null（组件显示「暂无演算数据」，不编数字）。
  // E1 请求/回包（ADR-206 D6）：浮窗无 wasm ⇒ 请求经事件回主窗，主窗算完按 reqId 回推。
  // ★ ADR-404 F：回包带拒算原因码（旧契约只有 `json | null`，弹层只能显示一句失实的
  // 「wasm 未就绪或无会话」——实机最常见的拒因是阵亡换人间隙的「出战位不可战」）。
  const pendingVariants = useRef(
    new Map<string, (v: VariantsResponse<SkillVariantsPreview | DefenseScenarioPreview>) => void>(),
  );
  useEffect(() => {
    const un = listen<{ reqId?: unknown; json?: unknown; reason?: unknown }>(
      EV_OVERLAY_SKILL_VARIANTS,
      (event) => {
        const reqId = typeof event.payload?.reqId === 'string' ? event.payload.reqId : '';
        const resolve = pendingVariants.current.get(reqId);
        if (!resolve) return;
        pendingVariants.current.delete(reqId);
        const raw = typeof event.payload?.json === 'string' ? event.payload.json : '';
        let parsed: SkillVariantsPreview | DefenseScenarioPreview | null = null;
        if (raw) {
          try {
            parsed = JSON.parse(raw) as SkillVariantsPreview | DefenseScenarioPreview;
          } catch {
            parsed = null;
          }
        }
        if (parsed) {
          resolve({ preview: parsed, reason: null });
          return;
        }
        const reason =
          typeof event.payload?.reason === 'string' && event.payload.reason
            ? event.payload.reason
            : 'empty_response';
        resolve({ preview: null, reason });
      },
    );
    return () => {
      void un.then((f) => f());
    };
  }, []);
  /**
   * ★ ADR-404 G+H：推断页「当前选中的精灵」回流主窗——技能条的随机技格与敌方愿力威胁格按它算
   * （`null` = 跟随场上）。**不走** `panelFocusMy` / `panelFocusEnemy`：那是存活面板 chips / HUD 的
   * 钉选状态，和推断页点头像的选中态是两份互不相干的 UI 状态；混用会让主窗按错的那只精灵算。
   */
  const handleStripFocusChange = useCallback((side: 'my' | 'enemy', slot: number | null) => {
    if (!isTauri()) return;
    void emit(
      EV_OVERLAY_USER_ACTION,
      { json: JSON.stringify({ action: 'stripFocus', side, slot: slot == null ? null : slot + 1 }) },
    ).catch(() => {});
  }, []);
  const handleRequestVariants = useCallback(
    (req: VariantsRequest): Promise<VariantsResponse<SkillVariantsPreview | DefenseScenarioPreview>> =>
      new Promise((resolve) => {
        const reqId = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
        pendingVariants.current.set(reqId, resolve);
        void emit(EV_OVERLAY_USER_ACTION, {
          json: JSON.stringify({
            action: 'requestVariants',
            reqId,
            // 契约：AttackDirection('my'|'enemy') → 引擎 side 0/1（主窗直接用）。
            // 防御技能场景下它表示**防御方**（技能格所属侧），主窗取 1-该值当攻击方。
            attackerSide: req.attackerSide === 'my' ? 0 : 1,
            skillName: req.skillName,
            skillJson: req.skillJson,
            ...(req.defenseSkill ? { defenseSkill: req.defenseSkill } : {}),
          }),
        }).catch(() => {
          pendingVariants.current.delete(reqId);
          resolve({ preview: null, reason: 'emit_failed' });
        });
        // 4s 无回包 ⇒ 视为不可算（组件按原因码显示如实文案，不挂死）。
        setTimeout(() => {
          if (pendingVariants.current.delete(reqId)) resolve({ preview: null, reason: 'timeout' });
        }, 4000);
      }),
    [],
  );
  /**
   * 「新一轮首次推送 → 复位为默认展开」标记（2026-09-17 用户拍板）。
   *
   * 关局时一律收起（见 EV_OVERLAY_BATTLE_HIDE）；但新一局的战斗卡必须默认展开，
   * 故只认「关局后的第一次状态推送」这一时机复位。不能无条件复位：对局中状态每帧推送，
   * 无条件复位会打断用户手动收起（点同名 tab 折为 -1 后立刻被重新展开）。
   */
  const expandOnNextStateRef = useRef(false);

  /**
   * 窗口高度随内容（2026-09-24 改A）：浮窗原为「右缘全高列」，面板以下的空区仍吞鼠标
   * （对局中点游戏右缘 UI 命中浮窗空区、右缘停靠的悬浮球被盖死——窗口探针实锤）。
   * 内容根是 content-sized flex column（非 100vh），量它的高度 → `overlay_resize_height`
   * 只改窗口高度。ResizeObserver 兜住面板挂载/卸载/tab 展开收起的一切高度变化；
   * ±8px 死区防「窗口改高 → 观察器再触发」的往返抖动。
   */
  const contentRootRef = useRef<HTMLDivElement | null>(null);
  /** 尺寸模式（ADR-101 D1）：auto = 高度随内容收放（宽 384）；manual = 用户拖边优先、自动量高停用。 */
  const [sizeMode, setSizeMode] = useState<SizeMode>('auto');
  /** 量高回调经 ref 读模式（观察器只挂一次，不随模式重建）。 */
  const sizeModeRef = useRef<SizeMode>('auto');
  /** 最近一次上报的内容高（±8px 死区判重；「恢复自适应」强制重测时同步更新）。 */
  const lastSentRef = useRef(-1);
  /**
   * ★ ADR-404 E（用户口径 2026-11-24「按推断页的高度来」）：窗口高度**只跟随推断页**，不随
   * tab 变。旧实现每个 tab 各报各的内容高 ⇒ 切到速度线整窗变矮、图标与布局被压局促。
   * 判定单点 = `nextOverlayHeight`（纯函数，单测见 tests/overlay_fixed_height.test.ts）：
   * 推断页激活 ⇒ 量高并记为基准；其他 tab ⇒ 沿用基准（更高的外层滚动、更矮的留白）；
   * 收起态 / 推断页尚未出现过 ⇒ 旧行为（随内容）。
   * ★ ADR-423 D3：基准带**舒适下限**（`DEFAULT_BASE_HEIGHT`）并持久化——稀疏局面板
   * 不被压扁，重开面板不回到「未量过」。
   */
  const inferenceHeightRef = useRef(loadInferenceBase());
  /** 当前 tab 经 ref 读（观察器只挂一次；渲染期同步，保证 RO 回调触发时已是新 tab）。 */
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  /** 本次应上报的窗口高。 */
  const targetWindowHeight = useCallback((measured: number): number => {
    const next = nextOverlayHeight(activeTabRef.current, measured, inferenceHeightRef.current);
    inferenceHeightRef.current = next.inferenceBase;
    // ★ ADR-423 D3：基准持久化（跨面板重开仍保持固定高度）。
    saveInferenceBase(next.inferenceBase);
    return next.height;
  }, []);
  useEffect(() => {
    const el = contentRootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      // ADR-101 D1：手动模式停用自动量高，用户拖出的尺寸优先
      //（Rust 侧 SIZE_ARBITER 另有物理隔断，挡住拖拽瞬间已发出的旧 invoke）。
      if (sizeModeRef.current === 'manual') return;
      const h = targetWindowHeight(Math.ceil(el.getBoundingClientRect().height));
      // F-68（2026-10-10 用户实锤「裁剪只剩一小截」）：内容高度过小时不发 resize
      // ——防止窗口被缩到极小后内容渲染不全。保留上次已知高度直到内容真正变大。
      if (h <= 120 || Math.abs(h - lastSentRef.current) < 8) return;
      lastSentRef.current = h;
      void invoke('overlay_resize_height', { height: h }).catch(() => {});
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [targetWindowHeight]);
  /**
   * 「恢复自适应」（ADR-101 D1 恢复入口）：回原设计形态——宽回 384 + 高度随内容收放。
   * 单命令原子完成「开自动 + set_size 基准登记 + 重设尺寸」（Rust overlay_resume_auto_size）；
   * 本地乐观切回 auto 并强制重测（无视 F-68 小高守卫——显式用户意图优先）。
   */
  /**
   * ADR-436 D2：重置浮窗尺寸回默认横宽（760×500），双击右下角斜向抓手触发（不再用左下浮钮遮挡底栏）。
   */
  const resumeAutoSize = useCallback(() => {
    try {
      localStorage.setItem(OVERLAY_WIDTH_PREF_KEY, String(OVERLAY_WIDTH_DEFAULT));
      saveOverlayHeight(localStorage, OVERLAY_HEIGHT_DEFAULT);
    } catch {
      /* 忽略持久化失败 */
    }
    sizeModeRef.current = 'manual';
    setSizeMode('manual');
    void invoke('overlay_set_size', {
      width: OVERLAY_WIDTH_DEFAULT,
      height: OVERLAY_HEIGHT_DEFAULT,
      manual: true,
    }).catch(() => {});
  }, []);

  /** 窗口可见性与点击穿透随内容联动（对齐 _showWindowIfNeeded / _maybeHideWindow / uiMode） */
  const syncWindow = useCallback(async (anyVisible: boolean, interactive: boolean) => {
    try {
      if (anyVisible) {
        await invoke('overlay_show');
        // 交互位**双向显式同步**（2026-09-24 实机缺陷）：旧实现只在非交互时置穿透、
        // 转交互时从不清除 ⇒ 「先非交互（空窗/提示）后交互（面板）」时序下
        // WS_EX_TRANSPARENT 永久锁死——面板看得见但点击穿透到底层应用。
        await invoke('overlay_set_click_through', { enabled: !interactive });
      } else {
        // ADR-291 §九 诊断：记录隐藏决策的成因（定位「拖动/点击后浮窗消失」）。
        diagLog(
          'overlay',
          `隐藏决策 userHid=${userHidRef.current} battle=${battleCardVisible}`,
        );
        await invoke('overlay_hide');
      }
    } catch {
      /* 窗口命令失败静默：浮窗仍渲染内容，仅可能窗口状态不同步 */
    }
  }, []);

  /**
   * 显隐联动（V42d，2026-09-23 用户口径·多次重申）：
   * **「不要再学 Android 自动隐藏浮窗……本身隐藏就是一个伪需求，Android 回头也该移除的」**
   * ⇒ **删除自动隐藏**（原 L-4 迟滞隐藏整段移除）。现行语义：
   * - 任一面板可见 → 立即显示（显示路径本就即时，保留）；
   * - anyVisible 熄灭 ⇒ **什么都不做**（窗口保持现状，不再 8s 后自动收）。
   * 窗口隐藏只剩两个显式入口：用户手动隐藏（`userHidRef`）与局末收尾（Rust 侧 overlay_hide）。
   * 依据：视觉识别（横幅速度/精度）不足以驱动显隐切换，自动隐藏只会把面板藏掉让人看不见。
   */
  const syncWindowWithHysteresis = useCallback((anyVisible: boolean, interactive: boolean) => {
    if (!anyVisible) return; // 不再自动隐藏（用户口径）
    void syncWindow(true, interactive);
  }, [syncWindow]);

  /** 短暂提示统一入口（6s 自动消失，对齐 showBriefNote 的 Timer 语义） */
  const showNote = useCallback((text: string) => {
    if (!text) return;
    setBriefNote(text);
    if (briefTimer.current) clearTimeout(briefTimer.current);
    briefTimer.current = setTimeout(() => setBriefNote(null), BRIEF_NOTE_MS);
  }, []);

  useEffect(() => {
    const unlisteners: Array<() => void> = [];
    let disposed = false;

    // ADR-095 D3：热键截图→识别闭环已回主窗启动（startAssistantBackgroundServices）——
    // 浮窗纯视图化，不再在此挂生产链。
    // F-84（2026-10-16）：就绪上报（EV_OVERLAY_READY）已移至 reg() 监听器注册之后，见该处注释。

    // 心跳看门狗上行（7A-6）：每 5s 上报，Rust 静默超阈值（30s）且窗口可见 → 热重启（带冷却/上限）
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    if (isTauri()) {
      void invoke('overlay_heartbeat').catch(() => {});
      heartbeatTimer = setInterval(() => {
        void invoke('overlay_heartbeat').catch(() => {});
      }, HEARTBEAT_MS);
    }

    /** 面板载荷解析（对齐参考端 _asMap：解析失败保留旧载荷） */
    const asPayload = <T,>(json: unknown): T | null => {
      if (typeof json !== 'string') return null;
      try {
        return JSON.parse(json) as T;
      } catch {
        return null;
      }
    };

    /**
     * F-84 步骤 2 · 纪元守卫（用户 2026-10-16 拍板「带纪元的显示会话」）：助手链载荷携带
     * `displayEpoch`（桥统一盖戳）——凡纪元**低于**本窗已见最大值的载荷一律丢弃：关闭一次
     * 即作废此前一切载荷（含在飞载荷），旧纪元复活在任何路径下不可能（取代 F-56② turn>3
     * 陈旧卡拒收等时序补丁；本窗热重启后 maxEpoch 归零 ⇒ 首条载荷自愈）。
     * 缺纪元字段（非助手来源 / 旧壳）⇒ 不拦截（如实降级，不伪装成功）。
     */
    const maxEpochRef = { current: 0 };
    const dropStaleEpoch = (obj: unknown): boolean => {
      const e = (obj as { displayEpoch?: unknown } | null)?.displayEpoch;
      if (typeof e !== 'number') return false;
      if (e < maxEpochRef.current) {
        diagLog('overlay', `旧纪元载荷丢弃（epoch=${e} < ${maxEpochRef.current}，F-84 纪元守卫）`);
        return true;
      }
      maxEpochRef.current = e;
      return false;
    };

    const reg = async () => {
      const unState = await listen<{ json: string }>(EV_OVERLAY_BATTLE_STATE, (event) => {
        const json = event.payload?.json;
        if (typeof json !== 'string') return;
        const parsed = parseBattleState(json);
        // ADR-223 预览模式（dev）：预览页开档后，**非 preview 载荷一律忽略**——实机链路
        // 会持续推（含 turn=null 的空载），不定住就会出现「HUD 亮 2s 又被顶掉」的闪退。
        if (previewModeRef.current && parsed?.preview !== true) {
          diagLog('overlay', '预览模式：忽略非 preview 载荷');
          return;
        }
        // F-84 步骤 2：纪元守卫（最高优先级——旧纪元载荷连"拒收留痕"都不需要，直接丢弃）。
        if (dropStaleEpoch(parsed)) return;
        // F-56②（2026-10-09 实锤：新局首发期收到 turn=24 陈旧协议卡——上一局尾部帧跨局
        // 到达）⇒ starter 阶段只接受**新局卡**（turn ≤3），陈旧大 turn 卡直接拒收：既不上屏
        // 也不会触发「战斗推送切 battle」把用户还没点好的首发面板杀掉（实锤症状）。
        if (phaseRef.current === 'starter') {
          const t = parsed?.turn ?? 0;
          if (t > 3) {
            diagLog('overlay', `陈旧战斗卡拒收（starter 阶段 turn=${t} >3，F-56②）`);
            return;
          }
        }
        setBattleState(parsed);
        // 载荷到达留痕（2026-09-21 实机「整局不弹战斗卡」）：与下方门禁留痕配套，
        // 二者合读即可判定「没推」还是「推了被压住」。
        diagLog(
          'overlay',
          `收到战斗卡载荷 phase=${parsed?.phase ?? '?'} turn=${parsed?.turn ?? '?'} finished=${parsed?.finished === true}`,
        );
        userHidRef.current = false;
        setBallReopen(false);
        // ADR-206 B2 修复：收起态不再被每次状态推送重置展开（旧 bug：用户收起后
        // 下一推送立即弹回）。仅**新局首次推送**（expandOnNextStateRef）恢复展开。
        if (!cardCollapsedRef.current) setCardCollapsed(false);
        setBattleVisible(true);
        // F-55 → ADR-100 批修订（2026-10-12 用户口径：没点「好」不应自动切战斗面板）
        // → F-84 二修（2026-10-16，用户口径「点球 → 首发面板 → 好的 → 才呈现战斗浮层」）：
        // 战斗推送到达且阶段在 starter 时，切 battle 须**同时**满足——
        //   ① 本局已由用户入场（sessionEnteredRef = 主窗 running，点球开局才有）；
        //   ② 首发面板不在屏（已被点好/取消/收起处置；或本局面板不适用——点球落在对局中段）。
        // 旧实现缺①：无法区分「面板还没送达」与「用户已处置面板」，任何一条战斗载荷（含旧
        // 边界清屏空卡）到达都会把阶段翻走，面板随即整局不可达（实机 17:24:48~17:24:51 铁证）。
        // 未入场时保持 starter：战斗卡数据照常积累（battleVisible 已置），入场后首个推送即接管。
        //
        // 2026-11-01 用户口径：「进对局之后自动切对战面板，不要给太多时间停留在首发面板」。
        // 判据 = 本局**真的开打了**（载荷 phase=battle 且 turn≥1）。满足即：收起首发面板
        //（连载荷一并清，沿用 F-54 防旧内容复活）→ 阶段切 battle。此前只在「首发面板已不在屏」
        // 时才切 ⇒ 用户不点「确认」就整局停在首发面板。
        const battleStarted =
          parsed?.phase === 'battle' && (typeof parsed?.turn === 'number' ? parsed.turn : 0) >= 1;
        // 2026-11-01 用户二修：「AI 首发建议面板要留到**双方场上精灵呈现**之后再切」——
        // 判据 = 两侧出战名都来自协议观测（`activeGuess !== true` 且非空），而不是「有战斗卡就切」。
        // 兜底：若协议迟迟不给出战位（采集缺流/异常局），首发面板展示满 30s 后仍强制切战斗面板，
        // 不允许面板无限停留（用户前一条口径「不要给太多时间停留在首发面板」）。
        const activeKnown = (side?: { activeName?: string; activeGuess?: boolean } | null): boolean =>
          !!side && side.activeGuess !== true && !!String(side.activeName ?? '').trim();
        const fieldPetsKnown = activeKnown(parsed?.my) && activeKnown(parsed?.enemy);
        const lineupElapsedMs = lineupShownAtRef.current > 0 ? Date.now() - lineupShownAtRef.current : 0;
        if (phaseRef.current === 'starter' && sessionEnteredRef.current) {
          const canSwitch = battleStarted && (fieldPetsKnown || lineupElapsedMs >= 30_000);
          if (canSwitch) {
            if (lineupVisibleRef.current) {
              setLineupVisible(false);
              setLineupPayload(null);
              diagLog(
                'overlay',
                `双方场上精灵已呈现 ⇒ 收起首发面板并切战斗面板（fieldKnown=${fieldPetsKnown} elapsed=${Math.round(lineupElapsedMs / 1000)}s）`,
              );
            }
            setPhaseSync('battle');
          } else if (!lineupVisibleRef.current) {
            setPhaseSync('battle');
          } else if (battleStarted) {
            // 已开打但出战位还没读到：保持首发建议面板（用户口径：留到双方场上精灵呈现）。
            const key = 'wait-field';
            if (key !== lastLineupWaitLoggedRef.current) {
              lastLineupWaitLoggedRef.current = key;
              diagLog('overlay', '已开打但双方出战位未读到 ⇒ 首发建议面板继续保留（等协议出战观测）');
            }
          }
        } else if (phaseRef.current === 'starter' && !sessionEnteredRef.current) {
          diagLog('overlay', '战斗卡数据到达但本局未入场（未点球）⇒ 保持 starter，不自动开战斗浮层（F-84）');
        }
        // 新一局的首次推送 → 复位为「展开」；但**保留用户上次页**（ADR-265 D5：新局只重置内容
        // 与展开态，不重置页——旧实现每次开局把人从「回合动态」拽回默认页）。
        if (expandOnNextStateRef.current) {
          expandOnNextStateRef.current = false;
          setActiveTab((prev) => (prev >= 0 ? prev : defaultTabFor()));
        }
      });
      // 对局结束（结算 / 手动结束）→ 清可见 + 清载荷：战斗卡不残留，且双击球的「复显」
      // 不会把上一局的旧战斗卡重新拉起（无载荷 → anyVisible 为 false，窗口自行隐回）。
      // 同时一律收起展开态（2026-09-17 用户拍板）：关局后不在桌面上留上一回合展开的面板；
      // 下一局首次推送再复位为默认展开（Android 自身不复位 tab，此处刻意更严）。
      const unHide = await listen<{ epoch?: number }>(EV_OVERLAY_BATTLE_HIDE, (event) => {
        // F-84 步骤 2：hide 携带纪元 ⇒ 抬高本窗 maxEpoch——此后任何该号更低的在飞载荷
        // （关闭前发出、关闭后到达）都会被纪元守卫丢弃（"关一次 = 此号之前一切载荷作废"）。
        const hideEpoch = event.payload?.epoch;
        if (typeof hideEpoch === 'number') {
          maxEpochRef.current = Math.max(maxEpochRef.current, hideEpoch);
        }
        setBattleVisible(false);
        setBattleState(null);
        // 2026-12-24 反馈引导批：任何 hide 路径都同步收掉局末补充卡片（防残留）。
        setFeedbackPromptOpen(false);
        // F-55：结算隐藏 ⇒ 阶段回 idle（战斗视图使命结束）。
        setPhaseSync('idle');
        expandOnNextStateRef.current = true;
        setActiveTab(-1);
        // 2026-10-14 用户复现「关游戏→浮球→结束→点空白 ⇒ 残留绘制区」：局末窗口从未
        // 真隐藏（syncWindowWithHysteresis「对局中不自动隐藏」口径盖住了局末收尾）——
        // 透明层窗常驻，屏幕点击刷新时旧缓冲回显成残留框。局末补一次真隐藏
        //（首发面板仍挂着时不藏——两面板同窗）。
        if (!lineupVisibleRef.current) {
          void syncWindow(false, false);
        }
      });
      const unLineupShow = await listen<{ json: string }>(EV_OVERLAY_LINEUP_SHOW, (event) => {
        const payload = asPayload<LineupPayload>(event.payload?.json);
        // F-84 步骤 2：纪元守卫（旧纪元面板载荷丢弃——关一次即作废）。
        if (dropStaleEpoch(payload)) return;
        if (payload) setLineupPayload(payload);
        setLineupVisible(true);
        // 2026-11-01：记录首发面板展示起点（30s 强制切换兜底 + 诊断用）。
        if (!lineupVisibleRef.current) lineupShownAtRef.current = Date.now();
        // F-84（2026-10-16）①：面板推送只发生在会话运行中（主窗 running 门禁）⇒ 面板到达
        // 即「用户已入场」（补广播丢失情形下的门控自愈）。
        sessionEnteredRef.current = true;
        // F-84②：面板渲染原先还要求 0x3bc 广播已把阶段置 starter——广播缺失/漏收时面板收到
        // 也永不渲染（而战斗卡照常可见）。面板到达即视为首发展示窗口开启（idle → starter）。
        if (phaseRef.current === 'idle') setPhaseSync('starter');
        // 跨窗链路终点（点球 → Rust 广播 → 浮窗渲染），此处留痕才能判定「面板是否真的到了浮窗」。
        diagLog('overlay', `收到首发面板载荷 state=${payload?.state ?? 'unknown'} 已置可见`);
      });
      // V42d：首发面板收起 ⇒ **战斗卡立即可见**（用户口径「首发浮窗结束了就应当直接显示战斗浮窗」）：
      // 清掉可能残留的手动隐藏/球复显态，避免首发结束到下一次状态推送之间出现空窗。
      // F-54（2026-10-08 用户实锤：第二局点球冒出上一局旧首发）：收起时**连载荷一并清**
      //——旧行为只清可见性，载荷滞留 ⇒ 任何置可见路径都会复活上一局内容。
      const unLineupHide = await listen(EV_OVERLAY_LINEUP_HIDE, () => {
        setLineupVisible(false);
        setLineupPayload(null);
        // F-55：首发收起（点好/取消）⇒ 阶段切 battle（首发视图使命结束，战斗卡立即可见）。
        setPhaseSync('battle');
        userHidRef.current = false;
        setBallReopen(false);
        setCardCollapsed(false);
      });
      // F-54/F-55：新对局广播（0x3bc，主窗发）⇒ 跨窗清空全部显示态 + 阶段进 starter
      //（首发面板的显示窗口由此开；上一局渲染内容在任何路径下都不得复活）。
      const unNewGame = await listen('loy:protocol:new-game', () => {
        setBattleVisible(false);
        setBattleState(null);
        setLineupVisible(false);
        setLineupPayload(null);
        setWhoFirstVisible(false);
        setWhoFirstPayload(null);
        setEndConfirm(false);
        setBallReopen(false);
        // 2026-12-24 反馈引导批：新局开局 ⇒ 局末补充卡片作废（上一局的机会已过期；
        // 主窗侧 settleBattle new_game_boundary 分支同样 clearPending）。
        setFeedbackPromptOpen(false);
        // ADR-118 D3：新对局 ⇒ 敌方视角重置为「跟随场上」（不跨局保留钉选）。
        setPinnedEnemySlot(null);
        setPhaseSync('starter');
        diagLog('overlay', '新对局广播 ⇒ 显示态全清 + 阶段→starter（上一局渲染内容不再复活）');
      });
      const unWhoShow = await listen<{ json: string }>(EV_OVERLAY_WHO_FIRST_SHOW, (event) => {
        const payload = asPayload<WhoFirstPayload>(event.payload?.json);
        // F-84 步骤 2：纪元守卫（同战斗卡/首发面板口径）。
        if (dropStaleEpoch(payload)) return;
        if (payload) setWhoFirstPayload(payload);
        setWhoFirstVisible(true);
      });
      const unWhoHide = await listen(EV_OVERLAY_WHO_FIRST_HIDE, () => setWhoFirstVisible(false));
      const unNote = await listen<{ text: string }>(EV_OVERLAY_BRIEF_NOTE, (event) => {
        showNote(event.payload?.text ?? '');
      });
      // 前台检测（7A-6）：切屏隐藏/恢复（仅变化时广播）
      const unFg = await listen<{ active: boolean }>(EV_ASSISTANT_FOREGROUND, (event) => {
        setFgActive(event.payload?.active !== false);
      });
      // 悬浮球双击（7A-7）：用户明确复显意图，越过前台门禁渲染战斗卡。
      // 需同时复位 battleVisible：旧「隐藏」按钮（hideAll，2026-10-15 起改为折叠语义）会把它置 false，仅置 ballReopen 无法让卡片回来。
      const unReopen = await listen(EV_OVERLAY_REOPEN, () => {
        setBattleVisible(true);
        setBallReopen(true);
      });
      // 悬浮球单击（运行中）→ 结束对局确认弹窗（球窗经 Rust 中转，对齐 showEndBattleConfirm）
      const unEndConfirm = await listen(EV_OVERLAY_END_CONFIRM, () => {
        setEndConfirm(true);
      });
      // 2026-12-24 反馈引导批：局末「补充描述」卡片（主窗结算分支延迟 hide 后发来）。
      // 战斗卡不可见（用户已手动收起）⇒ 不复活窗口：立即回传空应答（=跳过），主窗照常收场。
      const unFeedbackPrompt = await listen(EV_OVERLAY_FEEDBACK_PROMPT, () => {
        if (!battleCardVisibleRef.current) {
          void emit(EV_OVERLAY_USER_ACTION, {
            json: JSON.stringify({ action: 'reportIssueNote', tags: [], note: '' }),
          }).catch(() => {});
          return;
        }
        setFeedbackPromptOpen(true);
      });
      // 截图失败反馈（ADR-018）；成功反馈由识别链 loading 面板承担（6A-1 闭环后不再双报）
      const unCapErr = await listen<{ message?: string }>(EV_ASSISTANT_CAPTURE_ERROR, (event) => {
        showNote(t('win_assistant_capture_fail', { message: event.payload?.message ?? '' }));
      });
      // 点球前置门禁（2026-09-21 用户口径）：游戏没开时只提示、不开局、不识别
      const unTargetMissing = await listen(EV_ASSISTANT_TARGET_MISSING, () => {
        showNote(t('win_assistant_need_game'));
        diagLog('overlay', '点球被拒：未检测到游戏客户端（提示用户先开游戏）');
      });
      // ADR-101 D1：尺寸模式广播（Rust 仲裁裁决）——用户拖边 → auto=false（分区上限放开 +
      // 恢复按钮出现）；「恢复自适应」→ auto=true。单一真相源在 Rust SIZE_ARBITER。
      const unSizeMode = await listen<{ auto: boolean }>(EV_OVERLAY_SIZE_MODE, (event) => {
        const m: SizeMode = event.payload?.auto === true ? 'auto' : 'manual';
        sizeModeRef.current = m;
        setSizeMode(m);
        diagLog('overlay', `尺寸模式 → ${m}（ADR-101 ${m === 'manual' ? '手动调整大小、自动量高停用' : '恢复自适应'}）`);
      });
      // F-84（2026-10-16）：运行态订阅 = 「用户入场」正向门控（浮窗窗只用于门控；球窗另有同名
      // 订阅用于配色/单击语义）。载荷 {json:{running,...}} 与主窗 EV_ASSISTANT_AUTO_STATE 契约同源。
      const unAutoState = await listen<{ json?: string }>(EV_ASSISTANT_AUTO_STATE, (event) => {
        const json = event.payload?.json;
        if (typeof json !== 'string') return;
        try {
          const entered = (JSON.parse(json) as { running?: boolean })?.running === true;
          if (entered !== sessionEnteredRef.current) {
            diagLog('overlay', `用户入场门控 → ${entered ? '已入场（点球开局）' : '未入场（会话已收尾）'}`);
          }
          sessionEnteredRef.current = entered;
          setSessionEntered(entered);
        } catch {
          /* 载荷解析失败保持原态（下次广播自愈） */
        }
      });
      const all = [
        unState,
        unHide,
        unLineupShow,
        unLineupHide,
        unNewGame,
        unWhoShow,
        unWhoHide,
        unNote,
        unFg,
        unReopen,
        unEndConfirm,
        unFeedbackPrompt,
        unCapErr,
        unTargetMissing,
        unSizeMode,
        unAutoState,
      ];
      if (disposed) {
        all.forEach((u) => u());
        return;
      }
      unlisteners.push(...all);
      // F-84（2026-10-16）：就绪上报**移到监听器注册之后**——旧实现先 emit READY 再注册监听，
      // 主窗响应的重推载荷（战斗卡 / 首发面板 / 运行态门控）可能在监听器就位前到达而被丢
      //（浮窗看门狗热重启后「整局不显示」的一类窗口）。注册后才上报，回推必被本窗接住。
      void emit(EV_OVERLAY_READY).catch(() => {});
    };
    void reg();

    return () => {
      disposed = true;
      unlisteners.forEach((u) => u());
      if (briefTimer.current) clearTimeout(briefTimer.current);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
    };
  }, [t, showNote]);

  /**
   * 战斗卡实际可见 = 有内容 + （未手动隐藏 或 球复显强制）。
   * 前台门禁已移除（2026-09-21 用户口径：**对局未结束，浮窗任何情况下都不隐藏**）：
   * ①用户点浮窗/查看数据时焦点离开游戏 ⇒ fgActive=false ⇒ 浮窗被压——看数据这个动作本身
   *   触发隐藏，设计自相矛盾；②实机对提权游戏窗存在间歇性 fgActive 误判（15:57:24 实证：
   *   用户在游戏中被压整段）。切屏隐藏语义仅保留给「手动隐藏」与局末。
   */
  const battleCardVisible =
    battleVisible &&
    battleState !== null &&
    (!userHidRef.current || ballReopen) &&
    phase !== 'starter' &&
    // F-85 晚批 #6（2026-10-16 实机「结算后浮层复活」）：**显示会话未开启 ⇒ 战斗卡不可见**——
    // 结算/停止后（球灰 = 未入场）任何在飞/迟到载荷（含等值纪元者）都不得再点亮卡片拉窗。
    // 「数据到达不得自行开视图」的浮窗侧兜底闸（与引擎侧播种闸 / 桥层来源闸同口径）。
    // ADR-223：dev 预览旁路——预览载荷显式标记 preview（生产构建 IS_DEV=false 恒不生效）
    (sessionEntered || (previewAllowed && battleState.preview === true)) &&
  // 2026-10-20（实机「结算后点球出现战斗面板」）：点球会开启显示会话并播种引擎，但用户
  // 可能并未进入新对局（会话相位 starter_select/idle）。主窗 DTO 的 battleLive 只在
  // battle/result 为 true；false 时不得只凭「会话已开启」渲染假战斗卡。
  // 2026-11-01（实机「球亮着但什么都不显示」）：`battleLive` 源自**会话状态机**，而载荷
  // `phase/turn` 源自**引擎快照**——两者可能短暂不同步（自动开局 ⇒ 已切 battle 阶段，会话
  // 状态机仍停在 starter ⇒ battleLive=false ⇒ 卡片被整段压住，只剩一个亮球）。
  // 引擎快照出现 `phase=battle 且 turn≥1` 本身就是「正在对局」的强证据 ⇒ 放行。
  (battleState.battleLive !== false ||
    (phase === 'battle' && (typeof battleState.turn === 'number' ? battleState.turn : 0) >= 1));

  // 2026-12-24 反馈引导批：battleCardVisible 的事件时点镜像（prompt 到达时读最新值，免闭包旧值）。
  useEffect(() => {
    battleCardVisibleRef.current = battleCardVisible;
  }, [battleCardVisible]);

  // 首启引导气泡：战斗卡**首次呈现**且无一次性标记时展示；点「知道了」/点🐞/10s 超时
  // 任一消失路径都写标记（消失时才写 = 没看到不算看过）。
  const dismissReportHint = useCallback(() => {
    setReportHintVisible(false);
    try {
      localStorage.setItem(REPORT_HINT_KEY, '1');
    } catch {
      /* 存储不可用：本进程内 reportHintShownRef 仍兜底 */
    }
  }, []);
  useEffect(() => {
    if (!battleCardVisible || reportHintShownRef.current) return;
    let seen = false;
    try {
      seen = localStorage.getItem(REPORT_HINT_KEY) === '1';
    } catch {
      seen = false;
    }
    if (seen) return;
    reportHintShownRef.current = true;
    setReportHintVisible(true);
    const timer = setTimeout(dismissReportHint, 10_000);
    return () => clearTimeout(timer);
  }, [battleCardVisible, dismissReportHint]);
  // 用户直接点🐞 ⇒ 引导使命完成，气泡立即消失（捕获阶段监听，先于按钮自身 handler 也无妨）。
  useEffect(() => {
    if (!reportHintVisible) return;
    const onCapClick = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && el.closest('[data-testid="overlay_report_issue"]')) dismissReportHint();
    };
    window.addEventListener('click', onCapClick, true);
    return () => window.removeEventListener('click', onCapClick, true);
  }, [reportHintVisible, dismissReportHint]);

  /**
   * ADR-460 P3 / D5.3：主窗 LLM 管线只在**战斗卡可见**时发起云端调用（费用保护，
   * 不是算力预算）。浮窗把「整卡是否可见」经既有 `EV_OVERLAY_USER_ACTION` 桥上报：
   * - full 卡：有内容、未折叠、且至少一个 tab 展开（`activeTab >= 0`）；
   * - HUD 卡：有内容即视为可见（HUD 无 tab 折叠语义）。
   * 收起/隐藏 → visible=false，主窗据此不发起新请求（在飞请求按决策点作废规则处理）。
   */
  const advisorLlmCardVisible =
    battleCardVisible && (effectiveForm === 'hud' || (!cardCollapsed && activeTab >= 0));
  const advisorLlmVisibilityRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (advisorLlmVisibilityRef.current === advisorLlmCardVisible) return;
    advisorLlmVisibilityRef.current = advisorLlmCardVisible;
    void emit(EV_OVERLAY_USER_ACTION, {
      json: JSON.stringify({
        action: ADVISOR_LLM_VISIBILITY_ACTION,
        visible: advisorLlmCardVisible,
      }),
    }).catch(() => {});
  }, [advisorLlmCardVisible]);
  // 浮窗销毁 / 热重启：上报 hidden。否则主窗 cardVisible 残留 true，会继续发无人可见的请求。
  useEffect(() => {
    return () => {
      advisorLlmVisibilityRef.current = false;
      void emit(EV_OVERLAY_USER_ACTION, {
        json: JSON.stringify({ action: ADVISOR_LLM_VISIBILITY_ACTION, visible: false }),
      }).catch(() => {});
    };
  }, []);

  // ADR-436 D2：收起态自动缩窗到 ~116px（让出游戏区域不吞点击），展开态精准还原用户宽高。
  const prevCollapsedRef = useRef<boolean>(false);
  useEffect(() => {
    if (!isTauri() || !battleCardVisible) return;
    if (prevCollapsedRef.current === cardCollapsed) return;
    prevCollapsedRef.current = cardCollapsed;
    const { effective: effW } = resolveOverlayWidth(localStorage);
    const { effective: effH } = resolveOverlayHeight(localStorage);
    const curW = window.innerWidth >= OVERLAY_WIDTH_MIN ? Math.round(window.innerWidth) : effW;
    if (cardCollapsed) {
      void invoke('overlay_set_size', { width: curW, height: 116, manual: true }).catch(() => {});
    } else {
      void invoke('overlay_set_size', { width: curW, height: effH, manual: true }).catch(() => {});
    }
  }, [cardCollapsed, battleCardVisible]);

  /**
   * ADR-288 §八：PVE 野怪卡可见性。PVE 没有 0x3bc，也不开显示会话，故不走战斗卡的会话门；
   * 协议只在野怪战斗中产出数据（开局出现、结算清空），手动隐藏同样生效。
   */

  // 内容 → 窗口可见性联动（任一面板/提示/确认弹窗可见 → 显示；全部隐藏 → 隐藏窗口）
  // 注：悬浮球为**常驻**（Rust `create_ball_at_setup` 建窗即 visible，应用启动即在），
  // 不再由本窗按 `battleState !== null` 驱动显隐（2026-09-16 对齐 Android 常驻球）。
  const gateDiagRef = useRef('');
  useEffect(() => {
    if (hudCardOnly) return; // 卡片 HUD 窗不驱动透明浮窗显隐
    if (skillPoolOnly) return; // 技能池小窗不驱动透明浮窗显隐
    const lineupShowing = phase === 'starter' && lineupVisible && lineupPayload !== null;
    const whoShowing = whoFirstVisible && whoFirstPayload !== null;
    const anyVisible =
      battleCardVisible || lineupShowing || whoShowing || briefNote !== null || endConfirm;
    // ADR-223 D1 三次修订（2026-10-30）：HUD 档的**对战态**改由**原生分层渲染器**画
    // （透明 WebView2 在本机零像素，已排除 profile/shadow/GPU/DComp）；本窗只在首发阶段
    // 出场承载 LineupPanel（可交互）。原生 HUD 独自跟随游戏窗口，本窗不再跟随。
    // 2026-11-17（ADR-351 P1）：A 档（'5page' 五区）已下线删除——完整面板 = B（'3page'
    // 三页）唯一档；C 仅 `%TEMP%/loy_hud_native_preview` 存在时接管。
    // 判据必须用 effectiveForm（而非 panelForm）：marker 不在 ⇒ 恒 'full' ⇒ 本分支不执行，
    // 任何窗口残留的 'hud' 档状态都不再有杀伤力（此前残留态每拍 overlay_hide 把首发/
    // 战斗面板全部压住 =「开局识别了却什么面板都不出现」的根因）。
    if (effectiveForm === 'hud') {
      void invoke('overlay_hide').catch(() => {});
      void invoke('hud_window_hide').catch(() => {});
      void invoke('hud_native_show', { enabled: battleCardVisible }).catch(() => {});
      return;
    }
    // 门禁留痕（2026-09-21 实机「整局不弹战斗卡」）：有载荷却被压住时把**哪一道门**落盘——
    // 与 Rust `[overlay] 前台检测 active=` 对读即可定位（本次即 fgActive 恒 false 所致）。
    if (!anyVisible && battleState !== null) {
      const reason = `fgActive=${fgActive} userHid=${userHidRef.current} ballReopen=${ballReopen} battleVisible=${battleVisible} sessionEntered=${sessionEntered} battleLive=${battleState.battleLive !== false}`;
      if (reason !== gateDiagRef.current) {
        gateDiagRef.current = reason;
        diagLog('overlay', `战斗卡被门禁压住（有载荷但整窗隐藏）：${reason}`);
      }
    }
    // 确认弹窗必须可交互（否则窗口点击穿透 → 按钮点不动）
    // L-4：走迟滞版（显示即时、隐藏延迟 8s 可取消）——对局中场景横跳不再逐次抖动显隐
    // ADR-223（2026-10-29 实机定案）：HUD 档 = **只读叠层**，整窗不参与交互。
    // 此前 interactive 把 HUD 也算进来 ⇒ 任意状态推送都会把穿透位重设回 false，
    // 覆盖掉 HUD 自己的 overlay_set_click_through(true)，表现为「怎么都不穿透」。
    // HUD 档已在上方提前 return（内容由独立不透明小窗承载）⇒ 走到这里的只有完整面板档，
    // 交互位按完整面板既有语义计算。
    const hudReadOnly = false;
    // dev 诊断：仅在组合变化时留痕一次（定位「载荷到了但 HUD 不出现」）
    const gateSig = `vis=${battleCardVisible} form=${panelForm} preview=${battleState?.preview === true} session=${sessionEntered} phase=${phase} live=${battleState?.battleLive !== false} fg=${fgActive}`;
    if (gateSig !== gateDiagRef.current) {
      gateDiagRef.current = gateSig;
      diagLog('overlay', `渲染门：${gateSig}`);
    }
    void syncWindowWithHysteresis(
      anyVisible,
      !hudReadOnly && (battleCardVisible || lineupShowing || whoShowing || endConfirm),
    );
  }, [
    battleCardVisible,
    battleVisible,
    battleState,
    fgActive,
    ballReopen,
    lineupVisible,
    lineupPayload,
    whoFirstVisible,
    whoFirstPayload,
    briefNote,
    endConfirm,
    panelForm,
    skillPoolOnly,
    syncWindowWithHysteresis,
  ]);
  /**
   * ADR-223 HUD 自驱预览（**dev only**）：浮窗自己每 2s 注入合成载荷，完全不依赖预览页/桥。
   * 开关 = localStorage `hudPreviewVariant`（预览页的推送按钮写它，清空浮窗删它）。
   * 生产构建 `import.meta.env.DEV` 为 false ⇒ 整段不执行。
   */
  useEffect(() => {
    let timer: number | null = null;
    /** 文件开关给的档位（release 验证用；dev 可空）。 */
    let fileVariant: string | null = null;
    const tick = () => {
      // 优先级：localStorage 档位 > 文件档位；**不再 dev 缺省注入**——真机对战时必须让真实
      // 载荷说话（dev 缺省曾把 mock 顶到真实数据上）。预览走预览页按钮或文件标记。
      const raw = readHudPreviewVariant() ?? (fileVariant as string | null);
      if (!raw) return;
      // `full` = 对照档：用合成态渲染**完整面板**（验证浮窗能否画出非 HUD 内容）
      const form: 'hud' | 'full' = raw === 'full' ? 'full' : 'hud';
      const variant = raw === 'spectate' ? 'spectate' : raw === 'edge' ? 'edge' : 'participate';
      setBattleState(parseBattleState(JSON.stringify(buildMockBattleState(variant))));
      setBattleVisible(true);
      setPhase('battle');
      previewModeRef.current = true;
      setPanelForm(form);
    };
    void invoke<string>('debug_hud_preview_variant')
      .then((v) => {
        fileVariant = typeof v === 'string' && v.length > 0 ? v : null;
        if (fileVariant) setPreviewAllowed(true);
        tick();
        timer = window.setInterval(tick, 2000);
      })
      .catch(() => {
        if (import.meta.env.DEV) {
          tick();
          timer = window.setInterval(tick, 2000);
        }
      });
    return () => {
      if (timer !== null) window.clearInterval(timer);
    };
  }, []);

  /** 「结束对局」确认（对齐 Android showEndBattleConfirm 「结束」分支：停止录制 + 收尾）。
   *  用 `stop` 而非 `toggle`：循环若已自动收尾，避免 toggle 反手开新一局。 */
  const confirmEndBattle = () => {
    setEndConfirm(false);
    void invoke('overlay_auto_loop', { action: 'stop' }).catch(() => {});
  };

  // 首发面板回传两通道（对齐 Android MainActivity onAnalyzeLineup / onLineupCanceled）：
  // - 确认 = 「修正完毕，触发首发分析」→ 面板自身转 lead 态，本窗**不收起**面板（等 lead 态建议下发）；
  // - 取消 / 好的 / 关闭 = 收起面板（对齐面板各阶段 hide()）。
  // 原 lineupConfirmed 通道（消费面板首发槽位）已按 Android :528-533 废弃：首发预测 ≠ 首发选择，
  // 实际双方首发以进入战斗后场上头像识别校准为准（S2b 首帧校准）。
  const onLineupCancel = () => {
    setLineupVisible(false);
    void emit(EV_OVERLAY_LINEUP_CANCEL).catch(() => {});
  };
  const onLineupAnalyze = (json: string) => {
    void emit(EV_OVERLAY_LINEUP_ANALYZE, { json }).catch(() => {});
  };

  // 谁先手回传两通道（对齐参考端 whoFirstSelected/whoFirstClosed）
  const onWhoSelect = (json: string) => {
    setWhoFirstVisible(false);
    void emit(EV_OVERLAY_WHO_FIRST_SELECTED, { json }).catch(() => {});
  };
  const onWhoClose = () => {
    setWhoFirstVisible(false);
    void emit(EV_OVERLAY_WHO_FIRST_CLOSED).catch(() => {});
  };

  const lineupShowing = phase === 'starter' && lineupVisible && lineupPayload !== null;
  const whoShowing = whoFirstVisible && whoFirstPayload !== null;

  /**
   * ADR-223 D1 二次修订（2026-10-30）：HUD 档 = 透明分散叠层（本窗）+ 技能池独立窗。
   * 战斗卡可见 ⇒ 拉起技能池窗；回完整面板 / 无战斗 ⇒ 收起。
   * 本 effect 只在透明浮窗内生效（技能池窗自己不再套娃）。
   */
  useEffect(() => {
    if (skillPoolOnly) return;
    if (effectiveForm === 'hud' && battleCardVisible) {
      void invoke('hud_window_show').catch(() => {});
    } else {
      void invoke('hud_window_hide').catch(() => {});
    }
  }, [skillPoolOnly, effectiveForm, battleCardVisible]);

  /** 离开 HUD 档（或未开放）时确保原生渲染器关闭——仅切换时执行一次，不随状态推送重入。 */
  useEffect(() => {
    if (skillPoolOnly) return;
    if (effectiveForm !== 'hud') {
      void invoke('hud_native_show', { enabled: false }).catch(() => {});
    }
  }, [skillPoolOnly, effectiveForm]);

  /**
   * ADR-223 D1 三次修订：HUD 档 → 把 `battleState` 投影成**渲染快照**推给原生渲染器。
   * 布局与文本在前端算（i18n/令牌单源），Rust 只按图元绘制。
   */
  // 方案 C 绑定预载（hud_bindings.json：校准器产出的 元素→游戏框 映射；无文件=代码缺省位）。
  useEffect(() => {
    if (!isTauri()) return;
    void loadHudBindings().catch(() => {});
  }, []);
  useEffect(() => {
    if (skillPoolOnly) return;
    if (effectiveForm !== 'hud') return;
    try {
      const snapshot = buildHudSnapshot(battleState, t);
      void invoke('hud_native_push', { snapshot: JSON.stringify(snapshot) }).catch(() => {});
    } catch (e) {
      diagLog('overlay', `原生 HUD 快照构建失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [skillPoolOnly, effectiveForm, battleState, t]);

  /**
   * ADR-223 D1 二次修订：HUD 档把透明层**铺满游戏窗口**（首发与对战都需要全屏锚点）。
   * 放在这里而不是 BattleHud：首发阶段 BattleHud 尚未挂载，跟随必须已经在跑，
   * 否则首发面板会被挤在 384 宽侧栏里。Rust 开启时顺带**锁定几何**（自动量高让位），
   * 关闭即恢复内容量高档。
   */
  useEffect(() => {
    if (skillPoolOnly) return;
    void invoke('overlay_follow_target', { enabled: effectiveForm === 'hud' }).catch(() => {});
  }, [skillPoolOnly, effectiveForm]);

  // ── 卡片 HUD（1.0.25 既有形态）：不透明外壳 + BattleHud（contained） ──
  // 2026-10-30 回退事故修复：新 UI 未开放时必须回到这一档（本机能正常绘制），
  // 不可降级到「完整面板」（透明浮窗本机零像素 ⇒ 用户什么都看不到）。
  if (hudCardOnly) {
    return (
      <div
        style={{
          height: '100vh',
          boxSizing: 'border-box',
          background: 'linear-gradient(180deg, #13211a 0%, #0d1712 100%)',
          border: '1px solid rgba(120,200,140,0.28)',
          borderRadius: 10,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* 拖动带：无标题栏窗口的唯一移动入口（拖动即 startDragging，由 Tauri drag region 处理） */}
        <div
          data-tauri-drag-region
          onMouseDown={(e) => {
            // 双保险：drag-region 依赖 capability（已补 hud）；显式 startDragging 兜底。
            if (e.button !== 0) return;
            e.preventDefault();
            void import('@tauri-apps/api/window')
              .then((m) => m.getCurrentWindow().startDragging())
              .catch(() => {});
          }}
          title="拖动移动 HUD 窗口"
          style={{
            flex: '0 0 18px',
            cursor: 'grab',
            background: 'rgba(120,200,140,0.10)',
            borderBottom: '1px solid rgba(120,200,140,0.18)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'rgba(200,225,210,0.45)',
            fontSize: 10,
            letterSpacing: 2,
            userSelect: 'none',
            gap: 6,
          }}
        >
          <span>⋯⋯</span>
          {/* 切档入口（HUD 小窗没有标题栏 ⇒ 这里给一个显式按钮，设置页「面板形态」行同效） */}
          <button
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => writePanelForm('full', { preview: false, source: 'hud-bar' })}
            style={{
              pointerEvents: 'auto',
              background: 'rgba(120,200,140,0.16)',
              border: '1px solid rgba(120,200,140,0.35)',
              borderRadius: 6,
              color: '#cfe3d6',
              fontSize: 10,
              padding: '1px 8px',
              cursor: 'pointer',
              letterSpacing: 0,
            }}
          >
            完整面板
          </button>
        </div>
        {/* 内容区：BattleHud 以 absolute 铺满本区（contained 模式） */}
        <div style={{ flex: '1 1 auto', position: 'relative', minHeight: 0 }}>
          {battleState ? (
            <BattleHud contained state={battleState} />
          ) : (
            <div style={{ padding: 16, color: '#8fa79a', fontSize: 12 }}>
              等待对局数据…（HUD 窗口已就绪；对局开始后自动填充）
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── 敌方技能池独立窗（`overlay.html?panel=skillpool`）──
  // 只有这一块是「要滚动/要交互」的，透明叠层整窗穿透承载不了滚动 ⇒ 单独开窗。
  if (skillPoolOnly) {
    return <SkillPoolWindow state={battleState} />;
  }
  if (wildcardOnly) {
    return <WildcardWindow />;
  }

  return (
    // ADR-100 批（2026-10-12 用户实锤「越截越多」）：ADR-099 的「内容根 maxHeight:100vh」
    // 引入了反馈回路死锁——内容根被钳到窗口当前高（100vh），ResizeObserver 量到的就是
    // 被钳后的高度 ⇒ 上报不再增长 ⇒ 窗口锁死在旧高度（叠加 F-68「过小不发 resize」=只降不升）。
    // 正确结构 = 外层滚动容器（height:100vh 固定填满窗口，超高滚动）+ 内层量高代理
    // （自然高度、不受钳制，被 ResizeObserver 量）——量高与窗口高解耦，窗口可长到内容高。
    <SizeModeContext.Provider value={sizeMode}>
    {/* 面板外壳（CORR-UI-005，2026-10-14；**2026-10-15 用户修订：不画上下边界线**）：
        窗口 = 面板本体——固定外壳 + 内滚区（内容在窗口内滚动，禁止整窗滚动的「窗中窗」观感）；
        滚动条全域隐形（见 overlay.html，无任何「外部滚动标识」）。
        原「absolute 上下各一条 1px 固定线」已按用户口径移除（该线为纯装饰、pointerEvents:none，
        移除零影响：不占布局高度，量高链与点击行为口径均不变）。 */}
    <div
      style={{
        height: '100vh',
        position: 'relative',
        overflow: 'hidden',
        boxSizing: 'border-box',
        // ADR-436 D2：CSS Container Query 宿主（@container ov (min-width: 640px) 切换横宽/窄竖）
        containerType: 'inline-size',
        containerName: 'ov',
      }}
    >
    {/* ADR-436 D1：8 向边缘 6px 隐形缩放热区 + 右下角克制视觉斜向抓手。
        根治 `.shadow(true)` + `nc_guard` 下 Tauri 原生拖缩子窗仅剩顶边（only_top=true）的问题，
        直接走 Tauri v2 原生 `startResizeDragging(direction)`（Win32 SC_SIZE），不破白框防线。 */}
    {isTauri() && (battleCardVisible || lineupShowing || whoShowing) && (
      <>
        {(
          [
            { dir: 'North', style: { top: 0, left: 10, right: 10, height: 6, cursor: 'ns-resize' } },
            { dir: 'South', style: { bottom: 0, left: 10, right: 16, height: 6, cursor: 'ns-resize' } },
            { dir: 'West', style: { left: 0, top: 10, bottom: 10, width: 6, cursor: 'ew-resize' } },
            { dir: 'East', style: { right: 0, top: 10, bottom: 16, width: 6, cursor: 'ew-resize' } },
            { dir: 'NorthWest', style: { top: 0, left: 0, width: 12, height: 12, cursor: 'nwse-resize' } },
            { dir: 'NorthEast', style: { top: 0, right: 0, width: 12, height: 12, cursor: 'nesw-resize' } },
            { dir: 'SouthWest', style: { bottom: 0, left: 0, width: 12, height: 12, cursor: 'nesw-resize' } },
          ] as const
        ).map((h) => (
          <div
            key={h.dir}
            data-testid={`overlay_resize_${h.dir}`}
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void getCurrentWebviewWindow().startResizeDragging(h.dir).catch(() => {});
            }}
            style={{ position: 'fixed', zIndex: 90, ...h.style }}
          />
        ))}
        <div
          data-testid="overlay_resize_SouthEast"
          title="斜向拖拽调整窗口大小（双击恢复默认 760×500）"
          onDoubleClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            resumeAutoSize();
          }}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void getCurrentWebviewWindow().startResizeDragging('SouthEast').catch(() => {});
          }}
          style={{
            position: 'fixed',
            right: 0,
            bottom: 0,
            width: 18,
            height: 18,
            zIndex: 95,
            cursor: 'nwse-resize',
            display: 'grid',
            placeItems: 'end',
            padding: 3,
            color: 'rgba(180, 198, 220, 0.58)',
          }}
        >
          <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
            <line x1="4" y1="11" x2="11" y2="4" />
            <line x1="7.5" y1="11" x2="11" y2="7.5" />
          </svg>
        </div>
      </>
    )}
    <div
      style={{
        height: '100%',
        overflowY: 'auto',
        boxSizing: 'border-box',
      }}
    >
    <div
      ref={contentRootRef}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: 8,
        boxSizing: 'border-box',
      }}
    >
      {/* ADR-436 D2：原左下角悬浮「恢复自适应」按钮在自由斜向缩放下会压住底栏「推断」tab
          （违反 CORR-UI-016⑤），已改为双击右下角斜向抓手一键重置默认 760×500。 */}
      {/* PVE 野怪卡（ADR-288 §八）：只读展示，不参与窗口交互位（整窗点击穿透，不挡游戏）。 */}

      {/* 首发面板（四态：loading/result/lead/error，回传确认=分析 / 取消） */}
      {lineupShowing && lineupPayload && (
        <LineupPanel payload={lineupPayload} onCancel={onLineupCancel} onAnalyze={onLineupAnalyze} />
      )}

      {/* 谁先手弹窗（击杀预判角标 + 我方/敌方先手选择回传） */}
      {whoShowing && whoFirstPayload && (
        <WhoFirstPanel payload={whoFirstPayload} onSelected={onWhoSelect} onClosed={onWhoClose} />
      )}

      {/* 战斗五窗卡（纯展示：tab 体系；testid 沿用旧卡供冒烟）。ADR-223 D1：
          panelForm='hud' 时整卡换轨为战场 HUD 紧凑档（同一 battleState 数据层，只分渲染分支）。 */}
      {battleCardVisible && battleState && effectiveForm === 'hud' && hudNativeAllowed && (
        <BattleHud state={battleState} onSwitchFull={togglePanelForm} />
      )}
      {/* HUD 入口 chip（2026-10-30 隐藏）：panelForm 已固定 full，本按钮在未开放新 UI 时
          无实际效果（effectiveForm 恒 full），呈现只会造成「点了没反应」的困惑。
          新 UI 开放（marker）时由 BattleHud 自带入口接管。 */}
      {battleCardVisible && battleState && panelForm === 'full' && (
        <BattleCard
          state={battleState}
          activeTab={activeTab}
          // 点一个 tab 展开、点同名 tab 收起（tab 条即折叠/展开交互，对齐 Android TabBar）
          onTabChange={selectTab}
          // 2026-10-15 用户口径：「隐藏」→「折叠」（折成一行，可再展开；旧 hideAll 仅剩系统路径）
          collapsed={cardCollapsed}
          onToggleCollapsed={() => toggleCardCollapsed()}
          // ADR-118 §2.1：敌方槽位视角（单一来源在 OverlayMain；chips 与 ② 面板名两处入口共用）
          pinnedEnemySlot={pinnedEnemySlot}
          onTogglePinnedSlot={(i) => setPinnedEnemySlot((prev) => (prev === i ? null : i))}
          onClearPinnedSlot={() => setPinnedEnemySlot(null)}
          // ADR-206 B2：三页 IA（推断 tab + 页模型 + E1 回调）。
          inferenceModel={inferenceModel}
          onRequestVariants={handleRequestVariants}
          onStripFocusChange={handleStripFocusChange}
          /* ADR-206 B4（2026-10-29 断链修复）：速度线页 DTO 主窗早已产出，此处此前从未
             传入 ⇒ 恒显「未在局（等待引擎会话）」。 */
          speedPage={battleState.speedPage ?? null}
            advisorModel={advisorModel}
            advisorPremises={advisorPremises}
          advisorMode={advisorMode}
          onAdvisorModeChange={setAdvisorMode}
        />
      )}

      {/* 数字纠偏弹窗已随五窗纯展示化移除（2026-09-16 对齐 Android：浮窗无任何纠偏入口） */}
    </div>
    </div>
    </div>

    {/* ── 窗口级浮层（CORR-UI-004，2026-10-14 用户反馈）：短暂提示与结束确认**固定在
        视口**、不随内容滚动。此前两者内联在滚动内容流里——窗口拉高/内容变长后被滚出
        视野（结束确认排在内容最底部，滚动才能找到，用户「怎么找不到」）。对齐 Android
        showEndBattleConfirm 形态：半透明遮罩 + 居中卡片 + 点遮罩收起（=继续）。 */}
    {/* 短暂提示：视口顶部居中胶囊（纯提示，pointer-events:none 不挡任何点击） */}
    {briefNote !== null && (
      <div
        style={{
          position: 'fixed',
          top: 12,
          left: 0,
          right: 0,
          display: 'flex',
          justifyContent: 'center',
          zIndex: 40,
          pointerEvents: 'none',
        }}
      >
        <div
          data-testid="overlay_brief_note"
          style={{
            maxWidth: '92%',
            padding: '8px 14px',
            borderRadius: 999,
            background: C.panel,
            border: `1px solid ${C.cardBorder}`,
            color: C.text,
            fontSize: 13,
            lineHeight: 1.4,
          }}
        >
          {briefNote}
        </div>
      </div>
    )}
    {/* 结束确认：视口居中模态（遮罩点击 = 「继续」收起，卡片点击消费不穿透） */}
    {endConfirm && (
      <div
        data-testid="overlay_end_confirm_scrim"
        onClick={() => setEndConfirm(false)}
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(0, 0, 0, 0.45)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 50,
        }}
      >
        <div
          data-testid="overlay_end_confirm"
          onClick={(e) => e.stopPropagation()}
          style={{
            width: 260,
            background: C.panel,
            border: '1px solid rgba(74, 144, 217, 0.4)',
            borderRadius: 16,
            padding: '24px 20px 16px',
            display: 'flex',
            flexDirection: 'column',
            boxSizing: 'border-box',
          }}
        >
          <div style={{ color: C.text, fontSize: 16, fontWeight: 600, marginBottom: 8 }}>
            {t('win_overlay_end_battle_title')}
          </div>
          <div style={{ color: 'rgba(255, 255, 255, 0.8)', fontSize: 13, lineHeight: 1.4, marginBottom: 16 }}>
            {t('win_overlay_end_battle_desc')}
          </div>
          <div style={{ display: 'flex', gap: 12 }}>
            <button
              data-testid="overlay_end_confirm_continue"
              onClick={() => setEndConfirm(false)}
              style={{ ...END_BTN, background: '#555555', color: C.text }}
            >
              {t('win_overlay_end_battle_continue')}
            </button>
            <button
              data-testid="overlay_end_confirm_end"
              onClick={confirmEndBattle}
              style={{ ...END_BTN, background: C.danger, color: '#FFFFFF' }}
            >
              {t('win_overlay_end_battle_end')}
            </button>
          </div>
        </div>
      </div>
      )}
    {/* 2026-12-24 反馈引导批 ①：战斗卡首启引导气泡——右上角指向 🐞 报错（一次性；
        点「知道了」/点🐞/10s 超时消失并写 REPORT_HINT_KEY）。 */}
    {reportHintVisible && battleCardVisible && !endConfirm && !feedbackPromptOpen && (
      <div
        data-testid="overlay_report_hint"
        style={{
          position: 'fixed',
          top: 42,
          right: 10,
          width: 232,
          background: C.card,
          border: '1px solid rgba(79, 163, 247, 0.55)',
          borderRadius: 10,
          padding: '10px 12px',
          zIndex: 30,
          boxShadow: '0 4px 18px rgba(0,0,0,0.45)',
        }}
      >
        <div style={{ color: C.text, fontSize: 12, lineHeight: 1.6 }}>
          {t('win_overlay_report_hint_text')}
        </div>
        <button
          data-testid="overlay_report_hint_ok"
          onClick={dismissReportHint}
          style={{
            marginTop: 8,
            border: 'none',
            background: C.brand,
            color: '#FFFFFF',
            fontSize: 12,
            borderRadius: 6,
            padding: '4px 14px',
            cursor: 'pointer',
            float: 'right',
          }}
        >
          {t('win_overlay_report_hint_ok')}
        </button>
      </div>
    )}
    {/* 2026-12-24 反馈引导批 ②：局末补充卡片——本局点过🐞的协议结算后，主窗延迟 hide
        并发 EV_OVERLAY_FEEDBACK_PROMPT；此处居中模态（形态对齐 endConfirm），提交/跳过
        经 reportIssueNote 回传主窗（主窗负责上传 + 统一 hide 收场）。 */}
    {feedbackPromptOpen && (
      <FeedbackPromptCard
        onSubmit={(tags, note) => {
          setFeedbackPromptOpen(false);
          void emit(EV_OVERLAY_USER_ACTION, {
            json: JSON.stringify({ action: 'reportIssueNote', tags, note }),
          }).catch(() => {});
        }}
        onSkip={() => {
          setFeedbackPromptOpen(false);
          void emit(EV_OVERLAY_USER_ACTION, {
            json: JSON.stringify({ action: 'reportIssueNote', tags: [], note: '' }),
          }).catch(() => {});
        }}
      />
    )}
    </SizeModeContext.Provider>
  );
}

// ── 2026-12-24 反馈引导批：局末「补充描述」卡片 ──
//
// 形态 = 居中模态（scrim + 卡片，对齐 endConfirm；点遮罩 = 跳过）。内容 = 预设标签 chips +
// 自定义标签（≤12 字 × 最多 3 个，点已添加的自定义 chip = 删除）+ 描述 textarea（≤1000 字）
// + 提交/跳过。提交需「至少 1 个标签或非空文字」；90s 无交互自动跳过（任何输入重置计时）——
// 结算后浮窗保持是行为变更，不无限期占用桌面。词表/规范化单源 overlayFeedbackNote.ts
// （服务端再做一次 normalize 兜底）。

const FEEDBACK_CUSTOM_TAG_MAX_CHARS = 12;
const FEEDBACK_CUSTOM_TAG_MAX_COUNT = 3;
const FEEDBACK_PROMPT_IDLE_MS = 90_000;

function FeedbackPromptCard(props: {
  onSubmit: (tags: string[], note: string) => void;
  onSkip: () => void;
}) {
  const { t } = useTranslation();
  const [presetSelected, setPresetSelected] = useState<string[]>([]);
  const [customTags, setCustomTags] = useState<string[]>([]);
  const [customInput, setCustomInput] = useState('');
  const [customInputOpen, setCustomInputOpen] = useState(false);
  const [note, setNote] = useState('');

  const tags = normalizeFeedbackTags([...presetSelected, ...customTags]);
  const canSubmit = tags.length > 0 || note.trim().length > 0;

  // 90s 无交互自动跳过：任何状态变化（含每次键入）都重置计时；onSkip 走 ref 取最新闭包。
  const onSkipRef = useRef(props.onSkip);
  onSkipRef.current = props.onSkip;
  useEffect(() => {
    const timer = setTimeout(() => onSkipRef.current(), FEEDBACK_PROMPT_IDLE_MS);
    return () => clearTimeout(timer);
  }, [presetSelected, customTags, note, customInput, customInputOpen]);

  const togglePreset = (tag: string) => {
    setPresetSelected((prev) =>
      prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag],
    );
  };
  const addCustom = () => {
    const tag = customInput.trim().slice(0, FEEDBACK_CUSTOM_TAG_MAX_CHARS);
    if (!tag) return;
    if (customTags.length >= FEEDBACK_CUSTOM_TAG_MAX_COUNT) return;
    if (presetSelected.includes(tag) || customTags.includes(tag)) {
      setCustomInput('');
      return;
    }
    setCustomTags((prev) => [...prev, tag]);
    setCustomInput('');
    setCustomInputOpen(false);
  };

  const chipStyle = (on: boolean) => ({
    border: `1px solid ${on ? C.brand : C.cardBorder}`,
    background: on ? C.brand : C.rowBg,
    color: on ? '#FFFFFF' : C.textBody,
    fontSize: 12,
    borderRadius: 999,
    padding: '3px 10px',
    cursor: 'pointer',
    flexShrink: 0,
  });
  const miniBtnStyle = {
    border: `1px solid ${C.cardBorder}`,
    background: 'transparent',
    color: C.textBody,
    borderRadius: 6,
    padding: '3px 10px',
    fontSize: 12,
    cursor: 'pointer',
  } as const;

  return (
    <div
      data-testid="overlay_feedback_prompt_scrim"
      onClick={props.onSkip}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 50,
      }}
    >
      <div
        data-testid="overlay_feedback_prompt"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 300,
          background: C.panel,
          border: '1px solid rgba(74, 144, 217, 0.4)',
          borderRadius: 16,
          padding: '18px 16px 14px',
          display: 'flex',
          flexDirection: 'column',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ color: C.text, fontSize: 15, fontWeight: 600, marginBottom: 6 }}>
          {t('win_overlay_feedback_prompt_title')}
        </div>
        <div style={{ color: 'rgba(255,255,255,0.8)', fontSize: 12, lineHeight: 1.55, marginBottom: 12 }}>
          {t('win_overlay_feedback_prompt_desc')}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {FEEDBACK_PRESET_TAGS.map((tag, i) => (
            <button
              key={tag}
              data-testid={`overlay_feedback_tag_preset_${i}`}
              onClick={() => togglePreset(tag)}
              style={chipStyle(presetSelected.includes(tag))}
            >
              {tag}
            </button>
          ))}
          <button
            data-testid="overlay_feedback_tag_custom_add"
            onClick={() => setCustomInputOpen((v) => !v)}
            style={{ ...chipStyle(false), borderStyle: 'dashed', color: C.textDim }}
          >
            {t('win_overlay_feedback_custom_add')}
          </button>
          {customTags.map((tag, i) => (
            <button
              key={tag}
              data-testid={`overlay_feedback_tag_custom_${i}`}
              onClick={() => setCustomTags((prev) => prev.filter((x) => x !== tag))}
              style={chipStyle(true)}
              title={t('win_overlay_feedback_custom_remove_hint')}
            >
              {tag} ✕
            </button>
          ))}
        </div>
        {customInputOpen && (
          <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
            <input
              data-testid="overlay_feedback_custom_input"
              value={customInput}
              maxLength={FEEDBACK_CUSTOM_TAG_MAX_CHARS}
              onChange={(e) => setCustomInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addCustom();
              }}
              placeholder={t('win_overlay_feedback_custom_placeholder')}
              style={{
                flex: 1,
                background: C.rowBg,
                color: C.text,
                border: `1px solid ${C.cardBorder}`,
                borderRadius: 6,
                padding: '4px 8px',
                fontSize: 12,
                outline: 'none',
              }}
            />
            <button data-testid="overlay_feedback_custom_ok" onClick={addCustom} style={miniBtnStyle}>
              {t('win_overlay_feedback_custom_ok')}
            </button>
          </div>
        )}
        <textarea
          data-testid="overlay_feedback_note"
          value={note}
          maxLength={FEEDBACK_NOTE_MAX_CHARS}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t('win_overlay_feedback_text_placeholder')}
          style={{
            width: '100%',
            minHeight: 64,
            boxSizing: 'border-box',
            background: C.rowBg,
            color: C.text,
            border: `1px solid ${C.cardBorder}`,
            borderRadius: 8,
            padding: '7px 9px',
            fontSize: 12,
            lineHeight: 1.5,
            resize: 'none',
            outline: 'none',
            fontFamily: 'inherit',
          }}
        />
        <div style={{ textAlign: 'right', color: C.textDim, fontSize: 10, margin: '2px 0 8px' }}>
          {note.length}/{FEEDBACK_NOTE_MAX_CHARS} · {t('win_overlay_feedback_idle_hint')}
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button
            data-testid="overlay_feedback_prompt_skip"
            onClick={props.onSkip}
            style={{
              flex: 1,
              border: 'none',
              borderRadius: 8,
              padding: '7px 0',
              fontSize: 13,
              cursor: 'pointer',
              background: '#555555',
              color: C.text,
            }}
          >
            {t('win_overlay_feedback_skip')}
          </button>
          <button
            data-testid="overlay_feedback_prompt_submit"
            disabled={!canSubmit}
            onClick={() => props.onSubmit(tags, note.trim())}
            style={{
              flex: 1,
              border: 'none',
              borderRadius: 8,
              padding: '7px 0',
              fontSize: 13,
              cursor: canSubmit ? 'pointer' : 'not-allowed',
              background: C.good,
              color: '#FFFFFF',
              opacity: canSubmit ? 1 : 0.45,
            }}
          >
            {t('win_overlay_feedback_submit')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── 五窗战斗卡 ──

/** 浮窗战斗卡 props（纯展示：只有 tab 展开/收起 + 隐藏两个交互，对齐 Android BattleOverlayPanel）。 */
// ── 2026-10-19 技能区与分区重构（用户口径） ──
//
// 布局目标：分页与纵向全览**同源同内容**；分页 = 单区视图，全览 = 可折叠多区。
// 区域顺序（2026-10-20 用户口径 · 纵向全览自上而下）：我方技能 → 敌方技能+配置推断 →
// AI 军师 → 回合动态 → 血能/场面（血能是「结果」，放最后便于一眼扫完）。分页 tab 同序。
// 技能区展示**全部技能**（含状态/防御技）+ 真图标；悬停攻击技能按对侧可能防御技
// 实时切换伤害区间，听桥/硬门额外显示反伤。

/** B 三页 + 验证面两段（ADR-351 P1：旧五区 id `mySkills`/`enemySkills` 随 A 档下线移除）。 */
type SectionId = 'field' | 'advice' | 'turnlog' | 'inference' | 'speed';

/** 三页 IA 的页序（默认页/记忆映射与 BattleCard 渲染共用本常量）。 */
const PAGES_3: SectionId[] = ['inference', 'speed', 'advice'];

const SECTION_USAGE_KEY = 'loyshowdown_desktop_assistant.overlay.sectionUsage.v1';

/**
 * 2026-12-24 反馈引导批：战斗卡「🐞 报错」首启引导气泡的一次性标记（浮窗独立 profile 的
 * localStorage，write-once）。**消失时才写**——没看到就不算看过（窗口提前被关则下次战斗卡
 * 再现时会再提示一次）。清浮窗数据 = 重新引导一次（可接受）。
 */
const REPORT_HINT_KEY = 'loyshowdown_desktop_assistant.overlay.reportHint.v1';

/**
 * 分区使用埋点（用户口径：后台看哪些区域被展示最多，据此调整内容）。
 *
 * 落 Rust `assistant.log`（scope=overlay-section），同时累计 localStorage 计数；
 * 聚合时按 `section` 统计 `view`（分页切到该区）即可。
 * ADR-351 P1（2026-11-17）：A 档下线 ⇒ `layout`/`ia` 维度随之废弃（旧五区 stack 展开
 * 埋点与 IA 切换对比依据不复存在）。
 */
function logSectionEvent(section: SectionId, action: 'view' | 'expand' | 'collapse'): void {
  try {
    const raw = localStorage.getItem(SECTION_USAGE_KEY);
    const counts = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    counts[section] = (counts[section] ?? 0) + 1;
    localStorage.setItem(SECTION_USAGE_KEY, JSON.stringify(counts));
    diagLog('overlay-section', JSON.stringify({ section, action, count: counts[section] }));
    // ADR-206 §7/B6：服务端事件（`overlay_page`，events.json 已登记）。
    trackEvent(TrackEvents.OVERLAY_PAGE, {
      page: section,
      action,
    });
  } catch {
    // 埋点失败不影响界面
  }
}

interface FocusPetInfo {
  slot: number | null;
  /** 身份名（协议/名单口径；技能面/号位查找键，**不得**替换成退化名）。 */
  name: string;
  form: string;
  /** 显示名/形态（萌化退化后 = 引擎当前形态；身份查找仍用 name/form）。 */
  displayName?: string;
  displayForm?: string;
  isActive: boolean;
}

/** 聚焦精灵：slot 有效 → 该槽；null/越界 → 跟随场上。 */
function focusPetOf(side: SideView, slot: number | null): FocusPetInfo {
  const rosterPet = slot != null && slot >= 0 ? side.roster[slot] : undefined;
  // 局3 #1（2026-11-12）：出战位未判定（activeName 空）但名单已有**已揭示**精灵时，
  // 焦点回落到第一只已揭示 —— 否则焦点名恒 '—' ⇒ 配置/使用率/已观测**全部查不到键**
  // ⇒ 整面落图鉴学习面（用户实机"明明有 Bwiki/麦服使用率却用图鉴兜底"）。
  // 注意：回落**只用来查表**，不以"场上"呈现（isActive 仍按真实 activeName 判）。
  const revealed = side.roster.find((p) => (p.name || '').trim().length > 0);
  const name = rosterPet?.name || side.activeName || revealed?.name || '—';
  const isActive = !!side.activeName && normalizeNameForLookup(name) === normalizeNameForLookup(side.activeName);
  const form = rosterPet?.form || (isActive ? side.activeForm : '') || '';
  // 萌化退化：协议身份名/形态保持原样（技能面按身份查），仅显示层换成引擎当前形态。
  const devolved = isActive && (side.moeStacks ?? 0) > 0 && !!side.engineActiveName;
  return {
    slot: rosterPet ? slot : null,
    name,
    form,
    ...(devolved ? { displayName: side.engineActiveName, displayForm: '' } : {}),
    isActive,
  };
}

/** 信念观测原因 → 用户可读文案（引擎原始 reason 保留技术细节，不直接上屏英文）。 */
function beliefReasonText(reason?: string | null): string | null {
  const raw = (reason ?? '').trim();
  if (!raw) return null;
  if (raw.includes('rejected skill not carried by attacker')) {
    const skill = raw.split(':').slice(1).join(':').trim();
    return skill
      ? `观测被拒：攻击者技能面尚未登记【${skill}】（随后按已观测技术回写到引擎）`
      : '观测被拒：攻击者技能面尚未登记该技能（随后按已观测技术回写）';
  }
  if (raw.includes('正向模型无候选')) {
    const side = raw.includes('Defense') ? '防御' : '攻击';
    return `观测与当前推断不一致：无法用当前技能/${side}输入复现该伤害，已保留旧推断`;
  }
  if (raw.includes('contradiction')) {
    return '观测与当前推断不一致（已保留旧推断）';
  }
  return raw;
}

/** 血能/场面区：双方HP+能量、队伍状态、速度线、场面细分。 */
function FieldSection(props: {
  state: BattleStateView;
  myFocus: FocusPetInfo;
  enemyFocus: FocusPetInfo;
  onSelectMy: (slot: number | null) => void;
  onSelectEnemy: (slot: number | null) => void;
}) {
  return (
    <>
      <HpPanel state={props.state} />
      <AlivePanel
        state={props.state}
        myPinnedSlot={props.myFocus.slot}
        pinnedSlot={props.enemyFocus.slot}
        onToggleMySlot={props.onSelectMy}
        onToggleSlot={props.onSelectEnemy}
      />
      <SpeedLinePanel info={props.state.staticInfo} />
      <SupervisionPanel state={props.state} supervision={props.state.supervision} section="field" spectate={props.state.viewMode === 'spectate'} />
    </>
  );
}


/** 浮窗战斗卡 props（纯展示：只有 tab 展开/收起 + 隐藏两个交互，对齐 Android BattleOverlayPanel）。 */
interface BattleCardProps {
  state: BattleStateView;
  /** 激活 tab：0=推断 1=速度线 2=AI军师；-1 = 全部收起（仅留 tab 条）。 */
  activeTab: number;
  /** ADR-206 B4：速度线页 DTO（主窗装配）。 */
  speedPage?: { dreamland: boolean; rows: SpeedRow[] } | null;
  /** 点 tab 切换（点同名由调用方折为 -1） */
  onTabChange: (i: number) => void;
  /** 2026-10-15 用户口径「隐藏改成折叠，折成一行」：折叠态只留标题行，内容整体藏起可再展开
   *  （取代旧「隐藏全部」按钮语义——hideAll 仅剩结算收尾等系统路径在用）。 */
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** ADR-118 §2.1：敌方槽位视角（null=跟随场上）——单一来源在 OverlayMain */
  pinnedEnemySlot: number | null;
  /** 点同槽切换钉选/取消（存活面板 chips 入口） */
  onTogglePinnedSlot: (i: number) => void;
  /** 「回到场上」清空钉选 */
  onClearPinnedSlot: () => void;
  /** ADR-206 B2：推断页模型（主窗装配；null = 未在局，组件显示空态）。 */
  inferenceModel: InferencePageModel | null;
  /** ADR-206 D4/B5：军师页模型（双列 + 指挥档）与文本档位。 */
  advisorModel: AdvisorPageModel | null;
  /** 局9：军师前提条（由父组件按 DTO 计算）。 */
  advisorPremises: AdvisorPremise[];
  advisorMode: 'command' | 'analysis';
  onAdvisorModeChange: (mode: 'command' | 'analysis') => void;
  /** ADR-206 B2：E1 二级窗请求回调（主窗调 wasm；浮窗保持纯视图 ADR-095）。 */
  // ADR-404 F：回包带拒算原因码（preview 为空时弹层按原因如实显示）。
  onRequestVariants: (
    req: VariantsRequest,
  ) => Promise<VariantsResponse<SkillVariantsPreview | DefenseScenarioPreview>>;
  /** ★ ADR-404 G+H：推断页「当前选中的精灵」回流（槽 0 基；null = 跟随场上）——技能条按它算。 */
  onStripFocusChange: (side: 'my' | 'enemy', slot: number | null) => void;
  /** ADR-206 B2：敌方候选防御技（E1 入参；主窗按敌方出战形态组好）。 */
}

function BattleCard(props: BattleCardProps) {
  const { t } = useTranslation();
  // ADR-316 D2（2026-11-08）：**取消正文 340 内滚上限**——B 三页按内容自适应
  // （Rust SIZE_ARBITER 量高）。340 是旧五区竖条的产物，留着会让「推断页 3×3 + 威胁条」
  // 在页面内再套第二层滚动（双重滚动条 + 底栏被顶出视野）。
  const bodyCap: number | 'none' = 'none';
  const s = props.state;
  const weather = weatherLabel(s.weather, t);
  // 结束态标题后缀（对齐 Android HeaderBar finishedText：我方胜 / 敌方胜 / 已结束）
  const finishedText = s.finished
    ? ` · ${s.winner === 0 ? t('win_overlay_settlement_my_win') : s.winner === 1 ? t('win_overlay_settlement_enemy_win') : t('win_overlay_phase_finished')}`
    : '';
  // B1-4 溯源徽标（仅协议真值参与显示值的来源时出现；纯视觉 ⇒ null）
  const truthBadge = truthSourceBadgeText(s.truth_used, s.display_source, t);
  // P2.3d：面板数据缺口（机读码 → 人话；同类合并，最多 3 条）——见 panelGapLabels。
  const gapLabels = panelGapLabels(t, s.protocol?.panelGaps);
  /**
   * 页头诊断图标是否高亮（ADR-316 §8 页头口径）。
   *
   * 判据 = 采集通道未建立（总帧 0）/ 驱动层零收包（ps_recv 0）/ 存在数据缺口。
   * **不能**用「对账无差异」当健康信号——通道死时两边全空的差异 0 是平凡真（L1-019）。
   */
  const panelHealthBad =
    s.supervision?.captureTotalFrames === 0 ||
    s.supervision?.capturePsRecv === 0 ||
    gapLabels.length > 0;
  // 2026-10-20 用户口径：🐞 报错按钮固定在吸顶标题行（旧位置在回合分区底部，用户不会
  // 拉到最下方）；点击即轻反馈，3s 后恢复。刷新按钮（↻ 重新识别技能）已按用户口径移除。
  const [reportAck, setReportAck] = useState(false);
  const reportAckTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 2026-10-20 Beta：一键上传账本（⬆）——只发动作给主窗，token/网关/zip 打包都在主窗。
  const [ledgerAck, setLedgerAck] = useState<'idle' | 'sending'>('idle');
  const ledgerAckTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (reportAckTimer.current) clearTimeout(reportAckTimer.current);
      if (ledgerAckTimer.current) clearTimeout(ledgerAckTimer.current);
    },
    [],
  );
  // ADR-438 D2：付费模型闸（本地模型军师）。当前恒 free ⇒ locked 分支不出现；
  // 付费上线后 Rust 单点返回 locked 即在此渲染「即将上线」占位（不影响其余两页）。
  const [advisorFeature, setAdvisorFeature] = useState<FeatureState>('free');
  useEffect(() => {
    let alive = true;
    void getFeatureState('local_model_advisor').then((state) => {
      if (alive) setAdvisorFeature(state);
    });
    return () => {
      alive = false;
    };
  }, []);

  // ── 2026-10-19 分区/技能联动状态 ──
  // ADR-206 B2：推断页 UI 态（方向/两侧选中槽；不进页模型——模型只承载数据）。
  const [inferDirection, setInferDirection] = useState<AttackDirection>('my');
  const [inferMySlot, setInferMySlot] = useState(0);
  const [inferEnemySlot, setInferEnemySlot] = useState(0);
  // ADR-436 D4（2026-12-01 用户拍板）：
  // 1) 合法动作属开发对账能力，整体迁入诊断页默认折叠区（不再占军师主画面 1/3 屏高）；
  // 2) LLM 讲解区二态直白呈现：有配置模型 API 直接呈现解读，无配置呈现「请先配置模型 API + 前往配置」，
  //    去掉旧折叠按钮与 39 字折行教程。
  const legalActionsForDiag = s.my.activeUnconfirmed ? (
    <div style={{ fontSize: 'var(--ov-fs-meta)', color: C.warn, lineHeight: 1.5 }}>
      {t('win_overlay_legal_actions_active_unconfirmed')}
    </div>
  ) : (
    <LegalActionsPanel
      data={s.legalActions}
      uncalibrated={s.advice.degradedReason === 'skill_uncalibrated'}
    />
  );
  // ADR-474 D2：未就绪不发布动作名（null = 推演中；旧载荷无就绪键 ⇒ 保持旧行为）。
  const adviceReasonName = adviceBestActionName(s.advice);
  // ADR-206 D4/B5 + ADR-436 D4：军师页（顶置推荐主卡 + 双列 Top4 + LLM 二态）。
  // ADR-438 D2：付费闸 locked ⇒ 军师页位置渲染简洁占位（当前恒 free，零可见变化）。
  const advisorSection =
    advisorFeature === 'locked' ? (
      <div
        data-testid="overlay_advisor_locked"
        style={{ padding: '14px 0', textAlign: 'center', color: C.textDim, fontSize: 'var(--ov-fs-sub)' }}
      >
        本地模型军师 · 功能即将上线
      </div>
    ) : (
      <>
      <ForcedSwitchPanel data={s.forcedSwitch} />
      {s.forcedSwitch?.active ? (
        <div style={{ padding: '10px 0', fontSize: 'var(--ov-fs-sub)', color: C.textDim }}>
          {t('overlay_forced_switch_advice_paused')}
        </div>
      ) : props.advisorModel ? (
        <AdvisorPage
          model={props.advisorModel}
          mode={props.advisorMode}
          onModeChange={props.onAdvisorModeChange}
          analysis={{
            summary: s.advice.summary,
            reason: adviceReasonName ? `推荐 ${adviceReasonName}` : '',
            annotations: s.advice.annotations ?? [],
          }}
          planLine={s.planLine ?? null}
          planReplanAdvice={s.planReplanAdvice ?? null}
        />
      ) : (
        <div style={{ padding: '14px 0', textAlign: 'center', color: C.textDim, fontSize: 'var(--ov-fs-sub)' }}>
          军师装配中（等待本回合建议）
        </div>
      )}
      {props.advisorModel?.explainAvailable ? (
        <div data-testid="overlay_explain_block">
          {/* ADR-460 P3：编排在主窗；本组件只订阅 DTO 渲染 + 手动触发回传。 */}
          <AdvisorExplainSection />
        </div>
      ) : null}
      </>
    );

  // ADR-206 B4：3page IA = 推断 / 速度线 / AI军师 + 页头「诊断」。
  const [verifyMode, setVerifyMode] = useState<'off' | 'turns' | 'field'>('off');
  /** ADR-316 D1：诊断页开关（页头「诊断」入口）。 */
  const [diagOpen, setDiagOpen] = useState(false);
  const myActiveSpeedSlot = useMemo(() => {
    const idx = props.inferenceModel?.mySide.pets.findIndex((p) => p.onField) ?? -1;
    return idx >= 0 ? idx : undefined;
  }, [props.inferenceModel]);
  const enemyActiveSpeedSlot = useMemo(() => {
    const idx = props.inferenceModel?.enemySide.pets.findIndex((p) => p.onField) ?? -1;
    return idx >= 0 ? idx : undefined;
  }, [props.inferenceModel]);
  // ★ ADR-439 D2（2026-12-01 用户拍板「选中槽为唯一焦点」）：推断页把实际选中槽上抛到壳层，
  // 速度线据此高亮同一只——旧实现速度线只标「场上」（findIndex(onField)），与推断页选中脱节。
  const [focusMySlot, setFocusMySlot] = useState<number | null>(null);
  const [focusEnemySlot, setFocusEnemySlot] = useState<number | null>(null);
  /** ADR-450 D6：焦点审计去重签名（只记变化，不刷屏）。 */
  const focusAuditSigRef = useRef('');
  const handleEffectiveSlots = useCallback((my: number, enemy: number) => {
    setFocusMySlot(my >= 0 ? my : null);
    setFocusEnemySlot(enemy >= 0 ? enemy : null);
    // ADR-450 D6：`[focus-audit]` —— 推断页选中是速度线高亮的唯一来源；记下变化，
    // 实机可判「速度线高亮的是哪只、是否尸体/替补」。
    const sig = `${my}|${enemy}`;
    if (focusAuditSigRef.current !== sig) {
      focusAuditSigRef.current = sig;
      diagLog('focus-audit', `focusMy=${my} focusEn=${enemy}`);
    }
  }, []);
  const speedSection = props.speedPage ? (
    <SpeedPage
      rows={props.speedPage.rows}
      dreamland={props.speedPage.dreamland}
      myActiveSlot={myActiveSpeedSlot}
      enemyActiveSlot={enemyActiveSpeedSlot}
      // ★ ADR-439 D2：与推断页共享同一焦点（选中槽为唯一源）。
      selectedMySlot={focusMySlot ?? undefined}
      selectedEnemySlot={focusEnemySlot ?? undefined}
      myNature={s.my.roster.map((r) => r.natureName)}
      enemyNature={s.enemy.roster.map((r) => r.natureName)}
      myTrait={s.my.roster.map((r) => r.traitName)}
      enemyTrait={s.enemy.roster.map((r) => r.traitName)}
      myIv={s.my.roster.map((r) => r.ivText)}
      enemyIv={s.enemy.roster.map((r) => r.ivText)}
    />
  ) : (
    <div style={{ padding: '14px 0', textAlign: 'center', color: C.textDim, fontSize: 'var(--ov-fs-sub)' }}>
      未在局（等待引擎会话）
    </div>
  );
  const inferenceSection = props.inferenceModel ? (
    <InferencePage
      model={props.inferenceModel}
      direction={inferDirection}
      onDirectionChange={setInferDirection}
      mySlot={inferMySlot}
      enemySlot={inferEnemySlot}
      onSlotChange={(side, slot) => {
        if (side === 'my') setInferMySlot(slot);
        else setInferEnemySlot(slot);
      }}
      requestVariants={props.onRequestVariants}
      onStripFocusChange={props.onStripFocusChange}
      onEffectiveSlots={handleEffectiveSlots}
    />
  ) : (
    <div style={{ padding: '14px 0', textAlign: 'center', color: C.textDim, fontSize: 12 }}>
      未在局（等待引擎会话）
    </div>
  );
  // 我方聚焦槽位（null = 跟随场上）；敌方聚焦复用 ADR-118 的 pinnedEnemySlot。
  const [myFocusSlot, setMyFocusSlot] = useState<number | null>(null);
  /**
   * ★ ADR-351 B10（P3 Batch C，2026-11-17）：我方焦点的回落裁决**改由快照 focus
   * 解析**。原 2026-11-13 局6「名字≠当前出战 ⇒ 清钉」本地 effect 删除——规则单点 =
   * Rust `resolve_focus`（仅阵亡/槽缺席回落；**钉选场下存活替补是合法用法**，不因
   * 换人自动释放）。语义变化（用户可见，已登记 ADR-351 P3 Batch C 差异表）：局6 口径
   * 下钉替补会立即被清，现与 Android 对齐为「钉住即保留，阵亡才回落」。
   */
  useEffect(() => {
    if (!isTauri()) return;
    // 回流：我方钉选 → 主窗 PanelInput.focus（槽 1..=6；敌方钉选优先携带——单焦点契约）。
    void emit(
      EV_OVERLAY_USER_ACTION,
      { json: JSON.stringify({ action: 'panelFocusMy', slot: myFocusSlot == null ? null : myFocusSlot + 1 }) },
    ).catch(() => {});
  }, [myFocusSlot]);
  useEffect(() => {
    const focus = s.protocol?.panel?.focus;
    const sent = s.protocol?.panelFocusSent;
    if (!focus || !sent) return;
    if (myFocusSlot == null) return;
    if (sent.my !== myFocusSlot + 1) return; // 本拍所发守卫（含敌方钉选优先携带的拍）
    if (focus.kind === 'pinned' && focus.side === 'my') return;
    if (focus.kind === 'followActive') {
      diagLog('overlay', `我方钉选槽 ${myFocusSlot} 已被快照裁决回落（阵亡/槽缺席）⇒ 跟随场上（ADR-351 B10）`);
      setMyFocusSlot(null);
    }
  }, [s.protocol, myFocusSlot]);
  // 聚焦消费方 = 血能/场面区（FieldSection → AlivePanel 的我方 chips 钉选/高亮）。
  const myFocus = useMemo(() => focusPetOf(s.my, myFocusSlot), [s.my, myFocusSlot]);
  const enemyFocus = useMemo(
    () => focusPetOf(s.enemy, props.pinnedEnemySlot),
    [s.enemy, props.pinnedEnemySlot],
  );

  // 分页模式切换即记一次「该区被查看」（后台按 section 聚合）。
  // 3page IA 的页 → section 映射：0 推断 / 1 速度线 / 2 AI军师；
  // 「验证」开启时覆盖为 turnlog / field（诊断页入口，不占 tab 位）。
  // 页序常量已上提为模块级 `PAGES_3`（默认页/记忆映射与本处共用同一份，L1-016）。
  /**
   * ★ 2026-11-28 用户口径（原文）：「协议真值的唯一性是只在某些地方，不应该成为整个系统的
   * 绊脚石」——模式**判定未落定**（`unknown`）不再收缩面板：推断/速度线/回合照常渲染
   * （估算标「推断」，不冒充真值），只有**确认观战**（`spectate`）才整块隐藏推算与解释性文本。
   *
   * 旧口径（ADR-414 AD-3 二轮：unknown 也按观战收口）导致 PVE/无回合流（机幕方舟）场景把
   * 整个推断页藏掉 ⇒ 已按本条改写；「spectate 不推算」部分继续有效（观战视角是指派视角，
   * 「敌技→我方」数值无意义）。
   */
  const spectateMode = s.viewMode === 'spectate';
  /** 解释性文本 / 推算的渲染开关（spectate 之外都开；缺失 viewMode 的旧载荷按参战）。 */
  const estimatesMode = (s.viewMode ?? 'participate') !== 'spectate';
  const activeSection: SectionId | null = spectateMode
    ? // 确认观战：唯一一段（模式无关的回合动态，协议真值账本）
      'turnlog'
    : props.activeTab < 0
      ? null
      : verifyMode === 'turns'
        ? 'turnlog'
        : verifyMode === 'field'
          ? 'field'
          : PAGES_3[props.activeTab] ?? null;
  useEffect(() => {
    if (activeSection) {
      logSectionEvent(activeSection, 'view');
    }
  }, [activeSection]);
  // 2026-10-30 分页偶发缺陷取证（用户报：内容空白/串页、数据不刷新、数据错误）：
  // 把「tab + 验证面 + 实际 section + 数据指纹」在每次变化时落盘，
  // 复现时按同一行即可判定是「映射越界（section=null）」还是「section 对但数据旧」。
  useEffect(() => {
    diagLog(
      'overlay',
      `IA：tab=${props.activeTab} verify=${verifyMode} section=${activeSection ?? 'null'} ` +
        `turn=${s.turn ?? '-'} view=${s.viewMode ?? '-'} skills=${(s.enemy?.skills ?? []).length} ` +
        `hp=${Math.round(s.my?.hpPct ?? 0)}/${Math.round(s.enemy?.hpPct ?? 0)}`,
    );
  }, [props.activeTab, verifyMode, activeSection, s.turn, s.viewMode]);

  // ADR-460 P3：每决策点 `[llm-audit]` 的唯一来源已迁到主窗管线容器（advisorLlmPipeline）。
  // 浮窗不再按 tab/挂载态记审计行——旧实现正是 97/97 条 `tab_hidden` 的来源；本窗只渲染
  // 主窗广播的 LLM DTO（见 AdvisorExplainSection）。

  /**
   * 2026-10-20 用户口径：报错按钮固定在顶部标题行（替换原「↻ 刷新技能」按钮）。
   * 报错载荷 = 当前面板显示态 + 最近 6 回合动作 + 推算/状态栏；主窗再补协议真值、
   * 引擎快照、五段轨迹（ADR-172）后写文件并上传。
   */
  const reportIssueButton = (
    <button
      data-testid="overlay_report_issue"
      onClick={() => {
        setReportAck(true);
        if (reportAckTimer.current) clearTimeout(reportAckTimer.current);
        reportAckTimer.current = setTimeout(() => setReportAck(false), 3000);
        const view = {
          turn: s.turn,
          phase: s.phase,
          my: {
            activeName: s.my.activeName,
            hp: s.my.hp,
            hpMax: s.my.hpMax,
            aliveCount: s.my.aliveCount,
            roster: s.my.roster,
            skills: s.my.skills,
          },
          enemy: {
            activeName: s.enemy.activeName,
            hp: s.enemy.hp,
            hpMax: s.enemy.hpMax,
            aliveCount: s.enemy.aliveCount,
            roster: s.enemy.roster,
            skills: s.enemy.skills,
            belief: s.enemy.belief,
            beliefsBySlot: s.enemy.beliefsBySlot,
          },
          protocol: s.protocol,
          advice: s.advice,
          fieldState: s.supervision?.fieldState ?? null,
          rounds: (s.supervision?.rounds ?? []).slice(-6),
          lastDiff: s.supervision?.lastDiff ?? '',
        };
        void emit(EV_OVERLAY_USER_ACTION, {
          json: JSON.stringify({ action: 'reportIssue', view }),
        }).catch(() => {});
      }}
      title={
        reportAck
          ? '已记录：正在写本地快照并上传服务器'
          : '报错快照：记录当前回合动作、面板显示内容、实测全量状态、引擎槽表/纪元、最近 5 回合轨迹与最近日志尾（自动脱敏），并上传服务器——无需手动找日志文件'
      }
      style={{
        border: `1px solid ${reportAck ? C.good : C.danger}`,
        background: 'transparent',
        color: reportAck ? C.good : C.danger,
        borderRadius: 6,
        fontSize: 10,
        padding: '2px 8px',
        cursor: 'pointer',
        flexShrink: 0,
      }}
    >
      {reportAck ? '🐞 已记录' : '🐞 报错'}
    </button>
  );

  /**
   * 2026-10-20 Beta 数据管道：一键上传本局账本（⬆）。
   * 只发动作给主窗——主窗持有登录 token/网关地址，Rust 负责 zip 打包与 multipart 上传。
   * 默认包不含 raw 协议帧（NDJSON + manifest + 结算截图）。
   */
  const uploadLedgerButton = (
    <button
      data-testid="overlay_upload_ledger"
      onClick={() => {
        setLedgerAck('sending');
        if (ledgerAckTimer.current) clearTimeout(ledgerAckTimer.current);
        ledgerAckTimer.current = setTimeout(() => setLedgerAck('idle'), 4000);
        void emit(EV_OVERLAY_USER_ACTION, {
          json: JSON.stringify({ action: 'uploadLedger', includeRaw: false }),
        }).catch(() => {});
      }}
      title="上传本局账本（NDJSON + 结算截图；默认不含原始数据帧）"
      style={{
        border: `1px solid ${ledgerAck === 'sending' ? C.good : C.cardBorder}`,
        background: 'transparent',
        color: ledgerAck === 'sending' ? C.good : C.textDim,
        borderRadius: 6,
        fontSize: 10,
        padding: '2px 8px',
        cursor: 'pointer',
        flexShrink: 0,
      }}
    >
      {ledgerAck === 'sending' ? '⏳' : '⬆'}
    </button>
  );

  // ── 各分区内容（血能场面 / 回合动态 = 诊断·观战验证面；推断/速度线/军师 = 三页本体） ──
  const fieldSection = (
    <FieldSection
      state={s}
      myFocus={myFocus}
      enemyFocus={enemyFocus}
      onSelectMy={(slot) => setMyFocusSlot((prev) => (prev === slot ? null : slot))}
      onSelectEnemy={(slot) => (slot == null ? props.onClearPinnedSlot() : props.onTogglePinnedSlot(slot))}
    />
  );
  // 2026-10-22（用户裁定）：移除「回合动态」上方不可编辑文字块（原 TurnLogPanel/ActionsPanel：
  // 本回合进行中行 + 最近 3 回合重复文本 + 协议原始宣告 + 归属待定/先手按钮）——与下方可修正
  // 账本重复，且内容停在成文时刻（归属启发式 + F-43① 视觉覆盖协议名的错误无从修正）。现回合
  // 动态只保留可修正账本（SupervisionPanel rounds）：行内点选改归属/技能名/伤害、拖动改序、
  // 跨回合拖动、补录与删除；归属修正走行内精灵名点选（同 skill_id 沉淀到跨局修正表）。
  // 2026-11-01（实机局：回合动态整局空白 + 不自动结束）：本局协议**回合流缺失**时诚实提示，
  // 不让用户以为是面板 bug。判据 = 引擎已进对局（turn ≥ 1）但协议回合号仍为 0 且无任何回合行。
  const protocolTurnStreamMissing =
    (typeof s.turn === 'number' ? s.turn : 0) >= 1 &&
    (s.protocol?.roundNo ?? 0) === 0 &&
    (s.supervision?.rounds?.length ?? 0) === 0;
  const turnlogSection = (
    <div style={{ maxHeight: 340, minHeight: 120, overflowY: 'auto', overflowX: 'hidden', resize: 'vertical' }}>
      {/* ADR-414 AD-3（T-02b）：观战/判定中不附「为什么没数据」解释文案（空回合留空）。 */}
      {estimatesMode && protocolTurnStreamMissing && (
        <div style={{ fontSize: 11, color: C.warn, padding: '4px 6px', lineHeight: 1.6 }}>
          本局未收到协议回合流（0x131a = 0）：回合动态 / 阵亡 / 换人建议均无从产生。
          可能原因 = 非排位/自定义局不下发该流，或对战服务器连接未被采集覆盖（本局请以游戏画面为准）。
        </div>
      )}
      <SupervisionPanel state={s} supervision={s.supervision} section="rounds" spectate={s.viewMode === 'spectate'} />
    </div>
  );
  const renderSection = (id: SectionId): React.ReactNode => {
    switch (id) {
      case 'field': return fieldSection;
      // 3page IA 的「AI军师」= 新双列军师页（B5）。
      case 'advice': return advisorSection;
      case 'turnlog': return turnlogSection;
      case 'inference': return inferenceSection;
      case 'speed': return speedSection;
    }
  };

  /**
   * 底栏（ADR-316 D1 / 稿件契约 A1+A9+E1/C7）：**固定于窗口底部**，严格四段。
   *
   * - 三页（唯一档）：推断 / 速度线 / AI军师 / **收起**（收起独立成段，不再「点当前页塌卡」）；
   * - 观战/判定中：**只有「回合动态」一段内容**（ADR-414 AD-3 二轮修订——血能场面随三砍
   *   下线），故底栏只剩「收起」，不再有分页页签（一段内容不需要 tab）。
   *
   * 页头不再承载页切换：诊断入口在页头（见 header 区），不占底栏（ADR-316 D1）。
   * （ADR-351 P1：5page 回退档旧五格分支已随 A 档下线删除。）
   */
  const bottomBar = (
    <div
      data-testid="overlay_bottom_bar"
      style={{
        position: 'sticky',
        bottom: 0,
        zIndex: 7,
        display: 'flex',
        gap: 4,
        padding: '6px 6px calc(6px + env(safe-area-inset-bottom, 0px))',
        background: C.panel,
        borderTop: `1px solid ${C.cardBorder}`,
        borderRadius: '0 0 13px 13px',
      }}
    >
      <>
        {(spectateMode
          ? // ADR-414 AD-3：观战态单段（回合动态）——无页签可切。
            ([] as ReadonlyArray<{ key: string; label: string; active: boolean; onClick: () => void; testId: string; title: string }>)
          : (['推断', '速度线', 'AI军师'] as const).map((label, i) => ({
              key: `page-${i}`,
              label,
              active: props.activeTab === i && verifyMode === 'off',
              // 「点当前页 = 塌卡」旧语义废止（稿件契约 E1）：当前页点击无动作。
              // 收起态点任意页签 = 展开并切到该页（收起不该把人锁死）。
              onClick: () => {
                if (props.collapsed) {
                  props.onToggleCollapsed();
                  setVerifyMode('off');
                  props.onTabChange(i);
                  return;
                }
                if (props.activeTab === i && verifyMode === 'off') return;
                setVerifyMode('off');
                props.onTabChange(i);
              },
              testId: `overlay_tab_${i}`,
              title: `切到「${label}」`,
            }))
        ).map((seg) => (
          <button
            key={seg.key}
            data-testid={seg.testId}
            onClick={seg.onClick}
            title={seg.title}
            style={{
              flex: 1,
              minHeight: 40,
              padding: '6px 4px',
              borderRadius: 8,
              fontSize: 'var(--ov-fs-sub)',
              fontWeight: seg.active ? 700 : 500,
              cursor: 'pointer',
              background: seg.active ? 'rgba(90,163,240,0.22)' : C.rowBg,
              border: `1px solid ${seg.active ? C.accent : C.cardBorder}`,
              color: seg.active ? '#bfe0ff' : C.textDim,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {seg.label}
          </button>
        ))}
        <button
          data-testid="overlay_bar_collapse"
          onClick={props.onToggleCollapsed}
          title={
            props.collapsed
              ? '展开战斗卡内容（收起态只有页头 + 本底栏）'
              : '收起（窗口只剩页头 + 本底栏）'
          }
          style={{
            flex: 0.8,
            minHeight: 40,
            padding: '6px 4px',
            borderRadius: 8,
            fontSize: 'var(--ov-fs-sub)',
            cursor: 'pointer',
            background: C.rowBg,
            border: `1px solid ${props.collapsed ? C.accent : C.cardBorder}`,
            color: props.collapsed ? C.accent : C.textDim,
          }}
        >
          {props.collapsed ? '展开' : '收起'}
        </button>
      </>
    </div>
  );

  // ADR-436 D4：推断页与速度线页内部精确分区域滚动（顶部固定+双列独立滚动 / 鱼骨图滚动），
  // 非收起态卡片填满窗口高度（calc(100vh - 16px)），随用户斜向拖拽实时伸展。
  const fillViewportCard = !props.collapsed && (spectateMode || props.activeTab >= 0);
  const lockedInnerScroll =
    fillViewportCard &&
    !diagOpen &&
    verifyMode === 'off' &&
    (activeSection === 'inference' || activeSection === 'speed');

  return (
    <div
      data-testid="overlay_battle_card"
      onMouseDown={() => void invoke('overlay_request_focus').catch(() => {})}
      style={{
        background: C.panel,
        border: `1px solid ${C.cardBorder}`,
        borderRadius: 14,
        color: C.text,
        overflow: 'clip',
        display: 'flex',
        flexDirection: 'column',
        ...(fillViewportCard ? { height: 'calc(100vh - 16px)' } : {}),
      }}
    >
      {/* 吸顶标题区（CORR-UI-005）：标题行 + tab 条钉在滚动区顶部，内容从其下方滚过。 */}
      <div
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 6,
          background: C.panel,
          borderRadius: '13px 13px 0 0',
          borderBottom: `1px solid ${C.cardBorder}`,
        }}
      >
      <div
        /* 2026-10-29 拖拽死区修复：必须用 "deep" 而非裸值。Tauri 2.12 drag.js 对裸值
         * data-tauri-drag-region 的语义 = 只有点中本 div 自身才起拖（composedPath[0]），
         * 点到任何子元素（标题 span/徽标）都不拖；而本行右侧排满按钮、左侧被标题 span
         * 覆盖 ⇒ 实际可拖区只剩 padding 上下 8px，用户手感即「浮窗拖不动」。
         * "deep" = 子树内任意命中都起拖，drag.js 对 BUTTON/INPUT 等可点击元素仍自动阻断
         * （本行 6 个按钮的点击不受影响）。三窗（浮窗/视觉对账/协议开发者）同批收敛。 */
        data-tauri-drag-region="deep"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 12px',
          borderBottom: `1px solid ${C.cardBorder}`,
          fontSize: 'var(--ov-fs-sub)',
          fontWeight: 600,
          color: C.text,
          cursor: 'move',
          userSelect: 'none',
        }}
      >
        <span>
          {t('win_overlay_title')}
          {s.turn !== null ? ` · T${s.turn}` : ''}
          {weather ? ` · ${weather}` : ''}
          {finishedText}
          {/* ADR-414 AD-3 ③（2026-11-26）：观战态**头行纯文字**「观战模式 · 不进行推算」——
              不做任何角标/pill；`unknown`（判定落定前）**不作任何模式声明**（无「判定中」文案），
              落定后一次性切换。 */}
          {s.viewMode === 'spectate' ? (
            <span data-testid="overlay_spectate_headline" style={{ marginLeft: 6 }}>
              观战模式 · 不进行推算
            </span>
          ) : null}
          {/* ADR-316 §2 页头口径：采集状态点（绿=有帧 / 黄=有缺口 / 红=通道死），
              点击进诊断页。正常态只占一个点，不占版面（旧常驻横幅已随验证面收进诊断）。 */}
          {!spectateMode ? (
            <button
              type="button"
              data-testid="overlay_capture_dot"
              onClick={() => setDiagOpen(true)}
              title={
                panelHealthBad
                  ? `采集/数据异常：总帧 ${s.supervision?.captureTotalFrames ?? '未知'} · ps_recv ${
                      s.supervision?.capturePsRecv ?? '未知'
                    }（点开诊断看原因与修法）`
                  : '采集正常（点开诊断看详情）'
              }
              style={{
                marginLeft: 6,
                width: 12,
                height: 12,
                padding: 0,
                borderRadius: 6,
                border: 'none',
                cursor: 'pointer',
                verticalAlign: 'middle',
                background: panelHealthBad ? C.warn : C.good,
              }}
            />
          ) : null}
          {/* ADR-414 AD-3 ③：观战态不做任何角标/pill（含真值来源徽标）——头行纯文字。 */}
          {!spectateMode && truthBadge && (
            <span
              data-testid="overlay_truth_source_badge"
              style={{
                marginLeft: 6,
                padding: '1px 4px',
                borderRadius: 4,
                fontSize: 10,
                color: truthBadge.color,
                background: `${truthBadge.color}40`,
              }}
            >
              {truthBadge.text}
            </span>
          )}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {uploadLedgerButton}
          {reportIssueButton}
          {/* ADR-414 AD-3 ③（2026-11-26）：观战徽标 + 面板手动仲裁按钮（参战 / 观战 / 自动三键）
              已**整体删除**——三砍之一：不做任何角标/pill、不要手动仲裁区。
              判定改为稳定自动识别（正证粘滞 + 单向升格，见 lib/assistantViewMode.ts）；
              诊断页的取证入口不受影响（诊断页本身仍是既有实现，未改动）。 */}
          {/* ADR-316 D1：页头「诊断」= 协议自检 / 采集健康 / 人工修正的**唯一**入口，
              不占底栏（底栏四段 = 推断/速度线/军师/收起）。异常时高亮以补发现性。 */}
          {!spectateMode && (
            <button
              data-testid="overlay_diagnosis_toggle"
              onClick={() => {
                const next = !diagOpen;
                setDiagOpen(next);
                // 进/出诊断都回三页本体：诊断是覆盖页，不与回合/场面子页叠态。
                setVerifyMode('off');
              }}
              title={
                diagOpen || verifyMode !== 'off'
                  ? '关闭诊断，回到三页'
                  : panelHealthBad
                    ? '诊断：采集或数据有异常（点开看原因与修法）'
                    : '诊断：采集健康 / 协议自检 / 人工修正'
              }
              style={{
                border: `1px solid ${diagOpen || verifyMode !== 'off' ? C.accent : panelHealthBad ? C.warn : C.cardBorder}`,
                background: diagOpen || verifyMode !== 'off' ? 'rgba(74,144,217,0.25)' : 'transparent',
                color: diagOpen || verifyMode !== 'off' ? C.accent : panelHealthBad ? C.warn : C.textDim,
                fontSize: 11,
                cursor: 'pointer',
                padding: '2px 8px',
                borderRadius: 6,
                whiteSpace: 'nowrap',
              }}
            >
              诊断{panelHealthBad ? ' ·' : ''}
            </button>
          )}
          {/* ADR-414 AD-3：观战态收起走底栏（底栏只剩「收起」一段，见 bottomBar）——
              页头不再重复放折叠钮（原 ADR-221 D1 的两处入口已合并为一处，L1-016 单源）。 */}
        </span>
      </div>

      </div>

      {/* ADR-414 AD-3：确认观战时内容不依赖 `activeTab`（该态无页签，`activeTab` 可能是 -1 的
          历史收起值）——否则单段「回合动态」会整块消失，与「只留回合动态」直接矛盾。
          2026-11-28：`unknown` 已有页签，按 `activeTab` 正常渲染。 */}
      {!props.collapsed && (spectateMode || props.activeTab >= 0) && (
        <>
          {/* ADR-436 D4 / CORR-UI-039（2026-12-01 用户拍板）：
              「顶栏缺口 + 前提 4 徽章，进『诊断』看明细就好，实际上用户根本不需要看这种东西」——
              原能力矩阵结论条与数据缺口长句已整体迁入 DiagnosisPage，战斗主画面零工程报错。 */}
          <div
            style={{
              flex: 1,
              minHeight: 0,
              padding: lockedInnerScroll ? '8px 10px 6px' : 10,
              maxHeight: bodyCap,
              overflowY: lockedInnerScroll ? 'hidden' : 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            {diagOpen && !spectateMode && verifyMode === 'off' ? (
              <DiagnosisPage
                supervision={s.supervision ?? undefined}
                protocol={s.protocol ?? null}
                gaps={gapLabels}
                capabilityConclusion={
                  estimatesMode &&
                  s.capability?.conclusionText &&
                  s.capability.conclusion !== 'turn_stream_active'
                    ? s.capability.conclusionText
                    : null
                }
                premises={props.advisorPremises}
                truthBadge={truthBadge?.text ?? null}
                legalActionsNode={legalActionsForDiag}
                onOpenTurns={() => setVerifyMode('turns')}
                onOpenField={() => setVerifyMode('field')}
                actions={
                  <>
                    {uploadLedgerButton}
                    {reportIssueButton}
                  </>
                }
              />
            ) : (
              activeSection && (
                <div
                  data-testid={`overlay_section_${activeSection}`}
                  style={
                    lockedInnerScroll
                      ? { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }
                      : undefined
                  }
                >
                  {renderSection(activeSection)}
                </div>
              )
            )}
          </div>
        </>
      )}

      {/* ADR-316 D1：底栏固定窗口底部（sticky bottom），内容从其上滚过——
          底栏整行永不被内容/二级窗遮挡（CORR-UI-016⑤）。 */}
      {bottomBar}
    </div>
  );
}

/**
 * F-51/F-52 · 监督台「⑦回合」tab。**交互口径（用户 2026-10-08 晚）：修正入口 = 显示元素
 * 本身**——点血条改血量、点行动行的精灵名/技能名弹**收窄候选**（精灵=双方已修正阵容、
 * 技能=该精灵学习面）+ 搜索兜底（随机技能长尾），面板显示形态不变但处处可改。
 * 呈现：场面⚙（天气/印记，兜底手改）+ 双方精灵卡（血条/❄/能量/增益⚙，点击改）+
 * 逐回合行动史（结构化片段可点）+ 黑匣子差异行。§2.3：人工裁决 = 唯一真值。
 */
/** 2026-11-01：状态栏去重后条目签名（值级去重留痕；同一组状态只记一条日志）。 */
let lastStatusBoardSig = '';
/** 2026-11-01：两侧技能面来源签名（宠:source；值级去重）。 */
let lastSkillSourceSig = '';
/** 2026-11-02：能力等级回落渲染签名（定位状态栏重复来源）。 */
let lastStatStageSig = '';

function SupervisionPanel(props: {
  state: BattleStateView;
  supervision?: {
    fieldState?: unknown;
    rounds?: Array<{
      round: number;
      actions: Array<{ side: string; kind: string; text: string; damageLine?: boolean; damage?: number | null; hpAfter?: number | null; effectId?: number | null }>;
    }>;
    lastDiff?: string;
    /**
     * FB-56/57（2026-11-03）：流量采集通道未建立（适配器零包）——`true` ⇒ 「对账：无差异」
     * 是两边全空的平凡真 ≠ 一切正常，须替换为通道提示（L1-019 诚实降级）。
     */
    captureDead?: boolean;
    /**
     * ADR-306 W1：通道降级（`battle_lag`：协议确认对局中，但战报 60s 无更新）——
     * 比 dead 轻，但同样不得让面板看起来一切正常（L1-019）。
     */
    captureDegraded?: boolean;
    /** 机读原因码：`capture_zero` / `protocol_drift` / `battle_lag`（空 = 无异常）。 */
    captureReason?: string;
    /** `battle_lag` 的停滞秒数（非该原因 = 0）。 */
    captureLagSeconds?: number;
    /** 判定时刻采集总帧（0 = 零包实锤；提示 title 内呈现）。 */
    captureTotalFrames?: number;
    /** 当前绑定网卡名（帮助用户对上 net_diag 结论）。 */
    captureIface?: string;
    /**
     * ADR-264 D2：驱动丢包计数（`undefined`/`null` = 驱动未知，**不伪造 0**）。
     * >0 ⇒ 「对账：无差异」须标注「N 帧丢包内」，平凡真不许冒充干净（L1-019）。
     */
    capturePsDrop?: number | null;
    /** 驱动收包计数（诊断 title 用；与 totalFrames 互证适配器层是否在收）。 */
    capturePsRecv?: number | null;
    /** ADR-264 D6-4：受击威胁表（引擎逐技预聚合；undefined = 无引擎/无敌方技能面）。 */
    threatTable?: Array<{
      name: string;
      damage: number;
      min: number;
      max: number;
      hpPctMin: number;
      hpPctMax: number;
      koTurns: number | null;
    }>;
  } | null;
  /** F-56⑤：'field' = 场面+精灵卡（并入⑤血量）；'rounds' = 差异+回合史+修正（并入⑥对局动态）。 */
  section?: 'field' | 'rounds';
  /** ADR-221 D3：观战态——行文本渲染层替换侧别标签（数据真值不动）。 */
  spectate?: boolean;
}) {
  // ADR-101 D3：回合史/修正候选上限随尺寸模式收放（manual = 拉高就多看，auto = 原上限）
  const roundsCap = useSectionCap(240);
  const pickerCap = useSectionCap(120);
  const s = props.state;
  /**
   * ★ 2026-11-28 用户口径：解释性文本 / 推算只在**确认观战**时隐藏（旧口径把 `unknown`
   * 也一并收口 ⇒ PVE/无回合流场景连采集健康与空回合说明都不给，属过度收紧）。
   * 缺失 viewMode 的旧载荷按参战（与解析层默认一致）。
   */
  const estimatesMode = (props.state.viewMode ?? 'participate') !== 'spectate';
  const fs = (props.supervision?.fieldState ?? null) as {
    turn?: number;
    weather?: string;
    weatherTurns?: number;
    sides?: Array<{
      currentIdx?: number;
      marks?: { pos?: string | null; neg?: string | null };
      pets?: Array<{ name?: string; hp?: number; hpMax?: number; energy?: number; energyCap?: number; freeze?: number; fainted?: boolean; placeholder?: boolean; buffs?: string[]; buffChips?: Array<{ key: string; text: string; stacks: number }> }>;
    }> | null;
  };
  // ADR-221 D3：观战态在渲染层替换侧别前缀（rounds 本体/修正索引不受影响）。
  const rounds = (props.supervision?.rounds ?? []).map((r) => ({
    ...r,
    actions: (r.actions ?? []).map((a) => ({
      ...a,
      text: props.spectate ? relabelSpectateText(a.text) : a.text,
    })),
  }));
  const weatherName: Record<string, string> = { None: '', Snow: '雪天❄', Sandstorm: '沙暴', Rain: '雨天', Thunder: '雷鸣' };
  const sendOverride = (payload: Record<string, unknown>): void => {
    void emit(EV_OVERLAY_USER_ACTION, {
      json: JSON.stringify({ action: 'fieldOverride', payload }),
    }).catch(() => {});
  };
  const sendCorrect = (round: number, index: number, patch: Record<string, unknown>): void => {
    diagLog('overlay', `[修正诊断] sendCorrect R${round}#${index} ${JSON.stringify(patch)}`);
    void emit(EV_OVERLAY_USER_ACTION, {
      json: JSON.stringify({ action: 'correctAction', round, index, ...patch }),
    }).catch((e) => diagLog('overlay', `[修正诊断] emit 失败：${String(e)}`));
  };
  // 2026-10-14 修正交互全套：拖动排序 / 手动补录通道 + 状态。
  const sendReorder = (round: number, from: number, to: number): void => {
    diagLog('overlay', `[修正诊断] sendReorder R${round} ${from}→${to}`);
    void emit(EV_OVERLAY_USER_ACTION, {
      json: JSON.stringify({ action: 'reorderAction', round, from, to }),
    }).catch(() => {});
  };
  // 2026-10-14 实机批 item2（用户口径「把行动直接拖到下一回合，更直观」）：跨回合归置。
  const sendMove = (fromRound: number, from: number, toRound: number, toIndex?: number): void => {
    diagLog('overlay', `[修正诊断] sendMove R${fromRound}#${from} → R${toRound}#${toIndex ?? '尾'}`);
    void emit(EV_OVERLAY_USER_ACTION, {
      json: JSON.stringify({ action: 'moveAction', fromRound, from, toRound, ...(toIndex != null ? { toIndex } : {}) }),
    }).catch(() => {});
  };
  const sendInsert = (round: number, line: Record<string, unknown>): void => {
    diagLog('overlay', `[修正诊断] sendInsert R${round} ${JSON.stringify(line)}`);
    void emit(EV_OVERLAY_USER_ACTION, {
      json: JSON.stringify({ action: 'insertAction', round, line }),
    }).catch(() => {});
  };
  const dragFromRef = useRef<{ round: number; index: number } | null>(null);
  const [addForm, setAddForm] = useState<{
    round: number; kind: string; side: 'my' | 'enemy';
    pet: string; name: string; petTo: string; damage: string;
  } | null>(null);
  // 2026-10-15 用户口径（「自定义动作为什么要手动输入？不是有备选的吗」）：补录表单
  // 的精灵/技能/特性/魔法名全部接**候选 datalist**（下拉备选 + 可搜索 + 可手输兜底），
  // 候选源与修正弹层同源（阵容/学习面/特性表/共鸣魔法表）。
  const [addOptions, setAddOptions] = useState<{ pets: string[]; names: string[] }>({ pets: [], names: [] });
  useEffect(() => {
    if (!addForm) return;
    let alive = true;
    void (async () => {
      const clean = (ns: Array<string | undefined | null>) =>
        [...new Set(ns.filter((n): n is string => Boolean(n) && n !== '未知精灵' && !String(n).startsWith('未知精灵')))];
      const pets = clean([
        ...(s.my.roster ?? []).map((r) => r.name),
        ...(s.enemy.roster ?? []).map((r) => r.name),
      ]);
      let names: string[] = [];
      try {
        if (addForm.kind === 'skill') {
          // 技能候选 = 该宠已知技能面（协议池）∪ 通用动作/应对通道 ∪ 图鉴全表（兜底）。
          const skills = await loadSkillCatalog();
          const mine = s.protocol?.skillsByPet?.[addForm.pet]?.map((x) => x.name) ?? [];
          names = clean([
            ...mine,
            ...Object.values(PROTOCOL_BUILTIN_SKILL_NAMES),
            ...skills.map((x) => x.name),
          ]);
        } else if (addForm.kind === 'trait') {
          const fams = await loadPetCatalog();
          const set = new Set<string>();
          for (const fam of fams) {
            for (const fm of fam.forms ?? []) {
              if (fm.trait?.name) set.add(fm.trait.name);
              if (fm.leaderTraitName) set.add(fm.leaderTraitName);
            }
          }
          names = [...set].sort();
        } else if (addForm.kind === 'magic') {
          const mod = await import('@web/data/seedDataSource');
          const data = await mod.seedDataSource.loadResonanceMagics();
          names = clean((data.resonance_magics ?? []).map((m) => m.name));
        }
      } catch {
        names = [];
      }
      if (alive) setAddOptions({ pets, names });
    })();
    return () => { alive = false; };
  }, [addForm, s.my.roster, s.enemy.roster, s.protocol]);
  // ── 候选弹层（收窄候选 + 搜索兜底；选定即修正） ──
  // CORR-RECOG-019（2026-10-12 用户实锤「特性行备选全是技能/换人行没法改/魔法行没法改」）：
  // picker 覆盖全部子单位类别——pet（精灵，含换人行双槽 pet=换出/petTo=换上）/skill（技能）
  // /trait（特性，候选=特性表不混技能）/magic（共鸣魔法，候选=魔法名表）。
  const [picker, setPicker] = useState<{
    kind: 'pet' | 'skill' | 'trait' | 'magic' | 'kind';
    target?: 'pet' | 'petTo';
    round: number;
    index: number;
    base: string;
    /** 特性行点精灵时带特性名 ⇒ 精灵候选按拥有者收窄。 */
    traitName?: string;
  } | null>(null);
  const [search, setSearch] = useState('');
  /** 精灵候选带侧别（2026-10-12 用户实锤「我和敌方都有椰浆布丁，待选区只有一只」：
   * 旧实现 `new Set(names)` 按名去重丢侧别 + 选定时 `isMy=some(name===c)` 在同名
   * 场景恒 my ⇒「点 A 出 B」——跨侧同名必须两只并排（同侧同名折叠为一只，行动行
   * 只表达名字级，CORR-RECOG-003 口径）。 */
  const [petCandidates, setPetCandidates] = useState<Array<{ side: 'my' | 'enemy'; name: string }>>([]);
  const [candidates, setCandidates] = useState<string[]>([]);
  const [allSkills, setAllSkills] = useState<string[]>([]);
  useEffect(() => {
    if (!picker) return;
    setSearch('');
    let alive = true;
    void (async () => {
      if (picker.kind === 'pet') {
        // 精灵候选 = 双方已修正阵容（首发面板金标准收窄，用户口径）——带侧别不去重跨侧。
        const myNames = (s.my.roster ?? []).map((r) => r.name).filter((n): n is string => Boolean(n) && n !== '未知精灵' && !n.startsWith('未知精灵'));
        const enemyNames = (s.enemy.roster ?? []).map((r) => r.name).filter((n): n is string => Boolean(n) && n !== '未知精灵' && !n.startsWith('未知精灵'));
        let pairs: Array<{ side: 'my' | 'enemy'; name: string }> = [
          ...[...new Set(myNames)].map((n) => ({ side: 'my' as const, name: n })),
          ...[...new Set(enemyNames)].map((n) => ({ side: 'enemy' as const, name: n })),
        ];
        // 特性行归属修正：按特性拥有者收窄（用户口径「特性的归属通常只会是那几只精灵」）。
        if (picker.traitName) {
          try {
            const fams = await loadPetCatalog();
            const tKey = picker.traitName.replace(/（.*）$/, '').replace(/\s+/g, '');
            const owners = new Set<string>();
            for (const fam of fams) {
              for (const fm of fam.forms ?? []) {
                for (const tn of [fm.trait?.name, fm.leaderTraitName]) {
                  if (tn && tn.replace(/（.*）$/, '').replace(/\s+/g, '') === tKey) {
                    owners.add(fm.petName || fam.name);
                  }
                }
              }
            }
            const narrowed = pairs.filter((p) => owners.has(p.name));
            if (narrowed.length > 0) pairs = narrowed;
          } catch { /* 图鉴缺失退回全名单 */ }
        }
        if (alive) setPetCandidates(pairs);
        return;
      }
      try {
        const [fams, skills] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
        if (picker.kind === 'trait') {
          // 特性候选 = 图鉴特性全表（fm.trait.name + leaderTraitName）——类别正确，不混技能。
          const names = new Set<string>();
          for (const fam of fams) {
            for (const fm of fam.forms ?? []) {
              if (fm.trait?.name) names.add(fm.trait.name);
              if (fm.leaderTraitName) names.add(fm.leaderTraitName);
            }
          }
          if (alive) { setCandidates([...names].sort()); setAllSkills([]); }
          return;
        }
        if (picker.kind === 'magic') {
          // 魔法候选 = 共鸣魔法名表（数据层直读，同手动记录窗 V27 口径）。
          const mod = await import('@web/data/seedDataSource');
          const data = await mod.seedDataSource.loadResonanceMagics();
          const names = (data.resonance_magics ?? []).map((m) => m.name).filter((n): n is string => Boolean(n));
          if (alive) { setCandidates([...new Set(names)]); setAllSkills([]); }
          return;
        }
        // 技能候选 = 该精灵学习面（图鉴 forms.skills）；搜索时并入全表过滤。
        // 第 2 条（2026-10-13 用户反馈）：并入协议通用动作/应对通道名（聚能等不在图鉴
        // 技能池 ⇒ 此前修正弹层搜不到「聚能」改不了——通用动作必须可选）。
        if (alive) setAllSkills([...new Set([...skills.map((x) => x.name), ...Object.values(PROTOCOL_BUILTIN_SKILL_NAMES)])]);
        const key = picker.base.replace(/（.*）$/, '').trim();
        const fam = fams.find((f) => f.forms.some((fm) => (fm.petName || f.name) === key));
        const learnIds = new Set<number>();
        for (const fm of fam?.forms ?? []) for (const l of fm.skills ?? []) learnIds.add(l.skillId);
        const learn = skills.filter((x) => learnIds.has(x.id)).map((x) => x.name);
        if (alive) setCandidates([...new Set(learn)]);
      } catch {
        if (alive) setCandidates([]);
      }
    })();
    return () => { alive = false; };
  }, [picker]);
  // ADR-121：匹配谓词统一走 searchCore（字段集/去重/slice 上限/usedNames 置顶均不变）。
  const pool = search
    ? [...new Set([...filterItems(candidates, search, (c) => [c]), ...filterItems(allSkills, search, (c) => [c])])].slice(0, 24)
    : candidates.slice(0, 24);
  // 2026-10-14 用户口径「备选的最好能有已经选过的技能前置，类似手动记录窗口的那样」：
  // 本回合已出现过的技能/特性名排在候选前列（重复修正省翻找）。
  const usedNames = new Set<string>();
  for (const rr of rounds) {
    if (!picker || rr.round !== picker.round) continue;
    for (const a of rr.actions ?? []) {
      for (const seg of a.text.match(/【([^【】]+)】/g) ?? []) usedNames.add(seg.slice(1, -1));
    }
  }
  const orderedPool = [...pool.filter((n) => usedNames.has(n)), ...pool.filter((n) => !usedNames.has(n))];
  // ADR-121：精灵候选同走 searchCore（字段 = name；side 保持、slice 上限不变）。
  const petPool = search
    ? filterItems(petCandidates, search, (c) => [c.name]).slice(0, 24)
    : petCandidates.slice(0, 24);
  // ── 行动行结构化渲染（CORR-RECOG-019：全 kind 子单位可点修正，类别正确候选）──
  // skill：精灵+技能名｜trait：精灵（按特性拥有者收窄）+特性名｜switch：换出/换上双精灵
  // magic：魔法名｜faint：精灵名。解析失败退回纯文本（可点性宁缺勿乱）。
  const renderActionLine = (
    round: number,
    a: { side: string; kind: string; text: string; damageLine?: boolean; damage?: number | null; hpAfter?: number | null; statusKind?: string | null; effectId?: number | null },
    j: number,
  ): React.ReactNode => {
    const color = a.side === 'my' ? C.text : a.side === 'enemy' ? C.warn : C.textDim;
    const dot = { cursor: 'pointer', borderBottom: '1px dotted currentColor' } as React.CSSProperties;
    const prefixOf = sidePrefixOf;
    // ADR-104：伤害行「[前缀] X 受到 N 伤害（剩 H）」——精灵名/伤害数/剩余血量皆可点修
    //（数值走 prompt，同血条修正交互；hp 修正回写协议真值链 = 人工金标准）。
    if (a.damageLine) {
      const m = a.text.match(/^(我方|敌方|观战目标方|对手方)?\s*(\S*)\s*受到/);
      const pet = m?.[2] ?? '';
      const promptNum = (label: string, cur: number | null | undefined, key: 'damage' | 'hp'): void => {
        const raw = window.prompt(`${label}（数值修正）`, cur != null ? String(cur) : '');
        const v = raw !== null ? Number(raw) : NaN;
        if (Number.isFinite(v) && v >= 0) sendCorrect(round, j, { [key]: Math.round(v) });
      };
      return (
        <div key={j} style={{ fontSize: 11, color, display: 'flex', flexWrap: 'wrap', alignItems: 'center' }}>
          <span>{prefixOf(a.text)} </span>
          <span
            onClick={() => setPicker({ kind: 'pet', target: 'pet', round, index: j, base: pet })}
            title="点击修正受击精灵"
            style={pet ? dot : { ...dot, color: C.textDim }}
          >{pet || '（点选精灵）'}</span>
          <span> 受到 </span>
          <span
            onClick={() => promptNum('伤害值', a.damage, 'damage')}
            title="点击修正伤害值（人工=金标准，重观测信念链）"
            style={dot}
          >{a.damage ?? '?'}</span>
          <span> 伤害</span>
          {/* ADR-456：状态来源结构化呈现——不再依赖 a.text 里的括号（重建行文会吞掉）。 */}
          {a.statusKind && (
            <span style={{ color: C.textDim }} title={`状态伤害来源：${a.statusKind}`}>
              （{a.statusKind}）
            </span>
          )}
          {a.hpAfter != null && (
            <span>（剩 <span
              onClick={() => promptNum('剩余血量', a.hpAfter, 'hp')}
              title="点击修正剩余血量（回写实测数据）"
              style={dot}
            >{a.hpAfter}</span>）</span>
          )}
        </div>
      );
    }
    // ADR-104：buff 行「[前缀] X 获得效果【名】」——效果名可点（自由输入→命名沉淀跨局
    //存活）；精灵名可点。
    if (a.kind === 'buff') {
      const m = a.text.match(/^(我方|敌方|观战目标方|对手方)?\s*(\S*)\s+(获得效果|效果变化)/);
      const pet = m?.[2] ?? '';
      const verb = m?.[3] ?? '获得效果';
      const open = a.text.indexOf('【');
      const close = a.text.indexOf('】', open + 1);
      const name = open >= 0 && close > open ? a.text.slice(open + 1, close) : '';
      return (
        <div key={j} style={{ fontSize: 11, color, display: 'flex', flexWrap: 'wrap', alignItems: 'center' }}>
          <span>{prefixOf(a.text)} </span>
          <span
            onClick={() => setPicker({ kind: 'pet', target: 'pet', round, index: j, base: pet })}
            title="点击修正精灵（候选=双方阵容）"
            style={pet ? dot : { ...dot, color: C.textDim }}
          >{pet || '（点选精灵）'}</span>
          <span> {verb}</span>
          <span
            onClick={() => {
              const raw = window.prompt('效果名（如：物攻提升/中毒/印记——修正后同 id 跨局生效）', name);
              if (raw !== null && raw.trim()) sendCorrect(round, j, { name: raw.trim() });
            }}
            title="点击修正效果名（自由输入；沉淀命名表跨局生效——effect_id 对表的自服务通道）"
            style={dot}
          >【{name}】</span>
        </div>
      );
    }
    if (a.kind === 'switch') {
      // 行文「我方 A → B（换人）」：A=换出 B=换上，双精灵皆可点（target 区分重建槽位）。
      const body = a.text.replace(/^(我方|敌方|观战目标方|对手方)\s*/, '').replace(/（换人）\s*$/, '').trim();
      const arrow = body.indexOf('→');
      if (arrow < 0) return <div key={j} style={{ fontSize: 11, color }}>{a.text}</div>;
      const from = body.slice(0, arrow).trim();
      const to = body.slice(arrow + 1).trim();
      return (
        <div key={j} style={{ fontSize: 11, color, display: 'flex', flexWrap: 'wrap', alignItems: 'center' }}>
          <span>{prefixOf(a.text)} </span>
          <span
            onClick={() => setPicker({ kind: 'pet', target: 'pet', round, index: j, base: from })}
            title="点击修正换出精灵"
            style={dot}
          >{from || '（换出）'}</span>
          <span> → </span>
          <span
            onClick={() => setPicker({ kind: 'pet', target: 'petTo', round, index: j, base: to })}
            title="点击修正换上精灵"
            style={dot}
          >{to || '（换上）'}</span>
          <span>（换人）</span>
        </div>
      );
    }
    if (a.kind === 'magic') {
      // 行文「我方 携带共鸣魔法：X」：魔法名可点（候选=魔法名表，类别正确）。
      const idx = a.text.indexOf('：');
      const name = idx >= 0 ? a.text.slice(idx + 1).trim() : '';
      const head = idx >= 0 ? a.text.slice(0, idx + 1) : a.text;
      return (
        <div key={j} style={{ fontSize: 11, color, display: 'flex', flexWrap: 'wrap', alignItems: 'center' }}>
          <span>{head}</span>
          <span
            onClick={() => setPicker({ kind: 'magic', round, index: j, base: name })}
            title="点击修正共鸣魔法（候选=魔法名表）"
            style={dot}
          >{name || '（点选魔法）'}</span>
        </div>
      );
    }
    if (a.kind === 'faint') {
      // 行文「我方X 阵亡」：精灵名可点。
      const body = a.text.replace(/^(我方|敌方|观战目标方|对手方)\s*/, '').replace(/\s*阵亡\s*$/, '').trim();
      return (
        <div key={j} style={{ fontSize: 11, color, display: 'flex', flexWrap: 'wrap', alignItems: 'center' }}>
          <span>{prefixOf(a.text)}</span>
          <span
            onClick={() => setPicker({ kind: 'pet', target: 'pet', round, index: j, base: body })}
            title="点击修正阵亡精灵"
            style={dot}
          >{body || '（点选精灵）'}</span>
          <span> 阵亡</span>
        </div>
      );
    }
    if (a.kind !== 'skill' && a.kind !== 'trait') {
      return <div key={j} style={{ fontSize: 11, color }}>{a.text}</div>;
    }
    // skill/trait 行文 = 「[前缀][精灵名] 使用了/触发特性 【名字】」——精灵名与名字皆可点。
    const open = a.text.indexOf('【');
    const close = a.text.indexOf('】', open + 1);
    const nameIn = open >= 0 && close > open ? a.text.slice(open + 1, close) : '';
    const head = open >= 0 ? a.text.slice(0, open) : a.text;
    const petMatch = head.match(/(?:我方|敌方|观战目标方|对手方)?\s*([^\s]+?)\s+(?:使用了|触发特性)$/);
    const prefixTxt = head.slice(0, head.indexOf(petMatch?.[1] ?? '§§'));
    const petTxt = petMatch?.[1] ?? '';
    const midTxt = petTxt ? head.slice((head.indexOf(petTxt) + petTxt.length)) : head;
    const isTrait = a.kind === 'trait';
    return (
      <div key={j} style={{ fontSize: 11, color, display: 'flex', flexWrap: 'wrap', alignItems: 'center' }}>
        <span>{prefixTxt}</span>
        <span
          onClick={() => setPicker({
            kind: 'pet',
            target: 'pet',
            round,
            index: j,
            base: petTxt,
            ...(isTrait && nameIn ? { traitName: nameIn } : {}),
          })}
          title={isTrait ? '点击修正精灵（候选=该特性的拥有者）' : '点击修正精灵（候选=双方阵容）'}
          style={petTxt ? dot : { ...dot, color: C.textDim }}
        >{petTxt || '（点选精灵）'}</span>
        <span>{midTxt}</span>
        <span
          onClick={() => setPicker({ kind: isTrait ? 'trait' : 'skill', round, index: j, base: petTxt || nameIn })}
          title={isTrait ? '点击修正特性（候选=特性表）' : '点击修正技能（候选=学习面+搜索兜底）'}
          style={dot}
        >【{nameIn}】</span>
      </div>
    );
  };
  // ── 精灵卡（血条点击改 HP——「我需要上回合结束的血量，点击哪个改哪个」） ──
  const petCard = (sideIdx: number, label: string): React.ReactNode => {
    const side = fs?.sides?.[sideIdx];
    const pets = side?.pets ?? [];
    if (pets.length === 0) return null;
    // 2026-11-10（用户口径）：战斗卡显示形态/物种真名；昵称只作键（HP/能量/头像查表仍用 name）。
    const roster = sideIdx === 0 ? s.my.roster : s.enemy.roster;
    return (
      <div>
        <div style={{ fontSize: 11, color: label === '我方' ? C.accent : C.warn, fontWeight: 600, marginBottom: 2 }}>
          {label}
          {side?.marks?.pos ? ` ·印${side.marks.pos}` : ''}
          {side?.marks?.neg ? ` ·负${side.marks.neg}` : ''}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {pets.map((p, i) => {
            // 2026-11-14 局12（用户「普通标记×1 / 能量为10时，获得防御buff×1 不该显示」）：
            // 引擎 fieldState 的 buffs 此前**无显示策略**直出——与状态栏（statusDisplayPolicy
            // 单源）口径分叉。渲染层统一过噪音过滤（单源函数，不另造名单）。
            const buffs =
              (p.buffs ?? []).filter((b) => !isNoiseStatusName(b)).join(' ') || '';
            const head = p.name ? (petHeadUrlByPetName(p.name) ?? null) : null;
            const rosterPet = roster.find((r) => r.name === p.name);
            const displayName = rosterPet?.form || p.name || '?';
            // ADR-105 P1：协议血量/能量叠加（协议值优先于引擎——逐伤刷新的真值上屏；
            // 无协议值回落引擎推演，血条宽度与文字同源切换）。
            // 2026-10-18：**按侧取**（sideIdx 0=我方/1=敌方，与调用点一致）——旧实现读
            // 合并 hpByName/energyByName，镜像同名宠两侧互相覆盖（双方一起掉血/掉能）。
            const protoSide = sideIdx === 0 ? 'my' : 'enemy';
            const protoHp2 = p.name ? s.protocol?.hpBySide?.[protoSide]?.[p.name] : undefined;
            const hpVal = protoHp2?.hp ?? p.hp ?? 0;
            const hpMaxVal = protoHp2?.hpMax ?? p.hpMax ?? 1;
            const protoEn = p.name ? s.protocol?.energyBySide?.[protoSide]?.[p.name] : undefined;
            return (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 10, opacity: p.fainted ? 0.45 : 1, overflow: 'hidden' }}>
                {head && (
                  <img src={head} alt={displayName} style={{ width: 18, height: 18, borderRadius: 3, objectFit: 'cover', flexShrink: 0, filter: p.fainted ? 'grayscale(1)' : undefined }} />
                )}
                <span style={{ width: 48, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: C.text, flexShrink: 0 }}>{displayName}</span>
                {/* 血条：点击改 HP（fieldOverride）；显示值 = 实测优先（ADR-105） */}
                <span
                  title={`点击修正 HP（当前 ${hpVal}/${hpMaxVal}${protoHp2 ? ' ·实测' : ' ·引擎'}）`}
                  onClick={() => {
                    const raw = window.prompt(`HP（0~${hpMaxVal}）`, String(hpVal));
                    const v = raw !== null ? Number(raw) : NaN;
                    if (Number.isFinite(v) && v >= 0) sendOverride({ pets: [{ side: sideIdx, index: i, hp: Math.round(v) }] });
                  }}
                  style={{ flex: 1, minWidth: 60, height: 8, borderRadius: 4, background: '#2A3A52', overflow: 'hidden', cursor: 'pointer', display: 'block', position: 'relative' }}
                >
                  <span style={{ display: 'block', height: '100%', width: `${Math.max(0, Math.min(100, (hpVal / Math.max(1, hpMaxVal)) * 100))}%`, background: hpVal / Math.max(1, hpMaxVal) > 0.25 ? '#4A90D9' : '#D9774A' }} />
                </span>
                <span style={{ color: protoHp2 ? C.text : C.textDim, width: 50, fontSize: 10 }}>
                  {/* 2026-10-14 用户口径：敌方血量呈现**百分比**（贴合游戏内显示——敌方无
                      绝对血量真值）；我方保持绝对值（有真值）。
                      2026-10-18：无协议值时 `≈` 标记引擎推演（不把影子仿真当真值）。 */}
                  {label === '我方'
                    ? `${hpVal}/${hpMaxVal}${protoHp2 ? '' : '≈'}`
                    : `${Math.round((hpVal / Math.max(1, hpMaxVal)) * 100)}%${protoHp2 ? '' : '≈'}`}
                </span>
                {(p.freeze ?? 0) > 0 && <span title="冻结层数（点击-1 / 长按区域见场面行+1）" style={{ color: '#9FC6E8', cursor: 'pointer' }} onClick={() => sendOverride({ pets: [{ side: sideIdx, index: i, freeze: Math.max(0, (p.freeze ?? 0) - 1) }] })}>❄{p.freeze}</span>}
                <span
                  title={protoEn != null ? '能量：实测值' : '能量：引擎推演（≈ 未观测；未读到该宠能量）'}
                  style={{ color: protoEn != null ? C.text : C.textDim }}
                >
                  能{protoEn ?? p.energy ?? '?'}{protoEn != null ? '' : '≈'}
                </span>
                {buffs && <span title="引擎推演增益/减益" style={{ color: '#8FCB9B', fontSize: 10, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 60 }}>{buffs}</span>}
              </div>
            );
          })}
        </div>
      </div>
    );
  };
  const showField = props.section !== 'rounds';
  const showRounds = props.section !== 'field';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {/* 场面⚙（天气+印记；天气为断链兜底手改——正主是行动修正→引擎推导） */}
      {showField && fs ? (
        <div style={{ fontSize: 11, color: C.textDim, display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <span style={{ color: C.accent, fontWeight: 600 }}>场面⚙</span>
          <select
            defaultValue={fs.weather ?? 'None'}
            onChange={(e) => sendOverride({ weather: e.target.value, ...(fs.weatherTurns != null ? { weatherTurns: Math.max(1, fs.weatherTurns) } : {}) })}
            style={{ fontSize: 10, background: C.rowBg, color: C.text, border: `1px solid ${C.cardBorder}`, borderRadius: 4 }}
          >
            {['None', 'Snow', 'Sandstorm', 'Rain', 'Thunder'].map((w) => (
              <option key={w} value={w}>{w === 'None' ? '无天气' : weatherName[w] ?? w}</option>
            ))}
          </select>
          {fs.weather && fs.weather !== 'None' && <span>{fs.weatherTurns ?? '?'}回合</span>}
        </div>
      ) : showField ? (
        <div style={{ fontSize: 11, color: C.textDim }}>场面⚙ 引擎未就绪</div>
      ) : null}
      {/* 双方精灵卡（血条/冻结/能量/增益——点击即改） */}
      {/* ADR-221 D3：观战态侧标换「观战目标方/对手方」（协议 my 侧 ≡ 观战目标假设）。 */}
      {showField && petCard(0, props.spectate ? '观战目标方' : '我方')}
      {showField && petCard(1, props.spectate ? '对手方' : '敌方')}
      {/* ADR-105 对账差异只在诊断页展示（2026-11-08 用户裁定：B 三页本体不得出现对账内容；
          2026-11-10 复核：回合动态页残留的「⚠ 对账差异」横幅移除）。
          ADR-414 AD-3（T-02b）：观战/判定中**整块不渲染**——这三支（通道死/降级/对账行）都是
          「采集健康」解释性文本，观战态最终形态只有头行 + 回合动态（L1-019 的诚实义务由
          头行「不进行推算」承担；参战态口径不变）。 */}
      {showRounds && estimatesMode ? (
        // FB-56/57（2026-11-03）：适配器零包（采集会话在跑但总帧 0）时「对账：无差异」
        // 是两边全空的平凡真 ≠ 一切正常——诚实降级为通道提示（L1-019）+ 保留 dump 出口。
        props.supervision?.captureDead ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <div
              style={{ fontSize: 10, color: C.warn, padding: '4px 6px', background: 'rgba(217,119,74,0.12)', borderRadius: 6, flex: '1 1 auto' }}
              title={`采集网卡：${props.supervision.captureIface || '未知'}｜采集总帧：${props.supervision.captureTotalFrames ?? 0}（对局中健康绑定必然 >0）｜修法：运行网络诊断工具核查网卡绑定，或在悬浮助手设置中切换采集网卡（切换后需完全退出游戏重新登录）`}
            >
              ⚠ 流量采集通道未建立（适配器零包，总帧 0）——浮层收不到游戏数据，回合/技能/军师均无源。请核查采集网卡或运行网络诊断。
            </div>
            <button
              onClick={() => {
                void emit(EV_OVERLAY_USER_ACTION, { json: JSON.stringify({ action: 'diagDump' }) }).catch(() => {});
              }}
              style={{ border: '1px solid #3A4A63', background: 'transparent', color: '#7AA3CC', borderRadius: 4, fontSize: 10, padding: '1px 6px', cursor: 'pointer' }}
              title="一键全量状态dump（主窗权威状态写日志，用于排查面板问题）"
            >🔍 dump</button>
          </div>
        ) : props.supervision?.captureDegraded ? (
          // ADR-306 W1：通道降级（帧在流但战报停滞）——比 dead 轻，但同样不许显示
          // 「对账：无差异」冒充干净：明确告知「内容可能不完整」与停滞时长。
          <div
            style={{ fontSize: 10, color: C.warn, padding: '4px 6px', background: 'rgba(217,119,74,0.10)', borderRadius: 6 }}
            title={`采集网卡：${props.supervision.captureIface || '未知'}｜采集总帧：${props.supervision.captureTotalFrames ?? 0}｜原因：${props.supervision.captureReason || 'battle_lag'}`}
          >
            ⚠ 通道降级：战报已 {props.supervision.captureLagSeconds ?? 0}s 无更新——本局回合/动作可能不完整（协议通道仍在，无需重开）
          </div>
        ) : (
        // ADR-264 D2：三分态——通道死（已在上支拦掉）> 有丢包（平凡真标注）> 无丢包。
        // 丢包数来自驱动 `pcap_stats`（psDrop，null/undefined = 驱动未知 ⇒ 不标注，也不说「干净」）。
        (() => {
          const drop = props.supervision?.capturePsDrop;
          const dropKnown = typeof drop === 'number' && Number.isFinite(drop);
          const recv = props.supervision?.capturePsRecv;
          const diagTitle =
            `采集网卡：${props.supervision?.captureIface || '未知'}｜采集总帧：${props.supervision?.captureTotalFrames ?? 0}` +
            `${dropKnown ? `｜驱动收包：${recv ?? '未知'}｜驱动丢包：${drop}` : '｜驱动丢包：未知（驱动不支持或未起采）'}` +
            '｜修法：运行网络诊断工具核查网卡绑定，或在悬浮助手设置中切换采集网卡（切换后需完全退出游戏重新登录）';
          return (
        <div style={{ fontSize: 11, color: C.textDim, display: 'flex', alignItems: 'center', gap: 6 }}>
          {dropKnown && drop > 0 ? (
            <span
              style={{ color: C.warn }}
              title={`${diagTitle}｜丢包意味着本局可能有动作行未被采到，此处的「无差异」只在已采到的帧内成立`}
            >
              对账：{drop} 帧丢包内无差异
            </span>
          ) : (
            <span title={diagTitle}>对账：无差异</span>
          )}
          <button
            onClick={() => {
              // F-78：dump 改请求制——主窗 dump 自己的权威状态（本 webview 的 feed 实例
              // 回合机无 wasm 恒死，本地 dump 无诊断价值）。
              void emit(EV_OVERLAY_USER_ACTION, { json: JSON.stringify({ action: 'diagDump' }) }).catch(() => {});
            }}
            style={{ border: '1px solid #3A4A63', background: 'transparent', color: '#7AA3CC', borderRadius: 4, fontSize: 10, padding: '1px 6px', cursor: 'pointer' }}
            title="一键全量状态dump（主窗权威状态写日志，用于排查面板问题）"
          >🔍 dump</button>
          {/* 🐞 报错按钮已上移到吸顶标题行（2026-10-20 用户口径：固定顶部，用户不会拉到底部）。 */}
        </div>
          );
        })()
        )
      ) : null}
      {/* ADR-264 D6-4：受击预估（敌方技能面 → 我方当前出战，按最可能伤害降序）。
          数值全部来自引擎逐技预估（wasm battle_preview_skill_damages 敌侧），面板只做排序/呈现；
          无敌方技能面或无引擎 ⇒ 不出现（不补 0、不猜）。
          ADR-414 AD-3（2026-11-26 复核 R-02 / 拍板 T-02b）：**只有判定为参战才渲染**——观战/
          判定中面板宣称「不进行推算」，且观战视角是任意指派的（「敌技→我方」数值本身无意义），
          渲染闸在此显式把关（产出侧另有一道，见 assistantBattleMirror.derivationsAllowed）。 */}
      {showRounds && estimatesMode && (props.supervision?.threatTable?.length ?? 0) > 0 ? (
        <div
          data-testid="overlay_threat_table"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            padding: '4px 6px',
            background: 'rgba(122,163,204,0.08)',
            borderRadius: 6,
          }}
        >
          <div style={{ fontSize: 10, color: C.textDim }}>受击预估（敌方技能 → 我方当前，按威胁降序）</div>
          {props.supervision!.threatTable!.map((t) => (
            <div key={`threat-${t.name}`} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10 }}>
              <span style={{ color: C.text }}>{t.name}</span>
              <span style={{ color: C.textDim }}>
                {t.min === t.max ? t.damage : `${t.min}-${t.max}`} 伤害
                {' · '}
                {t.hpPctMin === t.hpPctMax ? `${t.hpPctMin}%` : `${t.hpPctMin}%-${t.hpPctMax}%`}
                {t.koTurns != null ? ` · ${t.koTurns} 回合 KO` : ''}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {/* 状态栏 v2（2026-10-14 用户口径升级：「能力等级栏」→双方状态栏，对战同款呈现
          增益/减益/特性/印记/效果——能接尽接；旧「只上能力等级 30 族」口径废止）。
          族色：增益=绿 / 减益=橙红 / 特性=蓝 / 效果·印记=紫灰。旧载荷无 statusBoard ⇒ 回落能力等级 chips。 */}
      {showRounds && (() => {
        const board = s.protocol?.statusBoard;
        const fx = s.protocol?.statStages;
        // 2026-11-04（用户口径）：引擎推演的 buff/印记**不再进入状态栏**——见下方 merge 处注释。
        const mergeDedup = (
          a: Array<{ pet: string; kind: string; label: string; stacks?: number }>,
          b: Array<{ pet: string; kind: string; label: string; stacks?: number }>,
        ) => {
          const seen = new Set<string>();
          const merged = [...a, ...b].filter((e) => {
            const k = `${e.pet}|${e.kind}|${e.label}`;
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          });
          // 2026-10-20（F-171 实机「魔防-50 显示两条」）：协议能力等级（kind=buff/debuff）
          // 与引擎 buff chips（kind=effect）可能同名不同族 ⇒ 上一轮去重拦不住。按
          // 「宠 + 属性」再收一次，保留先出现的一条（协议层在前，权威）。
          const STAT_LABEL_RE = /^(物攻|魔攻|物防|魔防|速度|命中|闪避|暴击)/;
          const statSeen = new Set<string>();
          return merged.filter((e) => {
            const stat = e.label.match(STAT_LABEL_RE)?.[1] ?? '';
            if (!stat) return true;
            const k = `${e.pet}|${stat}`;
            if (statSeen.has(k)) return false;
            statSeen.add(k);
            return true;
          });
        };
        // 2026-11-04（用户口径，ADR-264 验收局）：**状态栏只呈现协议真值**。
        // 旧实现把引擎 fieldState 的 buffs/buffChips（`engineBuffs`）与队伍印记
        // （`markEntries`）并进状态栏，注释当时写的是「效果族 = 引擎推演」。实测后果：
        // 敌方火神身上挂着引擎自己推出来的增益（用户报「奇怪的 buff」），而我方
        // 伊兰亚龙的协议增益反而被显示策略压掉 ⇒ 真值缺席、推演冒充真值。
        // 口径：buff/印记是**协议帧直接下发的状态**（et=2 / battle_inside_pet_info.buffs），
        // 引擎只在「换人/技能这类确定规则」上做校准，不得自造状态上屏（L1-019 / ADR-258）。
        // 引擎 fieldState 仍保留在镜像里供推演/军师使用，只是**不再进入状态栏**。
        const myBoardRaw = mergeDedup(board?.my ?? [], []);
        const enBoardRaw = mergeDedup(board?.enemy ?? [], []);
        // 2026-10-18：协议状态板同样只留**当前出战宠**（换下宠的能力等级/特性不再挂屏）。
        const normPet = (s: string): string => (s ?? '').replace(/[\u200b-\u200d\ufeff\s]/g, '');
        const activeOf = (idx: number): string => {
          // ADR-452 S4：出战名只认协议真值；引擎 currentIdx **不再兜底**（推断值不得冒充场上）。
          return (idx === 0 ? s.my.activeName : s.enemy.activeName) || '';
        };
        const filterActive = (
          arr: Array<{ pet: string; kind: string; label: string; stacks?: number }>,
          active: string,
        ) => {
          // 2026-11-04 实机（用户问「迪莫换下后二次推送又有特性」）：
          // 旧实现 `if (!active) return arr` ⇒ 出战名未知（换人/阵亡间隙、协议未确认）时
          // **整队条目全部放行**——已换下/已阵亡的宠，只要协议 buff 快照里还留着条目，
          // 它的特性行（图鉴静态联立兜底）就重新上屏。
          // 口径：出战名未知 ⇒ 状态栏空态（待判定），不把全队状态当场上状态展示。
          if (!active) return [];
          const a = normPet(active);
          return arr.filter((e) => {
            const p = normPet(e.pet);
            return p === a || p.includes(a) || a.includes(p);
          });
        };
        // 2026-10-31（用户实机「状态栏一大堆奇怪东西」）：渲染层统一兜底过滤——
        // 协议 statusBoard 与引擎 buffs 两路都可能带出机制内部跟踪器（「光」「萌化用」
        // 等），此前只在协议路过滤（protocolTruthFeed），引擎路漏网 ⇒ 在最终渲染前
        // 对合并结果统一过一遍（名单单源 = protocolTruthFeed 导出）。
        const notInternal = (e: { label: string }): boolean =>
          !isInternalEffectName(e.label);
        // 2026-11-01 用户口径（实机「迪莫 / 最好 / 最好的伙伴+1 / 最好 / 最好的伙伴」重复）：
        // **按「宠 + 归一标签」再收一次**——同一特性/效果可能同时来自协议状态板（kind=trait）
        // 与引擎 buff（kind=effect），旧 mergeDedup 的键含 kind 拦不住；层数带 `+N` 后缀也会
        // 让同一条变成两条。规则 = 同名合并、保留层数高者、同层数优先 kind=trait。
        const labelKey = (e: { pet: string; label: string }): string =>
          `${normPet(e.pet)}|${(e.label ?? '').replace(/[+＋]\s*\d+$/g, '').trim()}`;
        const dedupeByLabel = (
          arr: Array<{ pet: string; kind: string; label: string; stacks?: number }>,
        ): Array<{ pet: string; kind: string; label: string; stacks?: number }> => {
          const out: Array<{ pet: string; kind: string; label: string; stacks?: number }> = [];
          const at = new Map<string, number>();
          for (const e of arr) {
            const k = labelKey(e);
            const i = at.get(k);
            if (i == null) {
              at.set(k, out.length);
              out.push(e);
              continue;
            }
            const prev = out[i];
            const ps = prev.stacks ?? 0;
            const cs = e.stacks ?? 0;
            const better =
              cs > ps ||
              (cs === ps && prev.kind !== 'trait' && e.kind === 'trait') ||
              (cs === ps && prev.kind === e.kind && (e.label ?? '').length < (prev.label ?? '').length);
            if (better) out[i] = e;
          }
          return out;
        };
        const myBoard = dedupeByLabel(filterActive(myBoardRaw, activeOf(0)).filter(notInternal));
        const enBoard = dedupeByLabel(filterActive(enBoardRaw, activeOf(1)).filter(notInternal));
        // 诊断留痕（2026-11-01）：下次再出现「重复文本」可从这一行直接定位来源与层数。
        {
          const sig = [...myBoard, ...enBoard].map((e) => `${e.pet}:${e.kind}:${e.label}${e.stacks != null ? `+${e.stacks}` : ''}`).join('|');
          if (sig !== lastStatusBoardSig) {
            lastStatusBoardSig = sig;
            diagLog('overlay', `状态栏条目（去重后）：${sig || '-'}`);
          }
        }
        // 2026-11-01 实机（敌方技能面疑似串成我方迪莫的携带面）：把两侧技能面的**来源**
        // 按「宠:source」留痕（值级去重），下次复现能直接判定是 usage/learnset 兜底还是
        // engine/protocol 面，以及有没有跨侧重名。低成本常驻诊断。
        {
          const srcSig = [
            ...s.my.roster.map((r) => `我:${r.name}:${(r as { skillsSource?: string }).skillsSource ?? '-'}`),
            ...s.enemy.roster.map((r) => `敌:${r.name}:${(r as { skillsSource?: string }).skillsSource ?? '-'}`),
          ].join('|');
          if (srcSig !== lastSkillSourceSig) {
            lastSkillSourceSig = srcSig;
            diagLog('overlay', `技能面来源：${srcSig}`);
          }
        }
        const myFx = fx?.my ?? [];
        const enFx = fx?.enemy ?? [];
        // 2026-11-02 实机（「彩蝶鲨 灼烧×3 魔攻+50% 魔攻+50% 物攻+50% 物攻+50%」重复）：
        // 面板同时有 **board**（协议/引擎合并）与 **statStages 回落渲染**两条路，之前诊断只打
        // board ⇒ 重复来源无法定位。这里把第二条路也落一行（值级去重）。
        {
          const fxSig = [...myFx, ...enFx]
            .map((e) => `${e.pet}:${e.stat}${e.value}`)
            .join('|');
          if (fxSig !== lastStatStageSig) {
            lastStatStageSig = fxSig;
            diagLog('overlay', `能力等级回落渲染（statStages）：${fxSig || '-'}`);
          }
        }
        // 2026-11-02 实机（「彩蝶鲨 灼烧×3 魔攻+50% 魔攻+50% 物攻+50% 物攻+50%」重复）：
        // 面板同时有 **board**（协议/引擎合并）与 **statStages 回落渲染**两条路，之前诊断只打
        // board ⇒ 重复来源无法定位。这里把两条路都落一行（值级去重）。
        {
          const fxSig = [...myFx, ...enFx]
            .map((e) => `${e.pet}:${e.stat}${e.value}`)
            .join('|');
          if (fxSig !== lastStatStageSig) {
            lastStatStageSig = fxSig;
            diagLog('overlay', `能力等级回落渲染（statStages）：${fxSig || '-'}`);
          }
        }
        const hasBoard = myBoard.length + enBoard.length > 0;
        if (!hasBoard && myFx.length === 0 && enFx.length === 0) return null;
        const KIND_COLOR: Record<string, string> = {
          buff: '#7ED99B',
          debuff: '#E88C6D',
          trait: '#6FB3F2',
          effect: '#B99AF0',
        };
        const KIND_TAG: Record<string, string> = {
          buff: '增益',
          debuff: '减益',
          trait: '特性',
          effect: '效果',
        };
        type Entry = { pet: string; kind: string; label: string; stacks?: number; icon?: string };
        const renderBoardSide = (arr: Entry[], color: string): React.ReactNode => {
          // 按宠分组（保序）：宠名 → 族色 chips。
          const byPet = new Map<string, Entry[]>();
          for (const e of arr) {
            const list = byPet.get(e.pet) ?? [];
            list.push(e);
            byPet.set(e.pet, list);
          }
          return [...byPet.entries()].map(([pet, list]) => (
            <div key={pet} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 3, marginTop: 2 }}>
              <span style={{ color, fontWeight: 600 }}>{pet}</span>
              {list.map((e, i) => (
                <span
                  key={i}
                  title={KIND_TAG[e.kind] ?? e.kind}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 2,
                    color: KIND_COLOR[e.kind] ?? '#9AA7BD',
                    background: C.rowBg,
                    borderRadius: 4,
                    padding: '0 4px',
                    fontSize: 10,
                    fontWeight: 600,
                  }}
                >
                  {/* 2026-10-18：图标 + 层数（与对战域同一套 statusIcons 资产）。 */}
                  <EffectIcon label={e.label} kind={e.kind} icon={e.icon} />
                  <span>
                    {(() => {
                      // 2026-11-01 用户口径（实机「萌化-2」）：`+/-` 只用于**能力等级族**
                      //（物攻/魔攻/物防/魔防/速度/命中/闪避/暴击 的净层数差）；其余 buff/debuff
                      // 的 stacks 是**层数**，一律显示 `×N`（萌化×2 而不是 萌化-2）。
                      const isStatStage =
                        (e.kind === 'buff' || e.kind === 'debuff') &&
                        /^(物攻|魔攻|物防|魔防|速度|命中|闪避|暴击)/.test(e.label);
                      if (isStatStage) {
                        return `${e.label}${e.kind === 'debuff' ? '-' : '+'}${e.stacks ?? ''}`;
                      }
                      if ((e.kind === 'buff' || e.kind === 'debuff') && e.stacks != null) {
                        return `${e.label}×${Math.abs(e.stacks)}`;
                      }
                      // 特性族：显式标「特性 · 名 ×N」（用户 2026-11-02 预期呈现口径）。
                      if (e.kind === 'trait') {
                        return `特性 · ${e.label}${e.stacks != null ? `×${Math.abs(e.stacks)}` : ''}`;
                      }
                      return e.label;
                    })()}
                  </span>
                  {e.kind !== 'buff' && e.kind !== 'debuff' && e.stacks ? (
                    <span style={{ color: C.textDim, fontSize: 10 }}>×{e.stacks}</span>
                  ) : null}
                </span>
              ))}
            </div>
          ));
        };
        // 旧载荷回落：能力等级 chips（同旧版渲染）。
        const renderLegacySide = (arr: Array<{ pet: string; stat: string; value: number }>, color: string): React.ReactNode => {
          const byPet = new Map<string, Array<{ stat: string; value: number }>>();
          for (const e of arr) {
            const list = byPet.get(e.pet) ?? [];
            list.push({ stat: e.stat, value: e.value });
            byPet.set(e.pet, list);
          }
          return [...byPet.entries()].map(([pet, list]) => (
            <div key={pet} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 3, marginTop: 2 }}>
              <span style={{ color, fontWeight: 600 }}>{pet}</span>
              {list.map((e, i) => (
                <span key={i} style={{ color: e.value >= 0 ? '#7ED99B' : '#E88C6D', background: '#20304A', borderRadius: 4, padding: '0 4px', fontSize: 10, fontWeight: 600 }}>
                  {e.stat}{e.value}
                </span>
              ))}
            </div>
          ));
        };
        return (
          <div style={{ fontSize: 10, padding: '3px 6px', background: C.rowBg, borderRadius: 6, color: C.textDim, lineHeight: 1.6 }}>
            <span style={{ color: C.accent, fontWeight: 600 }}>状态栏</span>
            <span style={{ marginLeft: 6, fontSize: 10, color: C.textDim }}>
              增益/减益/特性/效果
            </span>
            {hasBoard ? (
              <>
                {renderBoardSide(myBoard, C.text)}
                {renderBoardSide(enBoard, C.warn)}
              </>
            ) : (
              <>
                {renderLegacySide(myFx, C.text)}
                {renderLegacySide(enFx, C.warn)}
              </>
            )}
          </div>
        );
      })()}
      {/* 逐回合行动史（近 12 回合，新在上；精灵名/技能名可点修正） */}
      {showRounds && <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: roundsCap, overflowY: 'auto' }}>
        {/* ADR-414 AD-3（T-02b）：观战/判定中空回合**不附解释文案**（留空，不写「尚无…」）。 */}
        {estimatesMode && rounds.length === 0 && <div style={{ fontSize: 11, color: C.textDim }}>尚无已收束回合</div>}
        {[...rounds].reverse().map((r) => (
          <div
            key={r.round}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              // item2：落在回合卡空白区 = 归置到该回合末尾（行上掉落由行级处理并 stopPropagation）。
              e.stopPropagation();
              const from = dragFromRef.current;
              if (from && from.round !== r.round) sendMove(from.round, from.index, r.round);
              dragFromRef.current = null;
            }}
            style={{ padding: '4px 6px', background: C.rowBg, borderRadius: 6 }}
          >
            <div style={{ fontSize: 10, color: C.textDim, marginBottom: 2 }}>
              R{r.round}
              {(r as { open?: boolean }).open ? (
                <span style={{ color: C.accent }}>（进行中）</span>
              ) : null}
              {
                /* 2026-11-03（用户实机「电脑卡致面板滞后一回合」）：回合号在推进但动作桶
                    整段为空 = 采集侧内容缺失（卡顿丢帧/表演流未下发），不是逻辑滞后——
                    显式标注（L1-019），不静默显示空回合让用户误读成「滞后」。
                    ADR-414 AD-3（T-02b）：观战/判定中不附这类解释文案（空回合留空）。 */
                estimatesMode &&
                !(r as { open?: boolean }).open &&
                (r.actions ?? []).length === 0 && (
                  <span style={{ color: C.warn }}>（本回合动作未采集到 · 设备卡顿/丢帧时会出现）</span>
                )
              }
            </div>
            {/* 第 3 条（2026-10-13 用户反馈）：连击多段伤害行折叠「受到47伤害×5」——相邻同目标
                同伤害合并（剩血括号不参与键——逐段剩血递减是常态），数据层留全量不动。 */}
            {(() => {
              type FoldItem = {
                a: (typeof r.actions)[number];
                count: number;
                key: string | null;
                startIdx: number;
                damages: number[];
              };
              const folded: FoldItem[] = [];
              (r.actions ?? []).forEach((a, ai) => {
                const key = a.damageLine ? a.text.replace(/（[^）]*）/g, '') : null;
                const prev = folded[folded.length - 1];
                if (key !== null && prev && prev.key === key) {
                  prev.count += 1;
                  if (typeof a.damage === 'number' && a.damage > 0) prev.damages.push(a.damage);
                } else {
                  folded.push({
                    a,
                    count: 1,
                    key,
                    startIdx: ai,
                    damages: typeof a.damage === 'number' && a.damage > 0 ? [a.damage] : [],
                  });
                }
              });
              // 2026-11-10（用户口径）：连击折叠必须给合计——「7×79=553」；伤害值不同时退化为
              // 「N段=合计」。数据层仍保留逐段原始行，这里只改显示。
              const foldedDamageText = (text: string, count: number, damages: number[]): string => {
                const base = text.replace(/（[^）]*）/g, '');
                if (count <= 1) return text;
                if (damages.length !== count) return `${base} ×${count}`;
                const sum = damages.reduce((x, y) => x + y, 0);
                if (new Set(damages).size === 1) {
                  return `${base} ×${count}（${count}×${damages[0]}=${sum}）`;
                }
                return `${base} ×${count}（${count}段=${sum}）`;
              };
              // 2026-11-02 用户口径（动作公开化要能看「什么时候到的」）：**进行中回合**每行
              // 右侧标 +Δs（相对本回合第一行到达时刻）。已收束回合不标（历史行时间无意义）。
              const openBaseT = (r as { open?: boolean }).open
                ? (r.actions ?? []).find((x) => typeof (x as { t?: number }).t === 'number') as
                    | { t?: number }
                    | undefined
                : undefined;
              return folded.map(({ a, count, startIdx, damages }, j) => {
                const row =
                  count > 1
                    ? renderActionLine(r.round, { ...a, text: foldedDamageText(a.text, count, damages) }, j)
                    : renderActionLine(r.round, a, j);
                const at = (a as { t?: number }).t;
                const deltaS =
                  openBaseT && typeof openBaseT.t === 'number' && typeof at === 'number'
                    ? Math.max(0, (at - openBaseT.t) / 1000)
                    : null;
                return (
                  <div
                    key={`${r.round}-${startIdx}`}
                    draggable
                    onDragStart={() => { dragFromRef.current = { round: r.round, index: startIdx }; }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.stopPropagation();
                      const from = dragFromRef.current;
                      if (from && from.round === r.round && from.index !== startIdx) {
                        sendReorder(r.round, from.index, startIdx);
                      } else if (from && from.round !== r.round) {
                        // item2（2026-10-14 用户口径）：跨回合拖动——落到他回合某行前。
                        sendMove(from.round, from.index, r.round, startIdx);
                      }
                      dragFromRef.current = null;
                    }}
                    style={{ display: 'flex', alignItems: 'flex-start', gap: 4 }}
                  >
                    <span title="拖动排序 / 拖到其他回合=归置该回合（item2）" style={{ cursor: 'grab', color: C.textDim, fontSize: 10, lineHeight: '18px' }}>⠿</span>
                    <div style={{ flex: 1, minWidth: 0 }}>{row}</div>
                    {deltaS != null ? (
                      <span
                        title="该行动到达时刻（相对本回合首行）"
                        style={{ color: C.textDim, fontSize: 10, lineHeight: '18px', flexShrink: 0 }}
                      >
                        +{deltaS.toFixed(1)}s
                      </span>
                    ) : null}
                    <button
                      title="改事件类型"
                      onClick={() => setPicker({ kind: 'kind', round: r.round, index: startIdx, base: '' })}
                      style={{ border: 'none', background: 'transparent', color: C.textDim, cursor: 'pointer', fontSize: 10 }}
                    >⇄</button>
                    <button
                      title="删除此行"
                      onClick={() => sendCorrect(r.round, startIdx, { del: true })}
                      style={{ border: 'none', background: 'transparent', color: C.textDim, cursor: 'pointer', fontSize: 10 }}
                    >✕</button>
                  </div>
                );
              });
            })()}
            {/* 2026-10-14 用户口径「像手动记录面板那样手动记录发生的事情」：回合卡下方补录 */}
            <button
              onClick={() => setAddForm(addForm?.round === r.round ? null : { round: r.round, kind: 'skill', side: 'my', pet: '', name: '', petTo: '', damage: '' })}
              style={{ width: '100%', marginTop: 4, border: '1px dashed ' + C.accent, background: 'transparent', color: C.accent, borderRadius: 6, fontSize: 11, padding: '3px 0', cursor: 'pointer' }}
            >＋ 手动补录动作</button>
            {addForm?.round === r.round && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4, alignItems: 'center' }}>
                <select value={addForm.kind} onChange={(e) => setAddForm({ ...addForm, kind: e.target.value })} style={{ fontSize: 11, background: C.rowBg, color: C.text, border: `1px solid ${C.cardBorder}`, borderRadius: 4 }}>
                  <option value="skill">技能</option><option value="trait">特性</option><option value="switch">换人</option>
                  <option value="damage">伤害</option><option value="faint">阵亡</option><option value="magic">魔法</option>
                </select>
                <select value={addForm.side} onChange={(e) => setAddForm({ ...addForm, side: e.target.value as 'my' | 'enemy' })} style={{ fontSize: 11, background: C.rowBg, color: C.text, border: `1px solid ${C.cardBorder}`, borderRadius: 4 }}>
                  <option value="my">我方</option><option value="enemy">敌方</option>
                </select>
                <input list="add-pet-opts" placeholder="精灵名（可选/可搜）" value={addForm.pet} onChange={(e) => setAddForm({ ...addForm, pet: e.target.value })} style={{ width: 76, fontSize: 11, background: C.rowBg, color: C.text, border: `1px solid ${C.cardBorder}`, borderRadius: 4, padding: '2px 6px' }} />
                {addForm.kind === 'switch' ? (
                  <input list="add-pet-opts" placeholder="换上（可选/可搜）" value={addForm.petTo} onChange={(e) => setAddForm({ ...addForm, petTo: e.target.value })} style={{ width: 76, fontSize: 11, background: C.rowBg, color: C.text, border: `1px solid ${C.cardBorder}`, borderRadius: 4, padding: '2px 6px' }} />
                ) : addForm.kind === 'damage' ? (
                  <input placeholder="伤害值" value={addForm.damage} onChange={(e) => setAddForm({ ...addForm, damage: e.target.value })} style={{ width: 60, fontSize: 11, background: C.rowBg, color: C.text, border: `1px solid ${C.cardBorder}`, borderRadius: 4, padding: '2px 6px' }} />
                ) : addForm.kind === 'faint' ? null : (
                  <input list="add-name-opts" placeholder={addForm.kind === 'trait' ? '特性名（可选/可搜）' : addForm.kind === 'magic' ? '魔法名（可选/可搜）' : '技能名（可选/可搜）'} value={addForm.name} onChange={(e) => setAddForm({ ...addForm, name: e.target.value })} style={{ width: 90, fontSize: 11, background: C.rowBg, color: C.text, border: `1px solid ${C.cardBorder}`, borderRadius: 4, padding: '2px 6px' }} />
                )}
                {/* 2026-10-15：补录候选 datalist（下拉备选 + 可搜索 + 可手输兜底） */}
                <datalist id="add-pet-opts">
                  {addOptions.pets.map((n) => <option key={n} value={n} />)}
                </datalist>
                <datalist id="add-name-opts">
                  {addOptions.names.map((n) => <option key={n} value={n} />)}
                </datalist>
                <button
                  onClick={() => {
                    const f = addForm;
                    const pre = f.side === 'my' ? '我方' : '敌方';
                    const text =
                      f.kind === 'switch' ? `${pre} ${f.pet || '？'} → ${f.petTo || '？'}（换人）`
                        : f.kind === 'faint' ? `${pre} ${f.pet || '？'} 阵亡`
                        : f.kind === 'damage' ? `${pre} ${f.pet || '？'} 受到 ${Number(f.damage) || 0} 伤害`
                        : f.kind === 'trait' ? `${pre} ${f.pet || '？'} 触发特性【${f.name || '？'}】`
                        : f.kind === 'magic' ? `${pre} ${f.pet || '？'} 使用了【${f.name || '？'}】（魔法）`
                        : `${pre} ${f.pet || '？'} 使用了【${f.name || '？'}】`;
                    sendInsert(f.round, { side: f.side, kind: f.kind, text, pet: f.pet, name: f.name });
                    setAddForm(null);
                  }}
                  style={{ fontSize: 11, background: C.accent, color: '#fff', border: 'none', borderRadius: 4, padding: '3px 8px', cursor: 'pointer' }}
                >添加</button>
                <button onClick={() => setAddForm(null)} style={{ fontSize: 11, background: 'transparent', color: C.textDim, border: 'none', cursor: 'pointer' }}>取消</button>
              </div>
            )}
        {/* 2026-10-14 用户口径：修正候选区放在**被改回合卡片下方**（旧=面板底部，
            改顶上回合还得把面板拉到底——交互不合理）。 */}
      {picker && picker.round === r.round && (
        <div style={{ position: 'sticky', bottom: 0, background: C.panel, border: `1px solid ${C.accent}`, borderRadius: 8, padding: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
            <span style={{ fontSize: 11, color: C.accent }}>
              {picker.kind === 'kind'
                ? '改事件类型'
                : picker.kind === 'pet'
                  ? picker.target === 'petTo'
                    ? '修正换上精灵'
                    : '修正精灵'
                  : picker.kind === 'trait'
                    ? '修正特性'
                    : picker.kind === 'magic'
                      ? '修正共鸣魔法'
                      : '修正技能'}
            </span>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={picker.kind === 'skill' ? '搜索全技能表…' : '过滤…'}
              style={{ flex: 1, fontSize: 11, background: C.rowBg, color: C.text, border: `1px solid ${C.cardBorder}`, borderRadius: 4, padding: '2px 6px' }}
            />
            <button onClick={() => setPicker(null)} style={{ border: 'none', background: 'transparent', color: C.textDim, cursor: 'pointer', fontSize: 12 }}>✕</button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, maxHeight: pickerCap, overflowY: 'auto' }}>
            {picker.kind === 'kind' &&
              ([['skill', '技能'], ['trait', '特性'], ['switch', '换人'], ['damage', '伤害'], ['faint', '阵亡'], ['magic', '魔法']] as const).map(
                ([k, label]) => (
                  <button
                    key={k}
                    onClick={() => { sendCorrect(picker.round, picker.index, { kind: k }); setPicker(null); }}
                    style={{ border: `1px solid ${C.cardBorder}`, background: C.rowBg, color: C.text, borderRadius: 4, fontSize: 11, padding: '2px 6px', cursor: 'pointer' }}
                  >{label}</button>
                ),
              )}
            {picker.kind === 'pet' && petPool.length === 0 && <span style={{ fontSize: 11, color: C.textDim }}>无候选（过滤词试试）</span>}
            {picker.kind !== 'pet' && picker.kind !== 'kind' && orderedPool.length === 0 && <span style={{ fontSize: 11, color: C.textDim }}>无候选（搜索试试）</span>}
            {picker.kind === 'pet' && petPool.map((c) => (
              <button
                key={`${c.side}|${c.name}`}
                onClick={() => {
                  // 候选自带侧别（旧版按名推断 isMy 在双方同名时恒 my——修正落错侧的根因）。
                  // 换人行 target=petTo ⇒ 重建换上槽（petTo 字段）；其余重建主体（pet 字段）。
                  if (picker.target === 'petTo') {
                    sendCorrect(picker.round, picker.index, { petTo: c.name });
                  } else {
                    sendCorrect(picker.round, picker.index, { pet: c.name, side: c.side });
                  }
                  setPicker(null);
                }}
                style={{ border: `1px solid ${c.side === 'my' ? C.accent : C.warn}`, background: C.rowBg, color: C.text, borderRadius: 4, fontSize: 11, padding: '2px 6px', cursor: 'pointer' }}
              >{c.side === 'my' ? '我·' : '敌·'}{c.name}</button>
            ))}
            {picker.kind !== 'pet' && picker.kind !== 'kind' && orderedPool.map((c) => (
              <button
                key={c}
                onClick={() => {
                  // skill/trait/magic 统一 name 通道（重建按 kind 分支选 verb/格式）。
                  sendCorrect(picker.round, picker.index, { name: c });
                  setPicker(null);
                }}
                style={{ border: `1px solid ${C.cardBorder}`, background: C.rowBg, color: C.text, borderRadius: 4, fontSize: 11, padding: '2px 6px', cursor: 'pointer' }}
              >{c}</button>
            ))}
          </div>
        </div>
      )}

          </div>
        ))}
      </div>}

    </div>
  );
}

/** 结束确认弹窗按钮公共样式（继续/结束共用；对齐 Android showEndBattleConfirm 按钮 radius 20dp / padding 20,10dp） */
const END_BTN: React.CSSProperties = {
  flex: 1,
  height: 40,
  borderRadius: 20,
  border: 'none',
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
};

/** 天气英文枚举 → 本地标签（ADR-223 P1-6：映射单源抽到 `lib/battleWeather`，
 *  HUD 与浮窗共用；`none`/未知返回空串 = 不渲染）。 */
function weatherLabel(weather: string, t: (k: string) => string): string {
  const key = weatherI18nKey(weather);
  return key ? t(key) : '';
}

/**
 * ADR-244 D5：阵亡/脱离补位建议块（「换谁上」）。
 *
 * 数据 = 快照 `forcedSwitch`（双源窗口 + wasm `session_switch_options` 候选）。
 * 诚实口径（L1-019）：
 * - 只有协议信号（引擎未暂停）⇒ 不列候选，明示「等待引擎补位请求」；
 * - 无价值网 ⇒ `winRate=null`，只列 HP/速度，标题写明「不排名」，禁止编胜率；
 * - 有估值 ⇒ 明示「补位后估值（不含后续回合演化）」——它不是全局胜率。
 */
function ForcedSwitchPanel({ data }: { data?: BattleStateView['forcedSwitch'] | null }) {
  const { t } = useTranslation();
  if (!data?.active) return null;
  const ranked = data.rankSource === 'value_net';
  const best = ranked ? data.candidates[0] : null;
  const detach = data.kind === 'detach';
  const enemyCands = data.enemyCandidates ?? [];
  return (
    <div
      data-testid="overlay_forced_switch"
      style={{
        border: `1px solid ${C.accent ?? C.cardBorder}`,
        borderRadius: 10,
        padding: '8px 10px',
        marginBottom: 8,
        background: C.card,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: C.text }}>
        <span>{detach ? t('overlay_forced_switch_title_detach') : t('overlay_forced_switch_title')}</span>
        <span style={{ color: C.textDim, fontWeight: 400 }}>
          {detach
            ? t('overlay_forced_switch_detach', { name: data.deadPet, skill: data.reason ?? '' })
            : t('overlay_forced_switch_dead', { name: data.deadPet })}
        </span>
      </div>
      {data.candidates.length === 0 ? (
        <div style={{ fontSize: 12, color: C.textDim, marginTop: 4 }}>
          {t('overlay_forced_switch_pending')}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 4 }}>
          {data.candidates.map((c, i) => (
            <div key={`${c.pet}-${c.petIndex}-${i}`} style={{ display: 'flex', alignItems: 'baseline', gap: 6, fontSize: 12 }}>
              <span style={{ width: 14, color: C.textDim }}>{i + 1}</span>
              <span style={{ fontWeight: best && c.pet === best.pet ? 700 : 400, color: C.text }}>{c.pet}</span>
              <span style={{ color: C.textDim }}>
                HP {Math.round(c.hpPct * 100)}% · {t('overlay_forced_switch_speed')} {c.speed}
              </span>
              <span style={{ marginLeft: 'auto', color: c.winRate == null ? C.textDim : C.good ?? C.text }}>
                {c.winRate == null ? '—' : `${Math.round(c.winRate * 100)}%`}
                {best && c.pet === best.pet ? ` · ${t('overlay_forced_switch_best')}` : ''}
              </span>
            </div>
          ))}
        </div>
      )}
      {data.bothSides && enemyCands.length > 0 ? (
        <div data-testid="overlay_forced_switch_enemy" style={{ marginTop: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: C.text }}>
            {t('overlay_forced_switch_enemy_title')}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 2 }}>
            {enemyCands.map((c, i) => (
              <div key={`enemy-${c.pet}-${c.petIndex}-${i}`} style={{ display: 'flex', alignItems: 'baseline', gap: 6, fontSize: 12 }}>
                <span style={{ width: 14, color: C.textDim }}>{i + 1}</span>
                <span style={{ color: C.text }}>{c.pet}</span>
                <span style={{ color: C.textDim }}>
                  HP {Math.round(c.hpPct * 100)}% · {t('overlay_forced_switch_speed')} {c.speed}
                </span>
                <span style={{ marginLeft: 'auto', color: C.textDim }}>
                  {c.winRate == null ? '—' : `${Math.round(c.winRate * 100)}%`}
                </span>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 11, color: C.textDim, marginTop: 2 }}>
            {t('overlay_forced_switch_enemy_note')}
          </div>
        </div>
      ) : null}
      <div style={{ fontSize: 11, color: C.textDim, marginTop: 4 }}>
        {ranked
          ? t('overlay_forced_switch_note')
          : data.candidates.length > 0
            ? t('overlay_forced_switch_no_net')
            : ''}
      </div>
    </div>
  );
}

/**
 * ADR-257 D3 / CORR-UI-020：**合法动作分阶段面板**。
 *
 * 只回答「本阶段有哪些合法动作」——共鸣魔法 / 换人 / 技能 / 等待；不做完整动作序列
 * 排序枚举。数据 = 引擎 `LegalActionGenerator` 的只读投影（WASM
 * `battle_legal_actions_json`，与 FFI 同名同义），前端只分组/渲染，不自行推断合法性。
 * 敌方列是引擎推演，必须显式标注。
 */
function LegalActionsPanel({
  data,
  uncalibrated,
}: {
  data?: BattleStateView['legalActions'];
  uncalibrated: boolean;
}) {
  const { t } = useTranslation();
  const [side, setSide] = useState<'my' | 'enemy'>('my');
  const actions = data?.[side] ?? [];
  // ADR-263：以**引擎下发的可信度**为准（TS 降级态只作补充）——避免 TS 闸状态丢失时
  // 面板把推测面当实际携带展示。
  const faceUncalibrated =
    uncalibrated || actions.some((a) => a.skill_face_calibrated === false);
  const groups = groupLegalActions(actions).map((g) => ({
    ...g,
    label: t(`win_overlay_legal_stage_${g.stage}`),
  }));
  const sideBtn = (key: 'my' | 'enemy', label: string) => (
    <button
      key={key}
      data-testid={`overlay_legal_side_${key}`}
      onClick={() => setSide(key)}
      style={{
        border: `1px solid ${side === key ? C.accent : C.cardBorder}`,
        background: side === key ? 'rgba(74,144,217,0.25)' : 'transparent',
        color: side === key ? C.accent : C.textDim,
        borderRadius: 6,
        fontSize: 10,
        padding: '2px 8px',
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );
  return (
    <div data-testid="overlay_legal_actions" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: C.accent }}>{t('win_overlay_legal_actions')}</span>
        {sideBtn('my', t('win_overlay_legal_actions_my'))}
        {sideBtn('enemy', t('win_overlay_legal_actions_enemy'))}
      </div>
      {side === 'enemy' && (
        <div style={{ fontSize: 10, color: C.textDim }}>
          {t('win_overlay_legal_actions_enemy')}
        </div>
      )}
      {faceUncalibrated && side === 'my' && (
        <div style={{ fontSize: 10, color: C.warn, lineHeight: 1.5 }}>
          {t('win_overlay_legal_actions_uncalibrated')}
        </div>
      )}
      {actions.length === 0 ? (
        <div style={{ fontSize: 11, color: C.textDim }}>{t('win_overlay_legal_actions_empty')}</div>
      ) : (
        groups.map((g) => {
          const rows = g.actions;
          return (
            <div key={g.stage} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <div style={{ fontSize: 10, color: C.textDim, marginTop: 2 }}>
                {g.label} · {rows.length}
              </div>
              {rows.length === 0 ? (
                <div style={{ fontSize: 10, color: C.textDim }}>
                  {t(
                    g.stage === 'resonance'
                      ? 'win_overlay_legal_stage_none_resonance'
                      : 'win_overlay_legal_stage_none',
                  )}
                </div>
              ) : (
                rows.map((a) => (
                  <div
                    key={a.action_id}
                    data-testid={`overlay_legal_action_${side}_${a.action_id}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      flexWrap: 'wrap',
                      padding: '3px 8px',
                      borderRadius: 6,
                      background: C.rowBg,
                      border: `1px solid ${a.affordable ? C.cardBorder : C.danger}`,
                      opacity: a.affordable ? 1 : 0.65,
                    }}
                  >
                    <span style={{ fontSize: 11, color: C.text }}>{a.label}</span>
                    {a.energy_cost > 0 && (
                      <span style={{ fontSize: 10, color: C.textDim }}>
                        {t('win_overlay_legal_energy', { cost: a.energy_cost })}
                      </span>
                    )}
                    {!a.affordable && (
                      <span style={{ fontSize: 10, color: C.danger }}>{t('win_overlay_legal_insufficient')}</span>
                    )}
                    {a.action_id.includes('+resonance') && (
                      <span style={{ fontSize: 10, color: C.accent }}>{t('win_overlay_legal_with_resonance')}</span>
                    )}
                    {a.is_forced_switch && (
                      <span style={{ fontSize: 10, color: C.warn }}>{t('win_overlay_legal_forced_switch')}</span>
                    )}
                    {a.note && <span style={{ fontSize: 10, color: C.textDim }}>{a.note}</span>}
                  </div>
                ))
              )}
            </div>
          );
        })
      )}
    </div>
  );
}

// ── 浮窗⑤ 血量（纯展示：无人工纠偏按钮，对齐 Android HpPanel）──

function HpPanel({ state }: { state: BattleStateView }) {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <HpRow label={t('win_overlay_my_side')} side={state.my} isMy barColor={C.hpBarMy} sourceText={sourceBadgeText(state.my.hpSource, t, state.my.hpConfidence)} energy={activeEnergyOf(state, true)} />
      <HpRow label={t('win_overlay_enemy_side')} side={state.enemy} isMy={false} barColor={C.hpBarEnemy} sourceText={sourceBadgeText(state.enemy.hpSource, t, state.enemy.hpConfidence)} energy={activeEnergyOf(state, false)} />
    </div>
  );
}

/** 当前出战能量（协议能量表优先，回落引擎 fieldState；都没有 → null）。 */
function activeEnergyOf(state: BattleStateView, isMy: boolean): { value: number; cap: number } | null {
  const side = isMy ? state.my : state.enemy;
  const proto = (isMy ? state.protocol?.energyBySide?.my : state.protocol?.energyBySide?.enemy)?.[
    side.activeName
  ];
  const fsSides = (state.supervision?.fieldState ?? null) as {
    sides?: Array<{ pets?: Array<{ name?: string; energy?: number; energyCap?: number }> }>;
  } | null;
  const fsPet = (fsSides?.sides?.[isMy ? 0 : 1]?.pets ?? []).find(
    (p) => p.name === side.activeName,
  );
  const value = proto ?? fsPet?.energy;
  if (typeof value !== 'number') return null;
  return { value, cap: typeof fsPet?.energyCap === 'number' ? fsPet.energyCap : 0 };
}

// ── 批8 设计契约§三 新组件群（回合数/操作/速度线/技能预估/存活命格）──

/** §三-4 速度线（色彩+字重双维度区分我方/敌方）。 */
/**
 * 速度线面板（2026-10-13 用户口径：对齐 Web `SpeedLineChart` 形态，浮窗单列版）：
 * - 12 只**全部单列**纵向（浮窗窄幅，不分左右组），行序 = 速度降序（区间取上端）；
 * - 行 = 小头像 + 名称 + 速度简示；敌方行尾**常显推断候选括号**——速度落在其区间内的
 *   我方精灵小头像列（测它们的先后手可收窄该敌方区间，Web「推断价值括号」同款语义）；
 * - **点击行展开速度区间**（图鉴/信念收窄后的 min~max；我方确定速度无区间不展开）。
 */
function SpeedLinePanel({ info }: { info: BattleStateView['staticInfo'] }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<number | null>(null);
  if (info.speedLine.length === 0) {
    return <div style={{ fontSize: 12, color: C.textDim }}>{t('win_overlay_speed_empty')}</div>;
  }
  const rows = [...info.speedLine].sort(
    (a, b) => (b.speed || b.speedMax || 0) - (a.speed || a.speedMax || 0),
  );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {rows.map((p, i) => {
        const headUrl = petHeadUrlByPetName(p.name);
        const lo = p.speed > 0 ? p.speed : p.speedMin ?? null;
        const hi = p.speed > 0 ? p.speed : p.speedMax ?? null;
        const opened = selected === i;
        // 推断候选（敌方区间精灵）：速度落在 [lo,hi] 的我方精灵，速度快的优先测。
        const advisors =
          p.isEnemy && lo != null && hi != null && hi > 0
            ? info.speedLine
                .filter((m) => !m.isEnemy && m.speed > 0 && m.speed >= lo && m.speed <= hi)
                .sort((a, b) => b.speed - a.speed)
            : [];
        return (
          <div key={i}>
            <div
              onClick={() => setSelected(opened ? null : i)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12,
                lineHeight: 1.6,
                cursor: 'pointer',
                color: p.isEnemy ? C.warn : C.accent,
                fontWeight: p.isEnemy ? 400 : 700,
              }}
              title={p.speed > 0 ? `${p.name} ${p.speed}` : t('win_overlay_speed_range_hint')}
            >
              {headUrl ? (
                <img src={headUrl} alt={p.name} style={{ width: 22, height: 22, borderRadius: 4, objectFit: 'cover', flexShrink: 0 }} />
              ) : (
                <span
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 4,
                    background: C.rowBg,
                    border: `1px solid ${C.cardBorder}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 11,
                    color: C.text,
                    flexShrink: 0,
                  }}
                >
                  {p.name.slice(0, 1)}
                </span>
              )}
              <span style={{ color: C.text, fontWeight: p.isEnemy ? 400 : 600 }}>{p.name}</span>
              <span style={{ marginLeft: 'auto', fontSize: 11 }}>
                {p.speed > 0 ? p.speed : hi != null ? `≈${hi}` : '—'}
              </span>
              {p.speed === 0 && p.speedSource === 'belief' && (
                <span style={{ fontSize: 10, color: C.warn, flexShrink: 0 }}>
                  {t('win_overlay_speed_source_belief')}
                </span>
              )}
              {p.speed === 0 && p.speedSource === 'dex' && (
                <span style={{ fontSize: 10, color: C.textDim, flexShrink: 0 }}>
                  {t('win_overlay_speed_source_dex')}
                </span>
              )}
              {/* 推断候选括号（敌方区间精灵；Web「推断价值括号」同款——区间内未测我方小头像） */}
              {advisors.length > 0 && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, marginLeft: 2 }}>
                  <span style={{ color: C.textDim, fontSize: 11 }}>（</span>
                  {advisors.slice(0, 5).map((m) => {
                    const mh = petHeadUrlByPetName(m.name);
                    return mh ? (
                      <img key={m.name} src={mh} alt={m.name} title={t('win_overlay_speed_candidate_hint', { name: m.name, speed: m.speed })} style={{ width: 16, height: 16, borderRadius: 3, objectFit: 'cover' }} />
                    ) : (
                      <span key={m.name} title={t('win_overlay_speed_candidate_hint', { name: m.name, speed: m.speed })} style={{ width: 16, height: 16, borderRadius: 3, background: C.rowBg, border: `1px solid ${C.cardBorder}`, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: C.text }}>
                        {m.name.slice(0, 1)}
                      </span>
                    );
                  })}
                  {advisors.length > 5 && <span style={{ color: C.textDim, fontSize: 11 }}>…</span>}
                  <span style={{ color: C.textDim, fontSize: 11 }}>）</span>
                </span>
              )}
            </div>
            {/* 点击展开：速度区间（我方确定速度无区间不展开） */}
            {opened && lo != null && hi != null && p.speed === 0 && (
              <div style={{ fontSize: 11, color: C.textBody, paddingLeft: 28, paddingBottom: 2 }}>
                {t('win_overlay_speed_range', { min: lo, max: hi })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** §三-8 存活状态 + 命格（两行小头像：阵亡灰+红叉；替换血量面板）。
 *  F-57（用户口径 2026-10-09）：12 小头像**结合 HP+能量**（引擎推演 fieldState 对齐），
 *  阵亡红叉保留——一屏看全双方状态。 */
function AlivePanel({ state, myPinnedSlot, pinnedSlot, onToggleMySlot, onToggleSlot }: {
  state: BattleStateView;
  /** 2026-10-19：我方聚焦槽位（点哪只看哪只；null = 跟随场上）。 */
  myPinnedSlot?: number | null;
  /** ADR-118 §2.1：敌方槽位视角钉选（受控——单一来源在 OverlayMain，受控后 chips 与
   *  ② 面板共享同一状态）；null = 跟随场上。 */
  pinnedSlot: number | null;
  /** 点我方 chip：切换聚焦（同槽再点 = 回到场上）。 */
  onToggleMySlot?: (i: number) => void;
  /** 点敌方 chip：同槽再点 = 取消钉选（切换语义在调用方） */
  onToggleSlot: (i: number) => void;
}) {
  const { t } = useTranslation();
  // ADR-112 批（用户口径「点底部阵容 chips 看对应精灵的推断配置，没有就没有」）：
  // 敌方 chips 可点选（仅敌方——推算只推敌方配置），下方展示该槽推断摘要。
  // ADR-118：选中态提升为受控视角（原局部 useState 移除；② 面板同步切到同一槽位）。
  const pickedSlot = pinnedSlot;
  // F-57：fieldState 的 pet 状态（名→hp/energy）按名对齐到 roster 头像。
  const fsSides = ((state.supervision?.fieldState ?? null) as {
    sides?: Array<{ pets?: Array<{ name?: string; hp?: number; hpMax?: number; energy?: number; energyCap?: number; freeze?: number }> }>;
  } | null)?.sides;
  const row = (side: SideView, label: string, isMy: boolean, fsSide?: { pets?: Array<{ name?: string; hp?: number; hpMax?: number; energy?: number; energyCap?: number; freeze?: number }> }): React.ReactNode => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
      <span style={{ fontSize: 11, color: isMy ? C.accent : C.warn, fontWeight: 700, width: 26 }}>
        {label}
      </span>
      {side.roster.length === 0 && <span style={{ fontSize: 11, color: C.textDim }}>—</span>}
      {side.roster.map((p, i) => {
        // ADR-118：chips 双标注——「场上」（实际在场，名比对过归一）与「查看」（聚焦）。
        const isFieldPet = normViewName(isMy ? state.my.activeName : state.enemy.activeName) === normViewName(p.name);
        // 2026-10-19（化茧/赤子之心萌化）：场上精灵退化后协议名单名仍是原形态，
        // 头像/HP 对齐改用引擎当前形态名（fieldState 也是引擎名）。
        const devolvedName = isFieldPet && (side.moeStacks ?? 0) > 0 ? side.engineActiveName : undefined;
        const chipName = devolvedName || p.name;
        const chipForm = devolvedName ? '' : p.form ?? '';
        // 批10续（2026-09-22 用户反馈）：小头像呈现（首字不直观）——图鉴头像按名索引，
        // 未命中回落首字；与 LineupPanel 队伍预览条同源。
        // F-57：形态级解析优先（roster 自带协议形态名），缺形态名/无条目回落 default。
        const headUrl = petHeadUrlByPetNameForm(chipName, chipForm) ?? petHeadUrlByPetName(chipName);
        // F-57：HP/能量按名从 fieldState 对齐（引擎推演；缺席=不显数值只显头像）。
        const fsPet = (fsSide?.pets ?? []).find((x) => x.name === chipName)
          ?? (fsSide?.pets ?? []).find((x) => x.name === p.name);
        // ADR-112：chip 点选（点哪只看哪只；再次点击同槽 = 回到场上）。
        const picked = (isMy ? myPinnedSlot : pickedSlot) === i;
        const protoEnergy = (isMy
          ? state.protocol?.energyBySide?.my
          : state.protocol?.energyBySide?.enemy)?.[p.name];
        const energy = protoEnergy ?? fsPet?.energy;
        const energyCap = fsPet?.energyCap;
        const hpTxt = fsPet && fsPet.hpMax ? ` HP ${fsPet.hp}/${fsPet.hpMax}` : '';
        const energyTxt = energy != null ? ` 能量 ${energy}${energyCap ? `/${energyCap}` : ''}` : '';
        const chipHint = picked
          ? '（查看中，点击取消）'
          : '（点击查看该精灵配置与技能）';
        return (
        <div
          key={i}
          title={`${chipName}${devolvedName ? `（萌化退化，原形态 ${p.name}）` : ''}${chipForm ? `（${chipForm}）` : ''}${p.fainted ? '（阵亡）' : ''}${hpTxt}${energyTxt}${isFieldPet ? '（实际场上）' : ''}${chipHint}`}
          onClick={isMy ? (onToggleMySlot ? () => onToggleMySlot(i) : undefined) : () => onToggleSlot(i)}
          style={{
            width: 34,
            height: 34,
            borderRadius: 6,
            background: p.fainted ? 'rgba(255,255,255,0.06)' : C.rowBg,
            border: `1px solid ${picked ? C.accent : p.fainted ? C.danger : C.cardBorder}`,
            opacity: p.fainted ? 0.45 : 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            position: 'relative',
            fontSize: 13,
            color: p.fainted ? C.textDim : C.text,
            overflow: 'hidden',
            cursor: (isMy ? !!onToggleMySlot : true) ? 'pointer' : undefined,
            boxShadow: picked ? `0 0 0 1px ${C.accent}` : undefined,
          }}
        >
          {headUrl ? (
            <img
              src={headUrl}
              alt={chipName}
              style={{ width: '100%', height: '100%', objectFit: 'cover', filter: p.fainted ? 'grayscale(1)' : undefined }}
            />
          ) : (
            chipName.slice(0, 1)
          )}
          {/* ADR-118 双标注角标：查看（accent）/ 场上（琥珀）——与青空「查看/场上」同位语义 */}
          {(picked || isFieldPet) && (
            <span
              style={{
                position: 'absolute',
                bottom: 0,
                left: 0,
                right: 0,
                fontSize: 10,
                lineHeight: '10px',
                textAlign: 'center',
                fontWeight: 800,
                color: '#0F1620',
                background: picked ? C.accent : C.warn,
              }}
            >
              {picked ? '查看' : '场上'}
            </span>
          )}
          {p.fainted && (
            <span
              style={{
                position: 'absolute',
                top: -4,
                right: -4,
                width: 14,
                height: 14,
                borderRadius: 7,
                background: C.danger,
                color: '#fff',
                fontSize: 10,
                lineHeight: '14px',
                textAlign: 'center',
                fontWeight: 800,
              }}
            >
              ✕
            </span>
          )}
        </div>
        );
      })}
      {side.aliveCount != null && (
        <span style={{ fontSize: 11, color: C.textDim, marginLeft: 'auto' }}>
          {t('win_overlay_lives_left', { n: side.aliveCount })}
        </span>
      )}
    </div>
  );
  return (
    <div data-testid="overlay_alive_panel" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {row(state.my, t('win_overlay_my_side'), true, fsSides?.[0])}
      {row(state.enemy, t('win_overlay_enemy_side'), false, fsSides?.[1])}
      {/* ADR-112 批：选中敌方 chip ⇒ 该精灵推断配置摘要；没有就没有（不猜不编）。 */}
      {pickedSlot != null && (() => {
        const b = state.enemy.beliefsBySlot?.[pickedSlot] ?? null;
        const petName = state.enemy.roster[pickedSlot]?.name ?? '';
        return (
          <div data-testid="overlay_picked_belief" style={{ fontSize: 10, color: C.textDim, lineHeight: 1.6, padding: '4px 6px', borderRadius: 6, background: C.rowBg, border: `1px solid ${C.cardBorder}` }}>
            <span style={{ color: C.warn, fontWeight: 700 }}>{petName}</span>
            {!b || !b.hasBelief ? (
              <span style={{ marginLeft: 8 }}>
                尚无有效观测
                {b && ((b.applied ?? 0) + (b.contradictions ?? 0) + (b.rejected ?? 0) > 0)
                  ? `（观测${b.applied ?? 0}·矛盾${b.contradictions ?? 0}·拒收${b.rejected ?? 0}${b.lastReason ? `｜${beliefReasonText(b.lastReason)}` : ''}）`
                  : '（受击/出手后自动积累）'}
              </span>
            ) : (
              <>
                <span style={{ marginLeft: 8 }}>解{b.solutions}</span>
                <span style={{ marginLeft: 8, fontSize: 10 }}>
                  观测{b.applied ?? 0}·矛盾{b.contradictions ?? 0}·拒收{b.rejected ?? 0}
                </span>
                {b.configs && b.configs.natures.length > 0 && (
                  <span style={{ marginLeft: 8 }}>
                    性格：{b.configs.natures.slice(0, 3).map((n) => natureLabel(n)).join(' / ')}
                    {b.configs.natures.length > 3 ? ` 等${b.configs.natures.length}种` : ''}
                  </span>
                )}
                {b.configs && Object.keys(b.configs.iv_ranges).length > 0 && (
                  <div>
                    <span>个体：</span>
                    {(['hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed'] as const).map((k) => {
                      const raw = b.configs?.iv_ranges?.[k];
                      if (!raw || (raw[0] <= 0 && raw[1] >= 60)) return null;
                      const [lo, hi] = ivRangeUser(raw as readonly [number, number]);
                      const label = k === 'hp' ? '生命' : k === 'attack' ? '物攻' : k === 'magic_attack' ? '魔攻' : k === 'defense' ? '物防' : k === 'magic_defense' ? '魔防' : '速度';
                      return <span key={k} style={{ marginLeft: 6 }}>{label}{lo === hi ? lo : `${lo}~${hi}`}</span>;
                    })}
                  </div>
                )}
                {b.extremes && (
                  <div>
                    <span>面板：</span>
                    {(['hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed'] as const).map((k) => {
                      const lo = b.extremes?.min?.[k];
                      const hi = b.extremes?.max?.[k];
                      if (typeof lo !== 'number' || typeof hi !== 'number') return null;
                      const label = k === 'hp' ? '生命' : k === 'attack' ? '物攻' : k === 'magic_attack' ? '魔攻' : k === 'defense' ? '物防' : k === 'magic_defense' ? '魔防' : '速度';
                      return <span key={k} style={{ marginLeft: 6 }}>{label}{lo === hi ? lo : `${lo}~${hi}`}</span>;
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        );
      })()}
      {/* V15：簇模式一键切换（簇=先后手每局随机，协议无先手帧前的手动锚；
          经 userAction 通道到主窗落 localStorage（跨窗存储不共享）。 */}
      <button
        data-testid="overlay_death_cluster_toggle"
        onClick={() => {
          void emit(EV_OVERLAY_USER_ACTION, {
            json: JSON.stringify({ action: 'toggleDeathCluster' }),
          }).catch(() => {});
        }}
        style={{
          fontSize: 10,
          padding: '2px 8px',
          borderRadius: 6,
          cursor: 'pointer',
          background: 'rgba(255,255,255,0.08)',
          color: C.textDim,
          border: `1px solid ${C.cardBorder}`,
          alignSelf: 'flex-end',
        }}
        title="阵亡侧别判错时点一下翻转（簇=先后手，每局随机）"
      >
        {t('win_overlay_death_cluster_toggle')}
      </button>
    </div>
  );
}

/**
 * 面板缺口码 → 用户可读文案（P2.3d；与 Android `PanelSnapshotCodes.labels` 同语义）。
 *
 * 契约只保证机读码稳定（`turn_unavailable` / `enemy:3:identity_unavailable` …），
 * 翻译归展示层。槽级码合并成「敌方名单未到」这类整句，避免一屏 6 行槽号噪音。
 * **不补值、不改判定**（L1-019）。
 *
 * ADR-264 D6：文案改 **i18n 键派生**（`overlay_gap_*` / `overlay_side_*`），
 * 不再在组件内硬编码中文（CORR-UI-024 机制-文案同源收尾）。未知码仍原样透出
 * （便于发现契约新增未接文案）。
 */
function panelGapLabels(
  t: (key: string, opts?: Record<string, unknown>) => string,
  gaps: string[] | undefined,
  limit = 3,
): string[] {
  if (!Array.isArray(gaps) || gaps.length === 0) return [];
  const out: string[] = [];
  for (const raw of gaps) {
    const code = raw.slice(raw.lastIndexOf(':') + 1);
    const side = raw.startsWith('my:')
      ? t('overlay_side_my')
      : raw.startsWith('enemy:')
        ? t('overlay_side_enemy')
        : '';
    const text =
      code === 'turn_unavailable' ? t('overlay_gap_turn_unavailable')
      : code === 'identity_unavailable' ? t('overlay_gap_identity_unavailable', { side })
      : code === 'form_unavailable' ? t('overlay_gap_form_unavailable', { side })
      : code === 'active_unconfirmed' ? t('overlay_gap_active_unconfirmed', { side })
      : code === 'active_fainted' ? t('overlay_gap_active_fainted', { side })
      : code === 'hp_unavailable' || code === 'hp_max_unavailable' ? t('overlay_gap_hp_unavailable', { side })
      : code === 'skill_face_unavailable' ? t('overlay_gap_skill_face_unavailable', { side })
      : raw; // 未知码原样显示（便于发现契约新增未接文案）
    if (!out.includes(text)) out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * 血量来源 → 徽标文本（三色置信度徽标，对齐参考端 _sourceTag）。
 *
 * 2026-11-04（P2.3b）：可选 `confidence`（0~1）——有值时在来源后追加百分比
 * （`实测 92%`），让「这个数有多可信」可见；缺省/1.0 不追加，观感与旧版一致。
 */
function sourceBadgeText(
  source: string,
  t: (k: string) => string,
  confidence?: number,
): { text: string; color: string } {
  const pct = typeof confidence === 'number' && confidence > 0 && confidence < 1
    ? ` ${Math.round(confidence * 100)}%`
    : '';
  switch (source) {
    case 'manual': return { text: t('win_overlay_hp_source_manual') + pct, color: C.good };
    case 'protocol': return { text: '实测' + pct, color: C.good };
    case 'recognized': return { text: t('win_overlay_hp_source_recognized') + pct, color: C.warn };
    case 'pendingConfirm': return { text: t('win_overlay_hp_source_pending') + pct, color: C.danger };
    default: return { text: t('win_overlay_hp_source_engine') + pct, color: C.textDim };
  }
}

/**
 * B1-4 溯源 → 徽标文本（D-06 混源收敛；仅标注，不改显示值选择）。
 * 仅当显示值**消费了协议真值**（`truth_used === true`）且来源确为协议参与时展示；
 * 纯视觉（`'vision'`）恒 `null` ⇒ 未接协议时界面与既有完全一致（避免常态噪音）。
 */
function truthSourceBadgeText(
  truthUsed: boolean,
  displaySource: DisplaySource,
  t: (k: string) => string,
): { text: string; color: string } | null {
  if (!truthUsed) return null;
  switch (displaySource) {
    case 'protocol': return { text: t('win_overlay_truth_source_protocol'), color: C.warn };
    case 'vision+protocol': return { text: t('win_overlay_truth_source_vision_protocol'), color: C.good };
    default: return null;
  }
}

function HpRow({ label, side, isMy, barColor, sourceText, energy }: {
  label: string;
  side: SideView;
  isMy: boolean;
  barColor: string;
  sourceText: { text: string; color: string };
  energy?: { value: number; cap: number } | null;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ width: 36, fontSize: 12, color: C.textDim, flexShrink: 0 }}>{label}</span>
      <div style={{ flex: 1, height: 14, borderRadius: 6, background: '#2A3A52', overflow: 'hidden' }}>
        <div style={{ width: `${barPct(side, isMy)}%`, height: '100%', background: barColor }} />
      </div>
      <span style={{ minWidth: 38, fontSize: 12, color: C.text, textAlign: 'right' }}>{hpText(side, isMy)}</span>
      {energy && (
        <span style={{ fontSize: 10, color: C.warn, flexShrink: 0 }} title="能量">
          能量 {energy.value}{energy.cap > 0 ? `/${energy.cap}` : ''}
        </span>
      )}
      <span style={{ padding: '1px 4px', borderRadius: 4, fontSize: 10, color: sourceText.color, background: `${sourceText.color}40` }}>{sourceText.text}</span>
    </div>
  );
}

