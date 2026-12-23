// @theme-fixed: 军师拟人化形象（气泡白底/墨黑描边/漫画硬阴影）固定视觉语言，不随应用主题；语义色（colors.error 等）仍走令牌
/**
 * 阵容编辑页 AI 军师悬浮球（ADR-060 M4 · AD-7 UI 形态契约）
 *
 * 用户拍板（2026-09-24）：「最好能够做成悬浮球然后拟人化的出来一个类似漫画的气泡那样的
 * 效果，然后点击悬浮球后会出现一个小输入框，和回车的按钮，点击或者直接回车就能够发送」。
 *
 * 形态：
 * - 右下角 fixed 悬浮球（拟人化军师头像 + 待机呼吸动效，animation.durationNormal 令牌）；
 * - 球旁漫画对话气泡（军师主动说话位 = 上下文提示语；白底黑描边 + 气泡尾巴）；
 * - 点击展开面板：军师气泡消息流 + 小输入框 + 发送按钮（Enter 直发，Shift+Enter 换行）。
 *
 * 逻辑：复用 aiAssistantStore（BYOK 档案/流式/会话），问题自动注入阵容上下文前缀
 * （stress 摘要 = 克属弱点 + 热门威胁，wasm 本地计算零计费）；LLM 回复经 AiMarkdown 渲染，
 * 数值结论一律来自 wasm 注入文本（F8：LLM 不产数值）。
 *
 * 合规：L1-003（UI 仅渲染）/ L1-007（令牌：颜色/圆角/阴影/动效取 tokens.generated）/
 * L2-008（单组件 <200 行样式不计）/ §6.6（Windows 经 @web/* 同源复用）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { borderRadius, colors, shadows, spacing, getTypeName } from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';
import { useAiAssistantStore } from '../../stores/aiAssistantStore';
import { stripProposalBlocks } from '../../utils/proposalFence';
import { aiErrorTextKey } from '../aiAssistant/aiErrorText';
import LlmModelPicker from '../aiAssistant/LlmModelPicker';
import { useFeatureLlm } from '../aiAssistant/useFeatureLlm';
import { readFeatureLlm } from '../../stores/llmFeatureSelection';
import type { AnalysisMember } from './TeamAnalysisCard';
import { teamWeaknessCounts, teamResistanceCounts, teamCoverage } from '../../core/teamAnalysis';
import type { TypeChart } from '../../data/typeChartCatalog';
import type { AskContextPayload, AiTeamProposalView } from '../../api/aiAssistant';

/** i18n 翻译函数形态（TFunction 的结构子集，避免直接依赖 i18next 类型；options 供插值用） */
type TFn = (key: string, options?: Record<string, unknown>) => string;

/** 悬浮球军师 props（上下文注入面） */
export interface AdvisorFloatBallProps {
  chart: TypeChart;
  members: AnalysisMember[];
  /**
   * 配队接地上下文（ADR-076 P2）：完整队伍配置 + 引擎分析，由 TeamEditPage 构造
   * （该页持有 families/skillMap 全量映射）。经 ask 的 context 字段注入服务端
   * 【用户上下文】块——取代旧的 3 行 question 前缀（受 1000 字符闸限制）。
   * null = 无队伍数据（不发 context）。
   */
  teamContext: AskContextPayload | null;
  /**
   * 提案采纳回调（ADR-076 P3a）：用户点提案卡「带入队伍」时触发；
   * 写槽逻辑（性格全名/技能 id/槽位选择）由 TeamEditPage 持有（同 adoptV2Pick 链路域）。
   */
  onAdoptProposal: (proposal: AiTeamProposalView) => void;
}

/** 气泡停留时长（2026-11-23 用户口径：3 秒后默认收起）。 */
const IDLE_BUBBLE_MS = 3000;

/**
 * 会话级轮换游标（2026-11-23 用户口径：**每次进入页面 / 换队伍时换下一句**）。
 *
 * 放模块作用域而不是 state：组件随路由卸载/重挂后仍要接着往下轮，
 * 否则「每次进入页面」都会退回第 1 句。不落盘（刷新/换标签页重来即可）。
 */
let idleSpeechCursor = 0;

/**
 * 军师待机语池（本地生成，零 LLM；**每条都来自该队伍的真实分析值**，不造数据）。
 *
 * 轮换语池（用户 2026-11-23 拍板：先 5 条）：
 * 1. 最大弱点（被该系克制只数最多）
 * 2. 第二弱点（换一种系，避免两句都是同一个属性）
 * 3. 多点开花（前三个弱点系各≥3 只）
 * 4. 抵抗太薄（对最大威胁系全队能扛的只数 ≤1）
 * 5. 引导句（不带数据）
 * 无弱点数据时退回「打击面」提示 / 健康态。
 */
function idleSpeechPool(chart: TypeChart, members: AnalysisMember[], t: TFn): string[] {
  if (members.length === 0) return [t('assistant_floatball_idle_empty')];
  const weakness = teamWeaknessCounts(chart, members);
  const resistance = teamResistanceCounts(chart, members);
  const coverage = teamCoverage(chart, members.flatMap((m) => m.skillTypes));
  // 说人话（用户 2026-09-24 口径）：不写「grass×4」——英文枚举不符合 UI 规范 §3.3，
  // 且「×N」极易被读成伤害倍率；属性名取 shared-ui getTypeName（中文唯一真相源 CORR-LINEUP-001）。
  const ranked = Object.entries(weakness)
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const pool: string[] = [];
  const typeName = (type: string): string => getTypeName(t, type);

  if (ranked[0]) {
    pool.push(
      t('assistant_floatball_weak_phrase', { count: ranked[0][1], type: typeName(ranked[0][0]) }) +
        t('assistant_floatball_idle_tail'),
    );
  }
  if (ranked[1]) {
    pool.push(t('assistant_floatball_weak_second', { count: ranked[1][1], type: typeName(ranked[1][0]) }));
  }
  if (ranked.length >= 3 && ranked[2][1] >= 3) {
    const types = ranked.slice(0, 3).map(([type]) => typeName(type)).join(t('assistant_floatball_list_sep'));
    pool.push(t('assistant_floatball_weak_multi', { types, count: ranked[2][1] }));
  }
  if (ranked[0]) {
    const thin = resistance[ranked[0][0]] ?? 0;
    if (thin <= 1) pool.push(t('assistant_floatball_resist_thin', { count: thin, type: typeName(ranked[0][0]) }));
  }
  if (pool.length === 0) {
    // 没有 ≥2 只的弱点：说打击面 / 健康态，别硬编弱点。
    pool.push(
      coverage.superEffective.size === 0
        ? t('assistant_floatball_coverage_hint') + t('assistant_floatball_idle_tail')
        : t('assistant_floatball_idle_ok'),
    );
  }
  pool.push(t('assistant_floatball_nudge'));
  return pool;
}

export function AdvisorFloatBall({ chart, members, teamContext, onAdoptProposal }: AdvisorFloatBallProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [localWarn, setLocalWarn] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // 只看隔离消息（2026-10-06 审计 C-P2-5）：配队对话与 AI 助手主页分域——
  // 主页过滤 isolated，此处只取 isolated；换队伍时 TeamEditPage 调 pruneIsolatedMessages 清空。
  // 注意：**必须先订阅原始数组、再用 useMemo 派生**（2026-10-06 修复 React #185）——
  // zustand v5 已移除内建浅比较，选择器里 .filter 每次返回新数组会让 useSyncExternalStore
  // 快照恒不稳定，触发「Maximum update depth exceeded」无限更新。
  const allMessages = useAiAssistantStore((s) => s.messages);
  const messages = useMemo(() => allMessages.filter((m) => m.isolated), [allMessages]);
  const streaming = useAiAssistantStore((s) => s.streaming);
  const ask = useAiAssistantStore((s) => s.ask);
  const stop = useAiAssistantStore((s) => s.stop);
  const pruneIsolatedMessages = useAiAssistantStore((s) => s.pruneIsolatedMessages);
  // 配队悬浮球 = 独立对话位：模型 / 思考档按 team_assistant 功能持久化
  const llm = useFeatureLlm('team_assistant');
  const hasProfile = llm.profiles.length > 0;

  // ADR-136 即时对话（2026-10-16 用户口径「这些都是即时的，不需要历史记录」）：
  // 关闭浮球即清本轮配对对话，重开是新语境；换队伍清空的既有逻辑（TeamEditPage）不变。
  // 只在**空闲态**清（streaming 守卫）：关闭时若有在流式输出（activeController 全局单例，
  // 可能是其他界面的流），等流结束再清——不中断他人、也不留幽灵消息。
  useEffect(() => {
    if (!open && !streaming) pruneIsolatedMessages();
  }, [open, streaming, pruneIsolatedMessages]);

  // 待机语池 + 轮换（2026-11-23 用户口径）：每次进入页面 / 换队伍各前进一句；
  // 队伍指纹 = 名字+属性，避免同队重渲染时误轮换。
  const membersKey = members.map((m) => `${m.name}:${m.types.join('+')}`).join('|');
  const speechPool = useMemo(
    () => idleSpeechPool(chart, members, t),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 用队伍指纹代替 members 引用，避免每次渲染换池
    [chart, membersKey, t],
  );
  const [speechIndex, setSpeechIndex] = useState(0);
  // 气泡可见性：每次出现（进入页面 / 换队伍 / 关掉面板）显示 IDLE_BUBBLE_MS 后自动收起。
  const [bubbleVisible, setBubbleVisible] = useState(true);

  useEffect(() => {
    const poolLen = Math.max(speechPool.length, 1);
    setSpeechIndex(idleSpeechCursor % poolLen);
    idleSpeechCursor += 1;
  }, [speechPool.length, membersKey]);

  const speech = speechPool[speechIndex % Math.max(speechPool.length, 1)] ?? speechPool[0] ?? '';

  useEffect(() => {
    setBubbleVisible(true);
    const timer = window.setTimeout(() => setBubbleVisible(false), IDLE_BUBBLE_MS);
    return () => window.clearTimeout(timer);
  }, [speech, open]);

  // 流式回复时滚动到底
  useEffect(() => {
    if (open && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages, open]);

  const storeError = useAiAssistantStore((s) => s.error);
  const canSend = draft.trim().length > 0 && !streaming;
  const send = () => {
    const q = draft.trim();
    // 发送前本地预检（2026-10-06 审计 C-P3-4）：超长/无档案不再「点了没反应」——
    // 超长本地提示不清稿；其余失败态由 store.error 在输入区上方渲染
    if (!q || streaming) return;
    if (q.length > 1000) {
      setLocalWarn(`问题过长（${q.length}/1000 字），请精简后重发`);
      return;
    }
    setDraft('');
    setLocalWarn(null);
    // 上下文注入（ADR-076 P2）：完整队伍配置 + 引擎分析经 context 字段注入服务端
    // 【用户上下文】块（S0 用户事实数据）；question 保持用户提问本体（不拼接、不受字符闸挤占）。
    // 风格显式 advisor（2026-09-30 实机反馈修复）：配队推荐语义不随全局 fact 偏好走。
    // isolated 独立会话（2026-09-30 实机反馈修复）：不与 AI 助手主页共享会话、不回带历史——
    // 防上轮候选清单污染本轮（模型曾把历史候选当「站内图鉴全集」并幻觉队伍名单）。
    const selection = readFeatureLlm('team_assistant');
    void ask(q, teamContext ?? undefined, 'advisor', true, true, undefined, {
      profileId: selection.profileId,
      thinkingLevel: selection.thinkingLevel,
    });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  return (
    <>
      {/* 悬浮球（fixed 右下；zIndex 沿用页面浮层段位） */}
      <button
        type="button"
        data-testid="advisor_floatball"
        aria-label={t('assistant_floatball_open')}
        onClick={() => setOpen((v) => !v)}
        style={{
          position: 'fixed', right: 20, bottom: 20, zIndex: 220,
          width: 56, height: 56, borderRadius: borderRadius.full, cursor: 'pointer',
          border: `2px solid ${colors.primary}`,
          background: `radial-gradient(circle at 35% 30%, ${colors.primary}, ${colors.primaryHover})`,
          boxShadow: shadows.lg,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          animation: streaming ? 'loyPulse 1.2s ease-in-out infinite' : undefined,
          transition: `transform ${spacing.xs}ms ease`,
        }}
      >
        {/* 拟人化军师脸（纯 CSS：眼 + 镜框意象） */}
        <span style={{ display: 'flex', gap: 6 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#fff' }} />
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#fff' }} />
        </span>
      </button>

      {/* 待机漫画气泡（未展开时） */}
      {!open && bubbleVisible && (
        <div
          data-testid="advisor_speech_bubble"
          style={{
            // 2026-11-20 实机：气泡原在球左侧（right 88/bottom 28）会盖住页面底部输入区。
            // 改为在球正上方（球 bottom 20 + 56 高 + 12 间距），尾巴向下指向球。
            position: 'fixed', right: 20, bottom: 88, zIndex: 219, maxWidth: 240,
            background: '#fff', color: '#222', border: '2px solid #222',
            borderRadius: 14, padding: '8px 12px', boxShadow: '3px 3px 0 rgba(0,0,0,0.85)', // @theme-fixed: 军师气泡漫画硬阴影（形象标识，不随主题）
            fontSize: 12, lineHeight: 1.5,
          }}
        >
          {/* 气泡尾巴（向下指向悬浮球） */}
          <span
            style={{
              position: 'absolute', right: 24, bottom: -10,
              width: 0, height: 0,
              borderLeft: '6px solid transparent', borderRight: '6px solid transparent',
              borderTop: '10px solid #222',
            }}
          />
          {speech}
        </div>
      )}

      {/* 展开面板 */}
      {open && (
        <div
          data-testid="advisor_panel"
          style={{
            position: 'fixed', right: 20, bottom: 88, zIndex: 221, width: 340, maxWidth: 'calc(100vw - 40px)',
            background: colors.surface, borderRadius: borderRadius.lg, boxShadow: shadows.xl,
            border: `1px solid ${colors.border}`, display: 'flex', flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {/* 头 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: spacing.sm, borderBottom: `1px solid ${colors.border}` }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: colors.text }}>{t('assistant_floatball_title')}</span>
            {!hasProfile && (
              <span style={{ fontSize: 11, color: colors.warning }}>{t('assistant_floatball_no_profile')}</span>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              style={{ marginLeft: 'auto', border: 'none', background: 'transparent', cursor: 'pointer', color: colors.textTertiary, fontSize: 14 }}
              aria-label={t('assistant_floatball_close')}
            >
              ✕
            </button>
          </div>
          {/* 功能内模型 / 思考档切换（按 team_assistant 持久化） */}
          <div
            data-testid="advisor_floatball_llm_picker"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: spacing.xs,
              padding: `0 ${spacing.sm}px ${spacing.xs}px`,
              borderBottom: `1px solid ${colors.border}`,
            }}
          >
            <LlmModelPicker
              profiles={llm.profiles}
              profileId={llm.profileId}
              thinkingLevel={llm.thinkingLevel}
              onSelectProfile={llm.setProfile}
              onSelectThinking={llm.setThinkingLevel}
              disabled={streaming}
              testId="advisor_floatball_model_picker"
            />
          </div>
          {/* 消息流（复用 store 消息；空态显示军师待机语）。
              ⚠️ 修复（2026-09-24 用户反馈「回复显示不出来只显示一个小框」）：漫画气泡为
              白底硬描边（AD-7 契约形态），AiMarkdown 走全站 .article-content 样式——
              暗色主题下文字为浅色，白底浅字不可见。悬浮球小面板改纯文本渲染
              （whitespace-pre-wrap），富渲染保留给 AI 助手主页。 */}
          <div ref={listRef} style={{ maxHeight: 300, overflowY: 'auto', padding: spacing.sm, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {messages.length === 0 && (
              <div style={{ ...bubbleStyle(false) }}>{speech}</div>
            )}
            {messages.map((m) => (
              <div key={m.id} style={bubbleStyle(m.role === 'assistant')}>
                {/* v2.1 链路防御（用户反馈「回复显示不出来」）：thinking 与 content 是
                    独立字段且 done 无 content 空兜底——模型把回答放思考通道时 content 恒空。
                    展示层兜底：content 空 && thinking 非空 → 显示 thinking（标注来源），
                    不动 store 的 AD-4 不变量（thinking 绝不并入 content 落库）。 */}
                {m.content ? (
                  <>
                    {/* 思考过程实时块（推理模型先思考后作答；与主页折叠块同数据源 message.thinking，
                        AD-4：仅展示，不并入正文） */}
                    {m.thinking ? (
                      <ThinkingFlow
                        text={m.thinking}
                        live={m.status === 'streaming'}
                        liveText={t('assistant_floatball_thinking')}
                        doneText={t('ai_thinking_process')}
                      />
                    ) : null}
                    <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                      {stripProposalBlocks(m.content)}
                    </span>
                  </>
                ) : m.thinking ? (
                  m.status === 'streaming' ? (
                    /* 推理模型回答尚未出字、思考先行：实时尾随显示（旧版此处误标
                       「请检查档案模型配置」——那是 done 态兜底语义，流式中属正常时序） */
                    <ThinkingFlow
                      text={m.thinking}
                      live
                      liveText={t('assistant_floatball_thinking')}
                      doneText={t('ai_thinking_process')}
                    />
                  ) : (
                    <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                      {m.thinking}
                      <span style={{ display: 'block', marginTop: 4, fontSize: 10, opacity: 0.6 }}>
                        （模型将回答放在思考通道——请检查档案模型配置）
                      </span>
                    </span>
                  )
                ) : m.status === 'streaming' ? (
                  <span style={{ opacity: 0.6 }}>…</span>
                ) : m.error ? (
                  <span style={{ color: colors.error }}>{m.error}</span>
                ) : m.status === 'error' ? (
                  /* 失败态兜底（2026-09-30 用户反馈「空气泡」）：超时 / HTTP / 网络失败不写
                     m.error 原文，原渲染链落到 null 只剩气泡壳——按消息级 errorCode 出文案 */
                  <span style={{ color: colors.error }}>{t(aiErrorTextKey(m.errorCode ?? 'unknown'))}</span>
                ) : null}
                {/* 接地告警（2026-10-06 拓展，ADR-076 v2.0）：回答含图鉴外实体名（幻觉名，
                    如「寒灵王」类）——正文不撤回，提示用户谨慎采信；提案卡侧另有服务端
                    validate_proposal 硬闸兜底采纳链 */}
                {m.groundedWarning && m.groundedWarning.length > 0 ? (
                  <div style={{ marginTop: 4, fontSize: 11, color: colors.error, opacity: 0.9 }}>
                    ⚠ 回答包含未在项目数据中出现的名称：{m.groundedWarning.slice(0, 4).join('、')}
                    （谨慎采信）
                  </div>
                ) : null}
                {/* 配队提案卡（ADR-076 P3a）：SSE proposal 事件载荷（服务端已校验：精灵存在/
                    技能在学习面/性格合法；六维与属性为 DB 真值）。渲染独立于 content 真值分支
                    （2026-10-06 审计 P2-6）：模型只输出 ```proposal 围栏（正文被剥空）时，
                    卡片原实现挂在 content 分支内会整条不渲染（空气泡 + 无按钮）。
                    2026-10-06 拓展：多提案逐卡渲染（≤3，服务端逐事件下发）。 */}
                {m.status !== 'error'
                  ? (m.proposals ?? (m.proposal ? [m.proposal] : [])).map((pr, i) => (
                      <ProposalCard
                        key={`${m.id}-proposal-${i}`}
                        proposal={pr}
                        onAdopt={() => onAdoptProposal(pr)}
                      />
                    ))
                  : null}
              </div>
            ))}
            {streaming && (
              <div style={{ ...bubbleStyle(true), opacity: 0.7 }}>{t('assistant_floatball_thinking')}</div>
            )}
          </div>
          {/* 失败可见化（2026-10-06 审计 C-P3-4）：本地预检超长 + store 级错误（no_profile 等） */}
          {(localWarn || (storeError && messages.length > 0)) && (
            <div style={{ padding: '2px 12px', fontSize: 11, color: colors.error }}>
              {localWarn ?? `发送失败：${storeError?.code ?? 'unknown'}`}
            </div>
          )}
          {/* 输入区：小输入框 + 发送按钮（Enter 直发） */}
          <div style={{ display: 'flex', gap: 6, padding: spacing.sm, borderTop: `1px solid ${colors.border}` }}>
            <textarea
              data-testid="advisor_input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={t('assistant_floatball_placeholder')}
              rows={1}
              style={{
                flex: 1, minWidth: 0, boxSizing: 'border-box', resize: 'none', border: `1px solid ${colors.border}`, borderRadius: borderRadius.md,
                padding: '6px 8px', fontSize: 13, fontFamily: 'inherit', color: colors.text,
                background: colors.background, outline: 'none',
              }}
            />
            <button
              type="button"
              data-testid="advisor_send"
              onClick={streaming ? stop : send}
              disabled={!streaming && !canSend}
              style={{
                border: 'none', borderRadius: borderRadius.md, cursor: canSend || streaming ? 'pointer' : 'default',
                padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#fff',
                background: streaming ? colors.error : canSend ? colors.primary : colors.border,
              }}
            >
              {streaming ? '■' : t('assistant_floatball_send')}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/** 配队提案卡（ADR-076 P3a）：漫画气泡内嵌小卡——精灵名/属性/性格/技能 chips/
 *  针对目标/理由/校验警告 + 「带入队伍」按钮。数值（六维）来自服务端 DB 真值。 */
function ProposalCard({ proposal, onAdopt }: {
  proposal: AiTeamProposalView;
  onAdopt: () => void;
}) {
  const { t } = useTranslation();
  const dirText = proposal.direction === 'physical'
    ? t('advisor_proposal_dir_physical')
    : proposal.direction === 'magical'
      ? t('advisor_proposal_dir_magical')
      : '';
  return (
    <div
      data-testid="advisor_proposal_card"
      style={{
        marginTop: 8, padding: '8px 10px', borderRadius: borderRadius.r10,
        border: `2px dashed ${colors.primary}`, background: 'rgba(0,0,0,0.03)', // @theme-fixed: 拖放区极淡底（比 surfaceSecondary 更轻，避免与卡片混淆）
        fontSize: 12, lineHeight: 1.6,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 13 }}>{proposal.pet_name}</strong>
        <span>{proposal.types_zh}</span>
        {dirText ? <span style={{ opacity: 0.7 }}>({dirText})</span> : null}
        <span style={{ marginLeft: 'auto', fontSize: 10, opacity: 0.6 }}>
          {t('advisor_proposal_title')}
        </span>
      </div>
      {proposal.nature ? (
        <div>{t('advisor_proposal_nature')}：{proposal.nature}</div>
      ) : null}
      {proposal.skills.length > 0 ? (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 2 }}>
          {proposal.skills.map((s) => (
            <span
              key={s.id}
              style={{ border: '1px solid #999', borderRadius: borderRadius.r6, padding: '0 6px', fontSize: 11 }}
            >
              {s.name}
            </span>
          ))}
        </div>
      ) : null}
      {proposal.targets.length > 0 ? (
        <div style={{ opacity: 0.75 }}>
          {t('advisor_proposal_targets')}：{proposal.targets.join('、')}
        </div>
      ) : null}
      {proposal.reasons.length > 0 ? (
        <div style={{ opacity: 0.75 }}>{proposal.reasons[0]}</div>
      ) : null}
      {proposal.warnings.map((w) => (
        <div key={w} style={{ color: colors.error, fontSize: 11 }}>⚠ {w}</div>
      ))}
      <button
        type="button"
        data-testid="advisor_proposal_adopt"
        onClick={onAdopt}
        style={{
          marginTop: 6, width: '100%', border: 'none', borderRadius: borderRadius.md,
          padding: '6px 0', fontSize: 12, fontWeight: 700, color: '#fff',
          background: colors.primary, cursor: 'pointer',
        }}
      >
        {t('advisor_proposal_adopt')}
      </button>
    </div>
  );
}

/** 思考过程实时尾随块（悬浮球小面板形态：白底气泡内暗色小字 + 限高自动滚到底；
 *  与主页 AiMessageList 的「默认折叠」ThinkingBlock 互补——这里等待期的可见性优先） */function ThinkingFlow({ text, live, liveText, doneText }: {
  text: string;
  live: boolean;
  liveText: string;
  doneText: string;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  // 流式增长时尾随最新思考（读旧内容时用户可手动上滚，下一条增量仍会吸底）
  useEffect(() => {
    if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [text]);
  return (
    <div style={{ marginBottom: 6 }}>
      <div style={{ fontSize: 10, opacity: 0.55, marginBottom: 2 }}>
        {live ? liveText : doneText}
      </div>
      <div
        ref={boxRef}
        style={{
          maxHeight: 88, overflowY: 'auto', fontSize: 11, lineHeight: 1.5, opacity: 0.65,
          whiteSpace: 'pre-wrap', wordBreak: 'break-word', paddingLeft: 8,
          borderLeft: `2px solid ${colors.border}`,
        }}
      >
        {text}
      </div>
    </div>
  );
}

/** 漫画气泡样式（assistant=白底黑描边漫画风；user=主色底右对齐） */
function bubbleStyle(isAssistant: boolean): React.CSSProperties {
  return isAssistant
    ? {
        alignSelf: 'flex-start', maxWidth: '88%', background: '#fff', color: '#222',
        border: '2px solid #222', borderRadius: borderRadius.r14, padding: '8px 12px',
        boxShadow: '3px 3px 0 rgba(0,0,0,0.85)', fontSize: 13, lineHeight: 1.6, // @theme-fixed: 军师气泡漫画硬阴影（形象标识，不随主题）
      }
    : {
        alignSelf: 'flex-end', maxWidth: '88%', background: colors.primary, color: '#fff',
        borderRadius: borderRadius.r14, padding: '8px 12px', fontSize: 13, lineHeight: 1.6,
      };
}
