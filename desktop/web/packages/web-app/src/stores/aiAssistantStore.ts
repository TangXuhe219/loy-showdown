/**
 * 通用 AI 助手状态容器（Zustand）
 *
 * 职责（L1-014 / L1-005：状态提升全局容器，UI 只渲染）：
 * - 档案：模型档案列表 + 当前档案（服务端 `ai_model_profiles`，Key 由服务端加密落库）
 * - 会话：服务端会话列表 / 消息（C-1~C-6），本地只做**可丢弃的渲染缓存**
 * - 流式：SSE 状态机（meta / delta / thinking / done / error），持有 AbortController（超时兜底）
 *
 * ⚠️ **真相源在服务端**（实施规范 §6.2 / F5）：会话与消息在此均为缓存，清空后重新拉取即可复原；
 * 禁止把缓存当真相源（如「本地有就不拉服务端」）。
 *
 * ⚠️ **Key 不落客户端**（ADR-045 AD-2 第 7 条 / 裁决 C）：本容器不持有、不持久化明文 Key；
 * 仅「档案新建 / 编辑表单」在提交那一刻持有用户刚输入的明文，用于建改档案与一次性连通性自检——
 * 故自检入口是 `testConnectivity(params)`（纯函数式，不落任何状态），不再有会话页连通性徽标。
 * **唯一例外**：E-32 存量导入草稿 `legacyDraft`（见下方遗留存储清理块）——旧版明文 Key 读入内存
 * 后立即从存储销毁，仅用于预填导入表单，导入成功即释放。
 *
 * 服务端契约（core/battle-server/src/routes/ai_assistant.rs）：
 * - `meta { conversation_id }` 为流首事件 → 新建会话 id 由此回传（服务端此刻已建会话 + 绑定档案）
 * - `thinking { text }` 独立事件：**不参与正文累积、不落库、不回填历史**（AD-4 不变量）
 * - `error { message }` 为**终态**（其后无 done）→ 清空本次已渲染内容
 * - 建流前失败以 HTTP 状态码返回（400/401/403/404/413/422/429/5xx），见 `mapHttpStatus`
 *
 * 错误处理约定（写入类抛 / 读取类自落，避免调用方各写一套）：
 * - **读取类**（loadProfiles / refreshConversations / selectConversation / loadMore*）：自行落 `error` 码或忽略，不抛。
 * - **写入类**（create·update·deleteProfile / rename·togglePin·deleteConversation / deleteMessage / selectProfile）：
 *   原样抛（`AiAssistantHttpError` 或网络异常），由表单 / 侧边栏捕获并 toast。
 *
 * ✅ 符合 L1-005 / L1-014（状态提升全局容器）、L1-002（API 收口在 api/）、L1-012（跨端契约）
 * ✅ 符合 L1-016 / L1-018（思考档位折算与规则数值均由服务端单一真相源持有，客户端只传枚举）
 * ✅ 符合 R-1 / R-3（Key 不入 state、不入本地存储、不回显）
 */

import { create } from 'zustand';
import { safeStorage } from '../utils/safeStorage';
import {
  AiAssistantHttpError,
  askAssistant,
  createAiProfile,
  deleteAiConversation,
  deleteAiConversationMessage,
  deleteAiProfile,
  listAiConversationMessages,
  listAiConversations,
  listAiProfiles,
  sendAnswerFeedback,
  testAssistantConnectivity,
  updateAiConversation,
  updateAiProfile,
} from '../api/aiAssistant';
import { parseLegacyImportDraft } from './aiLegacyConfig';
import type { AiLegacyImportDraft } from './aiLegacyConfig';
import type {
  AiAnswerStyle,
  AiConnectivityReason,
  AiConversationCursor,
  AiConversationMessage,
  AiConversationSummary,
  AiModelProfileView,
  AiThinkingLevel,
  AiUsage,
  CreateAiProfileParams,
  TestConnectivityParams,
  UpdateAiProfileParams,
} from '../api/aiAssistant';
import type { AskContextPayload, AiStructuredAnswer, AiTeamProposalView } from '../api/aiAssistant';

// ── 常量（对齐服务端，UI 侧据此设 maxLength / 选项上限）──
/** 提问字符上限（服务端 MAX_QUESTION_CHARS，超出 → 413） */
export const AI_MAX_QUESTION_CHARS = 1_000;
/** 历史窗口默认条数（服务端 HISTORY_LIMIT_DEFAULT） */
export const AI_HISTORY_LIMIT_DEFAULT = 10;
/** 历史窗口上限（服务端 HISTORY_LIMIT_MAX；0 合法 = 不带历史） */
export const AI_HISTORY_LIMIT_MAX = 50;
/** 档案备注名上限（服务端 1..24 字，超出 → 400） */
export const AI_PROFILE_NAME_MAX = 24;
/** 会话标题上限（服务端 CONVERSATION_TITLE_CHARS，超出 → 400） */
export const AI_CONVERSATION_TITLE_MAX = 30;
/**
 * 请求超时兜底。
 *
 * ⚠️ 服务端问答链路**不是一次调用**：意图解析（含重试 ≤3 次计费调用，每次 60s 上限）→
 * 工具取数 →（NO_DATA 场景还有一轮补数调用）→ 回答生成流——且这些全部完成前 SSE 首字节
 * 才会发出（`parse_intent` 在 `Sse::new` 之前执行）。客户端预算必须覆盖「意图 + 回答」两跳
 * 的正常慢速区间（各 60s 封顶），60s 曾把「自检能过但问答必超时」的慢模型场景全部拦死
 * （2026-09-30 用户反馈）。取 180s = 两跳各 60s 的最坏正常耗时；nginx `proxy_read_timeout
 * 300s` 在其之上，不会掐断在途响应。
 */
const TIMEOUT_MS = 180_000;
/** 连通性自检的客户端超时（服务端上游超时 15s，留余量后仍未返回即判 `timeout`） */
const CONNECTIVITY_TIMEOUT_MS = 20_000;
/** 会话每页条数（服务端 CONVERSATION_PAGE_SIZE） */
const CONVERSATION_PAGE_SIZE = 20;
/** 消息每页条数（服务端 MESSAGE_PAGE_SIZE） */
const MESSAGE_PAGE_SIZE = 50;

// ── 本地存储键 ──
/** 本地偏好（仅风格 / 历史窗口）：协议 · 模型 · 端点 · Key 自 AD-2 起全部归服务端档案 */
const PREF_STORAGE_KEY = 'loy_web_ai_config';
/** 旧版遗留键：明文 Key（R-1 已禁止）与本地会话镜像（真相源已迁服务端） */
const LEGACY_KEY_STORAGE_KEY = 'loy_web_ai_key';
const LEGACY_CONVERSATIONS_STORAGE_KEY = 'loy_web_ai_conversations';

/**
 * 一次性清理旧版遗留存储（E-32 / ADR-045 L49：检测到本地旧配置 → 引导「导入为档案」）。
 *
 * 旧版本把**明文 Key**、旧配置（协议 / 模型 / 端点）与本地会话镜像写在 localStorage；新架构下
 * 三者都不该继续存在（Key → 服务端加密落库；会话 → 服务端真相源）。处理顺序**必须是「先读后删」**：
 *
 * 1. 先把明文 Key 与旧配置**读入内存**（`legacyDraft` 草稿，供模型管理页出引导条）；
 * 2. 随即移除存储里的明文 Key 与会话镜像 —— 安全债必须立刻清掉，**不能等用户自己清浏览器数据**；
 *    （旧配置键 `PREF_STORAGE_KEY` 仍承载本地偏好 `style` / `historyLimit`，故只摘取、不整键删除）
 * 3. 用户点「导入为档案」时草稿预填进档案表单 → 保存成功后 `clearLegacyDraft()` 释放内存。
 *
 * ⚠️ 与 AD-2 第 7 条（Key 不落客户端）不冲突：此处仅把**遗留**明文一次性读入内存并立即从存储销毁，
 * 既不回写、也不持久化，属「读取即持有、导入即释放」的例外（裁决 E-32）。
 */
const legacyDraft: AiLegacyImportDraft | null = parseLegacyImportDraft(
  safeStorage.getItem(LEGACY_KEY_STORAGE_KEY),
  safeStorage.getItem(PREF_STORAGE_KEY),
);
safeStorage.removeItem(LEGACY_KEY_STORAGE_KEY);
safeStorage.removeItem(LEGACY_CONVERSATIONS_STORAGE_KEY);

// ── 类型 ──

/**
 * 错误分类（E-11）：存储层只落**码**，文案由页面按 i18n 映射（容器不硬编码 UI 文案）。
 * - `privacy` 403 未同意隐私政策 ｜ `bad_request` 400 参数不全 ｜ `too_long` 413 超长
 * - `moderation` 422 输入审核拦截 ｜ `not_found` 404 会话非本人或不存在
 * - `quota` 429 配额 ｜ `upstream` 5xx 上游不可用 ｜ `unauthorized` 401 刷新失败
 * - `timeout` 客户端超时 ｜ `network` 网络层失败 ｜ `stream` 流内 error 事件 ｜ `unknown`
 */
export type AiAssistantErrorCode =
  | 'privacy'
  | 'bad_request'
  | 'too_long'
  | 'moderation'
  | 'not_found'
  | 'quota'
  | 'upstream'
  | 'unauthorized'
  | 'timeout'
  | 'network'
  | 'stream'
  /** 无可用模型档案（2026-10-06：悬浮球静默失败可见化） */
  | 'no_profile'
  | 'unknown';

export interface AiAssistantError {
  code: AiAssistantErrorCode;
  /** 原始细节（流内 message / HTTP 状态 / 网络异常文本），仅供排查，不作主文案 */
  detail?: string;
}

/**
 * 连通性自检结论（**客户端全量口径**）= 服务端 9 个 `reason` + 4 个客户端专有取值。
 *
 * ⚠️ 客户端专有取值不可省，也不能复用服务端标签：服务端的 `reason` 全部描述**上游 / 用户配置**
 * 的问题（`auth` = 用户的 API Key 无效）；而「本机登录会话失效」「本站后端未就绪」「浏览器到本站
 * 网络失败」与上游无关——把会话失效显示成 `auth` 会让用户误以为 API Key 写错了，属于误导性诊断。
 *
 * ⚠️ `server_unavailable` 与 `network` 必须分开：两者都表现为「请求没走通」，但**修法完全不同**
 * ——前者是本站后端未就绪（部署未更新 / 路由缺失 / 服务端错误，用户无从下手，需联系维护者），
 * 后者是用户本地断网 / DNS 故障（用户可自查）。
 */
export type AiConnectivityOutcome =
  | AiConnectivityReason
  /** 本站 JWT 会话失效 → 需重新登录（非上游 Key 问题） */
  | 'unauthorized'
  /** 探测未在客户端限时（[CONNECTIVITY_TIMEOUT_MS]）内返回 */
  | 'timeout'
  /** 浏览器到本站网络层失败（断网 / 请求被中止） */
  | 'network'
  /** 本站后端未就绪（404 路由缺失 / 5xx 服务端错误），与用户配置及上游无关 */
  | 'server_unavailable';

/**
 * 单条消息（E-03 流式渲染单元）。
 *
 * `id` 是**渲染 id**：服务端拉取的消息直接用服务端 id；流式期间新建的消息是本地临时 id，
 * 流结束后由 `syncServerIds` 回填 [serverId]（E-31 删除**只能凭服务端 id**，见
 * [deleteMessage]）。`thinking` 与 [content] 必须分流（AD-4）：思考内容不参与正文、
 * 不落库、不回填历史。
 */
export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** 思考过程（仅当前会话内存中展示，服务端不落库；流结束后仍保留至切换会话） */
  thinking?: string;
  /**
   * 配队提案（ADR-076 P3a）：SSE `proposal` 事件载荷（服务端校验后形态）。
   * 仅配队参谋对话且有具体精灵推荐时存在；渲染层剥离正文中的 proposal 围栏、
   * 由本字段渲染提案卡（采纳经页面回调写入队伍）。
   */
  proposal?: AiTeamProposalView;
  /** 多提案（2026-10-06 拓展）：SSE proposal 事件逐张累积（≤3）；proposal 保留末张供兼容 */
  proposals?: AiTeamProposalView[];
  /** 接地告警（2026-10-06 拓展）：回答含图鉴外实体名（服务端 grounded_warning 事件） */
  groundedWarning?: string[];
  /** 结构化回答（ADR-421 P2 契约 v1）：done.structured（结论/推理/置信），仅当次会话内存 */
  structured?: AiStructuredAnswer;
  /** 悬浮球隔离标记（2026-10-06 审计 C-P2-5）：主页视图过滤、换队伍时整体清理 */
  isolated?: boolean;
  /** 服务端消息 id（可删除凭据）；null / 缺省 = 该条未被服务端持久化，不提供删除入口 */
  serverId?: string | null;
  /** 服务端生成时间（ISO 字符串；本地流式消息为空） */
  createdAt?: string;
  /** `streaming` 流中 ｜ `done` 正常 ｜ `error` 终态（内容已清空） */
  status: 'streaming' | 'done' | 'error';
  /** 服务端 `done.usage`（仅助手消息，可能为 null） */
  usage?: AiUsage | null;
  /** 流内错误原文（status === 'error' 时有值） */
  error?: string;
  /**
   * 本条失败的错误分类码（status === 'error' 时尽量有值）：让每条失败消息**自包含**，
   * 渲染层（悬浮球 / 消息列表）按码出 i18n 文案，不再依赖页面级 `error`（会随 clearError
   * / 新失败被清或覆盖，曾致悬浮球对超时/HTTP/网络失败渲染出空气泡——2026-09-30 用户反馈）。
   * 流内 error 事件另有 `error` 原文，两者并存。
   */
  errorCode?: AiAssistantErrorCode;
  /**
   * ADR-128：服务端落库消息 id（done 事件 `message_id` 回传；反馈引用锚点）。
   * `null` / 缺省 = 不可反馈（旧服务端 / 落库失败 / 流中断）。
   */
  messageId?: number | null;
  /** ADR-128：用户已投票（一人一票；投后按钮置态，本地即时生效）。 */
  feedback?: 'like' | 'dislike';
}

/** 仍可持久化的本地偏好（Key 与档案均已归服务端） */
interface LocalPrefs {
  style: AiAnswerStyle;
  historyLimit: number;
}

const STYLES: AiAnswerStyle[] = ['fact', 'advisor'];

const DEFAULT_PREFS: LocalPrefs = {
  style: 'fact',
  historyLimit: AI_HISTORY_LIMIT_DEFAULT,
};

// ── 本地偏好读写（键沿用旧名，兼容旧版本已落盘的 style / historyLimit）──

function loadPrefs(): LocalPrefs {
  const raw = safeStorage.getItem(PREF_STORAGE_KEY);
  if (!raw) return { ...DEFAULT_PREFS };
  try {
    const p = JSON.parse(raw) as Partial<LocalPrefs>;
    return {
      style: STYLES.includes(p.style as AiAnswerStyle) ? (p.style as AiAnswerStyle) : DEFAULT_PREFS.style,
      historyLimit:
        typeof p.historyLimit === 'number' &&
        Number.isInteger(p.historyLimit) &&
        p.historyLimit >= 0 &&
        p.historyLimit <= AI_HISTORY_LIMIT_MAX
          ? p.historyLimit
          : DEFAULT_PREFS.historyLimit,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function savePrefs(prefs: LocalPrefs): void {
  safeStorage.setItem(PREF_STORAGE_KEY, JSON.stringify(prefs));
}

// ── 纯函数助手 ──

/** 服务端消息 → 渲染消息（服务端 id 直接作渲染 id，即天然可删） */
function toChatMessage(m: AiConversationMessage): AiChatMessage {
  return {
    id: m.id,
    serverId: m.id,
    role: m.role,
    content: m.content,
    createdAt: m.created_at,
    status: 'done',
  };
}

/**
 * 流结束后把服务端消息 id 回填到本地消息（E-31 删除凭据）。
 *
 * 按「角色 + 正文完全一致」逐条对齐：服务端**只持久化非空回答**，本地可能存在服务端没有的
 * 空 / 报错消息，故左指针只在完全匹配时前移。不匹配即不赋值——宁可某条删不了，
 * 也绝不把服务端 id 错挂到另一条消息上（错挂会删错别人的消息）。
 */
function attachServerIds(
  local: AiChatMessage[],
  serverAsc: AiConversationMessage[],
): AiChatMessage[] {
  let si = 0;
  return local.map((m) => {
    const s = serverAsc[si];
    if (s && s.role === m.role && s.content === m.content) {
      si += 1;
      return { ...m, serverId: s.id, createdAt: m.createdAt ?? s.created_at };
    }
    return m;
  });
}

/** HTTP 状态码 → 错误分类（建流前失败，服务端不进 SSE） */
function mapHttpStatus(status: number): AiAssistantErrorCode {
  switch (status) {
    case 400:
      return 'bad_request';
    case 401:
      return 'unauthorized';
    case 403:
      return 'privacy';
    case 404:
      return 'not_found';
    case 413:
      return 'too_long';
    case 422:
      return 'moderation';
    case 429:
      return 'quota';
    default:
      return status >= 500 ? 'upstream' : 'unknown';
  }
}

/** 异常 → 错误分类（读取类 action 共用；网络层失败归一 `network`） */
function toErrorCode(e: unknown): AiAssistantErrorCode {
  return e instanceof AiAssistantHttpError ? mapHttpStatus(e.status) : 'network';
}

// ── 会话内自增 id（仅流式期间本地渲染 id，与业务无关） ──
let idSeq = 0;
function nextId(): string {
  idSeq += 1;
  return `m${Date.now().toString(36)}_${idSeq.toString(36)}`;
}

/** 当前在途请求的中止句柄（超时 / 用户停止共用；非 state，避免渲染耦合） */
let activeController: AbortController | null = null;

/**
 * 档案拉取的并发去重（非 state）：多个入口（App 启动预载 / 页面 lazy 补拉 / 点击重试）
 * 可能同时触发，只发一次请求，全部 await 同一个 Promise。
 */
let profilesInFlight: Promise<void> | null = null;

// ── Store ──

export interface AiAssistantState {
  // 本地偏好（唯一仍留在客户端的配置项）
  style: AiAnswerStyle;
  historyLimit: number;

  // 模型档案（服务端真相源）
  profiles: AiModelProfileView[];
  profilesLoading: boolean;
  /** 档案列表拉取失败（E-33 错误态；读取类不抛，故由容器落标记供模型管理页展示） */
  profilesError: boolean;
  /**
   * 是否**成功拉取过**档案列表（空列表也算已加载）。
   *
   * 2026-12-13 用户反馈：「为什么总要到设置点开模型配置加载出来，其他地方才能用模型？」
   * 旧实现只有模型管理页 / AI 助手页在 mount 时拉档案，其他功能（剧本卡智能重排等）
   * 只读 `selectActiveProfile` ⇒ 不先访问设置页就永远拿不到 profile（误报「未配置档案」）。
   * 本标记让消费方能区分「未加载」（自动补拉 / 显示加载中）与「确实没有档案」（引导配置）。
   */
  profilesLoaded: boolean;
  /**
   * 当前会话应使用的档案 id（E-27「切换模型」的落点）。
   * 解析链（镜像服务端 `resolve_bind_profile`）：会话绑定 → 全局默认 → `null`（仅引导配置）。
   */
  activeProfileId: string | null;

  /**
   * 存量旧配置草稿（E-32）：模块加载时从 localStorage 读出、并已从存储销毁的**遗留明文 Key**
   * 与旧协议 / 模型 / 端点。非空 ⇒ 模型管理页出「导入为档案」引导条；`null` ⇒ 无存量可比导入。
   * ⚠️ 仅内存持有，导入成功即 `clearLegacyDraft()` 释放（AD-2 第 7 条例外，见模块头注）。
   */
  legacyDraft: AiLegacyImportDraft | null;

  // 会话（服务端真相源；本地仅渲染缓存）
  conversations: AiConversationSummary[];
  conversationsLoading: boolean;
  /** 是否还有更早一页会话（首页取满一页即视为有） */
  conversationsHasMore: boolean;
  /** 当前会话 id；`null` = 草稿（首次 ask 由服务端 `meta` 回填，裁决 B「首条消息时落库」） */
  conversationId: string | null;
  /** 当前会话消息（**正序 旧→新**；服务端分页返回为倒序，由本容器反转） */
  messages: AiChatMessage[];
  messagesLoading: boolean;
  /** 是否还有更早一页消息 */
  messagesHasMore: boolean;

  // 流式
  streaming: boolean;
  usage: AiUsage | null;
  error: AiAssistantError | null;

  // ── Actions ──
  setStyle: (style: AiAnswerStyle) => void;
  setHistoryLimit: (limit: number) => void;

  /** 拉全部档案；当前档案失效（被删 / 首次加载）时回落全局默认 */
  loadProfiles: () => Promise<void>;
  /** 退出登录 / 切换账号时清空档案缓存（避免跨账号残留与误用旧 activeProfileId） */
  resetProfiles: () => void;
  /** 释放存量旧配置草稿（E-32：导入为档案成功后调用，清掉内存中最后一份明文 Key） */
  clearLegacyDraft: () => void;
  /** 切换当前会话使用的模型（E-27）；会话已落库时同步换绑（服务端不刷新 `updated_at`） */
  selectProfile: (profileId: string) => Promise<void>;
  /**
   * 切换当前档案的思考强度（E-27）。
   * ⚠️ `thinking_level` 只能配在**档案**上 ⇒ 改的是档案档位，对该档案的**所有会话**生效（UI 须如实表达）。
   */
  setThinkingLevel: (level: AiThinkingLevel) => Promise<void>;
  createProfile: (params: CreateAiProfileParams) => Promise<AiModelProfileView>;
  updateProfile: (id: string, params: UpdateAiProfileParams) => Promise<AiModelProfileView>;
  deleteProfile: (id: string) => Promise<void>;
  /**
   * 一次性连通性自检（裁决 C：入口在档案表单，**不落任何状态**）。
   *
   * 服务端 `POST /api/ai/assistant/test` 不走隐私门禁、不落库（每日配额已废止 ADR-134，与问答均不计次），探测文本为固定
   * `ping`（不含用户数据）。成功恒 200 + `{ ok, reason }`；失败只可能是本站侧问题
   * （401 JWT 失效 / 404 路由缺失 / 5xx），据此区分 `unauthorized` 与 `server_unavailable`。
   */
  testConnectivity: (params: TestConnectivityParams) => Promise<AiConnectivityOutcome>;

  /** 刷新会话列表首页（服务端排序：`pinned DESC, updated_at DESC, id DESC`） */
  refreshConversations: () => Promise<void>;
  /** 追加更早一页会话（keyset 游标本页末条三项） */
  loadMoreConversations: () => Promise<void>;
  /** 选中会话：从服务端拉其消息（倒序 → 反转）并切绑该会话的档案 */
  selectConversation: (id: string) => Promise<void>;
  /** 新建对话（裁决 B：**草稿式**，不调 C-2，只把本地重置为草稿） */
  newConversation: () => void;
  renameConversation: (id: string, title: string) => Promise<void>;
  togglePinConversation: (id: string) => Promise<void>;
  deleteConversation: (id: string) => Promise<void>;
  /** 取更早一页消息（游标 = 当前最早一条的服务端 id） */
  loadMoreMessages: () => Promise<void>;
  /** 软删单条消息（E-31；仅对已持久化消息有效，未持久化时为无操作） */
  deleteMessage: (messageId: string) => Promise<void>;
  /**
   * 重试末条失败回答（E-31）：丢弃本地「提问 + 失败回答」后按同一提问重新发起。
   *
   * 仅对**末条 `status === 'error'` 的助手消息**有效——正常回答已落服务端历史，
   * 客户端无法原地重生成（重发只会在历史里多留一轮问答）。
   */
  retryMessage: (messageId: string) => Promise<void>;

  /**
   * 发起问答（ADR-076 P2）：[context] 为接地上下文（配队队伍配置 / 讲解链上下文），
   * 经独立字段注入服务端【用户上下文】块——不再折叠进 question（受 1000 字符闸限制）。
   * [styleOverride] 显式风格（配队悬浮球传 'advisor'——推荐语义不随全局 fact 偏好走；
   * 缺省用全局风格）。
   */
  ask: (question: string, context?: AskContextPayload, styleOverride?: AiAnswerStyle, isolated?: boolean, allow404Retry?: boolean, retry?: 1 | 2) => Promise<void>;
  stop: () => void;
  clearError: () => void;
  /** 清空悬浮球隔离消息（换队伍 / 离开队伍编辑页时调用，防旧队伍提案卡残留可采纳——审计 C-P2-5②） */
  pruneIsolatedMessages: () => void;
  /**
   * 回答反馈（ADR-128 反馈闭环）：👍/👎 一人一票（本地即时置态 + 服务端幂等）；
   * 点踩会触发服务端学习项降级/熔断与缺口台账记账。仅对 `messageId` 非空的消息可用。
   */
  sendFeedback: (assistantId: string, verdict: 'like' | 'dislike') => Promise<void>;
  /**
   * 重做（ADR-128）：以原问法重新提问。`mode` 1 = 重新回答（换策略）；
   * 2 = 另一种解法（服务端多计划采样合并）；重做轮次按消息流追加（旧回答保留供对比）。
   */
  regenerate: (assistantId: string, mode: 1 | 2) => Promise<void>;
  /** 两种解法对比（ADR-128）：串行发两轮（mode 1 再 mode 2），两个回答都保留供用户择优。 */
  compareVariants: (assistantId: string) => Promise<void>;
}

/** 当前档案视图（UI 直接订阅此选择器，档案解析规则只此一处） */
export function selectActiveProfile(state: AiAssistantState): AiModelProfileView | null {
  return state.profiles.find((p) => p.id === state.activeProfileId) ?? null;
}

const initialPrefs = loadPrefs();

export const useAiAssistantStore = create<AiAssistantState>((set, get) => {
  /** 本地偏好变更统一落盘（只写偏好子集） */
  const patchPrefs = (patch: Partial<LocalPrefs>): void => {
    const cur = get();
    savePrefs({ style: cur.style, historyLimit: cur.historyLimit, ...patch });
    set(patch);
  };

  /** 可用档案：全局默认（服务端保证每用户至多一条 `is_default`）→ 列表首项（与页面展示一致） */
  const firstProfileId = (): string | null =>
    get().profiles.find((p) => p.isDefault)?.id ?? get().profiles[0]?.id ?? null;

  /** 当前可用档案：已选 → 默认 → 首项 → null（仅引导配置态，**不降级**用旧四字段） */
  const resolveProfileId = (): string | null => get().activeProfileId ?? firstProfileId();

  /** 更新指定助手消息（流式各阶段共用） */
  const patchAssistant = (id: string, patch: Partial<AiChatMessage>): void => {
    set((st) => ({ messages: st.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)) }));
  };

  /**
   * 流结束后回填服务端消息 id（E-31 删除凭据）。
   * 失败仅影响「删除」入口可用性，不影响阅读 → 记 `warn` 不打扰用户。
   */
  const syncServerIds = async (): Promise<void> => {
    const cid = get().conversationId;
    if (!cid) return;
    try {
      const rows = await listAiConversationMessages(cid);
      const asc = rows.slice().reverse();
      set((st) => ({ messages: attachServerIds(st.messages, asc) }));
    } catch (e) {
      console.warn('ai: 回填服务端消息 id 失败（删除入口暂不可用）', e);
    }
  };

  return {
    style: initialPrefs.style,
    historyLimit: initialPrefs.historyLimit,

    profiles: [],
    profilesLoading: false,
    profilesError: false,
    profilesLoaded: false,
    activeProfileId: null,

    legacyDraft,

    conversations: [],
    conversationsLoading: false,
    conversationsHasMore: false,
    conversationId: null,
    messages: [],
    messagesLoading: false,
    messagesHasMore: false,

    streaming: false,
    usage: null,
    error: null,

    setStyle: (style) => patchPrefs({ style }),
    setHistoryLimit: (limit) =>
      patchPrefs({ historyLimit: Math.min(Math.max(Math.trunc(limit), 0), AI_HISTORY_LIMIT_MAX) }),

    loadProfiles: async () => {
      // 并发去重：启动预载 / 页面补拉 / 点击重试同时到达时只发一次（2026-12-13 全局预载批）。
      if (profilesInFlight) return profilesInFlight;
      profilesInFlight = (async () => {
        set({ profilesLoading: true, profilesError: false });
        try {
          const profiles = await listAiProfiles();
          set({ profiles, profilesLoading: false, profilesLoaded: true });
          // 当前档案已不存在（被删 / 首次加载）→ 回落全局默认
          const cur = get().activeProfileId;
          if (!cur || !profiles.some((p) => p.id === cur)) {
            set({ activeProfileId: firstProfileId() });
          }
        } catch (e) {
          set({ profilesLoading: false, profilesError: true });
          console.warn('ai: 模型档案加载失败', e);
        }
      })().finally(() => {
        profilesInFlight = null;
      });
      return profilesInFlight;
    },

    clearLegacyDraft: () => set({ legacyDraft: null }),

    resetProfiles: () =>
      set({ profiles: [], profilesLoaded: false, profilesLoading: false, profilesError: false, activeProfileId: null }),

    selectProfile: async (profileId) => {
      if (get().streaming) return;
      set({ activeProfileId: profileId });
      const cid = get().conversationId;
      // 草稿态：仅本地记录，首条消息随 ask 请求上行 → 服务端建会话时同时落绑定（AD-5）
      if (!cid) return;
      await updateAiConversation(cid, { modelProfileId: profileId });
      // 服务端换绑**刻意不刷新 `updated_at`** → 就地改缓存字段即可，不重排列表
      set((st) => ({
        conversations: st.conversations.map((c) =>
          c.id === cid
            ? {
                ...c,
                model_profile_id: profileId,
                model_profile_name: st.profiles.find((p) => p.id === profileId)?.name ?? null,
              }
            : c,
        ),
      }));
    },

    setThinkingLevel: async (level) => {
      if (get().streaming) return;
      const id = resolveProfileId();
      if (!id) return;
      await get().updateProfile(id, { thinkingLevel: level });
    },

    createProfile: async (params) => {
      const view = await createAiProfile(params);
      // 服务端排序 = 默认优先 + 最近更新 → 新建项排在最前（本地先按同位次插入）
      set((st) => ({ profiles: [view, ...st.profiles.filter((p) => p.id !== view.id)] }));
      // 置默认会清掉原默认 → 重新拉取以同步 `is_default` 标记
      if (params.isDefault) void get().loadProfiles();
      // 原本无可用档案 ⇒ 建完即选上，否则不动用户当前选择
      if (!get().activeProfileId) set({ activeProfileId: view.id });
      return view;
    },

    updateProfile: async (id, params) => {
      const view = await updateAiProfile(id, params);
      set((st) => ({ profiles: st.profiles.map((p) => (p.id === id ? view : p)) }));
      if (params.isDefault) void get().loadProfiles();
      // 改名后会话列表的档案名（服务端冗余展示字段）需重新取
      if (params.name !== undefined) void get().refreshConversations();
      return view;
    },

    deleteProfile: async (id) => {
      await deleteAiProfile(id);
      // 服务端同事务：解除会话绑定（回落全局默认）+ 选定接替的默认档案 → 两类缓存都重拉
      await get().loadProfiles();
      void get().refreshConversations();
    },

    testConnectivity: async (params) => {
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, CONNECTIVITY_TIMEOUT_MS);
      try {
        const result = await testAssistantConnectivity(params, controller.signal);
        return result.reason;
      } catch (e) {
        if (timedOut) return 'timeout';
        if (e instanceof AiAssistantHttpError) {
          // 服务端判定结果恒走 200 + { ok, reason }，走到这里即「请求没被业务处理器接住」：
          // 401 = 本站 JWT 失效（重新登录）；其余（404 路由缺失 / 405 / 5xx）都是本站后端未就绪，
          // 与用户配置无关——不可归一为 `network`，否则把「后端未部署」误导成「用户本地断网」。
          return e.status === 401 ? 'unauthorized' : 'server_unavailable';
        }
        // 浏览器层 TypeError（fetch 失败）：断网与「后端进程未启动」在浏览器侧无法区分，统一按网络层失败
        return 'network';
      } finally {
        clearTimeout(timer);
      }
    },

    refreshConversations: async () => {
      set({ conversationsLoading: true });
      try {
        const rows = await listAiConversations(null);
        set({
          conversations: rows,
          conversationsLoading: false,
          conversationsHasMore: rows.length >= CONVERSATION_PAGE_SIZE,
        });
      } catch (e) {
        set({ conversationsLoading: false });
        console.warn('ai: 会话列表刷新失败', e);
      }
    },

    loadMoreConversations: async () => {
      const { conversations, conversationsHasMore, conversationsLoading } = get();
      if (!conversationsHasMore || conversationsLoading) return;
      const last = conversations[conversations.length - 1];
      if (!last) return;
      const cursor: AiConversationCursor = {
        pinned: last.pinned,
        updatedAt: last.updated_at,
        id: last.id,
      };
      set({ conversationsLoading: true });
      try {
        const rows = await listAiConversations(cursor);
        set((st) => ({
          // keyset 游标严格续接，直接追加（服务端已排除重复项）
          conversations: [...st.conversations, ...rows],
          conversationsLoading: false,
          conversationsHasMore: rows.length >= CONVERSATION_PAGE_SIZE,
        }));
      } catch (e) {
        set({ conversationsLoading: false, error: { code: toErrorCode(e) } });
      }
    },

    selectConversation: async (id) => {
      if (get().streaming || get().conversationId === id) return;
      const target = get().conversations.find((c) => c.id === id) ?? null;
      set({
        conversationId: id,
        messages: [],
        messagesLoading: true,
        messagesHasMore: false,
        usage: null,
        error: null,
        // 档案解析：会话绑定 → 全局默认（与服务端 resolve_bind_profile 同序）
        activeProfileId: target?.model_profile_id ?? firstProfileId(),
      });
      try {
        const rows = await listAiConversationMessages(id);
        set({
          // 服务端倒序（新→旧），渲染需正序（旧→新）
          messages: rows.slice().reverse().map(toChatMessage),
          messagesLoading: false,
          messagesHasMore: rows.length >= MESSAGE_PAGE_SIZE,
        });
      } catch (e) {
        set({ messagesLoading: false, error: { code: toErrorCode(e) } });
        // 404 = 会话已被删 / 非本人 → 从列表剔除并退回草稿（本地缓存不能留幽灵项）
        if (e instanceof AiAssistantHttpError && e.status === 404) {
          set((st) => ({ conversations: st.conversations.filter((c) => c.id !== id) }));
          get().newConversation();
        }
      }
    },

    newConversation: () => {
      if (get().streaming) return;
      // 裁决 B（草稿式）：不调 C-2，仅重置本地；首条消息由服务端隐式建会话并按提问生成标题
      set({
        conversationId: null,
        messages: [],
        messagesLoading: false,
        messagesHasMore: false,
        usage: null,
        error: null,
        activeProfileId: firstProfileId(),
      });
    },

    renameConversation: async (id, title) => {
      const t = title.trim();
      if (!t) return;
      await updateAiConversation(id, { title: t });
      // 服务端改名会刷新 `updated_at`（会话上浮）→ 先本地改标题给即时反馈，再拉列表对齐排序
      set((st) => ({
        conversations: st.conversations.map((c) => (c.id === id ? { ...c, title: t } : c)),
      }));
      void get().refreshConversations();
    },

    togglePinConversation: async (id) => {
      const cur = get().conversations.find((c) => c.id === id);
      if (!cur) return;
      const pinned = !cur.pinned;
      await updateAiConversation(id, { pinned });
      set((st) => ({
        conversations: st.conversations.map((c) => (c.id === id ? { ...c, pinned } : c)),
      }));
      void get().refreshConversations();
    },

    deleteConversation: async (id) => {
      // 在途流仍会往当前会话落库，故流中禁止删当前会话（其他会话不受影响）
      if (get().streaming && get().conversationId === id) return;
      await deleteAiConversation(id);
      const wasCurrent = get().conversationId === id;
      set((st) => ({ conversations: st.conversations.filter((c) => c.id !== id) }));
      if (wasCurrent) get().newConversation();
    },

    loadMoreMessages: async () => {
      const cid = get().conversationId;
      if (!cid || get().messagesLoading || !get().messagesHasMore) return;
      const oldest = get().messages[0];
      // 游标只能用服务端 id；流式消息尚未回填时取不到更早页（等 syncServerIds 完成后再试）
      if (!oldest?.serverId) return;
      set({ messagesLoading: true });
      try {
        const rows = await listAiConversationMessages(cid, oldest.serverId);
        set((st) => ({
          messages: [...rows.slice().reverse().map(toChatMessage), ...st.messages],
          messagesLoading: false,
          messagesHasMore: rows.length >= MESSAGE_PAGE_SIZE,
        }));
      } catch (e) {
        set({ messagesLoading: false, error: { code: toErrorCode(e) } });
      }
    },

    deleteMessage: async (messageId) => {
      const cid = get().conversationId;
      if (!cid) return;
      const target = get().messages.find((m) => m.id === messageId);
      // 未持久化（本地临时 id / 空回答未被服务端落库）⇒ 无可删对象，静默无操作（UI 不显示删除入口）
      if (!target?.serverId) return;
      await deleteAiConversationMessage(cid, target.serverId);
      set((st) => ({
        messages: st.messages.filter((m) => m.id !== messageId),
        // 服务端删消息不刷新会话 `updated_at`，但 `message_count` 会变 → 同步本地计数
        conversations: st.conversations.map((c) =>
          c.id === cid ? { ...c, message_count: Math.max(0, c.message_count - 1) } : c,
        ),
      }));
    },

    retryMessage: async (messageId) => {
      const st = get();
      if (st.streaming) return;
      const idx = st.messages.findIndex((m) => m.id === messageId);
      const failed = st.messages[idx];
      // 仅「末条失败回答」可重试：非末条重试会连带丢弃其后消息，正常回答重试会多留一轮问答
      if (!failed || failed.role !== 'assistant' || failed.status !== 'error') return;
      if (idx !== st.messages.length - 1) return;
      let userIdx = -1;
      for (let i = idx - 1; i >= 0; i -= 1) {
        if (st.messages[i].role === 'user') {
          userIdx = i;
          break;
        }
      }
      if (userIdx < 0) return;
      const question = st.messages[userIdx].content;
      // 丢弃本地「提问 + 失败回答」，由 ask 重新追加，界面呈现为「本次尝试被替换」
      // （提问在服务端已随上一轮流落库，重试会在历史中再记一条同文提问——客户端无法复用已落库提问）
      set({ messages: st.messages.slice(0, userIdx) });
      await get().ask(question);
    },

    ask: async (question, context, styleOverride, isolated, allow404Retry = true, retry) => {
      const q = question.trim();
      if (!q || get().streaming) return;
      if (q.length > AI_MAX_QUESTION_CHARS) {
        set({ error: { code: 'too_long' } });
        return;
      }
      // 无可用档案 ⇒ 仅引导配置态（页面已禁用发送，此处兜住程序化调用）；**不降级**走旧四字段
      const profileId = resolveProfileId();
      if (!profileId) {
        // 静默失败可见化（2026-10-06 审计 C-P3-4）：悬浮球渲染 store.error，不再「点了没反应」
        set({ error: { code: 'no_profile' } });
        return;
      }

      const userMessage: AiChatMessage = { id: nextId(), role: 'user', content: q, status: 'done', ...(isolated ? { isolated: true } : {}) };
      const assistantId = nextId();
      const assistantMessage: AiChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        thinking: '',
        status: 'streaming',
        ...(isolated ? { isolated: true } : {}),
      };
      set((st) => ({
        messages: [...st.messages, userMessage, assistantMessage],
        streaming: true,
        error: null,
        usage: null,
      }));

      const controller = new AbortController();
      activeController = controller;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, TIMEOUT_MS);

      try {
        await askAssistant(
          {
            question: q,
            style: styleOverride ?? get().style,
            context,
            // 档案路径：协议 / 模型 / 端点 / Key / 思考档位全部由服务端解密档案取得（Key 不上行）
            modelProfileId: profileId,
            // isolated（悬浮球配队场景）：不带主页会话 id（每轮独立新会话）且不回带历史——
            // 实机教训（2026-09-30）：共享会话时上轮候选清单被回带，模型把历史候选当
            // 「站内图鉴全集」并幻觉出图鉴中不存在的队伍名单。
            conversationId: isolated ? null : get().conversationId,
            historyLimit: isolated ? 0 : get().historyLimit,
            // ADR-136：isolated（配对助手浮球）= 即时对话，不落历史（服务端不建会话不落消息）
            ...(isolated ? { ephemeral: true } : {}),
            // ADR-128 重做模式（regenerate / compareVariants 透传；缺省不带）
            ...(retry != null ? { retry } : {}),
          },
          {
            onMeta: (conversationId) => {
              // 流首事件：服务端此刻已建 / 定会话并落绑定 → 立即拉列表取回标题与档案名
              // isolated 模式不认领会话 id（不续聊、不挤占主页当前会话）
              if (!isolated) {
                set({ conversationId });
                void get().refreshConversations();
              }
            },
            onDelta: (text) => {
              set((st) => ({
                messages: st.messages.map((m) =>
                  m.id === assistantId ? { ...m, content: m.content + text } : m,
                ),
              }));
            },
            onThinking: (text) => {
              // AD-4 不变量：思考内容写**独立字段**，绝不并入 `content`
              // （混入会同时污染答案落库、接地校验与内容审核三处）
              set((st) => ({
                messages: st.messages.map((m) =>
                  m.id === assistantId ? { ...m, thinking: (m.thinking ?? '') + text } : m,
                ),
              }));
            },
            onProposal: (proposal) => {
              // ADR-076 P3a：提案写独立字段（与 thinking 同款独立通道，不并入 content）
              // 2026-10-06 拓展：多提案逐张累积（服务端 ≤3 张逐事件下发）
              set((st) => ({
                messages: st.messages.map((m) =>
                  m.id === assistantId
                    ? { ...m, proposal, proposals: [...(m.proposals ?? []), proposal] }
                    : m,
                ),
              }));
            },
            onGroundedWarning: (entities) => {
              set((st) => ({
                messages: st.messages.map((m) =>
                  m.id === assistantId ? { ...m, groundedWarning: entities } : m,
                ),
              }));
            },
            onStructured: (structured) => {
              // ADR-421 P2：结构化三区写独立字段（不并入 content；旧服务端不回调）
              set((st) => ({
                messages: st.messages.map((m) =>
                  m.id === assistantId ? { ...m, structured } : m,
                ),
              }));
            },
            onDone: (usage, messageId) => {
              // ADR-128：done 回传服务端消息 id → 反馈引用锚点（null = 不可反馈）。
              patchAssistant(assistantId, { status: 'done', usage, messageId });
              set({ streaming: false, usage });
            },
            onStreamError: (message) => {
              // 终态：清空本次已渲染内容（服务端契约 error 后无 done）；思考内容一并丢弃避免误导
              patchAssistant(assistantId, {
                content: '',
                thinking: '',
                proposal: undefined,
                status: 'error',
                error: message,
                errorCode: 'stream',
              });
              set({ streaming: false, error: { code: 'stream', detail: message } });
            },
          },
          controller.signal,
        );
        // 流关闭但未收到 done / error（异常截断）→ 收尾为 done，保留已生成内容
        set((st) =>
          st.streaming
            ? {
                streaming: false,
                messages: st.messages.map((m) =>
                  m.id === assistantId && m.status === 'streaming'
                    ? { ...m, status: 'done' as const }
                    : m,
                ),
              }
            : {},
        );
      } catch (e) {
        if (timedOut) {
          patchAssistant(assistantId, { content: '', thinking: '', proposal: undefined, status: 'error', errorCode: 'timeout' });
          set({ streaming: false, error: { code: 'timeout' } });
        } else if (e instanceof DOMException && e.name === 'AbortError') {
          // 用户主动停止：保留已生成的部分内容（服务端只持久化非空回答，故可能不可删）
          patchAssistant(assistantId, { status: 'done' });
          set({ streaming: false });
        } else if (e instanceof AiAssistantHttpError && e.status === 404 && !isolated && get().conversationId && allow404Retry) {
          // 404 自愈（2026-10-06 审计 S-P3-5 客户端侧）：续聊会话在服务端不存在（被删 /
          // 新建会话落库失败后的幽灵 id）→ 丢弃会话 id、移除本对失败消息后重发一次
          set((st) => ({ conversationId: null, messages: st.messages.slice(0, -2) }));
          await get().ask(question, context, styleOverride, isolated, false);
        } else if (e instanceof AiAssistantHttpError) {
          patchAssistant(assistantId, {
            content: '',
            thinking: '',
            proposal: undefined,
            status: 'error',
            errorCode: mapHttpStatus(e.status),
          });
          set({ streaming: false, error: { code: mapHttpStatus(e.status), detail: String(e.status) } });
        } else {
          patchAssistant(assistantId, { content: '', thinking: '', proposal: undefined, status: 'error', errorCode: 'network' });
          set({
            streaming: false,
            error: { code: 'network', detail: e instanceof Error ? e.message : String(e) },
          });
        }
      } finally {
        clearTimeout(timer);
        activeController = null;
        // 流已终结 → 回填服务端消息 id（E-31）+ 刷新列表（服务端为真相源）。
        // isolated 跳过（2026-10-06 审计 C-P2-5③）：隔离消息不参与主页会话 id 对齐，
        // 防同文提问把主页消息 id 错挂到隔离消息上（误删风险）
        if (!isolated) {
          void syncServerIds();
          void get().refreshConversations();
        }
      }
    },

    pruneIsolatedMessages: () => {
      set((st) => ({ messages: st.messages.filter((m) => !m.isolated) }));
    },

    sendFeedback: async (assistantId, verdict) => {
      const st = get();
      const msg = st.messages.find((m) => m.id === assistantId);
      const cid = st.conversationId;
      if (!msg || msg.role !== 'assistant' || msg.messageId == null || !cid) return;
      // 一人一票：本地已投过则忽略（服务端同样幂等；本地置态避免重复请求）。
      if (msg.feedback) return;
      patchAssistant(assistantId, { feedback: verdict }); // 乐观置态
      try {
        await sendAnswerFeedback({
          conversationId: cid,
          messageId: msg.messageId,
          verdict,
        });
      } catch (e) {
        // 反馈失败回滚置态（用户可重试；不打扰式提示走页面级 error 通道）
        patchAssistant(assistantId, { feedback: undefined });
        console.warn('ai: 回答反馈上报失败', e);
        set({ error: { code: 'network' } });
      }
    },

    regenerate: async (assistantId, mode) => {
      const st = get();
      if (st.streaming) return;
      const idx = st.messages.findIndex((m) => m.id === assistantId);
      // 取该回答前的最近一条 user 问法（重做 = 以原问法再问一轮；旧回答保留供对比）。
      const prev = idx > 0 ? st.messages[idx - 1] : null;
      if (!prev || prev.role !== 'user') return;
      await get().ask(prev.content, undefined, undefined, prev.isolated, true, mode);
    },

    compareVariants: async (assistantId) => {
      const st = get();
      if (st.streaming) return;
      // 串行两轮：先「重新回答」（mode 1），完成后再「另一种解法」（mode 2）——
      // 两个回答各自带反馈按钮，用户对更优的那个点赞即可（另一个可点踩）。
      await get().regenerate(assistantId, 1);
      await get().regenerate(assistantId, 2);
    },

    stop: () => {
      activeController?.abort();
    },

    clearError: () => set({ error: null }),
  };
});
