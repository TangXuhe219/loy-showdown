/**
 * UI 偏好云同步（2026-10-25 公式 v2 · 批3.5）
 *
 * 实际实现效果：伤害计算器档位（damage_calc_mode）等多端 UI 偏好的
 * 「本地持久化 + 云端 LWW 同步」：
 * - 本地真相 = localStorage（uiPreferencesStore 写 `loy_web_damage_calc_mode`，
 *   本模块补写伴随时间戳 `loy_web_damage_calc_mode_ts`）；
 * - boot（登录态恢复后）拉取远端：远端时间戳较新 → 应用远端（时间戳取远端值，
 *   防回环推高）；本地较新 → 推送本地（fire-and-forget）；
 * - 切换档位时：本地写入 + 异步推送（失败静默——本地已是真相，下次 boot 兜底对齐）。
 *
 * 同步语义刻意保持「简单 LWW」：不做 per-key 水位/增量协议（档位类偏好单键、
 * 冲突代价趋近零；对照 teams/pet-builds 的领域同步协议是另一种量级的问题）。
 * Windows 桌面经 @web/* 复用本模块自动覆盖。
 */
import { settingsApi } from '../api/settings';
import { safeStorage } from '../utils/safeStorage';
import { useUiPreferencesStore, type DamageCalcMode } from '../stores/uiPreferencesStore';

const MODE_TS_KEY = 'loy_web_damage_calc_mode_ts';

function readLocalTs(): number {
  return Number(safeStorage.getItem(MODE_TS_KEY) ?? '0') || 0;
}

/** 切换档位时的本地时间戳落盘（与 store 的档位写入同批次调用）。 */
export function stampDamageCalcModeLocal(ts: number = Date.now()): void {
  safeStorage.setItem(MODE_TS_KEY, String(ts));
}

/** 切换档位：本地时间戳 + 云推送（fire-and-forget）。 */
export function pushDamageCalcMode(mode: DamageCalcMode): void {
  stampDamageCalcModeLocal();
  void settingsApi
    .patchUiPreferences({ damage_calc_mode: mode })
    .catch(() => {
      // 未登录/离线：静默（本地已是真相，下次 boot 拉取兜底对齐）
    });
}

/**
 * boot 云拉取 + LWW 合并（App 启动同步点调用；未登录静默跳过）。
 * 返回是否应用了远端值（调试/日志用）。
 */
export async function syncDamageCalcModeOnBoot(): Promise<boolean> {
  let remote;
  try {
    remote = await settingsApi.getUiPreferences();
  } catch {
    return false; // 未登录 / 离线 / 服务端不可达
  }
  const remoteMode = remote.preferences?.damage_calc_mode;
  if (remoteMode !== 'simple' && remoteMode !== 'professional' && remoteMode !== 'pve') return false;
  const remoteTs = Date.parse(remote.updated_at ?? '') || 0;
  const localTs = readLocalTs();
  if (remoteTs > localTs) {
    // 应用远端：store 写入（会落 MODE_KEY）+ 时间戳取远端值（防回环推高）
    useUiPreferencesStore.getState().setDamageCalcMode(remoteMode);
    safeStorage.setItem(MODE_TS_KEY, String(remoteTs));
    return true;
  }
  if (localTs > remoteTs) {
    const local = useUiPreferencesStore.getState().damageCalcMode;
    void settingsApi.patchUiPreferences({ damage_calc_mode: local }).catch(() => undefined);
  }
  return false;
}
