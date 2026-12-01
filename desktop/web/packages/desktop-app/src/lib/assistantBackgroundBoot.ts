/**
 * 助手域后台常驻挂载（批10B-5 冷启动常驻 + 批10B-2 纠正帧 relay 消费 + 9B 样本贡献器单例）。
 *
 * 为什么存在（批10B-5）：startAssistantAutoLoop 的热键 toggle 监听与模板热更首触发
 * 原先仅由 /assistant/scan 页面挂载（DesktopAssistantScanPage）——冷启动后未访问扫描页时，
 * Rust 热键 toggle 广播（assistant_overlay.rs EV_AUTO_TOGGLE）无人消费，自动记录无法启动。
 * 本模块由 main.tsx 在 9C 播种门（Promise.all）完成后挂载，主窗常驻：
 * - 自动循环 toggle + 前台门禁监听（对齐 Android MainActivity.kt:1525 启动触发语义）；
 * - 模板热更首触发（12h 节流在 updater 内，命中经 brief note 引导，Android 同语义）；
 * - 浮窗确认纠正帧 relay（批10B-2，对齐 MainActivity.kt:2485-2513 确认侧补采）：
 *   浮窗只广播 12 槽确认载荷（EV_ASSISTANT_CORRECTED_SAMPLE），本模块在主窗补采——
 *   主窗持有样本贡献器单例与对局中抑制真相源（浮窗 webview 的模块实例独立，跨窗
 *   状态不互通，故不在浮窗侧建实例）。
 *
 * 样本贡献器单例（自 DesktopAssistantScanPage 收敛至此，主窗内全域共享）：
 * 首建即启动闲时上传周期循环 + 对局中抑制同步（对齐 Android 注入闸门语义）。
 * 抑制真相源 = W51 自动循环会话状态机单例（getAssistantAutoLoopState().phase）；
 * notifyState 仅在启动/停止/结算发射，首发→对局等中间转移由 2s 轻量轮询补齐
 * （闸门到位延迟 ≤2s，对「对局中不发」拍板语义足够——对局时长以分钟计）。
 * ENDED 释放点（inBattle→false）显式 tryFlushNow 冲积压（Android 收尾统一释放同语义）。
 */
import i18n from 'i18next';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import {
  captureDataUrlToJpeg,
  captureTargetWindow,
  getTargetProcessName,
  isSampleContributionEnabled,
  isSamplePushEnabled,
  isTauri,
  refreshVisionCaptureEnabled,
  type WindowCapture,
} from './assistantCapture';
import { showBriefNote } from './assistantOverlayBridge';
import { DESKTOP_APP_VERSION } from './appVersion';
import { diagLog } from './assistantCapture';
// ADR-199 §4：自动诊断汇总（全局错误 → spool → 服务端聚合）。
import { flushDiagnostics, reportDiagnostic } from './assistantDiagnostics';
// ADR-095 D3：识别闭环回主窗启动（原挂浮窗 OverlayRoot mount）。
import { startAssistantLineupFlow } from './assistantLineupFlow';
// ADR-264 D3：引擎契约指纹比对（启动一次；读不到指纹静默，不推断）。
import { verifyEngineContract } from './engineContract';
import {
  ASSISTANT_CHAIN_VERSION,
  getAssistantAutoLoopState,
  onAssistantAutoLoopState,
  startAssistantAutoLoop,
  startPvpRecordUploadQueue,
  setAssistantRecordMode,
} from './assistantAutoPoller';
import { checkAndApplyRemoteTemplates } from './assistantTemplateUpdater';
import { checkAndApplySeedFiles, registerSeedFileOverrides } from './seedFileUpdater';
// V42o：识别引擎（battle-ai 掩码管线）启动预热 + 状态自证。
import { ensureRecognitionEngine } from './assistantRecognitionEngine';
import {
  buildCorrectedCaptureInput,
  buildCorrectedLabels,
  createDesktopSampleContributor,
  aspectBucket,
  type SampleContributorCore,
} from './assistantSampleContributor';
// ADR-109 A 段：训练 ROI 样本贡献（与头像贡献器同门禁同通道，水位增量无队列）。
import { maybeFlushTrainingRois } from './trainingRoiContributor';
// 2026-10-21：后台无感采样（不点球也采首发 12 / 战场 2 / 换人 5 头像裁剪）。
import { startAssistantBackgroundSampler } from './assistantBackgroundSampler';
// ADR-188 P1 / ADR-200：Windows 单局首发 exact_set 真值（0x3bc 截图 + 0x132c roster）。
import { startAvatarTruthCollector } from './assistantAvatarTruth';
import {
  buildCatalogNameIndex,
  catalogNameKey,
  EV_ASSISTANT_CORRECTED_SAMPLE,
  toCorrectedSlotInputs,
} from './assistantLineupFlow';
import { startProtocolFeedListener } from './protocolFeed';
// ADR-225 S-P1-b：每局身份判定（Rust 锚点×roster / 角标裁决）消费与角标探测触发。
import { startIdentityVerdictListener } from './assistantIdentityProbe';
import { startProtocolTruthFeed } from './protocolTruthFeed';
import { mountTeamImportListener } from './assistantTeamImport';
// M1（识别域训练闭环）：小头像裁剪样本 + 每档每场景一张标定帧 的采集（设计文档 §3）
import {
  avatarSamplingEnabled,
  buildAvatarMetaJson,
  collectAvatarPatches,
  markCalibrationFrameUploaded,
  needCalibrationFrame,
} from './assistantAvatarSampler';
import { decodeImage } from './assistantLineupFlow';
import { loadCaptureRegions } from './assistantLineupFlow';
// 批 11：首发配置取证监听（浮窗按钮 → 主窗执行点击/截图链）
import { mountStarterInspectListener } from './assistantStarterInspect';
import { prefetchStarterPriors } from './assistantStarterPriors';
import { loadPetCatalog } from '@web/data/petCatalog';

// ── 样本贡献器单例（9B 接线区收敛；扫描页与后台挂载共享同一实例） ──────────

let sampleContributorPromise: Promise<SampleContributorCore> | null = null;
let sampleWiringStarted = false;

/**
 * 懒建样本贡献器单例（主窗内页面/后台挂载共享）：首建即启动闲时上传周期循环 +
 * 对局中抑制同步（应用级常驻）。
 */
export function ensureSampleContributor(): Promise<SampleContributorCore> | null {
  if (!isTauri()) return null;
  if (!sampleContributorPromise) {
    sampleContributorPromise = createDesktopSampleContributor();
  }
  if (!sampleWiringStarted) {
    sampleWiringStarted = true;
    void sampleContributorPromise.then((c) => {
      c.startPeriodicFlush(); // 返回停止函数；单例常驻不停止（对齐 W51 poller 常驻语义）
      const sync = (): void => {
        const phase = getAssistantAutoLoopState().phase;
        const inBattle = phase === 'starter_select' || phase === 'battle' || phase === 'result';
        const was = c.uploadSuppressed;
        c.uploadSuppressed = inBattle;
        if (was && !inBattle) {
          void c.tryFlushNow().catch(() => {});
          // ADR-109：局末强制冲一次训练 ROI 批（force 跳过 10min 闸；积压可连续多批）。
          void maybeFlushTrainingRois(true).catch(() => {});
        }
      };
      onAssistantAutoLoopState(sync);
      setInterval(sync, 2000);
      // ADR-109：闲时兜底（挂机场景无局末边沿；maybeFlush 内部有 10min 频率闸+门禁）。
      setInterval(() => void maybeFlushTrainingRois().catch(() => {}), 30 * 60 * 1000);
    });
  }
  return sampleContributorPromise;
}

/**
 * 识别成功帧样本入队（9B-1）。本地开关前置判断避免关闭态白做 JPEG 重编码；
 * 门禁完整链（本地×远端）在 contributor.capture 内。全程静默失败不阻断识别。
 */
export function enqueueFrameSample(opts: {
  dataUrl: string;
  width: number;
  height: number;
  scene: string;
  labelsJson: string;
}): void {
  if (!isSampleContributionEnabled() && !isSamplePushEnabled()) return;
  void (async () => {
    const c = await ensureSampleContributor();
    if (!c) return;
    const jpeg = await captureDataUrlToJpeg(opts.dataUrl);
    if (!jpeg) return;
    await c.capture({
      screenshotJpeg: jpeg,
      scene: opts.scene,
      bucket: aspectBucket(opts.width, opts.height),
      platform: 'windows',
      imageWidth: opts.width,
      imageHeight: opts.height,
      labelsJson: opts.labelsJson,
    });
  })().catch(() => {});
}

// ── 批10B-2 纠正帧 relay 消费（主窗侧补采） ──────────────────────────────

/** 浮窗确认载荷的槽位形状（LineupPanel confirmJson 子集，宽松解析）。 */
interface RelaySlot {
  name?: string;
  isRandom?: boolean;
}

/**
 * 纠正帧补采（对齐 MainActivity.kt:2485-2513）：新鲜截取目标窗口（此时游戏仍停在首发
 * 界面——浮窗确认不改变游戏画面；与 Android「复用识别帧」的偏差如实记录：桌面浮窗与
 * 主窗模块实例不互通，识别帧 data_url 留在浮窗内存，跨窗搬运全图数据不成比例）→
 * JPEG 重编码 → 12 槽纠正标签（含槽级 isRandom）→ corrected 入队。
 * 抑制闸门置位先于 capture（Android handleAnalyzeLead:2448 同序；实际闸门值由 2s 同步
 * 按会话状态机收敛，ENDED 释放点统一冲积压）。任一步失败静默不阻断。
 */
async function captureCorrectedSample(confirmJson: string): Promise<void> {
  const confirm = JSON.parse(confirmJson) as {
    myLineup?: RelaySlot[];
    enemyLineup?: RelaySlot[];
  } | null;
  if (!confirm) return;
  const myNames = (confirm.myLineup ?? []).slice(0, 6).map((s) => (s?.name ?? '').trim() || null);
  const enemyNames = (confirm.enemyLineup ?? []).slice(0, 6).map((s) => (s?.name ?? '').trim() || null);
  if (myNames.every((n) => n == null) && enemyNames.every((n) => n == null)) return;
  const myRandom = (confirm.myLineup ?? []).slice(0, 6).map((s) => s?.isRandom === true);
  const enemyRandom = (confirm.enemyLineup ?? []).slice(0, 6).map((s) => s?.isRandom === true);

  const cap: WindowCapture = await captureTargetWindow(getTargetProcessName());
  const jpeg = await captureDataUrlToJpeg(cap.data_url);
  if (!jpeg) return;
  const c = await ensureSampleContributor();
  if (!c) return;
  // 置位先于 capture（Android 同序）：capture 内部到点 flush 由闸门短路，积压保留队列
  c.uploadSuppressed = true;
  const byName = buildCatalogNameIndex(await loadPetCatalog());
  const labelsJson = buildCorrectedLabels(
    toCorrectedSlotInputs(myNames, myRandom),
    toCorrectedSlotInputs(enemyNames, enemyRandom),
    (name) => byName.get(catalogNameKey(name))?.form.formUid ?? '',
  );
  const input = buildCorrectedCaptureInput({
    screenshotJpeg: jpeg,
    imageWidth: cap.width,
    imageHeight: cap.height,
    labelsJson,
    clientIdHint: await c.clientIdHint(),
    appVersion: DESKTOP_APP_VERSION,
    capturedAtMs: Date.now(),
  });
  // M1：同一张截图额外产出 **12 槽头像裁剪样本**（标签等级 = L3 人工确认；协议名可伪造故不单独作标签）
  // + **标定帧标记**（用户口径：每个新标定规格每场景至少保留一张完整图，用于修正标定）。
  let metaJson = '';
  try {
    if (avatarSamplingEnabled()) {
      const labels: Array<{
        side: 'my' | 'enemy';
        slot: number;
        labelLevel: 'L1' | 'L2' | 'L3';
        labelName: string;
        labelForm?: string;
      }> = [];
      myNames.forEach((n, i) => {
        if (n) labels.push({ side: 'my', slot: i + 1, labelLevel: 'L3', labelName: n });
      });
      enemyNames.forEach((n, i) => {
        if (n) labels.push({ side: 'enemy', slot: i + 1, labelLevel: 'L3', labelName: n });
      });
      if (labels.length > 0) {
        const regions = await loadCaptureRegions(cap.width, cap.height);
        const imageEl = await decodeImage(cap.data_url);
        const patches = await collectAvatarPatches(imageEl, cap.width, cap.height, regions, labels);
        const dpi = window.devicePixelRatio || 1;
        const calibNeeded = needCalibrationFrame(cap.width, cap.height, dpi, 'starter_select');
        if (patches.length > 0 || calibNeeded) {
          metaJson = buildAvatarMetaJson(patches, {
            scene: 'starter_select',
            dpiScale: dpi,
            resolution: `${cap.width}x${cap.height}`,
            calibrationFrame: calibNeeded,
          });
          if (calibNeeded) markCalibrationFrameUploaded(cap.width, cap.height, dpi, 'starter_select');
        }
      }
    }
  } catch (e) {
    diagLog('sample', `头像样本采集失败（不阻断）：${String(e)}`);
  }
  if (input) {
    await c.capture(metaJson ? { ...input, metaJson } : input);
  }
}

// ── 常驻挂载入口 ──────────────────────────────────────────────────────

let started = false;

/** 非干净退订集合（常驻语义：进程生命周期内不退订；保留引用仅为防 GC/测试便利）。 */
const unlisteners: Array<Promise<() => void>> = [];

/**
 * 主窗常驻后台挂载（幂等；非 Tauri 环境空操作）。调用点 = main.tsx 9C 播种门完成后
 * （挂载不早于播种：样本/热键配置链依赖播种后的存储状态）。
 */
export function startAssistantBackgroundServices(): void {
  if (started || !isTauri()) return;
  started = true;

  // ADR-264 D3：引擎契约指纹校验（异步、失败静默；错配才提示「建议重启」）。
  void verifyEngineContract().catch(() => { /* 无指纹可判时保持静默 */ });
  // ADR-095 D3：热键截图→识别→首发面板闭环**回主窗启动**（原挂 OverlayRoot mount——
  // 生产逻辑跨窗分布是 F-39 双实例病根之一；主窗常驻自启后浮窗纯视图化）。闭环全链
  // 走 Tauri 广播命令（EV_ASSISTANT_CAPTURE / 面板推送），窗口无关 ⇒ 迁移零行为差。
  startAssistantLineupFlow();

  // 2026-10-19：首发分析环境先验预取（赛季首发率/热门阵容；6h 缓存 + 失败静默）。
  // 放到常驻挂载而非每次确认时拉取——备战倒计时内分析不再等网络。
  prefetchStarterPriors();

  // V53 全局错误钩子（2026-09-30 排障）：事件处理器内的同步异常**不经** ErrorBoundary
  // （它只捕获渲染期），打包态 devtools 不可见 ⇒ 「点了没反应」类问题（登录/广场点击）
  // 从此有直接证据。window.error + unhandledrejection 双通道，逐条落 [err] 日志。
  window.addEventListener('error', (e) => {
    diagLog(
      'err',
      `window.error: ${e.message ?? '-'} @ ${e.filename?.split('/').pop() ?? '-'}:${e.lineno ?? '-'}${e.error?.stack ? `｜${String(e.error.stack).slice(0, 400)}` : ''}`,
    );
    // ADR-199 §4.4：自动诊断（同指纹 5 分钟去重；服务端按 event+摘要+版本聚合）。
    reportDiagnostic({
      event: 'client_js_error',
      level: 'error',
      summary: `window.error: ${e.message ?? '-'}`,
      context: {
        file: e.filename?.split('/').pop() ?? null,
        line: e.lineno ?? null,
        stack: e.error?.stack ? String(e.error.stack).slice(0, 800) : null,
      },
    });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason as { message?: string; stack?: string } | undefined;
    diagLog(
      'err',
      `unhandledrejection: ${r?.message ?? String(e.reason ?? '-')}｜${r?.stack ? String(r.stack).slice(0, 400) : ''}`,
    );
    reportDiagnostic({
      event: 'client_unhandled_rejection',
      level: 'error',
      summary: `unhandledrejection: ${r?.message ?? String(e.reason ?? '-')}`,
      context: { stack: r?.stack ? String(r.stack).slice(0, 800) : null },
    });
  });

  // ADR-199：上次会话遗留的 spool 启动后重试一次（失败按退避在后台重试）。
  void flushDiagnostics();

  // 崩溃落盘回传（2026-09-23）：上次会话若发生路由级渲染崩溃（React #310 等），把
  // ErrorBoundary 存下的「消息 + 组件栈」写进 assistant.log（打包态 devtools 不可见，
  // 这是唯一能拿到"是哪个组件崩了"的通道），随后清除避免重复上报。
  try {
    const raw = localStorage.getItem('loy_last_render_crash');
    if (raw) {
      localStorage.removeItem('loy_last_render_crash');
      const c = JSON.parse(raw) as { at?: string; message?: string; componentStack?: string };
      diagLog(
        'crash',
        `上次会话渲染崩溃（${c.at ?? '-'}）：${c.message ?? '-'}｜组件栈：${(c.componentStack ?? '-').replace(/\s+/g, ' ').slice(0, 600)}`,
      );
    }
  } catch {
    /* 无崩溃记录 / 解析失败：忽略 */
  }

  // 前端启动指纹（2026-09-21，缓存事故后加）：**每次 App 启动即打**——冷启动日志第一屏
  // 即可判定「当前跑的前端是哪套代码」（WebView2 缓存旧模块时此处显示旧号，一眼可判）。
  diagLog('auto', `前端启动：助手链版本 V${ASSISTANT_CHAIN_VERSION}（V42o 识别引擎整体切 Rust 掩码管线：桌面头像匹配唯一实现 = battle-ai，与 Android 生产同函数；TS pHash 降为「引擎不可用」降级路径；训练闭环附加索引 head-templates_template_extra_v* 由此首次在桌面生效）`);
  // V42o：识别引擎**启动预热**（宿主懒加载 4~6 件模板资产 ≈7MB 需数百 ms）——不等第一次识别，
  // 启动即加载并在日志自证「实际加载到了什么」（识别域教训：不看载荷=假阳性；未就绪时日志给出
  // 缺项，随后自动退回 TS 降级路径）。
  void ensureRecognitionEngine().catch(() => {});
  // 批10B-5：自动循环 toggle + 前台门禁监听常驻（冷启动即可用，不再依赖扫描页访问）
  startAssistantAutoLoop();
  // ADR-177 D4：记录模式启动闸（Rust 持久化；球窗显隐由 Rust setup/命令负责）。
  void invoke<boolean>('assistant_get_record_mode')
    .then((enabled) => setAssistantRecordMode(enabled === true))
    .catch(() => setAssistantRecordMode(false));
  // ADR-437：画面识别总开关（Rust 单源）——启动先同步镜像，后续横幅监听/后台取样/
  // 轮询视觉段按它跳过（纯协议模式下不产生任何取帧调用，日志也不会刷「取帧失败」）。
  void refreshVisionCaptureEnabled().then((enabled) => {
    diagLog('vision', `画面识别=${enabled ? '开（读屏识别可用）' : '关（纯协议模式）'}`);
  });
  // ADR-177 P0：PVP 上报失败记录启动即补发（不依赖点球/页面访问；5min 定时 + 网络恢复）。
  startPvpRecordUploadQueue();
  // ADR-177 beta：启动 5s 后自证采集健康（Npcap/提权/keyReady/登录顺序）——第一天只看这行。
  setTimeout(() => {
    void invoke<string>('assistant_protocol_preflight')
      .then((raw) => {
        const p = JSON.parse(raw) as {
          status?: string;
          degradedReason?: string | null;
          keyReady?: boolean;
          /** 已起采、只等游戏登录（key_missing 的预期态，不是环境故障）。 */
          awaitingLogin?: boolean;
          /** 曾采到钥、当前已失效（中途丢钥）：必须提示重新登录。 */
          keyLost?: boolean;
          /** 游戏客户端**此刻**是否在运行（2026-11-02：用于区分「还没开游戏」与「开了但钥丢了」）。 */
          gameRunning?: boolean;
          /** 数据组件能力（ok / repair / missing）；只有 ok 才配说「权限已就绪」。 */
          capability?: string;
          elevated?: boolean;
          npcapInstalled?: boolean;
          loginOrderWarning?: boolean;
        };
        diagLog(
          'health',
          `采集健康：status=${p.status ?? '-'} keyReady=${p.keyReady === true} awaitingLogin=${p.awaitingLogin === true} keyLost=${p.keyLost === true} ` +
            `elevated=${p.elevated === true} npcap=${p.npcapInstalled === true} loginOrderWarning=${p.loginOrderWarning === true} reason=${p.degradedReason ?? '-'}`,
        );
        if (p.loginOrderWarning || p.keyLost === true) {
          void showBriefNote(i18n.t('win_capture_health_login_order')).catch(() => {});
        } else if (p.status === 'degraded' && p.awaitingLogin === true) {
          // 2026-10-31 用户口径：游戏还没开时 key 必然缺席，不能把「尚未捕获会话密钥
          // （0x1002）」这种内部术语弹给用户（会被误读成权限没配好）；改为正向提示。
          // 组件能力不完整时不说「已就绪」（数据组件问题由 Npcap 提示条负责）。
          if (p.capability === 'ok') {
            void showBriefNote(i18n.t('win_capture_health_awaiting_login')).catch(() => {});
          }
        } else if (p.status === 'degraded') {
          void showBriefNote(
            i18n.t('win_capture_health_degraded', { reason: p.degradedReason ?? '-' }),
          ).catch(() => {});
        }
      })
      .catch((e) => diagLog('health', `采集健康检查失败：${String(e)}`));
  }, 5000);
  // 2026-11-02 实机（用户：「开局没自动识别 + 点球发现已开 + 出现奇怪精灵」）根因链首环：
  // **应用重启后会话密钥丢失**（0x1002 只在游戏登录时握手一次）。旧实现只在启动 +5s 自证一次，
  // 那时若游戏早已登录，之后整局 `key_adoptions=0` ⇒ 协议全空 ⇒ 视觉兜底给出错名单，而用户
  // 看不到任何「需要重启游戏」的提示。这里补**持续复检**：只要 key 没就绪且游戏在跑，
  // 就每 30s 检查一次并弹硬提示。
  // ★ 2026-11-26 实机（用户「这一局压根就没有出现面板」）：日志 `keyReady=false awaitingLogin=true`
  // 且全部协议计数为 0 ⇒ 采集没接到会话密钥。旧实现**首次命中即停**、提示条又是瞬时浮条
  // ⇒ 用户错过一次就整局无面板且无处可查。改为**条件持续期间每 3 分钟复提一次**（日志同步留痕），
  // 条件解除（keyReady=true）才停。
  const LOGIN_ORDER_REHINT_MS = 3 * 60_000;
  let lastLoginOrderHintAt = 0;
  const keyWatchTimer = window.setInterval(() => {
    void invoke<string>('assistant_protocol_preflight')
      .then((raw) => {
        const p = JSON.parse(raw) as { keyReady?: boolean; gameRunning?: boolean };
        if (p.keyReady === true) {
          window.clearInterval(keyWatchTimer);
          return;
        }
        if (p.gameRunning === true) {
          const now = Date.now();
          if (now - lastLoginOrderHintAt < LOGIN_ORDER_REHINT_MS) return;
          lastLoginOrderHintAt = now;
          diagLog(
            'health',
            '密钥缺失且游戏已在运行 ⇒ 登录握手已错过（应用重启过）：需完全退出游戏后重开（协议数据在此之前不可用）；本次提示为周期复提',
          );
          void showBriefNote(i18n.t('win_capture_health_login_order')).catch(() => {});
        }
      })
      .catch(() => {
        /* 复检失败保持静默（下一拍重试） */
      });
  }, 30_000);
  // L-13 队伍带入：主窗接听浮窗首发面板的 teamId（引擎播种我方全套配置的数据源）。
  mountTeamImportListener();
  // 批 11：首发配置取证（浮窗按钮 → 主窗点击槽位 + 弹窗截图落盘）。
  mountStarterInspectListener();
  // V39/V42：协议真值馈送（浮窗消费面：真实技能池/出战簇/名单——用户口径「浮窗要消费协议结果」）。
  startProtocolTruthFeed();
  // 2026-10-19 用户拍板：手动对局记录窗整体退役（窗口/前端/中继一并删除）。

  // 模板热更首触发（Android MainActivity.kt:1523-1527 启动检查同语义；12h 节流在 updater 内，
  // 扫描页既有触发点共存不重复下载）。命中经 brief note 引导（Android「已更新，重启后生效」
  // 同语义；桌面 override 落盘即时生效，文案复用既有键）。
  void checkAndApplyRemoteTemplates()
    .then((r) => {
      if (r.applied) void showBriefNote(i18n.t('win_scan_template_updated', { version: r.version }));
    })
    .catch(() => {});

  // ADR-207 种子文件热更首触发（training_reference.json 等参考数据）：
  // 先注册覆盖层（读本地热更缓存，无则回退打包副本），再后台拉取；24h 节流在 updater
  // 内，未变更走 304 空体。落盘成功即丢弃进程内缓存（静默，不打扰用户）。
  registerSeedFileOverrides();
  void checkAndApplySeedFiles().catch(() => {});

  // 批10B-2：浮窗确认纠正帧 relay（主窗消费补采；失败静默不阻断浮窗建队出口）
  unlisteners.push(
    listen<{ json: string }>(EV_ASSISTANT_CORRECTED_SAMPLE, (event) => {
      const json = event.payload?.json;
      if (typeof json !== 'string' || !json) return;
      void captureCorrectedSample(json).catch(() => {});
    }),
  );

  // 线B2-5：协议真值馈送订阅常驻（B2 生产 → B1 接缝单向消费，一行接线零消费逻辑；
  // 订阅随主窗常驻不退订，Rust 侧未起采时无事件 = 现状行为不变）
  const feedUnlisten = startProtocolFeedListener();
  if (feedUnlisten) unlisteners.push(feedUnlisten);
  // ADR-225 S-P1-b：identity_verdict 订阅（与 feed 并列，独立 evidence 域）。
  const identityUnlisten = startIdentityVerdictListener();
  if (identityUnlisten) unlisteners.push(identityUnlisten);

  // 主窗常驻后贡献器抑制同步随单例首建启动（冷启动即跟踪会话状态机）
  ensureSampleContributor();
  // 2026-10-21：后台无感采样（协议 0x3bc/0x131a 驱动；不点球也采三处头像裁剪）。
  // 与前台轮询互斥（running 时让位），记录模式/样本贡献关闭时自动跳过（见模块门禁）。
  startAssistantBackgroundSampler();
  // ADR-188 P1：Windows 首发 exact_set 真值采集（与 training_roi 并行；门禁同样本贡献）。
  startAvatarTruthCollector();
  // 启动补发：上一进程退出时可能还有未上传的 ROI（文件即队列，水位不推进就不丢）。
  // 等 20s 让登录态/网关就绪；失败静默，后续 30min 周期会再试。
  window.setTimeout(() => {
    void maybeFlushTrainingRois(true).catch(() => {});
  }, 20_000);
}

// ── 2026-10-19：手动对局记录窗中继已随记录窗整体退役（窗口/前端/中继删除） ──
