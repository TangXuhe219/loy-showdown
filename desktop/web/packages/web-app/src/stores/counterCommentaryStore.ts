/**
 * 反制推荐 AI 解读 store（ADR-092 A 批 · LLM 解说层）
 *
 * 独立小 store（F10 小而专注）：不并入 aiAssistantStore——那条流绑着主页会话与悬浮球
 * isolated 消息面，解读是反制卡局部的短命状态。直连 askAssistant SSE（L1-005：UI →
 * 状态容器 → API），每轮独立新会话 + historyLimit 0（对齐悬浮球 isolated 语义，
 * 不认领会话 id、不挤占主页当前会话、不回带历史）。
 *
 * 服务端消费 `context.kind = 'advisor_explain'` 直答模式（ADR-076 P2）：跳意图解析、
 * 跳提案链、跳样本落库——数字唯一来源 = 引擎实证材料（buildCounterCommentary 构造，F8）。
 */
import { create } from 'zustand';
import {
  askAssistant,
  AiAssistantHttpError,
  type AiRequestThinkingLevel,
  type AskContextPayload,
} from '../api/aiAssistant';
import type { AiAssistantErrorCode } from './aiAssistantStore';

/** 解读状态（CounterPickCard 仅渲染此形态，L1-003） */
export interface CounterCommentary {
  /** 对应的推荐精灵名——推荐卡「换一个」换人后旧解读不再串卡 */
  petName: string;
  status: 'streaming' | 'done' | 'error';
  content: string;
  /** 错误分类（aiErrorTextKey 消费；与 aiAssistantStore 错误码同空间） */
  errorCode?: AiAssistantErrorCode;
}

/** HTTP 状态码 → 错误分类（与 aiAssistantStore.mapHttpStatus 同表；两处消费同一服务端契约） */
function mapHttpStatus(status: number): AiAssistantErrorCode {
  switch (status) {
    case 400: return 'bad_request';
    case 401: return 'unauthorized';
    case 403: return 'privacy';
    case 404: return 'not_found';
    case 413: return 'too_long';
    case 422: return 'moderation';
    case 429: return 'quota';
    default: return status >= 500 ? 'upstream' : 'unknown';
  }
}

/** 解读超时（对齐悬浮球链 180s：推理模型思考先行，不宜更短） */
const TIMEOUT_MS = 180_000;

interface CounterCommentaryState {
  commentary: CounterCommentary | null;
  askCommentary: (params: {
    petName: string;
    question: string;
    context: AskContextPayload;
    modelProfileId: string;
    thinkingLevel?: AiRequestThinkingLevel;
  }) => Promise<void>;
  stopCommentary: () => void;
  resetCommentary: () => void;
}

/** 在途请求中止句柄（非 state，避免渲染耦合；新发/停止/重置共用） */
let activeController: AbortController | null = null;

export const useCounterCommentaryStore = create<CounterCommentaryState>()((set) => ({
  commentary: null,

  askCommentary: async ({ petName, question, context, modelProfileId, thinkingLevel }) => {
    if (!question.trim() || !modelProfileId) {
      set({ commentary: { petName, status: 'error', content: '', errorCode: modelProfileId ? 'bad_request' : 'no_profile' } });
      return;
    }
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    set({ commentary: { petName, status: 'streaming', content: '' } });
    try {
      await askAssistant(
        {
          question,
          style: 'advisor',
          context,
          modelProfileId,
          ...(thinkingLevel ? { thinkingLevel } : {}),
          // 每轮独立新会话（悬浮球 isolated 同语义）：不认领 id、不带历史
          conversationId: null,
          historyLimit: 0,
        },
        {
          onMeta: () => {},
          onDelta: (text) => {
            set((st) =>
              st.commentary?.petName === petName && st.commentary.status === 'streaming'
                ? { commentary: { ...st.commentary, content: st.commentary.content + text } }
                : st,
            );
          },
          onThinking: () => {
            // 解读面板不展示思考过程（AD-4：绝不并入正文；此处仅丢弃）
          },
          onDone: () => {
            set((st) =>
              st.commentary?.petName === petName
                ? { commentary: { ...st.commentary, status: 'done' } }
                : st,
            );
          },
          onStreamError: () => {
            set({ commentary: { petName, status: 'error', content: '', errorCode: 'stream' } });
          },
        },
        controller.signal,
      );
    } catch (e) {
      // 用户主动停止不算失败：回到 done（保留已到内容），不渲染错误
      const aborted = controller.signal.aborted;
      set((st) => {
        if (st.commentary?.petName !== petName) return st;
        if (aborted) {
          return st.commentary.status === 'streaming'
            ? { commentary: { ...st.commentary, status: 'done' } }
            : st;
        }
        const code = e instanceof AiAssistantHttpError ? mapHttpStatus(e.status) : 'network';
        return { commentary: { petName, status: 'error', content: '', errorCode: code } };
      });
    } finally {
      clearTimeout(timer);
      if (activeController === controller) activeController = null;
    }
  },

  stopCommentary: () => {
    activeController?.abort();
  },

  resetCommentary: () => {
    activeController?.abort();
    set({ commentary: null });
  },
}));
