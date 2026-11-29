/**
 * 战斗助手页（对齐 Flutter BattleAssistantPage · 网页版）
 *
 * 对齐 Flutter 三阶段流程（规范 §7.6）：
 * - Step 1 阵容选择：我方从本地队伍库（teamStore）选阵容；敌方 6 槽位按序填充，每槽通过 PetFormSelectionDialog 指定具体形态（不允许跳槽，空槽可点 +，后续槽位锁定）
 * - Step 2 分析结果：速度线鱼骨图（双方有选择即可预览，点击弹出实时计算弹窗）、敌方阵容战略画像卡（满 6 时匹配社区模板库）、首发建议文本卡、敌方性格 IV 推断卡（速度范围/可能性格 chips/IV 范围）
 * - Step 3 首发选择：双方各 6 个可点击头像，选中高亮，双方都选定后「开始对局」可进入对战
 *
 * 页面增强（对齐 Flutter 交互细节）：
 * - 顶栏「重置」按钮：清空我方阵容/敌方阵容/克制分析结果/首发选择
 * - 进入页面默认预选首个满编队伍（Flutter 预选当前出战阵容，Web 无出战阵容概念，退化为「首个满编队伍」，无满编队伍时保持空态）
 * - 分析按钮：分析完成后文案变「重新分析」
 * - 首发选择下方提示文本（对齐 Flutter 原文章）
 *
 * 分析内核：speedLineCore（SpeedLineAnalyzer + NatureIvInferencer 移植）
 * 开始对局：组装指定形态未选性格的双方快速进攻队伍，写 sessionStorage 跳转本地 AI 对战页（Rust WASM 结算）
 * 个体值说明：我方速度/六维消费队伍库槽位已存个体值（逐精灵）；槽位未设置个体值时（旧数据/缺省）按满个体值兜底
 *
 * ✅ 符合 L1-001（分析内核无 UI）、L1-003（UI 仅渲染）、L1-012（WASM 边界隔离）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Lock, Lightbulb } from 'lucide-react';
import { colors, spacing, typography, HarmonyCard, PetAvatar, Modal, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { familyFormById, loadPetCatalog, petAvatarUrl, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
import { loadTypeChart, type TypeChart } from '../data/typeChartCatalog';
import { loadTeams, type Team } from '../data/teamStore';
import { seedDataSource } from '../data/seedDataSource';
import { ASSISTANT_SNAP_KEY, ASSISTANT_SPEEDLINE_KEY } from '../data/aiBattleSeed';
import { MyPetTweakDialog, type MyPetTweakValue } from '../components/battle/MyPetTweakDialog';
import { initBattleWasm } from '../wasm/battleCore';
import { slotIvsToStats, toWasmPetForm } from '../core/teamToWasm';
import type { Stats } from '../wasm/damageCore';
import type { I18nText } from '../core/battleAdvice';
import {
  buildSpeedLineData,
  generateLeadSuggestion,
  type SpeedLineData,
} from '../core/speedLineCore';
import {
  makeTypeResolver,
  computeStarterProbabilityDistribution,
  type StarterPetSpec,
  type StarterSkillSpec,
} from '../core/starterSelector';
import { SpeedLineChart } from '../components/SpeedLineChart';
import { PetFormSelectionDialog } from '../components/PetFormSelectionDialog';
import { PlazaLineupPickerDialog, type PlazaSnapshotMember } from '../components/battle/PlazaLineupPickerDialog';

/** 槽位数量（对齐 Flutter 6v6） */
const SLOT_COUNT = 6;

/** 我方阵容条目（形态 + 性格 + 个体值 + 血脉 + 技能 + 咕噜球） */
interface MyEntry {
  form: PetFormEntry;
  natureName: string | null;
  /** 完整六维个体值（槽位 Partial ivs 已转换；缺省按满个体兜底） */
  ivs?: Stats;
  bloodline?: string | null;
  /** 配置技能 id（队伍库槽位已配；缺省时首发评分从形态技能池取攻击技能兜底） */
  skills?: number[];
  ballType?: string | null;
  /** 家族全形态（退化链构建源；DBT-ENGINE-008 退化链专项） */
  familyForms?: PetFormEntry[];
}

/** 步骤标题数字圆徽（对齐 Flutter battle_assistant_page L179-204：品牌色圆底白字 1/2/3） */
function StepBadge({ n }: { n: 1 | 2 | 3 }) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 20,
        height: 20,
        borderRadius: '50%',
        background: colors.primary,
        color: '#fff',
        fontSize: 12,
        fontWeight: 700,
        flexShrink: 0,
      }}
    >
      {n}
    </span>
  );
}

/** 战斗助手（网页版） */
export default function BattleAssistantPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();

  const [catalog, setCatalog] = useState<PetFamily[]>([]);
  const [skillMap, setSkillMap] = useState<Map<number, SkillEntry>>(new Map());
  const [chart, setChart] = useState<TypeChart | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  /** 共鸣魔法 item_id → 展示名（已选阵容卡显示魔法名，对齐 Flutter team.resonanceMagic.name） */
  const [magicNameById, setMagicNameById] = useState<Record<number, string>>({});
  // 敌方 6 槽位（具体形态）
  const [enemySlots, setEnemySlots] = useState<(PetFormEntry | null)[]>(Array(SLOT_COUNT).fill(null));
  const [engineReady, setEngineReady] = useState(false);

  // 分析结果
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<SpeedLineData | null>(null);
  const [leadSuggestion, setLeadSuggestion] = useState<string>('');

  // 首发选择
  const [myLeadIdx, setMyLeadIdx] = useState<number | null>(null);
  const [enemyLeadIdx, setEnemyLeadIdx] = useState<number | null>(null);

  // 弹窗
  const [teamPickerOpen, setTeamPickerOpen] = useState(false);
  const [plazaPickerOpen, setPlazaPickerOpen] = useState(false);
  const [speedSheetOpen, setSpeedSheetOpen] = useState(false);
  const [speedSheetData, setSpeedSheetData] = useState<SpeedLineData | null>(null);
  const [formPickerSlot, setFormPickerSlot] = useState<number | null>(null);

  // 敌方阵容战略画像（满 6 时自动匹配社区模板库收录）

  // 加载图鉴/技能/我的队伍 + 初始化 WASM
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [pets, skillList, typeChart] = await Promise.all([loadPetCatalog(), loadSkillCatalog(), loadTypeChart()]);
        if (cancelled) return;
        setCatalog(pets);
        setSkillMap(new Map(skillList.map((s) => [s.id, s])));
        setChart(typeChart);
        const loadedTeams = loadTeams();
        setTeams(loadedTeams);
        // 共鸣魔法展示名（已选阵容卡；加载失败静默，降级「已配置」文案）
        try {
          const magics = await seedDataSource.loadResonanceMagics();
          if (!cancelled) {
            const names: Record<number, string> = {};
            for (const m of magics.resonance_magics ?? []) names[m.item_id] = m.name;
            setMagicNameById(names);
          }
        } catch {
          // 忽略：展示名缺失时保持「已配置」降级
        }
        // 默认预选：首个满编队伍（Flutter 预选当前出战阵容；Web 无出战阵容概念，退化为首个满编队伍）
        const firstFull = loadedTeams.find((t) => t.slots.filter((s) => s.pet).length === SLOT_COUNT);
        if (firstFull) setSelectedTeamId(firstFull.id);
        const ok = await initBattleWasm();
        if (!cancelled) setEngineReady(ok);
      } catch {
        // 加载失败保持空
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const byId = useMemo(() => new Map(catalog.map((f) => [f.id, f])), [catalog]);
  const selectedTeam = useMemo(() => teams.find((t) => t.id === selectedTeamId) ?? null, [teams, selectedTeamId]);

  // ── ADR-073 批5：我方单精灵微调（槽位下标 → 覆盖值；仅作用于本次对局快照，不回写队伍库） ──
  const [tweaks, setTweaks] = useState<Record<number, MyPetTweakValue>>({});
  const [tweakSlotIdx, setTweakSlotIdx] = useState<number | null>(null);

  /** 我方阵容条目（队伍库填充槽位 主形态+ 性格 + 逐精灵个体值转换；微调覆盖优先） */
  const myEntries = useMemo<MyEntry[]>(() => {
    if (!selectedTeam) return [];
    return selectedTeam.slots
      .map((slot, i): MyEntry | null => {
        const pet = slot.pet;
        if (!pet) return null;
        const family = byId.get(pet.familyId);
        if (!family) return null;
        // 槽位实际形态（formId 缺省/未命中回退主形态；此前固定 mainForm 忽略玩家
        // 选中的非主形态，速度线/AI 模拟全链串形态——2026-09-21 修复）
        const tw = tweaks[i];
        return {
          form: familyFormById(family, pet.formId),
          natureName: tw ? tw.natureName : pet.nature,
          // 微调未配置个体值 = 保持「未配置 → 满个体」引擎语义（undefined 透传）
          ivs: tw ? (tw.ivs ? slotIvsToStats(tw.ivs) : undefined) : pet.ivs ? slotIvsToStats(pet.ivs) : undefined,
          bloodline: tw ? tw.bloodline : pet.bloodline,
          skills: tw ? (tw.skills.length > 0 ? tw.skills : undefined) : pet.skills?.length ? pet.skills : undefined,
          // 退化链构建源（家族全形态；DBT-ENGINE-008 退化链专项）
          familyForms: family.forms,
        };
      })
      .filter((e): e is MyEntry => Boolean(e));
  }, [selectedTeam, byId, tweaks]);

  /** 保存微调（弹窗回调：落 overrides + 清旧分析，分析链随新配置重算） */
  const onSaveTweak = (idx: number, v: MyPetTweakValue) => {
    setTweaks((prev) => ({ ...prev, [idx]: v }));
    setTweakSlotIdx(null);
    setAnalysis(null);
    setLeadSuggestion('');
    setMyLeadIdx(null);
  };

  const enemyForms = useMemo(() => enemySlots.filter((f): f is PetFormEntry => Boolean(f)), [enemySlots]);

  // ── 首发选择器（对齐 Flutter _analyzeStarters：StarterSelector 多维伤害矩阵 + softmax 分布）──

  /** 技能 id 列表 -> 我方首发技能规格（缺失/缺省时从形态技能池取攻击技能兜底） */
  const toStarterSkillSpecs = (ids: number[] | undefined, form: PetFormEntry): StarterSkillSpec[] => {
    const picked = ids && ids.length > 0 ? ids : form.skills.map((l) => l.skillId);
    return picked
      .map((id) => skillMap.get(id))
      .filter((s): s is SkillEntry => Boolean(s))
      .slice(0, 4)
      .map((s) => ({ skillType: s.type, power: s.power ?? 0, category: s.category }));
  };

  /** 形态选择首发精灵规格（六维使用种族值，对齐 Flutter _buildPetSpecs） */
  const toStarterPetSpec = (form: PetFormEntry, skills: StarterSkillSpec[]): StarterPetSpec => {
    const st = form.baseStats;
    return {
      id: String(form.formId),
      name: form.petName,
      speed: st.speed,
      attack: st.attack,
      magicAttack: st.magicAttack,
      defense: st.defense,
      magicDefense: st.magicDefense,
      maxHp: st.hp,
      type1: form.primaryType,
      type2: form.secondaryType,
      skills,
    };
  };

  /** 我方首发 PetSpec（配置技能优先，缺省取形态攻击技能池） */
  const myStarterSpecs = useMemo<StarterPetSpec[]>(
    () => myEntries.map((e) => toStarterPetSpec(e.form, toStarterSkillSpecs(e.skills, e.form))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [myEntries, skillMap],
  );

  /** 敌方首发 PetSpec（技能未知，多形态技能池攻击技能前 4，对齐 Flutter _buildEnemyPetSpecs） */
  const enemyStarterSpecs = useMemo<StarterPetSpec[]>(
    () => enemyForms.map((form) => toStarterPetSpec(form, toStarterSkillSpecs(undefined, form))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enemyForms, skillMap],
  );

  /**
   * 首发建议文本（StarterSelector 多维伤害矩阵评分 + softmax 概率分布）
   * 对齐 Flutter _analyzeStarters：我方视角算推荐，敌方视角预测敌方首发；
   * 同名多形态合并概率（展示层以精灵名为唯一键）。失败（无克制表/空阵容）返回 null，走速度线兜底
   */
  const computeLeadSuggestionText = (): string | null => {
    if (!chart) return null;
    if (myStarterSpecs.length === 0 || enemyStarterSpecs.length === 0) return null;

    const resolver = makeTypeResolver(chart);
    const myProbs = computeStarterProbabilityDistribution(myStarterSpecs, enemyStarterSpecs, resolver);
    const enemyProbs = computeStarterProbabilityDistribution(enemyStarterSpecs, myStarterSpecs, resolver);
    if (myProbs.size === 0 || enemyProbs.size === 0) return null;

    const mergeByName = (specs: StarterPetSpec[], probs: Map<string, number>) => {
      const nameProbs = new Map<string, number>();
      for (const spec of specs) {
        const p = probs.get(spec.id) ?? 0;
        nameProbs.set(spec.name, (nameProbs.get(spec.name) ?? 0) + p);
      }
      return [...nameProbs.entries()].sort((a, b) => b[1] - a[1]);
    };

    const mySorted = mergeByName(myStarterSpecs, myProbs);
    const enemySorted = mergeByName(enemyStarterSpecs, enemyProbs);
    if (mySorted.length === 0 || enemySorted.length === 0) return null;

    const pct = (p: number) => `${Math.round(p * 100)}%`;
    const lines: string[] = [t('assistant_lead_mine', { name: mySorted[0][0], pct: pct(mySorted[0][1]) })];
    if (mySorted.length > 1) {
      const alts = mySorted.slice(1, 3).map(([n, p]) => `${n}：${pct(p)}`).join('、');
      lines.push(t('assistant_lead_alts', { alts }));
    }
    lines.push(t('assistant_lead_enemy', { name: enemySorted[0][0], pct: pct(enemySorted[0][1]) }));
    lines.push('');
    lines.push(t('assistant_lead_scoring'));
    return lines.join('\n');
  };

  /** 首个空槽（不允许跳槽：后续槽位锁定） */
  const firstEmptySlot = useMemo(() => enemySlots.findIndex((s) => !s), [enemySlots]);

  /** 双方均满 6 只才能开始对局；战斗引擎未就绪时暂无法开始（对齐 Flutter：满 6 才可进入对战） */
  const teamsFull = myEntries.length === SLOT_COUNT && enemySlots.every(Boolean);

  /** 双方有选择即可预览速度线（对齐 Flutter hasSelection，无需先分析） */
  const hasSelection = selectedTeam !== null && enemyForms.length > 0;

  const canAnalyze = teamsFull;
  const canStartBattle = teamsFull && myLeadIdx !== null && enemyLeadIdx !== null && engineReady;

  /** 执行分析（速度线 + 首发建议 + 敌方性格 IV 推断） */
  const analyze = () => {
    if (!canAnalyze) return;
    setIsAnalyzing(true);
    setTimeout(() => {
      const data = buildSpeedLineData(myEntries, enemyForms);
      setAnalysis(data);
      // 首发建议：StarterSelector 多维伤害矩阵（Phase C 升级）；失败回退速度线判定
      const renderI18nText = (a: I18nText) => t(a.key, a.params);
      setLeadSuggestion(computeLeadSuggestionText() ?? renderI18nText(generateLeadSuggestion(data.myPoints, data.enemyRanges)));
      setMyLeadIdx(null);
      setEnemyLeadIdx(null);
      setIsAnalyzing(false);
    }, 50);
  };

  /** 打开速度线弹窗：实时计算（不依赖分析结果，允许分析前预览，对齐 Flutter _showSpeedLineChart） */
  const openSpeedSheet = () => {
    if (!hasSelection) return;
    setSpeedSheetData(buildSpeedLineData(myEntries, enemyForms));
    setSpeedSheetOpen(true);
  };

  /** 敌方槽位点击处理 */
  const openEnemySlot = (idx: number) => {
    // 只允许编辑首个空槽或已填充槽（不允许跳槽）
    if (!enemySlots[idx] && idx !== firstEmptySlot) return;
    setFormPickerSlot(idx);
  };

  const onPickForm = (form: PetFormEntry) => {
    if (formPickerSlot == null) return;
    setEnemySlots((prev) => {
      const next = [...prev];
      next[formPickerSlot] = form;
      return next;
    });
    setFormPickerSlot(null);
    // 阵容变更后清除旧分析
    setAnalysis(null);
    setLeadSuggestion('');
  };

  /**
   * 广场阵容导入（敌方 6 槽一键填充；C 类新功能，用户 2026-09-21 拍板）。
   * 成员按 (pet_name, form_name) form 级反查图鉴（CORR-RECOG-003：同名不同形态
   * 禁止按名字折叠）；form_name 缺省 = 发布侧默认形态省略键契约 → 回退主形态。
   * 图鉴未收录的成员跳过（toast 提示实际导入数），槽序即快照成员序。
   */
  const onPickPlazaMembers = (members: PlazaSnapshotMember[], title: string) => {
    const next: (PetFormEntry | null)[] = Array(SLOT_COUNT).fill(null);
    let filled = 0;
    for (const member of members) {
      if (filled >= SLOT_COUNT) break;
      const family = catalog.find((f) => f.name === member.pet_name);
      if (!family) continue;
      const form = member.form_name
        ? family.forms.find((f) => f.formName === member.form_name) ?? family.mainForm
        : family.mainForm;
      next[filled++] = form;
    }
    setEnemySlots(next);
    setPlazaPickerOpen(false);
    // 阵容变更后清除旧分析与敌方首发选择（对齐 removeEnemySlot 口径）
    setEnemyLeadIdx(null);
    setAnalysis(null);
    setLeadSuggestion('');
    if (filled === 0) {
      toast(t('battle_assistant_plaza_import_zero', { name: title }), 'warning');
    } else if (filled < members.length) {
      toast(t('battle_assistant_plaza_import_partial', { filled, total: members.length }), 'info');
    }
  };

  /** 清除敌方槽位（对齐 Flutter _clearEnemyForm：清除任意已填充槽并前移补位；
   *  同时清空敌方首发选择，与 Flutter _enemyLeadIndex = null 一致） */
  const removeEnemySlot = (idx: number) => {
    setEnemySlots((prev) => {
      if (!prev[idx]) return prev;
      // 前移补位：被清槽之后的已填充槽整体左移，保持按序填充
      const next = [...prev];
      for (let i = idx; i < next.length - 1; i++) next[i] = next[i + 1];
      next[next.length - 1] = null;
      return next;
    });
    setEnemyLeadIdx(null);
    setAnalysis(null);
    setLeadSuggestion('');
  };

  /** 长按已填充槽位清除（对齐 Flutter GestureDetector onLongPress ≈500ms，保留肌肉记忆） */
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFiredRef = useRef(false);
  const startSlotLongPress = (idx: number) => {
    longPressFiredRef.current = false;
    longPressTimerRef.current = setTimeout(() => {
      longPressFiredRef.current = true;
      removeEnemySlot(idx);
    }, 500);
  };
  const cancelSlotLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };
  // 卸载时清理长按定时器
  useEffect(() => {
    return () => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    };
  }, []);

  /** 选择队伍（从队伍库；换队清微调覆盖——覆盖键按旧队槽位，跨队保留会串精灵） */
  const onPickTeam = (team: Team) => {
    setSelectedTeamId(team.id);
    setTeamPickerOpen(false);
    setTweaks({});
    setAnalysis(null);
    setLeadSuggestion('');
    setMyLeadIdx(null);
  };

  /** 重置全部状态（对齐 Flutter _onReset：清空我方阵容/敌方阵容/克制分析结果/首发选择） */
  const resetAll = () => {
    setSelectedTeamId(null);
    setEnemySlots(Array(SLOT_COUNT).fill(null));
    setTweaks({});
    setAnalysis(null);
    setLeadSuggestion('');
    setMyLeadIdx(null);
    setEnemyLeadIdx(null);
  };

  /**
   * 开始对局：组装双方快照（按首发重排），写 sessionStorage 跳转「手动双方对局页」
   *
   * 对齐 Flutter 战斗助手（assistant_sim）语义：对局为「手动操作 + AI 军师给建议」，
   * 复用左右互搏页（/self-combat?assistant=1，battle_step_both 双方手动结算），
   * 而非 AI 对战页（/ai-battle/battle，玩家vs MCTS AI——那是匹配对战的模式）
   */
  const startBattle = () => {
    if (!canStartBattle) return;
    const myPets = myEntries.map((e) => toWasmPetForm(e.form, e.natureName, skillMap, e.ivs, e.bloodline, e.skills, e.ballType, e.familyForms));
    const enemyPets = enemyForms.map((f) => {
      // 敌方槽位只存形态：经图鉴编号回查家族全形态构建退化链
      const familyForms = byId.get(f.pokedexNo)?.forms;
      return toWasmPetForm(f, null, skillMap, undefined, null, undefined, null, familyForms);
    });
    const reorder = <T,>(arr: T[], lead: number): T[] => {
      if (lead <= 0) return [...arr];
      return [arr[lead], ...arr.slice(0, lead), ...arr.slice(lead + 1)];
    };
    const snap = {
      my: { pets: reorder(myPets, myLeadIdx ?? 0) },
      enemy: { pets: reorder(enemyPets, enemyLeadIdx ?? 0) },
    };
    sessionStorage.setItem(ASSISTANT_SNAP_KEY, JSON.stringify(snap));
    // ADR-073 D6：速度线 sidecar（按首发重排后的形态身份；SelfCombatPage 按 formId 反查图鉴，
    // 禁止按精灵名猜形态）。不向引擎快照注入额外字段（serde 契约零改动）。
    const speedPayload = {
      my: reorder(myEntries, myLeadIdx ?? 0).map((e) => ({ formId: e.form.formId, natureName: e.natureName, ivs: e.ivs })),
      enemyFormIds: reorder([...enemyForms], enemyLeadIdx ?? 0).map((f) => f.formId),
    };
    sessionStorage.setItem(ASSISTANT_SPEEDLINE_KEY, JSON.stringify(speedPayload));
    navigate('/self-combat?assistant=1');
  };

  /** 速度线摘要（对齐 Flutter _speedLineSummary：我方最快速度） */
  const speedLineSummary = (data: SpeedLineData): string => {
    if (!data.myPoints.length) return '';
    const fastest = data.myPoints.reduce((a, b) => (a.speed > b.speed ? a : b));
    return t('assistant_speed_summary', { speed: fastest.speed });
  };

  // ───────────────── 渲染 ─────────────────
  return (
    <div style={{ padding: spacing.xl }}>
      {/* 标题 + 重置按钮（对齐 Flutter AppBar actions） */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.lg }}>
        <h1 data-testid="assistant_title" style={{ ...typography.h2, color: colors.text }}>{t('battle_assistant_title')}</h1>
        <button
          data-testid="assistant_reset"
          onClick={resetAll}
          style={{
            padding: '6px 14px',
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.borderStrong}`,
            background: colors.surface,
            color: colors.text,
            cursor: 'pointer',
            fontSize: 13,
          }}
        >
          {t('battle_assistant_reset')}
        </button>
      </div>

      {/* Step 1: 我方阵容选择（队伍库） */}
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div data-testid="my_team" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.sm }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, fontWeight: 600, color: colors.text }}>
            <StepBadge n={1} />
            {t('battle_assistant_step1_title')}
          </span>
          <button
            data-testid="pick_team"
            onClick={() => setTeamPickerOpen(true)}
            style={{
              padding: '8px 14px',
              borderRadius: borderRadius.md,
              border: 'none',
              background: colors.primary,
              color: '#fff',
              cursor: 'pointer',
              fontWeight: 600,
              fontSize: 13,
            }}
          >
            {selectedTeam ? t('battle_assistant_change_team') : t('battle_assistant_select_my_team')}
          </button>
        </div>
        {selectedTeam ? (
          <div>
            <div data-testid="my_team_name" style={{ fontSize: 13, color: colors.textSecondary, marginBottom: spacing.sm }}>
              {t('battle_assistant_team_count', { name: selectedTeam.name, count: myEntries.length })}
              {/* 已选阵容卡共鸣魔法名（对齐 Flutter battle_assistant_page L252-255：显示 team.resonanceMagic.name） */}
              {selectedTeam.magicId != null && (
                <span data-testid="my_team_magic_name" style={{ marginLeft: 8, color: colors.primary }}>
                  {t('battle_assistant_magic_prefix', { name: magicNameById[selectedTeam.magicId] ?? t('battle_assistant_magic_configured') })}
                </span>
              )}
            </div>
            <div data-testid="my_team_slots" style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap' }}>
              {Array.from({ length: SLOT_COUNT }).map((_, i) => {
                const entry = myEntries[i];
                return (
                  <div
                    key={i}
                    data-testid={`my_team_slot_${i}`}
                    style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, width: 76 }}
                  >
                    <PetAvatar src={entry?.form ? (petAvatarUrl(entry.form.petName, entry.form) ?? undefined) : undefined} name={entry?.form.petName ?? '-'} size={52} />
                    <span style={{ fontSize: 11, color: entry ? colors.text : colors.textTertiary, textAlign: 'center' }}>
                      {entry ? entry.form.petName : ''}
                    </span>
                    {entry && (
                      <span style={{ fontSize: 10, color: colors.textSecondary, textAlign: 'center' }}>
                        {entry.natureName ? entry.natureName.split(' ')[0] : t('battle_assistant_nature_fallback')}
                      </span>
                    )}
                    {/* ADR-073 批5：单精灵微调入口（仅我方；覆盖仅作用本次对局快照） */}
                    {entry && (
                      <button
                        data-testid={`my_team_tweak_${i}`}
                        onClick={() => setTweakSlotIdx(i)}
                        style={{
                          padding: '1px 8px',
                          borderRadius: borderRadius.r6,
                          border: `1px solid ${tweaks[i] ? colors.primary : colors.border}`,
                          background: tweaks[i] ? colors.primarySoft : colors.surface,
                          color: tweaks[i] ? colors.primary : colors.textTertiary,
                          fontSize: 10,
                          cursor: 'pointer',
                        }}
                      >
                        {t('battle_assistant_tweak_open')}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div data-testid="my_team_empty" style={{ fontSize: 13, color: colors.textTertiary }}>
            {t('battle_assistant_select_team_hint')}
          </div>
        )}
      </HarmonyCard>

      {/* Step 2: 敌方阵容选择（6 槽位 + 形态） */}
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div data-testid="enemy_team" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
          <StepBadge n={2} />
          {t('battle_assistant_step2_title')}
          <span style={{ flex: 1 }} />
          <button
            data-testid="plaza_import_button"
            onClick={() => setPlazaPickerOpen(true)}
            style={{
              padding: '6px 12px',
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.primary}`,
              background: colors.primarySoft,
              color: colors.primary,
              cursor: 'pointer',
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            {t('battle_assistant_plaza_import')}
          </button>
        </div>
        <div data-testid="enemy_slots" style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap' }}>
          {Array.from({ length: SLOT_COUNT }).map((_, i) => {
            const form = enemySlots[i];
            const isLocked = !form && i !== firstEmptySlot;
            return (
              <div key={i} data-testid={`enemy_slot_${i}`} style={{ width: 96 }}>
                {form ? (
                  <div style={{ position: 'relative', width: '100%' }}>
                    <button
                      data-testid="enemy_slot_filled"
                      onClick={() => {
                        // 长按刚触发过清除则吞掉本次 click（防止清除后立即弹选择）
                        if (longPressFiredRef.current) {
                          longPressFiredRef.current = false;
                          return;
                        }
                        openEnemySlot(i);
                      }}
                      onPointerDown={() => startSlotLongPress(i)}
                      onPointerUp={cancelSlotLongPress}
                      onPointerLeave={cancelSlotLongPress}
                      onContextMenu={(e) => e.preventDefault()}
                      title={t('battle_assistant_slot_reselect_hint')}
                      style={{
                        width: '100%',
                        padding: 8,
                        borderRadius: borderRadius.r10,
                        // 已填槽品牌色 1.5px 边（对齐 Flutter battle_assistant_page L451-457）
                        border: `1.5px solid ${colors.primary}`,
                        background: colors.surfaceSecondaryStrong,
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      <PetAvatar src={petAvatarUrl(form.petName, form) ?? undefined} name={form.petName} size={44} />
                      <span style={{ fontSize: 12, color: colors.text, fontWeight: 600, textAlign: 'center' }}>
                        {form.petName}
                      </span>
                      <span style={{ fontSize: 10, color: colors.textTertiary, textAlign: 'center' }}>
                        {form.formName || form.formType}
                      </span>
                    </button>
                    <button
                      data-testid="enemy_slot_remove"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeEnemySlot(i);
                      }}
                      aria-label={t('battle_assistant_remove_slot')}
                      style={{
                        position: 'absolute',
                        top: 4,
                        right: 4,
                        // 清除×灰色 16px（对齐 Flutter battle_assistant_page L496-498；原红色 20px 圆底）
                        width: 16,
                        height: 16,
                        borderRadius: '50%',
                        border: 'none',
                        background: 'transparent',
                        color: colors.textTertiary,
                        fontSize: 13,
                        lineHeight: 1,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 0,
                      }}
                    >
                      ×
                    </button>
                  </div>
                ) : isLocked ? (
                  <div
                    data-testid="enemy_slot_locked"
                    style={{ width: '100%', padding: 8, borderRadius: borderRadius.r10, border: `1px dashed ${colors.border}`, background: colors.surface, textAlign: 'center', color: colors.textTertiary, fontSize: 13 }}
                  >
                    <Lock size={16} />
                  </div>
                ) : (
                  <button
                    data-testid="enemy_slot_empty"
                    onClick={() => openEnemySlot(i)}
                    style={{
                      width: '100%',
                      padding: 8,
                      borderRadius: borderRadius.r10,
                      border: `1px dashed ${colors.borderStrong}`,
                      background: colors.surface,
                      cursor: 'pointer',
                      textAlign: 'center',
                      color: colors.textTertiary,
                      fontSize: 13,
                    }}
                  >
                    {t('battle_assistant_slot_pick')}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </HarmonyCard>

      {/* 速度线行（双方有选择即显示，分析前可预览；对齐 Flutter _buildSpeedLineRow） */}
      {hasSelection && (
        <HarmonyCard style={{ marginBottom: spacing.md, cursor: 'pointer' }} onClick={openSpeedSheet}>
          <div data-testid="speed_line_row" style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, padding: '4px 0' }}>
            <span style={{ fontSize: 15, color: colors.primary }}></span>
            <span style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>{t('battle_assistant_speed_line')}</span>
            <span style={{ flex: 1 }} />
            <span style={{ fontSize: 12, color: colors.textSecondary }}>
              {analysis ? speedLineSummary(analysis) : t('battle_assistant_speed_click_to_view')}
            </span>
            <span style={{ fontSize: 14, color: colors.textTertiary }}></span>
          </div>
        </HarmonyCard>
      )}


      {/* 分析按钮（分析后变「重新分析」，对齐 Flutter _buildAnalyzeButton） */}
      <button
        data-testid="analyze_button"
        onClick={analyze}
        disabled={!canAnalyze}
        style={{
          width: '100%',
          padding: '12px 0',
          borderRadius: borderRadius.r10,
          border: 'none',
          background: canAnalyze ? colors.primary : colors.borderStrong,
          color: '#fff',
          cursor: canAnalyze ? 'pointer' : 'not-allowed',
          fontWeight: 600,
          fontSize: 15,
          opacity: canAnalyze ? 1 : 0.6,
        }}
      >
        {isAnalyzing ? t('battle_assistant_analyzing') : analysis ? t('battle_assistant_reanalyze') : t('battle_assistant_start_analyze')}
      </button>

      {/* 分析结果（分析完成后显示；对齐 Flutter _buildAnalysisResults） */}
      {analysis && (
        <div style={{ marginTop: spacing.lg }}>
          {/* 首发建议（纯文本卡，不可交互） */}
          <HarmonyCard style={{ marginBottom: spacing.md }}>
            <div data-testid="lead_suggestion" style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
              <span style={{ display: 'flex', color: colors.primary }}><Lightbulb size={15} /></span>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: colors.text, marginBottom: 4 }}>{t('battle_assistant_lead_suggestion')}</div>
                <div style={{ fontSize: 13, color: colors.text, lineHeight: 1.6, whiteSpace: 'pre-line' }}>{leadSuggestion}</div>
              </div>
            </div>
          </HarmonyCard>

          {/* 敌方性格 IV 推断（2026-10-04 用户口径：敌方零预设走反推，开局无任何敌方实测信息，
              推断无意义 → Step2 分析页不再渲染此卡；inferNatureIv 计算链保留，
              触发条件 = 后续对局中接记录观测（revealed / 先后手速度收窄）后再启用） */}
        </div>
      )}

      {/* Step 3: 首发选择 + 开始对局（对齐 Flutter _buildLeadSelectionStart） */}
      {analysis && (
        <HarmonyCard style={{ marginTop: spacing.lg }}>
          <div data-testid="lead_selection" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>
            <StepBadge n={3} />
            {t('battle_assistant_step3_title')}
          </div>
          <div style={{ fontSize: 13, color: colors.primary, fontWeight: 600, marginBottom: spacing.sm }}>{t('battle_assistant_my_starter')}</div>
          <div data-testid="lead_my_row" style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap', marginBottom: spacing.md }}>
            {Array.from({ length: SLOT_COUNT }).map((_, i) => {
              const entry = myEntries[i];
              const active = myLeadIdx === i;
              return (
                <div key={i} data-testid={`lead_my_${i}`} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, width: 64 }}>
                  <PetAvatar
                    src={entry?.form ? (petAvatarUrl(entry.form.petName, entry.form) ?? undefined) : undefined}
                    name={entry?.form.petName ?? '-'}
                    size={52}
                    onClick={() => entry && setMyLeadIdx(i)}
                    style={active ? { border: `2px solid ${colors.primary}`, boxShadow: `0 0 0 2px ${colors.primarySoft}` } : entry ? { border: `1px solid ${colors.border}` } : undefined}
                  />
                  <span style={{ fontSize: 10, color: active ? colors.primary : colors.textTertiary, textAlign: 'center' }}>
                    {entry ? entry.form.petName : ''}
                  </span>
                </div>
              );
            })}
          </div>

          <div style={{ fontSize: 13, color: colors.error, fontWeight: 600, marginBottom: spacing.sm }}>{t('battle_assistant_enemy_starter')}</div>
          <div data-testid="lead_enemy_row" style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap', marginBottom: spacing.md }}>
            {Array.from({ length: SLOT_COUNT }).map((_, i) => {
              const form = enemySlots[i];
              const active = enemyLeadIdx === i;
              return (
                <div key={i} data-testid={`lead_enemy_${i}`} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, width: 64 }}>
                  <PetAvatar
                    src={form ? (petAvatarUrl(form.petName, form) ?? undefined) : undefined}
                    name={form?.petName ?? '-'}
                    size={52}
                    onClick={() => form && setEnemyLeadIdx(i)}
                    style={active ? { border: `2px solid ${colors.error}`, boxShadow: '0 0 0 2px rgba(230,70,70,0.3)' } : form ? { border: `1px solid ${colors.border}` } : undefined} /* @theme-fixed: 浮层投影（固定深度，不随主题） */
                  />
                  <span style={{ fontSize: 10, color: active ? colors.error : colors.textTertiary, textAlign: 'center' }}>
                    {form ? form.petName : ''}
                  </span>
                </div>
              );
            })}
          </div>

          <button
            data-testid="start_battle"
            onClick={startBattle}
            disabled={!canStartBattle}
            style={{
              width: '100%',
              padding: '12px 0',
              borderRadius: borderRadius.r10,
              border: 'none',
              background: canStartBattle ? colors.primary : colors.borderStrong,
              color: '#fff',
              cursor: canStartBattle ? 'pointer' : 'not-allowed',
              fontWeight: 600,
              fontSize: 15,
              opacity: canStartBattle ? 1 : 0.6,
            }}
          >
            {engineReady ? t('battle_assistant_start_battle') : t('battle_engine_not_ready')}
          </button>
          {/* 提示文本（对齐 Flutter 原文） */}
          <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: spacing.sm, textAlign: 'center' }}>
            {t('battle_assistant_click_to_start')}
          </div>
        </HarmonyCard>
      )}

      {/* 队伍库选择弹窗 */}
      <Modal open={teamPickerOpen} onClose={() => setTeamPickerOpen(false)} title={t('battle_assistant_select_team_modal')} maxWidth={520}>
        {teams.length === 0 ? (
          <div data-testid="team_picker_empty" style={{ ...typography.body, color: colors.textTertiary, textAlign: 'center', padding: spacing.lg }}>
            {t('battle_assistant_no_team_in_picker')}          </div>
        ) : (
          teams.map((team) => {
            const isFull = team.slots.filter((s) => s.pet).length === SLOT_COUNT;
            return (
              <button
                key={team.id}
                data-testid="team_option"
                onClick={() => isFull && onPickTeam(team)}
                disabled={!isFull}
                style={{
                  width: '100%',
                  padding: 12,
                  borderRadius: borderRadius.r10,
                  border: `1px solid ${team.id === selectedTeamId ? colors.primary : colors.border}`,
                  background: team.id === selectedTeamId ? colors.primarySoft : colors.surfaceSecondaryStrong,
                  cursor: isFull ? 'pointer' : 'not-allowed',
                  marginBottom: spacing.sm,
                  textAlign: 'left',
                  opacity: isFull ? 1 : 0.55,
                }}
              >
                <div style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>{team.name}</div>
                <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4 }}>
                  {t('battle_assistant_team_attendance', { count: team.slots.filter((s) => s.pet).length })}
                  {/* 副标题共鸣魔法名（对齐 Flutter battle_assistant_page L345-349：有魔法显示名，无则「无共鸣魔法」兜底） */}
                  {' · '}
                  {team.magicId != null
                    ? t('battle_assistant_magic_prefix', { name: magicNameById[team.magicId] ?? t('battle_assistant_magic_configured') })
                    : t('battle_assistant_no_magic')}
                  {!isFull && t('battle_assistant_team_not_full')}
                </div>
              </button>
            );
          })
        )}
      </Modal>

      {/* 敌方形态选择弹窗 */}
      <PetFormSelectionDialog
        open={formPickerSlot !== null}
        families={catalog}
        onClose={() => setFormPickerSlot(null)}
        onSelect={onPickForm}
      />

      {/* 广场阵容导入弹窗（敌方 6 槽一键填充） */}
      <PlazaLineupPickerDialog
        open={plazaPickerOpen}
        onClose={() => setPlazaPickerOpen(false)}
        onPick={onPickPlazaMembers}
      />

      {/* ADR-073 批5：我方单精灵微调弹窗（性格/个体值/血脉/技能，覆盖仅作用本次对局快照） */}
      {tweakSlotIdx != null && myEntries[tweakSlotIdx] && (() => {
        const entry = myEntries[tweakSlotIdx];
        return (
          <MyPetTweakDialog
            key={`tweak_${tweakSlotIdx}`}
            open
            petName={entry.form.petName}
            family={byId.get(entry.form.pokedexNo) ?? null}
            pool={entry.form.skills
              .map((l) => ({ skill: skillMap.get(l.skillId), method: l.learnMethod }))
              .filter((p): p is { skill: SkillEntry; method: string } => Boolean(p.skill))}
            value={{
              natureName: entry.natureName,
              ivs: entry.ivs
                ? { hp: entry.ivs.hp, attack: entry.ivs.attack, magicAttack: entry.ivs.magicAttack, defense: entry.ivs.defense, magicDefense: entry.ivs.magicDefense, speed: entry.ivs.speed }
                : undefined,
              skills: entry.skills ?? [],
              bloodline: entry.bloodline ?? null,
            }}
            onClose={() => setTweakSlotIdx(null)}
            onSave={(v) => onSaveTweak(tweakSlotIdx, v)}
          />
        );
      })()}

      {/* 速度线底部弹窗（鱼骨图，实时计算） */}
      <Modal
        open={speedSheetOpen}
        onClose={() => setSpeedSheetOpen(false)}
        title={t('battle_assistant_speed_line_compare')}
        maxWidth={720}
        style={{ maxHeight: '70vh' }}
      >
        {speedSheetData && (
          <div>
            {/* 图例（对齐 Flutter _SpeedLineBottomSheet：我方确定值/敌方速度范围） */}
            <div style={{ display: 'flex', justifyContent: 'center', gap: spacing.xl, marginBottom: spacing.sm }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: colors.textSecondary }}>
                <span style={{ width: 10, height: 10, borderRadius: '50%', background: colors.primary }} />{t('battle_assistant_legend_mine')}
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: colors.textSecondary }}>
                <span style={{ width: 10, height: 10, borderRadius: '50%', background: colors.warning }} />{t('battle_assistant_legend_enemy')}
              </span>
            </div>
            <SpeedLineChart data={speedSheetData} testId="speed_chart_sheet" />
          </div>
        )}
      </Modal>
    </div>
  );
}
