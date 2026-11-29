/**
 * 洛奕币 API：消耗（POST /social/coins/deduct）+ 本人明细（GET /social/coins/ledger, ADR-422）
 *
 * 对齐 Android `SocialRepository.deductCoins` + 服务端 `routes/coins.rs::deduct`：
 * - 请求体只传 `{reason, reference_id?}`——**金额由服务端按 reason 决定**，客户端不传也不硬编码
 *   （L1-018 游戏数值规则单一真相源；现网 `floating_assistant` = 5 币/局，数值改动只改服务端，
 *   客户端零改动；注释里的「5 币」仅为可读性说明，**不得作为判断依据**）。
 * - 幂等：`reference_id` 记录扣费归属（对局 battle_uid / `floating_{endedAt}`），同 id 重放不重复扣。
 *
 * 响应：`{deducted: N, balance: B}`；余额不足 → 400 `{error:"insufficient_balance", balance:B}`。
 *
 * 文件分工说明（L1-002 一个后端域一个文件；此处 `/social/coins` 域历史上被拆成两处）：
 * 领币（`/social/coins/daily-login`）在 `./dailyLogin.ts`，本文件承载消耗侧与明细读面。
 * 三者同属一个服务端域，未来如需合并**只动文件组织、不动契约**（故本次不迁移，避免无谓改动）。
 */
import client from './client';

/** 服务端 DeductCoinResult（coins.rs）。 */
export interface DeductCoinResult {
  /** 实际扣除数量；0 = 未登录/扣费失败（静默处理）。 */
  deducted: number;
  /** 扣除后余额。 */
  balance: number;
}

/** 扣费结果分类（调用方据此决定提示形态，与埋点 `assistant_coin_insufficient` 同源）。 */
export type DeductOutcome =
  | { ok: true; result: DeductCoinResult }
  /** 余额不足：服务端仍返回当前余额（可据此展示「还差多少」）。 */
  | { ok: false; reason: 'insufficient_balance'; balance: number | null }
  | { ok: false; reason: 'not_logged_in' }
  /** 其他失败（网络/服务端错误）：静默，不打扰用户。 */
  | { ok: false; reason: 'failed' };

/**
 * 扣洛奕币（悬浮助手按局计费）。
 *
 * **不抛异常**：返回分类结果。理由——扣费发生在对局结算收尾路径上，
 * 抛出会把「结算后收尾」打断（Android 侧同样以异常上抛给 ViewModel 弹提示，
 * 但 Web 结算收尾是一串串行步骤，不应因扣费失败中断后续收尾）。
 */
export async function deductCoins(
  reason: string,
  referenceId?: string,
): Promise<DeductOutcome> {
  try {
    const { data } = await client.post<DeductCoinResult>(
      '/social/coins/deduct',
      referenceId ? { reason, reference_id: referenceId } : { reason },
      { timeout: 15000 },
    );
    return { ok: true, result: data };
  } catch (e) {
    const status = (e as { response?: { status?: number; data?: unknown } })?.response?.status;
    if (status === 401) return { ok: false, reason: 'not_logged_in' };
    if (status === 400) {
      const body = (e as { response?: { data?: { error?: string; balance?: number } } })?.response?.data;
      if (body?.error === 'insufficient_balance') {
        return {
          ok: false,
          reason: 'insufficient_balance',
          balance: typeof body.balance === 'number' ? body.balance : null,
        };
      }
    }
    return { ok: false, reason: 'failed' };
  }
}

// ── 本人明细（ADR-422 D2） ──

/** 单条流水（服务端 `CoinLedgerEntry`）：`amount` 正数入账 / 负数消耗。 */
export interface CoinLedgerEntry {
  id: string;
  amount: number;
  reason: string;
  reference_id: string | null;
  created_at: string;
}

/** keyset 分页游标（`(created_at, id)` 双键）。 */
export interface CoinLedgerCursor {
  created_at: string;
  id: string;
}

/**
 * 发放口额度说明（页面「如何获取」的数据源）。
 *
 * 金额 / 上限**全部由服务端常量下发**（L1-018）：`amount == null` ⇒ 不定额；
 * `daily_cap != null` ⇒ 该发放口每日合计上限。客户端只负责文案与跳转，禁止硬编码数值。
 */
export interface CoinSourceInfo {
  key: string;
  amount: number | null;
  daily_cap: number | null;
}

export interface CoinLedgerResponse {
  /** 当前余额（服务端无余额行 = 0）。 */
  balance: number;
  entries: CoinLedgerEntry[];
  /** 非空 = 还有下一页；空/null = 已到末页。 */
  next_cursor: CoinLedgerCursor | null;
  sources: CoinSourceInfo[];
}

/**
 * 拉取本人洛奕币明细（登录必需；服务端按 AuthUser 取 user_id，不接受外部指定用户）。
 *
 * AP 口径：**不做客户端缓存**——余额与流水随签到/扣费变化，读旧值会误导；
 * 页面每次进入/翻页都直取服务端（分页本身已把单次负载钳在 100 条内）。
 */
export async function fetchCoinLedger(
  limit = 50,
  cursor?: CoinLedgerCursor | null,
): Promise<CoinLedgerResponse> {
  const { data } = await client.get<CoinLedgerResponse>('/social/coins/ledger', {
    params: {
      limit,
      ...(cursor ? { before_created_at: cursor.created_at, before_id: cursor.id } : {}),
    },
  });
  return data;
}
