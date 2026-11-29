/**
 * 精灵选择弹层（公共组件，4 页共用）——对齐 Flutter `lib/widgets/pet_selection_dialog.dart`。
 *
 * 背景：改造前 TeamEditPage / PetBuildEditPage / PetBuildListPage / TransmissionPage
 * 各自内联了一份 PetPickerModal（口径分叉：3 份无属性筛选、全部用小头像 cover + 形态名、
 * 属性筛选选中态消费属性色违规），本组件统一收口（L2-011）。
 *
 * 与 Flutter 基线逐项对齐：
 * - 容器：maxWidth 600 / maxHeight 0.8×屏高（80vh）、固定头 + 独立滚动列表
 * - 标题栏：18/w700「选择精灵」+ 关闭按钮（aria-label=t('close')，保留 Enter/Space）
 * - 搜索框：`data-testid="search_pet_picker"`（B3 走查 key，与 Android testTag 配对）+ 300ms 防抖
 * - 属性筛选：`TypeFilterChips`（图标+中文名，品牌色选中态，**不消费属性色**）
 * - 条件工具条：`PetPickerFilterBar`（特性筛选 + 图鉴号升降序）——**相对 Flutter/Android 弹层的增强**，
 *   2026-09-18 用户反馈「精灵不是按图鉴列表顺序排列、没有筛选」后补齐，详见子组件头注释
 * - Divider(height:16) 等价物 + 工具行「共 N 只精灵」+「使用已有配置」（未接线置灰不隐藏）
 * - 2 级配置列表由调用方实现（`onPickExistingBuild`）——本组件不内建列表，避免与
 *   DamageCalculatorPage PetPicker 的 builds 模式重复
 * - 网格：4 列 / aspectRatio 0.7 / 间距 8；网格项 = 立绘 contain + 家族名 10/w500 + TypeIcon 12×2
 * - 空态：复用 `EmptyState`
 * - 筛选语义：遍历 `f.forms` 全形态属性并集（OR）、关键词 `f.name` + 全形态 `formName`/`petName`/属性名、
 *   `f.forms.length===0 → 排除`（对齐 Flutter `_computeFiltered`）；特性筛选与 `matchFeature` 同源、
 *   结果按图鉴号排序（默认降序，对齐 `PetListPage` fallback 与 2026-07-26 用户确认口径）
 *
 * 2026-11-07 增补（用户需求，ADR-301）：
 * - **特性筛选默认「最高阶」**：PVP 正常只携带常驻最高阶（用户口径 2026-09-30，与
 *   `chainFinalFamilies` / Android `ChainFinalForms` 同源），默认值由 `'any'` 改为
 *   `'highestStage'`；需看低阶的调用点（图鉴指认等）经 `defaultFeature` 传 `'any'`。
 *   筛选对搜索同样生效（无隐式绕过），空态附提示行告知可切「不限」。
 * - **按技能/特性反查精灵（两段式，2026-11-07 三轮定稿）**：查询同时匹配精灵名 与
 *   技能（名/游戏 ID/**描述/效果正文**）与 特性（名/**描述/效果正文**）——匹配域与外部
 *   图鉴搜索同口径（ADR-121 SearchCore 模糊/拼音/繁简）。命中时搜索框下方渲染
 *   「匹配技能」「匹配特性」chip 行（**预选层**）；点选 chip 才进入对应精灵视图
 *   （技能 → `findSkillLearners` 学习者；特性 → 携带者家族），工具行「← 返回预选」
 *   或再点 chip 可回上一步。**学习者/拥有者范围跟随特性筛选**（二轮澄清）：默认
 *   「最高阶」→ `filterHighestStageLearners` / `matchFeature`；「不限」→ 全部。
 *   名字结果非空时网格保持名字结果（chip 点选切换）。
 * - **「从盒子选择」入口**（可选 prop `onPickFromBox`，精灵盒子 ADR-295）：工具行「使用已有配置」
 *   旁新增入口按钮，二级列表由调用方实现（`BoxSelectionDialog`），本组件不内建数据装载。
 *
 * 参数化 i18n：4 页标题 / 搜索占位 / 空态 / 计数 / 清除属性 key 各不相同，由调用方传入。
 * 计数与容器 testid 亦参数化（保留既有 `build_picker_count`（配置页）与 `pet_picker`（阵容页）约定）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007（样式取 tokens）、L2-008（拆分 ≤200 行子组件）、
 *    L2-011（消除 4 处重复实现）、L3-005（Escape/焦点陷阱/可访问名）、
 *    UI §1.3（属性色禁止 UI 装饰）、UI §3.3（TypeIcon 展示属性）、codereview §10.6
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  colors,
  spacing,
  tint,
  EmptyState,
  getTypeName,
  Modal,
  borderRadius,
  SkillIcon,
  TraitIcon,
} from '@loyshowdown/shared-ui';
import {
  findSkillLearners,
  filterHighestStageLearners,
  isLeaderForm,
  matchFeature,
  traitIconUrl,
  type FeatureKey,
  type PetFamily,
} from '../../data/petCatalog';
import { filterItemsWithAlias, matchField } from '../../core/search/searchCore';
import { loadSkillCatalog, skillIconUrl, type SkillEntry } from '../../data/skillCatalog';
import { aliasesForPet } from '../../data/petAliasStore';
import { TypeFilterChips } from './TypeFilterChips';
import { PetPickerFilterBar } from './PetPickerFilterBar';
import { PetGridTile } from './PetGridTile';

export interface PetSelectionDialogProps {
  open: boolean;
  /** 候选精灵家族列表（调用方传入全量图鉴） */
  families: PetFamily[];
  /** 选中某家族（关闭职责由调用方决定：阵容页冲突拦截时不关闭） */
  onPick: (f: PetFamily) => void;
  /**
   * 带技能上下文的选中回调（2026-11-07，用户在配队页按技能反查出精灵后选中）：
   * 触发条件 = 网格处于**某技能的学习者视图**（用户点选了技能卡片），或**多条件搜索**下
   * 存在「唯一匹配」技能（如「脱离、富养化」中「富养化」只命中 1 个技能 → 自动代入）。
   * 调用方据此把这些技能一并写入槽位。不传 → 行为不变（等同 onPick）。
   */
  onPickWithSkills?: (f: PetFamily, pickedSkills: SkillEntry[]) => void;
  onClose: () => void;
  /** 阵容页专有：顶部「随机精灵」入口（不传则不渲染） */
  onPickRandom?: () => void;
  /** 「使用已有配置」回调；不传则按钮置灰（对齐 Flutter onPickExistingBuild == null 时禁用，不隐藏） */
  onPickExistingBuild?: () => void;
  /**
   * 「从盒子选择」回调（2026-11-07 新增，精灵盒子 ADR-295）；不传则不渲染入口。
   * 与「使用已有配置」的置灰语义不同：盒子是数据源未接入（如伤害计算页），直接不显示。
   * 点击后由调用方弹出二级列表（BoxSelectionDialog），本组件不内建数据装载。
   */
  onPickFromBox?: () => void;
  /**
   * 特性筛选默认值（2026-11-07 起默认 `'highestStage'`：PVP 正常只携带常驻最高阶，
   * 用户口径 2026-09-30）。需浏览/指认低阶形态的调用点显式传 `'any'`（如图鉴指认入口）。
   */
  defaultFeature?: FeatureKey;
  /** i18n key：标题（4 页各不相同；阵容页/配置页均为「选择精灵」满足走查 text=选择精灵） */
  titleKey: string;
  /** i18n key：搜索占位文案 */
  searchPlaceholderKey: string;
  /** i18n key：空态文案 */
  emptyKey: string;
  /** i18n key：计数文案（含 {{count}} 占位） */
  countKey: string;
  /** i18n key：「清除属性」 */
  clearTypesKey: string;
  /** 计数节点 testid（配置页沿用 build_picker_count；不传则不渲染该属性） */
  countTestId?: string;
  /** 根容器 testid（阵容页沿用 pet_picker；不传则不渲染该属性） */
  testId?: string;
}

/**
 * 弹层内多条件分词（2026-11-07 用户需求：搜索「脱离、富养化」这类多条件，要求**同时满足**）。
 *
 * 与通用搜索 `parseKeywords`（空格/中英文逗号/分号/顿号）兼容，并**额外**把常见间隔符当分隔：
 * `/ ／ \ * ＊ . 。 · ・ | ｜ + ＋ ~ ～` —— 用户口径「间隔符可以有很多种，反正都是间隔文字，
 * 区分开字和符号就可以了」。**不改通用搜索**（本函数仅服务于配队浮层）。
 */
const SELECTOR_SPLIT = /[,，;；、\s\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff/／\\*＊.。·・|｜+＋~～]+/u;

/** 拆分关键词（trim + 去重保序） */
function splitKeywords(query: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of query.split(SELECTOR_SPLIT)) {
    const kw = raw.trim();
    if (!kw || seen.has(kw)) continue;
    seen.add(kw);
    out.push(kw);
  }
  return out;
}

/** 命中技能/特性卡片样式（两段式第一段；选中态品牌色描边 + 淡底） */
function matchCardStyle(active: boolean): React.CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '6px 8px',
    borderRadius: borderRadius.r10,
    border: `1px solid ${active ? colors.primary : colors.border}`,
    background: active ? tint(colors.primary, 10) : colors.surfaceSecondary,
    cursor: 'pointer',
    minWidth: 0,
  };
}

/** 卡片主标题（技能/特性名，单行省略） */
function matchCardTitleStyle(active: boolean): React.CSSProperties {
  return {
    display: 'block',
    fontSize: 13,
    fontWeight: 600,
    color: active ? colors.primary : colors.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  };
}

/** 卡片副标题（可学精灵数 / 携带精灵数） */
const matchCardSubStyle: React.CSSProperties = { display: 'block', fontSize: 11, color: colors.textTertiary };

export function PetSelectionDialog({
  open,
  families,
  onPick,
  onClose,
  onPickRandom,
  onPickExistingBuild,
  onPickWithSkills,
  onPickFromBox,
  defaultFeature,
  titleKey,
  searchPlaceholderKey,
  emptyKey,
  countKey,
  clearTypesKey,
  countTestId,
  testId,
}: PetSelectionDialogProps): React.ReactElement {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [typeFilter, setTypeFilter] = useState<Set<string>>(new Set());
  // 特性筛选与图鉴号排序方向（false = 降序，对齐图鉴列表页默认）。
  // 默认「最高阶」（2026-11-07 用户需求，ADR-301）：PVP 正常只携带常驻最高阶；
  // 需看低阶的调用点（图鉴指认等）经 defaultFeature 传 'any'。
  const defaultFeatureValue = defaultFeature ?? 'highestStage';
  const [featureFilter, setFeatureFilter] = useState<FeatureKey>(defaultFeatureValue);
  const [sortAsc, setSortAsc] = useState(false);

  // ── 按技能/特性反查精灵（2026-11-07 用户需求，ADR-301；三轮改两段式）────────
  // 技能目录（内存缓存，弹层打开时装载一次；失败 = 技能搜索不可用，名字搜索不受影响）。
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  /**
   * 已选技能（**多选累积**，2026-11-07 用户设计定稿）：
   * 点技能卡只切换自身、不清空其它；网格 = 同时能学会全部已选技能的家族交集；
   * 搜索词变化**不清空**（支持分多次搜索逐个累加，如先搜「脱离」选移花接木、再搜「富养化」选它）。
   */
  const [selectedSkillIds, setSelectedSkillIds] = useState<Set<number>>(new Set());
  const [selectedTraitName, setSelectedTraitName] = useState<string | null>(null);

  // 搜索 300ms 防抖（对齐 Flutter Timer；属性筛选为离散点击，即时生效）
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQ(q), 300);
    return () => window.clearTimeout(timer);
  }, [q]);

  // 关闭时重置筛选，避免下次打开残留上次的搜索/属性/特性/排序条件
  useEffect(() => {
    if (!open) {
      setQ('');
      setDebouncedQ('');
      setTypeFilter(new Set());
      setFeatureFilter(defaultFeatureValue);
      setSortAsc(false);
      setSelectedSkillIds(new Set());
      setSelectedTraitName(null);
    }
  }, [open, defaultFeatureValue]);

  // 技能目录装载（弹层打开时一次；loadSkillCatalog 内存缓存，重复打开零开销）
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    loadSkillCatalog()
      .then((list) => {
        if (!cancelled) setSkills(list);
      })
      .catch(() => {
        /* 技能目录缺失：仅技能搜索不可用 */
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // 查询变化：特性选中重置（特性单选属于当前查询）；**已选技能保留**——用户口径
  // 「分多次搜索也应该能够支持」：先搜「脱离」选移花接木，再搜「富养化」选它，累积成交集条件。
  useEffect(() => {
    setSelectedTraitName(null);
  }, [debouncedQ]);

  /** 多条件关键词（本弹层自持分词，兼容 / * . 等额外间隔符；不改通用搜索） */
  const keywords = useMemo(() => splitKeywords(debouncedQ), [debouncedQ]);

  /**
   * 技能命中（上限 8 防爆行）。匹配域与外部图鉴搜索**同口径**（用户 2026-11-07 三轮）：
   * 技能名 / 游戏技能 ID / 技能描述 / 技能效果正文——记不住技能名时按效果词反查
   * （例：搜「霞光」→ 技能「筑梦」，其描述「将天气改为霞光梦境」命中）。
   * 走 filterItems（ADR-121 SearchCore：归一化/拼音/繁简），与 multiConditionSearch 同源。
   */
  const skillMatches = useMemo(() => {
    if (keywords.length === 0 || skills.length === 0) return [];
    // 多词 → **并集**（用户 2026-11-07 设计定稿）：每个关键词各自匹配，任一命中即呈现，
    // 由用户多选技能卡累积「同时可学」条件（选中态不互相取消）。
    const matched = skills.filter((s) => {
      const fields = [s.name, String(s.gameSkillId), s.description, ...s.effects.map((e) => e.text)];
      return keywords.some((kw) => fields.some((f) => matchField(f, kw)));
    });
    return matched.slice(0, 12);
  }, [skills, keywords]);

  /** 特性索引（特性名去重 + 拥有家族集合；排除首领形态特性，L2-011 单点构建） */
  const traitIndex = useMemo(() => {
    const map = new Map<string, { name: string; description: string | null; effects: string[]; familyIds: Set<number> }>();
    for (const f of families) {
      for (const form of f.forms) {
        const trait = form.trait;
        if (!trait?.name || isLeaderForm(form)) continue;
        const entry = map.get(trait.name) ?? {
          name: trait.name,
          description: trait.description ?? null,
          effects: (trait.effects ?? []).map((e) => e.text),
          familyIds: new Set<number>(),
        };
        entry.familyIds.add(f.id);
        map.set(trait.name, entry);
      }
    }
    return [...map.values()];
  }, [families]);

  /**
   * 特性命中（上限 6）。匹配域与外部图鉴搜索同口径：特性名 / 特性描述 / 特性效果正文
   * （用户 2026-11-07 三轮澄清：「连击」经乘风连击**描述文本**命中，非特性名前缀）。
   */
  const traitMatches = useMemo(() => {
    if (keywords.length === 0 || traitIndex.length === 0) return [];
    // 多条件 AND：每个关键词都要命中特性 名/描述/效果 之一
    const matched = traitIndex.filter((t) => {
      const fields = [t.name, t.description ?? '', ...t.effects];
      return keywords.every((kw) => fields.some((f) => matchField(f, kw)));
    });
    return matched.slice(0, 6);
  }, [traitIndex, keywords]);

  /** 属性筛选判定（名字搜索与学习者视图共用同一 OR 语义，L2-011 单点） */
  const familyMatchesType = useCallback(
    (f: PetFamily): boolean => {
      if (typeFilter.size === 0) return true;
      const types = new Set<string>();
      for (const form of f.forms) {
        types.add(form.primaryType);
        if (form.secondaryType) types.add(form.secondaryType);
      }
      return [...types].some((tp) => typeFilter.has(tp));
    },
    [typeFilter],
  );

  const filtered = useMemo(() => {
    const list = families.filter((f) => {
      // 排除无普通形态（仅 leader 形态）的家族——对齐 Flutter pet.forms.isEmpty → false
      if (f.forms.length === 0) return false;

      // 特性筛选：与图鉴列表页同源（FEATURE_OPTIONS 六值语义）
      if (featureFilter !== 'any' && !matchFeature(f, featureFilter)) return false;

      // 属性筛选：OR 语义（遍历全形态主/副属性并集）
      if (!familyMatchesType(f)) return false;

      return true;
    });

    // 统一搜索核心（ADR-121）：字段=家族名 + 全形态名称/属性名（属性枚举 + 属性中文名），
    // 口径与全应用一致（空查询返回原列表；对齐 Flutter pet.name / forms+leaderForms.formName / pet_type）
    // ADR-129：主字段零命中时用社区俗称兜底（filterItemsWithAlias 二轮制，命中别名才算）
    const searched = filterItemsWithAlias(
      list,
      // 多条件：用空格串联已拆分的关键词（通用搜索多词 = AND 优先），
      // 让 / ＊ 。 等额外间隔符在名字搜索里同样生效
      keywords.join(' '),
      (f) => {
        const haystack = new Set<string | null | undefined>([f.name, f.mainForm.petName]);
        for (const form of f.forms) {
          haystack.add(form.petName);
          haystack.add(form.formName);
          haystack.add(form.primaryType);
          haystack.add(getTypeName(t, form.primaryType));
          if (form.secondaryType) {
            haystack.add(form.secondaryType);
            haystack.add(getTypeName(t, form.secondaryType));
          }
        }
        return [...haystack];
      },
      (f) => aliasesForPet({ pokedexNo: f.mainForm.pokedexNo, petName: f.mainForm.petName, name: f.name }),
    );

    // 图鉴号排序（`family.id` 即图鉴编号，与 PetListPage sortValueOf('pokedex') 同口径）：
    // 默认降序 = 图鉴列表页默认（2026-07-26 用户确认），可切换升序。
    // 注意 Flutter 弹层候选列表为图鉴号升序（pet_provider.dart:84），本端按用户拍板对齐图鉴页默认值。
    const dir = sortAsc ? 1 : -1;
    return [...searched].sort((a, b) => (a.id - b.id) * dir);
  }, [families, debouncedQ, typeFilter, featureFilter, sortAsc, t, familyMatchesType]);

  /**
   * 选中技能后的学习者家族列表（null = 未选技能，网格走名字搜索结果）。
   *
   * 反查复用 `findSkillLearners`（形态级，2026-09-13 链级修复版）。
   * **学习者范围跟随特性筛选**（用户 2026-11-07 二轮澄清）：
   * 「最高阶」（默认）→ `filterHighestStageLearners`（对齐 SkillDetailPage onlyHighest）；
   * 其他特性值 → `matchFeature` 同语义；「不限」→ 全部学习者。
   * 属性筛选照常约束，排序与名字结果同口径（图鉴号）。
   */
  const learnerFamilies = useMemo(() => {
    if (selectedSkillIds.size === 0) return null;
    // 多选累积（用户 2026-11-07 设计）：取**同时能学会全部已选技能**的家族交集——
    // 选中 1 个即该技能学习者；再选第 2 个不清空第 1 个，网格自动收窄为两者交集。
    let acc: Set<number> | null = null;
    for (const skillId of selectedSkillIds) {
      let learners = findSkillLearners(families, skillId).all;
      if (featureFilter !== 'any') {
        learners =
          featureFilter === 'highestStage'
            ? filterHighestStageLearners(learners)
            : learners.filter(({ family }) => matchFeature(family, featureFilter));
      }
      const ids = new Set<number>(learners.map((l) => l.family.id));
      if (acc == null) {
        acc = ids;
      } else {
        const prev: Set<number> = acc;
        acc = new Set<number>([...prev].filter((id: number) => ids.has(id)));
      }
    }
    const eligible: Set<number> = acc ?? new Set<number>();
    const out = families.filter((f) => eligible.has(f.id) && familyMatchesType(f));
    const dir = sortAsc ? 1 : -1;
    return out.sort((a, b) => (a.id - b.id) * dir);
  }, [selectedSkillIds, families, featureFilter, familyMatchesType, sortAsc]);

  /** 已选技能对象（按选中顺序无关；落槽与网格都用它） */
  const selectedSkills = useMemo(
    () => skills.filter((s) => selectedSkillIds.has(s.id)),
    [skills, selectedSkillIds],
  );

  /** chip 上展示的可学家族数（与学习者网格同口径，随特性/属性筛选联动） */
  const skillMatchCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const s of skillMatches) {
      let learners = findSkillLearners(families, s.id).all;
      if (featureFilter !== 'any') {
        learners =
          featureFilter === 'highestStage'
            ? filterHighestStageLearners(learners)
            : learners.filter(({ family }) => matchFeature(family, featureFilter));
      }
      counts.set(s.id, new Set(learners.map((l) => l.family.id)).size);
    }
    return counts;
  }, [skillMatches, families, featureFilter]);

  /**
   * 特性拥有者家族列表（选中特性 chip 后；null = 未选特性）。
   * 拥有者判定 = 家族任一非首领形态携带该特性；范围跟随特性筛选（用户三轮：
   * 特性驱动的呈现默认最高阶——搜「连击」默认只留神圣狮鹫，切「不限」呈现全部拥有者）。
   */
  const traitOwnerFamilies = useMemo(() => {
    if (selectedTraitName == null) return null;
    const owners = families.filter((f) =>
      f.forms.some((form) => !isLeaderForm(form) && form.trait?.name === selectedTraitName),
    );
    const flagged = featureFilter !== 'any' ? owners.filter((f) => matchFeature(f, featureFilter)) : owners;
    const typed = flagged.filter(familyMatchesType);
    const dir = sortAsc ? 1 : -1;
    return [...typed].sort((a, b) => (a.id - b.id) * dir);
  }, [selectedTraitName, families, featureFilter, familyMatchesType, sortAsc]);

  /** 网格实际展示列表：技能学习者 / 特性拥有者视图优先，未选中时走名字搜索结果 */
  const displayList = learnerFamilies ?? traitOwnerFamilies ?? filtered;

  const toggleType = (tp: string) => {
    setTypeFilter((prev) => {
      const next = new Set(prev);
      if (next.has(tp)) next.delete(tp);
      else next.add(tp);
      return next;
    });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth={600}
      ariaLabel={t(titleKey)}
      // 覆盖 Modal 默认 maxHeight 90vh / overflowY auto：高度对齐 Flutter 0.8×屏高，
      // 滚动交给内部列表区（固定头 + 独立滚动，避免整层滚动导致头部随内容消失）
      style={{ maxHeight: '80vh', overflowY: 'hidden' }}
    >
      <div
        data-testid={testId}
        style={{
          display: 'flex',
          flexDirection: 'column',
          // Modal body 有 16px padding（上下共 32px），扣除后为内部可用高度
          maxHeight: 'calc(80vh - 32px)',
        }}
      >
        {/* ── 固定头：标题 + 搜索 + 属性筛选 + 分隔线 + 工具行 ── */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', marginBottom: spacing.sm }}>
            <span style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>{t(titleKey)}</span>
            <span style={{ flex: 1 }} />
            <span
              role="button"
              tabIndex={0}
              aria-label={t('close')}
              onClick={onClose}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onClose();
                }
              }}
              style={{ fontSize: 16, lineHeight: 1, color: colors.textTertiary, cursor: 'pointer', userSelect: 'none', padding: 2 }}
            >
              ✕
            </span>
          </div>

          <input
            type="search"
            autoFocus
            data-testid="search_pet_picker"
            placeholder={t(searchPlaceholderKey)}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{
              width: '100%',
              padding: '8px 12px',
              borderRadius: borderRadius.r10,
              border: `1px solid ${colors.border}`,
              // 暗色主题必须显式给底色：input 默认 UA 白底 + 暗色 colors.text 白字 = 不可读
              // （2026-11-07 用户报告「暗色下搜索条和文字都是白色」；对齐全站 input background 口径）
              background: colors.surface,
              fontSize: 13,
              color: colors.text,
              outline: 'none',
              boxSizing: 'border-box',
            }}
          />

          <TypeFilterChips
            selected={typeFilter}
            onToggle={toggleType}
            onClear={() => setTypeFilter(new Set())}
            clearLabel={t(clearTypesKey)}
          />

          <PetPickerFilterBar
            featureFilter={featureFilter}
            onFeatureFilterChange={setFeatureFilter}
            sortAsc={sortAsc}
            onToggleSortDir={() => setSortAsc((v) => !v)}
          />

          {/* Divider(height: 16) 等价物 */}
          <div style={{ height: 16, display: 'flex', alignItems: 'center' }} aria-hidden="true">
            <div style={{ flex: 1, height: 1, background: colors.border }} />
          </div>

          {/* 工具行：结果计数 + 「从盒子选择」「使用已有配置」。
              两段式不设「上一步」按钮（用户 2026-11-07 四轮：退回技能预选不需要按钮——
              再点同一张技能卡片即回到预选，或直接重新搜索） */}
          <div style={{ display: 'flex', alignItems: 'center', padding: '4px 0' }}>
            <span
              data-testid={countTestId}
              style={{ fontSize: 12, color: colors.textTertiary }}
            >
              {/* 学习者视图时计的是学习者家族数（displayList），非名字搜索结果数——
                  2026-11-07 走查发现口径错位（网格 31 瓦片、计数恒 0）后修正 */}
              {t(countKey, { count: displayList.length })}
            </span>
            <span style={{ flex: 1 }} />
            {onPickFromBox && (
              <button
                type="button"
                data-testid="pet_picker_use_box_btn"
                onClick={onPickFromBox}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '0 8px',
                  minHeight: 28,
                  border: 'none',
                  borderRadius: borderRadius.md,
                  background: 'transparent',
                  fontSize: 12,
                  color: colors.primary,
                  cursor: 'pointer',
                }}
              >
                📦 {t('team_edit_pick_from_box')}
              </button>
            )}
            <button
              type="button"
              data-testid="pet_picker_use_build_btn"
              disabled={!onPickExistingBuild}
              onClick={onPickExistingBuild}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '0 8px',
                minHeight: 28,
                border: 'none',
                borderRadius: borderRadius.md,
                background: 'transparent',
                fontSize: 12,
                color: onPickExistingBuild ? colors.primary : colors.textTertiary,
                cursor: onPickExistingBuild ? 'pointer' : 'default',
                opacity: onPickExistingBuild ? 1 : 0.5,
              }}
            >
              🔖 {t('team_edit_use_existing_build')}
            </button>
          </div>
        </div>

        {/* ── 独立滚动区：命中技能/特性卡片 + 随机精灵入口（阵容页）+ 4 列网格 ── */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingTop: spacing.sm }}>
          {/* 命中的技能/特性卡片区（2026-11-07 用户四轮定稿）：两段式第一段**长在精灵预选区**，
              带真实技能/特性图标 + 名称 + 属性/可学数——取代原「一行小文字 chip」（用户反馈
              「太隐蔽了太不清楚了」）。点卡片 → 本区即换成该技能的可学精灵 / 该特性的携带精灵；
              再点同一张卡片或重新搜索即可回去（用户口径：不需要「上一步」按钮）。 */}
          {/* 多选累积状态条（2026-11-07 用户设计）：已选技能逐一点出（可单个取消），
              网格 = 同时能学会全部已选技能的精灵；搜索词变化不清空，支持分多次搜索累加。 */}
          {selectedSkills.length > 0 && (
            <div
              data-testid="pet_picker_selected_skills"
              style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: spacing.sm }}
            >
              <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('pet_picker_selected_prefix')}</span>
              {selectedSkills.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  data-testid={`pet_picker_selected_${s.gameSkillId}`}
                  onClick={() =>
                    setSelectedSkillIds((prev) => {
                      const next = new Set(prev);
                      next.delete(s.id);
                      return next;
                    })
                  }
                  title={t('pet_picker_selected_remove')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '2px 8px',
                    borderRadius: borderRadius.pill,
                    border: `1px solid ${colors.primary}`,
                    background: tint(colors.primary, 10),
                    color: colors.primary,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  {s.name} ✕
                </button>
              ))}
            </div>
          )}
          {traitMatches.length > 0 || skillMatches.length > 0 ? (
            <div style={{ marginBottom: spacing.md }} data-testid="pet_picker_matches">
              <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: 6 }}>
                {t('pet_picker_matches_hint')}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(148px, 1fr))', gap: 8 }}>
                {skillMatches.map((s) => {
                  const active = selectedSkillIds.has(s.id);
                  return (
                    <button
                      key={`skill_${s.id}`}
                      type="button"
                      data-testid={`pet_picker_skill_chip_${s.gameSkillId}`}
                      aria-pressed={active}
                      onClick={() => {
                        // 多选累积：只切换自身，不清空其它（再点同一张 = 取消该技能）
                        setSelectedSkillIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(s.id)) next.delete(s.id);
                          else next.add(s.id);
                          return next;
                        });
                        setSelectedTraitName(null);
                      }}
                      style={matchCardStyle(active)}
                    >
                      <SkillIcon iconUrl={skillIconUrl(s.name)} name={s.name} size={30} showLabel={false} />
                      <span style={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
                        <span style={matchCardTitleStyle(active)}>{s.name}</span>
                        <span style={matchCardSubStyle}>
                          {t('pet_picker_skill_learners', { count: skillMatchCounts.get(s.id) ?? 0 })}
                        </span>
                      </span>
                    </button>
                  );
                })}
                {traitMatches.map((tr) => {
                  const active = selectedTraitName === tr.name;
                  return (
                    <button
                      key={`trait_${tr.name}`}
                      type="button"
                      data-testid={`pet_picker_trait_chip_${tr.name}`}
                      aria-pressed={active}
                      onClick={() => {
                        setSelectedTraitName((prev) => (prev === tr.name ? null : tr.name));
                        setSelectedSkillIds(new Set());
                      }}
                      style={matchCardStyle(active)}
                    >
                      <TraitIcon iconUrl={traitIconUrl(tr.name)} name={tr.name} size={30} />
                      <span style={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
                        <span style={matchCardTitleStyle(active)}>{tr.name}</span>
                        <span style={matchCardSubStyle}>
                          {t('pet_picker_trait_owners', { count: tr.familyIds.size })}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {onPickRandom && (
            <div
              data-testid="random_pet_entry"
              role="button"
              tabIndex={0}
              onClick={onPickRandom}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onPickRandom();
                }
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '10px 12px',
                marginBottom: 10,
                borderRadius: borderRadius.lg,
                background: tint(colors.primary, 8),
                cursor: 'pointer',
                border: `1px solid ${tint(colors.primary, 20)}`,
              }}
            >
              <span
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: borderRadius.r10,
                  background: tint(colors.primary, 12),
                  color: colors.primary,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontWeight: 700,
                  fontSize: 18,
                  flexShrink: 0,
                }}
              >
                ?
              </span>
              <span>
                <span style={{ display: 'block', fontSize: 14, fontWeight: 600, color: colors.primary }}>{t('team_edit_random_pet')}</span>
                <span style={{ display: 'block', fontSize: 12, color: colors.textSecondary }}>{t('team_edit_random_pet_desc')}</span>
              </span>
            </div>
          )}

          {displayList.length === 0 ? (
            <>
              <EmptyState title={t(emptyKey)} style={{ padding: spacing.xl }} />
              {/* 两段式引导（2026-11-07 三轮）：搜索命中技能/特性但未点选时，提示从预选标签进入 */}
              {skillMatches.length > 0 || traitMatches.length > 0 ? (
                selectedSkillIds.size === 0 &&
                selectedTraitName == null && (
                  <div
                    style={{
                      textAlign: 'center',
                      fontSize: 12,
                      color: colors.textTertiary,
                      paddingBottom: spacing.lg,
                    }}
                  >
                    {t('pet_picker_pick_hint')}
                  </div>
                )
              ) : // 特性筛选非「不限」且有关键词时附提示（2026-11-07 默认最高阶后防「搜低阶名零结果」困惑，
                // 不做隐式绕过——筛选语义保持确定性，提示用户显式切换）
                featureFilter !== 'any' && debouncedQ.trim().length > 0 ? (
                <div
                  style={{
                    textAlign: 'center',
                    fontSize: 12,
                    color: colors.textTertiary,
                    paddingBottom: spacing.lg,
                  }}
                >
                  {t('pet_picker_feature_filter_hint')}
                </div>
              ) : null}
            </>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
              {displayList.map((f) => (
                <PetGridTile
                  key={f.id}
                  family={f}
                  onPick={(family) => {
                    // 已选技能（多选累积）全部随精灵入槽；未选技能 → 原「只落形态」口径
                    if (selectedSkills.length > 0 && onPickWithSkills) onPickWithSkills(family, selectedSkills);
                    else onPick(family);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
