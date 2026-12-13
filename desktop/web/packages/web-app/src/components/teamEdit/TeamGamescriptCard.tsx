/**
 * 队伍编辑页「打法步骤」区（ADR-464 S2 / D6；ADR-475 v2）。
 *
 * 形态：每步一卡 = 序号 + goal 自由输入（词表 datalist 仅提示）/ 成员头像选择器
 * （队内槽位，**存储落身份** {family_id, form_id}，禁槽位下标 CORR-LINEUP-022）/
 * 动作 chips（技能=协议 id + 技能图标、共鸣魔法=种子清单图标、未识别=警示态、switch_in）/
 * 备注（≤200 字）。可增删、可排序；上限 8 步 × 8 动作（契约 §1）。
 *
 * 作者面**不出现**谓词、权重、版本号（ADR-464 D6：作者面 ≠ 数据模型）。
 * **保真纪律**：云端带来的未知 goal / 无法解析的动作 / 不在队中的成员，原样保留可删除，
 * 选择器绝不静默归一（D10 读取态降级在编辑器回显同样适用）；整份结构校验
 * （validateGamescript）不过的变更**拒收**（提示错误、UI 回弹），队伍保存永不被剧本阻塞。
 *
 * ADR-475（2026-12-13 用户实走反馈）：
 * - 动作短语先过技能归一层（精确 → 去声调拼音；「超位投射」→「超维投射」），
 *   item **只有命中共鸣魔法种子清单才叫共鸣魔法**，其余显式标「未识别」；
 * - 确认指认后描述区**从 steps 反向生成结构化打法文本**（成员/编号步骤/动作/要点），
 *   不再依赖原文能否被替换；
 * - 卡片形态 = 成员小头像 + 技能图标 chips（子组件见 gamescript/ 目录）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌）、L2-011（复用 loadGoalVocab/loadSkillCatalog）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { borderRadius, colors, spacing, typography } from '@loyshowdown/shared-ui';
import { selectActiveProfile, useAiAssistantStore } from '../../stores/aiAssistantStore';
import { getAccessToken } from '../../stores/authStore';
import { AiAssistantHttpError, askAssistant } from '../../api/aiAssistant';
import { loadPetCatalog, petAvatarUrlBySlot, type PetFamily } from '../../data/petCatalog';
import { seedDataSource, type ResonanceMagicData } from '../../data/seedDataSource';
import { PetSelectionDialog } from '../petSelection/PetSelectionDialog';
import type { Team } from '../../data/teamStore';
import {
  GAMESCRIPT_MAX_ACTIONS,
  GAMESCRIPT_MAX_STEPS,
  type GamescriptActionJson,
  type GamescriptStepJson,
  type GoalVocab,
  type TeamGamescriptJson,
  isLegalSkillRef,
  loadGoalVocab,
  newGamescriptStep,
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
import {
  GamescriptStepCard,
  type GamescriptMemberOption,
} from './gamescript/GamescriptStepCard';
import { GamescriptEntityPanel } from './gamescript/GamescriptEntityPanel';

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
  return value.steps as GamescriptStepJson[];
}

const chipBtnStyle = (color: string): React.CSSProperties => ({
  padding: '3px 10px',
  borderRadius: borderRadius.sm,
  border: `1px solid ${color}`,
  color,
  background: 'transparent',
  cursor: 'pointer',
  fontSize: 12,
});

export function TeamGamescriptCard({ team, value, onChange, onDescriptionChange, t }: TeamGamescriptCardProps) {
  const [vocab, setVocab] = useState<GoalVocab | null>(null);
  const [skills, setSkills] = useState<Array<{ ref: number; name: string }> | null>(null);
  const [magics, setMagics] = useState<ResonanceMagicData[]>([]);
  const [error, setError] = useState<string[] | null>(null);
  // ── ADR-471 S2：智能重排描述（单调用：实体分析+指认面板 → 本地落卡）──
  // 档案（BYOK）不要求先访问设置页：App 启动已全局预载，本组件再挂载兜底一次
  // （2026-12-13 用户反馈「总要到设置点开模型配置加载出来，其他地方才能用模型」）。
  const profilesLoaded = useAiAssistantStore((s) => s.profilesLoaded);
  const profilesLoading = useAiAssistantStore((s) => s.profilesLoading);
  const profilesError = useAiAssistantStore((s) => s.profilesError);
  const loadProfiles = useAiAssistantStore((s) => s.loadProfiles);
  const [generating, setGenerating] = useState(false);
  const [genHint, setGenHint] = useState<string | null>(null);
  const [phase, setPhase] = useState<'idle' | 'entities' | 'generating'>('idle');
  const [entityList, setEntityList] = useState<
    Array<{ raw: string; resolved: string | null; candidates: string[]; choice: string }>
  >([]);
  const [families, setFamilies] = useState<PetFamily[] | null>(null);
  const [entitySearchIdx, setEntitySearchIdx] = useState<number | null>(null); // 正在从图鉴搜索的行
  const draftRef = useRef<{ steps: Array<{ name: string; pet: string | null; actions: string[]; note?: string | null }> } | null>(null);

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

  // 档案兜底补拉：未加载且未在途、未失败、且已有登录 token 时拉一次（store 内并发去重）。
  // 未登录不拉（避免 401 噪声）；登录后由 App 的全局预载负责。profilesError 不自动重试，
  // 用户点「智能重排描述」会强制重试一次。
  useEffect(() => {
    if (!profilesLoaded && !profilesLoading && !profilesError && getAccessToken()) void loadProfiles();
  }, [profilesLoaded, profilesLoading, profilesError, loadProfiles]);

  /** 队伍实际携带的技能 ref 集合（**真实集合**，不回落全量——用于同名双 id 优先与「未携带」标记）。 */
  const carriedSkillRefs = useMemo(() => {
    const carried = new Set<number>();
    for (const slot of team.slots) {
      if (slot.pet) for (const sid of slot.pet.skills) carried.add(sid);
    }
    return carried;
  }, [team.slots]);

  // 步骤动作的技能选择器 = **队伍实际携带的技能**（2026-12-13 用户反馈：不出全量图鉴）。
  const carriedSkills = useMemo(() => {
    if (!skills) return null;
    const list = skills.filter((s) => carriedSkillRefs.has(s.ref));
    return list.length > 0 ? list : skills; // 队伍还没配技能时回落全量（空队伍也要能起草稿）
  }, [skills, carriedSkillRefs]);

  /** 技能名索引（精确 → 去声调拼音；ADR-475 D2）。 */
  const skillIndex = useMemo(() => buildSkillNameIndex(skills ?? []), [skills]);
  const magicNames = useMemo(() => magics.map((m) => m.name), [magics]);
  const magicByName = useMemo(() => new Map(magics.map((m) => [m.name, m])), [magics]);
  /** 图鉴全量名（正式名 + 形态名；实体归一用）。 */
  const catalogNames = useMemo(
    () =>
      (families ?? []).flatMap((f) => [
        f.name,
        ...f.forms.map((x) => `${f.name}·${x.formName}`.replace(/·$/, '')),
      ]),
    [families],
  );

  /** 队内可指派成员（带头像；随机槽排除）。头像走形态级解析（iconUrl 种子为空，必须走图鉴）。 */
  const memberOptions: GamescriptMemberOption[] = useMemo(() => {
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

  const mutateStep = (index: number, patch: Partial<GamescriptStepJson>) => {
    apply(steps.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  };

  /**
   * 文本字段的宽松通道（步骤名称/备注）：**编辑中间态不做校验不回弹**——
   * 2026-12-12 用户实测反馈：拒收回弹导致「没法全删除重打」。文本只在
   * 读取态按 goal_unknown 等降级标注，不阻塞输入（契约 v1.1）。
   */
  const mutateStepLoose = (index: number, patch: Partial<GamescriptStepJson>) => {
    if (steps.length === 0) return;
    const next = steps.map((s, i) => (i === index ? { ...s, ...patch } : s));
    const schema = 'team_gamescript/v1' as const;
    onChange({ schema, vocab_version: vocab?.version ?? null, steps: next });
    setError(null);
  };

  const moveStep = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    [next[index], next[target]] = [next[target], next[index]];
    apply(next);
  };

  const removeStep = (index: number) => apply(steps.filter((_, i) => i !== index));

  /** ADR-471 S2：智能重排描述（2026-12-13 合并单调用版）。
   *  一次 LLM 调用出「精灵清单+步骤草稿」→ 指认面板 → 确认后本地改写+落卡。 */
  const askOnce = async (
    question: string,
    descriptionBody: string,
    /** 队伍上下文块（成员/携带技能/共鸣魔法清单——LLM 只做选择，不做命名）。 */
    teamBlocks: Array<{ title: string; body: string }> = [],
  ): Promise<{ raw: string; truncated: boolean }> => {
    // 档案在**调用时**解析（不再读渲染期快照）：用户刚登录/刚补拉完也能立即用，
    // 避免「点开设置页加载前 profile 恒 null」的时序卡死（2026-12-13 用户反馈）。
    const p = selectActiveProfile(useAiAssistantStore.getState());
    if (!p) throw new Error(t('team_edit_gamescript_gen_no_profile'));
    // 文案本体走 context 块（服务端 question 上限 1000 字符=413 闸；context 60K / ≤8 块）。
    const { text: clamped, truncated } = clampDescription(descriptionBody);
    const blocks = [{ title: '对局解说文案', body: clamped }, ...teamBlocks]
      .filter((b) => b.body.trim() !== '')
      .slice(0, 8);
    const call = async (): Promise<string> => {
      const ctrl = new AbortController();
      let raw = '';
      await askAssistant(
        {
          modelProfileId: p.id,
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
    // 上游中断（BYOK 端点侧瞬时断连常见）自动重试一次；400/401/413 等契约错误不重试。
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

  /** 图鉴全量名（memo 未就绪时补一次加载；loadPetCatalog 进程内缓存，代价可忽略）。 */
  const ensureCatalogNames = async (): Promise<string[]> => {
    if (catalogNames.length > 0) return catalogNames;
    const catalog = await loadPetCatalog();
    return catalog.flatMap((f) => [
      f.name,
      ...f.forms.map((x) => `${f.name}·${x.formName}`.replace(/·$/, '')),
    ]);
  };

  /** 队伍六槽成员名（去重保序；随机槽/空槽天然缺席）。 */
  const teamMemberNames = useMemo(
    () => [...new Set(team.slots.flatMap((s) => (s.pet ? [s.pet.name] : [])))],
    [team.slots],
  );

  /** 智能重排（单调用）：一次 LLM 调用出「精灵清单+步骤草稿」→ 指认面板。
   *  2026-12-13 实走反馈：两段串行调用时间翻倍且上游断连面翻倍 ⇒ 合并回单次；
   *  确认后本地完成「结构化描述 + 指认回刷 + 动作归一」落卡（无第二次调用）。 */
  const startSmartReorder = async () => {
    if (generating) return;
    if (!team.description.trim()) {
      setGenHint(t('team_edit_gamescript_gen_no_desc'));
      return;
    }
    // 档案兜底（2026-12-13）：未加载 / 上次失败 → 现场补拉一次，不再要求用户先去设置页。
    let profileNow = selectActiveProfile(useAiAssistantStore.getState());
    if (!profileNow) {
      setGenHint(t('team_edit_gamescript_gen_profile_loading'));
      await loadProfiles();
      profileNow = selectActiveProfile(useAiAssistantStore.getState());
      if (!profileNow) {
        const st = useAiAssistantStore.getState();
        setGenHint(
          t(st.profilesError ? 'team_edit_gamescript_gen_profile_error' : 'team_edit_gamescript_gen_no_profile'),
        );
        return;
      }
    }
    setGenHint(null);
    setGenerating(true);
    try {
      // 图鉴全量名（正式名+形态名；memo 已就绪时直接用，未就绪则等一次加载）
      const names = await ensureCatalogNames();
      const teamNames = teamMemberNames;
      // ADR-475：把队伍上下文交给 LLM（成员/携带技能/共鸣魔法清单），让它只做选择不做命名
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
        [...new Set(draft.pets)].slice(0, 12).map((raw) => {
          const r = normalizePetName(raw, { catalogNames: names, teamNames });
          return { raw, resolved: r.resolved, candidates: r.candidates ?? [], choice: r.resolved ?? '' };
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

  /** 成员身份 key（与 memberOptions / 步骤 member 同口径：form_id 缺省 = 键里缺席）。 */
  const memberKeyOf = (member: GamescriptStepJson['member']): string =>
    member ? JSON.stringify({ family_id: member.family_id, form_id: member.form_id }) : '';

  /** 动作展示名（结构化描述与卡片同源；skill 用正式名，item 用原文，switch=换入）。 */
  const actionLabelOf = (action: GamescriptActionJson): string => {
    if (action.type === 'switch_in') return t('team_edit_gamescript_action_switch');
    if (action.type === 'skill') return skillIndex.byRef.get(action.ref as number)?.name ?? String(action.ref);
    return String(action.ref ?? '');
  };

  /** 确认指认 → 本地完成「结构化描述 + 指认回刷 + 动作归一」落卡（无第二次 LLM 调用）。 */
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
            { family_id: s.pet!.familyId, ...(s.pet!.formId != null ? { form_id: s.pet!.formId! } : {}) },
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
      // 指认回刷双保险：步骤文本里仍残留的原文写法替换成正式名
      const pinned = applyPinsToSteps(draftSteps.slice(0, GAMESCRIPT_MAX_STEPS), pins);
      const applied = apply(pinned);
      const parts: string[] = [];
      // ADR-475 D1：描述区改为 steps 的**结构化投影**（不再依赖原文能否匹配；用户 2026-12-13 反馈
      // 「步骤都生成了原文还是那个鬼样子」）。写门拒收时不改描述，避免与卡片不一致。
      if (applied) {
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
      if (unresolvedMembers.length > 0) parts.push(t('team_edit_gamescript_gen_unresolved', { names: unresolvedMembers.join('、') }));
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

  const addAction = (index: number, action: GamescriptActionJson) => {
    const step = steps[index];
    if (step.actions.length >= GAMESCRIPT_MAX_ACTIONS) {
      setError([t('team_edit_gamescript_action_limit', { max: GAMESCRIPT_MAX_ACTIONS })]);
      return;
    }
    mutateStep(index, { actions: [...step.actions, action] });
  };

  return (
    <div data-testid="gamescript_section" style={{ marginTop: spacing.md }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm }}>
        <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{t('team_edit_gamescript_title')}</span>
        {steps.length > 0 && (
          <button
            data-testid="gamescript_clear_btn"
            onClick={() => apply([])}
            style={chipBtnStyle(colors.error)}
          >
            {t('team_edit_gamescript_clear')}
          </button>
        )}
      </div>
          <div style={{ ...typography.caption, color: colors.textSecondary, marginBottom: spacing.sm }}>
            {t('team_edit_gamescript_desc')}
          </div>
          {/* goal 词表提示（datalist；**仅提示不限定**——2026-12-12 用户裁定：步骤名称可直接输入） */}
          <datalist id="gamescript_goal_vocab_dl">
            {(vocab?.goals ?? []).map((g) => (
              <option key={g.id} value={g.name}>{g.definition || g.id}</option>
            ))}
          </datalist>

      {steps.map((step, i) => (
        <GamescriptStepCard
          key={i}
          step={step}
          index={i}
          stepCount={steps.length}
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
          onMove={(d) => moveStep(i, d)}
          onRemove={() => removeStep(i)}
          onAddAction={(a) => addAction(i, a)}
          onRemoveAction={(j) => mutateStep(i, { actions: step.actions.filter((_, k) => k !== j) })}
        />
      ))}

      {error && (
        <div data-testid="gamescript_errors" style={{ ...typography.caption, color: colors.error, marginBottom: spacing.sm }}>
          {t('team_edit_gamescript_invalid')}
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {error.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      {/* 指认自由路径：全图鉴选宠搜索（候选只是置顶排序，2026-12-13 用户反馈） */}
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

      {genHint && (
        <div data-testid="gamescript_gen_hint" style={{ ...typography.caption, color: colors.textSecondary, marginBottom: spacing.sm }}>
          {genHint}
        </div>
      )}

      {/* 指认面板（一段产出；确认后本地生成结构化描述 + 落卡——ADR-475 D1） */}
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

      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
        <button
          data-testid="gamescript_add_step"
          disabled={!vocab || vocab.goals.length === 0 || steps.length >= GAMESCRIPT_MAX_STEPS}
          onClick={() => apply([...steps, newGamescriptStep(vocab?.goals[0]?.name ?? '')])}
          style={chipBtnStyle(colors.primary)}
        >
          {steps.length === 0 ? t('team_edit_gamescript_add_first') : t('team_edit_gamescript_add_step')}
        </button>
        {/* ADR-471 S2：智能重排描述（两段式：实体指认 → 改写原文 → 步骤草稿；BYOK；D1 用户确认不变式） */}
        <button
          data-testid="gamescript_generate_btn"
          disabled={generating || steps.length >= GAMESCRIPT_MAX_STEPS}
          onClick={() => void startSmartReorder()}
          title={t('team_edit_gamescript_gen_title')}
          style={chipBtnStyle(colors.primary)}
        >
          {generating ? t('team_edit_gamescript_generating') : t('team_edit_gamescript_generate')}
        </button>
      </div>
      {vocab && vocab.version === null && (
        <span style={{ ...typography.caption, color: colors.textSecondary, marginLeft: spacing.sm }}>
          {t('team_edit_gamescript_vocab_missing')}
        </span>
      )}
    </div>
  );
}
