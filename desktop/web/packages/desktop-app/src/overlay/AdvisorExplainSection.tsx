// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * 浮窗「LLM 讲解」区块（ADR-071 S1 · ADR-460 P3 纯渲染化）。
 *
 * ADR-460 P3：触发 / 去重 / 在飞 / 落库已迁到主窗 `advisorLlmPipeline.ts`。本组件只做两件事：
 * 1. 订阅主窗广播的 `AdvisorLlmDto`，按字段渲染（hasProfile / profileName / 正文 / 进行中 /
 *    提示）；本窗不再自行拉取模型档案、不再自查 `activeProfile`、不再发起任何云端请求。
 * 2. 用户手动触发（深度档本批唯一入口）通过既有 `EV_OVERLAY_USER_ACTION` 桥发
 *    `advisorLlmManual` 给主窗容器；档位仍用 `writeAdvisorMode`（窗口根转交 Rust）。
 *
 * 本地建议链路零依赖本区块（讲解失败仅隐藏结果，本地建议照常展示——F9 降级）。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readAdvisorMode, writeAdvisorMode, type AdvisorMode } from '@web/core/advisorMode';
import { subscribeAdvisorMode } from '../lib/advisorModeHost';
// 深度档校验裁定仍由主窗经该事件回推（浮窗只渲染文案）。
import { emit, listen } from '@tauri-apps/api/event';
import { EV_OVERLAY_DEEP_VERDICT, EV_OVERLAY_USER_ACTION } from '../lib/assistantCapture';
import { advisorExplainView } from '../lib/advisorExplainGate';
import {
  ADVISOR_LLM_MANUAL_ACTION,
  ADVISOR_LLM_SELECT_PROFILE_ACTION,
  ADVISOR_LLM_SELECT_THINKING_ACTION,
  ADVISOR_LLM_SYNC_ACTION,
  EV_OVERLAY_ADVISOR_LLM_DTO,
  type AdvisorLlmDto,
  type AdvisorLlmNotice,
} from '../lib/advisorLlmPipeline';

const THINKING_OPTS = ['off', 'low', 'medium', 'high'] as const;
const THINKING_LABEL_KEYS: Record<(typeof THINKING_OPTS)[number], string> = {
  off: 'ai_thinking_off',
  low: 'ai_thinking_low',
  medium: 'ai_thinking_medium',
  high: 'ai_thinking_high',
};

// 提示文案色 = 浮窗壳层调色板 OverlayRoot `C.warn` 同值（壳层本地常量形态，勿另造色）
const WARN = '#F0C94A';
const TEXT_DIM = '#9AA7B4'; // 壳层调色板 OverlayRoot C.textDim 同值

/** 主窗 DTO 的提示码 → 用户可见文案（i18n 留在视图层，主窗只传原因码 / 原文）。 */
function noticeText(notice: AdvisorLlmNotice | null, t: (key: string) => string): string {
  if (!notice) return '';
  switch (notice.kind) {
    case 'no_profile':
      return t('win_overlay_llm_explain_no_profile');
    case 'load_failed':
      return t('win_overlay_llm_explain_load_failed');
    case 'no_context':
      return t('win_overlay_llm_explain_no_context');
    case 'stream_error':
      return notice.detail || t('win_overlay_llm_explain_no_context');
    case 'in_flight':
      return t('win_overlay_llm_explain_streaming');
    case 'pipeline_failed':
      return notice.detail;
  }
}

/** 上一条解读块（换点后保留旧正文；标签 + 正文，正文样式与当前正文一致）。 */
function PrevExplainBlock(props: { text: string; partial: boolean }) {
  const { t } = useTranslation();
  return (
    <div data-testid="overlay_llm_prev_explain">
      <div style={{ fontSize: 'var(--ov-fs-meta)', color: TEXT_DIM, lineHeight: 1.4 }}>
        {t('win_overlay_llm_explain_prev')}
        {props.partial ? t('win_overlay_llm_explain_prev_partial') : ''}
      </div>
      <div
        style={{
          fontSize: 'var(--ov-fs-sub)',
          color: 'var(--ov-ink)',
          lineHeight: 1.5,
          whiteSpace: 'pre-wrap',
        }}
      >
        {props.text}
      </div>
    </div>
  );
}

export default function AdvisorExplainSection() {
  const { t } = useTranslation();
  // 军师模式三档（用户 2026-09-29：设置页显式切换，浮窗联动）——canonical 键
  // `assistant_advisor_mode`。桌面端档位真相在 Rust；浮窗根（OverlayRoot）订阅广播并把值
  // 镜像到本窗 localStorage。这里订阅同一个广播，收到即刻 setMode（不必等轮询）。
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
  // 主窗 DTO（唯一渲染来源）。挂载时握手补发一次，避免「主窗已跑完、浮窗后打开」空窗。
  const [dto, setDto] = useState<AdvisorLlmDto | null>(null);
  useEffect(() => {
    let un: (() => void) | null = null;
    let alive = true;
    void listen<AdvisorLlmDto>(EV_OVERLAY_ADVISOR_LLM_DTO, (event) => {
      if (!alive) return;
      const payload = event.payload;
      if (payload && typeof payload === 'object') setDto(payload);
    })
      .then((u) => {
        if (alive) un = u;
        else u();
      })
      .catch(() => {});
    void emit(EV_OVERLAY_USER_ACTION, {
      json: JSON.stringify({ action: ADVISOR_LLM_SYNC_ACTION }),
    }).catch(() => {});
    return () => {
      alive = false;
      if (un) un();
    };
  }, []);
  // 思考态（请求进行中、正文尚未到达）：用已流逝秒数给「正在发生」的可见证据
  // （issue #178 ①：旧实现正文区整块空白、只靠按钮小字「讲解中…」）。
  const requestStartedAtMs = dto?.requestStartedAtMs ?? null;
  const showThinking =
    dto?.phase === 'streaming' && !dto?.text && requestStartedAtMs != null;
  const [thinkingElapsedSec, setThinkingElapsedSec] = useState(0);
  useEffect(() => {
    if (!showThinking || requestStartedAtMs == null) {
      setThinkingElapsedSec(0);
      return;
    }
    const update = () => {
      setThinkingElapsedSec(
        Math.max(0, Math.floor((Date.now() - requestStartedAtMs) / 1000)),
      );
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [showThinking, requestStartedAtMs]);
  // ADR-095：深度档校验裁定回推（主窗 wasm 校验后经本事件回推——浮窗只渲染文案）。
  const [deepNotice, setDeepNotice] = useState('');
  useEffect(() => {
    let un: (() => void) | null = null;
    let alive = true;
    void listen<{ status?: string; action?: string }>(EV_OVERLAY_DEEP_VERDICT, (event) => {
      if (!alive) return;
      const p = event.payload ?? {};
      const action = p.action || '?';
      setDeepNotice(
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
  // 决策点换代即清掉上一决策点的深度校验文案。
  useEffect(() => {
    setDeepNotice('');
  }, [dto?.seq]);
  // 功能内模型 / 思考档切换弹层（overlay_advisor：写主窗功能偏好，再经 DTO 回推）
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickThinking = (level: (typeof THINKING_OPTS)[number]) => {
    void emit(EV_OVERLAY_USER_ACTION, {
      json: JSON.stringify({ action: ADVISOR_LLM_SELECT_THINKING_ACTION, thinkingLevel: level }),
    }).catch(() => {});
  };
  const pickProfile = (profileId: string) => {
    void emit(EV_OVERLAY_USER_ACTION, {
      json: JSON.stringify({ action: ADVISOR_LLM_SELECT_PROFILE_ACTION, profileId }),
    }).catch(() => {});
  };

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
  const view = advisorExplainView(mode, dto?.hasProfile ?? false);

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

  const openModelSettings = () => {
    void emit(EV_OVERLAY_USER_ACTION, {
      json: JSON.stringify({ action: 'openModelSettings' }),
    }).catch(() => {});
  };

  // 主窗管线容器安装失败：显式降级，不允许永久停在「正在检查…」。
  // （主窗已把原因写入 assistant.log；这里只渲染可读文案，本地引擎照常。）
  if (dto && dto.available === false) {
    return (
      <div
        data-testid="overlay_llm_pipeline_failed"
        style={{
          marginTop: 8,
          padding: '7px 10px',
          borderRadius: 9,
          border: '1px solid rgba(240,201,74,0.45)',
          background: 'rgba(240,201,74,0.08)',
          fontSize: 'var(--ov-fs-meta)',
          color: WARN,
          lineHeight: 1.45,
        }}
      >
        {`军师管线启动失败${dto.notice?.detail ? `（${dto.notice.detail}）` : ''}，本地引擎不受影响`}
      </div>
    );
  }

  // 首个 DTO 未到时（浮窗先于主窗管线挂载）不冒充「未配置」，给明确的检查中态。
  if (!dto) {
    return (
      <div
        data-testid="overlay_llm_loading"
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
        正在检查模型 API 配置…
      </div>
    );
  }

  // ADR-436 D4：二态直白呈现——未配置模型 API 时给出简洁单行引导，点击直达主窗模型配置页。
  // 只对会用云端的讲解 / 深度档生效（纯本地档已在上面返回）。
  if (view === 'unconfigured' || !dto.hasProfile) {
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
          {dto.profilesLoading
            ? '正在检查模型 API 配置…'
            : dto.profilesError
              // ★ 2026-12-02（用户看到此条以为「AI 坏了」）：这里只是**LLM 讲解档**的档案
              // 拉取失败（登录/网络），本地军师与伤害预估不依赖它——如实说明，避免误判。
              ? '模型讲解配置拉取失败（登录/网络）；本地军师与预估不受影响'
              : '请先配置模型 API（仅影响 AI 讲解；本地军师可用）'}
        </span>
        {!dto.profilesLoading && (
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

  const busy = dto.phase === 'streaming';
  // 换点后旧正文不消失（issue #178 ②）：新正文到达即被上方正文块替换（两条件互斥）。
  const showPrev = !dto.text && Boolean(dto.prevText);
  const notice = deepNotice || noticeText(dto.notice, t as (key: string) => string);
  const manualTrigger = () => {
    void emit(EV_OVERLAY_USER_ACTION, {
      json: JSON.stringify({
        action: ADVISOR_LLM_MANUAL_ACTION,
        includeEnginePrior: deep && prior,
      }),
    }).catch(() => {});
  };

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
        <button
          type="button"
          data-testid="overlay_llm_model_picker"
          disabled={busy}
          aria-haspopup="menu"
          aria-expanded={pickerOpen}
          onClick={() => setPickerOpen((v) => !v)}
          title={t('ai_thinking_for_feature_hint')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '2px 7px',
            borderRadius: 7,
            border: '1px solid rgba(90,163,240,0.35)',
            background: 'rgba(255,255,255,0.04)',
            color: '#9bc8ff',
            fontSize: 'var(--ov-fs-meta)',
            fontWeight: 700,
            cursor: busy ? 'default' : 'pointer',
            opacity: busy ? 0.6 : 1,
            fontFamily: 'inherit',
          }}
        >
          模型解读（{dto.profileName || '—'}）·{' '}
          {t(THINKING_LABEL_KEYS[(dto.thinkingLevel ?? 'off') as (typeof THINKING_OPTS)[number]])} ▾
        </button>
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
            onClick={manualTrigger}
            disabled={busy || dto.hasRequest}
            style={{
              fontSize: 'var(--ov-fs-meta)',
              fontWeight: 600,
              padding: '3px 10px',
              borderRadius: 7,
              border: '1px solid rgba(90,163,240,0.45)',
              background: 'rgba(90,163,240,0.16)',
              color: '#cfe6ff',
              cursor: busy || dto.hasRequest ? 'default' : 'pointer',
              opacity: busy || dto.hasRequest ? 0.6 : 1,
            }}
          >
            {busy ? t('win_overlay_llm_explain_streaming') : t('win_overlay_llm_explain')}
          </button>
        </span>
      </div>
      {pickerOpen && (dto.profiles?.length ?? 0) > 0 ? (
        <div
          data-testid="overlay_llm_model_menu"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            padding: '6px 8px',
            borderRadius: 8,
            border: '1px solid var(--ov-line)',
            background: 'rgba(255,255,255,0.05)',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {(dto.profiles ?? []).map((p) => {
              const selected = p.id === dto.selectedProfileId;
              return (
                <button
                  key={p.id}
                  type="button"
                  data-testid="overlay_llm_model_option"
                  disabled={busy}
                  onClick={() => pickProfile(p.id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '4px 7px',
                    borderRadius: 6,
                    border: `1px solid ${selected ? 'rgba(90,163,240,0.65)' : 'var(--ov-line)'}`,
                    background: selected ? 'rgba(90,163,240,0.18)' : 'rgba(255,255,255,0.03)',
                    color: 'var(--ov-ink)',
                    fontSize: 'var(--ov-fs-meta)',
                    cursor: busy ? 'default' : 'pointer',
                    textAlign: 'left',
                    fontFamily: 'inherit',
                  }}
                >
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {p.name}
                    <span style={{ color: TEXT_DIM }}> · {p.model}</span>
                  </span>
                  {selected ? <span style={{ color: '#9bc8ff' }}>✓</span> : null}
                </button>
              );
            })}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 'var(--ov-fs-meta)', color: TEXT_DIM }}>
              {t('ai_profile_thinking')}
            </span>
            {THINKING_OPTS.map((level) => {
              const active = (dto.thinkingLevel ?? 'off') === level;
              return (
                <button
                  key={level}
                  type="button"
                  data-testid={`overlay_llm_thinking_${level}`}
                  disabled={busy}
                  aria-pressed={active}
                  onClick={() => pickThinking(level)}
                  style={{
                    padding: '2px 7px',
                    borderRadius: 6,
                    border: `1px solid ${active ? 'rgba(90,163,240,0.7)' : 'var(--ov-line)'}`,
                    background: active ? 'rgba(90,163,240,0.22)' : 'transparent',
                    color: active ? '#cfe6ff' : 'var(--ov-ink2)',
                    fontSize: 'var(--ov-fs-meta)',
                    cursor: busy ? 'default' : 'pointer',
                    fontFamily: 'inherit',
                  }}
                >
                  {t(THINKING_LABEL_KEYS[level])}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            data-testid="overlay_llm_manage_models"
            onClick={() => {
              setPickerOpen(false);
              openModelSettings();
            }}
            style={{
              alignSelf: 'flex-start',
              padding: '2px 7px',
              borderRadius: 6,
              border: '1px solid var(--ov-line)',
              background: 'transparent',
              color: 'var(--ov-ink2)',
              fontSize: 'var(--ov-fs-meta)',
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            {t('ai_model_manage_entry')} →
          </button>
        </div>
      ) : null}
      {notice && (
        <div style={{ fontSize: 'var(--ov-fs-meta)', color: WARN, lineHeight: 1.45 }}>{notice}</div>
      )}
      {showThinking ? (
        // 请求进行中、正文尚未到达（issue #178 ①）：正文区给可见思考态 + 已流逝秒数。
        <div
          data-testid="overlay_llm_thinking"
          style={{ fontSize: 'var(--ov-fs-sub)', color: TEXT_DIM, lineHeight: 1.5 }}
        >
          {t('win_overlay_llm_explain_thinking', { seconds: thinkingElapsedSec })}
        </div>
      ) : dto.text ? (
        <div
          style={{
            fontSize: 'var(--ov-fs-sub)',
            color: 'var(--ov-ink)',
            lineHeight: 1.5,
            whiteSpace: 'pre-wrap',
          }}
        >
          {dto.text}
        </div>
      ) : showPrev ? (
        <PrevExplainBlock text={dto.prevText} partial={dto.prevTextPartial} />
      ) : null}
    </div>
  );
}
