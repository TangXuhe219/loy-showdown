/**
 * 精灵配置编辑页（对齐 Flutter PetBuildEditPage v2 + TeamMemberEditor/TagEditor/PetSelectionDialog）
 * - 公开/私有模式横幅（私有仅本地；公开=投稿到精灵配置广场，需登录）
 * - 配置描述输入（选填，留空自动以「精灵名·形态名」为标题）；投稿描述（公开模式展示在广场）
 * - 精灵选择对话框（共享组件 PetSelectionDialog；4 列网格：立绘+家族名+属性图标；搜索 300ms 防抖；18 系属性多选筛选）
 *   + 工具行「使用已有配置」二级列表（共享组件 BuildSelectionDialog）：整体载入所选配置的精灵配置项
 * - 行内编辑：形态切换（排除首领形态，切换清技能+按新形态属性调血脉）
 *   + 性格 + 个体值（6 项 × 7/8/9/10 ChoiceChip，最多 3 项，含分享自动加满提示）
 *   + 血脉（无/系别/首领化；切换自动移除不匹配的血脉技能）+ 咕噜球（「契约的形状」特性精灵）
 *   + 技能（4 槽位卡片：拖拽排序/叉叉移除/空槽开浮窗；技能选择浮窗 全部/基础/技能石/血脉 筛选）
 *   + SkillDetailPopup 技能详情浮窗
 * - 配置标签（默认 FilterChip + 自定义 #tag 输入/删除）
 * - 保存：私有仅应用版本地；公开 = 应用版本地 + 发布/更新到广场（快照契约 game_skill_id/form_name，登录门禁）
 *   保存失败停留编辑页不丢内容；广场同步失败半成功提示
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据经 petBuildStore / socialApi 收口） */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, ConfirmModal, Dropdown, getTypeColor, getTypeName, allElementTypes, TypeIcon, SkillIcon, useToast, type TermGlossaryEntry, borderRadius } from '@loyshowdown/shared-ui';
import {
  loadBuilds,
  saveBuild,
  createBuild,
  buildSnapshotJson,
  kPetBuildDefaultTags,
  loadBuildDraft,
  saveBuildDraft,
  clearBuildDraft,
  buildDraftSessionKey,
  type PetBuild,
} from '../data/petBuildStore';
import { PET_BALL_KEYS, ballLabelOf, ballEffectOf } from '../data/petBuildBalls';
import { loadPetCatalog, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { loadSkillCatalog, skillIconUrl, type SkillEntry } from '../data/skillCatalog';
import { loadTermGlossaryEntries } from '../data/termGlossary';
import { socialApi } from '../api/social';
import { syncPetBuildsNow } from '../core/petBuildSync';
import { useAuthStore } from '../stores/authStore';
import { PetSpriteImage } from '../components/PetSpriteImage';
import { SkillDetailPopup } from '../components/teamEdit/SkillDetailPopup';
import { NatureStatSelector, natureToStats } from '../components/NatureStatSelector';
import { SkillPoolSheet } from '../components/editor/SkillPoolSheet';
import { BloodlineSelect } from '../components/editor/BloodlineSelect';
import {
  CultivationBar,
  pvpCultivation,
  clampCultivationLevel,
  applyCultivationStage,
  clampCultivationGrowth,
} from '../components/calculator/CultivationBar';
import { PetSelectionDialog } from '../components/petSelection/PetSelectionDialog';
import { BuildSelectionDialog } from '../components/petSelection/BuildSelectionDialog';
import { useSortableDrag } from '../hooks/useSortableDrag';

/** 确认弹窗请求（ConfirmModal 统一形态，替代 window.confirm，对齐 AS 批 ArticleDetailPage 先例） */
interface ConfirmRequest {
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void;
}

/** 六维键（IV 编辑布局对齐 Flutter：左列 速度/物攻/魔攻，右列 生命/物防/魔防） */
/** 4 技能槽的固定槽位 id（ADR-386 共享拖拽原语） */
const BUILD_SKILL_KEYS = ['build-skill-0', 'build-skill-1', 'build-skill-2', 'build-skill-3'] as const;

const IV_LAYOUT: Array<Array<{ key: keyof NonNullable<PetBuild['ivs']>; i18nKey: string }>> = [
  [
    { key: 'speed', i18nKey: 'pet_build_edit_stat_speed' },
    { key: 'attack', i18nKey: 'pet_build_edit_stat_attack' },
    { key: 'magicAttack', i18nKey: 'pet_build_edit_stat_magic_attack' },
  ],
  [
    { key: 'hp', i18nKey: 'pet_build_edit_stat_hp' },
    { key: 'defense', i18nKey: 'pet_build_edit_stat_defense' },
    { key: 'magicDefense', i18nKey: 'pet_build_edit_stat_magic_defense' },
  ],
];
const IV_OPTIONS = [7, 8, 9, 10];
const IV_MAX_SELECTED = 3;

/** 技能槽空态（4 槽） */
function emptySlots(): Array<number | null> {
  return [null, null, null, null];
}
function padSlots(ids: number[]): Array<number | null> {
  return [ids[0] ?? null, ids[1] ?? null, ids[2] ?? null, ids[3] ?? null];
}

/** 血脉选择选项（18 属性系别血脉（含普通）+ 首领血脉（仅首领形态家族）；
 *  游戏不存在「无血脉」：未设置时按形态首个系别兜底（2026-11-20 用户口径），故不提供空选项；
 *  icon：null=首领 / 字符串=属性名，供 BloodlineSelect 渲染 BloodlineIcon） */
function bloodlineOptions(family: PetFamily | null, t: (key: string) => string): Array<{ value: string; label: string; icon?: string | null }> {
  const options: Array<{ value: string; label: string; icon?: string | null }> = [];
  for (const tp of allElementTypes) {
    options.push({ value: `type:${tp}`, label: `${getTypeName(t, tp)}${t('pet_build_edit_bloodline_suffix')}`, icon: tp });
  }
  if (family && family.forms.some((f) => f.formType === 'leader')) {
    options.push({ value: 'leader', label: t('pet_build_edit_bloodline_leader'), icon: null });
  }
  return options;
}

/** 家族是否拥有「契约的形状」特性（需显示咕噜球选择，对齐 Flutter pet.hasBallTypeTrait） */
function hasBallTypeTrait(family: PetFamily | null): boolean {
  return family != null && family.forms.some((f) => f.trait?.name === '契约的形状');
}

/**
 * 允许重复携带技能的家族（牵线木偶/帅帅魔偶；从 TeamEditPage.canDuplicateSkillsOf 复制，
 * 该函数未导出）。双套判断对齐 Flutter pet_provider：pokedexNo 主判（373/374，旧数据缺失
 * 兜底 family.id）+ 名字兜底（「牵线木偶」「帅帅魔偶」）。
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

/* 选精灵弹层：已抽为共享组件 components/petSelection/PetSelectionDialog.tsx（L2-011 组件复用） */

/** 精灵配置编辑页 */
export default function PetBuildEditPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const account = useAuthStore((s) => s.account);
  const [build, setBuild] = useState<PetBuild | null>(null);
  const [catalog, setCatalog] = useState<PetFamily[]>([]);
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  /** 术语表（技能描述里的 <desc_id> / <term_uid> 标记点击弹解释，含「传动」跳转按钮） */
  const [terms, setTerms] = useState<TermGlossaryEntry[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  /** 「使用已有配置」二级弹层开关（入口位于选精灵弹层工具行） */
  const [buildPickerOpen, setBuildPickerOpen] = useState(false);
  /** 独立配置列表（惰性读取：仅在二级弹层打开时读 petBuildStore，避免每帧读 localStorage） */
  const storedBuilds = useMemo(() => (buildPickerOpen ? loadBuilds() : []), [buildPickerOpen]);
  const [saving, setSaving] = useState(false);
  // 统一确认弹窗请求（ConfirmModal 形态，替代 window.confirm）
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  /** 公开/私有模式（新建默认私有；编辑已公开默认公开；对齐 Flutter _isSharedMode） */
  const [isSharedMode, setIsSharedMode] = useState(false);
  /** 技能槽（4 槽位，null=空位保留不补齐；对齐 Flutter _skillSlots） */
  const [slots, setSlots] = useState<Array<number | null>>(emptySlots);
  /** 技能选择浮窗开关 + 当前筛选 + 技能详情浮窗 */
  const [skillPanelOpen, setSkillPanelOpen] = useState(false);
  const [detailSkill, setDetailSkill] = useState<SkillEntry | null>(null);
  /** 自定义标签输入 */
  const [tagInput, setTagInput] = useState('');

  // 加载数据（图鉴序号+ 技能）
  useEffect(() => {
    Promise.all([loadPetCatalog(), loadSkillCatalog()])
      .then(([c, s]) => {
        setCatalog(c);
        setSkills(s);
      })
      .catch(() => {});
  }, []);

  // 加载术语表（技能描述富文本点击弹解释；失败降级为空 = 标记按纯文本渲染，不阻断编辑）
  useEffect(() => {
    loadTermGlossaryEntries()
      .then(setTerms)
      .catch(() => setTerms([]));
  }, []);

  /**
   * 草稿归属键（本次进入编辑页的会话标识）：
   * - 编辑已有配置（?buildId=X）→ 'X'
   * - 新建配置（?petId=Y）→ 'new:Y'
   * 取「入口参数」而非 build.id：新建配置的 id 由 createBuild() 每次挂载随机生成，
   * 用它当归属键会导致从传动模拟页返回时必然匹配不上、已编辑内容仍会丢。
   * 两者皆缺 → null（该次进入不参与草稿）。
   */
  const draftSessionKey = buildDraftSessionKey(params.get('buildId'), params.get('petId'));

  /**
   * 加载既有配置（编辑模式）或按 petId 新建配置。
   * 特例：由传动模拟页「返回{页面名}」回跳时（location.state.restoreDraft === true），
   * 若本地草稿归属键与本次入口参数一致，则优先还原未保存的编辑内容（第七轮拍板：不丢已编辑内容）。
   * 从配置列表正常进入（无该标记）一律读已保存版本 —— 草稿是未保存中间态，不污染正常编辑流。
   */
  useEffect(() => {
    const buildId = params.get('buildId');
    const petId = Number(params.get('petId'));
    // 1) 「返回」回跳：优先还原未保存草稿（归属键须与本次入口参数一致）
    const restoreDraft = Boolean((location.state as { restoreDraft?: boolean } | null)?.restoreDraft);
    const draft = restoreDraft ? loadBuildDraft() : null;
    const draftForSession = draft != null && draft.sessionKey === draftSessionKey ? draft : null;
    if (draftForSession) {
      const d = draftForSession.build;
      // 深拷贝：避免后续 patch/applySlots 直接改到草稿对象
      setBuild(JSON.parse(JSON.stringify(d)) as PetBuild);
      setIsSharedMode(draftForSession.isSharedMode);
      setSlots(padSlots(d.skills));
      return;
    }
    // 2) 正常加载
    if (buildId) {
      const found = loadBuilds().find((b) => b.id === buildId);
      if (found) {
        const copy = JSON.parse(JSON.stringify(found)) as PetBuild;
        setBuild(copy);
        setIsSharedMode(copy.isShared ?? false);
        setSlots(padSlots(copy.skills));
      }
      return;
    }
    if (petId && catalog.length > 0) {
      const f = catalog.find((c) => c.id === petId);
      if (f) {
        setBuild(createBuild(f.id, f.mainForm.petName, f.mainForm.primaryType));
        setSlots(emptySlots());
      }
    }
  }, [params, catalog, location.state, draftSessionKey]);

  /**
   * 编辑过程持续自动落盘（第七轮拍板）。
   * 编辑态全在 useState 内、页面卸载即丢，故每次改动都把当前整配置快照写进草稿，
   * 供上面的「返回」还原分支使用（不依赖跳转前一次性落盘，避免漏挂点）。
   * 空内容由 saveBuildDraft 内部处理（仅同归属键才清除，不误清其它会话草稿）。
   */
  useEffect(() => {
    if (!build || !draftSessionKey) return;
    saveBuildDraft({ sessionKey: draftSessionKey, build, isSharedMode, savedAt: Date.now() });
  }, [build, isSharedMode, draftSessionKey]);

  /** 当前家族 + 形态 */
  const family = useMemo(() => (build ? catalog.find((c) => c.id === build.petId) ?? null : null), [build, catalog]);
  const selectedForm: PetFormEntry | null = useMemo(() => {
    if (!family || !build) return null;
    return family.forms[build.formId ?? 0] ?? family.mainForm;
  }, [family, build]);

  /** 形态技能池（当前形态，含学习方式） */
  const skillPool = useMemo(() => {
    if (!selectedForm || skills.length === 0) return [];
    const skillMap = new Map(skills.map((s) => [s.id, s]));
    const pool: Array<{ skill: SkillEntry; method: string }> = [];
    for (const link of selectedForm.skills) {
      const skill = skillMap.get(link.skillId);
      if (skill) pool.push({ skill, method: link.learnMethod });
    }
    return pool;
  }, [selectedForm, skills]);

  const skillMap = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);

  /** 当前血脉的属性（type:x → x；leader/无 → null） */
  const bloodlineType: string | null = useMemo(() => {
    const bl = build?.bloodline ?? '';
    return bl.startsWith('type:') ? bl.slice(5) : null;
  }, [build?.bloodline]);

  const patch = (p: Partial<PetBuild>) => setBuild((b) => (b ? { ...b, ...p, updatedAt: Date.now() } : b));

  /** 同步槽位到 build.skills（保存前规整语义：非空紧凑到前，对齐 Flutter） */
  const applySlots = (next: Array<number | null>) => {
    setSlots(next);
    patch({ skills: next.filter((x): x is number => x != null) });
  };

  /**
   * 血脉调整规则（对齐 Flutter _onFormChanged/_showPetSelectionDialog）：
   * - 首领血脉：始终保留（只要精灵存在首领形态即可在任意普通形态携带）
   * - 系别血脉：若旧系别不在新形态属性集合中 → 回退到新形态主属性血脉
   * - 无血脉 → 回退到新形态主属性血脉
   */
  const fallbackBloodline = (curBloodline: string | null | undefined, form: PetFormEntry | null): string | null => {
    if (!form) return curBloodline ?? null;
    if (curBloodline === 'leader') return 'leader';
    const curType = curBloodline?.startsWith('type:') ? curBloodline.slice(5) : null;
    const formTypes = new Set([form.primaryType, form.secondaryType].filter((x): x is string => !!x));
    if (curType != null && formTypes.has(curType)) return curBloodline ?? null;
    return `type:${form.primaryType}`;
  };

  /** 切换精灵：保留 IV/性格/球类型/标签，清空技能，按新形态调血脉（对齐 Flutter） */
  const handlePickPet = (f: PetFamily) => {
    setBuild((b) => {
      if (!b) return createBuild(f.id, f.mainForm.petName, f.mainForm.primaryType);
      return {
        ...b,
        petId: f.id,
        petName: f.mainForm.petName,
        type: f.mainForm.primaryType,
        formId: 0,
        skills: [],
        bloodline: fallbackBloodline(b.bloodline, f.mainForm),
      };
    });
    setSlots(emptySlots());
    setDetailSkill(null);
    setSkillPanelOpen(false);
    setPickerOpen(false);
  };

  /**
   * 使用已有配置（整体载入精灵配置项）
   * 口径（2026-09-14）：整体载入 + 保存覆盖当前配置项。
   * - 载入范围 = 精灵配置项（精灵/形态/性格/个体值/血脉/咕噜球/技能）；
   *   配置标题、标签、公开/私有与广场关联（sharedBuildId）属当前配置身份，不随载入覆盖。
   * - 当前未选中精灵时以所选配置为模板新建（新 id），避免误覆盖来源配置。
   * - ⚠️ 属 Flutter 之外的增量：Flutter 配置页该入口为禁用 no-op（onUseExisting: () {}）。
   */
  const handleApplyBuild = (b: PetBuild) => {
    const src = JSON.parse(JSON.stringify(b)) as PetBuild;
    setBuild((cur) => {
      const base = cur ?? createBuild(src.petId, src.petName, src.type);
      return {
        ...base,
        petId: src.petId,
        petName: src.petName,
        type: src.type,
        formId: src.formId ?? 0,
        nature: src.nature,
        ivs: src.ivs ?? {},
        level: src.level,
        breakthroughStage: src.breakthroughStage,
        growthLevel: src.growthLevel,
        bloodline: src.bloodline ?? (src.type ? `type:${src.type}` : null),
        ballType: src.ballType ?? null,
        skills: src.skills ?? [],
        updatedAt: Date.now(),
      };
    });
    setSlots(padSlots(src.skills ?? []));
    setDetailSkill(null);
    setSkillPanelOpen(false);
    setBuildPickerOpen(false);
    setPickerOpen(false);
  };

  /** 切换形态：清空技能（新形态技能池不同），按新形态属性调血脉（对齐 Flutter _onFormChanged） */
  const handleFormChange = (v: string) => {
    const idx = parseInt(v, 10) || 0;
    const newForm = family?.forms[idx] ?? null;
    if (!newForm || !build) return;
    patch({
      formId: idx,
      skills: [],
      bloodline: fallbackBloodline(build.bloodline, newForm),
    });
    setSlots(emptySlots());
    setDetailSkill(null);
  };

  /** 血脉切换：自动移除不再可用的血脉技能（基础/技能石保留，血脉技能保留新属性匹配项；对齐 Flutter _onBloodlineChanged） */
  const handleBloodlineChange = (v: string) => {
    if (!build) return;
    // 游戏不存在「无血脉」：空值按形态首个系别兜底（2026-11-20 用户口径）
    const newBloodline = v || (build.type ? `type:${build.type}` : null);
    const newType = newBloodline?.startsWith('type:') ? newBloodline.slice(5) : null;
    const linkMap = new Map((selectedForm?.skills ?? []).map((l) => [l.skillId, l.learnMethod]));
    const kept: number[] = [];
    const removedNames: string[] = [];
    for (const id of slots) {
      if (id == null) continue;
      const method = linkMap.get(id);
      const skill = skillMap.get(id);
      const keep =
        method === 'level_up' || method === 'skill_stone'
          ? true
          : method === 'bloodline'
            ? newType != null && skill?.type === newType
            : false;
      if (keep) kept.push(id);
      else removedNames.push(skill?.name ?? `#${id}`);
    }
    patch({ bloodline: newBloodline, skills: kept });
    setSlots(padSlots(kept));
    if (removedNames.length > 0) {
      toast(t('pet_build_edit_bloodline_removed', { names: removedNames.join('、') }), 'info');
    }
  };

  /** IV chip 点击（原子操作：已选值再点取消；0→非0 检查 3 项上限；对齐 Flutter _onIvChipTapped） */
  const handleIvChip = (key: keyof NonNullable<PetBuild['ivs']>, v: number) => {
    if (!build) return;
    const ivs = build.ivs ?? {};
    const cur = ivs[key] ?? 0;
    if (cur === v * 6) {
      patch({ ivs: { ...ivs, [key]: 0 } });
      return;
    }
    if (cur === 0) {
      const selectedCount = Object.values(ivs).filter((x) => (x ?? 0) > 0).length;
      if (selectedCount >= IV_MAX_SELECTED) {
        toast(t('pet_build_edit_iv_max_error'), 'warning');
        return;
      }
    }
    patch({ ivs: { ...ivs, [key]: v * 6 } });
  };

  /** 性格加减属性变更（#20 共享组件消费；冲突自动换算在组件内完成）。
   * 加生命→IV autofill（生命/物防/魔防=60）依赖 ctx.changedPlus：仅用户改「加」且加属性为生命时触发
   * （X#20 autofill 行为保持现状；组件只产出性格名与变更方向） */
  const handleNatureChange = (nature: string, ctx: { changedPlus: boolean }) => {
    if (ctx.changedPlus && natureToStats(nature)?.[0] === 'hp') {
      patch({ nature, ivs: { hp: 60, defense: 60, magicDefense: 60 } });
    } else {
      patch({ nature });
    }
  };

  /** 技能池点击：未选→填补第一个空位；已选→取消（空位保留）；槽满→提示+仅展示详情（对齐 Flutter _onSkillPoolTapped）。
   * canDuplicate 精灵（牵线木偶/帅帅魔偶家族）：点击已选技能改为填补下一个空位（重复携带），非取消。 */
  const handleSkillPoolToggle = (skill: SkillEntry) => {
    if (!build) return;
    const canDuplicate = canDuplicateSkillsOf(family);
    const idx = slots.indexOf(skill.id);
    if (idx >= 0 && !canDuplicate) {
      const next = [...slots];
      next[idx] = null;
      applySlots(next);
    } else {
      const empty = slots.indexOf(null);
      if (empty < 0) {
        toast(t('pet_build_edit_slots_full'), 'warning');
        setDetailSkill(skill);
        return;
      }
      const next = [...slots];
      next[empty] = skill.id;
      applySlots(next);
    }
    setDetailSkill(skill);
  };

  /** 移除槽位技能（空位保留，不自动排列） */
  const handleRemoveSlot = (slotIndex: number) => {
    const next = [...slots];
    next[slotIndex] = null;
    applySlots(next);
  };

  /** 槽位拖拽排序（removeAt+insert 语义；桌面端 HTML5 DnD） */
  const handleReorderSlot = (from: number, to: number) => {
    if (from === to) return;
    const next = [...slots];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved ?? null);
    applySlots(next);
  };

  /** 4 技能槽（ADR-386 共享拖拽原语；空槽可作落点、不可起拖） */
  const skillSlotsRef = useRef<HTMLDivElement | null>(null);
  const buildSkillDrag = useSortableDrag({
    ids: BUILD_SKILL_KEYS,
    containerRef: skillSlotsRef,
    onReorder: handleReorderSlot,
    canDrag: (i) => slots[i] != null,
    activationAxis: 'x',
    touchLongPressMs: 300,
    commit: 'drop',
  });

  /** 自定义标签添加（去重 + 非空校验；对齐 Flutter TagEditor._addCustomTag） */
  const handleAddTag = () => {
    const tag = tagInput.trim();
    if (!tag || !build) return;
    setTagInput('');
    if ((build.tags ?? []).includes(tag)) return;
    patch({ tags: [...(build.tags ?? []), tag] });
  };

  /** 保存：私有仅应用版本地；公开 = 应用版本地 + 发布/更新到广场（登录门禁 + 快照契约）。
   * 失败语义对齐 Flutter：本地保存失败 → 提示并停留编辑页（内容不丢）；
   * 广场同步失败 → 「本地已保存，但广场同步失败」半成功提示。 */
  const handleSave = async () => {
    if (!build) {
      toast(t('pet_build_edit_select_pet_first'), 'warning');
      return;
    }
    if (isSharedMode && !account) {
      setConfirmReq({
        title: t('pet_build_edit_publish'),
        message: t('pet_build_edit_publish_need_login'),
        confirmText: t('common_go_login'),
        onConfirm: () => navigate('/login'),
      });
      return;
    }
    setSaving(true);
    try {
      // 标题：描述留空自动以「精灵名·形态名」为标题（对齐 Flutter 语义）
      const form = selectedForm;
      const formName = form?.formName ?? '';
      const effectiveName = build.description.trim() || (formName ? `${build.petName} · ${formName}` : build.petName);
      const finalBuild: PetBuild = { ...build, description: effectiveName, tags: build.tags ?? [], updatedAt: Date.now() };

      // 1. 保存到本地（取含有效标题的最终配置）
      const all = loadBuilds();
      saveBuild(all, finalBuild);
      // 1.5 ADR-186 v1.1：保存后自动跨端同步（fire-and-forget；失败不影响保存结果）
      void syncPetBuildsNow().catch(() => undefined);

      // 2. 公开模式：发布/更新到广场
      if (isSharedMode) {
        try {
          const petTypes = form ? [form.primaryType, form.secondaryType].filter((tp): tp is string => Boolean(tp)) : [build.type];
          // 发布快照 IV 加满（对齐 Flutter withMaxIvs：仅已加点项置 60，未加点保持 0；
          // 仅影响广场快照，本地存档保留 42/48 等真实值）
          const baseIvs = finalBuild.ivs ?? {};
          const buildForSharing: PetBuild = {
            ...finalBuild,
            ivs: Object.fromEntries(Object.entries(baseIvs).map(([k, v]) => [k, (v ?? 0) > 0 ? 60 : 0])),
          };
          const snapshot = await buildSnapshotJson(buildForSharing, petTypes);
          const tags = finalBuild.tags ?? [];
          const publishDesc = finalBuild.publishDescription?.trim() || null;

          if (finalBuild.sharedBuildId) {
            // 已有 sharedBuildId：更新到广场
            await socialApi.updatePetBuild(finalBuild.sharedBuildId, {
              title: effectiveName,
              description: publishDesc,
              buildSnapshotJson: snapshot,
              tags,
            });
          } else {
            // 新建发布到广场，成功后回写 sharedBuildId + isShared
            const res = await socialApi.createPetBuild({
              title: effectiveName,
              description: publishDesc,
              buildSnapshotJson: snapshot,
              tags,
              sourceBuildLocalId: finalBuild.id,
            });
            saveBuild(loadBuilds(), { ...finalBuild, isShared: true, sharedBuildId: res.id, publishTitle: effectiveName });
          }
          toast(finalBuild.sharedBuildId ? t('pet_build_edit_update_success') : t('pet_build_edit_publish_success'), 'success');
        } catch (err) {
          // 半成功：本地已保存，仅广场同步失败（对齐 Flutter「本地已保存，但广场同步失败：$errorMsg」带原因）
          const e = err as { response?: { data?: { message?: string } }; message?: string } | null;
          toast(t('pet_build_edit_save_local_sync_fail_reason', { msg: e?.response?.data?.message || e?.message || '' }), 'warning');
        }
      } else {
        toast(t('pet_build_edit_save_success'), 'success');
      }
      // 保存成功：内容已落正式存档，清除编辑草稿（避免下次从传动模拟页返回时用旧草稿覆盖已保存版本）
      clearBuildDraft();
      navigate('/builds');
    } catch {
      // 本地保存失败：停留编辑页，不丢内容（对齐 Flutter L769-771）
      toast(t('pet_build_edit_save_fail'), 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!build) {
    return (
      <div style={{ padding: spacing.xl, color: colors.textSecondary }}>
        {t('pet_build_edit_not_exist')}        <div style={{ marginTop: spacing.md }}>
          <Link to="/builds" style={{ color: colors.primary, textDecoration: 'none' }}>← {t('pet_build_edit_back')}</Link>
        </div>
      </div>
    );
  }

  const typeInfo = getTypeColor(build.type);
  /** 可选形态（排除首领形态：首领形态是战斗内临时进化，不能在配置阶段直接携带；对齐 Flutter _selectableForms） */
  const selectableFormEntries = family
    ? family.forms.map((f, i) => ({ form: f, index: i })).filter(({ form }) => form.formType !== 'leader')
    : [];
  const ivs = build.ivs ?? {};
  const ivSelectedCount = Object.values(ivs).filter((x) => (x ?? 0) > 0).length;
  const customTags = (build.tags ?? []).filter((tag) => !kPetBuildDefaultTags.includes(tag));
  /** 培养参数（缺省 = PVP 标准口径，真源 cultivationRules；PVE 验证规划器会整组代入） */
  const pvp = pvpCultivation();
  const cultivation = {
    level: build.level ?? pvp.level,
    stage: build.breakthroughStage ?? pvp.stage,
    growth: build.growthLevel ?? pvp.growth,
  };
  const setCultivationLevel = (v: number) => patch({ level: clampCultivationLevel(v) });
  const setCultivationStage = (v: number) => {
    const next = applyCultivationStage(v, cultivation.growth);
    patch({ breakthroughStage: next.stage, growthLevel: next.growth });
  };
  const setCultivationGrowth = (v: number) =>
    patch({ growthLevel: clampCultivationGrowth(v, cultivation.stage) });

  return (
    <div style={{ padding: spacing.xl }}>
      <Link to="/builds" data-testid="build_back" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
        {t('pet_build_edit_back')}
      </Link>

      <div data-testid="build_form" style={{ marginTop: spacing.md, maxWidth: 640 }}>
        {/* 公开/私有模式横幅（对齐 Flutter _buildModeBanner） */}
        <div
          data-testid="build_mode_banner"
          role="button"
          tabIndex={0}
          onClick={() => setIsSharedMode(!isSharedMode)}
          style={{
            padding: '10px 12px',
            borderRadius: borderRadius.r10,
            marginBottom: spacing.md,
            display: 'flex',
            alignItems: 'center',
            gap: spacing.sm,
            fontSize: 13,
            cursor: 'pointer',
            userSelect: 'none',
            background: isSharedMode ? 'rgba(237,111,33,0.1)' : colors.surfaceSecondary,
            border: `1px solid ${isSharedMode ? 'rgba(237,111,33,0.3)' : colors.border}`,
            color: isSharedMode ? '#ED6F21' : colors.textSecondary,
            fontWeight: 500,
          }}
        >
          <span>{isSharedMode ? '☁️' : '☁️'}</span>
          <span style={{ flex: 1 }}>{isSharedMode ? t('pet_build_edit_mode_shared') : t('pet_build_edit_mode_private')}</span>
          <span>⇄</span>
        </div>

        {/* 配置描述 + 投稿描述（公开模式展示在广场） */}
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('pet_build_edit_desc_label')}</div>
          <textarea
            data-testid="build_description"
            value={build.description}
            onChange={(e) => patch({ description: e.target.value })}
            placeholder={t('pet_build_edit_desc_placeholder')}
            rows={2}
            style={{
              width: '100%',
              padding: '10px 12px',
              borderRadius: borderRadius.r10,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              fontSize: 13,
              color: colors.text,
              outline: 'none',
              boxSizing: 'border-box',
              resize: 'vertical',
            }}
          />
          {isSharedMode && (
            <>
              <div style={{ fontSize: 12, color: colors.textSecondary, margin: '12px 0 4px' }}>{t('pet_build_edit_publish_desc_label')}</div>
              <textarea
                data-testid="build_publish_desc"
                value={build.publishDescription ?? ''}
                onChange={(e) => patch({ publishDescription: e.target.value })}
                placeholder={t('pet_build_edit_publish_desc_placeholder')}
                rows={2}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: borderRadius.r10,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  fontSize: 13,
                  color: colors.text,
                  outline: 'none',
                  boxSizing: 'border-box',
                  resize: 'vertical',
                }}
              />
            </>
          )}
        </HarmonyCard>

        {/* 精灵信息 + 行内编辑（对齐 Flutter TeamMemberEditor） */}
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          {/* 精灵槽（点击弹选精灵对话框，对齐 Flutter PetSlotCard） */}
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, marginBottom: spacing.md }}>
            <span
              role="button"
              tabIndex={0}
              onClick={() => setPickerOpen(true)}
              style={{ width: 56, height: 56, borderRadius: borderRadius.lg, background: typeInfo.background, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: typeInfo.color, fontSize: 24, fontWeight: 700, cursor: 'pointer', flexShrink: 0, overflow: 'hidden' }}
            >
              {family && selectedForm ? (
                <PetSpriteImage familyName={family.name} form={selectedForm} preferThumb fallbackBg={typeInfo.background} fallbackFg={typeInfo.color} />
              ) : (
                build.petName.charAt(0)
              )}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{build.petName}</div>
              <div style={{ fontSize: 12, color: colors.textSecondary, display: 'inline-flex', alignItems: 'center', gap: 4 }}><TypeIcon type={build.type} size={16} /><span>{getTypeName(t, build.type)}</span></div>
            </div>
            <span role="button" tabIndex={0} onClick={() => setPickerOpen(true)} style={{ fontSize: 12, color: colors.primary, cursor: 'pointer', flexShrink: 0 }}>
              {t('pet_build_edit_switch_pet')}
            </span>
          </div>

          {/* 形态切换（多形态精灵；排除首领形态） */}
          {family && selectableFormEntries.length > 1 && (
            <div style={{ marginBottom: spacing.md }}>
              <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('pet_build_edit_form')}</div>
              <Dropdown
                value={String(build.formId ?? 0)}
                options={selectableFormEntries.map(({ form, index }) => ({ value: String(index), label: form.formName ? `${form.petName}（${form.formName}）` : form.petName }))}
                onChange={handleFormChange}
                style={{ width: '100%' }}
              />
            </div>
          )}

          {/* 性格（#20 共享组件：名 chip + 加/减属性 popup + 冲突自动切换，对齐 Flutter team_member_editor） */}
          <div style={{ marginBottom: spacing.md }}>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('pet_build_edit_nature')}</div>
            <NatureStatSelector
              value={build.nature}
              ivs={ivs}
              notSelectedText={t('pet_build_edit_not_selected')}
              plusText={t('pet_build_edit_nature_plus')}
              minusText={t('pet_build_edit_nature_minus')}
              onChange={handleNatureChange}
            />
          </div>

          {/* 个体值（6 项 × 7/8/9/10，最多 3 项；对齐 Flutter IvSelector） */}
          <div style={{ marginBottom: spacing.md }}>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }} data-testid="build_iv_label">
              {t('pet_build_edit_iv_count', { selected: ivSelectedCount, max: IV_MAX_SELECTED })}
            </div>
            <div style={{ fontSize: 11, color: colors.textSecondary, marginBottom: 2 }}>{t('pet_build_edit_iv_hint')}</div>
            <div style={{ fontSize: 11, color: colors.warning, marginBottom: 8, opacity: 0.85 }}>{t('pet_build_edit_iv_share_hint')}</div>
            <div style={{ display: 'flex', gap: 12 }}>
              {IV_LAYOUT.map((column, ci) => (
                <div key={ci} style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {column.map(({ key, i18nKey }) => (
                    <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ width: 30, fontSize: 12, color: colors.text, flexShrink: 0 }}>{t(i18nKey)}</span>
                      {IV_OPTIONS.map((v) => {
                        const selected = (ivs[key] ?? 0) === v * 6;
                        return (
                          <span
                            key={v}
                            role="button"
                            tabIndex={0}
                            onClick={() => handleIvChip(key, v)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleIvChip(key, v); }
                            }}
                            style={{
                              padding: '3px 8px',
                              borderRadius: borderRadius.r6,
                              fontSize: 12,
                              cursor: 'pointer',
                              userSelect: 'none',
                              background: selected ? colors.primarySoft : 'transparent',
                              color: selected ? colors.primary : colors.text,
                              border: `1px solid ${selected ? colors.primary : colors.border}`,
                              fontWeight: selected ? 600 : 400,
                            }}
                          >
                            {v}
                          </span>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>

          {/* 培养参数（2026-10-26 · 公式 v2）：等级/星级/成长等级。
              PVE 验证规划器导入配置时整组代入，保证推荐窗口与面板值同源。 */}
          <div style={{ marginBottom: spacing.md }} data-testid="build_cultivation">
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>
              {t('pet_build_edit_cultivation')}
            </div>
            <CultivationBar
              level={cultivation.level}
              stage={cultivation.stage}
              growth={cultivation.growth}
              onLevel={setCultivationLevel}
              onStage={setCultivationStage}
              onGrowth={setCultivationGrowth}
              compact
            />
            <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 4 }}>
              {t('pet_build_edit_cultivation_hint')}
            </div>
          </div>

          {/* 血脉（对齐 Flutter：无 / 系别 / 首领化；下拉项挂 BloodlineIcon；切换自动移除不匹配血脉技能） */}
          <div style={{ marginBottom: spacing.md }}>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('pet_build_edit_bloodline')}</div>
            <BloodlineSelect
              value={build.bloodline ?? (build.type ? `type:${build.type}` : '')}
              options={bloodlineOptions(family, t)}
              onChange={handleBloodlineChange}
            />
          </div>

          {/* 咕噜球（仅「契约的形状」特性精灵，对齐 Flutter _buildBallSelector） */}
          {hasBallTypeTrait(family) && (
            <div style={{ marginBottom: spacing.md }}>
              <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('pet_build_edit_gulu_ball')}</div>
              <div style={{ fontSize: 11, color: colors.textSecondary, marginBottom: 6 }}>{t('pet_build_edit_gulu_ball_desc')}</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {PET_BALL_KEYS.map((key) => {
                  const selected = build.ballType === key;
                  return (
                    <span
                      key={key}
                      role="button"
                      tabIndex={0}
                      onClick={() => patch({ ballType: selected ? null : key })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); patch({ ballType: selected ? null : key }); }
                      }}
                      style={{
                        padding: '4px 12px',
                        borderRadius: borderRadius.round,
                        fontSize: 12,
                        cursor: 'pointer',
                        userSelect: 'none',
                        background: selected ? colors.primarySoft : colors.surface,
                        color: selected ? colors.primary : colors.text,
                        border: `1px solid ${selected ? colors.primary : colors.border}`,
                        fontWeight: selected ? 600 : 400,
                      }}
                    >
                      {ballLabelOf(t, key)}
                    </span>
                  );
                })}
              </div>
              {build.ballType && (
                <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 6 }}>
                  {ballLabelOf(t, build.ballType)}：{ballEffectOf(t, build.ballType)}
                </div>
              )}
            </div>
          )}

          {/* 技能（4 槽位卡片：空槽开浮窗 / 填充槽看详情 / 叉叉移除 / 拖拽排序；对齐 Flutter _buildSkillSection） */}
          <div>
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 6 }}>
              {t('pet_build_edit_skill')}（{build.skills.length}/4）
            </div>
            {/* 可重复携带提示行（对齐 Flutter team_member_editor:1293-1307 canDuplicateSkills info 行） */}
            {canDuplicateSkillsOf(family) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 8, fontSize: 12, color: colors.error }}>
                <span aria-hidden>ℹ️</span>
                <span>{t('editor_skill_dup_hint')}</span>
              </div>
            )}
            <div data-testid="build_skill_slots" ref={skillSlotsRef} style={{ display: 'flex', gap: 8 }}>
              {slots.map((id, i) => {
                const skill = id != null ? skillMap.get(id) ?? null : null;
                const dragBinding = buildSkillDrag.getItemBinding(BUILD_SKILL_KEYS[i]);
                if (!skill) {
                  return (
                    <span
                      key={i}
                      {...dragBinding}
                      role="button"
                      tabIndex={0}
                      data-testid={`skill_slot_empty_${i}`}
                      onClick={() => {
                        setDetailSkill(null);
                        setSkillPanelOpen(true);
                      }}
                      onKeyDown={(e) => {
                        dragBinding.onKeyDown(e);
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setDetailSkill(null);
                          setSkillPanelOpen(true);
                        }
                      }}
                      style={{
                        width: 72,
                        height: 84,
                        borderRadius: borderRadius.md,
                        border: `1px dashed ${colors.border}`,
                        outline:
                          buildSkillDrag.overIndex === i && buildSkillDrag.draggingId !== BUILD_SKILL_KEYS[i]
                            ? `2px solid ${colors.primary}`
                            : 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 20,
                        color: colors.textTertiary,
                        cursor: 'pointer',
                        userSelect: 'none',
                        flexShrink: 0,
                        boxSizing: 'border-box',
                      }}
                    >
                      +
                    </span>
                  );
                }
                return (
                  <div
                    key={i}
                    {...dragBinding}
                    role="button"
                    tabIndex={0}
                    onClick={() => setDetailSkill(skill)}
                    onKeyDown={(e) => {
                      dragBinding.onKeyDown(e);
                      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setDetailSkill(skill); }
                    }}
                    style={{
                      position: 'relative',
                      width: 72,
                      height: 84,
                      borderRadius: borderRadius.md,
                      border: `1px solid ${colors.border}`,
                      outline:
                        buildSkillDrag.overIndex === i && buildSkillDrag.draggingId !== BUILD_SKILL_KEYS[i]
                          ? `2px solid ${colors.primary}`
                          : 'none',
                      overflow: 'hidden',
                      cursor: 'pointer',
                      flexShrink: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      boxSizing: 'border-box',
                    }}
                  >
                    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', paddingTop: 4 }}>
                      <SkillIcon iconUrl={skillIconUrl(skill.name)} name={skill.name} size={36} showLabel={false} />
                    </div>
                    <div style={{ width: '100%', padding: '3px 2px', background: `${colors.primary}1f`, textAlign: 'center', boxSizing: 'border-box' }}>
                      <span style={{ fontSize: 10, fontWeight: 600, color: colors.text, display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{skill.name}</span>
                    </div>
                    {/* 叉叉移除（卡片内部右上角；点击不触发槽位详情） */}
                    <span
                      role="button"
                      tabIndex={-1}
                      aria-label={`${t('pet_build_detail_delete')} ${skill.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveSlot(i);
                      }}
                      style={{
                        position: 'absolute',
                        top: 2,
                        right: 2,
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        background: colors.textTertiary,
                        color: '#FFFFFF',
                        fontSize: 11,
                        lineHeight: '18px',
                        textAlign: 'center',
                        cursor: 'pointer',
                        userSelect: 'none',
                      }}
                    >
                      ✕
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </HarmonyCard>

        {/* 配置标签（默认 FilterChip + 自定义 #tag；对齐 Flutter TagEditor） */}
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('pet_build_edit_tags')}</div>
          <div data-testid="build_tags" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {kPetBuildDefaultTags.map((tag) => {
              const selected = (build.tags ?? []).includes(tag);
              return (
                <span
                  key={tag}
                  role="button"
                  tabIndex={0}
                  onClick={() =>
                    patch({ tags: selected ? (build.tags ?? []).filter((x) => x !== tag) : [...(build.tags ?? []), tag] })
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      patch({ tags: selected ? (build.tags ?? []).filter((x) => x !== tag) : [...(build.tags ?? []), tag] });
                    }
                  }}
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
            {/* 自定义标签（#tag，带删除叉） */}
            {customTags.map((tag) => (
              <span
                key={tag}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 10px', borderRadius: borderRadius.round, fontSize: 12, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.text }}
              >
                #{tag}
                <span
                  role="button"
                  tabIndex={0}
                  aria-label={`${t('pet_build_detail_delete')} ${tag}`}
                  onClick={() => patch({ tags: (build.tags ?? []).filter((x) => x !== tag) })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      patch({ tags: (build.tags ?? []).filter((x) => x !== tag) });
                    }
                  }}
                  style={{ fontSize: 11, lineHeight: 1, color: colors.textTertiary, cursor: 'pointer', userSelect: 'none' }}
                >
                  ✕
                </span>
              </span>
            ))}
          </div>
          {/* 自定义标签输入 + 添加 */}
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <input
              type="text"
              data-testid="build_tag_input"
              placeholder={t('pet_build_edit_tag_placeholder')}
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleAddTag();
              }}
              style={{ flex: 1, padding: '8px 12px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surface, fontSize: 12, color: colors.text, outline: 'none', boxSizing: 'border-box' }}
            />
            <button
              type="button"
              data-testid="build_tag_add"
              onClick={handleAddTag}
              style={{
                padding: '8px 16px',
                borderRadius: borderRadius.md,
                border: 'none',
                background: colors.primarySoft,
                color: colors.primary,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('pet_build_edit_tag_add')}
            </button>
          </div>
        </HarmonyCard>

        {/* 保存/发布 */}
        <button
          data-testid="build_save"
          onClick={handleSave}
          disabled={saving}
          style={{
            width: '100%',
            padding: '14px 0',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primary,
            color: '#FFFFFF',
            fontSize: 16,
            fontWeight: 600,
            cursor: saving ? 'default' : 'pointer',
            opacity: saving ? 0.6 : 1,
          }}
        >
          {saving ? t('pet_build_edit_saving') : isSharedMode ? (build.sharedBuildId ? t('pet_build_edit_update_publish') : t('pet_build_edit_publish')) : t('pet_build_edit_save')}
        </button>
      </div>

      {/* 选精灵弹层（共享组件，对齐 Flutter PetSelectionDialog；工具行含「使用已有配置」二级入口） */}
      <PetSelectionDialog
        open={pickerOpen}
        families={catalog}
        onPick={handlePickPet}
        onPickExistingBuild={() => setBuildPickerOpen(true)}
        onClose={() => setPickerOpen(false)}
        titleKey="pet_build_edit_picker_title"
        searchPlaceholderKey="pet_picker_search_placeholder"
        emptyKey="pet_build_edit_picker_empty"
        countKey="pet_build_edit_picker_count"
        clearTypesKey="pet_build_edit_picker_clear_types"
        countTestId="build_picker_count"
      />
      {/* 使用已有配置（独立配置列表，支持搜索 + 属性筛选；选中后整体载入当前编辑配置的精灵配置项） */}
      <BuildSelectionDialog
        open={buildPickerOpen}
        builds={storedBuilds}
        onSelect={handleApplyBuild}
        onClose={() => setBuildPickerOpen(false)}
        titleKey="team_edit_select_build"
        emptyKey="calculator_build_empty"
        searchPlaceholderKey="pet_picker_search_placeholder"
        clearTypesKey="pet_build_edit_picker_clear_types"
      />
      {/* 技能选择浮窗（关闭联动清除技能详情，对齐 Flutter _closeSkillPanel） */}
      {skillPanelOpen && build && (
        <SkillPoolSheet
          pool={skillPool}
          bloodlineType={bloodlineType}
          selectedIds={slots.filter((x): x is number => x != null)}
          onToggle={handleSkillPoolToggle}
          onClose={() => {
            setSkillPanelOpen(false);
            setDetailSkill(null);
          }}
        />
      )}
      {/* 技能详情浮窗（术语表 + 形态 id 传入：描述里的「传动」可点击弹解释并跳传动模拟页） */}
      {detailSkill && (
        <SkillDetailPopup
          skill={detailSkill}
          terms={terms}
          formId={selectedForm?.formId ?? null}
          // 跳转前兜底落一次草稿（持续落盘已覆盖，此处保证跳走瞬间的内容一定在草稿里）
          onBeforeNavigate={() => {
            if (build && draftSessionKey) {
              saveBuildDraft({ sessionKey: draftSessionKey, build, isSharedMode, savedAt: Date.now() });
            }
          }}
          onClose={() => setDetailSkill(null)}
        />
      )}

      {/* 统一确认弹窗（发布登录引导；对齐 confirm_dialog.dart 形态） */}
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
