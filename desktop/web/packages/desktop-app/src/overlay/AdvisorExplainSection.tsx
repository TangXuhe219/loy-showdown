// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * 浮窗「LLM 讲解」区块（ADR-071 S1 · 讲解档最小接线）。
 *
 * 挂在军师建议 tab 下方：一键把当前会话上下文（Rust 侧组装，前端零拼装）经
 * ADR-045 BYOK 链流式讲解。本地建议链路零依赖本区块（讲解失败仅隐藏结果，
 * 本地建议照常展示——F9 降级）。
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { selectActiveProfile, useAiAssistantStore } from '@web/stores/aiAssistantStore';
// L1-016 单一来源：讲解服务原 desktop 镜像已删除，经 @web 别名消费共享实现。
// 2026-10-15：拆为「主窗取数 buildAdvisorExplainDoc（事件回路）+ 本窗流式 askAdvisorWithDoc」。
import {
  askAdvisorWithDoc,
  type AdvisorExplainCorpus,
  type AdvisorExplainDoc,
  type AdvisorExplainDocResponse,
} from '@web/core/advisorExplain';
import { readAdvisorMode, writeAdvisorMode, type AdvisorMode } from '@web/core/advisorMode';
// #75：桌面端档位的真相在 Rust（主窗 / 浮窗不共享 localStorage）——这里只订阅广播；写入照常调
// writeAdvisorMode（浮窗根已把它转交 Rust）。
import { subscribeAdvisorMode } from '../lib/advisorModeHost';
// ADR-095：深度档校验走事件回路到主窗（deepDecisionValidate 是 wasm 调用——浮窗无 wasm
// 必抛；本文件自此零 wasm 导入，浮窗纯视图红线保住）。
import { emit, listen } from '@tauri-apps/api/event';
import {
  EV_OVERLAY_USER_ACTION,
  EV_OVERLAY_DEEP_VERDICT,
  EV_OVERLAY_ADVISOR_CONTEXT,
  diagLog,
} from '../lib/assistantCapture';
import {
  absorbTurnEcho,
  getHistoryLines,
  getRevealedEnemySkills,
  type TurnEchoLite,
} from '../lib/advisorContextBuffer';
import { formatLlmAuditLine, type LlmRunOutcome } from '../lib/advisorLlmAudit';
import { advisorExplainView, autoExplainDecision } from '../lib/advisorExplainGate';

// 提示文案色 = 浮窗壳层调色板 OverlayRoot `C.warn` 同值（壳层本地常量形态，勿另造色）
const WARN = '#F0C94A';
const TEXT_DIM = '#9AA7B4'; // 壳层调色板 OverlayRoot C.textDim 同值

/**
 * 主窗取数 RPC：讲解上下文组装在主窗 wasm（浮窗无 wasm，2026-10-15 取数回主窗补齐——
 * ADR-095 同款事件回路），requestId 配对 + 8s 超时；失败按「无从组装」降级（null）。
 */
function requestAdvisorDoc(
  corpus: AdvisorExplainCorpus,
): Promise<{ doc: AdvisorExplainDoc | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    let unlisten: (() => void) | null = null;
    let settled = false;
    // ADR-460 D7：区分「8s 超时」与「回包不可用」（审计结论码不同）。
    const finish = (doc: AdvisorExplainDoc | null, timedOut: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      unlisten?.();
      resolve({ doc, timedOut });
    };
    const timer = window.setTimeout(() => finish(null, true), 8000);
    void listen<AdvisorExplainDocResponse>(EV_OVERLAY_ADVISOR_CONTEXT, (event) => {
      const p = event.payload;
      if (!p || p.requestId !== requestId) return;
      if (!p.ok || typeof p.user !== 'string') {
        finish(null, false);
        return;
      }
      finish(
        {
          system: typeof p.system === 'string' ? p.system : '',
          user: p.user,
          approxTokens: typeof p.approxTokens === 'number' ? p.approxTokens : 0,
          gPromptVersion: typeof p.gPromptVersion === 'string' ? p.gPromptVersion : '',
        },
        false,
      );
    })
      .then((u) => {
        if (settled) {
          u();
          return;
        }
        unlisten = u;
        // 监听就位后再发请求（防回包先于监听到达被丢）
        void emit(EV_OVERLAY_USER_ACTION, {
          json: JSON.stringify({ action: 'advisorExplainContext', requestId, ...corpus }),
        }).catch(() => {});
      })
      .catch(() => finish(null, false));
  });
}

type Phase = 'idle' | 'streaming' | 'done' | 'error';

export default function AdvisorExplainSection({
  turnEcho,
  enemyNames,
  enginePick,
  protocolTail,
  autoExplain = true,
  decisionSeq,
}: {
  turnEcho: TurnEchoLite | null;
  enemyNames: string[];
  /** ADR-095：引擎首选动作（DTO advice.bestAction 透传——浮窗不再裸调 wasm sessionAdvice：
   *  浮窗无 wasm 必抛，且引擎会话本就活在主窗实例）。空串 = 无引擎建议（校验回落路径）。 */
  enginePick?: string;
  /** F-85 晚批 #4（2026-10-16 用户口径）：协议真值块（DTO 每次推送新引用）——自动讲解的
   *  变更信号源（回合推进 / 修正 / 补录 / 重排都会换引用；语料签名去重在本组件内做）。 */
  protocolTail?: unknown;
  /** ADR-460 D7：当前决策点序号，仅用于审计行。 */
  decisionSeq?: number;
  /**
   * 是否允许**自动**触发（ADR-316 D5）。默认 true = 既有行为。
   *
   * 军师页把本组件放进折叠区：折叠态传 false ⇒ 不自动生成（否则「看不见还在花 token」），
   * 但组件保持挂载以保住上次文本；展开后恢复每回合自动（手动按钮任何状态都可用）。
   */
  autoExplain?: boolean;
}) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>('idle');
  const [text, setText] = useState('');
  const [notice, setNotice] = useState('');
  // ADR-436 D4（2026-12-01 用户拍板）：实时订阅模型档案，有配置 LLM 直接呈现模型解读，
  // 未配置直接呈现「请先配置模型 API」+「前往配置」（订阅必须置于所有早返回之前，严守 Rules of Hooks）。
  // 2026-12-08（#73）：这个二态只对讲解 / 深度档生效；纯本地档先于档案判定（advisorExplainView）。
  const activeProfile = useAiAssistantStore(selectActiveProfile);
  const profilesLoading = useAiAssistantStore((s) => s.profilesLoading);
  const profilesError = useAiAssistantStore((s) => s.profilesError);
  // 军师模式三档（用户 2026-09-29：设置页显式切换，浮窗联动）——canonical 键
  // `assistant_advisor_mode`，读的是**本窗** localStorage。#75：主窗 / 浮窗不共享 localStorage，
  // 档位真相在 Rust；浮窗根（OverlayRoot）订阅 Rust 广播并把值镜像到本窗 localStorage。
  // 这里另外订阅同一个广播，收到即刻 setMode（不必等下面的 2s 轮询）；storage 事件 + 2s 轮询
  // 保留，兜住「广播没到、本窗存储已变」的情形。hook 在早返回之前（Rules of Hooks）。
  const [mode, setMode] = useState<AdvisorMode>(() => readAdvisorMode());
  useEffect(() => {
    const un = subscribeAdvisorMode((m) => setMode(m));
    const sync = () => setMode(readAdvisorMode());
    window.addEventListener('storage', sync);
    const timer = window.setInterval(sync, 2000);
    return () => {
      un();
      window.removeEventListener('storage', sync);
      window.clearInterval(timer);
    };
  }, []);
  // 状态事件里的 turnEcho 逐次吸收（同动作去重；D/C 块语料在浮窗本地累积）。
  // hook 必须置于下方 mode==='local' 早返回之前（Rules of Hooks：mode 切换时
  // hook 数量变化即 React #310；absorbTurnEcho 为模块级缓冲累积，local 档吸收无害）。
  useEffect(() => {
    absorbTurnEcho(turnEcho);
  }, [turnEcho]);
  // ADR-095：深度档校验裁定回推（主窗 wasm 校验后经本事件回推——浮窗只渲染文案）。
  useEffect(() => {
    let un: (() => void) | null = null;
    let alive = true;
    void listen<{ status?: string; action?: string }>(EV_OVERLAY_DEEP_VERDICT, (event) => {
      if (!alive) return;
      const p = event.payload ?? {};
      const action = p.action || '?';
      setNotice(
        p.status === 'accepted'
          ? t('win_overlay_llm_deep_accept', { action })
          : t('win_overlay_llm_deep_fallback', { action }),
      );
    })
      .then((u) => {
        if (alive) un = u;
        else u();
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (un) un();
    };
  }, [t]);
  // 2026-10-15 模型档案透传根修：浮窗是独立 webview，主窗「设置 → AI 助手」配置的档案
  // 本窗 store 恒空（loadProfiles 此前只有主窗页面调用）→ 点讲解必报「未配置模型档案」。
  // 挂载即拉一次；run() 内再兜底一次（覆盖浮窗先于设置页打开的场景）。hook 须在下方
  // mode==='local' 早返回之前（Rules of Hooks）。
  useEffect(() => {
    void useAiAssistantStore.getState().loadProfiles();
  }, []);
  // ── F-85 晚批 #4（2026-10-16 用户口径）：LLM 讲解**自动生成**——每回合操作结束（含修正
  //    完成后）自动触发一次（防抖 trailing 2s：一回合多条行/连续修正合并；冷却 ≥8s；流式中
  //    不打断；回合去重 + 语料签名去重）。信号 = turnEcho.turn + protocolTail（DTO 每次推送
  //    新引用）驱动的语料签名（历史行/揭示技条数——修正/补录/换人都会改签名）。local 档由
  //    autoExplainDecision 按当前档位拦下，档位最先判、读实时存储（组件在 local 档仍挂载、
  //    定时器仍在跑——旧说法「组件收起自然不触发」不成立，#73）；自动流固定 explain 档
  //    （不写 deep 偏好轨，见 run({auto})）。
  //    hook 须在下方 mode==='local' 早返回之前（Rules of Hooks）。
  const runRef = useRef<((opts?: { auto?: boolean }) => Promise<void>) | null>(null);
  const phaseRef = useRef<Phase>('idle');
  // ADR-460 D7：审计用 ref（hook 必须置于 mode==='local' 早返回之前，严守 Rules of Hooks）。
  const decisionSeqRef = useRef(decisionSeq ?? 0);
  decisionSeqRef.current = decisionSeq ?? 0;
  /** ADR-460 D7：LLM 讲解运行结论行（每个分支结果一行；不改触发规则与用户可见文案）。 */
  const llmOutcome = (outcome: LlmRunOutcome, trigger: 'auto' | 'manual', detail?: string) => {
    diagLog('llm-audit', formatLlmAuditLine('outcome', [
      ['seq', decisionSeqRef.current || null],
      ['turn', turnEcho?.turn ?? null],
      ['outcome', outcome],
      ['trigger', trigger],
      ['detail', detail],
    ]));
  };
  const autoExplainRef = useRef<{ sig: string; lastTurn: number | null; lastAt: number; timer: number | null }>(
    { sig: '', lastTurn: null, lastAt: 0, timer: null },
  );
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);
  useEffect(() => {
    // ADR-316 D5：折叠态（autoExplain=false）不自动触发，也不刷新去重签名——
    // 展开后若回合已推进，会补跑一次（正是用户展开想要的）。
    if (autoExplain === false) return;
    const st = autoExplainRef.current;
    const turn = turnEcho?.turn ?? null;
    const sig = `${turn ?? '-'}|${getHistoryLines().length}|${getRevealedEnemySkills().length}`;
    if (st.sig === sig) return;
    const turnChanged = turn != null && turn !== st.lastTurn;
    st.sig = sig;
    if (turn != null) st.lastTurn = turn;
    // ADR-132 F-99（2026-10-16 实机 08:1x 批「分析快出来时回合倒计时也快结束」）：自动触发
    // **仅认回合变化**（旧实现「语料变化」也会触发——一回合内修正/多行到达可连发 2~3 次，
    // 每次 ~15k tokens 取数 + BYOK 生成互相抢占 ⇒ 整链更慢且后到的答案已过时）。回合内
    // 修正想重跑用**手动按钮**（非自动）；防抖 2s/冷却 8s 保留。
    if (!turnChanged) return;
    if (st.timer !== null) window.clearTimeout(st.timer);
    st.timer = window.setTimeout(() => {
      st.timer = null;
      // 档位最先判，且读实时存储（设置页 / 浮窗快捷切换的值都已镜像到本窗 localStorage）：
      // 纯本地档一律不发。切档后 runRef 上可能还是讲解档留下的旧 run，不能只判它是否为空（#73）。
      const runFn = runRef.current;
      const decision = autoExplainDecision(readAdvisorMode(), runFn !== null);
      if (decision === 'mode_local') {
        llmOutcome('mode_local', 'auto');
        return;
      }
      if (phaseRef.current === 'streaming') {
        llmOutcome('in_flight', 'auto'); // 不打断在飞流
        return;
      }
      const now = Date.now();
      if (now - st.lastAt < 8000) {
        llmOutcome('cooldown', 'auto'); // 冷却（连发保护）
        return;
      }
      if (decision !== 'run' || !runFn) {
        // decision === 'run' 时 runFn 必非空；`|| !runFn` 只为让类型收窄，不会单独命中。
        llmOutcome('not_ready', 'auto');
        return;
      }
      st.lastAt = now;
      llmOutcome('run', 'auto');
      diagLog('overlay', `LLM 讲解自动触发（回合 ${turn} · F-85 晚批）`);
      void runFn({ auto: true });
    }, 2000);
  }, [turnEcho, protocolTail, autoExplain]);
  useEffect(
    () => () => {
      const st = autoExplainRef.current;
      if (st.timer !== null) {
        window.clearTimeout(st.timer);
        st.timer = null;
      }
    },
    [],
  );
  const deep = mode === 'deep';
  // S3 深度参与档（opt-in；D2：先验默认不注入）。浮窗开关 = explain/deep 两档互切
  // （#75：照常调 writeAdvisorMode——浮窗根已把这次写入转交 Rust 落盘 + 广播，设置页随之更新）。
  const [prior, setPrior] = useState(() => localStorage.getItem('assistant_deep_prior') === '1');
  const toggleDeep = () => {
    const next: AdvisorMode = deep ? 'explain' : 'deep';
    writeAdvisorMode(next);
    setMode(next);
  };
  const togglePrior = () => {
    setPrior((v) => {
      localStorage.setItem('assistant_deep_prior', v ? '0' : '1');
      return !v;
    });
  };

  // 显示态是纯函数（advisorExplainView）：纯本地档最先判，不看有没有配模型档案（#73）。
  const view = advisorExplainView(mode, Boolean(activeProfile));

  // 纯本地档：不论是否配置档案，都只给极简提示（没选过档位的用户默认就在这一档；
  // 切换入口在设置 → AI 军师模式）。
  if (view === 'local') {
    return (
      <div
        style={{
          marginTop: 8,
          padding: '7px 10px',
          borderRadius: 9,
          border: '1px solid var(--ov-line)',
          background: 'rgba(255,255,255,0.03)',
          fontSize: 'var(--ov-fs-meta)',
          color: TEXT_DIM,
        }}
      >
        {t('win_overlay_llm_local_mode_note')}
      </div>
    );
  }

  // ADR-436 D4：二态直白呈现——未配置模型 API 时给出简洁单行引导，点击直达主窗模型配置页。
  // 只对会用云端的讲解 / 深度档生效（纯本地档已在上面返回）；`|| !activeProfile` 与显示态同义，
  // 写出来是为了让下方代码拿到「档案一定存在」的类型收窄。
  const openModelSettings = () => {
    void emit(EV_OVERLAY_USER_ACTION, {
      json: JSON.stringify({ action: 'openModelSettings' }),
    }).catch(() => {});
  };

  if (view === 'unconfigured' || !activeProfile) {
    return (
      <div
        data-testid="overlay_llm_unconfigured"
        style={{
          marginTop: 8,
          padding: '8px 10px',
          borderRadius: 9,
          border: '1px solid var(--ov-line)',
          background: 'rgba(255,255,255,0.04)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          fontSize: 'var(--ov-fs-sub)',
          color: 'var(--ov-ink2)',
        }}
      >
        <span>
          {profilesLoading
            ? '正在检查模型 API 配置…'
            : profilesError
              // ★ 2026-12-02（用户看到此条以为「AI 坏了」）：这里只是**LLM 讲解档**的档案
              // 拉取失败（登录/网络），本地军师与伤害预估不依赖它——如实说明，避免误判。
              ? '模型讲解配置拉取失败（登录/网络）；本地军师与预估不受影响'
              : '请先配置模型 API（仅影响 AI 讲解；本地军师可用）'}
        </span>
        {!profilesLoading && (
          <button
            type="button"
            data-testid="overlay_llm_open_settings"
            onClick={openModelSettings}
            style={{
              padding: '4px 10px',
              borderRadius: 7,
              border: '1px solid rgba(90,163,240,0.55)',
              background: 'rgba(90,163,240,0.16)',
              color: '#cde5ff',
              fontSize: 'var(--ov-fs-meta)',
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            前往配置
          </button>
        )}
      </div>
    );
  }

  /** S4：敌方名单 → form_uid → common-builds → popular_builds 映射（失败静默降级）。 */
  const fetchPopularBuilds = async (): Promise<Record<string, unknown> | undefined> => {
    if (enemyNames.length === 0) return undefined;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const { fetchCommonBuilds } = await import('@web/api/commonBuilds');
      const identity = JSON.parse(
        await invoke<string>('resolve_form_identity', { namesJson: JSON.stringify(enemyNames) }),
      ) as Array<{
        name: string;
        form_uid?: string;
        base_stats?: {
          hp: number;
          attack: number;
          magic_attack: number;
          defense: number;
          magic_defense: number;
          speed: number;
        };
      }>;
      const forms = identity
        .filter((f) => f.form_uid && f.base_stats)
        .map((f) => ({ pet_form_uid: f.form_uid!, base_stats: f.base_stats! }));
      if (forms.length === 0) return undefined;
      const configs = await fetchCommonBuilds(forms);
      if (!configs) return undefined;
      const popular: Record<string, unknown> = {};
      for (const f of identity) {
        if (!f.form_uid) continue;
        const cfg = configs.find((c) => c.pet_form_uid === f.form_uid);
        if (cfg) {
          popular[f.name] = {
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

  const run = async (opts?: { auto?: boolean }) => {
    // ADR-460 D7：触发来源（手动按钮 / 自动回合触发）——审计行字段。
    const trigger = opts?.auto ? 'auto' : 'manual';
    // 切档后残留在 runRef 上的旧闭包也可能被调用（到点的定时器 / 手动）：按**实时**档位再守一道
    // （读本窗 localStorage——Rust 广播已把最新档位镜像进来，不依赖可能滞后一次渲染的组件状态，#73/#75）。
    if (readAdvisorMode() === 'local') {
      llmOutcome('mode_local', trigger);
      return;
    }
    if (!selectActiveProfile(useAiAssistantStore.getState())) {
      // 本窗 store 可能尚未拉到档案（浮窗先于设置页打开）→ 兜底补拉一次再判定。
      await useAiAssistantStore.getState().loadProfiles();
    }
    const st = useAiAssistantStore.getState();
    const profile = selectActiveProfile(st);
    if (!profile) {
      // 2026-10-15 文案分流（L1-019）：「拉取失败」≠「未配置」——旧实现统一报未配置，
      // 掩盖过浮窗 API 网关桥缺失的全灭（真因）。
      llmOutcome('no_profile', trigger);
      setPhase('error');
      setNotice(
        t(st.profilesError ? 'win_overlay_llm_explain_load_failed' : 'win_overlay_llm_explain_no_profile'),
      );
      return;
    }
    const profileId = profile.id;
    setPhase('streaming');
    setText('');
    setNotice('');
    const corpus: AdvisorExplainCorpus = {
      historyLines: getHistoryLines(),
      revealedSkills: getRevealedEnemySkills(),
      mode: deep && !opts?.auto ? 'deep' : 'explain',
      popularBuilds: await fetchPopularBuilds(),
      includeEnginePrior: deep && prior && !opts?.auto,
    };
    // 上下文取数在主窗（浮窗无 wasm，事件回路 RPC）；本窗只做 BYOK 流式。
    const { doc, timedOut } = await requestAdvisorDoc(corpus);
    if (!doc) {
      llmOutcome(timedOut ? 'timeout' : 'doc_build_failed', trigger);
      setPhase('error');
      setNotice(t('win_overlay_llm_explain_no_context'));
      return;
    }
    const result = await askAdvisorWithDoc(doc, profileId, {
      onDelta: (delta) => setText((prev) => prev + delta),
      onDone: () => {
        llmOutcome('done', trigger);
        setPhase('done');
      },
      onError: (message) => {
        llmOutcome('stream_error', trigger, message);
        setPhase('error');
        setNotice(message);
      },
    });
    if (!result) {
      // 流失败已由 onError 落真实原因——保留它，不被「无上下文」覆盖。
      setPhase('error');
      setNotice((prev) => prev || t('win_overlay_llm_explain_no_context'));
      return;
    }
    if (deep && !opts?.auto) {
      // S3：深度档输出过合法动作集校验（非法/解析失败回落引擎首选），偏好对落库。
      // ADR-095：**校验/落库/上报全部走事件回路到主窗**（deepDecisionValidate 是 wasm
      // 调用，浮窗无 wasm 必抛；引擎首选 = DTO advice.bestAction 透传）。主窗校验后经
      // EV_OVERLAY_DEEP_VERDICT 回推裁定，本组件仅渲染文案（见 mount 监听）。
      const enginePickStr = enginePick?.trim() || '';
      void emit(EV_OVERLAY_USER_ACTION, {
        json: JSON.stringify({
          action: 'deepDecisionValidate',
          rawOutput: result.rawOutput,
          enginePick: enginePickStr || null,
        }),
      }).catch(() => {});
    }
  };
  // F-85 晚批 #4：自动触发的 run 引用。注意：上方早返回的渲染（纯本地档 / 未配置档案）走不到
  // 这里——切到纯本地档后，runRef 上留着的是上一次讲解档渲染的 run。所以 run() 入口与自动触发
  // 回调都按实时档位（readAdvisorMode()）守卫，不依赖这行有没有执行到（#73；旧注释「早返回不
  // 影响赋值时机」不成立）。
  runRef.current = run;

  const busy = phase === 'streaming';
  return (
    <div
      data-testid="overlay_llm_configured"
      style={{
        marginTop: 8,
        padding: '9px 11px',
        borderRadius: 9,
        border: '1px solid var(--ov-line)',
        background: 'rgba(255,255,255,0.04)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <span style={{ fontSize: 'var(--ov-fs-meta)', fontWeight: 700, color: '#9bc8ff' }}>
          模型解读（{activeProfile.name || activeProfile.model}）
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <label
            style={{
              fontSize: 'var(--ov-fs-meta)',
              color: 'var(--ov-ink2)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              cursor: 'pointer',
            }}
            title={t('win_overlay_llm_privacy_note')}
          >
            <input type="checkbox" checked={deep} onChange={toggleDeep} />
            深度
          </label>
          {deep && (
            <label
              style={{
                fontSize: 'var(--ov-fs-meta)',
                color: 'var(--ov-ink2)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                cursor: 'pointer',
              }}
            >
              <input type="checkbox" checked={prior} onChange={togglePrior} />
              先验
            </label>
          )}
          <button
            type="button"
            onClick={() => {
              void run();
            }}
            disabled={busy}
            style={{
              fontSize: 'var(--ov-fs-meta)',
              fontWeight: 600,
              padding: '3px 10px',
              borderRadius: 7,
              border: '1px solid rgba(90,163,240,0.45)',
              background: 'rgba(90,163,240,0.16)',
              color: '#cfe6ff',
              cursor: busy ? 'default' : 'pointer',
              opacity: busy ? 0.6 : 1,
            }}
          >
            {busy ? t('win_overlay_llm_explain_streaming') : text ? '重跑' : t('win_overlay_llm_explain')}
          </button>
        </span>
      </div>
      {notice && (
        <div style={{ fontSize: 'var(--ov-fs-meta)', color: WARN, lineHeight: 1.45 }}>{notice}</div>
      )}
      {text && (
        <div
          style={{
            fontSize: 'var(--ov-fs-sub)',
            color: 'var(--ov-ink)',
            lineHeight: 1.5,
            whiteSpace: 'pre-wrap',
          }}
        >
          {text}
        </div>
      )}
    </div>
  );
}
