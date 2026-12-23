/**
 * 队伍编辑页「打法步骤」区（ADR-464 S2 / ADR-475 v2 / ADR-482 v3 卡片叠层重设计）。
 *
 * v3 形态（2026-12-14 用户反馈驱动）：
 * - **卡组叠层**：每步一张卡；收起态紧凑标题行、按卡片堆叠错位叠放；点开某张卡则浮起展开
 *   （单开手风琴），始终是一叠卡而不是一列边框盒子；
 * - **卡内并列**：一步 = 一个战术阶段；卡内可有多条做法（主做法 + routes），做法之间
 *   支持「或者（任选其一）」与「并列（都做，不分先后）」；每条做法内的动作也支持
 *   `seq / or / all` 关系（契约 v1.3）；
 * - 旧 v1.2 自由文本 `alts` 兼容显示：可删除，或一键转为结构化做法；
 * - 视觉语言统一（ADR-482）：区底暖色 → 白卡 → 暖浅做法块 → 白药丸控件/输入；
 *   所有浮层共用同一套白色浮层（成员/动作/关系菜单），颜色/间距/圆角/动效全取令牌。
 *
 * 作者面**不出现**谓词、权重、版本号（ADR-464 D6：作者面 ≠ 数据模型）。
 * **保真纪律**：云端带来的未知 goal / 无法解析的动作 / 不在队中的成员，原样保留可删除，
 * 选择器绝不静默归一（D10）；结构校验（validateGamescript）不过的变更拒收并提示，
 * 队伍保存永不被剧本阻塞。
 *
 * ✅ 符合 L1-003（仅渲染业务经纯函数/回调）、L1-007/008（令牌）、L2-011/L2-018（复用组件与令牌）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Sparkles, Trash2, Layers } from 'lucide-react';
import { animation, borderRadius, Button, colors, shadows, spacing, tint, typography } from '@loyshowdown/shared-ui';
import { AiAssistantHttpError, askAssistant } from '../../api/aiAssistant';
import { readFeatureLlm } from '../../stores/llmFeatureSelection';
import LlmModelPicker from '../aiAssistant/LlmModelPicker';
import { useFeatureLlm } from '../aiAssistant/useFeatureLlm';
import { loadPetCatalog, petAvatarUrlBySlot, type PetFamily } from '../../data/petCatalog';
import { safeStorage } from '../../utils/safeStorage';
import { seedDataSource, type ResonanceMagicData } from '../../data/seedDataSource';
import { PetSelectionDialog } from '../petSelection/PetSelectionDialog';
import type { Team } from '../../data/teamStore';
import {
  GAMESCRIPT_MAX_ACTIONS,
  GAMESCRIPT_MAX_BYTES,
  GAMESCRIPT_MAX_ROUTES,
  GAMESCRIPT_MAX_STEPS,
  type GamescriptActionJson,
  type GamescriptRouteJson,
  type GamescriptRouteRelation,
  type GamescriptStepJson,
  type GoalVocab,
  type TeamGamescriptJson,
  isLegalSkillRef,
  loadGoalVocab,
  newGamescriptStep,
  normalizeActionJoins,
  splitGamescriptActions,
  validateGamescript,
} from '../../data/teamGamescript';
import { loadSkillCatalog } from '../../data/skillCatalog';
import { normalizePetName } from '../../data/gamescriptNormalize';
import { buildSkillNameIndex } from '../../data/gamescriptSkillMatch';
import {
  applyPinsToSteps,
  buildExtractionQuestion,
  buildStructuredDescription,
  clampDescription,
  draftToSteps,
  parseExtractionDraft,
} from '../../data/gamescriptExtract';
import { GamescriptStepCard } from './gamescript/GamescriptStepCard';
import { GamescriptEntityPanel } from './gamescript/GamescriptEntityPanel';
import { addPillStyle, subtleButtonStyle } from './gamescript/GamescriptUi';

export interface TeamGamescriptCardProps {
  team: Team;
  value: TeamGamescriptJson | null;
  onChange: (next: TeamGamescriptJson | null) => void;
  /** ADR-475 D1：确认指认后把描述替换为**结构化打法文本**（steps 投影，用户 2026-12-13 反馈驱动）。 */
  onDescriptionChange?: (next: string) => void;
  t: (key: string, options?: Record<string, unknown>) => string;
}

/** 从队伍值取规范 steps（畸形值按空处理——渲染层 parseTeamGamescript 负责降级展示）。 */
function stepsOf(value: TeamGamescriptJson | null): GamescriptStepJson[] {
  if (!value || value.schema !== 'team_gamescript/v1' || !Array.isArray(value.steps)) return [];
  // 云端畸形的非对象步不进入渲染（编辑页至少可打开修复；避免 step.goal.trim() 崩到路由级边界，复核 W7）。
  return (value.steps as unknown[]).filter(
    (s): s is GamescriptStepJson => typeof s === 'object' && s !== null && !Array.isArray(s),
  );
}

const memberKeyOf = (member: GamescriptStepJson['member']): string =>
  member ? JSON.stringify({ family_id: member.family_id, form_id: member.form_id }) : '';

export function TeamGamescriptCard({ team, value, onChange, onDescriptionChange, t }: TeamGamescriptCardProps) {
  const [vocab, setVocab] = useState<GoalVocab | null>(null);
  const [skills, setSkills] = useState<Array<{ ref: number; name: string }> | null>(null);
  const [magics, setMagics] = useState<ResonanceMagicData[]>([]);
  const [error, setError] = useState<string[] | null>(null);
  // ── ADR-471 S2：智能重排描述（两段式，用户 2026-12-13 定义流程）──
  // 一段=实体分析+指认面板（模糊精灵列候选）；确认后本地改写+落卡（单次 LLM 调用）。
  // 剧本卡 AI = 独立对话位：模型 / 思考档按 team_gamescript 功能持久化
  const llm = useFeatureLlm('team_gamescript');
  const [generating, setGenerating] = useState(false);
  const [genHint, setGenHint] = useState<string | null>(null);
  const [phase, setPhase] = useState<'idle' | 'entities' | 'generating'>('idle');
  const [entityList, setEntityList] = useState<
    Array<{ raw: string; resolved: string | null; candidates: string[]; choice: string }>
  >([]);
  const [families, setFamilies] = useState<PetFamily[] | null>(null);
  const [entitySearchIdx, setEntitySearchIdx] = useState<number | null>(null);
  const draftRef = useRef<ReturnType<typeof parseExtractionDraft>>(null);
  /** 当前展开的步骤卡（单开手风琴；null = 全部收起叠放）。 */
  const [expandedIndex, setExpandedIndex] = useState<number | null>(0);

  useEffect(() => {
    void loadGoalVocab().then(setVocab);
    void loadPetCatalog().then(setFamilies);
    void loadSkillCatalog().then((entries) => {
      const list = entries
        .map((s) => ({ ref: s.gameSkillId ?? s.id, name: s.name }))
        .filter((s) => isLegalSkillRef(s.ref))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
      setSkills(list);
    });
    // 共鸣魔法种子清单（7 条）：动作分类与图标的数据面（ADR-475 D2）
    void seedDataSource.loadResonanceMagics().then((r) => setMagics(r.resonance_magics));
  }, []);

  /** 队伍实际携带的技能 ref 集合（真实集合，不回落全量）。 */
  const carriedSkillRefs = useMemo(() => {
    const carried = new Set<number>();
    for (const slot of team.slots) {
      if (slot.pet) for (const sid of slot.pet.skills) carried.add(sid);
    }
    return carried;
  }, [team.slots]);

  // 步骤动作的技能选择器 = 队伍实际携带的技能（空队伍回落全量图鉴，仅编辑选择面）。
  const carriedSkills = useMemo(() => {
    if (!skills) return null;
    const list = skills.filter((s) => carriedSkillRefs.has(s.ref));
    return list.length > 0 ? list : skills;
  }, [skills, carriedSkillRefs]);

  const skillIndex = useMemo(() => buildSkillNameIndex(skills ?? []), [skills]);
  const magicNames = useMemo(() => magics.map((m) => m.name), [magics]);
  const magicByName = useMemo(() => new Map(magics.map((m) => [m.name, m])), [magics]);
  const catalogNames = useMemo(
    () =>
      (families ?? []).flatMap((f) => [
        f.name,
        ...f.forms.map((x) => `${f.name}·${x.formName}`.replace(/·$/, '')),
      ]),
    [families],
  );

  /** 队内可指派成员（带头像；随机槽排除）。头像走形态级解析。 */
  const memberOptions = useMemo(() => {
    const familyById = new Map((families ?? []).map((f) => [f.id, f]));
    return team.slots.flatMap((slot, i) => {
      if (slot.slotType === 'random' || !slot.pet) return [];
      const pet = slot.pet;
      return [
        {
          key: JSON.stringify({ family_id: pet.familyId, form_id: pet.formId ?? undefined }),
          label: `${i + 1}·${pet.name}`,
          name: pet.name,
          avatarUrl:
            petAvatarUrlBySlot(familyById, {
              familyId: pet.familyId,
              formId: pet.formId ?? null,
              name: pet.name,
            }) ?? pet.iconUrl,
          member: { family_id: pet.familyId, ...(pet.formId != null ? { form_id: pet.formId } : {}) },
        },
      ];
    });
  }, [team.slots, families]);
  const memberNameByKey = useMemo(() => new Map(memberOptions.map((o) => [o.key, o.name])), [memberOptions]);

  const steps = useMemo(() => stepsOf(value), [value]);

  // 步数变化时收敛展开索引（全部收起是合法状态，不强行展开；从无到有时保持收起由生成/添加入口主动展开）。
  useEffect(() => {
    setExpandedIndex((prev) => {
      if (steps.length === 0) return null;
      if (prev == null) return null;
      return prev >= steps.length ? steps.length - 1 : prev;
    });
  }, [steps.length]);

  /** 应用一次变更：结构校验不过 = 拒收（提示 + 不落值，受控组件自动回弹）。返回是否落值。 */
  const apply = (nextSteps: GamescriptStepJson[]): boolean => {
    if (nextSteps.length === 0) {
      setError(null);
      onChange(null);
      return true;
    }
    const next: TeamGamescriptJson = {
      schema: 'team_gamescript/v1',
      vocab_version: vocab?.version ?? null,
      steps: nextSteps,
    };
    const errors = validateGamescript(next);
    if (errors.length > 0) {
      setError(errors);
      return false;
    }
    setError(null);
    onChange(next);
    return true;
  };

  // ADR-493 P5：消费「对局复盘 → 采纳到队伍剧本」交接草稿（一次性；只预填编辑器，不自动保存队伍）
  useEffect(() => {
    if (!team.id || team.id === 'new') return;
    const key = `loy.gamescript.pending_adopt.v1:${team.id}`;
    const raw = safeStorage.getItem(key);
    if (!raw) return;
    safeStorage.removeItem(key);
    try {
      const parsed = JSON.parse(raw) as { schema?: unknown; teamId?: unknown; draft?: unknown };
      if (parsed.schema !== 'gamescript_pending_adopt/v1' || parsed.teamId !== team.id) return;
      if (!parsed.draft || typeof parsed.draft !== 'object' || Array.isArray(parsed.draft)) return;
      const draft = parsed.draft as GamescriptStepJson;
      const current = steps;
      if (current.length >= GAMESCRIPT_MAX_STEPS) {
        setGenHint(t('team_edit_gamescript_adopted_full'));
        return;
      }
      if (current.some((s) => JSON.stringify(s) === JSON.stringify(draft))) {
        setGenHint(t('team_edit_gamescript_adopted_hint'));
        return;
      }
      const ok = apply([...current, draft]);
      setGenHint(ok ? t('team_edit_gamescript_adopted_hint') : t('team_edit_gamescript_adopt_failed'));
      if (ok) setExpandedIndex(current.length);
    } catch {
      /* 损坏草稿忽略，不阻塞编辑 */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [team.id]);

  const mutateStep = (index: number, patch: Partial<GamescriptStepJson>): boolean =>
    apply(steps.map((s, i) => (i === index ? { ...s, ...patch } : s)));

  /** 文本字段/并列做法的宽松通道（中间态不校验不回弹；结构与上限由调用侧保证）。 */
  const replaceStepLoose = (index: number, nextStep: GamescriptStepJson) => {
    if (steps.length === 0) return;
    const next = steps.map((s, i) => (i === index ? nextStep : s));
    const nextValue: TeamGamescriptJson = {
      schema: 'team_gamescript/v1',
      vocab_version: vocab?.version ?? null,
      steps: next,
    };
    // 宽松通道不做完整校验，但 4KB 体积上限必须在这里守住（否则超限会拖到下次结构变更才整体拒收，复核 W5）。
    const bytes = new TextEncoder().encode(JSON.stringify(nextValue)).length;
    if (bytes > GAMESCRIPT_MAX_BYTES) {
      setError([`序列化体积 ${bytes}B 超上限 ${GAMESCRIPT_MAX_BYTES}B`]);
      return;
    }
    onChange(nextValue);
    setError(null);
  };

  const mutateStepLoose = (index: number, patch: Partial<GamescriptStepJson>) => {
    if (steps.length === 0) return;
    replaceStepLoose(index, { ...steps[index], ...patch });
  };

  const moveStep = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    [next[index], next[target]] = [next[target], next[index]];
    if (apply(next)) {
      setExpandedIndex((prev) => (prev === index ? target : prev === target ? index : prev));
    }
  };

  const removeStep = (index: number) => {
    if (apply(steps.filter((_, i) => i !== index))) {
      setExpandedIndex((prev) => {
        if (prev == null) return null;
        if (prev === index) return steps.length <= 1 ? null : Math.min(index, steps.length - 2);
        return prev > index ? prev - 1 : prev;
      });
    }
  };

  /** 合并相邻步（宏观粒度人工微调）：动作/并列做法/旧 alts 拼接（各受上限约束），
   *  备注用「；」连接，goal 保留下一步的（合并后的阶段名以后来的为准，用户可随手改）。 */
  const mergeWithNext = (index: number) => {
    if (index < 0 || index >= steps.length - 1) return;
    const a = steps[index];
    const b = steps[index + 1];
    const rawRoutes = [...(a.routes ?? []), ...(b.routes ?? [])];
    const rawAlts = [...(a.alts ?? []), ...(b.alts ?? [])];
    const rawActions = [...a.actions, ...b.actions];
    const mergedNote = [a.note, b.note].filter((x): x is string => !!x && x.trim() !== '').join('；') || null;
    // 合并超上限直接拒绝并提示，不静默截断丢弃内容（复核 W2）。
    if (
      rawActions.length > GAMESCRIPT_MAX_ACTIONS ||
      rawRoutes.length > GAMESCRIPT_MAX_ROUTES ||
      rawAlts.length > 4 ||
      (mergedNote != null && mergedNote.length > 200)
    ) {
      setError([t('team_edit_gamescript_merge_limit')]);
      return;
    }
    const mergedRoutes = rawRoutes;
    const mergedAlts = rawAlts;
    const merged: GamescriptStepJson = {
      goal: b.goal,
      member: a.member ?? b.member,
      actions: normalizeActionJoins(rawActions),
      note: mergedNote,
    };
    if (mergedRoutes.length > 0) {
      merged.routes = mergedRoutes;
      merged.routeRelation = a.routeRelation ?? b.routeRelation ?? 'or';
    }
    if (mergedAlts.length > 0) merged.alts = mergedAlts;
    const next = [...steps];
    next.splice(index, 2, merged);
    if (apply(next)) setExpandedIndex(index);
  };

  /** 步骤粒度调细（ADR-482）：在顺序边界把主做法拆成两步（后半段成为紧邻的新步骤，goal 待填）。 */
  const splitStepAtAction = (index: number, at: number) => {
    const step = steps[index];
    if (!step) return;
    if (steps.length >= GAMESCRIPT_MAX_STEPS) {
      setError([t('team_edit_gamescript_step_limit', { max: GAMESCRIPT_MAX_STEPS })]);
      return;
    }
    const parts = splitGamescriptActions(step.actions, at);
    if (!parts) return;
    const [head, tail] = parts;
    const first: GamescriptStepJson = { ...step, actions: head };
    const second: GamescriptStepJson = { goal: '', member: step.member, actions: tail, note: null };
    const next = [...steps];
    next.splice(index, 1, first, second);
    if (apply(next)) setExpandedIndex(index + 1);
  };

  /** 步骤粒度调细（ADR-482）：把一条并列做法拆成一个独立步骤（紧随本步之后）。 */
  const splitRouteToStep = (index: number, routeIndex: number) => {
    const step = steps[index];
    if (!step) return;
    if (steps.length >= GAMESCRIPT_MAX_STEPS) {
      setError([t('team_edit_gamescript_step_limit', { max: GAMESCRIPT_MAX_STEPS })]);
      return;
    }
    const routes = step.routes ?? [];
    const route = routes[routeIndex];
    if (!route) return;
    const remaining = routes.filter((_, i) => i !== routeIndex);
    const first: GamescriptStepJson = { ...step };
    if (remaining.length === 0) {
      delete first.routes;
      delete first.routeRelation;
    } else {
      first.routes = remaining;
    }
    const second: GamescriptStepJson = {
      goal: route.label ?? '',
      member: route.member ?? null,
      actions: normalizeActionJoins(route.actions ?? []),
      note: route.note ?? null,
    };
    const next = [...steps];
    next.splice(index, 1, first, second);
    if (apply(next)) setExpandedIndex(index + 1);
  };

  /** 主做法动作变更（关系经 normalize 规整后过写门）。 */
  const setPrimaryActions = (index: number, actions: GamescriptActionJson[]) => {
    mutateStep(index, { actions: normalizeActionJoins(actions) });
  };

  /** 并列做法变更（routes 为空 = 移除字段；扩展上限内编辑走宽松通道避免输入回弹）。 */
  const setRoutes = (index: number, routes: GamescriptRouteJson[]) => {
    const step = steps[index];
    if (!step) return;
    const nextStep: GamescriptStepJson = { ...step };
    if (routes.length === 0) {
      delete nextStep.routes;
      delete nextStep.routeRelation;
    } else {
      nextStep.routes = routes;
      if (!nextStep.routeRelation) nextStep.routeRelation = 'or';
    }
    replaceStepLoose(index, nextStep);
  };

  const setRouteRelation = (index: number, relation: GamescriptRouteRelation) => {
    mutateStepLoose(index, { routeRelation: relation });
  };

  /** 旧 v1.2 文本并列 → 结构化做法（保留原文为 label；alts 删空后移除字段）。 */
  /** 旧文本并列变更（删空则移除字段，保持 JSON 干净）。 */
  const setAlts = (index: number, alts: string[]) => {
    const step = steps[index];
    if (!step) return;
    const nextStep: GamescriptStepJson = { ...step };
    if (alts.length === 0) delete nextStep.alts;
    else nextStep.alts = alts;
    replaceStepLoose(index, nextStep);
  };

  const convertLegacyAlt = (index: number, altIndex: number) => {
    const step = steps[index];
    if (!step) return;
    const alts = step.alts ?? [];
    const text = alts[altIndex];
    if (!text) return;
    const routes = step.routes ?? [];
    if (routes.length >= GAMESCRIPT_MAX_ROUTES) return;
    const nextStep: GamescriptStepJson = {
      ...step,
      routes: [...routes, { label: text }],
      routeRelation: step.routeRelation ?? 'or',
    };
    const nextAlts = alts.filter((_, i) => i !== altIndex);
    if (nextAlts.length > 0) nextStep.alts = nextAlts;
    else delete nextStep.alts;
    replaceStepLoose(index, nextStep);
  };

  /** ADR-471 S2：智能重排描述（单调用版）。 */
  const askOnce = async (
    question: string,
    descriptionBody: string,
    teamBlocks: Array<{ title: string; body: string }> = [],
  ): Promise<{ raw: string; truncated: boolean }> => {
    const sel = readFeatureLlm('team_gamescript');
    if (!sel.profileId) throw new Error(t('team_edit_gamescript_gen_no_profile'));
    const { text: clamped, truncated } = clampDescription(descriptionBody);
    const blocks = [{ title: '对局解说文案', body: clamped }, ...teamBlocks]
      .filter((b) => b.body.trim() !== '')
      .slice(0, 8);
    const call = async (): Promise<string> => {
      const ctrl = new AbortController();
      let raw = '';
      await askAssistant(
        {
          modelProfileId: sel.profileId!,
          thinkingLevel: sel.thinkingLevel,
          question,
          style: 'fact',
          ephemeral: true,
          historyLimit: 0,
          context: { kind: 'team_edit', blocks },
        },
        {
          onMeta: () => {},
          onDelta: (chunk: string) => {
            raw += chunk;
          },
          onThinking: () => {},
          onDone: () => {},
          onStreamError: (msg: string) => {
            throw new Error(msg || 'AI 请求失败');
          },
        },
        ctrl.signal,
      );
      return raw;
    };
    try {
      const raw = await call();
      return { raw, truncated };
    } catch (e) {
      const status = e instanceof AiAssistantHttpError ? e.status : null;
      if (status != null && status < 500) throw e;
      const raw = await call();
      return { raw, truncated };
    }
  };

  const ensureCatalogNames = async (): Promise<string[]> => {
    if (catalogNames.length > 0) return catalogNames;
    const catalog = await loadPetCatalog();
    return catalog.flatMap((f) => [
      f.name,
      ...f.forms.map((x) => `${f.name}·${x.formName}`.replace(/·$/, '')),
    ]);
  };

  const teamMemberNames = useMemo(
    () => [...new Set(team.slots.flatMap((s) => (s.pet ? [s.pet.name] : [])))],
    [team.slots],
  );

  const startSmartReorder = async () => {
    if (generating) return;
    if (!team.description.trim()) {
      setGenHint(t('team_edit_gamescript_gen_no_desc'));
      return;
    }
    if (!readFeatureLlm('team_gamescript').profile) {
      setGenHint(t('team_edit_gamescript_gen_no_profile'));
      return;
    }
    setGenHint(null);
    setGenerating(true);
    try {
      const names = await ensureCatalogNames();
      const teamNames = teamMemberNames;
      const carriedNames = (skills ?? []).filter((s) => carriedSkillRefs.has(s.ref)).map((s) => s.name);
      const { raw, truncated } = await askOnce(buildExtractionQuestion(), team.description, [
        { title: '队伍六槽成员（pets 以此为准）', body: teamNames.join('、') },
        { title: '队伍携带技能（actions 只能填这些原名）', body: carriedNames.join('、') },
        { title: '共鸣魔法清单（actions 可填这些名字）', body: magicNames.join('、') },
      ]);
      const draft = parseExtractionDraft(raw);
      if (!draft || draft.steps.length === 0) {
        setGenHint(t('team_edit_gamescript_gen_empty'));
        return;
      }
      draftRef.current = draft;
      if (truncated) setGenHint(t('team_edit_gamescript_gen_truncated'));
      setEntityList(
        [...new Set(draft.pets)].slice(0, 12).map((rawName) => {
          const r = normalizePetName(rawName, { catalogNames: names, teamNames });
          return { raw: rawName, resolved: r.resolved, candidates: r.candidates ?? [], choice: r.resolved ?? '' };
        }),
      );
      setPhase('entities');
    } catch (e) {
      setGenHint(
        `${t('team_edit_gamescript_gen_fail')}${e instanceof AiAssistantHttpError ? `（${e.status}）` : e instanceof Error ? e.message : ''}`,
      );
    } finally {
      setGenerating(false);
    }
  };

  const actionLabelOf = (action: GamescriptActionJson): string => {
    if (action.type === 'switch_in') return t('team_edit_gamescript_action_switch');
    if (action.type === 'skill') return skillIndex.byRef.get(action.ref as number)?.name ?? String(action.ref);
    return String(action.ref ?? '');
  };

  /** 确认指认 → 本地完成「结构化描述 + 指认回刷 + 动作归一 + 并列做法」落卡。 */
  const confirmEntitiesAndGenerate = async () => {
    const pins = new Map<string, string>();
    for (const e of entityList) {
      if (e.choice && e.choice !== e.raw) pins.set(e.raw, e.choice);
    }
    setGenHint(null);
    setGenerating(true);
    try {
      const names = await ensureCatalogNames();
      const teamNames = teamMemberNames;
      const memberByName = new Map(
        team.slots
          .filter((s) => s.pet)
          .map((s) => [
            s.pet!.name,
            { family_id: s.pet!.familyId, ...(s.pet!.formId != null ? { form_id: s.pet!.formId } : {}) },
          ]),
      );
      const draft = draftRef.current;
      if (!draft) {
        setGenHint(t('team_edit_gamescript_gen_empty'));
        setPhase('idle');
        return;
      }
      const { steps: draftSteps, unresolvedMembers } = draftToSteps(draft, {
        normalizeCtx: { catalogNames: names, teamNames, aliasMap: pins },
        skillIndex,
        carriedSkillRefs,
        memberByName,
      });
      const pinned = applyPinsToSteps(draftSteps.slice(0, GAMESCRIPT_MAX_STEPS), pins);
      const applied = apply(pinned);
      const parts: string[] = [];
      if (applied) {
        setExpandedIndex(0);
        const structured = buildStructuredDescription({
          teamMemberNames: teamNames,
          steps: pinned,
          memberNameOf: (m) => (m ? memberNameByKey.get(memberKeyOf(m)) ?? null : null),
          actionLabelOf,
        });
        if (structured && structured !== team.description) {
          onDescriptionChange?.(structured);
          parts.push(t('team_edit_gamescript_desc_rewritten'));
        }
      }
      if (unresolvedMembers.length > 0)
        parts.push(t('team_edit_gamescript_gen_unresolved', { names: unresolvedMembers.join('、') }));
      parts.push(t('team_edit_gamescript_gen_done'));
      setGenHint(parts.join(' '));
      setPhase('idle');
    } catch (e) {
      setGenHint(
        `${t('team_edit_gamescript_gen_fail')}${e instanceof AiAssistantHttpError ? `（${e.status}）` : e instanceof Error ? e.message : ''}`,
      );
      setPhase('entities');
    } finally {
      setGenerating(false);
    }
  };

  const addStep = () => {
    if (steps.length >= GAMESCRIPT_MAX_STEPS) return;
    const next = [...steps, newGamescriptStep(vocab?.goals[0]?.name ?? '')];
    if (apply(next)) setExpandedIndex(next.length - 1);
  };

  const addDisabled = !vocab || vocab.goals.length === 0 || steps.length >= GAMESCRIPT_MAX_STEPS;

  return (
    <div
      data-testid="gamescript_section"
      style={{
        marginTop: spacing.md,
        background: colors.backgroundSecondary,
        borderRadius: borderRadius.xl,
        padding: spacing.lg,
      }}
    >
      {/* 区标题 + 主操作 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: spacing.sm,
          flexWrap: 'wrap',
          marginBottom: spacing.sm,
        }}
      >
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
            <span style={{ ...typography.body, fontWeight: 700, color: colors.text }}>
              {t('team_edit_gamescript_title')}
            </span>
            {steps.length > 0 && (
              <span
                style={{
                  padding: `1px ${spacing.sm}px`,
                  borderRadius: borderRadius.pill,
                  background: tint(colors.primary, 12),
                  color: colors.primary,
                  fontSize: typography.captionSecondary.fontSize,
                  fontWeight: 600,
                }}
              >
                {t('team_edit_gamescript_step_count', { count: steps.length })}
              </span>
            )}
          </div>
          <div style={{ ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
            {t('team_edit_gamescript_desc')}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, flexWrap: 'wrap' }}>
          <LlmModelPicker
            profiles={llm.profiles}
            profileId={llm.profileId}
            thinkingLevel={llm.thinkingLevel}
            onSelectProfile={llm.setProfile}
            onSelectThinking={llm.setThinkingLevel}
            disabled={generating}
            testId="team_gamescript_model_picker"
          />
          <Button
            data-testid="gamescript_generate_btn"
            variant="secondary"
            size="sm"
            icon={<Sparkles size={14} />}
            disabled={generating || steps.length >= GAMESCRIPT_MAX_STEPS}
            onClick={() => void startSmartReorder()}
            title={t('team_edit_gamescript_gen_title')}
          >
            {generating ? t('team_edit_gamescript_generating') : t('team_edit_gamescript_generate')}
          </Button>
          {steps.length > 0 && (
            <button
              type="button"
              data-testid="gamescript_clear_btn"
              onClick={() => {
                apply([]);
                setExpandedIndex(null);
              }}
              style={{ ...subtleButtonStyle, color: colors.error }}
            >
              <Trash2 size={12} />
              {t('team_edit_gamescript_clear')}
            </button>
          )}
        </div>
      </div>

      {/* goal 词表提示（datalist；仅提示不限定） */}
      <datalist id="gamescript_goal_vocab_dl">
        {(vocab?.goals ?? []).map((g) => (
          <option key={g.id} value={g.name}>{g.definition || g.id}</option>
        ))}
      </datalist>

      {error && (
        <div
          data-testid="gamescript_errors"
          style={{
            ...typography.caption,
            color: colors.error,
            background: colors.errorBg,
            borderRadius: borderRadius.md,
            padding: `${spacing.xs}px ${spacing.sm}px`,
            marginBottom: spacing.sm,
          }}
        >
          {t('team_edit_gamescript_invalid')}
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {error.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      {genHint && (
        <div
          data-testid="gamescript_gen_hint"
          style={{
            ...typography.caption,
            color: colors.textSecondary,
            background: colors.surface,
            borderRadius: borderRadius.md,
            boxShadow: shadows.sm,
            padding: `${spacing.xs}px ${spacing.sm}px`,
            marginBottom: spacing.sm,
          }}
        >
          {genHint}
        </div>
      )}

      {/* 指认面板 */}
      {phase === 'entities' && (
        <GamescriptEntityPanel
          entityList={entityList}
          generating={generating}
          t={t}
          onChoiceChange={(i, v) =>
            setEntityList((list) => list.map((x, k) => (k === i ? { ...x, choice: v } : x)))
          }
          onSearch={(i) => setEntitySearchIdx(i)}
          onConfirm={() => void confirmEntitiesAndGenerate()}
        />
      )}

      {/* 卡组叠层：一步一卡；收起态错位叠放，展开卡浮起 */}
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {steps.length === 0 && (
          <div
            data-testid="gamescript_empty_state"
            style={{
              background: colors.surface,
              borderRadius: borderRadius.xl,
              boxShadow: shadows.card,
              padding: `${spacing.xxl}px ${spacing.lg}px`,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: spacing.sm,
              textAlign: 'center',
            }}
          >
            <span
              style={{
                width: 44,
                height: 44,
                borderRadius: borderRadius.full,
                background: tint(colors.primary, 12),
                color: colors.primary,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Layers size={22} />
            </span>
            <div style={{ ...typography.titleSmall, fontWeight: 700, color: colors.text }}>
              {t('team_edit_gamescript_empty_title')}
            </div>
            <div style={{ ...typography.caption, color: colors.textSecondary, maxWidth: 380 }}>
              {t('team_edit_gamescript_empty_desc')}
            </div>
            <Button
              data-testid="gamescript_add_step"
              variant="primary"
              size="sm"
              icon={<Plus size={14} />}
              disabled={addDisabled}
              onClick={addStep}
            >
              {t('team_edit_gamescript_add_first')}
            </Button>
          </div>
        )}

        {steps.map((step, i) => {
          const isExpanded = expandedIndex === i;
          const prevExpanded = i > 0 && expandedIndex === i - 1;
          const marginTop = i === 0 ? 0 : isExpanded || prevExpanded ? spacing.sm : -spacing.s10;
          const marginLeft = isExpanded ? 0 : Math.min(i, 4) * spacing.sm;
          return (
            <div
              key={i}
              style={{
                position: 'relative',
                zIndex: isExpanded ? 20 : i + 1,
                marginTop,
                marginLeft,
                transition: `margin ${animation.collapse} ${animation.easingMove}`,
              }}
            >
              <GamescriptStepCard
                step={step}
                index={i}
                stepCount={steps.length}
                expanded={isExpanded}
                onToggleExpanded={() => setExpandedIndex(isExpanded ? null : i)}
                memberOptions={memberOptions}
                skillOptions={carriedSkills ?? []}
                carriedSkillRefs={carriedSkillRefs}
                skillIndex={skillIndex}
                magicByName={magicByName}
                magicNames={magicNames}
                actionLimit={GAMESCRIPT_MAX_ACTIONS}
                goalPlaceholder={
                  (vocab?.goals ?? [])[0]?.name
                    ? `例如：${vocab!.goals[0].name}`
                    : t('team_edit_gamescript_goal_input_placeholder')
                }
                t={t}
                onGoalChange={(v) => mutateStepLoose(i, { goal: v })}
                onNoteChange={(v) => mutateStepLoose(i, { note: v })}
                onMemberChange={(m) => mutateStep(i, { member: m })}
                onPrimaryActionsChange={(actions) => setPrimaryActions(i, actions)}
                onRoutesChange={(routes) => setRoutes(i, routes)}
                onRouteRelationChange={(rel) => setRouteRelation(i, rel)}
                onAltsChange={(alts) => setAlts(i, alts)}
                onConvertLegacyAlt={(altIndex) => convertLegacyAlt(i, altIndex)}
                onSplitAtAction={(at) => splitStepAtAction(i, at)}
                onSplitRoute={(routeIndex) => splitRouteToStep(i, routeIndex)}
                onMove={(d) => moveStep(i, d)}
                onRemove={() => removeStep(i)}
                onMergeNext={() => mergeWithNext(i)}
              />
            </div>
          );
        })}

        {steps.length > 0 && (
          <button
            type="button"
            data-testid="gamescript_add_step"
            disabled={addDisabled}
            onClick={addStep}
            style={{
              ...addPillStyle,
              marginTop: spacing.sm,
              width: '100%',
              padding: `${spacing.sm}px ${spacing.md}px`,
              borderRadius: borderRadius.xl,
              background: colors.surface,
              boxShadow: shadows.sm,
              justifyContent: 'center',
              opacity: addDisabled ? 0.5 : 1,
              cursor: addDisabled ? 'not-allowed' : 'pointer',
            }}
          >
            <Plus size={14} />
            {t('team_edit_gamescript_add_step')}
          </button>
        )}
      </div>

      {/* 指认自由路径：全图鉴选宠搜索 */}
      {entitySearchIdx != null && families && (
        <PetSelectionDialog
          open
          families={families}
          titleKey="team_edit_gamescript_entity_search"
          searchPlaceholderKey="pet_picker_search_placeholder"
          emptyKey="pet_build_edit_picker_empty"
          countKey="pet_build_edit_picker_count"
          clearTypesKey="pet_build_edit_picker_clear_types"
          onPick={(f) => {
            setEntityList((list) =>
              list.map((x, k) => (k === entitySearchIdx ? { ...x, choice: f.name } : x)),
            );
            setEntitySearchIdx(null);
          }}
          onClose={() => setEntitySearchIdx(null)}
        />
      )}

      {vocab && vocab.version === null && (
        <span
          style={{
            ...typography.caption,
            color: colors.textSecondary,
            display: 'inline-block',
            marginTop: spacing.xs,
          }}
        >
          {t('team_edit_gamescript_vocab_missing')}
        </span>
      )}
    </div>
  );
}
