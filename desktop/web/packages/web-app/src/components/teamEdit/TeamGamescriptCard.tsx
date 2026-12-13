/**
 * 队伍编辑页「打法步骤」区（ADR-464 S2 / D6）。
 *
 * 形态：每步一卡四件套 = goal **自由输入**（词表 datalist 仅提示，2026-12-12 用户裁定）/ 成员
 * 选择器（队内槽位，**存储落身份** {family_id, form_id}，禁槽位下标 CORR-LINEUP-022）/
 * 动作列表（技能=协议 id 选择器、道具=**自由名称**〔常用清单仅提示〕、switch_in）/
 * 备注（≤200 字）。可增删、可排序；上限 8 步 × 8 动作（契约 §1）。
 *
 * 作者面**不出现**谓词、权重、版本号（ADR-464 D6：作者面 ≠ 数据模型）。
 * **保真纪律**：云端带来的未知 goal / 无法解析的动作 / 不在队中的成员，原样保留可删除，
 * 选择器绝不静默归一（D10 读取态降级在编辑器回显同样适用）；整份结构校验
 * （validateGamescript）不过的变更**拒收**（提示错误、UI 回弹），队伍保存永不被剧本阻塞。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌）、L2-011（复用 loadGoalVocab/loadSkillCatalog）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { borderRadius, colors, spacing, typography } from '@loyshowdown/shared-ui';
import { selectActiveProfile, useAiAssistantStore } from '../../stores/aiAssistantStore';
import { AiAssistantHttpError, askAssistant } from '../../api/aiAssistant';
import { loadPetCatalog, type PetFamily } from '../../data/petCatalog';
import { PetSelectionDialog } from '../petSelection/PetSelectionDialog';
import type { Team } from '../../data/teamStore';
import {
  GAMESCRIPT_MAX_ACTIONS,
  GAMESCRIPT_MAX_NOTE,
  GAMESCRIPT_MAX_STEPS,
  GAMESCRIPT_SUGGESTED_ITEMS,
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
import {
  applyPinsToSteps,
  buildExtractionQuestion,
  clampDescription,
  draftToSteps,
  parseExtractionDraft,
  rewriteDescription,
} from '../../data/gamescriptExtract';

export interface TeamGamescriptCardProps {
  team: Team;
  value: TeamGamescriptJson | null;
  onChange: (next: TeamGamescriptJson | null) => void;
  /** ADR-471 需求一：智能重排确认后把描述改写为正式名结构化版本（用户 2026-12-13 明确要求）。 */
  onDescriptionChange?: (next: string) => void;
  t: (key: string, options?: Record<string, unknown>) => string;
}

/** 从队伍值取规范 steps（畸形值按空处理——渲染层 parseTeamGamescript 负责降级展示）。 */
function stepsOf(value: TeamGamescriptJson | null): GamescriptStepJson[] {
  if (!value || value.schema !== 'team_gamescript/v1' || !Array.isArray(value.steps)) return [];
  return value.steps as GamescriptStepJson[];
}

const rowStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: spacing.sm,
  flexWrap: 'wrap' as const,
};

const selectStyle: React.CSSProperties = {
  padding: '6px 8px',
  borderRadius: borderRadius.sm,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  color: colors.text,
  fontSize: 13,
  maxWidth: 260,
};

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
  const [error, setError] = useState<string[] | null>(null);
  const [skillPicking, setSkillPicking] = useState<number | null>(null); // 正在加技能的步下标
  const [itemPicking, setItemPicking] = useState<number | null>(null); // 正在加共鸣魔法的步下标
  const [itemDraft, setItemDraft] = useState('');
  // ── ADR-471 S2：智能重排描述（两段式，用户 2026-12-13 定义流程）──
  // 一段=实体分析+指认面板（模糊精灵列候选）；二段=改写原文+生成步骤草稿。
  const profile = useAiAssistantStore(selectActiveProfile);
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
  }, []);

  // 步骤动作的技能选择器 = **队伍实际携带的技能**（2026-12-13 用户反馈：不出全量图鉴）。
  const carriedSkills = useMemo(() => {
    if (!skills) return null;
    const carried = new Set<number>();
    for (const slot of team.slots) {
      if (slot.pet) for (const sid of slot.pet.skills) carried.add(sid);
    }
    const list = skills.filter((s) => carried.has(s.ref));
    return list.length > 0 ? list : skills; // 队伍还没配技能时回落全量（空队伍也要能起草稿）
  }, [skills, team.slots]);

  const steps = useMemo(() => stepsOf(value), [value]);

  /** 应用一次变更：结构校验不过 = 拒收（提示 + 不落值，受控组件自动回弹）。 */
  const apply = (nextSteps: GamescriptStepJson[]) => {
    if (nextSteps.length === 0) {
      setError(null);
      onChange(null);
      return;
    }
    const next: TeamGamescriptJson = {
      schema: 'team_gamescript/v1',
      vocab_version: vocab?.version ?? null,
      steps: nextSteps,
    };
    const errors = validateGamescript(next);
    if (errors.length > 0) {
      setError(errors);
      return;
    }
    setError(null);
    onChange(next);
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

  /** ADR-471 S2：智能重排描述（两段式，用户 2026-12-13 定义流程）。
   *  一段=实体分析+指认面板（模糊精灵列候选）；二段=改写原文+生成步骤草稿。 */
  const loadLlmCtx = async () => {
    const [catalog, skillEntries] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
    const catalogNames = catalog.flatMap((f) => [
      f.name,
      ...f.forms.map((x) => `${f.name}·${x.formName}`.replace(/·$/, '')),
    ]);
    const skillNameById = new Map(skillEntries.map((s) => [s.name, s.gameSkillId ?? s.id]));
    return { catalogNames, skillNameById };
  };

  const askOnce = async (
    question: string,
    descriptionBody: string,
  ): Promise<{ raw: string; truncated: boolean }> => {
    if (!profile) throw new Error(t('team_edit_gamescript_gen_no_profile'));
    // 文案本体走 context 块（服务端 question 上限 1000 字符=413 闸；context 60K）。
    const { text: clamped, truncated } = clampDescription(descriptionBody);
    const call = async (): Promise<string> => {
      const ctrl = new AbortController();
      let raw = '';
      await askAssistant(
        {
          modelProfileId: profile.id,
          question,
          style: 'fact',
          ephemeral: true,
          historyLimit: 0,
          context: { kind: 'team_edit', blocks: [{ title: '对局解说文案', body: clamped }] },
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

  /** 一段（合并单调用版）：一次 LLM 调用出「精灵清单+步骤草稿」→ 指认面板。
   *  2026-12-13 实走反馈：两段串行调用时间翻倍且上游断连面翻倍 ⇒ 合并回单次；
   *  「改写原文」在确认后用本地替换完成（无第二次调用），指认语义不变。 */
  const startSmartReorder = async () => {
    if (generating) return;
    if (!team.description.trim()) {
      setGenHint(t('team_edit_gamescript_gen_no_desc'));
      return;
    }
    if (!profile) {
      setGenHint(t('team_edit_gamescript_gen_no_profile'));
      return;
    }
    setGenHint(null);
    setGenerating(true);
    try {
      const catalogNames = (await loadPetCatalog()).map((f) => f.name);
      const teamNames = team.slots.flatMap((s) => (s.pet ? [s.pet.name] : []));
      const { raw, truncated } = await askOnce(buildExtractionQuestion(), team.description);
      const draft = parseExtractionDraft(raw);
      if (!draft || draft.steps.length === 0) {
        setGenHint(t('team_edit_gamescript_gen_empty'));
        return;
      }
      draftRef.current = draft;
      if (truncated) setGenHint(t('team_edit_gamescript_gen_truncated'));
      setEntityList(
        [...new Set(draft.pets)].slice(0, 12).map((raw) => {
          const r = normalizePetName(raw, { catalogNames, teamNames });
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

  /** 确认指认 → 本地完成「描述改写 + 指认回刷」落卡（无第二次 LLM 调用——时间减半）。 */
  const confirmEntitiesAndGenerate = async () => {
    const pins = new Map<string, string>();
    for (const e of entityList) {
      if (e.choice && e.choice !== e.raw) pins.set(e.raw, e.choice);
    }
    setGenHint(null);
    setGenerating(true);
    try {
      const rewritten = rewriteDescription(team.description, pins);
      // 需求一：描述原文 → 结构化内容（正式名版）随确认落回描述区（用户 2026-12-13 明确要求）
      if (rewritten !== team.description) onDescriptionChange?.(rewritten);
      const { catalogNames, skillNameById } = await loadLlmCtx();
      const teamNames = team.slots.flatMap((s) => (s.pet ? [s.pet.name] : []));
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
        normalizeCtx: { catalogNames, teamNames, aliasMap: pins },
        skillNameById,
        memberByName,
      });
      // 指认回刷双保险：步骤文本里仍残留的原文写法替换成正式名
      const pinned = applyPinsToSteps(draftSteps.slice(0, GAMESCRIPT_MAX_STEPS), pins);
      apply(pinned);
      const parts: string[] = [];
      if (rewritten !== team.description) parts.push(t('team_edit_gamescript_desc_rewritten'));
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

  // ── 选择器数据 ──
  const memberOptions = useMemo(
    () =>
      team.slots
        .map((slot, i) => ({ slot: slot, i }))
        .filter(({ slot }) => slot.slotType !== 'random' && slot.pet)
        .map(({ slot, i }) => ({
          key: JSON.stringify({ family_id: slot.pet!.familyId, form_id: slot.pet!.formId ?? undefined }),
          label: `${i + 1}·${slot.pet!.name}`,
          member: { family_id: slot.pet!.familyId, ...(slot.pet!.formId != null ? { form_id: slot.pet!.formId! } : {}) },
        })),
    [team.slots],
  );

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

      {steps.map((step, i) => {
        const memberKey = step.member ? JSON.stringify({ family_id: step.member.family_id, form_id: step.member.form_id }) : '';
        const memberKnown = !step.member || memberOptions.some((o) => o.key === memberKey);
        return (
          <div
            key={i}
            data-testid={`gamescript_step_${i}`}
            style={{
              border: `1px solid ${colors.border}`,
              borderRadius: borderRadius.md,
              padding: spacing.sm,
              marginBottom: spacing.sm,
              display: 'flex',
              flexDirection: 'column',
              gap: spacing.sm,
            }}
          >
            <div style={rowStyle}>
              <span style={{ ...typography.caption, color: colors.textSecondary, minWidth: 44 }}>
                {t('team_edit_gamescript_step', { index: i + 1 })}
              </span>
              {/* goal 自由输入（词表 datalist 仅提示）；文本走宽松通道——删光重打不被回弹 */}
              <input
                data-testid={`gamescript_goal_${i}`}
                list="gamescript_goal_vocab_dl"
                value={step.goal}
                onChange={(e) => mutateStepLoose(i, { goal: e.target.value })}
                placeholder={(vocab?.goals ?? [])[0]?.name ? `例如：${vocab!.goals[0].name}` : t('team_edit_gamescript_goal_input_placeholder')}
                style={{ ...selectStyle, minWidth: 200 }}
                aria-label={t('team_edit_gamescript_goal_label')}
              />
              <select
                data-testid={`gamescript_member_${i}`}
                value={memberKnown ? memberKey : '__missing__'}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === '') mutateStep(i, { member: null });
                  else if (v === '__missing__') return; // 保留原值（成员缺失仅可删除/改选）
                  else {
                    const o = memberOptions.find((x) => x.key === v);
                    if (o) mutateStep(i, { member: o.member });
                  }
                }}
                style={selectStyle}
                aria-label={t('team_edit_gamescript_member_label')}
              >
                <option value="">{t('team_edit_gamescript_member_none')}</option>
                {!memberKnown && step.member && (
                  <option value="__missing__">{t('team_edit_gamescript_member_missing')}</option>
                )}
                {memberOptions.map((o) => (
                  <option key={o.key} value={o.key}>{o.label}</option>
                ))}
              </select>
              <span style={{ flex: 1 }} />
              {/* 顺序/删除用文字按钮（2026-12-12 用户反馈：↑↓× 含义不可读） */}
              <button disabled={i === 0} onClick={() => moveStep(i, -1)} style={{ ...chipBtnStyle(colors.textSecondary), border: 'none' }}>{t('team_edit_gamescript_move_up')}</button>
              <button disabled={i === steps.length - 1} onClick={() => moveStep(i, 1)} style={{ ...chipBtnStyle(colors.textSecondary), border: 'none' }}>{t('team_edit_gamescript_move_down')}</button>
              <button onClick={() => removeStep(i)} style={{ ...chipBtnStyle(colors.error), border: 'none' }}>{t('team_edit_gamescript_remove')}</button>
            </div>

            <div style={rowStyle}>
              <span style={{ ...typography.caption, color: colors.textSecondary }}>{t('team_edit_gamescript_actions_label')}</span>
              {step.actions.map((a, j) => {
                const label =
                  a.type === 'switch_in'
                    ? t('team_edit_gamescript_action_switch')
                    : a.type === 'item'
                      ? `${t('team_edit_gamescript_action_item')}·${String(a.ref)}`
                      : `${t('team_edit_gamescript_action_skill')}·${skills?.find((s) => s.ref === a.ref)?.name ?? String(a.ref)}`;
                const bad = a.type === 'skill' && !isLegalSkillRef(a.ref);
                return (
                  <span
                    key={j}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '2px 8px',
                      borderRadius: borderRadius.sm,
                      fontSize: 12,
                      color: bad ? colors.error : colors.text,
                      border: `1px solid ${bad ? colors.error : colors.border}`,
                    }}
                  >
                    {label}
                    <button
                      aria-label={`${t('team_edit_gamescript_action_remove')} ${j + 1}`}
                      onClick={() => mutateStep(i, { actions: step.actions.filter((_, k) => k !== j) })}
                      style={{ border: 'none', background: 'transparent', color: colors.textSecondary, cursor: 'pointer', padding: 0 }}
                    >
                      ×
                    </button>
                  </span>
                );
              })}
              {skillPicking === i ? (
                <select
                  autoFocus
                  value=""
                  onChange={(e) => {
                    const ref = Number(e.target.value);
                    setSkillPicking(null);
                    if (Number.isFinite(ref) && ref > 0) addAction(i, { type: 'skill', ref });
                  }}
                  onBlur={() => setSkillPicking(null)}
                  style={selectStyle}
                >
                  <option value="">{t('team_edit_gamescript_skill_pick')}</option>
                  {(carriedSkills ?? []).map((s) => (
                    <option key={s.ref} value={s.ref}>{s.name}</option>
                  ))}
                </select>
              ) : (
                <button data-testid={`gamescript_add_skill_${i}`} onClick={() => setSkillPicking(i)} style={chipBtnStyle(colors.primary)}>
                  {t('team_edit_gamescript_action_add_skill')}
                </button>
              )}
              {itemPicking === i ? (
                <>
                  <input
                    autoFocus
                    data-testid={`gamescript_item_input_${i}`}
                    list="gamescript_item_suggest_dl"
                    value={itemDraft}
                    placeholder={t('team_edit_gamescript_item_input_placeholder')}
                    onChange={(e) => setItemDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const name = itemDraft.trim();
                        if (name) {
                          addAction(i, { type: 'item', ref: name });
                          setItemDraft('');
                          setItemPicking(null);
                        }
                      } else if (e.key === 'Escape') {
                        setItemPicking(null);
                        setItemDraft('');
                      }
                    }}
                    style={{ ...selectStyle, width: 160 }}
                    aria-label={t('team_edit_gamescript_item_input_placeholder')}
                  />
                  <datalist id="gamescript_item_suggest_dl">
                    {GAMESCRIPT_SUGGESTED_ITEMS.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                  <button
                    data-testid={`gamescript_item_confirm_${i}`}
                    onClick={() => {
                      const name = itemDraft.trim();
                      if (!name) return;
                      addAction(i, { type: 'item', ref: name });
                      setItemDraft('');
                      setItemPicking(null);
                    }}
                    style={chipBtnStyle(colors.primary)}
                  >
                    {t('team_edit_gamescript_item_confirm')}
                  </button>
                </>
              ) : (
                <button
                  data-testid={`gamescript_add_item_${i}`}
                  onClick={() => {
                    setItemPicking(i);
                    setItemDraft('');
                  }}
                  style={chipBtnStyle(colors.primary)}
                >
                  {t('team_edit_gamescript_action_add_item')}
                </button>
              )}
              <button
                data-testid={`gamescript_add_switch_${i}`}
                onClick={() => {
                  // 换入必须有换入的精灵（= 该步成员）；没选先提示（2026-12-13 用户反馈）
                  if (!step.member) {
                    setGenHint(t('team_edit_gamescript_switch_need_member'));
                    return;
                  }
                  addAction(i, { type: 'switch_in' });
                }}
                style={chipBtnStyle(colors.primary)}
              >
                {t('team_edit_gamescript_action_add_switch')}
              </button>
            </div>

            <input
              data-testid={`gamescript_note_${i}`}
              value={step.note ?? ''}
              maxLength={GAMESCRIPT_MAX_NOTE}
              placeholder={t('team_edit_gamescript_note_placeholder')}
              onChange={(e) => mutateStepLoose(i, { note: e.target.value === '' ? null : e.target.value })}
              style={{
                ...selectStyle,
                width: '100%',
                maxWidth: 'none',
                boxSizing: 'border-box',
              }}
            />
          </div>
        );
      })}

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

      {/* 指认面板（一段产出：模糊精灵列候选，用户确定后二段改写原文+生成步骤——用户 2026-12-13 定义流程） */}
      {phase === 'entities' && (
        <div data-testid="gamescript_entity_panel" style={{ border: `1px solid ${colors.border}`, borderRadius: borderRadius.md, padding: spacing.sm, marginBottom: spacing.sm }}>
          <div style={{ ...typography.caption, fontWeight: 700, color: colors.text, marginBottom: spacing.sm }}>
            {t('team_edit_gamescript_entity_title')}
          </div>
          {entityList.map((e, i) => (
            <div key={e.raw} data-testid={`gamescript_entity_${i}`} style={{ ...rowStyle, marginBottom: spacing.xs }}>
              <span style={{ ...typography.caption, color: colors.text, minWidth: 120 }}>{e.raw}</span>
              <select
                data-testid={`gamescript_entity_choice_${i}`}
                value={e.choice}
                onChange={(ev) => {
                  const v = ev.target.value;
                  setEntityList((list) => list.map((x, k) => (k === i ? { ...x, choice: v } : x)));
                }}
                style={selectStyle}
                aria-label={t('team_edit_gamescript_entity_label')}
              >
                <option value="">{t('team_edit_gamescript_entity_keep')}</option>
                {/* 从图鉴搜索自选的名字不在候选里 ⇒ 动态补一个选项（否则受控 select 无匹配项显示空白，像「没代入」） */}
                {e.choice !== '' && e.resolved !== e.choice && !e.candidates.some((c) => c.split('·')[0] === e.choice) && (
                  <option value={e.choice}>{e.choice}（已自选）</option>
                )}
                {e.resolved && e.resolved !== e.choice && <option value={e.resolved}>{e.resolved}</option>}
                {e.candidates
                  .filter((c) => c.split('·')[0] !== e.resolved && c.split('·')[0] !== e.choice)
                  .map((c) => (
                    <option key={c} value={c.split('·')[0]}>{c.split('·')[0]}</option>
                  ))}
                {e.resolved === null && e.candidates.length === 0 && e.choice === '' && (
                  <option value="">{t('team_edit_gamescript_entity_unknown')}</option>
                )}
              </select>
              {/* 候选之外的自由路径：复用图鉴选宠搜索（ADR-129 指认链入口；2026-12-13 用户反馈
                  「最可能的置顶但不应该只有这些」——候选只是置顶排序，全图鉴都可搜可选） */}
              <button
                data-testid={`gamescript_entity_search_${i}`}
                onClick={() => setEntitySearchIdx(i)}
                style={chipBtnStyle(colors.textSecondary)}
              >
                {t('team_edit_gamescript_entity_search')}
              </button>
            </div>
          ))}
          <button
            data-testid="gamescript_entity_confirm"
            disabled={generating}
            onClick={() => void confirmEntitiesAndGenerate()}
            style={{ ...chipBtnStyle(colors.primary), marginTop: spacing.sm }}
          >
            {generating ? t('team_edit_gamescript_generating') : t('team_edit_gamescript_entity_confirm')}
          </button>
        </div>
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
