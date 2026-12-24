/**
 * 对局决策数据自动后台上传器（2026-12-25 · B 轨产品化数据回流）
 *
 * 设计：
 * - Rust 命令 `decision_trace_upload_scan` 从本地 `decision_samples.jsonl` /
 *   `decision_trace_overlays.jsonl` 按 byte offset 扫出未上传的完整行（旧文件从 0 开始补齐；
 *   晚到的 AI 侧车 append 后由下一轮扫描自动补传）；
 * - 本模块按登录 + 当前隐私政策版本已同意 + 上传总开关（`battle-summary-upload` 复用为
 *   「上传对局记录帮助改进 AI」）三重前置上传，成功后 `decision_trace_upload_ack` 推进游标；
 * - 失败（网络/5xx）保留游标待下轮；服务端按 rows 内容 sha256 幂等（内容相同返回 duplicate）；
 * - 30s 周期 + 网络恢复 + 对局结算/侧车追加触发；不阻塞对局；顶层零静态 import（测试 inert）。
 */
const POLL_INTERVAL_MS = 30_000;
const MAX_BATCHES_PER_CYCLE = 10;

let started = false;
let running = false;
let timer: ReturnType<typeof setInterval> | null = null;
let onlineBound = false;

export interface DecisionTraceUploaderDeps {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  getAccessToken: () => string | null;
  getConsent: () => {
    loaded: boolean;
    consented: boolean;
    policyVersion: string | null;
    needsReconsent: boolean;
  };
  policyVersion: string;
  getUploadOptIn: () => Promise<{ opt_in: boolean }>;
  uploadRows: (rows: unknown[]) => Promise<unknown>;
}

let depsPromise: Promise<DecisionTraceUploaderDeps> | null = null;
let depsOverride: DecisionTraceUploaderDeps | null = null;

/** 测试注入依赖；传 null 恢复默认惰性加载（生产不使用）。 */
export function configureDecisionTraceUploaderForTest(deps: DecisionTraceUploaderDeps | null): void {
  depsOverride = deps;
}

async function loadDeps(): Promise<DecisionTraceUploaderDeps> {
  if (depsOverride) return depsOverride;
  if (!depsPromise) {
    depsPromise = (async () => {
      const [{ invoke }, auth, consent, settings, api] = await Promise.all([
        import('@tauri-apps/api/core'),
        import('@web/stores/authStore'),
        import('@web/stores/privacyConsentStore'),
        import('@web/api/settings'),
        import('@web/api/decisionTraceUpload'),
      ]);
      return {
        invoke: (cmd, args) => invoke(cmd, args),
        getAccessToken: () => auth.getAccessToken(),
        getConsent: () => {
          const s = consent.usePrivacyConsentStore.getState();
          return {
            loaded: s.loaded,
            consented: s.consented,
            policyVersion: s.policyVersion,
            needsReconsent: s.needsReconsent,
          };
        },
        policyVersion: consent.PRIVACY_POLICY_VERSION,
        getUploadOptIn: () => settings.settingsApi.getBattleSummaryUpload(),
        uploadRows: (rows) => api.uploadDecisionTraces(rows),
      };
    })();
  }
  return depsPromise;
}

export interface DecisionTraceUploadScanResult {
  rows: unknown[];
  nextOffsets: { samples: number; overlays: number };
  hasMore: boolean;
}

/** 处理一轮待上传队列（fire-and-forget；任何失败只记日志不抛出）。 */
export async function processDecisionTraceUploadQueue(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const d = await loadDeps();
    if (!d.getAccessToken()) return;
    const c = d.getConsent();
    // 必须已加载、已同意、且本地政策版本为当前版（旧版用户须先完成全文重同意）
    if (!c.loaded || !c.consented || c.needsReconsent || c.policyVersion !== d.policyVersion) return;

    // 先扫本地游标：无待上传行直接结束（避免每 30s 为空队列请求服务端开关）
    let scan = JSON.parse(
      (await d.invoke('decision_trace_upload_scan')) as string,
    ) as DecisionTraceUploadScanResult;
    if (!Array.isArray(scan.rows) || scan.rows.length === 0) return;
    // 上传总开关（复用「上传对局记录帮助改进 AI」服务端开关；关闭时保留本地游标）
    const opt = await d.getUploadOptIn();
    if (!opt.opt_in) return;

    for (let i = 0; i < MAX_BATCHES_PER_CYCLE; i++) {
      if (!Array.isArray(scan.rows) || scan.rows.length === 0) break;
      await d.uploadRows(scan.rows);
      await d.invoke('decision_trace_upload_ack', {
        payload: JSON.stringify({
          samplesOffset: scan.nextOffsets.samples,
          overlaysOffset: scan.nextOffsets.overlays,
        }),
      });
      if (!scan.hasMore) break;
      scan = JSON.parse(
        (await d.invoke('decision_trace_upload_scan')) as string,
      ) as DecisionTraceUploadScanResult;
    }
  } catch {
    /* 网络/服务端失败：保留游标，下轮重试（不阻塞对局、不打扰用户） */
  } finally {
    running = false;
  }
}

/** 立即触发一轮上传（对局结算 / 侧车追加 / 网络恢复时调用；可在非 Tauri 环境安全忽略）。 */
export function triggerDecisionTraceUpload(): void {
  if (typeof window === 'undefined') return;
  void processDecisionTraceUploadQueue();
}

/** 启动后台轮询（桌面主窗入口调用一次）。 */
export function startDecisionTraceUploader(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  timer = setInterval(() => {
    void processDecisionTraceUploadQueue();
  }, POLL_INTERVAL_MS);
  if (!onlineBound) {
    onlineBound = true;
    window.addEventListener('online', () => {
      void processDecisionTraceUploadQueue();
    });
  }
  window.setTimeout(() => {
    void processDecisionTraceUploadQueue();
  }, 3_000);
}

/** 测试/诊断用：读取是否已启动（生产不使用）。 */
export function decisionTraceUploaderStarted(): boolean {
  return started && timer !== null;
}
