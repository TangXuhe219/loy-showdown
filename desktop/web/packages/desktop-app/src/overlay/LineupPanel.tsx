// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * 首发选择 / 首发分析浮窗面板（对照 Android LineupSelectionPanel.kt，ADR-032 两段式）。
 *
 * 纯展示 + 回传：仅消费 payload（识别结果 JSON）并回传用户修正后的阵容，不写业务逻辑。
 * payload 四态（与识别链推送形状一致）：
 * - {'state':'loading'} / {'state':'error','message':...}
 * - {'state':'result', 'myLineup':[...×6], 'enemyLineup':[...×6], 'myRank'?, 'enemyRank'?,
 *     'petList':[...], 'enemyHidden':bool}
 * - {'state':'lead_analysis','analysisText':...}（保留上次 result 的阵容 UI，仅更新建议区）
 *
 * 阶段（对齐 Android STAGE_LOADING/RESULT/LEAD/ERROR）：
 * - result：本窗口只承载**识别 + 修正**——槽位点击进编辑子态改选精灵（长按快速标随机）；
 *   底部「取消」/「确认」（确认 = 触发首发分析并转入 lead 态）
 * - lead  ：纯参考呈现（chip 点击无效），底部仅「好的」收起；实际双方首发以进入战斗后
 *   场上头像识别校准（calibrateStartersWithRecognition）为准
 * - error ：底部「取消」/「关闭」
 *
 * 回传契约（对齐 Android buildConfirmPayload）：
 * - onAnalyze：{'myLeadSlot':0,'enemyLeadSlot':0,'myLineup':[{name,form,isRandom}×6],
 *     'enemyLineup':[...],'enemyHidden'}（leadSlot 恒 0 保留向后兼容，不再被消费）
 * - onCancel：隐藏面板（取消 / 好的 / 关闭共用，对齐 Android 各阶段 hide()）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
// 批2 v3 布局探针：DOM 实测渲染宽落日志（会话模型看不了截图，宽度数值即验收证据）
import { diagLog } from '../lib/assistantCapture';
// 线 B1 / B1-4：显示值溯源三态（零依赖叶子模块；仅类型 + 徽标文案消费，不参与显示值选择）
import type { DisplaySource } from '../lib/assistantProtocolSeam';
// ADR-101 D3：分区上限随浮窗尺寸模式收放（manual = 拉高就多看，auto = 原上限）
import { useSectionCap } from './sizeMode';
import { loadTeams, type Team } from '@web/data/teamStore';
import { loadPetCatalog, type PetFamily } from '@web/data/petCatalog';
// V42c（用户口径 2026-09-23）：首发 12 槽 = 小头像 + 精灵名 + 形态名（多形态可点击改），
// 形态名取自协议 0x132c confId 反查（与名单逐槽对齐）；改后的形态随确认载荷带入 ⇒ 开局即形态级。
// ADR-095 D2：形态/确认名改随面板载荷下发（protocolMyForms 等）——浮窗生产者退役，
// 本组件不再 import protocolTruthFeed（纯视图 + 事件回传）。
import { petAvatarUrlByFormId, petHeadUrlByPetName, petHeadUrlByPetNameForm } from '@web/data/petCatalog';
import { EV_LINEUP_TEAM_IMPORT } from '../lib/assistantTeamImport';
// 批 11：首发配置取证（浮窗只发事件；点击/截图链在主窗 assistantStarterInspect 执行）
import { EV_LINEUP_INSPECT_CONFIGS } from '../lib/assistantStarterInspect';
// ADR-121：统一搜索核心（编辑候选过滤——归一化/拼音/多关键词口径与全应用一致）
import { filterItems } from '@web/core/search/searchCore';
import type { TeamMatchResult } from '../lib/lineupTeamMatch';
import { emit } from '@tauri-apps/api/event';

/** 浮窗固定暗色（对齐参考端 ThemeData.dark / 0xFF1E2A3A 面板，无主题体系的有意决策） */
const C = {
  panel: '#1E2A3A',
  panelBorder: '#3A4A63',
  slot: '#263548',
  text: '#FFFFFF',
  textDim: 'rgba(255,255,255,0.7)',
  textFaint: 'rgba(255,255,255,0.4)',
  brand: '#2F7FE0',
  ok: '#3D9A50',
  okBg: 'rgba(61,154,80,0.15)',
  warn: '#F0C94A',
  danger: '#E05555',
} as const;

/** 面板载荷元素（识别/编辑后的单槽精灵） */
interface SlotPet {
  slot: number;
  name?: string;
  form?: string;
  confidence?: number;
  success?: boolean;
  /** 随机占位标记（W51/9A-5② 透传契约对齐 Android put("isRandom")） */
  isRandom?: boolean;
}

/** 低置信角标阈值（ADR-013 S1-2，对齐 Android LOW_CONFIDENCE_THRESHOLD = 0.75）。 */
const LOW_CONFIDENCE_THRESHOLD = 0.75;

/** 长按快速标随机的判定时长（对齐 Android setOnLongClickListener 语义）。 */
const LONG_PRESS_MS = 600;

/** 编辑列表单次渲染上限（对齐 Android `take(50)`）。 */
const EDIT_LIST_LIMIT = 50;

/** 批2 v3 布局探针去重（上次留痕宽度；result 态首帧量宽，变化才落日志）。 */
let lastLoggedWidth = 0;

/** 首发分析分区（2026-10-19：lead_analysis 结构化载荷；缺省 = 回退 analysisText）。 */
export interface LineupAnalysisSection {
  title: string;
  lines: string[];
}

/** 首发面板载荷（宽松解析：未知字段忽略） */
export interface LineupPayload {
  state: 'loading' | 'result' | 'error' | 'lead_analysis' | string;
  message?: string;
  analysisText?: string;
  /** 2026-10-19：结构化首发分析（标题 + 行）；旧载荷缺省时只用 analysisText。 */
  analysisSections?: LineupAnalysisSection[];
  myLineup?: SlotPet[];
  enemyLineup?: SlotPet[];
  /** 编辑候选精灵名列表（宿主下发，供编辑搜索；桌面识别链现为「纯精灵名」数组，不含形态后缀） */
  petList?: string[];
  enemyHidden?: boolean;
  /** 2026-11-10：首发帧 opponent.uin 缺席 ⇒ 疑似 AI 对手（结算帧 ai_desc 硬确认）。 */
  enemyIsAi?: boolean;
  /** 2026-11-02：`true` = 协议我方名单未到，本面板是**纯视觉推测**（须显式提示，不当事实）。 */
  visionOnly?: boolean;
  /** B1-4 溯源（D-06 混源收敛）：本显示值是否消费了协议真值（缺省 false，见 assistantProtocolSeam 契约） */
  truth_used?: boolean;
  /** B1-4 溯源：显示值来源三态（缺省 'vision'）；仅用于标注，不参与显示值选择 */
  display_source?: DisplaySource;
  /**
   * 批1 呈现层闭环（2026-09-21 产线已透传 / 批1 消费）：本局协议我方名单
   * （starter_lineup 0x3bc 注入接缝，槽序对齐）。识别为空的槽位以协议名呈现
   * +『协议』徽标（display_source='vision+protocol' 语义，识别差时阵容显示协议真值）。
   */
  protocolMyNames?: string[];
  /** V40：本局协议敌方名单（0x3bc/0x132c；敌方槽显示真值源——与 protocolMyNames 对称）。 */
  protocolEnemyNames?: string[];
  /** ADR-095 D2：协议形态名（0x132c confId→图鉴 form，槽序对齐）——随载荷下发（LineupPanel 纯视图化，不再读本 webview feed 实例）。 */
  protocolMyForms?: string[];
  protocolEnemyForms?: string[];
  /** ADR-095 D2：协议确认名（0x132c 确证，槽序对齐）——随载荷下发。 */
  protocolMyConfirmed?: string[];
  protocolEnemyConfirmed?: string[];
}

/** LineupConfirmResult 形状回传 JSON（对齐 Android buildConfirmPayload；leadSlot 恒 0 保留兼容） */
export interface LineupConfirmJson {
  myLeadSlot: number;
  enemyLeadSlot: number;
  myLineup: Array<{ name: string; form: string; isRandom: boolean }>;
  enemyLineup: Array<{ name: string; form: string; isRandom: boolean }>;
  enemyHidden: boolean;
  /** 2026-10-19：选中的带入队 id（面板自动匹配/手动切换；主窗分析直接用该队配置）。 */
  myTeamId?: string | null;
  /**
   * 2026-11-01：**本面板是否有用户手改过槽位**（`touchedSlotsRef` 非空）。
   *
   * 语义分界（CORR-RECOG-014 落地口径）：`true` = 人工修正过 ⇒ 名/形态可作金标准回写真值层；
   * `false`/缺省 = 只是**确认了视觉识别结果**（ADR-214 自动开局把识别结果预填进面板，用户点
   * 「确认」并不等于改过） ⇒ 视觉**不得**修改真值，只作取样（实机 2026-11-01：未编辑的确认把
   * 错位视觉名单写成金标准，覆盖了协议 0x3bc 的正确名单）。
   */
  corrected?: boolean;
}

/** 面板阶段（对齐 Android STAGE_*；由 payload 与本地「确认」动作共同决定） */
type LineupStage = 'loading' | 'result' | 'lead' | 'error';

/** 编辑子态：正在修正的槽位 + 搜索关键字 */
interface EditState {
  side: 'my' | 'enemy';
  index: number;
  keyword: string;
}

/** 低置信判定（ADR-013 S1-2，对齐 Android isLowConfidence）：有确定精灵（非空/非随机）
 * 且槽位置信度低于阈值 → 引导用户点按该槽修正。 */
function isLowConfidence(p: SlotPet): boolean {
  const name = (p.name ?? '').trim();
  return (
    p.confidence != null &&
    p.confidence < LOW_CONFIDENCE_THRESHOLD &&
    name.length > 0 &&
    p.isRandom !== true
  );
}

/** 拆分「名称（形态）」为 name + form（对齐 Android splitPetForm）。
 *  纯名称（无全角括号）→ form 空串（默认形态）。 */
function splitPetForm(display: string): { name: string; form: string } {
  const open = display.indexOf('（');
  const close = display.lastIndexOf('）');
  if (open > 0 && close > open) {
    return { name: display.slice(0, open).trim(), form: display.slice(open + 1, close).trim() };
  }
  return { name: display.trim(), form: '' };
}

/**
 * B1-4 溯源 → 徽标（D-06 混源收敛；仅标注，不改显示值选择）。
 * 仅当显示值**消费了协议真值**（`truth_used === true`）且来源确为协议参与时展示；
 * 纯视觉 / 缺省 ⇒ `null` ⇒ 未接协议时界面与既有完全一致（避免常态噪音）。
 */
function truthSourceBadgeText(
  truthUsed: boolean | undefined,
  displaySource: DisplaySource | undefined,
  t: (k: string) => string,
): { text: string; color: string } | null {
  if (truthUsed !== true) return null;
  switch (displaySource) {
    case 'protocol': return { text: t('win_overlay_truth_source_protocol'), color: C.brand };
    case 'vision+protocol': return { text: t('win_overlay_truth_source_vision_protocol'), color: C.ok };
    default: return null;
  }
}

export default function LineupPanel({
  payload,
  onCancel,
  onAnalyze,
}: {
  payload: LineupPayload;
  onCancel: () => void;
  onAnalyze: (json: string) => void;
}) {
  const { t } = useTranslation();
  /** 批2 v3 布局探针：result 容器实测宽（ref 挂 overlay_lineup_result）。 */
  const resultBoxRef = useRef<HTMLDivElement>(null);
  /** 最近一次 result 载荷（lead_analysis 态保留阵容 UI，对齐参考端 _resultPayload） */
  const [resultPayload, setResultPayload] = useState<LineupPayload | null>(null);
  const [analysisText, setAnalysisText] = useState<string | null>(null);
  /**
   * 2026-11-02 实机（用户截图：整块只剩背景色的空面板）：上一版 10s 自动推进在**本地**把
   * stage 置 lead，而分析文本要等主窗回推 `lead_analysis` 才有 ⇒ 中间窗口 lead 态无内容。
   * 现在改为：触发分析后只置「分析中」，**stage 仍留 result**（阵容 UI 一直在），
   * 等 `lead_analysis` 载荷到达才真正切 lead。
   */
  const [analysisPending, setAnalysisPending] = useState(false);
  const [analysisSections, setAnalysisSections] = useState<LineupAnalysisSection[] | null>(null);
  const [enemyHidden, setEnemyHidden] = useState(false);
  /** 2026-11-02：视觉推测态（协议名单未到）——面板顶部提示。 */
  const [visionOnly, setVisionOnly] = useState(false);
  const [stage, setStage] = useState<LineupStage>('loading');
  const [edit, setEdit] = useState<EditState | null>(null);
  // L-13 队伍带入（2026-09-21）：本地阵容库选择 → 事件发主窗（引擎我方侧以此全套配置上桌）。
  const [teams, setTeams] = useState<Team[]>([]);
  const [importTeamId, setImportTeamId] = useState<string>('');
  const [importedName, setImportedName] = useState<string | null>(null);
  // 批 9 自动匹配（设计契约§二步 1「匹配本地已保存队伍默认呈现并选中」）：识别结果 ×
  // 队伍库匹配 → 默认选中置信度最高一支 + 自动带入（等价用户手选点带入，非真值）。
  const [autoMatch, setAutoMatch] = useState<TeamMatchResult | null>(null);
  /** 本 result 载荷是否已自动带入过（防 effect 重入重复 emit；新 result 重置）。 */
  const autoAppliedRef = useRef(false);
  /** 用户已手动改选（此后不再自动带入，手动优先）。 */
  const manualTouchedRef = useRef(false);
  /** 批 11：取证链运行中（按钮冷却）。 */
  const [inspectRunning, setInspectRunning] = useState(false);

  useEffect(() => {
    try {
      setTeams(loadTeams());
    } catch {
      setTeams([]);
    }
  }, []);

  /** V42c：图鉴（形态列表数据源；懒加载一次）。 */
  const [catalog, setCatalog] = useState<PetFamily[]>([]);
  /** V42c：正在改形态的槽（side+index；null = 未开）。 */
  const [formPickFor, setFormPickFor] = useState<{ side: 'my' | 'enemy'; index: number } | null>(null);
  /**
   * V42c：协议形态（逐槽对齐）。**ADR-095 D2：改读载荷**（主窗推送时随面板捎带，0x132c
   * 形态后到 ⇒ 主窗重推）——不再读本 webview 的 feed 实例（浮窗生产者已退役）。
   */
  const protoForms = useMemo(
    () => ({
      my: resultPayload?.protocolMyForms ?? [],
      enemy: resultPayload?.protocolEnemyForms ?? [],
    }),
    [resultPayload],
  );
  /** V42k：confId 确证名单（改名检测用；roster 未到 = 空 = 无法确证，此时不判可疑）。ADR-095：随载荷。 */
  const protoConfirmed = useMemo(
    () => ({
      my: resultPayload?.protocolMyConfirmed ?? [],
      enemy: resultPayload?.protocolEnemyConfirmed ?? [],
    }),
    [resultPayload],
  );

  useEffect(() => {
    let stopped = false;
    void (async () => {
      try {
        const cat = await loadPetCatalog();
        if (!stopped) setCatalog(cat);
      } catch {
        /* 图鉴不可用：形态浮层留空（不阻塞面板） */
      }
    })();
    return () => {
      stopped = true;
    };
  }, []);

  /**
   * V42c：某精灵的**可选形态列表**（家族内；仅多形态时非空 ⇒ 该槽可点改形态）。
   * 匹配按名（含形态名写法「名（形态）」）；数据源 = 图鉴 forms。
   */
  const formsOf = (petName: string): Array<{ label: string; formType: string }> => {
    const cur = petName.replace(/（.*）$/, '').trim();
    if (!cur) return [];
    // V42j：**精确名匹配**（旧「互为包含」会把玩家昵称误判进别的家族——实机「水母鸭吉吉」
    // 落进鸭吉吉家族）。昵称匹配不到任何形态 ⇒ 不提供形态列表 ⇒ 点击走「改精灵」全图鉴路径。
    const fam = catalog.find((f) => (f.forms ?? []).some((fm) => (fm.petName ?? '') === cur));
    const forms = fam?.forms ?? [];
    if (forms.length <= 1) return [];
    // ★ ADR-439 D1：配队硬规则不可能有首领化精灵 ⇒ 形态选择器排除 leader/variant_leader，
    // 与组队侧 `PetFormSelectionDialog` 同口径（旧实现把迪莫 4 个首领列为可选项）。
    return forms
      .filter((fm) => {
        const ft = fm.formType ?? '';
        return ft !== 'leader' && ft !== 'variant_leader';
      })
      .map((fm) => ({
        label: fm.formName ? `${fm.petName}（${fm.formName}）` : fm.petName,
        formType: fm.formType ?? '',
      }));
  };

  /**
   * ★ ADR-439 D1（2026-12-01）：协议名命中**首领化形态名**时返回同族常规（default）形态名
   * （如「圣火迪莫」→「迪莫」）；否则 null（原样显示）。依据 = 配队硬规则不含首领化精灵，
   * 该串只可能来自玩家昵称（0x3bc f29 实测下发昵称）。
   */
  const leaderSpeciesName = (name: string): string | null => {
    if (!name) return null;
    for (const fam of catalog) {
      const forms = fam.forms ?? [];
      const hit = forms.find((fm) => (fm.petName ?? '') === name);
      if (!hit) continue;
      const ft = hit.formType ?? '';
      if (ft !== 'leader' && ft !== 'variant_leader') return null;
      const base = forms.find((fm) => (fm.formType ?? '') === 'default');
      return base?.petName ?? null;
    }
    return null;
  };

  /**
   * V42j（用户口径 2026-09-23「玩家自定义精灵名 ⇒ 改不了精灵」）：**候选 = 全图鉴**。
   * 旧实现用识别链下发的 `petList`（头像库索引的名字），命中面远小于图鉴 ⇒ 想改成「琉璃水母」
   * 根本搜不到。现在直接用图鉴全量形态（`名（形态）` 写法），任意物种/形态都能选中。
   */
  const catalogPetList = useMemo(() => {
    const out: string[] = [];
    for (const fam of catalog) {
      for (const fm of fam.forms ?? []) {
        const label = fm.formName ? `${fm.petName}（${fm.formName}）` : fm.petName;
        if (label && !out.includes(label)) out.push(label);
      }
    }
    return out.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  }, [catalog]);

  /**
   * V42i（用户口径 2026-09-23）：「由于有协议真值，所以**只有 6 只精灵（形态级，修正后的形态也有效）
   * 完全相同**时才带入队伍配置，其他时候都不出现选队伍配置的选项」。
   *
   * 口径拆解：
   * - 比较键 = `精灵名|形态名`（名与形态都去「（…）」写法后归一）——**形态级**而非精灵级；
   * - 面板侧取值 = **显示口径**（协议名优先，用户手改的槽位名/形态同样计入 ⇒「修正后的形态也有效」）；
   * - 队伍侧取值 = 本地队伍槽位的 `familyId/formId` → 图鉴 `petName/formName`（同源同写法）；
   * - 6 槽**全部**非空且逐槽相等才算命中（空槽/随机位一律不命中）。
   */
  const exactFormTeams = (): Team[] => {    const norm = (x: string | undefined): string => (x ?? '').replace(/（.*）$/, '').trim();
    // V42k：**名字可被玩家伪造**（把 A 改成 B 的名字）⇒ 自动带入必须建立在**不可伪造的凭据**上：
    // 只有 confId 确证名单凑齐 6 只时才允许匹配（roster 未到 ⇒ 不自动带入；用户仍可手选）。
    // V42k/l：名字可伪造 ⇒ 自动带入只认**不可伪造凭据**：confId 确证名 **或** 高置信视觉确证名。
    const confByIdx = protoConfirmed.my;
    const panelKeys = Array.from({ length: 6 }, (_, i) => {
      const slot = resultPayload?.myLineup?.[i];
      const protoName = (resultPayload?.protocolMyNames?.[i] ?? '').trim();
      const byId = (confByIdx[i] ?? '').trim();
      // 该槽的"确证名"：confId 名（不可伪造）优先；否则若视觉高置信且能对上图鉴 ⇒ 用视觉名
      const trusted =
        byId ||
        (slot && knownPet(slot.name ?? '') && (slot.confidence ?? 0) >= VISION_AGREE_MIN
          ? (slot.name ?? '').trim()
          : '');
      if (!trusted) return '';
      const fm = norm((slot?.form ?? '').trim() || (protoForms.my[i] ?? ''));
      // 名字与协议显示名冲突（改名）⇒ 该槽不参与自动带入（要用户看过）
      if (protoName && normName(protoName) !== normName(trusted)) return '';
      return `${norm(trusted)}|${fm}`;
    });
    if (panelKeys.some((k) => !k)) return []; // 确证未凑齐 6 只 ⇒ 不予匹配（宁缺勿错）
    return teams.filter((tm) => {
      const teamKeys = tm.slots.slice(0, 6).map((sl) => {
        const pet = sl.pet;
        if (!pet || sl.slotType === 'random') return '';
        const fam = catalog.find((f) => f.id === pet.familyId);
        const fm =
          fam?.forms.find((x) => x.formId === pet.formId) ??
          fam?.forms.find((x) => x.formType === 'default');
        return fm ? `${norm(fm.petName)}|${norm(fm.formName)}` : '';
      });
      if (teamKeys.length !== 6 || teamKeys.some((k) => !k)) return false;
      return teamKeys.every((k, i) => k === panelKeys[i]);
    });
  };

  /**
   * 2026-10-19（用户口径：首发面板必须有选择阵容代入的交互）：confId 名单未到/形态级
   * 未凑齐时，**退化为名字级 6/6**（与主窗 `tryAutoImportTeam` 同口径）呈现候选队伍，
   * 让用户能看到/手动切换带入队；形态级命中优先，名字级仅作兜底并显式标注。
   */
  const nameMatchedTeams = (): Team[] => {
    const roster = new Set(
      Array.from({ length: 6 }, (_, i) =>
        normName(
          (resultPayload?.myLineup?.[i]?.name ?? '')
          || (resultPayload?.protocolMyNames?.[i] ?? ''),
        ),
      ).filter(Boolean),
    );
    if (roster.size < 6) return [];
    return teams.filter((tm) => {
      const names = new Set(
        tm.slots.slice(0, 6).map((sl) => normName(sl.pet?.name ?? '')).filter(Boolean),
      );
      return names.size === 6 && [...roster].every((n) => names.has(n));
    });
  };
  /** 候选队伍：形态级 6/6 精确命中优先；否则名字级 6/6 兜底（手动可切换）。 */
  const candidateTeams = (): Team[] => {
    const exact = exactFormTeams();
    return exact.length > 0 ? exact : nameMatchedTeams();
  };

  /**
   * V42j（用户口径 2026-09-23）：「玩家自定义的精灵名称……实际上是琉璃水母（水母鸭吉吉）……
   * 这种可能就需要视觉的来兜底，视觉不行才手动修改精灵」。
   *
   * 协议给的名字在**玩家改名**后是昵称（如「水母鸭吉吉」= 鸭吉吉家族的自定义名，真实是琉璃水母），
   * 本地图鉴查不到 ⇒ 头像/形态/伤害全对不上，且形态列表只能落在昵称所属家族（改也改不对）。
   * 兜底顺序：**协议名（真名，能对上图鉴）→ 视觉识别名（能对上图鉴）→ 原名（标「昵称」待人改）**。
   */
  const normName = (x: string | undefined): string => (x ?? '').replace(/（.*）$/, '').trim();
  const knownPet = (name: string): boolean => {
    const cur = normName(name);
    if (!cur) return false;
    return catalog.some((f) =>
      (f.forms ?? []).some((fm) => {
        const pn = normName(fm.petName);
        return pn === cur || pn.includes(cur) || cur.includes(pn);
      }),
    );
  };
  /**
   * V42l（用户口径 2026-09-23）：「取到协议名称之后先拿点击悬浮球取到的小头像**视觉验一遍**，
   * 如果是正确的精灵，置信度理论上应该比较高」——即把**视觉置信度当名字验证信号**用。
   *
   * 判定（三源交叉的第三源，与 confId 互补）：
   * - 视觉名能对上图鉴 + 置信度 ≥ `VISION_AGREE_MIN` + 与协议名一致 ⇒ **确证**（名字可信）；
   * - 视觉名能对上图鉴 + 高置信 + 与协议名**不一致** ⇒ **以视觉为准**（防"改成别人名字"），并标记；
   * - 置信度低（头像被遮挡/敌方不可见）⇒ 不作证据，落回名字/待人工。
   * 边界（用户已认可）：极少数多形态小头像完全相同 ⇒ 视觉分不出形态，此时靠 confId。
   */
  const VISION_AGREE_MIN = 0.75; // 与 LOW_CONFIDENCE_THRESHOLD 同口径
  /**
   * F-67①（用户口径 2026-10-10）：视觉高置信候选——点精灵弹的编辑子态里，把**该槽
   * 视觉识别的高置信名**排在搜索之前作快捷选项（👁 标注来源），用户点选即修正。
   * 终结「一会儿视觉真值一会儿协议真值」的左右互搏：协议恒为基线显示，视觉只出候选。
   */
  const visionCandidatesFor = (side: 'my' | 'enemy', index: number): string[] => {
    const lineup = side === 'my' ? resultPayload?.myLineup : resultPayload?.enemyLineup;
    const slot = lineup?.[index];
    if (!slot) return [];
    const v = (slot.name ?? '').trim();
    const conf = slot.confidence ?? 0;
    if (!v || conf < VISION_AGREE_MIN) return [];
    // 高置信但与协议显示名不同——这正是需要用户裁决的场景。
    return [v];
  };
  const visionVerdict = (
    pet: SlotPet,
    protoName: string,
  ): 'agree' | 'conflict' | 'weak' => {
    const v = (pet.name ?? '').trim();
    const conf = pet.confidence ?? 0;
    if (!v || !knownPet(v) || conf < VISION_AGREE_MIN) return 'weak';
    if (!protoName) return 'conflict';
    return normName(v) === normName(protoName) ? 'agree' : 'conflict';
  };

  const resolveSlotName = (
    pet: SlotPet,
    protName: string | undefined,
    side: 'my' | 'enemy',
    slotIndex?: number,
  ): { shown: string; nickname: string | null; renamedToOther: boolean } => {
    const proto = (protName ?? '').trim();
    const vision = (pet.name ?? '').trim();
    // ★ ADR-439 D1（2026-12-01 用户拍板「显示物种名 + 昵称小字」）：配队硬规则**不可能**出现
    // 首领化精灵 ⇒ 协议名若命中首领形态名（实测对手把昵称改成「圣火迪莫」，0x3bc f29 原样
    // 下发），主名降级为同族常规（default）形态名，原串作昵称副标——避免「看起来像首领化」。
    const protoBase = leaderSpeciesName(proto);
    if (protoBase) return { shown: protoBase, nickname: proto, renamedToOther: false };
    // V42k：玩家把 A 改成 B 的名字时，名字**能对上图鉴**（看起来正常）却物种错了 ⇒
    // 必须用 confId 反查名单交叉校验：名字不在确证集合里 ⇒ 改名，以 confId 名称为准（真值）。
    const confirmed = side === 'my' ? protoConfirmed.my : protoConfirmed.enemy;
    // ① 视觉确证（置信度够高且与协议名一致）⇒ 名字可信，直接放行
    if (proto && visionVerdict(pet, proto) === 'agree') {
      return { shown: proto, nickname: null, renamedToOther: false };
    }
    // ② 视觉冲突——F-67①（2026-10-10 用户口径纠偏）：**协议恒为基线显示，视觉不静默
    // 替换**。视觉高置信但与协议不一致时，不再改显示名（旧F-50①/F-66①的左右互搏根因
    // ——一会儿视觉真值一会儿协议真值），而是**记录视觉高置信候选**（pet.name 保留），
    // 由用户点精灵时弹候选列表自行裁决。CORR-RECOG-014 三层口径：协议=基线/视觉=终态
    // （目前不够准）/confId=不可伪造——互补非互斥。
    // 视觉冲突不改变显示名，仅在 title 提示供用户参考。
    if (confirmed.length > 0 && proto && !confirmed.some((n) => normName(n) === normName(proto))) {
      const byConf = slotIndex !== undefined ? confirmed[slotIndex] : undefined;
      if (byConf && byConf.trim()) {
        return { shown: byConf.trim(), nickname: proto, renamedToOther: true };
      }
      return { shown: proto, nickname: proto, renamedToOther: true };
    }
    // 协议能对上图鉴 ⇒ 协议名直接显示（视觉名保留在 pet.name 供候选弹层）。
    if (proto && knownPet(proto)) return { shown: proto, nickname: null, renamedToOther: false };
    // 协议对不上（昵称/伪造）⇒ 视觉名兜底（视觉是辅助而非权威——此处协议已不可用）。
    if (vision && knownPet(vision)) return { shown: vision, nickname: proto || null, renamedToOther: false };
    return { shown: proto || vision, nickname: proto && proto !== vision ? proto : null, renamedToOther: false };
  };

  /**
   * V42c：该槽是否**多形态**（家族形态数 > 1 ⇒ 点击改形态；单形态点击仍=改精灵）。
   * 判定名 = 协议名优先（协议在场时显示的就是协议名），否则槽内名。
   */
  const slotIsMultiForm = (pet: SlotPet, protocolName?: string): boolean => {
    const nm = ((protocolName ?? '').trim() || (pet.name ?? '').trim());
    return formsOf(nm).length > 1;
  };

  /** V42j：按「已解析显示名」判多形态（昵称兜底后再判，避免落在错误家族）。 */
  const slotIsMultiFormByName = (shownName: string): boolean => formsOf(shownName).length > 1;

  /** 带入动作（手动按钮 / 自动匹配共用）：事件发主窗 + 记已带入名。 */
  const importTeam = (team: Team | undefined): void => {
    if (!team) return;
    void emit(EV_LINEUP_TEAM_IMPORT, { teamId: team.id });
    setImportedName(team.name);
  };

  const doTeamImport = (): void => {
    if (!importTeamId) return;
    importTeam(teams.find((t) => t.id === importTeamId));
  };

  // 批 9：result 到达（或队伍库后到）→ 匹配 → 默认选中 + 自动带入。
  // 匹配输入 = 我方槽显示口径名（与 SlotChip 呈现同源，协议兜底空槽），myDisplayNames 单源合成。
  // 一次性闸门按「新识别载荷（payload prop 引用）」判定：用户编辑槽位（patchSlot 改的是
  // resultPayload 副本）只更新匹配徽标、不重新自动带入/覆盖用户手动选择。
  const lastAutoPayloadRef = useRef<LineupPayload | null>(null);
  /** F-82：用户已编辑槽位（`side:index`，跨重推存活；面板隐藏→重挂载自动清零）。 */
  const touchedSlotsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (stage !== 'result' || !resultPayload) return;
    if (lastAutoPayloadRef.current !== payload) {
      lastAutoPayloadRef.current = payload;
      autoAppliedRef.current = false;
      manualTouchedRef.current = false;
    }
    // V42i：自动带入只认**形态级 6/6 精确命中**（不再用置信度最高的近似匹配——
    // 那正是「错误的带入了错误的阵容」的根因）。无精确命中 ⇒ 不自动带入、不显示该区块。
    const exact = exactFormTeams();
    const candidates = exact.length > 0 ? exact : nameMatchedTeams();
    const team = candidates[0] ?? null;
    setAutoMatch(
      team
        ? {
            teamId: team.id,
            teamName: team.name,
            matchCount: 6,
            totalRecognized: 6,
            totalTeamSlots: 6,
            confidence: exact.length > 0 ? 1 : 0.7,
          }
        : null,
    );
    if (!team || autoAppliedRef.current || manualTouchedRef.current) return;
    autoAppliedRef.current = true;
    setImportTeamId(team.id);
    importTeam(team);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultPayload, teams, stage, payload]);

  useEffect(() => {
    if (payload.state === 'result') {
      // F-82（2026-10-11 实机「手动修改当时就不生效」根修）：result 态**重推合并保真**——
      // ADR-095 D2 把重推摘要扩到名单+形态+确认名后，编辑中途的重推变频繁；旧实现整包
      // setResultPayload(payload) 会把用户手改槽位 wholesale 冲掉（回传携带旧名 ⇒ 进对局
      // 也不生效）。修：用户已编辑槽位（touchedSlotsRef，跨重推存活；面板隐藏即重挂载
      // 自动清零）保留 resultPayload 里的编辑副本，其余槽位与协议字段以新载荷为准。
      setResultPayload((prev) => {
        if (!prev) return payload;
        const keepUser = (side: 'my' | 'enemy', nextList?: SlotPet[]): SlotPet[] => {
          const prevList = (side === 'my' ? prev.myLineup : prev.enemyLineup) ?? [];
          return (nextList ?? []).map((s, i) =>
            touchedSlotsRef.current.has(`${side}:${i}`) ? (prevList[i] ?? s) : s,
          );
        };
        return {
          ...payload,
          myLineup: keepUser('my', payload.myLineup),
          enemyLineup: keepUser('enemy', payload.enemyLineup),
        };
      });
      setAnalysisText(null);
      setAnalysisSections(null);
      setEnemyHidden(payload.enemyHidden === true);
      setVisionOnly(payload.visionOnly === true);
      setEdit(null);
      setStage('result');
      // 批2 v3 布局探针：result 态首帧量一次容器实测宽（仅宽度变化才落，防刷屏）。
      // 期望 ≥260px（浮窗 384dp − 边距；低于此 = 布局又塌，日志直接暴露数值）。
      requestAnimationFrame(() => {
        const w = resultBoxRef.current ? Math.round(resultBoxRef.current.getBoundingClientRect().width) : 0;
        if (w > 0 && w !== lastLoggedWidth) {
          lastLoggedWidth = w;
          diagLog('ui', `首发面板渲染宽=${w}px（期许≥260；塌陷即布局回归）`);
        }
      });
    } else if (payload.state === 'lead_analysis') {
      setAnalysisText(payload.analysisText ?? null);
      setAnalysisSections(
        Array.isArray(payload.analysisSections) && payload.analysisSections.length > 0
          ? payload.analysisSections
          : null,
      );
      setEdit(null);
      setStage('lead');
      setAnalysisPending(false);
      // V42：协议名单后到（lead 态重推）→ 合并进已展示的 result 副本——否则 lead 态槽位
      // 永远停在推送那一刻的视觉名（本局实测：进入 lead 后 0x132c 名单才到，槽位不再刷新）。
      if (payload.protocolMyNames || payload.protocolEnemyNames) {
        setResultPayload((prev) =>
          prev
            ? {
                ...prev,
                protocolMyNames: payload.protocolMyNames ?? prev.protocolMyNames,
                protocolEnemyNames: payload.protocolEnemyNames ?? prev.protocolEnemyNames,
              }
            : prev,
        );
      }
    } else if (payload.state === 'loading') {
      setResultPayload(null);
      setAnalysisText(null);
      setEdit(null);
      setStage('loading');
    } else if (payload.state === 'error') {
      setResultPayload(null);
      setAnalysisText(null);
      setEdit(null);
      setStage('error');
    }
  }, [payload]);

  // V42c：协议形态后到 → **回填槽内 form**（仅填空，不覆盖用户手选）⇒ 确认载荷天然形态级
  //（引擎播种 / 纠正帧样本标签因此都是形态级，用户口径「开局就带入形态级的精灵」）。
  useEffect(() => {
    if (stage !== 'result') return;
    setResultPayload((prev) => {
      if (!prev) return prev;
      let touched = false;
      const merge = (
        list: Array<SlotPet> | undefined,
        forms: string[],
      ): Array<SlotPet> | undefined => {
        if (!list) return list;
        const next = list.map((p, i) => {
          if ((p.form ?? '').trim()) return p;
          const f = (forms[i] ?? '').trim();
          if (!f) return p;
          touched = true;
          return { ...p, form: f };
        });
        return next;
      };
      const myLineup = merge(prev.myLineup, protoForms.my);
      const enemyLineup = merge(prev.enemyLineup, protoForms.enemy);
      return touched ? { ...prev, myLineup, enemyLineup } : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [protoForms, stage]);

  /** 修正单槽（编辑/标随机共用；保长 6、下标 = 槽序号，对齐 Android 槽级写入）。 */
  const patchSlot = (side: 'my' | 'enemy', index: number, patch: Partial<SlotPet>) => {
    // F-82：标记用户已编辑槽位（跨重推存活——result 态重推合并保真的判据）。
    touchedSlotsRef.current.add(`${side}:${index}`);
    setResultPayload((prev) => {
      if (!prev) return prev;
      const key = side === 'my' ? 'myLineup' : 'enemyLineup';
      const base = prev[key] ?? [];
      const next = Array.from({ length: 6 }, (_, i) => base[i] ?? { slot: i });
      next[index] = { ...next[index], ...patch };
      return { ...prev, [key]: next };
    });
  };

  /** 选定精灵：拆分「名称（形态）」写回槽位（对齐 Android refreshEditList 选中分支）。 */
  const applyPet = (side: 'my' | 'enemy', index: number, entry: string) => {
    const { name, form } = splitPetForm(entry);
    patchSlot(side, index, { name, form, isRandom: false, confidence: undefined, success: true });
    setEdit(null);
  };

  /** 标为随机占位：name/form 清空 + isRandom=true（对齐 Android applyRandomSelection）。 */
  const applyRandom = (side: 'my' | 'enemy', index: number) => {
    patchSlot(side, index, { name: '', form: '', isRandom: true, confidence: undefined });
    setEdit(null);
  };

  /**
   * 2026-11-01 用户口径：首发面板给用户**最多 10 秒**确认/修正，超时自动进入第二面板
   * （AI 首发建议 / lead 态）——「不要给太多时间停留在首发面板」。
   *
   * 边界：只在 `result` 态计时；用户点了确认/取消会切 stage（effect 清理即取消计时）；
   * 自动进入前调用与「确认」同一条通道（`onAnalyze(confirmJson())`），因此面板=只读参考的
   * 口径不受影响（不回写真值层，见 CORR-RECOG-054）。
   */
  useEffect(() => {
    if (stage !== 'result') return;
    const timer = window.setTimeout(() => {
      try {
        onAnalyze(confirmJson());
        setAnalysisPending(true);
        diagLog('lineup', '首发面板 10s 超时 ⇒ 自动触发 AI 首发建议（等分析载荷到达再切 lead）');
      } catch {
        /* 自动推进失败不阻断用户手动操作 */
      }
    }, 10_000);
    return () => window.clearTimeout(timer);
    // confirmJson 依赖 resultPayload 等，用 stage 作唯一触发点即可（超时即取当前值）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  /** 构建 LineupConfirmResult 形状 JSON（slot 顺序 = 列表下标，空名也保留占位）。 */
  const confirmJson = (): string => {
    const map = (list?: SlotPet[]) =>
      (list ?? []).slice(0, 6).map((p) => ({
        name: (p.name ?? '').trim(),
        form: (p.form ?? '').trim(),
        isRandom: p.isRandom === true,
      }));
    const body: LineupConfirmJson = {
      myLeadSlot: 0,
      enemyLeadSlot: 0,
      myLineup: map(resultPayload?.myLineup),
      enemyLineup: map(resultPayload?.enemyLineup),
      enemyHidden,
      // 2026-11-01：区分「人工改过」与「只是确认视觉结果」——未编辑时下游不得回写真值层。
      corrected: touchedSlotsRef.current.size > 0,
      // 2026-10-19：把面板实际选中/自动匹配的队伍 id 交给主窗——首发分析直接取该队
      // 配置，不再依赖「带入事件先到」的竞态（事件仍保留给引擎播种）。
      myTeamId: importTeamId || autoMatch?.teamId || null,
    };
    return JSON.stringify(body);
  };

  if (payload.state === 'loading') {
    return (
      <CenterCard>
        <div
          data-testid="overlay_lineup_loading"
          style={{ display: 'flex', alignItems: 'center', gap: 10 }}
        >
          <div
            style={{
              width: 18,
              height: 18,
              border: `2px solid ${C.textDim}`,
              borderTopColor: 'transparent',
              borderRadius: '50%',
              animation: 'overlay-spin 0.9s linear infinite',
            }}
          />
          <div style={{ color: C.textDim, fontSize: 13 }}>
            {t('win_overlay_lineup_title_recognizing')}
          </div>
          <style>{`@keyframes overlay-spin { to { transform: rotate(360deg); } }`}</style>
        </div>
      </CenterCard>
    );
  }

  if (payload.state === 'error') {
    return (
      <CenterCard>
        <div
          data-testid="overlay_lineup_error"
          style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}
        >
          <div style={{ color: C.text, fontSize: 15, fontWeight: 700 }}>
            {t('win_overlay_lineup_title_error')}
          </div>
          <div style={{ color: C.danger, fontSize: 13 }}>
            {payload.message || t('win_overlay_lineup_error')}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              data-testid="overlay_lineup_error_cancel"
              onClick={onCancel}
              style={{ ...btnStyle, background: 'rgba(255,255,255,0.12)', color: C.textDim }}
            >
              {t('win_overlay_lineup_cancel')}
            </button>
            <button
              data-testid="overlay_lineup_error_close"
              onClick={onCancel}
              style={{ ...btnStyle, background: C.brand }}
            >
              {t('win_overlay_close')}
            </button>
          </div>
        </div>
      </CenterCard>
    );
  }

  if (!resultPayload) {
    return (
      <CenterCard>
        <div data-testid="overlay_lineup_waiting" style={{ color: C.textDim, fontSize: 13 }}>
          {t('win_overlay_lineup_waiting')}
        </div>
      </CenterCard>
    );
  }

  const lead = stage === 'lead';
  // F-67① 修订（用户实锤「首发面板还是显示视觉的标签」）：**协议默认显示时不挂任何徽标**
  // ——协议就是基线，不需要标注"协议"；视觉只在协议缺席时兜底且标注来源。
  // 旧 'vision+protocol' 绿标 ⇒ 终结（左右互搏观的根源之一）。
  const truthBadge =
    resultPayload.truth_used === true && resultPayload.display_source === 'protocol'
      ? null // 协议默认：无徽标（基线不需要自我声明）
      : truthSourceBadgeText(resultPayload.truth_used, resultPayload.display_source, t);

  return (
    <CenterCard>
      {/* 带入队伍预览条：选中即显示该队 6 槽精灵头像+名（对齐 Android 选择器的小头像展示，
          解决「全是默认队名、分不清具体是哪支队」）。
          V42i：**仅当存在形态级 6/6 精确命中的队伍时**才渲染（否则整区块不出）。 */}
      {(() => {
        if (candidateTeams().length === 0) return null;
        const sel = teams.find((t) => t.id === importTeamId);
        if (!sel) return null;
        return (
          <div
            data-testid="overlay_lineup_team_preview"
            style={{ display: 'flex', gap: 6, width: '100%', flexWrap: 'wrap' }}
          >
            {sel.slots.map((sl, i) => {
              const nm = sl.slotType === 'random' ? '随机' : (sl.pet?.name ?? '空');
              // 形态级优先（2026-11-06，CORR-LINEUP-029）：队伍槽位带 familyId + formId，
              // 只按名字查会恒画默认形态（与 usePetFamilyMap doc 的「头像串形态」同因）。
              // 图鉴未就绪时 petAvatarUrlByFormId 返回 null → 回落名字级，不空图。
              const url = sl.pet
                ? petAvatarUrlByFormId(catalog.find((f) => f.id === sl.pet!.familyId), sl.pet!.formId)
                  ?? petHeadUrlByPetName(sl.pet.name)
                : null;
              return (
                <div key={sl.slotId} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 52, gap: 2 }} title={nm}>
                  {url ? (
                    <img src={url} alt={nm} style={{ width: 36, height: 36, borderRadius: 18, objectFit: 'cover', background: C.slot }} />
                  ) : (
                    <div style={{ width: 36, height: 36, borderRadius: 18, background: C.slot, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, color: C.textDim }}>
                      {sl.slotType === 'random' ? '?' : nm.slice(0, 1)}
                    </div>
                  )}
                  <span style={{ fontSize: 10, color: C.textDim, maxWidth: 52, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {nm}
                  </span>
                  {i === -1 ? null : null}
                </div>
              );
            })}
          </div>
        );
      })()}
      {/* L-13 队伍带入行（设计基准「我方阵容优先按已保存阵容匹配，用户可选带入」）。
          批 9：识别结果自动匹配本地队伍（对齐 Android selectTeamMatch(0) 默认选中最高
          置信度一支），徽标呈现命中数/置信度；用户改选后即退回手动模式。 */}
      {candidateTeams().length > 0 && (
        <div
          data-testid="overlay_lineup_team_import"
          style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', flexWrap: 'wrap' }}
        >
          <span style={{ fontSize: 12, color: C.textDim }}>{t('win_lineup_import_team')}</span>
          <select
            value={importTeamId}
            onChange={(e) => {
              manualTouchedRef.current = true;
              setImportTeamId(e.target.value);
              setImportedName(null);
            }}
            style={{ flex: 1, minWidth: 120, fontSize: 12, padding: '3px 6px', borderRadius: 6, background: C.slot, color: C.text, border: `1px solid ${C.panelBorder}` }}
          >
            <option value="">—</option>
            {candidateTeams().map((tm) => (
              <option key={tm.id} value={tm.id}>
                {tm.name}（{tm.slots.filter((sl) => sl.pet).map((sl) => sl.pet!.name).join('·') || '空队'}）
              </option>
            ))}
          </select>
          <button
            data-testid="overlay_lineup_team_import_do"
            onClick={doTeamImport}
            disabled={!importTeamId}
            style={{
              fontSize: 12,
              padding: '3px 10px',
              borderRadius: 6,
              cursor: importTeamId ? 'pointer' : 'not-allowed',
              background: importedName ? 'rgba(103,194,58,0.25)' : 'rgba(74,144,217,0.25)',
              color: importedName ? '#67c23a' : C.brand,
              border: `1px solid ${C.panelBorder}`,
            }}
          >
            {importedName ? `${t('win_lineup_imported')}（${importedName}）` : t('win_lineup_import_do')}
          </button>
          {autoMatch && (
            <span
              data-testid="overlay_lineup_team_auto_match"
              style={{
                fontSize: 10,
                padding: '1px 6px',
                borderRadius: 4,
                color: C.ok,
                background: C.okBg,
                whiteSpace: 'nowrap',
              }}
            >
              {t('win_lineup_auto_match_detail', {
                hit: autoMatch.matchCount,
                total: autoMatch.totalRecognized,
                pct: Math.round(autoMatch.confidence * 100),
              })}
            </span>
          )}
          {autoMatch && autoMatch.confidence < 1 && (
            <span style={{ fontSize: 10, color: C.warn }}>
              名字匹配（形态级未确证，可手动切换）
            </span>
          )}
          {/* 批 11：首发配置取证入口（模拟点击精灵槽 → 弹窗截图落盘；识别回填待取证帧标定）。
              仅 result 态显示；点击后按钮短暂置灰防重复触发（链约 8s：6×(点击+900ms+截图+Esc+350ms)）。 */}
          {!lead && (
            <button
              data-testid="overlay_lineup_inspect_configs"
              disabled={inspectRunning}
              onClick={() => {
                setInspectRunning(true);
                void emit(EV_LINEUP_INSPECT_CONFIGS, {});
                // 链在主窗异步执行，浮窗侧固定冷却后恢复按钮（成功清单看主窗诊断日志）。
                window.setTimeout(() => setInspectRunning(false), 12_000);
              }}
              style={{
                fontSize: 12,
                padding: '3px 10px',
                borderRadius: 6,
                cursor: inspectRunning ? 'wait' : 'pointer',
                background: 'rgba(74,144,217,0.25)',
                color: C.brand,
                border: `1px solid ${C.panelBorder}`,
                whiteSpace: 'nowrap',
              }}
            >
              {t('win_lineup_inspect_configs')}
            </button>
          )}
        </div>
      )}
      <div
        ref={resultBoxRef}
        data-testid="overlay_lineup_result"
        style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}
      >
        {formPickFor ? (
          <FormPickView
            title={(() => {
              const list = formPickFor.side === 'my' ? resultPayload.myLineup : resultPayload.enemyLineup;
              const nm = (list?.[formPickFor.index]?.name ?? '').trim();
              const proto = (formPickFor.side === 'my' ? resultPayload.protocolMyNames : resultPayload.protocolEnemyNames)?.[formPickFor.index] ?? '';
              return proto || nm || '?';
            })()}
            options={formsOf((() => {
              const list = formPickFor.side === 'my' ? resultPayload.myLineup : resultPayload.enemyLineup;
              const nm = (list?.[formPickFor.index]?.name ?? '').trim();
              const proto = (formPickFor.side === 'my' ? resultPayload.protocolMyNames : resultPayload.protocolEnemyNames)?.[formPickFor.index] ?? '';
              return proto || nm;
            })())}
            onPick={(label) => {
              // CORR-RECOG-017 补充（2026-10-12 用户实锤「改了形态还是默认形态的」根因）：
              // label = 「卡瓦重（雪山的样子）」整串，旧实现把整串存进 form ⇒ 播种端
              // pickForm 剥括号拿裸名「卡瓦重」匹配形态名「雪山的样子」恒不中 ⇒ 回落默认
              // 形态（草地技能池）。form 必须存**纯形态名**（雪山的样子），name 存纯精灵名。
              const namePart = label.replace(/（.*）$/, '').trim();
              const formPart = (label.match(/（(.*)）$/) ?? [])[1]?.trim() ?? '';
              patchSlot(formPickFor.side, formPickFor.index, {
                form: formPart,
                name: namePart,
              });
              setFormPickFor(null);
            }}
            onEditPet={() => {
              const { side, index } = formPickFor;
              setFormPickFor(null);
              setEdit({ side, index, keyword: '' });
            }}
            onBack={() => setFormPickFor(null)}
          />
        ) : edit ? (
          <EditView
            side={edit.side}
            index={edit.index}
            keyword={edit.keyword}
            petList={catalogPetList.length > 0 ? catalogPetList : (resultPayload.petList ?? [])}
            visionCandidates={visionCandidatesFor(edit.side, edit.index)}
            onKeyword={(keyword) => setEdit((prev) => (prev ? { ...prev, keyword } : prev))}
            onBack={() => setEdit(null)}
            onPick={(entry) => applyPet(edit.side, edit.index, entry)}
            onRandom={() => applyRandom(edit.side, edit.index)}
          />
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <div style={{ color: C.text, fontSize: 'var(--ov-fs-hero)', fontWeight: 700 }}>
                {t(lead ? 'win_overlay_lineup_title_lead' : 'win_overlay_lineup_title_result')}
              </div>
              {truthBadge && (
                <span
                  data-testid="overlay_lineup_truth_source_badge"
                  style={{
                    padding: '1px 6px',
                    borderRadius: 5,
                    fontSize: 'var(--ov-fs-meta)',
                    color: truthBadge.color,
                    background: `${truthBadge.color}33`,
                  }}
                >
                  {truthBadge.text}
                </span>
              )}
            </div>
            {/* 首发建议区：ADR-436 D4 去重 BETA、过滤无样本空话、字号切 --ov-fs-* */}
            {analysisText === null && analysisSections === null ? (
              lead || analysisPending ? (
                <div
                  data-testid="overlay_lineup_analysis_pending"
                  style={{ padding: 10, borderRadius: 8, background: 'rgba(255,255,255,0.06)', color: C.textDim, fontSize: 'var(--ov-fs-sub)' }}
                >
                  首发分析生成中…
                </div>
              ) : null
            ) : (
              <div
                data-testid="overlay_lineup_analysis"
                style={{
                  padding: 10,
                  borderRadius: 9,
                  background: C.okBg,
                  color: C.ok,
                  fontSize: 'var(--ov-fs-sub)',
                  maxHeight: 260,
                  overflowY: 'auto',
                }}
              >
                {/* ADR-436 D4：t('win_overlay_advice_beta') 本身已含「BETA ·」，不再硬拼重复前缀 */}
                <div style={{ fontSize: 'var(--ov-fs-meta)', fontWeight: 800, color: C.warn, marginBottom: 4 }}>
                  {t('win_overlay_advice_beta')}
                </div>
                {analysisSections ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {analysisSections
                      .map((sec) => {
                        // 过滤纯「无样本/未匹配」兜底废话（仅保留有实质信号的条目；整段全过滤时回退保留原行）
                        const kept = sec.lines.filter(
                          (l) => !/未匹配到环境热门阵容|无历史\/环境样本/.test(l),
                        );
                        return { title: sec.title, lines: kept.length > 0 ? kept : sec.lines.slice(0, 1) };
                      })
                      .filter((sec) => sec.lines.length > 0)
                      .map((sec, si) => (
                        <div key={`${sec.title}-${si}`}>
                          <div style={{ fontWeight: 800, marginBottom: 2 }}>{sec.title}</div>
                          {sec.lines.map((line, li) => (
                            <div key={li} style={{ lineHeight: 1.45 }}>
                              · {line}
                            </div>
                          ))}
                        </div>
                      ))}
                  </div>
                ) : (
                  <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.45 }}>
                    {t('win_overlay_lineup_ai_advice', { text: analysisText ?? '' })}
                  </div>
                )}
              </div>
            )}
            {/* ADR-436 D4：lead 态且协议名单尚未到达时，收成 1 行等待提示（告别 12 个截断「待定(协议…」） */}
            {visionOnly && lead ? (
              <div
                data-testid="overlay_lineup_vision_only"
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px dashed rgba(240,201,74,0.45)',
                  background: 'rgba(240,170,60,0.1)',
                  color: C.warn,
                  fontSize: 'var(--ov-fs-sub)',
                  textAlign: 'center',
                  lineHeight: 1.5,
                }}
              >
                等待对局协议名单到达…（到位后自动呈现双方 6v6 头像）
              </div>
            ) : (
              <>
                {visionOnly && (
                  <div
                    data-testid="overlay_lineup_vision_only"
                    style={{
                      marginTop: 4,
                      padding: '4px 8px',
                      borderRadius: 6,
                      background: 'rgba(240,170,60,0.16)',
                      color: C.warn,
                      fontSize: 'var(--ov-fs-meta)',
                      lineHeight: 1.5,
                    }}
                  >
                    协议名单未到，当前为视觉参考
                  </div>
                )}
                {resultPayload?.enemyIsAi && (
                  <div
                    data-testid="overlay_lineup_enemy_ai"
                    title="开局 0x3bc 未给对手 uin ⇒ 疑似 AI；结算帧 ai_desc 才是硬确认"
                    style={{
                      marginTop: 4,
                      padding: '4px 8px',
                      borderRadius: 6,
                      background: 'rgba(240,201,74,0.14)',
                      color: C.warn,
                      fontSize: 'var(--ov-fs-meta)',
                      lineHeight: 1.5,
                    }}
                  >
                    疑似 AI 对手（结算确认）
                  </div>
                )}
                <SideColumn
                  label={t('win_overlay_lineup_my')}
                  list={resultPayload.myLineup}
                  interactive={!lead && !visionOnly}
                  maskNames={visionOnly}
                  protocolNames={resultPayload.protocolMyNames}
                  protocolTrusted={
                    resultPayload.protocolMyNames ? new Set(resultPayload.protocolMyNames) : undefined
                  }
                  protocolForms={protoForms.my}
                  onPickForm={lead ? undefined : (index) => setFormPickFor({ side: 'my', index })}
                  multiForm={slotIsMultiForm}
                  resolveSlotName={resolveSlotName}
                  multiForm2={slotIsMultiFormByName}
                  side="my"
                  onEdit={(index) => setEdit({ side: 'my', index, keyword: '' })}
                  onRandom={(index) => applyRandom('my', index)}
                />
                <SideColumn
                  label={t('win_overlay_lineup_enemy')}
                  list={resultPayload.enemyLineup}
                  interactive={!lead && !visionOnly}
                  maskNames={visionOnly}
                  protocolNames={resultPayload.protocolEnemyNames}
                  protocolForms={protoForms.enemy}
                  onPickForm={lead ? undefined : (index) => setFormPickFor({ side: 'enemy', index })}
                  multiForm={slotIsMultiForm}
                  resolveSlotName={resolveSlotName}
                  multiForm2={slotIsMultiFormByName}
                  side="enemy"
                  protocolTrusted={
                    resultPayload.protocolEnemyNames
                      ? new Set(resultPayload.protocolEnemyNames)
                      : undefined
                  }
                  onEdit={(index) => setEdit({ side: 'enemy', index, keyword: '' })}
                  onRandom={(index) => applyRandom('enemy', index)}
                />
              </>
            )}
            {/* 敌方不可见开关：lead 态隐藏（对齐 Android enterLead 的 enemyHiddenToggle GONE） */}
            {!lead && (
              <label
                style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: C.textDim }}
              >
                <input
                  type="checkbox"
                  data-testid="overlay_lineup_enemy_hidden"
                  checked={enemyHidden}
                  onChange={(e) => setEnemyHidden(e.target.checked)}
                />
                {t('win_overlay_lineup_enemy_hidden')}
              </label>
            )}
            {/* 底部按钮（对齐 Android updateFooter 两段式）：
                result → 取消 / 确认（确认 = 触发首发分析 + 本地转 lead 态）
                lead   → 仅「好的」收起 */}
            {lead ? (
              <button
                data-testid="overlay_lineup_ok"
                onClick={onCancel}
                style={{ ...btnStyle, background: C.ok }}
              >
                {t('win_overlay_lineup_ok')}
              </button>
            ) : (
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  data-testid="overlay_lineup_cancel"
                  onClick={onCancel}
                  style={{ ...btnStyle, background: 'rgba(255,255,255,0.12)', color: C.textDim }}
                >
                  {t('win_overlay_lineup_cancel')}
                </button>
                <button
                  data-testid="overlay_lineup_confirm"
                  onClick={() => {
                    onAnalyze(confirmJson());
                    // 不本地切 lead（见 analysisPending 注释）：等 lead_analysis 载荷到达再切。
                    setAnalysisPending(true);
                  }}
                  style={{ ...btnStyle, background: C.brand }}
                >
                  {t('win_overlay_lineup_confirm')}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </CenterCard>
  );
}

/**
 * V42c：**形态选择视图**（就地替换槽位网格；与 EditView 同层）。
 *
 * 用户口径（2026-09-23）：「多形态的精灵点击就可以修改精灵的形态，这样就能保证开局就带入
 * 形态级的精灵」——选项 = 该精灵家族全部形态（图鉴 forms，含 form_type 标注），
 * 选中即写槽内 form（随确认载荷带入；引擎播种 / 纠正帧标签同为形态级）。
 * 「不是我方/敌方那只是形态问题」出口 → 切回改精灵（EditView）。
 */
function FormPickView({
  title,
  options,
  onPick,
  onEditPet,
  onBack,
}: {
  title: string;
  options: Array<{ label: string; formType: string }>;
  onPick: (label: string) => void;
  onEditPet: () => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  // ADR-101 D3：形态候选上限随尺寸模式收放（manual = 拉高就多看，auto = 原上限 260）
  const poolCap = useSectionCap(260);
  return (
    <div data-testid="overlay_lineup_form_pick" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ color: C.text, fontSize: 14, fontWeight: 700 }}>选择形态 · {title}</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: poolCap, overflowY: 'auto' }}>
        {options.length === 0 && (
          <span style={{ color: C.textFaint, fontSize: 12 }}>该精灵无多形态可选</span>
        )}
        {options.map((f) => {
          // CORR-RECOG-017 补充（2026-10-12 用户实锤「备选头像全是默认草地形态」）：
          // 形态候选头像必须**形态级**——旧实现按精灵名取（=默认形态图），视觉上无法
          // 区分「雪山形态 vs 草地形态」候选。按「精灵名 + 形态名」取形态头像，缺失回落默认。
          const namePart = f.label.replace(/（.*）$/, '');
          const formPart = (f.label.match(/（(.*)）$/) ?? [])[1] ?? '';
          const url =
            petHeadUrlByPetNameForm(namePart, formPart) ?? petHeadUrlByPetName(namePart);
          return (
            <button
              key={f.label}
              data-testid="overlay_lineup_form_option"
              onClick={() => onPick(f.label)}
              style={{
                width: SLOT_CHIP_WIDTH, minWidth: SLOT_CHIP_WIDTH, padding: '6px 4px',
                borderRadius: 8, background: C.slot, border: '1px solid transparent',
                color: C.text, fontSize: 12, cursor: 'pointer',
                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
              }}
            >
              {url && <img src={url} alt="" draggable={false} style={{ width: 30, height: 30, borderRadius: 6 }} />}
              <span style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {f.label}
              </span>
              <span style={{ fontSize: 10, color: C.textFaint }}>{f.formType}</span>
            </button>
          );
        })}
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button onClick={onEditPet} style={{ ...btnStyle, background: 'rgba(255,255,255,0.08)', color: C.textDim, flex: 1 }}>
          改精灵（不是形态问题）…
        </button>
        <button onClick={onBack} style={{ ...btnStyle, background: 'rgba(255,255,255,0.08)', color: C.textDim, flex: 1 }}>
          {t('win_overlay_lineup_cancel')}
        </button>
      </div>
    </div>
  );
}

/** 编辑子态（对齐 Android editContainer/enterEdit/refreshEditList）：
 *  搜索框 + 「随机精灵」快捷行（空关键字置顶）+ 候选列表（上限 50）+ 未找到提示。 */
function EditView({
  side,
  index,
  keyword,
  petList,
  visionCandidates,
  onKeyword,
  onBack,
  onPick,
  onRandom,
}: {
  side: 'my' | 'enemy';
  index: number;
  keyword: string;
  petList: string[];
  /** F-67①：视觉高置信候选（点精灵弹层里排在搜索之前，一键选——非此即彼左右互搏的终结） */
  visionCandidates?: string[];
  onKeyword: (keyword: string) => void;
  onBack: () => void;
  onPick: (entry: string) => void;
  onRandom: () => void;
}) {
  const { t } = useTranslation();
  // ADR-101 D3：编辑候选列表上限随尺寸模式收放（manual = 拉高就多看，auto = 原上限 200）
  const editListCap = useSectionCap(200);
  // ADR-121：匹配谓词统一走 searchCore（kw 仅用于「随机精灵」置顶的空关键字判定）。
  const kw = keyword.trim();
  const filtered = filterItems(petList, keyword, (n) => [n]).slice(0, EDIT_LIST_LIMIT);
  const visList = (visionCandidates ?? []).filter((v) => v && !filtered.includes(v)).slice(0, 3);
  return (
    <div
      data-testid="overlay_lineup_edit"
      style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1, color: C.text, fontSize: 15, fontWeight: 700 }}>
          {t('win_overlay_lineup_edit_title', {
            side: t(side === 'my' ? 'win_overlay_lineup_my' : 'win_overlay_lineup_enemy'),
            num: index + 1,
          })}
        </div>
        <button
          data-testid="overlay_lineup_edit_back"
          onClick={onBack}
          style={{
            background: 'transparent',
            border: 'none',
            color: C.textFaint,
            fontSize: 13,
            cursor: 'pointer',
          }}
        >
          {t('win_overlay_lineup_edit_back')}
        </button>
      </div>
      <input
        data-testid="overlay_lineup_edit_input"
        autoFocus
        value={keyword}
        placeholder={t('win_overlay_lineup_edit_placeholder')}
        onChange={(e) => onKeyword(e.target.value)}
        style={{
          padding: '6px 8px',
          borderRadius: 8,
          // 无描边（对齐 Android LineupSelectionPanel.editInput：roundedRect(slot, 8, null)）。
          border: 'none',
          background: C.slot,
          color: C.text,
          fontSize: 13,
          outline: 'none',
        }}
      />
      <div
        style={{ maxHeight: editListCap, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}
      >
        {/* 随机精灵快捷项：空关键字时置顶（对齐 Android addEditRandomRow） */}
        {kw === '' && (
          <button data-testid="overlay_lineup_edit_random" onClick={onRandom} style={editRowStyle}>
            {t('win_overlay_lineup_edit_random')}
          </button>
        )}
        {/* F-67①：视觉高置信候选——排搜索结果之前，标注来源让用户裁决（不是静默替换） */}
        {visList.length > 0 && (
          <div style={{ marginBottom: 4 }}>
            <div style={{ fontSize: 10, color: C.textDim, marginBottom: 2 }}>视觉高置信候选</div>
            {visList.map((v) => (
              <button
                key={`vis-${v}`}
                data-testid="overlay_lineup_edit_vision"
                onClick={() => onPick(v)}
                style={{ ...editRowStyle, color: C.brand, borderLeft: `3px solid ${C.brand}` }}
              >
                👁 {v}
              </button>
            ))}
          </div>
        )}
        {filtered.map((entry) => (
          <button
            key={entry}
            data-testid="overlay_lineup_edit_item"
            onClick={() => onPick(entry)}
            style={editRowStyle}
          >
            {entry}
          </button>
        ))}
        {filtered.length === 0 && (
          <div
            data-testid="overlay_lineup_edit_not_found"
            style={{ color: C.textDim, fontSize: 12, padding: '10px 0' }}
          >
            {t('win_overlay_lineup_edit_not_found')}
          </div>
        )}
      </div>
    </div>
  );
}

/** 单方 6 槽列（result 态可点击进编辑 + 长按标随机；lead 态仅展示识别结果与低置信角标）。
 *  批2 布局修正 v2（2026-09-22 二次修正）：v1 的 3×2 网格 + `minWidth:0` 截断让**最小
 *  内容宽度塌成 0**——浮窗（384dp）里整卡被挤成 ~1 字宽竖排单列（实机截图回归）。
 *  现改为**固定像素宽 chip + flex-wrap**（chip 恒 88px，3 列 2 行；宽度不由内容决定，
 *  任何名字长度/父容器宽度下都不塌陷）。容器与卡片同时显式 `width:100%` 防 shrink-to-fit。 */
const SLOT_CHIP_WIDTH = 88;

function SideColumn({
  protocolForms,
  onPickForm,
  resolveSlotName,
  multiForm2,
  side,
  label,
  list,
  interactive,
  maskNames,
  protocolNames,
  protocolTrusted,
  onEdit,
  onRandom,
}: {
  label: string;
  list?: SlotPet[];
  interactive: boolean;
  /** 2026-11-03（用户口径）：协议名单未到 ⇒ 视觉兜底名**不显示**（假名比空槽更误导；
   *  本局实机：视觉全军覆没仍填 6 个错名）。警告条保留，槽位显「待定」。 */
  maskNames?: boolean;
  /** 批1：本局协议我方名单（仅我方侧有；槽位识别为空时以协议名呈现 +『协议』徽标）。 */
  protocolNames?: string[];
  /** 批3：协议名单集合（视觉名在其中才保留，否则协议接管显示）。 */
  protocolTrusted?: Set<string>;
  /** V42c：本侧协议形态（逐槽对齐）。 */
  protocolForms?: string[];
  /** V42c：多形态槽点击回调（槽下标）。 */
  onPickForm?: (index: number) => void;
  onEdit: (index: number) => void;
  onRandom: (index: number) => void;
  /** V42c：该槽是否多形态（true ⇒ 点击开形态浮层）。 */
  multiForm: (pet: SlotPet, protocolName: string | undefined) => boolean;
  /** V42j：昵称兜底（协议名不可信时按视觉名/原名解析显示名 + 昵称注记）。
   *  V42k：额外用 confId 确证名单检测「A 改成 B 名字」的伪造。 */
  resolveSlotName: (
    pet: SlotPet,
    protocolName: string | undefined,
    side: 'my' | 'enemy',
    slotIndex: number,
  ) => { shown: string; nickname: string | null; renamedToOther: boolean };
  /** V42j：按解析后的显示名判多形态。 */
  multiForm2: (shownName: string) => boolean;
  /** V42k：本侧标识（确证名单按侧取）。 */
  side: 'my' | 'enemy';
}) {
  const { t } = useTranslation();
  return (
    <div>
      <div style={{ color: C.textDim, fontSize: 12, marginBottom: 4 }}>{label}</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {(list ?? []).map((p, i) => {
          // V42c：形态显示口径 = 用户手选（SlotPet.form）优先，其次协议（0x132c confId 反查）
          const formShow = (p.form || '').trim() || (protocolForms?.[i] ?? '').trim();
          // V42j：昵称兜底后的槽位显示名（协议名不可信时用视觉名；仍不对时标昵称待人改）
          const resolved = resolveSlotName(p, protocolNames?.[i], side, i);
          const multi = onPickForm !== undefined && multiForm2(resolved.shown);
          return (
            <SlotChip
              key={p.slot ?? i}
              pet={p}
              interactive={interactive}
              maskNames={maskNames}
              protocolName={resolved.shown}
              nickname={resolved.nickname}
              protocolTrusted={protocolTrusted}
              formName={formShow}
              // ★ ADR-404 C1（用户实机「还有随机是什么情况」）：敌方空槽 ≠ 随机位。大师以下
              // 首发帧只给敌方 5 只，第 6 只未揭示 ⇒ 空槽显「未揭示」；只有显式标随机
              //（长按）才显「随机」。旧实现空槽一律落「随机」兜底文案，被读成随机位机制。
              /**
               * ★ 2026-11-28（用户「首发阶段识别不出精灵却呈现随机」）：**空槽 ≠ 随机位**。
               *
               * 只有协议显式标随机（`isRandom`：0x1316 petType=3 / 0x132c conf=20000000）或用户
               * 长按标记，才显示「随机」；其余空槽是「还没识别出来」：
               * - 敌方：大师以下首发帧只给 5 只 ⇒ 「未揭示」（ADR-404 §4.8 既有口径）；
               * - 我方：0x3bc 随机位名字为空且 f15 conf 反查不到 / 帧未到 ⇒ **「未识别」**
               *  （旧实现把我方空槽也落「随机」，被读成随机位机制——本次纠正）。
               */
              emptyLabel={
                p.isRandom === true
                  ? t('win_overlay_lineup_random_slot')
                  : side === 'enemy'
                    ? t('win_overlay_lineup_unrevealed_slot')
                    : t('win_overlay_lineup_unrecognized_slot')
              }
              {...(multi ? { onPickForm: () => onPickForm?.(i) } : {})}
              onEdit={() => onEdit(i)}
              onRandom={() => onRandom(i)}
            />
          );
        })}
      </div>
    </div>
  );
}

/** 单槽 chip：点击 = 修正该槽（进编辑子态）；长按 600ms = 快速标随机（对齐 Android 长按语义）。
 *  批10续 协议优先呈现（用户口径 2026-09-22：「首发按协议呈现，视觉在可用之前只做取样，
 *  样本量起来训练出可用视觉模型后再当主力」）——与批3 视觉优先**反转**：
 *  - 有协议名单 ⇒ **协议名为主显示源**（无徽标——协议是默认真值）；视觉名与协议名不一致时
 *    挂 title 取样记录（视觉差异是训练样本线索，不进主显示）；
 *  - 无协议名单（大师以下敌方/协议缺席）⇒ 视觉名兜底 +『视觉』徽标（来源可辨）。 */
function SlotChip({
  pet,
  interactive,
  maskNames,
  protocolName,
  protocolTrusted,
  formName,
  onPickForm,
  nickname,
  emptyLabel,
  onEdit,
  onRandom,
}: {
  pet: SlotPet;
  interactive: boolean;
  /** 2026-11-03：true ⇒ 不显示视觉兜底名/头像/title（显「待定」；假名比空槽更误导）。 */
  maskNames?: boolean;
  /** 本槽协议名（主显示源；undefined/空串 = 无协议值，视觉兜底）。 */
  protocolName?: string;
  /** 本侧协议名单集合（存在 = 协议在场，视觉名只作取样对照）。 */
  protocolTrusted?: Set<string>;
  /** V42c：本槽**形态名**（用户选择优先，其次协议；空 = 无名/未知）。 */
  formName?: string;
  /** V42c：多形态时点击开形态浮层（undefined = 单形态，点击回落改精灵）。 */
  onPickForm?: () => void;
  /** V42j：协议名是玩家昵称时的原名（仅注记/提示用；显示名已换成可识别的真名）。 */
  nickname?: string | null;
  /** 空槽（无协议名、无识别名）的显示文案；由所在侧决定（敌方未揭示 ≠ 随机位，ADR-404 C1）。 */
  emptyLabel: string;
  onEdit: () => void;
  onRandom: () => void;
}) {
  const { t } = useTranslation();
  const timer = useRef<number | null>(null);
  const longPressed = useRef(false);
  const name = (pet.name ?? '').trim();
  const proto = (protocolName ?? '').trim();
  const hasProtocol = (protocolTrusted?.size ?? 0) > 0;
  // 协议在场：协议名主显示（本槽协议名缺则该侧名单里的空——显示视觉名兜底并标来源）。
  const useProto = proto.length > 0; // F-67②：协议名有值即用（confId 缺席不影响名显——协议即基线）
  // 2026-11-03（用户口径）：协议名单未到 ⇒ 视觉兜底名不显示（含图鉴头像——假名会拉到
  // 错误立绘，比空槽更误导）；警告条已在面板顶部说明原因。
  const maskedLabel = t('win_overlay_lineup_masked');
  const isPlaceholderLabel = (label: string): boolean =>
    label === maskedLabel || label === emptyLabel || label === t('win_overlay_lineup_random_slot');
  const displayName = maskNames
    ? maskedLabel
    : useProto
      ? proto
      : name || emptyLabel;
  // V42c：小头像（图鉴按名索引；未命中不渲染，回落文字）
  // F-50②：形态级解析优先（卡瓦重雪山/黑化加尔等形态头像），缺形态名或无条目回落 default。
  const headUrl =
    !maskNames && displayName && !isPlaceholderLabel(displayName)
      ? petHeadUrlByPetNameForm(displayName, formName ?? '') ?? petHeadUrlByPetName(displayName)
      : null;
  // 取样对照（不进主显示）：协议在场且视觉名非空且与协议名不同。
  const visionSample = useProto && name.length > 0 && name !== proto ? name : null;

  const cancelTimer = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };

  return (
    <button
      data-testid="overlay_lineup_slot"
      disabled={!interactive}
      onPointerDown={() => {
        if (!interactive || pet.isRandom === true) return;
        longPressed.current = false;
        timer.current = window.setTimeout(() => {
          timer.current = null;
          longPressed.current = true;
          onRandom();
        }, LONG_PRESS_MS);
      }}
      onPointerUp={cancelTimer}
      onPointerLeave={cancelTimer}
      onClick={() => {
        // 长按已触发标随机 → 吞掉随后的 click（对齐 Android 长按消费点击）
        if (longPressed.current) {
          longPressed.current = false;
          return;
        }
        // V42c（用户口径）：多形态精灵**点击 = 改形态**（保证开局即形态级）；单形态回落改精灵。
        if (onPickForm) onPickForm();
        else onEdit();
      }}
      title={
        maskNames
          ? t('win_overlay_lineup_masked')
          : nickname
          ? `实测数据给的是玩家昵称「${nickname}」；已按识别结果对齐为「${displayName}」，不对可点击修正`
          : pet.success === false && name
            ? t('win_overlay_lineup_low_confidence')
            : visionSample
              ? `视觉取样：${visionSample}`
              : undefined
      }
      style={{
        width: SLOT_CHIP_WIDTH,
        minWidth: SLOT_CHIP_WIDTH,
        padding: '6px 4px',
        borderRadius: 8,
        background: C.slot,
        border: '1px solid transparent',
        color: displayName ? C.text : C.textFaint,
        fontSize: 12,
        cursor: interactive ? 'pointer' : 'default',
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 2,
        overflow: 'hidden',
      }}
    >
      {/* V42c：小头像（与存活面板/速度线同源；协议到名即出图，不再只有文字） */}
      {headUrl && (
        <img
          src={headUrl}
          alt=""
          draggable={false}
          style={{ width: 30, height: 30, borderRadius: 6, objectFit: 'cover', opacity: 1 }}
        />
      )}
      <span style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {displayName || t('win_overlay_lineup_empty_slot')}
      </span>
      {/* V42c：形态名（用户手选优先；空 = 无名形态，不渲染占位） */}
      {nickname ? (
        <span
          data-testid="overlay_lineup_slot_nickname"
          style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 10, color: C.textDim }}
        >
          昵称「{nickname}」
        </span>
      ) : null}
      {formName ? (
        <span
          data-testid="overlay_lineup_slot_form"
          style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 10, color: C.textDim }}
        >
          {formName}
        </span>
      ) : null}
      {/* 协议缺席时视觉兜底的来源徽标（协议在场时无徽标——协议即默认） */}
      {!useProto && hasProtocol === false && name.length > 0 && (
        <span
          data-testid="overlay_lineup_vision_badge"
          style={{
            marginLeft: 4,
            padding: '0 3px',
            borderRadius: 4,
            fontSize: 10,
            lineHeight: '14px',
            color: C.textDim,
            background: 'rgba(255,255,255,0.08)',
          }}
        >
          {t('win_overlay_truth_source_vision')}
        </span>
      )}
      {isLowConfidence(pet) && (
        <span
          data-testid="overlay_lineup_lowconf_badge"
          style={{
            position: 'absolute',
            top: -6,
            right: -4,
            padding: '0 3px',
            borderRadius: 4,
            background: '#FFA726',
            color: '#5B3A00',
            fontSize: 10,
            lineHeight: '12px',
            fontWeight: 700,
          }}
        >
          {t('win_overlay_lineup_low_confidence_badge')}
        </span>
      )}
    </button>
  );
}

/** 居中卡片容器（加载/错误/结果共用，对齐参考端 _CenterCard）。
 *  批2：显式 width:100% + boxSizing——旧实现无宽度约束，父级为 shrink-to-fit 时
 *  卡片随内容最小宽度塌陷（实机「竖排单列」回归的一半成因）。 */
function CenterCard({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        margin: 16,
        padding: 16,
        boxSizing: 'border-box',
        width: 'calc(100% - 32px)',
        background: C.panel,
        borderRadius: 14,
        border: `1px solid ${C.panelBorder}`,
        color: C.text,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'stretch',
        gap: 8,
      }}
    >
      {children}
    </div>
  );
}

const btnStyle: React.CSSProperties = {
  flex: 1,
  padding: '8px 0',
  borderRadius: 8,
  border: 'none',
  color: '#FFFFFF',
  fontSize: 13,
  fontWeight: 600,
  cursor: 'pointer',
};

/** 编辑候选行（对齐 Android refreshEditList 行样式：左对齐、次要底色） */
const editRowStyle: React.CSSProperties = {
  padding: '8px',
  borderRadius: 6,
  border: 'none',
  background: 'rgba(255,255,255,0.08)',
  color: '#FFFFFF',
  fontSize: 13,
  textAlign: 'left',
  cursor: 'pointer',
};
