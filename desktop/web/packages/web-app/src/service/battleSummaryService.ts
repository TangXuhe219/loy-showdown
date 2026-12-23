/**
 * 对局总结服务（ADR-493 · P2）：确定性摘要 → BYOK 提示词 → 结构化复盘剧本校验 → 本地保存
 *
 * 职责边界：
 * - 纯逻辑在 `core/battleDigest.ts` / `core/battleReview.ts`；本模块只做 BYOK 调用编排、
 *   错误映射与本机保存（经 `api/aiAssistant.ts` 走服务端 AI 助手网关，隐私门禁在服务端）；
 * - 上下文种类 `battle_review`（结构化直答快通道，2026-12-16 服务端新增）；滚动发布兼容：
 *   旧服务端 400 非白名单时按 `gamescript_extract` → `advisor_explain` 降级尝试（仅换通道，
 *   提示词与校验口径不变）；
 * - **不**在此上传服务器（上传由 P3 单独接线，受独立 opt-in 控制）。
 *
 * ✅ 符合 L1-003（业务逻辑不在 UI）、L1-013（网络 IO 收口 api/）、L1-019（校验不通过不落库）
 */
import type { BattleRecord } from '../data/battleRecordStore';
import type { ReplayFrame } from '../data/replayStore';
import {
  AiAssistantHttpError,
  askAssistant,
  type AiModelProfileView,
  type AiRequestThinkingLevel,
  type AskContextPayload,
} from '../api/aiAssistant';
import { buildBattleDigest, type BattleDigest, type BattleDigestPlatform } from '../core/battleDigest';
import {
  buildBattleReviewPrompt,
  parseBattleReview,
  sha256Hex,
  type BattleReview,
  type BattleReviewPromptDoc,
  type ReviewGenerator,
} from '../core/battleReview';
import { getBattleRecord } from '../data/battleRecordStore';
import { getReplayForBattle } from '../data/replayStore';
import { saveBattleSummary } from '../data/battleSummaryStore';
import { selectActiveProfile, useAiAssistantStore } from '../stores/aiAssistantStore';
import { readFeatureLlm } from '../stores/llmFeatureSelection';
import { getHostInfo } from '../host/hostBridge';
import { getAccessToken } from '../stores/authStore';
import { settingsApi } from '../api/settings';
import { uploadBattleReview } from '../api/battleSummaryApi';

export type BattleSummaryErrorCode =
  | 'no_data'
  | 'no_profile'
  | 'load_failed'
  | 'request_failed'
  | 'invalid_output'
  | 'aborted';

export class BattleSummaryError extends Error {
  readonly code: BattleSummaryErrorCode;
  readonly detail?: string;

  constructor(code: BattleSummaryErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'BattleSummaryError';
    this.code = code;
    this.detail = detail;
  }
}

export interface BattleSummaryProgress {
  /** 累计收到的原始输出字符数（仅观测，不显示原文 JSON）。 */
  chars: number;
  thinking: boolean;
  /** 第几次生成尝试（1 或 2；校验失败最多重试一次）。 */
  attempt: number;
}

export interface GenerateBattleSummaryParams {
  battle: BattleRecord;
  frames?: ReplayFrame[];
  profile: AiModelProfileView;
  signal?: AbortSignal;
  onProgress?: (p: BattleSummaryProgress) => void;
  /** 开局冻结的队伍剧本快照（P5 接线前一般为 null；无快照时 plan_comparison 必须 null）。 */
  teamScript?: { schema?: unknown; steps?: unknown } | null;
  teamScriptSnapshotHash?: string | null;
  platform?: BattleDigestPlatform;
  /** 是否落本机总结存储（默认 true）。 */
  save?: boolean;
  /** 功能级思考档覆盖（battle_review；缺省按服务端档案默认）。 */
  thinkingLevel?: AiRequestThinkingLevel;
}

export interface GenerateBattleSummaryResult {
  review: BattleReview;
  digest: BattleDigest;
  saved: boolean;
}

export interface ResolveProfileResult {
  profile: AiModelProfileView | null;
  errorKey: 'replay_ai_load_failed' | 'replay_ai_no_profile' | null;
  /** 功能级思考档（battle_review 持久偏好；无档案时仍可返回解析值供调用方忽略）。 */
  thinkingLevel: AiRequestThinkingLevel;
}

/** 本局是否有可复盘素材（回放帧或逐回合行动/事件行）。 */
export function hasBattleSummaryData(battle: BattleRecord, frames: ReplayFrame[] = []): boolean {
  return frames.length > 0 || (battle.turns?.length ?? 0) > 0;
}

/** 解析对局记录里开局冻结的队卡快照 JSON（畸形/非本 schema ⇒ null，不猜）。 */
export function parseTeamScriptSnapshot(
  raw: string | undefined | null,
): { schema?: unknown; steps?: unknown } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const o = parsed as { schema?: unknown; steps?: unknown };
    if (o.schema !== 'team_gamescript/v1' || !Array.isArray(o.steps)) return null;
    return o;
  } catch {
    return null;
  }
}

/** 平台标识（用于 battle_ref.platform；主机桥不可用时 Web 兜底）。 */
export function detectBattlePlatform(): BattleDigestPlatform {
  try {
    const p = getHostInfo()?.platform;
    if (p === 'windows' || p === 'android' || p === 'ios' || p === 'harmony' || p === 'web') return p;
  } catch {
    /* 主机桥探测失败：走 UA 兜底 */
  }
  if (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)) return 'android';
  return 'web';
}

function digestOpts(platform?: BattleDigestPlatform) {
  return { platform: platform ?? detectBattlePlatform() };
}

/**
 * 确保模型档案已加载并按 `battle_review` 功能偏好取模型（不抛：返回 errorKey 供 UI 文案）。
 * 模型解析：功能自选（仍存在）→ 全局当前档案 → 全局默认 → 首项；思考档随同一偏好。
 */
export async function resolveBattleSummaryProfile(): Promise<ResolveProfileResult> {
  let state = useAiAssistantStore.getState();
  if (!selectActiveProfile(state)) {
    await state.loadProfiles();
  }
  const sel = readFeatureLlm('battle_review');
  if (!sel.profile) {
    state = useAiAssistantStore.getState();
    return {
      profile: null,
      errorKey: state.profilesError ? 'replay_ai_load_failed' : 'replay_ai_no_profile',
      thinkingLevel: sel.thinkingLevel,
    };
  }
  return { profile: sel.profile, errorKey: null, thinkingLevel: sel.thinkingLevel };
}

/** 预估生成所需 token（用于运行前提示；与真实计费口径无关，沿 replayExplain 估算方式）。 */
export function estimateBattleSummaryTokens(
  battle: BattleRecord,
  frames: ReplayFrame[] = [],
  opts: { platform?: BattleDigestPlatform; teamScript?: { schema?: unknown; steps?: unknown } | null } = {},
): number {
  const digest = buildBattleDigest(battle, frames, digestOpts(opts.platform));
  const teamScript =
    opts.teamScript !== undefined ? opts.teamScript : parseTeamScriptSnapshot(battle.myGamescriptSnapshot);
  return buildBattleReviewPrompt(digest, { teamScript: teamScript ?? null }).approxTokens;
}

function buildDoc(
  battle: BattleRecord,
  frames: ReplayFrame[],
  params: Pick<GenerateBattleSummaryParams, 'teamScript' | 'teamScriptSnapshotHash' | 'platform'>,
): { digest: BattleDigest; doc: BattleReviewPromptDoc } {
  const digest = buildBattleDigest(battle, frames, digestOpts(params.platform));
  const doc = buildBattleReviewPrompt(digest, {
    teamScript: params.teamScript ?? null,
    teamScriptSnapshotHash: params.teamScriptSnapshotHash ?? null,
  });
  return { digest, doc };
}

async function askOnce(
  kind: AskContextPayload['kind'],
  doc: BattleReviewPromptDoc,
  profileId: string,
  signal: AbortSignal,
  attempt: number,
  onProgress?: (p: BattleSummaryProgress) => void,
  thinkingLevel?: AiRequestThinkingLevel,
): Promise<string> {
  let raw = '';
  let thinking = false;
  let streamError: string | null = null;
  await askAssistant(
    {
      modelProfileId: profileId,
      ...(thinkingLevel ? { thinkingLevel } : {}),
      question: doc.system,
      style: 'fact',
      ephemeral: true,
      historyLimit: 0,
      context: {
        kind,
        blocks: [{ title: '对局摘要与上下文（battle_digest/v1，唯一事实来源）', body: doc.user }],
      },
    },
    {
      onMeta: () => {},
      onDelta: (chunk: string) => {
        raw += chunk;
        onProgress?.({ chars: raw.length, thinking, attempt });
      },
      onThinking: () => {
        thinking = true;
        onProgress?.({ chars: raw.length, thinking, attempt });
      },
      onDone: () => {},
      onStreamError: (msg: string) => {
        streamError = msg || 'AI 请求失败';
      },
    },
    signal,
  );
  if (streamError) throw new Error(streamError);
  return raw;
}

/**
 * 按 `battle_review` → `advisor_explain` → `gamescript_extract` 顺序尝试（仅 400 非白名单时降级）。
 *
 * 2026-12-16 修正：旧服务端没有 battle_review 时，`gamescript_extract` 会把 system 换成
 * 「打法剧本抽取器」提示词，与 battle_review JSON 契约冲突导致校验必挂；`advisor_explain`
 * 走通用接地提示词（不覆盖输出格式要求），更适合作为滚动升级兼容通道。
 */
async function askWithFallback(
  doc: BattleReviewPromptDoc,
  profileId: string,
  signal: AbortSignal,
  attempt: number,
  onProgress?: (p: BattleSummaryProgress) => void,
  thinkingLevel?: AiRequestThinkingLevel,
): Promise<string> {
  const kinds: AskContextPayload['kind'][] = ['battle_review', 'advisor_explain', 'gamescript_extract'];
  let lastErr: unknown = null;
  for (let i = 0; i < kinds.length; i++) {
    try {
      return await askOnce(kinds[i], doc, profileId, signal, attempt, onProgress, thinkingLevel);
    } catch (e) {
      lastErr = e;
      if (e instanceof AiAssistantHttpError && e.status === 400 && i < kinds.length - 1) {
        continue; // 旧服务端不认识新 kind：走兼容通道
      }
      throw e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('AI 请求失败');
}

/**
 * 生成对局总结（`battle_review/v1`）并（默认）保存到本机。
 *
 * 校验失败最多重试一次；仍失败抛 `BattleSummaryError('invalid_output')` —— 不落库不伪造。
 */
export async function generateBattleSummary(
  params: GenerateBattleSummaryParams,
): Promise<GenerateBattleSummaryResult> {
  const { battle, profile } = params;
  const frames = params.frames ?? [];
  if (!hasBattleSummaryData(battle, frames)) {
    throw new BattleSummaryError('no_data', '本局没有可复盘的回合记录');
  }
  // ADR-493 P5：队卡快照来自开局冻结的 BattleRecord.myGamescriptSnapshot（优先于调用方显式参数）
  const resolvedTeamScript =
    params.teamScript !== undefined ? params.teamScript : parseTeamScriptSnapshot(battle.myGamescriptSnapshot);
  let resolvedTeamScriptHash = params.teamScriptSnapshotHash ?? null;
  if (resolvedTeamScript && !resolvedTeamScriptHash) {
    const hex = await sha256Hex(JSON.stringify(resolvedTeamScript));
    resolvedTeamScriptHash = hex ? `sha256:${hex}` : null;
  }
  const { digest, doc } = buildDoc(battle, frames, {
    platform: params.platform,
    teamScript: resolvedTeamScript ?? null,
    teamScriptSnapshotHash: resolvedTeamScriptHash,
  });
  const controller = new AbortController();
  const signal = params.signal ?? controller.signal;
  const generator: ReviewGenerator = {
    provider: profile.protocol,
    model: profile.model ?? null,
    profile_id: profile.id,
    approx_tokens: doc.approxTokens,
  };
  let lastErrors: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (signal.aborted) throw new BattleSummaryError('aborted', '已取消');
    let raw: string;
    try {
      raw = await askWithFallback(
        doc,
        profile.id,
        signal,
        attempt,
        params.onProgress,
        params.thinkingLevel,
      );
    } catch (e) {
      if (signal.aborted) throw new BattleSummaryError('aborted', '已取消');
      if (e instanceof AiAssistantHttpError) {
        throw new BattleSummaryError('request_failed', `AI 请求失败（HTTP ${e.status}）`, String(e.status));
      }
      throw new BattleSummaryError('request_failed', e instanceof Error ? e.message : 'AI 请求失败');
    }
    const parsed = await parseBattleReview(raw, digest, {
      promptVersion: doc.promptVersion,
      generatedAt: new Date().toISOString(),
      generator,
      teamScript: resolvedTeamScript ?? null,
      teamScriptSnapshotHash: resolvedTeamScript ? resolvedTeamScriptHash : null,
    });
    if (parsed.ok) {
      const saved = params.save === false ? false : await saveBattleSummary(battle.id, parsed.review);
      // ADR-493 P3：登录 + 隐私同意 + 专项 opt-in 时原样上传（best-effort 不阻塞展示/保存；
      // 服务端强制双门，未开启时 GET 直接返回 opt_in=false → 不发上传请求）
      void maybeUploadBattleReview(battle, digest, parsed.review, {
        teamScript: resolvedTeamScript ?? null,
        teamScriptSnapshotHash: resolvedTeamScript ? resolvedTeamScriptHash : null,
      });
      return { review: parsed.review, digest, saved };
    }
    lastErrors = parsed.errors;
  }
  throw new BattleSummaryError(
    'invalid_output',
    '对局总结格式校验未通过',
    lastErrors.slice(0, 5).join('；'),
  );
}

/**
 * 生成成功后可选上传原样信封（ADR-493 P3/D7）。
 *
 * 口径：
 * - 未登录 / 未开启「上传对局总结帮助改进 AI」→ 跳过；隐私同意门由服务端强制（403 忽略）；
 * - **上传原样不脱敏**：完整携带 battle_ref 全键、raw_context（玩家/对手名 + 原始快照）、
 *   digest/review 原文；client 不删改/不截断；脱敏只在服务端训练/评估导出做；
 * - 失败不影响本机总结展示与保存（返回 false）。
 */
export async function maybeUploadBattleReview(
  battle: BattleRecord,
  digest: BattleDigest,
  review: BattleReview,
  team?: { teamScript?: { schema?: unknown; steps?: unknown } | null; teamScriptSnapshotHash?: string | null },
): Promise<boolean> {
  try {
    if (!getAccessToken()) return false;
    const { opt_in } = await settingsApi.getBattleSummaryUpload();
    if (!opt_in) return false;
    const teamScript = team?.teamScript ?? parseTeamScriptSnapshot(battle.myGamescriptSnapshot);
    let teamScriptHash = team?.teamScriptSnapshotHash ?? null;
    if (teamScript && !teamScriptHash) {
      const hex = await sha256Hex(JSON.stringify(teamScript));
      teamScriptHash = hex ? `sha256:${hex}` : null;
    }
    let myTeamSnapshotHash: string | null = null;
    if (battle.myTeamSnapshot) {
      const hex = await sha256Hex(battle.myTeamSnapshot);
      myTeamSnapshotHash = hex ? `sha256:${hex}` : null;
    }
    const teamContext = teamScript
      ? {
          my_team_id: battle.myTeamId ?? null,
          my_team_snapshot_hash: myTeamSnapshotHash,
          my_gamescript_snapshot_hash: teamScriptHash,
          my_gamescript_snapshot: teamScript,
        }
      : null;
    const payload = {
      schema: 'battle_review_upload/v1',
      battle_ref: digest.battle_ref,
      raw_context: {
        player_name: battle.playerName || null,
        opponent_name: battle.opponentName || null,
        my_team_snapshot: battle.myTeamSnapshot ?? null,
        opponent_team_snapshot: battle.opponentTeamSnapshot ?? null,
      },
      team_context: teamContext,
      digest,
      review,
      client: { app_version: 'web', platform: detectBattlePlatform() },
    };
    const res = await uploadBattleReview(payload);
    return res?.stored === true;
  } catch {
    return false;
  }
}

/**
 * 按对局记录 id 生成并保存总结（手动/自动触发共用）：
 * 自动解析模型档案 + 从 IndexedDB 读回放帧（可能为空，按记录行动行生成）。
 */
export async function generateBattleSummaryForRecord(
  battleId: string,
  opts: {
    signal?: AbortSignal;
    onProgress?: (p: BattleSummaryProgress) => void;
    save?: boolean;
  } = {},
): Promise<GenerateBattleSummaryResult> {
  const battle = getBattleRecord(battleId);
  if (!battle) throw new BattleSummaryError('no_data', '未找到对局记录');
  const replay = await getReplayForBattle(battleId);
  const frames = replay?.frames ?? [];
  if (!hasBattleSummaryData(battle, frames)) {
    throw new BattleSummaryError('no_data', '本局没有可复盘的回合记录');
  }
  const { profile, errorKey, thinkingLevel } = await resolveBattleSummaryProfile();
  if (!profile) {
    throw new BattleSummaryError(
      errorKey === 'replay_ai_load_failed' ? 'load_failed' : 'no_profile',
      errorKey === 'replay_ai_load_failed' ? 'AI 模型档案拉取失败' : '未配置 AI 模型',
    );
  }
  return generateBattleSummary({
    battle,
    frames,
    profile,
    signal: opts.signal,
    onProgress: opts.onProgress,
    save: opts.save,
    thinkingLevel,
  });
}
