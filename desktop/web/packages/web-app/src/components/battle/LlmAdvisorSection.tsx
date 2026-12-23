/**
 * Web 战斗助手「LLM 讲解 / 深度档」区块（ADR-071 S1/S3 · ADR-074 批3 · ADR-082 三档化）。
 *
 * 三档模式（canonical 键 `assistant_advisor_mode`，与设置页/浮窗同一真相源）：
 * - local：纯本地（MCTS 引擎决策，零上传）——默认档（用户 2026-12-07 裁定）；本区块整体
 *   收起，只留一行提示；
 * - explain：本地决策 + LLM 讲解（须在设置页显式选择）；
 * - deep：LLM 深度参与（合法动作集内选招 + 校验回落 + 偏好上报服务端，ADR-082 拍板
 *   修订 ADR-074 D3「Web 不落库」；Windows 浮窗维持本地 JSONL）。
 *
 * 档位联动：storage 事件 + 2s 轮询双通道（SPA 跨标签页改档实时生效，照浮窗
 * AdvisorExplainSection 同构；早返回置于所有 hook 之后——Rules of Hooks #310 前科）。
 *
 * 与 Windows 浮窗 AdvisorExplainSection 的差异（ADR-073 D3/D5）：
 * - popular_builds 经服务端 common-builds 链（computeWebFormUid + fetchCommonBuilds），
 *   失败静默降级（增强能力，不阻断讲解）；
 * - ADR-082：revealedSkills / enemyConfigSource 由记录模式传入（手动录入 = 用户确认真值）。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, borderRadius } from '@loyshowdown/shared-ui';
import { useAiAssistantStore } from '../../stores/aiAssistantStore';
import { readFeatureLlm } from '../../stores/llmFeatureSelection';
import LlmModelPicker from '../aiAssistant/LlmModelPicker';
import { useFeatureLlm } from '../aiAssistant/useFeatureLlm';
import { engineAdviceRawForHost, explainAdvisorTurn, extractEnginePick } from '../../core/advisorExplain';
import { readAdvisorMode, writeAdvisorMode, type AdvisorMode } from '../../core/advisorMode';
import { deepDecisionValidate } from '../../wasm/battleCore';
import { reportAdvisorPreference, type AdvisorPreferenceRecord } from '../../api/aiAssistant';
import { computeWebFormUid } from '../../api/formationTemplates';
import { fetchCommonBuilds, type CommonBuildFormInput } from '../../api/commonBuilds';
import type { PetFormEntry } from '../../data/petCatalog';

export default function LlmAdvisorSection({
  historyLines,
  enemyForms,
  revealedSkills,
  enemyConfigSource = 'seed_default',
  myGamescript,
}: {
  /** D 块语料：引擎战报 log 尾部（ADR-073 D8）。 */
  historyLines: string[];
  /** 敌方形态列表（popular_builds 取数源；form 级身份，sidecar 传入）。 */
  enemyForms: PetFormEntry[];
  /** C 块：已揭示敌方技能（ADR-082 记录模式从揭示集传入；缺省空）。 */
  revealedSkills?: string[];
  /** 敌方配置来源口径（ADR-082：记录模式 = 'protocol' 用户确认真值）。 */
  enemyConfigSource?: 'seed_default' | 'protocol';
  /** RM-LINEUP-007 B：我方队卡剧本原始 JSON（`team_gamescript/v1`；缺省不渲染计划块）。 */
  myGamescript?: string;
}) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<'idle' | 'streaming' | 'done' | 'error'>('idle');
  const [text, setText] = useState('');
  const [notice, setNotice] = useState('');
  // 军师模式三档（ADR-082：canonical 键驱动，旧 deep checkbox 退役）——storage 事件 +
  // 2s 轮询双通道跟随设置页/跨标签页变更（照浮窗同构）。
  const [mode, setMode] = useState<AdvisorMode>(() => readAdvisorMode());
  useEffect(() => {
    const sync = () => setMode(readAdvisorMode());
    window.addEventListener('storage', sync);
    const timer = window.setInterval(sync, 2000);
    return () => {
      window.removeEventListener('storage', sync);
      window.clearInterval(timer);
    };
  }, []);
  const deep = mode === 'deep';
  // S3 先验开关（D2：默认不注入；键与浮窗一致）。所有 hook 置于 local 早返回之前。
  const [prior, setPrior] = useState(() => localStorage.getItem('assistant_deep_prior') === '1');
  const togglePrior = () => {
    setPrior((v) => {
      localStorage.setItem('assistant_deep_prior', v ? '0' : '1');
      return !v;
    });
  };
  /** 面板内 explain↔deep 快捷互切（写 canonical 键，与设置页同一真相源；local 去设置页切）。 */
  const toggleDeep = () => {
    const next: AdvisorMode = deep ? 'explain' : 'deep';
    writeAdvisorMode(next);
    setMode(next);
  };
  // 战斗页 LLM 讲解 = 独立对话位：模型 / 思考档按 battle_advisor 持久化（默认 off）；
  // local 档保持零网络：autoLoad 仅对云端档开启。
  const llm = useFeatureLlm('battle_advisor', { autoLoad: mode !== 'local' });

  /** S4：敌方形态 → form_uid → common-builds → popular_builds 映射（失败静默降级）。 */
  const fetchPopularBuilds = async (): Promise<Record<string, unknown> | undefined> => {
    if (enemyForms.length === 0) return undefined;
    try {
      const forms: CommonBuildFormInput[] = [];
      const namesByUid = new Map<string, string>();
      for (const f of enemyForms) {
        const uid = await computeWebFormUid({
          petName: f.petName,
          formName: f.formName,
          primaryType: f.primaryType,
          secondaryType: f.secondaryType ?? null,
          baseStats: f.baseStats,
        });
        namesByUid.set(uid, f.petName);
        forms.push({
          pet_form_uid: uid,
          base_stats: {
            hp: f.baseStats.hp,
            attack: f.baseStats.attack,
            magic_attack: f.baseStats.magicAttack,
            defense: f.baseStats.defense,
            magic_defense: f.baseStats.magicDefense,
            speed: f.baseStats.speed,
          },
        });
      }
      if (forms.length === 0) return undefined;
      const configs = await fetchCommonBuilds(forms);
      if (!configs) return undefined;
      const popular: Record<string, unknown> = {};
      for (const cfg of configs) {
        const name = namesByUid.get(cfg.pet_form_uid);
        if (name && !popular[name]) {
          popular[name] = {
            source: cfg.source,
            nature: cfg.nature_name,
            skills: cfg.skill_names,
            usage: cfg.usage_count,
          };
        }
      }
      return Object.keys(popular).length > 0 ? popular : undefined;
    } catch {
      return undefined; // 热门配置是增强能力，失败保持无 popular（ADR-060 口径）
    }
  };

  const run = async () => {
    if (readAdvisorMode() === 'local') return; // 纯本地档零上传（含切档竞态）
    let sel = readFeatureLlm('battle_advisor');
    if (!sel.profile) {
      // 三端同步修（2026-10-15，§6.6）：档案只在 AI 助手/模型档案/队伍编辑页加载过，
      // 直接进战斗页时本 store 为空 → 同款「未配置模型档案」假报。兜底补拉一次再判定。
      await useAiAssistantStore.getState().loadProfiles();
      sel = readFeatureLlm('battle_advisor');
    }
    if (!sel.profile) {
      // 2026-10-15 文案分流（L1-019）：「拉取失败」≠「未配置」（与浮窗同口径）。
      const st = useAiAssistantStore.getState();
      setPhase('error');
      setNotice(
        t(st.profilesError ? 'win_overlay_llm_explain_load_failed' : 'win_overlay_llm_explain_no_profile'),
      );
      return;
    }
    const profileId = sel.profile.id;
    setPhase('streaming');
    setText('');
    setNotice('');
    const popularBuilds = await fetchPopularBuilds();
    if (readAdvisorMode() === 'local') {
      setPhase('idle');
      setText('');
      return;
    }
    const result = await explainAdvisorTurn(
      profileId,
      {
        onDelta: (delta) => setText((prev) => prev + delta),
        onDone: () => setPhase('done'),
        onError: (message) => {
          setPhase('error');
          setNotice(message);
          setText(''); // ADR-459 P1-2：流失败 / 撤回必须清空已流出的正文
        },
      },
      {
        historyLines,
        revealedSkills: revealedSkills ?? [],
        enemyConfigSource,
        mode: deep ? 'deep' : 'explain',
        popularBuilds,
        includeEnginePrior: deep && prior,
        myGamescript,
      },
      sel.thinkingLevel,
    );
    if (!result) {
      // 流失败已由 onError 落真实原因——保留它，不被「无上下文」覆盖。
      setPhase('error');
      setText('');
      setNotice((prev) => prev || t('win_overlay_llm_explain_no_context'));
      return;
    }
    if (deep) {
      // S3：深度档输出过合法动作集校验（非法/解析失败回落引擎首选；ADR-082 起回落目标
      // 主锚 my_recommendation.action_id，不再恒 null 退化合法集首项）。
      // ADR-460 P2-2b 读数接缝：worker 宿主形态优先取 Worker 装配回传（新鲜度判在内）。
      const enginePick = extractEnginePick(engineAdviceRawForHost());
      const verdict = deepDecisionValidate(result.rawOutput, enginePick, enemyConfigSource);
      if (verdict) {
        const action = verdict.final_action ?? '?';
        setNotice(
          verdict.status === 'accepted'
            ? t('win_overlay_llm_deep_accept', { action })
            : t('win_overlay_llm_deep_fallback', { action }),
        );
        // ADR-082（2026-10-04 用户拍板）：偏好上报服务端（修订 ADR-074 D3 不落库口径；
        // has_seed_default 保留——训练侧按 L1-019 过滤近似样本）。失败静默（F9）。
        const record = verdict.record as unknown as AdvisorPreferenceRecord | undefined;
        if (record) void reportAdvisorPreference(record, 'web_assistant');
      }
    }
  };

  // 纯本地档：整块收起（零上传承诺显式化——无任何上传通道）。
  if (mode === 'local') {
    return (
      <div style={{ marginTop: 8, borderTop: `1px solid ${colors.border}`, paddingTop: 8 }}>
        <div style={{ fontSize: 10, color: colors.textTertiary }}>{t('win_overlay_llm_local_mode_note')}</div>
      </div>
    );
  }

  const busy = phase === 'streaming';
  return (
    <div style={{ marginTop: 8, borderTop: `1px solid ${colors.border}`, paddingTop: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, flexWrap: 'wrap' }}>
        {/* 档位徽标（ADR-071 D1 三档可视化） */}
        <span
          data-testid="llm_advisor_mode_badge"
          style={{
            fontSize: 10,
            padding: '1px 6px',
            borderRadius: borderRadius.r6,
            border: `1px solid ${deep ? colors.warning : colors.primary}`,
            color: deep ? colors.warning : colors.primary,
          }}
        >
          {t(deep ? 'win_settings_advisor_mode_deep' : 'win_settings_advisor_mode_explain')}
        </span>
        {/* 面板内 explain↔deep 快捷互切（与浮窗同形态；写 canonical 键） */}
        <label style={{ fontSize: 11, color: colors.textSecondary, display: 'flex', alignItems: 'center', gap: 4 }}>
          <input type="checkbox" checked={deep} onChange={toggleDeep} />
          {t('win_overlay_llm_deep_toggle')}
        </label>
        {deep && (
          <label style={{ fontSize: 11, color: colors.textSecondary, display: 'flex', alignItems: 'center', gap: 4, marginLeft: 8 }}>
            <input type="checkbox" checked={prior} onChange={togglePrior} />
            {t('win_overlay_llm_prior_toggle')}
          </label>
        )}
        <span style={{ marginLeft: 'auto' }}>
          <LlmModelPicker
            profiles={llm.profiles}
            profileId={llm.profileId}
            thinkingLevel={llm.thinkingLevel}
            onSelectProfile={llm.setProfile}
            onSelectThinking={llm.setThinkingLevel}
            disabled={phase === 'streaming'}
            testId="battle_advisor_model_picker"
          />
        </span>
      </div>
      {/* D8 隐私明示：开启云端档即上传对局状态；深度档决策偏好上报用于训练（ADR-082） */}
      <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 4 }}>
        {t('win_overlay_llm_privacy_note')}
        {deep && ` ${t('manual_record_pref_report_note')}`}
      </div>
      <button
        type="button"
        onClick={run}
        disabled={busy}
        style={{
          marginTop: 6,
          fontSize: 12,
          padding: '6px 12px',
          borderRadius: borderRadius.md,
          border: `1px solid ${colors.borderStrong}`,
          background: colors.surface,
          color: colors.text,
          cursor: busy ? 'default' : 'pointer',
          opacity: busy ? 0.6 : 1,
        }}
      >
        {busy ? t('win_overlay_llm_explain_streaming') : t('win_overlay_llm_explain')}
      </button>
      {notice && <div style={{ fontSize: 12, color: colors.warning, marginTop: 4 }}>{notice}</div>}
      {text && (
        <div style={{ fontSize: 12, color: colors.text, marginTop: 6, whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
          {text}
        </div>
      )}
    </div>
  );
}
