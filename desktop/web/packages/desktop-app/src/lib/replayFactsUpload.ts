/**
 * ADR-333 P2b：结算时上传逐回合回放事实（Windows）。
 *
 * 链路（**单一来源**）：
 * - `0x131a` 回合观测 → Rust `battle_truth_state::truth_on_turn`（每回合收束点，重复帧已在上游
 *   按值去重）→ `BattleTruth::turn_fact` 投影一行 → 进程内累积（新对局清零）；
 * - 结算时本模块 `invoke('assistant_replay_facts', { battleId })` 取**契约 JSON**
 *   （由 `battle_core::replay_facts` 构建，前端不拼装字段）；
 * - 原样 `POST /battle-replay-facts`（幂等：同局重传覆盖）。
 *
 * 纪律：
 * - **不涉及引擎**：事实只含协议观测（回合/在场/HP/阵亡），与影子回放无关（ADR-333 D3）；
 * - **不猜**：无 `battleId`（0x132c 未到）或空事实 ⇒ 跳过并留痕，不造空记录；
 * - best-effort：失败只日志（回放是旁路，不得影响结算主链）。
 */
import { invoke } from '@tauri-apps/api/core';
import { uploadReplayFacts, type ReplayFactsPayload } from '@web/api/replayFacts';
// 2026-11-24（用户口径：本机采集 = 本机最全）：真值事实先落本机再传云，上传失败也不丢本地回放。
import { saveLocalReplayFacts } from '@web/data/replayFactsStore';

/** 已上传过的 (battleId)（同局结算路径可能被重复触发；服务端幂等，这里只省一次往返）。 */
const uploaded = new Set<string>();

/** 上传本局回放事实；返回是否真的发出了请求（诊断/测试用）。 */
export async function uploadReplayFactsIfAny(
  battleId?: string | null,
): Promise<boolean> {
  const id = (battleId ?? '').trim();
  if (!id || uploaded.has(id)) return false;
  try {
    const raw = await invoke<string>('assistant_replay_facts', { battleId: id });
    if (!raw) return false;
    const payload = JSON.parse(raw) as ReplayFactsPayload;
    if (!Array.isArray(payload?.turns) || payload.turns.length === 0) return false;
    // 2026-11-24：先落本机（本机详情直接可看真值回放；上传是否成功都不影响本机）
    void saveLocalReplayFacts(payload.battleId ?? id, payload);
    await uploadReplayFacts(payload);
    uploaded.add(id);
    return true;
  } catch (error) {
    // 失败不标记 uploaded：下一局结算/重试仍可再试（服务端幂等）。
    console.warn('[replay-facts] 上传失败（旁路，不影响结算）', error);
    return false;
  }
}

/** 测试/登出用：清空去重集合。 */
export function resetReplayFactsUploadState(): void {
  uploaded.clear();
}
