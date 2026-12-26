/**
 * 战斗设置（隐私/上传类开关）账号级云同步 · boot 对齐（ADR-568）
 *
 * 范围：`autoBattleSummary`（对局结束自动生成对局总结）、`backfillAiAdvice`（赛后补全
 * AI 建议）——此前只存 localStorage（`loy.battle_settings.v2`），换设备/换端不一致。
 *
 * 载体：既有 `PATCH /settings/preferences` JSON blob（ADR-386 D3 合并补丁），键：
 *   `auto_battle_summary` + `auto_battle_summary_ts`
 *   `backfill_ai_advice` + `backfill_ai_advice_ts`
 *
 * 语义：**per-key 时间戳 LWW**（对照 `uiPreferencesSync.ts` 的 damage_calc_mode）。
 * 时间戳放 blob 内按键独立，而不是用行级 `updated_at`——行级时间戳会被其他偏好键的
 * 写入推高，导致本键被误判为「更新」而覆盖用户在本端的显式选择（串键）。
 * 判定见纯函数 `resolveBattleSettingLww`（单测覆盖）。
 *
 * 触发点：
 * - 用户切换开关 → `battleSettingsStore` setter 内打时间戳 + 云推送（fire-and-forget）；
 * - boot（登录态恢复后）→ `syncBattleSettingsOnBoot()` 拉取远端做 LWW 对齐。
 *
 * ✅ 符合 L1-005（UI 经状态容器）、L1-014（状态提升全局）、L1-016（开关口径单点账号级）
 */
import { settingsApi } from '../api/settings';
import { useBattleSettingsStore } from '../stores/battleSettingsStore';

/** 云端记录形状（值 + per-key 时间戳；ts=0 表示写入方未带时间戳的旧记录） */
export interface BattleSettingRemote {
  value: boolean;
  ts: number;
}

export type BattleSettingLwwAction = 'apply-remote' | 'push-local' | 'none';

/**
 * 单键 LWW 判定（纯函数，供单测）：
 * - 本地从未显式设置（ts=0）且云端有记录 → 采用云端（换端登录即同步）；
 * - 云端无记录但本地设置过 → 推送本地；
 * - 双方都有 → 时间戳新者胜；相等 → 不动作（值应一致）。
 */
export function resolveBattleSettingLww(
  remote: BattleSettingRemote | undefined,
  local: BattleSettingRemote,
): BattleSettingLwwAction {
  if (!remote) return local.ts > 0 ? 'push-local' : 'none';
  if (local.ts === 0) return 'apply-remote';
  if (remote.ts > local.ts) return 'apply-remote';
  if (local.ts > remote.ts) return 'push-local';
  return 'none';
}

function readRemote(
  prefs: Record<string, unknown>,
  key: 'auto_battle_summary' | 'backfill_ai_advice',
): BattleSettingRemote | undefined {
  const value = prefs[key];
  if (typeof value !== 'boolean') return undefined;
  const ts = Number(prefs[`${key}_ts`] ?? 0);
  return { value, ts: Number.isFinite(ts) && ts > 0 ? ts : 0 };
}

/**
 * boot 云拉取 + LWW 对齐（App 启动同步点调用；未登录/离线静默跳过）。
 * 远端较新 → 应用到本地 store（沿用远端时间戳防回环）；本地较新 → 回推云端。
 */
export async function syncBattleSettingsOnBoot(): Promise<void> {
  let remote;
  try {
    remote = await settingsApi.getUiPreferences();
  } catch {
    return; // 未登录 / 离线 / 服务端不可达
  }
  const prefs = remote.preferences ?? {};
  const store = useBattleSettingsStore.getState();

  const remoteAuto = readRemote(prefs, 'auto_battle_summary');
  const remoteBackfill = readRemote(prefs, 'backfill_ai_advice');
  const localAuto: BattleSettingRemote = {
    value: store.autoBattleSummary,
    ts: store.autoBattleSummaryTs,
  };
  const localBackfill: BattleSettingRemote = {
    value: store.backfillAiAdvice,
    ts: store.backfillAiAdviceTs,
  };

  const apply: Parameters<typeof store.applyRemoteBattleSettings>[0] = {};
  const push: Record<string, unknown> = {};

  if (resolveBattleSettingLww(remoteAuto, localAuto) === 'apply-remote' && remoteAuto) {
    apply.autoBattleSummary = remoteAuto;
  } else if (resolveBattleSettingLww(remoteAuto, localAuto) === 'push-local') {
    push.auto_battle_summary = localAuto.value;
    push.auto_battle_summary_ts = localAuto.ts;
  }
  if (resolveBattleSettingLww(remoteBackfill, localBackfill) === 'apply-remote' && remoteBackfill) {
    apply.backfillAiAdvice = remoteBackfill;
  } else if (resolveBattleSettingLww(remoteBackfill, localBackfill) === 'push-local') {
    push.backfill_ai_advice = localBackfill.value;
    push.backfill_ai_advice_ts = localBackfill.ts;
  }

  if (Object.keys(push).length > 0) {
    void settingsApi.patchUiPreferences(push).catch(() => undefined); // fire-and-forget
  }
  if (Object.keys(apply).length > 0) {
    useBattleSettingsStore.getState().applyRemoteBattleSettings(apply);
  }
}
