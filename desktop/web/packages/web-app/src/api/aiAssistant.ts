/**
 * 通用 AI 助手 API（BYOK · 模型档案 · 会话 · SSE 流式问答）
 *
 * 服务端契约（core/battle-server/src/routes/）：
 * - 问答：`POST /api/ai/assistant/ask`（[ai_assistant.rs]）
 *   - 档案路径（推荐）：`{ question, style, model_profile_id, conversation_id?, history_limit? }`
 *   - 旧路径（向后兼容）：`{ question, style, protocol, model, key, endpoint, ... }`
 *   - 响应 `text/event-stream`，事件类型
 *     - `meta`     — `{ conversation_id }`（**流的首个事件**，新建会话 id 经此回传，客户端据此续聊）
 *     - `delta`    — `{ text }` 正文增量
 *     - `thinking` — `{ text }` **思考过程**增量（与 `delta` 同构；模型 / 协议无思考能力时不产生该事件）
 *     - `done`     — `{ usage: { input_tokens, output_tokens } | null }` 正常结束
 *     - `error`    — `{ message }` 流内错误 / 输出审核拦截（**终态，其后无 done**）
 *   - 建流前失败以普通 HTTP 状态码返回（门禁 403 / 校验 400 / 超长 413 / 配额 429 /
 *     输入审核拦截 422 / 会话或档案非本人 404 / 主密钥缺失 503 / 上游不可用 502 或 503），不进入 SSE。
 * - 自检：`POST /api/ai/assistant/test` body `{ protocol, model, key, endpoint }`
 *   → `200 { ok, reason }`（不计配额 / 不走隐私门禁 / 不落库，见 [testAssistantConnectivity]）
 * - 模型档案：`GET|POST /api/ai/assistant/profiles`、`PATCH|DELETE .../profiles/{id}`（[ai_profiles.rs]）
 * - 会话：`GET|POST /api/ai/assistant/conversations`、`PATCH|DELETE .../conversations/{id}`、
 *   `GET .../conversations/{id}/messages`（[ai_conversations.rs]）
 *
 * ⚠️ BYOK（R-1 / R-2）：档案路径下 **Key 由服务端加密落库、仅在服务端解密使用**，请求体不带 Key；
 * 旧路径下 Key 由客户端随请求体上行，服务端仅内存持有透传第三方端点，**不落库、不落文件、不落日志**。
 * 读接口**永不回明文 Key**，只回 `key_masked`（ADR-045 AD-2 / 规范 §3.2）。
 *
 * 归属校验口径（规范 §2.6）：他人档案 / 会话一律 **404**（不泄露存在性），故本模块只需按状态码分流。
 *
 * ✅ 符合 L1-002（API 层收口，UI 不直接 fetch）
 * ✅ 符合 L1-005（UI 经状态容器取数）／R-3（Key 不落客户端持久化）
 */
import { isAxiosError } from 'axios';
import { getAccessToken, getRefreshToken } from '../stores/authStore';
import { refreshAccessToken } from './client';
import { resolveApiUrl } from './desktopGate';

/** 上游协议（与服务端 `LlmProtocol` 取值同名） */
export type AiProtocol = 'anthropic_messages' | 'openai_chat' | 'openai_responses';

/** 回答风格（§5.3 事实 / 参谋） */
export type AiAnswerStyle = 'fact' | 'advisor';

/**
 * 思考强度档位（ADR-045 AD-6：**三档，不含关闭**）。
 *
 * **客户端只传枚举**，档位 → 上游参数（Anthropic `budget_tokens` / OpenAI `reasoning.effort`）的折算
 * 是服务端单一真相源（`llm_proxy.rs`，L1-016），禁止各端自行折算数值（L1-012）。
 */
export type AiThinkingLevel = 'low' | 'medium' | 'high';

/**
 * 单次请求的思考档覆盖（2026-12-23 按功能选择器引入）：在档案三档基础上增加 `off`。
 *
 * 服务端 `AskRequest.thinking_level` 接受四值（`off/low/medium/high`）；`off` 对
 * Anthropic/Responses 不注入思考参数、对 MiMo openai_chat 下发 `thinking.type=disabled`。
 * 档案设置仍保持三档（E-27 不含关闭），本类型只用于**请求级覆盖**与按功能持久化偏好。
 */
export type AiRequestThinkingLevel = 'off' | 'low' | 'medium' | 'high';

/** 归一化 token 用量（服务端 `LlmUsage`，不计费，仅作分析锚点） */
export interface AiUsage {
  input_tokens: number;
  output_tokens: number;
}

/**
 * 问答入参（**两条凭据路径二选一**，见服务端 `resolve_upstream_creds`）。
 *
 * - 档案路径（推荐）：只传 [modelProfileId]；协议 / 模型 / 端点 / Key / 思考档位全部由服务端解密档案取得。
 * - 旧路径（向后兼容）：[protocol] + [model] + [key] + [endpoint] 四字段齐全。
 *
 * 两者都传时服务端**以档案为准**并记 `warn`，故本模块在 [askAssistant] 内互斥地写入请求体。
 */
/** 接地上下文块（ADR-076 P2）：客户端实时状态的 labelled 块（标题 + 正文）。 */
export interface AskContextBlock {
  title: string;
  body: string;
}

/** 接地上下文（ADR-076 P2）：大块客户端实时状态（队伍配置 / 讲解链上下文）。 */
export interface AskContextPayload {
  /**
   * 种类白名单（服务端校验）：`team_edit`（配队对话）/ `advisor_explain`（战斗讲解链）/
   * `gamescript_extract`（剧本抽取任务：跳过意图解析与提案契约的直答快通道，2026-12-15）/
   * `battle_review`（对局复盘剧本 battle_review/v1：结构化 JSON 复盘直答快通道，ADR-493，2026-12-16）。
   */
  kind: 'team_edit' | 'advisor_explain' | 'lineup_analysis' | 'gamescript_extract' | 'battle_review';
  blocks: AskContextBlock[];
  /**
   * 打击面缺口攻击属性（2026-10-06 根修）：按「能 2x 克制的未覆盖防守属性数」降序的
   * **引擎属性键**（小写英文，如 `fire`；locale 无关，服务端 normalize_type 同空间识别）。
   * 服务端对 team_edit 据此**无条件**取保底候选池——意图路由失手（「帮我补一只」无实体
   * 可提）时模型仍持有合法精灵词汇表（提案契约 pet_name 来源）。
   * 空数组 / 缺省 = 不启用（全覆盖或旧链路），向后兼容。
   */
  gap_types?: string[];
}

/** 配队提案技能项（服务端已校验在学习面；id = DB 技能 id，零反查） */
export interface AiProposalSkillView {
  id: number;
  name: string;
}

/** 配队提案（ADR-076 P3a · SSE `proposal` 事件载荷，服务端校验后形态）：
 *  LLM 出选择（精灵/性格/技能/方向），引擎出数值（六维/属性 DB 真值）+ 校验（F8 修订口径）。 */
export interface AiTeamProposalView {
  action: string;
  slot_index: number;
  pet_name: string;
  family_id: number;
  form_id: number;
  /** 命中形态名（LLM 点名 form_name 唯一命中时；2026-10-06 拓展，展示用） */
  form_name?: string | null;
  types_zh: string;
  nature_id?: number;
  nature?: string;
  direction?: string;
  skills: AiProposalSkillView[];
  targets: string[];
  reasons: string[];
  stats: number[];
  warnings: string[];
}

/** 结构化回答（ADR-421 P2 契约 v1 · 服务端 `done.structured` 增量载荷）。
 *  旧服务端不带该字段 → 前端退回纯文本渲染。 */
export interface AiStructuredAnswer {
  conclusion: string;
  reasoning: string;
  confidence: 'high' | 'medium' | 'low' | 'unknown';
  /** ADR-421 P2 `cite_key`：引用核验报告（不清空正文，仅提示） */
  citations?: {
    cited: string[];
    missing: string[];
    uncited_numeric: number;
  };
}

export interface AskAssistantParams {
  question: string;
  style: AiAnswerStyle;
  /** 模型档案 id（推荐路径；调用方从当前档案 / 会话绑定档案取得） */
  modelProfileId?: string;
  /** 上游协议（旧路径必填） */
  protocol?: AiProtocol;
  /** 用户指定模型名（旧路径必填） */
  model?: string;
  /** 用户自带 Key（旧路径必填；本模块不自行读取存储） */
  key?: string;
  /** 用户配置的完整端点或 base_url（旧路径必填） */
  endpoint?: string;
  /** 会话 id：传入则续聊；不传则新建（新 id 经 `meta` 事件回传） */
  conversationId?: string | null;
  /** 上下文窗口条数（服务端默认 10 / 上限 50 / 0 = 不带历史） */
  historyLimit?: number;
  /**
   * 即时对话（ADR-136）：不产生历史记录（不建会话、不落消息、done 无 message_id）。
   * 配对助手浮球（isolated）等瞬态交互置 true；`advisor_explain` 直答服务端恒按即时处理。
   */
  ephemeral?: boolean;
  /** 接地上下文（ADR-076 P2）：渲染为【用户上下文】块注入 system；不落库、不进意图解析 */
  context?: AskContextPayload;
  /**
   * 重做模式（ADR-128 反馈闭环）：`1` = 重新回答（跳过学习库缓存 + 换策略）；
   * `2` = 另一种解法（重做 + 多计划采样合并取数）。缺省 = 常规。
   */
  retry?: 1 | 2;
  /**
   * 思考档覆盖（2026-12-23）：军师链等**回合内时敏**调用显式传 `'off'`——缺省时服务端
   * 按模型档案的 `thinking_level`（默认 medium），高思考档单次可达分钟级，远超 35s
   * 回合窗（ADR-491 对 `gamescript_extract` 已同款强制关，本字段是通用化入口）。
   */
  thinkingLevel?: AiRequestThinkingLevel;
}

/**
 * 流式回调（UI 侧状态更新入口，全部在状态容器内消费）。
 *
 * `onThinking` 与 `onDelta` **必须分流到不同状态字段**：思考内容不参与正文累积、不落库、不回填历史
 * （ADR-045 AD-4 不变量），混入正文即污染答案与接地校验。
 */
export interface AskAssistantHandlers {
  onMeta: (conversationId: string) => void;
  onDelta: (text: string) => void;
  /** 思考过程增量；模型 / 协议无思考能力时**整条流都不会回调**（不报错、不降级） */
  onThinking: (text: string) => void;
  /**
   * 流结束。`messageId` 为服务端落库的 assistant 消息 id（ADR-128 反馈引用锚点；
   * 服务端未回传 / 落库失败 / 旧版本 → `null`，此时不提供反馈入口）。
   */
  onDone: (usage: AiUsage | null, messageId: number | null) => void;
  onStreamError: (message: string) => void;
  /**
   * 配队提案事件（ADR-076 P3a）：`done` 前下发（服务端校验后的结构体）；
   * 无提案的回答不回调。旧流没有该事件 —— 消费方可选实现（对齐 thinking 的可选性）。
   */
  onProposal?: (proposal: AiTeamProposalView) => void;
  /**
   * 接地告警事件（2026-10-06 拓展，ADR-076 v2.0）：回答含图鉴外实体名（幻觉名）时
   * `done` 前下发——正文不撤回，由前端渲染「含未接地名称，谨慎采信」提示。
   */
  onGroundedWarning?: (entities: string[]) => void;
  /**
   * 结构化回答（ADR-421 P2 契约 v1）：`done.structured` 存在时回调一次（在 onDone 之前）。
   * 旧服务端不带该字段 → 整条流不回调。
   */
  onStructured?: (structured: AiStructuredAnswer) => void;
}

/** 连通性自检入参（无 `question` / 会话字段：探测是无业务语境的链路验证） */
export interface TestConnectivityParams {
  protocol: AiProtocol;
  model: string;
  key: string;
  endpoint: string;
}

/**
 * 连通性自检结论（服务端 `TestResponse.reason` 的**封闭取值集**，与服务端
 * `routes::ai_assistant::connectivity_reason` 一一对应；新增取值须同步两端）。
 *
 * 与 `AiAssistantErrorCode` 是两个维度：本集合服务「配置是否可用 + 是谁的问题」的诊断，
 * 前者服务问答链路失败的原因归类。
 */
export type AiConnectivityReason =
  | 'ok'
  | 'invalid_request'
  | 'transport'
  | 'decode'
  | 'auth'
  | 'not_found'
  | 'rate_limited'
  | 'bad_request'
  | 'upstream';

/** 连通性自检结果（`ok` 为 `reason === 'ok'` 的布尔投影，便于直接判断） */
export interface TestConnectivityResult {
  ok: boolean;
  reason: AiConnectivityReason;
}

/**
 * 模型档案视图（服务端 `ModelProfileView`，规范 §2.1）。
 *
 * `endpoint` 回显明文（非机密，需支持编辑）；**Key 永不回明文**，只回 [keyMasked]（掩码展示）。
 * `protocol` / `thinking_level` 服务端为 `String`，此处按枚举窄化（服务端写入侧受枚举约束）。
 */
export interface AiModelProfileView {
  id: string;
  /** 用户备注名（1..24 字）：列表与正文展示的**唯一标识** */
  name: string;
  protocol: AiProtocol;
  model: string;
  endpoint: string;
  /** 掩码 Key（如 `sk-…abcd`）；提交编辑时原样回传 = 保留原 Key */
  keyMasked: string;
  thinkingLevel: AiThinkingLevel;
  /** 是否为全局默认档案（每用户至多一条） */
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 新建档案入参（`key` 必填：BYOK 下无 Key 即不可用，服务端拒绝建出「空 Key 档案」） */
export interface CreateAiProfileParams {
  name: string;
  protocol: AiProtocol;
  model: string;
  endpoint: string;
  key: string;
  /** 缺省服务端按 `medium` 落库 */
  thinkingLevel?: AiThinkingLevel;
  /** 缺省 `false`；置 `true` 时服务端同事务先清既有默认 */
  isDefault?: boolean;
}

/**
 * 改档案入参（**部分更新**，缺省字段不动）。
 *
 * `key` 四场景（服务端 `resolve_key_enc`）：缺省 / 空串 / **等于当前 `keyMasked`** ⇒ 保留原 Key。
 * 编辑表单未改 Key 时请回传 `keyMasked` 或直接省略该字段，**禁止**回传掩码以外的伪造值。
 */
export interface UpdateAiProfileParams {
  name?: string;
  protocol?: AiProtocol;
  model?: string;
  endpoint?: string;
  key?: string;
  thinkingLevel?: AiThinkingLevel;
  /** **只能置默认，不能取消默认**（传 `false` 视为不改变） */
  isDefault?: boolean;
}

/**
 * 会话列表项（服务端 `ConversationSummary`，规范 §2.2）。
 *
 * `model_profile_name` 为**服务端 join 得出的冗余展示字段**，客户端**禁止自行拼接**（档案已删 ⇒ `null`）。
 */
export interface AiConversationSummary {
  id: string;
  /** 首轮问答时由服务端按提问生成；在此之前为空串，由前端渲染本地占位文案 */
  title: string;
  /** 会话级绑定档案；`null` = 未绑定 ⇒ 问答时回落全局默认（ADR-045 AD-5） */
  model_profile_id: string | null;
  model_profile_name: string | null;
  pinned: boolean;
  message_count: number;
  created_at: string;
  updated_at: string;
}

/** 会话消息项（服务端 `ConversationMessage`）：`content` 为**正文**，不含思考过程（AD-4） */
export interface AiConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
}

/**
 * 会话列表 keyset 游标：取上一页**末条**的 `pinned` / `updatedAt` / `id`。
 *
 * 三项**必须同时提供**（服务端部分提供 ⇒ `400`，防「翻页永远拿到首页」死循环）；
 * 首页不传游标。本模块负责把 `pinned` 布尔折算为服务端要求的 `0` / `1`。
 */
export interface AiConversationCursor {
  pinned: boolean;
  updatedAt: string;
  id: string;
}

/** 改会话入参（**部分更新**；三类全缺省时为空操作，不刷新 `updated_at`） */
export interface UpdateAiConversationParams {
  /** 新标题（非空且 ≤ 30 字，超限服务端显式 `400`，输入框须同步 `maxLength`） */
  title?: string;
  pinned?: boolean;
  /** 换绑档案 id；空串等同未传（即不改绑定）。换绑**刻意不刷新 `updated_at`**（不把会话顶到最前） */
  modelProfileId?: string;
}

/**
 * 建流前 / 管理接口失败的 HTTP 状态码错误（供页面按 E-11 映射为可读文案）。
 * 网络层失败（断网 / 超时 / 主动中止）保持原始 `Error`，不包装。
 */
export class AiAssistantHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    // ADR-132 F-104（2026-10-16 实机 429）：限流给出**可读文案**（旧行为=裸状态码，
    // 用户只看到「ai assistant request failed: 429」不知所以然）；其余状态保持原样（E-11 映射按码分流）。
    super(
      status === 429
        ? 'ai assistant rate limited: 429（模型限流，已自动重试一次仍失败——请稍候再试）'
        : `ai assistant request failed: ${status}`,
    );
    this.name = 'AiAssistantHttpError';
    this.status = status;
  }
}

/** 与服务端 `lib.rs` 挂载一致（`/api` 前缀别名 + 本站 JWT 鉴权） */
const ASK_URL = '/api/ai/assistant/ask';
const TEST_URL = '/api/ai/assistant/test';
const PROFILES_URL = '/api/ai/assistant/profiles';
const CONVERSATIONS_URL = '/api/ai/assistant/conversations';

/** 本模块自用的请求描述（headers 固定为字符串字典，便于叠加 Authorization） */
interface JsonRequestInit {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

/**
 * 发起一次带本站 JWT 的请求；401 时刷新令牌并**只重试一次**（与 [client.ts](./client.ts) 同源复用
 * 同一个 `refreshAccessToken`），问答 / 自检 / 档案 / 会话四类请求共用此入口，避免第二份 401 分流实现漂移。
 *
 * 刷新失败必须按**失败原因**分流，否则会被 store 统一误报为「网络异常」：
 * - 本地无 refresh token（从未登录 / 会话已被清）或服务端明确拒绝刷新（401 invalid_grant）
 *   → 会话失效，归一为 401，由 store `mapHttpStatus` 归 `unauthorized`（UI 文案「请重新登录」）；
 * - 其余（刷新请求网络层失败，本地仍有 refresh token）→ 原样抛出 → store 归 `network`（真断网）。
 *
 * @throws {AiAssistantHttpError} 刷新后仍 401 / 服务端明确拒绝刷新
 */
async function fetchWithAuthRetry(url: string, init: JsonRequestInit): Promise<Response> {
  // ADR-132 F-104（2026-10-16 实机 429）：限流**自动退避重试一次**（Retry-After 优先，
  // 上限 3s；否则 1.5s）——429 多为瞬时（并发/额度窗口），一次退避救回整回合；仍 429 ⇒ 抛错由上层给可读文案。
  for (let attempt = 0; ; attempt += 1) {
    const resp = await fetchWithAuthRetryOnce(url, init);
    if (resp.status !== 429 || attempt >= 1) return resp;
    const ra = Number.parseInt(resp.headers?.get?.('retry-after') ?? '', 10);
    const waitMs = Math.min(3000, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1500);
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

async function fetchWithAuthRetryOnce(url: string, init: JsonRequestInit): Promise<Response> {
  const send = (token: string | null) =>
    fetch(resolveApiUrl(url), {
      method: init.method,
      headers: {
        ...init.headers,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: init.body,
      signal: init.signal,
    });

  const res = await send(getAccessToken());
  if (res.status !== 401) return res;

  const hadRefreshToken = Boolean(getRefreshToken());
  let fresh: string;
  try {
    fresh = await refreshAccessToken();
  } catch (refreshError) {
    const authRejected = isAxiosError(refreshError) && Boolean(refreshError.response);
    if (!hadRefreshToken || authRejected) throw new AiAssistantHttpError(401);
    throw refreshError;
  }
  return send(fresh);
}

/**
 * 发一个返回 JSON 的请求（档案 / 会话读接口与写接口）。
 *
 * @throws {AiAssistantHttpError} 任何非 2xx（含 400 校验 / 404 非本人 / 409 重名 / 503 主密钥缺失）
 */
async function sendJson<T>(
  url: string,
  method: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetchWithAuthRetry(url, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal,
  });
  if (!res.ok) throw new AiAssistantHttpError(res.status);
  return (await res.json()) as T;
}

/**
 * 发一个**忽略返回体**的请求（`DELETE` 返回 `204`；改会话返回 `200` 空体）。
 *
 * 与 [sendJson] 分开实现：空体 / `null` 体在 `res.json()` 上会抛错，而这两类接口的调用方
 * 只需要「是否成功」，无需解析（也不该为解析写出防御分支）。
 *
 * @throws {AiAssistantHttpError} 任何非 2xx
 */
async function sendVoid(
  url: string,
  method: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetchWithAuthRetry(url, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal,
  });
  if (!res.ok) throw new AiAssistantHttpError(res.status);
}

/** 解析单个 SSE 帧（`event: x` + 若干 `data: y` 行） */
function parseFrame(raw: string): { event: string; data: string } | null {
  let event = '';
  const dataLines: string[] = [];
  for (const line of raw.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  if (!event) return null;
  return { event, data: dataLines.join('\n') };
}

/**
 * 分发单个帧到回调；非法 JSON 静默忽略。
 *
 * **未知事件名一律静默忽略**（`default: break`）：这是契约向前兼容的落点 —— 旧客户端收到
 * 新增的 `thinking` 事件必须不崩流、不误渲染正文（B-20）。
 */
function dispatchFrame(frame: { event: string; data: string }, handlers: AskAssistantHandlers): void {
  let payload: unknown = null;
  if (frame.data) {
    try {
      payload = JSON.parse(frame.data);
    } catch {
      return;
    }
  }
  const obj = (payload ?? {}) as Record<string, unknown>;
  switch (frame.event) {
    case 'meta': {
      const cid = obj.conversation_id;
      if (typeof cid === 'string' && cid) handlers.onMeta(cid);
      break;
    }
    case 'delta': {
      if (typeof obj.text === 'string') handlers.onDelta(obj.text);
      break;
    }
    case 'thinking': {
      if (typeof obj.text === 'string') handlers.onThinking(obj.text);
      break;
    }
    case 'proposal': {
      // ADR-076 P3a：字段做最小结构校验后透传（服务端已全量校验，客户端不重复校验）
      if (typeof obj.pet_name === 'string' && Array.isArray(obj.skills)) {
        handlers.onProposal?.(obj as unknown as AiTeamProposalView);
      }
      break;
    }
    case 'grounded_warning': {
      // 2026-10-06 拓展：接地告警（实体级幻觉提示；最小结构校验后透传）
      if (Array.isArray(obj.entities)) {
        const entities = obj.entities.filter((x): x is string => typeof x === 'string' && x.length > 0);
        if (entities.length > 0) handlers.onGroundedWarning?.(entities);
      }
      break;
    }
    case 'done': {
      const u = obj.usage as { input_tokens?: unknown; output_tokens?: unknown } | null | undefined;
      // ADR-128：done 事件可带 `message_id`（assistant 消息落库 id，反馈引用锚点；
      // 旧服务端不带该字段 → null，反馈按钮自然不可用）。
      const messageId = typeof obj.message_id === 'number' && obj.message_id > 0 ? obj.message_id : null;
      // ADR-421 P2：done 可带 structured（结论/推理/置信）；最小结构校验后透传。
      const st = obj.structured as Record<string, unknown> | null | undefined;
      if (st && typeof st.conclusion === 'string' && st.conclusion.length > 0) {
        const conf = st.confidence;
        const cit = st.citations as Record<string, unknown> | null | undefined;
        const strArray = (x: unknown): string[] =>
          Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [];
        const citations = cit
          ? {
              cited: strArray(cit.cited),
              missing: strArray(cit.missing),
              uncited_numeric:
                typeof cit.uncited_numeric === 'number' ? cit.uncited_numeric : 0,
            }
          : undefined;
        handlers.onStructured?.({
          conclusion: st.conclusion,
          reasoning: typeof st.reasoning === 'string' ? st.reasoning : '',
          confidence:
            conf === 'high' || conf === 'medium' || conf === 'low' ? conf : 'unknown',
          ...(citations ? { citations } : {}),
        });
      }
      handlers.onDone(
        u && typeof u.input_tokens === 'number' && typeof u.output_tokens === 'number'
          ? { input_tokens: u.input_tokens, output_tokens: u.output_tokens }
          : null,
        messageId,
      );
      break;
    }
    case 'error': {
      handlers.onStreamError(typeof obj.message === 'string' && obj.message ? obj.message : '');
      break;
    }
    default:
      break;
  }
}

/**
 * 发起一次问答（SSE 流式），逐帧回调给状态容器。
 *
 * 鉴权与 401 刷新与 [client.ts](./client.ts) **同源复用**（axios 不便处理 SSE，故用
 * `fetch` + `ReadableStream` 读流，但刷新走同一个 `refreshAccessToken`）。
 * 刷新只重试一次，避免刷新失败时自旋（F9）。
 *
 * 凭据两条路径在请求体内**互斥**：传了 [AskAssistantParams.modelProfileId] 就不再带旧四字段，
 * 免得服务端记 `warn`（§2.7 显式路径优先）—— 也避免「看似带了 Key，其实服务端不读」的错觉。
 *
 * @throws {AiAssistantHttpError} 建流前 HTTP 失败（含刷新后仍 401）
 * @throws {DOMException|TypeError} 网络层失败 / `AbortController.abort()` 中止
 */
export async function askAssistant(
  params: AskAssistantParams,
  handlers: AskAssistantHandlers,
  signal: AbortSignal,
): Promise<void> {
  const creds = params.modelProfileId
    ? { model_profile_id: params.modelProfileId }
    : {
        protocol: params.protocol,
        model: params.model,
        key: params.key,
        endpoint: params.endpoint,
      };
  const body = JSON.stringify({
    question: params.question,
    style: params.style,
    ...creds,
    ...(params.conversationId ? { conversation_id: params.conversationId } : {}),
    ...(params.historyLimit != null ? { history_limit: params.historyLimit } : {}),
    // ADR-136 即时对话（不落历史）；缺省不带（旧服务端忽略未知字段）。
    ...(params.ephemeral ? { ephemeral: true } : {}),
    // ADR-128 重做模式（1=重新回答 / 2=另一种解法）；缺省不带。
    ...(params.retry != null ? { retry: params.retry } : {}),
    // 2026-12-23：思考档覆盖（军师回合内时敏链传 'off'；缺省不带 = 服务端按档案）。
    ...(params.thinkingLevel ? { thinking_level: params.thinkingLevel } : {}),
    ...(params.context
      ? {
          context: {
            kind: params.context.kind,
            blocks: params.context.blocks.map((b) => ({ title: b.title, body: b.body })),
            ...(params.context.gap_types?.length ? { gap_types: params.context.gap_types } : {}),
          },
        }
      : {}),
  });

  const res = await fetchWithAuthRetry(ASK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body,
    signal,
  });
  if (!res.ok || !res.body) throw new AiAssistantHttpError(res.status);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    // 帧按 `\n\n` 切分后即被消费，buffer 始终只留未完成的一帧，体量可控
    buffer += decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, '\n');
    let sep = buffer.indexOf('\n\n');
    while (sep >= 0) {
      const frame = parseFrame(buffer.slice(0, sep));
      buffer = buffer.slice(sep + 2);
      if (frame) dispatchFrame(frame, handlers);
      sep = buffer.indexOf('\n\n');
    }
  }
  // 尾帧残片（服务端正常以 \n\n 收尾，此处仅防御异常截断）
  const tail = parseFrame(buffer.trim());
  if (tail) dispatchFrame(tail, handlers);
}

/**
 * 模型连通性自检（BYOK）：保存 Key 后自动探测一次，让用户在发起问答前就确认配置可用。
 *
 * 服务端 `POST /api/ai/assistant/test` **不走隐私门禁、不落库**（每日配额已废止 ADR-134，与问答均不计次），探测文本为固定
 * `ping`（不含任何用户数据），故本请求的失败**不进入问答错误码体系**，只作配置诊断。
 *
 * **成功响应恒为 200 + 服务端判定的 `{ ok, reason }`**：上游 401（Key 无效）与 404（端点 / 模型名错）
 * 在本服务 HTTP 归一口径下都是 5xx（见服务端 `map_llm_error`，为免与本站 JWT 401 混淆），
 * 据状态码无法区分「是谁的问题」——自检的价值恰在指出这一点。
 * 因此在 `!res.ok` 时抛出的 [AiAssistantHttpError] 只可能是**本站侧问题**：401（JWT 失效）
 * 或路由缺失 / 服务端错误（404 / 5xx，例如后端未部署本接口），调用方须据此区分诊断（见 store
 * `testConnectivity` 的 `server_unavailable`）。
 *
 * @throws {AiAssistantHttpError} 本站侧失败：JWT 失效（401）或后端未就绪（404 / 5xx）
 * @throws {DOMException|TypeError} 网络层失败 / `AbortController.abort()` 中止
 */
export async function testAssistantConnectivity(
  params: TestConnectivityParams,
  signal?: AbortSignal,
): Promise<TestConnectivityResult> {
  const res = await fetchWithAuthRetry(TEST_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      protocol: params.protocol,
      model: params.model,
      key: params.key,
      endpoint: params.endpoint,
    }),
    signal,
  });
  if (!res.ok) throw new AiAssistantHttpError(res.status);
  const data = (await res.json()) as { ok?: unknown; reason?: unknown };
  // reason 为服务端封闭集；未知取值兜底 `upstream`（契约演进时不至于让 UI 无文案可用）
  return {
    ok: data.ok === true,
    reason: typeof data.reason === 'string' ? (data.reason as AiConnectivityReason) : 'upstream',
  };
}

/** 协议窄化：服务端写入侧受枚举约束，未知取值兜底 `openai_chat`（契约演进时不崩 UI） */
function toProtocol(raw: unknown): AiProtocol {
  return raw === 'anthropic_messages' || raw === 'openai_chat' || raw === 'openai_responses'
    ? raw
    : 'openai_chat';
}

/** 档位窄化：未知取值兜底 `medium`（与服务端 `ThinkingLevel::default` 同口径） */
function toThinkingLevel(raw: unknown): AiThinkingLevel {
  return raw === 'low' || raw === 'medium' || raw === 'high' ? raw : 'medium';
}

/** 服务端档案视图 → 客户端模型（`key_masked` → `keyMasked`，枚举窄化） */
function toProfileView(raw: Record<string, unknown>): AiModelProfileView {
  return {
    id: String(raw.id ?? ''),
    name: String(raw.name ?? ''),
    protocol: toProtocol(raw.protocol),
    model: String(raw.model ?? ''),
    endpoint: String(raw.endpoint ?? ''),
    keyMasked: String(raw.key_masked ?? ''),
    thinkingLevel: toThinkingLevel(raw.thinking_level),
    isDefault: raw.is_default === true,
    createdAt: String(raw.created_at ?? ''),
    updatedAt: String(raw.updated_at ?? ''),
  };
}

/** 列本人全部模型档案（P-1；默认优先，其次最近更新 —— 服务端排序即列表顺序） */
export async function listAiProfiles(signal?: AbortSignal): Promise<AiModelProfileView[]> {
  const data = await sendJson<{ profiles?: unknown }>(PROFILES_URL, 'GET', undefined, signal);
  const rows = Array.isArray(data.profiles) ? data.profiles : [];
  return rows.map((r) => toProfileView(r as Record<string, unknown>));
}

/**
 * 新建档案（P-2）。
 *
 * `key` 为明文，**仅在本次请求体内上行一次**，服务端加密落库后即释放（客户端不持久化）。
 *
 * @throws {AiAssistantHttpError} 400（字段非法 / 空）/ 409（`name` 重名）/ 503（主密钥缺失）
 */
export async function createAiProfile(
  params: CreateAiProfileParams,
  signal?: AbortSignal,
): Promise<AiModelProfileView> {
  const data = await sendJson<Record<string, unknown>>(
    PROFILES_URL,
    'POST',
    {
      name: params.name,
      protocol: params.protocol,
      model: params.model,
      endpoint: params.endpoint,
      key: params.key,
      ...(params.thinkingLevel ? { thinking_level: params.thinkingLevel } : {}),
      ...(params.isDefault != null ? { is_default: params.isDefault } : {}),
    },
    signal,
  );
  return toProfileView(data);
}

/**
 * 改档案（P-3，部分更新 + 设默认 + 换 Key）。
 *
 * 未改 Key 时省略 `key`（或回传当前 `keyMasked`）⇒ 服务端保留原 Key。
 *
 * @throws {AiAssistantHttpError} 400 / 404（非本人或不存在）/ 409（改名重名）/ 503（主密钥缺失）
 */
export async function updateAiProfile(
  id: string,
  params: UpdateAiProfileParams,
  signal?: AbortSignal,
): Promise<AiModelProfileView> {
  const data = await sendJson<Record<string, unknown>>(
    `${PROFILES_URL}/${encodeURIComponent(id)}`,
    'PATCH',
    {
      ...(params.name !== undefined ? { name: params.name } : {}),
      ...(params.protocol !== undefined ? { protocol: params.protocol } : {}),
      ...(params.model !== undefined ? { model: params.model } : {}),
      ...(params.endpoint !== undefined ? { endpoint: params.endpoint } : {}),
      ...(params.key !== undefined ? { key: params.key } : {}),
      ...(params.thinkingLevel !== undefined ? { thinking_level: params.thinkingLevel } : {}),
      ...(params.isDefault !== undefined ? { is_default: params.isDefault } : {}),
    },
    signal,
  );
  return toProfileView(data);
}

/**
 * 删档案（P-4）。**不删会话**：服务端在同事务内解除会话绑定（回落全局默认），
 * 删的若是默认档案则同事务选最近更新的一条接替（§4.3）。
 */
export async function deleteAiProfile(id: string, signal?: AbortSignal): Promise<void> {
  await sendVoid(`${PROFILES_URL}/${encodeURIComponent(id)}`, 'DELETE', undefined, signal);
}

/** 列本人会话（C-1；`pinned` 优先，20 条/页）。下一页游标取本页**末条**三项回传 */
export async function listAiConversations(
  cursor?: AiConversationCursor | null,
  signal?: AbortSignal,
): Promise<AiConversationSummary[]> {
  const query = cursor
    ? `?cursor_pinned=${cursor.pinned ? 1 : 0}` +
      `&cursor_updated_at=${encodeURIComponent(cursor.updatedAt)}` +
      `&cursor_id=${encodeURIComponent(cursor.id)}`
    : '';
  const data = await sendJson<{ conversations?: unknown }>(
    `${CONVERSATIONS_URL}${query}`,
    'GET',
    undefined,
    signal,
  );
  const rows = Array.isArray(data.conversations) ? data.conversations : [];
  return rows as AiConversationSummary[];
}

/**
 * 新建会话（C-2）。`modelProfileId` 缺省 ⇒ 服务端继承当前全局默认档案（ADR-045 AD-5）；
 * 无档案可绑时返回 `model_profile_id: null`（前端须回「仅引导配置」态，不静默用错档案）。
 *
 * 标题此为空串，首轮问答时由服务端按提问补（§2.2）。
 *
 * @throws {AiAssistantHttpError} 404（指定档案不存在 / 非本人）
 */
export async function createAiConversation(
  modelProfileId?: string | null,
  signal?: AbortSignal,
): Promise<AiConversationSummary> {
  return sendJson<AiConversationSummary>(
    CONVERSATIONS_URL,
    'POST',
    modelProfileId ? { model_profile_id: modelProfileId } : {},
    signal,
  );
}

/**
 * 改会话标题 / 置顶 / 换绑定档案（C-3，部分更新；返回空体）。
 *
 * 换绑档案**刻意不刷新 `updated_at`**（不把会话顶到列表最前，与服务端一致）。
 *
 * @throws {AiAssistantHttpError} 400（标题空 / 超 30 字）/ 404（会话或目标档案非本人）
 */
export async function updateAiConversation(
  id: string,
  params: UpdateAiConversationParams,
  signal?: AbortSignal,
): Promise<void> {
  await sendVoid(
    `${CONVERSATIONS_URL}/${encodeURIComponent(id)}`,
    'PATCH',
    {
      ...(params.title !== undefined ? { title: params.title } : {}),
      ...(params.pinned !== undefined ? { pinned: params.pinned } : {}),
      ...(params.modelProfileId !== undefined ? { model_profile_id: params.modelProfileId } : {}),
    },
    signal,
  );
}

/** 软删会话（C-4，返回 `204`）：已删会话对列表 / 消息 / 续聊一律视同不存在（§3.1） */
export async function deleteAiConversation(id: string, signal?: AbortSignal): Promise<void> {
  await sendVoid(`${CONVERSATIONS_URL}/${encodeURIComponent(id)}`, 'DELETE', undefined, signal);
}

/**
 * 拉会话消息（C-5，50 条/页，**倒序新→旧**）。
 *
 * 再取更早一页：传本页**最后一条**的 `id` 作 `beforeId`；渲染前需自行反转为正序对话。
 *
 * @throws {AiAssistantHttpError} 404（会话非本人 / 不存在 / 已软删）
 */
export async function listAiConversationMessages(
  conversationId: string,
  beforeId?: string | null,
  signal?: AbortSignal,
): Promise<AiConversationMessage[]> {
  const query = beforeId ? `?before_id=${encodeURIComponent(beforeId)}` : '';
  const data = await sendJson<{ messages?: unknown }>(
    `${CONVERSATIONS_URL}/${encodeURIComponent(conversationId)}/messages${query}`,
    'GET',
    undefined,
    signal,
  );
  const rows = Array.isArray(data.messages) ? data.messages : [];
  return rows as AiConversationMessage[];
}

/**
 * 软删**单条消息**（E-31，返回 `204`）。
 *
 * 与服务端同口径：软删而非物理删；被删消息自消息列表、历史回填（`recent_ai_messages`）
 * 与会话 `message_count` 一并排除，且**不刷新会话 `updated_at`**（删一条消息不上浮会话）。
 *
 * ⚠️ 只能用**服务端 id**（`AiConversationMessage.id`）；流式期间本地临时 id 无法删除，
 * 须等 `selectConversation` 拉取服务端消息后替换。
 *
 * @throws {AiAssistantHttpError} 404（会话非本人 / 消息不存在 / 消息不属于该会话 / 已删）
 */
export async function deleteAiConversationMessage(
  conversationId: string,
  messageId: string,
  signal?: AbortSignal,
): Promise<void> {
  await sendVoid(
    `${CONVERSATIONS_URL}/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`,
    'DELETE',
    undefined,
    signal,
  );
}

// ══ ADR-082：军师决策偏好上报（深度参与档训练素材，2026-10-04 用户拍板）══

/** deep_decision_validate 产出的偏好记录（与 Rust PreferenceRecord 同构；record 版本戳
 *  materials_rev / prompt_version 透传，训练侧按 L1-019 用 has_seed_default 过滤近似样本）。 */
export interface AdvisorPreferenceRecord {
  engine_pick: string | null;
  llm_pick: string | null;
  llm_confidence: number | null;
  final_action: string | null;
  status: string;
  fallback_reason: string | null;
  has_seed_default: boolean;
  materials_rev: string;
  prompt_version: string;
}

/** 决策偏好上报（POST /ai/assistant/advisor-preferences，JWT；source 区分采集域）。
 *  失败静默降级（F9：上报不阻断讲解 UI），返回是否成功。 */
export async function reportAdvisorPreference(
  record: AdvisorPreferenceRecord,
  source: 'web_assistant' | 'floating_window' = 'web_assistant',
): Promise<boolean> {
  try {
    const res = await fetchWithAuthRetry('/api/ai/assistant/advisor-preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source, record }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ── ADR-128 回答反馈与重做（反馈闭环） ──

/** 回答反馈入参（POST /ai/assistant/feedback）。 */
export interface AnswerFeedbackParams {
  /** 会话 id（服务端归属校验；非本人 404）。 */
  conversationId: string;
  /** assistant 消息 id（done 事件 `message_id` 回传值）。 */
  messageId: number;
  /** `like` / `dislike`（点踩触发学习项降级/熔断 + 缺口台账记账）。 */
  verdict: 'like' | 'dislike';
}

/** 回答反馈结果。 */
export interface AnswerFeedbackResult {
  ok: boolean;
  /** false = 重复投票被幂等忽略（一人一票，未重复计数）。 */
  counted: boolean;
  /** true = 本次点踩触发了学习项熔断禁用（服务端自我纠错）。 */
  plan_disabled?: boolean;
}

/**
 * 发送回答反馈（ADR-128 反馈闭环）。
 *
 * 失败抛 `AiAssistantHttpError`（调用方决定提示方式——反馈失败不撤回已展示的内容）。
 */
export async function sendAnswerFeedback(params: AnswerFeedbackParams): Promise<AnswerFeedbackResult> {
  const res = await fetchWithAuthRetry('/api/ai/assistant/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      conversation_id: params.conversationId,
      message_id: params.messageId,
      verdict: params.verdict,
    }),
  });
  if (!res.ok) throw new AiAssistantHttpError(res.status);
  return (await res.json()) as AnswerFeedbackResult;
}
