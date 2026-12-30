/**
 * 对局结束后的轻量反馈抽样（2026-12-25 · 产品化数据回流）
 *
 * - 频率（用户口径）：每天最多 1 次；默认 7 天一次；提交 1 次 → 3 天；提交 ≥2 次 → 1 天；
 *   点「下次吧」→ 首次 14 天、连续 ≥2 次 30 天；提交反馈重置拒绝计数。
 *   状态按账号存本地 localStorage（`loy.post_battle_feedback.v1:<accountId>`），不上传。
 * - 问题挑选（价值最大化）：优先 AI 总结关键点 × 模型/人类分歧（总结 insights.my_mistakes
 *   命中回合；后续可经 divergenceTurns 传入实时样本 human/model 分歧回合）；无总结时从对局记录
 *   挑换人/运营回合；问题在用户点「愿意」前预生成。
 * - 本模块纯逻辑（无 UI/网络）；Host 组件负责弹窗与提交。
 *
 * ✅ 符合 L1-003 / L1-014（状态经全局 Host）/ L1-019（无数据不伪造，回退有明确口径）
 */
import type { BattleRecord, BattleTurnAction } from '../data/battleRecordStore';
import type { BattleReview } from '../core/battleReview';

export interface PostBattleFeedbackState {
  /** 最近一次弹出邀请的北京时间日（YYYY-MM-DD） */
  lastPromptDay: string | null;
  lastPromptAt: number | null;
  /** 累计提交反馈次数（用于提升频率） */
  acceptCount: number;
  /** 连续点「下次吧」次数（用于降低频率） */
  declineStreak: number;
  nextEligibleAt: number | null;
}

export interface PostBattleFeedbackQuestion {
  battleId: string;
  source: 'summary' | 'record';
  /** 问题锚定的回合（记录回退可能为连续换人片段 turnStart..turnEnd） */
  turnStart: number;
  turnEnd: number;
  /** i18n key + 参数：由 UI 层 t(key, params) 本地化（核心只存结构） */
  questionKey: string;
  questionParams: Record<string, string | number>;
  /** 回看链接 query（拼在 /battles/<id>?<linkQuery>） */
  linkQuery: string;
}

const STORAGE_PREFIX = 'loy.post_battle_feedback.v1:';
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 实时分歧回合提供者（2026-12-25）：由宿主（如 desktop-app）在启动时注入，
 * 读取本局 `decisionSampler` 记录的人选 vs 模型建议分歧回合；Web 端未注入 → 返回 []。
 */
export type PostBattleDivergenceProvider = () => number[];
let divergenceProvider: PostBattleDivergenceProvider | null = null;

/** 宿主注册分歧回合读取器（传 null 复位；测试/诊断用）。 */
export function setPostBattleDivergenceProvider(provider: PostBattleDivergenceProvider | null): void {
  divergenceProvider = provider;
}

/** 读取可用分歧回合（非法值过滤；提供者异常静默返回 []，不阻断反馈）。 */
export function readPostBattleDivergenceTurns(): number[] {
  try {
    const turns = divergenceProvider?.() ?? [];
    if (!Array.isArray(turns)) return [];
    return turns.filter((t): t is number => typeof t === 'number' && Number.isInteger(t) && t > 0);
  } catch {
    return [];
  }
}

export const DEFAULT_FEEDBACK_STATE: PostBattleFeedbackState = {
  lastPromptDay: null,
  lastPromptAt: null,
  acceptCount: 0,
  declineStreak: 0,
  nextEligibleAt: null,
};

export function beijingDayKey(now: number): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(now));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function storageKey(accountId: string): string {
  return `${STORAGE_PREFIX}${accountId}`;
}

/** 读取账号反馈频率状态（损坏/缺失 → 默认）。 */
export function loadPostBattleFeedbackState(accountId: string): PostBattleFeedbackState {
  try {
    const raw = localStorage.getItem(storageKey(accountId));
    if (!raw) return { ...DEFAULT_FEEDBACK_STATE };
    const o = JSON.parse(raw) as Partial<PostBattleFeedbackState>;
    return {
      lastPromptDay: typeof o.lastPromptDay === 'string' ? o.lastPromptDay : null,
      lastPromptAt: typeof o.lastPromptAt === 'number' ? o.lastPromptAt : null,
      acceptCount: typeof o.acceptCount === 'number' && o.acceptCount >= 0 ? Math.floor(o.acceptCount) : 0,
      declineStreak: typeof o.declineStreak === 'number' && o.declineStreak >= 0 ? Math.floor(o.declineStreak) : 0,
      nextEligibleAt: typeof o.nextEligibleAt === 'number' ? o.nextEligibleAt : null,
    };
  } catch {
    return { ...DEFAULT_FEEDBACK_STATE };
  }
}

export function savePostBattleFeedbackState(accountId: string, state: PostBattleFeedbackState): void {
  try {
    localStorage.setItem(storageKey(accountId), JSON.stringify(state));
  } catch {
    /* 存储不可用：仅当次会话内行为，不阻塞 */
  }
}

/** 提交后下一次可弹出间隔（天）：首次提交 3 天，≥2 次 1 天。 */
export function intervalDaysAfterSubmit(acceptCount: number): number {
  if (acceptCount >= 2) return 1;
  if (acceptCount === 1) return 3;
  return 7;
}

/** 点「下次吧」后下一次可弹出间隔（天）：首次 14 天，连续 ≥2 次 30 天。 */
export function intervalDaysAfterDecline(declineStreak: number): number {
  return declineStreak >= 2 ? 30 : 14;
}

/** 是否可弹邀请：已过 nextEligibleAt 且北京时间今天尚未弹过（每天最多 1 次）。 */
export function isFeedbackPromptEligible(state: PostBattleFeedbackState, now: number): boolean {
  if (state.lastPromptDay === beijingDayKey(now)) return false;
  return state.nextEligibleAt === null || now >= state.nextEligibleAt;
}

/** 记录「邀请已展示」：当天不再弹；若用户未处理，默认按 7 天后兜底。 */
export function noteFeedbackPromptShown(accountId: string, now: number): PostBattleFeedbackState {
  const s = loadPostBattleFeedbackState(accountId);
  const next: PostBattleFeedbackState = {
    ...s,
    lastPromptDay: beijingDayKey(now),
    lastPromptAt: now,
    nextEligibleAt: now + 7 * DAY_MS,
  };
  savePostBattleFeedbackState(accountId, next);
  return next;
}

/** 提交反馈成功：acceptCount+1、拒绝计数清零，按接受次数缩短间隔。 */
export function noteFeedbackSubmitted(accountId: string, now: number): PostBattleFeedbackState {
  const s = loadPostBattleFeedbackState(accountId);
  const acceptCount = s.acceptCount + 1;
  const next: PostBattleFeedbackState = {
    ...s,
    acceptCount,
    declineStreak: 0,
    nextEligibleAt: now + intervalDaysAfterSubmit(acceptCount) * DAY_MS,
  };
  savePostBattleFeedbackState(accountId, next);
  return next;
}

/** 点「下次吧」/跳过：declineStreak+1，按连续拒绝次数降低频率（14/30 天）。 */
export function noteFeedbackDeclined(accountId: string, now: number): PostBattleFeedbackState {
  const s = loadPostBattleFeedbackState(accountId);
  const declineStreak = s.declineStreak + 1;
  const next: PostBattleFeedbackState = {
    ...s,
    declineStreak,
    nextEligibleAt: now + intervalDaysAfterDecline(declineStreak) * DAY_MS,
  };
  savePostBattleFeedbackState(accountId, next);
  return next;
}

/** 测试/账号切换清空（生产不调用；Host 可用在测试隔离）。 */
export function resetPostBattleFeedbackState(accountId: string): void {
  try {
    localStorage.removeItem(storageKey(accountId));
  } catch {
    /* ignore */
  }
}

// ── 待答反馈持久化（2026-12-30 · 「回看记录后回不去」修复）──
//
// 背景（实机 2026-12-29 用户反馈）：问题阶段点「回看这局第 N 回合的记录」跳详情页后，
// 弹窗随导航销毁，且频率门在展示时已写 +7 天 ⇒ 用户看完回放再也无法作答。
// 本节把「已接受、未答完」的问题持久化：详情页答题卡与全局恢复弹窗共用同一份 pending。
// 语义不变式：**恢复 pending 不检查 isFeedbackPromptEligible**（同一次提问的续答，
// 不是新邀请）；noteFeedbackPromptShown 的 7 天兜底语义不变，只管新邀请。

export interface PostBattleFeedbackPending {
  question: PostBattleFeedbackQuestion;
  /** 用户已输入未提交的回答草稿（回看跳转/恢复时保留） */
  answerDraft: string;
  /** 最近一次写入时间（ms；TTL 过期即作废） */
  savedAt: number;
}

const PENDING_STORAGE_PREFIX = 'loy.post_battle_feedback_pending.v1:';
/** 待答反馈有效期：超过后不再恢复（不影响频率状态；下次新邀请仍按原频率门走） */
export const PENDING_TTL_MS = 72 * 60 * 60 * 1000;

function pendingStorageKey(accountId: string): string {
  return `${PENDING_STORAGE_PREFIX}${accountId}`;
}

function sanitizePending(raw: unknown): PostBattleFeedbackPending | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Partial<PostBattleFeedbackPending>;
  const q = o.question;
  if (!q || typeof q.battleId !== 'string' || typeof q.questionKey !== 'string' || typeof q.turnStart !== 'number') {
    return null;
  }
  return {
    question: q as PostBattleFeedbackQuestion,
    answerDraft: typeof o.answerDraft === 'string' ? o.answerDraft : '',
    savedAt: typeof o.savedAt === 'number' && o.savedAt > 0 ? o.savedAt : Date.now(),
  };
}

/** 写入待答反馈（接受问题时 / 回看跳转时调用；存储失败静默 = 仅本次会话内可续答，不阻塞）。 */
export function savePendingFeedback(
  accountId: string,
  question: PostBattleFeedbackQuestion,
  answerDraft: string,
): void {
  try {
    const rec: PostBattleFeedbackPending = { question, answerDraft, savedAt: Date.now() };
    localStorage.setItem(pendingStorageKey(accountId), JSON.stringify(rec));
  } catch {
    /* 存储不可用：仅当次会话内行为，不阻塞 */
  }
}

/** 读取未过期待答反馈；缺失/损坏/TTL 过期 → null（过期与损坏顺手清除，不留脏数据）。 */
export function loadPendingFeedback(accountId: string, now: number = Date.now()): PostBattleFeedbackPending | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(pendingStorageKey(accountId));
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    clearPendingFeedback(accountId);
    return null;
  }
  const pending = sanitizePending(parsed);
  if (!pending) {
    clearPendingFeedback(accountId);
    return null;
  }
  if (now - pending.savedAt > PENDING_TTL_MS) {
    clearPendingFeedback(accountId);
    return null;
  }
  return pending;
}

/** 清除待答反馈（提交成功 / 跳过 / 作废时调用）。 */
export function clearPendingFeedback(accountId: string): void {
  try {
    localStorage.removeItem(pendingStorageKey(accountId));
  } catch {
    /* ignore */
  }
}

function switchActionsOfTurn(battle: BattleRecord, turnNo: number): string[] {
  const t = battle.turns?.find((x) => x.turn === turnNo);
  if (!t?.structuredActions) return [];
  return t.structuredActions
    .filter((a) => a.side === 'my' && (a.kind === 'switch' || /换上|换人|替换/.test(a.text)))
    .map((a) => a.text.trim())
    .filter(Boolean);
}

/**
 * 决策行判定（2026-12-28 用户口径）：只有「选招 / 换人」是玩家可选的有效动作；
 * 特性触发是精灵上场/条件满足时的**自动行为**，伤害/阵亡/共鸣等 likewise 不是选择。
 * 反馈问题只允许锚定决策行——否则会问出「你选择了 触发特性【…】」这类无意义问题
 * （实机实例：2026-12-28 局开局回合只剩两条入场特性，旧逻辑取第一条我方行当「选择」）。
 *
 * kind 优先（结构化行动行的显式类别）；旧记录/缺 kind 时按文本回退判定。
 */
function isDecisionAction(a: BattleTurnAction): boolean {
  if (a.kind === 'skill' || a.kind === 'switch') return true;
  if (
    a.kind === 'trait' ||
    a.kind === 'damage' ||
    a.kind === 'faint' ||
    a.kind === 'magic' ||
    a.kind === 'buff'
  ) {
    return false;
  }
  const text = a.text ?? '';
  if (text.includes('触发特性')) return false;
  return /使用了【|换上|换人|替换/.test(text);
}

/**
 * 无 AI 总结时从对局记录挑一个锚定问题：
 * ① 实时分歧回合（human 选择 vs 模型建议不一致，若有）优先；② 连续换人/轮转片段；
 * ③ 任一我方行动回合。
 */
export function buildRecordFeedbackQuestion(
  battle: BattleRecord,
  divergenceTurns?: number[],
): PostBattleFeedbackQuestion | null {
  const turns = [...(battle.turns ?? [])].sort((a, b) => a.turn - b.turn);
  if (turns.length === 0) return null;
  const withMyActions = turns
    .map((t) => ({
      turn: t.turn,
      actions: (t.structuredActions ?? [])
        .filter((a) => a.side === 'my' && isDecisionAction(a))
        .map((a) => a.text.trim())
        .filter(Boolean),
    }))
    .filter((x) => x.actions.length > 0);
  // ⓪ 实时分歧回合优先（有行动文本时选最早一条，便于直接问「当时为什么这样选」）
  const divSet = new Set<number>(divergenceTurns ?? []);
  if (divSet.size > 0) {
    const preferred = withMyActions.find((x) => divSet.has(x.turn));
    if (preferred) {
      return {
        battleId: battle.id,
        source: 'record',
        turnStart: preferred.turn,
        turnEnd: preferred.turn,
        questionKey: 'post_battle_feedback_q_record_turn_action',
        questionParams: { turn: preferred.turn, action: preferred.actions[0] },
        linkQuery: `summary=1&turn=${preferred.turn}`,
      };
    }
  }
  // ① 连续换人（双换/轮转）优先：找连续两个及以上我方换人回合；否则单个我方换人回合
  const switchTurns = turns.filter((t) => switchActionsOfTurn(battle, t.turn).length > 0).map((t) => t.turn);
  if (switchTurns.length > 0) {
    let start = switchTurns[0];
    let end = switchTurns[0];
    for (const tn of switchTurns) {
      if (tn <= end + 1) end = tn;
      else break;
    }
    // 若存在连续两回合换人，优先取该片段；否则取首个换人回合
    const consec = switchTurns.find((tn, i) => i + 1 < switchTurns.length && switchTurns[i + 1] === tn + 1);
    if (consec != null) {
      start = consec;
      end = consec + 1;
    } else {
      start = switchTurns[0];
      end = switchTurns[0];
    }
    const action = switchActionsOfTurn(battle, start).join(' / ') || switchActionsOfTurn(battle, end).join(' / ');
    if (start === end) {
      return {
        battleId: battle.id,
        source: 'record',
        turnStart: start,
        turnEnd: end,
        questionKey: 'post_battle_feedback_q_record_switch',
        questionParams: { turn: start, action },
        linkQuery: `summary=1&turn=${start}`,
      };
    }
    return {
      battleId: battle.id,
      source: 'record',
      turnStart: start,
      turnEnd: end,
      questionKey: 'post_battle_feedback_q_record_switch_range',
      questionParams: { start, end, action },
      linkQuery: `summary=1&turn=${start}`,
    };
  }
  // ② 否则取一个我方有行动文本的回合（优先有 multiple actions / 最后一回合）
  const chosen = withMyActions[0] ?? { turn: turns[turns.length - 1].turn, actions: [] };
  return {
    battleId: battle.id,
    source: 'record',
    turnStart: chosen.turn,
    turnEnd: chosen.turn,
    questionKey: chosen.actions.length > 0 ? 'post_battle_feedback_q_record_turn_action' : 'post_battle_feedback_q_record_turn',
    questionParams: chosen.actions.length > 0
      ? { turn: chosen.turn, action: chosen.actions[0] }
      : { turn: chosen.turn },
    linkQuery: `summary=1&turn=${chosen.turn}`,
  };
}

/**
 * 构造反馈问题：优先 AI 总结关键点 × 分歧（my_mistakes/可选 divergenceTurns），
 * 其次总结转折点/关键回合，最后回退对局记录。
 * `divergenceTurns`：可选（实时样本 human 选择 vs 模型建议不一致的回合），调用方有数据时传入。
 */
export function buildPostBattleFeedbackQuestion(
  battle: BattleRecord,
  summary?: BattleReview | null,
  divergenceTurns?: number[],
): PostBattleFeedbackQuestion | null {
  if (!summary) return buildRecordFeedbackQuestion(battle, divergenceTurns);
  const mistakeByTurn = new Map<number, string>();
  for (const m of summary.insights?.my_mistakes ?? []) {
    for (const ev of m.evidence ?? []) {
      if (!mistakeByTurn.has(ev.turn)) mistakeByTurn.set(ev.turn, m.text);
    }
  }
  const keyReasonByTurn = new Map<number, string>();
  for (const kr of summary.summary?.key_rounds ?? []) {
    keyReasonByTurn.set(kr.turn, kr.reason);
  }
  const roundByTurn = new Map(summary.rounds.map((r) => [r.turn, r]));
  const divSet = new Set<number>(divergenceTurns ?? []);
  const turnSet = new Set<number>([
    ...roundByTurn.keys(),
    ...keyReasonByTurn.keys(),
    ...mistakeByTurn.keys(),
    ...divSet,
  ]);
  if (turnSet.size === 0) return buildRecordFeedbackQuestion(battle);

  let bestTurn: number | null = null;
  let bestScore = -1;
  for (const turn of [...turnSet].sort((a, b) => a - b)) {
    const r = roundByTurn.get(turn);
    let score = 0;
    if (mistakeByTurn.has(turn)) score += 10;
    if (divSet.has(turn)) score += 8;
    if (r?.turning_point) score += 6;
    if (keyReasonByTurn.has(turn)) score += 5;
    if (r?.my_intent) score += 2;
    if (roundByTurn.has(turn)) score += 1;
    if (score > bestScore) {
      bestScore = score;
      bestTurn = turn;
    }
  }
  if (bestTurn === null) return buildRecordFeedbackQuestion(battle);
  const r = roundByTurn.get(bestTurn);
  const linkQuery = `summary=1&turn=${bestTurn}`;
  const base = { battleId: battle.id, source: 'summary' as const, turnStart: bestTurn, turnEnd: bestTurn, linkQuery };
  const mistake = mistakeByTurn.get(bestTurn);
  if (mistake) {
    return {
      ...base,
      questionKey: divSet.has(bestTurn)
        ? 'post_battle_feedback_q_summary_divergence'
        : 'post_battle_feedback_q_summary_mistake',
      questionParams: { turn: bestTurn, text: mistake },
    };
  }
  if (divSet.has(bestTurn)) {
    const reason = keyReasonByTurn.get(bestTurn) ?? r?.outcome ?? r?.my_action ?? '';
    return {
      ...base,
      questionKey: 'post_battle_feedback_q_summary_divergence_key',
      questionParams: { turn: bestTurn, reason },
    };
  }
  const reason = keyReasonByTurn.get(bestTurn) ?? r?.outcome ?? r?.my_action ?? '';
  return {
    ...base,
    questionKey: 'post_battle_feedback_q_summary_key',
    questionParams: { turn: bestTurn, reason },
  };
}

/** 拼装提交给既有反馈通道的文本（问题 + 回答 + 关联回合；不含昵称/账号）。 */
export function buildFeedbackSubmissionText(
  question: PostBattleFeedbackQuestion,
  questionText: string,
  answer: string,
): string {
  const turn =
    question.turnStart === question.turnEnd
      ? `第 ${question.turnStart} 回合`
      : `第 ${question.turnStart}–${question.turnEnd} 回合`;
  return `[对局反馈]\n来源：${question.source === 'summary' ? 'AI 对局总结' : '对局记录'} · ${turn}\n问题：${questionText}\n回答：${answer.trim()}`;
}
