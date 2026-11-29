/**
 * 悬浮战斗助手 · 训练 ROI 样本贡献器（ADR-109 A 段）。
 *
 * 链路：本地语义命名 ROI 落盘（roi_{场景}_{ms}_{seq}_{区域id}.png /
 * region_{场景}_{区域id}_{ms}.jpg，2026-10-13 起）→ 按水位增量收集（Rust
 * `collect_training_roi_files`，读字节不抢截图锁）→ zipStore 打包（zip 内
 * `rois/<原文件名>`，文件名自带「场景_区域id」训练粒度）→ 复用统一样本通道
 * POST /floating/samples（Bearer multipart，source=training_roi）→ 服务器空间闸
 * （SAMPLE_MAX_STORAGE_MB）暂存 → 开发机 sync_training_rois_to_nas.py 归档 NAS 后
 * POST /trained?source 释放服务器空间（C 段「确认收货后清仓」）。
 *
 * 门禁（对齐 ADR-028 双重门禁）：本地样本贡献开关（默认关）× 远端
 * sample_contributor_enabled（/api/config 下发）——两端同开才上传。
 *
 * 与头像样本贡献器（assistantSampleContributor）的关系：共享上传通道
 * （desktopSampleTransport）与 ZIP 打包（zipStore），但**无队列无重编码**——直接
 * 收集已落盘文件字节，水位（localStorage）即游标，失败下轮重来（本地滚动 240 张
 * 暂存窗口远大于单批上限，不丢样本）。
 */

import { packStoreZip } from './zipStore';
import { desktopSampleTransport } from './assistantSampleContributor';
import { isSampleContributionEnabled, isTauri, diagLog } from './assistantCapture';

/** 贡献 source 标识（服务端 export / trained 过滤键；与 C 段脚本 --source 对齐）。 */
export const TRAINING_ROI_SOURCE = 'training_roi';
/** 贡献器 generator 标识（批明细留痕，与头像 desktop_sample_contributor 同语义）。 */
export const TRAINING_ROI_GENERATOR = 'desktop_training_roi_contributor';

/** 水位键（上次成功上传批的 last_ms；缺省 0 = 收集全部新格式样本）。 */
const KV_ROI_WATERMARK = 'loyshowdown_desktop_assistant.trainingRoi.watermarkMs';

/** 单次 flush 最少间隔（防高频空转；Rust 侧另有 200 文件/30MB 批闸）。 */
const FLUSH_MIN_INTERVAL_MS = 10 * 60 * 1000;
/** 单次 flush 最多连续上传批数（启动/局末补发积压；每批 ≤200 文件）。 */
const MAX_BATCHES_PER_FLUSH = 5;

let lastFlushAttemptMs = 0;
let flushInFlight = false;

interface RoiFileDto {
  name: string;
  bytes: Uint8Array;
  ms: number;
}

/** 读取远端总闸（低频；失败判关——远端不可达时不消耗本地水位）。 */
async function remoteGateOpen(): Promise<boolean> {
  try {
    const { default: axios } = await import('axios');
    const res = await axios.get('/config', { baseURL: '/api', timeout: 10000 });
    return res.data?.sample_contributor_enabled === true;
  } catch {
    return false;
  }
}

/**
 * 尝试一次增量上传（静默失败，全程不抛）：门禁两道 → 收集 → 打包 → 上传 → 推进水位。
 *
 * @param force true = 跳过 10min 频率闸（局末结算 / 启动补发用；积压多时仍受批数上限）。
 * @return 本次成功上传的文件数（0 = 无样本/门禁关/失败）。
 *
 * 2026-10-21：单批 → **连续多批**（≤5 批 × 200 文件）。原来每次 flush 只发 200 张，
 * 离线一段时间后积压要等十几个 30min 周期才能排空，期间本地 1000 张滚动窗口会覆盖旧图。
 */
export async function maybeFlushTrainingRois(force = false): Promise<number> {
  if (!isTauri() || flushInFlight) return 0;
  if (!isSampleContributionEnabled()) return 0;
  const now = Date.now();
  if (!force && now - lastFlushAttemptMs < FLUSH_MIN_INTERVAL_MS) return 0;
  lastFlushAttemptMs = now;
  flushInFlight = true;
  try {
    if (!(await remoteGateOpen())) {
      diagLog('sample-roi', '样本贡献跳过：远端总闸关（sample_contributor_enabled=false）或 /api/config 不可达');
      return 0;
    }

    const { invoke } = await import('@tauri-apps/api/core');
    const { getAccessToken } = await import('@web/stores/authStore');
    const token = (await getAccessToken()) ?? '';
    const watermarkRaw = localStorage.getItem(KV_ROI_WATERMARK);
    let sinceMs = watermarkRaw ? Number.parseInt(watermarkRaw, 10) : 0;
    let uploaded = 0;

    for (let i = 0; i < MAX_BATCHES_PER_FLUSH; i++) {
      const batch = await invoke<{ files: RoiFileDto[]; lastMs: number }>(
        'collect_training_roi_files',
        { sinceMs, maxFiles: 200 },
      );
      if (!batch?.files?.length) {
        if (i === 0) {
          diagLog('sample-roi', '样本贡献：无新语义命名 ROI（正常——打局产生新格式样本后才会上传）');
        }
        break;
      }

      const batchNow = Date.now();
      const encoder = new TextEncoder();
      const members = batch.files.map((f) => ({ name: `rois/${f.name}`, data: f.bytes }));
      members.push({
        name: 'batch_meta.json',
        data: encoder.encode(
          JSON.stringify({
            schema_version: 'v1-roi',
            generator: TRAINING_ROI_GENERATOR,
            created_at: batchNow,
            file_count: batch.files.length,
            // 文件名清单（自带场景/区域id/ms 语义，NAS 侧免解析 zip 即可盘点粒度）。
            files: batch.files.map((f) => ({ name: f.name, ms: f.ms })),
          }),
        ),
      });
      const zip = packStoreZip(members, batchNow);
      const metaJson = JSON.stringify({
        count: batch.files.length,
        source: TRAINING_ROI_SOURCE,
        sources: [TRAINING_ROI_SOURCE],
        generator: TRAINING_ROI_GENERATOR,
        timestamp: batchNow,
      });

      // 上传通道与头像样本同源（axios /api + Bearer；失败静默保留本地，下轮重试）。
      const ok = await desktopSampleTransport.uploadServer(zip, metaJson, token);
      if (!ok) {
        diagLog(
          'sample-roi',
          `样本贡献上传失败：${batch.files.length} 张保留本地待重试（已成功 ${uploaded} 张；可能原因：未登录/网络/服务端拒收）`,
        );
        break;
      }

      // 整组不拆（Rust 收集器同 ms 组不切断）⇒ watermark 推进到该 ms 安全跳过本批全部。
      sinceMs = batch.lastMs;
      localStorage.setItem(KV_ROI_WATERMARK, String(batch.lastMs));
      uploaded += batch.files.length;
      diagLog(
        'sample-roi',
        `样本贡献上传成功：${batch.files.length} 张（watermark→${batch.lastMs}，本轮累计 ${uploaded}）`,
      );
      // 不足一批 = 已排空；继续循环只会多一次空 invoke。
      if (batch.files.length < 200) break;
    }
    return uploaded;
  } catch {
    return 0; // 静默（贡献链不作识别链依赖）
  } finally {
    flushInFlight = false;
  }
}
